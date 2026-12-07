/**
 * The probe of the route: the traffic of the client of one cell comes to the peer of that cell only. A cell stops its
 * peer at once. A client can send a request after that stop, for example a close packet that it does not wait for.
 * On a route with one port for each peer, such a late request comes to the peer of the next cell.
 *
 * The probe makes this late request on purpose. Each step waits for an event of a peer or of the client: a peer
 * listens, a peer closes, a request ends. Thus the order of the steps does not depend on a timer.
 */
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { peerAddressOf, peerListen } from "../peer-route.ts";

/** A peer of the probe. It records the path of each request that comes to it. */
export interface RecordingPeer {
  /** The URL of the peer on the route, with no path. */
  readonly url: string;
  /** The port where the peer listens. */
  readonly peerPort: number;
  /** The port that a client connects to: at the rung `container`, the port of the proxy of the pair of the peer. */
  readonly clientPort: number;
  /** The path of each request that came to the peer, in order. */
  readonly paths: readonly string[];
  /** This function closes the peer and each connection of it. It settles when the peer does not listen. */
  stop(): Promise<void>;
}

/** This function starts a recording peer on the route of `env`. It settles when the peer listens. */
export async function startRecordingPeer(env: Readonly<Record<string, string | undefined>> = process.env): Promise<RecordingPeer> {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    response.end("ok");
  });
  const listen = peerListen(env);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listen.port, listen.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = peerAddressOf(server, env);
  return {
    url: `http://${address.authority}`,
    peerPort: (server.address() as AddressInfo).port,
    clientPort: address.port,
    paths,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** The time in ms after which a request of the probe ends with an error. It is a bound of a fault, not a step of the probe. */
const REQUEST_LIMIT_MS = 10_000;

/**
 * This function makes one GET request for `url` on a new connection. It gives `status 200` for a reply with that
 * status, or `error` and the code of the error when no reply comes. It does not reject.
 */
export function requestOutcome(url: string): Promise<string> {
  return new Promise((resolve) => {
    const request = get(url, { agent: false }, (response) => {
      response.resume();
      response.once("end", () => resolve(`status ${String(response.statusCode)}`));
      response.once("error", (error) => resolve(`error ${(error as NodeJS.ErrnoException).code ?? error.message}`));
    });
    request.once("error", (error) => resolve(`error ${(error as NodeJS.ErrnoException).code ?? error.message}`));
    request.setTimeout(REQUEST_LIMIT_MS, () => request.destroy(new Error(`no reply in ${String(REQUEST_LIMIT_MS)} ms`)));
  });
}

/** What the probe of a late request saw. */
export interface LateRequest {
  /** The peer of the first cell, after its stop. */
  readonly first: RecordingPeer;
  /** The peer of the second cell, after its stop. */
  readonly second: RecordingPeer;
  /** The outcome of the request of the first cell, while its peer listens. */
  readonly firstOutcome: string;
  /** The outcome of the late request: a request to the URL of the first cell, while only the peer of the second cell listens. */
  readonly lateOutcome: string;
  /** The outcome of the request of the second cell, after the late request ended. */
  readonly secondOutcome: string;
}

/**
 * This function makes a late request of one cell during the next cell, on the route of `env`. The first cell starts a
 * peer, makes one request and stops the peer. The second cell starts its peer. Then a request goes to the URL of the
 * first cell, and after its end a request goes to the URL of the second cell.
 *
 * On a correct route, the peer of the second cell sees only the path `/second`, and the late request gets no reply.
 */
export async function lateRequest(env: Readonly<Record<string, string | undefined>> = process.env): Promise<LateRequest> {
  const first = await startRecordingPeer(env);
  let firstOutcome: string;
  try {
    firstOutcome = await requestOutcome(`${first.url}/first`);
  } finally {
    await first.stop();
  }
  const second = await startRecordingPeer(env);
  try {
    const lateOutcome = await requestOutcome(`${first.url}/late`);
    const secondOutcome = await requestOutcome(`${second.url}/second`);
    return { first, second, firstOutcome, lateOutcome, secondOutcome };
  } finally {
    await second.stop();
  }
}

/** What the probe of two live peers saw. */
export interface LivePeers {
  /** The first peer, after its stop. */
  readonly first: RecordingPeer;
  /** The second peer, after its stop. */
  readonly second: RecordingPeer;
  /** The outcome of each request, in the order of the requests. */
  readonly outcomes: readonly string[];
}

/**
 * This function starts two peers that listen at the same time on the route of `env`. It makes a request to the first
 * peer, a request to the second peer, and a request to the first peer again. On a correct route, each peer sees only its
 * own requests.
 */
export async function livePeers(env: Readonly<Record<string, string | undefined>> = process.env): Promise<LivePeers> {
  const first = await startRecordingPeer(env);
  try {
    const second = await startRecordingPeer(env);
    try {
      const outcomes = [await requestOutcome(`${first.url}/first-1`), await requestOutcome(`${second.url}/second-1`), await requestOutcome(`${first.url}/first-2`)];
      return { first, second, outcomes };
    } finally {
      await second.stop();
    }
  } finally {
    await first.stop();
  }
}
