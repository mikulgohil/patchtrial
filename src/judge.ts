import { Worker } from "node:worker_threads";
import {
  maxBody,
  source,
  validText,
  type Check,
  type Issue,
} from "./contracts.ts";

type Actual = number | string;
export type Failure = Check & { actual: Actual };
export type Verdict = { count: number; passed: number; first?: Failure };
const groupDeadline = 3000;

// Send only source and arguments across the worker boundary. Even syntax checks
// run there so a pathological parse cannot block the lease heartbeat.
async function evaluate(
  s: Issue,
  body: string,
  checks: Check[],
  deadline: number,
): Promise<Actual[]> {
  const fail = (reason: string) => checks.map(() => reason);
  if (!validText(body, maxBody)) return fail("Invalid body");
  const worker = new Worker(new URL("./guest.ts", import.meta.url), {
    workerData: { code: source(s, body), inputs: checks.map((c) => c.args) },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Actual[]>((resolve, reject) => {
      timer = setTimeout(() => resolve(fail("Worker timeout")), deadline);
      worker.once("error", reject);
      worker.once("exit", () =>
        reject(Error("Verifier exited without a result")),
      );
      worker.once("message", (rows: Actual[]) => {
        if (!Array.isArray(rows) || rows.length !== checks.length)
          reject(Error("Incomplete verifier response"));
        else resolve(rows);
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

function summarize(checks: Check[], rows: Actual[]): Verdict {
  const v: Verdict = { passed: 0, count: checks.length };
  for (const [index, c] of checks.entries()) {
    const actual = rows[index];
    if (actual === c.expected) v.passed++;
    else v.first ??= { ...c, actual };
  }
  return v;
}

export async function check(
  s: Issue,
  body: string,
  checks: Check[],
  deadline = groupDeadline,
): Promise<Verdict> {
  return summarize(
    checks,
    await evaluate(s, body, checks, Math.min(deadline, groupDeadline)),
  );
}
export async function inspect(s: Issue, body: string) {
  const rows = await evaluate(
    s,
    body,
    [...s.visible, ...s.probes],
    groupDeadline,
  );
  const visible = summarize(s.visible, rows);
  const probes = summarize(s.probes, rows.slice(s.visible.length));
  return { visible, probes, clean: !visible.first && !probes.first };
}
