/**
 * The life of a session of each socket client of the rig, as one table. `socket-callers.ts` has one session with one
 * listener. A probe of a listener, of a reconnect or of a second start needs more: it adds and removes listeners, and it
 * starts and stops one client object. The peer has one record for each connection, so a probe reads and cuts each one.
 */
import { createServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo, Socket as NetSocket } from "node:net";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { Client as StompClient } from "@stomp/stompjs";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { NodeWebSocket, Socket as EngineSocket, type TransportCtor } from "engine.io-client";
import { Network, WebSocketProvider } from "ethers";
import { createClient as createGraphqlClient } from "graphql-ws";
import { connect as mqttConnect } from "mqtt";
import PartySocket from "partysocket/ws";
import { Socket as PhoenixSocket } from "phoenix";
import { repeat, retry, timer } from "rxjs";
import { webSocket } from "rxjs/webSocket";
import { io } from "socket.io-client";
import { WebSocket as UndiciWebSocket } from "undici";
import { createClient as createViemClient, webSocket as viemWebSocket } from "viem";
import { WebSocketServer, WebSocket as WsSocket } from "ws";
import { supabasePhoenix } from "./adapter-json-ws.ts";
import { SockJS } from "./adapter-text-frames.ts";
import { Pusher } from "./memory-pusher.ts";
import { socketCallers, type PeerHooks } from "./socket-callers.ts";

/** A callback that gets the value of each message. */
export type Listener = (value: unknown) => void;

/** The options of the client of a probe. */
export interface SessionOptions {
  /** The client connects again after a cut, `RETRY_MS` after it. */
  readonly retry?: boolean;
}

/** One client object of a probe. */
export interface SessionHandle {
  start(): unknown;
  stop(): unknown;
  /** This function adds a listener for the messages, and gives the function that removes it. A client with a channel needs an open session. */
  on(run: Listener): () => unknown;
  onOpen(run: () => void): void;
  /** The client tells that a connection ended. */
  onEnd(run: () => void): void;
}

/** One client of the table. */
export interface SessionClient {
  /** The npm name of the package. */
  readonly package: string;
  /** The client connects again by itself after a cut. */
  readonly reconnects: boolean;
  /** The app can start the same object again after a stop. */
  readonly restarts: boolean;
  readonly serve: (socket: WsSocket, hooks: PeerHooks) => (value: unknown) => void;
  readonly make: (url: string, options: SessionOptions) => SessionHandle;
}

/** The wait in ms of a client before it connects again. */
export const RETRY_MS = 60;

/** The name of the event and of the channel of each client with named events. */
const EVENT = "rig";

/** This function gives the `ws:` form of the `http:` URL `url`. */
const wsUrl = (url: string): string => url.replace(/^http/, "ws");

/** This function gives the peer half of the client `name` in `socket-callers.ts`. */
function serveOf(name: string): SessionClient["serve"] {
  const caller = socketCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the socket callers has no client "${name}".`);
  return caller.serve;
}

/** This function starts `run` for each text message of `socket`. */
const onText = (socket: WsSocket, run: (text: string) => void): void => {
  socket.on("message", (data: Buffer) => run(data.toString("utf8")));
};

/** The peer of a STOMP client with each live subscription. A message goes to each of them. */
const stompPeer: SessionClient["serve"] = (socket, hooks) => {
  const live = new Set<string>();
  let count = 0;
  const header = (text: string, name: string): string => new RegExp(`\\n${name}:(.*)\\n`).exec(text)?.[1] ?? "";
  onText(socket, (text) => {
    if (text.startsWith("CONNECT")) {
      socket.send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
      hooks.ready();
    }
    if (text.startsWith("DISCONNECT")) socket.send(`RECEIPT\nreceipt-id:${header(text, "receipt")}\n\n\0`);
    if (text.startsWith("SUBSCRIBE")) live.add(header(text, "id"));
    if (text.startsWith("UNSUBSCRIBE")) live.delete(header(text, "id"));
  });
  return (value) => {
    for (const id of live) socket.send(`MESSAGE\nsubscription:${id}\nmessage-id:${String((count += 1))}\ndestination:/rig\n\n${String(value)}\0`);
  };
};

/** The peer of `graphql-ws` with each live operation. A message goes to each of them. */
const graphqlPeer: SessionClient["serve"] = (socket, hooks) => {
  const live = new Set<string>();
  onText(socket, (text) => {
    const { type, id = "" } = JSON.parse(text) as { readonly type: string; readonly id?: string };
    if (type === "connection_init") {
      socket.send(JSON.stringify({ type: "connection_ack" }));
      hooks.ready();
    }
    if (type === "subscribe") live.add(id);
    if (type === "complete") live.delete(id);
  });
  return (value) => {
    for (const id of live) socket.send(JSON.stringify({ id, type: "next", payload: { data: { a: value } } }));
  };
};

/** The peer of a client of Ethereum JSON-RPC with each live subscription. */
const ethereumPeer: SessionClient["serve"] = (socket, hooks) => {
  const live = new Set<string>();
  let count = 0;
  onText(socket, (text) => {
    const { id, method, params = [] } = JSON.parse(text) as { readonly id: unknown; readonly method: string; readonly params?: readonly unknown[] };
    let result: unknown = true;
    if (method === "eth_subscribe") {
      result = `0x${String((count += 1))}`;
      live.add(String(result));
    }
    if (method === "eth_unsubscribe") live.delete(String(params[0]));
    socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  hooks.ready();
  return (value) => {
    for (const subscription of live) socket.send(JSON.stringify({ jsonrpc: "2.0", method: "eth_subscription", params: { subscription, result: value } }));
  };
};

/** The part of the WebSocket API that a probe uses. */
interface EventSocket {
  addEventListener(type: string, run: (event: { readonly data?: unknown }) => void): void;
  removeEventListener(type: string, run: (event: { readonly data?: unknown }) => void): void;
  close(): void;
}

/** This function gives a client with the WebSocket API. `make` opens the socket of one connection. */
const rawClient = (name: string, make: (url: string) => EventSocket): SessionClient => ({
  package: name,
  reconnects: false,
  restarts: false,
  serve: serveOf(name),
  make: (url) => {
    let socket: EventSocket | undefined;
    const waiting: ((open: EventSocket) => void)[] = [];
    const use = (run: (open: EventSocket) => void): void => void (socket === undefined ? waiting.push(run) : run(socket));
    return {
      start: () => {
        const opened = make(url);
        socket = opened;
        opened.addEventListener("error", () => undefined);
        for (const run of waiting) run(opened);
      },
      stop: () => socket?.close(),
      on: (run) => {
        const listener = (event: { readonly data?: unknown }): void => run(event.data);
        use((open) => open.addEventListener("message", listener));
        return () => socket?.removeEventListener("message", listener);
      },
      onOpen: (run) => use((open) => open.addEventListener("open", () => run())),
      onEnd: (run) => use((open) => open.addEventListener("close", () => run())),
    };
  },
});

const load = createRequire(import.meta.url);
const faye = load("faye-websocket") as { readonly Client: new (url: string) => EventSocket };
const websocketNode = load("websocket") as { readonly w3cwebsocket: new (url: string) => EventSocket };

/** This function gives a client with the API of the class `Socket` of `phoenix`. */
const phoenixClient = (name: string, Socket: typeof PhoenixSocket): SessionClient => ({
  package: name,
  reconnects: true,
  restarts: true,
  serve: serveOf(name),
  make: (url) => {
    const client = new Socket(wsUrl(url), { transport: UndiciWebSocket, reconnectAfterMs: () => RETRY_MS, rejoinAfterMs: () => RETRY_MS });
    const channel = client.channel("room", {});
    return {
      start: () => {
        client.connect();
        if (channel.state === "closed") channel.join();
      },
      stop: () => client.disconnect(),
      on: (run) => {
        const ref = channel.on(EVENT, (message: { readonly value?: unknown }) => run(message.value));
        return () => channel.off(EVENT, ref);
      },
      onOpen: (run) => void client.onOpen(run),
      onEnd: (run) => void client.onClose(run),
    };
  },
});

/** The table, in the order of the names. */
export const sessionClients: readonly SessionClient[] = [
  {
    package: "@microsoft/signalr",
    reconnects: true,
    restarts: true,
    serve: serveOf("@microsoft/signalr"),
    make: (url, { retry: again = false }) => {
      // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
      const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: UndiciWebSocket };
      const builder = new HubConnectionBuilder().withUrl(url, options as IHttpConnectionOptions).configureLogging(LogLevel.None);
      const hub = (again ? builder.withAutomaticReconnect({ nextRetryDelayInMilliseconds: () => RETRY_MS }) : builder).build();
      const opened: (() => void)[] = [];
      const ran = (): void => {
        for (const run of opened) run();
      };
      const failed: (() => void)[] = [];
      hub.onreconnected(ran);
      return {
        start: () => hub.start().then(ran, () => {
            for (const run of failed) run();
          }),
        stop: () => hub.stop(),
        on: (run) => {
          hub.on(EVENT, run);
          return () => hub.off(EVENT, run);
        },
        onOpen: (run) => void opened.push(run),
        onEnd: (run) => {
          failed.push(run);
          hub.onclose(run);
          hub.onreconnecting(run);
        },
      };
    },
  },
  {
    package: "@stomp/stompjs",
    reconnects: true,
    restarts: true,
    serve: stompPeer,
    make: (url, { retry: again = false }) => {
      const client = new StompClient({ webSocketFactory: () => new UndiciWebSocket(wsUrl(url), ["v12.stomp"]) as unknown as WebSocket, reconnectDelay: again ? RETRY_MS : 0, heartbeatIncoming: 0, heartbeatOutgoing: 0 });
      return {
        start: () => client.activate(),
        stop: () => client.deactivate(),
        on: (run) => {
          const { unsubscribe } = client.subscribe("/rig", (message) => run(message.body));
          return () => unsubscribe();
        },
        onOpen: (run) => void (client.onConnect = () => run()),
        onEnd: (run) => void (client.onWebSocketClose = () => run()),
      };
    },
  },
  phoenixClient("@supabase/phoenix", supabasePhoenix.Socket),
  {
    package: "@supabase/realtime-js",
    reconnects: true,
    restarts: true,
    serve: serveOf("@supabase/realtime-js"),
    make: (url) => {
      const client = new RealtimeClient(wsUrl(url), { params: { apikey: "anon" }, transport: UndiciWebSocket as unknown as WebSocketLikeConstructor, logger: () => undefined, reconnectAfterMs: () => RETRY_MS });
      const channel = client.channel("room");
      const opened: (() => void)[] = [];
      const ended: (() => void)[] = [];
      return {
        start: () => {
          channel.subscribe((status) => {
            for (const run of status === "SUBSCRIBED" ? opened : ended) run();
          });
        },
        stop: () => client.disconnect(),
        // The public API of a channel has no function that removes one listener. The removal of the channel removes each of them.
        on: (run) => {
          channel.on("broadcast", { event: EVENT }, (message) => run((message["payload"] as { readonly value?: unknown }).value));
          return () => client.removeChannel(channel);
        },
        onOpen: (run) => void opened.push(run),
        onEnd: (run) => void ended.push(run),
      };
    },
  },
  {
    package: "engine.io-client",
    reconnects: false,
    // The constructor opens the connection, and one object has one connection in its life.
    restarts: false,
    serve: serveOf("engine.io-client"),
    make: (url) => {
      const { origin, pathname } = new URL(url);
      let client: EngineSocket | undefined;
      const waiting: ((made: EngineSocket) => void)[] = [];
      return {
        start: () => {
          const made = new EngineSocket(origin, { path: pathname, transports: [NodeWebSocket as unknown as TransportCtor] });
          client = made;
          made.on("error", () => undefined);
          for (const run of waiting) run(made);
        },
        stop: () => client?.close(),
        on: (run) => {
          client?.on("message", run);
          return () => client?.off("message", run);
        },
        onOpen: (run) => void waiting.push((made) => made.on("open", run)),
        onEnd: (run) => void waiting.push((made) => made.on("close", () => run())),
      };
    },
  },
  {
    package: "ethers",
    reconnects: false,
    restarts: false,
    serve: ethereumPeer,
    make: (url) => {
      let provider: WebSocketProvider | undefined;
      let socket: WsSocket | undefined;
      const opened: (() => void)[] = [];
      const ended: (() => void)[] = [];
      return {
        start: () => {
          const made = new WsSocket(wsUrl(url));
          socket = made;
          for (const run of opened) made.on("open", run);
          for (const run of ended) made.on("close", run);
          made.on("error", () => undefined);
          provider = new WebSocketProvider(() => made as never, Network.from(1), { staticNetwork: true });
        },
        stop: () => {
          // `destroy()` closes the socket. A second call throws.
          if (socket?.readyState === WsSocket.OPEN) return provider?.destroy();
          return socket?.terminate();
        },
        on: (run) => {
          void provider?.on("pending", run);
          return () => provider?.off("pending", run);
        },
        onOpen: (run) => void opened.push(run),
        onEnd: (run) => void ended.push(run),
      };
    },
  },
  rawClient("faye-websocket", (url) => new faye.Client(wsUrl(url))),
  {
    package: "graphql-ws",
    reconnects: true,
    restarts: false,
    serve: graphqlPeer,
    make: (url, { retry: again = false }) => {
      const client = createGraphqlClient({ url: wsUrl(url), webSocketImpl: UndiciWebSocket, lazy: false, onNonLazyError: () => undefined, retryAttempts: again ? 5 : 0, retryWait: () => new Promise((resolve) => setTimeout(resolve, RETRY_MS)), shouldRetry: () => true });
      return {
        start: () => undefined,
        stop: () => client.dispose(),
        on: (run) => client.subscribe({ query: "subscription { a }" }, { next: (value) => run((value.data as { readonly a?: unknown }).a), error: () => undefined, complete: () => undefined }),
        onOpen: (run) => void client.on("connected", () => run()),
        onEnd: (run) => void client.on("closed", () => run()),
      };
    },
  },
  {
    package: "mqtt",
    reconnects: true,
    restarts: true,
    serve: serveOf("mqtt"),
    make: (url, { retry: again = false }) => {
      const client = mqttConnect(wsUrl(url), { reconnectPeriod: again ? RETRY_MS : 0, manualConnect: true });
      client.on("error", () => undefined);
      client.on("connect", () => void client.subscribe(EVENT));
      let started = false;
      return {
        start: () => {
          if (started) client.reconnect();
          else client.connect();
          started = true;
        },
        stop: () => client.endAsync(true),
        on: (run) => {
          const listener = (_topic: string, payload: Buffer): void => run(payload.toString("utf8"));
          client.on("message", listener);
          return () => client.off("message", listener);
        },
        onOpen: (run) => void client.on("connect", () => run()),
        onEnd: (run) => void client.on("close", () => run()),
      };
    },
  },
  {
    package: "partysocket",
    reconnects: true,
    restarts: true,
    serve: serveOf("partysocket"),
    make: (url, { retry: again = false }) => {
      const socket = new PartySocket(wsUrl(url), [], { WebSocket: UndiciWebSocket, startClosed: true, maxRetries: again ? 100 : 0, minReconnectionDelay: RETRY_MS, maxReconnectionDelay: RETRY_MS });
      socket.addEventListener("error", () => undefined);
      return {
        start: () => socket.reconnect(),
        stop: () => socket.close(),
        on: (run) => {
          const listener = (event: { readonly data?: unknown }): void => run(event.data);
          socket.addEventListener("message", listener);
          return () => socket.removeEventListener("message", listener);
        },
        onOpen: (run) => socket.addEventListener("open", () => run()),
        onEnd: (run) => socket.addEventListener("close", () => run()),
      };
    },
  },
  phoenixClient("phoenix", PhoenixSocket),
  {
    package: "pusher-js",
    reconnects: true,
    restarts: true,
    serve: serveOf("pusher-js"),
    make: (url) => {
      const { hostname, port } = new URL(url);
      let client: InstanceType<typeof Pusher> | undefined;
      const waiting: ((made: InstanceType<typeof Pusher>) => void)[] = [];
      return {
        start: () => {
          if (client !== undefined) return client.connect();
          // The constructor connects.
          const made = new Pusher("rig-key", { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false, unavailableTimeout: 1_000 });
          client = made;
          made.subscribe(EVENT);
          for (const run of waiting) run(made);
        },
        stop: () => client?.disconnect(),
        on: (run) => {
          client?.channel(EVENT).bind(EVENT, run);
          return () => client?.channel(EVENT).unbind(EVENT, run);
        },
        onOpen: (run) => void waiting.push((made) => made.connection.bind("connected", () => run())),
        onEnd: (run) => void waiting.push((made) => {
          made.connection.bind("connecting_in", () => run());
          made.connection.bind("unavailable", () => run());
        }),
      };
    },
  },
  {
    package: "rxjs",
    // The app adds the operator `retry` or `repeat`. The subject opens a new connection for each new subscription.
    reconnects: true,
    restarts: true,
    serve: serveOf("rxjs"),
    make: (url, { retry: again = false }) => {
      const opened: (() => void)[] = [];
      const ended: (() => void)[] = [];
      const each = (runs: readonly (() => void)[]) => (): void => {
        for (const run of runs) run();
      };
      const subject = webSocket<unknown>({ url: wsUrl(url), WebSocketCtor: UndiciWebSocket as unknown as typeof WebSocket, openObserver: { next: each(opened) }, closeObserver: { next: each(ended) } });
      let session: { unsubscribe(): void } | undefined;
      const listeners = new Set<{ unsubscribe(): void }>();
      const source = again ? subject.pipe(retry({ delay: () => timer(RETRY_MS) }), repeat({ delay: () => timer(RETRY_MS) })) : subject;
      return {
        start: () => void (session = source.subscribe({ error: () => undefined })),
        stop: () => {
          session?.unsubscribe();
          for (const one of listeners) one.unsubscribe();
        },
        on: (run) => {
          const listener = subject.subscribe({ next: run, error: () => undefined });
          listeners.add(listener);
          return () => {
            listener.unsubscribe();
            listeners.delete(listener);
          };
        },
        onOpen: (run) => void opened.push(run),
        onEnd: (run) => void ended.push(run),
      };
    },
  },
  {
    package: "socket.io-client",
    reconnects: true,
    restarts: true,
    serve: serveOf("socket.io-client"),
    make: (url, { retry: again = false }) => {
      const { origin, pathname } = new URL(url);
      const client = io(origin, { path: pathname, transports: ["websocket"], reconnection: again, reconnectionDelay: RETRY_MS, reconnectionDelayMax: RETRY_MS, randomizationFactor: 0, forceNew: true, autoConnect: false });
      return {
        start: () => client.connect(),
        stop: () => client.disconnect(),
        on: (run) => {
          client.on(EVENT, run);
          return () => client.off(EVENT, run);
        },
        onOpen: (run) => void client.on("connect", run),
        onEnd: (run) => {
          client.on("disconnect", () => run());
          client.on("connect_error", () => run());
        },
      };
    },
  },
  rawClient("sockjs-client", (url) => new SockJS(url, undefined, { transports: ["websocket"] }) as unknown as EventSocket),
  rawClient("undici", (url) => new UndiciWebSocket(wsUrl(url)) as unknown as EventSocket),
  {
    package: "viem",
    reconnects: true,
    restarts: false,
    serve: ethereumPeer,
    make: (url, { retry: again = false }) => {
      const client = createViemClient({ transport: viemWebSocket(wsUrl(url), { reconnect: again ? { attempts: 5, delay: RETRY_MS } : false, retryCount: 0, timeout: 2_000, keepAlive: false }) });
      const opened: (() => void)[] = [];
      const ended: (() => void)[] = [];
      return {
        start: () =>
          client.transport.getSocket().then(
            (socket: WebSocket) => {
              socket.addEventListener("close", () => {
                for (const run of ended) run();
              });
              for (const run of opened) run();
            },
            () => {
              for (const run of ended) run();
            },
          ),
        stop: () =>
          client.transport.getRpcClient().then(
            (rpc) => rpc.close(),
            () => undefined,
          ),
        on: (run) => {
          const live = client.transport.subscribe({ params: ["newPendingTransactions"], onData: (data) => run((data as { readonly result?: unknown }).result), onError: () => undefined });
          return async () => (await live).unsubscribe();
        },
        onOpen: (run) => void opened.push(run),
        onEnd: (run) => void ended.push(run),
      };
    },
  },
  rawClient("websocket", (url) => new websocketNode.w3cwebsocket(wsUrl(url))),
  rawClient("ws", (url) => new WsSocket(wsUrl(url)) as unknown as EventSocket),
];

/** One connection that the peer accepted. */
export interface PeerConnection {
  /** The text of each frame of the client. */
  readonly frames: readonly string[];
  /** This function sends one value to the client. */
  send(value: unknown): void;
  /** This function ends the TCP connection with no closing handshake. */
  cut(): void;
  /** The peer stops its read of the connection. Thus it does not answer a closing handshake, but it can send. */
  hold(): void;
  /** The peer reads the connection again. */
  release(): void;
  /** The TCP connection is open. */
  open(): boolean;
  /** The client listens, so the peer can send. */
  ready(): boolean;
}

/** What the peer does with a new WebSocket request. */
export type Gate = "accept" | "refuse" | "stall";

/** The peer of the sessions of one client. */
export interface SessionPeer {
  readonly origin: string;
  readonly connections: readonly PeerConnection[];
  /** The count of the TCP connections that the peer got. */
  accepted(): number;
  /** The count of the open TCP connections whose handshake gets no answer. */
  stalled(): number;
  /** This function sets what the peer does with the next request. */
  setGate(gate: Gate): void;
  close(): Promise<void>;
}

/** The reply of the peer to `/info`, the first request of a SockJS client. */
const SOCKJS_INFO = JSON.stringify({ websocket: true, origins: ["*:*"], cookie_needed: false, entropy: 1 });

/** This function starts the peer of the sessions of `client` on a free port. */
export async function startSessionPeer(client: SessionClient, first: Gate = "accept"): Promise<SessionPeer> {
  const connections: PeerConnection[] = [];
  const sockets = new Set<NetSocket>();
  const stalled = new Set<NetSocket>();
  let [gate, accepted] = [first, 0];
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", connection: "close" }).end(SOCKJS_INFO);
  });
  const socketServer = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false });
  server.on("connection", (socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("end", () => socket.end());
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request: IncomingMessage, socket: NetSocket, head) => {
    if (gate === "refuse") return void socket.destroy();
    if (gate === "stall") {
      stalled.add(socket);
      return void socket.resume();
    }
    socketServer.handleUpgrade(request, socket, head, (accept) => {
      const frames: string[] = [];
      let ready = false;
      accept.on("error", () => undefined);
      accept.on("message", (data: Buffer) => frames.push(data.toString("utf8")));
      const send = client.serve(accept, { ready: () => (ready = true) });
      connections.push({
        frames,
        send,
        cut: () => socket.destroy(),
        hold: () => socket.pause(),
        release: () => socket.resume(),
        open: () => sockets.has(socket),
        ready: () => ready,
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    connections,
    accepted: () => accepted,
    stalled: () => [...stalled].filter((socket) => sockets.has(socket)).length,
    setGate: (next) => (gate = next),
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
