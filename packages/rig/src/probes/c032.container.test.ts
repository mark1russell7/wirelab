import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { connectWebReplyTargets } from "../targets/connect-web.ts";
import { wireTargets } from "../targets/wire-targets.ts";
import { CLASS_ID, knownFailLines, knownWireFails, runProbe, runWireProbe } from "./c032.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C032 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The scripted peer sends each trailers-only response, and each wire peer answers the packets of its
 * client. The proxy splits and delays each reply. Thus each client reads the result of the wire in pieces, on a real
 * socket. The judges, the rules and the expectations are the judges, the rules and the expectations of the rung `process`.
 *
 * Each wire run has a limit of 5 s, and it waits 300 ms for the packets after its last event. The packets of the client
 * go to the peer with no fault. The reference of `socket.io-client/retries-ack` has an `ackTimeout` of 1 s. The proxy adds
 * approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay
 * sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The reply targets of C032 with a scripted peer: the calls of `@connectrpc/connect-web`. */
const targets = connectWebReplyTargets;

/**
 * The wire targets of C032 with a peer on the route. `mqtt/offline-subscribe` stays at the rung `process`: its peer cuts
 * the first connection 50 ms after the CONNACK, and the delay of the proxy can move the CONNACK past the cut.
 *
 * `mqtt/suback-partial` and `mqtt/unsuback-failure` stay out until W26-R52. The HTTP framers of `rigor-proxy` 0.4.3 hold
 * the bytes of a stream that is not HTTP until the close, so each MQTT client times out. rigor#434 corrects the framers.
 */
const LATER = new Set(["mqtt/offline-subscribe", "mqtt/suback-partial", "mqtt/unsuback-failure"]);
const wires = wireTargets.filter((one) => !LATER.has(one.id));

describe.runIf(route !== undefined && arm === undefined)("C032 at the rung container, on @connectrpc/connect-web and the wire targets", () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const replies = await runProbe(targets);
    const wired = await runWireProbe(wires);
    const results = [...replies, ...wired];
    writeReport(results, "c032-container");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(replies)).toEqual(knownFailLines(targets.map((one) => one.id)));
    expect(replyFailLines(wired)).toEqual(knownWireFails(wires));
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C032 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix gives the trailers of a trailers-only response to the caller.
      expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownFailLines(arm.arm.targets) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
