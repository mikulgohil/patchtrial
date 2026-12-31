import { digest, signature, type Issue } from "./contracts.ts";
import type { Failure } from "./judge.ts";

export type Stage = "patch" | "rewrite" | "repair";
export type Request = { stage: Stage; system: string; prompt: string };
export type ResponseLog = {
  model: string;
  modelDigest: string;
  quantization: string;
  runtime: string;
  body: string;
  promptHash: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  loadMs: number;
  invalid?: string;
  rejectedText?: string;
};
export type Provider = (
  req: Request,
  signal: AbortSignal,
) => Promise<ResponseLog>;

export function request(
  s: Issue,
  stage: Stage,
  feedback?: { body: string; failure: Failure },
): Request {
  const role = {
    patch:
      "Fix the bug with a minimal change to the existing JavaScript implementation.",
    rewrite:
      "Implement the requirement from scratch in JavaScript. Consider boundaries, caps and rounding.",
    repair:
      "Fix this rejected JavaScript solution. Use the failed example to infer the general bug. Avoid hard-coding examples.",
  }[stage];
  const system =
    role +
    " Return a JSON object with a body string. Include only executable JavaScript statements inside the function body. Always return a number. No function declaration or markdown.";
  const prompt = [
    s.requirement,
    signature(s) + " { /* your body */ }",
    stage === "rewrite"
      ? ""
      : "Current body:\n" + (feedback?.body ?? s.original),
    "Examples:\n" +
      s.visible
        .map((x) => "solve(" + x.args.join(", ") + ") = " + x.expected)
        .join("\n"),
    feedback
      ? "Failed check: " +
        JSON.stringify({
          args: feedback.failure.args,
          expected: feedback.failure.expected,
          actual: feedback.failure.actual,
        })
      : "",
    'Output form: {"body":"return ...;"}',
  ]
    .filter(Boolean)
    .join("\n\n");
  return { stage, system, prompt };
}

export const defaults = {
  patch: "qwen2.5-coder:0.5b",
  rewrite: "qwen2.5-coder:1.5b",
  repair: "qwen2.5-coder:1.5b",
};
export const options = {
  temperature: 0,
  seed: 27,
  num_ctx: 4096,
  num_predict: 320,
};
export function endpoint() {
  const port = Number(process.env.PATCHTRIAL_PORT ?? 11434);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid local model port");
  return "http://127.0.0.1:" + port;
}
export function decode(text: string, truncated: boolean) {
  if (!truncated) {
    try {
      const obj = JSON.parse(text);
      if (
        obj &&
        Object.keys(obj).length === 1 &&
        typeof obj.body === "string" &&
        obj.body.length <= 3000 &&
        obj.body.trim() &&
        obj.body.isWellFormed()
      )
        return { body: obj.body };
    } catch {
      /* Preserve malformed completions as measured failures. */
    }
  }
  return {
    body: "",
    invalid: truncated ? "Token limit reached" : "Invalid body JSON",
    rejectedText: text,
  };
}
export function responseOnly(log: ResponseLog, req: Request): ResponseLog {
  const {
    model,
    modelDigest,
    quantization,
    runtime,
    body,
    promptHash,
    inputTokens,
    outputTokens,
    ms,
    loadMs,
    invalid,
    rejectedText,
  } = log;
  if (
    model !== defaults[req.stage] ||
    promptHash !== digest(req) ||
    !/^[0-9a-f]{64}$/.test(modelDigest) ||
    !/^[A-Za-z0-9_.-]{1,32}$/.test(quantization) ||
    !/^\d+\.\d+\.\d+([.-][a-zA-Z0-9.-]+)?$/.test(runtime) ||
    ![ms, loadMs, inputTokens, outputTokens].every(
      (v) => Number.isSafeInteger(v) && v >= 0,
    ) ||
    inputTokens === 0 ||
    outputTokens === 0 ||
    outputTokens > options.num_predict ||
    typeof body !== "string" ||
    body.length > 3000 ||
    !body.isWellFormed()
  )
    throw Error("Inconsistent provider response");
  if (invalid) {
    if (
      body ||
      typeof rejectedText !== "string" ||
      decode(rejectedText, invalid === "Token limit reached").invalid !==
        invalid
    )
      throw Error("Inconsistent rejected response");
  } else if (!body.trim()) throw Error("Missing candidate body");
  return {
    model,
    modelDigest,
    quantization,
    runtime,
    body,
    promptHash,
    inputTokens,
    outputTokens,
    ms,
    loadMs,
    ...(invalid ? { invalid, rejectedText } : {}),
  };
}
type Tags = {
  models: {
    name: string;
    digest: string;
    details: { quantization_level: string };
  }[];
};
export async function boundedJSON<T>(res: Response): Promise<T> {
  if (!res.body) throw Error("Empty provider response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw Error("Oversized provider response");
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)),
  ) as T;
}
export async function chat(
  model: string,
  req: Pick<Request, "system" | "prompt">,
  format: object,
  signal: AbortSignal,
  pinned?: string,
) {
  const started = performance.now();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  async function api<T>(route: string, data?: object): Promise<T> {
    const res = await fetch(endpoint() + "/api/" + route, {
      redirect: "error",
      signal: timeout,
      ...(data
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }
        : {}),
    });
    if (!res.ok)
      throw Error("Local Ollama " + route + " returned " + res.status);
    return boundedJSON<T>(res);
  }
  const lookup = async () =>
    (await api<Tags>("tags")).models.find((m) => m.name === model);
  const info = await lookup();
  if (!info) throw Error("Missing model. Run ollama pull " + model);
  if (pinned && info.digest !== pinned) throw Error("Model digest mismatch");
  const { version } = await api<{ version: string }>("version");
  const out = await api<{
    model: string;
    done: boolean;
    done_reason: string;
    message: { role: string; content: string };
    prompt_eval_count: number;
    eval_count: number;
    total_duration: number;
    load_duration: number;
  }>("chat", {
    model,
    stream: false,
    format,
    messages: [
      { role: "system", content: req.system },
      { role: "user", content: req.prompt },
    ],
    options,
  });
  if (
    out.model !== model ||
    out.done !== true ||
    out.message.role !== "assistant" ||
    typeof out.message.content !== "string" ||
    !["length", "stop"].includes(out.done_reason) ||
    (await lookup())?.digest !== info.digest
  )
    throw Error("Model changed or incomplete Ollama response");
  return {
    model,
    modelDigest: info.digest,
    quantization: info.details.quantization_level,
    runtime: version,
    raw: out.message.content,
    truncated: out.done_reason === "length",
    inputTokens: out.prompt_eval_count,
    outputTokens: out.eval_count,
    ms: Math.round(out.total_duration / 1e6),
    loadMs: Math.round(out.load_duration / 1e6),
    wallMs: Math.round(performance.now() - started),
  };
}
export const generate: Provider = async (req, signal) => {
  const { raw, truncated, wallMs, ...metrics } = await chat(
    defaults[req.stage],
    req,
    {
      type: "object",
      properties: { body: { type: "string" } },
      required: ["body"],
      additionalProperties: false,
    },
    signal,
  );
  return responseOnly(
    { ...metrics, ...decode(raw, truncated), promptHash: digest(req) },
    req,
  );
};
