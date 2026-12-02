/**
 * The abort signal of the caller for one call of a reply target. It joins the signal of the time limit of the rig and
 * the abort of the call options.
 */
import type { CallOptions } from "./target.ts";

/**
 * This function gives the abort signal of one call. The signal aborts with `signal`, the signal of the time limit of
 * the rig. It also aborts `abortAfterMs` of `call` after the start. The function `stop` stops the timer of the caller.
 */
export function callerSignal(signal: AbortSignal, call: CallOptions | undefined): { readonly signal: AbortSignal; stop(): void } {
  const after = call?.abortAfterMs;
  if (after === undefined) return { signal, stop: () => undefined };
  const caller = new AbortController();
  const timer = setTimeout(() => caller.abort(), after);
  return { signal: AbortSignal.any([signal, caller.signal]), stop: () => clearTimeout(timer) };
}
