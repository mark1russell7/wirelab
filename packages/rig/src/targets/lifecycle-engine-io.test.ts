import { Socket } from "engine.io-client";
import { describe, expect, it } from "vitest";
import { withEnginePeer } from "./lifecycle-engine-io.ts";

/**
 * This function opens a socket that can upgrade on a peer with `pongDelay`. It gives the name of the transport after the
 * upgrade, or `no upgrade in 2 s`.
 */
async function transportAfterUpgrade(pongDelay: number | undefined): Promise<string> {
  return withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"], pongDelay }, async (peer) => {
    const socket = new Socket(peer.url, { transports: ["polling", "websocket"], upgrade: true });
    try {
      const upgraded = await new Promise<boolean>((resolve) => {
        const limit = setTimeout(() => resolve(false), 2_000);
        socket.once("upgrade", () => {
          clearTimeout(limit);
          resolve(true);
        });
      });
      return upgraded ? socket.transport.name : "no upgrade in 2 s";
    } finally {
      socket.removeAllListeners();
      socket.close();
    }
  });
}

/**
 * The engine.io peer of C013 at the rung `container` (W26-R57). In CI, the fault proxy delayed the pong of the probe
 * WebSocket by 9 ms, and it did not delay the noop of the held poll. The client got the noop first and polled again.
 * The peer held that poll, so the client did not pause the polling transport, and the upgrade did not come.
 */
describe.runIf(process.env["RIG"] === "1")("the engine.io peer of C013 (W26-R57)", () => {
  it("upgrades a socket to WebSocket when the pong of the probe comes before the noop of the held poll", async () => {
    expect(await transportAfterUpgrade(undefined)).toBe("websocket");
  });

  it("upgrades a socket to WebSocket when the noop of the held poll comes 30 ms before the pong of the probe", async () => {
    expect(await transportAfterUpgrade(30)).toBe("websocket");
  });
});
