import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireOpenResourceTargets } from "../targets/open-resources.ts";
import { CLASS_ID, KNOWN, runProbe } from "./c005.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";
import { valueLines } from "./values.ts";

/**
 * The arm of the probe of C005 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a peer on the route, and the client connects to it through the proxy. The proxy
 * splits and delays the replies of the peer.
 *
 * The connection ledger of `@mark1russell7/rigor-testkit/http` records each connection that the peer accepts. After
 * `close()`, the case gives the connections that stay open, and the connections that open later. A request in flight
 * keeps its connection open, because each reply of the peer closes its connection.
 *
 * The known fails are the known fails of the rung `process`. `@microsoft/signalr/sse-connect` stays at the rung
 * `process`, because Node.js has no `EventSource` for its transport.
 *
 * Each case has a limit of 5 s. A connection has 1.5 s to end after `close()`, and no connection opens in the next
 * 0.3 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection (`src/container/plan.ts`). A
 * delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a read in at most 6 writes, with
 * at most 3 ms between two writes. Thus the limits stay sufficient.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C005 at this rung. Each one connects to a peer on the route. */
const targets = wireOpenResourceTargets();

describe.runIf(route !== undefined && arm === undefined)(`C005 at the rung ${wireRungOf()}, on engine.io-client`, () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c005-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(valueLines(targets).filter((line) => KNOWN[line] !== undefined));
    // Each case opens the handshake and the long poll at least. Each connection of a peer came through the proxy.
    const peers = peerConnections() - peersBefore;
    expect(peers).toBeGreaterThanOrEqual(results.length);
    const added = await proxyCountsAfter(route, before, peers);
    expect(added.connections).toBeGreaterThanOrEqual(peers);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
