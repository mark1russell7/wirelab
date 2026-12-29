import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireKeptRegistrationTargets } from "../targets/kept-registrations.ts";
import { CLASS_ID, KNOWN, runProbe } from "./c006.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";
import { valueLines } from "./values.ts";

/**
 * The arm of the probe of C006 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each case starts a WebSocket peer on the route, and the client connects to it through the proxy. The
 * proxy splits and delays the frames of the peer.
 *
 * Each case starts 20 cycles of an operation. After each cycle, the case reads the registration count, and the
 * connection ledger of `@mark1russell7/rigor-testkit/http` gives the connections that stay open. A count that grows from
 * cycle to cycle is a leak. The `graphql-ws` peer sends a ping after each cycle, and reads the count after the pong of
 * the client. TCP keeps the order of the frames, so each frame of the cycle came before the pong.
 *
 * The known fails are the known fails of the rung `process`, with the same outcome. Each cycle has 2 s for its
 * connection or its pong, and its connections have 0.2 s to end. The proxy applies 2 faults to the first 2 reads from
 * the peer on each connection (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most
 * 10 ms later. A split sends a read in at most 6 writes, with at most 3 ms between two writes. Thus the limits stay
 * sufficient.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C006 at this rung. Each one connects to a WebSocket peer on the route. */
const targets = wireKeptRegistrationTargets();

/** The outcome of each known fail at this rung. A known fail with a different outcome fails the gate. */
const KNOWN_OUTCOMES: Readonly<Record<string, string>> = {
  "graphql-ws/iterate | iterator throw() | iterate() and throw()": 'value ["growth 19","connections growth 0"]',
  "@supabase/realtime-js/connect | reconnect | connect() and disconnect()": 'value ["growth 19","connections growth 0"]',
};

describe("the known fails of C006 at the rung container", () => {
  it("each have an outcome, and each outcome is a known fail", () => {
    expect(Object.keys(KNOWN_OUTCOMES)).toEqual(valueLines(targets).filter((line) => KNOWN[line] !== undefined));
  });
});

describe.runIf(route !== undefined && arm === undefined)(`C006 at the rung ${wireRungOf()}, on graphql-ws and realtime-js`, () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, with their outcomes, and each control passes", async () => {
    const before = proxyCounts(route);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, `c006-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(valueLines(targets).filter((line) => KNOWN[line] !== undefined));
    const fails = results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
    expect(fails).toEqual(Object.entries(KNOWN_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    // A `graphql-ws` case keeps one connection, and a `reconnect` case opens one connection for each cycle.
    const peers = peerConnections() - peersBefore;
    expect(peers).toBeGreaterThanOrEqual(results.length);
    const added = await proxyCountsAfter(route, before, peers);
    expect(added.connections).toBeGreaterThanOrEqual(peers);
    expect(added.faults).toBeGreaterThan(0);
  }, 240_000);
});
