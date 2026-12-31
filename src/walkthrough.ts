import { readFileSync } from "node:fs";
import { readIssue, digest } from "./contracts.ts";
import { approvalDigest, reconstruct, type Attempt } from "./policy.ts";
import { checkedPatch } from "./approval.ts";

export async function walkthrough(attempts: Attempt[]) {
  const issue = readIssue("examples/magnitude.json");
  const checked = await reconstruct(issue, attempts, false);
  const decision = checked.decision;
  const data = {
    issue,
    ...checked,
    review: approvalDigest(issue, checked.attempts, decision),
    patch: checkedPatch(
      issue,
      checked.attempts.find((a) => a.stage === decision.selected)!.body,
    ),
  };
  return { ...data, hash: digest(data) };
}
export async function verifyWalkthrough() {
  const trace = JSON.parse(readFileSync("evidence/walkthrough.json", "utf8"));
  if (digest(await walkthrough(trace.attempts)) !== digest(trace))
    throw Error("Walkthrough replay failed");
}
