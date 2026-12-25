/**
 * The telemetry of the checks of the rig. The checks are the gate of the outcome pins, the gate of the public runs and
 * the check of a new set of pins. A check is a function that gives a list of problems. `observeCheck` starts it in a span, counts its
 * problems by kind, and makes one error record when it has problems. The record has the ids of the span, so a reader
 * of the error finds the trace.
 *
 * The module uses only the API of OpenTelemetry and the entry `/error` of `@mark1russell7/otel-ts`. With no SDK, the
 * span, the metrics and the log record go nowhere, and the check gives the same problems.
 */
import { reportError, type ErrorRecord } from "@mark1russell7/otel-ts/error";
import { metrics, trace, type Attributes, type Span } from "@opentelemetry/api";

/** The scope of the spans, the metrics and the log records of the checks. */
export const CHECK_SCOPE = "@wirelab/rig";

/** The names of the signals of a check. The name of the span of a check is the name `span`, a space and its name. */
export const CHECK_SIGNALS = {
  span: "rig.check",
  problems: "rig.check.problems",
  duration: "rig.check.duration",
} as const;

/** The limits of the buckets of the duration, in seconds. The default limits are for milliseconds, and a check takes less than one second. */
export const DURATION_LIMITS: readonly number[] = [0.0001, 0.001, 0.01, 0.1, 1, 10];

/** The names of the attributes of the signals. */
export const CHECK_ATTRIBUTES = {
  name: "rig.check.name",
  outcome: "rig.check.outcome",
  problemCount: "rig.check.problem_count",
  problemKind: "rig.problem.kind",
  report: "rig.report",
} as const;

/** The outcome of a check: `ok` with no problem, `problems` with one or more, and `error` when the check stopped. */
export type CheckOutcome = "ok" | "problems" | "error";

/** One check. */
export interface Check<Problem, Failure extends Error> {
  /** The name of the check. It is an attribute of each metric, so it has few values. */
  readonly name: string;
  /** Other facts of the check, for the span and the log record. The metrics do not have them. */
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
  /** This function finds the problems. */
  readonly find: () => readonly Problem[];
  /** This function gives the kind of a problem. It is an attribute of the counter, so it has few values. */
  readonly kindOf: (problem: Problem) => string;
  /** This function gives the error of a check with one or more problems. */
  readonly errorOf: (problems: readonly Problem[]) => Failure;
}

/** The result of a check: its problems, and the error with its record when the check has problems. */
export interface CheckResult<Problem, Failure extends Error> {
  readonly problems: readonly Problem[];
  readonly failure?: { readonly error: Failure; readonly record: ErrorRecord };
}

/** This function adds the problems to the counter, one point for each kind. */
function countProblems(name: string, kinds: readonly string[]): void {
  // The instruments come from the API on each call. An instrument from before the start of the SDK records nothing.
  const counter = metrics.getMeter(CHECK_SCOPE).createCounter(CHECK_SIGNALS.problems, { description: "The problems that the checks of the rig found.", unit: "{problem}" });
  for (const kind of new Set(kinds)) {
    counter.add(kinds.filter((one) => one === kind).length, { [CHECK_ATTRIBUTES.name]: name, [CHECK_ATTRIBUTES.problemKind]: kind });
  }
}

/** This function records the duration of a check from `start`, in seconds. */
function recordDuration(name: string, outcome: CheckOutcome, start: number): void {
  metrics
    .getMeter(CHECK_SCOPE)
    .createHistogram(CHECK_SIGNALS.duration, { description: "The duration of a check of the rig.", unit: "s", advice: { explicitBucketBoundaries: [...DURATION_LIMITS] } })
    .record((performance.now() - start) / 1000, { [CHECK_ATTRIBUTES.name]: name, [CHECK_ATTRIBUTES.outcome]: outcome });
}

/**
 * This function starts the check `check` in a span and gives its result. A check with problems marks its span as
 * failed, adds its problems to the counter and emits one log record of the severity ERROR. It does not throw. An error
 * that `find` throws gets the same record, and then the function throws it again.
 */
export function observeCheck<Problem, Failure extends Error>(check: Check<Problem, Failure>): CheckResult<Problem, Failure> {
  const facts: Attributes = { [CHECK_ATTRIBUTES.name]: check.name, ...check.attributes };
  const options = { logger: CHECK_SCOPE, attributes: { [CHECK_ATTRIBUTES.name]: check.name, ...check.attributes } };
  return trace.getTracer(CHECK_SCOPE).startActiveSpan(`${CHECK_SIGNALS.span} ${check.name}`, { attributes: facts }, (span: Span) => {
    const start = performance.now();
    let outcome: CheckOutcome = "error";
    try {
      const problems = check.find();
      span.setAttribute(CHECK_ATTRIBUTES.problemCount, problems.length);
      if (problems.length === 0) {
        outcome = "ok";
        return { problems };
      }
      countProblems(check.name, problems.map(check.kindOf));
      const error = check.errorOf(problems);
      const result = { problems, failure: { error, record: reportError(error, options) } };
      outcome = "problems";
      return result;
    } catch (error) {
      reportError(error, options);
      throw error;
    } finally {
      span.setAttribute(CHECK_ATTRIBUTES.outcome, outcome);
      recordDuration(check.name, outcome, start);
      span.end();
    }
  });
}

/**
 * This function starts work that gives a result and no list of problems, in a span with the name and the attributes of
 * a check. It records the duration. An error of the work gets one error record, and then the function throws it again.
 */
export async function observeWork<Result>(name: string, attributes: Readonly<Record<string, string | number | boolean>>, work: (span: Span) => Promise<Result>): Promise<Result> {
  const facts = { [CHECK_ATTRIBUTES.name]: name, ...attributes };
  return trace.getTracer(CHECK_SCOPE).startActiveSpan(`${CHECK_SIGNALS.span} ${name}`, { attributes: facts }, async (span: Span) => {
    const start = performance.now();
    let outcome: CheckOutcome = "error";
    try {
      const result = await work(span);
      outcome = "ok";
      return result;
    } catch (error) {
      reportError(error, { logger: CHECK_SCOPE, attributes: facts });
      throw error;
    } finally {
      span.setAttribute(CHECK_ATTRIBUTES.outcome, outcome);
      recordDuration(name, outcome, start);
      span.end();
    }
  });
}
