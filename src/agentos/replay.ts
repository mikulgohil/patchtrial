import { readFileSync } from "node:fs";
import { digest } from "../contracts.ts";
import { prepare, type Prepared } from "./experiment.ts";
import { profileAt } from "./registry.ts";
import { score, type Raw, type ReviewRow } from "./review.ts";

export function metrics(
  rows: ReviewRow[],
  cases: { id: string; faulty: boolean }[],
  id: string,
) {
  const stats = {
    caught: 0,
    falseApprovals: 0,
    falseAlarms: 0,
    accepted: 0,
    verified: 0,
    rejections: 0,
    exact: 0,
    completed: 0,
    uncertain: 0,
    malformed: 0,
    errors: 0,
    inputTokens: 0,
    outputTokens: 0,
    ms: 0,
    loadMs: 0,
    wallMs: 0,
    calls: 0,
    wins: 0,
    ties: 0,
    losses: 0,
  };
  for (const c of cases) {
    const get = (p: string) =>
      rows.find((r) => r.caseId === c.id && r.profileId === p);
    const a = get(id);
    if (!a) {
      stats.errors++;
      continue;
    }
    for (const k of [
      "inputTokens",
      "outputTokens",
      "ms",
      "loadMs",
      "wallMs",
    ] as const)
      stats[k] += a[k];
    stats.calls++;
    if (a.verdict === "error") stats.errors++;
    else {
      stats.completed++;
      if (a.verdict === "invalid") stats.malformed++;
      if (a.verdict === "uncertain") stats.uncertain++;
      if (a.verdict === "accept")
        c.faulty ? stats.falseApprovals++ : stats.accepted++;
      if (a.verdict === "reject") {
        stats.rejections++;
        c.faulty ? stats.caught++ : stats.falseAlarms++;
      }
      if (c.faulty && a.witnessStatus === "verified") stats.verified++;
    }
    const right = c.faulty ? "reject" : "accept";
    const exact = a.verdict === right;
    if (exact) stats.exact++;
    const other = get("general-reviewer")?.verdict === right;
    if (other === exact) stats.ties++;
    else if (exact) stats.wins++;
    else stats.losses++;
  }
  return stats;
}
export function rawOnly(r: Raw): Raw {
  const {
    model,
    modelDigest,
    quantization,
    runtime,
    raw,
    truncated,
    inputTokens,
    outputTokens,
    ms,
    loadMs,
    wallMs,
    promptHash,
    profileId,
    profileDigest,
    caseId,
    failure,
  } = r;
  if (
    !/^[a-f0-9]{64}$/.test(modelDigest) ||
    typeof raw !== "string" ||
    raw.length > 10000 ||
    typeof truncated !== "boolean" ||
    ![inputTokens, outputTokens, ms, loadMs, wallMs].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    (!failure &&
      (!inputTokens ||
        !outputTokens ||
        outputTokens > 320 ||
        inputTokens > 4096 - 320 ||
        !/^[\w.-]{1,32}$/.test(quantization) ||
        !/^\d+\.\d+\.\d+([.-][\w.-]+)?$/.test(runtime))) ||
    (failure &&
      (![
        "transport error",
        "missing model",
        "model mismatch",
        "timeout",
      ].includes(failure) ||
        raw ||
        inputTokens ||
        outputTokens))
  )
    throw Error("Invalid review telemetry");
  return {
    model,
    modelDigest,
    quantization,
    runtime,
    raw,
    truncated,
    inputTokens,
    outputTokens,
    ms,
    loadMs,
    wallMs,
    promptHash,
    profileId,
    profileDigest,
    caseId,
    ...(failure ? { failure } : {}),
  };
}
export async function compile(
  input: Prepared,
  record: { responses: Raw[]; seal: string; retries: number },
) {
  const { manifest, cases } = input;
  const { seal, retries } = record;
  const responses = record.responses.map(rawOnly);
  if (
    responses.length !== manifest.calls ||
    !Number.isSafeInteger(retries) ||
    retries < 0 ||
    retries > manifest.retryLimit ||
    digest({ id: manifest.id, responses, retries }) !== seal
  )
    throw Error("Reviewer seal mismatch");
  const rows: ReviewRow[] = [];
  for (const [i, r] of responses.entries()) {
    const plan = manifest.order[i];
    if (
      r.model !== manifest.model ||
      r.modelDigest !== manifest.modelDigest ||
      r.promptHash !== plan.promptHash ||
      r.caseId !== plan.caseId ||
      r.profileDigest !== plan.profileDigest ||
      r.profileId !== plan.profileId
    )
      throw Error("Reviewer assignment mismatch");
    const c = cases.find((x) => x.id === r.caseId)!;
    rows.push(await score(r, c.issue, c.body));
  }
  const summary = Object.fromEntries(
    manifest.profiles.map((p) => [p.id, metrics(rows, cases, p.id)]),
  );
  const systems = new Set(rows.filter((r) => !r.failure).map((r) => r.runtime));
  if (systems.size > 1) throw Error("Runtime changed");
  const data = {
    manifest: { ...manifest, runtime: [...systems][0] ?? "unavailable" },
    cases,
    rows,
    summary,
    retries,
    seal,
    partial: rows.some((r) => !!r.failure),
  };
  return { ...data, hash: digest(data) };
}
export type Comparison = Awaited<ReturnType<typeof compile>>;
export function reportReview(b: Comparison) {
  const lines = [
    "# Blind reviewer comparison",
    "",
    b.partial
      ? "**Partial collection.** Some requests failed."
      : "All 72 scheduled decisions are recorded. The comparison used " +
        b.retries +
        " additional transport reservations.",
    "",
    "| Profile | Caught / 12 | False approvals / 12 | False alarms / 12 | Controls accepted / 12 | Verified / 12 | Exact / 24 | W / T / L |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const p of b.manifest.profiles) {
    const s = b.summary[p.id];
    lines.push(
      `| ${p.id} | ${s.caught} | ${s.falseApprovals} | ${s.falseAlarms} | ${s.accepted} | ${s.verified} | ${s.exact} | ${s.wins} / ${s.ties} / ${s.losses} |`,
    );
  }
  lines.push(
    "",
    "W / T / L counts paired wins, ties and losses in exact decisions against the general instruction. Verification uses known inputs only. Completed replies include malformed ones.",
    "",
    "| Profile | Calls | Completed | Uncertain | Malformed | Infrastructure | Verified per rejection | Input tokens | Output tokens | Wall ms | Load ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const p of b.manifest.profiles) {
    const s = b.summary[p.id];
    const v = b.rows.filter(
      (a) =>
        a.profileId === p.id &&
        a.verdict === "reject" &&
        a.witnessStatus === "verified",
    ).length;
    lines.push(
      `| ${p.id} | ${s.calls} | ${s.completed} | ${s.uncertain} | ${s.malformed} | ${s.errors} | ${s.rejections ? v + "/" + s.rejections : "no rejections"} | ${s.inputTokens} | ${s.outputTokens} | ${s.wallMs} | ${s.loadMs} |`,
    );
  }
  lines.push(
    "",
    "Each column uses the same Qwen2.5-Coder 1.5B model. Only the instructions vary.",
    "",
    b.manifest.profiles[2].id === "boundary-reviewer" &&
      b.manifest.profiles[2].version === 1
      ? "| Candidate | Class | General | Agency adaptation | Boundary |"
      : "| Candidate | Class | General | Agency adaptation | " +
          b.manifest.profiles[2].id +
          "@" +
          b.manifest.profiles[2].version +
          " |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const c of b.cases) {
    lines.push(
      `| ${c.issue.title} | ${c.faulty ? "Fault" : "Control"} | ${b.manifest.profiles.map((p) => b.rows.find((r) => r.caseId === c.id && r.profileId === p.id)!.verdict).join(" | ")} |`,
    );
  }
  return lines
    .concat([
      "",
      "[Protocol](../../docs/reviewer-protocol.md) · [Recorded responses](results.json)",
      "",
    ])
    .join("\n");
}
export async function replayReview(
  path = "evidence/reviewers-v1/results.json",
  local = false,
) {
  const b: Comparison = JSON.parse(readFileSync(path, "utf8"));
  const { hash, ...data } = b;
  if (digest(data) !== hash) throw Error("Reviewer bundle checksum mismatch");
  const p = b.manifest.profiles[2];
  const extra = local ? profileAt(p.id, p.version, p.digest) : undefined;
  const verified = await compile(await prepare(extra), {
    responses: b.rows,
    seal: b.seal,
    retries: b.retries,
  });
  if (verified.hash !== hash) throw Error("Changed reviewer evidence");
  return verified;
}
