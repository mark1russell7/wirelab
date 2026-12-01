import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { settleTargets } from "../targets/settle-targets.ts";
import { runSettleProbe, settleCaseProblems, settleText, settleVerdict, type SettleResult } from "./c007.ts";
import { writeReport } from "./report.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, as in `replies.test.ts`. */
const arm = currentArm(process.env);
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** The arm of this run is an arm of the settle probe: its class is C007, and each of its targets is a settle target. */
const settleArm = arm !== undefined && arm.arm.class === "C007" && arm.arm.targets.every((id) => settleTargets.some((one) => one.id === id));

/** The finding of each case that fails on the version of the rig. */
const KNOWN: Readonly<Record<string, string>> = {
  "realtime-js/push-buffer | the first of 101 pushes before the join, which the buffer drops": "F0018",
  "socket.io-client/volatile | a volatile emitWithAck with no timeout while the client connects": "F0056",
  "mqtt/topic-alias | a QoS 1 publish with a Topic Alias above the maximum": "F0090",
  "viem/subscribe | an IPC subscribe that the peer cuts": "F0157",
  "viem/subscribe | a WebSocket unsubscribe while the socket is closed": "F0153",
  "birpc/on-request | a call that the peer answers, through a hook that does not wait for next()": "F0187",
  "birpc/on-request | a call that the peer does not answer, through a hook that does not wait for next()": "F0187",
};

/** This function gives one line for a case or a result: the target and the detail. */
const line = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of the targets with an id in `ids`, in the order of the cases. */
const knownFails = (ids: readonly string[]): string[] =>
  settleTargets
    .filter((target) => ids.includes(target.id))
    .flatMap((target) => target.cases.map((one) => line({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN[one] !== undefined);

/** This function checks each result of a run against the known fails of `ids`. */
function expectKnown(results: readonly SettleResult[], ids: readonly string[], fails: readonly string[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${line(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.verdict === "fail").map(line)).toEqual(fails);
  expect(ids.length).toBeGreaterThan(0);
}

describe("the cases of C007", () => {
  it("use only values of the catalog, and each target has a control", () => {
    expect(settleCaseProblems(settleTargets)).toEqual([]);
    for (const target of settleTargets) expect(target.cases.some((one) => one.control === true)).toBe(true);
  });

  it("name a finding of C007 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === "C007").map((one) => one.finding);
    const cases = settleTargets.flatMap((target) => target.cases.map((one) => ({ line: line({ target: target.id, detail: one.detail }), one })));
    for (const [key, finding] of Object.entries(KNOWN)) {
      expect(ofClass).toContain(finding);
      expect(cases.find((each) => each.line === key)?.one.control, key).toBe(undefined);
    }
  });
});

describe("the oracle of C007", () => {
  const report = { escapes: [], outcome: { settled: true, outcome: "rejected TimeoutError" }, fault: undefined, resources: [] };
  it("passes a settled call, and fails a pending call", () => {
    expect(settleVerdict({ report, exitMs: undefined })).toBe("pass");
    const pending = { ...report, outcome: { settled: false, outcome: "no outcome in 2000 ms" } };
    expect(settleVerdict({ report: pending, exitMs: undefined })).toBe("fail");
    expect(settleText({ report: pending, exitMs: undefined })).toBe("pending (no outcome in 2000 ms)");
  });

  it("gives no verdict for a fault of the rig", () => {
    expect(settleVerdict({ report: { ...report, outcome: undefined, fault: "The scenario failed: Error: port" }, exitMs: undefined })).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("the settle probe of C007 on each settle target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runSettleProbe(settleTargets);
    writeReport(results, "c007-settles");
    const ids = settleTargets.map((one) => one.id);
    expectKnown(results, ids, knownFails(ids));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && settleArm)("the settle probe of C007 on an arm", () => {
  it("finds the known fails on the base commit, and no fail on the fix", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const targets = settleTargets.filter((one) => arm.arm.targets.includes(one.id));
    const results = await runSettleProbe(targets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    const ids = targets.map((one) => one.id);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    expectKnown(results, ids, arm.kind === "base" ? knownFails(ids) : []);
  }, 300_000);
});
