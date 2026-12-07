/**
 * The lifecycle target of `engine.io-client`. A scripted peer speaks Engine.IO 4 on the HTTP long-poll transport and on
 * WebSocket, with the upgrade from the long-poll transport to WebSocket. F0034, F0035, F0036 and F0238 are the known instances.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { Socket } from "engine.io-client";
import { WebSocketServer, type WebSocket } from "ws";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { heldPeer, openOrClean, untilOpen } from "./held-peer.ts";
import type { LifecycleCell, LifecycleObservation, LifecycleState, LifecycleTarget } from "./target.ts";
import { waitAtMost } from "./until.ts";

/** The separator of the packets of one polling payload. */
const SEPARATOR = "\x1e";

/** The options of the peer. */
export interface PeerOptions {
  /** The milliseconds from the handshake request to its reply. The peer makes the session when the request comes. */
  readonly handshakeDelay: number;
  /** The upgrades that the OPEN packet offers. */
  readonly upgrades: readonly string[];
  /**
   * The failure of the probe WebSocket: a reset or a close frame. With `afterPong` false, the probe fails when its ping
   * comes. With `afterPong` true, the peer sends the pong, and the probe fails at `failProbe` of the peer.
   */
  readonly probe?: { readonly failure: "reset" | "close frame"; readonly afterPong: boolean } | undefined;
  /**
   * The milliseconds from the noop of a successful probe to its pong. With no value, the pong comes first. A delay of the
   * probe WebSocket in the fault proxy puts the noop first too (W26-R57).
   */
  readonly pongDelay?: number | undefined;
}

/** One session of the peer: its held poll, its packets that wait for a poll, and its WebSocket after an upgrade. */
interface Session {
  live: boolean;
  poll: ServerResponse | undefined;
  queue: string[];
  socket: WebSocket | undefined;
  /** The peer sent the pong of a successful probe, and the upgrade packet did not come yet. */
  upgrading: boolean;
  /** The peer starts this function once, when it next holds a poll of the session. */
  held: (() => void) | undefined;
  /** The data of each message packet that the peer got from the client. */
  got: string[];
  /** The number of the poll requests that the peer got for the session. */
  polls: number;
  /** A poll came while the peer held a poll of the session. The peer refuses each later request of the session. */
  overlap: boolean;
}

/** The peer of the target: its URL, the number of its live sessions, and a close packet to each live session. */
export interface EnginePeer {
  readonly url: string;
  sessions(): number;
  closeSessions(): void;
  /** The data of each message packet that the peer got, in each session. */
  got(): readonly string[];
  /** The number of the poll requests that the peer got, in each session. The handshake request is not a poll. */
  polls(): number;
  /** The number of the polls that the peer holds. A poll whose request ended is not a held poll. */
  heldPolls(): number;
  /** The number of the sessions that the peer ended because two polls came at the same time. */
  overlaps(): number;
  /** This function fails the probe WebSocket that got its pong. It throws an error when no probe got its pong. */
  failProbe(): void;
  /** This function ends each held poll with a noop packet. */
  endPolls(): void;
}

/**
 * This function starts the peer, gives it to `use`, and stops it. A session ends at a close packet of the client, at
 * a close packet of the peer, and at the close of its WebSocket. The end of a request does not end a session.
 *
 * The id of each session is random, as the ids of a server of engine.io are. The peer refuses each request and each
 * WebSocket with an id that it did not give.
 *
 * A client of an earlier peer can send its close packet after that peer stops. On the first route of the rung
 * `container`, each peer listened on the same port. There, that request came to the next peer. With the same id in each
 * peer, that close packet ended the session of the next client. The route of `src/peer-route.ts` gives each peer a
 * pair of ports of its own, and the peer keeps this guard.
 *
 * A session has one poll at a time. A poll that comes while the peer holds a poll of its session is an overlap. The peer
 * does as a server of engine.io does (`onPollRequest` of its polling transport). It ends the session, it ends the held
 * poll with a close packet, and it refuses the new poll with the status 400. It also refuses each later request of
 * that session.
 */
export async function withEnginePeer<T>(options: PeerOptions, use: (peer: EnginePeer) => Promise<T>): Promise<T> {
  const sessions = new Map<string, Session>();
  /** This function gives a new session. */
  const newSession = (socket?: WebSocket): Session => ({ live: true, poll: undefined, queue: [], socket, upgrading: false, held: undefined, got: [], polls: 0, overlap: false });
  /** The failure of the probe WebSocket that got its pong, until `failProbe` starts it. */
  let failProbe: (() => void) | undefined;
  const open = (sid: string): string =>
    `0${JSON.stringify({ sid, upgrades: options.upgrades, pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;
  /** This function is true when the peer holds a poll of `session`. The client can end the request of a poll. */
  const holdsPoll = (session: Session): boolean => session.poll !== undefined && !session.poll.destroyed;
  const send = (session: Session, packet: string): void => {
    if (session.socket !== undefined) return session.socket.send(packet);
    if (session.poll === undefined) return void session.queue.push(packet);
    session.poll.end(packet);
    session.poll = undefined;
  };
  const onPacket = (session: Session, packet: string): void => {
    if (packet === "1") session.live = false;
    else if (packet === "2") send(session, "3");
    else if (packet.startsWith("4")) session.got.push(packet.slice(1));
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const query = new URL(request.url ?? "/", "http://127.0.0.1").searchParams;
    const sid = query.get("sid");
    if (sid === null) {
      const id = randomUUID();
      sessions.set(id, newSession());
      setTimeout(() => {
        if (!response.destroyed) response.end(open(id));
      }, options.handshakeDelay);
      return;
    }
    const session = sessions.get(sid);
    // A server of engine.io has no session after an overlap. Thus each later request has an id that it does not know.
    if (session === undefined || session.overlap) return void response.writeHead(400).end();
    if (request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += String(chunk)));
      request.on("end", () => {
        for (const packet of body.split(SEPARATOR)) onPacket(session, packet);
        response.end("ok");
      });
      return;
    }
    session.polls += 1;
    if (holdsPoll(session)) {
      session.overlap = true;
      session.live = false;
      session.poll?.end("1");
      session.poll = undefined;
      return void response.writeHead(400).end();
    }
    if (session.queue.length > 0) {
      response.end(session.queue.join(SEPARATOR));
      session.queue = [];
      return;
    }
    // During an upgrade, the peer ends each poll with a noop at once. Thus the client can pause the polling transport.
    if (session.upgrading) return void response.end("6");
    session.poll = response;
    const held = session.held;
    session.held = undefined;
    held?.();
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request: IncomingMessage, socket, head) => {
    const sid = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("sid");
    const known = sid === null ? undefined : sessions.get(sid);
    if (sid !== null && (known === undefined || known.overlap)) {
      // A WebSocket with an id that this peer did not give gets the status 400, as a poll with such an id does. The
      // socket has no listener of the server after the event `upgrade`. Thus a reset of the client needs a listener here.
      socket.on("error", () => undefined);
      socket.once("finish", () => socket.destroy());
      return void socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      let session = known;
      if (session === undefined) {
        // A WebSocket with no session id is a handshake on the WebSocket transport.
        const id = randomUUID();
        session = newSession(ws);
        sessions.set(id, session);
        ws.send(open(id));
      }
      const own = session;
      ws.on("message", (data) => {
        const text = String(data);
        if (text === "2probe" && options.probe !== undefined) {
          const { failure, afterPong } = options.probe;
          const fail = (): void => (failure === "reset" ? ws.terminate() : ws.close(1000));
          if (!afterPong) return fail();
          // The pong waits for a held poll: with no held poll, the pause of the client ends at once, and the client
          // upgrades before the failure (W26-R57). The peer has no timer after the pong. The caller starts the failure
          // with `failProbe` and ends the held poll with `endPolls`. Thus the caller sets the order of the two events.
          const pong = (): void => {
            failProbe = fail;
            ws.send("3probe");
          };
          if (own.poll !== undefined) pong();
          else own.held = pong;
          return;
        }
        if (text === "2probe") {
          // The held poll ends with a noop, so the client can pause the polling transport. The noop can come before the
          // pong. Then the client polls again, and the peer ends that poll with a noop too (W26-R57). A server of
          // engine.io sends a noop each 100 ms until the upgrade.
          own.upgrading = true;
          const pong = (): void => ws.send("3probe");
          if (options.pongDelay === undefined) pong();
          if (own.poll !== undefined) send(own, "6");
          if (options.pongDelay !== undefined) setTimeout(pong, options.pongDelay);
          return;
        }
        if (text === "5") {
          // As a server does at the upgrade, the peer sends the packets that wait for a poll on the new transport.
          own.upgrading = false;
          own.socket = ws;
          for (const packet of own.queue) ws.send(packet);
          own.queue = [];
        } else onPacket(own, text);
      });
      ws.on("close", () => {
        if (own.socket === ws) own.live = false;
      });
    });
  });
  const listen = peerListen();
  await new Promise<void>((resolve) => server.listen(listen.port, listen.host, () => resolve()));
  try {
    return await use({
      url: `http://${peerAddressOf(server).authority}`,
      sessions: () => [...sessions.values()].filter((one) => one.live).length,
      got: () => [...sessions.values()].flatMap((one) => one.got),
      polls: () => [...sessions.values()].reduce((sum, one) => sum + one.polls, 0),
      heldPolls: () => [...sessions.values()].filter(holdsPoll).length,
      overlaps: () => [...sessions.values()].filter((one) => one.overlap).length,
      closeSessions: () => {
        for (const session of sessions.values()) {
          if (!session.live) continue;
          session.live = false;
          send(session, "1");
        }
      },
      failProbe: () => {
        const fail = failProbe;
        if (fail === undefined) throw new Error("No probe WebSocket of the peer got its pong.");
        failProbe = undefined;
        fail();
      },
      endPolls: () => {
        for (const session of sessions.values()) {
          session.poll?.end("6");
          session.poll = undefined;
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

/** The message that a cell sends after a failed probe. */
const SENT = "after the probe";

/** The milliseconds that a cell waits for the message at the peer. */
const SEND_LIMIT = 2_000;

/** The milliseconds that a cell waits for the polls of the client at the peer, and for the close of the client. */
const POLL_LIMIT = 2_000;

/** The state of a socket: open, connecting while it opens, and closed after that. */
const stateOf = (socket: Socket): LifecycleState => (socket.readyState === "open" ? "open" : socket.readyState === "opening" ? "connecting" : "closed");

/** This function waits for the event `name` of `socket`, or for `ms` milliseconds. It gives true when the event came. */
const once = (socket: Socket, name: "open" | "upgrade" | "upgrading" | "upgradeError", ms: number): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    const limit = setTimeout(() => resolve(false), ms);
    socket.once(name, () => {
      clearTimeout(limit);
      resolve(true);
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
  { call: "peer transport close", phase: "upgrade", control: true, detail: "a reset of the probe WebSocket before its pong, then a send" },
  { call: "peer transport close", phase: "upgrade", detail: "a reset of the probe WebSocket after its pong, while polling pauses, then a send" },
  { call: "peer transport close", phase: "upgrade", control: true, detail: "a close frame of the probe WebSocket before its pong, then a send" },
  { call: "peer transport close", phase: "upgrade", detail: "a close frame of the probe WebSocket after its pong, while polling pauses, then a send" },
];

/** This function gives the peer options and the client options of `cell`. */
function setupOf(cell: LifecycleCell): { peer: PeerOptions; transports: string[] } {
  if (cell.detail.includes("probe WebSocket")) {
    const probe = { failure: cell.detail.includes("reset") ? "reset" : "close frame", afterPong: cell.detail.includes("after its pong") } as const;
    return { peer: { handshakeDelay: 0, upgrades: ["websocket"], probe }, transports: ["polling", "websocket"] };
  }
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
        if (cell.call === "peer transport close") {
          // The model: the socket goes on with polling, so a send after the failed probe reaches the peer. Each step
          // comes after an event of the client. A socket with no such event did not get to the phase of the cell.
          const afterPong = setup.peer.probe?.afterPong === true;
          if (afterPong) {
            // The client pauses polling at the pong, and its poll stays held. Then the probe fails.
            if (!(await once(socket, "upgrading", 2_000))) throw new Error("The socket did not get the pong of its probe in 2 s.");
            const failed = once(socket, "upgradeError", 2_000);
            peer.failProbe();
            if (!(await failed)) throw new Error("The socket did not see the failure of its probe in 2 s.");
          } else if (!(await once(socket, "upgradeError", 2_000))) throw new Error("The socket did not see the failure of its probe in 2 s.");
          // From here, each event `poll` of the transport is one poll request of the client.
          let started = 0;
          socket.transport.on("poll", () => (started += 1));
          const before = peer.polls();
          socket.send(SENT);
          // The held poll ends only after the failure and the send. Thus the pause of polling ends after the two.
          if (afterPong) peer.endPolls();
          // This wait ends at its limit by design, when the send does not reach the peer.
          await waitAtMost(() => peer.got().includes(SENT), SEND_LIMIT);
          // A client can start two polls at the end of its pause, and the second poll can come after the send. Thus the
          // cell waits for each poll that the client started. The peer ends a session with two polls, and its client
          // closes.
          await waitAtMost(() => peer.polls() - before >= started, POLL_LIMIT);
          if (peer.overlaps() > 0) await waitAtMost(() => socket.readyState === "closed", POLL_LIMIT);
          return { state: stateOf(socket), peerSessions: peer.sessions(), delivered: peer.got().includes(SENT) };
        }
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
          // A socket with no upgrade did not get to the phase of the cell. Thus the result is not a verdict of the target.
          if (!(await once(socket, "upgrade", 2_000))) throw new Error("The socket did not upgrade to WebSocket in 2 s.");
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
  sequence: {
    calls: ["close", "peer close packet"],
    detail: "close() and close packets of the peer, on a socket that opens on polling and upgrades to WebSocket",
    open: async () => {
      const held = await heldPeer<EnginePeer>((use) => withEnginePeer({ handshakeDelay: 0, upgrades: ["websocket"] }, use));
      const socket = new Socket(held.peer.url, { transports: ["polling", "websocket"], upgrade: true });
      const dispose = async (): Promise<void> => {
        socket.removeAllListeners();
        if (socket.readyState !== "closed") socket.close();
        await held.release();
      };
      await openOrClean(() => untilOpen(() => socket.readyState === "open", 2_000, "The engine.io socket"), dispose);
      return {
        call: (call) => (call === "close" ? void socket.close() : held.peer.closeSessions()),
        observe: () => ({ state: stateOf(socket), peerSessions: held.peer.sessions() }),
        dispose,
      };
    },
  },
};
