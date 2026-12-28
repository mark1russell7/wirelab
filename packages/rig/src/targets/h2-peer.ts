/** The HTTP/2 peer of the targets of `@connectrpc/connect-node`: a server of `node:http2` with its live sessions. */
import { createServer, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

/** An HTTP/2 peer. The path `/echo` gives an empty reply, and each other path gives no reply. */
export interface H2Peer {
  readonly url: string;
  /** The sessions that are open on the peer. */
  readonly sessions: ReadonlySet<ServerHttp2Session>;
}

/** This function waits for `ms` milliseconds. The timer does not hold the process open. */
export const delayFor = (ms: number): Promise<undefined> => delay(ms, undefined, { ref: false });

/** This function starts a peer on a free port of the loopback address, gives it to `use`, and then ends each session and the server. */
export async function withH2Peer<T>(use: (peer: H2Peer) => Promise<T>): Promise<T> {
  const sessions = new Set<ServerHttp2Session>();
  const server = createServer();
  server.on("session", (session) => {
    sessions.add(session);
    session.on("error", () => undefined);
    session.once("close", () => sessions.delete(session));
  });
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => undefined);
    if (headers[":path"] === "/echo") stream.respond({ ":status": 200 }, { endStream: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use({ url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, sessions });
  } finally {
    for (const session of sessions) session.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
