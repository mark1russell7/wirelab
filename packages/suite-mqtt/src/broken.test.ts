// The generated packets of W12 that break MQTT 3.1.1 and 5.0. The server accepts the client, and sends good messages, one
// broken packet and one more good message. The rule: the client closes the connection, and the app gets only the good
// messages before the packet (MQTT-4.8.0-1 of 3.1.1, and section 4.13.1 of 5.0). The table `known` has each packet that
// does something else, and the test fails when that outcome changes. These tests need no broker.
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { brokenOutcome, brokenUtf8, cutBytes, generatedRuns, wireBytes, wireCuts, wireText, writePieces, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeAll, open, uniqueName } from "./harness.ts";
import { connack, packet, publishPacket, reader, TYPES, uint16 } from "./packets.test-kit.ts";

const utf8 = new TextEncoder();
const id = fc.integer({ min: 1, max: 65_535 });

/** This function gives the body of a PUBLISH packet with QoS 0 and the bytes of its topic name. */
const publishBody = (topic: Uint8Array, version: 4 | 5, payload: Uint8Array): number[] => [...uint16(topic.byteLength), ...topic, ...(version === 5 ? [0] : []), ...payload];

/** This function gives the rules of a protocol level. */
function rulesOf(version: 4 | 5): readonly Broken<Uint8Array>[] {
  return [
    { breaks: "the packet type 0", frames: fc.tuple(fc.nat(15), wireBytes).map(([flags, body]) => packet(0, flags, [...body])) },
    { breaks: "a packet that only a client sends", frames: fc.constantFrom(packet(8, 2, [0, 1, ...(version === 5 ? [0] : []), 0, 1, 97, 0]), packet(10, 2, [0, 1, ...(version === 5 ? [0] : []), 0, 1, 97]), packet(12, 0, [])) },
    { breaks: "a second CONNACK", frames: fc.constant(connack(version)) },
    { breaks: "wrong flags of an acknowledgement", frames: fc.tuple(fc.constantFrom(TYPES.puback, TYPES.pubrec, TYPES.pubcomp), fc.integer({ min: 1, max: 15 }), id).map(([type, flags, number]) => packet(type, flags, uint16(number))) },
    { breaks: "wrong flags of a PUBREL", frames: fc.tuple(fc.nat(15).filter((flags) => flags !== 2), id).map(([flags, number]) => packet(TYPES.pubrel, flags, uint16(number))) },
    { breaks: "a remaining length with five bytes", frames: fc.integer({ min: 0, max: 127 }).map((end) => Uint8Array.of(TYPES.publish << 4, 0xff, 0xff, 0xff, 0xff, end)) },
    { breaks: "a PUBLISH with QoS 3", frames: fc.tuple(id, wireBytes).map(([number, body]) => packet(TYPES.publish, 6, [...uint16(1), 97, ...uint16(number), ...(version === 5 ? [0] : []), ...body])) },
    { breaks: "a PUBLISH with QoS 1 and the identifier 0", frames: wireBytes.map((payload) => publishPacket({ topic: "a", payload, qos: 1, retain: false }, 0, version)) },
    { breaks: "a topic name that is longer than its packet", frames: fc.tuple(fc.integer({ min: 30, max: 65_535 }), fc.uint8Array({ maxLength: 24 })).map(([length, rest]) => packet(TYPES.publish, 0, [...uint16(length), ...rest])) },
    { breaks: "a topic name that is not UTF-8", frames: fc.tuple(brokenUtf8, wireBytes).map(([topic, payload]) => packet(TYPES.publish, 0, publishBody(topic, version, payload))) },
    { breaks: "a topic name with a wildcard", frames: fc.tuple(fc.constantFrom("#", "+", "a/#", "a/+/b"), wireBytes).map(([topic, payload]) => packet(TYPES.publish, 0, publishBody(utf8.encode(topic), version, payload))) },
    { breaks: "a topic name with U+0000", frames: wireBytes.map((payload) => packet(TYPES.publish, 0, publishBody(utf8.encode("a\0b"), version, payload))) },
    { breaks: "a topic name with no character", frames: wireBytes.map((payload) => packet(TYPES.publish, 0, publishBody(new Uint8Array(0), version, payload))) },
    version === 4
      ? { breaks: "the packet type 15", frames: fc.tuple(fc.nat(15), wireBytes).map(([flags, body]) => packet(15, flags, [...body])) }
      : { breaks: "an AUTH packet with no authentication method in the CONNECT packet", frames: fc.constantFrom(packet(15, 0, []), packet(15, 0, [0x18, 0])) },
  ];
}

/**
 * The outcomes that are not `refused`, by the rule. The two levels have the same outcomes.
 *
 * client bug: no identifier yet. `mqtt` 5.17.0 gives a PUBLISH to the app with no check of its topic name (MQTT-1.5.3-1
 * and MQTT-1.5.3-2 of 3.1.1, MQTT-1.5.4-1, MQTT-1.5.4-2, MQTT-3.3.2-2 and MQTT-4.7.3-1 of 5.0) and of its identifier 0
 * (MQTT-2.3.1-1 and MQTT-2.2.1-4). It ignores the packets that only a client sends. The class is C022, and its probe is
 * not proven. The finding F0266 is about the wildcards that the client sends.
 */
const known: Readonly<Record<string, BrokenOutcome>> = {
  "a packet that only a client sends": "ignored",
  "a PUBLISH with QoS 1 and the identifier 0": "delivered",
  "a topic name that is not UTF-8": "delivered",
  "a topic name with a wildcard": "delivered",
  "a topic name with U+0000": "delivered",
  "a topic name with no character": "delivered",
};

const last = "the topic after the broken packet";

/** The answer to the CONNECT packet of the next connection. The tests run one connection at a time. */
let accept: (socket: Socket) => void = () => undefined;
const sockets = new Set<Socket>();
let server: Server;

beforeAll(async () => {
  server = createServer((socket) => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => undefined);
    socket.once("close", () => sockets.delete(socket));
    socket.on("data", reader((item) => item.type === TYPES.connect && accept(socket)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(closeAll);

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe.each([4, 5] as const)("the broken packets of MQTT with protocol level %s", (version) => {
  it.each(rulesOf(version).map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(fc.array(wireText, { maxLength: 3 }), rule.frames, wireCuts, async (good, broken, cuts) => {
        const packetOf = (topic: string, text: string): Uint8Array => publishPacket({ topic, payload: utf8.encode(text), qos: 0, retain: false }, 0, version);
        const pieces = cutBytes(Uint8Array.from([...broken, ...packetOf(last, "")]), cuts);
        const accepted = Promise.withResolvers<Socket>();
        accept = (socket) => {
          socket.write(connack(version));
          accepted.resolve(socket);
        };
        const peer = await open({ clientId: uniqueName("bad"), protocolVersion: version, clean: true, connectTimeout: 3_000 }, `mqtt://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
        let closed = false;
        peer.client.once("close", () => (closed = true));
        // An error of the client drops the packets that it read and did not handle yet. MQTT permits this for QoS 0. Thus
        // the broken packet goes out after the client handled the CONNACK and the good messages.
        const socket = await accepted.promise;
        for (const text of good) socket.write(packetOf("good", text));
        await expect.poll(() => peer.messages.length, { timeout: 3_000, interval: 1 }).toBe(good.length);
        void writePieces(pieces, (piece) => socket.writable && socket.write(piece));
        await expect.poll(() => closed || peer.messages.some((message) => message.topic === last), { timeout: 1_000, interval: 1 }).toBe(true).catch(() => undefined);
        expect(peer.messages.slice(0, good.length).map((message) => message.payload.toString())).toEqual(good);
        expect(brokenOutcome({ before: good.length, got: peer.messages.map((message) => message.topic), after: last, end: closed || peer.errors.length > 0 ? "fault" : undefined }), JSON.stringify({ errors: peer.errors.map(String), closed })).toBe(wanted);
        await closeAll();
      }),
      generatedRuns(`suite-mqtt/broken/${String(version)}/${breaks}`),
    );
  });
});
