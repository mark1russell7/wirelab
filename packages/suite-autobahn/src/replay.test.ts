// The trace of the ws client. The replay gate (replay-gate.test-setup.ts) replays the trace of each client of each test file.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WS_CLIENT } from "@mark1russell7/machines";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Ws, { WebSocketServer } from "ws";
import { readyStateView, replayGateArmed, traceWs } from "./trace.ts";

let server: WebSocketServer;
let url: string;
let refusing: Server;
let refusingUrl: string;

beforeAll(async () => {
  server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  url = `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  // The path /close sends one message, then a close frame. The other paths keep the connection open and answer a close frame.
  server.on("connection", (socket, request) => {
    if (request.url !== "/close") return;
    socket.send("one");
    socket.close(1000);
  });
  refusing = createServer((_request, response) => response.writeHead(400).end());
  await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve));
  refusingUrl = `ws://127.0.0.1:${String((refusing.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  for (const socket of server.clients) socket.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => refusing.close(() => resolve()));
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
