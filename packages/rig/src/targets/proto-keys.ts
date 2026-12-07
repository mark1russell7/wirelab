/**
 * The targets of C002: a wire key `__proto__` in a document of a peer. Each case decodes one document of the peer and
 * gives the own keys and the prototype of the decoded fields. The control of each path has the usual key `alice`.
 *
 * The bytes come from memory, or from a TCP peer on the route of `src/peer-route.ts`. At the rung `container`, the
 * fault proxy splits and delays the bytes of the peer. The reader decodes only after the end of the stream.
 */
import { connect } from "node:net";
import { DBRef, EJSON, deserialize, serialize } from "bson";
import { outcomeOf } from "../outcome.ts";
import { BSON } from "./bson.ts";
import { startRouteTcpPeer } from "./route-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The source of the bytes of a case: `memory`, or `wire` for the stream of a TCP peer on the route. */
export type ProtoKeyVia = "memory" | "wire";

/** The value of the key of a bad case, as a value of the catalog. */
type KeyValue = "object" | "null";

/** The JSON text of each value of a bad case. The object has one field, so a prototype that it sets is easy to see. */
const VALUE_JSON: Readonly<Record<KeyValue, string>> = { object: '{"isAdmin":true}', null: "null" };

/** The JavaScript value of each value of a bad case, for a BSON document. */
const VALUE_OF: Readonly<Record<KeyValue, unknown>> = { object: { isAdmin: true }, null: null };

/** The value of the control key `alice`. */
const CONTROL_VALUE = { name: "rig" };

/** This function gives the own keys and the prototype of `fields`, as the values of a case. */
export function fieldValues(fields: object): readonly string[] {
  const prototype: unknown = Object.getPrototypeOf(fields);
  const kind =
    prototype === Object.prototype
      ? "Object.prototype"
      : prototype === null
        ? "null"
        : `an object with the own keys ${Object.getOwnPropertyNames(prototype).join(" ")}`;
  return [`keys ${Object.getOwnPropertyNames(fields).join(" ")}`.trimEnd(), `prototype ${kind}`];
}

/** The values of fields with the one own key `key` and the prototype `Object.prototype`. */
const fieldsOf = (key: string): readonly string[] => [`keys ${key}`, "prototype Object.prototype"];

/**
 * This function starts a TCP peer on the route. The peer writes `bytes` on its connection, and then ends it. The
 * function connects to the peer and gives each byte that it read. The signal `signal` ends the socket at the time
 * limit of the case.
 */
export async function peerBytes(bytes: Uint8Array, signal: AbortSignal): Promise<Buffer> {
  const peer = await startRouteTcpPeer((socket) => socket.end(bytes));
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const pieces: Buffer[] = [];
      const socket = connect(peer.port, peer.host);
      const stop = (): void => {
        socket.destroy(new Error("The case passed its time limit."));
      };
      signal.addEventListener("abort", stop, { once: true });
      socket.on("data", (piece: Buffer) => pieces.push(piece));
      socket.on("end", () => resolve(Buffer.concat(pieces)));
      socket.on("error", reject);
      socket.on("close", () => signal.removeEventListener("abort", stop));
    });
  } finally {
    await peer.close();
  }
}

/** One decode path of `bson`: the bytes of the peer for a key and a value, and the fields of the decoded document. */
export interface DecodePath {
  /** The text of the path in the detail of a case. */
  readonly name: string;
  /** This function gives the bytes of the peer: a document with the key `key` and the value `value`. */
  bytes(key: string, value: KeyValue | "control"): Uint8Array;
  /** This function decodes `bytes` and gives the fields that hold the key of the peer. */
  fields(bytes: Uint8Array): object;
}

/** The JSON text of the value `value`. */
const jsonOf = (value: KeyValue | "control"): string => (value === "control" ? JSON.stringify(CONTROL_VALUE) : VALUE_JSON[value]);

/** The JavaScript value of the value `value`. */
const valueOf = (value: KeyValue | "control"): unknown => (value === "control" ? CONTROL_VALUE : VALUE_OF[value]);

/**
 * This function gives a plain object with each entry of `entries` as an own key. It defines each key, so a key
 * `__proto__` stays an own key and `serialize` writes it.
 */
function ownKeys(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  for (const [key, value] of entries) Object.defineProperty(document, key, { value, enumerable: true, configurable: true, writable: true });
  return document;
}

/** This function gives the decoded value `got` as a DBRef, or throws. */
function dbRefOf(got: unknown): DBRef {
  if (!(got instanceof DBRef)) throw new Error("The decoded field r is not a DBRef.");
  return got;
}

/** This function gives the field `r` of the decoded document `document`. */
const fieldR = (document: unknown): unknown => (document as { readonly r?: unknown }).r;

/** The paths of the cases. A DBRef is a document with `$ref` and `$id`. Each other field goes to `DBRef.fields`. */
export const DECODE_PATHS: readonly DecodePath[] = [
  {
    name: "EJSON.parse of a document",
    bytes: (key, value) => Buffer.from(`{${JSON.stringify(key)}:${jsonOf(value)}}`),
    fields: (bytes) => EJSON.parse(Buffer.from(bytes).toString("utf8")) as object,
  },
  {
    name: "deserialize of a document",
    bytes: (key, value) => serialize(ownKeys([[key, valueOf(value)]])),
    fields: (bytes) => deserialize(bytes),
  },
  {
    name: "EJSON.parse of a DBRef",
    bytes: (key, value) => Buffer.from(`{"r":{"$ref":"c","$id":1,${JSON.stringify(key)}:${jsonOf(value)}}}`),
    fields: (bytes) => dbRefOf(fieldR(EJSON.parse(Buffer.from(bytes).toString("utf8")))).fields,
  },
  {
    name: "deserialize of a DBRef",
    bytes: (key, value) =>
      serialize({
        r: ownKeys([
          ["$ref", "c"],
          ["$id", 1],
          [key, valueOf(value)],
        ]),
      }),
    fields: (bytes) => dbRefOf(fieldR(deserialize(bytes))).fields,
  },
];

/** This function gives the case of the path `path` with the key `key` and the value `value`. */
function keyCase(path: DecodePath, value: KeyValue | "control", via: ProtoKeyVia): ValueCase {
  const key = value === "control" ? "alice" : "__proto__";
  const bytes = path.bytes(key, value);
  const what = value === "control" ? "the key alice" : `the key __proto__ (${value})`;
  return {
    dims: value === "control" ? { container: "record fields" } : { container: "record fields", key, value },
    detail: `record fields | ${path.name} with ${what}`,
    ...(value === "control" ? { control: true } : {}),
    expected: fieldsOf(key),
    run: () => outcomeOf(async (signal) => fieldValues(path.fields(via === "memory" ? bytes : await peerBytes(bytes, signal))), LIMIT_MS),
  };
}

/**
 * This function gives the target `bson/proto-keys`, which reads its documents from `via`. `DBRef.fromExtendedJSON` of
 * `bson` 7.3.4 copies the fields of a DBRef with `Object.assign`. Thus the key `__proto__` sets the prototype of
 * `DBRef.fields`, and the field is lost (F0253). The other paths keep `__proto__` as an own key.
 */
export function protoKeyTargetOf(via: ProtoKeyVia): ValueTarget {
  return {
    id: "bson/proto-keys",
    ...BSON,
    cases: DECODE_PATHS.flatMap((path) => (["control", "object", "null"] as const).map((value) => keyCase(path, value, via))),
  };
}

/** The targets of C002 that read their documents from `via`, in the order of the report. */
export const protoKeyTargets = (via: ProtoKeyVia): readonly ValueTarget[] => [protoKeyTargetOf(via)];
