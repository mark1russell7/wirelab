/**
 * The helpers of the scenarios of the probes of C008 and C004. They are a WebSocket peer, an HTTP peer, and a wait
 * for the documented outcome of a client.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { EscapeOutcome } from "./target.ts";

/**
 * This function gives the outcome of a client: the first text that `listen` gives to its argument in `ms`. When no text
 * comes in `ms`, the client did not settle.
 */
export function settleWithin(ms: number, listen: (settle: (outcome: string) => void) => void): Promise<EscapeOutcome> {
  return new Promise<EscapeOutcome>((resolve) => {
    const limit = setTimeout(() => resolve({ settled: false, outcome: `no outcome in ${String(ms)} ms` }), ms);
    listen((outcome) => {
      clearTimeout(limit);
      resolve({ settled: true, outcome });
    });
  });
}

/** This function starts a WebSocket peer on a free port, gives each connection to `onConnection`, and gives the port. */
export async function startWsPeer(onConnection: (socket: WebSocket, request: IncomingMessage) => void): Promise<number> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", onConnection);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return (server.address() as AddressInfo).port;
}

/** A peer that a scenario of C004 closes. After `close` resolves, the peer has no socket and no listener. */
export interface ClosablePeer {
  readonly port: number;
  close(): Promise<void>;
}

/** This function starts a WebSocket peer on a free port. Its `close` ends each connection at once and then the listener. */
export async function openWsPeer(onConnection: (socket: WebSocket, request: IncomingMessage) => void, verify = true): Promise<ClosablePeer> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, verifyClient: () => verify });
  server.on("connection", onConnection);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => resolve());
      }),
  };
}

/** This function starts an HTTP peer on a free port, gives each request to `onRequest`, and gives the port. */
export async function startHttpPeer(onRequest: (request: IncomingMessage, response: ServerResponse) => void): Promise<number> {
  const server = createServer(onRequest);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return (server.address() as AddressInfo).port;
}
