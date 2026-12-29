import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { handshakeTarget } from "../targets/utf8-decoders.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c036.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C036 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. For each case, a hub connection of `@microsoft/signalr` connects to a WebSocket peer through the
 * proxy. The peer answers the handshake request with UTF-8 JSON in a text or a binary frame. The proxy splits and
 * delays the frames of the peer.
 *
 * Each cut of a split of the plan is inside a UTF-8 sequence of the text (`c036.test.ts`). The oracle and the
 * expectations are the oracle and the expectations of the rung `process`. The `ethers` target stays at the rung
 * `process`. No transport of `ethers` decodes with `Utf8ErrorFuncs.replace`.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C036 at this rung. Each one reads its input from a peer on the route. */
const targets = [handshakeTarget("wire")];

describe.runIf(route !== undefined && arm === undefined)(`C036 at the rung ${wireRungOf()}, on @microsoft/signalr`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C036 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c036-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    // Each case gives a handshake line. An error of the transport is a problem of the rig, not a fail of the decoder.
    expect(results.filter((one) => !one.outcome.startsWith("value ")).map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // Each case is one WebSocket connection. The proxy closed a connection for each, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
