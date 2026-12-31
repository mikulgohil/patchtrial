import { digest, validate } from "../contracts.ts";
import { inspect } from "../judge.ts";
import type { Queue } from "../store.ts";

export type Note = {
  id: string;
  project: string;
  family: string;
  capability: string;
  sourceRun: string;
  author: string;
  evidenceDigest: string;
  status: "proposed" | "reviewed" | "rejected";
  text: string;
};
const namespace = "delivery-lab";
const advice =
  "For each started band, distinguish the first item in a new band from the last item in the previous one. Check the units before multiplying.";
// A reviewed development example, independent of the scored suites and courier.
export async function seedNote(q?: Queue): Promise<Note> {
  const s = validate({
    id: "carton",
    title: "Carton count",
    params: ["items"],
    original: "return Math.floor(items / 6);",
    requirement:
      "Pack nonnegative items in cartons of six, counting a partial carton.",
    visible: [{ args: [6], expected: 1 }],
    probes: [{ args: [7], expected: 2 }],
    audit: [{ args: [18], expected: 3 }],
  });
  const test = await inspect(s, s.original);
  if (test.probes.first?.actual !== 1 || test.visible.first)
    throw Error("Missing source evidence");
  const evidenceDigest = digest({ s, test });
  const sourceRun = "carton-" + evidenceDigest.slice(0, 12);
  const note: Note = {
    id: digest({ evidenceDigest, advice }),
    project: namespace,
    family: "band-pricing",
    capability: "boundary",
    sourceRun,
    author: "Fixture maintainer",
    evidenceDigest,
    status: "reviewed",
    text: advice,
  };
  if (q) {
    saveNote(q, note);
    q.db
      .prepare("INSERT OR IGNORE INTO development VALUES(?,?)")
      .run(sourceRun, JSON.stringify({ s, test }));
  }
  return note;
}
export function saveNote(q: Queue, n: Note) {
  q.db.exec(
    "CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS development(id TEXT PRIMARY KEY,data TEXT)",
  );
  q.db
    .prepare("INSERT OR IGNORE INTO notes VALUES (?,?)")
    .run(n.id, JSON.stringify(n));
}
export function retrieve(
  notes: Note[],
  approved: Note[],
  runId: string,
  capabilities: string[],
) {
  return notes
    .filter(
      (n) =>
        n.project === namespace &&
        n.family === "band-pricing" &&
        n.sourceRun !== runId &&
        n.status === "reviewed" &&
        capabilities.includes(n.capability) &&
        n.text.length <= 300 &&
        approved.some((a) => digest(n) === digest(a)),
    )
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 2)
    .map((n) => ({
      ...n,
      reason:
        "Same delivery project and band-pricing family, verified on a different task.",
    }));
}
export function available(q: Queue) {
  return q.db
    .prepare("SELECT data FROM notes")
    .all()
    .map((x) => JSON.parse(String(x.data)) as Note);
}
