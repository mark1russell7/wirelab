/**
 * Peers on the route with a connection ledger. At the rung `process`, a peer listens on the loopback address. At the rung
 * `container`, the client connects to the fault proxy, and the proxy connects to the peer. The ledger of
 * `@mark1russell7/rigor-testkit/http` records each connection that the peer accepts. A record has the open and end times,
 * the side that ended the connection, and its bytes.
 *
 * `routeSockets` has the shape of `memorySockets` of `memory-socket.ts`. The peer function gets the peer side of a
 * connection, with the peer methods of a `MemorySocket`. Thus a target swaps the peer in memory for a peer on the route
 * with one argument.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { createConnectionLedger, type ConnectionLedger } from "@mark1russell7/rigor-testkit/http";
import { WebSocketServer, type WebSocket as PeerWebSocket } from "ws";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { countPeerConnections } from "./escape-peer.ts";

/** A peer on the route that listens. */
export interface RoutePeer {
  /** The URL of the peer for an HTTP client, for example `http://127.0.0.1:9200`, with no `/` at the end. */
  readonly url: string;
  /** The URL of the peer for a WebSocket client, with no `/` at the end. */
  readonly webSocketUrl: string;
  /** The ledger of the connections that the peer accepts. */
  readonly ledger: ConnectionLedger;
  /** The HTTP server of the peer. */
  readonly server: Server;
  /**
   * This method stops the peer, destroys each open connection and finishes the ledger. It adds the connections of the
   * ledger to `peerConnections` of `escape-peer.ts`.
   */
  close(): Promise<void>;
}

/** This function starts an HTTP peer on the route of `env`. `onRequest` answers each request. */
export async function startRoutePeer(onRequest: (request: IncomingMessage, response: ServerResponse) => void, env: Readonly<Record<string, string | undefined>> = process.env): Promise<RoutePeer> {
  const server = createServer(onRequest);
  const ledger = createConnectionLedger();
  ledger.attach(server);
  // An upgraded socket leaves the connections of the HTTP server, so the peer keeps each socket for its close.
  const open = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  const { host, port } = peerListen(env);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { authority } = peerAddressOf(server, env);
  return {
    url: `http://${authority}`,
    webSocketUrl: `ws://${authority}`,
    ledger,
    server,
    close: async () => {
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of open) socket.destroy();
      await stopped;
      // The server closes when it destroys its last socket, before the event `close` of that socket. The stream of the
      // ledger ends only after the end of each connection.
      ledger.finish();
      let opened = 0;
      for await (const event of ledger.events()) if (event.kind === "open") opened += 1;
      countPeerConnections(opened);
    },
  };
}

/** The peer side of one WebSocket connection on the route. It has the peer methods of a `MemorySocket`. */
export interface RouteSocket {
  /** The number of the connection in the ledger. */
  readonly connection: number;
  /** This method sends `data` to the client as one text frame, if the connection is open. */
  deliver(data: string): void;
  /** This method sends a close frame with `code` and `reason`. The default code is 1000. */
  close(code?: number, reason?: string): void;
  /** This method resets the connection with no close frame. The client gets the code 1006. */
  drop(): void;
}

/** The peer of a `RouteSockets`: it gets each text frame that a client sends. */
export type RouteSocketPeer = (socket: RouteSocket, data: string) => void;

/** A class of WebSocket clients that connect to one peer on the route, as `MemorySockets` does in memory. */
export interface RouteSockets {
  /** A `WebSocket` class. It keeps the path and the query of its URL, and connects to the peer. */
  readonly Socket: new (url: string, protocols?: string | string[]) => WebSocket;
  /** Each client socket of the class, in the order of its start. */
  readonly sockets: readonly WebSocket[];
  /** The peer side of each connection, in the order of the upgrades. */
  readonly peers: readonly RouteSocket[];
  /** The ledger of the connections of the peer. */
  readonly ledger: ConnectionLedger;
  /** This method closes each client, stops the peer and finishes the ledger. */
  close(): Promise<void>;
}

/** This function gives the peer side of the WebSocket connection `socket`. */
function routeSocketOf(socket: PeerWebSocket, connection: number): RouteSocket {
  return {
    connection,
    deliver(data) {
      if (socket.readyState === socket.OPEN) socket.send(data);
    },
    close(code = 1000, reason = "") {
      socket.close(code, reason);
    },
    drop() {
      socket.terminate();
    },
  };
}

/** This function starts a WebSocket peer on the route of `env`, and gives a class of clients that connect to it. */
export async function routeSockets(peer: RouteSocketPeer, env: Readonly<Record<string, string | undefined>> = process.env): Promise<RouteSockets> {
  const http = await startRoutePeer((_request, response) => {
    response.writeHead(426, { connection: "close" });
    response.end();
  }, env);
  const sockets: WebSocket[] = [];
  const peers: RouteSocket[] = [];
  const server = new WebSocketServer({ server: http.server });
  server.on("connection", (socket: PeerWebSocket, request: IncomingMessage) => {
    const side = routeSocketOf(socket, http.ledger.track(request.socket));
    peers.push(side);
    socket.on("error", () => undefined);
    socket.on("message", (data, binary) => {
      if (!binary) peer(side, String(data));
    });
  });
  const base = new URL(http.webSocketUrl);
  class RouteWebSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      const target = new URL(url);
      target.protocol = base.protocol;
      target.host = base.host;
      super(target.href, protocols);
      sockets.push(this);
    }
  }
  return {
    Socket: RouteWebSocket,
    sockets,
    peers,
    ledger: http.ledger,
    close: async () => {
      for (const socket of sockets) socket.close();
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await http.close();
    },
  };
}
