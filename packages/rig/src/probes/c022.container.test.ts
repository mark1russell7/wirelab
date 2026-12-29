import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { endiannessTarget } from "../targets/flag-apache-arrow.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c022.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C022 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. For each case, a scripted peer sends the Arrow IPC stream or file as the body of one HTTP response.
 * The reader gives the promise of the response to `tableFromIPC`, so the async reader of `apache-arrow` reads the body
 * in the pieces of the socket. The proxy splits and delays each response.
 * The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C022. Each one reads its input from a peer on the route. */
const targets = [endiannessTarget("wire")];

describe.runIf(route !== undefined && arm === undefined)(`C022 at the rung ${wireRungOf()}, on apache-arrow`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C022 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c022-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // Each case is one response. The proxy closed a connection for each, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
