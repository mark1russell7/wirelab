import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { valueCodecTargets } from "../targets/value-codecs.ts";
import { knownFailLines, runProbe } from "./c028.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C028 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The HTTP peer of each PostgREST case listens on the route. Thus the request of the client goes through
 * the proxy, and the proxy splits and delays the reply. The peer reads the filter or the arguments from the request
 * target or the body. The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each case has a limit of 10 s. The proxy adds approximately 50 ms of delay and 15 ms of split gaps to a connection
 * (`src/container/plan.ts`), so the limit stays sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C028 with a peer on the route: the PostgREST calls of `@supabase/postgrest-js`. The target
 * `signalr/stream-arguments` stays at the rung `process`. Its hub peer is a scripted transport in the process, with no socket.
 */
const ROUTED = ["postgrest-js/filter", "postgrest-js/rpc"];
const targets = valueCodecTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C028 at the rung ${wireRungOf()}, on the PostgREST calls`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    expect(targets.map((one) => one.id)).toEqual(ROUTED);
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c028-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 120_000);
});
