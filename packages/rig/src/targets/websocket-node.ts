/**
 * The session target of the client of the package `websocket` (WebSocket-Node). The rig gives the connection a scripted
 * socket in place of the TCP socket of the upgrade. It sends the frames of the server on that socket. The connection is the
 * real one: `WebSocketClient` makes it with `succeedHandshake`, as after a good reply 101.
 *
 * - The server first sends the message `1`. The application echoes each message, as the Autobahn client does.
 * - Then the server sends a close frame 1000 and one late frame: a message, a ping or a second close frame.
 * - The variant `same tick` gives the two frames as two chunks in one tick. A TLS socket does the same when one TCP read
 *   holds two TLS records, and a server writes each frame as one record.
 * - The variant `next tick` gives the late frame one tick after the close frame. It is the control of each case.
 *
 * The record: `inbound` items are the events message and ping. `outbound` items are the frames that the client
 * writes. An inbound item crosses after the end when it comes after the close frame of the server. An outbound item
 * crosses when it comes after the first close frame that the client writes.
 */
import { Duplex } from "node:stream";
import websocket from "websocket";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const WEBSOCKET_NODE = { package: "websocket", version: "1.0.35" } as const;

/** The variants of the delivery of the close frame and the late frame. */
export const DELIVERIES = ["same tick", "next tick"] as const;
export type Delivery = (typeof DELIVERIES)[number];

/** The opcodes of RFC 6455 that the target sends or reads. */
const OPCODE = { text: 0x1, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The name of each opcode in the record. */
const OPCODE_NAMES: Readonly<Record<number, string>> = { 0x1: "text", 0x2: "binary", 0x8: "close", 0x9: "ping", 0xa: "pong" };

/** The time in ms that the target waits for the event close, and then for late events. */
const closeLimitMs = 1_000;
const settleMs = 50;

/** This function gives one unmasked frame of the server with a short payload. */
export function serverFrame(opcode: number, payload: Uint8Array = new Uint8Array(0)): Buffer {
  if (payload.length > 125) throw new Error("The target sends only short frames.");
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), Buffer.from(payload)]);
}

/** The close frame 1000 of the server. */
const closeFrame = (): Buffer => serverFrame(OPCODE.close, Uint8Array.of(0x03, 0xe8));

/** This function gives the late frame of a case: a message `late`, a ping `late` or a second close frame. */
export function lateFrameOf(one: SessionCase): Buffer {
  if (one.frame === "data") return serverFrame(OPCODE.text, Buffer.from("late"));
  if (one.frame === "control frame") return serverFrame(OPCODE.ping, Buffer.from("late"));
  if (one.frame === "trailer") return closeFrame();
  throw new Error(`The target has no late frame for "${one.frame}".`);
}

/** The cases of the target. The variant is the delivery. A late message has no outbound item of the client itself. */
export const WEBSOCKET_NODE_CASES: readonly SessionCase[] = DELIVERIES.flatMap((variant) => [
  { after: "end-of-stream frame", frame: "data", direction: "inbound", variant },
  { after: "end-of-stream frame", frame: "control frame", direction: "inbound", variant },
  { after: "end-of-stream frame", frame: "control frame", direction: "outbound", variant },
  { after: "end-of-stream frame", frame: "trailer", direction: "outbound", variant },
]);

/** The fields of `WebSocketClient` that `succeedHandshake` reads. Each field is internal to websocket 1.0.35. */
interface ClientInternals {
  socket: Duplex;
  protocol: string | undefined;
  firstDataChunk: Buffer;
  succeedHandshake(): void;
}

/** This function waits `ms` ms. */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function starts one case and records its items. */
export async function runWebsocketNodeCase(one: SessionCase): Promise<SessionRun> {
  const inbound = { before: [] as string[], after: [] as string[] };
  const outbound = { before: [] as string[], after: [] as string[] };
  let peerClosed = false;
  let closeSent = false;
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  // The scripted socket has the methods of a TCP socket that the connection calls. Each does nothing here.
  Object.assign(socket, { setNoDelay: () => socket, setTimeout: () => socket, setKeepAlive: () => socket });
  // Each call of write() is an outbound item, also a write after the end of the socket, which the stream refuses.
  const write = socket.write.bind(socket) as (...args: unknown[]) => boolean;
  (socket as unknown as { write: (...args: unknown[]) => boolean }).write = (...args: unknown[]): boolean => {
    const chunk = args[0];
    const opcode = Buffer.isBuffer(chunk) && chunk.length > 0 ? chunk[0]! & 0x0f : -1;
    (closeSent ? outbound.after : outbound.before).push(OPCODE_NAMES[opcode] ?? `opcode ${String(opcode)}`);
    if (opcode === OPCODE.close) closeSent = true;
    return write(...args);
  };
  socket.on("error", () => {});
  const client = new websocket.client();
  const fields = client as unknown as ClientInternals;
  let connection: websocket.connection | undefined;
  let closed = false;
  client.on("connect", (opened) => {
    connection = opened;
    opened.on("message", (message) => {
      const text = message.type === "utf8" ? message.utf8Data : "binary";
      (peerClosed ? inbound.after : inbound.before).push(`message ${text}`);
      opened.sendUTF(text);
    });
    opened.on("ping", () => (peerClosed ? inbound.after : inbound.before).push("ping"));
    opened.on("error", () => {});
    opened.on("close", () => {
      closed = true;
    });
  });
  fields.socket = socket;
  fields.protocol = undefined;
  fields.firstDataChunk = Buffer.alloc(0);
  fields.succeedHandshake();
  if (connection === undefined) throw new Error("The client gave no connection.");
  try {
    socket.push(serverFrame(OPCODE.text, Buffer.from("1")));
    await sleep(10);
    peerClosed = true;
    if (one.variant === "same tick") {
      // The socket flows, so each push gives its event data at once, in this tick.
      socket.push(closeFrame());
      socket.push(lateFrameOf(one));
    } else {
      socket.push(closeFrame());
      await sleep(10);
      socket.push(lateFrameOf(one));
    }
    for (let waited = 0; !closed && waited < closeLimitMs; waited += 10) await sleep(10);
    await sleep(settleMs);
  } finally {
    socket.destroy();
  }
  // The close frame that answers the server is no item after the end: only the items after it are.
  const record = one.direction === "inbound" ? inbound : outbound;
  return { before: record.before.filter((item) => item !== "close"), after: record.after };
}

/** The session target of the client of `websocket`. */
export const websocketNodeTarget: SessionTarget = {
  id: "websocket/client",
  ...WEBSOCKET_NODE,
  format: "socket-lifecycle",
  cases: WEBSOCKET_NODE_CASES,
  run: runWebsocketNodeCase,
};
