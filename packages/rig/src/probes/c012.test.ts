import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyLiveTargets } from "../targets/amplify-realtime.ts";
import { reconnectStateTargets, wireReconnectStateTargets } from "../targets/reconnect-state.ts";
import { carriedOperationTargets } from "../targets/reconnect-sweeps.ts";
import { queuedRequestTargets } from "../targets/retry-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c012.ts";
import { isFixedFail } from "./fixed-fails.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = reconnectStateTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C012: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, reconnectStateTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, reconnectStateTargets)).toEqual([]);
    for (const target of reconnectStateTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(reconnectStateTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C012 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(reconnectStateTargets, (one) => one.control === true);
    const lines = valueLines(reconnectStateTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, or a release that fixed it", () => {
    expect(valueLines(reconnectStateTargets, (one) => one.control !== true).filter((line) => !isFixedFail(line))).toEqual(knownFails());
  });
});

describe("the wire targets of C012", () => {
  const wire = wireReconnectStateTargets();

  it("are the targets in memory, with their lines, their controls and their expectations", () => {
    expect(wire.map((one) => one.id)).toEqual(reconnectStateTargets.map((one) => one.id));
    expect(valueLines(wire)).toEqual(valueLines(reconnectStateTargets));
    const shape = (targets: readonly ValueTarget[]) => targets.flatMap((target) => target.cases.map((one) => [one.control === true, one.expected]));
    expect(shape(wire)).toEqual(shape(reconnectStateTargets));
  });
});

describe("the oracle of C012", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["publish t qos 1 dup 1"] }, ["publish t qos 1 dup 1"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["publish t qos 1 dup 0"] }, ["publish t qos 1 dup 1"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "x" }, ["none"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["none"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C012 over a reconnect", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(reconnectStateTargets);
    writeReport(results, "c012-reconnect-state");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(rigEnabled)("C012 on a peer at the rung process", () => {
  it("finds the known instances again on a peer with a connection ledger, and each control passes", async () => {
    // The peer listens on the loopback address. The arm of `c012.container.test.ts` sends the same cases through the fault proxy.
    const wire = wireReconnectStateTargets();
    const results = await runProbe(wire);
    writeReport(results, "c012-reconnect-state-wire");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(wire));
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C012 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = reconnectStateTargets.filter((one) => arm.arm.targets.includes(one.id));
    expect(armTargets.map((one) => one.id)).toEqual(arm.arm.targets);
    const results = await runProbe(armTargets);
    writeReport(results, `arm-${arm.arm.id}-${arm.kind}`);
    expectSound(results);
    // The base build gives the fails of the release. Thus the build alone does not change the result.
    if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFails(armTargets));
    // The fix closes the cells that it covers. Each other known fail stays, and no new fail occurs.
    const covered = (line: string): boolean => (arm.arm.covers ?? [line]).some((cell) => line === cell || line.startsWith(`${cell} | `));
    if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFails(armTargets).filter((line) => !covered(line)));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  }, 60_000);
});

describeSweep(CLASS_ID, "amplify-live", amplifyLiveTargets);
describeSweep(CLASS_ID, "carried-operation", carriedOperationTargets);
describeSweep(CLASS_ID, "queued-request", queuedRequestTargets);
