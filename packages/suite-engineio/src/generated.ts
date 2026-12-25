/**
 * The generated inputs of the client suites (W12): text and bytes of each length, and the places where a stream of
 * bytes is cut. Each suite sends generated frames to its clients, and checks that each message arrives one time, in
 * order and with no change.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";

/** Text with each code point other than a lone surrogate. A lone surrogate has no form in UTF-8. */
export const wireText: fc.Arbitrary<string> = fc.string({ unit: "binary", maxLength: 24 });

/** Bytes of a length from 0 to 48. */
export const wireBytes: fc.Arbitrary<Uint8Array> = fc.uint8Array({ maxLength: 48 });

/** The places where a stream is cut. The function `cutBytes` puts each number into the length of the stream. */
export const wireCuts: fc.Arbitrary<readonly number[]> = fc.array(fc.nat(), { maxLength: 6 });

/**
 * This function cuts `bytes` at the places `cuts`. Each cut is the remainder of its number and the length, so each cut
 * is in the stream. The pieces have at least one byte each, and together they are `bytes`.
 */
export function cutBytes(bytes: Uint8Array, cuts: readonly number[]): Uint8Array[] {
  if (bytes.byteLength === 0) return [];
  const places = [...new Set([0, ...cuts.map((cut) => cut % bytes.byteLength)])].sort((a, b) => a - b);
  return places.map((place, index) => bytes.slice(place, places[index + 1] ?? bytes.byteLength));
}

/**
 * This function writes each piece in its own turn of the event loop. The writes of one turn can go out as one segment,
 * and then the client does not see the cut.
 */
export async function writePieces(pieces: readonly Uint8Array[], write: (piece: Uint8Array) => unknown): Promise<void> {
  for (const piece of pieces) {
    write(piece);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/**
 * This function gives the parameters of a property: a seed from its name, and the number of runs. Thus each run of a
 * test has the same inputs. For more inputs, change the name or the number.
 */
export function generatedRuns(name: string, numRuns = 25): { readonly seed: number; readonly numRuns: number } {
  return { seed: seedOf(name) | 0, numRuns };
}

/** One rule of a protocol, and generated frames that break it. Each suite has a list of these rules for its clients. */
export interface Broken<T> {
  /** The words for the frame that breaks the rule. They go into the name of a test. */
  readonly breaks: string;
  readonly frames: fc.Arbitrary<T>;
}

/**
 * What a client does with a frame that breaks the protocol.
 *
 * - `refused`: the client gives an error or a close, and it gives no data of the frame. This is the rule of W12.
 * - `delivered`: the app gets data of the frame.
 * - `ignored`: the client gives no error, and the app gets the next message.
 * - `accepted`: the session ends as after a good frame, with no error.
 * - `stalled`: the client gives no error, no close and no next message.
 */
export type BrokenOutcome = "refused" | "delivered" | "ignored" | "accepted" | "stalled";

/** What the app saw of one session. The server sends good messages, then the broken frame, then the message `after`. */
export interface BrokenSession {
  /** The number of the good messages before the broken frame. */
  readonly before: number;
  /** The messages that the app got, each in a form that `===` compares. */
  readonly got: readonly unknown[];
  /** The last message of the server, in the same form. A session with no message after the broken frame does not have it. */
  readonly after?: unknown;
  /** The end of the session. A session can end with a fault or as after a good frame. The value `undefined` is for no end. */
  readonly end: "fault" | "plain" | undefined;
}

/** This function gives the outcome of a session with a broken frame. It throws when a good message before the frame is missing. */
export function brokenOutcome({ before, got, after, end }: BrokenSession): BrokenOutcome {
  if (got.length < before) throw new Error(`The app got ${String(got.length)} of the ${String(before)} messages before the broken frame.`);
  const rest = got.slice(before);
  if (rest.some((item) => item !== after)) return "delivered";
  if (rest.length > 0) return "ignored";
  if (end === undefined) return "stalled";
  return end === "fault" ? "refused" : "accepted";
}

/**
 * Bytes that are not UTF-8, with good text around them. The bad part is a byte that UTF-8 does not have, a long form or a
 * surrogate. It can also be a value above U+10FFFF, or a character with no end.
 */
export const brokenUtf8: fc.Arbitrary<Uint8Array> = fc
  .tuple(wireText, fc.constantFrom([0xff], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xe2, 0x82], [0x80]), wireText)
  .map(([start, bad, end]) => Uint8Array.from([...new TextEncoder().encode(start), ...bad, ...new TextEncoder().encode(`.${end}`)]));
