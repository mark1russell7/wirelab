// The generated frames and sequences of W12 for MQTT. This file has its own small server and its own codec from the
// documents of MQTT 3.1.1 and 5.0. Thus these tests need no broker, and they do not depend on `mqtt-packet`.
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { cutBytes, generatedRuns, wireBytes, wireCuts, wireText, writePieces } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeAll, open, uniqueName } from "./harness.ts";

/** One application message. */
interface Sent {
  readonly topic: string;
  readonly payload: Uint8Array;
  readonly qos: 0 | 1 | 2;
  readonly retain: boolean;
}

// A topic name has no wildcard and no U+0000 (MQTT-3.3.2-2 and MQTT-1.5.4-2), and one character or more (MQTT-4.7.3-1).
const topic = wireText.map((text) => text.replace(/[+#\0]/g, "")).filter((text) => text !== "");
const publish: fc.Arbitrary<Sent> = fc.record({ topic, payload: wireBytes, qos: fc.constantFrom(0, 1, 2), retain: fc.boolean() });
const sequence = fc.array(publish, { minLength: 1, maxLength: 6 });

/** The numbers of the packet types that this file writes and reads. */
const TYPES = { connect: 1, connack: 2, publish: 3, puback: 4, pubrec: 5, pubrel: 6, pubcomp: 7 } as const;

/** This function gives one packet: the type, the flags, the remaining length as a variable byte integer, and the body. */
function packet(type: number, flags: number, body: readonly number[]): Uint8Array {
  const length: number[] = [];
  let rest = body.length;
  do {
    length.push((rest & 127) | (rest > 127 ? 128 : 0));
    rest >>= 7;
  } while (rest > 0);
  return Uint8Array.from([(type << 4) | flags, ...length, ...body]);
}

const uint16 = (value: number): number[] => [value >> 8, value & 255];

/** This function gives the PUBLISH packet of a message. MQTT 5.0 has a property length before the payload. */
function publishPacket(message: Sent, id: number, version: 4 | 5): Uint8Array {
  const name = new TextEncoder().encode(message.topic);
  const body = [...uint16(name.byteLength), ...name, ...(message.qos === 0 ? [] : uint16(id)), ...(version === 5 ? [0] : []), ...message.payload];
  return packet(TYPES.publish, (message.qos << 1) | (message.retain ? 1 : 0), body);
}

/** One packet of the client. */
interface Read {
  readonly type: number;
  readonly flags: number;
  readonly body: Uint8Array;
}

/** This function gives a reader that joins the chunks of a connection, and calls `take` for each full packet. */
function reader(take: (packet: Read) => void): (chunk: Uint8Array) => void {
  let bytes: number[] = [];
  return (chunk) => {
    bytes.push(...chunk);
    for (;;) {
      let length = 0;
      let at = 1;
      for (; ; at += 1) {
        const byte = bytes[at];
        if (byte === undefined) return;
        length += (byte & 127) * 128 ** (at - 1);
        if (byte < 128) break;
      }
      const end = at + 1 + length;
      if (bytes.length < end) return;
      const first = bytes[0] ?? 0;
      const body = Uint8Array.from(bytes.slice(at + 1, end));
      bytes = bytes.slice(end);
      take({ type: first >> 4, flags: first & 15, body });
    }
  };
}

const idOf = (body: Uint8Array, at = 0): number => ((body[at] ?? 0) << 8) | (body[at + 1] ?? 0);

/** This function gives the message and the packet identifier of a PUBLISH packet of the client. */
function publishOf({ flags, body }: Read, version: 4 | 5): Sent & { readonly id: number } {
  const qos = ((flags >> 1) & 3) as 0 | 1 | 2;
  const name = 2 + idOf(body);
  const id = qos === 0 ? 0 : idOf(body, name);
  const properties = name + (qos === 0 ? 0 : 2);
  // The client of these tests sends no property, so the property length is one byte.
  if (version === 5 && body[properties] !== 0) throw new Error("The PUBLISH packet has properties.");
  return { topic: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body.slice(2, name)), qos, retain: (flags & 1) === 1, payload: body.slice(properties + (version === 5 ? 1 : 0)), id };
}

/** The work of the next connection. The tests run one connection at a time. */
let onPacket: (packet: Read, socket: Socket) => void = () => undefined;
const sockets = new Set<Socket>();
let server: Server;

beforeAll(async () => {
  server = createServer((socket) => {
    const work = onPacket;
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => undefined);
    socket.once("close", () => sockets.delete(socket));
    socket.on("data", reader((item) => work(item, socket)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(closeAll);

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** This function opens a client on the server of this file. */
function connect(version: 4 | 5): ReturnType<typeof open> {
  return open({ clientId: uniqueName("gen"), protocolVersion: version, clean: true, connectTimeout: 3_000 }, `mqtt://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
}

const connack = (version: 4 | 5): Uint8Array => packet(TYPES.connack, 0, version === 5 ? [0, 0, 0] : [0, 0]);

/** This function gives the plain form of a message, for a comparison. */
const plain = ({ topic: name, payload, qos, retain }: Sent): unknown => ({ topic: name, payload: [...payload], qos, retain });

/** This function waits for a promise, and throws after 3 seconds with the text of `what`. */
async function within<T>(promise: Promise<T>, what: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Not in 3 seconds: ${what()}.`)), 3_000);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

describe.each([4, 5] as const)("the generated sequences of MQTT with protocol level %s", (version) => {
  it("each PUBLISH of the server arrives one time and in order, and gets its acknowledgements", async () => {
    await fc.assert(
      fc.asyncProperty(sequence, wireCuts, async (messages, cuts) => {
        const acks: string[] = [];
        const wanted = messages.flatMap((message, index) => (message.qos === 0 ? [] : message.qos === 1 ? [`puback ${String(index + 1)}`] : [`pubrec ${String(index + 1)}`, `pubcomp ${String(index + 1)}`]));
        const done = Promise.withResolvers<void>();
        // Each write waits for the pieces before it. Else a PUBREL goes into the middle of a PUBLISH.
        let writes = Promise.resolve();
        const check = (): void => {
          if (acks.length >= wanted.length) done.resolve();
        };
        onPacket = ({ type, body }, socket) => {
          if (type === TYPES.connect) {
            const bytes = messages.flatMap((message, index) => [...publishPacket(message, index + 1, version)]);
            writes = writePieces([connack(version), ...cutBytes(Uint8Array.from(bytes), cuts)], (piece) => socket.write(piece)).then(check);
          }
          if (type === TYPES.puback) acks.push(`puback ${String(idOf(body))}`);
          if (type === TYPES.pubcomp) acks.push(`pubcomp ${String(idOf(body))}`);
          if (type === TYPES.pubrec) {
            acks.push(`pubrec ${String(idOf(body))}`);
            writes = writes.then(() => void socket.write(packet(TYPES.pubrel, 2, uint16(idOf(body)))));
          }
          check();
        };
        const peer = await connect(version);
        await within(done.promise, () => `the acknowledgements ${wanted.join(", ")}, with ${acks.join(", ")} read`);
        await expect.poll(() => peer.messages.length, { timeout: 3_000, interval: 1 }).toBe(messages.length);
        const got = peer.messages.map(({ topic: name, payload, packet: item }) => plain({ topic: name, payload, qos: item.qos, retain: item.retain }));
        // The client gives a QoS 2 message at its PUBREL. Thus the order holds for QoS 0 and 1 together, and for QoS 2.
        for (const exact of [false, true]) {
          const part = messages.filter((item) => (item.qos === 2) === exact).map(plain);
          expect(got.filter((item) => ((item as Sent).qos === 2) === exact)).toEqual(part);
        }
        expect([...acks].sort()).toEqual([...wanted].sort());
        expect(peer.errors).toEqual([]);
        await closeAll();
      }),
      generatedRuns(`suite-mqtt/server/${String(version)}`),
    );
  });

  it("each publish of the application gets to the server one time and in order, and its call completes", async () => {
    await fc.assert(
      fc.asyncProperty(sequence, wireCuts, async (messages, cuts) => {
        const got: (Sent & { readonly id: number })[] = [];
        const inFlight = new Set<number>();
        const reused: number[] = [];
        let writes = Promise.resolve();
        onPacket = (item, socket) => {
          const send = (bytes: Uint8Array): void => {
            writes = writes.then(() => writePieces(cutBytes(bytes, cuts), (piece) => socket.write(piece)));
          };
          if (item.type === TYPES.connect) send(connack(version));
          if (item.type === TYPES.pubrel) {
            inFlight.delete(idOf(item.body));
            send(packet(TYPES.pubcomp, 0, uint16(idOf(item.body))));
          }
          if (item.type !== TYPES.publish) return;
          const read = publishOf(item, version);
          got.push(read);
          if (read.qos === 0) return;
          if (inFlight.has(read.id)) reused.push(read.id);
          if (read.qos === 2) inFlight.add(read.id);
          send(packet(read.qos === 1 ? TYPES.puback : TYPES.pubrec, 0, uint16(read.id)));
        };
        const peer = await connect(version);
        const calls = messages.map(({ topic: name, payload, qos, retain }) => peer.client.publishAsync(name, Buffer.from(payload), { qos, retain }));
        await within(Promise.all(calls), () => "the end of each publish call");
        await expect.poll(() => got.length, { timeout: 3_000, interval: 1 }).toBe(messages.length);
        expect(got.map(plain)).toEqual(messages.map(plain));
        expect(reused).toEqual([]);
        expect(got.filter((item) => item.qos > 0 && item.id === 0)).toEqual([]);
        expect(peer.errors).toEqual([]);
        await closeAll();
      }),
      generatedRuns(`suite-mqtt/client/${String(version)}`),
    );
  });
});
