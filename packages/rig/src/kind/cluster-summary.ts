/**
 * The summary of the records of the cluster (`cluster-record.ts`) of one run or of many runs. It tells for each file
 * which cells gave no result. It also has the times that a limit needs: the wait for the route and the start of a pod.
 * The functions are plain functions of the content of a file. The procedure `rig.cluster.records` reads the files.
 */
import { isRecord } from "@mark1russell7/optional/read";
import { CLUSTER_RECORDS_FORMAT, type ClusterRecord, type ClusterRecords } from "./cluster-record.ts";
import { podLine, secondsBetween, type PodState } from "./cluster-state.ts";

/** A cell, or another step of an arm, that gave no result. */
export interface FailedCell {
  readonly cell: string;
  /** The text of the error of the cell. */
  readonly failure: string;
  /** One line for each pod at the time of the failure, or the error of the read of the cluster. */
  readonly pods: string[];
}

/** The longest start of a pod: from the node of the pod to the start of its container. */
export interface PodStart {
  readonly pod: string;
  readonly seconds: number;
}

/** The summary of one file of records. */
export interface ClusterSummary {
  readonly arm: string;
  /** The count of the records. A record of a failed start is in the count. */
  readonly records: number;
  readonly failures: FailedCell[];
  /** The longest wait for a route that serves, in ms. An arm with no such wait has no value. */
  readonly longestWaitMs?: number | undefined;
  readonly slowestStart?: PodStart | undefined;
  /** The count of the images that a node pulled. */
  readonly pulled: number;
  /** The count of the pulls that failed. */
  readonly pullsFailed: number;
  /** The longest pull of an image in ms. */
  readonly longestPullMs?: number | undefined;
  /** The time that all reads of the cluster took, in ms. It is the cost of the records. */
  readonly readMs: number;
}

/** This function gives the largest number of `values`, or undefined for an empty list. */
const largest = (values: readonly number[]): number | undefined => (values.length === 0 ? undefined : values.reduce((a, b) => Math.max(a, b)));

/**
 * This function gives the time from the node of `pod` to the start of its first container. A pod that did not start has
 * none. A container that started again has none too, because its state has only the time of the last start.
 */
function startOf(pod: PodState): PodStart[] {
  const [container] = pod.containers;
  const seconds = container?.restarts === 0 ? secondsBetween(pod.scheduledAt, container.startedAt) : undefined;
  return seconds === undefined ? [] : [{ pod: pod.name, seconds }];
}

/** This function gives the failure of `record`, or no failure. */
function failureOf({ cell, failure, state, stateError, at }: ClusterRecord): FailedCell[] {
  if (failure === undefined) return [];
  return [{ cell, failure, pods: state === undefined ? [`no state: ${stateError ?? ""}`] : state.pods.map((one) => podLine(one, at)) }];
}

/** This function gives the records of `text`, the content of a file of records. It throws for a file of another format. */
export function clusterRecordsOf(text: string): ClusterRecords {
  const content = JSON.parse(text) as Partial<ClusterRecords> | null;
  if (content?.format !== CLUSTER_RECORDS_FORMAT || !Array.isArray(content.records)) throw new Error(`The file does not have the format ${CLUSTER_RECORDS_FORMAT}.`);
  return content as ClusterRecords;
}

/** This function gives the summary of one file of records. */
export function clusterSummaryOf({ arm, records }: ClusterRecords): ClusterSummary {
  const pods = records.flatMap((one) => one.state?.pods ?? []);
  const images = records.flatMap((one) => one.state?.images ?? []);
  const longestWaitMs = largest(records.flatMap((one) => one.waits.map((wait) => wait.ms)));
  const slowestStart = pods.flatMap(startOf).reduce<PodStart | undefined>((slow, one) => (slow === undefined || one.seconds > slow.seconds ? one : slow), undefined);
  const longestPullMs = largest(images.flatMap((one) => (one.pullMs === undefined ? [] : [one.pullMs])));
  return {
    arm,
    records: records.length,
    failures: records.flatMap(failureOf),
    ...(longestWaitMs === undefined ? {} : { longestWaitMs }),
    ...(slowestStart === undefined ? {} : { slowestStart }),
    pulled: images.filter((one) => one.source === "pulled").length,
    pullsFailed: images.filter((one) => one.source === "pull failed").length,
    ...(longestPullMs === undefined ? {} : { longestPullMs }),
    readMs: records.reduce((sum, one) => sum + one.readMs, 0),
  };
}

/** What the test report of a run tells. A run that stopped early, or that did not start its cluster, has no report. */
export const RUN_TESTS = ["passed", "failed", "no report"] as const;

/** One state of `RUN_TESTS`. */
export type RunTests = (typeof RUN_TESTS)[number];

/** The summary of the files of one run. */
export interface RunSummary {
  /** The name of the folder of the run. It is the id of the run, or "." for a folder that is one run. */
  readonly run: string;
  readonly files: number;
  readonly records: number;
  /** The count of the cells and starts with no result. */
  readonly failures: number;
  /** The count of the files that are not files of records. */
  readonly unread: number;
  readonly tests: RunTests;
}

/**
 * This function gives the run of the path `parts`. A folder whose name is a number is one run, because the id of a run is
 * a number. Each other path belongs to the folder that the caller gave, and its run is ".".
 */
export const runOf = ([first = ""]: readonly string[]): string => (/^\d+$/.test(first) ? first : ".");

/** This function gives the state of `text`, the JSON report of the test run. A report that is cut is no report. */
export function runTestsOf(text: string | undefined): RunTests {
  if (text === undefined) return "no report";
  try {
    const report: unknown = JSON.parse(text);
    if (!isRecord(report) || typeof report["success"] !== "boolean") return "no report";
    return report["success"] ? "passed" : "failed";
  } catch {
    return "no report";
  }
}

/**
 * This function tells if `run` has a result for each cell. No failed record is not sufficient: a run that stopped early has
 * no record of its other cells. Thus the test report of the run must exist, and each of its tests must pass.
 */
export const isComplete = (run: RunSummary): boolean => run.tests === "passed" && run.records > 0 && run.failures === 0 && run.unread === 0;

/** This function gives the count of the last complete runs in a row. The runs are in the order of their ids. */
export const runsInARow = (runs: readonly RunSummary[]): number => runs.length - 1 - runs.findLastIndex((one) => !isComplete(one));
