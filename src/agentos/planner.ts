import type { Profile } from "./registry.ts";

export function plan(
  requirement: string,
  active: Profile[],
  requested?: string,
  budget = 3,
) {
  if (budget < 3)
    throw Error(
      "Budget must cover implementation, review and a possible repair",
    );
  const boundary =
    /round|wrap|inclusiv|started|ceil|floor|clamp|midnight|threshold/i.test(
      requirement,
    );
  const reviewers = active.filter(
    (p) => p.role === "reviewer" && p.capabilities.includes("review"),
  );
  const specialist = reviewers.find((p) => p.capabilities.includes("boundary"));
  const general = reviewers.find((p) => p.id === "general-reviewer");
  const reviewer = requested
    ? reviewers.find((p) => p.id === requested)
    : boundary
      ? (specialist ?? general)
      : general;
  const repair = active.find(
    (p) => p.role === "repair" && p.capabilities.includes("repair"),
  );
  if (!reviewer || !repair) throw Error("Incompatible or disabled team member");
  const reason = requested
    ? "Explicit compatible reviewer selected."
    : boundary
      ? specialist
        ? "Started bands require rounding at a threshold. The reviewer has boundary expertise."
        : "Boundary specialist unavailable. Falling back to the general reviewer."
      : "No threshold or wraparound rule detected. Using the general reviewer.";
  return { reviewer, repair, reason, budget: { generations: 2, reviews: 1 } };
}
