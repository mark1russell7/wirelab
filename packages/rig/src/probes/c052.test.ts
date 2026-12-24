import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { deepFreeze, inputOptionTargets, shapeChange, shapeOf, UNCHANGED } from "../targets/input-options.ts";
import { inputState, inputWriteTargets, tusNextBoundariesTarget } from "../targets/input-writes.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c052.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each target of the class: the targets of one known write, and one call of each other client. */
const allTargets: readonly ValueTarget[] = [...inputWriteTargets, ...inputOptionTargets];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = inputWriteTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C052: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, allTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, allTargets)).toEqual([]);
    for (const target of allTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(allTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C052 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(allTargets, (one) => one.control === true);
    const lines = valueLines(allTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(inputWriteTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C052", () => {
  it("finds a change of the input, also a change of a nested object", () => {
    const input = { parts: [{ start: 0, end: 10 }] };
    const before = JSON.stringify(input);
    expect(inputState(before, input)).toBe("input unchanged");
    Object.assign(input.parts[0] ?? {}, { uploadUrl: "http://peer.invalid/files/1" });
    expect(inputState(before, input)).toBe("input changed");
  });

  it("reads an object with a null prototype as a plain object", () => {
    const state: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    state["u1"] = { metas: [] };
    expect(inputState(JSON.stringify({ u1: { metas: [] } }), state)).toBe("input unchanged");
    Reflect.deleteProperty(state, "u1");
    expect(inputState(JSON.stringify({ u1: { metas: [] } }), state)).toBe("input changed");
  });

  it("names each property that a call adds, removes or changes, and a new object one time", () => {
    const input = { a: [1], b: { c: "x" } };
    const before = shapeOf(input);
    expect(shapeChange(before, shapeOf(input))).toBe(UNCHANGED);
    expect(shapeChange(before, shapeOf({ a: [1], b: { c: "y" }, d: { e: { f: 1 } } }))).toBe("added input.b.c: string y, added input.d: an object, removed input.b.c: string x");
    expect(shapeChange(before, shapeOf({ a: [1] }))).toBe("removed input.b: an object");
  });

  it("freezes each plain object and each array of an input, and not an instance of a class", () => {
    const instance = new Map<string, number>();
    const input = deepFreeze({ a: [{ b: 1 }], instance });
    expect([Object.isFrozen(input), Object.isFrozen(input.a), Object.isFrozen(input.a[0]), Object.isFrozen(instance)]).toEqual([true, true, true, false]);
    expect(shapeOf(input)).toContain("input.instance: an instance");
  });

  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["onSuccess", "input unchanged"] }, ["onSuccess", "input unchanged"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["onSuccess", "input changed"] }, ["onSuccess", "input unchanged"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["onSuccess", "input unchanged"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C052 on each target with an input of the app", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(inputWriteTargets);
    writeReport(results, "c052-input-writes");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });

  it("finds a write into the options or the value of each other client, with the known fails", async () => {
    const results = await runProbe(inputOptionTargets);
    writeReport(results, "c052-input-options");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(inputOptionTargets));
  });

  it("passes each case on the release of tus-js-client with the fix", async () => {
    const results = await runProbe([tusNextBoundariesTarget]);
    expectSound(results);
    expect(replyFailLines(results)).toEqual([]);
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C052 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = inputWriteTargets.filter((one) => arm.arm.targets.includes(one.id));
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
