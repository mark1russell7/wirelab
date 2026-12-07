import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireLateEventTargets } from "../targets/late-events.ts";
import { CLASS_ID, KNOWN, runProbe } from "./c011.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";
import { valueLines } from "./values.ts";

/**
 * The arm of the probe of C011 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a WebSocket peer on the route, and the client connects to it through the proxy. The
 * proxy splits and delays the frames of the peer.
 *
 * Each case ends the first connection of the client and lets it open a second one. The connection ledger of
 * `@mark1russell7/rigor-testkit/http` resets a connection for a loss, and gives the end of each connection. The case
 * reads the state of the second connection after the late event or timer of the first.
 *
 * The known fails are the known fails of the rung `process`, with the same outcome. The proxy applies 2 faults to the
 * first 2 reads from the peer on each connection (`src/container/plan.ts`). A delay sends each read of a window of at
 * most 50 ms at most 10 ms later. A split sends a read in at most 6 writes, with at most 3 ms between two writes. The
 * timers of the clients are 1 s or more, so the faults do not change the order of a timer and a frame.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C011 at this rung. Each one connects to a WebSocket peer on the route. */
const targets = wireLateEventTargets();

/** The outcome of each known fail at this rung. A known fail with a different outcome fails the gate. */
const KNOWN_OUTCOMES: Readonly<Record<string, string>> = {
  "rxjs/websocket-resubscribe | error event | unsubscribe and subscribe while connecting": 'value ["values none","complete"]',
  "pusher-js/retry-timer | retry timer | connect() during the retry wait": 'value ["sockets 3","socket 2 closed"]',
  "@microsoft/signalr/ack-timer | ack timer | stop() and start() before the Ack timer": 'value ["acks on the new socket 1"]',
};

describe("the known fails of C011 at the rung container", () => {
  it("each have an outcome, and each outcome is a known fail", () => {
    expect(Object.keys(KNOWN_OUTCOMES)).toEqual(valueLines(targets).filter((line) => KNOWN[line] !== undefined));
  });
});

describe.runIf(route !== undefined && arm === undefined)("C011 at the rung container, on rxjs, pusher-js and signalr", () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, with their outcomes, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, "c011-container");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(valueLines(targets).filter((line) => KNOWN[line] !== undefined));
    const fails = results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
    expect(fails).toEqual(Object.entries(KNOWN_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    // Each case opens one connection or more.
    const peers = peerConnections() - peersBefore;
    expect(peers).toBeGreaterThanOrEqual(results.length);
    const added = await proxyCountsAfter(route, before, peers);
    expect(added.connections).toBeGreaterThanOrEqual(peers);
    expect(added.faults).toBeGreaterThan(0);
  }, 240_000);
});
