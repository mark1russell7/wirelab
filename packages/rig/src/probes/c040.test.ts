import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { acceptHeaderTargets, NO_CONTROL, SPEC_ACCEPT } from "../targets/accept-headers.ts";
import { acceptFieldTargets } from "../targets/header-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c040.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = acceptHeaderTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C040: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, acceptHeaderTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a bad case and a control, or a reason for no control", () => {
    expect(valueCaseProblems(CLASS_ID, acceptHeaderTargets)).toEqual([]);
    for (const target of acceptHeaderTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(NO_CONTROL[target.id] === undefined);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a known finding of the target as the reason of each target with no control", () => {
    for (const [id, reason] of Object.entries(NO_CONTROL)) {
      const findings = Object.entries(KNOWN).filter(([line]) => line.startsWith(`${id} | `)).map(([, finding]) => finding);
      expect(findings, id).toContain(reason.split(":")[0]);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(acceptHeaderTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C040 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(acceptHeaderTargets, (one) => one.control === true);
    const lines = valueLines(acceptHeaderTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(acceptHeaderTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C040", () => {
  it("passes only the exact value of the reference", () => {
    const spec = [`accept ${SPEC_ACCEPT}`];
    expect(exactValue({ kind: "value", values: spec }, spec)).toBe("pass");
    expect(exactValue({ kind: "value", values: ["accept application/graphql-response+json, application/json"] }, spec)).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, spec)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C040 on the Accept field of each client", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(acceptHeaderTargets);
    writeReport(results, "c040-accept-headers");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });

});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C040 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = acceptHeaderTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "accept-field", acceptFieldTargets);
