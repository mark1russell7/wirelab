/**
 * The targets of C005: a socket or a request that stays open after `close()` or after a failed try. Each case
 * starts a client on a peer in memory, then closes it or lets the try fail. It gives each resource of the client
 * that is still open. The control of each target gives a path where the client frees each resource.
 *
 * A case of `engine.io-client/fetch-close` also operates on a peer on the route. Then the ledger of the peer gives the
 * connections that stay open after `close()`, and the connections that open later.
 */
import { HttpClient, HttpResponse, HttpTransportType, HubConnectionBuilder, LogLevel, type HttpRequest, type IHttpConnectionOptions } from "@microsoft/signalr";
import type { ServerResponse } from "node:http";
import { Fetch, Socket } from "engine.io-client";
import { quietWithin } from "@mark1russell7/rigor-testkit/http";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import type { IpcVia } from "./ipc-read.ts";
import { startRoutePeer } from "./route-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The phases of the catalog. Each one is a value of the dimension `phase`. */
type Phase = "connecting" | "open";

/** The resources of the catalog. Each one is a value of the dimension `resource`. */
type Resource = "long-poll request" | "close POST" | "EventSource";

/**
 * This function gives the case of `call`. A control with no resource has only the dimension `phase`, because the catalog
 * names only the resources that stay open.
 */
function openCase(phase: Phase, resource: Resource | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: resource === undefined ? { phase } : { phase, resource },
    detail: `${phase} | ${what}`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** This function gives a promise that settles after the timers and the jobs that are due at this time. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

/** The handshake of the engine.io peer: no upgrade, and long ping times, so that no ping occurs in a case. */
const HANDSHAKE = '0{"sid":"rig","upgrades":[],"pingInterval":60000,"pingTimeout":60000,"maxPayload":1000000}';

/** The requests that the peer holds: each one stays in flight until the client aborts it. */
type Held = "handshake" | "long poll" | "close POST" | "none";

/**
 * This function starts a `Socket` of `engine.io-client` with the transport `Fetch` on a `fetch` in memory. As a server
 * does, the peer answers the long poll with the close packet when the close POST arrives. The peer holds the request of
 * `held` and answers each other request. The function closes the socket after the open, or during the handshake. It
 * gives each request that is still in flight after the close.
 */
async function pollRequests(held: Held): Promise<readonly string[]> {
  // Each request in flight, with the function that answers it.
  const open = new Map<string, (body: string) => void>();
  const answer = (name: string, body: string, hold: boolean, signal: AbortSignal | null | undefined): Promise<Response> => {
    if (!hold) return Promise.resolve(new Response(body, { status: 200 }));
    return new Promise((resolve, reject) => {
      open.set(name, (text) => {
        open.delete(name);
        resolve(new Response(text, { status: 200 }));
      });
      signal?.addEventListener("abort", () => {
        open.delete(name);
        reject(new Error("aborted"));
      });
    });
  };
  let gets = 0;
  const memoryFetch = (_url: unknown, init: RequestInit = {}): Promise<Response> => {
    if ((init.method ?? "GET") === "POST") {
      if (held !== "long poll") open.get("long poll")?.("1");
      return answer("close POST", "ok", held === "close POST", init.signal);
    }
    gets += 1;
    return gets === 1 ? answer("handshake", HANDSHAKE, held === "handshake", init.signal) : answer("long poll", "", true, init.signal);
  };
  const original = globalThis.fetch;
  globalThis.fetch = memoryFetch as typeof fetch;
  try {
    const socket = new Socket("http://peer.invalid", { transports: [Fetch] });
    if (held !== "handshake") await new Promise<void>((resolve) => socket.on("open", () => resolve()));
    await tick();
    socket.close();
    await tick();
    return [`in flight ${[...open.keys()].join(", ") || "none"}`];
  } finally {
    globalThis.fetch = original;
  }
}

/** The values of a client that frees each request. */
const NONE_OPEN = ["in flight none"] as const;

/** The time in ms after `close()` in which each connection on the route ends. */
const END_MS = 1_500;

/** The time in ms after the ends in which no connection on the route opens. */
const LATE_MS = 300;

/**
 * This function starts a `Socket` of `engine.io-client` with the transport `Fetch` on a peer on the route. The peer
 * acts as the peer of `pollRequests`, and each of its replies closes its connection. Thus only a request in flight
 * keeps a connection open. The function closes the socket, and gives the connections of the ledger that stay open
 * after `END_MS`. It also gives the connections that open in the `LATE_MS` after that.
 */
async function routePollRequests(held: Held): Promise<readonly string[]> {
  let longPoll: ((body: string) => void) | undefined;
  const reply = (response: ServerResponse, body: string): void => {
    response.writeHead(200, { "content-type": "text/plain; charset=UTF-8", connection: "close" });
    response.end(body);
  };
  const peer = await startRoutePeer((request, response) => {
    const sid = new URL(request.url ?? "/", "http://peer.invalid").searchParams.get("sid");
    request.resume();
    if (request.method === "POST") {
      if (held !== "long poll") longPoll?.("1");
      if (held !== "close POST") request.on("end", () => reply(response, "ok"));
      return;
    }
    if (sid === null) {
      if (held !== "handshake") reply(response, HANDSHAKE);
      return;
    }
    longPoll = (body) => {
      longPoll = undefined;
      reply(response, body);
    };
  });
  try {
    const socket = new Socket(peer.url, { transports: [Fetch] });
    if (held !== "handshake") await new Promise<void>((resolve) => socket.on("open", () => resolve()));
    await tick();
    const after = peer.ledger.now();
    socket.close();
    const ends = await quietWithin(peer.ledger.events(), { after, limitMs: END_MS });
    const later = await quietWithin(peer.ledger.events(), { after: peer.ledger.now(), limitMs: LATE_MS, hold: true });
    return [`connections open ${ends.open.length}`, `connections later ${later.late.length}`];
  } finally {
    await peer.close();
  }
}

/** The values of a client on the route that ends each connection after `close()`. */
const NONE_OPEN_ON_ROUTE = ["connections open 0", "connections later 0"] as const;

/**
 * This function gives the target `engine.io-client/fetch-close` on a peer of `via`. After `close()`, the client aborts
 * each of its requests, or the peer answers it. The control is a peer that answers each request.
 */
export function fetchCloseTargetOf(via: IpcVia): ValueTarget {
  const run = via === "memory" ? pollRequests : routePollRequests;
  const none = via === "memory" ? NONE_OPEN : NONE_OPEN_ON_ROUTE;
  return {
    id: "engine.io-client/fetch-close",
    package: "engine.io-client",
    version: "6.6.8",
    cases: [
      openCase("open", undefined, "the peer answers each request", none, () => run("none"), true),
      openCase("open", "long-poll request", "the peer holds the long poll", none, () => run("long poll")),
      openCase("open", "close POST", "the peer holds the close POST", none, () => run("close POST")),
      openCase("connecting", "long-poll request", "the peer holds the handshake", none, () => run("handshake")),
    ],
  };
}

/** The target `engine.io-client/fetch-close` on a peer in memory. */
export const fetchCloseTarget: ValueTarget = fetchCloseTargetOf("memory");

/** The record separator at the end of each message of the JSON hub protocol of SignalR. */
const SEPARATOR = "\x1e";

/**
 * This function starts a `HubConnection` of `@microsoft/signalr` with the transport Server-Sent Events. An `EventSource`
 * in memory opens, or fails before the open when `opens` is false. The function stops the connection, and gives the
 * result of the start and the state of each `EventSource`.
 */
async function eventSources(opens: boolean): Promise<readonly string[]> {
  const sources: MemoryEventSource[] = [];
  /** An `EventSource` in memory. It opens, or it fails before the open. */
  class MemoryEventSource {
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { readonly data: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    readyState = 0;
    closed = false;

    constructor() {
      sources.push(this);
      setTimeout(() => {
        if (!opens) {
          this.onerror?.(new Error("refused"));
          return;
        }
        this.readyState = 1;
        this.onopen?.({});
      }, 0);
    }

    close(): void {
      this.closed = true;
      this.readyState = 2;
    }
  }
  /** An HTTP client in memory. It answers the negotiate request with Server-Sent Events, and the handshake on the stream. */
  class MemoryHttp extends HttpClient {
    send(request: HttpRequest): Promise<HttpResponse> {
      if (String(request.url).includes("/negotiate")) {
        const reply = { connectionId: "rig", connectionToken: "rig", negotiateVersion: 1, availableTransports: [{ transport: "ServerSentEvents", transferFormats: ["Text"] }] };
        return Promise.resolve(new HttpResponse(200, "OK", JSON.stringify(reply)));
      }
      if (String(request.content).includes('"protocol"')) setTimeout(() => sources[0]?.onmessage?.({ data: `{}${SEPARATOR}` }), 0);
      return Promise.resolve(new HttpResponse(200, "OK", ""));
    }
  }
  // `HttpConnection` reads the option `EventSource`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.ServerSentEvents, httpClient: new MemoryHttp(), EventSource: MemoryEventSource };
  const hub = new HubConnectionBuilder().withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions).configureLogging(LogLevel.None).build();
  let start = "start ok";
  try {
    await hub.start();
  } catch (error) {
    start = errorMessage(error).length > 0 ? "start an error" : "start an empty error";
  }
  await hub.stop();
  await tick();
  return [start, ...sources.map((one, index) => `EventSource ${index + 1} ${one.closed ? "closed" : "open"}`)];
}

/**
 * The target `@microsoft/signalr/sse-connect`. After a stop, also after a failed start, the client closes each of its
 * `EventSource` objects. The stop after an open is the control.
 */
export const sseConnectTarget: ValueTarget = {
  id: "@microsoft/signalr/sse-connect",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    openCase("open", "EventSource", "stop after an open", ["start ok", "EventSource 1 closed"], () => eventSources(true), true),
    openCase("connecting", "EventSource", "an error before the open", ["start an error", "EventSource 1 closed"], () => eventSources(false)),
  ],
};

/** The targets of C005, in the order of the report. */
export const openResourceTargets: readonly ValueTarget[] = [fetchCloseTarget, sseConnectTarget];

/**
 * This function gives the targets of C005 on a peer on the route. `@microsoft/signalr/sse-connect` is not one of them,
 * because Node.js has no `EventSource` for its transport.
 */
export function wireOpenResourceTargets(): ValueTarget[] {
  return [fetchCloseTargetOf("wire")];
}
