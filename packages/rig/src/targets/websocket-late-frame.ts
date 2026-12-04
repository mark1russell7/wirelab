/**
 * The late frame cases of C016 for each WebSocket client. The rig gives the client a scripted socket in place of the TCP
 * socket. The client does its real handshake on that socket: the socket answers the request with a reply 101.
 *
 * - The server first sends the message `1`. The application echoes each message, as the Autobahn client does.
 * - Then the server sends a close frame 1000 and one late frame: a message, a ping or a second close frame.
 * - The variant `same tick` gives the two frames as two chunks in one tick. A TLS socket does the same when one TCP read
 *   holds two TLS records, and a server writes each frame as one record. A TCP socket gives the two frames of one write
 *   as one chunk, so a TCP peer does not find these faults.
 * - The variant `next tick` gives the late frame 10 ms after the close frame. It is the control of each case.
 * - After the late frame, the server ends the socket, as a server does after the close handshake.
 *
 * The record: `inbound` items are the events message and ping of the application. `outbound` items are the frames that
 * the client writes, also a write that the socket refuses after its end. An inbound item crosses after the end when it
 * comes after the close frame of the server. An outbound item crosses when it comes after the first close frame that the
 * client writes.
 */
import { createHash } from "node:crypto";
import { Duplex } from "node:stream";
import type { SessionCase, SessionRun } from "./target.ts";
import { waitAtMost } from "./until.ts";

/** The variants of the delivery of the close frame and the late frame. */
export const DELIVERIES = ["same tick", "next tick"] as const;
export type Delivery = (typeof DELIVERIES)[number];

/** The URL that each client opens. The scripted socket replaces the connection, so no lookup of the name occurs. */
export const LATE_FRAME_URL = "ws://wirelab.test/";

/** The opcodes of RFC 6455 that the target sends or reads. */
const OPCODE = { text: 0x1, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The name of each opcode in the record. */
const OPCODE_NAMES: Readonly<Record<number, string>> = { 0x1: "text", 0x2: "binary", 0x8: "close", 0x9: "ping", 0xa: "pong" };

/** The GUID of RFC 6455 for the key of the handshake. */
const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** The times in ms of one case. They are the limit of the handshake, the step between two sends, the limit of the event close and the wait for late events. */
const handshakeLimitMs = 2_000;
const stepMs = 10;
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

/**
 * This function gives the late frame cases of a client. A client with no ping event in its API has no inbound case of
 * a ping, because no item of that case can show. A late message has no outbound item of the client itself.
 */
export function lateFrameCases(pingEvent: boolean): readonly SessionCase[] {
  return DELIVERIES.flatMap((variant): SessionCase[] => [
    { after: "end-of-stream frame", frame: "data", direction: "inbound", variant },
    ...(pingEvent ? [{ after: "end-of-stream frame", frame: "control frame", direction: "inbound", variant } as const] : []),
    { after: "end-of-stream frame", frame: "control frame", direction: "outbound", variant },
    { after: "end-of-stream frame", frame: "trailer", direction: "outbound", variant },
  ]);
}

/** The calls of a client adapter to the record. */
export interface LateFrameHooks {
  /** The application got an item: `message <text>` or `ping`. */
  inbound(item: string): void;
  /** The client gave its event close. */
  closed(): void;
}

/**
 * This function opens one client on `socket` and connects its events to `hooks`. The application echoes each message.
 * It gives the function that stops the client at the end of the case.
 */
export type OpenLateFrameClient = (socket: Duplex, hooks: LateFrameHooks) => () => void;

/** The items of one direction: before and after the end. */
interface Items {
  readonly before: string[];
  readonly after: string[];
}

/** The scripted socket of one case, and the key of the handshake request when it is complete. */
interface ScriptedSocket {
  readonly socket: Duplex;
  readonly request: Promise<string>;
}

/**
 * This function makes the scripted socket of one case. It reads the handshake request, then it reads each frame that
 * the client writes into `outbound`. It reads each call of write(), also a call that the socket refuses after its end.
 */
function scriptedSocket(outbound: Items): ScriptedSocket {
  let head = Buffer.alloc(0);
  let frames = Buffer.alloc(0);
  let upgraded = false;
  let closeSent = false;
  let gotKey: (key: string) => void = () => {};
  const request = new Promise<string>((resolve) => (gotKey = resolve));
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  // The scripted socket has the methods and fields of a TCP socket that the clients read. Each method does nothing here.
  Object.assign(socket, {
    setNoDelay: () => socket,
    setTimeout: () => socket,
    setKeepAlive: () => socket,
    ref: () => socket,
    unref: () => socket,
    remoteAddress: "127.0.0.1",
    remotePort: 80,
    connecting: false,
  });
  const readFrames = (): void => {
    for (;;) {
      if (frames.length < 2) return;
      let length = frames[1]! & 0x7f;
      let header = 2;
      if (length === 126) {
        if (frames.length < 4) return;
        length = frames.readUInt16BE(2);
        header = 4;
      }
      // Each frame of a client has a mask of 4 bytes.
      if (frames.length < header + 4 + length) return;
      const opcode = frames[0]! & 0x0f;
      frames = frames.subarray(header + 4 + length);
      (closeSent ? outbound.after : outbound.before).push(OPCODE_NAMES[opcode] ?? `opcode ${String(opcode)}`);
      if (opcode === OPCODE.close) closeSent = true;
    }
  };
  const write = socket.write.bind(socket) as (...args: unknown[]) => boolean;
  (socket as unknown as { write: (...args: unknown[]) => boolean }).write = (...args: unknown[]): boolean => {
    const [chunk, encoding] = args;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8") : Buffer.from(chunk as Uint8Array);
    if (upgraded) {
      frames = Buffer.concat([frames, bytes]);
      readFrames();
    } else {
      head = Buffer.concat([head, bytes]);
      const end = head.indexOf("\r\n\r\n");
      if (end >= 0) {
        upgraded = true;
        const key = /^sec-websocket-key:[ \t]*(\S+)/im.exec(head.subarray(0, end).toString("latin1"))?.[1];
        gotKey(key ?? "");
      }
    }
    return write(...args);
  };
  socket.on("error", () => {});
  return { socket, request };
}

/** This function waits `ms` ms. */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function gives the reply 101 to a handshake request with `key`. */
function upgradeReply(key: string): string {
  const accept = createHash("sha1").update(key + HANDSHAKE_GUID).digest("base64");
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
}

/** This function starts one late frame case on the client that `open` opens, and records its items. */
export async function runLateFrameCase(open: OpenLateFrameClient, one: SessionCase): Promise<SessionRun> {
  const inbound: Items = { before: [], after: [] };
  const outbound: Items = { before: [], after: [] };
  let peerClosed = false;
  let closed = false;
  const { socket, request } = scriptedSocket(outbound);
  const stop = open(socket, {
    inbound: (item) => (peerClosed ? inbound.after : inbound.before).push(item),
    closed: () => {
      closed = true;
    },
  });
  try {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The client sent no handshake request.")), handshakeLimitMs);
    });
    const key = await Promise.race([request, limit]).finally(() => clearTimeout(timer));
    // The reply 101 is one chunk, so the frames after it come as data of the connection, not as the head of the upgrade.
    socket.push(upgradeReply(key));
    await sleep(stepMs);
    socket.push(serverFrame(OPCODE.text, Buffer.from("1")));
    await sleep(stepMs);
    peerClosed = true;
    if (one.variant === "same tick") {
      // The socket flows, so each push gives its event data at once, in this tick.
      socket.push(closeFrame());
      socket.push(lateFrameOf(one));
    } else {
      socket.push(closeFrame());
      await sleep(stepMs);
      socket.push(lateFrameOf(one));
    }
    await sleep(stepMs);
    socket.push(null);
    // A client that does not close is a read of its own, so this wait can end at its limit.
    await waitAtMost(() => closed, closeLimitMs, stepMs);
    await sleep(settleMs);
  } finally {
    stop();
    socket.destroy();
  }
  // The close frame that answers the server is no item after the end: only the items after it are.
  const record = one.direction === "inbound" ? inbound : outbound;
  return { before: record.before.filter((item) => item !== "close"), after: record.after };
}
