/**
 * The worker of the scenario probes (C008 and C004). It records each uncaught exception and each unhandled rejection of
 * the worker. Then it starts one scenario of a module, waits for late escapes, and gives the report to the parent.
 */
import { errorMessage } from "@mark1russell7/text";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { CellLimitError, limitCell, type Cell } from "./cell-limit.ts";
import type { EscapeOutcome, EscapeScenarios } from "./targets/target.ts";

/** The input of the worker. */
export interface ScenarioInput {
  /** The cell of the scenario. */
  readonly cell: Cell;
  /** The limit in ms of the scenario at a rung with a fault proxy. */
  readonly limitMs: number;
  /** The URL of the module of the scenarios. */
  readonly module: string;
  /** The name of the scenario. */
  readonly scenario: string;
  /** The time in ms that the worker waits after the scenario for late escapes. */
  readonly settleMs: number;
  /**
   * When this is true, the worker does not stop itself after the report. It stops when its last handle ends, so the
   * parent can measure the handles that the client keeps.
   */
  readonly drain: boolean;
}

/** The report of the worker. */
export interface ScenarioReport {
  /** Each escape, in order: its kind and the text of its value. */
  readonly escapes: readonly string[];
  /** The outcome of the scenario, or undefined when the scenario failed. */
  readonly outcome: EscapeOutcome | undefined;
  /** The text of the failure of the scenario. A failure of the scenario is a fault of the rig, not of the client. */
  readonly fault: string | undefined;
  /** The text of the error of the limit, when the scenario gave no result before the limit of a rung with a fault proxy. */
  readonly limit?: string;
  /** The kinds of the active resources of the worker after the scenario, for example `Timeout`. */
  readonly resources: readonly string[];
}

/** This function gives the text of an escaped value: the name and the message of an error, or the type and the value. */
const escapeText = (value: unknown): string => (value instanceof Error ? `${value.name}: ${value.message}` : `${typeof value} ${errorMessage(value)}`);

const input = workerData as ScenarioInput;
const escapes: string[] = [];
process.on("uncaughtException", (error) => escapes.push(`uncaughtException ${escapeText(error)}`));
process.on("unhandledRejection", (reason) => escapes.push(`unhandledRejection ${escapeText(reason)}`));

let outcome: EscapeOutcome | undefined;
let fault: string | undefined;
let limit: string | undefined;
try {
  const scenarios = ((await import(input.module)) as { readonly scenarios: EscapeScenarios }).scenarios;
  const scenario = scenarios[input.scenario];
  if (scenario === undefined) fault = `The module has no scenario "${input.scenario}".`;
  // The thread that started this worker adds the record of the cluster for the cell, so the worker adds none.
  else outcome = await limitCell(input.cell, scenario, input.limitMs, { ...process.env, RIG_REPORT: undefined });
} catch (error) {
  fault = `The scenario failed: ${escapeText(error)}`;
  if (error instanceof CellLimitError) limit = error.message;
}
await delay(input.settleMs);
// The port to the parent is a handle of the worker. The list leaves it out, and `unref` keeps it from the drain.
const resources = process.getActiveResourcesInfo().filter((kind) => kind !== "MessagePort");
const report: ScenarioReport = { escapes: [...escapes, ...(outcome?.escapes ?? [])], outcome, fault, resources, ...(limit === undefined ? {} : { limit }) };
parentPort?.postMessage(report);
parentPort?.unref();
// The peers and the clients of an escape scenario can keep handles open. The exit of the worker ends them.
if (!input.drain) process.exit(0);
