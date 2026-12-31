import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";
import { Queue, ensureDirectory } from "../store.ts";
import { models, Workspace } from "./workspace.ts";
import { liveServer } from "./server.ts";

const port = Number(process.env.PATCHTRIAL_WEB_PORT ?? 4184);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw Error("Invalid workspace port");
ensureDirectory(".patchtrial");
const workspace = new Workspace(new Queue(".patchtrial/live"));
const server = liveServer(workspace);
let child: ChildProcess | undefined,
  home: string | undefined,
  closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  child?.kill("SIGTERM");
  if (child?.pid && child.exitCode === null && child.signalCode === null)
    await once(child, "exit").catch(() => {});
  if (home) rmSync(home, { recursive: true, force: true });
  await workspace.active;
  workspace.queue.db.close();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
async function startModels() {
  // Only an explicitly configured private cache starts a child service.
  const cache =
    process.env.PATCHTRIAL_MODELS ??
    (existsSync(".patchtrial/models-path")
      ? readFileSync(".patchtrial/models-path", "utf8").trim()
      : "");
  if (!cache || process.env.PATCHTRIAL_PORT) return;
  // Prevent a request falling back to another service while the child starts.
  process.env.PATCHTRIAL_PORT = "0";
  if (!existsSync(join(cache, "manifests"))) {
    console.error("Missing local model manifests");
    return;
  }
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw Error("No loopback port");
  probe.close();
  await once(probe, "close");
  if (closing) return;
  process.env.PATCHTRIAL_PORT = String(address.port);
  home = mkdtempSync(join(tmpdir(), "patchtrial-model-"));
  child = spawn("ollama", ["serve"], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      OLLAMA_HOST: "127.0.0.1:" + address.port,
      OLLAMA_MODELS: resolve(cache),
      OLLAMA_NO_CLOUD: "1",
      OLLAMA_NUM_PARALLEL: "1",
    },
    stdio: "ignore",
  });
  child.on("error", () =>
    console.error("Could not start Ollama. Check your local installation."),
  );
  for (
    let i = 0;
    i < 40 && !closing && child.pid && child.exitCode === null;
    i++
  ) {
    if ((await models()).online) return;
    await delay(200);
  }
}
try {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  console.log("PatchTrial workspace · http://127.0.0.1:" + port + "/");
  await startModels();
  if (!closing)
    console.log(
      (await models()).online
        ? "Ollama connected"
        : "Ollama unavailable. Local checks still work.",
    );
} catch (e) {
  console.error(e instanceof Error ? e.message : "Workspace unavailable");
  process.exitCode = 1;
  await shutdown();
}
