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
