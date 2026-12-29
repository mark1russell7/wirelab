/**
 * The waits of the suites. In a page, the records of a scripted server are a copy that follows the server with a delay.
 * Thus a client can have a message before the copy has the request that brought it. A wait closes this gap.
 */

/** A copy of the records of a scripted server that runs in another process. */
export interface RecordsCopy {
  /** This method reads the records of the server at once. */
  refresh(): Promise<void>;
}

/** The copies of the servers that run. In Node.js there is none, because a test reads the records of the server. */
const copies = new Set<RecordsCopy>();

/** This function adds a copy that each wait reads again. It gives a function that removes the copy. */
export function followedBy(copy: RecordsCopy): () => void {
  copies.add(copy);
  return () => void copies.delete(copy);
}

/** This function waits for the given time. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * This function waits until `check` gives true, or until the limit. It gives true when `check` gave true.
 *
 * After `check` gave true, the function reads the records of each server again. The server records a request before it
 * replies. Thus the records then have each request that came before the state that `check` saw.
 */
export async function until(check: () => boolean, limitMs: number): Promise<boolean> {
  const end = performance.now() + limitMs;
  while (!check()) {
    if (performance.now() >= end) return false;
    await pause(10);
  }
  await Promise.all([...copies].map((copy) => copy.refresh()));
  return true;
}
