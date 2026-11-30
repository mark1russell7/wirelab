/**
 * The probe of C007: each call settles in its limit, also when its request drops or its connection ends. The probe
 * starts each case in a new worker, and the scenario waits for the call until the limit.
 */
import type { Verdict } from "../outcome.ts";
import { runScenario, type ScenarioRun } from "../scenario-run.ts";
import type { SettleTarget } from "../targets/target.ts";
import { caseProblems } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C007";

/** The time in ms that a worker waits after its scenario, before it gives its report. */
const SETTLE_MS = 100;

/** This function is the oracle of C007: the call resolved or rejected in its limit. */
export function settleVerdict(run: ScenarioRun): Verdict {
  if (run.report.fault !== undefined || run.report.outcome === undefined) return "inconclusive";
  return run.report.outcome.settled ? "pass" : "fail";
}

/** This function gives the text of a result. */
export function settleText(run: ScenarioRun): string {
  if (run.report.fault !== undefined) return run.report.fault;
  if (run.report.outcome === undefined) return "no outcome";
  return `${run.report.outcome.settled ? "settled" : "pending"} (${run.report.outcome.outcome})`;
}

/** The result of one case. */
export interface SettleResult {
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
export function settleCaseProblems(targets: readonly SettleTarget[]): string[] {
  const cases = targets.flatMap((target) =>
    target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { call: one.call, cause: one.cause, phase: one.phase } })),
  );
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runSettleProbe(targets: readonly SettleTarget[]): Promise<SettleResult[]> {
  const results: SettleResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const run = await runScenario(target.module, one.scenario, { settleMs: SETTLE_MS });
      results.push({
        class: CLASS_ID,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: "the call resolves or rejects in its limit",
        verdict: settleVerdict(run),
        outcome: settleText(run),
      });
    }
  }
  return results;
}
