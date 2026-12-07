import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireReconnectStateTargets } from "../targets/reconnect-state.ts";
import { CLASS_ID, CONTAINER_OUTCOMES, knownFailLines, runProbe } from "./c012.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C012 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a peer on the route, and the client connects to it through the proxy. The `rxjs`,
 * `pusher-js` and `signalr` cases use a WebSocket peer. The `mqtt` cases use a broker on a TCP peer. The proxy splits
 * and delays the bytes of the peer.
 *
 * Each case makes one operation, and then the connection ledger of `@mark1russell7/rigor-testkit/http` ends the first
 * connection, or the peer refuses or closes it. The client connects again. The case gives the operations that the peer
 * gets on the new connection before a mark of the case, and compares them with the model.
 *
 * The known fails are the known fails of the rung `process`, with the same outcome. The proxy applies 2 faults to the
 * first 2 reads from the peer on each connection (`src/container/plan.ts`). A delay sends each read of a window of at
 * most 50 ms at most 10 ms later. A split sends a read in at most 6 writes, with at most 3 ms between two writes. TCP
 * keeps the order of the bytes, so each operation before the mark stays before it.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C012 at this rung. Each one connects to a peer on the route. */
const targets = wireReconnectStateTargets();

describe("the known fails of C012 at the rung container", () => {
  it("each have an outcome, and each outcome is a known fail", () => {
    expect(Object.keys(CONTAINER_OUTCOMES)).toEqual(knownFailLines(targets));
  });
});

describe.runIf(route !== undefined && arm === undefined)("C012 at the rung container, on rxjs, pusher-js, mqtt and signalr", () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, with their outcomes, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, "c012-container");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    const fails = results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
    expect(fails).toEqual(Object.entries(CONTAINER_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    // Each case opens one connection or more.
    const peers = peerConnections() - peersBefore;
    expect(peers).toBeGreaterThanOrEqual(results.length);
    const added = await proxyCountsAfter(route, before, peers);
    expect(added.connections).toBeGreaterThanOrEqual(peers);
    expect(added.faults).toBeGreaterThan(0);
  }, 240_000);
});
