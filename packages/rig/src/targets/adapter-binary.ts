/**
 * The adapters of the binary codecs. A codec makes the bytes of a text and reads a text from bytes, with no peer. Thus a
 * sweep can cut the bytes, move them to an offset, or compare them with the bytes of the specification.
 */
import { createRequire } from "node:module";
import { fromBinary, toBinary, create } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { deserialize, serialize } from "bson";
import { AbiCoder } from "ethers";
import { pack, unpack } from "msgpackr";
import protobuf from "protobufjs";
import { decodeAbiParameters, encodeAbiParameters, hexToBytes } from "viem";
import type { EchoAdapter } from "./adapter.ts";

/** One codec of the rig: a text in one message. */
export interface TextCodec {
  readonly package: string;
  readonly encode: (text: string) => Uint8Array;
  readonly decode: (bytes: Uint8Array) => unknown;
}

/** The part of `dns-packet` that the codec uses. The package publishes no types. */
interface DnsPacket {
  encode(packet: object): Uint8Array;
  decode(bytes: Uint8Array): { readonly answers?: readonly { readonly type: string; readonly data?: string | Uint8Array | readonly Uint8Array[] }[] };
}

const dnsPacket = createRequire(import.meta.url)("dns-packet") as DnsPacket;

/** The message of `protobufjs` with one text. */
const { root } = protobuf.parse('syntax = "proto3"; message Rig { string s = 1; }');

/** The type of the message `Rig`. */
const rigType = root.lookupType("Rig");

/** The codecs of the rig, in the order of their names. */
export const textCodecs: readonly TextCodec[] = [
  { package: "@bufbuild/protobuf", encode: (value) => toBinary(StringValueSchema, create(StringValueSchema, { value })), decode: (bytes) => fromBinary(StringValueSchema, bytes).value },
  { package: "@msgpack/msgpack", encode: (value) => msgpackEncode({ value }), decode: (bytes) => (msgpackDecode(bytes) as { readonly value?: unknown }).value },
  { package: "apache-arrow", encode: (value) => tableToIPC(tableFromArrays({ value: [value] })), decode: (bytes) => tableFromIPC(bytes).getChild("value")?.get(0) as unknown },
  { package: "bson", encode: (value) => serialize({ value }), decode: (bytes) => deserialize(bytes)["value"] as unknown },
  {
    package: "dns-packet",
    encode: (value) => dnsPacket.encode({ type: "response", id: 1, answers: [{ type: "TXT", name: "rig.example", ttl: 1, data: [value] }] }),
    decode: (bytes) => {
      const answer = dnsPacket.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)).answers?.[0];
      const data = answer?.type === "TXT" ? answer.data : undefined;
      return Buffer.concat([data ?? []].flat().map((one) => Buffer.from(one))).toString("utf8");
    },
  },
  { package: "ethers", encode: (value) => hexToBytes(AbiCoder.defaultAbiCoder().encode(["string"], [value]) as `0x${string}`), decode: (bytes) => AbiCoder.defaultAbiCoder().decode(["string"], bytes)[0] as unknown },
  { package: "msgpackr", encode: (value) => pack({ value }), decode: (bytes) => (unpack(bytes) as { readonly value?: unknown }).value },
  { package: "protobufjs", encode: (value) => rigType.encode(rigType.create({ s: value })).finish(), decode: (bytes) => (rigType.decode(bytes) as unknown as { readonly s?: unknown }).s },
  { package: "viem", encode: (value) => hexToBytes(encodeAbiParameters([{ type: "string" }], [value])), decode: (bytes) => decodeAbiParameters([{ type: "string" }], bytes)[0] },
];

/** The adapters of the binary codecs. The echo of a codec is its decode after its encode. */
export const binaryAdapters: readonly EchoAdapter[] = textCodecs.map(
  (codec): EchoAdapter => ({
    package: codec.package,
    via: "codec",
    carries: "text",
    matched: false,
    json: false,
    open: () => {
      const sent: Uint8Array[] = [];
      return Promise.resolve({
        echo: (value) => {
          const bytes = codec.encode(value as string);
          sent.push(bytes);
          return Promise.resolve(codec.decode(bytes));
        },
        sent,
        stop: () => Promise.resolve(),
      });
    },
  }),
);
