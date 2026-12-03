import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { apacheArrowStateTarget } from "../targets/state-apache-arrow.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, runProbe } from "./c023.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each state target of C023. */
const targets: readonly ValueTarget[] = [apacheArrowStateTarget];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[]): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C023: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each form of Arrow IPC has a control", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const formsOf = (cases: typeof apacheArrowStateTarget.cases): string[] => [...new Set(cases.map((one) => one.detail.split(" | ")[0] ?? ""))].sort();
    const controls = apacheArrowStateTarget.cases.filter((one) => one.control === true);
    expect(formsOf(controls)).toEqual(formsOf(apacheArrowStateTarget.cases));
  });

  it("give each fault of the dictionary and of the schema, and expect a value only where the format allows the input", () => {
    const cells = apacheArrowStateTarget.cases.filter((one) => one.control !== true).map((one) => `${one.dims["state"] ?? ""} ${one.dims["fault"] ?? ""}`);
    for (const fault of ["never sent", "sent twice", "sent after use"]) {
      expect(cells, fault).toContain(`dictionary ${fault}`);
      expect(cells, fault).toContain(`schema ${fault}`);
    }
    const valued = apacheArrowStateTarget.cases.filter((one) => one.control !== true && one.expected.length > 0).map((one) => one.detail);
    expect(valued).toEqual(["stream | dictionary sent twice | tableFromIPC"]);
  });

  it("make valid bytes for each control: the reader gives the values of the control", async () => {
    for (const one of apacheArrowStateTarget.cases.filter((each) => each.control === true)) {
      const outcome = await one.run();
      expect(outcome, one.detail).toEqual({ kind: "value", values: one.expected });
    }
  });

  it("name a finding of C023 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(targets, (one) => one.control === true);
    const lines = valueLines(targets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });
});

describe.runIf(rigEnabled)("C023 on each state target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c023-state");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(targets));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C023 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = targets.filter((one) => arm.arm.targets.includes(one.id));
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
