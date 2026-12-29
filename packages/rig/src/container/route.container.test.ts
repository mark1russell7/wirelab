import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { containerRouteOf } from "../peer-route.ts";
import { until } from "../targets/until.ts";
import { lateRequest, livePeers } from "./crossing.ts";
import { recordLines } from "./records.ts";

/**
 * The probe of the route of the rung `container`: no traffic crosses from one cell to a different cell. The workflow
 * starts the fault proxy in a Docker container and sets the route. Each peer takes a pair of ports of its own: a port
 * of the proxy, and the one port of a peer that this port of the proxy connects to.
 *
 * On the earlier route, each peer listened on one port, and each port of the proxy connected to it. There, the late
 * request of this probe comes to the peer of the second cell, and the second of two live peers cannot listen.
 *
 * The probe does not depend on an arm, so a run with an arm skips it.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** One line of `connections.jsonl`: the summary of one connection of the proxy. */
interface ConnectionLine {
  readonly port: number;
  readonly peer: number;
  readonly end: string;
  readonly bytes: { readonly up: number; readonly down: number };
}

/** This function gives the lines of the connections of the proxy on `port` that come after the first `before` lines. */
function connectionsOn(port: number, before: number): ConnectionLine[] {
  return (recordLines(route, "connections.jsonl") as ConnectionLine[]).slice(before).filter((line) => line.port === port);
}

describe.runIf(route !== undefined && arm === undefined)("the route of the rung container", () => {
  it("gives a late request of an earlier cell to no peer of a later cell", async () => {
    const before = recordLines(route, "connections.jsonl").length;
    const seen = await lateRequest();
    // Each peer saw only the request of its own cell. The late request got no reply.
    expect(seen.firstOutcome).toBe("status 200");
    expect(seen.secondOutcome).toBe("status 200");
    expect(seen.first.paths).toEqual(["/first"]);
    expect(seen.second.paths).toEqual(["/second"]);
    expect(seen.lateOutcome).toMatch(/^error /);
    // The two cells have no port in common, on the side of the client and on the side of the peer.
    expect(seen.second.clientPort).not.toBe(seen.first.clientPort);
    expect(seen.second.peerPort).not.toBe(seen.first.peerPort);
    // The proxy wrote what became of the late request: its port of the proxy found no peer on the port of its pair.
    await until("the records of the two connections of the first cell", () => connectionsOn(seen.first.clientPort, before).length >= 2, 5_000, 100);
    // The proxy writes a record when a connection ends, and the two can end in each order. Thus the test sorts them by their end.
    const ofFirst = connectionsOn(seen.first.clientPort, before).sort((one, other) => one.end.localeCompare(other.end));
    expect(ofFirst.map((line) => [line.peer, line.end])).toEqual([
      [seen.first.peerPort, "close"],
      [seen.first.peerPort, "error"],
    ]);
    expect(ofFirst[1]?.bytes.down).toBe(0);
  }, 60_000);

  it("keeps the traffic of two peers that listen at the same time apart", async () => {
    const seen = await livePeers();
    expect(seen.second.clientPort).not.toBe(seen.first.clientPort);
    expect(seen.second.peerPort).not.toBe(seen.first.peerPort);
    expect(seen.outcomes).toEqual(["status 200", "status 200", "status 200"]);
    expect(seen.first.paths).toEqual(["/first-1", "/first-2"]);
    expect(seen.second.paths).toEqual(["/second-1"]);
  }, 60_000);
});
