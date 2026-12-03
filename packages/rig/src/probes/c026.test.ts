import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { bsonEjsonTarget } from "../targets/scalar-bson.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, runProbe } from "./c026.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { refusedOrExact, valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each scalar target of C026. */
const targets: readonly ValueTarget[] = [bsonEjsonTarget];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[]): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C026: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each wrapper has a control", () => {
    expect(valueCaseProblems(CLASS_ID, targets)).toEqual([]);
    const wrappers = new Set(targets.flatMap((target) => target.cases.map((one) => one.dims["wrapper"])));
    const controlled = new Set(targets.flatMap((target) => target.cases.filter((one) => one.control === true).map((one) => one.dims["wrapper"])));
    expect([...controlled].sort()).toEqual([...wrappers].sort());
  });

  it("name a finding of C026 for each known fail, and no known fail is a control", () => {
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

describe("the oracle of C026", () => {
  it("passes an error or the exact value, and fails a value of a scalar with no exact value", () => {
    expect(refusedOrExact({ kind: "error", name: "BSONError", code: "", message: "bad subtype" }, [])).toBe("pass");
    expect(refusedOrExact({ kind: "value", values: ["2147483648"] }, ["2147483648"])).toBe("pass");
    expect(refusedOrExact({ kind: "value", values: ["-2147483648"] }, ["2147483648"])).toBe("fail");
    expect(refusedOrExact({ kind: "value", values: ["0"] }, [])).toBe("fail");
    expect(refusedOrExact({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C026 on each scalar target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(targets);
    writeReport(results, "c026-scalars");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(targets));
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C026 on an arm", () => {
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
    const covered = (line: string): boolean => (arm.arm.covers ?? []).some((cell) => line.startsWith(`${cell} | `));
    if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFails(armTargets).filter((line) => !covered(line)));
    expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
  });
});
