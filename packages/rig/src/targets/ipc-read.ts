/**
 * The read of the value targets of `apache-arrow` (C022 and C023). The bytes come from memory, or from one HTTP
 * response of a scripted peer on the route of `src/peer-route.ts`. At the rung `container`, the fault proxy splits and
 * delays that response.
 */
import { tableFromIPC } from "apache-arrow";
import { withBytesPeer } from "../peer-route.ts";

/** The source of the bytes of a read: `memory`, or `wire` for the response of a scripted peer. */
export type IpcVia = "memory" | "wire";

/**
 * This function reads `bytes` from `via` with `tableFromIPC`. It gives the values of the column `column` as one line.
 * Over the wire, `tableFromIPC` gets the promise of the response. Thus the async reader reads the body in the pieces of
 * the socket. The signal `signal` stops the fetch at the time limit of the case.
 */
export async function columnLine(bytes: Uint8Array, column: string, via: IpcVia, signal: AbortSignal): Promise<string[]> {
  const table = via === "memory" ? tableFromIPC(bytes) : await withBytesPeer(bytes, (url) => tableFromIPC(fetch(url, { signal })));
  return [`${column} ${JSON.stringify(Array.from(table.getChild(column) ?? []))}`];
}
