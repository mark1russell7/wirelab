import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { announcedLimitTargets } from "../targets/announced-limits.ts";
import { knownFailLines, runProbe } from "./c030.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C030 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The MQTT peer, the Engine.IO peer and the Socket.IO peer listen on the route. Thus the proxy splits
 * and delays each limit that a peer announces, and each packet of the client goes through the proxy. Each peer measures
 * the packets that it gets. The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each peer waits 300 ms for the packets after the last call, and 3 s for a message or an event. The MQTT peer holds each
 * PUBACK until no PUBLISH comes for 300 ms. The packets of the client go to the peer with no fault. The proxy adds
 * approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay
 * sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C030: `mqtt/connack-limits`, `engine.io-client/max-payload` and `socket.io-client/attachments`. Each peer listens on the route. */
const targets = announcedLimitTargets;

describe.runIf(route !== undefined && arm === undefined)(`C030 at the rung ${wireRungOf()}, on the announced limits of mqtt, engine.io-client and socket.io-client`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c030-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    // Each control gives a value. An error of a control is a pass of the oracle, but it shows a problem of the rig.
    expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
