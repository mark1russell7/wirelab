/**
 * One socket session of each socket client of the rig, as one table. A caller has two halves. `serve` is the peer: it
 * answers the handshake of the protocol and then sends the values of a test. `open` is the client: it connects to a
 * URL and gives each event to the hooks. Thus one table serves the probes of many classes. The probes examine the values
 * of the messages, the end of a connection, the timers after a close, and the URL.
 *
 * Each peer is a WebSocket server of `ws` on an HTTP server of Node.js.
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
import mqttPacket from "mqtt-packet";
import PartySocket from "partysocket/ws";
import { Socket as PhoenixSocket } from "phoenix";
import { webSocket } from "rxjs/webSocket";
import { io } from "socket.io-client";
import { WebSocket as UndiciWebSocket } from "undici";
import { createClient as createViemClient, webSocket as viemWebSocket } from "viem";
import { WebSocketServer, WebSocket as WsSocket } from "ws";
import { Pusher } from "./memory-pusher.ts";

/** What a client tells about its session. */
export interface SocketHooks {
  /** The client tells that the session is open. A client with no such event does not call it. */
  opened(): void;
  /** The client gives the value of one message to the app. */
  item(value: unknown): void;
}

/** What the peer half of a connection tells: the client listens, so the peer can send the values. */
export interface PeerHooks {
  ready(): void;
}

/** One socket client of the rig: its peer and its session. */
export interface SocketCaller {
  /** The npm name of the package. */
  readonly package: string;
  /** The values that a message of the client carries: a text, or each JSON value. */
  readonly carries: "text" | "json";
  /** The target of the WebSocket request for the path and the query of the URL of the app. The field is absent when the client takes no path. */
  readonly target?: (path: string, query: string) => string;
  /** The documentation of the client lets the URL of the app have a query. */
  readonly query?: boolean;
  /** This function answers the handshake on `socket`, and gives the function that sends one value. */
  readonly serve: (socket: WsSocket, hooks: PeerHooks) => (value: unknown) => void;
  /** This function opens a session on `url`, an `http:` URL, and gives the function that closes it. */
  readonly open: (url: string, hooks: SocketHooks) => () => unknown;
}

/** This function gives the `ws:` form of the `http:` URL `url`. */
const wsUrl = (url: string): string => url.replace(/^http/, "ws");

/** This function starts `run` for each text message of `socket`. */
const onText = (socket: WsSocket, run: (text: string) => void): void => {
  socket.on("message", (data: Buffer) => run(data.toString("utf8")));
};

/** This function sends the JSON text of `value`. */
const sendJson = (socket: WsSocket, value: unknown): void => socket.send(JSON.stringify(value));

/** The peer of a client with no protocol of its own: each value is one text frame. */
const rawPeer: SocketCaller["serve"] = (socket, hooks) => {
  hooks.ready();
  return (value) => socket.send(String(value));
};

/** The target of a client that uses the whole URL of the app. */
const wholeUrl = (path: string, query: string): string => `${path}${query}`;

/** The part of the WebSocket API that a raw client uses. */
interface WebSocketLike {
  onopen: unknown;
  onmessage: unknown;
  onerror: unknown;
  close(): void;
}

/** This function gives the session of a client with the WebSocket API. */
const rawSession =
  (make: (url: string) => WebSocketLike): SocketCaller["open"] =>
  (url, hooks) => {
    const socket = make(wsUrl(url));
    socket.onopen = () => hooks.opened();
    socket.onmessage = (event: { readonly data: unknown }) => hooks.item(event.data);
    socket.onerror = () => undefined;
    return () => socket.close();
  };

/** This function gives the caller of a client with the WebSocket API. */
const rawCaller = (name: string, make: (url: string) => WebSocketLike): SocketCaller => ({ package: name, carries: "text", target: wholeUrl, query: true, serve: rawPeer, open: rawSession(make) });

const load = createRequire(import.meta.url);

/** The parts of the CommonJS packages with no types that the callers use. */
const faye = load("faye-websocket") as { readonly Client: new (url: string) => WebSocketLike };
const websocketNode = load("websocket") as { readonly w3cwebsocket: new (url: string) => WebSocketLike };
const SockJS = load("sockjs-client") as new (url: string, protocols: undefined, options: object) => WebSocketLike;

/** The class `Socket` of `@supabase/phoenix`, a dependency of `@supabase/realtime-js`. It has the API of `phoenix`. */
const supabasePhoenix = load(createRequire(load.resolve("@supabase/realtime-js")).resolve("@supabase/phoenix")) as { readonly Socket: typeof PhoenixSocket };

/** The name of the event and of the channel of each client with named events. */
const EVENT = "rig";

/** One message of a Phoenix channel: the join reference, the reference, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/** This function gives the peer of a Phoenix channel. `event` and `payload` give the message of a value. */
const phoenixPeer =
  (event: string, payload: (value: unknown) => unknown): SocketCaller["serve"] =>
  (socket, hooks) => {
    let topic = "";
    onText(socket, (text) => {
      const [joinRef, ref, name, kind] = JSON.parse(text) as PhoenixMessage;
      if (kind !== "phx_join") return;
      topic = name;
      sendJson(socket, [joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]);
      hooks.ready();
    });
    return (value) => sendJson(socket, [null, null, topic, event, payload(value)]);
  };

/** This function gives the session of a class `Socket` with the API of `phoenix`. */
const phoenixSession =
  (Socket: typeof PhoenixSocket): SocketCaller["open"] =>
  (url, hooks) => {
    const client = new Socket(wsUrl(url), { transport: WsSocket });
    client.onOpen(() => hooks.opened());
    client.connect();
    const channel = client.channel("room", {});
    // The payload of a message is a map in Phoenix, so the value is a field of it.
    channel.on(EVENT, (message: { readonly value?: unknown }) => hooks.item(message.value));
    channel.join();
    return () => client.disconnect();
  };

/** The target of a Phoenix client: the path of the socket, the transport `websocket` and the version of the protocol. */
const phoenixTarget = (path: string): string => `${path}/websocket?vsn=2.0.0`;

/** The packet `open` of an Engine.IO peer. */
const ENGINE_OPEN = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/** The record separator at the end of each message of the JSON hub protocol of SignalR. */
const SEPARATOR = "\x1e";

/** This function gives the peer of a JSON-RPC client. The peer answers each request with one value, in turn. */
const rpcPeer: SocketCaller["serve"] = (socket, hooks) => {
  const ids: unknown[] = [];
  const values: unknown[] = [];
  let count = 0;
  const pair = (): void => {
    while (ids.length > 0 && values.length > 0) sendJson(socket, { jsonrpc: "2.0", id: ids.shift(), result: values.shift() });
  };
  onText(socket, (text) => {
    ids.push((JSON.parse(text) as { readonly id: unknown }).id);
    count += 1;
    if (count === 1) hooks.ready();
    pair();
  });
  return (value) => {
    values.push(value);
    pair();
  };
};

/** This function gives the results of `request` to `hooks`, one after the other, until a request fails or `ended` is true. */
async function eachResult(request: () => Promise<unknown>, hooks: SocketHooks, ended: () => boolean): Promise<void> {
  while (!ended()) {
    try {
      hooks.item(await request());
    } catch {
      // The end of the session rejects the last request.
      return;
    }
  }
}

/** The table of the socket clients of the rig, in the order of their names. */
export const socketCallers: readonly SocketCaller[] = [
  {
    package: "@microsoft/signalr",
    carries: "json",
    target: wholeUrl,
    query: true,
    serve: (socket, hooks) => {
      onText(socket, (text) => {
        if (!text.includes('"protocol"')) return;
        socket.send(`{}${SEPARATOR}`);
        hooks.ready();
      });
      return (value) => socket.send(`${JSON.stringify({ type: 1, target: EVENT, arguments: [value] })}${SEPARATOR}`);
    },
    open: (url, hooks) => {
      // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
      const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket };
      const hub = new HubConnectionBuilder()
        .withUrl(url, options as IHttpConnectionOptions)
        .configureLogging(LogLevel.None)
        .build();
      hub.on(EVENT, (value: unknown) => hooks.item(value));
      hub.start().then(
        () => hooks.opened(),
        () => undefined,
      );
      return () => hub.stop();
    },
  },
  {
    package: "@stomp/stompjs",
    carries: "text",
    target: wholeUrl,
    query: true,
    serve: (socket, hooks) => {
      let subscription = "";
      let count = 0;
      onText(socket, (text) => {
        if (text.startsWith("CONNECT")) socket.send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
        // The client waits for this receipt before it closes the socket.
        if (text.startsWith("DISCONNECT")) socket.send(`RECEIPT\nreceipt-id:${/\nreceipt:(.*)\n/.exec(text)?.[1] ?? ""}\n\n\0`);
        if (!text.startsWith("SUBSCRIBE")) return;
        subscription = /\nid:(.*)\n/.exec(text)?.[1] ?? "";
        hooks.ready();
      });
      return (value) => socket.send(`MESSAGE\nsubscription:${subscription}\nmessage-id:${String((count += 1))}\ndestination:/rig\n\n${String(value)}\0`);
    },
    open: (url, hooks) => {
      const client = new StompClient({ webSocketFactory: () => new WsSocket(wsUrl(url), ["v12.stomp"]), reconnectDelay: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0 });
      client.onConnect = () => {
        hooks.opened();
        client.subscribe("/rig", (message) => hooks.item(message.body));
      };
      client.activate();
      return () => client.deactivate();
    },
  },
  { package: "@supabase/phoenix", carries: "json", target: phoenixTarget, serve: phoenixPeer(EVENT, (value) => ({ value })), open: phoenixSession(supabasePhoenix.Socket) },
  {
    package: "@supabase/realtime-js",
    carries: "json",
    target: (path) => `${path}/websocket?apikey=anon&vsn=2.0.0`,
    serve: phoenixPeer("broadcast", (value) => ({ type: "broadcast", event: EVENT, payload: { value } })),
    open: (url, hooks) => {
      const client = new RealtimeClient(wsUrl(url), { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor, logger: () => undefined });
      const channel = client.channel("room");
      channel.on("broadcast", { event: EVENT }, (message) => hooks.item((message["payload"] as { readonly value?: unknown }).value));
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED") hooks.opened();
      });
      return () => client.disconnect();
    },
  },
  {
    package: "engine.io-client",
    carries: "text",
    target: (path, query) => `${path}/${query === "" ? "?" : `${query}&`}EIO=4&transport=websocket`,
    query: true,
    serve: (socket, hooks) => {
      socket.send(ENGINE_OPEN);
      hooks.ready();
      return (value) => socket.send(`4${String(value)}`);
    },
    open: (url, hooks) => {
      const { origin, pathname, search } = new URL(url);
      const client = new EngineSocket(`${origin}${search}`, { path: pathname, transports: [NodeWebSocket as unknown as TransportCtor] });
      client.on("open", () => hooks.opened());
      client.on("message", (value: unknown) => hooks.item(value));
      client.on("error", () => undefined);
      return () => client.close();
    },
  },
  {
    package: "ethers",
    carries: "json",
    target: wholeUrl,
    query: true,
    serve: rpcPeer,
    open: (url, hooks) => {
      let ended = false;
      const socket = new WsSocket(wsUrl(url));
      socket.on("open", () => hooks.opened());
      socket.on("error", () => undefined);
      const provider = new WebSocketProvider(() => socket as never, Network.from(1), { staticNetwork: true });
      void eachResult(() => provider.send("eth_rig", []), hooks, () => ended);
      return () => {
        ended = true;
        return provider.destroy();
      };
    },
  },
  rawCaller("faye-websocket", (url) => new faye.Client(url)),
  {
    package: "graphql-ws",
    carries: "json",
    target: wholeUrl,
    query: true,
    serve: (socket, hooks) => {
      let id = "";
      onText(socket, (text) => {
        const message = JSON.parse(text) as { readonly type: string; readonly id?: string };
        if (message.type === "connection_init") sendJson(socket, { type: "connection_ack" });
        if (message.type !== "subscribe") return;
        id = message.id ?? "";
        hooks.ready();
      });
      return (value) => sendJson(socket, { id, type: "next", payload: { data: { a: value } } });
    },
    open: (url, hooks) => {
      const client = createGraphqlClient({ url: wsUrl(url), webSocketImpl: WsSocket, retryAttempts: 0, on: { connected: () => hooks.opened() } });
      client.subscribe({ query: "subscription { a }" }, { next: (value) => hooks.item((value.data as { readonly a?: unknown }).a), error: () => undefined, complete: () => undefined });
      return () => client.dispose();
    },
  },
  {
    package: "mqtt",
    carries: "text",
    target: wholeUrl,
    query: true,
    serve: (socket, hooks) => {
      const parser = mqttPacket.parser();
      const send = (packet: mqttPacket.Packet): void => socket.send(mqttPacket.generate(packet));
      parser.on("packet", (packet) => {
        if (packet.cmd === "connect") send({ cmd: "connack", returnCode: 0, sessionPresent: false });
        if (packet.cmd !== "subscribe") return;
        send({ cmd: "suback", messageId: packet.messageId ?? 0, granted: [0] });
        hooks.ready();
      });
      socket.on("message", (data: Buffer) => parser.parse(data));
      return (value) => send({ cmd: "publish", topic: EVENT, payload: String(value), qos: 0, dup: false, retain: false });
    },
    open: (url, hooks) => {
      const client = mqttConnect(wsUrl(url), { reconnectPeriod: 0 });
      client.on("error", () => undefined);
      client.on("connect", () => {
        hooks.opened();
        client.subscribe(EVENT);
      });
      client.on("message", (_topic, payload) => hooks.item(payload.toString("utf8")));
      return () => client.endAsync(true);
    },
  },
  rawCaller("partysocket", (url) => new PartySocket(url, [], { WebSocket: WsSocket, maxRetries: 0 }) as unknown as WebSocketLike),
  { package: "phoenix", carries: "json", target: phoenixTarget, serve: phoenixPeer(EVENT, (value) => ({ value })), open: phoenixSession(PhoenixSocket) },
  {
    package: "pusher-js",
    carries: "json",
    serve: (socket, hooks) => {
      onText(socket, (text) => {
        if ((JSON.parse(text) as { readonly event: string }).event !== "pusher:subscribe") return;
        sendJson(socket, { event: "pusher_internal:subscription_succeeded", channel: EVENT, data: "{}" });
        hooks.ready();
      });
      sendJson(socket, { event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) });
      return (value) => sendJson(socket, { event: EVENT, channel: EVENT, data: JSON.stringify(value) });
    },
    open: (url, hooks) => {
      const { hostname, port } = new URL(url);
      const client = new Pusher("rig-key", { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false });
      client.connection.bind("connected", () => hooks.opened());
      client.subscribe(EVENT).bind(EVENT, (value: unknown) => hooks.item(value));
      return () => client.disconnect();
    },
  },
  {
    package: "rxjs",
    carries: "json",
    target: wholeUrl,
    query: true,
    serve: (socket, hooks) => {
      hooks.ready();
      return (value) => sendJson(socket, value);
    },
    open: (url, hooks) => {
      const subject = webSocket<unknown>({ url: wsUrl(url), WebSocketCtor: WsSocket as unknown as typeof WebSocket, openObserver: { next: () => hooks.opened() } });
      const subscription = subject.subscribe({ next: (value) => hooks.item(value), error: () => undefined });
      return () => subscription.unsubscribe();
    },
  },
  {
    package: "socket.io-client",
    carries: "json",
    target: (path, query) => `${path}/${query === "" ? "?" : `${query}&`}EIO=4&transport=websocket`,
    query: true,
    serve: (socket, hooks) => {
      onText(socket, (text) => {
        if (!text.startsWith("40")) return;
        socket.send(`40${JSON.stringify({ sid: "rig-namespace" })}`);
        hooks.ready();
      });
      socket.send(ENGINE_OPEN);
      return (value) => socket.send(`42${JSON.stringify([EVENT, value])}`);
    },
    open: (url, hooks) => {
      const { origin, pathname, searchParams } = new URL(url);
      const client = io(origin, { path: pathname, query: Object.fromEntries(searchParams), transports: ["websocket"], reconnection: false, forceNew: true });
      client.on("connect", () => hooks.opened());
      client.on(EVENT, (value: unknown) => hooks.item(value));
      return () => client.disconnect();
    },
  },
  {
    package: "sockjs-client",
    carries: "text",
    serve: (socket, hooks) => {
      socket.send("o");
      hooks.ready();
      return (value) => socket.send(`a${JSON.stringify([String(value)])}`);
    },
    open: (url, hooks) => rawSession((target) => new SockJS(target.replace(/^ws/, "http").replace(/\?.*$/, ""), undefined, { transports: ["websocket"] }))(url, hooks),
  },
  rawCaller("undici", (url) => new UndiciWebSocket(url) as unknown as WebSocketLike),
  {
    package: "viem",
    carries: "json",
    target: wholeUrl,
    query: true,
    serve: rpcPeer,
    open: (url, hooks) => {
      let ended = false;
      const client = createViemClient({ transport: viemWebSocket(wsUrl(url), { reconnect: false, retryCount: 0, timeout: 4_000 }) });
      void eachResult(() => client.request({ method: "eth_chainId" }), hooks, () => ended);
      return async () => {
        ended = true;
        await client.transport.getRpcClient().then(
          (rpc) => rpc.close(),
          // The connection ended before the client had its socket.
          () => undefined,
        );
      };
    },
  },
  rawCaller("websocket", (url) => new websocketNode.w3cwebsocket(url)),
  rawCaller("ws", (url) => new WsSocket(url) as unknown as WebSocketLike),
];

/** How a peer answers a WebSocket request: it completes the handshake at once, or `LATE_HANDSHAKE_MS` later. */
export type PeerHandshake = "accept" | "late";

/** The time in ms before a late peer completes the handshake. */
export const LATE_HANDSHAKE_MS = 150;

/** The peer of one session. */
export interface SocketPeer {
  readonly origin: string;
  /** The target of each WebSocket request, in the order of the peer. */
  readonly targets: readonly string[];
  /** The count of the TCP connections that the peer accepted. */
  accepted(): number;
  /** The count of the open TCP connections. */
  open(): number;
  /** This function sends `values` on the last connection after the client listens. */
  sendAll(values: readonly unknown[]): Promise<void>;
  close(): Promise<void>;
}

/** The reply of the peer to `/info`, the first request of a SockJS client. */
const SOCKJS_INFO = JSON.stringify({ websocket: true, origins: ["*:*"], cookie_needed: false, entropy: 1 });

/** This function starts the peer of `caller` on a free port. */
export async function startSocketPeer(caller: SocketCaller, handshake: PeerHandshake = "accept"): Promise<SocketPeer> {
  const targets: string[] = [];
  const sockets = new Set<NetSocket>();
  let accepted = 0;
  let listening: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (listening = resolve));
  let send: (value: unknown) => void = () => undefined;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", connection: "close" }).end(SOCKJS_INFO);
  });
  const socketServer = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false });
  server.on("connection", (socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("error", () => undefined);
    // The server of Node.js keeps its half of a connection open. The peer closes it when the client ends the other half.
    socket.on("end", () => socket.end());
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request: IncomingMessage, socket: NetSocket, head) => {
    targets.push(request.url ?? "");
    const upgrade = (): void => {
      if (socket.destroyed || socket.writableEnded) return;
      socketServer.handleUpgrade(request, socket, head, (client) => {
        client.on("error", () => undefined);
        send = caller.serve(client, { ready: listening });
      });
    };
    if (handshake === "accept") upgrade();
    else {
      // The peer reads the socket, so it sees the end of a connection that the client closes before the handshake.
      socket.resume();
      setTimeout(upgrade, LATE_HANDSHAKE_MS);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    targets,
    accepted: () => accepted,
    open: () => sockets.size,
    sendAll: async (values) => {
      await ready;
      for (const value of values) send(value);
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
