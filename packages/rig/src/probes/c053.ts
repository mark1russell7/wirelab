/**
 * The probe of the class C053: the offset, the bytes count or the return value of a codec differs from its docs and its
 * siblings. Each case makes one call of a codec. A decode at offset `k` after `k` other bytes gives the decode of the
 * message alone. Each bytes count is the size of the message of the call, and each encode gives the buffer.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C053";

/**
 * This function is the oracle of C053: the call gives exactly the values of its sibling or of the message alone. An
 * error or another value is a fail, because the docs give the call these inputs. A timeout is inconclusive.
 */
export function sameAsSibling(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, sameAsSibling);
}

/**
 * The finding of each case that fails on `dns-packet` 5.6.1. `question.encode` gives back its input (F0214).
 * `streamDecode` ignores its offset (F0215), and its bytes count leaves out the length prefix (F0216). `decode` reads
 * a compression pointer from the start of the buffer, not from the start of the message (F0251).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "dns-packet/codec | return value | offset 0 | question.encode with no buffer": "F0214",
  "dns-packet/codec | offset | offset 1 | streamDecode after 1 junk byte": "F0215",
  "dns-packet/codec | offset | offset 2 | streamDecode after 2 junk bytes": "F0215",
  "dns-packet/codec | offset | offset message after another | streamDecode after another message": "F0215",
  "dns-packet/codec | bytes count | offset 0 | streamDecode.bytes of a stream message": "F0216",
  "dns-packet/codec | compression pointer base | offset 1 | decode of a message with a pointer after 1 junk byte": "F0251",
  "dns-packet/codec | compression pointer base | offset 2 | decode of a message with a pointer after 2 junk bytes": "F0251",
  "dns-packet/codec | compression pointer base | offset message after another | decode of a message with a pointer after another message": "F0251",
};
