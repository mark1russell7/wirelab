/**
 * The sweep of C047 on the clients with more than one transport: WebSocket, long polling and a stream of HTTP. One peer has
 * the messages of the protocol, and each transport has only its form of them. Thus each transport of a client gives the
 * same values to the app.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { Socket as EngineSocket } from "engine.io-client";
import * as phoenix from "phoenix";
import { io } from "socket.io-client";
import SockJS from "sockjs-client";
import { WebSocketServer, WebSocket as WsSocket } from "ws";
import { supabasePhoenix } from "./adapter-json-ws.ts";
import { Pusher } from "./memory-pusher.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { bodyOf, closeServer, listen } from "./transport-paths.ts";
import { waitAtMost } from "./until.ts";

/** The time in ms in which a client gets each value of a case. */
const VALUES_MS = 4_000;

/** One message of a protocol: a text or bytes. */
type Message = string | Uint8Array;

/** This function sends one message to the client. */
type Send = (message: Message) => void;

/** The messages of a protocol. They do not know the transport. */
interface Talk {
  readonly greet?: (send: Send) => void;
  readonly answer: (message: string | Buffer, send: Send) => void;
}

/** One request of a client, with its body. */
interface FormRequest {
  readonly method: string;
  readonly url: URL;
  readonly body: Buffer;
}

/** The session of a client over HTTP: the peer keeps each message until a request takes it. */
interface Session {
  /** This function starts the talk. */
  open(): void;
  /** This function gives a message of the client to the talk. */
  receive(message: string | Buffer): void;
  /** This function gives the messages that wait to `write`: at once, or when there is one. A stream gets each later message too. */
  take(write: (messages: readonly Message[]) => void, stream?: boolean): void;
}

/** The form of a protocol on HTTP requests. */
type HttpForm = (request: FormRequest, session: Session, response: ServerResponse) => void;

/** This function makes the session of `talk`. */
function sessionFor(talk: Talk): Session {
  let waiting: Message[] = [];
  let taker: { readonly write: (messages: readonly Message[]) => void; readonly stream: boolean } | undefined;
  const flush = (): void => {
    if (taker === undefined || waiting.length === 0) return;
    const { write, stream } = taker;
    const ready = waiting;
    waiting = [];
    if (!stream) taker = undefined;
    write(ready);
  };
  const send: Send = (message) => {
    waiting.push(message);
    // The messages of one answer go in one reply.
    setImmediate(flush);
  };
  return {
    open: () => talk.greet?.(send),
    receive: (message) => talk.answer(message, send),
    take: (write, stream = false) => {
      taker = { write, stream };
      flush();
    },
  };
}

/** This function runs `use` on a peer that has `talk` on WebSocket, and on HTTP in the form `form`. */
async function withFallback<T>(talk: () => Talk, form: HttpForm, use: (origin: string) => Promise<T>): Promise<T> {
  const session = sessionFor(talk());
  const server = createServer((request: IncomingMessage, response) => {
    void bodyOf(request).then((body) => form({ method: request.method ?? "", url: new URL(request.url ?? "/", "http://peer.invalid"), body }, session, response));
  });
  const sockets = new WebSocketServer({ server, handleProtocols: (protocols) => [...protocols][0] ?? false });
  sockets.on("connection", (socket: WsSocket) => {
    const { greet, answer } = talk();
    const send: Send = (message) => socket.send(message);
    socket.on("error", () => undefined);
    socket.on("message", (data: Buffer, binary) => answer(binary ? data : data.toString("utf8"), send));
    greet?.(send);
  });
  const authority = await listen(server);
  try {
    return await use(`http://${authority}`);
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    await closeServer(server);
  }
}

/** This function gives the text of a value that a client gives to the app. */
function received(value: unknown): string {
  if (value instanceof ArrayBuffer) return `binary ${Buffer.from(value).toString("hex")}`;
  if (ArrayBuffer.isView(value)) return `binary ${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex")}`;
  return `text ${typeof value === "string" ? value : jsonText(value)}`;
}

/** This function waits for `count` values in `values`, or for its limit. */
const allOf = (values: readonly string[], count: number): Promise<boolean> => waitAtMost(() => values.length >= count, VALUES_MS);

/** This function gives the case of each transport. The first one is the control. */
const transportCases = (names: readonly string[], expected: readonly string[], call: (name: string) => Promise<readonly string[]>, pair = "websocket vs long poll fallback"): SweepCase[] =>
  names.map((name, index) => ({
    dims: { pair },
    detail: `${index === 0 ? "control: " : ""}the transport ${name}`,
    ...(index === 0 ? { control: true } : {}),
    expected,
    call: () => call(name),
  }));

/** The names of the paths of Engine.IO. */
const ENGINE_PATHS = ["websocket", "polling", "polling, then websocket"] as const;

/** This function gives the packet `open` of an Engine.IO peer that accepts the upgrades `upgrades`. */
const engineOpen = (upgrades: readonly string[]): string => `0${JSON.stringify({ sid: "rig", upgrades, pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/** This function gives the packets of Engine.IO around the messages of `inner`. A new WebSocket of a session sends the probe first. */
const engineTalk = (path: string, inner: Talk["answer"]): Talk => ({
  answer: (message, send) => {
    const reply: Send = (one) => send(typeof one === "string" ? `4${one}` : one);
    if (message === "open") send(engineOpen(path === "polling" ? [] : ["websocket"]));
    else if (message === "2probe") send("3probe");
    else if (typeof message !== "string") inner(message, reply);
    else if (message.startsWith("4")) inner(message.slice(1), reply);
  },
});

/** The separator of the packets in one body of Engine.IO. */
const PACKETS = "\x1e";

/** This function gives the form of one packet in a body of Engine.IO: a text, or `b` and base64 for bytes. */
const enginePacket = (message: Message): string => (typeof message === "string" ? message : `b${Buffer.from(message).toString("base64")}`);

/** The form of Engine.IO on HTTP: a GET takes packets, and a POST gives packets. */
const engineForm: HttpForm = ({ method, url, body }, session, response) => {
  if (method === "POST") {
    for (const packet of body.toString("utf8").split(PACKETS)) session.receive(packet.startsWith("b") ? Buffer.from(packet.slice(1), "base64") : packet);
    response.end("ok");
    return;
  }
  if (!url.searchParams.has("sid")) session.receive("open");
  session.take((messages) => response.end(messages.map(enginePacket).join(PACKETS)));
};

/** This function runs `use` on an Engine.IO peer for the path `path`. A WebSocket with no session gets the packet `open` first. */
const withEngine = <T>(path: string, inner: () => Talk["answer"], use: (origin: string, transports: string[]) => Promise<T>): Promise<T> =>
  withFallback(
    () => {
      const talk = engineTalk(path, inner());
      return path === "websocket" ? { ...talk, greet: (send) => talk.answer("open", send) } : talk;
    },
    (request, session, response) => {
      engineForm(request, session, response);
      // The client ends its last poll before it changes to the WebSocket. The packet `noop` ends the poll.
      if (path === ENGINE_PATHS[2] && request.url.searchParams.has("sid")) setTimeout(() => (response.writableEnded ? undefined : response.end("6")), 100);
    },
    (origin) => use(origin, path.split(", then ")),
  );

/** This function gives the values that `engine.io-client` gives to the app for three messages on the path `path`. */
const engineValues = (path: string): Promise<readonly string[]> =>
  withEngine(path, () => (message, send) => send(message), async (origin, transports) => {
    const client = new EngineSocket(origin, { transports });
    const values: string[] = [];
    client.on("message", (value: unknown) => values.push(received(value)));
    client.on("error", () => undefined);
    try {
      await waitAtMost(() => client.readyState === "open" && client.transport.name === transports.at(-1), VALUES_MS);
      client.send("é");
      client.send(Buffer.from([1, 2, 3]));
      client.send("a\nb");
      await allOf(values, 3);
      return values;
    } finally {
      client.close();
    }
  });

/** The messages of Socket.IO: the namespace, and an ack with the argument of each event. An event with bytes has a second message. */
const socketIoAnswer = (): Talk["answer"] => {
  let head = "";
  return (message, send) => {
    if (typeof message !== "string") {
      send(head);
      send(message);
    } else if (message.startsWith("0")) send(`0${JSON.stringify({ sid: "rig-namespace" })}`);
    const [, type = "", count = "", id = "", list = "[]"] = /^([25])(\d+-)?(\d+)(\[.*\])$/s.exec(String(message)) ?? [];
    if (type === "") return;
    const reply = `${id}${JSON.stringify((JSON.parse(list) as unknown[]).slice(1))}`;
    if (type === "2") send(`3${reply}`);
    else head = `6${count}${reply}`;
  };
};

/** This function gives the acks that `socket.io-client` gives to the app for three events on the path `path`. */
const socketIoValues = (path: string): Promise<readonly string[]> =>
  withEngine(path, socketIoAnswer, async (origin, transports) => {
    const client = io(origin, { transports, reconnection: false, forceNew: true });
    try {
      await waitAtMost(() => client.connected && client.io.engine.transport.name === transports.at(-1), VALUES_MS);
      const values: string[] = [];
      for (const value of ["é", Buffer.from([1, 2, 3]), { a: [null, 0] }]) values.push(received(await client.timeout(VALUES_MS).emitWithAck("echo", value)));
      return values;
    } finally {
      client.disconnect();
    }
  });

/** The names of the transports of a SockJS peer. */
const SOCKJS_PATHS = ["websocket", "xhr-streaming", "xhr-polling"] as const;

/** The count of the bytes before the first frame of an XHR stream of SockJS. */
const PRELUDE = 2_048;

/** The form of SockJS on HTTP. The end of the path is the transport. The function `frame` gives the frame of a message. */
const sockjsForm =
  (frame: (message: string) => string): HttpForm =>
  ({ url, body }, session, response) => {
    const kind = url.pathname.split("/").at(-1);
    const write = (messages: readonly Message[]): string => messages.map((message) => `${frame(String(message))}\n`).join("");
    if (kind === "info") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ websocket: true, origins: ["*:*"], cookie_needed: false, entropy: 1 }));
    } else if (kind === "xhr_send") {
      for (const message of JSON.parse(body.toString("utf8")) as readonly string[]) session.receive(message);
      response.writeHead(204).end();
    } else if (kind === "xhr_streaming") {
      response.write(`${"h".repeat(PRELUDE)}\n`);
      session.receive("open");
      session.take((messages) => response.write(write(messages)), true);
    } else {
      // The first poll has no session, so it opens one.
      session.open();
      session.take((messages) => response.end(write(messages)));
    }
  };

/** This function gives a talk that greets one time: at the start of a WebSocket, or at the first request of a session. */
const greetOnce = (greeting: string, answer: (message: string, send: Send) => void): Talk => {
  let greeted = false;
  const greet = (send: Send): void => {
    if (!greeted) send(greeting);
    greeted = true;
  };
  return { greet, answer: (message, send) => (message === "open" ? greet(send) : answer(String(message), send)) };
};

/** This function gives the messages that `sockjs-client` gives to the app on the transport `transport`. */
const sockjsValues = (transport: string): Promise<readonly string[]> =>
  withFallback(
    // A WebSocket frame of the client is an array of messages. A POST gives one message at a time.
    () => greetOnce("o", (message, send) => send(`a${message.startsWith("[") ? message : JSON.stringify([message])}`)),
    sockjsForm((frame) => frame),
    async (origin) => {
      const client = new SockJS(`${origin}/sock`, undefined, { transports: [transport] });
      const values: string[] = [];
      let opened = false;
      client.onopen = () => (opened = true);
      client.onmessage = (event) => values.push(received(event.data));
      try {
        await waitAtMost(() => opened, VALUES_MS);
        for (const value of ["é", "a\nb", "\u2028"]) client.send(value);
        await allOf(values, 3);
        return values;
      } finally {
        client.close();
      }
    },
  );

/** The messages of Pusher: the handshake, the subscription, and each client event back. */
const pusherTalk = (): Talk =>
  greetOnce(JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) }), (text, send) => {
    const message = JSON.parse(text) as { readonly event: string; readonly data: { readonly channel?: string } };
    if (message.event === "pusher:subscribe") send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: "{}" }));
    if (message.event.startsWith("client-")) send(text);
  });

/** This function gives the events that `pusher-js` gives to the app on the transport `transport`. */
const pusherValues = (transport: string): Promise<readonly string[]> => {
  let framed = false;
  const form = sockjsForm((message) => {
    const open = framed ? "" : "o\n";
    framed = true;
    return `${open}a${JSON.stringify([message])}`;
  });
  return withFallback(pusherTalk, form, async (origin) => {
    const { hostname, port } = new URL(origin);
    const client = new Pusher("rig-key", {
      cluster: "mt1",
      wsHost: hostname,
      wsPort: Number(port),
      httpHost: hostname,
      httpPort: Number(port),
      forceTLS: false,
      enabledTransports: [transport as "ws"],
      enableStats: false,
      channelAuthorization: { transport: "ajax", endpoint: "", customHandler: (_params, give) => give(null, { auth: "rig-key:rig" }) },
    });
    const values: string[] = [];
    let joined = false;
    const channel = client.subscribe("private-room");
    channel.bind("client-echo", (value: unknown) => values.push(received(value)));
    channel.bind("pusher:subscription_succeeded", () => (joined = true));
    try {
      await waitAtMost(() => joined, VALUES_MS);
      for (const value of ["é", { a: [null, 0] }, "a\nb"]) channel.trigger("client-echo", value);
      await allOf(values, 3);
      return values;
    } finally {
      client.disconnect();
    }
  });
};

/** The separator of the messages of a hub of SignalR. */
const HUB_END = "\x1e";

/** The messages of a hub: the handshake, and a completion with the argument of each call. */
const hubTalk = (): Talk => ({
  answer: (body, send) => {
    for (const text of String(body).split(HUB_END).filter((one) => one !== "")) {
      const message = JSON.parse(text) as { readonly protocol?: string; readonly type?: number; readonly invocationId?: string; readonly arguments?: readonly unknown[] };
      if (message.protocol !== undefined) send(`{}${HUB_END}`);
      if (message.type === 1) send(`${JSON.stringify({ type: 3, invocationId: message.invocationId, result: message.arguments?.[0] })}${HUB_END}`);
    }
  },
});

/** The three transports of a hub. */
const HUB_TRANSPORTS = { WebSockets: HttpTransportType.WebSockets, ServerSentEvents: HttpTransportType.ServerSentEvents, LongPolling: HttpTransportType.LongPolling } as const;

/** The form of a hub on HTTP: the negotiation, the POST of a message, a stream of events, and a long poll. */
const hubForm = (): HttpForm => {
  let polls = 0;
  return ({ method, url, body }, session, response) => {
    if (url.pathname.endsWith("/negotiate")) {
      response.setHeader("content-type", "application/json");
      const availableTransports = Object.keys(HUB_TRANSPORTS).map((transport) => ({ transport, transferFormats: ["Text"] }));
      response.end(JSON.stringify({ negotiateVersion: 1, connectionId: "rig", connectionToken: "rig-token", availableTransports }));
    } else if (method === "POST") {
      session.receive(body.toString("utf8"));
      response.end();
    } else if (method === "DELETE") {
      response.writeHead(202).end();
      // The end of the session ends the poll that waits.
      session.receive("");
    } else if (response.req.headers.accept?.includes("text/event-stream") === true) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(":\r\n");
      session.take((messages) => response.write(messages.map((message) => `data: ${String(message)}\r\n\r\n`).join("")), true);
    } else if ((polls += 1) === 1) response.end();
    else session.take((messages) => response.end(messages.join("")));
  };
};

/** This function gives the results of three calls of a hub on the transport `name`. */
const hubValues = (name: string): Promise<readonly string[]> =>
  withFallback(hubTalk, hubForm(), async (origin) => {
    // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
    const options = { transport: HUB_TRANSPORTS[name as keyof typeof HUB_TRANSPORTS], WebSocket: WsSocket };
    const hub = new HubConnectionBuilder()
      .withUrl(`${origin}/hub`, options as IHttpConnectionOptions)
      .configureLogging(LogLevel.None)
      .build();
    await hub.start();
    try {
      const values: string[] = [];
      for (const value of ["é", { a: [null, 0] }, "a\nb"]) values.push(received(await hub.invoke("Echo", value)));
      return values;
    } finally {
      await hub.stop();
    }
  });

/** The messages of a Phoenix channel: each push gets a reply with its payload. */
const phoenixTalk = (): Talk => ({
  answer: (text, send) => {
    const [joinRef, ref, topic, event, payload] = JSON.parse(String(text)) as readonly [string | null, string | null, string, string, unknown];
    send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: event === "echo" ? payload : {} }]));
  },
});

/** The form of a Phoenix channel on HTTP: a GET with no token opens the session, and a POST has one message on each line. */
const phoenixForm: HttpForm = ({ method, url, body }, session, response) => {
  response.setHeader("content-type", "application/json");
  if (method === "POST") {
    for (const line of body.toString("utf8").split("\n").filter((one) => one !== "")) session.receive(line);
    response.end(JSON.stringify({ status: 200 }));
  } else if (url.searchParams.get("token") === null) response.end(JSON.stringify({ status: 410, token: "rig" }));
  else session.take((messages) => response.end(JSON.stringify({ status: 200, token: "rig", messages })));
};

/** This function gives the replies to three pushes of a class `Socket` on the transport `name`. */
const phoenixValues =
  ({ Socket, LongPoll }: Pick<typeof phoenix, "Socket" | "LongPoll">) =>
  (name: string): Promise<readonly string[]> =>
    withFallback(phoenixTalk, phoenixForm, async (origin) => {
      const socket = new Socket(`${origin.replace("http:", "ws:")}/socket`, { transport: name === "websocket" ? WsSocket : LongPoll });
      socket.connect();
      const channel = socket.channel("room", {});
      channel.join();
      const values: string[] = [];
      try {
        for (const value of ["é", [null, 0], "a\nb"]) channel.push("echo", { value }).receive("ok", (reply: { readonly value?: unknown }) => values.push(received(reply.value)));
        await allOf(values, 3);
        return values;
      } finally {
        socket.disconnect();
      }
    });

/** The JSON values of the cases, as the app gets them. */
const VALUES = ["text é", 'text {"a":[null,0]}', "text a\nb"];

/** The targets of C047 for the clients with a fallback transport. */
export const fallbackTargets: readonly ValueTarget[] = [
  sweepTarget("engine.io-client", "transports", transportCases(ENGINE_PATHS, ["text é", "binary 010203", "text a\nb"], engineValues)),
  sweepTarget("socket.io-client", "transports", transportCases(ENGINE_PATHS, ["text é", "binary 010203", 'text {"a":[null,0]}'], socketIoValues)),
  sweepTarget("sockjs-client", "transports", transportCases(SOCKJS_PATHS, ["text é", "text a\nb", "text \u2028"], sockjsValues)),
  sweepTarget("pusher-js", "transports", transportCases(["ws", "xhr_streaming", "xhr_polling"], VALUES, pusherValues)),
  sweepTarget("@microsoft/signalr", "transports", transportCases(Object.keys(HUB_TRANSPORTS), VALUES, hubValues)),
  ...([["@supabase/phoenix", supabasePhoenix as unknown as typeof phoenix], ["phoenix", phoenix]] as const).map(([name, classes]) =>
    sweepTarget(name, "transports", transportCases(["websocket", "long poll"], ["text é", "text [null,0]", "text a\nb"], phoenixValues(classes))),
  ),
];
