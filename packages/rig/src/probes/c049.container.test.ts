import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { credentialPathTargets } from "../targets/credential-paths.ts";
import { knownFailLines, runProbe } from "./c049.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C049 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The Realtime peer and the Engine.IO peer listen on the route (`listen` of `transport-paths.ts`). Thus
 * each join and each request of the client goes through the proxy, and the proxy splits and delays each reply. The
 * peer records the credential of each join and of each request. The oracle and the expectations are the oracle and the
 * expectations of the rung `process`.
 *
 * `subscribe()` of `@supabase/realtime-js` makes the payload of the first join before the socket opens. Thus the delay
 * of the proxy does not change the token of that join. The `fetch` of the Engine.IO cases plays a page at the origin
 * of the URL of the client, and that URL is a port of the proxy. Thus the page cookie goes to the peer through the
 * proxy.
 *
 * Each case waits at most 3 s for the messages of the client, and then 300 ms for a late message. The bytes of the
 * client go to the peer with no fault. The proxy adds approximately 50 ms of delay and 15 ms of split gaps to a
 * connection (`src/container/plan.ts`), so these waits stay sufficient. Each case has a limit of 10 s. This file adds
 * no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C049: `realtime-js/join-token` and `engine.io-client/fetch-cookie`. Each peer listens on the route. */
const targets = credentialPathTargets;

describe.runIf(route !== undefined && arm === undefined)(`C049 at the rung ${wireRungOf()}, on the join token of realtime-js and the cookie of engine.io-client`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c049-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
