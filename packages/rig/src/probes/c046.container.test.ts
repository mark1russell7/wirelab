import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { replyTargets } from "../targets/reply-targets.ts";
import { CLASS_ID, TARGET_IDS, knownFailLines, runProbe } from "./c046.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C046 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The scripted peer stalls each response before the headers, after the headers or after the first
 * message, and keeps the connection open. The proxy keeps its two connections open too. Thus the timeout option and the
 * abort signal must end a call on a real socket that stays open. The judges and the expectations are the judges and
 * the expectations of the rung `process`.
 *
 * Each call has a limit of 5 s. A known fail holds its call until this limit. The control of each case is 300 ms. The
 * proxy adds approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`). Thus a
 * control case with a whole response ends before 300 ms. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C046: the gRPC-web targets of `@connectrpc/connect-web` and `@protobuf-ts/grpcweb-transport`. Each one starts its peer with `startScriptPeer`. */
const targets = replyTargets.filter((one) => (TARGET_IDS as readonly string[]).includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C046 at the rung ${wireRungOf()}, on connect-web and protobuf-ts`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    expect(targets.map((one) => one.id).sort()).toEqual([...TARGET_IDS].sort());
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c046-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(TARGET_IDS));
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C046 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix aborts the fetch at the deadline of the timeout option.
      expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownFailLines(arm.arm.targets) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
