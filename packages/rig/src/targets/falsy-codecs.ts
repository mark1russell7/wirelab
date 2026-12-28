/**
 * The codec targets of C043: a falsy value in a record. Each case encodes the record and decodes it. The value of the
 * result is the value of the input. The record of `protobufjs` has fields with presence, so a default is on the wire.
 */
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { createBirpc } from "birpc";
import { deserialize, serialize } from "bson";
import { pack, unpack } from "msgpackr";
import protobuf from "protobufjs";
import { falsyName, sweepTarget, jsonText, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";

/** A falsy value of a record. */
type Falsy = "" | 0 | false | null;

/** One codec: the round trip of a record, and the falsy values that its records can hold. */
interface FalsyCodec {
  readonly package: string;
  readonly values: readonly Falsy[];
  readonly roundTrip: (value: unknown) => unknown;
}

/** Each falsy value of a JSON-like record. */
const EACH: readonly Falsy[] = ["", 0, false, null];

/** The messages of `protobufjs`: each field has presence, by the keyword `optional`. */
const { root } = protobuf.parse('syntax = "proto3"; message Rig { optional string s = 1; optional int32 n = 2; optional bool b = 3; }');

/** The field of `Rig` for the type of a value. */
const RIG_FIELD: Readonly<Record<string, string>> = { string: "s", number: "n", boolean: "b" };

/** The codecs, in the order of their names. */
const codecs: readonly FalsyCodec[] = [
  { package: "@msgpack/msgpack", values: EACH, roundTrip: (value) => (msgpackDecode(msgpackEncode({ value })) as { readonly value?: unknown }).value },
  {
    package: "apache-arrow",
    // A column has one type. A second row gives the type to the column of a falsy value.
    values: ["", 0, false],
    roundTrip: (value) => {
      const other = value === "" || typeof value === "string" ? "b" : typeof value === "number" ? 7 : true;
      const table = tableFromIPC(tableToIPC(tableFromArrays({ value: [value, other] as string[] })));
      return table.getChild("value")?.get(0) as unknown;
    },
  },
  { package: "bson", values: EACH, roundTrip: (value) => deserialize(serialize({ value }))["value"] as unknown },
  { package: "msgpackr", values: EACH, roundTrip: (value) => (unpack(pack({ value })) as { readonly value?: unknown }).value },
  {
    package: "protobufjs",
    values: ["", 0, false],
    roundTrip: (value) => {
      const type = root.lookupType("Rig");
      const field = RIG_FIELD[typeof value] ?? "s";
      const message = type.decode(type.encode(type.fromObject({ [field]: value })).finish());
      // The prototype of a message has the default of each field. An own field was on the wire.
      return Object.hasOwn(message, field) ? (message as unknown as Readonly<Record<string, unknown>>)[field] : undefined;
    },
  },
];

/** The functions of the `birpc` peer. */
interface PeerFunctions {
  echo(value: unknown): unknown;
}

/** This function calls `echo` of a `birpc` peer over a channel in memory with `value`. It gives the argument and the result. */
async function birpcEcho(value: unknown): Promise<readonly string[]> {
  const listeners: ((data: string) => void)[] = [];
  const side = (own: number): { post: (data: string) => void; on: (fn: (data: string) => void) => void; serialize: (value: unknown) => string; deserialize: (text: string) => unknown } => ({
    post: (data) => queueMicrotask(() => listeners[1 - own]?.(data)),
    on: (fn) => (listeners[own] = fn),
    serialize: (one) => JSON.stringify(one),
    deserialize: (text) => JSON.parse(text) as unknown,
  });
  let argument: unknown;
  createBirpc<object, PeerFunctions>(
    {
      echo: (one) => {
        argument = one;
        return one;
      },
    },
    side(0),
  );
  const client = createBirpc<PeerFunctions, object>({}, side(1));
  const result = await client.echo(value);
  return [`argument ${jsonText(argument)}`, `result ${jsonText(result)}`];
}

/** This function gives the cases of `call`: a control with a text, and one case for each falsy value. */
const casesOf = (slot: string, values: readonly Falsy[], call: (value: unknown) => Promise<readonly string[]>, expected: (value: unknown) => readonly string[]): SweepCase[] => [
  { dims: { slot }, detail: "control: the value a", control: true, expected: expected("a"), call: () => call("a") },
  ...values.map((value): SweepCase => ({ dims: { slot, value: falsyName(value) }, detail: `the value ${falsyName(value)}`, expected: expected(value), call: () => call(value) })),
];

/** The codec targets of C043. */
export const falsyCodecTargets: readonly ValueTarget[] = [
  ...codecs.map((codec) => sweepTarget(codec.package, "falsy-fields", casesOf("serializer", codec.values, async (value) => [`value ${jsonText(codec.roundTrip(value))}`], (value) => [`value ${jsonText(value)}`]))),
  sweepTarget("birpc", "falsy-results", casesOf("result", EACH, birpcEcho, (value) => [`argument ${jsonText(value)}`, `result ${jsonText(value)}`])),
];
