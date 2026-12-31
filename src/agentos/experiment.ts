import { format } from "prettier";
import { digest, suite, suiteVersion, type Issue } from "../contracts.ts";
import { check, inspect } from "../judge.ts";
import { defaults, options, endpoint, boundedJSON } from "../models.ts";
import type { Queue } from "../store.ts";
import { controls } from "./controls.ts";
import { builtins, type Profile } from "./registry.ts";
import { blind, review, schema, type Raw } from "./review.ts";
import { Ledger } from "./ledger.ts";

const seed = 15437;
const modelDigest =
  "d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668";
const ids = ["general-reviewer", "agency-code-reviewer", "boundary-reviewer"];
async function style(issue: Issue, body: string) {
  const formatted = await format(
    "function solve(" + issue.params.join(",") + "){" + body + "}",
    { parser: "babel", printWidth: 85 },
  );
  return formatted
    .split("\n")
    .slice(1, -2)
    .map((line) => line.slice(2))
    .join("\n");
}
export async function prepare(alternative?: Profile) {
  const enabled = builtins();
  const profiles = ids.map((id) => {
    const p = enabled.find(
      (x) => x.id === id && x.version === 1 && x.role === "reviewer",
    );
    if (!p) throw Error("Unavailable reviewer: " + id);
    return p;
  });
  if (alternative) {
    if (
      alternative.role !== "reviewer" ||
      !alternative.capabilities.includes("review") ||
      profiles.slice(0, 2).some((p) => p.id === alternative.id)
    )
      throw Error("Choose a distinct enabled reviewer");
    profiles[2] = alternative;
  }
  const cases = [];
  for (const issue of suite) {
    for (const faulty of [true, false]) {
      const body = await style(
        issue,
        faulty ? issue.original : controls[issue.id],
      );
      const { visible, probes } = await inspect(issue, body);
      const audit = await check(issue, body, issue.audit);
      if (
        visible.first ||
        !!probes.first !== faulty ||
        (!faulty && audit.first)
      )
        throw Error("Pair failed preflight: " + issue.id);
      cases.push({
        id: digest({ seed, body, issue: issue.id }).slice(0, 12),
        issue,
        body,
        faulty,
        visible,
        probes,
        audit,
      });
    }
  }
  cases.sort((a, b) => (a.id < b.id ? -1 : 1));
  if (new Set(cases.map((c) => c.id)).size !== 24)
    throw Error("Invalid pair count");
  const order = cases.flatMap((c, i) =>
    profiles.map((_, j) => {
      const p = profiles[(j + i) % 3];
      return {
        caseId: c.id,
        profileId: p.id,
        profileDigest: p.digest,
        promptHash: digest(blind(c.issue, c.body, p)),
      };
    }),
  );
  const spec = {
    version: "reviewers-v1",
    suiteVersion,
    suiteDigest: digest(suite),
    casesHash: digest(cases),
    evaluator: "known-cases-v1",
    seed,
    options,
    schema,
    model: defaults.rewrite,
    modelDigest,
    profiles,
    calls: 72,
    retryLimit: 6,
    order,
  };
  return { cases, manifest: { ...spec, id: digest(spec) } };
}
export type Prepared = Awaited<ReturnType<typeof prepare>>;
export function keyFor(rec: { caseId: string; profileDigest: string }) {
  return rec.caseId + "-" + rec.profileDigest;
}

export async function runComparison(
  q: Queue,
  prepared: Prepared,
  send = review,
) {
  const { manifest, cases } = prepared;
  const log = new Ledger(q, manifest.id, manifest);
  return log.withLease(async (signal) => {
    const records = log.history();
    const completed = new Map<string, Raw>(
      records.filter((r) => r.kind === "answer").map((r) => [r.label, r.value]),
    );
    // Don't consume the experiment on a machine without the frozen model.
    if (send === review && completed.size < manifest.calls) {
      const tags = await fetch(endpoint() + "/api/tags", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        redirect: "error",
      });
      if (!tags.ok) throw Error("Ollama unavailable");
      const data = (await boundedJSON(tags)) as {
        models: { name: string; digest: string }[];
      };
      if (
        !data.models.some(
          (m) => m.name === manifest.model && m.digest === manifest.modelDigest,
        )
      )
        throw Error(
          "Missing frozen reviewer model or digest mismatch. No calls reserved.",
        );
    }
    let reservations = records.filter((r) => r.kind === "reserve").length;
    let retries = records.filter((r) => r.kind === "retry").length;
    for (const [i, step] of manifest.order.entries()) {
      const key = keyFor(step);
      if (completed.has(key)) continue;
      const c = cases.find((x) => x.id === step.caseId)!;
      const p = manifest.profiles.find((x) => x.digest === step.profileDigest)!;
      let retry = records.some((e) => e.kind === "reserve" && e.label === key);
      while (true) {
        signal.throwIfAborted();
        if (retry) {
          if (retries >= manifest.retryLimit)
            throw Error("Transport budget exhausted. Collection partial.");
          log.append("retry", key, ++retries);
        } else {
          if (reservations >= manifest.calls)
            throw Error("Reviewer budget exhausted");
          log.append("reserve", key, ++reservations);
        }
        let out: Raw;
        const start = performance.now();
        try {
          out = await send(
            c.issue,
            c.body,
            p,
            c.id,
            signal,
            manifest.modelDigest,
          );
        } catch (e) {
          signal.throwIfAborted();
          const msg = e instanceof Error ? e.message : "";
          const failure = msg.startsWith("Missing model")
            ? "missing model"
            : msg.includes("digest mismatch")
              ? "model mismatch"
              : e instanceof Error && e.name === "TimeoutError"
                ? "timeout"
                : "transport error";
          log.append("failure", key, failure);
          if (
            failure === "transport error" &&
            !retry &&
            retries < manifest.retryLimit
          ) {
            retry = true;
            continue;
          }
          out = {
            ...step,
            failure,
            model: manifest.model,
            modelDigest: manifest.modelDigest,
            quantization: "",
            runtime: "",
            inputTokens: 0,
            outputTokens: 0,
            raw: "",
            truncated: false,
            ms: 0,
            loadMs: 0,
            wallMs: Math.round(performance.now() - start),
          };
        }
        log.append("answer", key, out);
        completed.set(key, out);
        console.log(
          "Recorded " +
            (i + 1) +
            "/72" +
            (out.failure ? " · " + out.failure : ""),
        );
        break;
      }
    }
    const responses = manifest.order.map(
      (step) => completed.get(keyFor(step))!,
    );
    const seal = digest({ id: manifest.id, responses, retries });
    const existing = records.find((e) => e.kind === "sealed");
    if (existing && existing.value !== seal)
      throw Error("Changed reviewer records");
    if (!existing) log.append("sealed", manifest.id, seal);
    return { responses, seal, retries };
  });
}
