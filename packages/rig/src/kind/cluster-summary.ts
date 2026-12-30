/**
 * The summary of the records of the cluster (`cluster-record.ts`) of one run or of many runs. It tells for each file
 * which cells gave no result. It also has the times that a limit needs: the wait for the route and the start of a pod.
 * The functions are plain functions of the content of a file. The procedure `rig.cluster.records` reads the files.
 */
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
