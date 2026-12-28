import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { LOAD_GLOBALS, loadGlobalTargets, LOADS, loadWithout } from "../targets/load-globals.ts";
import { callValues, missingGlobalTargets, withoutGlobal } from "../targets/missing-globals.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c051.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = missingGlobalTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C051: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, missingGlobalTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, missingGlobalTargets)).toEqual([]);
    for (const target of missingGlobalTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(missingGlobalTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C051 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(missingGlobalTargets, (one) => one.control === true);
    const lines = valueLines(missingGlobalTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(missingGlobalTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the load of each client with no optional global", () => {
  it("uses only values of the catalog, and each target has a control and one case for each global", () => {
    expect(valueCaseProblems(CLASS_ID, loadGlobalTargets)).toEqual([]);
    const lines = valueLines(loadGlobalTargets);
    expect(new Set(lines).size).toBe(lines.length);
    for (const target of loadGlobalTargets) expect(target.cases.map((one) => one.control === true), target.id).toEqual([true, ...LOAD_GLOBALS.map(() => false)]);
  });

  it("gives the error of a module that reads an absent global, and the load of a module that does not", async () => {
    const reads = "data:text/javascript,console.log('text of the module');export default WebSocket.name";
    expect(await loadWithout(reads)).toEqual([LOADS]);
    expect(await loadWithout(reads, "WebSocket")).toEqual(["ReferenceError: WebSocket is not defined"]);
    expect(await loadWithout("data:text/javascript,export default typeof WebSocket", "WebSocket")).toEqual([LOADS]);
  });
});

describe("the oracle of C051", () => {
  it("gives the value of a call, or the name and message of its error", () => {
    expect(callValues(() => "a subject")).toEqual(["returns", "a subject"]);
    expect(callValues(() => {
      throw new TypeError("bad");
    })).toEqual(["throws TypeError", "message bad"]);
  });

  it("removes a global only for the call, and puts it back after an error", () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    expect(withoutGlobal("crypto", () => typeof Reflect.get(globalThis, "crypto"))).toBe("undefined");
    expect(() => withoutGlobal("crypto", () => {
      throw new Error("in the call");
    })).toThrow("in the call");
    expect(Object.getOwnPropertyDescriptor(globalThis, "crypto")).toEqual(before);
  });

  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["returns", "id a UUID"] }, ["returns", "id a UUID"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["throws ReferenceError", "message crypto is not defined"] }, ["returns", "id a UUID"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["returns", "id a UUID"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C051 on each target with an optional global", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(missingGlobalTargets);
    writeReport(results, "c051-missing-globals");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });

  it("loads each client with one optional global absent", async () => {
    const results = await runProbe(loadGlobalTargets);
    writeReport(results, "c051-load-globals");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(loadGlobalTargets));
  }, 300_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C051 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = missingGlobalTargets.filter((one) => arm.arm.targets.includes(one.id));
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
