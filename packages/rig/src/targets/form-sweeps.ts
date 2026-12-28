/**
 * The sweeps on the forms of a value on the wire of a format that is not JSON. They examine the escapes (C037) and the
 * other forms that a specification permits (C039). They also examine a structured value (C028), and the match of a reply
 * with its request (C031).
 */
import { clientOf } from "./client-of.ts";
import { createRequire } from "node:module";
import { ListObjectsV2Command, S3Client, type ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { create, createFileRegistry, fromJson, type DescField } from "@bufbuild/protobuf";
import { DurationSchema, FieldDescriptorProto_Label, FieldDescriptorProto_Type, FileDescriptorProtoSchema, Int32ValueSchema } from "@bufbuild/protobuf/wkt";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { EJSON, type Document } from "bson";
import { Socket as EngineSocket } from "engine.io-client";
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import protobufjs from "protobufjs";
import { Upload } from "tus-js-client";
import { WebSocket as WsSocket } from "ws";
import { ENGINE_OPEN, userPush } from "./adapter-json-ws.ts";
import { grpcUnaries, startGrpcPeer, type GrpcAnswer, type GrpcUnary } from "./adapter-length-prefixed.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { concatBytes } from "../cuts.ts";
import { withPushes } from "./frame-sweeps.ts";
import { httpCallers, startRecorder, type PeerReply } from "./http-callers.ts";
import { Pusher } from "./memory-pusher.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { until, waitAtMost } from "./until.ts";

/** A message of `dns-packet` that the sweeps read or write. The package has no declarations. */
interface DnsMessage {
  readonly type?: string;
  readonly answers?: readonly { readonly type: string; readonly name: string; readonly data: unknown }[];
}

const dnsPacket = createRequire(import.meta.url)("dns-packet") as { encode(message: DnsMessage): Buffer; decode(bytes: Buffer): DnsMessage };

/** The time in ms in which a client opens a session or gets a reply. */
const OPEN_MS = 4_000;

/** This function gives the value of `read`, or the text `an error`. */
async function valueOf(read: () => unknown): Promise<readonly string[]> {
  try {
    const value = await read();
    return [typeof value === "string" ? jsonText(value) : value instanceof Uint8Array ? `bytes ${Buffer.from(value).toString("hex")}` : jsonText(value)];
  } catch {
    return ["an error"];
  }
}

/** One form of a value: its name in the catalog, its text on the wire, and its value. */
type Form = readonly [cell: string, text: string, value: unknown];

/** This function gives one case for each form. The first form is the control. */
const formCases = (dimension: string, forms: readonly Form[], read: (text: string) => unknown, more: Readonly<Record<string, string>> = {}): readonly SweepCase[] =>
  forms.map(([cell, text, value], index) => ({
    ...(index === 0 ? { control: true } : { dims: { ...(cell === "" ? {} : { [dimension]: cell }), ...more } }),
    detail: `${index === 0 ? "control: " : ""}${text}`,
    expected: [value instanceof Uint8Array ? `bytes ${Buffer.from(value).toString("hex")}` : jsonText(value)],
    call: () => valueOf(() => read(text)),
  }));

// ---------------------------------------------------------------------------------------------------------------------
// The readers of the text of each format.

/** This function lists the keys of a bucket whose reply has the XML `contents`. */
async function s3List(contents: string, type = "application/xml"): Promise<ListObjectsV2CommandOutput> {
  const peer = await startRecorder({ status: 200, headers: { "content-type": type }, body: `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${contents}</ListBucketResult>` });
  const client = new S3Client({ endpoint: peer.origin, forcePathStyle: true, region: "us-east-1", maxAttempts: 1, credentials: { accessKeyId: "id", secretAccessKey: "secret" } });
  try {
    return await client.send(new ListObjectsV2Command({ Bucket: "rig" }));
  } finally {
    client.destroy();
    await peer.close();
  }
}

/** This function gives the key of a list with one key. */
const s3Key = async (text: string): Promise<unknown> => (await s3List(`<Contents><Key>${text}</Key></Contents>`)).Contents?.[0]?.Key;

/** This function gives the default value of a field whose descriptor has the default `text`. */
function descriptorDefault(type: FieldDescriptorProto_Type, text: string): unknown {
  const file = create(FileDescriptorProtoSchema, {
    name: "rig.proto",
    syntax: "proto2",
    messageType: [{ name: "Rig", field: [{ name: "a", number: 1, type, label: FieldDescriptorProto_Label.OPTIONAL, defaultValue: text }] }],
  });
  const field = createFileRegistry(file, () => undefined).getMessage("Rig")?.fields[0] as (DescField & { getDefaultValue(): unknown }) | undefined;
  return field?.getDefaultValue();
}

/** This function parses the `.proto` text of a string field with the default `text`. */
const protoDefault = (text: string): unknown => protobufjs.parse(`syntax = "proto2"; message A { optional string a = 1 [default = "${text}"]; }`).root.lookupType("A").fields["a"]?.options?.["default"];

/** This function gives the message of the error of a gRPC call whose field `grpc-message` is `text`. */
async function grpcMessage(one: GrpcUnary, text: string): Promise<unknown> {
  const headers = { "grpc-status": "5", "grpc-message": text };
  const peer = await startGrpcPeer(() => ({ headers, trailers: null }));
  const client = one.connect(peer.authority);
  try {
    await client.call();
    return "no error";
  } catch (error) {
    const { details, rawMessage } = error as { readonly details?: unknown; readonly rawMessage?: string };
    return rawMessage ?? details;
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function gives the query of the first request of a client of `engine.io-client` with the URL query `query`. */
const engineQuery = (query: string): Promise<unknown> =>
  withPushes({ greet: (out) => out.send(ENGINE_OPEN), answer: () => undefined }, async (peer) => {
    const socket = new EngineSocket(`${peer.origin}/?a=${query}`, { transports: ["websocket"] });
    try {
      await until("the open", () => socket.readyState === "open", OPEN_MS);
      return new URL((socket.transport as unknown as { uri(): string }).uri()).searchParams.get("a");
    } finally {
      socket.close();
    }
  });

/** This function gives the user name of the CONNECT packet of a client whose URL has the user name `text`. */
async function mqttUser(text: string): Promise<unknown> {
  let user: unknown;
  // One packet can come in more than one frame, so one parser reads all of them.
  const parser = mqttPacket.parser({ protocolVersion: 4 });
  parser.on("packet", (packet) => {
    if (packet.cmd === "connect") user = packet.username;
  });
  await withPushes(
    { answer: (frame) => void parser.parse(frame) },
    async (peer) => {
      const client = mqttConnect(peer.wsOrigin.replace("//", () => `//${text}:secret@`), { reconnectPeriod: 0 });
      client.on("error", () => undefined);
      await waitAtMost(() => user !== undefined, OPEN_MS);
      client.end(true);
    },
  );
  return user;
}

/** This function parses `lines` as a media playlist at the URL `url`. */
const playlist = (lines: string, url = "https://media.example/live/index.m3u8"): ReturnType<typeof M3U8Parser.parseLevelPlaylist> => M3U8Parser.parseLevelPlaylist(`#EXTM3U\n#EXT-X-VERSION:11\n#EXT-X-TARGETDURATION:6\n${lines}#EXT-X-ENDLIST\n`, url, 0, PlaylistLevelType.MAIN, 0, null);

/** This function gives the value of a playlist variable that comes from the URL query `text`. */
function playlistVariable(text: string): unknown {
  // The client reads `self`, the global of a browser. Node.js does not have it.
  Reflect.set(globalThis, "self", globalThis);
  try {
    return playlist('#EXT-X-DEFINE:QUERYPARAM="a"\n#EXTINF:6,\ns.ts\n', `https://media.example/live/index.m3u8?a=${text}`).variableList?.["a"];
  } finally {
    Reflect.deleteProperty(globalThis, "self");
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// C037

/** The percent escapes of a status message and of a URL. */
const PERCENTS: readonly Form[] = [["", "plain", "plain"], ["%20", "a%20b", "a b"], ["%C3%A9", "%C3%A9", "é"], ["%C3%A9", "%F0%9F%98%80", "😀"], ["%25", "100%25", "100%"]];

/** The targets of C037 of the formats that are not JSON. */
export const escapeTargets: readonly ValueTarget[] = [
  sweepTarget(
    "@aws-sdk/client-s3",
    "escapes",
    formCases("escape", [["", "plain", "plain"], ["&#x1F600;", "a&#x1F600;", "a😀"], ["&#x1F600;", "a&#128512;", "a😀"], ["&#10;", "a&#10;b", "a\nb"], ["&#10;", "&#10;", "\n"], ["", "a&amp;lt;b", "a&lt;b"], ["", "&lt;&gt;&quot;&apos;&amp;", "<>\"'&"]], s3Key, { place: "text value" }),
  ),
  sweepTarget("@bufbuild/protobuf", "escapes", [
    ...formCases("escape", [["", "plain", Buffer.from("plain")], ["\\xFF", "\\xFFz", Uint8Array.of(255, 122)], ["\\377", "\\377\\001", Uint8Array.of(255, 1)], ["", "a\\n\\t\\\\b", Buffer.from("a\n\t\\b")], ["", "it\\'s", Buffer.from("it's")], ["", "a \\\"b\\\"", Buffer.from("a \"b\"")]], (text) => descriptorDefault(FieldDescriptorProto_Type.BYTES, text), { place: "bytes default" }),
    // The descriptor has the text of a string default with no escape, so a backslash stays a backslash.
    ...formCases("escape", [["", "plain text", "plain text"], ["", "a\\nb", "a\\nb"]], (text) => descriptorDefault(FieldDescriptorProto_Type.STRING, text), { place: "string literal" }),
  ]),
  ...grpcUnaries.map((one) => sweepTarget(one.package, "escapes", formCases("escape", PERCENTS, (text) => grpcMessage(one, text), { place: "status message" }))),
  sweepTarget(
    "bson",
    "escapes",
    formCases("escape", [["", '"plain"', "plain"], ["\\uXXXX", '"\\ud83d\\ude00"', "😀"], ["\\uXXXX", '"\\u0000a"', "\u0000a"]], (text) => (EJSON.parse(`{"a":${text}}`) as Document)["a"], { place: "string literal" }),
  ),
  sweepTarget("engine.io-client", "escapes", formCases("escape", [...PERCENTS, ["", "a%2Bb%26c%3Dd", "a+b&c=d"]], engineQuery, { place: "text value" })),
  sweepTarget("hls.js", "escapes", formCases("escape", PERCENTS, playlistVariable, { place: "text value" })),
  sweepTarget("mqtt", "escapes", formCases("escape", [...PERCENTS, ["", "a%40b%3Ac", "a@b:c"]], mqttUser, { place: "text value" })),
  sweepTarget("protobufjs", "escapes", formCases("escape", [["", "plain", "plain"], ["", "a\\nb", "a\nb"], ["\\uXXXX", "\\u00e9", "é"], ["\\UXXXXXXXX", "\\U0001F600", "😀"], ["\\xFF", "\\xc3\\xa9", "é"], ["\\377", "\\303\\251", "é"]], protoDefault, { place: "string literal" })),
];

// ---------------------------------------------------------------------------------------------------------------------
// C039

/** This function makes one call of `name` on a peer whose reply has the changes `change`. */
async function callForm(name: string, change: Partial<PeerReply>): Promise<unknown> {
  const caller = clientOf(httpCallers, name);
  const peer = await startRecorder({ ...caller.reply, ...change, headers: { ...caller.reply.headers, ...change.headers } });
  try {
    return await caller.call({ base: peer.origin });
  } finally {
    await peer.close();
  }
}

/** This function gives one case for each content type. The first one is the control. */
const typeCases = (name: string, value: string, types: readonly string[], change: Partial<PeerReply> = {}): readonly SweepCase[] =>
  formCases("form", types.map((text, index): Form => [index === 0 ? "" : "Application/GraphQL-Response+JSON", text, value]), (text) => callForm(name, { ...change, headers: { "content-type": text } }), { field: "content-type" });

/** This function gives the result of a unary gRPC call whose reply has the changes `change`. */
async function grpcForm(one: GrpcUnary, change: GrpcAnswer): Promise<unknown> {
  const peer = await startGrpcPeer(() => ({ body: envelope(0, stringValue("a")).bytes, ...change }));
  const client = one.connect(peer.authority);
  try {
    return await client.call();
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The body of a gRPC-web reply with the trailer frame `trailer`. */
const webBody = (trailer: string): Uint8Array => concatBytes([envelope(0, stringValue("a")).bytes, envelope(0x80, trailer).bytes]);

/** This function gives the address of the upload of `tus-js-client` whose first reply has the field `location`. */
async function tusLocation(location: string): Promise<unknown> {
  const peer = await startRecorder({ status: 201, headers: { "tus-resumable": "1.0.0", location, "upload-offset": "3" }, body: "" });
  try {
    return await new Promise((resolve, reject) => {
      const upload = new Upload(Buffer.from("rig"), { endpoint: `${peer.origin}/files/`, retryDelays: null, uploadDataDuringCreation: true, onSuccess: () => resolve(upload.url?.replace(peer.origin, "").replace(`//${new URL(peer.origin).host}`, "")), onError: reject });
      upload.start();
    });
  } finally {
    await peer.close();
  }
}

/** This function gives the name and the data of the first answer of a DNS message. */
function dnsAnswer(bytes: Uint8Array): string {
  const [answer] = dnsPacket.decode(Buffer.from(bytes)).answers ?? [];
  return `${String(answer?.name)} ${String(answer?.data)}`;
}

/** A DNS answer `a.rig A 1.2.3.4` whose name is a pointer to the question, or a full name. */
const dnsMessage = (pointer: boolean): Uint8Array => {
  const name = Uint8Array.of(1, 97, 3, 114, 105, 103, 0);
  return concatBytes([Uint8Array.of(0, 1, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0), name, Uint8Array.of(0, 1, 0, 1), pointer ? Uint8Array.of(0xc0, 12) : name, Uint8Array.of(0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 1, 2, 3, 4)]);
};

/** This function opens a client of `engine.io-client` whose handshake packet has the JSON text `handshake`. */
const engineOpen = (handshake: string): Promise<unknown> =>
  withPushes({ greet: (out) => out.send(`0${handshake}`), answer: () => undefined }, async (peer) => {
    const socket = new EngineSocket(peer.origin, { transports: ["websocket"] });
    let failed = false;
    socket.on("error", () => (failed = true));
    socket.on("close", () => (failed = true));
    await waitAtMost(() => failed || socket.readyState === "open", OPEN_MS);
    const text = failed ? "closed" : `${String(socket.readyState)} ${String(socket.id)}`;
    socket.close();
    return text;
  });

/** This function connects a client of `mqtt` to a broker of MQTT 5 whose CONNACK has `properties`, and gives the payload of one message. */
const mqttForm = (properties: readonly number[], scheme = "ws"): Promise<unknown> =>
  withPushes(
    {
      answer: (frame, out) => {
        if (frame[0] !== 0x10) return;
        out.send(Buffer.from([0x20, 3 + properties.length, 0, 0, properties.length, ...properties]));
        out.send(Buffer.from([0x30, 5, 0, 1, 0x74, 0, 0x61]));
      },
    },
    async (peer) => {
      const client = mqttConnect(peer.wsOrigin.replace("ws", () => scheme), { reconnectPeriod: 0, protocolVersion: 5 });
      let text = "no message";
      client.on("error", (error) => (text = `error ${error.message}`));
      client.on("message", (topic, payload) => (text = `${topic} ${payload.toString()}`));
      await waitAtMost(() => text !== "no message", OPEN_MS);
      client.end(true);
      return text;
    },
  );

/** This function gives the duration, the byte range and the address of the last segment of `lines`. */
function segment(lines: string): unknown {
  const details = playlist(lines);
  const last = details.fragments.at(-1);
  return details.playlistParsingError === null || details.playlistParsingError === undefined ? `${String(last?.duration)} ${last?.byteRange.join("-") ?? ""} ${String(last?.relurl)}` : `error ${details.playlistParsingError.message}`;
}

/** This function gives the first bytes of the key IV of a playlist whose IV attribute is `text`. */
const segmentIv = (text: string): unknown => Buffer.from(playlist(`#EXT-X-KEY:METHOD=AES-128,URI="k",IV=${text}\n#EXTINF:6,\ns.ts\n`).fragments[0]?.levelkeys?.["identity"]?.iv ?? []).toString("hex");

/** The target of C039 of `@protobuf-ts/grpcweb-transport`. The arm `protobuf-ts-c039` names it, so it has its own list. */
export const grpcWebFormTargets: readonly ValueTarget[] = [
  sweepTarget("@protobuf-ts/grpcweb-transport", "spec-forms", [
    ...typeCases("@protobuf-ts/grpcweb-transport", "a", ["application/grpc-web+proto", "application/grpc-web", "Application/Grpc-Web+Proto"]),
    ...formCases("form", [["", "grpc-status: 0\r\n", "a"], ["", "grpc-status:0\r\n", "a"], ["", "grpc-status:  0 \r\n", "a"], ["", "grpc-status: 0", "a"], ["", "grpc-status: 0\r\ngrpc-message: a: b\r\n", "a"]], (text) => callForm("@protobuf-ts/grpcweb-transport", { body: webBody(text) })),
  ]),
];

/** The other targets of C039 of the formats that are not JSON. */
export const specFormTargets: readonly ValueTarget[] = [
  sweepTarget(
    "@aws-sdk/client-s3",
    "spec-forms",
    formCases("form", [["", "<Contents><Key>a</Key></Contents>", '["a"]'], ["", "<Contents><Key><![CDATA[a]]></Key></Contents>", '["a"]'], ["", "<Contents ><Key >a</Key ></Contents >", '["a"]'], ["", "\n  <Contents>\n <Key>a</Key>\n</Contents>\n", '["a"]'], ["", "<!-- a note --><Contents><Key>a</Key></Contents>", '["a"]'], ["", "<Prefix/><Contents><Size/><Key>a</Key></Contents>", '["a"]'], ["", "<Contents><Key>a</Key></Contents><Contents><Key>b</Key></Contents>", '["a","b"]']], async (text) => jsonText((await s3List(text)).Contents?.map((one) => one.Key))),
  ),
  sweepTarget("@bufbuild/protobuf", "spec-forms", [
    ...formCases("form", [["", "5", 5], ["", '"5"', 5], ["", "5.0", 5], ["", "5e0", 5], ["", '"5e0"', 5], ["", "0.5e1", 5], ["", "-0", 0]], (text) => (fromJson(Int32ValueSchema, JSON.parse(text) as number) as unknown as { readonly value: number }).value + 0, { field: "number literal" }),
    ...formCases("form", [["", '"1.5s"', "1 500000000"], ["", '"1.500s"', "1 500000000"], ["", '"1.500000000s"', "1 500000000"], ["", '"-1.5s"', "-1 -500000000"]], (text) => {
      const { seconds, nanos } = fromJson(DurationSchema, JSON.parse(text) as string);
      return `${String(seconds)} ${String(nanos)}`;
    }),
  ]),
  sweepTarget("@connectrpc/connect-node", "spec-forms", [
    ...typeCases("@connectrpc/connect-node", "a", ["application/proto", "Application/Proto"]),
    ...grpcUnaries.filter((one) => one.package === "@connectrpc/connect-node").flatMap((one) => formCases("form", [["", "application/grpc+proto", "a"], ["", "application/grpc", "a"], ["Application/GraphQL-Response+JSON", "Application/Grpc+Proto", "a"]], (text) => grpcForm(one, { headers: { "content-type": text } }), { field: "content-type" })),
  ]),
  sweepTarget("@connectrpc/connect-web", "spec-forms", typeCases("@connectrpc/connect-web", "a", ["application/proto", "Application/Proto"])),
  ...grpcUnaries.filter((one) => one.package === "@grpc/grpc-js").map((one) =>
    sweepTarget(one.package, "spec-forms", formCases("form", [["", "application/grpc+proto", "a"], ["", "application/grpc", "a"], ["Application/GraphQL-Response+JSON", "Application/Grpc+Proto", "a"], ["", "application/grpc;a=b", "a"]], (text) => grpcForm(one, { headers: { "content-type": text } }), { field: "content-type" })),
  ),
  sweepTarget("@opentelemetry/exporter-trace-otlp-proto", "spec-forms", typeCases("@opentelemetry/exporter-trace-otlp-proto", "exported", ["application/x-protobuf", "Application/X-Protobuf", "application/x-protobuf; a=b"])),
  sweepTarget(
    "bson",
    "spec-forms",
    formCases("form", [["", '{"$numberLong":"5"}', '{"$numberLong":"5"}'], ["", '{"$numberInt":"5"}', '{"$numberInt":"5"}'], ["", '{"$date":"1970-01-01T00:00:00Z"}', '{"$date":{"$numberLong":"0"}}'], ["", '{"$date":{"$numberLong":"0"}}', '{"$date":{"$numberLong":"0"}}'], ["0X1F", '{"$oid":"5F0000000000000000000000"}', '{"$oid":"5f0000000000000000000000"}'], ["", '{"$binary":{"base64":"AQ==","subType":"0"}}', '{"$binary":{"base64":"AQ==","subType":"00"}}'], ["", '{"$numberDouble":"-0.0"}', '{"$numberDouble":"-0.0"}'], ["", '{"$regularExpression":{"options":"i","pattern":"a"}}', '{"$regularExpression":{"pattern":"a","options":"i"}}']], (text) => EJSON.stringify((EJSON.parse(`{"a":${text}}`, { relaxed: false }) as Document)["a"] as Document, { relaxed: false })),
  ),
  sweepTarget("dns-packet", "spec-forms", [
    { detail: "control: a full name", control: true, expected: ["a.rig 1.2.3.4"], call: () => Promise.resolve([dnsAnswer(dnsMessage(false))]) },
    { detail: "a name with a compression pointer", expected: ["a.rig 1.2.3.4"], call: () => Promise.resolve([dnsAnswer(dnsMessage(true))]) },
    { detail: "the type in lower case", expected: ["a.rig 1.2.3.4"], call: () => Promise.resolve([dnsAnswer(dnsPacket.encode({ type: "response", answers: [{ type: "a", name: "a.rig", data: "1.2.3.4" }] }))]) },
    { detail: "a name with the dot of the root", expected: ["a.rig 1.2.3.4"], call: () => Promise.resolve([dnsAnswer(dnsPacket.encode({ type: "response", answers: [{ type: "A", name: "a.rig.", data: "1.2.3.4" }] }))]) },
  ]),
  sweepTarget(
    "engine.io-client",
    "spec-forms",
    formCases("form", [["", '{"sid":"s","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":100}', "open s"], ["", '{ "maxPayload" : 100, "pingTimeout" : 2e4, "pingInterval" : 2.5E4, "upgrades" : [ ], "sid" : "\\u0073" }', "open s"], ["", '{"sid":"s","upgrades":[],"pingInterval":25000,"pingTimeout":20000}', "open s"], ["", '{"sid":"s","upgrades":["unknown"],"pingInterval":25000,"pingTimeout":20000,"maxPayload":100,"more":1}', "open s"]], engineOpen),
  ),
  sweepTarget("hls.js", "spec-forms", [
    ...formCases("form", [["", "#EXTINF:6.000,\n#EXT-X-BYTERANGE:10@0\ns.ts\n", "6 0-10 s.ts"], ["", "#EXTINF:6,\r\n#EXT-X-BYTERANGE:10@0\r\ns.ts\r\n", "6 0-10 s.ts"], ["", "#EXTINF:6,a title, b\n#EXT-X-BYTERANGE:10@0\ns.ts\n", "6 0-10 s.ts"], ["", "# a note\n\n#EXT-X-BYTERANGE:10@0\n#EXTINF:6,\n\ns.ts\n", "6 0-10 s.ts"], ["", "#EXTINF:6,\n#EXT-X-BYTERANGE:5@0\ns.ts\n#EXTINF:6,\n#EXT-X-BYTERANGE:10\ns.ts\n", "6 5-15 s.ts"]], segment),
    ...formCases("form", [["", "0x0000000000000000000000000000001f", "0000000000000000000000000000001f"], ["0X1F", "0X0000000000000000000000000000001F", "0000000000000000000000000000001f"]], segmentIv, { field: "number literal" }),
  ]),
  sweepTarget("mqtt", "spec-forms", [
    { detail: "control: no properties", control: true, expected: ['"t a"'], call: () => valueOf(() => mqttForm([])) },
    { detail: "two properties in one order", expected: ['"t a"'], call: () => valueOf(() => mqttForm([0x21, 0, 10, 0x25, 1])) },
    { detail: "two properties in the other order", expected: ['"t a"'], call: () => valueOf(() => mqttForm([0x25, 1, 0x21, 0, 10])) },
    { detail: "two user properties with one name", expected: ['"t a"'], call: () => valueOf(() => mqttForm([0x26, 0, 1, 97, 0, 1, 98, 0x26, 0, 1, 97, 0, 1, 99])) },
    { dims: { form: "Application/GraphQL-Response+JSON" }, detail: "the scheme of the URL in upper case", expected: ['"t a"'], call: () => valueOf(() => mqttForm([], "WS")) },
  ]),
  sweepTarget("tus-js-client", "spec-forms", formCases("form", [["", "/files/1", "/files/1"], ["", "1", "/files/1"], ["", "../b/1?a=b", "/b/1?a=b"], ["", "?id=1", "/files/?id=1"]], tusLocation)),
];

// ---------------------------------------------------------------------------------------------------------------------
// C028

/** The faults that a structured value gives in a text: the default text of an object, of an array and of a function. */
const TEMPLATE = /\[object |=>|function|(?:^|[^"[\d])1,2(?:$|[^\]\d])/;

/** The structured values of the class. */
const STRUCTURED: readonly (readonly [string, unknown])[] = [["object", { a: 1 }], ["array", [1, 2]], ["function", (): number => 1]];

/** This function gives the text of `write`: the client refuses the value, or the peer gets a text with a default text in it. */
async function structured(write: () => Promise<string>): Promise<readonly string[]> {
  try {
    const text = await write();
    return [TEMPLATE.test(text) ? `the peer gets ${jsonText(text)}` : "no default text"];
  } catch {
    return ["no default text"];
  }
}

/** This function gives the cases of C028. A value goes to the peer in its documented encoding, or the client refuses it. */
const structuredCases = (slot: string, write: (value: unknown) => Promise<string>): readonly SweepCase[] => [
  { detail: "control: a text", control: true, expected: ["no default text"], call: () => structured(() => write("plain")) },
  ...STRUCTURED.map(([name, value]): SweepCase => ({ dims: { slot, value: name }, detail: `the value is one ${name}`, expected: ["no default text"], call: () => structured(() => write(value)) })),
];

/** This function exports one span whose name is `value`, and gives the bytes of the request as Latin-1 text. */
async function exportText(value: unknown): Promise<string> {
  const caller = clientOf(httpCallers, "@opentelemetry/exporter-trace-otlp-proto");
  const peer = await startRecorder(caller.reply);
  try {
    await caller.call({ base: peer.origin, value });
    const [first] = peer.requests;
    return `${String(first?.url)} ${Buffer.from(first?.bytes ?? []).toString("latin1")}`;
  } finally {
    await peer.close();
  }
}

/** The targets of C028 of the formats that are not JSON. */
export const structuredFormTargets: readonly ValueTarget[] = [
  sweepTarget("@opentelemetry/exporter-trace-otlp-proto", "structured-forms", structuredCases("invoke argument", exportText)),
  sweepTarget("dns-packet", "structured-forms", structuredCases("invoke argument", (value) => Promise.resolve(Buffer.from(dnsPacket.encode({ type: "response", answers: [{ type: "TXT", name: "a", data: value }] })).toString("latin1")))),
];

// ---------------------------------------------------------------------------------------------------------------------
// C031

/** This function sends three messages with an ack on a Realtime channel. The peer answers the first `missing` later than the others, with an error. */
const realtimeReplies = (shuffled: boolean): Promise<readonly string[]> => {
  const waiting: (() => void)[] = [];
  let sends = 0;
  return withPushes(
    {
      answer: (frame, out) => {
        if (frame[0] !== 3) {
          const [join, ref, topic] = JSON.parse(frame.toString("utf8")) as readonly string[];
          return out.send(JSON.stringify([join, ref, topic, "phx_reply", { status: "ok", response: {} }]));
        }
        const [join = 0, ref = 0] = [frame[1], frame[2]];
        const status = (sends += 1) === 2 ? "error" : "ok";
        waiting.push(() => out.send(JSON.stringify([frame.toString("utf8", 7, 7 + join), frame.toString("utf8", 7 + join, 7 + join + ref), userPush(frame).topic, "phx_reply", { status, response: {} }])));
        if (waiting.length < 3) return;
        for (const run of shuffled ? [waiting[2], waiting[0], waiting[1]] : waiting) run?.();
      },
    },
    async (peer) => {
      const client = new RealtimeClient(`${peer.wsOrigin}/socket`, { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor });
      const channel = client.channel("room", { config: { broadcast: { ack: true } } });
      let joined = false;
      channel.subscribe((status) => (joined = status === "SUBSCRIBED"));
      try {
        await until("the join", () => joined, OPEN_MS);
        return [(await Promise.all([1, 2, 3].map((value) => channel.send({ type: "broadcast", event: "rig", payload: { value } })))).join(",")];
      } finally {
        await client.disconnect();
      }
    },
  );
};

/** This function subscribes to two private channels of Pusher. The endpoint answers the second request before the first one. */
async function pusherAuthorizations(names: readonly string[]): Promise<readonly string[]> {
  const endpoint = await startRecorder(({ body }) => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ auth: `rig-key:${new URLSearchParams(body).get("channel_name") ?? ""}` }) }), "reply", names.length);
  const subscribed: string[] = [];
  try {
    return await withPushes(
      {
        greet: (out) => out.send(JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) })),
        answer: (frame) => {
          const { event, data } = JSON.parse(frame.toString("utf8")) as { readonly event: string; readonly data: { readonly channel?: string; readonly auth?: string } };
          if (event === "pusher:subscribe") subscribed.push(`${String(data.channel)} ${String(data.auth)}`);
        },
      },
      async (peer) => {
        const { hostname, port } = new URL(peer.origin);
        const client = new Pusher("rig-key", { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false, channelAuthorization: { transport: "ajax", endpoint: `${endpoint.origin}/auth` } });
        for (const name of names) client.subscribe(name);
        await waitAtMost(() => subscribed.length >= names.length, OPEN_MS);
        client.disconnect();
        return subscribed.toSorted();
      },
    );
  } finally {
    await endpoint.close();
  }
}

/** The targets of C031 of the two channel clients. */
export const channelReplyTargets: readonly ValueTarget[] = [
  sweepTarget("@supabase/realtime-js", "channel-replies", [
    { dims: { batch: "3" }, detail: "control: the acks come in the order of the sends", control: true, expected: ["ok,error,ok"], call: () => realtimeReplies(false) },
    { dims: { batch: "3" }, detail: "the acks come in a different order", expected: ["ok,error,ok"], call: () => realtimeReplies(true) },
  ]),
  sweepTarget("pusher-js", "channel-replies", [
    { detail: "control: one authorization", control: true, expected: ["private-a rig-key:private-a"], call: () => pusherAuthorizations(["private-a"]) },
    { dims: { batch: "2" }, detail: "two authorizations, and the second one comes first", expected: ["private-a rig-key:private-a", "private-b rig-key:private-b"], call: () => pusherAuthorizations(["private-a", "private-b"]) },
  ]),
];
