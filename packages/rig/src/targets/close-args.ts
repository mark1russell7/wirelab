/**
 * The targets of C015: a close code or a reason outside the limits of RFC 6455. Each case opens a client on a peer on
 * the route of `src/peer-route.ts`. Then it makes one close with the code and the reason of the case, and gives the
 * lines of the result. A target of a WebSocket API compares its lines with the lines of the native `WebSocket` of
 * Node.js (`NATIVE_CLOSE`). In a target where the library closes the socket for the app, the reference is the oracle
 * of the class (`CLOSE_ORACLE`).
 */
import { openFrame, sockServerOptions, startClient, type ClientOptions, type Session, type SessionScript } from "@wirelab/suite-sockjs";
import ReconnectingWebSocket from "partysocket/ws";
import { config } from "rxjs";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import { startPeer } from "../peer-route.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { withPeer, type PeerClose } from "./terminal-peer.ts";
import { tick, until } from "./until.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The limit in ms of each wait for an event of a case. */
const WAIT_MS = 4_000;

/** The close arguments of the cases. The name of a call is its code, and its reason when it has one. */
export type CloseCall =
  | "1000 with 123 ASCII bytes"
  | "4000 with 41 three-byte chars"
  | "0"
  | "NaN"
  | "999"
  | "1005"
  | "2999"
  | "5000"
  | "1000 with 124 ASCII bytes";

/** The arguments of a close call, and the dimension of C015 that the call examines, with its value. */
interface CloseArgs {
  readonly code: number;
  readonly reason?: string;
  readonly dimension: "code" | "reason";
  readonly value: string;
}

/** The arguments of each close call. The character U+20AC has 3 bytes in UTF-8, so 41 of them have 123 bytes. */
const CALLS: Readonly<Record<CloseCall, CloseArgs>> = {
  "1000 with 123 ASCII bytes": { code: 1000, reason: "a".repeat(123), dimension: "reason", value: "123 ASCII bytes" },
  "4000 with 41 three-byte chars": { code: 4000, reason: "€".repeat(41), dimension: "reason", value: "41 three-byte chars" },
  "0": { code: 0, dimension: "code", value: "0" },
  NaN: { code: Number.NaN, dimension: "code", value: "NaN" },
  "999": { code: 999, dimension: "code", value: "999" },
  "1005": { code: 1005, dimension: "code", value: "1005" },
  "2999": { code: 2999, dimension: "code", value: "2999" },
  "5000": { code: 5000, dimension: "code", value: "5000" },
  "1000 with 124 ASCII bytes": { code: 1000, reason: "a".repeat(124), dimension: "reason", value: "124 ASCII bytes" },
};

/** The lines of a close that the WHATWG `WebSocket` refuses: it throws, stays open, and sends the next message. */
const REFUSED: readonly string[] = ["throws", "open", "the peer gets a message"];

/**
 * The lines of the native `WebSocket` of Node.js for each close call, after the open. The test of the probe starts each
 * call on the native `WebSocket` and compares its lines with this table. The steps are those of the WHATWG WebSockets
 * Standard, the method close().
 */
export const NATIVE_CLOSE: Readonly<Record<CloseCall, readonly string[]>> = {
  // A legal code and a reason of at most 123 bytes start the closing handshake. The peer gives the same code and reason back.
  "1000 with 123 ASCII bytes": ["returns", "closing or closed", "close 1000 with 123 bytes"],
  "4000 with 41 three-byte chars": ["returns", "closing or closed", "close 4000 with 123 bytes"],
  // A code that is not 1000 or in 3000 to 4999 throws InvalidAccessError. The unsigned short [Clamp] changes NaN to 0.
  "0": REFUSED,
  NaN: REFUSED,
  "999": REFUSED,
  "1005": REFUSED,
  "2999": REFUSED,
  "5000": REFUSED,
  // A reason of more than 123 UTF-8 bytes throws SyntaxError.
  "1000 with 124 ASCII bytes": REFUSED,
};

/**
 * The lines of the oracle of C015 for a close that a library makes for the app. No throw escapes, and the socket ends.
 * The close frame on the wire has a legal code and a reason of at most 123 bytes.
 */
export const CLOSE_ORACLE: readonly string[] = ["no throw escapes", "the socket ends", "a legal close frame"];

/** This function gives the text of the arguments of `call`, for the detail of a case. */
function argsText(call: CloseCall): string {
  const args = CALLS[call];
  const code = Number.isNaN(args.code) ? "NaN" : String(args.code);
  return args.reason === undefined ? code : `${code}, ${args.value}`;
}

/** This function gives the case of `call`. The first part of the detail is the cell: the dimension and its value. */
function closeCase(call: CloseCall, what: (args: string) => string, control: boolean, expected: readonly string[], run: () => Promise<readonly string[]>): ValueCase {
  const args = CALLS[call];
  return {
    dims: { caller: "app", [args.dimension]: args.value },
    detail: `${args.dimension} ${args.value} | ${what(argsText(call))}`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(run, LIMIT_MS),
  };
}

/** The fields of a close event that a case reads. */
interface CloseFields {
  readonly code?: unknown;
  readonly reason?: unknown;
}

/** The part of a socket that a case of a WebSocket API uses. */
interface Closable {
  readonly readyState: number;
  close(code?: number, reason?: string): void;
  send(data: string): void;
  addEventListener(type: "close", listener: (event: CloseFields) => void): void;
}

/** This function gives the line of a close event: its code and the number of UTF-8 bytes of its reason. */
function closeText(event: CloseFields): string {
  const reason = typeof event.reason === "string" ? `${String(Buffer.byteLength(event.reason))} bytes` : `a reason of type ${typeof event.reason}`;
  return `close ${String(event.code)} with ${reason}`;
}

/** This function gives the text of `readyState`: a close ends the state CONNECTING or OPEN. */
const stateText = (readyState: number): string => (readyState === 0 ? "connecting" : readyState === 1 ? "open" : "closing or closed");

/**
 * This function makes the close `call` on an open `socket`, then sends one message. It gives three lines: the result
 * of close(), the state after close(), and the first end. The first end is the message at the peer, or the close event
 * of the client. A refused close keeps the socket open, so the peer gets the message. A close that ends the socket
 * gives a close event and drops the message.
 */
async function closeOnApi(socket: Closable, call: CloseCall, peerGotMessage: () => boolean): Promise<readonly string[]> {
  const ends: string[] = [];
  socket.addEventListener("close", (event) => ends.push(closeText(event)));
  const args = CALLS[call];
  let result = "returns";
  try {
    socket.close(args.code, args.reason);
  } catch {
    result = "throws";
  }
  const state = stateText(socket.readyState);
  socket.send("after");
  await until("a message at the peer or a close event", () => peerGotMessage() || ends.length > 0, WAIT_MS);
  return [result, state, peerGotMessage() ? "the peer gets a message" : (ends[0] ?? "no end")];
}

/** The part of a socket that waits for its open event. */
interface Openable {
  addEventListener(type: "open", listener: () => void): void;
}

/** This function gives a check that tells if `socket` got its open event. */
function openOf(socket: Openable): () => boolean {
  let opened = false;
  socket.addEventListener("open", () => (opened = true));
  return () => opened;
}

/** This function makes the close `call` on the native `WebSocket` of Node.js after the open, and gives its lines. */
export function nativeClose(call: CloseCall): Promise<readonly string[]> {
  return withPeer("none", async (peer) => {
    const socket = new WebSocket(peer.url);
    const opened = openOf(socket);
    try {
      await until("the open of the native WebSocket", opened, WAIT_MS);
      return await closeOnApi(socket, call, () => peer.messages() > 0);
    } finally {
      socket.close();
    }
  });
}

/** This function makes the close `call` on a `ReconnectingWebSocket` of `partysocket/ws` after the open, and gives its lines. */
function partysocketClose(call: CloseCall): Promise<readonly string[]> {
  return withPeer("none", async (peer) => {
    const socket = new ReconnectingWebSocket(peer.url, [], { maxRetries: 0 });
    const opened = openOf(socket as unknown as Openable);
    try {
      await until("the open of the client", opened, WAIT_MS);
      return await closeOnApi(socket as unknown as Closable, call, () => peer.messages() > 0);
    } finally {
      socket.close();
    }
  });
}

/** This function starts the scripted SockJS server of `script` on the route, and a client with `client` on it. */
async function startSession(script: SessionScript, client: ClientOptions): Promise<Session> {
  return startClient(await startPeer(sockServerOptions(script)), client);
}

/**
 * This function makes the close `call` on a client of `sockjs-client` on the scripted SockJS server, after the open on
 * `xhr-streaming`, and gives its lines. A request of `xhr_send` is a message at the peer.
 */
async function sockjsClose(call: CloseCall): Promise<readonly string[]> {
  const s = await startSession({ info: { websocket: false }, frames: [openFrame] }, { transports: ["xhr-streaming"] });
  try {
    await until("the open event", () => s.events.some((one) => one.kind === "open"), WAIT_MS);
    return await closeOnApi(s.socket as unknown as Closable, call, () => s.sends().length > 0);
  } finally {
    await s.end();
  }
}

/** This function gives the line of the close frame of the client at the peer. The code 1006 tells that no frame came. */
function frameText(end: PeerClose | undefined): string {
  if (end === undefined || end.code === 1006) return "no close frame";
  // At the peer, 1005 tells that the frame has no code. RFC 6455, section 7.4.1, lets an endpoint send each other code here.
  const legal = end.code === 1005 || (end.code >= 1000 && end.code <= 1003) || (end.code >= 1007 && end.code <= 1014) || (end.code >= 3000 && end.code <= 4999);
  return legal && end.reasonBytes <= 123 ? "a legal close frame" : `an illegal close frame: ${String(end.code)} with ${String(end.reasonBytes)} bytes`;
}

/**
 * This function opens a `webSocket` subject of `rxjs` on the native `WebSocket`. After the open, the app gives the
 * close arguments to `error()` of the subject, and the subject closes its socket with them. The function gives three
 * lines. The first line tells if a throw escapes the call or comes to `config.onUnhandledError`. The second line is the
 * state of the socket, and the third line is the close frame at the peer. The `rxjs` package reports an error of an
 * observer in a timer of 0 ms, so the function waits one timer.
 */
function rxjsErrorClose(call: CloseCall): Promise<readonly string[]> {
  return withPeer("none", async (peer) => {
    const sockets: WebSocket[] = [];
    /** The socket class of the subject. It keeps each socket, so that the case can read its state. */
    class KeptWebSocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    }
    let opened = false;
    const escaped: unknown[] = [];
    const before = config.onUnhandledError;
    config.onUnhandledError = (error: unknown) => escaped.push(error);
    const subject = webSocket<string>({ url: peer.url, WebSocketCtor: KeptWebSocket, openObserver: { next: () => (opened = true) } });
    const subscription = subject.subscribe({ error: () => undefined });
    try {
      await until("the open of the subject", () => opened, WAIT_MS);
      const args = CALLS[call];
      let thrown = false;
      try {
        subject.error({ code: args.code, reason: args.reason });
      } catch {
        thrown = true;
      }
      await tick(0);
      const socket = sockets[0];
      const ends = socket !== undefined && socket.readyState >= 2;
      if (ends) await until("the end of the connection at the peer", () => peer.closes().length > 0, WAIT_MS);
      return [thrown || escaped.length > 0 ? "a throw escapes" : "no throw escapes", ends ? "the socket ends" : "the socket stays open", frameText(peer.closes()[0])];
    } finally {
      subscription.unsubscribe();
      for (const socket of sockets) socket.close();
      config.onUnhandledError = before;
    }
  });
}

/**
 * The target `rxjs/websocket-error-close`. The docs of `webSocket` tell the app to give a code and a reason to
 * `error()` of the subject. The subject gives them to `close()` of its socket with no check. When `close()` refuses
 * them, the subject throws, the socket stays open, and the subject is stuck (F0003).
 */
export const rxjsErrorCloseTarget: ValueTarget = {
  id: "rxjs/websocket-error-close",
  package: "rxjs",
  version: "7.8.2",
  cases: (["1000 with 123 ASCII bytes", "4000 with 41 three-byte chars", "999", "1005", "5000", "1000 with 124 ASCII bytes"] as const).map((call) =>
    closeCase(call, (args) => `error({ code, reason }) with ${args} after the open`, NATIVE_CLOSE[call] !== REFUSED, CLOSE_ORACLE, () => rxjsErrorClose(call)),
  ),
};

/** The close arguments of the targets of a WebSocket API: two legal calls and each refused call. */
const API_CALLS: readonly CloseCall[] = ["1000 with 123 ASCII bytes", "4000 with 41 three-byte chars", "0", "NaN", "999", "1005", "2999", "5000", "1000 with 124 ASCII bytes"];

/**
 * The target `partysocket/close-args`. The method `close()` of `partysocket` 1.3.0 catches the throw of the inner
 * socket. It gives the state CLOSED, but the inner socket stays open and sends the next message. No close event comes (F0038).
 */
export const partysocketCloseTarget: ValueTarget = {
  id: "partysocket/close-args",
  package: "partysocket",
  version: "1.3.0",
  cases: API_CALLS.map((call) => closeCase(call, (args) => `close(${args}) after the open`, NATIVE_CLOSE[call] !== REFUSED, NATIVE_CLOSE[call], () => partysocketClose(call))),
};

/**
 * The target `sockjs-client/close-args`. The method `close()` of `sockjs-client` 1.6.1 examines the code only when it
 * is truthy. Thus `close(0)` and `close(NaN)` do not throw, and close the client with the code 1000 (F0092).
 */
export const sockjsCloseArgsTarget: ValueTarget = {
  id: "sockjs-client/close-args",
  package: "sockjs-client",
  version: "1.6.1",
  cases: (["1000 with 123 ASCII bytes", "0", "NaN"] as const).map((call) =>
    closeCase(call, (args) => `close(${args}) after the open on xhr-streaming`, NATIVE_CLOSE[call] !== REFUSED, NATIVE_CLOSE[call], () => sockjsClose(call)),
  ),
};

/** The value targets of C015. */
export const closeArgTargets: readonly ValueTarget[] = [rxjsErrorCloseTarget, partysocketCloseTarget, sockjsCloseArgsTarget];
