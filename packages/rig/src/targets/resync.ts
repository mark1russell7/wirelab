/**
 * The targets of C019: after a framing error, the client keeps the connection and resumes parsing at an arbitrary
 * byte. Each case gives a bad frame to a transport of the client, and then valid replies. A correct client closes the
 * connection, raises an error, or resynchronizes at the start of the next reply. It does not give a value from payload
 * bytes.
 */
import { createPublicClient, webSocket } from "viem";
import { createPublicClient as fixedCreatePublicClient, webSocket as fixedWebSocket } from "viem-2.58.1";
import { outcomeOf } from "../outcome.ts";
import { openWsPeer } from "./escape-peer.ts";
import { ipcLines, IPC_REFERENCE, type ViemRelease } from "./frame-bounds.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. Each request of a case waits for its reply up to 1 s. */
const LIMIT_MS = 10_000;

/** The text of a request that got the chain id 1. */
export const RESOLVED = "resolved 1";

/** The text of a request that got no reply in the timeout of the client. */
export const TIMED_OUT = "rejected TimeoutError";

/** The count of requests of a WebSocket case. */
const WS_REQUESTS = 3;

/**
 * The character of a reply of the IPC peer where its second part starts. The reply is
 * `{"jsonrpc":"2.0","id":1,"result":"0x1"}`, so the second part starts inside the value `2.0`.
 */
export const SPLIT_AT = 13;

/** The time in milliseconds after the last request, before the peer counts its open sockets. */
const SETTLE_MS = 200;

/** This function gives the text of the result of one request. */
const resultLine = (call: Promise<number>): Promise<string> =>
  call.then(
    (id) => `resolved ${String(id)}`,
    (error: unknown) => `rejected ${error instanceof Error ? error.name : String(error)}`,
  );

/**
 * This function starts a WebSocket peer that answers each JSON-RPC request. Before its first reply, it sends the text
 * frame `before`. Then it sends `WS_REQUESTS` requests with `eth_chainId` over the WebSocket transport of `release`,
 * one at a time. It gives the result of each request, and then the count of sockets that stay open at the peer.
 */
export async function wsLines(release: ViemRelease, before: string): Promise<string[]> {
  let replies = 0;
  let open = 0;
  const peer = await openWsPeer((socket) => {
    open += 1;
    socket.on("close", () => {
      open -= 1;
    });
    socket.on("message", (raw: Buffer) => {
      const request = JSON.parse(raw.toString()) as { readonly id: number };
      if (replies === 0 && before !== "") socket.send(before);
      replies += 1;
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: "0x1" }));
    });
  });
  try {
    const url = `ws://${peer.authority}`;
    const options = { retryCount: 0, timeout: 1_000, reconnect: false, keepAlive: false } as const;
    const client = release === "base" ? createPublicClient({ transport: webSocket(url, options) }) : fixedCreatePublicClient({ transport: fixedWebSocket(url, options) });
    const lines: string[] = [];
    for (let index = 0; index < WS_REQUESTS; index += 1) lines.push(await resultLine(client.getChainId()));
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return [...lines, `open sockets ${String(open)}`];
  } finally {
    await peer.close();
  }
}

/** The lines of a correct client in a WebSocket case: each request gets its reply, and the peer has one open socket. */
export const WS_REFERENCE: readonly string[] = [...Array.from({ length: WS_REQUESTS }, () => RESOLVED), "open sockets 1"];

/** The bytes that the IPC peer writes before its first reply. */
const IPC_BAD = { none: "", "stray closing brace": "}\n" } as const;

/** This function makes one case of the IPC target of `viem`. */
function ipcCase(bad: keyof typeof IPC_BAD, next: "valid frames follow" | "chunk starts inside a payload"): ValueCase {
  const control = bad === "none";
  const split = next === "chunk starts inside a payload";
  const what = `${control ? "the peer writes no bad frame" : `the peer writes a ${bad} before its first reply`}${split ? ", and splits that reply inside a value" : ""}`;
  const dims = control ? { transport: "ipc", next } : { transport: "ipc", bad, next };
  return {
    dims,
    detail: `${Object.values(dims).join(" | ")} | ${what}`,
    ...(control ? { control } : {}),
    expected: IPC_REFERENCE,
    run: () => outcomeOf(() => ipcLines("base", IPC_BAD[bad], split ? SPLIT_AT : undefined), LIMIT_MS),
  };
}

/** The text frames that the WebSocket peer sends before its first reply. */
const WS_BAD = { none: "", "frame that is not JSON": "this is not JSON" } as const;

/** This function makes one case of the WebSocket target of `viem`. */
function wsCase(bad: keyof typeof WS_BAD): ValueCase {
  const control = bad === "none";
  const dims = control ? { transport: "websocket", next: "valid frames follow" } : { transport: "websocket", bad, next: "valid frames follow" };
  const what = control ? "the peer sends no bad frame" : `the peer sends a ${bad} before its first reply`;
  return {
    dims,
    detail: `${Object.values(dims).join(" | ")} | ${what}`,
    ...(control ? { control } : {}),
    expected: WS_REFERENCE,
    run: () => outcomeOf(() => wsLines("base", WS_BAD[bad]), LIMIT_MS),
  };
}

/**
 * The target `viem/ipc-resync`. The IPC transport of `viem` 2.58.0 counts braces, and a stray closing brace sets the
 * count to -1 for the life of the socket. The transport keeps the socket, and finds no later reply (F0152). The release
 * 2.58.1 has the fix of `viem` #5573.
 */
export const viemIpcResyncTarget: ValueTarget = {
  id: "viem/ipc-resync",
  package: "viem",
  version: "2.58.0",
  cases: [
    ipcCase("none", "valid frames follow"),
    ipcCase("none", "chunk starts inside a payload"),
    ipcCase("stray closing brace", "valid frames follow"),
    ipcCase("stray closing brace", "chunk starts inside a payload"),
  ],
};

/**
 * The target `viem/ws-resync`. With `reconnect: false`, the WebSocket transport of `viem` 2.58.0 drops its client after a
 * frame that is not JSON, but it does not close the socket. The next request opens a second socket (F0154). The
 * release 2.58.1 has the fix of `viem` #5597.
 */
export const viemWsResyncTarget: ValueTarget = { id: "viem/ws-resync", package: "viem", version: "2.58.0", cases: [wsCase("none"), wsCase("frame that is not JSON")] };

/** Each target of C019. */
export const resyncTargets: readonly ValueTarget[] = [viemIpcResyncTarget, viemWsResyncTarget];
