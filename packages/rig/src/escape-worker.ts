/**
 * The worker of the probe of C008. It records each uncaught exception and each unhandled rejection of the worker. Then it
 * starts one scenario of a module, waits for late escapes, and gives the report to the parent.
 */
import { errorMessage } from "@mark1russell7/text";
import { setTimeout as delay } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import type { EscapeOutcome, EscapeScenarios } from "./targets/target.ts";

/** The input of the worker. */
export interface EscapeInput {
  /** The URL of the module of the scenarios. */
  readonly module: string;
  /** The name of the scenario. */
  readonly scenario: string;
  /** The time in ms that the worker waits after the scenario for late escapes. */
  readonly settleMs: number;
}

/** The report of the worker. */
export interface EscapeReport {
  /** Each escape, in order: its kind and the text of its value. */
  readonly escapes: readonly string[];
  /** The outcome of the scenario, or undefined when the scenario failed. */
  readonly outcome: EscapeOutcome | undefined;
  /** The text of the failure of the scenario. A failure of the scenario is a fault of the rig, not of the client. */
  readonly fault: string | undefined;
}

/** This function gives the text of an escaped value: the name and the message of an error, or the type and the value. */
const escapeText = (value: unknown): string => (value instanceof Error ? `${value.name}: ${value.message}` : `${typeof value} ${errorMessage(value)}`);

const input = workerData as EscapeInput;
const escapes: string[] = [];
process.on("uncaughtException", (error) => escapes.push(`uncaughtException ${escapeText(error)}`));
process.on("unhandledRejection", (reason) => escapes.push(`unhandledRejection ${escapeText(reason)}`));

let outcome: EscapeOutcome | undefined;
let fault: string | undefined;
try {
  const scenarios = ((await import(input.module)) as { readonly scenarios: EscapeScenarios }).scenarios;
  const scenario = scenarios[input.scenario];
  if (scenario === undefined) fault = `The module has no scenario "${input.scenario}".`;
  else outcome = await scenario();
} catch (error) {
  fault = `The scenario failed: ${escapeText(error)}`;
}
await delay(input.settleMs);
const report: EscapeReport = { escapes, outcome, fault };
parentPort?.postMessage(report);
// The peers and the clients of a scenario can keep handles open. The exit of the worker ends them.
process.exit(0);
