/**
 * The records of the cluster of the rung `kind`. A record has the state of the pods and the addresses of the Services
 * (`cluster-state.ts`). It also has the new events, the use of each image and the times of the waits. `limitCell` writes one record at
 * the end of each cell, and at each failure of a cell. The arms and the server group write one when their start fails.
 *
 * A record of a failure also has the journal of the kubelet and of containerd of each node. The events of a pod tell
 * only that its container did not start. The journal tells what the node did in that time.
 *
 * Each arm has one file beside the reports of the probes. Its name starts with `rig-c0` and ends with `-kind.json`, so
 * the artifact of the job takes it. The content is an object and not a list, so no reader of the reports takes it.
 *
 * A record does not change the result of a cell. When the cluster gives no answer, the record has the text of that error.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorMessage } from "@mark1russell7/text";
import { runCommand } from "@procedures/shell/command";
import { observeWork } from "../check-telemetry.ts";
import { imageUsesOf, STATE_KINDS, type ClusterState } from "./cluster-state.ts";
import { kindRouteOf, readClusterState, takeRouteWaits, type RouteWait } from "./route.ts";

/** The format of a file of records. */
export const CLUSTER_RECORDS_FORMAT = "rig-cluster-records/1";

/** The end of the name of each file of records. */
export const CLUSTER_RECORDS_SUFFIX = "-cluster-kind.json";

/** The place and the result of the work that a record is about. */
export interface RecordedWork {
  /** The id of the class of the arm, or another name, for example `fleet`. */
  readonly arm: string;
  /** The line of the cell, or the name of another step of the arm. */
  readonly cell: string;
  /** The time of the work in ms. */
  readonly ms: number;
  /** The text of the error of the work. Work that gave a result has no such text. */
  readonly failure?: string;
}

/** The journal of one node, or the reason that the record does not have it. */
export interface NodeJournal {
  readonly node: string;
  readonly lines: readonly string[];
  readonly error?: string;
}

/** One record. */
export interface ClusterRecord extends RecordedWork {
  /** The time of the record. */
  readonly at: string;
  /** The time in ms that the read of the cluster took. */
  readonly readMs: number;
  /** The waits for a route that serves, since the record before. */
  readonly waits: readonly RouteWait[];
  /** The state of the cluster. The events are the ones that no earlier record of the file has. */
  readonly state?: ClusterState;
  /** The error of the read of the cluster. */
  readonly stateError?: string;
  /** The journals of the nodes. Only a record of a failure has them. */
  readonly journals?: readonly NodeJournal[];
}

/** The content of a file of records. */
export interface ClusterRecords {
  readonly format: typeof CLUSTER_RECORDS_FORMAT;
  readonly arm: string;
  readonly records: readonly ClusterRecord[];
}

/** The variables of the environment. */
type Env = Readonly<Record<string, string | undefined>>;

/**
 * This function gives the path of the records of the arm `arm`, beside the report `report`. An arm with no class id gets
 * the id `c000`, because the artifact of the job takes only names that start with `rig-c0`.
 */
export function clusterRecordsPath(report: string, arm: string): string {
  const id = arm.toLowerCase();
  return `${report.replace(/\.json$/, "")}-${/^c0\d\d$/.test(id) ? id : `c000-${id}`}${CLUSTER_RECORDS_SUFFIX}`;
}

/**
 * This function gives `state` with only the new events: the ones that are not in `known`, and whose last time is not
 * before `since`. Thus a file with many cells has each event one time.
 */
export function newEventsOnly(state: ClusterState, known: ReadonlySet<string>, since: number): ClusterState {
  const events = state.events.filter((one) => !known.has(one.id) && (one.last === undefined || Date.parse(one.last) >= since));
  return { ...state, events, images: imageUsesOf(events) };
}

/** The largest journal of one node in a record, in lines. */
const JOURNAL_LINES = 2_000;

/** This function reads the journal of the last `ms` of `node`. A node of kind is a container with the name of the node. */
async function journalOf(node: string, ms: number): Promise<NodeJournal> {
  const args = ["exec", node, "journalctl", "--unit=kubelet", "--unit=containerd", `--since=-${String(Math.ceil(ms / 1000) + 5)}s`, `--lines=${String(JOURNAL_LINES)}`, "--output=short-iso-precise", "--no-pager"];
  const { success, stdout, stderr, error, timedOut } = await runCommand("docker", { args, timeout: 30_000 });
  const why = timedOut === true ? "The journal gave no end in 30 s." : (error ?? stderr.trim());
  return { node, lines: stdout.split("\n").filter((line) => line !== ""), ...(success ? {} : { error: why }) };
}

/** The records of this process, by the path of their file. */
const files = new Map<string, ClusterRecord[]>();

/** The ids of the events that a record of this process has. */
const known = new Set<string>();

/** The nodes of the pods of each record of this process. A failed read of the cluster gives no node. */
const nodes = new Set<string>();

/**
 * The time of the first events of the file. It is 30 s before the start of this process, because the arm before it can
 * cut a pod in its last cell. The new pod then starts between the two arms. An event can thus be in the files of two arms.
 */
const EVENTS_SINCE = performance.timeOrigin - 30_000;

/**
 * The kubectl programs whose last read failed. After such a read, a cell with a result waits only `SHORT_READ_MS` for its
 * read. Thus a cluster that gives no answer does not add the long limit to each cell, and a good read ends this state.
 */
const silent = new Set<string>();

/** The limit of a read after a read that failed. The longest of 612 reads took 167 ms in CI run 52676124761. */
const SHORT_READ_MS = 1_000;

/** This function reads the cluster and gives the record of `work`. It does not throw. */
async function recordOfWork(work: RecordedWork, env: Env): Promise<ClusterRecord> {
  const start = performance.now();
  let state: ClusterState | undefined;
  let stateError: string | undefined;
  const kubectl = env["RIG_KIND_KUBECTL"] ?? "";
  try {
    const kind = kindRouteOf(env);
    if (kind === undefined) throw new Error("The rung is not kind.");
    const limitMs = silent.has(kubectl) && work.failure === undefined ? SHORT_READ_MS : undefined;
    state = newEventsOnly(await readClusterState(kind, STATE_KINDS, limitMs), known, EVENTS_SINCE);
    silent.delete(kubectl);
    for (const one of state.events) known.add(one.id);
    for (const one of state.pods) if (one.node !== undefined) nodes.add(one.node);
  } catch (error) {
    silent.add(kubectl);
    stateError = errorMessage(error);
  }
  const readMs = Math.round(performance.now() - start);
  return {
    ...work,
    ms: Math.round(work.ms),
    at: new Date().toISOString(),
    readMs,
    waits: takeRouteWaits(),
    ...(state === undefined ? {} : { state }),
    ...(stateError === undefined ? {} : { stateError }),
    ...(work.failure === undefined ? {} : { journals: await Promise.all([...nodes].map((node) => journalOf(node, work.ms))) }),
  };
}

/**
 * This function adds the record of `work` to the file of its arm. It writes nothing out of the rung `kind`, or when
 * `RIG_REPORT` has no value. It does not reject: a fault of the record gets an error record in the telemetry only.
 */
export async function recordCluster(work: RecordedWork, env: Env = process.env): Promise<void> {
  const report = env["RIG_REPORT"];
  if (env["RIG_RUNG"] !== "kind" || report === undefined || report === "") return;
  const path = clusterRecordsPath(report, work.arm);
  await observeWork("cluster-record", { "rig.arm": work.arm, "rig.cell": work.cell, "rig.failed": work.failure !== undefined }, async (span) => {
    const record = await recordOfWork(work, env);
    span.setAttribute("rig.cluster.pods", record.state?.pods.length ?? 0);
    span.setAttribute("rig.cluster.events", record.state?.events.length ?? 0);
    const records = files.get(path) ?? [];
    files.set(path, records);
    records.push(record);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ format: CLUSTER_RECORDS_FORMAT, arm: work.arm, records } satisfies ClusterRecords)}\n`);
    if (record.stateError !== undefined) throw new Error(`The cluster gave no state for a record: ${record.stateError}`);
  }).catch(() => undefined);
}

/**
 * This function starts the step `cell` of the arm `arm` and gives its result. When the step fails, the function first
 * adds a record of the cluster, and then it throws the same error. The start of an arm uses it, out of each cell.
 */
export async function recordFailure<T>(arm: string, cell: string, work: () => Promise<T>, env: Env = process.env): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } catch (error) {
    await recordCluster({ arm, cell, ms: performance.now() - start, failure: errorMessage(error) }, env);
    throw error;
  }
}
