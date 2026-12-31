import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { z } from "zod";
import { RepositoryLab, repositoryActions, scan } from "../repo/service.ts";
import { ProjectError } from "../repo/snapshot.ts";
import { render } from "../explorer.ts";
import { inspect } from "../judge.ts";
import { validate, type Issue } from "../contracts.ts";
import { examples, models, profiles, Workspace } from "./workspace.ts";

const id = z.uuid();
const payload = z.discriminatedUnion("action", [
  ...repositoryActions,
  z.strictObject({ action: z.literal("init") }),
  z.strictObject({ action: z.literal("models") }),
  z.strictObject({ action: z.literal("history") }),
  z.strictObject({ action: z.literal("detail"), id }),
  z.strictObject({ action: z.literal("resume"), id }),
  z.strictObject({
    action: z.literal("validate"),
    issue: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    action: z.literal("check"),
    issue: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    action: z.literal("start"),
    issue: z.record(z.string(), z.unknown()),
    mode: z.enum(["repair", "review"]),
  }),
  z.strictObject({
    action: z.literal("decide"),
    id,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    decision: z.enum(["reject", "export"]),
    confirmed: z.literal(true),
  }),
]);

class HttpError extends Error {
  status: number;
  constructor(code: number, message: string) {
    super(message);
    this.status = code;
  }
}
async function parse(req: IncomingMessage) {
  const limit = 256 * 1024;
  if (req.headers["content-type"] !== "application/json")
    throw new HttpError(415, "Expected application/json");
  const chunks: Buffer[] = [];
  let bytes = 0;
  if (Number(req.headers["content-length"]) > limit)
    throw new HttpError(413, "Request too large");
  for await (const b of req) {
    bytes += b.length;
    if (bytes > limit) throw new HttpError(413, "Request too large");
    chunks.push(b);
  }
  try {
    return payload.parse(
      JSON.parse(
        new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)),
      ),
    );
  } catch {
    throw new HttpError(400, "Invalid request or missing confirmation");
  }
}

export function liveServer(ws: Workspace) {
  const lab = new RepositoryLab(ws);
  const token = randomBytes(32).toString("hex");
  const html = readFileSync("web/live/index.html", "utf8").replace(
    "{{token}}",
    token,
  );
  const replay = render();
  const assets = new Map(
    [
      ["/live.css", "web/live/style.css"],
      ["/live.js", "web/live/app.js"],
      ["/repo.js", "web/live/repo.js"],
    ].map(([url, path]) => [url, readFileSync(path)]),
  );
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  let checking = false;
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 8000 },
    async (req, res) => {
      const address = server.address();
      if (!address || typeof address === "string")
        return res.writeHead(503).end();
      const host = "127.0.0.1:" + address.port;
      const url = req.url ?? "";
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.setHeader("Referrer-Policy", "same-origin");
      res.setHeader(
        "Content-Security-Policy",
        url === "/recorded" ? replay.csp + "; frame-ancestors 'none'" : csp,
      );
      const json = (status: number, out: unknown) =>
        res
          .writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
          })
          .end(JSON.stringify(out));
      if (req.headers.host !== host)
        return json(403, { error: "Invalid host" });
      if (req.method === "GET") {
        if (url === "/" || url === "/recorded")
          return res
            .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            .end(url === "/" ? html : replay.html);
        if (assets.has(url))
          return res
            .writeHead(200, {
              "Content-Type": url.endsWith(".js")
                ? "text/javascript; charset=utf-8"
                : "text/css; charset=utf-8",
            })
            .end(assets.get(url));
      }
      if (req.method !== "POST" || url !== "/api")
        return json(404, { error: "Unknown route" });
      if (
        req.headers.origin !== "http://" + host ||
        req.headers["x-patchtrial-session"] !== token
      )
        return json(403, { error: "Session expired. Reload this page." });
      try {
        const p = await parse(req);
        switch (p.action) {
          case "repoScan":
            return json(200, scan(p.path));
          case "repoFile":
            return json(200, lab.file(p.path, p.key, p.file));
          case "repoHistory":
            return json(200, lab.history());
          case "repoDetail":
            return json(200, lab.detail(p.id));
          case "repoStart":
            return json(202, lab.start(p));
          case "repoStop":
            return json(200, lab.stop(p.id));
          case "repoDecide":
            return json(
              200,
              await lab.decide(p.id, p.digest, p.decision === "export"),
            );
          case "init":
            return json(200, { examples, profiles });
          case "models":
            return json(200, await models());
          case "history":
            return json(200, ws.history());
          case "detail":
            return json(200, ws.detail(p.id));
          case "resume":
            return json(202, ws.resume(p.id));
          case "start":
            return json(202, ws.start(p.issue as Issue, p.mode));
          case "decide":
            return json(
              200,
              await ws.decide(p.id, p.digest, p.decision === "export"),
            );
          case "validate":
            return json(200, validate(p.issue as Issue));
          case "check": {
            if (checking)
              throw new HttpError(409, "Another check is in progress");
            const s = validate(p.issue as Issue);
            checking = true;
            try {
              return json(200, await inspect(s, s.original));
            } finally {
              checking = false;
            }
          }
        }
      } catch (e) {
        if (e instanceof ProjectError)
          return json(/already|Stale|changed/.test(e.message) ? 409 : 400, {
            error: e.message,
          });
        if (e instanceof HttpError) return json(e.status, { error: e.message });
        const msg = e instanceof Error ? e.message : "";
        const safe =
          /^(Invalid |Unknown |Repeated |Review|Missing |Expected |Unexpected |Each split|Stale |Not a |A trial|Run already|A blind|No changes|Refusing |Unsafe )/.test(
            msg,
          );
        return json(/already|Stale/.test(msg) ? 409 : 400, {
          error: safe
            ? msg
            : "Could not complete this action. Check the local server and try again.",
        });
      }
    },
  );
  server.on("close", () => lab.active?.controller.abort());
  return server;
}
