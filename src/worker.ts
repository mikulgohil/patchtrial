import { check } from "./judge.ts";
import { generate, responseOnly, type Provider } from "./models.ts";
import {
  approvalDigest,
  decide,
  evaluate,
  forPolicies,
  lock,
  nextStage,
} from "./policy.ts";
import { leaseMs, Queue, type Lease } from "./store.ts";

export async function work(
  queue: Queue,
  lease: Lease,
  provider: Provider = generate,
) {
  const cancelled = new AbortController();
  const heartbeat = setInterval(() => {
    try {
      queue.renew(lease);
    } catch (e) {
      cancelled.abort(e);
    }
  }, leaseMs / 3);
  try {
    let r = queue.renew(lease);
    const benchmark = r.batch !== null;
    while (!r.plans) {
      const step = nextStage(r.issue, r.attempts, benchmark);
      if (!step) {
        r = queue.update(lease, "sealed", (run) => {
          run.plans = benchmark
            ? forPolicies((p) => lock(run.issue, run.attempts, p))
            : { repair: lock(run.issue, run.attempts, "repair") };
        });
        break;
      }
      if (!r.pending) {
        queue.reserve(lease, step.req.stage);
        const signal = AbortSignal.any([
          cancelled.signal,
          AbortSignal.timeout(Math.max(1, r.deadline - queue.now())),
        ]);
        const response = responseOnly(
          await provider(step.req, signal),
          step.req,
        );
        signal.throwIfAborted();
        r = queue.update(
          lease,
          "generated",
          (run) => {
            run.pending = response;
          },
          step.req.stage,
        );
      }
      const a = await evaluate(r.issue, r.attempts, benchmark, r.pending!);
      r = queue.update(
        lease,
        "tested",
        (run) => {
          run.attempts.push(a);
          delete run.pending;
        },
        a.stage,
      );
    }
    for (const [i, a] of r.attempts.entries()) {
      if (
        a.audit ||
        !Object.values(r.plans!).some((plan) => plan.selected === a.stage)
      )
        continue;
      const verdict = await check(r.issue, a.body, r.issue.audit);
      r = queue.update(
        lease,
        "audited",
        (run) => {
          run.attempts[i].audit = verdict;
        },
        a.stage,
      );
    }
    const decision = decide(r.attempts, r.plans!.repair!);
    return queue.update(
      lease,
      "decided",
      (run) => {
        run.decision = decision;
        if (decision.outcome === "review") {
          run.status = "awaiting review";
          run.reason = "All splits passed. Human decision required.";
          run.review = approvalDigest(run.issue, run.attempts, decision);
        } else {
          run.status = "blocked";
          run.reason = decision.selected
            ? "Selected candidate failed audit"
            : "No qualifying candidate";
        }
      },
      decision.outcome,
    );
  } catch (e) {
    return queue.update(lease, "failed", (run) => {
      run.status = "failed";
      run.reason = e instanceof Error ? e.message : "Worker failure";
      if (run.reason === "fetch failed")
        run.reason =
          "Local Ollama unavailable. Check the service and PATCHTRIAL_PORT.";
    });
  } finally {
    clearInterval(heartbeat);
  }
}
