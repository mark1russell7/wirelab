/**
 * The scenarios of C007 for `viem`. The peer closes the socket before the reply of a subscription request. Each
 * scenario also starts on the fixed release 2.58.1, as a control.
 */
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webSocket } from "viem";
import { webSocket as fixedWebSocket } from "viem-2.58.1";
import { ipc } from "viem/node";
import { ipc as fixedIpc } from "viem-2.58.1/node";
import { openWsPeer, settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of each call. The request timeout of the client is 1 s, and its retry count is 0. */
const LIMIT_MS = 3_000;

/** The release of `viem` of a scenario: `base` is 2.58.0, `fixed` is 2.58.1. */
type Release = "base" | "fixed";

/** The part of the value of a transport that the scenarios use. The two releases give the same shape. */
interface Subscriber {
  subscribe(args: { params: ["newHeads"]; onData: (data: unknown) => void; onError?: (error: unknown) => void }): Promise<{ unsubscribe: () => Promise<unknown> }>;
}

/** This function gives the text of the call to `settle` when the call resolves or rejects. */
function settleOn(call: Promise<unknown>, settle: (outcome: string) => void): void {
  call.then(
    () => settle("resolved"),
    (error: unknown) => settle(`rejected ${typeof error === "object" && error !== null ? error.constructor.name : String(error)}`),
  );
}

/** This function sends `eth_subscribe` over IPC. The peer closes the socket when it gets the request. */
async function ipcSubscribeCut(release: Release): Promise<EscapeOutcome> {
  const name = `wirelab-c007-${String(process.pid)}-${String(Math.random()).slice(2, 10)}`;
  const path = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
  const server = createServer((socket) => {
    socket.on("data", (data) => {
      if (String(data).includes("eth_subscribe")) socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  const options = { reconnect: false, timeout: 1_000 } as const;
  const value: Subscriber | undefined = release === "base" ? ipc(path, options)({ retryCount: 0 }).value : fixedIpc(path, options)({ retryCount: 0 }).value;
  const subscription = value?.subscribe({ params: ["newHeads"], onData: () => undefined, onError: () => undefined });
  const outcome = await settleWithin(LIMIT_MS, (settle) => settleOn(subscription ?? Promise.reject(new Error("no subscribe")), settle));
  server.close();
  return outcome;
}

/**
 * This function subscribes over a WebSocket. The peer closes the first socket 50 ms after the reply. The scenario
 * unsubscribes while the socket is closed, before the client connects again after 1.5 s.
 */
async function wsUnsubscribeAfterCut(release: Release): Promise<EscapeOutcome> {
  let first = true;
  const peer = await openWsPeer((socket) => {
    const isFirst = first;
    first = false;
    socket.on("message", (raw: Buffer) => {
      const request = JSON.parse(raw.toString()) as { readonly id: number | null; readonly method: string };
      if (request.method === "eth_subscribe") {
        socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: "0xabc" }));
        if (isFirst) setTimeout(() => socket.terminate(), 50);
      } else if (request.id !== null) socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: true }));
    });
  });
  const url = `ws://127.0.0.1:${String(peer.port)}`;
  const options = { reconnect: { delay: 1_500, attempts: 5 }, keepAlive: false, timeout: 1_000 } as const;
  const value: Subscriber | undefined = release === "base" ? webSocket(url, options)({ retryCount: 0 }).value : fixedWebSocket(url, options)({ retryCount: 0 }).value;
  const subscription = await value?.subscribe({ params: ["newHeads"], onData: () => undefined, onError: () => undefined });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const outcome = await settleWithin(LIMIT_MS, (settle) => settleOn(subscription?.unsubscribe() ?? Promise.reject(new Error("no unsubscribe")), settle));
  await peer.close();
  return outcome;
}

/** The scenarios of the target `viem/subscribe`. */
export const scenarios: EscapeScenarios = {
  "ipc-subscribe-cut": () => ipcSubscribeCut("base"),
  "ipc-subscribe-cut-fixed": () => ipcSubscribeCut("fixed"),
  "ws-unsubscribe-after-cut": () => wsUnsubscribeAfterCut("base"),
  "ws-unsubscribe-after-cut-fixed": () => wsUnsubscribeAfterCut("fixed"),
};
