/**
 * The parent side of the lifecycle targets that run their client in a worker. A worker has its own globals. Thus a target
 * can give its client a page that loads, or its own WebSocket class. The other targets do not see it.
 *
 * A module of such a target is in the folder `src/workers`, because only a worker loads it. It exports `cells` and
 * `sequences` (refer to `WorkerLifecycleModule`). The worker loads the module,
 * starts one cell or one sequence driver, and gives each observation to the parent.
 */
import { Worker } from "node:worker_threads";
import { errorMessage } from "@mark1russell7/text";
import type { LifecycleDriver, LifecycleObservation } from "./target.ts";

/** A module that a lifecycle worker loads. */
export interface WorkerLifecycleModule {
  /** Each cell of the module, by its name. A cell gives its observation at its end. */
  readonly cells: Readonly<Record<string, () => Promise<LifecycleObservation>>>;
  /** Each sequence driver of the module, by its name. A driver gives its client when the client is open. */
  readonly sequences: Readonly<Record<string, () => Promise<LifecycleDriver>>>;
}

/** The input of a lifecycle worker. */
export interface LifecycleWorkerInput {
  readonly module: string;
  readonly kind: "cell" | "sequence";
  readonly name: string;
}

/** A message from a lifecycle worker. */
export type LifecycleWorkerMessage =
  | { readonly kind: "observation"; readonly observation: LifecycleObservation }
  | { readonly kind: "ready"; readonly observation: LifecycleObservation }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "disposed" };

/** A message to a lifecycle worker. */
export type LifecycleParentMessage = { readonly kind: "call"; readonly call: string } | { readonly kind: "dispose" };

/** The time in ms after which the parent ends a sequence worker that does not confirm its dispose. */
const DISPOSE_LIMIT_MS = 3_000;

/** This function starts a worker for the cell or the sequence `name` of `module`. */
const startWorker = (input: LifecycleWorkerInput): Worker => new Worker(new URL("../workers/lifecycle-worker-entry.ts", import.meta.url), { workerData: input });

/**
 * This function starts the cell `name` of `module` in a new worker and gives its observation. A failure of the cell, an
 * exit with no observation and a time past `limitMs` give an error. The lifecycle probe records the error as inconclusive.
 */
export function runCellInWorker(module: string, name: string, limitMs: number): Promise<LifecycleObservation> {
  return new Promise<LifecycleObservation>((resolve, reject) => {
    const worker = startWorker({ module, kind: "cell", name });
    let done = false;
    const end = (finish: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      finish();
      void worker.terminate();
    };
    const limit = setTimeout(() => end(() => reject(new Error(`The cell "${name}" gave no observation in ${String(limitMs)} ms.`))), limitMs);
    worker.on("message", (message: LifecycleWorkerMessage) => {
      if (message.kind === "observation") end(() => resolve(message.observation));
      else if (message.kind === "failed") end(() => reject(new Error(message.message)));
    });
    worker.once("error", (error) => end(() => reject(new Error(`The worker of the cell "${name}" failed: ${errorMessage(error)}`))));
    worker.once("exit", (code) => end(() => reject(new Error(`The worker of the cell "${name}" ended with code ${String(code)} and no observation.`))));
  });
}

/**
 * This function starts the sequence driver `name` of `module` in a new worker. It gives a driver when the client in the
 * worker is open. The worker sends an observation each 10 ms, so `observe` gives the last one.
 */
export function openDriverInWorker(module: string, name: string, limitMs: number): Promise<LifecycleDriver> {
  return new Promise<LifecycleDriver>((resolve, reject) => {
    const worker = startWorker({ module, kind: "sequence", name });
    let last: LifecycleObservation | undefined;
    let fault: string | undefined;
    let disposed: () => void = () => undefined;
    const confirmed = new Promise<void>((resolveDispose) => (disposed = resolveDispose));
    const limit = setTimeout(() => {
      reject(new Error(`The sequence driver "${name}" did not open in ${String(limitMs)} ms.`));
      void worker.terminate();
    }, limitMs);
    const driver: LifecycleDriver = {
      call: (call) => {
        if (fault !== undefined) throw new Error(fault);
        worker.postMessage({ kind: "call", call } satisfies LifecycleParentMessage);
      },
      observe: () => {
        if (fault !== undefined || last === undefined) throw new Error(fault ?? "The worker gave no observation.");
        return last;
      },
      dispose: async () => {
        worker.postMessage({ kind: "dispose" } satisfies LifecycleParentMessage);
        await Promise.race([confirmed, new Promise((resolveLimit) => setTimeout(resolveLimit, DISPOSE_LIMIT_MS))]);
        await worker.terminate();
      },
    };
    worker.on("message", (message: LifecycleWorkerMessage) => {
      if (message.kind === "ready") {
        last = message.observation;
        clearTimeout(limit);
        resolve(driver);
      } else if (message.kind === "observation") last = message.observation;
      else if (message.kind === "disposed") disposed();
      else {
        fault = message.message;
        clearTimeout(limit);
        reject(new Error(message.message));
      }
    });
    worker.once("error", (error) => {
      fault = `The worker of the sequence "${name}" failed: ${errorMessage(error)}`;
      clearTimeout(limit);
      reject(new Error(fault));
    });
    worker.once("exit", () => {
      fault ??= `The worker of the sequence "${name}" ended.`;
      disposed();
    });
  });
}
