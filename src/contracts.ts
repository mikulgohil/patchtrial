import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export type Check = { args: number[]; expected: number };
export type Issue = {
  id: string;
  title: string;
  requirement: string;
  params: string[];
  original: string;
  visible: Check[];
  probes: Check[];
  audit: Check[];
};

export const suiteVersion = "integers-v1";
export const maxBody = 3000;
// The evidence format uses JSON values, ordered arrays, and recursively sorted object keys.
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, v[k]]),
    );
  });
export const digest = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
export const auditSeed = (id: string) => parseInt(digest(id).slice(0, 8), 16);
export const signature = (s: Issue) =>
  "function solve(" + s.params.join(", ") + ")";
// Keep bytes inside the function unchanged, including indentation inside template literals.
export const source = (s: Issue, body: string) =>
  "export " + signature(s) + " {\n" + body + "\n}\n";

const reserved = new Set(
  "arguments eval await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
    " ",
  ),
);
function shape(value: object, keys: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k))
  )
    throw Error("Unexpected contract fields");
}
export function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\ud800-\udfff\0\u202a-\u202e\u2066-\u2069]/u.test(value)
  );
}
export function validate(issue: Issue): Issue {
  shape(issue, [
    "id",
    "title",
    "requirement",
    "original",
    "params",
    "visible",
    "probes",
    "audit",
  ]);
  if (typeof issue.id !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(issue.id))
    throw Error("Invalid contract ID");
  if (
    !validText(issue.title, 120) ||
    !validText(issue.requirement, 2400) ||
    !validText(issue.original, 2400)
  )
    throw Error("Invalid contract text");
  if (
    !Array.isArray(issue.params) ||
    issue.params.length < 1 ||
    issue.params.length > 8 ||
    new Set(issue.params).size !== issue.params.length ||
    !Array.from(issue.params).every(
      (x) =>
        typeof x === "string" &&
        /^[a-zA-Z_]\w{0,30}$/.test(x) &&
        !reserved.has(x),
    )
  )
    throw Error("Invalid parameters");
  const seen = new Set<string>();
  for (const group of [issue.visible, issue.probes, issue.audit]) {
    if (!Array.isArray(group) || !group.length || group.length > 200)
      throw Error("Each split needs 1–200 cases");
    for (const item of group) {
      shape(item, ["args", "expected"]);
      if (
        !Array.isArray(item.args) ||
        item.args.length !== issue.params.length ||
        !Array.from(item.args).every(Number.isSafeInteger) ||
        !Number.isSafeInteger(item.expected)
      )
        throw Error("Expected safe integer test data");
      const key = JSON.stringify(item.args);
      if (seen.has(key)) throw Error("Repeated input across checks: " + key);
      seen.add(key);
      Object.freeze(item.args);
      Object.freeze(item);
    }
    Object.freeze(group);
  }
  Object.freeze(issue.params);
  return Object.freeze(issue);
}
export function readIssue(path: string) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 256 * 1024)
    throw Error("Expected a contract file up to 256 KiB");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(
    readFileSync(path),
  );
  return validate(JSON.parse(text));
}

// Fixed public examples, hand-selected boundary probes, and a disjoint seeded audit.
// Expected values stay in the host process. Candidate code receives only the arguments.
function task(
  id: string,
  title: string,
  requirement: string,
  params: string[],
  original: string,
  oracle: (...a: number[]) => number,
  examples: number[][],
  edges: number[][],
  max: number[],
): Issue {
  let state = auditSeed(id);
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const excluded = new Set(
    [...examples, ...edges].map((x) => JSON.stringify(x)),
  );
  const sample: number[][] = [];
  while (sample.length < 48) {
    const a = max.map((m) => Math.floor(random() * (m + 1)));
    if (id === "rotation") a[1] -= 80;
    if (id === "refund") a[1] -= 10;
    const key = JSON.stringify(a);
    if (!excluded.has(key)) {
      sample.push(a);
      excluded.add(key);
    }
  }
  const label = (args: number[]) => ({ args, expected: oracle(...args) });
  return validate({
    id,
    title,
    requirement,
    params,
    original,
    visible: examples.map(label),
    probes: edges.map(label),
    audit: sample.map(label),
  });
}

export const suite: Issue[] = [
  task(
    "parking",
    "Parking grace period",
    "Return the fee in cents for a parking stay. The first 15 minutes are free. After that charge 250 for each started 30-minute block, capped at 1800 total. Minutes are nonnegative.",
    ["minutes"],
    "return Math.min(1800, Math.ceil(minutes / 30) * 250);",
    (m) => Math.min(1800, Math.ceil(Math.max(0, m - 15) / 30) * 250),
    [[0], [20], [80]],
    [[15], [16], [45], [46], [225], [226], [900]],
    [420],
  ),
  task(
    "backoff",
    "Retry delay with a ceiling",
    "For a zero-based retry attempt, return 250 milliseconds times 2 to the power of attempt, capped at 30000. If retryAfter is larger, respect it even above the cap. Arguments are nonnegative. Attempts can exceed 32.",
    ["attempt", "retryAfter"],
    "return Math.min(30000, Math.max(250 * (1 << attempt), retryAfter));",
    (a, r) => Math.max(r, Math.min(30000, 250 * 2 ** a)),
    [
      [0, 0],
      [3, 0],
      [1, 800],
    ],
    [
      [7, 0],
      [40, 0],
      [8, 58000],
      [3, 30500],
      [31, 2000],
    ],
    [55, 50000],
  ),
  task(
    "overtime",
    "Overtime without double counting",
    "Pay 20 per hour up to and including 40 hours, 30 per additional hour through hour 50, and 40 per additional hour above 50. Return total pay for nonnegative integer hours.",
    ["hours"],
    "return hours <= 40 ? hours * 20 : 800 + (hours - 40) * 30;",
    (h) =>
      20 * Math.min(h, 40) +
      30 * Math.min(10, Math.max(0, h - 40)) +
      40 * Math.max(0, h - 50),
    [[0], [40], [45]],
    [[39], [41], [49], [50], [51], [60]],
    [100],
  ),
  task(
    "rotation",
    "Wrap a signed schedule offset",
    "Weekdays use Monday = 0 through Sunday = 6. Return the weekday index after moving offset days from day. Offsets may be negative or span many weeks.",
    ["day", "offset"],
    "return (day + offset) % 7;",
    (d, o) => (((d + o) % 7) + 7) % 7,
    [
      [0, 1],
      [6, 2],
      [4, -2],
    ],
    [
      [0, -1],
      [0, -7],
      [1, -30],
      [5, -780],
      [2, 0],
    ],
    [6, 160],
  ),
  task(
    "refund",
    "Partial refund in cents",
    "Return the refund for unused days in a 30-day month. Clamp daysUsed to 0 through 30. Multiply the price in cents by the number of unused days, divide by 30, then round down once. Price is nonnegative.",
    ["price", "daysUsed"],
    "return Math.floor(price / 30) * (30 - daysUsed);",
    (p, d) => Math.floor((p * (30 - Math.min(30, Math.max(0, d)))) / 30),
    [
      [3000, 0],
      [3000, 15],
      [600, 30],
    ],
    [
      [101, 1],
      [1999, 31],
      [29, 0],
      [91, -1],
      [99, 29],
    ],
    [20000, 55],
  ),
  task(
    "window",
    "Overnight service window",
    "Return 1 if minute falls inside the opening window, else 0. All times are whole minutes since midnight, from 0 to 1439. Include open, exclude close. The window wraps past midnight when open is greater than close. Equal endpoints mean closed all day.",
    ["minute", "open", "close"],
    "return minute >= open && minute < close ? 1 : 0;",
    (m, a, b) => Number((m - a + 1440) % 1440 < (b - a + 1440) % 1440),
    [
      [600, 500, 800],
      [800, 500, 800],
      [100, 500, 800],
    ],
    [
      [45, 1380, 60],
      [1380, 1380, 60],
      [60, 1380, 60],
      [0, 0, 0],
      [420, 420, 420],
      [150, 900, 200],
    ],
    [1439, 1439, 1439],
  ),
  task(
    "seats",
    "Minimum seat bundles",
    "A workspace includes 3 free seats. Additional active seats are billed in started packs of 5 at 1200 cents per pack. Ignore suspended seats by subtracting suspended from total first. Never charge below zero. Return cents.",
    ["total", "suspended"],
    "return Math.max(0, Math.ceil((total - 3) / 5) * 1200);",
    (t, s) => 1200 * Math.ceil(Math.max(0, t - s - 3) / 5),
    [
      [2, 0],
      [8, 0],
      [9, 0],
    ],
    [
      [9, 1],
      [5, 2],
      [14, 10],
      [0, 3],
      [9, 20],
    ],
    [80, 40],
  ),
  task(
    "credits",
    "Credit carry-over",
    "Start with balance. Subtract spent, flooring the remainder at zero. Carry at most 100 of that remainder forward, then add the new grant in full. All values are nonnegative integers. Return the new balance.",
    ["balance", "spent", "grant"],
    "return Math.min(100, Math.max(0, balance - spent) + grant);",
    (b, s, g) => Math.min(100, Math.max(0, b - s)) + g,
    [
      [20, 5, 12],
      [130, 10, 0],
      [1, 3, 8],
    ],
    [
      [150, 10, 50],
      [80, 0, 40],
      [10, 20, 180],
      [100, 0, 1],
      [0, 0, 200],
    ],
    [220, 120, 240],
  ),
  task(
    "batches",
    "Count complete processing batches",
    "Events are identified by consecutive integer IDs. Count full batches of 10 in the inclusive range from first to last, after excluding the first skipped IDs. A reversed range or too many skipped IDs gives zero.",
    ["first", "last", "skipped"],
    "return Math.max(0, Math.floor((last - first - skipped) / 10));",
    (f, l, s) => Math.floor(Math.max(0, l - f + 1 - s) / 10),
    [
      [1, 6, 0],
      [0, 11, 0],
      [0, 22, 1],
    ],
    [
      [1, 10, 0],
      [10, 29, 0],
      [10, 30, 1],
      [5, 4, 0],
      [9, 50, 60],
    ],
    [100, 170, 15],
  ),
  task(
    "overflow",
    "Split a parcel across lockers",
    "Each small locker holds 4 items and each large locker holds 9. Use all available large capacity before small capacity. Return the minimum number of small lockers needed, or -1 if the available small lockers are insufficient. Counts are nonnegative.",
    ["items", "large", "small"],
    "return Math.ceil(Math.max(0, items - 9 * large) / 4);",
    (i, l, s) =>
      i > 9 * l + 4 * s ? -1 : Math.ceil(Math.max(0, i - 9 * l) / 4),
    [
      [0, 1, 2],
      [10, 1, 1],
      [17, 1, 2],
    ],
    [
      [18, 1, 2],
      [1, 0, 0],
      [9, 1, 0],
      [19, 2, 0],
      [8, 0, 2],
    ],
    [80, 6, 8],
  ),
  task(
    "rollover",
    "Invoice due day",
    "Day 0 is Monday. Add the nonnegative calendar term to start. If the result is Saturday, move to Monday. If Sunday, move to Monday. Return the absolute day number, not a weekday index.",
    ["start", "term"],
    "return start + term;",
    (s, t) => s + t + [0, 0, 0, 0, 0, 2, 1][(s + t) % 7],
    [
      [0, 7],
      [4, 3],
      [12, 4],
    ],
    [
      [4, 1],
      [4, 2],
      [5, 0],
      [6, 0],
      [13, 7],
    ],
    [90, 60],
  ),
  task(
    "tariff",
    "Metered usage tiers",
    "The first 100 requests are free. The next 400 requests cost 3 cents each. Every further request costs 1 cent. Sum the charges and apply an 800-cent credit only for premium accounts (premium = 1). Return cents, never below zero.",
    ["requests", "premium"],
    "return Math.max(0, (requests - 100) * 3 - premium * 800);",
    (r, p) =>
      Math.max(
        0,
        Math.min(400, Math.max(0, r - 100)) * 3 +
          Math.max(0, r - 500) -
          800 * p,
      ),
    [
      [0, 0],
      [150, 0],
      [400, 1],
    ],
    [
      [100, 1],
      [500, 0],
      [501, 0],
      [501, 1],
      [1000, 0],
      [101, 1],
    ],
    [1800, 1],
  ),
];

Object.freeze(suite);
