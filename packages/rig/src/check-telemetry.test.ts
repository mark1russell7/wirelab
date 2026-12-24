import { seedOf } from "@mark1russell7/rigor-generators";
import type { OutcomePins } from "@mark1russell7/rigor-testkit/outcome-pins";
import { SpanStatusCode } from "@opentelemetry/api";
import { catalog } from "@wirelab/catalog";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureChecks, type CheckCapture } from "./check-capture.ts";
import { CHECK_SCOPE, DURATION_LIMITS, observeCheck } from "./check-telemetry.ts";
import { checkOutcomePins, holdOutcomePins, OutcomePinError } from "./probes/outcome-pins.ts";
import { writeReport } from "./probes/report.ts";
import { checkPublicRun, publicRunProblems } from "./security-gate.ts";
import { exportsTelemetry } from "./telemetry.ts";

/** The pins of one report `r`. */
const pins: OutcomePins = {
  sources: [],
  skip: [],
  pins: [
    { report: "r", line: "a", rule: "exact", outcomes: ["x"] },
    { report: "r", line: "b", rule: "exact", outcomes: ["y"] },
  ],
};

/** A failed result with the line `line` and the outcome `outcome`. */
const fail = (line: string, outcome: string) => ({ target: line, outcome, verdict: "fail" });

/** The point of the duration of one check. Its buckets have limits in seconds, so a check of some milliseconds has its own bucket. */
const durationPoint = (name: string, outcome: string) => ({
  name: "rig.check.duration",
  attributes: { "rig.check.name": name, "rig.check.outcome": outcome },
  value: { count: 1, buckets: { boundaries: [...DURATION_LIMITS] } },
});

/** This function gives the error that `call` throws. */
function thrown(call: () => void): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("The call threw no error.");
}

describe("the telemetry of a check", () => {
  let capture: CheckCapture;
  beforeEach(() => {
    capture = captureChecks();
  });
  afterEach(() => capture.end());

  it("gives a span with no error, the duration and no problem for a report that agrees with its pins", async () => {
    holdOutcomePins("r", [fail("a", "x"), fail("b", "y")], pins);
    const spans = await capture.telemetry.spans();
    expect(spans.map((span) => [span.name, span.instrumentationScope.name])).toEqual([["rig.check outcome-pins", CHECK_SCOPE]]);
    expect(spans[0]?.attributes).toEqual({ "rig.check.name": "outcome-pins", "rig.report": "r", "rig.check.problem_count": 0, "rig.check.outcome": "ok" });
    expect(spans[0]?.status.code).toBe(SpanStatusCode.UNSET);
    expect(await capture.telemetry.logRecords()).toEqual([]);
    expect(await capture.telemetry.metricPoints()).toMatchObject([durationPoint("outcome-pins", "ok")]);
  });

  it("gives a failed span, a count for each kind and one error record with the trace for a report that breaks its pins", async () => {
    const error = thrown(() => {
      holdOutcomePins("r", [fail("a", "z"), fail("c", "1"), fail("d", "2")], pins);
    });
    if (!(error instanceof OutcomePinError)) throw new Error("The gate threw another error.");
    const [span] = await capture.telemetry.spans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes).toMatchObject({ "rig.report": "r", "rig.check.problem_count": 4, "rig.check.outcome": "problems" });
    expect(await capture.problemCounts()).toEqual({ "outcome-pins changed": 1, "outcome-pins unpinned": 2, "outcome-pins gone": 1 });

    const records = await capture.telemetry.logRecords();
    expect(records.map((one) => [one.severityText, one.instrumentationScope.name])).toEqual([["ERROR", CHECK_SCOPE]]);
    expect(records[0]?.attributes).toMatchObject({ "exception.type": "OutcomePinError", "error.record.id": error.record?.id, "rig.report": "r", "rig.check.name": "outcome-pins" });
    const { traceId, spanId } = span?.spanContext() ?? {};
    expect(records[0]?.spanContext).toMatchObject({ traceId, spanId });
    expect(error.record).toMatchObject({ name: "OutcomePinError", message: error.message, traceId, spanId });
  });

  it("covers the gate that each probe test starts through writeReport", async () => {
    expect(thrown(() => { writeReport([fail("a", "x")], "no-such-report"); })).toBeInstanceOf(OutcomePinError);
    expect((await capture.telemetry.spans()).map((span) => span.attributes["rig.report"])).toEqual(["no-such-report"]);
    expect(await capture.problemCounts()).toEqual({ "outcome-pins unpinned": 1 });
  });

  it("covers the gate of the public runs, and keeps its texts", async () => {
    const problems = publicRunProblems(catalog, "C021", ["apache-arrow", "no-such-package"]);
    expect(problems).toHaveLength(1);
    expect(publicRunProblems(catalog, "C999", ["apache-arrow"])).toEqual(["The catalog has no class C999."]);
    expect(await capture.problemCounts()).toEqual({ "public-run held": 1, "public-run unknown-class": 1 });
    expect((await capture.telemetry.logRecords()).map((one) => one.attributes["exception.type"])).toEqual(["PublicRunError", "PublicRunError"]);
    expect(checkPublicRun(catalog, "C021", ["apache-arrow"]).failure).toBeUndefined();
  });

  it("reports an error that the check throws, and throws it again", async () => {
    const broken = new TypeError("no list");
    const error = thrown(() => {
      observeCheck({
        name: "broken",
        find: () => {
          throw broken;
        },
        kindOf: () => "none",
        errorOf: () => new Error("no problem"),
      });
    });
    expect(error).toBe(broken);
    const [span] = await capture.telemetry.spans();
    expect([span?.status.code, span?.attributes["rig.check.outcome"]]).toEqual([SpanStatusCode.ERROR, "error"]);
    expect((await capture.telemetry.logRecords()).map((one) => one.attributes["exception.type"])).toEqual(["TypeError"]);
    expect(await capture.telemetry.metricPoints()).toMatchObject([durationPoint("broken", "error")]);
  });

  it("counts each problem one time, with its kind (property)", async () => {
    const problems = fc.array(fc.constantFrom("one", "two", "three"), { maxLength: 12 });
    await fc.assert(
      fc.asyncProperty(problems, async (kinds) => {
        await capture.telemetry.reset();
        const result = observeCheck({ name: "drawn", find: () => kinds, kindOf: (kind) => kind, errorOf: (all) => new Error(String(all.length)) });
        expect(result.problems).toEqual(kinds);
        expect(result.failure === undefined).toBe(kinds.length === 0);
        const expected: Record<string, number> = {};
        for (const kind of kinds) expected[`drawn ${kind}`] = (expected[`drawn ${kind}`] ?? 0) + 1;
        expect(await capture.problemCounts()).toEqual(expected);
      }),
      { seed: seedOf("check-telemetry counts"), numRuns: 100 },
    );
  });
});

// A run of vitest with an endpoint has an SDK, so this test holds only without one.
describe.skipIf(exportsTelemetry(process.env))("a check with no SDK", () => {
  it("gives the same problems, and an error record with no trace", () => {
    const { problems, failure } = checkOutcomePins("r", [fail("a", "z")], pins);
    expect(problems.map((one) => one.kind)).toEqual(["changed", "gone"]);
    expect(failure?.error.record).toBe(failure?.record);
    expect(failure?.record.traceId).toBeUndefined();
    expect(failure?.record.message).toBe(failure?.error.message);
  });
});
