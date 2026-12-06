import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { CLOSE_ORACLE, closeArgTargets, NATIVE_CLOSE, nativeClose, rxjsErrorCloseTarget, type CloseCall } from "../targets/close-args.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c015.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = closeArgTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C015: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, closeArgTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, closeArgTargets)).toEqual([]);
    for (const target of closeArgTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(closeArgTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C015 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(closeArgTargets, (one) => one.control === true);
    const lines = valueLines(closeArgTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(closeArgTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("take the expected value of a WebSocket API from the native table, and of rxjs from the oracle of the class", () => {
    const native = new Set(Object.values(NATIVE_CLOSE).map((lines) => JSON.stringify(lines)));
    for (const target of closeArgTargets) {
      for (const one of target.cases) {
        const line = replyLine({ target: target.id, detail: one.detail });
        if (target === rxjsErrorCloseTarget) expect(one.expected, line).toEqual(CLOSE_ORACLE);
        else expect(native.has(JSON.stringify(one.expected)), line).toBe(true);
      }
    }
  });
});

describe("the oracle of C015", () => {
  it("passes only the exact lines of the reference", () => {
    expect(exactValue({ kind: "value", values: ["throws", "open", "the peer gets a message"] }, ["throws", "open", "the peer gets a message"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["returns", "closing or closed", "the peer gets a message"] }, ["throws", "open", "the peer gets a message"])).toBe("fail");
    expect(exactValue({ kind: "value", values: ["a throw escapes", "the socket stays open", "no close frame"] }, CLOSE_ORACLE)).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, CLOSE_ORACLE)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C015 on the native WebSocket", () => {
  it("gives the lines of the table for each close call, so the table is the differential reference", async () => {
    const calls = Object.keys(NATIVE_CLOSE) as CloseCall[];
    const seen: Record<string, readonly string[]> = {};
    for (const call of calls) seen[call] = await nativeClose(call);
    expect(seen).toEqual(NATIVE_CLOSE);
  }, 60_000);
});

describe.runIf(rigEnabled)("C015 on the close arguments", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(closeArgTargets);
    writeReport(results, "c015-close-args");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C015 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = closeArgTargets.filter((one) => arm.arm.targets.includes(one.id));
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
