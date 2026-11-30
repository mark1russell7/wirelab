/**
 * The parent side of the decode probes (C020 and C021). It starts one decoder in a new worker with a limit of time and
 * a limit of heap memory. A decoder that loops with no end cannot stop itself, so only the end of its worker stops it.
 */
import { Worker } from "node:worker_threads";
import type { DecodeInput, DecodeReport } from "./decode-worker.ts";
import type { Outcome } from "./outcome.ts";

/** The limits of one decode. */
export interface DecodeLimits {
  /** The time in ms after which the parent ends the worker. */
  readonly timeMs: number;
  /** The size in MB of the old generation of the heap of the worker. */
  readonly heapMb: number;
}

/** The outcome of one decode: an outcome of the rig, or the end of the worker at its limit of heap memory. */
export type DecodeOutcome = Outcome | { readonly kind: "memory"; readonly heapMb: number };

/** The decoder of a target: the URL of its module and the name of the decoder in the module. */
export interface DecoderRef {
  readonly module: string;
  readonly name: string;
}

/** This function starts the decoder `decoder` on `bytes` in a new worker and gives its outcome. */
export function runDecode(decoder: DecoderRef, bytes: Uint8Array, limits: DecodeLimits): Promise<DecodeOutcome> {
  const input: DecodeInput = { module: decoder.module, decoder: decoder.name, bytes };
  return new Promise<DecodeOutcome>((resolve) => {
    const worker = new Worker(new URL("./decode-worker.ts", import.meta.url), {
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
    });
    let done = false;
    const end = (outcome: DecodeOutcome): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      resolve(outcome);
      void worker.terminate();
    };
    const limit = setTimeout(() => end({ kind: "timeout", limitMs: limits.timeMs }), limits.timeMs);
    worker.once("message", (report: DecodeReport) => end(report));
    worker.once("error", (error: Error & { readonly code?: unknown }) => {
      if (error.code === "ERR_WORKER_OUT_OF_MEMORY") end({ kind: "memory", heapMb: limits.heapMb });
      else end({ kind: "error", name: "WorkerError", code: String(error.code ?? ""), message: error.message });
    });
    worker.once("exit", (code) => end({ kind: "error", name: "WorkerExit", code: String(code), message: "The worker ended with no report." }));
  });
}

/** This function gives a short text of a decode outcome for a report. */
export function decodeText(outcome: DecodeOutcome): string {
  if (outcome.kind === "value") return `value ${JSON.stringify(outcome.values)}`;
  if (outcome.kind === "error") return `error ${outcome.code || outcome.name}: ${outcome.message}`;
  if (outcome.kind === "timeout") return `timeout after ${String(outcome.limitMs)} ms`;
  return `heap limit of ${String(outcome.heapMb)} MB`;
}
