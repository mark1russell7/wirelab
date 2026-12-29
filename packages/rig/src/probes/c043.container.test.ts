import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { falsyTargets } from "../targets/falsy-values.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c043.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C043 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a peer on the route, and the client connects to it through the proxy. The proxy
 * splits and delays the frames and the replies of the peer.
 *
 * A `Manager` of `socket.io-client` loses a real engine.io connection, and the test reads if it connects again.
 * `@supabase/postgrest-js` reads a failed reply of an HTTP peer. `rxjs`, `pusher-js` and `@microsoft/signalr` read
 * their frames from a WebSocket peer.
 *
 * The oracle and the expectations are the oracle and the expectations of the rung `process`. The two delay options of
 * `socket.io-client` stay at the rung `process`, because their verdict reads only a scheduled delay.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C043 at this rung. Each one connects to a peer on the route. */
const targets = falsyTargets("wire");

describe.runIf(route !== undefined && arm === undefined)(`C043 at the rung ${wireRungOf()}, on socket.io-client, postgrest-js, rxjs, pusher-js and signalr`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C043 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c043-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // Each case connects to its peer at least once. Each connection of a peer came through the proxy.
    const peers = peerConnections() - peersBefore;
    expect(peers).toBeGreaterThanOrEqual(results.length);
    const added = await proxyCountsAfter(route, before, peers);
    expect(added.connections).toBeGreaterThanOrEqual(peers);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
