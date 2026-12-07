import { describe, expect, it } from "vitest";
import { peerConnections } from "./escape-peer.ts";
import { routeSockets, startRoutePeer } from "./route-socket.ts";

/** The rung `process`: no route in the environment, so each peer listens on the loopback address. */
const env = {};

/** This function gives a promise of the first event `name` of `socket`. */
const once = <T extends Event>(socket: WebSocket, name: string): Promise<T> => new Promise((resolve) => socket.addEventListener(name, (event) => resolve(event as T), { once: true }));

describe("startRoutePeer", () => {
  it("records each connection in its ledger, and counts the connections on close", async () => {
    const peer = await startRoutePeer((_request, response) => {
      response.writeHead(200, { connection: "close" });
      response.end("ok");
    }, env);
    const before = peerConnections();
    const reply = await fetch(`${peer.url}/a?b=1`);
    expect(await reply.text()).toBe("ok");
    await peer.close();
    expect(peer.ledger.finished).toBe(true);
    const [record] = peer.ledger.records();
    expect(record).toMatchObject({ connection: 0, by: "peer", how: "fin" });
    expect(record?.bytesDown).toBeGreaterThan(0);
    expect(peerConnections() - before).toBe(1);
  });

  it("destroys a connection that stays open on close", async () => {
    const peer = await startRoutePeer(() => undefined, env);
    const held = fetch(peer.url).catch((error: unknown) => error);
    await new Promise<void>((resolve) => {
      const wait = (): void => {
        if (peer.ledger.openConnections().length > 0) resolve();
        else setTimeout(wait, 5);
      };
      wait();
    });
    await peer.close();
    expect(await held).toBeInstanceOf(Error);
    expect(peer.ledger.records()).toMatchObject([{ connection: 0, by: "peer", how: "reset" }]);
  });
});

describe("routeSockets", () => {
  it("connects each client to the peer, keeps the path and the query, and gives the peer side of each connection", async () => {
    const sockets = await routeSockets((side, data) => side.deliver(`echo ${data}`), env);
    try {
      const client = new sockets.Socket("wss://service.invalid/hub?id=1");
      await once(client, "open");
      const url = new URL(client.url);
      expect(`${url.pathname}${url.search}`).toBe("/hub?id=1");
      const message = once<MessageEvent>(client, "message");
      client.send("hello");
      expect((await message).data).toBe("echo hello");
      expect(sockets.sockets).toEqual([client]);
      expect(sockets.peers.map((one) => one.connection)).toEqual([0]);
    } finally {
      await sockets.close();
    }
  });

  it("drops a connection with no close frame, and the ledger names the peer and a reset", async () => {
    const sockets = await routeSockets(() => undefined, env);
    try {
      const client = new sockets.Socket("ws://service.invalid/");
      await once(client, "open");
      const closed = once<CloseEvent>(client, "close");
      sockets.peers[0]?.drop();
      expect((await closed).code).toBe(1006);
    } finally {
      await sockets.close();
    }
    expect(sockets.ledger.records()).toMatchObject([{ connection: 0, by: "peer", how: "reset" }]);
  });

  it("sends a close frame with a code, and a second client gets the next connection", async () => {
    const sockets = await routeSockets(() => undefined, env);
    try {
      const first = new sockets.Socket("ws://service.invalid/");
      await once(first, "open");
      const closed = once<CloseEvent>(first, "close");
      sockets.peers[0]?.close(4001, "bye");
      expect(await closed).toMatchObject({ code: 4001, reason: "bye" });
      const second = new sockets.Socket("ws://service.invalid/");
      await once(second, "open");
      expect(sockets.peers.map((one) => one.connection)).toEqual([0, 1]);
    } finally {
      await sockets.close();
    }
    expect(sockets.ledger.finished).toBe(true);
    expect(sockets.ledger.openConnections()).toEqual([]);
  });
});
