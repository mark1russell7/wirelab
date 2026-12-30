import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { protoKeyTargets } from "../targets/proto-keys.ts";
import { CLASS_ID, failOutcomeLines, knownFailLines, knownOutcomeLines, runProbe } from "./c002.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C002 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. For each case, a TCP peer on the route writes one document, as JSON text or as BSON bytes, and then
 * ends the connection. The reader reads the stream through the proxy, and decodes it after the end. The proxy splits
 * and delays the bytes of the peer.
 *
 * The oracle, the known fails and their outcomes are those of the rung `process`. The decode starts only after the end
 * of the stream, so a split does not change the document.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C002 at this rung. Each one reads its documents from a TCP peer on the route. */
const targets = protoKeyTargets("wire");

describe.runIf(route !== undefined && arm === undefined)(`C002 at the rung ${wireRungOf()}, on bson`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C002 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, with their outcomes, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c002-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    expect(failOutcomeLines(results)).toEqual(knownOutcomeLines(targets));
    // The TCP peer of each case accepted one connection.
    expect(peerConnections() - peersBefore).toBe(results.length);
    // Each case made one connection through the proxy, and the proxy applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
