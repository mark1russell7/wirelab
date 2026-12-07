import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { lifecycleTargets } from "../targets/lifecycle-targets.ts";
import { CLASS_ID, knownLifecycleFails, lifecycleFailLines, lifecycleRigProblems, runLifecycleProbe } from "./c013.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C013 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The peer of each cell listens on the route. Thus each upgrade, each frame and each poll goes through
 * the proxy, and the proxy splits and delays the replies. The model and the expectations are the model and the expectations of
 * the rung `process`.
 *
 * Each cell reads the client 700 ms or 1 s after its call. The proxy adds approximately 50 ms of delay and 15 ms of split gaps to
 * a connection (`src/container/plan.ts`), so these waits stay sufficient. This file adds no other bound of time.
 *
 * A cell of `engine.io-client` with a send has no fixed wait. It makes each step after an event of the client, and it
 * reads the client when the message comes to the peer. A message that does not come ends the cell after 2 s.
 *
 * Each peer has a pair of ports of its own, so a late request of the client of one cell comes to no peer of a later
 * cell (`src/peer-route.ts`). The engine.io peer also gives a random id to each session, and it refuses each id that
 * it did not give. That is a second guard.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The lifecycle targets with a peer in the test process on the route. The targets of `sockjs-client`, `tus-js-client`
 * and `aws-amplify` stay at the rung `process`. Their peers are not on the route yet. The random sequences stay at the
 * rung `process` too, because their shortest failed sequence depends on the timing of the client.
 */
const ROUTED = ["partysocket/ws", "socket.io-client/namespace", "engine.io-client/socket", "realtime-js/client"];
const targets = lifecycleTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)("C013 at the rung container, on the lifecycle targets with a WebSocket or HTTP peer", () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runLifecycleProbe(targets);
    writeReport(results, "c013-container");
    expect(lifecycleRigProblems(results)).toEqual([]);
    expect(lifecycleFailLines(results)).toEqual(knownLifecycleFails(targets));
    // The proxy closed a connection for each cell at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 240_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C013 on an arm at the rung container",
  () => {
    it("finds the known fails again on the base commit, and no fail on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const ofArm = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runLifecycleProbe(ofArm);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(lifecycleRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix gives the result of the model for each cell.
      expect(lifecycleFailLines(results)).toEqual(arm.kind === "base" ? knownLifecycleFails(ofArm) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
