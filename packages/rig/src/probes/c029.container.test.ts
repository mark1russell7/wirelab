import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { reservedFieldTargets } from "../targets/reserved-fields.ts";
import { knownFailLines, runProbe } from "./c029.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C029 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The MQTT peer and the Socket.IO peer listen on the route. Thus each packet of the client goes through
 * the proxy, and the proxy splits and delays each reply. The spec checker of the peer reads each packet that the client
 * sends. The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * The MQTT peer waits 300 ms for the packets after the last publish. The packets of the client go to the peer with no
 * fault. The Socket.IO peer waits 3 s for the second CONNECT packet. The proxy adds approximately 50 ms of delay and
 * 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C029: `mqtt/publish-fields` and `socket.io-client/recovery-offset`. Each peer listens on the route. */
const targets = reservedFieldTargets;

describe.runIf(route !== undefined && arm === undefined)(`C029 at the rung ${wireRungOf()}, on the reserved fields of mqtt and socket.io-client`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c029-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
