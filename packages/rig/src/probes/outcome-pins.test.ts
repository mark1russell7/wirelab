import { MEASURED_MARK, pinSetProblems, type OutcomePin, type OutcomePins, type PinSkip } from "@mark1russell7/rigor-testkit/outcome-pins";
import { describe, expect, it } from "vitest";
import { holdOutcomePins, OUTCOME_PINS, OutcomePinError, pinLine, pinObservation, pinProblems } from "./outcome-pins.ts";
import { replyLine, type ReplyResult } from "./replies.ts";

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

  it("hold the outcomes of the rung container at the rung kind, for a report with no pins of its own", () => {
    const results = OUTCOME_PINS.pins.filter((pin) => pin.report === "c037-container").map((pin) => fail(pin.line, outcomeOf(pin)));
    expect(results.length).toBeGreaterThan(1);
    expect(OUTCOME_PINS.pins.filter((pin) => pin.report === "c037-kind")).toEqual([]);
    expect(pinProblems("c037-kind", results)).toEqual([]);
    const [first, ...rest] = results;
    expect(pinProblems("c037-kind", [fail(first?.target ?? "", "another"), ...rest]).map((one) => [one.kind, one.report])).toEqual([["changed", "c037-kind"]]);
    expect(pinProblems("c037-kind", rest).map((one) => one.kind)).toEqual(["gone"]);
    // C012 has pins of its own at the rung kind, and the pins of the rung container do not add to them.
    const own = OUTCOME_PINS.pins.filter((pin) => pin.report === "c012-kind");
    expect(own.length).toBeLessThan(OUTCOME_PINS.pins.filter((pin) => pin.report === "c012-container").length + 1);
    expect(pinProblems("c012-kind", own.map((pin) => fail(pin.line, outcomeOf(pin))))).toEqual([]);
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
