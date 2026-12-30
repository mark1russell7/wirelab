/**
 * The limit of time of one cell at a rung with a fault proxy. A cell is one run of one target: one case, one stream or
 * one scenario. Each runner of a probe starts its cells with `limitCell`, so this file is the one home of the limit.
 *
 * A cell at such a rung can wait for an event that does not come. An example is the close of a connection whose pod is
 * gone. Then the limit of the whole test ends the arm, and the output names no cell. `limitCell` ends first. Its error
 * names the cell and the last event of the client, the peer and the pod (`src/route-events.ts`).
 *
 * At the rung `kind`, the end of each cell adds a record of the cluster to the artifact (`src/kind/cluster-record.ts`).
 * A cell with a failure adds one too. The record of a cell with no result tells what the pods did.
 *
 * The limit is not a second try, and its error stops the arm. At the rung `process` there is no limit.
 */
import { errorMessage } from "@mark1russell7/text";
import { observeWork } from "./check-telemetry.ts";
import { recordCluster } from "./kind/cluster-record.ts";
import { containerRouteOf, wireRungOf, type WireRung } from "./peer-route.ts";
import { lastRouteEvents } from "./route-events.ts";

/**
 * The limit of a cell with no cut, in ms. The longest whole arm with no cut took 36.2 s in three runs of `rig.yml`
 * (C046 at the rung `kind`, runs 52563954843, 52567716445 and 52602371389). A cell is a part of an arm.
 */
export const CELL_LIMIT_MS = 45_000;

/**
 * The limit of a cell of a class with a cut at the rung `kind`, in ms. Such a cell waits for a new pod. The cells of
 * C012 end their own wait after 60 s with an outcome, so this limit comes after it. In the same runs, the whole arm of
 * C012 took 291 s or less, with more than 10 cuts.
 */
export const CUT_CELL_LIMIT_MS = 75_000;

/**
 * The limit of a scenario in its worker, in ms. It ends before the limit of the worker in `src/scenario-run.ts`. Only
 * the worker knows the sockets of its thread.
 */
export const SCENARIO_LIMIT_MS = 25_000;

/** The classes whose cells delete the pod of the proxy at the rung `kind`. */
export const CUT_CLASSES: readonly string[] = ["C011", "C012", "C013"];

/** One cell of a probe. */
export interface Cell {
  /** The id of the class, for example `C013`. */
  readonly class: string;
  /** The line of the cell: the target and the detail. */
  readonly line: string;
}

/** The error of a cell that gave no result before its limit. */
export class CellLimitError extends Error {
  override readonly name = "CellLimitError";
}

/** This function gives the text of the error of `cell` after `limitMs`, with the last events `events` of the route. */
export const cellLimitText = (cell: Cell, rung: WireRung, limitMs: number, events: string): string =>
  `${cell.class}, ${cell.line}: the cell gave no result in ${String(limitMs)} ms at the rung ${rung}. ${events}`;

/** This function gives the limit of a cell of the class `id` at the rung `rung`, in ms. */
export const cellLimitOf = (id: string, rung: WireRung): number => (rung === "kind" && CUT_CLASSES.includes(id) ? CUT_CELL_LIMIT_MS : CELL_LIMIT_MS);

/**
 * This function starts the work of `cell` and gives its result. At a rung with a fault proxy, it throws a
 * `CellLimitError` when the work gives no result before `limitMs`. Each cell there has a span and a duration, and an
 * error has its record. The work does not stop at the limit, so a runner starts no cell after this error. At the rung
 * `kind`, the function reads the state of the cluster after the work, and then it gives the result or the error.
 */
export async function limitCell<T>(cell: Cell, work: () => Promise<T>, limitMs?: number, env: Readonly<Record<string, string | undefined>> = process.env): Promise<T> {
  if (containerRouteOf(env) === undefined) return work();
  const rung = wireRungOf(env);
  const limit = limitMs ?? cellLimitOf(cell.class, rung);
  const start = performance.now();
  /** This function adds the record of the cluster after the cell. The limit and the span of the cell do not have its time. */
  const record = (failure?: string): Promise<void> =>
    recordCluster({ arm: cell.class, cell: cell.line, ms: performance.now() - start, ...(failure === undefined ? {} : { failure }) }, env);
  /** This function starts the work with the limit. */
  const limited = async (): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new CellLimitError(cellLimitText(cell, rung, limit, lastRouteEvents(start)))), limit);
    });
    try {
      // After the limit, `race` drops a late error of the work.
      return await Promise.race([work(), late]);
    } catch (error) {
      // A cell can start a scenario in a worker, with a limit of its own. The error then names the two.
      const place = `${cell.class}, ${cell.line}: `;
      if (error instanceof CellLimitError && !error.message.startsWith(place)) throw new CellLimitError(`${place}${error.message}`, { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
  let result: T;
  try {
    result = await observeWork("cell", { "rig.class": cell.class, "rig.cell": cell.line, "rig.rung": rung }, limited);
  } catch (error) {
    await record(errorMessage(error));
    throw error;
  }
  await record();
  return result;
}
