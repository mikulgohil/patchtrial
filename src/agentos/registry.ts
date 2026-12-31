import { lstatSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest, validText } from "../contracts.ts";
import { agencyDefinition, importReviewer } from "./importer.ts";
export type Definition = {
  id: string;
  version: number;
  name: string;
  purpose: string;
  role: "reviewer" | "repair";
  capabilities: string[];
  instruction: string;
  license: string;
  parent?: number;
  source: {
    type: string;
    url?: string;
    revision?: string;
    author?: string;
    gitBlob?: string;
    sha256?: string;
    licenseUrl?: string;
    licenseGitBlob?: string;
    licenseSha256?: string;
    adaptation?: string;
  };
};
export type Profile = Definition & { digest: string };

const pins = {
  builtins: "20a6b449cfa733445ffc733e821fdd61d5cc76b8866dc2358494b2194f4719c6",
  revisions: "1b5735b236d4c533ec77fbbc3822379ad8e654cb93f76a9ea28e7c8c2943aa19",
};
function verify(profile: Profile): Profile {
  const { digest: expected, ...body } = profile;
  if (digest(body) !== expected) throw Error("Changed profile digest");
  if (
    !validText(body.instruction, 2400) ||
    !validText(body.purpose, 360) ||
    !validText(body.name, 64) ||
    !/^[a-z][a-z0-9-]{1,49}$/.test(body.id) ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1 ||
    body.parent !== (body.version === 1 ? undefined : body.version - 1)
  )
    throw Error("Invalid profile");
  Object.freeze(profile.source);
  Object.freeze(profile.capabilities);
  return Object.freeze(profile);
}
function publicProfiles(key: keyof typeof pins): Profile[] {
  const profiles: Profile[] = JSON.parse(
    readFileSync(
      new URL("../../profiles/" + key + ".json", import.meta.url),
      "utf8",
    ),
  );
  if (digest(profiles) !== pins[key]) throw Error("Changed public profiles");
  return profiles.map(verify);
}
export function builtins(): Profile[] {
  const profiles = publicProfiles("builtins");
  if (profiles[1].digest !== digest(agencyDefinition()))
    throw Error("Agency adaptation mismatch");
  return profiles;
}
export function revisions(): Profile[] {
  return publicProfiles("revisions");
}

function find(list: Profile[], id: string, v: number) {
  const profile = list.find((p) => p.id === id && p.version === v);
  if (!profile) throw Error("Unknown profile or version");
  return profile;
}

// Public versions are immutable. The local store contains operator activations
// and private Markdown imports only. Preview and offline replay never create it.
type Catalog = { all: Profile[]; active: Map<string, string> };
function catalog(db?: DatabaseSync): Catalog {
  const initial = builtins();
  const all = [...initial, ...revisions()];
  const active = new Map(initial.map((p) => [p.id, p.digest]));
  if (db) {
    for (const row of db
      .prepare("SELECT * FROM definitions ORDER BY version")
      .all()) {
      const p = verify(JSON.parse(String(row.body)));
      if (
        p.id !== row.id ||
        p.version !== row.version ||
        p.digest !== row.digest ||
        !p.id.startsWith("local-") ||
        p.role !== "reviewer" ||
        p.source.type !== "local-markdown" ||
        !p.source.sha256 ||
        !/^[0-9a-f]{64}$/.test(p.source.sha256) ||
        digest(p.capabilities) !== digest(["review"])
      )
        throw Error("Invalid local reviewer");
      if (p.parent) find(all, p.id, p.parent);
      all.push(p);
    }
    for (const row of db.prepare("SELECT * FROM activation").all()) {
      const p = find(all, String(row.id), Number(row.version));
      if (p.digest !== row.digest) throw Error("Changed active profile");
      active.set(p.id, p.digest);
    }
  }
  return { all, active };
}
function store<T>(
  root: string,
  write: boolean,
  fn: (data: Catalog, db?: DatabaseSync) => T,
): T {
  const path = join(root, "profiles.db");
  if (write) mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = lstatSync(root, { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw Error("Unsafe registry directory");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error("Unsafe registry database");
  if (!write && !stat) return fn(catalog());
  const db = new DatabaseSync(path, { readOnly: !write, timeout: 5000 });
  try {
    if (write)
      db.exec(
        "CREATE TABLE IF NOT EXISTS definitions(id TEXT,version INTEGER,digest TEXT UNIQUE,body TEXT,PRIMARY KEY(id,version));" +
          "CREATE TABLE IF NOT EXISTS activation(id TEXT PRIMARY KEY,version INTEGER,digest TEXT);",
      );
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    const result = fn(catalog(db), db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}
export function enabled(root = ".patchtrial"): Profile[] {
  return store(root, false, ({ all, active }) =>
    all.filter((p) => active.get(p.id) === p.digest),
  );
}
export function profileAt(
  id: string,
  version: number,
  expected: string,
  root = ".patchtrial",
) {
  return store(root, false, ({ all }) => {
    const p = find(all, id, version);
    if (p.digest !== expected) throw Error("Profile digest mismatch");
    return p;
  });
}
function diff(before: Profile | undefined, after: Profile) {
  const keys = new Set<keyof Profile>([
    ...Object.keys(before ?? {}),
    ...Object.keys(after),
  ] as (keyof Profile)[]);
  return [...keys].flatMap((field) => {
    const from = before?.[field] ?? null,
      to = after[field] ?? null;
    return digest(from) === digest(to) ? [] : [{ field, from, to }];
  });
}

export function registryCommand(args: string[], root = ".patchtrial") {
  const [action, id, version, expected] = args;
  if (action === "list" && args.length === 1)
    return store(root, false, ({ all, active }) =>
      all.map((p) => ({ ...p, enabled: active.get(p.id) === p.digest })),
    );
  if (action === "compare" && args.length === 4)
    return store(root, false, ({ all }) =>
      diff(find(all, id, Number(version)), find(all, id, Number(expected))),
    );
  if (action === "activate" && args.length === 4)
    return store(root, true, ({ all }, db) => {
      const profile = find(all, id, Number(version));
      if (profile.digest !== expected)
        throw Error("Review the exact profile digest before activation");
      db!
        .prepare(
          "INSERT INTO activation VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,digest=excluded.digest",
        )
        .run(id, profile.version, profile.digest);
      return { profile, enabled: true };
    });
  if (action === "import" || action === "revise") {
    const revising = action === "revise";
    const [path, flag, reviewed, ...rest] = args.slice(revising ? 2 : 1);
    const save = flag === "--save";
    if (
      rest.length ||
      !((save && reviewed) || (flag === "--preview" && !reviewed))
    )
      throw Error("Use --preview or --save <preview-digest>");
    const candidate = importReviewer(path);
    return store(root, save, ({ all, active }, db) => {
      if (revising) {
        const prior = all.filter((p) => p.id === id).at(-1);
        if (!prior || !id.startsWith("local-") || candidate.id !== id)
          throw Error("Revise the same local profile name");
        if (prior.instruction === candidate.instruction)
          throw Error("Unchanged instruction");
        candidate.parent = prior.version;
        candidate.version = prior.version + 1;
      }
      const profile = verify({ ...candidate, digest: digest(candidate) });
      const duplicate = all.find(
        (p) => p.id === profile.id && p.version === profile.version,
      );
      if (duplicate && duplicate.digest !== profile.digest)
        throw Error("Conflicting profile version. Use revise.");
      const previous =
        all.find((p) => p.digest === active.get(profile.id)) ??
        all.filter((p) => p.id === profile.id).at(-1);
      if (save) {
        if (duplicate) throw Error("Profile version already exists");
        if (reviewed !== profile.digest) throw Error("Changed since preview");
        db!
          .prepare("INSERT INTO definitions VALUES(?,?,?,?)")
          .run(
            profile.id,
            profile.version,
            profile.digest,
            JSON.stringify(profile),
          );
      }
      return {
        profile,
        enabled: active.get(profile.id) === profile.digest,
        saved: save,
        changes: diff(previous, profile),
      };
    });
  }
  throw Error("Use agents list, import, revise, compare or activate");
}

export function agents(args: string[]): void {
  console.log(JSON.stringify(registryCommand(args), null, 2));
}
