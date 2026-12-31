import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { resolve } from "node:path";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("MCP subprocess serves only recorded evidence in an empty working directory", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "trial-mcp-"));
  const client = new Client({ name: "public-replay-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("src/mcp.ts")],
      cwd,
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "compare-reviewed-results",
    "explain-run",
    "list-profiles",
  ]);
  assert(
    tools.every(
      (t) => t.annotations?.readOnlyHint && !t.annotations?.openWorldHint,
    ),
  );
  const call = (name: string, args = {}) =>
    client.callTool({ name, arguments: args });
  for (const [name, args, marker] of [
    ["list-profiles", {}, "boundary-reviewer"],
    ["compare-reviewed-results", { task: "rotation" }, "verified"],
    ["explain-run", { task: "parking" }, "250"],
    ["explain-run", { task: "courier" }, "blocked"],
  ] as const) {
    const out = await call(name, args);
    assert(!out.isError);
    assert(JSON.stringify(out.structuredContent).includes(marker));
  }
  for (const [name, args] of [
    ["list-profiles", { path: ".patchtrial" }],
    ["explain-run", { task: "../queue.db" }],
    ["compare-reviewed-results", { task: "parking", approve: true }],
  ] as const)
    assert((await call(name, args)).isError);
  assert.deepEqual(readdirSync(cwd), []);
});
