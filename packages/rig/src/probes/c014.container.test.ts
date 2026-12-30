import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { terminalEventTargets } from "../targets/terminal-events.ts";
import { knownFailLines, runProbe } from "./c014.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C014 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The peer of `terminal-peer.ts` and the scripted SockJS server listen on the route. Thus each
 * connection of the client goes through the proxy, and the proxy splits and delays each reply. The proxy writes the
 * queued bytes of a reply before it ends the connection to the client. Thus a close frame comes before the end of
 * the TCP connection, as on a direct connection. The oracle and the expectations are the oracle and the expectations
 * of the rung `process`.
 *
 * Each case waits at most 4 s for each event of its script. The bytes of the client go to the peer with no fault. The
 * proxy adds approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so these
 * waits stay sufficient. Each case has a limit of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C014. Each peer listens on the route, also the peer of a `partysocket` case in a worker. */
const targets = terminalEventTargets;

/**
 * The `partysocket` cases that call close() before the inner socket is open. The route does not count on a connection of
 * these cases, because a close() can stop the inner socket before its TCP connection starts.
 */
const NO_CONNECTION: readonly string[] = ["close() before the inner socket exists | ", "close() while connecting | close() while the inner socket connects"];

describe.runIf(route !== undefined && arm === undefined)(`C014 at the rung ${wireRungOf()}, on the terminal events of rxjs, partysocket and sockjs-client`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c014-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // A close() before the inner socket is open can open no connection. Each other case opens one at least.
    const calls = results.filter((one) => !NO_CONNECTION.some((start) => one.detail.startsWith(start))).length;
    expect(calls).toBeLessThan(results.length);
    const added = await proxyCountsAfter(route, before, calls);
    expect(added.connections).toBeGreaterThanOrEqual(calls);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
