import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  holdOutcomePins,
  MEASURED_MARK,
  measuredHolds,
  OUTCOME_PINS,
  OutcomePinError,
  pinHolds,
  pinLine,
  pinObservation,
  pinProblems,
  pinSetProblems,
  pinsFromRuns,
  pinsOf,
  type OutcomePin,
  type OutcomePins,
  type PinSkip,
  type RunReports,
} from "./outcome-pins.ts";
import { replyLine, type ReplyResult } from "./replies.ts";

/** The settings of each property: a fixed seed from the name of the property, so a fail comes again on each run. */
const settings = (name: string) => ({ seed: seedOf(`outcome-pins ${name}`), numRuns: 200 });

/** The skip rule of the arms, as in `outcome-pins.json`. */
const ARMS: PinSkip = { prefix: "arm-", reason: "The test of the arm checks its fails." };

/** A failed result with the line `line` and the outcome `outcome`. Its target is the line, so `pinLine` gives the line. */
const fail = (line: string, outcome: string) => ({ target: line, outcome, verdict: "fail" });

/** This function gives an outcome that agrees with `pin`: its first text, with the number 1234 at each mark. */
const outcomeOf = (pin: OutcomePin): string => (pin.outcomes[0] ?? "").replaceAll(MEASURED_MARK, "1234");

/** The pins of one report `r`: one exact pin, one measured pin and one one-of pin. */
const sample: OutcomePins = {
  sources: [{ run: 1, date: "2026-12-12" }],
  skip: [ARMS],
  pins: [
    { report: "r", line: "a | one", rule: "exact", outcomes: ['value ["post: no cookie"]'] },
    { report: "r", line: "a | two", rule: "measured", outcomes: ["the worker ended {ms} ms after the report"], reason: "a measured time" },
    { report: "r", line: "a | three", rule: "one-of", outcomes: ["onmessage 1", "onmessage 2"], reason: "a race of two polls" },
  ],
};

describe("the pins of outcome-pins.json", () => {
  it("have no problem of their own, and name the runs that gave them", () => {
    expect(pinSetProblems(OUTCOME_PINS)).toEqual([]);
    expect(OUTCOME_PINS.pins.length).toBeGreaterThan(0);
    expect(OUTCOME_PINS.sources.length).toBeGreaterThan(0);
    for (const source of OUTCOME_PINS.sources) expect(source.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(OUTCOME_PINS.skip.map((rule) => rule.prefix)).toEqual(["arm-"]);
  });

  it("accept the outcomes that they pin, for each report", () => {
    const reports = new Map<string, OutcomePin[]>();
    for (const pin of OUTCOME_PINS.pins) reports.set(pin.report, [...(reports.get(pin.report) ?? []), pin]);
    for (const [report, pins] of reports) expect(pinProblems(report, pins.map((pin) => fail(pin.line, outcomeOf(pin))))).toEqual([]);
  });

  it("refuse the outcome of the known fail of C049 in run 47748158942, a cookie in place of no cookie", () => {
    const report = "c049-credential-paths";
    const results = OUTCOME_PINS.pins.filter((pin) => pin.report === report).map((pin) => fail(pin.line, outcomeOf(pin)));
    const cookie = results.find((one) => one.outcome.includes('"post: no cookie"'));
    if (cookie === undefined) throw new Error("The pins of C049 have no outcome with the text post: no cookie.");
    cookie.outcome = cookie.outcome.replace('"post: no cookie"', '"post: cookie lb_route=node-a"');
    expect(() => holdOutcomePins(report, results)).toThrow(OutcomePinError);
    expect(pinProblems(report, results).map((one) => [one.kind, one.line])).toEqual([["changed", cookie.target]]);
  });
});

describe("the gate of the pins", () => {
  it("gives no problem when each fail agrees with its pin", () => {
    expect(pinProblems("r", [fail("a | one", 'value ["post: no cookie"]'), fail("a | two", "the worker ended 87 ms after the report"), fail("a | three", "onmessage 2")], sample)).toEqual([]);
  });

  it("gives the problem changed when the outcome of a fail changes, and the verdict stays a fail", () => {
    const problems = pinProblems("r", [fail("a | one", 'value ["post: cookie lb_route=node-a"]'), fail("a | two", "the worker ended 87 ms after the report"), fail("a | three", "onmessage 1")], sample);
    expect(problems).toEqual([{ kind: "changed", report: "r", line: "a | one", pin: sample.pins[0], observed: 'value ["post: cookie lb_route=node-a"]' }]);
  });

  it("gives the problem unpinned for a fail with no pin, and gone for a pin with no fail", () => {
    const problems = pinProblems("r", [fail("a | one", 'value ["post: no cookie"]'), fail("a | two", "the worker ended 1 ms after the report"), fail("a | four", "x")], sample);
    expect(problems.map((one) => [one.kind, one.line])).toEqual([
      ["unpinned", "a | four"],
      ["gone", "a | three"],
    ]);
  });

  it("reads only the fails: a pass or an inconclusive result needs no pin", () => {
    const results = sample.pins.map((pin) => fail(pin.line, outcomeOf(pin)));
    expect(pinProblems("r", [...results, { target: "b", outcome: "x", verdict: "pass" }, { target: "c", outcome: "y", verdict: "inconclusive" }], sample)).toEqual([]);
  });

  it("takes the reports of the arms out of the gate", () => {
    expect(pinProblems("arm-F0091-base", [fail("a | five", "x")], sample)).toEqual([]);
    expect(pinProblems("arms", [fail("a | five", "x")], sample).map((one) => one.kind)).toEqual(["unpinned"]);
  });

  it("stops the caller with an error that holds the report and each problem as a record", () => {
    let caught: unknown;
    try {
      holdOutcomePins("r", [fail("a | one", "timeout after 5000 ms")], sample);
    } catch (error) {
      caught = error;
    }
    if (!(caught instanceof OutcomePinError)) throw new Error("The gate did not stop the caller with an OutcomePinError.");
    expect(caught.report).toBe("r");
    expect(caught.problems.map((one) => one.kind)).toEqual(["changed", "gone", "gone"]);
    expect(caught.message).toContain('changed: a | one: pin exact ["value [\\"post: no cookie\\"]"], outcome "timeout after 5000 ms"');
  });
});

describe("the line and the observation of a result", () => {
  it("give the line of replyLine for a result of a reply probe", () => {
    const result: ReplyResult = {
      class: "C049",
      target: "engine.io-client/fetch-cookie",
      package: "engine.io-client",
      version: "6.6.3",
      detail: "same-origin cookie | fetch transport",
      control: false,
      expected: "no cookie",
      verdict: "fail",
      outcome: 'value ["post: no cookie"]',
    };
    expect(pinLine(result)).toBe(replyLine(result));
    expect(pinObservation(result)).toBe('value ["post: no cookie"]');
  });

  it("give each text and number of the cell in the line, and the other fields as JSON when the result has no outcome", () => {
    expect(pinLine({ cut: "inside the frame", frame: 3, keep: 12, target: "t", verdict: "fail", outcome: "x" })).toBe("t | inside the frame | 3 | 12");
    expect(pinObservation({ target: "t", before: ["a"], late: [], verdict: "fail", flag: true })).toBe('{"before":["a"],"flag":true,"late":[]}');
  });
});

describe("the rules of a pin", () => {
  it("measured: accepts a whole number at each mark, and no other text", () => {
    const template = "close 2000 All transports failed at {ms} ms, the worker ended {ms} ms after the report";
    expect(measuredHolds(template, "close 2000 All transports failed at 3012 ms, the worker ended 7 ms after the report")).toBe(true);
    expect(measuredHolds(template, "close 2000 All transports failed at ms, the worker ended 7 ms after the report")).toBe(false);
    expect(measuredHolds(template, "close 2000 All transports failed at -3 ms, the worker ended 7 ms after the report")).toBe(false);
    expect(measuredHolds(template, "close 1000 All transports failed at 3 ms, the worker ended 7 ms after the report")).toBe(false);
    expect(measuredHolds(template, "close 2000 All transports failed at 3 ms, the worker ended 7 ms after the report.")).toBe(false);
  });

  it("one-of: accepts only the listed texts", () => {
    const pin = sample.pins[2];
    if (pin === undefined) throw new Error("The sample has no one-of pin.");
    expect(pinHolds(pin, "onmessage 1")).toBe(true);
    expect(pinHolds(pin, "onmessage 2")).toBe(true);
    expect(pinHolds(pin, "onmessage 3")).toBe(false);
  });

  it("a record of the file has one of the fields outcome, oneOf and measured, and only one", () => {
    const file = (record: object) => ({ sources: [], skip: [], reports: { r: [{ line: "a", ...record }] } });
    expect(pinsOf(file({ outcome: "x" })).pins).toEqual([{ report: "r", line: "a", rule: "exact", outcomes: ["x"] }]);
    expect(() => pinsOf(file({}))).toThrow(/has 0 of the fields/);
    expect(() => pinsOf(file({ outcome: "x", measured: "{ms} ms" }))).toThrow(/has 2 of the fields/);
  });

  it("the set of the pins refuses two pins of one line, a weak one-of, a measured pin with no mark and a rule with no reason", () => {
    const bad: OutcomePins = {
      sources: [],
      skip: [ARMS],
      pins: [
        { report: "r", line: "a", rule: "exact", outcomes: ["x"] },
        { report: "r", line: "a", rule: "exact", outcomes: ["y"] },
        { report: "r", line: "b", rule: "one-of", outcomes: ["x", "x"], reason: "r" },
        { report: "r", line: "c", rule: "measured", outcomes: ["7 ms"], reason: "r" },
        { report: "r", line: "d", rule: "measured", outcomes: ["{ms} ms"] },
        { report: "arm-x", line: "e", rule: "exact", outcomes: ["x"] },
      ],
    };
    expect(pinSetProblems(bad)).toEqual([
      "r: a: the line has 2 pins.",
      "r: b: the rule one-of needs 2 different texts or more.",
      "r: c: the rule measured needs the mark {ms}.",
      "r: d: the rule measured needs a reason.",
      "arm-x: e: a skip rule takes the report out of the gate.",
    ]);
  });
});

/** A run with the reports `reports`, each a list of failed results. */
const runOf = (run: number, reports: Record<string, readonly object[]>): RunReports => ({ source: { run, date: "2026-12-12" }, reports: new Map(Object.entries(reports)) });

/** The empty pins: no pin before a first build. */
const none: OutcomePins = { sources: [], skip: [ARMS], pins: [] };

describe("the build of the pins from the reports of runs", () => {
  it("gives exact, measured and one-of pins, in the order of the cells of the first run", () => {
    const first = runOf(1, { r: [fail("b", "same"), fail("a", "ended 12 ms, at 1500 ms"), fail("c", "onmessage 1")], "arm-x": [fail("z", "x")] });
    const second = runOf(2, { r: [fail("b", "same"), fail("a", "ended 7 ms, at 1500 ms"), fail("c", "onmessage 2"), { target: "d", outcome: "x", verdict: "pass" }] });
    const file = pinsFromRuns([first, second], [ARMS], none);
    expect(file.sources).toEqual([first.source, second.source]);
    expect(file.reports).toEqual({
      r: [
        { line: "b", outcome: "same" },
        { line: "a", measured: "ended {ms} ms, at 1500 ms", reason: "The outcome holds a measured time. 2 runs gave 2 different times." },
        { line: "c", oneOf: ["onmessage 1", "onmessage 2"], reason: "2 runs gave 2 outcomes: 1 for the text 1, 1 for the text 2." },
      ],
    });
  });

  it("keeps the rule and the reason of an earlier pin when the rule agrees with each new outcome", () => {
    const file = pinsFromRuns([runOf(1, { r: [fail("a | two", "the worker ended 5 ms after the report"), fail("a | three", "onmessage 1")] })], [ARMS], sample);
    expect(file.reports["r"]).toEqual([
      { line: "a | two", measured: "the worker ended {ms} ms after the report", reason: "a measured time" },
      { line: "a | three", oneOf: ["onmessage 1", "onmessage 2"], reason: "a race of two polls" },
    ]);
  });

  it("keeps the pins and the sources of a report that no run has", () => {
    const file = pinsFromRuns([runOf(2, { s: [fail("b", "x")] })], [ARMS], sample);
    expect(file.sources.map((one) => one.run)).toEqual([1, 2]);
    expect(file.reports).toEqual({
      r: [
        { line: "a | one", outcome: 'value ["post: no cookie"]' },
        { line: "a | two", measured: "the worker ended {ms} ms after the report", reason: "a measured time" },
        { line: "a | three", oneOf: ["onmessage 1", "onmessage 2"], reason: "a race of two polls" },
      ],
      s: [{ line: "b", outcome: "x" }],
    });
  });

  it("gives pins that accept each run that gave them (property)", () => {
    const outcome = fc.oneof(
      fc.constantFrom("value []", "timeout after 5000 ms", "error 2: no"),
      fc.nat({ max: 99_999 }).map((ms) => `the worker ended ${String(ms)} ms after the report`),
    );
    const report = fc.uniqueArray(fc.constantFrom("a", "b | 1", "c | x", "d | 2 | 3"), { maxLength: 4 });
    const runs = fc.array(fc.tuple(report, fc.array(outcome, { minLength: 4, maxLength: 4 })), { minLength: 1, maxLength: 5 });
    fc.assert(
      fc.property(runs, (drawn) => {
        const built = drawn.map(([lines, outcomes], index) => runOf(index + 1, { r: lines.map((line, at) => fail(line, outcomes[at] ?? "")) }));
        const pins = pinsOf(pinsFromRuns(built, [ARMS], none));
        expect(pinSetProblems(pins)).toEqual([]);
        for (const run of built) {
          const problems = pinProblems("r", run.reports.get("r") ?? [], pins).filter((one) => one.kind !== "gone");
          expect(problems).toEqual([]);
        }
      }),
      settings("build accepts its runs"),
    );
  });

  it("measured: a template with whole numbers at its marks agrees, and a text in place of a number does not (property)", () => {
    const part = fc.string({ unit: fc.constantFrom("a", " ", "(", ")", ",", "x"), maxLength: 6 }).map((text) => `${text} ms`);
    const cases = fc.tuple(fc.array(part, { minLength: 1, maxLength: 4 }), fc.array(fc.nat(), { minLength: 4, maxLength: 4 }), fc.constantFrom("", "x", "-1", "1.5"));
    fc.assert(
      fc.property(cases, ([parts, numbers, wrong]) => {
        const template = parts.join(MEASURED_MARK);
        const filled = parts.map((one, at) => (at === 0 ? one : `${String(numbers[at] ?? 0)}${one}`)).join("");
        expect(measuredHolds(template, filled)).toBe(true);
        if (parts.length > 1) {
          const broken = parts.map((one, at) => (at === 0 ? one : `${at === 1 ? wrong : String(numbers[at] ?? 0)}${one}`)).join("");
          expect(measuredHolds(template, broken)).toBe(false);
        }
      }),
      settings("measured holds"),
    );
  });
});
