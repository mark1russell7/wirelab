// The generated inputs of W12, and the generated packets of Engine.IO in the two directions.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cutBytes, generatedRuns, wireBytes, wireCuts, wireText, writePieces } from "./generated.ts";
import { frame, message, openFrame, payload, startSession, transports, until, webSocketTransport, type PollingTransport, type SessionScript } from "./harness.ts";

describe("the cuts of a stream", () => {
  it("keep each byte in its order, and give no empty piece", () => {
    fc.assert(
      fc.property(wireBytes, wireCuts, (bytes, cuts) => {
        const pieces = cutBytes(bytes, cuts);
        expect(pieces.flatMap((piece) => [...piece])).toEqual([...bytes]);
        expect(pieces.every((piece) => piece.byteLength > 0)).toBe(true);
        expect(pieces.length).toBeLessThanOrEqual(cuts.length + 1);
      }),
      generatedRuns("suite-engineio/cuts", 200),
    );
  });

  it("cut at the remainder of each number", () => {
    expect(cutBytes(new Uint8Array([1, 2, 3, 4]), [5, 3, 1]).map((piece) => [...piece])).toEqual([[1], [2, 3], [4]]);
    expect(cutBytes(new Uint8Array(0), [1])).toEqual([]);
  });

  it("go out in different turns of the event loop", async () => {
    const log: string[] = [];
    setImmediate(() => log.push("turn"));
    await writePieces([new Uint8Array([1]), new Uint8Array([2])], (piece) => log.push(String(piece[0])));
    expect(log).toEqual(["1", "turn", "2"]);
  });
});

describe("the runs of a property", () => {
  it("have the same seed for the same name, and a different seed for a different name", () => {
    expect(generatedRuns("a")).toEqual(generatedRuns("a"));
    expect(generatedRuns("a").seed).not.toBe(generatedRuns("b").seed);
  });
});

/** The data of a message packet. A text has no record separator, because the payload of HTTP polling cannot hold it. */
const data = fc.oneof(
  wireText.map((text) => text.replaceAll("\x1e", "")),
  wireBytes,
);

/**
 * The data of a message from the server. An empty text is not in it, because the client gives the value `undefined` for
 * it. The check `empty-message` of `findings.test.ts` shows that fault.
 */
const downData = data.filter((item) => item !== "");

/** The messages of the server, in batches. Each batch is one reply of HTTP polling. */
const batches = fc.array(fc.array(downData, { minLength: 1, maxLength: 4 }), { maxLength: 3 });

/** This function gives the script that sends the batches on a transport. */
function scriptOf(transport: PollingTransport, sent: readonly (readonly (string | Uint8Array)[])[]): SessionScript {
  if (transport !== webSocketTransport) return { polls: sent.map((batch) => payload(batch.map(message))) };
  return { webSockets: [{ steps: [openFrame(), ...sent.flat().map((item) => frame(message(item)))] }] };
}

describe("the generated packets of Engine.IO", () => {
  it.each([...transports, webSocketTransport].map((transport) => [transport.name, transport] as const))("%s: each message arrives one time and in order, in the two directions", async (name, transport) => {
    await fc.assert(
      fc.asyncProperty(batches, fc.array(data, { maxLength: 5 }), async (down, up) => {
        const session = await startSession(transport, scriptOf(transport, down));
        try {
          await session.opened();
          for (const item of up) session.socket.send(item);
          const posted = (): readonly unknown[] => (transport === webSocketTransport ? session.sent() : session.posted());
          await until(() => session.messages.length >= down.flat().length && posted().length >= up.length, 3_000);
          expect(session.messages).toEqual(down.flat());
          expect(posted()).toEqual(up.map(message));
          expect(session.closed()).toBeUndefined();
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-engineio/${name}`, 15),
    );
  });
});
