import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { drainTargets } from "../targets/drain-targets.ts";
import type { DrainTarget } from "../targets/target.ts";
import { CLASS_ID, drainFailLines, drainRigProblems, knownDrainFails, runDrainProbe } from "./c004.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C004 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts in a new worker. Its WebSocket peer or its scripted SockJS server listens on the route.
 * Thus each upgrade, each frame and each poll goes through the proxy, and the proxy splits and delays the replies. The
 * oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each timer of a fault scenario is 4 s or longer, and the worker must end 1.5 s after its report. The proxy adds
 * approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so the limit stays
 * sufficient. Each scenario waits 3 s at most for its client. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The cases of `realtime-js/timers` that send no byte: `httpSend` calls a stub fetch. These cases stay at the rung
 * `process`. The case of F0015 connects to the peer on the route, so it goes through the proxy.
 */
const NO_SOCKET = ["http-send-accepted", "http-send-fetch-rejects"];

/** The drain targets with each case that connects to a peer on the route. */
const targets: readonly DrainTarget[] = drainTargets.map((target) =>
  target.id === "realtime-js/timers" ? { ...target, cases: target.cases.filter((one) => !NO_SOCKET.includes(one.scenario)) } : target,
);

describe.runIf(route !== undefined && arm === undefined)(`C004 at the rung ${wireRungOf()}, on the drain targets with a WebSocket or SockJS peer`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runDrainProbe(targets);
    writeReport(results, `c004-${wireRungOf()}`);
    expect(drainRigProblems(results)).toEqual([]);
    expect(drainFailLines(results)).toEqual(knownDrainFails(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 300_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C004 on an arm at the rung container",
  () => {
    it("finds the known fails again on the base commit, and no fail on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const ofArm = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runDrainProbe(ofArm);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(drainRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix clears each timer, so each worker ends in the limit.
      expect(drainFailLines(results)).toEqual(arm.kind === "base" ? knownDrainFails(ofArm) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 300_000);
  },
);
