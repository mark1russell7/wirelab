import { describe, expect, it } from "vitest";
import { lateRequest, livePeers, requestOutcome, startRecordingPeer } from "./crossing.ts";

/**
 * The probe of the route at the rung `process`. Each peer has a free port of its own there, so the probe finds no
 * crossing. The arm at the rung `container` is `route.container.test.ts`.
 */
describe("the probe of the route, at the rung process", () => {
  it("records the path of each request of a peer, and stops the peer", async () => {
    const peer = await startRecordingPeer({});
    try {
      expect(peer.url).toBe(`http://127.0.0.1:${String(peer.peerPort)}`);
      expect(peer.clientPort).toBe(peer.peerPort);
      expect(await requestOutcome(`${peer.url}/one`)).toBe("status 200");
      expect(await requestOutcome(`${peer.url}/two`)).toBe("status 200");
      expect(peer.paths).toEqual(["/one", "/two"]);
    } finally {
      await peer.stop();
    }
    expect(await requestOutcome(`${peer.url}/late`)).toBe("error ECONNREFUSED");
    expect(peer.paths).toEqual(["/one", "/two"]);
  });

  it("gives a late request of an earlier cell to no peer of a later cell", async () => {
    const seen = await lateRequest({});
    expect([seen.firstOutcome, seen.lateOutcome, seen.secondOutcome]).toEqual(["status 200", "error ECONNREFUSED", "status 200"]);
    expect(seen.first.paths).toEqual(["/first"]);
    expect(seen.second.paths).toEqual(["/second"]);
  });

  it("keeps the traffic of two peers that listen at the same time apart", async () => {
    const seen = await livePeers({});
    expect(seen.outcomes).toEqual(["status 200", "status 200", "status 200"]);
    expect(seen.first.paths).toEqual(["/first-1", "/first-2"]);
    expect(seen.second.paths).toEqual(["/second-1"]);
  });
});
