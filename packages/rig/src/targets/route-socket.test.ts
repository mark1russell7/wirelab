import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { peerConnections } from "./escape-peer.ts";
import { routeSockets, startRoutePeer, startRouteTcpPeer } from "./route-socket.ts";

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
  it("greets each connection, and refuses only the upgrade that the option names, with one request", async () => {
    const attempts: number[] = [];
    const sockets = await routeSockets(() => undefined, env, {
      onOpen: (side) => side.deliver(`hello ${String(side.connection)}`),
      refuse: (attempt) => {
        attempts.push(attempt);
        return attempt === 1;
      },
    });
    try {
      const first = new sockets.Socket("ws://service.invalid/");
      const hello = once<MessageEvent>(first, "message");
      await once(first, "open");
      expect((await hello).data).toBe("hello 0");
      // A refused upgrade gets the status 403. The `WebSocket` of Node.js sends a request again after a 401.
      const refused = new sockets.Socket("ws://service.invalid/");
      let opened = false;
      refused.addEventListener("open", () => (opened = true));
      expect((await once<CloseEvent>(refused, "close")).code).toBe(1006);
      expect(opened).toBe(false);
      const third = new sockets.Socket("ws://service.invalid/");
      await once(third, "open");
      expect(attempts).toEqual([0, 1, 2]);
      expect(sockets.peers).toHaveLength(2);
    } finally {
      await sockets.close();
    }
  });

  it("makes clients of the package ws, which fire the events of close() in a later task", async () => {
    const sockets = await routeSockets((side, data) => side.deliver(data), env, { client: "ws" });
    try {
      const early = new sockets.Socket("ws://service.invalid/");
      const events: string[] = [];
      early.addEventListener("error", () => events.push("error"));
      const closed = once(early, "close");
      early.close();
      events.push("after close()");
      await closed;
      expect(events).toEqual(["after close()", "error"]);
      const client = new sockets.Socket("ws://service.invalid/echo");
      await once(client, "open");
      const message = once<MessageEvent>(client, "message");
      client.send("rig");
      expect((await message).data).toBe("rig");
      expect(new URL(client.url).pathname).toBe("/echo");
    } finally {
      await sockets.close();
    }
  });
});

describe("startRouteTcpPeer", () => {
  it("gives each connection to its function, resets one by the ledger, and counts the connections on close", async () => {
    const before = peerConnections();
    const got: number[] = [];
    const peer = await startRouteTcpPeer((socket, connection) => {
      got.push(connection);
      socket.write("hello");
    }, env);
    const client = connect(peer.port, peer.host);
    const hello = await new Promise<string>((resolve) => client.once("data", (chunk: Buffer) => resolve(String(chunk))));
    expect(hello).toBe("hello");
    const ended = new Promise<string>((resolve) => client.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "")).once("close", () => resolve("close")));
    expect(peer.ledger.end(0, "reset")).toBe(true);
    expect(["ECONNRESET", "close"]).toContain(await ended);
    await peer.close();
    expect(got).toEqual([0]);
    expect(peer.ledger.records()).toMatchObject([{ connection: 0, by: "peer", how: "reset" }]);
    expect(peerConnections() - before).toBe(1);
  });
});
