/**
 * The waits of the value targets. A case waits on a state, not on a fixed time. A stall of the process can end a fixed
 * wait before the state, and then the bad case gives the value of its control.
 */

/** This function gives a promise that settles after `ms` milliseconds. */
export const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * This function waits until `done()` is true. A chain of timers can come before the state, and a stall of the process
 * can end a fixed wait first. When `limitMs` passes first, the function throws with `what`. Then the case gives an
 * error, not a value of a wrong state.
 */
export async function until(what: string, done: () => boolean, limitMs = 1_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!done()) {
    if (Date.now() >= end) throw new Error(`The wait for ${what} passed its limit of ${String(limitMs)} ms.`);
    await tick(5);
  }
}
