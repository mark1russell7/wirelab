/**
 * The parent side of the scenario probes. It starts one scenario in a new worker and gives the report of the worker.
 * In the drain mode, it also measures the time from the report to the exit of the worker.
 */
import { errorMessage } from "@mark1russell7/text";
import { basename } from "node:path";
import { Worker } from "node:worker_threads";
import { CellLimitError, cellLimitText, limitCell, SCENARIO_LIMIT_MS, type Cell } from "./cell-limit.ts";
import { containerRouteOf, wireRungOf } from "./peer-route.ts";
import type { ScenarioInput, ScenarioReport } from "./scenario-worker.ts";

/** The time in ms after which the runner ends a worker that gives no report. */
const WORKER_LIMIT_MS = 30_000;

/** The options of one scenario. */
export interface ScenarioOptions {
  /** The cell of the scenario, for the error of its limit. Without it, the error names the module and the scenario. */
  readonly cell?: Cell;
  /** The limit in ms of the scenario in its worker, at a rung with a fault proxy. The default is `SCENARIO_LIMIT_MS`. */
  readonly limitMs?: number;
  /** The time in ms that the worker waits after the scenario for late escapes. */
  readonly settleMs: number;
  /** In the drain mode, the time in ms that the runner waits for the exit of the worker after its report. */
  readonly drainMs?: number;
}

/** The result of one scenario. */
export interface ScenarioRun {
  readonly report: ScenarioReport;
  /** In the drain mode, the time in ms from the report to the exit, or undefined when the worker stays alive past `drainMs`. */
  readonly exitMs: number | undefined;
}

/** This function gives the report of a fault of the rig. */
const faultReport = (fault: string): ScenarioReport => ({ escapes: [], outcome: undefined, fault, resources: [] });

/**
 * This function starts the scenario `scenario` of the module `module` in a new worker and gives its result. At a rung
 * with a fault proxy, a scenario that ends at a limit throws a `CellLimitError`. At the rung `process`, a worker with no
 * report gives a report with a fault.
 */
export function runScenario(module: string, scenario: string, options: ScenarioOptions): Promise<ScenarioRun> {
  const cell = options.cell ?? { class: "scenario", line: `${basename(module)} | ${scenario}` };
  return limitCell(cell, () => runWorker(module, scenario, cell, options));
}

/** This function gives the result of one worker, as `runScenario` tells. */
function runWorker(module: string, scenario: string, cell: Cell, options: ScenarioOptions): Promise<ScenarioRun> {
  const drain = options.drainMs !== undefined;
  const input: ScenarioInput = { module, scenario, settleMs: options.settleMs, drain, cell, limitMs: options.limitMs ?? SCENARIO_LIMIT_MS };
  return new Promise<ScenarioRun>((resolve, reject) => {
    const worker = new Worker(new URL("./scenario-worker.ts", import.meta.url), { workerData: input });
    let report: ScenarioReport | undefined;
    let reportAt = 0;
    let done = false;
    let drainLimit: NodeJS.Timeout | undefined;
    const end = (run: ScenarioRun): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearTimeout(drainLimit);
      // The result goes out after the worker stops. Thus the peer of the worker stops before the next scenario starts.
      // At the rung `container`, the peer of each worker has a pair of ports of its own (`src/peer-route.ts`).
      const settle = (): void => (run.report.limit === undefined ? resolve(run) : reject(new CellLimitError(run.report.limit)));
      worker.terminate().then(settle, settle);
    };
    const limit = setTimeout(() => {
      const report = faultReport(`The worker gave no report in ${String(WORKER_LIMIT_MS)} ms.`);
      // A worker that is alive gives its report before this limit. Only the worker knows the events of its sockets.
      const text = cellLimitText(cell, wireRungOf(), WORKER_LIMIT_MS, "Its worker gave no report, so the last events are not known.");
      end({ report: containerRouteOf(process.env) === undefined ? report : { ...report, limit: text }, exitMs: undefined });
    }, WORKER_LIMIT_MS);
    worker.once("message", (message: ScenarioReport) => {
      report = message;
      reportAt = performance.now();
      clearTimeout(limit);
      if (!drain) end({ report: message, exitMs: undefined });
      else drainLimit = setTimeout(() => end({ report: message, exitMs: undefined }), options.drainMs);
    });
    worker.once("error", (error) => end({ report: faultReport(`The worker failed: ${errorMessage(error)}`), exitMs: undefined }));
    worker.once("exit", (code) => {
      if (report === undefined) end({ report: faultReport(`The worker ended with code ${String(code)} and no report.`), exitMs: undefined });
      else end({ report, exitMs: drain ? Math.round(performance.now() - reportAt) : undefined });
    });
  });
}
