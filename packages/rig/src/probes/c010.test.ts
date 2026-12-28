import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { callbackThrowTargets, wireCallbackTargets, workerCallbackTargets } from "../targets/callback-throws.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c010.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = callbackThrowTargets): string[] => knownFailLines(of);

/**
 * This function gives each result of a worker with no outcome. A target of `workerCallbackTargets` runs each case in a
 * worker. A worker that gives no outcome is a fault of the rig, not a fail of the target.
 */
function workerFaults(results: readonly ValueResult[]): string[] {
  const ofWorkers = results.filter((one) => workerCallbackTargets.some((target) => target.id === one.target));
  return ofWorkers.filter((one) => one.outcome.startsWith("error ")).map((one) => `${replyLine(one)}: ${one.outcome}`);
}

/** This function checks that each worker gives an outcome, that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(workerFaults(results)).toEqual([]);
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C010: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, callbackThrowTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, callbackThrowTargets)).toEqual([]);
    for (const target of callbackThrowTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(callbackThrowTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C010 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(callbackThrowTargets, (one) => one.control === true);
    const lines = valueLines(callbackThrowTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(callbackThrowTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C010", () => {
  it("are the targets of C010 that read their frames from a peer", () => {
    expect(wireCallbackTargets.map((one) => one.id)).toEqual(["sockjs-client/listener-throws"]);
    for (const target of wireCallbackTargets) expect(callbackThrowTargets).toContain(target);
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(wireCallbackTargets, (one) => one.control !== true)).toEqual(knownFailLines(wireCallbackTargets));
  });
});

describe("the check of the results of C010", () => {
  it("finds a worker with no outcome, because the verdict of such a result is a fail", () => {
    for (const { id, package: name, version } of workerCallbackTargets) {
      const lost: ValueResult = { target: id, package: name, version, class: CLASS_ID, detail: "a bad case", control: false, expected: "value []", outcome: "error Error The worker gave no outcome.", verdict: "fail" };
      expect(workerFaults([lost])).toEqual([`${id} | a bad case: error Error The worker gave no outcome.`]);
      expect(workerFaults([{ ...lost, outcome: "value []" }])).toEqual([]);
    }
  });
});

describe("the oracle of C010", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["onclose 1", "onclose 2"] }, ["onclose 1", "onclose 2"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["onclose 1"] }, ["onclose 1", "onclose 2"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["onclose 1", "onclose 2"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C010 when one callback throws", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(callbackThrowTargets);
    writeReport(results, "c010-callback-throws");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C010 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = callbackThrowTargets.filter((one) => arm.arm.targets.includes(one.id));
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
  }, 120_000);
});
