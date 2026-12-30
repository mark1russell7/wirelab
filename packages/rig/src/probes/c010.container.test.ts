import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { wireCallbackTargets } from "../targets/callback-throws.ts";
import { knownFailLines, runProbe } from "./c010.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C010 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a scripted SockJS server on the route in a worker, and a `sockjs-client` on
 * `xhr-polling` reads its polls through the proxy. The proxy splits and delays the response of a poll.
 *
 * The oracle and the expectations are the oracle and the expectations of the rung `process`. The targets of
 * `partysocket` and `@microsoft/signalr` stay at the rung `process`, because their fault is in the dispatch of one
 * complete event.
 *
 * Each case has its own limits in `src/targets/callback-throws-sockjs.ts`. The proxy applies 2 faults to the first 2
 * reads from the peer on each connection (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms
 * at most 10 ms later. A split sends a read in at most 6 writes, with at most 3 ms between two writes. Thus the limits
 * stay sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

describe.runIf(route !== undefined && arm === undefined)(`C010 at the rung ${wireRungOf()}, on sockjs-client`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(wireCallbackTargets);
    writeReport(results, `c010-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    // A worker that gives no outcome is a fault of the rig, not a fail of the target.
    expect(results.filter((one) => one.outcome.startsWith("error ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(wireCallbackTargets));
    // Each case made one connection through the proxy at least, and the proxy applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
