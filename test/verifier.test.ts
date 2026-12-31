import test from "node:test";
import assert from "node:assert/strict";
import {
  digest,
  readIssue,
  suite,
  suiteVersion,
  validate,
} from "../src/contracts.ts";
import { check, inspect } from "../src/judge.ts";

import { controls } from "../src/agentos/controls.ts";

test("independent controls agree on every label and every original has a counterexample", async () => {
  assert.equal(suiteVersion, "integers-v1");
  assert.equal(
    digest(suite),
    "2e702a9515e8d2e91a6622a804bdaeb94e074089a29927fc78810251be60b530",
  );
  assert.deepEqual(
    suite.map((s) => s.id),
    Object.keys(controls),
  );
  for (const s of suite) {
    assert.equal(s.visible.length, 3);
    assert.equal(s.audit.length, 48);
    const all = [...s.visible, ...s.probes, ...s.audit];
    assert.equal(new Set(all.map((c) => c.args.join(","))).size, all.length);
    if (["rotation", "refund"].includes(s.id))
      assert(s.audit.some((c) => c.args[1] < 0));
    const result = await check(s, controls[s.id], all);
    assert.deepEqual(result, { passed: all.length, count: all.length }, s.id);
    const original = await inspect(s, s.original);
    assert.equal(original.visible.passed, 3, s.id);
    assert.equal(original.clean, false, s.id);
    assert.equal(typeof original.probes.first?.actual, "number", s.id);
  }
});

const parking = suite[0];
test("the parking fixture preserves labels, argument order and a concrete first failure", async () => {
  const fixture = readIssue("examples/parking.json");
  assert.deepEqual(fixture, parking);
  assert.deepEqual(
    fixture.probes.map((c) => [...c.args, c.expected]),
    [
      [15, 0],
      [16, 250],
      [45, 250],
      [46, 500],
      [225, 1750],
      [226, 1800],
      [900, 1800],
    ],
  );
  const result = await inspect(fixture, fixture.original);
  assert.deepEqual(result.probes, {
    passed: 4,
    count: 7,
    first: { args: [15], expected: 0, actual: 250 },
  });
  // An overfit implementation passes development but loses on the held-back split.
  const firstUnseen = fixture.audit[0].args[0];
  const regressed =
    "if(minutes===" + firstUnseen + ")return -1;" + controls.parking;
  assert((await inspect(fixture, regressed)).clean);
  assert.equal((await check(fixture, regressed, fixture.audit)).passed, 47);
});

test("validation freezes the entire contract and hashing is stable across JSON field order", () => {
  assert(Object.isFrozen(parking));
  assert.throws(() => {
    parking.params[0] = "m";
  });
  assert.throws(() => {
    parking.audit[0].args[0] = 1;
  });
  assert.throws(() => {
    parking.probes[0].expected = 1;
  });
  assert.throws(() => parking.visible.pop());
  assert.equal(
    digest({ a: 1, b: { c: 3, d: 4 } }),
    digest({ b: { d: 4, c: 3 }, a: 1 }),
  );
  assert.notEqual(digest([1, 2]), digest([2, 1]));
  assert.notEqual(
    digest({ args: [1], expected: 1 }),
    digest({ args: [1], expected: 0 }),
  );
});

test("reject unsafe names, malformed or duplicate inputs, out-of-range labels and extra fields", () => {
  for (const params of [
    [],
    ["class"],
    ["await"],
    ["eval"],
    ["arguments"],
    ["if"],
    ["x", "x"],
    ["x){ return 1; }; //"],
    ["123"],
    ["x".repeat(32)],
    Array.from({ length: 9 }, (_, i) => "a" + i),
  ]) {
    assert.throws(() => validate({ ...parking, params }), /parameters/);
  }
  for (const invalid of [
    { id: "../x" },
    { id: "1" },
    { title: "   " },
    { title: "x".repeat(121) },
    { original: "\u202e" },
    { original: "\u0000" },
    { original: "\uDFFF" },
    { requirement: "a".repeat(2401) },
    { audit: [] },
    { visible: parking.probes },
    { probes: [...parking.probes, parking.probes[0]] },
    {
      audit: Array.from({ length: 201 }, (_, n) => ({
        args: [2000 + n],
        expected: 1,
      })),
    },
    { filename: "escape.js" },
  ])
    assert.throws(() => validate({ ...parking, ...invalid }));
  const valid = { args: [-100], expected: 0 };
  for (const bad of [
    { ...valid, args: [] },
    { ...valid, args: [1, 2] },
    { ...valid, args: [1.25] },
    { ...valid, args: [2 ** 53] },
    { ...valid, expected: Infinity },
    { ...valid, expected: 2 ** 53 },
    { ...valid, expected: NaN },
    { ...valid, secret: "unknown" },
  ])
    assert.throws(() => validate({ ...parking, audit: [bad] }));
});

async function failsAs(body: string, expected: string) {
  const v = await check(parking, body, [parking.visible[0]]);
  assert.deepEqual(v, {
    count: 1,
    passed: 0,
    first: { args: [0], expected: 0, actual: expected },
  });
}

test("fresh contexts have no host APIs, answer keys, time or inherited candidate state", async () => {
  const channels = [
    "process",
    "Buffer",
    "fetch",
    "require",
    "Deno",
    "Worker",
    "parentPort",
    "expected",
    "workerData",
    "Date",
  ];
  const body =
    "if(globalThis.seen||typeof Math.random!=='undefined'||" +
    channels.map((name) => "typeof " + name + "!=='undefined'").join("||") +
    ")return -1;globalThis.seen=true;" +
    controls.parking;
  const result = await inspect(parking, body);
  assert(result.clean);
  // Source transformation (for example indenting lines) would change this literal.
  const multiline = "return \x60a\nb\x60.length-3;";
  assert.equal(
    (await check(parking, multiline, [parking.visible[0]])).passed,
    1,
  );
});

test("strict function boundaries, execution errors and non-integer values fail closed", async () => {
  await failsAs("", "Invalid body");
  await failsAs("a".repeat(3001), "Invalid body");
  await failsAs("return )", "Invalid JavaScript");
  await failsAs(
    "return 0; } globalThis.x=1; function other(){return 0;",
    "Invalid function boundary",
  );
  await failsAs("throw new Error('private message')", "Exception");
  await failsAs("throw {get message(){return 'out of memory'}}", "Exception");
  for (const value of [
    "undefined",
    "true",
    "'0'",
    "0n",
    "Promise.resolve(0)",
    "{valueOf(){return 0}}",
  ])
    await failsAs("return " + value, "Expected a number");
  for (const value of ["Infinity", "NaN", "0.1", "2**53"])
    await failsAs("return " + value, "Expected a safe integer");
});

test("memory, stack, guest interrupts and independent worker timeout limit untrusted code", async () => {
  await failsAs(
    "new ArrayBuffer(8*1024*1024);return 0",
    "Guest resource limit",
  );
  await failsAs("return solve(minutes)", "Guest resource limit");
  await failsAs("try{while(true){}}catch{}return 0", "Guest timeout");
  const result = await check(parking, "while(true){}", parking.audit, 5);
  assert.equal(result.passed, 0);
  assert.equal(result.first?.actual, "Worker timeout");
  assert.equal((await inspect(parking, controls.parking)).clean, true);
});
