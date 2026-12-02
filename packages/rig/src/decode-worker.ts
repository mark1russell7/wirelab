/**
 * The worker of the decode probes (C020 and C021). It imports the module of a target and starts one decoder of the
 * module on the bytes, or on the response of the URL. It gives the values or the error to the parent. A decoder that does
 * not end keeps the worker busy, and the parent ends the worker at its time limit.
 */
import { parentPort, workerData } from "node:worker_threads";
import type { Decoders } from "./targets/target.ts";

/** The input of the worker: the bytes, or the URL of a scripted peer that sends the bytes. */
export type DecodeInput =
  | { readonly module: string; readonly decoder: string; readonly bytes: Uint8Array }
  | { readonly module: string; readonly decoder: string; readonly url: string };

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
  // The decoder gets the promise of the response, so it reads the body from the socket with its own reader.
  report = { kind: "value", values: [...(await decode("url" in input ? fetch(input.url) : input.bytes))] };
} catch (error) {
  const { name, message, code } = error instanceof Error ? (error as Error & { readonly code?: unknown }) : { name: typeof error, message: String(error), code: undefined };
  report = { kind: "error", name, code: code === undefined ? "" : String(code), message };
}
parentPort?.postMessage(report);
