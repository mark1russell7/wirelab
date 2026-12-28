// The generated frames of W12 that break RFC 6455. The server of ws does the handshake. Then this file writes good
// messages, one frame that breaks the protocol, and one more good message. The rule: the client closes the connection
// with an error, and the app gets only the good messages before the frame. The table `known` has each client that does
// something else, and the test fails when that outcome changes.
import type { AddressInfo, Socket } from "node:net";
import { brokenOutcome, brokenUtf8, cutBytes, generatedRuns, wireBytes, wireCuts, wireText, writePieces, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { clients } from "./clients.ts";
import { frame, OPCODES } from "./frames.test-kit.ts";

const utf8 = new TextEncoder();
const text = wireText.map((value) => utf8.encode(value));
const control = fc.constantFrom(OPCODES.close, OPCODES.ping, OPCODES.pong);
const data = fc.constantFrom(OPCODES.text, OPCODES.binary);
const uint16 = (value: number): number[] => [value >> 8, value & 255];
/** This function gives a frame with other bits in its first byte. */
const withBits = (bits: number, bytes: readonly number[]): number[] => bytes.map((byte, index) => (index === 0 ? byte | bits : byte));

/** One rule. After a close frame, the server sends nothing more. The finding F0246 of websocket is about such a message. */
interface Rule extends Broken<number[]> {
  readonly closes?: true;
}

const rules: readonly Rule[] = [
  {
    breaks: "a masked frame of the server (5.1)",
    frames: fc.tuple(data, text, fc.uint8Array({ minLength: 4, maxLength: 4 })).map(([opcode, bytes, key]) => [0x80 | opcode, 0x80 | Math.min(bytes.byteLength, 125), ...key, ...bytes.slice(0, 125).map((byte, index) => byte ^ (key[index % 4] ?? 0))]),
  },
  { breaks: "a reserved opcode (5.2)", frames: fc.tuple(fc.constantFrom(3, 4, 5, 6, 7, 11, 12, 13, 14, 15), text).map(([opcode, bytes]) => frame(opcode, bytes)) },
  { breaks: "a reserved bit with no extension (5.2)", frames: fc.tuple(data, text, fc.integer({ min: 1, max: 7 })).map(([opcode, bytes, bits]) => withBits(bits << 4, frame(opcode, bytes))) },
  { breaks: "a length with its highest bit (5.2)", frames: fc.tuple(data, fc.uint8Array({ minLength: 8, maxLength: 8 })).map(([opcode, length]) => [0x80 | opcode, 127, ...length.map((byte, index) => (index === 0 ? byte | 0x80 : byte))]) },
  { breaks: "a control frame in fragments (5.4)", frames: fc.tuple(control, wireBytes).map(([opcode, bytes]) => frame(opcode, opcode === OPCODES.close ? Uint8Array.from(uint16(1000)) : bytes, false)) },
  { breaks: "a control frame with more than 125 bytes (5.5)", frames: fc.tuple(control, fc.integer({ min: 126, max: 400 })).map(([opcode, length]) => frame(opcode, Uint8Array.from([...uint16(1000), ...new Uint8Array(length - 2).fill(97)]))) },
  { breaks: "a continuation with no start (5.4)", frames: fc.tuple(text, fc.boolean()).map(([bytes, fin]) => frame(OPCODES.continuation, bytes, fin)) },
  { breaks: "a new message in a message with fragments (5.4)", frames: fc.tuple(data, data, text, text).map(([first, second, start, bytes]) => [...frame(first, start, false), ...frame(second, bytes)]) },
  { breaks: "a text that is not UTF-8 (8.1)", frames: brokenUtf8.map((bytes) => frame(OPCODES.text, bytes)) },
  { breaks: "a close frame with one byte (5.5.1)", closes: true, frames: fc.nat(255).map((byte) => frame(OPCODES.close, Uint8Array.of(byte))) },
  { breaks: "a close code that a frame cannot have (7.4)", closes: true, frames: fc.tuple(fc.oneof(fc.nat(999), fc.constantFrom(1004, 1005, 1006), fc.integer({ min: 1016, max: 2999 }), fc.integer({ min: 5000, max: 65_535 })), text).map(([code, reason]) => frame(OPCODES.close, Uint8Array.from([...uint16(code), ...reason]))) },
  { breaks: "the close code 1015 (7.4.1)", closes: true, frames: text.map((reason) => frame(OPCODES.close, Uint8Array.from([...uint16(1015), ...reason]))) },
  { breaks: "a close reason that is not UTF-8 (5.5.1)", closes: true, frames: brokenUtf8.map((bytes) => frame(OPCODES.close, Uint8Array.from([...uint16(1000), ...bytes]))) },
];

/** The outcomes that are not `refused`, by the client and the rule. */
const known: Readonly<Record<string, Readonly<Record<string, BrokenOutcome>>>> = {
  // client bug: no identifier yet. RFC 6455, section 5.1: a client closes the connection when it detects a masked frame.
  // These two clients remove the mask and give the message to the app. The class is C022, and its probe is not proven.
  // RFC 6455, section 7.4.1: the code 1015 is not in a close frame. The list of the good codes of websocket has it.
  websocket: { "a masked frame of the server (5.1)": "delivered", "the close code 1015 (7.4.1)": "accepted" },
  "faye-websocket": { "a masked frame of the server (5.1)": "delivered" },
};

/** The text of the last message. The words are not in the other messages, because those have 24 characters at most. */
const last = "the message after the broken frame";

/** The work of the next connection. The tests run one session at a time. */
let session: { readonly pieces: readonly Uint8Array[]; readonly echoes: string[]; readonly codes: number[]; readonly closed: () => void } | undefined;
let server: WebSocketServer;

beforeAll(async () => {
  server = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: false });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  server.on("connection", (socket: WebSocket) => {
    const work = session;
    if (work === undefined) return socket.terminate();
    socket.on("error", () => undefined);
    socket.on("close", (code) => {
      work.codes.push(code);
      work.closed();
    });
    socket.on("message", (bytes, isBinary) => {
      const echo = `${isBinary ? "binary" : "text"} ${(bytes as Buffer).toString("latin1")}`;
      work.echoes.push(echo);
      // The client gave the message after the broken frame, thus the session has its outcome.
      if (echo === `text ${last}`) socket.terminate();
    });
    // The field `_socket` is the TCP connection. The frames of this file go out on it with no change by ws.
    const raw = (socket as unknown as { readonly _socket: Socket })._socket;
    void writePieces(work.pieces, (piece) => raw.writable && raw.write(piece));
  });
});

afterAll(async () => {
  for (const socket of server.clients) socket.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * The codes of a client that found the fault: a protocol error, no close frame, a wrong payload, or a message that is too
 * long. The code is in its close event or in its close frame. After a broken close frame, some clients give the app the
 * code of the server, and answer the server with the code 1002.
 */
const refusals = [1002, 1006, 1007, 1009];

describe.each(clients.map((client) => [client.name, client] as const))("the broken frames, %s", (name, client) => {
  it.each(rules.map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[name]?.[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(fc.array(text, { maxLength: 3 }), rule.frames, wireCuts, async (good, broken, cuts) => {
        const echoes: string[] = [];
        const codes: number[] = [];
        const closed = Promise.withResolvers<void>();
        const bytes = [...good.flatMap((item) => frame(OPCODES.text, item)), ...broken, ...(rule.closes === true ? [] : frame(OPCODES.text, utf8.encode(last)))];
        session = { pieces: cutBytes(Uint8Array.from(bytes), cuts), echoes, codes, closed: closed.resolve };
        const result = await client.echo(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`, 2_000);
        await closed.promise;
        // The echo of a good message can be lost when the client closes. Thus this check has the order, not the count.
        const sent = good.map((item) => `text ${Buffer.from(item).toString("latin1")}`);
        const rest = echoes.filter((echo, index) => echo !== sent[index]);
        const fault = result.error !== undefined || [result.code ?? 1006, ...codes].some((code) => refusals.includes(code));
        expect(brokenOutcome({ before: 0, got: rest, after: `text ${last}`, end: result.closed ? (fault ? "fault" : "plain") : undefined }), JSON.stringify({ echoes, codes, result })).toBe(wanted);
      }),
      generatedRuns(`suite-autobahn/broken/${name}/${breaks}`),
    );
  });
});
