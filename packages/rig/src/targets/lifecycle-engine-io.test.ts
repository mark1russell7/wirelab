import { Socket } from "engine.io-client";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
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

/**
 * The pong of a probe that fails after its pong (W26-R57). In CI, the client sent the probe with no held poll on the peer.
 * Its pause ended at once, and it upgraded before the failure. The peer sends this pong only when it holds a poll.
 */
describe.runIf(process.env["RIG"] === "1")("the engine.io peer of C013 (W26-R57)", () => {
  it("sends the pong of a probe that fails after its pong only when it holds a poll", async () => {
    const probe = { failure: "close frame", afterPong: true } as const;
    await withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"], probe }, async (peer) => {
      const handshake = await (await fetch(`${peer.url}/engine.io/?EIO=4&transport=polling`)).text();
      const sid = (JSON.parse(handshake.slice(1)) as { sid: string }).sid;
      const ws = new WebSocket(`${peer.url.replace("http", "ws")}/engine.io/?EIO=4&transport=websocket&sid=${sid}`);
      const got: string[] = [];
      ws.on("message", (data) => got.push(String(data)));
      await new Promise<void>((resolve) => ws.once("open", () => resolve()));
      ws.send("2probe");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(got).toEqual([]);
      const poll = fetch(`${peer.url}/engine.io/?EIO=4&transport=polling&sid=${sid}`).then(async (reply) => reply.text());
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(got).toEqual(["3probe"]);
      expect(await poll).toBe("6");
      ws.terminate();
    });
  });
});
