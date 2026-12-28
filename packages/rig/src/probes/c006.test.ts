import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyListenerTargets } from "../targets/amplify-realtime.ts";
import { callListenerTargets } from "../targets/call-life-sweeps.ts";
import { keptRegistrationTargets, wireKeptRegistrationTargets } from "../targets/kept-registrations.ts";
import { keptListenerTargets } from "../targets/life-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c006.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = keptRegistrationTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C006: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, keptRegistrationTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, keptRegistrationTargets)).toEqual([]);
    for (const target of keptRegistrationTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(keptRegistrationTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C006 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(keptRegistrationTargets, (one) => one.control === true);
    const lines = valueLines(keptRegistrationTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(keptRegistrationTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C006", () => {
  const wire = wireKeptRegistrationTargets();

  it("are the targets in memory, with their lines and their controls", () => {
    expect(wire.map((one) => one.id)).toEqual(keptRegistrationTargets.map((one) => one.id));
    expect(valueLines(wire)).toEqual(valueLines(keptRegistrationTargets));
    expect(wire.flatMap((target) => target.cases.map((one) => one.control === true))).toEqual(keptRegistrationTargets.flatMap((target) => target.cases.map((one) => one.control === true)));
  });

  it("expect no growth of the registrations and of the open connections", () => {
    for (const one of wire.flatMap((target) => target.cases)) expect(one.expected).toEqual(["growth 0", "connections growth 0"]);
  });
});

describe("the oracle of C006", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["growth 0"] }, ["growth 0"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["growth 19"] }, ["growth 0"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["growth 0"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C006 after each cycle of an operation", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(keptRegistrationTargets);
    writeReport(results, "c006-kept-registrations");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(rigEnabled)("C006 on a peer at the rung process", () => {
  it("finds the known instances again on a WebSocket peer with a connection ledger, and each control passes", async () => {
    // The peer listens on the loopback address. The arm of `c006.container.test.ts` sends the same cases through the fault proxy.
    const wire = wireKeptRegistrationTargets();
    const results = await runProbe(wire);
    writeReport(results, "c006-kept-registrations-wire");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(wire));
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C006 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = keptRegistrationTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "kept-listener", keptListenerTargets);
describeSweep(CLASS_ID, "amplify-listener", amplifyListenerTargets);
describeSweep(CLASS_ID, "call-listener", callListenerTargets);
