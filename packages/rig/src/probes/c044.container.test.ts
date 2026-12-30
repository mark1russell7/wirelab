import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { numberRangeTargets } from "../targets/number-ranges.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c044.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C044 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The Engine.IO peer of `engine.io-client/heartbeat-delay` listens on the route. Thus the proxy splits
 * and delays the handshake, and the client reads `pingInterval` and `pingTimeout` from the pieces. The oracle and the
 * expectations are the oracle and the expectations of the rung `process`.
 *
 * The client runs on the fake clock of the case, so the verdict reads the delay of each timer and not the wall time.
 * The case waits at most 3 s (`WINDOW_MS`) for the open of the session, on a real timer. The proxy adds approximately
 * 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so this wait stays sufficient.
 * Each case has a limit of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C044 with a peer on the route: the heartbeat of `engine.io-client`. These targets stay at the rung
 * `process`, because they open no socket:
 *
 * - `socket.io-client/reconnect-delay` starts the reconnect timer of a manager with no connection, on `peer.invalid`.
 * - `viem/fallback-rank` ranks two transports of `custom()` in the process.
 */
const ROUTED = ["engine.io-client/heartbeat-delay"];
const targets = numberRangeTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C044 at the rung ${wireRungOf()}, on the heartbeat of engine.io-client`, () => {
  it("runs only on packages with a public finding of the class", () => {
    // C044 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instance again across the container network, and the control passes", async () => {
    expect(targets.map((one) => one.id)).toEqual(ROUTED);
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c044-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
