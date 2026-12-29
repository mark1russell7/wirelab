/**
 * The probe of C013: a call or a peer event during a transition gives the result of the lifecycle model. Each cell of a
 * target is a call in a phase. At the end of the cell, the model gives the state of the client and the number of its
 * sessions on the peer. For a cell with a send, it also gives the delivery of the send. A dropped, doubled or undone
 * action changes one of them.
 *
 * The random sequences of a target make calls, peer events and pauses in a random order. Thus a call can come in each
 * phase, also in phases that no cell has. After each step, the client settles and the model gives its state.
 */
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { seedOf } from "@mark1russell7/rigor-generators";
import { asyncStep, runModelAsync } from "@mark1russell7/rigor-testkit/model";
import { countOf, errorMessage } from "@mark1russell7/text";
import fc from "fast-check";
import { CellLimitError, limitCell } from "../cell-limit.ts";
import type { LifecycleCell, LifecycleDriver, LifecycleObservation, LifecycleTarget } from "../targets/target.ts";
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
 *
 * A close packet of the peer ends the client and its session. An abort ends the client and each of its sessions, as a
 * close does. A subscribe opens the client with one session, also when the first connect fails and a retry connects.
 *
 * When the peer closes the probe transport of an upgrade, the client stays open on its old transport. Thus a send after
 * the close reaches the peer.
 */
export const LIFECYCLE_MODEL: readonly LifecycleRule[] = [
  { call: "close", phases: ["connecting", "handshake", "open", "backoff"], expect: { state: "closed", peerSessions: 0 } },
  { call: "connect", phases: ["connecting", "handshake", "closing", "after-close"], expect: { state: "open", peerSessions: 1 } },
  { call: "reconnect", phases: ["open", "backoff"], expect: { state: "open", peerSessions: 1 } },
  { call: "peer close packet", phases: ["open"], expect: { state: "closed", peerSessions: 0 } },
  { call: "abort", phases: ["connecting", "handshake", "open"], expect: { state: "closed", peerSessions: 0 } },
  { call: "subscribe", phases: ["handshake", "open", "after-close"], expect: { state: "open", peerSessions: 1 } },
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

/** One known fail: a cell that fails on the version of the rig. */
export interface KnownLifecycleFail {
  /** The findings of the cell. */
  readonly findings: readonly string[];
  /** What the rig sees at the end of the cell. The gate compares its text with the outcome of the cell. */
  readonly sees: LifecycleObservation;
}

/**
 * The known fails, by the line of the cell. Each known fail pins its observation, not only its verdict. A cell has
 * many observations that are not the observation of the model. Thus a fail with a different observation is a
 * different result, and the gate refuses it.
 *
 * The observations come from the reports of the suite in CI. The base build of each arm gives the same observations.
 */
export const KNOWN_LIFECYCLE_FAILS: Readonly<Record<string, KnownLifecycleFail>> = {
  "partysocket/ws | reconnect() of an open socket whose shouldReconnectOnClose refuses the code 1000": { findings: ["F0039"], sees: { state: "closed", peerSessions: 0 } },
  "partysocket/ws | reconnect() during a backoff wait of 10 s": { findings: ["F0048"], sees: { state: "closed", peerSessions: 0 } },
  "socket.io-client/namespace | connect() while the CONNECT of the namespace waits for its reply": { findings: ["F0057"], sees: { state: "open", peerSessions: 2 } },
  "socket.io-client/namespace | disconnect() while the CONNECT of the namespace waits for its reply": { findings: ["F0058"], sees: { state: "closed", peerSessions: 1 } },
  "engine.io-client/socket | close() while the handshake request of polling waits for its reply": { findings: ["F0034"], sees: { state: "closed", peerSessions: 1 } },
  "engine.io-client/socket | close() in the upgrade listener of a socket that upgrades to WebSocket": { findings: ["F0036"], sees: { state: "closed", peerSessions: 1 } },
  "engine.io-client/socket | a close packet of the peer on WebSocket": { findings: ["F0035"], sees: { state: "open", peerSessions: 0 } },
  "engine.io-client/socket | a reset of the probe WebSocket after its pong, while polling pauses, then a send": { findings: ["F0238"], sees: { state: "open", peerSessions: 1, delivered: false } },
  "engine.io-client/socket | a close frame of the probe WebSocket after its pong, while polling pauses, then a send": { findings: ["F0238"], sees: { state: "open", peerSessions: 1, delivered: false } },
  "realtime-js/client | connect() while disconnect() closes the socket": { findings: ["F0016"], sees: { state: "closed", peerSessions: 0 } },
  "sockjs-client/page | close() while xhr-streaming waits for the load of the page": { findings: ["F0095"], sees: { state: "closed", peerSessions: 1 } },
  "tus-js-client/upload | abort(true) after start(), before the first request": { findings: ["F0190"], sees: { state: "open", peerSessions: 1 } },
  "tus-js-client-next/upload | abort(true) after start(), before the first request": { findings: ["F0190"], sees: { state: "open", peerSessions: 1 } },
  "aws-amplify/realtime | a subscription whose first WebSocket gets no connection_ack in 15 s, and whose retry WebSocket gets it": { findings: ["F0217", "F0218"], sees: { state: "closed", peerSessions: 2 } },
  "aws-amplify-c08112f/realtime | a subscription whose first WebSocket gets no connection_ack in 15 s, and whose retry WebSocket gets it": { findings: ["F0217"], sees: { state: "open", peerSessions: 2 } },
  "connect-node/session | abort() while the manager checks its session with a PING before a request": { findings: ["F0277"], sees: { state: "open", peerSessions: 1 } },
};

/** This function gives one line for a cell or a result: the target and the detail. */
export const lifecycleLine = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives one line for a result with its outcome: the line of its cell, and the text of its outcome. */
export const lifecycleOutcomeLine = (one: { readonly target: string; readonly detail: string; readonly outcome: string }): string =>
  `${lifecycleLine(one)}: ${one.outcome}`;

/** This function gives the fail line of each known fail of `targets`, in the order of the cells. */
export function knownLifecycleFails(targets: readonly LifecycleTarget[]): string[] {
  return targets.flatMap((target) =>
    target.cells.flatMap((cell) => {
      const known = KNOWN_LIFECYCLE_FAILS[lifecycleLine({ target: target.id, detail: cell.detail })];
      return known === undefined ? [] : [lifecycleOutcomeLine({ target: target.id, detail: cell.detail, outcome: observationText(known.sees) })];
    }),
  );
}

/** This function gives each result of `results` that is not a verdict of the target: an error of the setup, or a control that fails. */
export function lifecycleRigProblems(results: readonly LifecycleResult[]): string[] {
  return results.filter((one) => one.verdict === "inconclusive" || (one.control && one.verdict !== "pass")).map(lifecycleOutcomeLine);
}

/** This function gives the fail line of each fail of `results`: the line of the cell, and the text of the outcome. */
export const lifecycleFailLines = (results: readonly LifecycleResult[]): string[] => results.filter((one) => one.verdict === "fail").map(lifecycleOutcomeLine);

/** This function starts each cell of each target, one cell at a time, and gives each result. A throw is inconclusive, but the limit of a cell stops the probe. */
export async function runLifecycleProbe(targets: readonly LifecycleTarget[]): Promise<LifecycleResult[]> {
  const results: LifecycleResult[] = [];
  for (const target of targets) {
    for (const cell of target.cells) {
      const expected = modelOf(cell);
      if (expected === undefined) continue;
      const base = { class: CLASS_ID, target: target.id, package: target.package, version: target.version, detail: cell.detail, control: cell.control === true };
      try {
        const observed = await limitCell({ class: CLASS_ID, line: lifecycleLine({ target: target.id, detail: cell.detail }) }, () => target.run(cell));
        results.push({ ...base, expected: observationText(expected), verdict: sameAsModel(observed, expected), outcome: observationText(observed) });
      } catch (error) {
        // The work of a cell after its limit does not stop, so no cell starts after it.
        if (error instanceof CellLimitError) throw error;
        results.push({ ...base, expected: observationText(expected), verdict: "inconclusive", outcome: `error: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }
  return results;
}

/** One item of a sequence: a call or a peer event, or a pause in milliseconds. A pause of 0 waits for one turn of the event loop. */
export type SequenceItem = { readonly call: string } | { readonly pause: number };

/** The pauses of a sequence, in milliseconds. They put the next call in a transition of each target. */
export const PAUSES: readonly number[] = [0, 10, 50, 200];

/** The maximum time in milliseconds for the client to agree with the model after the items of a step, when the target gives no `settleMs`. */
const SETTLE_LIMIT = 1_500;

/** The time in milliseconds of unbroken agreement with the model that ends a settle. */
const HOLD = 200;

/** The time in milliseconds between two reads of a settle. */
const SETTLE_EVERY = 20;

/** This function gives the text of an item of a sequence. */
export const itemText = (item: SequenceItem): string => ("call" in item ? item.call : `pause ${String(item.pause)} ms`);

/** This function gives the rule of `call` in a sequence: the first rule of the call with no delivery. */
const sequenceRule = (call: string): LifecycleRule | undefined => LIFECYCLE_MODEL.find((one) => one.call === call && one.expect.delivered === undefined);

/**
 * This function gives the observation of the model after `calls`, from an open client with one session. Each call sets the
 * state and the sessions of its rule, in each phase. A call with no rule gives an error.
 */
export function modelAfter(calls: readonly string[]): LifecycleObservation {
  let observation: LifecycleObservation = { state: "open", peerSessions: 1 };
  for (const call of calls) {
    const rule = sequenceRule(call);
    if (rule === undefined) throw new Error(`The model has no rule for the call "${call}" in a sequence.`);
    observation = { state: rule.expect.state, peerSessions: rule.expect.peerSessions };
  }
  return observation;
}

/** This function gives each problem of the sequences of `targets`: a call outside the catalog, or a call outside the model. */
export function sequenceProblems(targets: readonly LifecycleTarget[]): string[] {
  const cases = targets.flatMap((target) => (target.sequence?.calls ?? []).map((call) => ({ class: CLASS_ID, target: target.id, dims: { call } })));
  const problems = caseProblems(
    cases,
    targets.map((target) => target.id),
  );
  for (const target of targets) {
    for (const call of target.sequence?.calls ?? []) {
      if (sequenceRule(call) === undefined) problems.push(`${target.id}: the model has no rule for "${call}" in a sequence.`);
    }
  }
  return problems;
}

/** A difference from the model in a sequence. The probe gives the verdict fail for it. */
class SequenceMismatch extends Error {}

/**
 * This function waits until the observation of `driver` agrees with `expected` for `hold` milliseconds with no break. A
 * read that does not agree starts the wait again. The agreement starts in `limit` milliseconds at most. The function gives
 * the last observation.
 *
 * An agreement at once is not sufficient. The first read after the calls can come before the client acts on them (W26-R45).
 * For example, the cached observation of a closed client agrees with a close. Then the client opens 10 ms later.
 */
export async function settled(driver: LifecycleDriver, expected: LifecycleObservation, limit: number, hold: number = HOLD, every: number = SETTLE_EVERY): Promise<LifecycleObservation> {
  let since: number | undefined;
  for (let waited = 0; waited <= limit + hold; waited += every) {
    const observation = driver.observe();
    if (sameAsModel(observation, expected) !== "pass") since = undefined;
    else if (waited - (since ??= waited) >= hold) return observation;
    if (since === undefined && waited >= limit) return observation;
    await delay(every);
  }
  return driver.observe();
}

/**
 * This function makes the items of one step. Then it compares the settled client with the model. A call that throws and a
 * difference from the model give a `SequenceMismatch`.
 */
async function runItems(driver: LifecycleDriver, calls: string[], items: readonly SequenceItem[], limit: number): Promise<void> {
  for (const item of items) {
    if ("pause" in item) {
      await (item.pause === 0 ? turn() : delay(item.pause));
      continue;
    }
    calls.push(item.call);
    try {
      driver.call(item.call);
    } catch (error) {
      throw new SequenceMismatch(`${item.call} threw: ${errorMessage(error)}`);
    }
  }
  const expected = modelAfter(calls);
  const observed = await settled(driver, expected, limit);
  if (sameAsModel(observed, expected) !== "pass") throw new SequenceMismatch(`expected ${observationText(expected)}, observed ${observationText(observed)}`);
}

/** The limits of the random sequences of each target. */
export interface SequenceOptions {
  /** The number of sequences. The default is 12. */
  readonly numRuns?: number;
  /** The maximum number of steps of a sequence. Each step is 1 to 4 items, then a settle. The default is 4. */
  readonly maxSteps?: number;
  /** The time in milliseconds for the sequences and the shrink of one target. The default is 60 000. */
  readonly timeLimit?: number;
}

/** This function gives the shortest failed sequence from the message of `fast-check`, or the full message. */
const counterexampleOf = (error: unknown): string => /Counterexample: (.*)/.exec(errorMessage(error))?.[1] ?? errorMessage(error);

/**
 * This function gives random sequences of calls, peer events and pauses to each target. After the items of each step, the
 * client settles and the probe compares it with the model. The seed of a target comes from its id. A fail gives the
 * shortest sequence that fails. An error of the setup is inconclusive. The probe skips a target with no sequences.
 */
export async function runSequenceProbe(targets: readonly LifecycleTarget[], options: SequenceOptions = {}): Promise<LifecycleResult[]> {
  const results: LifecycleResult[] = [];
  for (const target of targets) {
    const { sequence } = target;
    if (sequence === undefined) continue;
    const base = {
      class: CLASS_ID,
      target: target.id,
      package: target.package,
      version: target.version,
      detail: `random sequences: ${sequence.detail}`,
      control: false,
      expected: "after each step, the state and the sessions that the model gives for the calls before it",
    };
    const item: fc.Arbitrary<SequenceItem> = fc.oneof(
      fc.constantFrom(...sequence.calls).map((call): SequenceItem => ({ call })),
      fc.constantFrom(...PAUSES).map((pause): SequenceItem => ({ pause })),
    );
    const steps = fc
      .array(item, { minLength: 1, maxLength: 4 })
      .map((items) => asyncStep<LifecycleDriver, string[]>(`${items.map(itemText).join(", ")}, settle`, (driver, calls) => runItems(driver, calls, items, sequence.settleMs ?? SETTLE_LIMIT)));
    let runs = 0;
    try {
      await runModelAsync<LifecycleDriver, string[]>({
        create: async () => {
          runs += 1;
          return { sut: await sequence.open(), model: [] };
        },
        steps,
        check: () => undefined,
        dispose: (driver) => driver.dispose(),
        maxSteps: options.maxSteps ?? 4,
        numRuns: options.numRuns ?? 12,
        parameters: { seed: seedOf(`${CLASS_ID} ${target.id}`), interruptAfterTimeLimit: options.timeLimit ?? 60_000 },
      });
      results.push({ ...base, verdict: "pass", outcome: `${countOf(runs, "sequence")} agree with the model` });
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (cause instanceof SequenceMismatch) results.push({ ...base, verdict: "fail", outcome: `${counterexampleOf(error)}: ${cause.message}` });
      else results.push({ ...base, verdict: "inconclusive", outcome: `error: ${errorMessage(cause ?? error)}` });
    }
  }
  return results;
}

/**
 * This function gives the steps of the text of a failed sequence, for example `close, settle, subscribe, close, settle`.
 * Each `settle` ends a step. A text that does not end with `settle` gives an error.
 */
export function parseSequence(text: string): SequenceItem[][] {
  const steps: SequenceItem[][] = [];
  let step: SequenceItem[] = [];
  for (const word of text.split(",").map((one) => one.trim())) {
    if (word === "settle") {
      if (step.length === 0) throw new Error(`The sequence "${text}" has a step with no items.`);
      steps.push(step);
      step = [];
      continue;
    }
    const pause = /^pause (\d+) ms$/.exec(word);
    step.push(pause?.[1] === undefined ? { call: word } : { pause: Number(pause[1]) });
  }
  if (step.length > 0 || steps.length === 0) throw new Error(`The sequence "${text}" does not end with settle.`);
  return steps;
}

/** One change of the observation of a client in a trace: the time in ms after the items of its step. */
export interface TraceChange {
  readonly atMs: number;
  readonly observation: string;
}

/** The trace of one step of a sequence. */
export interface StepTrace {
  /** The text of the items of the step. */
  readonly step: string;
  /** The observation that the model gives after the step. */
  readonly expected: string;
  /** Each change of the observation, from the end of the items to the end of the trace. */
  readonly changes: readonly TraceChange[];
  /** The time in ms of the last change. The client agrees with the model from then to the end. It is -1 when the client does not agree at the end. */
  readonly settledMs: number;
}

/**
 * This function gives the time of the last change of `changes`, when the last observation is `expected`. It gives -1
 * when the last observation is another observation or when `changes` is empty.
 */
export function settleTime(changes: readonly TraceChange[], expected: string): number {
  const last = changes.at(-1);
  return last?.observation === expected ? last.atMs : -1;
}

/** The traces of one sequence on one target. */
export interface SequenceTrace {
  readonly class: string;
  readonly target: string;
  readonly package: string;
  readonly version: string;
  readonly sequence: string;
  /** The traces of each run: one trace for each step. */
  readonly runs: readonly (readonly StepTrace[])[];
  /** The error of a run that did not open or that failed, or no value. */
  readonly error?: string;
}

/** The limits of a trace. */
export interface TraceOptions {
  /** The number of runs. The default is 5. */
  readonly runs?: number;
  /** The time in ms that the trace watches the client after the items of each step. The default is 6 000. */
  readonly watchMs?: number;
  /** The time in ms between two reads of the observation. The default is 10. */
  readonly everyMs?: number;
}

/** This function makes the items of one step on `driver`. Each call goes into `calls`. */
async function makeItems(driver: LifecycleDriver, calls: string[], items: readonly SequenceItem[]): Promise<void> {
  for (const item of items) {
    if ("pause" in item) await (item.pause === 0 ? turn() : delay(item.pause));
    else {
      calls.push(item.call);
      driver.call(item.call);
    }
  }
}

/**
 * This function replays the failed sequence `text` on `target`. After the items of each step, it watches the client for
 * a fixed time and records each change of the observation. A trace shows a client that agrees with the model for a short
 * time and changes later. It also shows the time from the calls to the agreement. A target with no driver gives an error.
 */
export async function traceSequence(target: LifecycleTarget, text: string, options: TraceOptions = {}): Promise<SequenceTrace> {
  const { sequence } = target;
  const base = { class: CLASS_ID, target: target.id, package: target.package, version: target.version, sequence: text };
  if (sequence === undefined) return { ...base, runs: [], error: "The target has no sequence driver." };
  const steps = parseSequence(text);
  const watchMs = options.watchMs ?? 6_000;
  const everyMs = options.everyMs ?? 10;
  const runs: StepTrace[][] = [];
  for (let run = 0; run < (options.runs ?? 5); run += 1) {
    let driver: LifecycleDriver | undefined;
    try {
      driver = await sequence.open();
      const calls: string[] = [];
      const traces: StepTrace[] = [];
      for (const items of steps) {
        await makeItems(driver, calls, items);
        const start = performance.now();
        const expected = observationText(modelAfter(calls));
        const changes: TraceChange[] = [];
        let last = "";
        for (let atMs = 0; atMs <= watchMs; atMs = performance.now() - start) {
          const observation = observationText(driver.observe());
          if (observation !== last) changes.push({ atMs: Math.round(atMs), observation });
          last = observation;
          await delay(everyMs);
        }
        traces.push({ step: items.map(itemText).join(", "), expected, changes, settledMs: settleTime(changes, expected) });
      }
      runs.push(traces);
    } catch (error) {
      return { ...base, runs, error: `run ${String(run + 1)}: ${errorMessage(error)}` };
    } finally {
      await driver?.dispose();
    }
  }
  return { ...base, runs };
}
