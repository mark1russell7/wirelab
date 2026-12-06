import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import {
  RANK_INTERVAL_MS,
  TIMER_MAX_MS,
  boundedHeartbeatLine,
  heartbeatLine,
  numberRangeTargets,
  rankResult,
} from "../targets/number-ranges.ts";
import { SOCKET_IO_MAX_MS, backoffLine } from "../targets/retry-timing.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, exactValue, runProbe } from "./c044.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = numberRangeTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C044: the targets and the gate", () => {
  it("is a security class, so the public rig runs it only on packages with a public finding of the class", () => {
    expect(catalog.classes.find((one) => one.id === CLASS_ID)?.security).toBe("yes");
    expect(publicRunProblems(catalog, CLASS_ID, numberRangeTargets.map((one) => one.package))).toEqual([]);
    expect(publicRunProblems(catalog, CLASS_ID, ["no-such-package"])).toHaveLength(1);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, numberRangeTargets)).toEqual([]);
    for (const target of numberRangeTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give each bad case a bad value, and no control a bad value", () => {
    for (const target of numberRangeTargets) {
      for (const one of target.cases) expect(one.dims["badValue"] === undefined, `${target.id} | ${one.detail}`).toBe(one.control === true);
    }
  });

  it("give each case a different line", () => {
    const lines = valueLines(numberRangeTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C044 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(numberRangeTargets, (one) => one.control === true);
    const lines = valueLines(numberRangeTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(numberRangeTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the package and the version of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = numberRangeTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
      expect(target?.version, line).toBe(finding?.version);
    }
  });
});

describe("the reference readers of C044", () => {
  it("put the longest delay of a timer at 2^31-1 ms", () => {
    expect(TIMER_MAX_MS).toBe(2 ** 31 - 1);
  });

  it("give the line of a heartbeat timer, and keep a delay in the range of a timer in one line", () => {
    expect(heartbeatLine(25_000, 20_000, 45_000)).toBe("pingInterval 25000 + pingTimeout 20000: a timer of 45000 ms");
    expect(boundedHeartbeatLine(25_000, TIMER_MAX_MS, 0)).toBe("pingInterval 25000 + pingTimeout 2147483647: a timer of at most 2147483647 ms");
    expect(boundedHeartbeatLine(25_000, TIMER_MAX_MS, TIMER_MAX_MS)).toBe(boundedHeartbeatLine(25_000, TIMER_MAX_MS, 0));
    expect(boundedHeartbeatLine(25_000, TIMER_MAX_MS, 25_000 + TIMER_MAX_MS)).toBe("pingInterval 25000 + pingTimeout 2147483647: a timer of 2147508647 ms");
  });

  it("give the line of a reconnect timer with the line of the backoff of C045", () => {
    expect(backoffLine(1016, SOCKET_IO_MAX_MS)).toBe("attempt 1016: a delay of 5000 ms");
  });

  it("give the lines of a rank, with an interval that the fake clock does not reach", () => {
    expect(rankResult(1, 1, "working transport")).toEqual([
      "round 1: 1 ping of the failing transport, 1 ping of the working transport",
      "eth_chainId goes first to the working transport",
    ]);
    expect(RANK_INTERVAL_MS).toBeGreaterThan(0);
  });
});

describe("the oracle of C044", () => {
  it("passes the documented values", () => {
    const ok = rankResult(1, 1, "working transport");
    expect(exactValue({ kind: "value", values: ok }, ok)).toBe("pass");
  });

  it("fails a wrong value, a missing line and an error", () => {
    const ok = rankResult(1, 1, "working transport");
    expect(exactValue({ kind: "value", values: rankResult(1, 1, "failing transport") }, ok)).toBe("fail");
    expect(exactValue({ kind: "value", values: ok.slice(0, 1) }, ok)).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "lost" }, ok)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C044 on the number ranges", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(numberRangeTargets);
    writeReport(results, "c044-number-ranges");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C044 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    // The gate of a security class also holds each arm: an arm starts only on a package with a public finding.
    const armTargets = numberRangeTargets.filter((one) => arm.arm.targets.includes(one.id));
    expect(publicRunProblems(catalog, CLASS_ID, armTargets.map((one) => one.package))).toEqual([]);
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
  }, 180_000);
});
