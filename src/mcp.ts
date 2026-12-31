// Public, fixed files only. This process has no queue, model client or export tool.
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { digest, suite } from "./contracts.ts";
import type { Bundle } from "./evidence.ts";
import type { Comparison } from "./agentos/replay.ts";
import type { teamBundle } from "./agentos/workflow.ts";

function read<T>(file: string): T {
  const data = JSON.parse(
    readFileSync(new URL("../evidence/" + file, import.meta.url), "utf8"),
  );
  const { hash, ...payload } = data;
  if (hash !== digest(payload)) throw Error("Unexpected evidence checksum");
  return data;
}
const comparison = read<Comparison>("reviewers-v1/results.json");
const patch = read<Bundle>("benchmark.json");
const team = read<ReturnType<typeof teamBundle>>("team.json");
const task = z
  .enum(suite.map((s) => s.id) as [string, ...string[]])
  .describe("Synthetic task ID, for example parking or rotation.");
const metadata = {
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};
function reply(data: Record<string, unknown>) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}
function createServer() {
  const server = new McpServer({
    name: "patchtrial-mcp-server",
    version: "0.1.0",
  });
  server.registerTool(
    "list-profiles",
    {
      ...metadata,
      title: "Recorded profiles",
      description:
        "List the frozen public reviewer and repair profiles with their capabilities, instructions, digests and sources. No local overrides.",
      inputSchema: z.strictObject({}),
    },
    () =>
      reply({
        profiles: team.profiles.map((p) => ({
          ...p,
          enabledInDemo: p.version === 1,
        })),
        tasks: suite.map((s) => s.id),
      }),
  );
  server.registerTool(
    "compare-reviewed-results",
    {
      ...metadata,
      title: "Compare blind reviewers",
      description:
        "Compare exact results on 12 paired synthetic tasks. Optionally show verdicts and independently checked witnesses for both candidates on one task.",
      inputSchema: z.strictObject({ task: task.optional() }),
    },
    ({ task }) =>
      reply({
        model: comparison.manifest.model,
        summary: comparison.summary,
        scheduledPerArm: 24,
        ...(task
          ? {
              candidates: comparison.cases
                .filter((c) => c.issue.id === task)
                .map((c) => ({
                  faulty: c.faulty,
                  firstFailure: c.probes.first ?? null,
                  predictions: comparison.rows
                    .filter((r) => r.caseId === c.id)
                    .map(({ profileId, verdict, witness, witnessStatus }) => ({
                      profileId,
                      verdict,
                      witness,
                      witnessStatus,
                    })),
                })),
            }
          : {}),
      }),
  );
  server.registerTool(
    "explain-run",
    {
      ...metadata,
      title: "Explain a recorded decision",
      description:
        "Explain qualification, failures, audits and token counts on a public patch task or the paired courier demo. No arbitrary run IDs or files.",
      inputSchema: z.strictObject({
        task: z.union([task, z.literal("courier")]),
      }),
    },
    ({ task }) => {
      const describe = (a: Bundle["rows"][number]["attempts"][number]) => ({
        stage: a.stage,
        model: a.model,
        inputTokens: a.inputTokens,
        outputTokens: a.outputTokens,
        visible: a.visible,
        probes: a.probes,
        audit: a.audit ?? null,
      });
      if (task === "courier")
        return reply({
          traces: team.runs.map((r) => ({
            memory: r.memory,
            reviewer: r.reviewer.id,
            verdict: r.review.verdict,
            notes: r.notes.map((n) => n.id),
            attempts: r.attempts.map(describe),
            decision: r.decision,
          })),
        });
      const r = patch.rows.find((row) => row.issue.id === task)!;
      return reply({
        requirement: r.issue.requirement,
        original: r.original,
        attempts: r.attempts.map(describe),
        decisions: r.decisions,
      });
    },
  );
  return server;
}
await serveStdio(createServer);
