/**
 * The scenarios of C008 for the IPC transport of `viem`, on the release of the rig and on the release with the fix. The
 * peer gives the reply of `eth_chainId`. The documented outcome is a value or a rejected request.
 */
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient } from "viem";
import * as fixed from "viem-2.58.1";
import { ipc } from "viem/node";
import { ipc as fixedIpc } from "viem-2.58.1/node";
import { errorMessage } from "@mark1russell7/text";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The kinds of reply of the peer. `valid`: the chain id, with the id of the request. `cut`: a JSON text with no value. */
type IpcReply = "valid" | "cut";

/** This function starts an IPC peer that gives `reply` to each request, and gives its path. */
async function startIpcPeer(reply: IpcReply): Promise<string> {
  const name = `wirelab-c008-${String(process.pid)}-${String(Math.random()).slice(2, 10)}`;
  const path = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
  const server = createServer((socket) => {
    socket.on("data", (data) => {
      const { id } = JSON.parse(String(data)) as { readonly id: number };
      socket.write(reply === "valid" ? JSON.stringify({ jsonrpc: "2.0", id, result: "0x1" }) : `{"jsonrpc":"2.0","id":${String(id)},"result":}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return path;
}

/** This function sends `eth_chainId` to a peer that gives `reply`, with the client of the release `release`. */
async function chainId(release: "base" | "fixed", reply: IpcReply): Promise<EscapeOutcome> {
  const path = await startIpcPeer(reply);
  const options = { retryCount: 0, timeout: 1_000, reconnect: false } as const;
  const client = release === "base" ? createPublicClient({ transport: ipc(path, options) }) : fixed.createPublicClient({ transport: fixedIpc(path, options) });
  return client.getChainId().then(
    (value): EscapeOutcome => ({ settled: true, outcome: `resolved ${String(value)}` }),
    (error: unknown): EscapeOutcome => ({ settled: true, outcome: `rejected ${error instanceof Error ? error.name : errorMessage(error)}` }),
  );
}

/** The scenarios of the targets `viem/ipc` and `viem-fixed/ipc`. */
export const scenarios: EscapeScenarios = {
  "base-valid": () => chainId("base", "valid"),
  "base-cut": () => chainId("base", "cut"),
  "fixed-valid": () => chainId("fixed", "valid"),
  "fixed-cut": () => chainId("fixed", "cut"),
};
