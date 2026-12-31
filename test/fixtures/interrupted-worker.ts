// Disposable child process for the recovery test. No model or network calls.
import { digest } from "../../src/contracts.ts";
import { defaults } from "../../src/models.ts";
import { Queue } from "../../src/store.ts";
import { work } from "../../src/worker.ts";

const [root, timestamp] = process.argv.slice(2);
if (!root || !timestamp)
  throw Error("Expected the temporary queue and test clock");
const queue = new Queue(root, () => Number(timestamp));
const lease = queue.claim()!;
await work(queue, lease, async (req) => {
  // Interrupt after the second reservation, before saving its response.
  if (req.stage === "rewrite") process.exit(23);
  return {
    model: defaults[req.stage],
    modelDigest: digest(defaults[req.stage]),
    runtime: "0.0.1",
    quantization: "fixture",
    body: "return n;",
    promptHash: digest(req),
    inputTokens: 4,
    outputTokens: 7,
    ms: 10,
    loadMs: 1,
  };
});
throw Error("Expected the rewrite stage to interrupt this process");
