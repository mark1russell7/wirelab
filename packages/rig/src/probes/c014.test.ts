import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { nativeEventTargets } from "../targets/reconnect-sweeps.ts";
import { terminalEventTargets } from "../targets/terminal-events.ts";
import { NATIVE_EVENTS, nativeEvents, type Script } from "../targets/terminal-peer.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, knownFailLines, runProbe } from "./c014.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = terminalEventTargets): string[] => knownFailLines(of);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C014: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, terminalEventTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, terminalEventTargets)).toEqual([]);
    for (const target of terminalEventTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(terminalEventTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C014 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(terminalEventTargets, (one) => one.control === true);
    const lines = valueLines(terminalEventTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(terminalEventTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("take the expected value of each case from the table of the native WebSocket", () => {
    const native = new Set(Object.values(NATIVE_EVENTS).map((events) => JSON.stringify(events)));
    for (const target of terminalEventTargets) {
      for (const one of target.cases) expect(native.has(JSON.stringify(one.expected)), replyLine({ target: target.id, detail: one.detail })).toBe(true);
    }
  });
});

describe("the oracle of C014", () => {
  it("passes only the exact events of the reference", () => {
    expect(exactValue({ kind: "value", values: ["open", 'close 1000 "" clean=true'] }, ["open", 'close 1000 "" clean=true'])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["open", 'close 1000 "unknown reason" clean=true'] }, ["open", 'close 1000 "" clean=true'])).toBe("fail");
    expect(exactValue({ kind: "value", values: ["none"] }, ["error", 'close 1006 "" clean=false'])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["none"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C014 on the native WebSocket", () => {
  it("gives the events of the table for each script, so the table is the differential reference", async () => {
    const scripts = Object.keys(NATIVE_EVENTS) as Script[];
    const seen: Record<string, readonly string[]> = {};
    for (const script of scripts) seen[script] = await nativeEvents(script);
    expect(seen).toEqual(NATIVE_EVENTS);
  }, 60_000);
});

describe.runIf(rigEnabled)("C014 on the terminal events", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(terminalEventTargets);
    writeReport(results, "c014-terminal-events");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C014 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = terminalEventTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "native-event", nativeEventTargets);
