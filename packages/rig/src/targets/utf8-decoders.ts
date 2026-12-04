/**
 * The text targets of C036: the UTF-8 decoders of `ethers` and of the handshake of `@microsoft/signalr`. Each case
 * gives bytes in memory and compares the text of the client with the text of a WHATWG `TextDecoder`.
 */
import { createRequire } from "node:module";
import { toUtf8String, Utf8ErrorFuncs } from "ethers";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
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

/** This function gives the error text of the handshake response with the error `error`, in a text or a binary frame. */
function handshakeError(error: string, frame: "text" | "binary"): readonly string[] {
  const text = `${JSON.stringify({ error })}${SEPARATOR}`;
  const data = frame === "text" ? text : new TextEncoder().encode(text).buffer;
  const [, response] = new HandshakeProtocol().parseHandshakeResponse(data);
  return [`error ${JSON.stringify(response.error)}`];
}

/** This function gives the case of the error `error` in a frame. The reference is the UTF-8 JSON of `HubProtocol.md`. */
function handshakeCase(dims: Readonly<Record<string, string>>, detail: string, error: string, frame: "text" | "binary", control = false): ValueCase {
  return {
    dims: { ...dims, place: "handshake text" },
    detail,
    ...(control ? { control: true } : {}),
    expected: [`error ${JSON.stringify(error)}`],
    run: () => outcomeOf(() => Promise.resolve(handshakeError(error, frame)), LIMIT_MS),
  };
}

/**
 * The target `@microsoft/signalr/handshake`. The handshake response is UTF-8 JSON in each frame. A text frame and an
 * ASCII error in a binary frame are the controls.
 */
export const signalrHandshakeTarget: ValueTarget = {
  id: "@microsoft/signalr/handshake",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    handshakeCase({ input: "non-ASCII in a handshake" }, "non-ASCII in a handshake | text frame", "nicht unterstützt", "text", true),
    handshakeCase({ length: "short" }, "ASCII only | binary frame", "bad protocol", "binary", true),
    handshakeCase({ input: "non-ASCII in a handshake" }, "non-ASCII in a handshake | binary frame", "nicht unterstützt", "binary"),
    handshakeCase({ input: "leading U+FEFF" }, "leading U+FEFF | binary frame", "﻿first", "binary"),
  ],
};

/** The targets of C036, in the order of the report. */
export const utf8DecoderTargets: readonly ValueTarget[] = [ethersUtf8Target, signalrHandshakeTarget];
