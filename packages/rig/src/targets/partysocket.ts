/**
 * The cause target of `partysocket`: `close()` with a close code that the WebSocket API rejects. A peer of `ws` accepts
 * each connection. `partysocket` uses the global WebSocket of Node.js, which accepts only the codes 1000 and 3000 to 4999.
 */
import type { AddressInfo } from "node:net";
import ReconnectingWebSocket from "partysocket/ws";
import { WebSocketServer } from "ws";
import { outcomeOf, type Outcome } from "../outcome.ts";
import type { CauseTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const PARTYSOCKET = { package: "partysocket", version: "1.3.0" } as const;

/** The close code of the target. The WebSocket API rejects it with an `InvalidAccessError`. */
const CODE = 1001;

/** The part of a socket that the target uses: the socket of the WebSocket API, or a `ReconnectingWebSocket`. */
interface Closable {
  addEventListener(type: "open" | "error", listener: () => void, options?: { readonly once?: boolean }): void;
  close(code?: number, reason?: string): void;
}

/** This function starts a peer that accepts each connection, gives the URL of the peer to `use`, and gives the result of `use`. */
async function withPeer<T>(use: (url: string) => Promise<T>): Promise<T> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    return await use(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/`);
  } finally {
    // The peer ends each connection, also the inner socket that the trigger leaves open (F0038).
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function waits for the open event of `socket`. An error event before it rejects. */
const opened = (socket: Closable): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The socket did not open.")), { once: true });
  });

/**
 * The cause target of F0038. `partysocket` copies the WebSocket API, so the reference is that API. Its `close(1001)`
 * throws an `InvalidAccessError`. `close(1001)` of a `ReconnectingWebSocket` drops that error, and the caller gets no error.
 */
export const partysocketCloseCodeTarget: CauseTarget = {
  id: "partysocket/close-code",
  ...PARTYSOCKET,
  state: "open",
  step: "catch-all drops the error",
  reference: "close(1001) of an open socket of the WebSocket API that partysocket copies",
  trigger: "close(1001) of an open ReconnectingWebSocket of partysocket/ws",
  run: (input): Promise<Outcome> =>
    withPeer((url) =>
      outcomeOf(async () => {
        const socket: Closable = input === "reference" ? new WebSocket(url) : new ReconnectingWebSocket(url, [], { maxRetries: 0 });
        await opened(socket);
        try {
          socket.close(CODE);
          return ["no error"];
        } finally {
          // A valid close ends the socket of the reference, which the bad code did not close.
          if (input === "reference") socket.close();
        }
      }, 5_000),
    ),
};
