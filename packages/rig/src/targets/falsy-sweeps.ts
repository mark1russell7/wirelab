/**
 * The sweep of C043 on more clients. The values 0, `false`, an empty text and `null` keep their meaning in an option, in
 * the data and in a result. The oracle is the documented result of the value.
 */
import { createRequire } from "node:module";
import { ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { create, fromBinary, fromJson, toBinary, toJson } from "@bufbuild/protobuf";
import { FieldDescriptorProtoSchema, StringValueSchema } from "@bufbuild/protobuf/wkt";
import { Client as GrpcClient, credentials, Metadata, type CallOptions } from "@grpc/grpc-js";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { AwsClient } from "aws4fetch";
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { Upload, type UploadOptions } from "tus-js-client";
import { startGrpcPeer } from "./adapter-length-prefixed.ts";
import { stringValue } from "./connect-web.ts";
import { fieldValues, httpCallers, oneSpan, startRecorder, type PeerReply, type RecordedRequest } from "./http-callers.ts";
import { s3Client } from "./option-sweeps.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";

/** The slot of a value: a value of the dimension `slot` of the class. */
type Slot = "option" | "event data" | "result";

/** The falsy value of a case: a value of the dimension `value` of the class. */
type Falsy = "null" | "0" | "false" | "''";

/** This function gives one case of a falsy value. */
const falsy = (slot: Slot, value: Falsy, detail: string, expected: string, call: () => Promise<string>): SweepCase => ({ dims: { slot, value }, detail: `${detail} is ${value}`, expected: [expected], call: async () => [await call()] });

/** This function gives the control of a target: a value that is not falsy. */
const truthy = (detail: string, expected: string, call: () => Promise<string>): SweepCase => ({ detail: `control: ${detail}`, control: true, expected: [expected], call: async () => [await call()] });

/** This function makes `call` on a peer with the reply `reply`, and reads the requests. */
async function onPeer(reply: PeerReply | ((request: RecordedRequest) => PeerReply), call: (origin: string) => Promise<unknown>, read: (requests: readonly RecordedRequest[], result: unknown) => string): Promise<string> {
  const peer = await startRecorder(reply);
  try {
    const result = await call(peer.origin);
    return read(peer.requests, result);
  } finally {
    await peer.close();
  }
}

/** This function gives the query field `name` of the first request. */
const queryOf = (name: string) => ([first]: readonly RecordedRequest[]): string => jsonText(new URL(first?.url ?? "/", "http://rig.example").searchParams.get(name));

/** This function gives the reply of a list with the elements `elements`. */
const listReply = (elements: string): PeerReply => ({ status: 200, headers: { "Content-Type": "application/xml" }, body: `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>rig</Name>${elements}</ListBucketResult>` });

/** This function gives one query field of a list with the input `input`. */
const listQuery = (name: string, input: object): Promise<string> => onPeer(listReply(""), (origin) => s3Client(origin).send(new ListObjectsV2Command({ Bucket: "rig", ...input })), queryOf(name));

/** This function gives one field of the result of a list whose reply has the elements `elements`. */
const listResult = (name: string, elements: string): Promise<string> => onPeer(listReply(elements), (origin) => s3Client(origin).send(new ListObjectsV2Command({ Bucket: "rig" })), (_requests, result) => jsonText((result as Readonly<Record<string, unknown>>)[name]));

/** This function gives one header of a put with the input `input`. */
const putHeader = (name: string, input: object): Promise<string> =>
  onPeer({ status: 200, headers: {}, body: "" }, (origin) => s3Client(origin).send(new PutObjectCommand({ Bucket: "rig", Key: "a", ...input })), ([first]) => (first === undefined ? "no request" : jsonText(fieldValues(first, name)[0])));

/** This function gives the JSON of a field descriptor after its binary form. The fields of the message have explicit presence. */
const descriptorJson = (init: Parameters<typeof create<typeof FieldDescriptorProtoSchema>>[1]): Promise<string> =>
  Promise.resolve(jsonText(toJson(FieldDescriptorProtoSchema, fromBinary(FieldDescriptorProtoSchema, toBinary(FieldDescriptorProtoSchema, create(FieldDescriptorProtoSchema, init))))));

/** This function gives the JSON of a field descriptor that comes from JSON. */
const jsonJson = (json: Parameters<typeof fromJson>[1]): Promise<string> => Promise.resolve(jsonText(toJson(FieldDescriptorProtoSchema, fromJson(FieldDescriptorProtoSchema, json))));

/** This function gives the result of a gRPC call that sends the text `value`, and the field `x-rig` that the peer got. */
async function grpcCall(value: string, options: CallOptions = {}, field = "1"): Promise<string> {
  const peer = await startGrpcPeer(({ body }) => ({ body }));
  const client = new GrpcClient(peer.authority, credentials.createInsecure());
  const metadata = new Metadata();
  metadata.set("x-rig", field);
  try {
    const result = await new Promise<string>((resolve) => {
      const encode = (text: string): Buffer => Buffer.from(stringValue(text));
      const decode = (bytes: Buffer): string => fromBinary(StringValueSchema, bytes).value;
      client.makeUnaryRequest("/rig.Echo/Unary", encode, decode, value, metadata, options, (error, reply) => resolve(error === null ? jsonText(reply) : `code ${String(error.code)}`));
    });
    return `${result} ${jsonText(peer.calls[0]?.headers["x-rig"])}`;
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function gives the bytes of the attribute `rig` of an exported span, as hexadecimal text. */
async function spanAttribute(value: string | number | boolean): Promise<string> {
  const span = Object.create(oneSpan("rig"), { attributes: { value: { rig: value }, enumerable: true } }) as ReturnType<typeof oneSpan>;
  return onPeer({ status: 200, headers: {}, body: "" }, async (url) => {
    const exporter = new OTLPTraceExporter({ url });
    await new Promise((resolve) => exporter.export([span], resolve));
    await exporter.shutdown();
  }, ([first]) => {
    const hex = Buffer.from(first?.bytes ?? []).toString("hex");
    // The key `rig` is the field 1 of the attribute. The field 2 has the value.
    const at = hex.lastIndexOf("0a03726967");
    return at < 0 ? "no attribute" : hex.slice(at + 10, at + 10 + 4 + 2 * Number.parseInt(hex.slice(at + 12, at + 14), 16));
  });
}

/** This function gives the count of the requests of `aws4fetch` with the options `options`, when each reply has the status 503. */
const awsAttempts = (options: object): Promise<string> =>
  onPeer({ status: 503, headers: {}, body: "" }, (origin) => new AwsClient({ accessKeyId: "id", secretAccessKey: "secret", service: "s3", region: "us-east-1", ...options }).fetch(`${origin}/a`), (requests) => `requests ${String(requests.length)}`);

/** The part of `dns-packet` that the cases use. The package has no declarations. */
const dnsPacket = createRequire(import.meta.url)("dns-packet") as { encode(message: object): Buffer; decode(bytes: Buffer): { readonly id: number; readonly answers: readonly { readonly ttl?: number; readonly data?: unknown }[]; readonly additionals: readonly { readonly udpPayloadSize?: number }[] } };

/** This function gives the first answer of a DNS message after its binary form. */
const answerOf = (record: object): Promise<string> => {
  const [first] = dnsPacket.decode(dnsPacket.encode({ type: "response", id: 0, answers: [{ name: "a", ...record }] })).answers;
  return Promise.resolve(`${String(first?.ttl)} ${jsonText(first?.data instanceof Uint8Array || Array.isArray(first?.data) ? String(first.data) : first?.data)}`);
};

/** This function reads one playlist with the lines `lines`. */
const playlist = (lines: string): ReturnType<typeof M3U8Parser.parseLevelPlaylist> => M3U8Parser.parseLevelPlaylist(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n${lines}\n#EXT-X-ENDLIST\n`, "https://media.example/live/index.m3u8", 0, PlaylistLevelType.MAIN, 0, null);

/** This function gives the requests of an upload, and its end. */
const uploadOf = (data: string, options: Partial<UploadOptions>, read: (requests: readonly RecordedRequest[]) => string, reply = httpCallers.find((one) => one.package === "tus-js-client")?.reply): Promise<string> =>
  onPeer(
    reply ?? { status: 201, headers: {}, body: "" },
    (endpoint) => new Promise<string>((resolve) => new Upload(Buffer.from(data), { endpoint, retryDelays: null, ...options, onSuccess: () => resolve("success"), onError: () => resolve("error") }).start()),
    (requests, end) => `${read(requests)} ${String(end)}`,
  );

/** This function gives the length and the metadata of the first request of an upload. */
const uploadHeaders = ([first]: readonly RecordedRequest[]): string => (first === undefined ? "no request" : `${first.method} ${fieldValues(first, "upload-length").join(",")} ${jsonText(fieldValues(first, "upload-metadata")[0])}`);

/** The reply of a peer that has a fault. */
const FAULT: PeerReply = { status: 500, headers: {}, body: "" };

/** The targets of C043: a falsy value keeps its meaning. */
export const falsyOptionTargets: readonly ValueTarget[] = [
  sweepTarget("@aws-sdk/client-s3", "falsy-values", [
    truthy("the option MaxKeys is 1", '"1"', () => listQuery("max-keys", { MaxKeys: 1 })),
    falsy("option", "0", "the option MaxKeys", '"0"', () => listQuery("max-keys", { MaxKeys: 0 })),
    falsy("option", "''", "the option Prefix", '""', () => listQuery("prefix", { Prefix: "" })),
    falsy("option", "''", "the option Delimiter", '""', () => listQuery("delimiter", { Delimiter: "" })),
    falsy("event data", "''", "the body of a put", '"0"', () => putHeader("content-length", { Body: "" })),
    falsy("event data", "''", "a value of the metadata", '""', () => putHeader("x-amz-meta-a", { Body: "a", Metadata: { a: "" } })),
    falsy("result", "0", "the element MaxKeys of a reply", "0", () => listResult("MaxKeys", "<MaxKeys>0</MaxKeys>")),
    falsy("result", "0", "the element KeyCount of a reply", "0", () => listResult("KeyCount", "<KeyCount>0</KeyCount>")),
    falsy("result", "false", "the element IsTruncated of a reply", "false", () => listResult("IsTruncated", "<IsTruncated>false</IsTruncated>")),
    falsy("result", "''", "the element Prefix of a reply", '""', () => listResult("Prefix", "<Prefix></Prefix>")),
  ]),
  sweepTarget("@bufbuild/protobuf", "falsy-values", [
    truthy("the default value is a", '{"defaultValue":"a"}', () => descriptorJson({ defaultValue: "a" })),
    falsy("event data", "''", "the default value", '{"defaultValue":""}', () => descriptorJson({ defaultValue: "" })),
    falsy("event data", "0", "the index of the oneof", '{"oneofIndex":0}', () => descriptorJson({ oneofIndex: 0 })),
    falsy("event data", "false", "the option deprecated", '{"options":{"deprecated":false}}', () => descriptorJson({ options: { deprecated: false } })),
    falsy("event data", "false", "the option deprecated in JSON", '{"options":{"deprecated":false}}', () => jsonJson({ options: { deprecated: false } })),
    falsy("event data", "0", "the index of the oneof in JSON", '{"oneofIndex":0}', () => jsonJson({ oneofIndex: 0 })),
    falsy("event data", "null", "the default value in JSON", "{}", () => jsonJson({ defaultValue: null })),
  ]),
  sweepTarget("@grpc/grpc-js", "falsy-values", [
    truthy("a text and a field", '"a" "1"', () => grpcCall("a")),
    falsy("result", "''", "the text of the message", '"" "1"', () => grpcCall("")),
    falsy("option", "''", "a field of the metadata", '"a" ""', () => grpcCall("a", {}, "")),
    // The deadline is a time since 1970, so 0 is in the past.
    falsy("option", "0", "the deadline", "code 4 undefined", () => grpcCall("a", { deadline: 0 })),
  ]),
  sweepTarget("@opentelemetry/exporter-trace-otlp-proto", "falsy-values", [
    truthy("an attribute is 1", "12021801", () => spanAttribute(1)),
    falsy("event data", "0", "an attribute", "12021800", () => spanAttribute(0)),
    falsy("event data", "false", "an attribute", "12021000", () => spanAttribute(false)),
    falsy("event data", "''", "an attribute", "12020a00", () => spanAttribute("")),
  ]),
  sweepTarget("aws4fetch", "falsy-values", [
    truthy("the option retries is 2", "requests 3", () => awsAttempts({ retries: 2, initRetryMs: 1 })),
    falsy("option", "0", "the option retries", "requests 1", () => awsAttempts({ retries: 0 })),
    falsy("option", "0", "the option initRetryMs", "requests 3", () => awsAttempts({ retries: 2, initRetryMs: 0 })),
  ]),
  sweepTarget("dns-packet", "falsy-values", [
    truthy("an answer with a time to live", '60 "1.2.3.4"', () => answerOf({ type: "A", ttl: 60, data: "1.2.3.4" })),
    falsy("event data", "0", "the time to live", '0 "1.2.3.4"', () => answerOf({ type: "A", ttl: 0, data: "1.2.3.4" })),
    falsy("event data", "0", "the preference of an MX record", '1 {"preference":0,"exchange":"b"}', () => answerOf({ type: "MX", ttl: 1, data: { preference: 0, exchange: "b" } })),
    falsy("event data", "0", "each number of an SRV record", '1 {"priority":0,"weight":0,"port":0,"target":"b"}', () => answerOf({ type: "SRV", ttl: 1, data: { priority: 0, weight: 0, port: 0, target: "b" } })),
    falsy("event data", "''", "the text of a TXT record", '1 ""', () => answerOf({ type: "TXT", ttl: 1, data: "" })),
    falsy("option", "0", "the option udpPayloadSize", "0", () => Promise.resolve(String(dnsPacket.decode(dnsPacket.encode({ type: "query", additionals: [{ type: "OPT", name: ".", udpPayloadSize: 0, flags: 0, options: [] }] })).additionals[0]?.udpPayloadSize))),
  ]),
  sweepTarget("hls.js", "falsy-values", [
    truthy("a duration of 6 s and a range at 5", "6 [5,10] 3", () => Promise.resolve(((details) => `${String(details.fragments[0]?.duration)} ${jsonText(details.fragments[0]?.byteRange)} ${String(details.fragments[0]?.sn)}`)(playlist("#EXT-X-MEDIA-SEQUENCE:3\n#EXTINF:6,\n#EXT-X-BYTERANGE:5@5\ns.ts")))),
    falsy("event data", "0", "the duration of a segment", "0", () => Promise.resolve(String(playlist("#EXTINF:0,\ns.ts\n#EXTINF:6,\nt.ts").fragments[0]?.duration))),
    falsy("event data", "0", "the start of a byte range", "[0,5]", () => Promise.resolve(jsonText(playlist("#EXTINF:6,\n#EXT-X-BYTERANGE:5@5\ns.ts\n#EXTINF:6,\n#EXT-X-BYTERANGE:5@0\ns.ts").fragments[1]?.byteRange))),
    falsy("event data", "0", "the media sequence", "0 0", () => Promise.resolve(((details) => `${String(details.startSN)} ${String(details.fragments[0]?.sn)}`)(playlist("#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6,\ns.ts")))),
    falsy("event data", "0", "the time of the start", "0", () => Promise.resolve(jsonText(playlist("#EXT-X-START:TIME-OFFSET=0\n#EXTINF:6,\ns.ts").startTimeOffset))),
    falsy("event data", "''", "the value of a variable", '"https://media.example/live/s.ts"', () => Promise.resolve(jsonText(playlist('#EXT-X-DEFINE:NAME="v",VALUE=""\n#EXTINF:6,\n{$v}s.ts').fragments[0]?.url))),
  ]),
  sweepTarget("tus-js-client", "falsy-values", [
    truthy("a file of three bytes", 'POST 3 "a YQ==" success', () => uploadOf("rig", { uploadDataDuringCreation: true, metadata: { a: "a" } }, uploadHeaders)),
    falsy("event data", "0", "the size of the file", 'POST 0 "a YQ==" success', () => uploadOf("", { metadata: { a: "a" } }, uploadHeaders)),
    // The protocol lets a client leave out the space before an empty value.
    falsy("option", "''", "a value of the metadata", 'POST 3 "a" success', () => uploadOf("rig", { uploadDataDuringCreation: true, metadata: { a: "" } }, uploadHeaders)),
    falsy("option", "null", "the option retryDelays", "1 error", () => uploadOf("a", { retryDelays: null }, ({ length }) => String(length), FAULT)),
    falsy("option", "0", "the first retry delay", "2 error", () => uploadOf("a", { retryDelays: [0] }, ({ length }) => String(length), FAULT)),
  ]),
];
