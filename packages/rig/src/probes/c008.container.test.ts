import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { escapeTargets } from "../targets/escape-targets.ts";
import { CLASS_ID, escapeFailLines, escapeRigProblems, knownEscapeFails, runEscapeProbe } from "./c008.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C008 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts in a new worker. Its WebSocket or HTTP peer listens on the route. Thus the malformed
 * frames and the cut body go through the proxy, and the proxy splits and delays them. The oracle and the expectations are the
 * oracle and the expectations of the rung `process`.
 *
 * Each case waits 3 s at most for the documented outcome of its client. The proxy adds approximately 50 ms of delay and 15 ms of
 * split gaps to a connection (`src/container/plan.ts`), so the wait stays sufficient.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C008 with a peer on a socket of the route. `partysocket/url-provider` has no peer: its URL provider
 * rejects before a connection. `viem/ipc` uses an IPC socket. The URL storage of `tus-js-client` fails in the client,
 * not on the wire. `connect-web/stream-call` depends on the order of the failure and the first read, not on the wire. The peer of
 * `engine.io-client/webtransport-streams` is a script in the same process. These targets stay at the rung `process`.
 */
const ROUTED = ["realtime-js/socket", "engine.io-client/handshake", "pusher-js/socket", "ethers/websocket"];
const targets = escapeTargets.filter((one) => ROUTED.includes(one.id));

describe.runIf(route !== undefined && arm === undefined)(`C008 at the rung ${wireRungOf()}, on the escape targets with a WebSocket or HTTP peer`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runEscapeProbe(targets);
    writeReport(results, `c008-${wireRungOf()}`);
    expect(escapeRigProblems(results)).toEqual([]);
    expect(escapeFailLines(results)).toEqual(knownEscapeFails(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 300_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C008 on an arm at the rung container",
  () => {
    it("finds the escapes again on the base commit, and no escape on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const ofArm = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runEscapeProbe(ofArm);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(escapeRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix gives an error event or a rejected call for each case.
      expect(escapeFailLines(results)).toEqual(arm.kind === "base" ? knownEscapeFails(ofArm) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 300_000);
  },
);
