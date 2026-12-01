// The join of the attachments of binary packets. A pure test: it needs no server.
import { describe, expect, it } from "vitest";
import { placeholder, type SioPacket } from "./codec.ts";
import { engineMessages, joinFrames, type SioFrame } from "./harness.ts";

const ack: SioPacket = { type: "BINARY_ACK", nsp: "/", attachments: 2, id: 15, data: ["bar", placeholder(0), placeholder(1)] };
const frame: SioFrame = { packet: ack, attachments: [new Uint8Array([1, 2]), new Uint8Array([3, 4])] };
const event: SioPacket = { type: "EVENT", nsp: "/", data: ["foo"] };

describe("joinFrames", () => {
  it("gives a binary packet in frames when each of its attachments arrived", () => {
    const posted = joinFrames(engineMessages(frame));
    expect(posted.frames).toEqual([frame]);
    expect(posted.pending).toBeUndefined();
  });

  it("keeps a binary packet out of frames while an attachment can still arrive", () => {
    for (const count of [0, 1]) {
      const posted = joinFrames(engineMessages(frame).slice(0, 1 + count));
      expect(posted.frames).toEqual([]);
      expect(posted.pending).toEqual({ packet: ack, attachments: frame.attachments.slice(0, count) });
    }
  });

  it("gives a binary packet in frames when a text packet ends it before its attachments", () => {
    const posted = joinFrames([...engineMessages(frame).slice(0, 2), ...engineMessages(event)]);
    expect(posted.frames).toEqual([{ packet: ack, attachments: frame.attachments.slice(0, 1) }, { packet: event, attachments: [] }]);
    expect(posted.pending).toBeUndefined();
  });
});
