/**
 * The helpers of the drivers of C013. A driver keeps its peer open from its start to its dispose, so it holds the scoped
 * peer of a target open with `heldPeer`.
 */
import { setTimeout as delay } from "node:timers/promises";

/** A peer that `heldPeer` keeps open, and the function that ends its use. */
export interface HeldPeer<P> {
  readonly peer: P;
  /** This function ends the use of the peer and waits until the peer stops. */
  release(): Promise<void>;
}

/**
 * This function starts `withPeer` and gives its peer while `withPeer` waits. The peer stops after `release`. A peer that
 * stops before its use gives an error.
 */
export async function heldPeer<P>(withPeer: (use: (peer: P) => Promise<void>) => Promise<void>): Promise<HeldPeer<P>> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let give: (peer: P) => void = () => undefined;
  const ready = new Promise<P>((resolve) => (give = resolve));
  const stopped = withPeer(async (peer) => {
    give(peer);
    await released;
  });
  const early = stopped.then(() => {
    throw new Error("The peer stopped before its use.");
  });
  const peer = await Promise.race([ready, early]);
  // The race keeps no handler on `early` after a peer comes, so a later end of the peer is not an unhandled rejection.
  early.catch(() => undefined);
  return {
    peer,
    release: async () => {
      release();
      await stopped;
    },
  };
}

/** This function waits until `isOpen` gives true. After `ms` milliseconds it throws an error that names `what`. */
export async function untilOpen(isOpen: () => boolean, ms: number, what: string): Promise<void> {
  for (let waited = 0; !isOpen(); waited += 10) {
    if (waited >= ms) throw new Error(`${what} did not open in ${String(ms)} ms.`);
    await delay(10);
  }
}

/** This function starts `open` and gives its result. When `open` throws, it starts `cleanup` and throws the error again. */
export async function openOrClean<T>(open: () => Promise<T>, cleanup: () => Promise<void>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    await cleanup();
    throw error;
  }
}
