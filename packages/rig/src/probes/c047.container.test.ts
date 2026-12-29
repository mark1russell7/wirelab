import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { transportPathTargets } from "../targets/transport-paths.ts";
import { knownFailLines, runProbe } from "./c047.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C047 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The Realtime peer and the MQTT peer listen on the route. Thus each path of the client goes through
 * the proxy, and the proxy splits and delays each reply. The oracle and the expectations are the oracle and the
 * expectations of the rung `process`.
 *
 * Each case waits 3 s for the broadcast at the peer or for the 2 messages of the MQTT peer. Then it waits 300 ms for a
 * late line. The packets of the client go to the peer with no fault. The proxy adds approximately 50 ms of delay and
 * 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay sufficient. Each case has a limit
 * of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C047 with a peer on the route: the broadcasts of `@supabase/realtime-js` and the Topic Alias of
 * `mqtt`. The target `phoenix/long-poll-serializer` stays at the rung `process`. Its refused path falls back to
 * LongPoll on a timer of 2.5 s (`longPollFallbackMs`), so its path depends on the time. The target
 * `grpc-js/message-encodings` stays there too. The delays of the proxy give the client the time to decompress each message.
 */
const ROUTED = ["realtime-js/broadcast-transports", "mqtt/topic-alias-qos"];
const targets = transportPathTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C047 at the rung ${wireRungOf()}, on the broadcasts of realtime-js and the Topic Alias of mqtt`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    expect(targets.map((one) => one.id)).toEqual(ROUTED);
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c047-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    // Each control gives a value. An error of a control shows a problem of the rig.
    expect(results.filter((one) => one.control && !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
