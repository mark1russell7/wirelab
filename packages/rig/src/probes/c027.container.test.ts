import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { NO_REQUEST, rawFieldTargets } from "../targets/raw-fields.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c027.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C027 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The WebSocket peer of `partysocket` and the tus peers listen on the route. Thus the request of each
 * client goes through the proxy, and the proxy splits and delays each reply. The peer parses the request target or the
 * header `Upload-Metadata` into its fields. The oracle and the expectations are the oracle and the expectations of the
 * rung `process`.
 *
 * The WebSocket peer waits 1.5 s (`WINDOW_MS`) for the first request of `partysocket`. The peer reads the request
 * target when the upgrade request arrives. The request goes to the peer with no fault, so the proxy adds no delay to
 * this wait. The proxy delays only the reply: approximately 50 ms of delay and 15 ms of split gaps on a connection
 * (`src/container/plan.ts`). The `connectionTimeout` of 1 s of the client stays sufficient for that reply too. Each
 * case has a limit of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C027: `partysocket/room-url` and the two `tus-js-client` targets. Each peer listens on the route. */
const targets = rawFieldTargets;

/** The outcome of a case in which the peer got no request. */
const NO_REQUEST_OUTCOME = `value ${JSON.stringify([NO_REQUEST])}`;

describe.runIf(route !== undefined && arm === undefined)(`C027 at the rung ${wireRungOf()}, on the raw fields of partysocket and tus-js-client`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C027 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c027-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // A room with "#" makes a URL that `ws` refuses, so that case opens no connection. Each other case opens one at least.
    const calls = results.filter((one) => one.outcome !== NO_REQUEST_OUTCOME).length;
    expect(calls).toBeGreaterThan(0);
    const added = await proxyCountsAfter(route, before, calls);
    expect(added.connections).toBeGreaterThanOrEqual(calls);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
