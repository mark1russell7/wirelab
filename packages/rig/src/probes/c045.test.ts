import { setImmediate as turn } from "node:timers/promises";
import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { publicRunProblems } from "../security-gate.ts";
import { amplifyRetryTargets } from "../targets/amplify-realtime.ts";
import { retryStopTargets } from "../targets/life-sweeps.ts";
import { retryWaitTargets } from "../targets/retry-sweeps.ts";
import {
  BRANCH_DRAWS,
  CLOCK_MS,
  LONGEST_BACKOFF_MS,
  RETRY_DATE,
  SPREAD_DRAWS,
  backoffLine,
  boundedWaitLine,
  fakeClock,
  fixedDraws,
  peerFetch,
  retryTimingTargets,
  spreadLine,
  turns,
  waitLine,
} from "../targets/retry-timing.ts";
import type { ValueTarget } from "../targets/target.ts";
import { CLASS_ID, KNOWN, exactValue, runProbe } from "./c045.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { writeReport } from "./report.ts";
import { describeSweep } from "./sweep.test-setup.ts";
import { valueCaseProblems, valueLines, type ValueResult } from "./values.ts";

/** The arm of this run, or undefined. The runs of the probe start only when `RIG` is `1`, in the workflows of the rig. */
const arm = currentArm(process.env);

/** The runs on the releases. A run of an arm replaces a package of the workspace, so it starts only the probe of its class. */
const rigEnabled = process.env["RIG"] === "1" && arm === undefined;

/** This function gives the line of each known fail of `of`, in the order of the cases. */
const knownFails = (of: readonly ValueTarget[] = retryTimingTargets): string[] => valueLines(of).filter((line) => KNOWN[line] !== undefined);

/** This function checks that no result is inconclusive, and that each control passes with a value and not an error. */
function expectSound(results: readonly ValueResult[]): void {
  expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && one.verdict !== "pass").map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
  expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
}

describe("C045: the targets and the gate", () => {
  it("is not a security class, so the public rig runs it on each package", () => {
    expect(catalog.classes.find((one) => one.id === CLASS_ID)?.security).toBe("no");
    expect(publicRunProblems(catalog, CLASS_ID, retryTimingTargets.map((one) => one.package))).toEqual([]);
  });

  it("use only values of the catalog, and each target has a control and a bad case", () => {
    expect(valueCaseProblems(CLASS_ID, retryTimingTargets)).toEqual([]);
    for (const target of retryTimingTargets) {
      expect(target.cases.some((one) => one.control === true), target.id).toBe(true);
      expect(target.cases.some((one) => one.control !== true), target.id).toBe(true);
    }
  });

  it("give the cases of a target one number of clients", () => {
    for (const target of retryTimingTargets) expect(new Set(target.cases.map((one) => one.dims["clients"])).size, target.id).toBe(1);
  });

  it("give each case a different line", () => {
    const lines = valueLines(retryTimingTargets);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("name a finding of C045 for each known fail, and no known fail is a control", () => {
    const ofClass = catalog.findingClasses.filter((one) => one.class === CLASS_ID).map((one) => one.finding);
    const controls = valueLines(retryTimingTargets, (one) => one.control === true);
    const lines = valueLines(retryTimingTargets);
    for (const [line, finding] of Object.entries(KNOWN)) {
      expect(ofClass, line).toContain(finding);
      expect(lines, line).toContain(line);
      expect(controls, line).not.toContain(line);
    }
  });

  it("know a fail for each bad case", () => {
    expect(valueLines(retryTimingTargets, (one) => one.control !== true)).toEqual(knownFails());
  });

  it("use the package of the finding for each known fail", () => {
    for (const [line, id] of Object.entries(KNOWN)) {
      const target = retryTimingTargets.find((one) => valueLines([one]).includes(line));
      const finding = catalog.findings.find((one) => one.id === id);
      expect(target?.package, line).toBe(finding?.package);
    }
  });

  it("use the versions of the findings, or a release with the same code", () => {
    const versions = new Map(retryTimingTargets.map((one) => [one.package, one.version]));
    expect(versions.get("partysocket")).toBe("1.3.0");
    expect(versions.get("socket.io-client")).toBe("4.8.4");
    // F0170 names 2.119.0. The files dist/index.mjs and dist/index.cjs of 2.119.0 and 2.119.2 are the same bytes.
    expect(versions.get("@supabase/postgrest-js")).toBe("2.119.2");
  });
});

describe("the fake clock and the fixed draws of C045", () => {
  it("record each delay, run a timer of 0 ms at the next turn, and keep a longer timer without a jump", async () => {
    const clock = fakeClock(false);
    const ran: string[] = [];
    try {
      setTimeout(() => ran.push("now"), 0);
      setTimeout(() => ran.push("later"), 3_000);
      const cancelled = setTimeout(() => ran.push("cancelled"), 0);
      clearTimeout(cancelled);
      expect(Date.now()).toBe(CLOCK_MS);
      expect(await turns(() => ran.length > 0)).toBe(true);
      for (let one = 0; one < 5; one += 1) await turn();
      expect(clock.delays).toEqual([0, 3_000, 0]);
      expect(ran).toEqual(["now"]);
    } finally {
      clock.restore();
    }
    expect(Date.now()).not.toBe(CLOCK_MS);
  });

  it("run each timer at the next turn with a jump", async () => {
    const clock = fakeClock(true);
    const ran: string[] = [];
    try {
      setTimeout(() => ran.push("day"), 86_400_000);
      expect(await turns(() => ran.length > 0)).toBe(true);
      expect(clock.delays).toEqual([86_400_000]);
    } finally {
      clock.restore();
    }
  });

  it("give the fixed draws in order and then again, and put back the real draws", () => {
    const restore = fixedDraws([0.25, 0.75]);
    try {
      expect([Math.random(), Math.random(), Math.random()]).toEqual([0.25, 0.75, 0.25]);
    } finally {
      restore();
    }
    expect(Math.random()).not.toBe(0.75);
  });

  it("give 100 different spread draws from 0 to 1, and a digit of each parity in the branch draws", () => {
    expect(new Set(SPREAD_DRAWS).size).toBe(100);
    expect(SPREAD_DRAWS.every((draw) => draw >= 0 && draw < 1)).toBe(true);
    expect(BRANCH_DRAWS.map((draw) => Math.floor(draw * 10))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("stop a wait for a state at the most turns", async () => {
    expect(await turns(() => false, 3)).toBe(false);
  });
});

describe("the reference readers of C045", () => {
  it("count the different delays of the clients", () => {
    expect(spreadLine([3_000, 3_000])).toBe("retry 1 of 2 clients: 1 different delay");
    expect(spreadLine([1_200, 4_100, 2_000])).toBe("retry 1 of 3 clients: 3 different delays");
  });

  it("give the line of a wait, and keep a wait up to the longest backoff in one line", () => {
    expect(waitLine("2", 2_000)).toBe("Retry-After 2: a wait of 2000 ms");
    expect(boundedWaitLine("86400", 0)).toBe(`Retry-After 86400: a wait of at most ${String(LONGEST_BACKOFF_MS)} ms`);
    expect(boundedWaitLine("86400", LONGEST_BACKOFF_MS)).toBe(boundedWaitLine("86400", 0));
    expect(boundedWaitLine("86400", 86_400_000)).toBe("Retry-After 86400: a wait of 86400000 ms");
  });

  it("put the HTTP-date 5 seconds after the fake clock", () => {
    expect(Date.parse(RETRY_DATE) - CLOCK_MS).toBe(5_000);
    expect(RETRY_DATE).toBe("Wed, 02 Dec 2026 12:00:05 GMT");
  });

  it("give the line of a delay of the backoff", () => {
    expect(backoffLine(1016, 0)).toBe("attempt 1016: a delay of 0 ms");
  });

  it("give the replies of the peer in order, and refuse a request with an aborted signal", async () => {
    const fetchPeer = peerFetch([() => new Response("one", { status: 503 }), () => new Response("two")]);
    const statuses: number[] = [];
    for (let one = 0; one < 3; one += 1) statuses.push((await fetchPeer("http://peer.invalid/orders")).status);
    expect(statuses).toEqual([503, 200, 200]);
    const controller = new AbortController();
    controller.abort();
    const refused = await fetchPeer("http://peer.invalid/orders", { signal: controller.signal }).then(
      () => "no refusal",
      (error: unknown) => (error instanceof Error ? error.name : String(error)),
    );
    expect(refused).toBe("AbortError");
  });
});

describe("the oracle of C045", () => {
  it("passes the documented delays", () => {
    expect(exactValue({ kind: "value", values: ["Retry-After 2: a wait of 2000 ms", "the retry gets status 200"] }, ["Retry-After 2: a wait of 2000 ms", "the retry gets status 200"])).toBe("pass");
  });

  it("fails a wrong delay, a missing retry and an error", () => {
    const waitOk = ["Retry-After 2: a wait of 2000 ms", "the retry gets status 200"];
    expect(exactValue({ kind: "value", values: ["Retry-After 2: a wait of 0 ms", "the retry gets status 200"] }, waitOk)).toBe("fail");
    expect(exactValue({ kind: "value", values: ["Retry-After 2: a wait of 2000 ms"] }, waitOk)).toBe("fail");
    expect(exactValue({ kind: "error", name: "Error", code: "", message: "lost" }, waitOk)).toBe("fail");
  });

  it("gives no verdict on a timeout of the whole case", () => {
    expect(exactValue({ kind: "timeout", limitMs: 5 }, [])).toBe("inconclusive");
  });
});

describe.runIf(rigEnabled)("C045 on the retry timing", () => {
  it("finds the known instances again, and each control passes", async () => {
    const results = await runProbe(retryTimingTargets);
    writeReport(results, "c045-retry-timing");
    expectSound(results);
    expect(replyFailLines(results)).toEqual(knownFails());
  }, 180_000);
});

describe.runIf(process.env["RIG"] === "1" && arm?.arm.class === CLASS_ID)("C045 on an arm", () => {
  it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
    if (arm === undefined) throw new Error("This run has no arm.");
    const armTargets = retryTimingTargets.filter((one) => arm.arm.targets.includes(one.id));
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

describeSweep(CLASS_ID, "retry-stop", retryStopTargets);
describeSweep(CLASS_ID, "amplify-retry", amplifyRetryTargets);
describeSweep(CLASS_ID, "retry-wait", retryWaitTargets);
