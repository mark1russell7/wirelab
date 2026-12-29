/**
 * The outcome pins of the probes. A probe test compares the lines of its failed cells with the lines of its known
 * fails. A line has the target and the cell, but not the outcome. Thus a known fail can change its outcome, and the
 * gate of the lines stays green.
 *
 * A pin holds the outcome of one fail of one report. `writeReport` starts the gate of the pins on each report that a
 * probe writes. Thus each probe pins the outcome of each fail at one shared step.
 *
 * The rules of the pins, their problems and the build from runs are in `@mark1russell7/rigor-testkit/outcome-pins`. This
 * module has the parts of the rig: the line and the observation of a result (`PIN_READER`), and the pins of
 * `outcome-pins.json`. They come from the reports of the runs of `rig.yml` in CI. The procedure `rig.pins.update`
 * (`procedures.ts`) makes the file again from the downloaded reports of one or more runs.
 *
 * Each start of the gate gives a span, the count of its problems by kind and an error record (`check-telemetry.ts`).
 */
import type { ErrorRecord } from "@mark1russell7/otel-ts/error";
import { OutcomePinError as PinError, pinProblems as problemsOf, pinsOf, type OutcomePins, type PinProblem, type PinReader, type PinsFile } from "@mark1russell7/rigor-testkit/outcome-pins";
import { CHECK_ATTRIBUTES, observeCheck, type CheckResult } from "../check-telemetry.ts";
import data from "./outcome-pins.json" with { type: "json" };

/** The fields of a result that hold its observation, or the identity of its package, and not its cell. */
const NOT_CELL: ReadonlySet<string> = new Set(["verdict", "outcome", "expected", "control", "package", "version", "class"]);

/** This function tells if the field `key` with the value `value` is a part of the cell of a result. */
const isCellField = (key: string, value: unknown): boolean => key !== "target" && !NOT_CELL.has(key) && (typeof value === "string" || typeof value === "number");

/**
 * This function gives the line of a result: its target, and each text or number of its cell, in the order of its
 * fields. For a result of a reply probe, the line is the target and the detail, as `replyLine` gives it.
 */
export function pinLine(result: object): string {
  const fields = Object.entries(result);
  const target = fields.find(([key]) => key === "target")?.[1];
  const cell = fields.filter(([key, value]) => isCellField(key, value)).map(([, value]) => String(value));
  return [String(target), ...cell].join(" | ");
}

/**
 * This function gives the observation of a result: the text of its field `outcome`. Without such a text, the
 * observation is the JSON of the fields out of the cell, in the order of their names.
 */
export function pinObservation(result: object): string {
  const { outcome } = result as { readonly outcome?: unknown };
  if (typeof outcome === "string") return outcome;
  const rest = Object.entries(result)
    .filter(([key, value]) => key !== "target" && !NOT_CELL.has(key) && !isCellField(key, value))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(Object.fromEntries(rest));
}

/** The parts of a result that the pins use. The results of all probes have the same reader. */
export const PIN_READER: PinReader<object> = {
  failed: (result) => (result as { readonly verdict?: unknown }).verdict === "fail",
  line: pinLine,
  observation: pinObservation,
};

/** The pins of the probes, from `outcome-pins.json`. */
export const OUTCOME_PINS: OutcomePins = pinsOf(data as PinsFile);

/**
 * This function gives the pins that hold for the report `report`. A report of the rung `kind` can have no pin of its
 * own. It then takes the pins of the same class at the rung `container`. The bytes of the peer are the same at the two
 * rungs, so each outcome is the same. A report with pins of its own keeps only these.
 */
export function pinsAtRung(report: string, pins: OutcomePins): OutcomePins {
  const id = /^(c\d{3})-kind$/.exec(report)?.[1];
  if (id === undefined || pins.pins.some((pin) => pin.report === report)) return pins;
  return { ...pins, pins: pins.pins.filter((pin) => pin.report === `${id}-container`).map((pin) => ({ ...pin, report })) };
}

/** This function gives each problem of the report `report` with the results `results` against the pins `pins`. */
export function pinProblems(report: string, results: readonly object[], pins: OutcomePins = OUTCOME_PINS): PinProblem[] {
  return problemsOf(report, results, pinsAtRung(report, pins), PIN_READER);
}

/** The error of the gate, with the error record that has the trace. */
export class OutcomePinError extends PinError {
  /** The error record of the gate. It has the id of the trace and of the span when an SDK is active. */
  record: ErrorRecord | undefined;
}

/** The name of the check of the outcome pins in the telemetry. */
export const PIN_CHECK = "outcome-pins";

/**
 * This function starts the gate of the pins on one report in a span, and gives its result as data. It does not stop
 * the caller. The error of the result has its error record.
 */
export function checkOutcomePins(report: string, results: readonly object[], pins: OutcomePins = OUTCOME_PINS): CheckResult<PinProblem, OutcomePinError> {
  const result = observeCheck({
    name: PIN_CHECK,
    attributes: { [CHECK_ATTRIBUTES.report]: report },
    find: () => pinProblems(report, results, pins),
    kindOf: (problem) => problem.kind,
    errorOf: (problems) => new OutcomePinError(report, problems),
  });
  if (result.failure !== undefined) result.failure.error.record = result.failure.record;
  return result;
}

/** This function starts the gate of the pins on one report. A problem stops the caller with an `OutcomePinError`. */
export function holdOutcomePins(report: string, results: readonly object[], pins: OutcomePins = OUTCOME_PINS): void {
  const { failure } = checkOutcomePins(report, results, pins);
  if (failure !== undefined) throw failure.error;
}
