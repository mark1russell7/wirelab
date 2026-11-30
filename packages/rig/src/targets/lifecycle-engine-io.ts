/**
 * The lifecycle target of `engine.io-client`. A scripted peer speaks Engine.IO 4 on the HTTP long-poll transport and on
 * WebSocket, with the upgrade from the long-poll transport to WebSocket. F0034, F0035 and F0036 are the known instances.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Socket } from "engine.io-client";
import { WebSocketServer, type WebSocket } from "ws";
import type { LifecycleCell, LifecycleObservation, LifecycleState, LifecycleTarget } from "./target.ts";

/** The separator of the packets of one polling payload. */
const SEPARATOR = "\x1e";

/** The options of the peer. */
interface PeerOptions {
  /** The milliseconds from the handshake request to its reply. The peer makes the session when the request comes. */
  readonly handshakeDelay: number;
  /** The upgrades that the OPEN packet offers. */
  readonly upgrades: readonly string[];
}

/** One session of the peer: its held poll, its packets that wait for a poll, and its WebSocket after an upgrade. */
interface Session {
  live: boolean;
  poll: ServerResponse | undefined;
  queue: string[];
  socket: WebSocket | undefined;
}

/** The peer of the target: its URL, the number of its live sessions, and a close packet to each live session. */
interface EnginePeer {
  readonly url: string;
  sessions(): number;
  closeSessions(): void;
}

/**
 * This function starts the peer, gives it to `use`, and stops it. A session ends at a close packet of the client, at
 * a close packet of the peer, and at the close of its WebSocket. The end of a request does not end a session.
 */
async function withEnginePeer<T>(options: PeerOptions, use: (peer: EnginePeer) => Promise<T>): Promise<T> {
  const sessions = new Map<string, Session>();
  let next = 0;
  const open = (sid: string): string =>
    `0${JSON.stringify({ sid, upgrades: options.upgrades, pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;
  const send = (session: Session, packet: string): void => {
    if (session.socket !== undefined) return session.socket.send(packet);
    if (session.poll === undefined) return void session.queue.push(packet);
    session.poll.end(packet);
    session.poll = undefined;
  };
  const onPacket = (session: Session, packet: string): void => {
    if (packet === "1") session.live = false;
    else if (packet === "2") send(session, "3");
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const query = new URL(request.url ?? "/", "http://127.0.0.1").searchParams;
    const sid = query.get("sid");
    if (sid === null) {
      next += 1;
      const id = `rig-${String(next)}`;
      sessions.set(id, { live: true, poll: undefined, queue: [], socket: undefined });
      setTimeout(() => {
        if (!response.destroyed) response.end(open(id));
      }, options.handshakeDelay);
      return;
    }
    const session = sessions.get(sid);
    if (session === undefined) return void response.writeHead(400).end();
    if (request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += String(chunk)));
      request.on("end", () => {
        for (const packet of body.split(SEPARATOR)) onPacket(session, packet);
        response.end("ok");
      });
      return;
    }
    if (session.queue.length > 0) {
      response.end(session.queue.join(SEPARATOR));
      session.queue = [];
      return;
    }
    session.poll = response;
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request: IncomingMessage, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      const sid = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("sid");
      let session = sid === null ? undefined : sessions.get(sid);
      if (session === undefined) {
        // A WebSocket with no session id is a handshake on the WebSocket transport.
        next += 1;
        const id = `rig-${String(next)}`;
        session = { live: true, poll: undefined, queue: [], socket: ws };
        sessions.set(id, session);
        ws.send(open(id));
      }
      const own = session;
      ws.on("message", (data) => {
        const text = String(data);
        if (text === "2probe") {
          ws.send("3probe");
          // The held poll ends with a noop, so the client can pause the polling transport.
          if (own.poll !== undefined) send(own, "6");
          return;
        }
        if (text === "5") own.socket = ws;
        else onPacket(own, text);
      });
      ws.on("close", () => {
        if (own.socket === ws) own.live = false;
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  try {
    return await use({
      url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      sessions: () => [...sessions.values()].filter((one) => one.live).length,
      closeSessions: () => {
        for (const session of sessions.values()) {
          if (!session.live) continue;
          session.live = false;
          send(session, "1");
        }
      },
    });
  } finally {
    for (const session of sessions.values()) session.poll?.destroy();
    for (const ws of wss.clients) ws.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** The state of a socket: open, connecting while it opens, and closed after that. */
const stateOf = (socket: Socket): LifecycleState => (socket.readyState === "open" ? "open" : socket.readyState === "opening" ? "connecting" : "closed");

/** This function waits for the event `name` of `socket`, or for `ms` milliseconds. */
const once = (socket: Socket, name: "open" | "upgrade", ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, ms);
    socket.once(name, () => {
      clearTimeout(limit);
      resolve();
    });
  });

/** The cells of the target. The detail of each cell selects its setup in `run`. */
const CELLS: readonly LifecycleCell[] = [
  { call: "close", phase: "open", control: true, detail: "close() of an open socket on polling" },
  { call: "close", phase: "handshake", detail: "close() while the handshake request of polling waits for its reply" },
  { call: "close", phase: "open", control: true, detail: "close() in the open listener of a socket that can upgrade" },
  { call: "close", phase: "open", detail: "close() in the upgrade listener of a socket that upgrades to WebSocket" },
  { call: "peer close packet", phase: "open", control: true, detail: "a close packet of the peer on polling" },
  { call: "peer close packet", phase: "open", detail: "a close packet of the peer on WebSocket" },
];

/** This function gives the peer options and the client options of `cell`. */
function setupOf(cell: LifecycleCell): { peer: PeerOptions; transports: string[] } {
  if (cell.detail.includes("can upgrade") || cell.detail.includes("upgrades")) return { peer: { handshakeDelay: 0, upgrades: ["websocket"] }, transports: ["polling", "websocket"] };
  if (cell.detail.includes("handshake")) return { peer: { handshakeDelay: 300, upgrades: [] }, transports: ["polling"] };
  if (cell.detail.endsWith("on WebSocket")) return { peer: { handshakeDelay: 0, upgrades: [] }, transports: ["websocket"] };
  return { peer: { handshakeDelay: 0, upgrades: [] }, transports: ["polling"] };
}

/** The lifecycle target of `engine.io-client`. */
export const engineIoLifecycleTarget: LifecycleTarget = {
  id: "engine.io-client/socket",
  package: "engine.io-client",
  version: "6.6.8",
  cells: CELLS,
  run: (cell): Promise<LifecycleObservation> => {
    const setup = setupOf(cell);
    return withEnginePeer(setup.peer, async (peer) => {
      const socket = new Socket(peer.url, { transports: setup.transports, upgrade: setup.peer.upgrades.length > 0 });
      try {
        if (cell.call === "peer close packet") {
          await once(socket, "open", 2_000);
          peer.closeSessions();
        } else if (cell.phase === "handshake") {
          await delay(50);
          socket.close();
        } else if (cell.detail.includes("open listener")) {
          socket.once("open", () => socket.close());
        } else if (cell.detail.includes("upgrade listener")) {
          socket.once("upgrade", () => socket.close());
          await once(socket, "upgrade", 2_000);
        } else {
          await once(socket, "open", 2_000);
          socket.close();
        }
        await delay(700);
        return { state: stateOf(socket), peerSessions: peer.sessions() };
      } finally {
        socket.removeAllListeners();
        if (socket.readyState !== "closed") socket.close();
      }
    });
  },
};
