import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyCloseTargets } from "../targets/amplify-realtime.ts";
import { closedCallTargets } from "../targets/call-life-sweeps.ts";
import { openResourceTargets, wireOpenResourceTargets } from "../targets/open-resources.ts";
import type { ValueTarget } from "../targets/target.ts";
import { sessionCloseTargets } from "../targets/socket-sweeps.ts";
import { CLASS_ID, exactValue, KNOWN, runProbe } from "./c005.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = openResourceTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C005: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, openResourceTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, openResourceTargets)).toEqual([]);
    for (const target of openResourceTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(openResourceTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C005 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(openResourceTargets, (one) => one.control === true);
    const lines = valueLines(openResourceTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(openResourceTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the wire targets of C005", () => {
  const wire = wireOpenResourceTargets();

  it("are the targets in memory with no signalr target, because Node.js has no EventSource", () => {
    expect(wire.map((one) => one.id)).toEqual(openResourceTargets.filter((one) => one.id !== "@microsoft/signalr/sse-connect").map((one) => one.id));
  });

  it("have the lines and the controls of the targets in memory", () => {
    for (const target of wire) {
      const memory = openResourceTargets.find((one) => one.id === target.id);
      expect(valueLines([target]), target.id).toEqual(valueLines(memory === undefined ? [] : [memory]));
      expect(target.cases.map((one) => one.control === true), target.id).toEqual(memory?.cases.map((one) => one.control === true));
    }
  });

  it("expect no connection open after the close, and no connection later", () => {
    for (const one of wire.flatMap((target) => target.cases)) expect(one.expected).toEqual(["connections open 0", "connections later 0"]);
  });
});

describe("the oracle of C005", () => {
  it("passes only the exact value of the reference", () => {
    expect(exactValue({ kind: "value", values: ["in flight none"] }, ["in flight none"])).toBe("pass");
    expect(exactValue({ kind: "value", values: ["in flight long poll"] }, ["in flight none"])).toBe("fail");
    expect(exactValue({ kind: "timeout", limitMs: 5 }, ["in flight none"])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C005 on each close and failed try", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(openResourceTargets);
    writeReport(results, "c005-open-resources");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  });
});

describe.runIf(rigEnabled)("C005 on a peer at the rung process", () => {
  it("finds the known instances again in the connection ledger of the peer, and each control passes", async () => {
    // The peer listens on the loopback address. The arm of `c005.container.test.ts` sends the same cases through the fault proxy.
    const wire = wireOpenResourceTargets();
    const results = await runProbe(wire);
    writeReport(results, "c005-open-resources-wire");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails(wire));
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C005 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = openResourceTargets.filter((one) => arm.arm.targets.includes(one.id));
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

// The sweep over the clients of the rig. sweeps.ts has the finding of each case that fails.
describeSweep(CLASS_ID, "session-close", sessionCloseTargets);
describeSweep(CLASS_ID, "amplify-close", amplifyCloseTargets);
describeSweep(CLASS_ID, "closed-call", closedCallTargets);
