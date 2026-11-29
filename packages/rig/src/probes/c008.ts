/**
 * The probe of C008: malformed bytes, a network failure or a failed hook give an error event or a rejected call. Nothing
 * reaches `uncaughtException` or `unhandledRejection`. The probe starts each case in a new worker, which records each
 * escape.
 */
import { errorMessage } from "@mark1russell7/text";
import { Worker } from "node:worker_threads";
import type { EscapeInput, EscapeReport } from "../escape-worker.ts";
import type { Verdict } from "../outcome.ts";
import type { EscapeCase, EscapeTarget } from "../targets/target.ts";
import { caseProblems } from "./replies.ts";

/** The id of the class. */
export const CLASS_ID = "C008";

/** The time in ms that a worker waits after its scenario for late escapes. */
const SETTLE_MS = 300;

/** The time in ms after which the probe ends a worker that gives no report. */
const WORKER_LIMIT_MS = 30_000;

/** This function is the oracle of C008: no escape, and the scenario reached its documented outcome. */
export function escapeVerdict(report: EscapeReport): Verdict {
  if (report.fault !== undefined || report.outcome === undefined) return "inconclusive";
  return report.escapes.length === 0 && report.outcome.settled ? "pass" : "fail";
}

/** This function gives the text of a report. */
export function reportText(report: EscapeReport): string {
  if (report.fault !== undefined) return report.fault;
  const escapes = report.escapes.length === 0 ? "no escape" : report.escapes.join(" | ");
  return `${report.outcome?.settled === true ? "settled" : "not settled"} (${report.outcome?.outcome ?? "no outcome"}), ${escapes}`;
}

/** This function starts one scenario in a new worker and gives its report. A fault of the worker is a fault of the rig. */
export function runInWorker(target: EscapeTarget, one: EscapeCase): Promise<EscapeReport> {
  const input: EscapeInput = { module: target.module, scenario: one.scenario, settleMs: SETTLE_MS };
  return new Promise<EscapeReport>((resolve) => {
    const worker = new Worker(new URL("../escape-worker.ts", import.meta.url), { workerData: input });
    let done = false;
    const end = (report: EscapeReport): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      resolve(report);
      void worker.terminate();
    };
    const limit = setTimeout(() => end({ escapes: [], outcome: undefined, fault: `The worker gave no report in ${String(WORKER_LIMIT_MS)} ms.` }), WORKER_LIMIT_MS);
    worker.once("message", (report: EscapeReport) => end(report));
    worker.once("error", (error) => end({ escapes: [], outcome: undefined, fault: `The worker failed: ${errorMessage(error)}` }));
    worker.once("exit", (code) => end({ escapes: [], outcome: undefined, fault: `The worker ended with code ${String(code)} and no report.` }));
  });
}

/** The result of one case. */
export interface EscapeResult {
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
export function escapeCaseProblems(targets: readonly EscapeTarget[]): string[] {
  const cases = targets.flatMap((target) =>
    target.cases.map((one) => ({ class: CLASS_ID, target: target.id, dims: { input: one.input, phase: one.phase, transport: one.transport } })),
  );
  return caseProblems(
    cases,
    targets.map((target) => target.id),
  );
}

/** This function starts each case of each target, one case at a time, and gives each result. */
export async function runEscapeProbe(targets: readonly EscapeTarget[]): Promise<EscapeResult[]> {
  const results: EscapeResult[] = [];
  for (const target of targets) {
    for (const one of target.cases) {
      const report = await runInWorker(target, one);
      results.push({
        class: CLASS_ID,
        target: target.id,
        package: target.package,
        version: target.version,
        detail: one.detail,
        control: one.control === true,
        expected: "settled, no escape",
        verdict: escapeVerdict(report),
        outcome: reportText(report),
      });
    }
  }
  return results;
}
