// The generated packets of W12 that break Socket.IO. The server connects the main namespace, and sends good events, one
// broken packet and one more good event. The rule: the client gives a disconnect, and the app gets only the good events
// before the packet. The table `known` has each case that does something else, and the test fails when that outcome
// changes.
import { frame, message, payload, until } from "@wirelab/suite-engineio";
import { brokenOutcome, generatedRuns, wireBytes, wireText, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { encodeSioPacket, placeholder } from "./codec.ts";
import { connectMain, startSioSession, transports, webSocketScript, webSocketTransport } from "./harness.ts";

/** The data of the Engine.IO messages of one broken packet. */
type Messages = readonly (string | Uint8Array)[];

const text = wireText.map((value) => value.replaceAll("\x1e", ""));
const isJson = (value: string): boolean => {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
};
/** The text of an event with one attachment, and the number of its placeholder. */
const binaryEvent = (num: number): string => encodeSioPacket({ type: "BINARY_EVENT", nsp: "/", attachments: 1, data: ["broken", placeholder(num)] });

const rules: readonly Broken<Messages>[] = [
  { breaks: "a packet with no type", frames: fc.constant([""]) },
  { breaks: "a packet with an unknown type", frames: fc.tuple(fc.string({ unit: "binary", minLength: 1, maxLength: 1 }).filter((type) => !/[0-6\s\x1e]/.test(type)), text).map(([type, rest]) => [`${type}${rest}`]) },
  { breaks: "a packet with white space as its type", frames: fc.constantFrom(" ", "\n", "\t", "\u00a0").map((type) => [type]) },
  { breaks: "an event with a payload that is not JSON", frames: text.map((value) => `["broken",${value}`).filter((value) => !isJson(value)).map((value) => [`2${value}`]) },
  { breaks: "an event with a payload that is not a list with a name", frames: fc.constantFrom("{}", '"broken"', "null", "true", "[]", "[null]", "[true]", "[{}]", "[[]]").map((value) => [`2${value}`]) },
  { breaks: "an event with a reserved name", frames: fc.constantFrom("connect", "connect_error", "disconnect", "disconnecting", "newListener", "removeListener").map((name) => [`2${JSON.stringify([name])}`]) },
  { breaks: "a binary event with no number of attachments", frames: fc.constantFrom('5["broken"]', '5-["broken"]', '5a-["broken"]').map((value) => [value]) },
  { breaks: "bytes with no binary event before them", frames: wireBytes.map((bytes) => [bytes]) },
  { breaks: "a text in the place of an attachment", frames: fc.constant([binaryEvent(0), '2["broken"]']) },
  { breaks: "a placeholder with no attachment", frames: fc.tuple(fc.constantFrom(-1, 1, 2, 9), wireBytes).map(([num, bytes]) => [binaryEvent(num), bytes]) },
  { breaks: "a placeholder with a number that is not whole", frames: fc.tuple(fc.constantFrom(0.25, 0.5, 0.75), wireBytes).map(([num, bytes]) => [binaryEvent(num), bytes]) },
];

/**
 * The outcomes that are not `refused`, by the rule. The transport does not change them.
 *
 * client bug: no identifier yet. The decoder of socket.io-parser reads the type with `Number()`, which gives 0 for white
 * space: the packet becomes a CONNECT packet with no data. The check of a placeholder looks only at the limits of its
 * number, so the app gets `undefined` in the place of the bytes. The class is C022, and its probe is not proven.
 */
const known: Readonly<Record<string, BrokenOutcome>> = {
  "a packet with white space as its type": "ignored",
  "a placeholder with a number that is not whole": "delivered",
};

const last = "the event after the broken packet";
const eventOf = (name: string): string => encodeSioPacket({ type: "EVENT", nsp: "/", data: [name] });

describe.each([...transports, webSocketTransport].map((transport) => [transport.name, transport] as const))("the broken packets of Socket.IO, %s", (name, transport) => {
  it.each(rules.map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(fc.array(text.map((value) => `e${value}`), { maxLength: 3 }), rule.frames, async (good, broken) => {
        const before = good.map((value) => message(eventOf(value)));
        const after = [...broken, eventOf(last)].map(message);
        const script = transport === webSocketTransport ? webSocketScript([...before, ...after].map((packet) => frame(packet))) : { polls: [connectMain(), ...(before.length > 0 ? [payload(before)] : []), payload(after)] };
        const session = await startSioSession(transport, script);
        try {
          session.socket("/");
          await session.next("connect");
          const got = (): string[] => session.eventsOf("/").filter((event) => event.kind === "event").map((event) => event.detail);
          const ended = (): boolean => session.eventsOf("/").some((event) => event.kind === "disconnect");
          await until(() => ended() || got().includes(last), 1_000);
          expect(got().slice(0, good.length)).toEqual(good);
          expect(brokenOutcome({ before: good.length, got: got(), after: last, end: ended() ? "fault" : undefined }), JSON.stringify(session.eventsOf("/"))).toBe(wanted);
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-socketio/broken/${name}/${breaks}`, 10),
    );
  });
});
