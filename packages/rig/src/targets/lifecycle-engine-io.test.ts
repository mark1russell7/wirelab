import { Socket } from "engine.io-client";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { withEnginePeer, type EnginePeer } from "./lifecycle-engine-io.ts";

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

/** This function makes a session on `peer` with a handshake request of polling. It gives the id of the session. */
async function handshake(peer: EnginePeer): Promise<string> {
  const reply = await (await fetch(`${peer.url}/engine.io/?EIO=4&transport=polling`)).text();
  return (JSON.parse(reply.slice(1)) as { sid: string }).sid;
}

/** This function gives the WebSocket URL of `peer` for the session `sid`. */
const webSocketUrl = (peer: EnginePeer, sid: string): string => `${peer.url.replace("http", "ws")}/engine.io/?EIO=4&transport=websocket&sid=${sid}`;

/** A probe WebSocket that got its pong, with the held poll of its session. */
interface PausedProbe {
  readonly ws: WebSocket;
  /** The reply of the held poll. */
  readonly poll: Promise<string>;
  /** This function gives the reply of the held poll, or undefined while the peer holds it. */
  reply(): string | undefined;
  /** The close code of the WebSocket. */
  readonly closed: Promise<number>;
}

/**
 * This function starts a probe on a new session of `peer`. The peer sends the pong of a probe that fails after its pong
 * only when it holds a poll (W26-R57). In CI, the client sent the probe with no held poll on the peer. Its pause ended at
 * once, and it upgraded before the failure. Thus the function examines that no pong comes before the poll.
 */
async function pausedProbe(peer: EnginePeer): Promise<PausedProbe> {
  const sid = await handshake(peer);
  const ws = new WebSocket(webSocketUrl(peer, sid));
  const got: string[] = [];
  const pong = new Promise<void>((resolve) => {
    ws.on("message", (data) => {
      got.push(String(data));
      resolve();
    });
  });
  const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
  await new Promise<void>((resolve) => ws.once("open", () => resolve()));
  ws.send("2probe");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(got).toEqual([]);
  let reply: string | undefined;
  const poll = fetch(`${peer.url}/engine.io/?EIO=4&transport=polling&sid=${sid}`).then(async (response) => (reply = await response.text()));
  // A test that fails leaves the poll held. Then the stop of the peer ends the poll with an error.
  poll.catch(() => undefined);
  await pong;
  expect(got).toEqual(["3probe"]);
  return { ws, poll, reply: () => reply, closed };
}

/**
 * The probe that fails after its pong. The peer has no timer after the pong: its caller starts the failure of the probe
 * and the end of the held poll. Thus a cell makes each of them after an event of the client, and a test makes each order.
 */
describe.runIf(process.env["RIG"] === "1")("the engine.io peer of C013 and a probe that fails after its pong", () => {
  const failures = [
    { failure: "reset", code: 1006 },
    { failure: "close frame", code: 1000 },
  ] as const;

  it.each(failures)("fails the probe with a $failure before the end of the held poll", async ({ failure, code }) => {
    await withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"], probe: { failure, afterPong: true } }, async (peer) => {
      const probe = await pausedProbe(peer);
      peer.failProbe();
      expect(await probe.closed).toBe(code);
      expect(probe.reply()).toBeUndefined();
      peer.endPolls();
      expect(await probe.poll).toBe("6");
    });
  });

  it.each(failures)("ends the held poll before it fails the probe with a $failure", async ({ failure, code }) => {
    await withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"], probe: { failure, afterPong: true } }, async (peer) => {
      const probe = await pausedProbe(peer);
      peer.endPolls();
      expect(await probe.poll).toBe("6");
      expect(probe.ws.readyState).toBe(WebSocket.OPEN);
      peer.failProbe();
      expect(await probe.closed).toBe(code);
    });
  });

  it("has no failure to start before a probe gets its pong", async () => {
    await withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"], probe: { failure: "reset", afterPong: true } }, async (peer) => {
      await handshake(peer);
      expect(() => peer.failProbe()).toThrow("No probe WebSocket of the peer got its pong.");
    });
  });
});

/**
 * The requests of a client of an earlier peer. On the first route of the rung `container`, each peer listened on the
 * same port. In CI, the close packet of the client of one cell came to the peer of the next cell, after the handshake
 * of the next client. Each peer gave the id `rig-1` to its first session. Thus that close packet ended the session of
 * the next client, and the next cell had 0 sessions on the peer. Each test makes one order of the two requests.
 *
 * The route of `src/peer-route.ts` gives each peer a pair of ports of its own, and the peer keeps this guard.
 */
describe.runIf(process.env["RIG"] === "1")("the engine.io peer of C013 and a request of an earlier client", () => {
  const options = { handshakeDelay: 0, upgrades: ["websocket"] } as const;

  /** This function gives the id of a session of a peer that stopped. */
  const earlierSession = (): Promise<string> => withEnginePeer(options, handshake);

  /** This function sends a close packet for the session `sid` to `peer` on polling. It gives the status of the reply. */
  const closePacket = async (peer: EnginePeer, sid: string): Promise<number> =>
    (await fetch(`${peer.url}/engine.io/?EIO=4&transport=polling&sid=${sid}`, { method: "POST", body: "1" })).status;

  it("refuses a close packet of an earlier client that comes after the handshake of the next client", async () => {
    const earlier = await earlierSession();
    await withEnginePeer(options, async (peer) => {
      expect(await handshake(peer)).not.toBe(earlier);
      expect(await closePacket(peer, earlier)).toBe(400);
      expect(peer.sessions()).toBe(1);
    });
  });

  it("refuses a close packet of an earlier client that comes before the handshake of the next client", async () => {
    const earlier = await earlierSession();
    await withEnginePeer(options, async (peer) => {
      expect(await closePacket(peer, earlier)).toBe(400);
      expect(await handshake(peer)).not.toBe(earlier);
      expect(peer.sessions()).toBe(1);
    });
  });

  it("ends a session at the close packet of its own client", async () => {
    await withEnginePeer(options, async (peer) => {
      expect(await closePacket(peer, await handshake(peer))).toBe(200);
      expect(peer.sessions()).toBe(0);
    });
  });

  it("refuses a WebSocket of an earlier client, and makes no session for it", async () => {
    const earlier = await earlierSession();
    await withEnginePeer(options, async (peer) => {
      const ws = new WebSocket(webSocketUrl(peer, earlier));
      const outcome = await new Promise<string>((resolve) => {
        ws.once("open", () => resolve("open"));
        ws.once("error", (error) => resolve(error.message));
      });
      ws.terminate();
      expect(outcome).toBe("Unexpected server response: 400");
      expect(peer.sessions()).toBe(0);
    });
  });
});
