/**
 * The helpers of the scenarios of the probe of C008. They are a WebSocket peer, an HTTP peer, and a wait for the
 * documented outcome of a client.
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

/** This function starts an HTTP peer on a free port, gives each request to `onRequest`, and gives the port. */
export async function startHttpPeer(onRequest: (request: IncomingMessage, response: ServerResponse) => void): Promise<number> {
  const server = createServer(onRequest);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return (server.address() as AddressInfo).port;
}
