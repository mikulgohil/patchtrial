import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { digest } from "./contracts.ts";

const text = (path: string) => readFileSync(path, "utf8");
const hash = (input: string) =>
  "'sha256-" + createHash("sha256").update(input).digest("base64") + "'";
export function dataTag(id: string, record: unknown) {
  const escaped = JSON.stringify(record).replaceAll("<", "\\u003c");
  return (
    '<script type="application/json" id="' + id + '">' + escaped + "</script>"
  );
}
export function render() {
  const styles = text("web/style.css");
  const script = text("web/app.js") + "\n" + text("web/studio.js");
  const csp =
    "default-src 'none'; script-src " +
    hash(script) +
    "; style-src " +
    hash(styles) +
    "; base-uri 'none'; form-action 'none'; img-src data:";
  const data = Object.entries({
    evidence: "benchmark.json",
    reviewers: "reviewers-v1/results.json",
    team: "team.json",
    walkthrough: "walkthrough.json",
  })
    .map(([id, path]) => {
      const { hash: expected, ...payload } = JSON.parse(
        text("evidence/" + path),
      );
      if (expected !== digest(payload)) throw Error("Changed evidence: " + id);
      return dataTag(id, { ...payload, hash: expected });
    })
    .join("\n");
  const html = text("web/index.html")
    .replace(
      "<!--STYLE-->",
      () =>
        '<meta http-equiv="Content-Security-Policy" content="' +
        csp +
        '"><style>' +
        styles +
        "</style>",
    )
    .replace("<!--SCRIPT-->", () => "<script>" + script + "</script>")
    .replace("<!--DATA-->", () => data);
  return { html, csp };
}
export function build() {
  const { html } = render();
  mkdirSync("dist", { recursive: true });
  writeFileSync("dist/index.html", html);
  console.log("Offline explorer: dist/index.html");
}
export function serve(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid HTTP port");
  const host = "127.0.0.1:" + port;
  const { html, csp } = render();
  return createServer((req, res) => {
    if (
      req.headers.host !== host ||
      !["GET", "HEAD"].includes(req.method ?? "") ||
      !["/", "/index.html"].includes(req.url ?? "")
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": csp + "; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(html);
  }).listen(port, "127.0.0.1", () =>
    console.log("Read-only recorded evidence at http://" + host + "/"),
  );
}
