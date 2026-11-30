/**
 * The probe of C013: a call or a peer event during a transition gives the result of the lifecycle model. Each cell of a
 * target is a call in a phase. At the end of the cell, the model gives the state of the client and the number of its
 * sessions on the peer. For a cell with a send, it also gives the delivery of the send. A dropped, doubled or undone
 * action changes one of them.
 */
import { countOf } from "@mark1russell7/text";
import type { LifecycleCell, LifecycleObservation, LifecycleTarget } from "../targets/target.ts";
import type { Verdict } from "../outcome.ts";
import { caseProblems } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C013";

/** One rule of the lifecycle model: the observation of a call in each of its phases. */
export interface LifecycleRule {
  readonly call: string;
  readonly phases: readonly string[];
  readonly expect: LifecycleObservation;
}

/**
 * The lifecycle model. A close ends the client and each of its sessions, in each phase before the end. A connect
 * during the connect or the handshake makes no second session. A connect during or after a close opens the client
 * again with one session. A reconnect opens the client again at once, with one session, also during a backoff wait.
 * A close packet of the peer ends the client and its session.
 *
 * When the peer closes the probe transport of an upgrade, the client stays open on its old transport. Thus a send after
 * the close reaches the peer.
 */
export const LIFECYCLE_MODEL: readonly LifecycleRule[] = [
  { call: "close", phases: ["connecting", "handshake", "open", "backoff"], expect: { state: "closed", peerSessions: 0 } },
  { call: "connect", phases: ["connecting", "handshake", "closing", "after-close"], expect: { state: "open", peerSessions: 1 } },
  { call: "reconnect", phases: ["open", "backoff"], expect: { state: "open", peerSessions: 1 } },
  { call: "peer close packet", phases: ["open"], expect: { state: "closed", peerSessions: 0 } },
  { call: "peer transport close", phases: ["upgrade"], expect: { state: "open", peerSessions: 1, delivered: true } },
];

/** This function gives the observation of the model for `cell`, or undefined when the model has no rule for it. */
export function modelOf(cell: Pick<LifecycleCell, "call" | "phase">): LifecycleObservation | undefined {
  return LIFECYCLE_MODEL.find((rule) => rule.call === cell.call && rule.phases.includes(cell.phase))?.expect;
}

/** This function gives the text of an observation. */
export const observationText = (one: LifecycleObservation): string =>
  `state ${one.state}, ${countOf(one.peerSessions, "session")} on the peer${one.delivered === undefined ? "" : one.delivered ? ", the send reached the peer" : ", the send did not reach the peer"}`;

/** This function is the oracle of C013: the observation equals the model. A model with no delivery does not compare it. */
export function sameAsModel(observed: LifecycleObservation, expected: LifecycleObservation): Verdict {
  const delivery = expected.delivered === undefined || observed.delivered === expected.delivered;
  return observed.state === expected.state && observed.peerSessions === expected.peerSessions && delivery ? "pass" : "fail";
}

/** The result of one cell. */
export interface LifecycleResult {
  readonly class: string;
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly detail: string;
  readonly control: boolean;
  readonly expected: string;
  readonly verdict: Verdict;
  readonly outcome: string;
}

/** This function gives each problem of the cells of `targets`: a value outside the catalog, or a cell outside the model. */
export function cellProblems(targets: readonly LifecycleTarget[]): string[] {
  const cases = targets.flatMap((target) => target.cells.map((cell) => ({ class: CLASS_ID, target: target.id, dims: { call: cell.call, phase: cell.phase } })));
  const problems = caseProblems(
    cases,
    targets.map((target) => target.id),
  );
  for (const target of targets) {
    for (const cell of target.cells) {
      if (modelOf(cell) === undefined) problems.push(`${target.id}: the model has no rule for "${cell.call}" in "${cell.phase}".`);
    }
  }
  return problems;
}

/** This function starts each cell of each target, one cell at a time, and gives each result. A throw is inconclusive. */
export async function runLifecycleProbe(targets: readonly LifecycleTarget[]): Promise<LifecycleResult[]> {
  const results: LifecycleResult[] = [];
  for (const target of targets) {
    for (const cell of target.cells) {
      const expected = modelOf(cell);
      if (expected === undefined) continue;
      const base = { class: CLASS_ID, target: target.id, package: target.package, version: target.version, detail: cell.detail, control: cell.control === true };
      try {
        const observed = await target.run(cell);
        results.push({ ...base, expected: observationText(expected), verdict: sameAsModel(observed, expected), outcome: observationText(observed) });
      } catch (error) {
        results.push({ ...base, expected: observationText(expected), verdict: "inconclusive", outcome: `error: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }
  return results;
}
