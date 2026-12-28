/**
 * The cells and the sequence drivers of the lifecycle targets of the real-time provider of `@aws-amplify/api-graphql`.
 * The lifecycle worker loads this module. The release of `aws-amplify` 6.22.2 is 4.10.2. The build of the commit of the
 * fix of F0218 (`amplify-js` #15029) is `4.10.3-unstable-c08112f`. The release of `aws-amplify` 6.22.3 is 4.10.3. It has that
 * fix and the fix of F0217 (`amplify-js` #15027), and it uses the core of 4.10.2.
 *
 * The provider opens `wss://` URLs only. So the module gives the worker a WebSocket class that opens the same URL with
 * `ws://`. The peer is a small AppSync real-time server. Each open WebSocket is one session. F0217 and F0218 are the known instances.
 */
import { setTimeout as delay } from "node:timers/promises";
import * as baseCore from "@aws-amplify/core";
import { generateClient as baseClient } from "@aws-amplify/api-graphql/internals";
import * as nextCore from "amplify-core-next";
import { generateClient as nextClient } from "amplify-api-graphql-next/internals";
import { generateClient as fixedClient } from "amplify-api-graphql-4.10.3/internals";
import { WebSocket as WsClient, type WebSocket } from "ws";
import { openWsPeer, type ClosablePeer } from "../targets/escape-peer.ts";
import { until, waitAtMost } from "../targets/until.ts";
import type { LifecycleDriver, LifecycleObservation, LifecycleState } from "../targets/target.ts";

/** The WebSocket class of the worker: a `ws` client that opens a `wss://` URL as `ws://`. */
class LocalWebSocket extends WsClient {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(String(url).replace(/^wss:/, "ws:"), protocols);
  }
}
(globalThis as { WebSocket: unknown }).WebSocket = LocalWebSocket;

/** The releases of the targets. */
type Release = "base" | "next" | "fixed";

/** The states of the provider in which a connection is open. */
const OPEN_STATES = new Set(["Connected", "ConnectedPendingNetwork", "ConnectedPendingKeepAlive"]);

/** The states of the provider in which a connection is in its connect. */
const CONNECTING_STATES = new Set(["Connecting", "ConnectionDisrupted", "ConnectionDisruptedPendingNetwork"]);

/**
 * This function gives the lifecycle state of a state of the provider. `Disconnected` is closed. `ConnectedPendingDisconnect`
 * is also closed: the docs of the provider say that the connection is not in use and that the provider disconnects it.
 */
const stateOf = (state: string): LifecycleState => (OPEN_STATES.has(state) ? "open" : CONNECTING_STATES.has(state) ? "connecting" : "closed");

/** An AppSync peer, its live sessions, its first WebSocket, and the number of `start_ack` messages that it sent. */
interface Peer {
  readonly peer: ClosablePeer;
  readonly live: Set<WebSocket>;
  readonly first: () => WebSocket | undefined;
  readonly started: () => number;
}

/** This function sends one message of the AppSync real-time protocol. */
const sendTo = (socket: WebSocket, message: object): void => socket.send(JSON.stringify(message));

/**
 * This function starts an AppSync peer. It sends `connection_ack` to each `connection_init`, except on the first
 * WebSocket when `ackFirst` is false. It sends `start_ack` to each `start`, and `complete` to each `stop`.
 */
async function startPeer(ackFirst: boolean): Promise<Peer> {
  const live = new Set<WebSocket>();
  let connections = 0;
  let first: WebSocket | undefined;
  let started = 0;
  const peer = await openWsPeer((socket) => {
    const index = connections;
    connections += 1;
    first ??= socket;
    live.add(socket);
    socket.on("close", () => live.delete(socket));
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as { type?: string; id?: string };
      if (message.type === "connection_init" && (ackFirst || index > 0)) sendTo(socket, { type: "connection_ack", payload: { connectionTimeoutMs: 300_000 } });
      else if (message.type === "start") {
        started += 1;
        sendTo(socket, { type: "start_ack", id: message.id });
      } else if (message.type === "stop") sendTo(socket, { type: "complete", id: message.id });
    });
  });
  return { peer, live, first: () => first, started: () => started };
}

/** A subscription of the client. */
interface Subscription {
  unsubscribe(): void;
}

/** A client of one release, with the last connection state of its provider. */
interface Client {
  subscribe(): Subscription;
  readonly state: () => string;
  stop(): void;
}

/** The minimal interfaces of the core and of `generateClient` of a release. */
type Core = { readonly Amplify: { configure(config: object): void }; readonly Hub: { listen(channel: string, callback: (data: { payload: { event: string; data?: unknown } }) => void): () => void } };
type Generate = (params: { amplify: unknown }) => { graphql(options: { query: string }): unknown };

/** The core and the client of each release. The releases 4.10.2 and 4.10.3 have one core. */
const PARTS: Readonly<Record<Release, { readonly core: Core; readonly generate: Generate }>> = {
  base: { core: baseCore as unknown as Core, generate: baseClient as unknown as Generate },
  next: { core: nextCore as unknown as Core, generate: nextClient as unknown as Generate },
  fixed: { core: baseCore as unknown as Core, generate: fixedClient as unknown as Generate },
};

/** This function starts a client of `release` on the peer at `authority`. */
function clientOf(release: Release, authority: string): Client {
  const { core, generate } = PARTS[release];
  core.Amplify.configure({
    API: { GraphQL: { endpoint: `http://${authority}/graphql`, region: "us-east-1", defaultAuthMode: "apiKey", apiKey: "da2-wirelab" } },
  });
  let state = "Disconnected";
  const stop = core.Hub.listen("api", ({ payload }) => {
    if (payload.event === "ConnectionStateChange") state = (payload.data as { connectionState: string }).connectionState;
  });
  const client = generate({ amplify: core.Amplify });
  return {
    subscribe: () =>
      (client.graphql({ query: "subscription OnNote { onNote { id } }" }) as { subscribe(observer: object): Subscription }).subscribe({
        next: () => undefined,
        error: () => undefined,
      }),
    state: () => state,
    stop,
  };
}


/**
 * This function starts one cell: a subscription of `release`. When `ackFirst` is false, the first WebSocket gets no
 * `connection_ack`. Then the provider waits 15 s, and opens a retry WebSocket, which gets it.
 */
async function subscribeCell(release: Release, ackFirst: boolean): Promise<LifecycleObservation> {
  const peer = await startPeer(ackFirst);
  const client = clientOf(release, peer.peer.authority);
  const subscription = client.subscribe();
  try {
    await until("the first start message of the provider", () => peer.started() > 0, 25_000, 20);
    await delay(300);
    return { state: stateOf(client.state()), peerSessions: peer.live.size };
  } finally {
    subscription.unsubscribe();
    client.stop();
    await peer.peer.close();
  }
}

/** The time in ms for the client to react to the end of its old connection. */
const LATE_MS = 500;

/**
 * This function starts one cell of C011: the end of an old WebSocket after the open of the next one. The cell gives the
 * state that the provider reports before the end of the old WebSocket, and each different state in the time after it.
 *
 * When `ackFirst` is false, the first WebSocket gets no `connection_ack` in 15 s, and the provider opens a second one.
 * Then the peer closes the first WebSocket. When `ackFirst` is true, the peer closes the first WebSocket while it is the
 * connection in use, and the provider opens a second one. Then the old connection has no late event.
 */
async function lateCloseCell(release: Release, ackFirst: boolean): Promise<LifecycleObservation> {
  const peer = await startPeer(ackFirst);
  const client = clientOf(release, peer.peer.authority);
  const subscription = client.subscribe();
  try {
    if (ackFirst) {
      await until("the state Connected on the first WebSocket", () => client.state() === "Connected", 5_000, 20);
      peer.first()?.close(1001);
    }
    await until("the start message on the second WebSocket", () => peer.started() > (ackFirst ? 1 : 0), 25_000, 20);
    await delay(300);
    const reported = [client.state()];
    if (!ackFirst) peer.first()?.close(1001);
    await waitAtMost(() => client.state() !== reported[0], LATE_MS, 5);
    if (client.state() !== reported[0]) reported.push(client.state());
    return { state: stateOf(client.state()), peerSessions: peer.live.size, reported };
  } finally {
    subscription.unsubscribe();
    client.stop();
    await peer.peer.close();
  }
}

/** This function opens a client of `release` with one subscription, and gives its driver. */
async function openDriver(release: Release): Promise<LifecycleDriver> {
  const peer = await startPeer(true);
  const client = clientOf(release, peer.peer.authority);
  const subscriptions = [client.subscribe()];
  const open = await waitAtMost(() => client.state() === "Connected" && peer.live.size === 1, 5_000, 20);
  if (!open && client.state() !== "Connected") {
    for (const one of subscriptions) one.unsubscribe();
    await peer.peer.close();
    throw new Error(`The provider did not connect in 5000 ms: ${client.state()}.`);
  }
  return {
    call: (call) => {
      if (call === "subscribe") subscriptions.push(client.subscribe());
      else for (const one of subscriptions.splice(0)) one.unsubscribe();
    },
    observe: () => ({ state: stateOf(client.state()), peerSessions: peer.live.size }),
    dispose: async () => {
      for (const one of subscriptions.splice(0)) one.unsubscribe();
      client.stop();
      await peer.peer.close();
    },
  };
}

/** The cells of the targets, by name. */
export const cells: Readonly<Record<string, () => Promise<LifecycleObservation>>> = {
  "base-ack": () => subscribeCell("base", true),
  "base-retry": () => subscribeCell("base", false),
  "next-ack": () => subscribeCell("next", true),
  "next-retry": () => subscribeCell("next", false),
  "fixed-ack": () => subscribeCell("fixed", true),
  "fixed-retry": () => subscribeCell("fixed", false),
  "base-close-in-use": () => lateCloseCell("base", true),
  "base-close-late": () => lateCloseCell("base", false),
  "next-close-late": () => lateCloseCell("next", false),
  "fixed-close-late": () => lateCloseCell("fixed", false),
};

/** The sequence drivers of the targets, by name. A close unsubscribes each subscription. */
export const sequences: Readonly<Record<string, () => Promise<LifecycleDriver>>> = {
  base: () => openDriver("base"),
  next: () => openDriver("next"),
  fixed: () => openDriver("fixed"),
};
