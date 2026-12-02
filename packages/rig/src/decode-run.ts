/**
 * The parent side of the decode probes (C020 and C021). It starts one decoder in a new worker with a limit of time and
 * a limit of heap memory. A decoder that loops with no end cannot stop itself, so only the end of its worker stops it.
 *
 * The decoder reads the bytes from memory, or from the HTTP response of a scripted peer on the route of
 * `peer-route.ts`. At the rung `container`, the fault proxy splits and delays that response.
 */
import { Worker } from "node:worker_threads";
import type { ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import type { DecodeInput, DecodeReport } from "./decode-worker.ts";
import type { Outcome } from "./outcome.ts";
import { startPeer } from "./peer-route.ts";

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

/**
 * The source of the bytes of a decode. `memory` gives the bytes to the worker. `wire` starts a scripted peer that sends
 * the bytes as the body of one HTTP response, and the decoder reads the response.
 */
export type DecodeVia = "memory" | "wire";

/** The path of the response of the scripted peer of a decode over the wire. */
const WIRE_PATH = "/ipc";

/**
 * This function starts the decoder `decoder` on `bytes` in a new worker and gives its outcome. With `via` set to `wire`,
 * the worker reads the bytes from a scripted peer, and the function closes the peer after the outcome.
 */
export async function runDecode(decoder: DecoderRef, bytes: Uint8Array, limits: DecodeLimits, via: DecodeVia = "memory"): Promise<DecodeOutcome> {
  if (via === "memory") return decodeInWorker({ module: decoder.module, decoder: decoder.name, bytes }, limits);
  const peer: ScriptedServer = await startPeer({
    routes: [{ method: "GET", path: WIRE_PATH, replies: [{ status: 200, fields: { "content-type": "application/octet-stream" }, body: bytes }] }],
  });
  try {
    return await decodeInWorker({ module: decoder.module, decoder: decoder.name, url: `${peer.url}${WIRE_PATH}` }, limits);
  } finally {
    await peer.close();
  }
}

/** This function starts one decode of `input` in a new worker, and ends the worker at the limits `limits`. */
function decodeInWorker(input: DecodeInput, limits: DecodeLimits): Promise<DecodeOutcome> {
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
