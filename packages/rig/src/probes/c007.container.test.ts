import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { settleTargets } from "../targets/settle-targets.ts";
import type { SettleTarget } from "../targets/target.ts";
import { CLASS_ID, knownSettleFails, runSettleProbe, settleFailLines, settleRigProblems } from "./c007.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C007 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts in a new worker. Its WebSocket peer listens on the route. Thus the replies and the
 * cut of the socket go through the proxy, and the proxy splits and delays the replies. The oracle and the expectations
 * are the oracle and the expectations of the rung `process`.
 *
 * Each call has a limit of 3 s, and the push timeout is 500 ms. The viem peer cuts the socket 50 ms after its reply,
 * and the scenario waits 200 ms after the reply. The cut comes after the reply on the same socket. The proxy adds
 * approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay
 * sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The settle targets with a WebSocket peer on the route, and the cases of each that use the peer. These targets stay at
 * the rung `process`:
 *
 * - `socket.io-client/volatile` has no peer. The client connects to a port with no server, and the client drops the packet.
 * - `mqtt/topic-alias` and `mqtt/unset-topic-alias` refuse the alias in the client, before it sends a byte.
 * - `birpc/on-request` uses a channel in the process, with no socket.
 * - `grpc-js/unary-messages` starts its server of `node:http2` in the scenario. The route has no HTTP/2 peer.
 *
 * The IPC cases of `viem/subscribe` use an IPC socket, so they stay at the rung `process` too.
 */
const ROUTED: Readonly<Record<string, readonly string[]>> = {
  "realtime-js/push-buffer": ["overflow-last-push", "overflow-first-push"],
  "viem/subscribe": ["ws-unsubscribe-after-cut-fixed", "ws-unsubscribe-after-cut"],
};
const targets: readonly SettleTarget[] = settleTargets.flatMap((target) => {
  const scenarios = ROUTED[target.id];
  return scenarios === undefined ? [] : [{ ...target, cases: target.cases.filter((one) => scenarios.includes(one.scenario)) }];
});

describe.runIf(route !== undefined && arm === undefined)(`C007 at the rung ${wireRungOf()}, on the settle targets with a WebSocket peer`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runSettleProbe(targets);
    writeReport(results, `c007-${wireRungOf()}`);
    expect(settleRigProblems(results)).toEqual([]);
    expect(settleFailLines(results)).toEqual(knownSettleFails(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 240_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C007 on an arm at the rung container",
  () => {
    it("finds the known fails again on the base commit, and no fail on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const ofArm = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runSettleProbe(ofArm);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(settleRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix settles each call in its limit.
      expect(settleFailLines(results)).toEqual(arm.kind === "base" ? knownSettleFails(ofArm) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 240_000);
  },
);
