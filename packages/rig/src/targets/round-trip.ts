/**
 * The round-trip targets of C024: an encode and a decode in memory, or two equal paths of one codec. Each case gives
 * the value of the reference. The reference is the value before the encode or the size that `serialize` writes. It is
 * also the UTF-8 bytes of a `.proto` default, the result of the byte path, or the query text of the caller.
 */
import { calculateObjectSize, deserialize, serialize } from "bson";
import { GraphQLClient } from "graphql-request";
import { Packr } from "msgpackr";
import protobuf from "protobufjs";
import { hexToBytes, toHex, trim, type Hex } from "viem";
import { outcomeOf } from "../outcome.ts";
import { BSON } from "./bson.ts";
import { MSGPACKR } from "./msgpackr.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** This function gives a case whose call gives its values at once, or throws. */
function caseOf(dims: Readonly<Record<string, string>>, detail: string, expected: readonly string[], call: () => readonly string[], control = false): ValueCase {
  return { dims, detail, ...(control ? { control: true } : {}), expected, run: () => outcomeOf(() => Promise.resolve(call()), LIMIT_MS) };
}

/** This function gives the hex text of bytes, with a space between each byte. An empty list is the text `none`. */
const hexText = (bytes: Uint8Array): string => (bytes.length === 0 ? "none" : [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(" "));

/**
 * The regular expressions of the `bson` cases: each control has flags with a BSON option of the same letter (`i`, `m`).
 * The JS flag `s` (dotAll) is the BSON option `s`, so its round trip keeps it.
 */
const REGEXES = [
  { source: /a/i, control: true },
  { source: /a/im, control: true },
  { source: /a/s, control: false },
  { source: /a/ims, control: false },
] as const;

/** The values of the size cases of `bson`: a Uint8Array and a Buffer are the controls. */
const BINARY_VALUES: readonly { readonly word: string; readonly name: string; readonly make: () => unknown; readonly control: boolean }[] = [
  { word: "typed array", name: "Uint8Array", make: () => new Uint8Array([1, 2, 3]), control: true },
  { word: "typed array", name: "Buffer", make: () => Buffer.from([1, 2, 3]), control: true },
  { word: "typed array", name: "Uint16Array", make: () => new Uint16Array([1, 2]), control: false },
  { word: "typed array", name: "Float64Array", make: () => new Float64Array([1]), control: false },
  { word: "DataView", name: "DataView", make: () => new DataView(new ArrayBuffer(3)), control: false },
  { word: "ArrayBuffer", name: "ArrayBuffer", make: () => new ArrayBuffer(3), control: false },
];

/**
 * The target `bson/round-trip`. A regular expression comes back with its flags. `calculateObjectSize` gives the size
 * that `serialize` writes, for each binary value.
 */
export const bsonRoundTripTarget: ValueTarget = {
  id: "bson/round-trip",
  ...BSON,
  cases: [
    ...REGEXES.map((one) =>
      caseOf({ value: "regex flags" }, `regex flags | /a/${one.source.flags}, serialize then deserialize`, [`flags ${one.source.flags}`], () => {
        const back = deserialize(serialize({ r: one.source }))["r"] as unknown;
        if (!(back instanceof RegExp)) throw new TypeError("deserialize gave no RegExp.");
        return [`flags ${back.flags}`];
      }, one.control),
    ),
    ...BINARY_VALUES.map((one) =>
      caseOf({ value: one.word }, `${one.word} | ${one.name}, calculateObjectSize and serialize`, [`size ${String(serialize({ v: one.make() }).length)}`], () => [
        `size ${String(calculateObjectSize({ v: one.make() }))}`,
      ], one.control),
    ),
  ],
};

/** This function gives the values of a structured clone of a value that refers to itself: the kind and the identity. */
function selfValues(back: unknown, read: (value: object) => unknown): readonly string[] {
  if (typeof back !== "object" || back === null) throw new TypeError("unpack gave no object.");
  return [Array.isArray(back) ? "array" : "object", read(back) === back ? "refers to itself" : "a copy"];
}

/** The target `msgpackr/structured-clone`: with `structuredClone` and `useRecords: false`, a value that refers to itself comes back. */
export const msgpackrCloneTarget: ValueTarget = {
  id: "msgpackr/structured-clone",
  ...MSGPACKR,
  cases: [
    caseOf({ value: "self reference" }, "self reference | array, useRecords false", ["array", "refers to itself"], () => {
      const packr = new Packr({ structuredClone: true, useRecords: false });
      const value: unknown[] = [];
      value.push(value);
      return selfValues(packr.unpack(packr.pack(value)), (back) => (back as unknown[])[0]);
    }, true),
    caseOf({ value: "self reference" }, "self reference | object, useRecords true", ["object", "refers to itself"], () => {
      const packr = new Packr({ structuredClone: true });
      const value: Record<string, unknown> = {};
      value["self"] = value;
      return selfValues(packr.unpack(packr.pack(value)), (back) => (back as Record<string, unknown>)["self"]);
    }, true),
    caseOf({ value: "self reference" }, "self reference | object, useRecords false", ["object", "refers to itself"], () => {
      const packr = new Packr({ structuredClone: true, useRecords: false });
      const value: Record<string, unknown> = {};
      value["self"] = value;
      return selfValues(packr.unpack(packr.pack(value)), (back) => (back as Record<string, unknown>)["self"]);
    }),
  ],
};

/** The defaults of the `protobufjs` cases. A text that is not valid base64 is a control: `protobufjs` writes its UTF-8 bytes. */
const DEFAULTS = [
  { text: "", control: true },
  { text: "hi!", control: true },
  { text: "a b", control: true },
  { text: "test", control: false },
  { text: "abcd", control: false },
] as const;

/**
 * The target `protobufjs/bytes-default`. A `.proto` default of a bytes field is a string literal, as in `protoc`, so
 * its value is the UTF-8 bytes of the text.
 */
export const protobufjsDefaultTarget: ValueTarget = {
  id: "protobufjs/bytes-default",
  package: "protobufjs",
  version: "8.8.1",
  cases: DEFAULTS.map((one) =>
    caseOf({ value: "string default of bytes" }, `string default of bytes | "${one.text}", parse then resolve`, [`bytes ${hexText(new TextEncoder().encode(one.text))}`], () => {
      const root = protobuf.parse(`syntax = "proto2"; message M { optional bytes b = 1 [default = "${one.text}"]; }`).root;
      const value: unknown = root.lookupType("M").fields["b"]?.resolve().defaultValue;
      if (!(value instanceof Uint8Array)) throw new TypeError("the default is not bytes.");
      return [`bytes ${hexText(value)}`];
    }, one.control),
  ),
};

/** The values of the `viem` cases: a hex value and the side of the trim. A trim of whole zero bytes is a control. */
const TRIMS: readonly { readonly hex: Hex; readonly dir: "left" | "right"; readonly control: boolean }[] = [
  { hex: "0x120000", dir: "right", control: true },
  { hex: "0x0010", dir: "left", control: true },
  { hex: "0x000120", dir: "left", control: true },
  { hex: "0x1020", dir: "right", control: false },
  { hex: "0x1230", dir: "right", control: false },
];

/** The target `viem/trim`. The trim of a hex value gives the hex of the trim of its bytes. */
export const viemTrimTarget: ValueTarget = {
  id: "viem/trim",
  package: "viem",
  version: "2.58.0",
  cases: TRIMS.map((one) =>
    caseOf({ path: "hex vs bytes" }, `hex vs bytes | ${one.hex} to the ${one.dir}, trim`, [`hex ${toHex(trim(hexToBytes(one.hex), { dir: one.dir }))}`], () => [
      `hex ${trim(one.hex, { dir: one.dir })}`,
    ], one.control),
  ),
};

/** The string arguments of the `graphql-request` cases. Each query has no comment and no extra space, so a correct cleaner keeps all of it. */
const ARGUMENTS = [
  { text: "plain tips", control: true },
  { text: "C# tips", control: false },
  { text: "a, b", control: false },
  { text: "a  b", control: false },
] as const;

/** This function gives the query of an argument: one field with one string argument. */
const queryOf = (text: string): string => `query { x(s: ${JSON.stringify(text)}) }`;

/**
 * The target `graphql-request/get`. With the method GET, the query in the URL is the query of the caller. A fetch in
 * memory reads the URL and gives a reply, so the case opens no socket.
 */
export const graphqlRequestGetTarget: ValueTarget = {
  id: "graphql-request/get",
  package: "graphql-request",
  version: "7.4.0",
  cases: ARGUMENTS.map((one) => ({
    dims: { value: "query text with # or ," },
    detail: `query text with # or , | ${JSON.stringify(one.text)}, method GET`,
    ...(one.control ? { control: true } : {}),
    expected: [`query ${queryOf(one.text)}`],
    run: () =>
      outcomeOf(async () => {
        let sent: string | null = null;
        const client = new GraphQLClient("http://rig.invalid/graphql", {
          method: "GET",
          fetch: (url: string | URL | Request) => {
            sent = new URL(url instanceof Request ? url.url : String(url)).searchParams.get("query");
            return Promise.resolve(new Response(JSON.stringify({ data: { x: 1 } }), { headers: { "content-type": "application/json" } }));
          },
        });
        await client.request(queryOf(one.text));
        return [`query ${sent ?? "none"}`];
      }, LIMIT_MS),
  })),
};

/** Each target of C024, in the order of the report. */
export const roundTripTargets: readonly ValueTarget[] = [bsonRoundTripTarget, msgpackrCloneTarget, protobufjsDefaultTarget, viemTrimTarget, graphqlRequestGetTarget];
