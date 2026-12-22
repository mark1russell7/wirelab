/**
 * The outcome pins of the probes. A probe test compares the lines of its failed cells with the lines of its known
 * fails. A line has the target and the cell, but not the outcome. Thus a known fail can change its outcome, and the
 * gate of the lines stays green.
 *
 * A pin holds the outcome of one fail of one report. `writeReport` starts the gate of the pins on each report that a
 * probe writes. Thus each probe pins the outcome of each fail at one shared step.
 *
 * The pins are in `outcome-pins.json`. They come from the reports of the runs of `rig.yml` in CI. The procedure
 * `rig.pins.update` (`procedures.ts`) makes the file again from the downloaded reports of one or more runs.
 *
 * Each start of the gate gives a span, the count of its problems by kind and an error record (`check-telemetry.ts`).
 */
import type { ErrorRecord } from "@mark1russell7/otel-ts/error";
import { CHECK_ATTRIBUTES, observeCheck, type CheckResult } from "../check-telemetry.ts";
import data from "./outcome-pins.json" with { type: "json" };

/**
 * The rule of a pin. `exact`: the outcome is the text of the pin. `one-of`: the outcome is one of the texts of the
 * pin. `measured`: the outcome is the template of the pin, with a whole number at each mark `{ms}`.
 */
export type PinRule = "exact" | "one-of" | "measured";

/** The mark of a measured time in the template of a pin with the rule `measured`. */
export const MEASURED_MARK = "{ms}";

/** One pin: the outcome of one fail of one report, with its context. */
export interface OutcomePin {
  /** The name of the report, as the probe gives it to `writeReport`. */
  readonly report: string;
  /** The line of the failed cell: the target, and each text or number of the cell (`pinLine`). */
  readonly line: string;
  readonly rule: PinRule;
  /** The texts of the outcome. A pin with the rule `exact` or `measured` has one text. */
  readonly outcomes: readonly string[];
  /** The reason for the rule `one-of` or `measured`. */
  readonly reason?: string;
}

/** A run of CI that gave the outcomes of the pins: the id of the run of `rig.yml`, and its day. */
export interface PinSource {
  readonly run: number;
  readonly date: string;
}

/** A rule that takes the reports with a prefix out of the gate, with its reason. */
export interface PinSkip {
  readonly prefix: string;
  readonly reason: string;
}

/** The pins of each report, the runs that gave them, and the reports out of the gate. */
export interface OutcomePins {
  readonly sources: readonly PinSource[];
  readonly skip: readonly PinSkip[];
  readonly pins: readonly OutcomePin[];
}

/** One pin in the file. It has the field `outcome` (exact), `oneOf` (one-of) or `measured` (measured), and only one. */
export interface PinRecord {
  readonly line: string;
  readonly outcome?: string;
  readonly oneOf?: readonly string[];
  readonly measured?: string;
  readonly reason?: string;
}

/** The form of `outcome-pins.json`: the pins of each report, in the order of the cells. */
export interface PinsFile {
  readonly sources: readonly PinSource[];
  readonly skip: readonly PinSkip[];
  readonly reports: Readonly<Record<string, readonly PinRecord[]>>;
}

/**
 * The kind of a problem. `changed`: the outcome of a fail does not agree with its pin, also when the verdict stays a
 * fail. `unpinned`: a fail has no pin. `gone`: a pin has no fail in the report.
 */
export type PinProblemKind = "changed" | "unpinned" | "gone";

/** One problem of the gate, with its context: the report, the line, the pin and the outcome of the run. */
export interface PinProblem {
  readonly kind: PinProblemKind;
  readonly report: string;
  readonly line: string;
  /** The pin of the line, when the line has a pin. */
  readonly pin?: OutcomePin;
  /** The outcome of the fail, when the report has a fail on the line. */
  readonly observed?: string;
}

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

/** This function tells if `char` is a decimal digit. */
const isDigit = (char: string | undefined): boolean => char !== undefined && char >= "0" && char <= "9";

/** This function tells if `observed` is the template `template`, with a whole number at each mark `{ms}`. */
export function measuredHolds(template: string, observed: string): boolean {
  let at = 0;
  for (const [index, part] of template.split(MEASURED_MARK).entries()) {
    if (index > 0) {
      const start = at;
      while (isDigit(observed[at])) at++;
      if (at === start) return false;
    }
    if (!observed.startsWith(part, at)) return false;
    at += part.length;
  }
  return at === observed.length;
}

/** This function tells if the outcome `observed` agrees with the pin `pin`. */
export function pinHolds(pin: OutcomePin, observed: string): boolean {
  if (pin.rule === "measured") return pin.outcomes.some((template) => measuredHolds(template, observed));
  return pin.outcomes.includes(observed);
}

/** This function gives the pin of one record of the file. A record with no rule, or with two rules, stops the load. */
function pinOf(report: string, record: PinRecord): OutcomePin {
  const rules = [record.outcome, record.oneOf, record.measured].filter((one) => one !== undefined).length;
  if (rules !== 1) throw new Error(`The pin "${report}: ${record.line}" has ${String(rules)} of the fields outcome, oneOf and measured. It needs 1.`);
  const reason = record.reason === undefined ? {} : { reason: record.reason };
  if (record.oneOf !== undefined) return { report, line: record.line, rule: "one-of", outcomes: record.oneOf, ...reason };
  if (record.measured !== undefined) return { report, line: record.line, rule: "measured", outcomes: [record.measured], ...reason };
  return { report, line: record.line, rule: "exact", outcomes: [record.outcome ?? ""], ...reason };
}

/** This function gives the pins of the file `file`, as records with their report. */
export function pinsOf(file: PinsFile): OutcomePins {
  const pins = Object.entries(file.reports).flatMap(([report, records]) => records.map((record) => pinOf(report, record)));
  return { sources: file.sources, skip: file.skip, pins };
}

/** The pins of the probes, from `outcome-pins.json`. */
export const OUTCOME_PINS: OutcomePins = pinsOf(data as PinsFile);

/**
 * This function gives each problem of the pins themselves. Two pins of one line are a problem. A pin with the rule
 * `one-of` needs 2 different texts or more. A pin with the rule `measured` needs the mark `{ms}`. A pin with the rule
 * `one-of` or `measured` needs a reason. A pin of a report out of the gate is also a problem.
 */
export function pinSetProblems(pins: OutcomePins): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const pin of pins.pins) {
    const name = `${pin.report}: ${pin.line}`;
    if (seen.has(name)) problems.push(`${name}: the line has 2 pins.`);
    seen.add(name);
    if (pin.rule === "one-of" && new Set(pin.outcomes).size < 2) problems.push(`${name}: the rule one-of needs 2 different texts or more.`);
    if (pin.rule === "measured" && !pin.outcomes.every((one) => one.includes(MEASURED_MARK))) problems.push(`${name}: the rule measured needs the mark ${MEASURED_MARK}.`);
    if (pin.rule !== "exact" && (pin.reason ?? "") === "") problems.push(`${name}: the rule ${pin.rule} needs a reason.`);
    if (pins.skip.some((rule) => pin.report.startsWith(rule.prefix))) problems.push(`${name}: a skip rule takes the report out of the gate.`);
  }
  return problems;
}

/**
 * This function gives each problem of the report `report` with the results `results`. A problem is a fail whose
 * outcome does not agree with its pin, a fail with no pin, or a pin with no fail. A report with the prefix of a skip
 * rule has no problem.
 */
export function pinProblems(report: string, results: readonly object[], pins: OutcomePins = OUTCOME_PINS): PinProblem[] {
  if (pins.skip.some((rule) => report.startsWith(rule.prefix))) return [];
  const ofReport = new Map(pins.pins.filter((pin) => pin.report === report).map((pin) => [pin.line, pin]));
  const problems: PinProblem[] = [];
  const failed = new Set<string>();
  for (const result of results) {
    if ((result as { readonly verdict?: unknown }).verdict !== "fail") continue;
    const line = pinLine(result);
    const observed = pinObservation(result);
    const pin = ofReport.get(line);
    failed.add(line);
    if (pin === undefined) problems.push({ kind: "unpinned", report, line, observed });
    else if (!pinHolds(pin, observed)) problems.push({ kind: "changed", report, line, pin, observed });
  }
  for (const pin of ofReport.values()) if (!failed.has(pin.line)) problems.push({ kind: "gone", report, line: pin.line, pin });
  return problems;
}

/** This function gives one line of text for a problem: its kind, its line, the pin and the outcome of the run. */
export function pinProblemText(problem: PinProblem): string {
  const pin = problem.pin === undefined ? "no pin" : `pin ${problem.pin.rule} ${JSON.stringify(problem.pin.outcomes)}`;
  const observed = problem.observed === undefined ? "no fail" : `outcome ${JSON.stringify(problem.observed)}`;
  return `${problem.kind}: ${problem.line}: ${pin}, ${observed}`;
}

/** The error of the gate. It holds the report, each problem as a record, and the error record with the trace. */
export class OutcomePinError extends Error {
  readonly report: string;
  readonly problems: readonly PinProblem[];
  /** The error record of the gate. It has the id of the trace and of the span when an SDK is active. */
  record: ErrorRecord | undefined;

  constructor(report: string, problems: readonly PinProblem[]) {
    super([`The report "${report}" breaks ${String(problems.length)} outcome pins of outcome-pins.json:`, ...problems.map(pinProblemText)].join("\n"));
    this.name = "OutcomePinError";
    this.report = report;
    this.problems = problems;
  }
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

/** The reports of one run of CI: the name of each report, and its results. */
export interface RunReports {
  readonly source: PinSource;
  readonly reports: ReadonlyMap<string, readonly object[]>;
}

/**
 * This function gives the templates of `outcomes` when they differ only in measured times: in the numbers before
 * the text " ms". It gives undefined when they differ in another part.
 */
function measuredTemplate(outcomes: readonly string[]): string | undefined {
  const split = outcomes.map((one) => one.split(/(\d+)(?= ms)/));
  const first = split[0];
  if (first === undefined || split.some((parts) => parts.length !== first.length)) return undefined;
  const parts = first.map((part, index) => {
    const each = new Set(split.map((one) => one[index]));
    if (each.size === 1) return part;
    return index % 2 === 1 ? MEASURED_MARK : undefined;
  });
  return parts.includes(undefined) ? undefined : parts.join("");
}

/**
 * This function gives the file of the pins of the fails of `runs`. A line with one outcome in each run gets the rule
 * `exact`. A line whose outcomes differ only in measured times gets the rule `measured`. Another line with more than
 * one outcome gets the rule `one-of`. A pin of `before` with the rule `measured` or `one-of` keeps its rule and its
 * reason, when it agrees with each new outcome. The lines keep the order of the cells of the earliest report.
 *
 * A report of `before` that no run has keeps its pins, and the sources of `before` stay. For example, a test can stop
 * at the gate of its first report, and then it writes no later report.
 */
export function pinsFromRuns(runs: readonly RunReports[], skip: readonly PinSkip[], before: OutcomePins = OUTCOME_PINS): PinsFile {
  const outside = (name: string): boolean => skip.some((rule) => name.startsWith(rule.prefix));
  const names = [...new Set(runs.flatMap((run) => [...run.reports.keys()]))].filter((name) => !outside(name));
  const kept = [...new Set(before.pins.map((pin) => pin.report))].filter((name) => !names.includes(name) && !outside(name));
  const reports: Record<string, PinRecord[]> = {};
  for (const name of [...names, ...kept].sort()) {
    if (kept.includes(name)) {
      reports[name] = before.pins.filter((pin) => pin.report === name).map(pinRecordOf);
      continue;
    }
    const outcomes = new Map<string, string[]>();
    for (const run of runs) {
      for (const result of run.reports.get(name) ?? []) {
        if ((result as { readonly verdict?: unknown }).verdict !== "fail") continue;
        const line = pinLine(result);
        outcomes.set(line, [...(outcomes.get(line) ?? []), pinObservation(result)]);
      }
    }
    if (outcomes.size === 0) continue;
    reports[name] = [...outcomes].map(([line, seen]): PinRecord => {
      const old = before.pins.find((pin) => pin.report === name && pin.line === line);
      const distinct = [...new Set(seen)];
      if (old !== undefined && old.rule !== "exact" && distinct.every((one) => pinHolds(old, one))) return pinRecordOf(old);
      if (distinct.length === 1) return { line, outcome: distinct[0] ?? "" };
      const template = measuredTemplate(distinct);
      if (template !== undefined) return { line, measured: template, reason: `The outcome holds a measured time. ${String(runs.length)} runs gave ${String(distinct.length)} different times.` };
      const counts = distinct.map((one) => `${String(seen.filter((other) => other === one).length)} for the text ${String(distinct.indexOf(one) + 1)}`);
      return { line, oneOf: distinct, reason: `${String(seen.length)} runs gave ${String(distinct.length)} outcomes: ${counts.join(", ")}.` };
    });
  }
  const fresh = runs.map((run) => run.source);
  const sources = kept.length === 0 ? fresh : [...before.sources.filter((one) => !fresh.some((other) => other.run === one.run)), ...fresh];
  return { sources, skip, reports };
}

/** This function gives the record of the file for the pin `pin`. */
function pinRecordOf(pin: OutcomePin): PinRecord {
  const reason = pin.reason === undefined ? {} : { reason: pin.reason };
  if (pin.rule === "one-of") return { line: pin.line, oneOf: pin.outcomes, ...reason };
  if (pin.rule === "measured") return { line: pin.line, measured: pin.outcomes[0] ?? "", ...reason };
  return { line: pin.line, outcome: pin.outcomes[0] ?? "", ...reason };
}
