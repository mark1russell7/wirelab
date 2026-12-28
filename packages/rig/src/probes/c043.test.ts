import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyFalsyTargets } from "../targets/amplify-realtime.ts";
import { falsyOptionTargets } from "../targets/falsy-sweeps.ts";
import { falsyTargets, falsyValueTargets } from "../targets/falsy-values.ts";
import type { ValueTarget } from "../targets/target.ts";
import { falsyCodecTargets } from "../targets/falsy-codecs.ts";
import { emptyReplyTargets, falsyVariableTargets } from "../targets/http-sweeps.ts";
import { falsyMessageTargets } from "../targets/socket-sweeps.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c043.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = falsyValueTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C043: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, falsyValueTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, falsyValueTargets)).toEqual([]);
    for (const target of falsyValueTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(falsyValueTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C043 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(falsyValueTargets, (one) => one.control === true);
    const lines = valueLines(falsyValueTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(falsyValueTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C043", () => {
  const wire = falsyTargets("wire");

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, wire)).toEqual([]);
    for (const target of wire) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("have the ids of the targets in memory, and only lines of the targets in memory", () => {
    expect(wire.map((one) => one.id)).toEqual(falsyValueTargets.map((one) => one.id));
    expect(valueLines(falsyValueTargets)).toEqual(expect.arrayContaining(valueLines(wire)));
  });

  it("have the cases and the values of the targets in memory, except the delay options of socket.io-client", () => {
    for (const [index, target] of wire.entries()) {
      const memory = falsyValueTargets[index];
      if (memory === undefined || target.id === "socket.io-client/manager-options") continue;
      expect(valueLines([target]), target.id).toEqual(valueLines([memory]));
      expect(target.cases.map((one) => one.expected), target.id).toEqual(memory.cases.map((one) => one.expected));
    }
  });

  it("give socket.io-client only the cases of reconnectionAttempts, and a correct manager makes no reconnect attempt", () => {
    const [manager] = wire;
    expect(valueLines(manager === undefined ? [] : [manager])).toEqual(valueLines(falsyValueTargets.slice(0, 1)).filter((line) => line.includes("reconnectionAttempts")));
    expect(manager?.cases.map((one) => one.expected)).toEqual([["no reconnect attempt"], ["no reconnect attempt"]]);
  });
});

describe("the oracle of C043", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["value 0"] }, ["value 0"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["value Infinity"] }, ["value 0"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["value 0"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C043 on each target with a falsy value", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(falsyValueTargets);
    writeReport(results, "c043-falsy-values");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });

});

/** The arm of this run is an arm of these targets. The arms of the sweeps have their test in `sweep.test-setup.ts`. */
const falsyArm = arm?.arm.class === CLASS_ID && falsyValueTargets.some((one) => arm.arm.targets.includes(one.id));

describe.runIf(process.env["RIG"] === "1" && falsyArm)("C043 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = falsyValueTargets.filter((one) => arm.arm.targets.includes(one.id));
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
  });
});

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "empty-replies", emptyReplyTargets);
describeSweep(CLASS_ID, "falsy-variables", falsyVariableTargets);
describeSweep(CLASS_ID, "falsy-codecs", falsyCodecTargets);
describeSweep(CLASS_ID, "falsy-messages", falsyMessageTargets);
describeSweep(CLASS_ID, "amplify-falsy", amplifyFalsyTargets);
describeSweep(CLASS_ID, "falsy-option", falsyOptionTargets);
