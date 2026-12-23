// The generated frames of W12 for WebSocket. The server of ws does the handshake. Then this file writes its own frames:
// messages in generated fragments, with pings between them, and with the bytes cut at generated places. Each client
// sends back each message one time, in order, with its type and its bytes. It answers each ping with the same bytes.
import type { AddressInfo, Socket } from "node:net";
import { cutBytes, generatedRuns, wireBytes, wireCuts, wireText, writePieces } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { clients } from "./clients.ts";

/** One message of the server, with the places where it is cut into fragments and the pings before its fragments. */
interface Sent {
  readonly type: "text" | "binary";
  readonly bytes: Uint8Array;
  readonly fragments: readonly number[];
  /** The bytes of a ping before the fragment with the same index. */
  readonly pings: readonly (Uint8Array | undefined)[];
}

const OPCODES = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9 } as const;

/** This function gives one frame of a server, thus with no mask (RFC 6455, section 5.2). */
function frame(opcode: number, payload: Uint8Array, fin = true): number[] {
  const size = payload.byteLength;
  const length = size < 126 ? [size] : size < 65_536 ? [126, size >> 8, size & 255] : [127, 0, 0, 0, 0, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255];
  return [(fin ? 0x80 : 0) | opcode, ...length, ...payload];
}

/** This function gives the frames of a message. An empty message is one frame. */
function framesOf(message: Sent): number[] {
  const parts = message.bytes.byteLength === 0 ? [message.bytes] : cutBytes(message.bytes, message.fragments);
  return parts.flatMap((part, index) => {
    const ping = message.pings[index];
    return [...(ping === undefined ? [] : frame(OPCODES.ping, ping)), ...frame(index === 0 ? OPCODES[message.type] : OPCODES.continuation, part, index === parts.length - 1)];
  });
}

/** This function gives the bytes of the pings that `framesOf` writes. */
function pingsOf(message: Sent): number[][] {
  const parts = message.bytes.byteLength === 0 ? 1 : cutBytes(message.bytes, message.fragments).length;
  return message.pings.slice(0, parts).flatMap((ping) => (ping === undefined ? [] : [[...ping]]));
}

// The lengths 126 and 65536 are the first lengths with a longer length field.
const longBytes = fc.tuple(fc.constantFrom(125, 126, 127, 65_535, 65_536), fc.nat(255)).map(([length, value]) => new Uint8Array(length).fill(value));
const framing = { fragments: wireCuts, pings: fc.array(fc.option(wireBytes, { nil: undefined }), { maxLength: 4 }) };
const message: fc.Arbitrary<Sent> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ type: fc.constant("text" as const), bytes: wireText.map((text) => new TextEncoder().encode(text)), ...framing }) },
  { weight: 5, arbitrary: fc.record({ type: fc.constant("binary" as const), bytes: wireBytes, ...framing }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("binary" as const), bytes: longBytes, ...framing }) },
);

/** What the server got from the client in one session. */
interface Got {
  readonly messages: { readonly type: string; readonly bytes: number[] }[];
  readonly pongs: number[][];
}

/** The work of the next connection. The tests run one session at a time. */
let session: { readonly pieces: readonly Uint8Array[]; readonly count: number; readonly got: Got } | undefined;

function bytesOf(data: unknown): number[] {
  return [...(Array.isArray(data) ? Buffer.concat(data as Buffer[]) : data instanceof ArrayBuffer ? new Uint8Array(data) : (data as Buffer))];
}

let server: WebSocketServer;

beforeAll(async () => {
  server = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: false });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  server.on("connection", (socket: WebSocket) => {
    const work = session;
    if (work === undefined) return socket.terminate();
    const endWhenDone = (): void => {
      if (work.got.messages.length === work.count) socket.close(1000);
    };
    socket.on("error", () => undefined);
    socket.on("pong", (data) => work.got.pongs.push(bytesOf(data)));
    socket.on("message", (data, isBinary) => {
      work.got.messages.push({ type: isBinary ? "binary" : "text", bytes: bytesOf(data) });
      endWhenDone();
    });
    // The field `_socket` is the TCP connection. The frames of this file go out on it with no change by ws.
    const raw = (socket as unknown as { readonly _socket: Socket })._socket;
    void writePieces(work.pieces, (piece) => raw.write(piece)).then(endWhenDone);
  });
});

afterAll(async () => {
  for (const socket of server.clients) socket.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("the generated frames of a server", () => {
  it.each(clients.map((client) => [client.name, client] as const))("%s: each message comes back one time and in order, and each ping gets its pong", async (name, client) => {
    await fc.assert(
      fc.asyncProperty(fc.array(message, { minLength: 1, maxLength: 5 }), wireCuts, async (sent, cuts) => {
        const got: Got = { messages: [], pongs: [] };
        session = { pieces: cutBytes(Uint8Array.from(sent.flatMap(framesOf)), cuts), count: sent.length, got };
        const result = await client.echo(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`, 2_000);
        expect(got.messages).toEqual(sent.map((item) => ({ type: item.type, bytes: [...item.bytes] })));
        expect(got.pongs).toEqual(sent.flatMap(pingsOf));
        expect(result).toEqual({ closed: true, code: 1000 });
      }),
      generatedRuns(`suite-autobahn/${name}`),
    );
  });
});
