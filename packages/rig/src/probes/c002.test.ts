import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { protoKeyTargets, shapeValues } from "../targets/proto-keys.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c002.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = protoKeyTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C002: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, protoKeyTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, protoKeyTargets)).toEqual([]);
    for (const target of protoKeyTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(protoKeyTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C002 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(protoKeyTargets, (one) => one.control === true);
    const lines = valueLines(protoKeyTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(protoKeyTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C002", () => {
  it("gives the prototype and the own keys of a result", () => {
    expect(shapeValues(JSON.parse('{"__proto__":[1]}') as object)).toEqual(["prototype Object.prototype", "own keys __proto__"]);
    const replaced: Record<string, unknown> = {};
    replaced["__proto__"] = [1];
    expect(shapeValues(replaced)).toEqual(["prototype an array", "own keys "]);
    expect(shapeValues(Object.create(null) as object)).toEqual(["prototype null", "own keys "]);
  });

  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["prototype Object.prototype", "own keys __proto__"] }, ["prototype Object.prototype", "own keys __proto__"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["prototype an array", "own keys "] }, ["prototype Object.prototype", "own keys __proto__"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "SyntaxError", code: "", message: "Unexpected token" }, ["prototype Object.prototype", "own keys user-1"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["prototype Object.prototype", "own keys user-1"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C002 on each key target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(protoKeyTargets);
    writeReport(results, "c002-proto-keys");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C002 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = protoKeyTargets.filter((one) => arm.arm.targets.includes(one.id));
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
