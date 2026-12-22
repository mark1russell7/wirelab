/**
 * The targets of C031: a client or a server matches a reply to the wrong request. Each case gives a set of requests and
 * a peer that answers them. In a bad case, one reply is missing or has the id null. Or an id is reused, or a message
 * comes in the frame of the handshake. A correct side gives each other request its own reply, and counts each message.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { buildSchema } from "graphql";
import { useServer } from "graphql-ws/use/ws";
import { connect, type MqttClient } from "mqtt";
import { createPublicClient, http } from "viem";
import { createPublicClient as fixedCreatePublicClient, http as fixedHttp } from "viem-2.58.1";
import { WebSocket, WebSocketServer } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { GRAPHQL_WS } from "./graphql-ws.ts";
import { NegotiateClient } from "./memory-hub.ts";
import { memorySockets } from "./memory-socket.ts";
import { MQTT, withScriptedPeer } from "./mqtt.ts";
import { SIGNALR } from "./signalr.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { tick, until } from "./until.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that a case waits for a late reply after the last reply that it waits for. */
const SETTLE_MS = 300;

/** The limit in milliseconds of the wait for one reply of a peer. */
const REPLY_MS = 3_000;

/** The fault of a case: a value of the dimension `fault` of C031. */
type Fault = "reply with id null" | "reply missing" | "id reused after completion" | "message in the handshake frame";

/** The count of requests in one batch: a value of the dimension `batch` of C031. */
type Batch = "3" | "10";

/** The fields of one case of C031. A bad case has the fault, and its control has the same requests with no fault. */
interface MatchCase {
  readonly fault: Fault;
  readonly batch?: Batch;
  readonly what: string;
  readonly bad: boolean;
  readonly expected: readonly string[];
  readonly run: () => Promise<readonly string[]>;
}

/** This function makes one case of C031. Its detail starts with the fault and the batch, the cell of the case. */
function matchCase(one: MatchCase): ValueCase {
  const cell = one.batch === undefined ? one.fault : `${one.fault} | ${one.batch}`;
  return {
    dims: one.batch === undefined ? { fault: one.fault } : { fault: one.fault, batch: one.batch },
    detail: `${cell} | ${one.what}`,
    ...(one.bad ? {} : { control: true }),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** The topic of the PUBLISH whose PUBACK the MQTT peer holds. */
const HELD_TOPIC = "c031/hold";

/** The topic of the new PUBLISH of the MQTT cases. */
const NEW_TOPIC = "c031/new";

/** The count of the Packet Identifiers of MQTT. An identifier is a number from 1 to 65535. */
export const PACKET_IDS = 65_535;

/** This function gives the line of a PUBLISH at QoS 1 that the peer gets. The set `inUse` has each id with no PUBACK. */
export function publishIdLine(topic: string, messageId: number, inUse: ReadonlySet<number>): string {
  // [MQTT-2.2.1-3] Each new PUBLISH at QoS 1 or 2 MUST have a Packet Identifier that is not in use.
  return inUse.has(messageId) ? `publish ${topic} breaks MQTT-2.2.1-3` : `publish ${topic}`;
}

/** This function gives the callback of an mqtt call as a promise of its error. */
const settled = (start: (callback: (error?: Error | null) => void) => void): Promise<Error | undefined> =>
  new Promise((resolve) => start((error) => resolve(error ?? undefined)));

/** This function waits for the CONNACK of `client`. */
const opened = (client: MqttClient): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });

/**
 * This function starts an MQTT 5.0 peer and a client of `mqtt`. The client publishes at QoS 1 on `HELD_TOPIC`, and the
 * peer holds its PUBACK. Then the rig takes `taken` ids from the id provider of the client. This makes the state of
 * that count of completed QoS 1 exchanges. Last, the client publishes at QoS 1 on `NEW_TOPIC`. The function gives the
 * line of each PUBLISH.
 */
export async function packetIdLines(taken: number): Promise<string[]> {
  const lines: string[] = [];
  const inUse = new Set<number>();
  return withScriptedPeer(
    (connection, packet) => {
      if (packet.cmd === "connect") connection.send({ cmd: "connack", sessionPresent: false, reasonCode: 0 });
      if (packet.cmd !== "publish") return;
      const messageId = packet.messageId ?? 0;
      lines.push(publishIdLine(packet.topic, messageId, inUse));
      if (packet.topic === HELD_TOPIC) inUse.add(messageId);
      else connection.send({ cmd: "puback", messageId, reasonCode: 0 });
    },
    async (url) => {
      const client = connect(url, { protocolVersion: 5, reconnectPeriod: 0 });
      try {
        await opened(client);
        client.publish(HELD_TOPIC, "held", { qos: 1 }, () => undefined);
        await until("the held PUBLISH", () => lines.length === 1, REPLY_MS);
        for (let index = 0; index < taken; index += 1) client.messageIdProvider.allocate();
        const error = await settled((callback) => client.publish(NEW_TOPIC, "new", { qos: 1 }, callback));
        if (error !== undefined) throw error;
        return [...lines];
      } finally {
        client.end(true);
      }
    },
  );
}

/** The lines of a correct client of the MQTT cases: the held PUBLISH, and a new PUBLISH with a free id. */
const packetIdOk: readonly string[] = [`publish ${HELD_TOPIC}`, `publish ${NEW_TOPIC}`];

/**
 * The target `mqtt/packet-identifiers`. The default id provider of `mqtt` counts up and wraps after 65535 ids. The
 * client of 5.16.1 did not skip an id that is in use. Thus a new PUBLISH got the id of a held PUBLISH after 65534 ids
 * (F0087). The release 5.17.0 skips it.
 */
export const mqttPacketIdTarget: ValueTarget = {
  id: "mqtt/packet-identifiers",
  ...MQTT,
  cases: [
    matchCase({
      fault: "reply missing",
      what: `one PUBACK held, then ${String(PACKET_IDS - 2)} ids taken and a new QoS 1 PUBLISH`,
      bad: false,
      expected: packetIdOk,
      run: () => packetIdLines(PACKET_IDS - 2),
    }),
    matchCase({
      fault: "reply missing",
      what: `one PUBACK held, then ${String(PACKET_IDS - 1)} ids taken and a new QoS 1 PUBLISH`,
      bad: true,
      // A correct client skips the id of the held PUBLISH.
      expected: packetIdOk,
      run: () => packetIdLines(PACKET_IDS - 1),
    }),
  ],
};

/** The releases of `viem` that the batch cases examine. The release 2.58.1 has the fix of `viem` #5594. */
type ViemRelease = "base" | "fixed";

/** An address of the batch cases: the address with the number `n`. */
export const addressOf = (n: number): `0x${string}` => `0x${n.toString(16).padStart(40, "0")}`;

/** One request of a JSON-RPC batch, with the fields that the peer reads. */
export interface RpcRequest {
  readonly id: number;
  readonly params?: readonly unknown[];
}

/** One reply of a JSON-RPC batch. */
export type RpcReply = { readonly jsonrpc: "2.0"; readonly id: number | null } & ({ readonly result: string } | { readonly error: { readonly code: number; readonly message: string } });

/** This function gives the reply of the peer to a request of `eth_getBalance`: the balance is the number of the address. */
export function balanceReply(request: RpcRequest): RpcReply {
  return { jsonrpc: "2.0", id: request.id, result: `0x${BigInt(String(request.params?.[0] ?? "0x0")).toString(16)}` };
}

/** The reply of a server that cannot read the id of a request. JSON-RPC 2.0 gives this reply the id null. */
export const NULL_REPLY: RpcReply = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };

/** This function gives the reader of the balance of an address, through a client of `release` with HTTP batches. */
function balanceReader(release: ViemRelease, url: string): (address: `0x${string}`) => Promise<bigint> {
  const options = { batch: true, retryCount: 0 } as const;
  if (release === "base") {
    const client = createPublicClient({ transport: http(url, options) });
    return (address) => client.getBalance({ address });
  }
  const client = fixedCreatePublicClient({ transport: fixedHttp(url, options) });
  return (address) => client.getBalance({ address });
}

/**
 * This function starts a JSON-RPC peer on HTTP and a client of `viem` with HTTP batches. The client reads the balances
 * of `count` addresses at once, so they go in one batch. The function `replies` gives the replies of the peer to the
 * requests of the batch. The function gives the balance or the error of each address.
 */
export async function batchLines(release: ViemRelease, count: number, replies: (requests: readonly RpcRequest[]) => readonly RpcReply[]): Promise<string[]> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RpcRequest | RpcRequest[];
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(Array.isArray(body) ? replies(body) : replies([body])[0]));
    });
  });
  const listen = peerListen();
  await new Promise<void>((resolve) => server.listen(listen.port, listen.host, () => resolve()));
  try {
    const balanceOf = balanceReader(release, `http://${peerAddressOf(server).authority}/`);
    const results = await Promise.allSettled(Array.from({ length: count }, (_, index) => balanceOf(addressOf(index + 1))));
    return results.map((result, index) => `address ${String(index + 1)}: ${result.status === "fulfilled" ? String(result.value) : "error"}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function gives the lines of a correct client for `count` addresses. The address `failed` gets an error. */
export const balanceLines = (count: number, failed?: number): string[] =>
  Array.from({ length: count }, (_, index) => `address ${String(index + 1)}: ${index + 1 === failed ? "error" : String(index + 1)}`);

/** This function gives the replies of the peer in the reverse order. Each reply has the id of its request. */
const reversed = (requests: readonly RpcRequest[]): RpcReply[] => [...requests].reverse().map(balanceReply);

/** This function gives the replies of the peer, with the id null for the request of the address `address`. */
const nullFor =
  (address: number) =>
  (requests: readonly RpcRequest[]): RpcReply[] =>
    requests.map((one, index) => (index + 1 === address ? NULL_REPLY : balanceReply(one)));

/** This function makes the batch target of `release` of `viem`. */
function batchTarget(release: ViemRelease, version: string): ValueTarget {
  return {
    id: `viem@${version}/http-batch`,
    package: "viem",
    version,
    cases: [
      matchCase({
        fault: "reply with id null",
        batch: "3",
        what: "3 balances, each reply with its id, in the reverse order",
        bad: false,
        expected: balanceLines(3),
        run: () => batchLines(release, 3, reversed),
      }),
      matchCase({
        fault: "reply with id null",
        batch: "3",
        what: "3 balances, the reply of address 3 with the id null",
        bad: true,
        expected: balanceLines(3, 3),
        run: () => batchLines(release, 3, nullFor(3)),
      }),
      matchCase({
        fault: "reply with id null",
        batch: "10",
        what: "10 balances, the reply of address 5 with the id null",
        bad: true,
        expected: balanceLines(10, 5),
        run: () => batchLines(release, 10, nullFor(5)),
      }),
    ],
  };
}

/**
 * The target `viem@2.58.0/http-batch`. The HTTP transport of `viem` 2.58.0 sorts the replies of a batch by id and
 * gives them to the requests by position. A reply with the id null goes first, so it moves the other replies (F0150).
 */
export const viemBatchTarget: ValueTarget = batchTarget("base", "2.58.0");

/** The target `viem@2.58.1/http-batch`. The release 2.58.1 gives each reply to the request with its id. */
export const viemFixedBatchTarget: ValueTarget = batchTarget("fixed", "2.58.1");

/** The subprotocol of graphql-transport-ws. */
const SUBPROTOCOL = "graphql-transport-ws";

/** The schema of the GraphQL server: a query that ends after `ms` milliseconds. */
const schema = buildSchema("type Query { slow(ms: Int!): Int }");

/** The root values of the schema. */
const roots = { query: { slow: async ({ ms }: { ms: number }): Promise<number> => (await tick(ms), ms) } };

/** The time in milliseconds of the operation A, the first operation with the id `1`. */
export const FIRST_MS = 200;

/** The time in milliseconds of the operation B, the second operation with the id `1`. */
export const SECOND_MS = 600;

/** One message of graphql-transport-ws, with the fields that the target reads. */
export interface OperationMessage {
  readonly id?: string;
  readonly type: string;
  readonly payload?: { readonly data?: unknown };
}

/** This function gives the line of a message of the server for an operation: the type, and the data of a `next`. */
export const operationLine = (message: OperationMessage): string =>
  message.type === "next" ? `next ${JSON.stringify(message.payload?.data ?? null)}` : message.type;

/**
 * This function starts a server of `graphql-ws` and a raw client of graphql-transport-ws. The client starts the
 * operation A with the id `1`. When `cancel` is true, the client completes A at once, while A runs. Otherwise it waits
 * for the `complete` of the server. Then the client starts the operation B with the same id.
 *
 * PROTOCOL.md lets a client reuse an id after it completes the operation. The function gives each message of the
 * server for the id after B.
 */
export async function reusedIdLines(cancel: boolean): Promise<string[]> {
  const wss = new WebSocketServer(peerListen());
  const server = useServer({ schema, roots }, wss);
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  const socket = new WebSocket(`ws://${peerAddressOf(wss).authority}`, SUBPROTOCOL);
  const received: OperationMessage[] = [];
  socket.on("message", (data: Buffer) => received.push(JSON.parse(data.toString("utf8")) as OperationMessage));
  const send = (message: object): void => socket.send(JSON.stringify(message));
  const ofOne = (from: number): OperationMessage[] => received.slice(from).filter((one) => one.id === "1");
  try {
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    send({ type: "connection_init" });
    await until("the connection_ack", () => received.some((one) => one.type === "connection_ack"), REPLY_MS);
    send({ type: "subscribe", id: "1", payload: { query: `{ slow(ms: ${String(FIRST_MS)}) }` } });
    if (cancel) send({ type: "complete", id: "1" });
    else await until("the complete of the operation A", () => ofOne(0).some((one) => one.type === "complete"), REPLY_MS);
    const mark = received.length;
    send({ type: "subscribe", id: "1", payload: { query: `{ slow(ms: ${String(SECOND_MS)}) }` } });
    await until("a complete for the id 1", () => ofOne(mark).some((one) => one.type === "complete"), REPLY_MS);
    // The operation B ends at most SECOND_MS after its start. So a late message of B comes in this wait.
    await tick(SECOND_MS);
    return ofOne(mark).map(operationLine);
  } finally {
    socket.terminate();
    await server.dispose();
    await new Promise((resolve) => wss.close(resolve));
  }
}

/** The lines of a correct server of the GraphQL cases: the result of B, and its `complete`. */
const reusedIdOk: readonly string[] = [`next {"slow":${String(SECOND_MS)}}`, "complete"];

/**
 * The target `graphql-ws/reused-id`. Each operation of the server of `graphql-ws` 6.4.3 deletes the reservation of its
 * id when it ends. An operation that the client completed sends its result for a new operation with the same id. The
 * result of the new operation does not come (F0204).
 */
export const graphqlWsReusedIdTarget: ValueTarget = {
  id: "graphql-ws/reused-id",
  ...GRAPHQL_WS,
  cases: [
    matchCase({
      fault: "id reused after completion",
      what: "the id 1 reused after the complete of the server",
      bad: false,
      expected: reusedIdOk,
      run: () => reusedIdLines(false),
    }),
    matchCase({
      fault: "id reused after completion",
      what: "the id 1 reused after the complete of the client, while the first operation runs",
      bad: true,
      expected: reusedIdOk,
      run: () => reusedIdLines(true),
    }),
  ],
};

/** The record separator of the JSON hub protocol. */
const RS = "\x1e";

/** The message types of the hub protocol that the peer reads: a ping, an Ack and a Sequence message. */
const HUB_PING = 6;
const HUB_ACK = 8;
const HUB_SEQUENCE = 9;

/** One message of the client of the hub protocol, with the fields that the peer reads. */
interface HubFrame {
  readonly protocol?: string;
  readonly type?: number;
  readonly sequenceId?: number;
}

/** This function gives an invocation of the target `msg` with the argument `value`, as one message of the JSON hub protocol. */
const invocation = (value: string): string => `${JSON.stringify({ type: 1, target: "msg", arguments: [value] })}${RS}`;

/**
 * This function starts a hub connection with stateful reconnect on sockets in memory. The peer keeps the Ack and
 * Sequence rules of HubProtocol.md. When `inHandshake` is true, the peer sends the message `first` in the frame of the
 * handshake response. Otherwise it sends `first` after the first ping of the client.
 *
 * Then the peer sends `second` and drops the socket. On the stateful reconnect, the peer sends a Sequence message. Then
 * it sends each message with no Ack again. The function gives each message that the app got.
 */
export async function handshakeFrameLines(inHandshake: boolean): Promise<string[]> {
  // The messages of the peer, in the order of their sequence ids. The sequence id of a message is its index plus 1.
  const messages: string[] = [];
  let acked = 0;
  let resent = false;
  const push = (value: string): string => {
    const message = invocation(value);
    messages.push(message);
    return message;
  };
  const { Socket, sockets } = memorySockets((socket, data) => {
    for (const text of data.split(RS).filter((one) => one !== "")) {
      const frame = JSON.parse(text) as HubFrame;
      if (frame.protocol !== undefined) socket.deliver(`{}${RS}${inHandshake ? push("first") : ""}`);
      // The client sends its first ping after it makes its message buffer.
      else if (frame.type === HUB_PING && !inHandshake && messages.length === 0) socket.deliver(push("first"));
      else if (frame.type === HUB_ACK) acked = Math.max(acked, frame.sequenceId ?? 0);
      else if (frame.type === HUB_SEQUENCE) {
        resent = true;
        socket.deliver(`${JSON.stringify({ type: HUB_SEQUENCE, sequenceId: acked + 1 })}${RS}${messages.slice(acked).join("")}`);
      }
    }
  });
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, WebSocket: Socket, httpClient: new NegotiateClient() };
  const connection = new HubConnectionBuilder()
    .withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions)
    .withStatefulReconnect()
    .configureLogging(LogLevel.None)
    .build();
  const got: string[] = [];
  connection.on("msg", (value: string) => got.push(value));
  try {
    await connection.start();
    await until("the message first", () => got.length === 1);
    const first = sockets[0];
    if (first === undefined) throw new Error("The hub connection opened no socket.");
    first.deliver(push("second"));
    await until("the message second", () => got.length === 2);
    first.drop();
    await until("the Sequence message of the client", () => resent, REPLY_MS);
    await tick(SETTLE_MS);
    return got.map((value) => `app got ${value}`);
  } finally {
    await connection.stop();
  }
}

/** The lines of a correct client of the hub cases: each message one time, after the stateful reconnect. */
const handshakeFrameOk: readonly string[] = ["app got first", "app got second"];

/**
 * The target `@microsoft/signalr/handshake-frame`. With stateful reconnect, `@microsoft/signalr` 11.0.0 makes its
 * message buffer after the handshake. It does not count a message in the frame of the handshake response. So after a
 * stateful reconnect, the app gets a message that the peer sends again 2 times (F0103).
 */
export const hubHandshakeFrameTarget: ValueTarget = {
  id: "@microsoft/signalr/handshake-frame",
  ...SIGNALR,
  cases: [
    matchCase({
      fault: "message in the handshake frame",
      what: "the first message after the first ping, then a stateful reconnect",
      bad: false,
      expected: handshakeFrameOk,
      run: () => handshakeFrameLines(false),
    }),
    matchCase({
      fault: "message in the handshake frame",
      what: "the first message in the frame of the handshake response, then a stateful reconnect",
      bad: true,
      expected: handshakeFrameOk,
      run: () => handshakeFrameLines(true),
    }),
  ],
};

/** The ids of the targets of a release with the fix. Each case of these targets passes, also a bad case. */
export const FIXED_RELEASE_TARGETS: readonly string[] = [viemFixedBatchTarget.id];

/** Each target of C031, in the order of the report. */
export const replyMatchingTargets: readonly ValueTarget[] = [mqttPacketIdTarget, viemBatchTarget, viemFixedBatchTarget, graphqlWsReusedIdTarget, hubHandshakeFrameTarget];
