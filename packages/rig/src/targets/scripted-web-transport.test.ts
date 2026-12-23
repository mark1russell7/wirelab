import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ScriptedTransportError, frameReader, scriptedWebTransport, textFrame } from "./scripted-web-transport.ts";

/** This function gives the bytes of `packets` as frames, in one array. */
const framesOf = (packets: readonly string[]): number[] => packets.flatMap((packet) => [...textFrame(packet)]);

describe("the frames of a scripted session", () => {
  it("have one byte of length below 126, and three bytes from 126", () => {
    expect([...textFrame("0")]).toEqual([1, 48]);
    expect(Array.from(textFrame("a".repeat(125)).slice(0, 2))).toEqual([125, 97]);
    expect(Array.from(textFrame("a".repeat(300)).slice(0, 4))).toEqual([126, 1, 44, 97]);
    expect(() => textFrame("a".repeat(65_536))).toThrow("65535 bytes");
  });

  it("give the same packets again for each split of the bytes", () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 200, unit: "grapheme" }), { maxLength: 5 }), fc.integer({ min: 1, max: 50 }), (packets, size) => {
        const read: string[] = [];
        const reader = frameReader((packet) => read.push(packet));
        const bytes = framesOf(packets);
        for (let at = 0; at < bytes.length; at += size) reader(Uint8Array.from(bytes.slice(at, at + size)));
        expect(read).toEqual(packets);
      }),
    );
  });
});

describe("a scripted session", () => {
  it("rejects ready and closed when the peer refuses it", async () => {
    const session = new (scriptedWebTransport({ refuse: true }))("https://peer.invalid");
    await expect(session.ready).rejects.toBeInstanceOf(ScriptedTransportError);
    await expect(session.closed).rejects.toMatchObject({ name: "WebTransportError", source: "session" });
  });

  it("rejects createBidirectionalStream and closed when it ends before the stream", async () => {
    const session = new (scriptedWebTransport({ loseBeforeStream: true }))("https://peer.invalid");
    await session.ready;
    await expect(session.createBidirectionalStream()).rejects.toMatchObject({ name: "InvalidStateError" });
    await expect(session.closed).rejects.toMatchObject({ source: "session" });
  });

  it("rejects each write after the peer stops the stream, and the session stays open", async () => {
    const session = new (scriptedWebTransport({ onPacket: (packet, stream) => (packet === "stop" ? stream.stop() : stream.send(packet)) }))("https://peer.invalid");
    const { readable, writable } = await session.createBidirectionalStream();
    const writer = writable.getWriter();
    writer.closed.catch(() => undefined);
    await writer.write(textFrame("one"));
    expect((await readable.getReader().read()).value).toEqual(textFrame("one"));
    await writer.write(textFrame("stop"));
    await expect(writer.write(textFrame("two"))).rejects.toMatchObject({ source: "stream" });
    session.close();
    await expect(session.closed).resolves.toEqual({ closeCode: 0, reason: "" });
  });

  it("refuses a URL that is not an https URL", () => {
    expect(() => new (scriptedWebTransport({}))("http://peer.invalid")).toThrow(SyntaxError);
  });
});
