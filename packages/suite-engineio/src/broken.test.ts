// The generated packets of W12 that break Engine.IO. The server sends good messages, one broken packet and one more good
// message. The rule: the client gives an error or a close, and the app gets only the good messages before the packet. The
// table `known` has each case that does something else, and the test fails when that outcome changes.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { encodePacket, SEPARATOR } from "./codec.ts";
import { brokenOutcome, generatedRuns, wireText, type Broken, type BrokenOutcome } from "./generated.ts";
import { message, openFrame, startSession, transports, until, webSocketTransport, type PollingTransport, type SessionScript } from "./harness.ts";

// A text has no record separator, because the payload of HTTP polling cannot hold it.
const text = wireText.map((value) => value.replaceAll(SEPARATOR, ""));

const everywhere: readonly Broken<string>[] = [
  { breaks: "a packet with no type", frames: fc.constant("") },
  {
    breaks: "a packet with an unknown type",
    frames: fc.tuple(fc.string({ unit: "binary", minLength: 1, maxLength: 1 }).filter((type) => !/[0-6b\x1e]/.test(type)), text).map(([type, rest]) => `${type}${rest}`),
  },
];

/** The rules for the text form of bytes, which only HTTP polling has. */
const polling: readonly Broken<string>[] = [
  { breaks: "a binary packet with a character that base64 does not have", frames: fc.tuple(fc.constantFrom("!", "%", " ", "é", "\0"), fc.nat(7)).map(([bad, at]) => `b${"QUJDREVG".slice(0, at)}${bad}${"QUJDREVG".slice(at + 1)}`) },
  { breaks: "a binary packet that ends in a group of base64", frames: fc.constantFrom("bQ", "bQUJDR", "bQUJDREVGQ") },
];

/**
 * The outcomes that are not `refused`, by the rule. In Node.js, the client decodes base64 with `Buffer.from`, which leaves
 * out each character that it does not know and gives no error. The document of Engine.IO has no text for a client that
 * gets such a packet, so no finding holds them.
 */
const known: Readonly<Record<string, BrokenOutcome>> = {
  "a binary packet with a character that base64 does not have": "delivered",
  "a binary packet that ends in a group of base64": "delivered",
};

const last = "the message after the broken packet";

/** This function gives the script that sends the texts of the packets on a transport. */
function scriptOf(transport: PollingTransport, packets: readonly string[]): SessionScript {
  if (transport === webSocketTransport) return { webSockets: [{ steps: [openFrame(), ...packets.map((packet) => ({ send: packet, delayMs: 0 }))] }] };
  return { polls: [{ fields: { "content-type": "text/plain; charset=UTF-8" }, body: packets.join(SEPARATOR) }] };
}

describe.each([...transports, webSocketTransport].map((transport) => [transport.name, transport] as const))("the broken packets of Engine.IO, %s", (name, transport) => {
  const rules = transport === webSocketTransport ? everywhere : [...everywhere, ...polling];
  it.each(rules.map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(fc.array(text.filter((value) => value !== ""), { maxLength: 3 }), rule.frames, async (good, broken) => {
        const packets = [...good.map((value) => encodePacket(message(value))), broken, encodePacket(message(last))];
        const session = await startSession(transport, scriptOf(transport, packets));
        try {
          await session.opened();
          const ended = (): boolean => session.events.some((event) => event.kind === "error" || event.kind === "close");
          await until(() => ended() || session.messages.includes(last), 1_000);
          expect(session.messages.slice(0, good.length)).toEqual(good);
          expect(brokenOutcome({ before: good.length, got: session.messages, after: last, end: ended() ? "fault" : undefined })).toBe(wanted);
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-engineio/broken/${name}/${breaks}`, 10),
    );
  });
});
