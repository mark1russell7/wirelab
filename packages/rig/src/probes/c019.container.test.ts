import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { resyncTargets } from "../targets/resync.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c019.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C019 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The WebSocket peer of `viem/ws-resync` listens on the route (`openWsPeer` of `escape-peer.ts`). Thus
 * the proxy splits and delays the frame that is not JSON and each reply. The oracle and the expectations are the oracle
 * and the expectations of the rung `process`.
 *
 * Each request of a case waits at most 1 s for its reply (the option `timeout` of the transport). The requests go to
 * the peer with no fault. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus a reply comes at most approximately 30 ms later
 * than on a direct connection, and each request keeps more than 900 ms of its timeout. After the last request, the
 * peer waits 200 ms and then counts its open sockets. The peer counts a socket when the proxy connects to it, so the
 * delay of a reply does not change that count. Each case has a limit of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C019 with a peer on the route: the WebSocket transport of `viem`. The target `viem/ipc-resync` stays at
 * the rung `process`, because its peer listens on a local IPC socket and not on a TCP port.
 */
const ROUTED = ["viem/ws-resync"];
const targets = resyncTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)("C019 at the rung container, on the WebSocket transport of viem", () => {
  it("runs only on packages with a public finding of the class", () => {
    // C019 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instance again across the container network, and the control passes", async () => {
    expect(targets.map((one) => one.id)).toEqual(ROUTED);
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, "c019-container");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
