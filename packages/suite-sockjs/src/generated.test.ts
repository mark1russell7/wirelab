// The generated messages of W12 for SockJS. The server sends array frames with generated messages, and the client sends
// generated messages. Each message arrives one time, in order and with no change, on each transport.
import { generatedRuns, wireText } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arrayFrame, heartbeatFrame, openFrame } from "./codec.ts";
import { startSession, transports, until } from "./harness.ts";

/** The frames of the server after the open frame: the messages of an array frame, or a heartbeat frame. */
const frames = fc.array(fc.option(fc.array(wireText, { minLength: 1, maxLength: 4 }), { nil: undefined, freq: 4 }), { maxLength: 4 });

describe("the generated messages of SockJS", () => {
  it.each(transports)("%s: each message arrives one time and in order, in the two directions", async (name) => {
    await fc.assert(
      fc.asyncProperty(frames, fc.array(wireText, { maxLength: 5 }), async (down, up) => {
        const session = await startSession({ frames: [openFrame, ...down.map((batch) => (batch === undefined ? heartbeatFrame : arrayFrame(batch)))] }, { transports: [name] });
        const wanted = down.flatMap((batch) => batch ?? []);
        try {
          await session.opened();
          for (const text of up) session.socket.send(text);
          await until(() => session.messages.length >= wanted.length && session.sent().length >= up.length, 3_000);
          expect(session.messages).toEqual(wanted);
          expect(session.sent()).toEqual(up);
          expect(session.closes).toEqual([]);
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-sockjs/${name}`, 15),
    );
  });
});
