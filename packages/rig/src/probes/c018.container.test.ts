import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireFrameTargets } from "../targets/frame-bounds.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c018.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C018 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a peer on the route, and the reader reads its stream of frames through the proxy.
 * The proxy splits and delays the stream. Thus a cut of a split falls in a frame or between two frames.
 *
 * A scripted peer sends the Arrow IPC stream as the body of one HTTP response. The async reader of `apache-arrow` reads
 * the body in the pieces of the socket. A TCP peer writes the DNS messages, each with its 2-byte length. The reader
 * calls `streamDecode` of `dns-packet` on each piece. A null tells it to wait for the next piece.
 *
 * The oracle and the expectations are the oracle and the expectations of the rung `process`. `viem/ipc-frames` stays
 * at the rung `process`, because the IPC transport of `viem` connects only to a socket path.
 *
 * Each case has a limit of 10 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C018 at this rung. Each one reads its streams from a peer on the route. */
const targets = wireFrameTargets();

/** The count of the cases of the TCP peer of `dns-packet`. The peer counts each connection that it accepts. */
const tcpCases = targets.filter((one) => one.id === "dns-packet/stream-frames").reduce((sum, one) => sum + one.cases.length, 0);

describe.runIf(route !== undefined && arm === undefined)(`C018 at the rung ${wireRungOf()}, on apache-arrow and dns-packet`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C018 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c018-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The TCP peer accepted one connection for each of its cases. Each other case is one response of a scripted peer.
    expect(peerConnections() - peersBefore).toBe(tcpCases);
    // Each case made one connection through the proxy, and the proxy applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
