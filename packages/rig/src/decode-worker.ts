/**
 * The worker of the decode probes (C020 and C021). It imports the module of a target and starts one decoder of the
 * module on the bytes. It gives the values or the error to the parent. A decoder that does not end keeps the worker busy, and
 * the parent ends the worker at its time limit.
 */
import { parentPort, workerData } from "node:worker_threads";
import type { Decoders } from "./targets/target.ts";

/** The input of the worker. */
export interface DecodeInput {
  /** The URL of the module of the decoders. */
  readonly module: string;
  /** The name of the decoder. */
  readonly decoder: string;
  readonly bytes: Uint8Array;
}

/** The report of the worker: the values of the decoder, or its error. */
export type DecodeReport =
  | { readonly kind: "value"; readonly values: readonly string[] }
  | { readonly kind: "error"; readonly name: string; readonly code: string; readonly message: string };

const input = workerData as DecodeInput;
let report: DecodeReport;
try {
  const decoders = ((await import(input.module)) as { readonly decoders: Decoders }).decoders;
  const decode = decoders[input.decoder];
  if (decode === undefined) throw new Error(`The module has no decoder "${input.decoder}".`);
  report = { kind: "value", values: decode(input.bytes) };
} catch (error) {
  const { name, message, code } = error instanceof Error ? (error as Error & { readonly code?: unknown }) : { name: typeof error, message: String(error), code: undefined };
  report = { kind: "error", name, code: code === undefined ? "" : String(code), message };
}
parentPort?.postMessage(report);
