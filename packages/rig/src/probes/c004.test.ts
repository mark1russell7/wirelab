import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { drainTargets } from "../targets/drain-targets.ts";
import { DRAIN_MS, drainCaseProblems, drainText, drainVerdict, runDrainProbe, type DrainResult } from "./c004.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the drain probe: its class is C004, and each of its targets is a drain target. */
const drainArm = arm !== undefined && arm.arm.class === "C004" && arm.arm.targets.every((id) => drainTargets.some((one) => one.id === id));

/**
 * The finding of each case that fails on the version of the rig. In F0068, F0096 and F0224, the scenario counts the late
 * runs of a timer callback.
 */
const KNOWN: Readonly<Record<string, string>> = {
  "realtime-js/timers | httpSend with a fetch that rejects": "F0019",
  "realtime-js/timers | disconnect() after an open socket": "F0015",
  "partysocket/backoff | close() after the error of a refused upgrade": "F0049",
  "sockjs-client/timers | close() while xhr-streaming connects": "F0098",
  "pusher-js/reconnect | disconnect() while the client waits to reconnect after the close code 4100": "F0078",
  "stompjs/connect | deactivate() before CONNECTED, with a connectionTimeout of 5 s": "F0226",
  "stompjs/heartbeat | heartbeat lost, and the peer stops reading": "F0224",
  "sockjs-client/fallback | websocket fails after 1 s, xhr-polling opens after 1.5 s": "F0096",
  "sockjs-client/info | close() before the timer that starts the request of /info": "F0068",
};

/** This function gives one line for a case or a result: the target and the detail. */
const line = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of the targets with an id in `ids`, in the order of the cases. */
const knownFails = (ids: readonly string[]): string[] =>
  drainTargets
    .filter((target) => ids.includes(target.id))
    .flatMap((target) => target.cases.map((one) => line({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN[one] !== undefined);

/** This function checks each result of a run against the known fails of `ids`. */
function expectKnown(results: readonly DrainResult[], ids: readonly string[], fails: readonly string[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.verdict === "fail").map(line)).toEqual(fails);
  expect(ids.length).toBeGreaterThan(0);
}

describe("the cases of C004", () => {
  it("use only values of the catalog, and each target has a control", () => {
    expect(drainCaseProblems(drainTargets)).toEqual([]);
    for (const target of drainTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("name a finding of C004 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C004").map((one) => one.finding);
    const cases = drainTargets.flatMap((target) => target.cases.map((one) => ({ line: line({ target: target.id, detail: one.detail }), one })));
    for (const [key, finding] of Object.entries(KNOWN)) {
      expect(ofClass).toContain(finding);
      expect(cases.find((each) => each.line === key)?.one.control, key).toBe(undefined);
    }
  });
});

describe("the oracle of C004", () => {
  const report = { escapes: [], outcome: { settled: true, outcome: "close event" }, fault: undefined, resources: ["Timeout"] };
  it("passes only a settled scenario whose worker ends in the limit", () => {
    expect(drainVerdict({ report, exitMs: 12 })).toBe("pass");
    expect(drainVerdict({ report, exitMs: undefined })).toBe("fail");
    expect(drainText({ report, exitMs: undefined })).toBe(`settled (close event), the worker was alive ${String(DRAIN_MS)} ms after the report, with Timeout`);
  });

  it("fails a scenario with a late run of a timer callback, also when the worker ends", () => {
    const late = { ...report, outcome: { settled: true, outcome: "12 calls of onHeartbeatLost in 1200 ms", lateCallbacks: 11 } };
    expect(drainVerdict({ report: late, exitMs: 12 })).toBe("fail");
    expect(drainText({ report: late, exitMs: 12 })).toBe("settled (12 calls of onHeartbeatLost in 1200 ms), 11 late runs of a timer callback, the worker ended 12 ms after the report");
    expect(drainVerdict({ report: { ...late, outcome: { ...late.outcome, lateCallbacks: 0 } }, exitMs: 12 })).toBe("pass");
  });

  it("gives no verdict for a fault of the rig or a trigger that did not resolve", () => {
    expect(drainVerdict({ report: { ...report, outcome: undefined, fault: "The scenario failed: Error: port" }, exitMs: undefined })).toBe("inconclusive");
    expect(drainVerdict({ report: { ...report, outcome: { settled: false, outcome: "no outcome in 3000 ms" } }, exitMs: 5 })).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("the drain probe of C004 on each drain target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runDrainProbe(drainTargets);
    writeReport(results, "c004-drains");
    const ids = drainTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && drainArm)("the drain probe of C004 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = drainTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runDrainProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    const ids = targets.map((one) => one.id);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expectKnown(results, ids, arm.kind === "base" ? knownFails(ids) : []);
  }, 300_000);
});
