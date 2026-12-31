import { createHash } from "node:crypto";
import {
  readFileSync,
  readSync,
  lstatSync,
  realpathSync,
  openSync,
  closeSync,
  constants,
} from "node:fs";
import { resolve } from "node:path";
import { validText } from "../contracts.ts";
import type { Definition } from "./registry.ts";

const revision = "fd23acfd643df79c208da537d94a2ba7afc1fe6a";
const base =
  "https://github.com/msitarzewski/agency-agents/blob/" + revision + "/";
const gitBlob = "fb93291f4b94a8d5687aa1cc0d05741c3352dd22";
const licenseGitBlob = "3710b176c88358b2848672612f4dd7c1ade9372c";
function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}
function pinned(file: string, id: string) {
  const bytes = readFileSync(
    new URL("../../profiles/agency/" + file, import.meta.url),
  );
  const blob = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  if (blob !== id)
    throw Error("Pinned Agency Agents source or license changed");
  return bytes;
}

// Only this exact revision receives a hand-reviewed adaptation. Preserve its
// questions and priorities, but leave the response format to the experiment.
export function agencyDefinition(): Definition {
  const markdown = pinned("engineering-code-reviewer.md", gitBlob);
  const license = pinned("LICENSE", licenseGitBlob);
  const text = markdown.toString("utf8");
  const mission = text
    .split("## 🎯 Your Core Mission")[1]
    .split("## 🔧 Critical Rules")[0];
  const questions = mission
    .split("\n")
    .filter((s) => /^\d+\./.test(s))
    .map((s) => s.replaceAll("**", ""))
    .join("\n");
  return {
    id: "agency-code-reviewer",
    version: 1,
    name: "Agency Code Reviewer · adapted",
    purpose:
      "Apply the Code Reviewer checklist to a single JavaScript function.",
    role: "reviewer",
    capabilities: ["review", "code-review"],
    instruction: [
      "You are Code Reviewer. Give a thorough, constructive review. Focus on substantive issues and explain why they matter.",
      questions,
      "Prioritize broken contracts, missing error handling on critical paths, security flaws and data loss. Treat unclear logic, missing tests, unnecessary work and duplication as suggestions. Style preferences alone do not block a change.",
      "Be specific. Explain the highest-priority issue in one review. If intent is unclear, acknowledge uncertainty.",
    ].join("\n"),
    license: "MIT",
    source: {
      type: "agency-agents",
      url: base + "engineering/engineering-code-reviewer.md",
      revision,
      author: "Michael Sitarzewski",
      gitBlob,
      sha256: sha256(markdown),
      licenseUrl: base + "LICENSE",
      licenseGitBlob,
      licenseSha256: sha256(license),
      adaptation:
        "Retained the five mission questions. Condensed priorities and communication guidance for a single function. Removed persona history, style commentary and the Markdown review template. The shared JSON schema controls output.",
    },
  };
}

const limit = 32 * 1024;
function localBytes(path: string) {
  if (
    path.length > 220 ||
    !path.endsWith(".md") ||
    !path
      .split("/")
      .every(
        (part, i) =>
          (i === 0 && part === ".patchtrial") ||
          /^[a-zA-Z0-9][a-zA-Z0-9._ -]*$/.test(part),
      )
  )
    throw Error("Use a relative Markdown path inside the working directory");
  // Check directory components too. Open the final file without following links.
  if (realpathSync(path) !== resolve(path) || !lstatSync(path).isFile())
    throw Error("Expected a regular file without symlinks");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const data = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < data.length) {
      const n = readSync(fd, data, length, data.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length > limit) throw Error("Markdown exceeds 32 KiB");
    return data.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

// This is deliberately a flat text dialect. Never run a YAML loader, template
// engine, linked file or setup command from a profile.
export function importReviewer(path: string): Definition {
  const bytes = localBytes(path);
  const hash = sha256(bytes);
  const agency = agencyDefinition();
  if (hash === agency.source.sha256) return agency;
  const text = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .replaceAll("\r\n", "\n");
  if (
    !validText(text, limit) ||
    /[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)
  )
    throw Error("Invalid Markdown text");
  const parts = text.split(/^---$/m);
  if (parts.length !== 3 || parts[0] !== "")
    throw Error("Expected one front matter block");
  const fields = new Map<string, string>();
  for (const line of parts[1].slice(1, -1).split("\n")) {
    const match = /^(name|description|emoji|color|vibe): (.+)$/.exec(line);
    if (
      !match ||
      fields.has(match[1]) ||
      match[2].length > 360 ||
      /^[!&#*|\[\]{}>"'%@]/.test(match[2]) ||
      match[2].trim() !== match[2] ||
      match[2].includes(": ")
    )
      throw Error("Unsupported or duplicate metadata");
    fields.set(match[1], match[2]);
  }
  const name = fields.get("name"),
    purpose = fields.get("description");
  if (!name || !purpose || !/^[a-zA-Z][a-zA-Z0-9 -]{1,39}$/.test(name))
    throw Error("Expected name and description");
  const sections = parts[2]
    .split(/^## /m)
    .slice(1)
    .filter((s) => /^(Instructions|(?:🎯 )?Your Core Mission)\n/.test(s));
  if (sections.length !== 1)
    throw Error("Choose one Instructions or Your Core Mission section");
  const instruction = sections[0].split("\n").slice(1).join("\n").trim();
  if (
    !validText(instruction, 1800) ||
    /[\x60<>]|~~~|\b(shell|bash|zsh|commands?|tools?|execute|exec|filesystem|write_file|webhook)\b/i.test(
      instruction,
    )
  )
    throw Error(
      "Use plain reviewer instructions without tool or command requests",
    );
  return {
    id: "local-" + name.toLowerCase().replace(/[ -]+/g, "-"),
    version: 1,
    name,
    purpose,
    instruction,
    role: "reviewer",
    capabilities: ["review"],
    source: { type: "local-markdown", sha256: hash },
    license: "Local review only",
  };
}
