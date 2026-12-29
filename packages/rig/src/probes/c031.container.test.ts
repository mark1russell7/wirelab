import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { replyMatchingTargets } from "../targets/reply-matching.ts";
import { knownFailLines, runProbe } from "./c031.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C031 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The MQTT peer and the JSON-RPC peer of `viem` listen on the route. Thus each request of the client
 * goes through the proxy, and the proxy splits and delays each reply. The client matches each PUBACK and each batch
 * reply in pieces. The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * The MQTT case waits 3 s for the held PUBLISH at the peer. The packets of the client go to the peer with no fault.
 * The proxy adds approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`). Each
 * case has a limit of 10 s, so the limit stays sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C031 with a peer on the route: the PUBACK ids of `mqtt` and the HTTP batches of the two `viem`
 * releases. These targets stay at the rung `process`:
 *
 * - `graphql-ws/reused-id` is a race of the operation A (200 ms) and the operation B (600 ms) in the server. Its verdict
 *   depends on the time, and the delay of the proxy changes the time of each message.
 * - `@microsoft/signalr/handshake-frame` connects the hub peer with sockets in memory, with no network socket.
 */
const ROUTED = ["mqtt/packet-identifiers", "viem@2.58.0/http-batch", "viem@2.58.1/http-batch"];
const targets = replyMatchingTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C031 at the rung ${wireRungOf()}, on the PUBACK ids of mqtt and the batches of viem`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    expect(targets.map((one) => one.id)).toEqual(ROUTED);
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c031-${wireRungOf()}`);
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
