/**
 * The probe of C004: when close, end or a failure resolves, the library has no active timer. The probe starts each
 * case in a new worker that does not stop itself. A worker with no handle of the library ends at once. A scenario can
 * also count the runs of a timer callback after the failure that must clear the timer.
 */
import type { Verdict } from "../outcome.ts";
import { runScenario, type ScenarioRun } from "../scenario-run.ts";
import type { DrainTarget } from "../targets/target.ts";
import { caseProblems, replyLine } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C004";

/** The time in ms that a worker waits after its scenario, before it gives its report. */
const SETTLE_MS = 300;

/**
 * The time in ms after the report in which the worker must end. Each timer of a scenario of a fault is 4 s or longer,
 * so a stayed timer keeps the worker alive past this limit.
 */
export const DRAIN_MS = 1_500;

/**
 * This function is the oracle of C004. The trigger resolved, and no timer callback started after the failure. Then
 * the worker ended in `DRAIN_MS` after its report.
 */
export function drainVerdict(run: ScenarioRun): Verdict {
  if (run.report.fault !== undefined || run.report.outcome?.settled !== true) return "inconclusive";
  if ((run.report.outcome.lateCallbacks ?? 0) > 0) return "fail";
  return run.exitMs === undefined ? "fail" : "pass";
}

/** This function gives the text of a result. */
export function drainText(run: ScenarioRun): string {
  if (run.report.fault !== undefined) return run.report.fault;
  const late = run.report.outcome?.lateCallbacks ?? 0;
  const runs = late > 0 ? `, ${String(late)} late runs of a timer callback` : "";
  const outcome = `${run.report.outcome?.settled === true ? "settled" : "not settled"} (${run.report.outcome?.outcome ?? "no outcome"})${runs}`;
  if (run.exitMs !== undefined) return `${outcome}, the worker ended ${String(run.exitMs)} ms after the report`;
  return `${outcome}, the worker was alive ${String(DRAIN_MS)} ms after the report, with ${run.report.resources.join(", ") || "no resource"}`;
}

/** The result of one case. */
export interface DrainResult {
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

/** This function gives each problem of the cases of `targets`: a value outside the catalog. */
export function drainCaseProblems(targets: readonly DrainTarget[]): string[] {
  const cases = targets.flatMap((target) =>
    target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { phase: one.phase, timer: one.timer, trigger: one.trigger } })),
  );
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/**
 * The finding of each case that fails on the version of the rig, by the line of the case. In F0068, F0096 and F0224, the
 * scenario counts the late runs of a timer callback.
 */
export const KNOWN_DRAIN_FAILS: Readonly<Record<string, string>> = {
  "realtime-js/timers | httpSend with a fetch that rejects": "F0019",
  "realtime-js/timers | disconnect() after an open socket": "F0015",
  "partysocket/backoff | close() after the error of a refused upgrade": "F0049",
  "sockjs-client/timers | close() while xhr-streaming connects": "F0098",
  "pusher-js/reconnect | disconnect() while the client waits to reconnect after the close code 4100": "F0078",
  "stompjs/connect | deactivate() before CONNECTED, with a connectionTimeout of 5 s": "F0226",
  "stompjs/heartbeat | heartbeat lost, and the peer stops reading": "F0224",
  "sockjs-client/fallback | websocket fails after 1 s, xhr-polling opens after 1.5 s": "F0096",
  "sockjs-client/info | close() before the timer that starts the request of /info": "F0068",
};

/** This function gives one line for a case or a result: the target and the detail. */
export const drainLine = (one: { readonly target: string; readonly detail: string }): string => `${one.target} | ${one.detail}`;

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownDrainFails(targets: readonly DrainTarget[]): string[] {
  return targets
    .flatMap((target) => target.cases.map((one) => drainLine({ target: target.id, detail: one.detail })))
    .filter((one) => KNOWN_DRAIN_FAILS[one] !== undefined);
}

/** This function gives each result of `results` that is not a verdict of the target: a fault of the rig, or a control that fails. */
export function drainRigProblems(results: readonly DrainResult[]): string[] {
  return results.filter((one) => one.verdict === "inconclusive" || (one.control && one.verdict !== "pass")).map((one) => `${drainLine(one)}: ${one.outcome}`);
}

/** This function gives the line of each fail of `results`. */
export const drainFailLines = (results: readonly DrainResult[]): string[] => results.filter((one) => one.verdict === "fail").map(drainLine);

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runDrainProbe(targets: readonly DrainTarget[]): Promise<DrainResult[]> {
  const results: DrainResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const run = await runScenario(target.module, one.scenario, { cell: { class: CLASS_ID, line: replyLine({ target: target.id, detail: one.detail }) }, settleMs: SETTLE_MS, drainMs: DRAIN_MS });
      results.push({
        class: CLASS_ID,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: `settled, no late timer callback, the worker ends in ${String(DRAIN_MS)} ms`,
        verdict: drainVerdict(run),
        outcome: drainText(run),
      });
    }
  }
  return results;
}
