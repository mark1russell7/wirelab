/**
 * The probe of the class C019. After a framing error, the client keeps the connection and resumes parsing at an
 * arbitrary byte. Each case gives a bad frame to a transport of the client, and then valid replies.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import { RESOLVED, TIMED_OUT } from "../targets/resync.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C019";

/**
 * This function is the oracle of C019. After the bad frame, the client closes the connection, raises an error, or
 * resynchronizes at the start of the next reply. Thus each request gets its reply or a rejection that is not a timeout.
 * Each other line must equal the line of a correct client. A request that times out is a fail: the client kept the
 * connection and found no later reply. A timeout of the whole case is inconclusive.
 */
export function closedOrResynced(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  if (outcome.kind !== "value" || outcome.values.length !== expected.length) return "fail";
  const lineOk = (line: string, index: number): boolean =>
    line === expected[index] || (expected[index] === RESOLVED && line.startsWith("rejected ") && line !== TIMED_OUT);
  return outcome.values.every(lineOk) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, closedOrResynced);
}

/**
 * The finding of each case that fails on the versions of the rig. After a stray closing brace, the IPC transport of
 * `viem` 2.58.0 keeps the socket and finds no later reply (F0152). After a WebSocket frame that is not JSON, the
 * transport of `viem` 2.58.0 drops its client but keeps the socket open (F0154).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "viem/ipc-resync | ipc | stray closing brace | valid frames follow | the peer writes a stray closing brace before its first reply": "F0152",
  "viem/ipc-resync | ipc | stray closing brace | chunk starts inside a payload | the peer writes a stray closing brace before its first reply, and splits that reply inside a value":
    "F0152",
  "viem/ws-resync | websocket | frame that is not JSON | valid frames follow | the peer sends a frame that is not JSON before its first reply": "F0154",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
