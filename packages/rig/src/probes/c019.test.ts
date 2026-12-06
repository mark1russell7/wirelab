import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { IPC_REFERENCE, ipcLines } from "../targets/frame-bounds.ts";
import { RESOLVED, resyncTargets, SPLIT_AT, TIMED_OUT, WS_REFERENCE, wsLines } from "../targets/resync.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, closedOrResynced, KNOWN, runProbe } from "./c019.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = resyncTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive and that each control passes. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C019: the targets and the gate", () => {
  it("run in public only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, resyncTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, resyncTargets)).toEqual([]);
    for (const target of resyncTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give a bad value only to a bad case", () => {
    for (const one of resyncTargets.flatMap((target) => target.cases)) expect(one.dims["bad"] === undefined, one.detail).toBe(one.control === true);
  });

  it("give each case a different line", () => {
    const lines = valueLines(resyncTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C019 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(resyncTargets, (one) => one.control === true);
    const lines = valueLines(resyncTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case, so each bad case shows a finding of the class", () => {
    expect(valueLines(resyncTargets, (one) => one.control !== true)).toEqual(knownFails());
  });
});

describe("the oracle of C019", () => {
  it("passes a reply or a rejection that is not a timeout for each request", () => {
    expect(closedOrResynced({ kind: "value", values: IPC_REFERENCE }, IPC_REFERENCE)).toBe("pass");
    expect(closedOrResynced({ kind: "value", values: ["rejected SocketClosedError", "rejected SocketClosedError", RESOLVED] }, IPC_REFERENCE)).toBe("pass");
    expect(closedOrResynced({ kind: "value", values: ["rejected UnknownRpcError", RESOLVED, RESOLVED, "open sockets 1"] }, WS_REFERENCE)).toBe("pass");
  });

  it("fails a request that times out, a value from payload bytes, and a socket that stays open", () => {
    expect(closedOrResynced({ kind: "value", values: [TIMED_OUT, TIMED_OUT, TIMED_OUT] }, IPC_REFERENCE)).toBe("fail");
    expect(closedOrResynced({ kind: "value", values: ["resolved 2", RESOLVED, RESOLVED] }, IPC_REFERENCE)).toBe("fail");
    expect(closedOrResynced({ kind: "value", values: ["rejected UnknownRpcError", RESOLVED, RESOLVED, "open sockets 2"] }, WS_REFERENCE)).toBe("fail");
    expect(closedOrResynced({ kind: "value", values: [RESOLVED, RESOLVED] }, IPC_REFERENCE)).toBe("fail");
    expect(closedOrResynced({ kind: "error", name: "Error", code: "", message: "The peer did not start." }, IPC_REFERENCE)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(closedOrResynced({ kind: "timeout", limitMs: 5 }, IPC_REFERENCE)).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C019 on the fixed release of viem", () => {
  it("gives the lines of a correct client after each bad frame of the cases", async () => {
    expect(await ipcLines("fixed", "}\n")).toEqual(IPC_REFERENCE);
    expect(await ipcLines("fixed", "}\n", SPLIT_AT)).toEqual(IPC_REFERENCE);
    expect(closedOrResynced({ kind: "value", values: await wsLines("fixed", "this is not JSON") }, WS_REFERENCE)).toBe("pass");
  }, 30_000);
});

describe.runIf(rigEnabled)("C019 on the resynchronization of viem", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(resyncTargets);
    writeReport(results, "c019-resync");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 60_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C019 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = resyncTargets.filter((one) => arm.arm.targets.includes(one.id));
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
