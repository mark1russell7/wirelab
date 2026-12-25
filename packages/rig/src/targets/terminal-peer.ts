/**
 * The peer, the scripts and the records of the targets of C014. A peer of `ws` listens on the route of
 * `src/peer-route.ts`. A script tells the steps of the client and of the peer. A record gives each `open`, `error` and
 * `close` event as one line of text. The worker of `partysocket` also loads this module. Thus the module imports only
 * `ws`, the route and the waits of the rig. The targets of C015 also use the peer, and read its messages and the end of
 * each connection.
 */
import { setImmediate as turn } from "node:timers/promises";
import type ReconnectingWebSocket from "partysocket/ws";
import { WebSocketServer } from "ws";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { tick, until } from "./until.ts";

/** The limit in ms of each wait for an event of a script. */
const WAIT_MS = 4_000;

/**
 * The scripts of the native `WebSocket`. Each one is a peer script of a case, and the native events of the script are
 * the reference of the case.
 */
export type Script = "close-bye" | "close-empty" | "close-bare" | "peer-close" | "peer-drop" | "close-connecting" | "close-closing";

/**
 * The events of the native `WebSocket` of Node.js for each script. The test of the probe starts each script on the
 * native `WebSocket` and compares its events with this table. The steps are the steps of the WHATWG WebSockets Standard.
 */
export const NATIVE_EVENTS: Readonly<Record<Script, readonly string[]>> = {
  // close(code, reason) starts the closing handshake. The close event has the code and the reason of the close frame.
  "close-bye": ["open", 'close 1000 "bye" clean=true'],
  // A close frame with no reason gives the reason "" to the close event.
  "close-empty": ["open", 'close 1000 "" clean=true'],
  // close() with no code sends a close frame with no body. The reply has no code, so the close event has the code 1005.
  "close-bare": ["open", 'close 1005 "" clean=true'],
  // The close frame of the peer gives its code and its reason to the close event.
  "peer-close": ["open", 'close 4000 "bye" clean=true'],
  // A connection that ends with no close frame is not clean: an error event, then close 1006 (RFC 6455, section 7.1.5).
  "peer-drop": ["open", "error", 'close 1006 "" clean=false'],
  // close() before the connection opens fails the connection: an error event, then close 1006 with wasClean false.
  "close-connecting": ["error", 'close 1006 "" clean=false'],
  // close() with no code sets readyState to CLOSING at once. A close frame with no code gives the code 1005.
  "close-closing": ["open", "closing", 'close 1005 "" clean=true'],
};

/** The fields of an event that a record reads. */
interface EventFields {
  readonly code?: unknown;
  readonly reason?: unknown;
  readonly wasClean?: unknown;
}

/** The part of a socket that a record uses: the listeners of the WebSocket API. */
interface Listened {
  addEventListener(type: string, listener: (event: EventFields) => void): void;
}

/** The part of a socket that a script uses. */
interface Scripted {
  readonly readyState: number;
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

/** This function gives the text of one field of an event: a string in quotes, a number, or the type of another value. */
function fieldText(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  return value !== null && typeof value === "object" ? "an object" : String(value);
}

/** This function gives the line of a close event: its code, its reason and its `wasClean`. */
export const closeText = (event: EventFields): string => `close ${fieldText(event.code)} ${fieldText(event.reason)} clean=${String(event.wasClean)}`;

/** This function tells if `line` is the line of a close event. */
export const isClose = (line: string): boolean => line.startsWith("close ");

/** This function adds a listener for each terminal event of `socket`. Each listener adds the line of its event to `events`. */
export function record(socket: unknown, events: string[]): void {
  const listened = socket as Listened;
  listened.addEventListener("open", () => events.push("open"));
  listened.addEventListener("error", () => events.push("error"));
  listened.addEventListener("close", (event) => events.push(closeText(event)));
}

/** The step of a peer when it gets the first message of the client. */
export type PeerStep = "none" | "close" | "drop";

/** One end of a connection at the peer: the code and the number of UTF-8 bytes of the reason. */
export interface PeerClose {
  readonly code: number;
  readonly reasonBytes: number;
}

/** A peer of `ws` on the route. */
export interface Peer {
  readonly url: string;
  /** This function gives the number of connections of the peer. */
  connections(): number;
  /** This function tells if each connection of the peer ended. */
  ended(): boolean;
  /** This function gives the number of messages that the peer got. */
  messages(): number;
  /** This function gives each end of a connection at the peer. The code 1006 tells that no close frame came. */
  closes(): readonly PeerClose[];
}

/**
 * This function starts a peer and gives it to `use`. In the step `close`, the peer closes with 4000 "bye" when it gets a
 * message. In the step `drop`, it ends the TCP connection with no close frame. Thus the client is open before the step.
 * At the rung `container`, the URL of the peer is a port of the fault proxy.
 */
export async function withPeer<T>(step: PeerStep, use: (peer: Peer) => Promise<T>): Promise<T> {
  const server = new WebSocketServer(peerListen());
  let connections = 0;
  let messages = 0;
  const closes: PeerClose[] = [];
  server.on("connection", (socket) => {
    connections += 1;
    socket.on("close", (code: number, reason: Buffer) => closes.push({ code, reasonBytes: reason.byteLength }));
    socket.on("message", () => {
      messages += 1;
      if (step === "close") socket.close(4000, "bye");
      if (step === "drop") socket.terminate();
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    return await use({
      url: `ws://${peerAddressOf(server).authority}/`,
      connections: () => connections,
      ended: () => connections > 0 && closes.length === connections,
      messages: () => messages,
      closes: () => closes,
    });
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** This function gives the step of the peer in `script`. */
const peerStepOf = (script: Script): PeerStep => (script === "peer-close" ? "close" : script === "peer-drop" ? "drop" : "none");

/** This function makes the step of the client in `script` after the open event. */
function openStep(script: Script, socket: Scripted, events: string[]): void {
  if (script === "close-bye") socket.close(1000, "bye");
  else if (script === "close-empty") socket.close(1000);
  else if (script === "close-bare") socket.close();
  else if (script === "close-closing") {
    socket.close();
    if (socket.readyState === 2) events.push("closing");
  } else socket.send("ping");
}

/**
 * This function starts `script` on the native `WebSocket` of Node.js and gives its events. The close event is the last
 * event of a WHATWG `WebSocket`, so the function reads the events at the close event.
 */
export function nativeEvents(script: Script): Promise<readonly string[]> {
  return withPeer(peerStepOf(script), async (peer) => {
    const events: string[] = [];
    const socket = new WebSocket(peer.url);
    record(socket, events);
    try {
      if (script === "close-connecting") socket.close();
      else socket.addEventListener("open", () => openStep(script, socket, events));
      await until("the close event of the native WebSocket", () => events.some(isClose), WAIT_MS);
      return [...events];
    } finally {
      socket.close();
    }
  });
}

/** The `partysocket` scripts that call close() while the client has no inner socket for its next connection. */
type EarlyScript = "close-first-tick" | "close-url-pending";

/**
 * The scripts of a `partysocket` case. The script `close-first-tick` calls close() after the constructor, and the
 * script `close-url-pending` calls close() while the URL provider is pending. The script `close-in-wait` calls close()
 * after the first connection dropped, in the wait before the next connection. The script `close-connecting` calls
 * close() while the inner socket connects. These four scripts compare with `close-connecting` of the native `WebSocket`.
 */
export type PartyScript = Exclude<Script, "close-bare" | "close-closing"> | EarlyScript | "close-in-wait";

/** This function gives the native script of a `partysocket` script. */
export const nativeScriptOf = (script: PartyScript): Script =>
  script === "close-first-tick" || script === "close-url-pending" || script === "close-in-wait" ? "close-connecting" : script;

/** The class `ReconnectingWebSocket` of `partysocket/ws`. A worker gives the class that it loaded with its own globals. */
export type PartyClass = typeof ReconnectingWebSocket;

/** The runtimes of the worker of `partysocket`: `src/workers/terminal-events-partysocket.ts`. */
export type WorkerRuntime = "browser" | "react-native";

/** The input of the worker of `partysocket`. */
export interface TerminalWorkerInput {
  readonly runtime: WorkerRuntime;
  readonly script: PartyScript;
}

/** A message from the worker of `partysocket`. */
export type TerminalWorkerMessage = { readonly kind: "events"; readonly events: readonly string[] } | { readonly kind: "failed"; readonly message: string };

/**
 * This function calls close() before `partysocket` makes its inner socket, and gives the events. The URL provider tells
 * when the client asks for the URL. After the URL, the connect chain of the client has only promise steps. Thus they
 * all end before the next timer, and the close() cleared each timer of the client. So no event comes after that timer.
 */
async function closeBeforeSocket(Client: PartyClass, script: EarlyScript, peer: Peer): Promise<readonly string[]> {
  const events: string[] = [];
  let asked = false;
  let give: (url: string) => void = () => undefined;
  const pending = new Promise<string>((resolve) => (give = resolve));
  const provider =
    script === "close-first-tick"
      ? (): string => {
          asked = true;
          return peer.url;
        }
      : (): Promise<string> => {
          asked = true;
          return pending;
        };
  const socket = new Client(provider, [], { maxRetries: 0 });
  record(socket, events);
  if (script === "close-first-tick") socket.close();
  await until("the URL request of the client", () => asked, WAIT_MS);
  if (script === "close-url-pending") {
    socket.close();
    give(peer.url);
  }
  await tick(0);
  if (peer.connections() !== 0) throw new Error("The client connected to the peer after its close().");
  return events.length === 0 ? ["none"] : [...events];
}

/** The wait of `partysocket` before its next connection, in milliseconds. The case ends before this wait ends. */
const RETRY_WAIT_MS = 1_000;

/**
 * This function calls close() in the wait before the second connection, and gives the events after that close(). The peer
 * drops the first connection, so the client gives a close event and starts its wait. The client then has no socket for
 * its next connection. The close() dispatches its event in the same call, or not at all, so one tick is sufficient.
 */
function closeInWait(Client: PartyClass): Promise<readonly string[]> {
  return withPeer("drop", async (peer) => {
    const events: string[] = [];
    const socket = new Client(peer.url, [], { minReconnectionDelay: RETRY_WAIT_MS, maxReconnectionDelay: RETRY_WAIT_MS });
    record(socket, events);
    socket.addEventListener("open", () => socket.send("ping"));
    try {
      await until("the events of the dropped connection", () => events.some(isClose) && events.includes("error"), WAIT_MS);
      const before = events.length;
      socket.close();
      await tick(0);
      if (peer.connections() !== 1) throw new Error(`The peer got ${String(peer.connections())} connections before the close(), not 1.`);
      return events.length === before ? ["none"] : events.slice(before);
    } finally {
      socket.close();
    }
  });
}

/**
 * This function calls close() while the inner socket connects, and gives the events. The client puts its URL into the
 * property `url` when the inner socket exists. The events come in the call of close(), or at the end of the inner socket.
 */
async function closeWhileConnecting(Client: PartyClass, peer: Peer): Promise<readonly string[]> {
  const events: string[] = [];
  const socket = new Client(peer.url, [], { maxRetries: 0 });
  record(socket, events);
  // The handshake needs more than one turn of the event loop. Thus a look at each turn sees the new socket before it opens.
  // A look at each timer is too slow: on a fast loopback, the socket can open before the next timer.
  const end = Date.now() + WAIT_MS;
  while (socket.url === "" && Date.now() < end) await turn();
  if (socket.readyState !== 0 || socket.url === "") throw new Error(`The inner socket does not connect. The readyState is ${String(socket.readyState)}.`);
  socket.close();
  await until("the close event of the client", () => events.some(isClose), WAIT_MS);
  return [...events];
}

/**
 * This function starts `script` on a `ReconnectingWebSocket` of `Client` with `maxRetries` 0, and gives the events of
 * its listeners. The function reads the events after the close event and after the end of the connection at the peer.
 * With `maxRetries` 0, the client then makes no new connection.
 */
export function partysocketEvents(Client: PartyClass, script: PartyScript): Promise<readonly string[]> {
  if (script === "close-in-wait") return closeInWait(Client);
  return withPeer(peerStepOf(nativeScriptOf(script)), async (peer) => {
    if (script === "close-first-tick" || script === "close-url-pending") return closeBeforeSocket(Client, script, peer);
    if (script === "close-connecting") return closeWhileConnecting(Client, peer);
    const events: string[] = [];
    const socket = new Client(peer.url, [], { maxRetries: 0 });
    record(socket, events);
    socket.addEventListener("open", () => openStep(script, socket, events));
    try {
      await until("the close event of the client", () => events.some(isClose), WAIT_MS);
      await until("the end of the connection at the peer", () => peer.ended(), WAIT_MS);
      return [...events];
    } finally {
      socket.close();
    }
  });
}

/**
 * This function starts a peer with no step and gives its URL to `use`. The `rxjs` cases use it with the native
 * `WebSocket` as the socket of the subject.
 */
export const withQuietPeer = <T>(use: (url: string) => Promise<T>): Promise<T> => withPeer("none", (peer) => use(peer.url));
