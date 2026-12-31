import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, totalmem } from "node:os";
import { auditSeed, digest, suite, suiteVersion } from "./contracts.ts";
import { inspect } from "./judge.ts";
import { options } from "./models.ts";
import {
  decide,
  forPolicies,
  policies,
  policyVersion,
  reconstruct,
  route,
  type Attempt,
  type Policy,
  type Row,
} from "./policy.ts";
import type { Run } from "./store.ts";

function costs(list: Attempt[]) {
  return {
    calls: list.length,
    inputTokens: list.reduce((n, a) => n + a.inputTokens, 0),
    outputTokens: list.reduce((n, a) => n + a.outputTokens, 0),
  };
}
export function summarize(rows: Row[], p: Policy) {
  const d = rows.map((r) => r.decisions[p]);
  return {
    tasks: rows.length,
    qualified: d.filter((x) => x.selected).length,
    solved: d.filter((x) => x.outcome === "review").length,
    auditFailures: d.filter((x) => x.outcome === "audit-failed").length,
    unqualified: d.filter((x) => x.outcome === "blocked").length,
    incomplete: d.filter((x) => x.outcome === "incomplete").length,
    ...costs(rows.flatMap((r) => route(r.attempts, p))),
  };
}

type Environment = { collectedAt: string; hardware: string; node: string };
function assemble(rows: Row[], { collectedAt, hardware, node }: Environment) {
  if (
    new Date(collectedAt).toISOString() !== collectedAt ||
    !/^v\d+\.\d+\.\d+$/.test(node) ||
    !/^[\w ().,@+-]{1,160}$/.test(hardware)
  )
    throw Error("Invalid environment metadata");
  const attempts = rows.flatMap((r) => r.attempts);
  const versions = new Map<string, string>();
  for (const a of attempts) {
    const identity = [a.runtime, a.modelDigest, a.quantization].join("/");
    if (versions.has(a.model) && versions.get(a.model) !== identity)
      throw Error("Inconsistent model identity");
    versions.set(a.model, identity);
  }
  const data = {
    manifest: {
      version: 1,
      suiteVersion,
      policyVersion,
      seed: options.seed,
      options,
      collectedAt,
      hardware,
      node,
      suiteDigest: digest(suite),
      auditSeeds: Object.fromEntries(suite.map((s) => [s.id, auditSeed(s.id)])),
    },
    rows,
    summary: forPolicies((p) => summarize(rows, p)),
    actual: costs(attempts),
  };
  return { ...data, hash: digest(data) };
}
export type Bundle = ReturnType<typeof assemble>;
function assertSame(actual: unknown, expected: unknown, label: string) {
  if (digest(actual) !== digest(expected))
    throw Error("Evidence mismatch: " + label);
}
async function rebuild(
  input: { issue: Row["issue"]; attempts: Attempt[] }[],
  environment: Environment,
) {
  assertSame(
    input.map((row) => row.issue),
    suite,
    "suite or task order",
  );
  const rows: Row[] = [];
  for (const [i, issue] of suite.entries()) {
    const { attempts, plans } = await reconstruct(
      issue,
      input[i].attempts,
      true,
    );
    assertSame(input[i].attempts, attempts, issue.id + " attempts");
    rows.push({
      issue,
      original: await inspect(issue, issue.original),
      attempts,
      decisions: forPolicies((p) =>
        decide(attempts, plans[p as keyof typeof plans]),
      ),
    });
  }
  return assemble(rows, environment);
}

export async function collect(runs: Run[]) {
  if (
    !runs[0]?.batch ||
    runs.some(
      (r) =>
        r.batch !== runs[0].batch ||
        r.reserved !== r.attempts.length ||
        !r.decision,
    )
  )
    throw Error("Partial collection. Missing attempts or unaccounted calls.");
  const hardware = [
    cpus()[0].model,
    arch(),
    platform(),
    Math.round(totalmem() / 2 ** 30) + " GiB",
  ].join(" ");
  const bundle = await rebuild(runs, {
    hardware,
    collectedAt: new Date(runs[0].created).toISOString(),
    node: process.version,
  });
  for (const [i, r] of runs.entries()) {
    const row = bundle.rows[i];
    assertSame(r.decision, row.decisions.repair, row.issue.id + " decision");
    assertSame(
      r.plans,
      forPolicies((p) => {
        const { outcome, ...plan } = row.decisions[p];
        return plan;
      }),
      row.issue.id + " seals",
    );
  }
  return bundle;
}
export async function replay(path = "evidence/benchmark.json") {
  const { hash, ...payload }: Bundle = JSON.parse(readFileSync(path, "utf8"));
  assertSame(hash, digest(payload), "bundle checksum");
  const bundle = await rebuild(payload.rows, payload.manifest);
  assertSame(
    payload,
    {
      manifest: bundle.manifest,
      rows: bundle.rows,
      actual: bundle.actual,
      summary: bundle.summary,
    },
    "decisions or report",
  );
  return bundle;
}

const labels = {
  small: "0.5B patch",
  large: "1.5B rewrite",
  escalate: "Escalate",
  repair: "Escalate + one repair",
};
export function report(b: Bundle) {
  const a = b.actual;
  const lines = [
    "# Recorded trial",
    "",
    "Recomputed from the sealed proposals with `npm run replay`. All twelve scheduled tasks are included.",
    "",
    `Collection used **${a.calls} real calls**, ${a.inputTokens} input tokens and ${a.outputTokens} output tokens. Policy calls and tokens below are projections on the same trace.`,
    "",
    "| Policy | Solved | Qualified | Failed audit / selected | No selection | Incomplete | Calls | In tokens | Out tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const p of policies) {
    const s = b.summary[p];
    lines.push(
      `| ${labels[p]} | ${s.solved}/${s.tasks} | ${s.qualified} | ${s.qualified ? s.auditFailures + "/" + s.qualified : "no selections"} | ${s.unqualified} | ${s.incomplete} | ${s.calls} | ${s.inputTokens} | ${s.outputTokens} |`,
    );
  }
  lines.push(
    "",
    "A stage name indicates that the selected proposal passed the held-back audit. A dash means no qualifying proposal. A failed audit blocks that route.",
    "",
    "| Task | 0.5B | 1.5B | Escalate | Escalate + repair | Calls collected |",
    "| --- | --- | --- | --- | --- | ---: |",
  );
  for (const r of b.rows) {
    const cells = policies.map((p) => {
      const d = r.decisions[p];
      return d.outcome === "audit-failed"
        ? d.selected + " (audit failed)"
        : (d.selected ?? "—");
    });
    lines.push(
      `| ${r.issue.title} | ${cells.join(" | ")} | ${r.attempts.length} |`,
    );
  }
  lines.push(
    "",
    "Suite " +
      b.manifest.suiteVersion +
      " · " +
      b.manifest.policyVersion +
      " · " +
      b.manifest.hardware,
    "",
    "Bundle checksum `" + b.hash + "`",
    "",
    "These small, synthetic programs are public. Neither correctness on unseen work nor an effect of model size alone can be inferred. See the [protocol](../docs/protocol.md).",
    "",
  );
  return lines.join("\n");
}
export function saveBundle(path: string, b: Bundle) {
  writeFileSync(path, JSON.stringify(b, null, 2) + "\n", { flag: "wx" });
}
