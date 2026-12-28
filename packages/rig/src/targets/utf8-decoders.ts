/**
 * The text targets of C036: the UTF-8 decoders of `ethers` and of the handshake of `@microsoft/signalr`. Each case
 * compares the text of the client with the text of a WHATWG `TextDecoder`. The bytes of the `ethers` cases are in
 * memory. The handshake cases read their bytes from memory, or from a WebSocket peer on the route of `src/peer-route.ts`.
 */
import { createRequire } from "node:module";
import { HttpTransportType, HubConnectionBuilder, LogLevel, TransferFormat, type IHttpConnectionOptions, type IHubProtocol } from "@microsoft/signalr";
import { toUtf8String, Utf8ErrorFuncs } from "ethers";
import { WebSocket } from "ws";
import { outcomeOf } from "../outcome.ts";
import { openWsPeer } from "./escape-peer.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call, in milliseconds. */
const LIMIT_MS = 5_000;

/** The reference decoder. It writes U+FFFD for each maximal bad subpart, and it keeps a leading U+FEFF. */
const reference = new TextDecoder("utf-8", { ignoreBOM: true });

/** This function gives the values of a text: its count of code points and the hex of its last 6 code points. */
export function textValues(text: string): readonly string[] {
  const points = [...text].map((one) => (one.codePointAt(0) ?? 0).toString(16));
  return [points.length === 1 ? "1 code point" : `${String(points.length)} code points`, `tail ${points.slice(-6).join(" ")}`];
}

/** The ASCII bytes before the bad bytes of each long case. */
const LONG_PREFIX = Array.from({ length: 200 }, () => 0x61);

/** This function gives the case of `ethers` for `bytes`. The detail names the bytes in hex. */
function ethersCase(input: string, length: "short" | "long", bytes: readonly number[], control = false): ValueCase {
  const all = Uint8Array.from(length === "long" ? [...LONG_PREFIX, ...bytes] : bytes);
  const shown = bytes.map((one) => one.toString(16).toUpperCase().padStart(2, "0")).join(" ");
  return {
    dims: { input, length, place: "string value" },
    detail: `${input} | ${length} | ${length === "long" ? "200 ASCII bytes, then " : ""}${shown}`,
    ...(control ? { control: true } : {}),
    expected: textValues(reference.decode(all)),
    run: () => outcomeOf(() => Promise.resolve(textValues(toUtf8String(all, Utf8ErrorFuncs.replace))), LIMIT_MS),
  };
}

/**
 * The target `ethers/to-utf8-string`. With `Utf8ErrorFuncs.replace`, `toUtf8String` writes U+FFFD for a bad
 * sequence. The reference is the WHATWG decode of the same bytes. A truncated sequence at the end and one with a
 * continuation byte after it are the controls.
 */
export const ethersUtf8Target: ValueTarget = {
  id: "ethers/to-utf8-string",
  package: "ethers",
  version: "6.17.0",
  cases: [
    ethersCase("truncated sequence", "short", [0x41, 0xe2, 0x82], true),
    ethersCase("truncated then valid bytes", "short", [0xe2, 0x82, 0x41, 0x42], true),
    ethersCase("leading U+FEFF", "short", [0xef, 0xbb, 0xbf, 0x41], true),
    ethersCase("truncated then valid bytes", "short", [0xe2, 0x41]),
    ethersCase("truncated then valid bytes", "long", [0xe2, 0x41]),
  ],
};

/** A documented difference of `ethers`: the bytes, the text of `ethers` and the text of the WHATWG decode. */
export interface DocumentedDifference {
  readonly what: string;
  readonly bytes: readonly number[];
  readonly client: string;
  readonly whatwg: string;
}

/**
 * The differences of `Utf8ErrorFuncs.replace` that are not findings. The docs of `Utf8ErrorFuncs` tell that `replace`
 * accepts an overlong form, and that it writes one U+FFFD for each bad sequence. The WHATWG decode writes U+FFFD for
 * each maximal bad subpart. The default function `error` throws for each of these bytes, so only an app that asks for
 * `replace` gets the text. No valid byte is lost, and that makes them different from F0134. The test of the probe holds
 * each text, so a new version that changes one of them makes a new review.
 */
export const ETHERS_DOCUMENTED: readonly DocumentedDifference[] = [
  { what: "an overlong slash of 3 bytes", bytes: [0xe0, 0x80, 0xaf], client: "/", whatwg: "\ufffd\ufffd\ufffd" },
  { what: "an overlong U+0000 of 2 bytes", bytes: [0xc0, 0x80], client: "\u0000", whatwg: "\ufffd\ufffd" },
  { what: "an encoded surrogate", bytes: [0xed, 0xa0, 0x80], client: "\ufffd", whatwg: "\ufffd\ufffd\ufffd" },
];

/** The handshake response of the client: the parse gives the data after the record and the response. */
interface HandshakeResponse {
  readonly error?: string;
}

/** The handshake protocol of `@microsoft/signalr`. */
interface HandshakeParser {
  parseHandshakeResponse(data: ArrayBuffer | string): [unknown, HandshakeResponse];
}

/**
 * The module `dist/cjs/HandshakeProtocol.js` of `@microsoft/signalr`. The package has no field `exports`, so the path
 * is public. The root entry does not export the class, but each hub connection parses its handshake with it.
 */
const { HandshakeProtocol } = createRequire(import.meta.url)("@microsoft/signalr/dist/cjs/HandshakeProtocol.js") as {
  readonly HandshakeProtocol: new () => HandshakeParser;
};

/** The record separator of the handshake (U+001E). */
const SEPARATOR = "\u001e";

/** The frame of a handshake response: a text frame or a binary frame of a WebSocket. */
export type HandshakeFrame = "text" | "binary";

/** This function gives the UTF-8 bytes of the handshake response with the error `error`. */
export function handshakeBytes(error: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${JSON.stringify({ error })}${SEPARATOR}`);
}

/** This function gives the error line of the handshake response with the error `error`. The parse is in memory. */
function handshakeInMemory(error: string, frame: HandshakeFrame): Promise<readonly string[]> {
  const data = frame === "text" ? `${JSON.stringify({ error })}${SEPARATOR}` : handshakeBytes(error).buffer;
  const [, response] = new HandshakeProtocol().parseHandshakeResponse(data);
  return Promise.resolve([`error ${JSON.stringify(response.error)}`]);
}

/**
 * A hub protocol with the transfer format `Binary`. Thus the WebSocket transport of the client sets `binaryType` to
 * `arraybuffer`, and the client reads a binary frame as an `ArrayBuffer`. A text frame stays a string. The handshake
 * fails before a hub message, so the protocol parses and writes no message.
 */
const binaryProtocol: IHubProtocol = {
  name: "rig-binary",
  version: 1,
  transferFormat: TransferFormat.Binary,
  parseMessages: () => [],
  writeMessage: () => new ArrayBuffer(0),
};

/** The start of the message of the error of `start` when the peer gives a handshake error. */
const HANDSHAKE_ERROR = "Server returned handshake error: ";

/**
 * This function gives the error line of the handshake response with the error `error`, from a WebSocket peer. The peer
 * answers the handshake request with the bytes of `handshakeBytes` in a frame of the kind `frame`. At the rung
 * `container`, the fault proxy splits and delays that frame. The WebSocket layer joins the pieces before the decoder.
 * Another error of `start` stays an error, so the line of the case is not a handshake line.
 */
async function handshakeOverWire(error: string, frame: HandshakeFrame): Promise<readonly string[]> {
  const bytes = handshakeBytes(error);
  const peer = await openWsPeer((socket) => {
    socket.once("message", () => socket.send(bytes, { binary: frame === "binary" }));
  });
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket };
  const connection = new HubConnectionBuilder()
    .withUrl(`http://${peer.authority}/hub`, options as IHttpConnectionOptions)
    .withHubProtocol(binaryProtocol)
    .configureLogging(LogLevel.None)
    .build();
  try {
    await connection.start();
    return ["no handshake error"];
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : "";
    if (!message.startsWith(HANDSHAKE_ERROR)) throw thrown;
    return [`error ${JSON.stringify(message.slice(HANDSHAKE_ERROR.length))}`];
  } finally {
    await connection.stop();
    await peer.close();
  }
}

/**
 * The texts of the bad cases. Each character has 2 or 3 bytes in UTF-8. Thus each cut of a split of the plan of the
 * rung `container` is inside a sequence. The test of `c036.test.ts` holds this for each count of pieces of the plan.
 */
export const HANDSHAKE_TEXTS: { readonly nonAscii: string; readonly leadingBom: string; readonly ascii: string } = {
  nonAscii: "ü".repeat(52),
  leadingBom: `﻿${"ü".repeat(51)}`,
  ascii: "bad protocol",
};

/** One case of the handshake target: its dimensions, its detail, its error text, its frame, and a control mark. */
export interface HandshakeCase {
  readonly dims: Readonly<Record<string, string>>;
  readonly detail: string;
  readonly error: string;
  readonly frame: HandshakeFrame;
  readonly control: boolean;
}

/** The cases of the handshake target. A text frame and an ASCII error in a binary frame are the controls. */
export const HANDSHAKE_CASES: readonly HandshakeCase[] = [
  { dims: { input: "non-ASCII in a handshake" }, detail: "non-ASCII in a handshake | text frame", error: HANDSHAKE_TEXTS.nonAscii, frame: "text", control: true },
  { dims: { length: "short" }, detail: "ASCII only | binary frame", error: HANDSHAKE_TEXTS.ascii, frame: "binary", control: true },
  { dims: { input: "non-ASCII in a handshake" }, detail: "non-ASCII in a handshake | binary frame", error: HANDSHAKE_TEXTS.nonAscii, frame: "binary", control: false },
  { dims: { input: "leading U+FEFF" }, detail: "leading U+FEFF | binary frame", error: HANDSHAKE_TEXTS.leadingBom, frame: "binary", control: false },
];

/** This function gives the value case of `one`. The reference is the UTF-8 JSON of `HubProtocol.md`. */
function handshakeCase(one: HandshakeCase, via: "memory" | "wire"): ValueCase {
  const read = via === "memory" ? handshakeInMemory : handshakeOverWire;
  return {
    dims: { ...one.dims, place: "handshake text" },
    detail: one.detail,
    ...(one.control ? { control: true } : {}),
    expected: [`error ${JSON.stringify(one.error)}`],
    run: () => outcomeOf(() => read(one.error, one.frame), LIMIT_MS),
  };
}

/**
 * This function gives the target `@microsoft/signalr/handshake`. The handshake response is UTF-8 JSON in each frame.
 * With `via` `memory`, the parser of the client reads the response in memory. With `via` `wire`, a hub connection reads
 * it from a WebSocket peer on the route of `src/peer-route.ts`. The two have the same id and the same cases.
 */
export function handshakeTarget(via: "memory" | "wire"): ValueTarget {
  return {
    id: "@microsoft/signalr/handshake",
    package: "@microsoft/signalr",
    version: "11.0.0",
    cases: HANDSHAKE_CASES.map((one) => handshakeCase(one, via)),
  };
}

/** The target `@microsoft/signalr/handshake` in memory. */
export const signalrHandshakeTarget: ValueTarget = handshakeTarget("memory");

/** The targets of C036, in the order of the report. */
export const utf8DecoderTargets: readonly ValueTarget[] = [ethersUtf8Target, signalrHandshakeTarget];
