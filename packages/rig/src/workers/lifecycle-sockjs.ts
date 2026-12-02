/**
 * The cells and the sequence driver of the lifecycle target of `sockjs-client`. The lifecycle worker loads this module.
 *
 * The transport `xhr-streaming` waits for the load of the page when the page has a document. So the module gives the
 * worker a small page before it loads `sockjs-client`: a document that loads, and the events of a window. The peer is a
 * small SockJS server. Each receiving request of `xhr_streaming` is one session. The peer holds the request open.
 * F0095 is the known instance.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { LifecycleDriver, LifecycleObservation, LifecycleState } from "../targets/target.ts";

/**
 * The document of the page. It is not loaded until `loadPage` runs. A page with no domain has a null origin, and
 * `sockjs-client` then turns off `xhr-streaming`.
 */
const page = { readyState: "loading", body: null as object | null, domain: "127.0.0.1" };

/** The window of the page: it gives the `load` event to the listeners of `sockjs-client`. */
const window = new EventTarget();

/** The number of listeners of the `load` event of the window. A client that waits for the load adds one. */
let loadListeners = 0;

Object.assign(globalThis, {
  document: page,
  addEventListener: (type: string, listener: Parameters<EventTarget["addEventListener"]>[1], options?: Parameters<EventTarget["addEventListener"]>[2]) => {
    if (type === "load") loadListeners += 1;
    window.addEventListener(type, listener, options);
  },
  removeEventListener: window.removeEventListener.bind(window),
});

/** This function ends the load of the page and sends the `load` event. */
function loadPage(): void {
  page.readyState = "complete";
  page.body = {};
  window.dispatchEvent(new Event("load"));
}

/** The minimal interface of a SockJS client that the target uses. */
interface Client {
  readonly readyState: number;
  close(): void;
}

/** The constructor of `sockjs-client`. The module loads it after the page exists, because `xhr-streaming` reads the document at its load. */
const { default: SockJS } = (await import("sockjs-client")) as unknown as { default: new (url: string, reserved: null, options: object) => Client };

/** The state of a client from its `readyState`: CONNECTING is connecting, OPEN is open, and CLOSING and CLOSED are closed. */
const stateOf = (client: Client): LifecycleState => (client.readyState === 0 ? "connecting" : client.readyState === 1 ? "open" : "closed");

/** A SockJS peer and its live sessions. */
interface Peer {
  readonly url: string;
  /** The receiving requests of `xhr_streaming` that are open. */
  readonly live: Set<ServerResponse>;
  close(): Promise<void>;
}

/** The reply of `/info`, from the section "Info test" of the protocol document. */
const INFO = JSON.stringify({ websocket: false, origins: ["*:*"], cookie_needed: false, entropy: 2_903_102_217 });

/**
 * This function starts a SockJS peer. Each receiving request gets the prelude of `xhr_streaming`. When `open` is true, the
 * open frame comes after the prelude. The peer holds each receiving request open.
 */
async function startPeer(open: boolean): Promise<Peer> {
  const live = new Set<ServerResponse>();
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-credentials": "true" };
    if (request.url?.startsWith("/echo/info") === true) {
      response.writeHead(200, { ...cors, "content-type": "application/json; charset=UTF-8" }).end(INFO);
    } else if (request.url?.endsWith("/xhr_streaming") === true) {
      live.add(response);
      response.on("close", () => live.delete(response));
      response.writeHead(200, { ...cors, "content-type": "application/javascript; charset=UTF-8" });
      response.write(`${"h".repeat(2048)}\n`);
      if (open) response.write("o\n");
    } else {
      response.writeHead(404, cors).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/echo`,
    live,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** This function waits until `done` gives true, for `ms` milliseconds at most. */
async function until(done: () => boolean, ms: number): Promise<void> {
  for (let waited = 0; waited < ms && !done(); waited += 10) await delay(10);
}

/** This function starts a client on the transport `xhr-streaming` of `peer`. */
const clientOf = (peer: Peer): Client => new SockJS(peer.url, null, { transports: ["xhr-streaming"] });

/**
 * This function starts one cell. When `loaded` is false, the page loads after the close. Otherwise it loads before the
 * client starts, and the close comes while the transport waits for its open frame.
 */
async function closeCell(loaded: boolean): Promise<LifecycleObservation> {
  const peer = await startPeer(false);
  if (loaded) loadPage();
  const client = clientOf(peer);
  try {
    if (loaded) await until(() => peer.live.size > 0, 3_000);
    else await until(() => loadListeners > 0, 3_000);
    client.close();
    if (!loaded) loadPage();
    await delay(500);
    return { state: stateOf(client), peerSessions: peer.live.size };
  } finally {
    await peer.close();
  }
}

/** The cells of the target, by name. */
export const cells: Readonly<Record<string, () => Promise<LifecycleObservation>>> = {
  "close-before-open-frame": () => closeCell(true),
  "close-during-page-load": () => closeCell(false),
};

/** The sequence driver: an open client on the transport `xhr-streaming` of a page that loaded. */
export const sequences: Readonly<Record<string, () => Promise<LifecycleDriver>>> = {
  close: async () => {
    const peer = await startPeer(true);
    loadPage();
    const client = clientOf(peer);
    await until(() => client.readyState === 1, 3_000);
    if (client.readyState !== 1) {
      await peer.close();
      throw new Error("The SockJS client did not open in 3000 ms.");
    }
    return {
      call: () => client.close(),
      observe: () => ({ state: stateOf(client), peerSessions: peer.live.size }),
      dispose: async () => {
        client.close();
        await peer.close();
      },
    };
  },
};
