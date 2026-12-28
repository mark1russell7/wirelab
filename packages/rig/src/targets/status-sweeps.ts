/**
 * The sweeps on the status of the wire: the result that the app gets for each reply (C032), a failure with an empty body
 * (C033), and the code of the error for each status (C034).
 */
import { CompleteMultipartUploadCommand, CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { createBirpc } from "birpc";
import { createClient as createGraphqlClient } from "graphql-ws";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { Socket as PhoenixSocket } from "phoenix";
import { io } from "socket.io-client";
import { createClient as createViemClient, http } from "viem";
import { JsonRpcProvider, FetchRequest, Network } from "ethers";
import { WebSocket as WsSocket } from "ws";
import { grpcUnaries, startGrpcPeer, type GrpcAnswer, type GrpcUnary } from "./adapter-length-prefixed.ts";
import { amplifyCall } from "./adapter-http.ts";
import { ENGINE_OPEN, supabasePhoenix, userPush } from "./adapter-json-ws.ts";
import { codeName, envelope, grpcWebTrailer, stringValue } from "./connect-web.ts";
import { concatBytes } from "../cuts.ts";
import { withPushes } from "./frame-sweeps.ts";
import { httpCallers, jsonReply, startRecorder, type HttpCaller, type PeerReply } from "./http-callers.ts";
import { LATE_MS } from "./life-sweeps.ts";
import { Pusher } from "./memory-pusher.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens a session or gets a reply. */
const OPEN_MS = 4_000;

/** This function gives the HTTP caller `name`. */
function callerOf(name: string): HttpCaller {
  const caller = httpCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${name}".`);
  return caller;
}

/** This function runs `use` on the origin of a peer that gives `reply`. */
async function onReply<T>(reply: PeerReply, use: (origin: string) => Promise<T>): Promise<T> {
  const peer = await startRecorder(reply);
  try {
    return await use(peer.origin);
  } finally {
    await peer.close();
  }
}

/** This function gives the end of `call`: its value, or `read` of its error. */
async function endOf(call: () => Promise<unknown>, read: (error: unknown) => string = () => ""): Promise<readonly string[]> {
  try {
    const value = await call();
    return [`resolves with ${typeof value === "string" ? value : jsonText(value)}`];
  } catch (error) {
    return [`rejects ${read(error)}`.trim()];
  }
}

/** The fields of an error that a client of the rig gives. */
interface ErrorFields {
  readonly code?: unknown;
  readonly name?: unknown;
  readonly message?: unknown;
  readonly statusCode?: unknown;
  readonly status?: unknown;
}

/** The fields of `error`. */
const fieldsOf = (error: unknown): ErrorFields => (typeof error === "object" && error !== null ? error : {});

// ---------------------------------------------------------------------------------------------------------------------
// The gRPC clients.

/** The body with the message a. */
const MESSAGE = envelope(0, stringValue("a")).bytes;

/** This function makes a call of `one` on a peer with the reply `answer`. */
async function grpcEnd(one: GrpcUnary, answer: GrpcAnswer): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => answer);
  const client = one.connect(peer.authority);
  try {
    return await endOf(() => client.call(), (error) => codeName(fieldsOf(error).code));
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The number and the name of some codes of gRPC. */
const GRPC_CODES: readonly (readonly [string, string])[] = [["1", codeName(1)], ["3", codeName(3)], ["5", codeName(5)], ["13", codeName(13)], ["14", codeName(14)], ["16", codeName(16)]];

/** The cases of C032 of a gRPC client. */
const grpcResults = (one: GrpcUnary): readonly SweepCase[] => [
  { dims: { call: "server stream", reply: "positive ack" }, detail: "control: a message and the status 0", control: true, expected: ["resolves with a"], call: () => grpcEnd(one, { body: MESSAGE }) },
  { dims: { call: "server stream", reply: "trailers-only response" }, detail: "a response with only trailers and the status 5", expected: [`rejects ${codeName(5)}`], call: () => grpcEnd(one, { headers: { "grpc-status": "5" }, trailers: { "grpc-status": "5" } }) },
  { dims: { call: "server stream", reply: "one failure code among grants" }, detail: "a message and the status 13", expected: [`rejects ${codeName(13)}`], call: () => grpcEnd(one, { body: MESSAGE, trailers: { "grpc-status": "13" } }) },
];

// ---------------------------------------------------------------------------------------------------------------------
// The S3 client.

/** This function gives the reply of S3 with the error code `code`. */
const s3Error = (status: number, code: string): PeerReply => ({ status, headers: { "content-type": "application/xml" }, body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>m</Message></Error>` });

/** The commands of the S3 cases. */
const s3Commands = {
  get: (client: S3Client) => client.send(new GetObjectCommand({ Bucket: "rig", Key: "a" })).then(() => "a value"),
  head: (client: S3Client) => client.send(new HeadObjectCommand({ Bucket: "rig", Key: "a" })).then(() => "a value"),
  copy: (client: S3Client) => client.send(new CopyObjectCommand({ Bucket: "rig", Key: "a", CopySource: "rig/b" })).then(() => "a value"),
  complete: (client: S3Client) => client.send(new CompleteMultipartUploadCommand({ Bucket: "rig", Key: "a", UploadId: "1", MultipartUpload: { Parts: [] } })).then(() => "a value"),
  delete: (client: S3Client) =>
    client.send(new DeleteObjectsCommand({ Bucket: "rig", Delete: { Objects: [{ Key: "a" }, { Key: "b" }] } })).then(({ Deleted = [], Errors = [] }) => `deleted ${Deleted.map((one) => one.Key).join(",")}, errors ${Errors.map((one) => `${String(one.Key)} ${String(one.Code)}`).join(",")}`),
} as const;

/** This function sends one command to a peer with the reply `reply`. */
const s3End = (command: keyof typeof s3Commands, reply: PeerReply): Promise<readonly string[]> =>
  onReply(reply, async (endpoint) => {
    const client = new S3Client({ endpoint, forcePathStyle: true, region: "us-east-1", maxAttempts: 1, credentials: { accessKeyId: "id", secretAccessKey: "secret" } });
    try {
      return await endOf(
        () => s3Commands[command](client),
        (error) => `${String(fieldsOf(error).name)} ${String((error as { readonly $metadata?: { readonly httpStatusCode?: number } }).$metadata?.httpStatusCode)}`,
      );
    } finally {
      client.destroy();
    }
  });

// ---------------------------------------------------------------------------------------------------------------------
// The channels.

/** The status and the response of a reply of Phoenix. */
interface ChannelReply {
  readonly status: string;
  readonly response: unknown;
}

/** The answer of a Phoenix peer to one message. */
type PhoenixAnswer = (event: string) => ChannelReply | undefined;

/** This function gives the protocol of a Phoenix peer with the replies of `answer`. A broadcast of a user of Realtime has the event name `broadcast`. */
const phoenixPeer = (answer: PhoenixAnswer, after?: string): Parameters<typeof withPushes>[0] => ({
  answer: (frame, out) => {
    const binary = frame[0] === 3;
    const [join, ref, topic, event] = binary ? [...frameRefs(frame), userPush(frame).topic, "broadcast"] : (JSON.parse(frame.toString("utf8")) as readonly string[]);
    const reply = answer(event ?? "");
    if (reply !== undefined) out.send(JSON.stringify([join, ref, topic, "phx_reply", reply]));
    if (event === "phx_join" && reply !== undefined && after !== undefined) out.send(JSON.stringify([join, null, topic, after, {}]));
  },
});

/** This function gives the join reference and the reference of a binary push. */
const frameRefs = (frame: Buffer): readonly [string, string] => {
  const [join = 0, ref = 0] = [frame[1], frame[2]];
  return [frame.toString("utf8", 7, 7 + join), frame.toString("utf8", 7 + join, 7 + join + ref)];
};

/** A class with the API of the class `Socket` of `phoenix`. */
type PhoenixClass = (typeof supabasePhoenix)["Socket"];

/** The two packages with the API of `phoenix`. */
const PHOENIX: readonly (readonly [string, PhoenixClass])[] = [["@supabase/phoenix", supabasePhoenix.Socket], ["phoenix", PhoenixSocket as unknown as PhoenixClass]];

/** The callbacks of a push of Phoenix. */
type PushResult = { receive(status: string, run: (value: unknown) => void): PushResult };

/** This function gives the callbacks that run for a join or for a push of a joined channel. */
const phoenixResults = (Socket: PhoenixClass, on: "join" | "push", reply: ChannelReply): Promise<readonly string[]> =>
  withPushes(phoenixPeer((event) => (event === "phx_join" && on === "push" ? { status: "ok", response: {} } : reply)), async (peer) => {
    const socket = new Socket(`${peer.wsOrigin}/socket`, { transport: WsSocket, rejoinAfterMs: () => 60_000 });
    socket.connect();
    const channel = socket.channel("room", {});
    const results: string[] = [];
    const listen = (push: PushResult): unknown => push.receive("ok", () => results.push("ok")).receive("error", (value) => results.push(`error ${jsonText(value)}`)).receive("timeout", () => results.push("timeout"));
    const join = channel.join() as unknown as PushResult;
    if (on === "join") listen(join);
    else {
      let joined = false;
      join.receive("ok", () => (joined = true));
      await until("the join", () => joined, OPEN_MS);
      listen(channel.push("rig", {}) as unknown as PushResult);
    }
    await waitAtMost(() => results.length > 0, OPEN_MS);
    await tick(LATE_MS / 3);
    const { state } = channel as unknown as { readonly state: string };
    socket.disconnect();
    return [...results, `state ${state}`];
  });

/** This function gives the state of a joined channel after the event `event` of the peer, and the count of the joins. */
const phoenixAfter = (Socket: PhoenixClass, event: string | undefined): Promise<readonly string[]> => {
  let joins = 0;
  return withPushes(
    phoenixPeer(
      (name) => {
        if (name !== "phx_join") return undefined;
        joins += 1;
        // A second join gets no answer, so the peer does not send its event again.
        return joins === 1 ? { status: "ok", response: {} } : undefined;
      },
      event,
    ),
    async (peer) => {
      const socket = new Socket(`${peer.wsOrigin}/socket`, { transport: WsSocket, rejoinAfterMs: () => 50, reconnectAfterMs: () => 50 });
      socket.connect();
      const channel = socket.channel("room", {});
      channel.join();
      await until("the join", () => joins > 0, OPEN_MS);
      await tick(LATE_MS);
      const { state } = channel as unknown as { readonly state: string };
      socket.disconnect();
      return [`state ${state}`, joins > 1 ? "joins again" : "no new join"];
    },
  );
};

/** This function runs `use` on a channel of `@supabase/realtime-js` with an ack for each broadcast. */
const withRealtime = <T>(protocol: Parameters<typeof withPushes>[0], use: (channel: ReturnType<RealtimeClient["channel"]>, statuses: string[]) => Promise<T>): Promise<T> =>
  withPushes(protocol, async (peer) => {
    const statuses: string[] = [];
    // The class puts an exception of the client in a list, and not in the process.
    class Guarded extends WsSocket {
      override emit(name: string | symbol, ...values: unknown[]): boolean {
        try {
          return super.emit(name as "message", ...(values as [Buffer, boolean]));
        } catch (error) {
          statuses.push(`throws ${(error as Error).name}`);
          return true;
        }
      }
    }
    const client = new RealtimeClient(`${peer.wsOrigin}/socket`, { params: { apikey: "anon" }, transport: Guarded as unknown as WebSocketLikeConstructor, logger: () => undefined });
    const channel = client.channel("room", { config: { broadcast: { ack: true } } });
    channel.subscribe((status) => statuses.push(status));
    try {
      await until("a status", () => statuses.length > 0, OPEN_MS);
      return await use(channel, statuses);
    } finally {
      await client.disconnect();
    }
  });

/** This function gives the statuses of a subscription of Realtime whose join gets `reply`. */
const realtimeJoin = (reply: ChannelReply, after?: string): Promise<readonly string[]> =>
  withRealtime(phoenixPeer((event) => (event === "phx_join" ? reply : undefined), after), async (_channel, statuses) => {
    await tick(LATE_MS / 3);
    return [`statuses ${[...new Set(statuses)].join(",")}`];
  });

/** This function gives the result of each send of a Realtime channel. The peer gives `replies`, one for each send. */
const realtimeSends = (replies: readonly string[]): Promise<readonly string[]> => {
  let sends = 0;
  return withRealtime(phoenixPeer((event) => (event === "phx_join" ? { status: "ok", response: {} } : event === "broadcast" ? { status: replies[(sends += 1) - 1] ?? "ok", response: {} } : undefined)), async (channel) => {
    const results: string[] = [];
    for (const _ of replies) results.push(String(await channel.send({ type: "broadcast", event: "rig", payload: { a: 1 } })));
    return [`results ${results.join(",")}`];
  });
};

/** What the Pusher cases read: the events of the subscription and the state of the channel. */
async function pusherSubscription(status: number, body: string): Promise<readonly string[]> {
  return onReply({ status, headers: { "content-type": "application/json" }, body }, (origin) =>
    withPushes(
      {
        greet: (out) => out.send(JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) })),
        answer: (frame, out) => {
          const message = JSON.parse(frame.toString("utf8")) as { readonly event: string; readonly data: { readonly channel?: string } };
          if (message.event === "pusher:subscribe") out.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: "{}" }));
        },
      },
      async (peer) => {
        const { hostname, port } = new URL(peer.origin);
        const client = new Pusher("rig-key", { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false, channelAuthorization: { transport: "ajax", endpoint: `${origin}/auth` } });
        const events: string[] = [];
        const channel = client.subscribe("private-room");
        channel.bind("pusher:subscription_succeeded", () => events.push("succeeded"));
        channel.bind("pusher:subscription_error", (error: { readonly status?: unknown } | undefined) => events.push(`error ${String(error?.status)}`));
        await waitAtMost(() => events.length > 0, OPEN_MS);
        client.disconnect();
        return [`subscription ${events.join(",") || "with no event"}`];
      },
    ),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The other clients of a call.

/** This function makes one call of a hub method whose completion has the fields `fields`. */
const signalrEnd = (fields: object): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        for (const text of frame.toString("utf8").split("\u001e").filter((one) => one !== "")) {
          const message = JSON.parse(text) as { readonly protocol?: string; readonly type?: number; readonly invocationId?: string };
          if (message.protocol !== undefined) out.send("{}\u001e");
          if (message.type === 1) out.send(`${JSON.stringify({ type: 3, invocationId: message.invocationId, ...fields })}\u001e`);
        }
      },
    },
    async (peer) => {
      const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket };
      const hub = new HubConnectionBuilder().withUrl(`${peer.origin}/hub`, options as IHttpConnectionOptions).configureLogging(LogLevel.None).build();
      await hub.start();
      try {
        return await endOf(() => hub.invoke("rig"), (error) => String(fieldsOf(error).message));
      } finally {
        await hub.stop();
      }
    },
  );

/** This function starts a hub connection whose negotiation gets the status `status`. */
const signalrNegotiation = (status: number, body: string): Promise<readonly string[]> =>
  onReply({ status, headers: {}, body }, (origin) =>
    endOf(
      () => new HubConnectionBuilder().withUrl(`${origin}/hub`).configureLogging(LogLevel.None).build().start(),
      (error) => /Status code '(\d+)'/.exec(String(fieldsOf(error).message))?.[1] ?? String(fieldsOf(error).message),
    ),
  );

/** This function calls a function of a `birpc` peer. */
const birpcEnd = (name: "gives" | "throws" | "missing"): Promise<readonly string[]> => {
  let [toPeer, toClient]: ((data: unknown) => void)[] = [];
  const functions = {
    gives: (): undefined => undefined,
    throws: (): never => {
      throw new Error("the function fails");
    },
  };
  createBirpc(functions, { post: (data) => toClient?.(data), on: (run) => (toPeer = run) });
  const client = createBirpc<Record<"gives" | "throws" | "missing", () => unknown>>({} as never, { post: (data) => toPeer?.(data), on: (run) => (toClient = run), timeout: 1_000 });
  return endOf(async () => client[name](), (error) => String(fieldsOf(error).message));
};

/** This function gives a JSON-RPC reply with the fields `fields`. */
const rpcReply = (fields: object, status = 200): PeerReply => ({ ...jsonReply({ jsonrpc: "2.0", id: 1, ...fields }), status });

/** This function makes one JSON-RPC call of `name` on a peer with the reply `reply`. */
const rpcEnd = (name: "ethers" | "viem", reply: PeerReply): Promise<readonly string[]> =>
  onReply(reply, async (origin) => {
    if (name === "viem") return endOf(() => createViemClient({ transport: http(origin, { retryCount: 0 }) }).request({ method: "rig_call" } as never), (error) => String(fieldsOf(error).code ?? fieldsOf(error).status));
    const request = new FetchRequest(origin);
    // A retry of the client waits for a random time.
    request.setThrottleParams({ maxAttempts: 1 });
    const provider = new JsonRpcProvider(request, Network.from(1), { staticNetwork: true, batchMaxCount: 1 });
    try {
      return await endOf(
        () => provider.send("rig_call", []),
        (error) => {
          const { error: rpc, response } = error as { readonly error?: ErrorFields; readonly response?: { readonly statusCode?: number } };
          return String(rpc?.code ?? response?.statusCode ?? fieldsOf(error).code);
        },
      );
    } finally {
      provider.destroy();
    }
  });

/** This function gives the events of one operation of `graphql-ws` when the peer sends `messages`. */
const graphqlEvents = (messages: readonly object[]): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        const { type, id } = JSON.parse(frame.toString("utf8")) as { readonly type: string; readonly id?: string };
        if (type === "connection_init") out.send(JSON.stringify({ type: "connection_ack" }));
        if (type === "subscribe") for (const message of messages) out.send(JSON.stringify({ id, ...message }));
      },
    },
    async (peer) => {
      const client = createGraphqlClient({ url: peer.wsOrigin, webSocketImpl: WsSocket, retryAttempts: 0 });
      const events: string[] = [];
      client.subscribe({ query: "{ a }" }, { next: (value) => events.push(`next ${jsonText(value)}`), error: (value) => events.push(`error ${jsonText(value)}`), complete: () => events.push("complete") });
      await waitAtMost(() => events.length >= messages.length, LATE_MS);
      await tick(50);
      await client.dispose();
      return events;
    },
  );

/** This function gives the count of the connections of a `graphql-ws` client after the peer closes the first one with `code`. */
const graphqlClose = (code: number): Promise<readonly string[]> => {
  let connections = 0;
  const protocol: Parameters<typeof withPushes>[0] = {
    greet: () => (connections += 1),
    answer: (frame, out) => {
      if (frame.toString("utf8").includes("connection_init")) out.send(JSON.stringify({ type: "connection_ack" }));
    },
  };
  return withPushes(protocol, async (peer) => {
    let socket: WsSocket | undefined;
    // The class keeps the first socket, so the case can end it as the server does.
    class Peer extends WsSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols);
        socket ??= this;
      }
    }
    const client = createGraphqlClient({ url: peer.wsOrigin, webSocketImpl: Peer, retryAttempts: 1, retryWait: () => Promise.resolve(), connectionAckWaitTimeout: 0 });
    let [failed, opened]: [unknown, boolean] = [undefined, false];
    client.on("connected", () => (opened = true));
    client.subscribe({ query: "{ a }" }, { next: () => undefined, error: (value) => (failed = value), complete: () => undefined });
    await until("the connection", () => opened, OPEN_MS);
    socket?.emit("close", code, Buffer.from("rig"));
    await waitAtMost(() => connections > 1 || failed !== undefined, LATE_MS * 2);
    await tick(50);
    const text = connections > 1 ? "connects again" : `ends with ${String(fieldsOf(failed).code)}`;
    await client.dispose();
    return [text];
  });
};

/** This function gives the error of an MQTT client whose CONNECT gets the return code `code`. */
const mqttRefusal = (code: number, version: 4 | 5): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        if (frame[0] === 0x10) out.send(mqttPacket.generate({ cmd: "connack", sessionPresent: false, ...(version === 5 ? { reasonCode: code } : { returnCode: code }) } as mqttPacket.Packet, { protocolVersion: version }));
      },
    },
    async (peer) => {
      const client = mqttConnect(peer.wsOrigin, { reconnectPeriod: 0, protocolVersion: version });
      const events: string[] = [];
      client.on("connect", () => events.push("connect"));
      client.on("error", (error) => events.push(`error ${String(fieldsOf(error).code)}`));
      await waitAtMost(() => events.length > 0, OPEN_MS);
      client.end(true);
      return [events.join(",")];
    },
  );

/** This function gives the events of a `socket.io-client` whose namespace gets the packet `packet`. */
const socketIoEvents = (packet: string): Promise<readonly string[]> => {
  let connections = 0;
  return withPushes(
    {
      greet: (out) => {
        connections += 1;
        out.send(ENGINE_OPEN);
      },
      answer: (frame, out) => {
        if (!frame.toString("utf8").startsWith("40")) return;
        if (!packet.startsWith("44")) out.send('40{"sid":"rig"}');
        out.send(packet);
      },
    },
    async (peer) => {
      const client = io(peer.origin, { transports: ["websocket"], reconnectionDelay: 20, reconnectionDelayMax: 20, forceNew: true });
      const events: string[] = [];
      client.on("connect", () => events.push("connect"));
      client.on("connect_error", (error) => events.push(`connect_error ${error.message} ${jsonText((error as { readonly data?: unknown }).data)}`));
      client.on("disconnect", (reason) => events.push(`disconnect ${reason}`));
      await waitAtMost(() => events.some((one) => !one.startsWith("connect ") && one !== "connect"), OPEN_MS);
      await tick(LATE_MS);
      const { active } = client;
      client.disconnect();
      return [events.join(","), active ? "active" : "not active", `connections ${String(connections)}`];
    },
  );
};

/** This function exports one span to a peer that gives `status` one time, and then a success. */
async function otlpEnd(status: number): Promise<readonly string[]> {
  const caller = callerOf("@opentelemetry/exporter-trace-otlp-proto");
  let count = 0;
  const peer = await startRecorder(() => ((count += 1) === 1 ? { status, headers: { "retry-after": "1" }, body: "" } : caller.reply));
  try {
    const [end = ""] = await endOf(() => caller.call({ base: peer.origin, attempts: 2 }), (error) => String(fieldsOf(error).code));
    return [end.startsWith("resolves") ? "resolves" : end, `requests ${String(peer.requests.length)}`];
  } finally {
    await peer.close();
  }
}

/** This function gives the first HTTP status in `error` and in the errors in it. */
function statusIn(error: unknown, depth = 0): string | undefined {
  if (typeof error !== "object" || error === null || depth > 3) return undefined;
  const { statusCode, status } = error as ErrorFields;
  if (typeof statusCode === "number" || typeof status === "number") return String(statusCode ?? status);
  for (const name of ["originalError", "cause", "response", "_response", "underlyingError"]) {
    const found = statusIn((error as Record<string, unknown>)[name], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** This function makes one GraphQL call of `aws-amplify` on a peer with the reply `reply`. */
const amplifyEnd = (status: number, body: string): Promise<readonly string[]> =>
  onReply({ status, headers: { "content-type": "application/json" }, body }, (base) => endOf(() => amplifyCall({ base }), (error) => statusIn(error) ?? "with no status"));

/** This function reads a table with `tableFromIPC(fetch(url))` of `apache-arrow`, from a peer with the reply `reply`. */
const arrowEnd = (reply: PeerReply): Promise<readonly string[]> => onReply(reply, (origin) => endOf(async () => `${String((await tableFromIPC(fetch(origin))).numRows)} rows`));

/** The IPC stream of a table with one row. */
const ARROW = tableToIPC(tableFromArrays({ a: Int32Array.of(1) }), "stream");

/** This function makes one gRPC-web call of `@protobuf-ts/grpcweb-transport`. */
const grpcWebEnd = (reply: Partial<PeerReply>): Promise<readonly string[]> => {
  const caller = callerOf("@protobuf-ts/grpcweb-transport");
  return onReply({ ...caller.reply, ...reply, headers: { ...caller.reply.headers, ...reply.headers } }, (base) => endOf(() => caller.call({ base }), (error) => String(fieldsOf(error).code)));
};

// ---------------------------------------------------------------------------------------------------------------------
// C032

/** The targets of C032: the app gets a success only for a success on the wire. */
export const wireResultTargets: readonly ValueTarget[] = [
  sweepTarget("@aws-sdk/client-s3", "wire-results", [
    { dims: { call: "unsubscribe", reply: "positive ack" }, detail: "control: each key is deleted", control: true, expected: ["resolves with deleted a,b, errors "], call: () => s3End("delete", { status: 200, headers: {}, body: "<DeleteResult><Deleted><Key>a</Key></Deleted><Deleted><Key>b</Key></Deleted></DeleteResult>" }) },
    { dims: { call: "unsubscribe", reply: "one failure code among grants" }, detail: "a delete of two keys with one failure", expected: ["resolves with deleted a, errors b AccessDenied"], call: () => s3End("delete", { status: 200, headers: {}, body: "<DeleteResult><Deleted><Key>a</Key></Deleted><Error><Key>b</Key><Code>AccessDenied</Code></Error></DeleteResult>" }) },
    { dims: { reply: "failure code >= 0x80" }, detail: "a copy with an error in a 200 reply", expected: ["rejects InternalError 503"], call: () => s3End("copy", s3Error(200, "InternalError")) },
    { dims: { reply: "failure code >= 0x80" }, detail: "the end of a multipart upload with an error in a 200 reply", expected: ["rejects InternalError 503"], call: () => s3End("complete", s3Error(200, "InternalError")) },
  ]),
  ...grpcUnaries.map((one) => sweepTarget(one.package, "wire-results", grpcResults(one))),
  sweepTarget("@protobuf-ts/grpcweb-transport", "wire-results", [
    { detail: "control: a message and the status 0", control: true, expected: ["resolves with a"], call: () => grpcWebEnd({}) },
    { dims: { call: "server stream", reply: "trailers-only response" }, detail: "a response with only headers and the status 5", expected: ["rejects NOT_FOUND"], call: () => grpcWebEnd({ headers: { "grpc-status": "5" }, body: "" }) },
    { dims: { call: "server stream", reply: "one failure code among grants" }, detail: "a message and the status 13", expected: ["rejects INTERNAL"], call: () => grpcWebEnd({ body: concatBytes([MESSAGE, grpcWebTrailer({ "grpc-status": "13" })]) }) },
  ]),
  sweepTarget("@microsoft/signalr", "wire-results", [
    { detail: "control: a completion with a result", control: true, expected: ["resolves with a"], call: () => signalrEnd({ result: "a" }) },
    { dims: { reply: "failure code >= 0x80" }, detail: "a completion with an error", expected: ["rejects m"], call: () => signalrEnd({ error: "m" }) },
    { dims: { reply: "positive ack" }, detail: "a completion with no result", expected: ["resolves with undefined"], call: () => signalrEnd({}) },
  ]),
  ...PHOENIX.map(([name, Socket]) =>
    sweepTarget(name, "wire-results", [
      { detail: "control: a push with the reply ok", control: true, expected: ["ok", "state joined"], call: () => phoenixResults(Socket, "push", { status: "ok", response: {} }) },
      { dims: { reply: "failure code >= 0x80" }, detail: "a push with the reply error", expected: ['error {"reason":"m"}', "state joined"], call: () => phoenixResults(Socket, "push", { status: "error", response: { reason: "m" } }) },
      { dims: { call: "subscribe", reply: "failure code >= 0x80" }, detail: "a join with the reply error", expected: ['error {"reason":"m"}', "state errored"], call: () => phoenixResults(Socket, "join", { status: "error", response: { reason: "m" } }) },
    ]),
  ),
  sweepTarget("@supabase/realtime-js", "wire-results", [
    { detail: "control: a send with the reply ok", control: true, expected: ["results ok"], call: () => realtimeSends(["ok"]) },
    { dims: { reply: "one failure code among grants" }, detail: "three sends, and the second one fails", expected: ["results ok,error,ok"], call: () => realtimeSends(["ok", "error", "ok"]) },
    { dims: { call: "subscribe", reply: "failure code >= 0x80" }, detail: "a join with the reply error", expected: ["statuses CHANNEL_ERROR"], call: () => realtimeJoin({ status: "error", response: { reason: "m" } }) },
  ]),
  sweepTarget("birpc", "wire-results", [
    { detail: "control: the function gives a value", control: true, expected: ["resolves with undefined"], call: () => birpcEnd("gives") },
    { dims: { reply: "failure code >= 0x80" }, detail: "the function throws", expected: ["rejects the function fails"], call: () => birpcEnd("throws") },
    { dims: { reply: "failure code >= 0x80" }, detail: "the peer has no such function", expected: ['rejects [birpc] function "missing" not found'], call: () => birpcEnd("missing") },
  ]),
  ...(["ethers", "viem"] as const).map((name) =>
    sweepTarget(name, "wire-results", [
      { detail: "control: a result", control: true, expected: ["resolves with a"], call: () => rpcEnd(name, rpcReply({ result: "a" })) },
      { dims: { reply: "positive ack" }, detail: "the result false", expected: ["resolves with false"], call: () => rpcEnd(name, rpcReply({ result: false })) },
      { dims: { reply: "positive ack" }, detail: "the result null", expected: ["resolves with null"], call: () => rpcEnd(name, rpcReply({ result: null })) },
      { dims: { reply: "failure code >= 0x80" }, detail: "an error", expected: ["rejects 99"], call: () => rpcEnd(name, rpcReply({ error: { code: 99, message: "m" } })) },
    ]),
  ),
  sweepTarget("graphql-ws", "wire-results", [
    { detail: "control: a result and the end", control: true, expected: ['next {"data":{"a":1}}', "complete"], call: () => graphqlEvents([{ type: "next", payload: { data: { a: 1 } } }, { type: "complete" }]) },
    { dims: { call: "subscribe", reply: "failure code >= 0x80" }, detail: "an error", expected: ['error [{"message":"m"}]'], call: () => graphqlEvents([{ type: "error", payload: [{ message: "m" }] }]) },
    { dims: { call: "subscribe", reply: "one failure code among grants" }, detail: "a result with an error, and the end", expected: ['next {"data":null,"errors":[{"message":"m"}]}', "complete"], call: () => graphqlEvents([{ type: "next", payload: { data: null, errors: [{ message: "m" }] } }, { type: "complete" }]) },
  ]),
  sweepTarget("pusher-js", "wire-results", [
    { detail: "control: the endpoint gives a signature", control: true, expected: ["subscription succeeded"], call: () => pusherSubscription(200, '{"auth":"rig-key:a"}') },
    { dims: { call: "subscribe", reply: "failure code >= 0x80" }, detail: "the endpoint refuses the subscription", expected: ["subscription error 403"], call: () => pusherSubscription(403, "Forbidden") },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C033

/** The bodies of a failure, by their name in the catalog. */
const FAILURE_BODIES: readonly (readonly [string, unknown])[] = [["null", null], ["false", false], ["0", 0], ['""', ""]];

/** The targets of C033: a failure status with an empty or a non-object body stays a failure. */
export const emptyFailureTargets: readonly ValueTarget[] = [
  ...grpcUnaries.filter((one) => one.package === "@grpc/grpc-js").map((one) =>
    sweepTarget(one.package, "empty-failures", [
      { detail: "control: a message and the status 0", control: true, expected: ["resolves with a"], call: () => grpcEnd(one, { body: MESSAGE }) },
      { dims: { body: "empty", status: "500" }, detail: "an HTTP 500 with no body", expected: [`rejects ${codeName(2)}`], call: () => grpcEnd(one, { headers: { ":status": "500", "content-type": "text/plain" }, trailers: null }) },
      { dims: { body: "0", status: "grpc-status 13 with details code 0" }, detail: "the status 13 with details of the code 0", expected: [`rejects ${codeName(13)}`], call: () => grpcEnd(one, { headers: { "grpc-status": "13", "grpc-status-details-bin": "CAA" }, trailers: { "grpc-status": "13", "grpc-status-details-bin": "CAA" } }) },
      { dims: { body: "empty", status: "200 with empty body" }, detail: "the status 0 with no message", expected: [`rejects ${codeName(12)}`], call: () => grpcEnd(one, {}) },
    ]),
  ),
  ...PHOENIX.map(([name, Socket]) =>
    sweepTarget(name, "empty-failures", [
      { detail: "control: the join gets the reply ok", control: true, expected: ["ok", "state joined"], call: () => phoenixResults(Socket, "join", { status: "ok", response: {} }) },
      ...FAILURE_BODIES.map(([body, response]): SweepCase => ({ dims: { body, status: "500" }, detail: `the reply error with the response ${body}`, expected: [`error ${jsonText(response)}`, "state errored"], call: () => phoenixResults(Socket, "join", { status: "error", response }) })),
    ]),
  ),
  sweepTarget("@supabase/realtime-js", "empty-failures", [
    { detail: "control: the join gets the reply ok", control: true, expected: ["statuses SUBSCRIBED"], call: () => realtimeJoin({ status: "ok", response: {} }) },
    ...FAILURE_BODIES.map(([body, response]): SweepCase => ({ dims: { body, status: "500" }, detail: `the reply error with the response ${body}`, expected: ["statuses CHANNEL_ERROR"], call: () => realtimeJoin({ status: "error", response }) })),
  ]),
  sweepTarget("apache-arrow", "empty-failures", [
    { detail: "control: a table in a 200 reply", control: true, expected: ["resolves with 1 rows"], call: () => arrowEnd({ status: 200, headers: {}, body: ARROW }) },
    { dims: { body: "empty", status: "404 empty (HEAD)" }, detail: "a 404 with no body", expected: ["rejects"], call: () => arrowEnd({ status: 404, headers: {}, body: "" }) },
    { dims: { body: "null", status: "500" }, detail: "a 500 with the body null", expected: ["rejects"], call: () => arrowEnd({ status: 500, headers: {}, body: "null" }) },
  ]),
  sweepTarget("@aws-amplify/api-graphql", "empty-failures", [
    { detail: "control: a result", control: true, expected: ['resolves with {"a":1}'], call: () => amplifyEnd(200, '{"data":{"a":1}}') },
    { dims: { body: "empty", status: "500" }, detail: "a 500 with no body", expected: ["rejects"], call: async () => [(await amplifyEnd(500, ""))[0]?.split(" ")[0] ?? ""] },
    ...FAILURE_BODIES.map(([body, value]): SweepCase => ({ dims: { body, status: "500" }, detail: `a 500 with the body ${body}`, expected: ["rejects"], call: async () => [(await amplifyEnd(500, JSON.stringify(value)))[0]?.split(" ")[0] ?? ""] })),
  ]),
  sweepTarget("mqtt", "empty-failures", [
    { detail: "control: the return code 0", control: true, expected: ["connect"], call: () => mqttRefusal(0, 4) },
    { dims: { body: "empty", status: "500" }, detail: "the return code 5", expected: ["error 5"], call: () => mqttRefusal(5, 4) },
    { dims: { body: "empty", status: "500" }, detail: "the reason code 128 of MQTT 5", expected: ["error 128"], call: () => mqttRefusal(128, 5) },
  ]),
  sweepTarget("pusher-js", "empty-failures", [
    { detail: "control: the endpoint gives a signature", control: true, expected: ["subscription succeeded"], call: () => pusherSubscription(200, '{"auth":"rig-key:a"}') },
    { dims: { body: "empty", status: "500" }, detail: "a 500 with no body", expected: ["subscription error 500"], call: () => pusherSubscription(500, "") },
    { dims: { body: "empty", status: "200 with empty body" }, detail: "a 200 with no body", expected: ["subscription error 200"], call: () => pusherSubscription(200, "") },
    ...FAILURE_BODIES.map(([body, value]): SweepCase => ({ dims: { body, status: "500" }, detail: `a 500 with the body ${body}`, expected: ["subscription error 500"], call: () => pusherSubscription(500, JSON.stringify(value)) })),
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C034

/** The code of Connect for each HTTP status with a body that is not JSON, by the table of the Connect protocol. */
const CONNECT_STATUS: Readonly<Record<string, number>> = { 400: 13, 401: 16, 403: 7, 404: 12, 409: 2, 429: 14, 502: 14, 503: 14, 504: 14 };

/** The end of a call of the Connect transport of `@connectrpc/connect-node`. */
const connectEnd = (status: number, body: string, type: string): Promise<readonly string[]> =>
  onReply({ status, headers: { "content-type": type }, body }, (base) => endOf(() => callerOf("@connectrpc/connect-node").call({ base }), (error) => codeName(fieldsOf(error).code)));

/** The end of a call of `@supabase/postgrest-js`. */
const postgrestEnd = (status: number, body: string): Promise<readonly string[]> =>
  onReply({ status, headers: { "content-type": "application/json" }, body }, (base) => endOf(() => callerOf("@supabase/postgrest-js").call({ base }), (error) => `${String(fieldsOf(error).code)} ${String(fieldsOf(error).message)}`));

/** The close codes of `graphql-transport-ws`, with the action that the documentation of the client gives. */
const GRAPHQL_CLOSES: readonly (readonly [number, string])[] = [[1001, "again"], [1006, "again"], [1012, "again"], [4400, "end"], [4401, "end"], [4403, "again"], [4406, "end"], [4409, "end"], [4429, "end"], [4500, "end"]];

/** The targets of C034: the code of the error is the code of the status. */
export const wireStatusTargets: readonly ValueTarget[] = [
  sweepTarget("@aws-sdk/client-s3", "wire-status", [
    { dims: { body: "spec JSON", status: "HTTP 404" }, detail: "control: a 404 with the code NoSuchKey", control: true, expected: ["rejects NoSuchKey 404"], call: () => s3End("get", s3Error(404, "NoSuchKey")) },
    { dims: { body: "spec JSON", status: "HTTP 403" }, detail: "a 403 with the code AccessDenied", expected: ["rejects AccessDenied 403"], call: () => s3End("get", s3Error(403, "AccessDenied")) },
    { dims: { body: "spec JSON", status: "HTTP 503" }, detail: "a 503 with the code SlowDown", expected: ["rejects SlowDown 503"], call: () => s3End("get", s3Error(503, "SlowDown")) },
    { dims: { body: "spec JSON", status: "unknown code 99" }, detail: "a 400 with a code that S3 does not have", expected: ["rejects RigCode 400"], call: () => s3End("get", s3Error(400, "RigCode")) },
    { dims: { body: "empty", status: "HTTP 404" }, detail: "a 404 with no body, for HEAD", expected: ["rejects NotFound 404"], call: () => s3End("head", { status: 404, headers: {}, body: "" }) },
    { dims: { body: "HTML page", status: "HTTP 503" }, detail: "a 503 with an HTML page", expected: ["rejects Unknown 503"], call: () => s3End("get", { status: 503, headers: { "content-type": "text/html" }, body: "<html>busy</html>" }) },
  ]),
  sweepTarget("@connectrpc/connect-node", "wire-status", [
    { detail: "control: a JSON error with a code", control: true, expected: [`rejects ${codeName(5)}`], call: () => connectEnd(404, '{"code":"not_found"}', "application/json") },
    ...Object.entries(CONNECT_STATUS).map(([status, code]): SweepCase => ({ dims: { body: "HTML page", status: `HTTP ${status}` }, detail: `the status ${status} with an HTML page`, expected: [`rejects ${codeName(code)}`], call: () => connectEnd(Number(status), "<html></html>", "text/html") })),
    ...grpcUnaries.filter((one) => one.package === "@connectrpc/connect-node").flatMap((one) => [
      ...GRPC_CODES.map(([status, name]): SweepCase => ({ dims: { body: "trailers-only headers" }, detail: `the gRPC status ${status}`, expected: [`rejects ${name}`], call: () => grpcEnd(one, { headers: { "grpc-status": status }, trailers: { "grpc-status": status } }) })),
    ]),
  ]),
  sweepTarget("@microsoft/signalr", "wire-status", [
    { detail: "control: a 404", control: true, expected: ["rejects 404"], call: () => signalrNegotiation(404, "") },
    ...[400, 401, 403, 429, 503].map((status): SweepCase => ({ dims: { body: "HTML page", status: `HTTP ${String(status)}` }, detail: `the negotiation gets ${String(status)}`, expected: [`rejects ${String(status)}`], call: () => signalrNegotiation(status, "<html></html>") })),
  ]),
  sweepTarget("@opentelemetry/exporter-trace-otlp-proto", "wire-status", [
    { detail: "control: a 200", control: true, expected: ["resolves", "requests 1"], call: () => otlpEnd(200) },
    // The specification of OTLP gives the four statuses that the client tries again.
    ...[429, 502, 503, 504].map((status): SweepCase => ({ dims: { body: "empty", status: `HTTP ${String(status)}` }, detail: `the status ${String(status)} and then a success`, expected: ["resolves", "requests 2"], call: () => otlpEnd(status) })),
    ...[400, 401, 403, 404].map((status): SweepCase => ({ dims: { body: "empty", status: `HTTP ${String(status)}` }, detail: `the status ${String(status)}`, expected: [`rejects ${String(status)}`, "requests 1"], call: () => otlpEnd(status) })),
  ]),
  ...PHOENIX.map(([name, Socket]) =>
    sweepTarget(name, "wire-status", [
      { detail: "control: the channel stays", control: true, expected: ["state joined", "no new join"], call: () => phoenixAfter(Socket, undefined) },
      { dims: { body: "spec JSON" }, detail: "the event phx_error: the client joins again", expected: ["state joining", "joins again"], call: () => phoenixAfter(Socket, "phx_error") },
      { dims: { body: "spec JSON" }, detail: "the event phx_close: the channel ends", expected: ["state closed", "no new join"], call: () => phoenixAfter(Socket, "phx_close") },
    ]),
  ),
  sweepTarget("@supabase/realtime-js", "wire-status", [
    { detail: "control: the join gets the reply ok", control: true, expected: ["statuses SUBSCRIBED"], call: () => realtimeJoin({ status: "ok", response: {} }) },
    { dims: { body: "spec JSON" }, detail: "the event phx_error", expected: ["statuses SUBSCRIBED,CHANNEL_ERROR"], call: () => realtimeJoin({ status: "ok", response: {} }, "phx_error") },
    { dims: { body: "spec JSON" }, detail: "the event phx_close", expected: ["statuses SUBSCRIBED,CLOSED"], call: () => realtimeJoin({ status: "ok", response: {} }, "phx_close") },
  ]),
  sweepTarget("@supabase/postgrest-js", "wire-status", [
    { detail: "control: a 400 with a code of PostgREST", control: true, expected: ["rejects PGRST100 m"], call: () => postgrestEnd(400, '{"code":"PGRST100","message":"m"}') },
    { dims: { body: "spec JSON", status: "HTTP 409" }, detail: "a 409 with a code of PostgreSQL", expected: ["rejects 23505 m"], call: () => postgrestEnd(409, '{"code":"23505","message":"m"}') },
    { dims: { body: "HTML page", status: "HTTP 503" }, detail: "a 503 with an HTML page", expected: ["rejects undefined <html>busy</html>"], call: () => postgrestEnd(503, "<html>busy</html>") },
  ]),
  sweepTarget("@aws-amplify/api-graphql", "wire-status", [
    { detail: "control: a result", control: true, expected: ['resolves with {"a":1}'], call: () => amplifyEnd(200, '{"data":{"a":1}}') },
    ...[401, 403, 429, 503].map((status): SweepCase => ({ dims: { body: "empty", status: `HTTP ${String(status)}` }, detail: `the status ${String(status)} with no body`, expected: [`rejects ${String(status)}`], call: () => amplifyEnd(status, "") })),
  ]),
  ...(["ethers", "viem"] as const).map((name) =>
    sweepTarget(name, "wire-status", [
      { detail: "control: the code -32601", control: true, expected: ["rejects -32601"], call: () => rpcEnd(name, rpcReply({ error: { code: -32601, message: "m" } })) },
      ...[-32700, -32600, -32602, -32603, -32000, 4001].map((code): SweepCase => ({ dims: { body: "spec JSON" }, detail: `the code ${String(code)}`, expected: [`rejects ${String(code)}`], call: () => rpcEnd(name, rpcReply({ error: { code, message: "m" } })) })),
      { dims: { body: "spec JSON", status: "unknown code 99" }, detail: "the code 99", expected: ["rejects 99"], call: () => rpcEnd(name, rpcReply({ error: { code: 99, message: "m" } })) },
      ...[400, 401, 403, 404, 503].map((status): SweepCase => ({ dims: { body: "HTML page", status: `HTTP ${String(status)}` }, detail: `the status ${String(status)} with an HTML page`, expected: [`rejects ${String(status)}`], call: () => rpcEnd(name, { status, headers: { "content-type": "text/html" }, body: "<html></html>" }) })),
    ]),
  ),
  sweepTarget("graphql-ws", "wire-status", [
    { detail: "control: the close code 1006", control: true, expected: ["connects again"], call: () => graphqlClose(1006) },
    ...GRAPHQL_CLOSES.map(([code, action]): SweepCase => ({ dims: { status: code < 4000 ? "code below 4000" : "invalid handshake" }, detail: `the close code ${String(code)}`, expected: [action === "again" ? "connects again" : `ends with ${String(code)}`], call: () => graphqlClose(code) })),
  ]),
  sweepTarget("mqtt", "wire-status", [
    { detail: "control: the return code 0", control: true, expected: ["connect"], call: () => mqttRefusal(0, 4) },
    ...[1, 2, 3, 4, 5].map((code): SweepCase => ({ dims: { body: "empty", status: "invalid handshake" }, detail: `the return code ${String(code)}`, expected: [`error ${String(code)}`], call: () => mqttRefusal(code, 4) })),
    ...[128, 132, 134, 135, 137].map((code): SweepCase => ({ dims: { body: "empty", status: "invalid handshake" }, detail: `the reason code ${String(code)} of MQTT 5`, expected: [`error ${String(code)}`], call: () => mqttRefusal(code, 5) })),
  ]),
  sweepTarget("socket.io-client", "wire-status", [
    { detail: "control: the packet of a refused namespace", control: true, expected: ['connect_error m {"a":1}', "not active", "connections 1"], call: () => socketIoEvents('44{"message":"m","data":{"a":1}}') },
    { dims: { body: "spec JSON", status: "invalid handshake" }, detail: "a refusal with no data", expected: ["connect_error m undefined", "not active", "connections 1"], call: () => socketIoEvents('44{"message":"m"}') },
    { dims: { body: "empty" }, detail: "the packet DISCONNECT of the server", expected: ["connect,disconnect io server disconnect", "not active", "connections 1"], call: () => socketIoEvents("41") },
  ]),
];
