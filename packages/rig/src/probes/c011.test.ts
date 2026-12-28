import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { oldCallTargets } from "../targets/call-life-sweeps.ts";
import { lateEventTargets, wireLateEventTargets } from "../targets/late-events.ts";
import { amplifyFixedRetryTarget, latePeerTargets } from "../targets/late-peer-events.ts";
import { oldConnectionTargets } from "../targets/life-sweeps.ts";
import { reopenedTargets } from "../targets/retry-sweeps.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c011.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** Each target of the rung `process`: the targets on sockets in memory, and the targets with their own peers. */
const processTargets: readonly ValueTarget[] = [...lateEventTargets, ...latePeerTargets];

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[]): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C011: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, processTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, processTargets)).toEqual([]);
    for (const target of processTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(processTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C011 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(processTargets, (one) => one.control === true);
    const lines = valueLines(processTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(processTargets, (one) => one.control !== true)).toEqual(knownFails(processTargets));
  });
});

describe("the wire targets of C011", () => {
  const wire = wireLateEventTargets();

  it("are the targets in memory, with their lines, their controls and their expectations", () => {
    expect(wire.map((one) => one.id)).toEqual(lateEventTargets.map((one) => one.id));
    expect(valueLines(wire)).toEqual(valueLines(lateEventTargets));
    const shape = (targets: readonly ValueTarget[]) => targets.flatMap((target) => target.cases.map((one) => [one.control === true, one.expected]));
    expect(shape(wire)).toEqual(shape(lateEventTargets));
  });
});

describe("the oracle of C011", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["acks on the new socket 0"] }, ["acks on the new socket 0"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["acks on the new socket 1"] }, ["acks on the new socket 0"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["acks on the new socket 0"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C011 after a reconnect", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(lateEventTargets);
    writeReport(results, "c011-late-events");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(lateEventTargets));
  }, 60_000);

  it("finds the known instances again in the clients with their own peers, and each control passes", async () => {
    // A case of the provider waits 15 s for the ack of its first WebSocket.
    const results = await runProbe(latePeerTargets);
    writeReport(results, "c011-late-peer-events");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(latePeerTargets));
  }, 120_000);

  it("passes the late close on the release with the fix of F0217", async () => {
    const results = await runProbe([amplifyFixedRetryTarget]);
    expect(results.map((one) => `${one.verdict} ${one.outcome}`)).toEqual(['pass value ["state changes 0","sessions 1"]']);
  }, 60_000);
});

describe.runIf(rigEnabled)("C011 on a WebSocket peer at the rung process", () => {
  it("finds the known instances again on a peer with a connection ledger, and each control passes", async () => {
    // The peer listens on the loopback address. The arm of `c011.container.test.ts` sends the same cases through the fault proxy.
    const wire = wireLateEventTargets();
    const results = await runProbe(wire);
    writeReport(results, "c011-late-events-wire");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(wire));
  }, 120_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C011 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = processTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "old-connection", oldConnectionTargets);
describeSweep(CLASS_ID, "old-call", oldCallTargets);
describeSweep(CLASS_ID, "reopened", reopenedTargets);
