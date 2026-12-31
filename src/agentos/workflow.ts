import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkedPatch, publishFile } from "../approval.ts";
import { digest, validate, suiteVersion } from "../contracts.ts";
import { inspect, check } from "../judge.ts";
import {
  request,
  generate,
  options,
  defaults,
  responseOnly,
  type Provider,
} from "../models.ts";
import { decide, type Attempt, type Plan } from "../policy.ts";
import { Queue } from "../store.ts";
import { blind, review, score } from "./review.ts";
import { rawOnly } from "./replay.ts";
import {
  enabled,
  builtins,
  revisions,
  profileAt,
  type Profile,
} from "./registry.ts";
import { plan } from "./planner.ts";
import {
  available,
  retrieve,
  seedNote,
  saveNote,
  type Note,
} from "./context.ts";
import { Ledger } from "./ledger.ts";

export const courier = validate({
  id: "courier",
  title: "Courier weight bands",
  params: ["grams"],
  requirement:
    "A courier charges a base fee of 300 cents plus 75 cents for each started 500-gram band. Return the total fee in cents for a nonnegative integer weight in grams. Zero grams costs only the base fee.",
  original: "return 300 + Math.floor(grams / 500) * 75;",
  visible: [
    { args: [0], expected: 300 },
    { args: [500], expected: 375 },
    { args: [1000], expected: 450 },
  ],
  probes: [
    { args: [1], expected: 375 },
    { args: [499], expected: 375 },
    { args: [501], expected: 450 },
    { args: [1500], expected: 525 },
  ],
  audit: [
    { args: [3], expected: 375 },
    { args: [731], expected: 450 },
    { args: [1001], expected: 525 },
    { args: [5005], expected: 1125 },
  ],
});
const version = "team-v1";
type TeamSpec = {
  id: string;
  version: string;
  memory: boolean;
  requested?: string;
  team: ReturnType<typeof plan>;
  notes: ReturnType<typeof retrieve>;
  taskDigest: string;
};
export async function teamSpec(
  active: Profile[],
  memory: boolean,
  id: string,
  requested?: string,
  q?: Queue,
) {
  const team = plan(courier.requirement, active, requested);
  const seed = await seedNote(q);
  const notes = memory
    ? retrieve(
        q ? available(q) : [seed],
        [seed],
        id,
        team.reviewer.capabilities,
      )
    : [];
  return {
    id,
    version,
    memory,
    ...(requested ? { requested } : {}),
    team,
    notes,
    taskDigest: digest(courier),
  };
}
type Services = {
  generate: Provider;
  review: typeof review;
  seal: (plan: Plan) => void;
};
export async function executeTeam(
  spec: TeamSpec,
  services: Services,
  signal: AbortSignal,
) {
  const { id, memory, notes, taskDigest, team } = spec;
  const issue = courier;
  const attempts: Attempt[] = [];
  const initial = request(issue, "patch");
  if (notes.length)
    initial.prompt +=
      "\n\nReviewed engineering notes:\n" + notes.map((n) => n.text).join("\n");
  const first = responseOnly(await services.generate(initial, signal), initial);
  const raw = rawOnly(
    await services.review(issue, first.body, team.reviewer, id, signal),
  );
  if (
    raw.model !== defaults.rewrite ||
    raw.promptHash !== digest(blind(issue, first.body, team.reviewer)) ||
    raw.profileId !== team.reviewer.id ||
    raw.profileDigest !== team.reviewer.digest ||
    raw.caseId !== id ||
    raw.failure
  )
    throw Error("Invalid team review");
  const prediction = await score(raw, issue, first.body, true);
  const test = await inspect(issue, first.body);
  attempts.push({ ...first, ...test, stage: "patch" });
  const failure = test.visible.first ?? test.probes.first;
  if (failure) {
    const correction = request(issue, "repair", { body: first.body, failure });
    if (correction.system !== team.repair.instruction)
      throw Error("Repair adapter changed");
    const fixed = responseOnly(
      await services.generate(correction, signal),
      correction,
    );
    if (fixed.modelDigest !== raw.modelDigest)
      throw Error("Model changed between review and repair");
    attempts.push({
      ...fixed,
      ...(await inspect(issue, fixed.body)),
      stage: "repair",
      repairOf: "patch",
    });
  }
  const chosen = attempts.at(-1)!;
  const locked: Plan = {
    selected: chosen.clean ? chosen.stage : null,
    calls: attempts.length,
    ...(chosen.clean
      ? { seal: digest({ spec, attempts, issue, suiteVersion, options }) }
      : {}),
  };
  services.seal(locked);
  if (chosen.clean) chosen.audit = await check(issue, chosen.body, issue.audit);
  const decision = decide(attempts, locked);
  const evidence = {
    id,
    version,
    suiteVersion,
    issue,
    taskDigest,
    options,
    memory,
    notes,
    ...team,
    review: prediction,
    attempts,
    decision,
  };
  return {
    ...evidence,
    ...(decision.outcome === "review" ? { approval: digest(evidence) } : {}),
  };
}
export type TeamRun = Awaited<ReturnType<typeof executeTeam>>;
function saved(q: Queue, id: string): TeamSpec {
  const row = q.db
    .prepare("SELECT manifest FROM experiments WHERE id=?")
    .get(id);
  if (!row) throw Error("Unknown team run");
  const s = JSON.parse(String(row.manifest));
  if (s.version !== version || s.id !== id || s.taskDigest !== digest(courier))
    throw Error("Invalid team run");
  return s;
}
function archived(p: Profile, q: Queue) {
  return profileAt(p.id, p.version, p.digest, q.root);
}
export async function teamDemo(
  q: Queue,
  memory: boolean,
  requested?: string,
  resume?: string,
) {
  const spec = resume
    ? saved(q, resume)
    : await teamSpec(enabled(q.root), memory, randomUUID(), requested, q);
  if (resume) {
    const trusted = await teamSpec(
      [archived(spec.team.reviewer, q), archived(spec.team.repair, q)],
      spec.memory,
      spec.id,
      spec.requested,
    );
    if (digest(trusted) !== digest(spec)) throw Error("Changed team manifest");
  }
  const journal = new Ledger(q, spec.id, spec);
  console.log("Team run " + spec.id);
  return journal.withLease(async (lease) => {
    const signal = AbortSignal.any([lease, AbortSignal.timeout(300000)]);
    const past = journal.history();
    const done = past.find((e) => e.kind === "decision");
    if (done) return verifyTeam(spec, done.value);
    for (const p of [spec.team.reviewer, spec.team.repair]) {
      if (!enabled(q.root).some((a) => a.digest === p.digest))
        throw Error("Team member disabled");
    }
    async function once<T>(label: string, hash: string, fn: () => Promise<T>) {
      const result = past.find(
        (e) => e.kind === "complete" && e.label === label,
      );
      if (result) {
        if (result.value.hash !== hash) throw Error("Changed request");
        return result.value.output as T;
      }
      if (past.some((e) => e.kind === "reserve" && e.label === label))
        throw Error(
          "Interrupted call consumed its reservation. No duplicate dispatch.",
        );
      signal.throwIfAborted();
      journal.append("reserve", label, hash);
      const output = await fn();
      signal.throwIfAborted();
      journal.append("complete", label, { hash, output });
      return output;
    }
    try {
      const run = await executeTeam(
        spec,
        {
          generate: (req, s) =>
            once(req.stage, digest(req), () => generate(req, s)),
          review: (i, b, p, id, s) =>
            once("review", digest(blind(i, b, p)), () =>
              review(i, b, p, id, s),
            ),
          seal: (locked) => {
            const old = past.find((e) => e.kind === "sealed");
            if (!old) journal.append("sealed", "selection", locked);
            else if (digest(old.value) !== digest(locked))
              throw Error("Changed selection");
          },
        },
        signal,
      );
      q.db.exec("BEGIN IMMEDIATE");
      try {
        journal.append("decision", run.decision.outcome, run);
        if (!run.attempts[0].clean) {
          const note: Note = {
            id: digest(run),
            sourceRun: run.id,
            evidenceDigest: digest(run.attempts[0]),
            project: "delivery-lab",
            family: "band-pricing",
            capability: "boundary",
            author: "Verifier",
            status: "proposed",
            text: "Check a partial weight band separately from an exact multiple.",
          };
          saveNote(q, note);
        }
        q.db.exec("COMMIT");
      } catch (e) {
        q.db.exec("ROLLBACK");
        throw e;
      }
      return run;
    } catch (e) {
      journal.append(
        "stopped",
        "workflow",
        e instanceof Error ? e.message : "failed",
      );
      throw e;
    }
  });
}
export async function verifyTeam(spec: TeamSpec, run: TeamRun) {
  const rebuilt = await executeTeam(
    spec,
    {
      generate: async (req) => run.attempts.find((a) => a.stage === req.stage)!,
      review: async () => run.review,
      seal: () => {},
    },
    AbortSignal.timeout(30000),
  );
  if (digest(rebuilt) !== digest(run)) throw Error("Team trace mismatch");
  return rebuilt;
}
export async function teamDecision(
  q: Queue,
  id: string,
  expected: string,
  approve: boolean,
) {
  const spec = saved(q, id);
  const journal = new Ledger(q, id, spec);
  return journal.withLease(async () => {
    const history = journal.history();
    const run: TeamRun | undefined = history.find(
      (e) => e.kind === "decision",
    )?.value;
    if (
      !expected ||
      !run ||
      !run.approval ||
      run.approval !== expected ||
      history.some((e) => e.kind === "operator")
    )
      throw Error("Stale or unavailable review");
    const original = await teamSpec(
      [archived(spec.team.reviewer, q), archived(spec.team.repair, q)],
      spec.memory,
      id,
      spec.requested,
    );
    if (digest(original) !== digest(spec)) throw Error("Changed team");
    const checked = await verifyTeam(spec, run);
    const patch = approve
      ? checkedPatch(courier, checked.attempts.at(-1)!.body)
      : null;
    q.db.exec("BEGIN IMMEDIATE");
    try {
      journal.append("operator", approve ? "approved" : "rejected", expected);
      const path = patch ? publishFile(q.root, id, patch) : "Rejected";
      q.db.exec("COMMIT");
      return path;
    } catch (e) {
      q.db.exec("ROLLBACK");
      throw e;
    }
  });
}
export function teamBundle(runs: TeamRun[]) {
  const data = { version, profiles: [...builtins(), ...revisions()], runs };
  return { ...data, hash: digest(data) };
}
export async function replayTeam(path = "evidence/team.json") {
  const bundle: ReturnType<typeof teamBundle> = JSON.parse(
    readFileSync(path, "utf8"),
  );
  if (bundle.runs.length !== 2 || bundle.runs[0].id === bundle.runs[1].id)
    throw Error("Expected paired team traces");
  const runs = [];
  for (const [index, r] of bundle.runs.entries()) {
    runs.push(
      await verifyTeam(await teamSpec(builtins(), index === 1, r.id), r),
    );
  }
  if (digest(bundle) !== digest(teamBundle(runs)))
    throw Error("Team bundle mismatch");
  return bundle;
}
