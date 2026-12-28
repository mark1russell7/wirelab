// The generated envelopes of W12 that break Connect, gRPC-Web and gRPC. A server stream has some good messages and then
// a body that breaks the protocol. The rule: the call ends with an error, and the app gets only the good messages. The
// table `known` has each client that does something else, and the test fails when that outcome changes.
import { brokenOutcome, cutBytes, generatedRuns, wireBytes, wireCuts, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { envelope, messageEnvelope, routes, startStreamServers, stopStreamServers, streamOf, type Route } from "./stream-server.test-kit.ts";

beforeAll(startStreamServers);
afterAll(stopStreamServers);

/** The bytes after the good messages. The value `end` tells if the end of the stream of the route comes after them. */
interface Tail {
  readonly bytes: Uint8Array;
  readonly end: boolean;
}

/** One rule, with the words of the routes that have it. */
interface Rule extends Broken<Tail> {
  readonly on: (route: Route) => boolean;
}

const every = (): boolean => true;
/** The routes with the end of the stream in the body. gRPC has its status in the trailers. */
const inBody = (route: Route): boolean => route.end.byteLength > 0;
const someBytes = fc.uint8Array({ minLength: 1, maxLength: 48 });

const rules: readonly Rule[] = [
  {
    breaks: "a body that ends in the prefix of an envelope",
    on: every,
    frames: fc.tuple(wireBytes, fc.integer({ min: 1, max: 4 })).map(([bytes, length]) => ({ bytes: messageEnvelope(bytes).slice(0, length), end: false })),
  },
  { breaks: "a body that ends after the prefix of an envelope", on: every, frames: someBytes.map((bytes) => ({ bytes: messageEnvelope(bytes).slice(0, 5), end: false })) },
  {
    breaks: "a body that ends in a message",
    on: every,
    frames: fc.tuple(someBytes, fc.nat()).map(([bytes, at]) => {
      const whole = messageEnvelope(bytes);
      return { bytes: whole.slice(0, 6 + (at % (whole.byteLength - 6))), end: false };
    }),
  },
  // The tag 0x0f has the wire type 7, and protobuf does not have it.
  { breaks: "a message that is not protobuf", on: every, frames: wireBytes.map((bytes) => ({ bytes: envelope(0, Uint8Array.from([0x0f, ...bytes])), end: true })) },
  { breaks: "a compressed message with no compression in the headers", on: every, frames: wireBytes.map((bytes) => ({ bytes: messageEnvelope(bytes, 1), end: true })) },
  { breaks: "a body with no end of the stream", on: inBody, frames: fc.constant({ bytes: new Uint8Array(0), end: false }) },
];

const cutInside: Readonly<Record<string, BrokenOutcome>> = {
  "a body that ends in the prefix of an envelope": "accepted",
  "a body that ends after the prefix of an envelope": "accepted",
  "a body that ends in a message": "accepted",
};

/** The outcomes that are not `refused`, by the route and the rule. */
const known: Readonly<Record<string, Readonly<Record<string, BrokenOutcome>>>> = {
  // client bug: F0227. The function of @connectrpc/connect that reads the envelopes looks for the end in a prefix and in a
  // message, but not between them. Connect and gRPC-Web give an error, because their end of the stream is missing.
  "connect-node, gRPC": { "a body that ends after the prefix of an envelope": "accepted" },
  // client bug: F0249. The trailers have grpc-status 0, and the client gives no error for the bytes that it did not use.
  "grpc-js, gRPC": cutInside,
  "protobuf-ts-grpc, gRPC": cutInside,
};

const goodMessages = fc.array(wireBytes, { maxLength: 3 });

describe.each(routes)("the broken envelopes, %s", (name, route) => {
  it.each(rules.filter((rule) => rule.on(route)).map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[name]?.[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(goodMessages, rule.frames, wireCuts, async (good, tail, cuts) => {
        const body = Uint8Array.from([...good.map((bytes) => messageEnvelope(bytes)), tail.bytes, ...(tail.end ? [route.end] : [])].flatMap((item) => [...item]));
        const result = await streamOf(route, cutBytes(body, cuts));
        const got = result.data ?? good.map((bytes) => [...bytes]);
        expect(got.slice(0, good.length)).toEqual(good.map((bytes) => [...bytes]));
        // A stream has no message after the broken one. Thus an end with no error is the outcome `accepted`.
        expect(brokenOutcome({ before: good.length, got, end: result.error === undefined ? "plain" : "fault" })).toBe(wanted);
      }),
      generatedRuns(`suite-connect/broken/${name}/${breaks}`),
    );
  });
});
