/**
 * The targets of C005: a socket or a request that stays open after `close()` or after a failed try. Each case
 * starts a client on a peer in memory, then closes it or lets the try fail. It gives each resource of the client
 * that is still open. The control of each target gives a path where the client frees each resource.
 */
import { HttpClient, HttpResponse, HttpTransportType, HubConnectionBuilder, LogLevel, type HttpRequest, type IHttpConnectionOptions } from "@microsoft/signalr";
import { Fetch, Socket } from "engine.io-client";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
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

/**
 * The target `engine.io-client/fetch-close`. After `close()`, the client aborts each of its requests, or the peer answers
 * it. The control is a peer that answers each request.
 */
export const fetchCloseTarget: ValueTarget = {
  id: "engine.io-client/fetch-close",
  package: "engine.io-client",
  version: "6.6.8",
  cases: [
    openCase("open", undefined, "the peer answers each request", NONE_OPEN, () => pollRequests("none"), true),
    openCase("open", "long-poll request", "the peer holds the long poll", NONE_OPEN, () => pollRequests("long poll")),
    openCase("open", "close POST", "the peer holds the close POST", NONE_OPEN, () => pollRequests("close POST")),
    openCase("connecting", "long-poll request", "the peer holds the handshake", NONE_OPEN, () => pollRequests("handshake")),
  ],
};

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
