import { execFileSync } from "node:child_process";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { digest } from "../contracts.ts";

export class ProjectError extends Error {}
export function requireProject(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ProjectError(message);
}
export function temporary() {
  return realpathSync(mkdtempSync(join(tmpdir(), "patchtrial-project-")));
}
export function cleanup(folder: string) {
  rmSync(folder, { recursive: true, force: true });
}
function git(cwd: string, args: string[], patch?: string) {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      input: patch,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_CEILING_DIRECTORIES: realpathSync(tmpdir()),
        LC_ALL: "C",
      },
    },
  );
}
const ignored =
  /(^|\/)(?:\.|venv\/|__pycache__\/|node_modules\/|build\/|dist\/|vendor\/|site-packages\/|migrations\/.*\.pyc$)|(?:^|[\/._-])(?:secrets?|credentials?|tokens?|passwords?|private[-_]key|id_rsa|auth[-_]keys?)(?:[\/._-]|$)|\.(pem|key|p12|pfx|jks|sqlite3?|db|env|pyc|pyo|so|dylib|exe|zip|tar|gz|whl|pdf|png|jpe?g|gif|webp|mp[34]|mov|lock)$/i;
const source = /\.py$/i;
const testPath =
  /(^|\/)(tests?|testing|__tests__)(\/|$)|(^|\/)(test[^/]*|[^/]*_test|conftest|setup|noxfile|manage|wsgi|asgi)\.py$|(^|\/)migrations\//i;
const protectedText =
  /-----BEGIN [\w ]*PRIVATE KEY-----|(?:^|\n)\s*(?:[\w-]*_)?(?:API_KEY|PASSWORD|SECRET|ACCESS_TOKEN|PRIVATE_KEY)\s*[:=]\s*["'][^"'\n]{8,}["']|(?:gh[pousr]_\w{30,}|AKIA[A-Z0-9]{16}|sk-[\w-]{28,})/i;
const unsafe = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd\\]/;
export const safeText = (s: string) =>
  !protectedText.test(s) &&
  !/[\0\u202a-\u202e\u2066-\u2069]/.test(s) &&
  s.isWellFormed();
function safePath(file: string) {
  return (
    !isAbsolute(file) &&
    !unsafe.test(file) &&
    file
      .split("/")
      .every(
        (x) => !!x && x !== "." && x !== ".." && x.toLowerCase() !== ".git",
      )
  );
}
export type Snapshot = {
  path: string;
  name: string;
  prefix: string;
  head: string;
  key: string;
  files: Map<string, Buffer>;
  sources: string[];
  tests: string[];
  omitted: number;
  changed: number;
};
export function snapshot(path: string): Snapshot {
  requireProject(
    isAbsolute(path) && !unsafe.test(path),
    "Enter an absolute folder path.",
  );
  let root: string, head: string, prefix: string, entries: string[];
  try {
    root = realpathSync(path);
    const top = realpathSync(
      git(root, ["rev-parse", "--show-toplevel"]).trimEnd(),
    );
    prefix = relative(top, root);
    head = git(root, ["rev-parse", "--verify", "HEAD"]).trim();
    entries = git(root, ["ls-files", "--stage", "-z", "--", "."])
      .split("\0")
      .filter(Boolean);
  } catch {
    throw new ProjectError(
      "Open a local Git working directory with at least one commit.",
    );
  }
  requireProject(!prefix || safePath(prefix), "Invalid repository path.");
  requireProject(
    entries.length <= 30000,
    "Select a smaller project subdirectory (30,000 tracked paths maximum).",
  );
  const files = new Map<string, Buffer>(),
    sources: string[] = [],
    tests: string[] = [],
    seen = new Set<string>();
  let omitted = 0,
    changed = 0,
    size = 0;
  const hash = createHash("sha256");
  for (const entry of entries) {
    const parts = /^(\d+) ([a-f0-9]+) (\d+)\t([\s\S]+)$/.exec(entry);
    requireProject(
      parts && parts[3] === "0",
      "Resolve Git index conflicts before starting.",
    );
    const [, mode, oid, , file] = parts;
    if (
      !safePath(file) ||
      ignored.test(file) ||
      !["100644", "100755"].includes(mode)
    ) {
      omitted++;
      continue;
    }
    const location = join(root, file);
    const stat = lstatSync(location, { throwIfNoEntry: false });
    if (!stat) {
      omitted++;
      continue;
    }
    requireProject(
      stat.isFile() && realpathSync(location) === location,
      "Tracked files must be regular files inside the selected directory.",
    );
    if (stat.size > 1024 * 1024 && !source.test(file)) {
      omitted++;
      continue;
    }
    requireProject(
      stat.size <= 1024 * 1024,
      "A Python file exceeds 1 MiB. Select a smaller project.",
    );
    const fd = openSync(location, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      const info = fstatSync(fd);
      requireProject(
        info.dev === stat.dev &&
          info.ino === stat.ino &&
          info.size === stat.size,
        "Project changed while reading.",
      );
      bytes = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    const text = bytes.toString("utf8");
    if (!safeText(text) || !Buffer.from(text).equals(bytes)) {
      if (source.test(file))
        throw new ProjectError(
          "A tracked Python file has unsupported text or a possible embedded credential. Remove it before running.",
        );
      omitted++;
      continue;
    }
    const key = file.normalize("NFC").toLowerCase();
    requireProject(
      !seen.has(key),
      "File names collide on a case-insensitive disk.",
    );
    seen.add(key);
    size += bytes.length;
    requireProject(
      size <= 48 * 1024 * 1024 && files.size < 12000,
      "Select a smaller project directory (48 MiB, 12,000 text files maximum).",
    );
    const blob = createHash(oid.length === 64 ? "sha256" : "sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    if (blob !== oid) changed++;
    hash.update(JSON.stringify([file, mode, oid, blob]));
    files.set(file, bytes);
    if (source.test(file)) {
      if (!testPath.test(file)) sources.push(file);
      if (/(^|\/)(test[^/]*|[^/]*_test)\.py$/.test(file)) tests.push(file);
    }
  }
  requireProject(
    sources.length,
    "No editable tracked Python source files found. Select the project directory or add the files to Git.",
  );
  const key = digest({ root, head, prefix, files: hash.digest("hex") });
  return {
    path: root,
    name: basename(root),
    prefix,
    head,
    key,
    files,
    sources,
    tests,
    omitted,
    changed,
  };
}
export function writeTree(root: string, files: Map<string, Buffer>) {
  for (const [file, bytes] of files) {
    requireProject(safePath(file), "Unsafe file path");
    const dest = join(root, file);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    writeFileSync(dest, bytes, { flag: "wx", mode: 0o600 });
  }
}
export type Edit = { file: string; before: string; after: string };
export function applyEdits(s: Snapshot, allowed: string[], edits: Edit[]) {
  const files = new Map(s.files),
    touched = new Set<string>();
  requireProject(
    edits.length > 0 && edits.length <= 12,
    "Provide 1–12 exact replacements.",
  );
  for (const { file, before, after } of edits) {
    requireProject(
      s.sources.includes(file) && (!allowed.length || allowed.includes(file)),
      "Only selected Python source files can be edited.",
    );
    const old = files.get(file)!.toString();
    requireProject(
      before.trim() &&
        before !== after &&
        safeText(after) &&
        before.length <= 12000 &&
        after.length <= 12000,
      "Invalid, unchanged or oversized replacement.",
    );
    const offset = old.indexOf(before);
    requireProject(
      offset >= 0 && old.indexOf(before, offset + 1) < 0,
      "The original text must occur exactly once in " + file + ".",
    );
    const next =
      old.slice(0, offset) + after + old.slice(offset + before.length);
    requireProject(
      safeText(next) && next.trim() && Buffer.byteLength(next) <= 1024 * 1024,
      "Invalid replacement text.",
    );
    files.set(file, Buffer.from(next));
    touched.add(file);
  }
  const paths = [...touched]
    .filter((f) => !files.get(f)!.equals(s.files.get(f)!))
    .sort();
  requireProject(
    paths.length > 0 && paths.length <= 6,
    "Change between one and six Python files.",
  );
  return { files, paths };
}
export function checkedDiff(
  s: Snapshot,
  files: Map<string, Buffer>,
  paths: string[],
) {
  const tmp = temporary();
  try {
    const entries = (map: Map<string, Buffer>) =>
      new Map(paths.map((f) => [join(s.prefix, f), map.get(f)!]));
    writeTree(join(tmp, "a"), entries(s.files));
    writeTree(join(tmp, "b"), entries(files));
    let patch = "";
    try {
      git(tmp, [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--no-prefix",
        "--no-color",
        "--",
        "a",
        "b",
      ]);
    } catch (e) {
      const failure = e as { status: number; stdout: string };
      if (failure.status !== 1) throw e;
      patch = failure.stdout;
    }
    requireProject(
      patch && Buffer.byteLength(patch) <= 128 * 1024,
      "The patch is empty or exceeds 128 KiB.",
    );
    const root = join(tmp, "a");
    git(root, ["apply", "--check", "--whitespace=nowarn", "-"], patch);
    git(root, ["apply", "--whitespace=nowarn", "-"], patch);
    for (const [file, bytes] of entries(files))
      requireProject(
        readFileSync(join(root, file)).equals(bytes),
        "Patch bytes changed.",
      );
    return patch;
  } catch (e) {
    if (e instanceof ProjectError) throw e;
    throw new ProjectError("Git could not validate the proposed patch.");
  } finally {
    cleanup(tmp);
  }
}
