/**
 * The sweeps on the frames of a peer and of a client: a message that ends early (C017), a region outside its container
 * (C020), a message without its earlier state (C023), a reserved field (C029), and an announced limit (C030).
 */
import { HttpTransportType, HubConnectionBuilder, JsonHubProtocol, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { Packr, Unpackr } from "msgpackr";
import * as phoenix from "phoenix";
import { decodeAbiParameters, encodeAbiParameters, type Hex } from "viem";
import { WebSocket as WsSocket } from "ws";
import { concatBytes } from "../cuts.ts";
import { grpcUnaries, startGrpcPeer, type GrpcUnary } from "./adapter-length-prefixed.ts";
import { amplifyCall } from "./adapter-http.ts";
import { jsonWsAdapters, supabasePhoenix } from "./adapter-json-ws.ts";
import { startEchoPeer, type EchoPeer, type EchoProtocol } from "./adapter.ts";
import { decodeText } from "./codec-sweeps.ts";
import { envelope, grpcWebTrailer, stringValue } from "./connect-web.ts";
import { echoText } from "./echo-sweeps.ts";
import { httpCallers, jsonReply, startRecorder, type CallInput, type HttpCaller, type PeerReply } from "./http-callers.ts";
import { rejection } from "./http-sweeps.ts";
import { LATE_MS } from "./life-sweeps.ts";
import { Pusher } from "./memory-pusher.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens a session or gets a message. */
const OPEN_MS = 4_000;

/** This function gives the HTTP caller `name`. */
function callerOf(name: string): HttpCaller {
  const caller = httpCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${name}".`);
  return caller;
}

// ---------------------------------------------------------------------------------------------------------------------
// C017: a message that ends early.

/** The name of a cut at `at` bytes of a frame with a prefix of `prefix` bytes, in the catalog. */
function cutName(at: number, prefix: number): string {
  if (at === 1) return "1 byte into the prefix";
  if (at === prefix - 1) return "prefix width - 1";
  if (at === prefix) return "after the full prefix with 0 payload bytes";
  return at < prefix ? "at a field boundary of the prefix" : "inside the payload";
}

/** The envelope with the value a: a prefix of 5 bytes and a payload of 3 bytes. */
const MESSAGE = envelope(0, stringValue("a")).bytes;

/** The end of a call: `rejects`, or its value. */
const endText = (call: () => Promise<string>): Promise<readonly string[]> => call().then((value) => [`resolves with ${value}`], () => ["rejects"]);

/** This function makes a gRPC call whose reply has `body` and the status OK. */
async function grpcBody(one: GrpcUnary, body: Uint8Array): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => ({ body }));
  const client = one.connect(peer.authority);
  try {
    return await endText(() => client.call());
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function makes a call of `caller` on a peer with the reply `reply`. */
async function replyEnd(caller: HttpCaller, reply: PeerReply, input: Partial<CallInput> = {}): Promise<readonly string[]> {
  const peer = await startRecorder(reply);
  try {
    return await endText(() => caller.call({ ...input, base: `${peer.origin}/base/x` }));
  } finally {
    await peer.close();
  }
}

const grpcWeb = callerOf("@protobuf-ts/grpcweb-transport");
const TRAILER = grpcWebTrailer({ "grpc-status": "0" });

/** This function gives one case for each cut of `frame` before its end. */
const cutCases = (frame: Uint8Array, prefix: number, place: string, run: (cut: Uint8Array) => Promise<readonly string[]>): SweepCase[] =>
  Array.from({ length: frame.length - 1 }, (_, index) => index + 1).map((at) => ({
    dims: { cut: cutName(at, prefix), frame: place },
    detail: `${place} frame | ${String(at)} of ${String(frame.length)} bytes`,
    expected: ["rejects"],
    call: () => run(frame.subarray(0, at)),
  }));

/** The hub protocol of `@microsoft/signalr`. */
const hub = new JsonHubProtocol();

/** The text of one invocation of SignalR, with its record separator. */
const INVOCATION = `{"type":1,"target":"rig","arguments":["a"]}\u001e`;

/** This function reads `text` with the hub protocol. */
const hubEnd = (text: string): Promise<readonly string[]> =>
  Promise.resolve([decodeText(() => hub.parseMessages(text, { log: () => undefined })) === "an error" ? "rejects" : "resolves"]);

/** The binary form of a broadcast of Phoenix: the kind 2, the lengths of the topic and the event, the two texts, and the data. */
const PHOENIX_BROADCAST = Uint8Array.from([2, 4, 3, ...Buffer.from("roomrig"), 1, 2]);

/** The count of the bytes of the header, the topic and the event of `PHOENIX_BROADCAST`. A cut after them gives shorter data, which has no length on the wire. */
const PHOENIX_FIELDS = 10;

/** The `decode` of a serializer of Phoenix. */
type PhoenixDecode = (raw: ArrayBuffer | string, done: (message: { readonly topic?: unknown; readonly event?: unknown }) => void) => unknown;

/** The binary decoders with the format of Phoenix. */
const phoenixDecoders: Readonly<Record<string, PhoenixDecode>> = {
  "@supabase/phoenix": (raw, done) => (supabasePhoenix as unknown as { readonly Serializer: { readonly decode: PhoenixDecode } }).Serializer.decode(raw, done),
  // The types of the package do not have the export `Serializer`.
  phoenix: (raw, done) => (phoenix as unknown as { readonly Serializer: { readonly decode: PhoenixDecode } }).Serializer.decode(raw, done),
};

/** The kind 4 of Realtime: a broadcast of a user, with the lengths of the topic, the event and the metadata, the encoding, and the three texts. */
const REALTIME_BROADCAST = Uint8Array.from([4, 4, 3, 2, 1, ...Buffer.from("roomrig{}"), ...Buffer.from('{"value":"a"}')]);

/** The count of the bytes of `REALTIME_BROADCAST` before its payload. */
const REALTIME_FIELDS = 14;

/** This function gives the decoder of `@supabase/realtime-js`. The client gives it to its socket as an option. */
const realtimeDecode = (): PhoenixDecode => {
  const client = new RealtimeClient("ws://127.0.0.1:9/socket", { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor });
  return (raw, done) => (client.decode as unknown as PhoenixDecode)(raw as never, done);
};

/** This function gives the end of a decode of `bytes`. */
const phoenixEnd = async (decode: PhoenixDecode, bytes: Uint8Array): Promise<readonly string[]> => {
  let message: unknown;
  let failed = false;
  try {
    await decode(Uint8Array.from(bytes).buffer, (value) => (message = value));
  } catch {
    failed = true;
  }
  const { topic, event } = (message ?? {}) as { readonly topic?: unknown; readonly event?: unknown };
  // A decoder that gives no topic drops the message.
  return [failed || topic === undefined ? "rejects" : `gives ${jsonText(topic)} ${jsonText(event)}`];
};

/** This function gives the cuts of the header and of the texts of a binary message of Phoenix. */
const phoenixCuts = (bytes: Uint8Array, fields: number, prefix: number, decode: () => PhoenixDecode, event = "rig"): SweepCase[] => [
  { detail: "control: the whole message", control: true, expected: [`gives "room" ${jsonText(event)}`], call: () => phoenixEnd(decode(), bytes) },
  ...cutCases(bytes.subarray(0, fields), prefix, "first", (cut) => phoenixEnd(decode(), cut)),
];

/** This function gives the events of an MQTT client that gets `bytes` after its session opens. The peer then cuts the connection. */
async function mqttCut(bytes: Uint8Array): Promise<readonly string[]> {
  return withMqtt(4, async (peer, client) => {
    const messages: string[] = [];
    let ended = false;
    client.on("message", (_topic, payload) => messages.push(payload.toString("utf8")));
    client.on("close", () => (ended = true));
    peer.push(bytes);
    await waitAtMost(() => messages.length > 0, LATE_MS);
    peer.drop();
    await waitAtMost(() => ended, OPEN_MS);
    return [messages.length > 0 ? `gives ${messages.join(",")}` : ended ? "rejects" : "no end"];
  });
}

/** What a case does with the last connection of an echo peer. */
interface Pushes {
  push(data: string | Uint8Array): void;
  drop(): void;
}

/** This function runs `use` on an echo peer, with the function that sends a message at any time. */
export async function withPushes<T>(protocol: EchoProtocol, use: (peer: EchoPeer, pushes: Pushes) => Promise<T>): Promise<T> {
  let send: ((data: string | Uint8Array) => void) | undefined;
  const peer = await startEchoPeer(() => ({
    greet: (out) => {
      send = (data) => out.send(data);
      protocol.greet?.(out);
    },
    answer: protocol.answer,
  }));
  let stopped: Promise<void> | undefined;
  const drop = (): Promise<void> => (stopped ??= peer.stop());
  try {
    return await use(peer, { push: (data) => send?.(data), drop: () => void drop() });
  } finally {
    await drop();
  }
}

/** This function runs `use` on a client of `mqtt` with the version `version` of the protocol. */
const withMqtt = <T>(version: 4 | 5, use: (pushes: Pushes, client: ReturnType<typeof mqttConnect>) => Promise<T>): Promise<T> =>
  withPushes(
    {
      answer: (frame, out) => {
        // The first packet is the CONNECT.
        if (frame[0] === 0x10) out.send(mqttPacket.generate({ cmd: "connack", sessionPresent: false, ...(version === 5 ? { reasonCode: 0 } : { returnCode: 0 }) } as mqttPacket.Packet, { protocolVersion: version }));
      },
    },
    async (peer, pushes) => {
      const client = mqttConnect(peer.wsOrigin, { reconnectPeriod: 0, protocolVersion: version });
      client.on("error", () => undefined);
      let opened = false;
      client.on("connect", () => (opened = true));
      try {
        await until("the MQTT session", () => opened, OPEN_MS);
        return await use(pushes, client);
      } finally {
        client.end(true);
      }
    },
  );

/** One PUBLISH with the topic rig and the payload a. Its header has two bytes. */
const PUBLISH = mqttPacket.generate({ cmd: "publish", topic: "rig", payload: "a", qos: 0, dup: false, retain: false });

/** The targets of C017: a message that ends before its end gives an error. */
export const cutFrameTargets: readonly ValueTarget[] = [
  sweepTarget("@connectrpc/connect-node", "cut-message", [
    { detail: "control: the whole message", control: true, expected: ["resolves with a"], call: () => connectNodeBody(MESSAGE) },
    ...cutCases(MESSAGE, 5, "first", connectNodeBody),
  ]),
  sweepTarget(grpcWeb.package, "cut-message", [
    { detail: "control: the whole message", control: true, expected: ["resolves with a"], call: () => replyEnd(grpcWeb, { ...grpcWeb.reply, body: concatBytes([MESSAGE, TRAILER]) }) },
    ...cutCases(MESSAGE, 5, "first", (cut) => replyEnd(grpcWeb, { ...grpcWeb.reply, body: cut })),
    ...cutCases(TRAILER, 5, "after the end marker", (cut) => replyEnd(grpcWeb, { ...grpcWeb.reply, body: concatBytes([MESSAGE, cut]) })),
  ]),
  sweepTarget("@microsoft/signalr", "cut-message", [
    { detail: "control: the whole message", control: true, expected: ["resolves"], call: () => hubEnd(INVOCATION) },
    ...cutCases(Buffer.from(INVOCATION), 1, "first", (cut) => hubEnd(Buffer.from(cut).toString("utf8"))),
    { dims: { cut: "inside the payload", frame: "middle" }, detail: "middle frame | a whole message and a part of the next one", expected: ["rejects"], call: () => hubEnd(INVOCATION + INVOCATION.slice(0, 9)) },
  ]),
  ...Object.entries(phoenixDecoders).map(([name, decode]) => sweepTarget(name, "cut-message", phoenixCuts(PHOENIX_BROADCAST, PHOENIX_FIELDS, 3, () => decode))),
  sweepTarget("@supabase/realtime-js", "cut-message", phoenixCuts(REALTIME_BROADCAST, REALTIME_FIELDS, 5, realtimeDecode, "broadcast")),
  sweepTarget("mqtt", "cut-message", [
    { detail: "control: the whole message", control: true, expected: ["gives a"], call: () => mqttCut(PUBLISH) },
    ...cutCases(PUBLISH, 2, "first", mqttCut),
  ]),
];

/** This function makes a call of the gRPC transport of Connect whose reply has `body`. */
function connectNodeBody(body: Uint8Array): Promise<readonly string[]> {
  const one = grpcUnaries.find((each) => each.package === "@connectrpc/connect-node");
  if (one === undefined) throw new Error("The table of the gRPC clients has no Connect transport.");
  return grpcBody(one, body);
}

// ---------------------------------------------------------------------------------------------------------------------
// C020: a region outside its container.

/** The parameters of the cases of `viem`: heads of static and dynamic parameters. */
const ABI = [{ type: "uint256" }, { type: "uint256" }, { type: "string" }, { type: "uint256" }] as const;

/** The length in hex digits of one word of the ABI. */
const WORD = 64;

/** This function gives one word with the number `value`. */
const word = (value: number): string => value.toString(16).padStart(WORD, "0");

/** This function decodes the words `words` as `ABI`. */
const abiEnd = (words: readonly number[]): Promise<readonly string[]> => Promise.resolve([decodeText(() => decodeAbiParameters(ABI, `0x${words.map(word).join("")}`).map(String))]);

/** The targets of C020: a head or a tail outside the data gives an error. */
export const abiRegionTargets: readonly ValueTarget[] = [
  sweepTarget("viem", "abi-regions", [
    { detail: "control: each head and tail is in the data", control: true, expected: ['the value ["3","119","a","5"]'], call: () => Promise.resolve([decodeText(() => decodeAbiParameters(ABI, encodeAbiParameters(ABI, [3n, 119n, "a", 5n]) as Hex).map(String))]) },
    { dims: { badValue: "start past the data", region: "head of a static parameter" }, detail: "the data ends before the head of the last parameter", expected: ["an error"], call: () => abiEnd([3, 119, 0]) },
    { dims: { badValue: "start past the data", region: "nested field" }, detail: "the offset of the text is past the data", expected: ["an error"], call: () => abiEnd([3, 119, 4096, 5]) },
    { dims: { badValue: "end past the body", region: "nested field" }, detail: "the length of the text is past the data", expected: ["an error"], call: () => abiEnd([3, 119, 128, 5, 64, 0]) },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C023: a message without its earlier state.

/** This function gives what an `@microsoft/signalr` client does with `text` from a peer. `early` sends it before the reply to the handshake. */
async function signalrEvents(text: string, early: boolean): Promise<readonly string[]> {
  const events: string[] = [];
  return withPushes(
    {
      answer: (frame, out) => {
        if (!frame.toString("utf8").includes('"protocol"')) return;
        if (early) out.send(text);
        out.send("{}\u001e");
        if (!early) out.send(text);
      },
    },
    async (peer) => {
      const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket };
      const client = new HubConnectionBuilder().withUrl(`${peer.origin}/hub`, options as IHttpConnectionOptions).configureLogging(LogLevel.None).build();
      client.on("rig", (value: unknown) => events.push(String(value)));
      const failed = await rejection(() => client.start());
      await tick(LATE_MS);
      const state = client.state === "Connected" ? "connected" : "ended";
      await client.stop();
      return [failed === undefined ? `starts, ${state}` : "refuses the start", `messages ${events.join(",") || "none"}`];
    },
  );
}

/** A class with the API of the class `Socket` of `phoenix`. */
type PhoenixClass = (typeof supabasePhoenix)["Socket"];

/** This function gives the messages of a joined channel when the peer sends one message with the topic `topic`. The peer sends it before the reply to the join when `early` is true. */
const phoenixEvents = (Socket: PhoenixClass, topic: string, joinRef: string | undefined): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        const [join, ref, name, event] = JSON.parse(frame.toString("utf8")) as readonly string[];
        if (event !== "phx_join") return;
        out.send(JSON.stringify([join, ref, name, "phx_reply", { status: "ok", response: {} }]));
        out.send(JSON.stringify([joinRef ?? join, null, topic, "rig", { value: "a" }]));
      },
    },
    async (peer) => {
      const socket = new Socket(`${peer.wsOrigin}/socket`, { transport: WsSocket });
      socket.connect();
      const events: string[] = [];
      const channel = socket.channel("room", {});
      channel.on("rig", (message: { readonly value?: unknown }) => void events.push(String(message.value)));
      let joined = false;
      channel.join().receive("ok", () => (joined = true));
      await until("the join", () => joined, OPEN_MS);
      await tick(LATE_MS / 3);
      socket.disconnect();
      return [`messages ${events.join(",") || "none"}`];
    },
  );

/** This function gives the messages of a Realtime channel when the peer sends one broadcast with the topic `topic`. */
const realtimeEvents = (topic: string): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        const [join, ref, name, event] = JSON.parse(frame.toString("utf8")) as readonly string[];
        if (event !== "phx_join") return;
        out.send(JSON.stringify([join, ref, name, "phx_reply", { status: "ok", response: {} }]));
        out.send(JSON.stringify([null, null, topic, "broadcast", { type: "broadcast", event: "rig", payload: { value: "a" } }]));
      },
    },
    async (peer) => {
      const client = new RealtimeClient(`${peer.wsOrigin}/socket`, { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor, logger: () => undefined });
      const events: string[] = [];
      let joined = false;
      client
        .channel("room")
        .on("broadcast", { event: "rig" }, (message) => events.push(String((message["payload"] as { readonly value?: unknown }).value)))
        .subscribe((status) => (joined ||= status === "SUBSCRIBED"));
      await until("the join", () => joined, OPEN_MS);
      await tick(LATE_MS / 3);
      await client.disconnect();
      return [`messages ${events.join(",") || "none"}`];
    },
  );

/** This function gives what a client of MQTT 5 does with a PUBLISH that has a Topic Alias. */
const mqttAlias = (packets: readonly { readonly topic: string; readonly topicAlias: number }[]): Promise<readonly string[]> =>
  withPushes(
    {
      answer: (frame, out) => {
        if (frame[0] === 0x10) out.send(mqttPacket.generate({ cmd: "connack", sessionPresent: false, reasonCode: 0 } as mqttPacket.Packet, { protocolVersion: 5 }));
      },
    },
    async (peer, pushes) => {
      const client = mqttConnect(peer.wsOrigin, { reconnectPeriod: 0, protocolVersion: 5, properties: { topicAliasMaximum: 10 } });
      const [messages, errors]: [string[], unknown[]] = [[], []];
      let [opened, ended] = [false, false];
      client.on("error", (error) => errors.push(error));
      client.on("connect", () => (opened = true));
      client.on("close", () => (ended = true));
      client.on("message", (topic, payload) => messages.push(`${topic}=${payload.toString("utf8")}`));
      try {
        await until("the MQTT session", () => opened, OPEN_MS);
        for (const { topic, topicAlias } of packets) pushes.push(mqttPacket.generate({ cmd: "publish", topic, payload: "a", qos: 0, dup: false, retain: false, properties: { topicAlias } }, { protocolVersion: 5 }));
        await waitAtMost(() => messages.length >= packets.length || errors.length > 0 || ended, LATE_MS);
        return [`messages ${messages.join(",") || "none"}`, errors.length > 0 || ended ? "an error" : "no error"];
      } finally {
        client.end(true);
      }
    },
  );

/** This function gives the parsing error of a media playlist with the lines `lines`. */
const playlistError = (lines: readonly string[]): Promise<readonly string[]> => {
  const text = ["#EXTM3U", "#EXT-X-VERSION:8", "#EXT-X-TARGETDURATION:6", ...lines, "#EXT-X-ENDLIST", ""].join("\n");
  const details = M3U8Parser.parseLevelPlaylist(text, "https://media.example/live/index.m3u8", 0, PlaylistLevelType.MAIN, 0, null);
  return Promise.resolve([details.playlistParsingError === null ? "no error" : "an error"]);
};

/** This function reads the second record of a stream with shared structures. The reader has the first record or not. */
function sharedRecord(whole: boolean): Promise<readonly string[]> {
  const writer = new Packr({ useRecords: true, sequential: true } as ConstructorParameters<typeof Packr>[0]);
  const records = [writer.pack({ x: 1, y: 2 }), writer.pack({ x: 3, y: 4 })].map((one) => Uint8Array.from(one));
  const reader = new Unpackr({ useRecords: true, sequential: true } as ConstructorParameters<typeof Unpackr>[0]);
  const [first = new Uint8Array(), second = new Uint8Array()] = records;
  return Promise.resolve([
    decodeText(() => {
      if (whole) reader.unpack(first);
      return reader.unpack(second);
    }),
  ]);
}

/** The targets of C023: a client refuses a message that needs a state that it did not get. */
export const missingStateTargets: readonly ValueTarget[] = [
  sweepTarget("@microsoft/signalr", "missing-state", [
    { detail: "control: an invocation after the handshake", control: true, expected: ["starts, connected", "messages a"], call: () => signalrEvents(INVOCATION, false) },
    { dims: { fault: "sent after use", state: "stream setup" }, detail: "an invocation before the reply to the handshake", expected: ["refuses the start", "messages none"], call: () => signalrEvents(INVOCATION, true) },
    { dims: { fault: "never sent", state: "stream setup" }, detail: "a completion of a call that the client did not make", expected: ["starts, connected", "messages none"], call: () => signalrEvents('{"type":3,"invocationId":"9","result":"a"}\u001e', false) },
    { dims: { fault: "never sent", state: "stream setup" }, detail: "an item of a stream that the client did not open", expected: ["starts, connected", "messages none"], call: () => signalrEvents('{"type":2,"invocationId":"9","item":"a"}\u001e', false) },
  ]),
  ...([["@supabase/phoenix", supabasePhoenix.Socket], ["phoenix", phoenix.Socket]] as const).map(([name, Socket]) =>
    sweepTarget(name, "missing-state", [
      { detail: "control: a message of the joined topic", control: true, expected: ["messages a"], call: () => phoenixEvents(Socket, "room", undefined) },
      { dims: { fault: "never sent", state: "stream setup" }, detail: "a message of a topic that the client did not join", expected: ["messages none"], call: () => phoenixEvents(Socket, "other", undefined) },
      { dims: { fault: "never sent", state: "stream setup" }, detail: "a message with the reference of an old join", expected: ["messages none"], call: () => phoenixEvents(Socket, "room", "old") },
    ]),
  ),
  sweepTarget("@supabase/realtime-js", "missing-state", [
    { detail: "control: a message of the joined topic", control: true, expected: ["messages a"], call: () => realtimeEvents("realtime:room") },
    { dims: { fault: "never sent", state: "stream setup" }, detail: "a message of a topic that the client did not join", expected: ["messages none"], call: () => realtimeEvents("realtime:other") },
  ]),
  sweepTarget("mqtt", "missing-state", [
    { detail: "control: the first message sets the alias", control: true, expected: ["messages rig=a,rig=a", "no error"], call: () => mqttAlias([{ topic: "rig", topicAlias: 3 }, { topic: "", topicAlias: 3 }]) },
    { dims: { fault: "never sent", state: "dictionary" }, detail: "a message with a Topic Alias that no message set", expected: ["messages none", "an error"], call: () => mqttAlias([{ topic: "", topicAlias: 3 }]) },
  ]),
  sweepTarget("hls.js", "missing-state", [
    { detail: "control: the playlist defines the variable", control: true, expected: ["no error"], call: () => playlistError(['#EXT-X-DEFINE:NAME="a",VALUE="b"', "#EXTINF:6.0,", "{$a}.ts"]) },
    { dims: { fault: "never sent", state: "dictionary" }, detail: "a variable that no tag defines", expected: ["an error"], call: () => playlistError(["#EXTINF:6.0,", "{$a}.ts"]) },
    { dims: { fault: "never sent", state: "dictionary" }, detail: "an import of a variable that the multivariant playlist does not define", expected: ["an error"], call: () => playlistError(['#EXT-X-DEFINE:IMPORT="a"', "#EXTINF:6.0,", "a.ts"]) },
    { dims: { fault: "sent twice", state: "dictionary" }, detail: "two definitions of one variable", expected: ["an error"], call: () => playlistError(['#EXT-X-DEFINE:NAME="a",VALUE="b"', '#EXT-X-DEFINE:NAME="a",VALUE="c"', "#EXTINF:6.0,", "{$a}.ts"]) },
  ]),
  sweepTarget("msgpackr", "missing-state", [
    { detail: "control: the reader has the first record", control: true, expected: ['the value {"x":3,"y":4}'], call: () => sharedRecord(true) },
    { dims: { fault: "never sent", state: "schema" }, detail: "a record whose structure is in a message that the reader did not get", expected: ["an error"], call: () => sharedRecord(false) },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C029: a value of the app in a reserved field.

/** A value with the names of the fields of each envelope. It is data, so it comes back as it is. */
const ENVELOPE_NAMES = { type: "complete", id: "1", event: "phx_close", ref: "1", join_ref: "1", topic: "phoenix", jsonrpc: "2.0", method: "x", error: { code: 1 }, result: 2, t: "s", i: "1", e: 3, channel: "c", target: "x", invocationId: "1", separator: "a\u001eb" };

/** The clients whose envelope is a JSON text around the value of the app. */
const ENVELOPE_CLIENTS = ["@microsoft/signalr", "@supabase/phoenix", "@supabase/realtime-js", "birpc", "ethers", "graphql-ws", "phoenix", "pusher-js", "viem"];

/** This function gives the case of the names of an envelope for each adapter of `name`. */
const envelopeCases = (name: string): SweepCase[] =>
  jsonWsAdapters.filter((adapter) => adapter.package === name).flatMap((adapter): SweepCase[] => [
    { detail: "control: a value with no name of the protocol", control: true, expected: ['{"a":1}'], call: () => echoText(adapter, { a: 1 }) },
    { dims: { field: "last argument read as offset", source: "event arguments" }, detail: "a value with the field names of the protocol", expected: [jsonText(ENVELOPE_NAMES)], call: () => echoText(adapter, ENVELOPE_NAMES) },
  ]);

/** A header value that ends the header and starts a second one. The specification of HTTP forbids the line break in a value. */
const BROKEN = "a\r\nx-second: b";

/** A client that puts a value of the app into a header. */
interface HeaderClient {
  readonly package: string;
  /** This function makes a call with the header value `value`, and gives the names of the fields that the peer gets. */
  readonly fields: (value: string) => Promise<readonly string[]>;
}

/** This function gives the names of the fields of the requests of `call`. */
async function recordedFields(reply: PeerReply, call: (origin: string) => Promise<unknown>): Promise<readonly string[]> {
  const peer = await startRecorder(reply);
  try {
    await rejection(() => call(peer.origin));
    return peer.requests.flatMap((one) => one.rawHeaders.filter((_, index) => index % 2 === 0).map((field) => field.toLowerCase()));
  } finally {
    await peer.close();
  }
}

/** The clients of the header cases that take headers in the table of the HTTP callers. */
const HEADER_CALLERS = ["@connectrpc/connect-web", "@protobuf-ts/grpcweb-transport", "aws4fetch"];

/** The table of the clients with a header of the app. */
const headerClients: readonly HeaderClient[] = [
  ...HEADER_CALLERS.map(callerOf).map((caller) => ({ package: caller.package, fields: (value: string) => recordedFields(caller.reply, (base) => caller.call({ base, headers: { "x-rig": value } })) })),
  { package: "@aws-amplify/api-graphql", fields: (value) => recordedFields(jsonReply({ data: { a: "x" } }), (base) => amplifyCall({ base, headers: { "x-rig": value } })) },
  {
    package: "@aws-sdk/client-s3",
    fields: (value) =>
      recordedFields({ status: 200, headers: {}, body: "" }, async (endpoint) => {
        const client = new S3Client({ endpoint, forcePathStyle: true, region: "us-east-1", maxAttempts: 1, credentials: { accessKeyId: "id", secretAccessKey: "secret" } });
        try {
          return await client.send(new PutObjectCommand({ Bucket: "rig", Key: "a", Body: "a", Metadata: { rig: value } }));
        } finally {
          client.destroy();
        }
      }),
  },
  ...grpcUnaries.map((one) => ({
    package: one.package,
    fields: async (value: string) => {
      const peer = await startGrpcPeer(() => ({ body: MESSAGE }));
      const client = one.connect(peer.authority);
      try {
        await rejection(async () => client.call({ headers: { "x-rig": value } }));
        return peer.calls.flatMap((call) => Object.keys(call.headers));
      } finally {
        client.close();
        await peer.stop();
      }
    },
  })),
];

/** This function tells if the peer gets the header of the app and a second one. */
const headerText = (fields: readonly string[]): readonly string[] => [fields.some((field) => field.endsWith("rig")) ? "the peer gets the header" : "the peer gets no header", fields.includes("x-second") ? "and a second header" : "and no second header"];

/** This function triggers the event `event` with `pusher-js`, and gives the client events that the peer gets. */
const pusherTrigger = (event: string): Promise<readonly string[]> => {
  const sent: string[] = [];
  return withPushes(
    {
      greet: (out) => out.send(pusherOpen(120)),
      answer: (frame, out) => {
        const message = JSON.parse(frame.toString("utf8")) as { readonly event: string; readonly data: { readonly channel?: string } };
        if (message.event === "pusher:subscribe") out.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: "{}" }));
        else sent.push(message.event);
      },
    },
    async (peer) => {
      const client = pusherOn(peer.origin);
      const channel = client.subscribe("private-room");
      let joined = false;
      channel.bind("pusher:subscription_succeeded", () => (joined = true));
      await until("the subscription", () => joined, OPEN_MS);
      const failed = await rejection(async () => channel.trigger(event, {}));
      await tick(50);
      client.disconnect();
      return [failed === undefined ? "sent" : "refused", `events ${sent.join(",") || "none"}`];
    },
  );
};

/** This function gives the first message of a Pusher peer. `seconds` is the activity time-out of the peer. */
const pusherOpen = (seconds: number): string => JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: seconds }) });

/** This function makes a client of `pusher-js` on the peer `origin`. */
function pusherOn(origin: string): InstanceType<typeof Pusher> {
  const { hostname, port } = new URL(origin);
  return new Pusher("rig-key", {
    cluster: "mt1",
    wsHost: hostname,
    wsPort: Number(port),
    forceTLS: false,
    enabledTransports: ["ws"],
    enableStats: false,
    channelAuthorization: { transport: "ajax", endpoint: "", customHandler: (_params, give) => give(null, { auth: "rig-key:rig" }) },
  });
}

/** The targets of C029: a value of the app takes no place in the fields of the protocol. */
export const reservedValueTargets: readonly ValueTarget[] = [
  ...ENVELOPE_CLIENTS.map((name) =>
    sweepTarget(name, "envelope-names", [
      ...envelopeCases(name),
      ...(name === "pusher-js"
        ? [
            { dims: { field: "wildcard in Topic Name", source: "publish topic" }, detail: "a client event with no prefix of the protocol", expected: ["refused", "events none"], call: () => pusherTrigger("rig") },
            { dims: { field: "wildcard in Topic Name", source: "publish topic" }, detail: "a client event with the prefix of the protocol", expected: ["sent", "events client-rig"], call: () => pusherTrigger("client-rig") },
          ]
        : []),
    ]),
  ),
  ...headerClients.map((one) =>
    sweepTarget(one.package, "header-line-break", [
      { detail: "control: a header value with no line break", control: true, expected: ["the peer gets the header", "and no second header"], call: async () => headerText(await one.fields("a")) },
      { dims: { field: "wildcard in Topic Name", source: "publish options" }, detail: "a header value with a line break", expected: ["the peer gets no header", "and no second header"], call: async () => headerText(await one.fields(BROKEN)) },
    ]),
  ),
];

// ---------------------------------------------------------------------------------------------------------------------
// C030: a limit of the peer.

/** The count of the calls of a case with a limit of the streams. */
const CALLS = 6;

/** This function makes `CALLS` calls at once on a peer with the limit `limit`, and gives the largest count of open streams. */
async function openStreams(one: GrpcUnary, limit: number): Promise<readonly string[]> {
  let most = 0;
  const peer = await startGrpcPeer(
    () => {
      most = Math.max(most, peer.streams().length);
      return { body: MESSAGE };
    },
    { hold: limit, settings: { maxConcurrentStreams: limit } },
  );
  const client = one.connect(peer.authority);
  try {
    // A client knows the limit after the first messages of the session.
    await Promise.all(Array.from({ length: limit }, () => client.call()));
    const ends = await Promise.all(Array.from({ length: CALLS }, () => rejection(async () => client.call())));
    return [`calls ${String(ends.filter((end) => end === undefined).length)}`, most <= limit ? "the streams are in the limit" : `streams ${String(most)}`];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The time in ms in which a client with an activity time-out of one second sends its ping. */
const PING_MS = 2_000;

/** This function tells if `pusher-js` sends a ping in `PING_MS` when the peer announces the time-out `seconds`. */
const pusherPing = (seconds: number): Promise<readonly string[]> => {
  let pings = 0;
  return withPushes(
    { greet: (out) => out.send(pusherOpen(seconds)), answer: (frame) => void (frame.toString("utf8").includes("pusher:ping") ? (pings += 1) : undefined) },
    async (peer) => {
      const client = pusherOn(peer.origin);
      await waitAtMost(() => pings > 0, PING_MS);
      client.disconnect();
      return [pings > 0 ? "a ping" : "no ping"];
    },
  );
};

/** The targets of C030: the client obeys the limit that the peer announces. */
export const peerLimitTargets: readonly ValueTarget[] = [
  ...grpcUnaries.map((one) =>
    sweepTarget(one.package, "stream-limit", [
      { detail: `control: the limit is ${String(CALLS)} streams`, control: true, expected: [`calls ${String(CALLS)}`, "the streams are in the limit"], call: () => openStreams(one, CALLS) },
      ...[1, 2].map((limit): SweepCase => ({ dims: { limit: "concurrent streams", value: limit === 1 ? "1" : "limit" }, detail: `the limit is ${String(limit)} of ${String(CALLS)} streams`, expected: [`calls ${String(CALLS)}`, "the streams are in the limit"], call: () => openStreams(one, limit) })),
    ]),
  ),
  sweepTarget("pusher-js", "activity-timeout", [
    { detail: "control: the peer announces 120 seconds", control: true, expected: ["no ping"], call: () => pusherPing(120) },
    { dims: { limit: "keep-alive time", value: "1" }, detail: "the peer announces one second", expected: ["a ping"], call: () => pusherPing(1) },
  ]),
];
