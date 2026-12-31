import { digest, source, suiteVersion, type Issue } from "./contracts.ts";
import { check, inspect, type Verdict } from "./judge.ts";
import {
  request,
  responseOnly,
  options,
  type ResponseLog,
  type Stage,
} from "./models.ts";

export const policyVersion = "qualify-v1";
export const policies = ["small", "large", "escalate", "repair"] as const;
export type Policy = (typeof policies)[number];
export type Attempt = ResponseLog & {
  stage: Stage;
  repairOf?: Stage;
  visible: Verdict;
  probes: Verdict;
  clean: boolean;
  audit?: Verdict;
};
export type Decision = {
  selected: Stage | null;
  outcome: "review" | "blocked" | "audit-failed" | "incomplete";
  calls: number;
  seal?: string;
};
export type Plan = { selected: Stage | null; calls: number; seal?: string };
export type Row = {
  issue: Issue;
  original: Awaited<ReturnType<typeof inspect>>;
  attempts: Attempt[];
  decisions: Record<Policy, Decision>;
};
export function forPolicies<T>(fn: (p: Policy) => T) {
  return Object.fromEntries(policies.map((p) => [p, fn(p)])) as Record<
    Policy,
    T
  >;
}
export function nextStage(s: Issue, attempts: Attempt[], benchmark: boolean) {
  if (!attempts.length) return { req: request(s, "patch") };
  const [patch, rewrite] = attempts;
  if (!rewrite && (benchmark || !patch.clean))
    return { req: request(s, "rewrite") };
  if (attempts.length === 2 && !patch.clean && !rewrite.clean) {
    const score = (a: Attempt) => a.visible.passed + a.probes.passed;
    const best = score(patch) >= score(rewrite) ? patch : rewrite;
    const failure = best.visible.first ?? best.probes.first;
    if (!failure) throw Error("Missing counterexample");
    return {
      req: request(s, "repair", { body: best.body, failure }),
      repairOf: best.stage,
    };
  }
  return null;
}

export async function evaluate(
  s: Issue,
  prior: Attempt[],
  benchmark: boolean,
  log: ResponseLog,
): Promise<Attempt> {
  const step = nextStage(s, prior, benchmark);
  if (!step) throw Error("Unexpected attempt");
  const response = responseOnly(log, step.req);
  const result = await inspect(s, response.body);
  return {
    stage: step.req.stage,
    ...(step.repairOf ? { repairOf: step.repairOf } : {}),
    ...response,
    ...result,
  };
}

export function route(attempts: Attempt[], p: Policy) {
  const [patch, rewrite, repair] = attempts;
  if (p === "small") return [patch];
  if (p === "large") return [rewrite];
  if (patch.clean) return [patch];
  if (p === "escalate" || rewrite.clean) return [patch, rewrite];
  return [patch, rewrite, repair];
}
// Lock every counterfactual route before evaluating ANY audit case.
export function lock(s: Issue, attempts: Attempt[], p: Policy): Plan {
  const used = route(attempts, p);
  const a = used.find((x) => x.clean);
  return {
    calls: used.length,
    selected: a?.stage ?? null,
    ...(a
      ? {
          seal: digest({
            policyVersion,
            suiteVersion,
            policy: p,
            contract: s,
            stage: a.stage,
            body: a.body,
            visible: a.visible,
            probes: a.probes,
          }),
        }
      : {}),
  };
}
export function decide(attempts: Attempt[], plan: Plan): Decision {
  if (!plan.selected) return { ...plan, outcome: "blocked" };
  const a = attempts.find((x) => x.stage === plan.selected);
  if (!a?.audit) throw Error("Missing sealed audit");
  return { ...plan, outcome: a.audit.first ? "audit-failed" : "review" };
}
export function approvalDigest(
  s: Issue,
  attempts: Attempt[],
  decision: Decision,
) {
  if (decision.outcome !== "review") throw Error("Candidate is not reviewable");
  return digest({
    suiteVersion,
    policyVersion,
    options,
    issue: s,
    attempts,
    decision,
    original: source(s, s.original),
    replacement: source(
      s,
      attempts.find((x) => x.stage === decision.selected)!.body,
    ),
  });
}

export async function reconstruct(
  s: Issue,
  logs: Attempt[],
  benchmark: boolean,
) {
  const attempts: Attempt[] = [];
  for (const log of logs) {
    const step = nextStage(s, attempts, benchmark);
    if (!step || log.stage !== step.req.stage)
      throw Error("Incorrect generation order");
    attempts.push(await evaluate(s, attempts, benchmark, log));
  }
  if (nextStage(s, attempts, benchmark)) throw Error("Missing generation");
  const plans = benchmark
    ? forPolicies((p) => lock(s, attempts, p))
    : { repair: lock(s, attempts, "repair") };
  for (const a of attempts) {
    if (Object.values(plans).some((p) => p.selected === a.stage))
      a.audit = await check(s, a.body, s.audit);
  }
  return { attempts, plans, decision: decide(attempts, plans.repair) };
}
