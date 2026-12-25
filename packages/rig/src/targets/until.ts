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
export async function until(what: string, done: () => boolean, limitMs = 1_000, everyMs = 5): Promise<void> {
  if (!(await waitAtMost(done, limitMs, everyMs))) throw new Error(`The wait for ${what} passed its limit of ${String(limitMs)} ms.`);
}

/**
 * This function waits until `done()` is true, and it looks at each turn of the event loop. Use it for a state that a
 * fast loopback can end before the next timer. When `limitMs` passes first, the function throws with `what`.
 */
export async function untilTurn(what: string, done: () => boolean, limitMs = 1_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!done()) {
    if (Date.now() >= end) throw new Error(`The wait for ${what} passed its limit of ${String(limitMs)} ms.`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * This function waits until `done()` is true or `limitMs` passes. It gives true when `done()` is true. Use it only for a
 * wait that can end at its limit by design. Each other wait uses `until`.
 */
export async function waitAtMost(done: () => boolean, limitMs: number, everyMs = 5): Promise<boolean> {
  const end = Date.now() + limitMs;
  while (!done()) {
    if (Date.now() >= end) return false;
    await tick(everyMs);
  }
  return true;
}
