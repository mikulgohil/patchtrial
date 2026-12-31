import { spawn } from "node:child_process";
import {
  existsSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import {
  temporary,
  cleanup,
  ProjectError,
  requireProject,
  writeTree,
  type Snapshot,
} from "./snapshot.ts";
import { digest } from "../contracts.ts";

export type Runner = "unittest" | "pytest";
const harness = readFileSync(new URL("./runner.py", import.meta.url));
const profile = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-exec (literal (param "EXE")))
(allow file-read* (literal (param "EXE")) (subpath (param "ROOT")) (subpath (param "RUNTIME"))
 (subpath (param "PACKAGES")) (subpath "/System/Library") (subpath "/usr/lib")
 (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/private/etc/localtime")
 (regex #"^/(opt/homebrew|usr/local)/(Cellar|opt)/.*/lib/[^/]+[.]dylib$"))
(allow file-write* (subpath (param "SCRATCH")) (literal "/dev/null"))
(allow sysctl-read)
(allow file-read-metadata)
(allow signal (target self))`;

export function runtime(root: string) {
  requireProject(
    process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"),
    "Python trials require the macOS sandbox on this machine.",
  );
  const environment = join(root, ".venv");
  const selected =
    process.env.PATCHTRIAL_PYTHON ||
    [
      join(environment, "bin/python"),
      "/opt/homebrew/bin/python3",
      "/usr/local/bin/python3",
    ].find((p) => existsSync(p));
  requireProject(
    selected && existsSync(selected),
    "Install Python 3.10+ or specify PATCHTRIAL_PYTHON.",
  );
  const resolved = realpathSync(selected);
  const version = resolved.match(/\/bin\/python(3\.\d+)$/)?.[1];
  requireProject(
    version && Number(version.slice(2)) >= 10,
    "Use a versioned Python 3.10+ interpreter or a symlink-based .venv.",
  );
  const base = dirname(dirname(resolved));
  requireProject(
    base !== "/" &&
      base !== "/usr" &&
      base !== "/usr/local" &&
      base !== "/opt/homebrew" &&
      base !== root &&
      !base.startsWith(root + "/") &&
      !root.startsWith(base + "/") &&
      existsSync(
        join(base, "lib", "python" + version, "encodings/__init__.py"),
      ),
    "Select a dedicated Python installation outside the project.",
  );
  const framework = join(base, "Resources/Python.app/Contents/MacOS/Python");
  const exe = existsSync(framework) ? realpathSync(framework) : resolved;
  const packagesPath = join(
    dirname(dirname(resolve(selected))),
    "lib",
    "python" + version,
    "site-packages",
  );
  const packages = existsSync(packagesPath) ? realpathSync(packagesPath) : "";
  if (packages)
    requireProject(
      packagesPath === packages && packages.endsWith("/site-packages"),
      "Use a local virtual environment without linked package directories.",
    );
  const info = lstatSync(exe);
  const pytest = !!packages && existsSync(join(packages, "pytest/__init__.py"));
  return {
    base,
    exe,
    packages,
    version,
    pytest,
    key: digest({
      exe,
      version,
      packages,
      modified: info.mtimeMs,
      harness: digest(harness.toString()),
      profile,
    }),
  };
}
export type Python = ReturnType<typeof runtime>;
const summary = z.strictObject({
  count: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  identity: z.string().regex(/^[0-9a-f]{64}$/),
  failures: z.array(z.string().max(1000)).max(20),
});
export type TestReport = z.infer<typeof summary> & {
  output: string;
  ms: number;
  passed: boolean;
};
export function scrub(s: string) {
  return s
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/[\0\u202a-\u202e\u2066-\u2069]/g, "")
    .split("\n")
    .map((line) =>
      /(secret|password|access[_-]?token|api[_-]?key|authorization:|private key|gh[pousr]_\w{25}|sk-[\w-]{24})/i.test(
        line,
      )
        ? "[redacted]"
        : line,
    )
    .join("\n");
}

export async function verify(
  files: Snapshot["files"],
  python: Python,
  runner: Runner,
  signal: AbortSignal,
): Promise<TestReport> {
  signal.throwIfAborted();
  requireProject(
    runner !== "pytest" || python.pytest,
    "pytest is missing. Use a project .venv containing pytest or choose unittest.",
  );
  const root = temporary();
  try {
    const cwd = join(root, "project"),
      scratch = join(root, "tmp"),
      launcher = join(root, "runner.py");
    mkdirSync(scratch, { mode: 0o700 });
    writeFileSync(launcher, harness, { flag: "wx" });
    writeTree(cwd, files);
    const defs = {
      ROOT: root,
      EXE: python.exe,
      RUNTIME: python.base,
      PACKAGES: python.packages || scratch,
      SCRATCH: scratch,
    };
    const args = Object.entries(defs).flatMap(([k, v]) => ["-D", k + "=" + v]);
    const started = Date.now();
    const { code, log } = await new Promise<{
      code: number | null;
      log: string;
    }>((resolve, reject) => {
      const child = spawn(
        "/usr/bin/sandbox-exec",
        [
          ...args,
          "-p",
          profile,
          python.exe,
          "-BIS",
          launcher,
          runner,
          python.packages,
        ],
        {
          cwd,
          env: {
            TMPDIR: scratch,
            HOME: scratch,
            LANG: "en_US.UTF-8",
            PYTEST_DISABLE_PLUGIN_AUTOLOAD: "1",
          },
          stdio: ["ignore", "pipe", "pipe"],
          signal,
        },
      );
      let size = 0,
        overflow = false,
        expired = false;
      const out: Buffer[] = [],
        err: Buffer[] = [];
      const timer = setTimeout(() => {
        expired = true;
        child.kill("SIGKILL");
      }, 60000);
      const append = (list: Buffer[]) => (data: Buffer) => {
        size += data.length;
        if (size > 1024 * 1024) {
          overflow = true;
          child.kill("SIGKILL");
        } else list.push(data);
      };
      child.stdout.on("data", append(out));
      child.stderr.on("data", append(err));
      child.once("error", () => {
        clearTimeout(timer);
        child.kill("SIGKILL");
        reject(new ProjectError("Test runner stopped or could not start."));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (expired || overflow)
          reject(
            new ProjectError(
              expired
                ? "Tests exceeded 60 seconds."
                : "Test output exceeded 1 MiB.",
            ),
          );
        else
          resolve({
            code,
            log:
              Buffer.concat(err).toString() +
              "\n" +
              Buffer.concat(out).toString(),
          });
      });
    });
    const marker = "\nPATCHTRIAL-RESULT ";
    const at = log.lastIndexOf(marker);
    const output = scrub(
      (at < 0 ? log : log.slice(0, at))
        .replaceAll(root, "<sandbox>")
        .replaceAll(python.base, "<python>")
        .replaceAll(python.packages || root, "<packages>"),
    )
      .trim()
      .slice(-12000);
    let report;
    try {
      if (at >= 0)
        report = summary.parse(JSON.parse(log.slice(at + marker.length)));
    } catch {
      throw new ProjectError("Invalid Python test report.");
    }
    requireProject(
      report,
      "Sandbox returned no test report. " + output.slice(-900),
    );
    requireProject(
      report.count > report.skipped &&
        report.errors === 0 &&
        code === (report.failed ? 1 : 0),
      "No runnable suite, import error or test setup failure. " +
        output.slice(-1200),
    );
    return {
      ...report,
      failures: report.failures.map(scrub),
      output,
      ms: Date.now() - started,
      passed: code === 0 && report.failed === 0,
    };
  } finally {
    cleanup(root);
  }
}
