/**
 * The helpers of the scenarios of the probes of C008, C004, C036, C042 and C043. They are a WebSocket peer and an HTTP
 * peer. They also count the connections of the peers, and wait for the documented outcome of a client. Each peer listens
 * on the route of `src/peer-route.ts`. Thus at the rung `container`, the client connects to the fault proxy, and the
 * proxy connects to the peer.
 */
import type { RemotePeer } from "@mark1russell7/rigor-testkit/http-peer";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { peerAddressOf, peerListen, type PeerAddress } from "../peer-route.ts";
import type { EscapeOutcome } from "./target.ts";

/** The count of the connections that the peers of the wire cases accepted. */
let accepted = 0;

/** This function adds `count` to the count of the connections that the peers of the wire cases accepted. */
export function countPeerConnections(count = 1): void {
  accepted += count;
}

/**
 * This function gives the count of the connections that the peers of the wire cases accepted since the start of the
 * process. A test at the rung `container` compares it with the connections of the proxy.
 */
export function peerConnections(): number {
  return accepted;
}

/** This function closes the scripted peer `peer`, and counts the connections of its requests. */
export async function closeScriptedPeer(peer: RemotePeer): Promise<void> {
  const { requests } = await peer.close();
  countPeerConnections(new Set(requests.map((one) => one.connection)).size);
}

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

/** This function starts a WebSocket peer on the route, gives each connection to `onConnection`, and gives the address of the peer. */
export async function startWsPeer(onConnection: (socket: WebSocket, request: IncomingMessage) => void): Promise<PeerAddress> {
  const server = new WebSocketServer(peerListen());
  server.on("connection", onConnection);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return peerAddressOf(server);
}

/** A peer that a scenario of C004 closes. After `close` resolves, the peer has no socket and no listener. */
export interface ClosablePeer extends PeerAddress {
  close(): Promise<void>;
}

/** This function starts a WebSocket peer on the route. Its `close` ends each connection at once and then the listener. */
export async function openWsPeer(onConnection: (socket: WebSocket, request: IncomingMessage) => void, verify = true): Promise<ClosablePeer> {
  const server = new WebSocketServer({ ...peerListen(), verifyClient: () => verify });
  server.on("connection", onConnection);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return {
    ...peerAddressOf(server),
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => resolve());
      }),
  };
}

/** This function starts an HTTP peer on the route, gives each request to `onRequest`, and gives the address of the peer. */
export async function startHttpPeer(onRequest: (request: IncomingMessage, response: ServerResponse) => void): Promise<PeerAddress> {
  const server = createServer(onRequest);
  const { host, port } = peerListen();
  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  return peerAddressOf(server);
}
