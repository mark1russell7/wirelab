// The traces of the ws, faye-websocket and websocket (WebSocket-Node) clients. The replay gate (replay-gate.test-setup.ts) replays the trace of each client of each test file.
import { createServer, type Server } from "node:http";
import type { EventEmitter } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import { FAYE_CLIENT, WEBSOCKET_NODE_CLIENT, WS_CLIENT } from "@mark1russell7/machines";
import faye from "faye-websocket";
import websocket from "websocket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Ws, { WebSocketServer } from "ws";
import { fayeReadyStateView, readyStateView, replayGateArmed, traceFaye, traceWebsocketNode, traceWs, websocketNodeStateView } from "./trace.ts";

let server: WebSocketServer;
let url: string;
let refusing: Server;
let refusingUrl: string;
let silent: Server;
let silentUrl: string;
const silentSockets: Socket[] = [];

beforeAll(async () => {
  server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  url = `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  // The path /close sends one message, then a close frame. The other paths keep the connection open and answer a close frame.
  // The path /drop ends the TCP socket. The path /bad sends a frame with the opcode 3, which a client refuses. The path
  // /deaf reads no close frame, so it does not answer one.
  server.on("connection", (socket, request) => {
    const internals = socket as unknown as { readonly _socket: Socket; readonly _receiver: EventEmitter };
    if (request.url === "/close") {
      socket.send("one");
      socket.close(1000);
    }
    if (request.url === "/drop") internals._socket.end();
    if (request.url === "/bad") internals._socket.write(Buffer.from([0x83, 0x00]));
    if (request.url === "/deaf") internals._receiver.removeAllListeners("conclude");
  });
  refusing = createServer((_request, response) => response.writeHead(400).end());
  await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve));
  refusingUrl = `ws://127.0.0.1:${String((refusing.address() as AddressInfo).port)}`;
  // The silent server takes each upgrade request and gives no reply.
  silent = createServer();
  silent.on("upgrade", (_request, socket: Socket) => silentSockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  silentUrl = `ws://127.0.0.1:${String((silent.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  for (const socket of server.clients) socket.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => refusing.close(() => resolve()));
  for (const socket of silentSockets) socket.destroy();
  await new Promise<void>((resolve) => silent.close(() => resolve()));
});

/** This function starts a traced client on `target` and gives it with the steps of its trace. */
function traced(target: string): { socket: Ws; steps: () => string[]; closed: Promise<void> } {
  const socket = new Ws(target);
  const recorder = traceWs(socket);
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.once("close", () => setImmediate(resolve)));
  return { socket, steps: () => recorder.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`), closed };
}

/** This function gives a promise of the event open of `socket`. */
const opened = (socket: Ws): Promise<void> => new Promise((resolve) => socket.once("open", () => resolve()));

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });

  it("maps each value of readyState to a state of the document", () => {
    expect(readyStateView).toEqual({ "0": "CONNECTING", "1": "OPEN", "2": "CLOSING", "3": "CLOSED" });
    expect(new Set(Object.values(readyStateView))).toEqual(new Set(Object.keys(WS_CLIENT.states)));
    expect(fayeReadyStateView).toEqual({ "0": "CONNECTING", "1": "OPEN", "2": "CLOSING", "3": "CLOSED" });
    expect(new Set(Object.values(fayeReadyStateView))).toEqual(new Set(Object.keys(FAYE_CLIENT.states)));
  });

  it("maps each value of the field state of a WebSocket-Node connection to a state of the document", () => {
    expect(websocketNodeStateView).toEqual({
      connecting: "CONNECTING",
      open: "OPEN",
      peer_requested_close: "PEER_REQUESTED_CLOSE",
      ending: "ENDING",
      closed: "CLOSED",
    });
    expect(new Set(Object.values(websocketNodeStateView))).toEqual(new Set(Object.keys(WEBSOCKET_NODE_CLIENT.states)));
  });
});

describe("the trace of a ws client", () => {
  it("gives the upgrade, a message, the close frame of the server, the end and the close of the socket, and the close event", async () => {
    const client = traced(`${url}/close`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN rx.message OPEN", "OPEN rx.close CLOSING", "CLOSING socket-end CLOSING", "CLOSING socket-close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives the close of the application, the close frame of the server, the end and the close of the socket, and the close event", async () => {
    const client = traced(`${url}/open`);
    await opened(client.socket);
    client.socket.close(1000);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN close CLOSING", "CLOSING rx.close CLOSING", "CLOSING socket-end CLOSING", "CLOSING socket-close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives terminate in OPEN, the close of the socket and the close event", async () => {
    const client = traced(`${url}/open`);
    await opened(client.socket);
    client.socket.terminate();
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN terminate CLOSING", "CLOSING socket-close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives an abort of the handshake for a reply that is not 101", async () => {
    const client = traced(refusingUrl);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.response CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives an error of the connection for a port with no server", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const client = traced(`ws://127.0.0.1:${String(port)}`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING connect-error CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives an abort of the handshake for a close in CONNECTING", async () => {
    const client = traced(`${url}/open`);
    client.socket.close();
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING close CLOSING", "CLOSING closed CLOSED"]);
  });
});

/** This function starts a traced faye-websocket client on `target` and gives it with the steps of its trace. */
function tracedFaye(target: string): { socket: faye.Client; steps: () => string[]; closed: Promise<void> } {
  const socket = new faye.Client(target);
  const recorder = traceFaye(socket);
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.on("close", () => setImmediate(resolve)));
  return { socket, steps: () => recorder.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`), closed };
}

/** This function gives a promise of the event open of the faye-websocket client `socket`. */
const fayeOpened = (socket: faye.Client): Promise<void> => new Promise((resolve) => socket.on("open", () => resolve()));

/** This function gives a port with no server. */
async function deadPort(): Promise<number> {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = (closed.address() as AddressInfo).port;
  // test-ports: the test needs a port with no server
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  return port;
}

describe("the trace of a faye-websocket client", () => {
  it("gives the upgrade, a message, the close frame of the server and the close event", async () => {
    const client = tracedFaye(`${url}/close`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN rx.message OPEN", "OPEN rx.close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives the close of the application, the close frame of the server and the close event", async () => {
    const client = tracedFaye(`${url}/open`);
    await fayeOpened(client.socket);
    client.socket.close();
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN close CLOSING", "CLOSING rx.close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives the end of the close timer when the server does not answer the close frame", async () => {
    // close() reads the field CLOSE_TIMEOUT of the API class. The test sets it to 300 ms for one close(), then restores it.
    const api = (faye.Client as unknown as { readonly super_: { CLOSE_TIMEOUT: number } }).super_;
    const limit = api.CLOSE_TIMEOUT;
    const client = tracedFaye(`${url}/deaf`);
    await fayeOpened(client.socket);
    api.CLOSE_TIMEOUT = 300;
    try {
      client.socket.close();
    } finally {
      api.CLOSE_TIMEOUT = limit;
    }
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN close CLOSING", "CLOSING close-timeout CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives a refused handshake for a reply that is not 101", async () => {
    const client = tracedFaye(refusingUrl);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.response CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives an error of the socket, then CLOSED with no CLOSING, for a port with no server", async () => {
    const client = tracedFaye(`ws://127.0.0.1:${String(await deadPort())}`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING socket-error CONNECTING", "CONNECTING closed CLOSED"]);
  });

  it("gives a close in CONNECTING", async () => {
    const client = tracedFaye(`${url}/open`);
    client.socket.close();
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING close CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives a refused frame", async () => {
    const client = tracedFaye(`${url}/bad`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN rx.error CLOSING", "CLOSING closed CLOSED"]);
  });

  it("gives an end of the TCP socket in OPEN, then CLOSED with no CLOSING", async () => {
    const client = tracedFaye(`${url}/drop`);
    await client.closed;
    expect(client.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN socket-end OPEN", "OPEN closed CLOSED"]);
  });
});

/** A traced WebSocket-Node client, the steps of its trace and a promise of its end. */
interface TracedWebsocketNode {
  readonly client: websocket.client;
  readonly steps: () => string[];
  /** The promise of the connection, or undefined after `connectFailed`. */
  readonly connection: Promise<websocket.connection | undefined>;
  /** The promise of the end: the event close of the connection, or `connectFailed`. */
  readonly ended: Promise<void>;
}

/** This function starts a traced WebSocket-Node client on `target` and gives it with the steps of its trace. */
function tracedWebsocketNode(target: string): TracedWebsocketNode {
  const client = new websocket.client();
  let ended: () => void = () => undefined;
  const end = new Promise<void>((resolve) => (ended = () => setImmediate(resolve)));
  const connection = new Promise<websocket.connection | undefined>((resolve) => {
    client.on("connectFailed", () => {
      resolve(undefined);
      ended();
    });
    client.on("connect", (opened) => {
      opened.on("error", () => undefined);
      opened.on("close", () => ended());
      resolve(opened);
    });
  });
  client.connect(target);
  const recorder = traceWebsocketNode(client);
  return { client, steps: () => recorder.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`), connection, ended: end };
}

/** This function gives the connection of `traced`, or an error when the client did not connect. */
async function openedConnection(traced: TracedWebsocketNode): Promise<websocket.connection> {
  const connection = await traced.connection;
  if (connection === undefined) throw new Error("The client did not connect.");
  return connection;
}

describe("the trace of a WebSocket-Node client", () => {
  it("gives the upgrade, a message, the close frame of the server, the end and the close of the socket, and the close event", async () => {
    const traced = tracedWebsocketNode(`${url}/close`);
    await traced.ended;
    expect(traced.steps()).toEqual([
      "CONNECTING rx.upgrade OPEN",
      "OPEN rx.message OPEN",
      "OPEN rx.close PEER_REQUESTED_CLOSE",
      "PEER_REQUESTED_CLOSE socket-end PEER_REQUESTED_CLOSE",
      "PEER_REQUESTED_CLOSE socket-close PEER_REQUESTED_CLOSE",
      "PEER_REQUESTED_CLOSE closed CLOSED",
    ]);
  });

  it("gives the close of the application, the end and the close of the socket, and the close event", async () => {
    // close() ends the TCP socket after the close frame, so the client reads no reply frame. The end of the socket ends the close.
    const traced = tracedWebsocketNode(`${url}/open`);
    (await openedConnection(traced)).close(1000);
    await traced.ended;
    expect(traced.steps()).toEqual([
      "CONNECTING rx.upgrade OPEN",
      "OPEN close ENDING",
      "ENDING socket-end ENDING",
      "ENDING socket-close ENDING",
      "ENDING closed CLOSED",
    ]);
  });

  it("gives a drop of the application, then the close event", async () => {
    const traced = tracedWebsocketNode(`${url}/open`);
    (await openedConnection(traced)).drop();
    await traced.ended;
    expect(traced.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN drop OPEN", "OPEN closed CLOSED"]);
  });

  it("gives a refused handshake for a reply that is not 101", async () => {
    const traced = tracedWebsocketNode(refusingUrl);
    await traced.ended;
    expect(traced.steps()).toEqual(["CONNECTING rx.response CLOSED"]);
  });

  it("gives an error of the connection for a port with no server", async () => {
    const traced = tracedWebsocketNode(`ws://127.0.0.1:${String(await deadPort())}`);
    await traced.ended;
    expect(traced.steps()).toEqual(["CONNECTING connect-error CLOSED"]);
  });

  it("gives an abort in CONNECTING", async () => {
    const traced = tracedWebsocketNode(silentUrl);
    await new Promise<void>((resolve) => silent.once("upgrade", () => resolve()));
    traced.client.abort();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(traced.steps()).toEqual(["CONNECTING abort CLOSED"]);
  });

  it("gives a refused frame, then the close event", async () => {
    const traced = tracedWebsocketNode(`${url}/bad`);
    await traced.ended;
    expect(traced.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN rx.error OPEN", "OPEN closed CLOSED"]);
  });

  it("gives an end of the TCP socket in OPEN, then the close of the socket and the close event", async () => {
    const traced = tracedWebsocketNode(`${url}/drop`);
    await traced.ended;
    expect(traced.steps()).toEqual(["CONNECTING rx.upgrade OPEN", "OPEN socket-end OPEN", "OPEN socket-close OPEN", "OPEN closed CLOSED"]);
  });
});
