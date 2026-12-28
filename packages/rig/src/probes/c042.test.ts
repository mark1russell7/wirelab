import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { aws4fetchTarget, graphqlRequestTarget, optionFormTargets, partysocketTarget } from "../targets/option-forms.ts";
import { callOptionTargets } from "../targets/option-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c042.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = optionFormTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C042: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, optionFormTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, optionFormTargets)).toEqual([]);
    for (const target of optionFormTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(optionFormTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C042 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(optionFormTargets, (one) => one.control === true);
    const lines = valueLines(optionFormTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(optionFormTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C042", () => {
  it("have the ids, the lines and the controls of the memory targets", () => {
    const wire = [graphqlRequestTarget("wire"), aws4fetchTarget("wire"), partysocketTarget("wire")];
    expect(wire.map((one) => one.id)).toEqual(optionFormTargets.map((one) => one.id));
    expect(valueLines(wire)).toEqual(valueLines(optionFormTargets));
    expect(valueLines(wire, (one) => one.control === true)).toEqual(valueLines(optionFormTargets, (one) => one.control === true));
  });

  it("expect the values of the memory targets, but the paths of the room URLs of partysocket", () => {
    expect(graphqlRequestTarget("wire").cases.map((one) => one.expected)).toEqual(graphqlRequestTarget("memory").cases.map((one) => one.expected));
    expect(aws4fetchTarget("wire").cases.map((one) => one.expected)).toEqual(aws4fetchTarget("memory").cases.map((one) => one.expected));
    expect(partysocketTarget("wire").cases.map((one) => one.expected[0])).toEqual([
      "path /parties/main/b",
      "path /parties/main/b/x",
      "path /parties/main/b/x",
      "path /parties/p2/a",
      "path /parties/p2/b",
      "id kept",
      "id kept",
    ]);
  });
});

describe("the oracle of C042", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["method POST"] }, ["method POST"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["method GET"] }, ["method POST"])).toBe("fail");
    expect(exactValue({ kind: "error", name: "TypeError", code: "", message: "Request with GET/HEAD method cannot have body." }, ["method GET"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["id kept"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C042 on each option target", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(optionFormTargets);
    writeReport(results, "c042-option-forms");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C042 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = optionFormTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "call-option", callOptionTargets);
