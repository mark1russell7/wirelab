/**
 * The probe of C004: when close, end or a failure resolves, the library has no active timer. The probe starts each
 * case in a new worker that does not stop itself. A worker with no handle of the library ends at once. A scenario can
 * also count the runs of a timer callback after the failure that must clear the timer.
 */
import type { Verdict } from "../outcome.ts";
import { runScenario, type ScenarioRun } from "../scenario-run.ts";
import type { DrainTarget } from "../targets/target.ts";
import { caseProblems } from "./replies.ts";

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

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runDrainProbe(targets: readonly DrainTarget[]): Promise<DrainResult[]> {
  const results: DrainResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const run = await runScenario(target.module, one.scenario, { settleMs: SETTLE_MS, drainMs: DRAIN_MS });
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
