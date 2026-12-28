// The generated frames of W12 that break SockJS. The server sends the open frame, good messages, one broken frame and
// one more good message. The rule: the client gives an error or a close, and the app gets only the good messages before
// the frame. The table `known` has each frame that does something else, and the test fails when that outcome changes.
import { brokenOutcome, generatedRuns, wireText, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { arrayFrame, openFrame } from "./codec.ts";
import { startSession, transports, until } from "./harness.ts";

// A frame of the streaming transports ends at a line feed. Thus a broken frame has printable ASCII characters only.
const ascii = fc.string({ maxLength: 24 });
const isJson = (value: string): boolean => {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
};
const notJson = ascii.filter((value) => !isJson(value));
const json = fc.jsonValue({ maxDepth: 1, stringUnit: "grapheme-ascii" });
/** The JSON values that are not a text. */
const notText = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.constant({}), fc.constant([]));

const rules: readonly Broken<string>[] = [
  { breaks: "a frame with an unknown type", frames: fc.tuple(fc.constantFrom(..."bdefgijklnpqrstuvwxyzAOHC0159[{ "), ascii).map(([type, rest]) => `${type}${rest}`) },
  { breaks: "an array frame that is not JSON", frames: notJson.map((value) => `a${value}`) },
  { breaks: "an array frame that is not a list", frames: json.filter((value) => !Array.isArray(value)).map((value) => `a${JSON.stringify(value)}`) },
  { breaks: "an array frame with a value that is not a text", frames: fc.tuple(fc.array(ascii, { maxLength: 2 }), notText).map(([texts, bad]) => `a${JSON.stringify([...texts, bad])}`) },
  { breaks: "a close frame that is not JSON", frames: notJson.map((value) => `c${value}`) },
  { breaks: "a close frame that is not a list of two values", frames: json.filter((value) => !Array.isArray(value) || value.length !== 2).map((value) => `c${JSON.stringify(value)}`) },
  { breaks: "a close frame with a code that is not a number", frames: fc.tuple(notText.filter((value) => typeof value !== "number"), ascii).map((value) => `c${JSON.stringify(value)}`) },
  { breaks: "a second open frame", frames: fc.constant(openFrame) },
];

/**
 * The outcomes that are not `refused`, by the rule. Each transport gives its frames to the same function of the client.
 * That function writes only a debug line for a frame that it cannot read, and the session continues. It gives each value
 * of an array frame to the app with no look at its type. The document of SockJS has no text for a client that gets such a
 * frame, so no finding holds them.
 */
const known: Readonly<Record<string, BrokenOutcome>> = {
  "a frame with an unknown type": "ignored",
  "an array frame that is not JSON": "ignored",
  "an array frame that is not a list": "ignored",
  "an array frame with a value that is not a text": "delivered",
  "a close frame that is not JSON": "ignored",
  "a close frame that is not a list of two values": "ignored",
};

const last = "the message after the broken frame";

describe.each(transports)("the broken frames of SockJS, %s", (name) => {
  it.each(rules.map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(fc.array(wireText, { maxLength: 3 }), rule.frames, async (good, broken) => {
        const session = await startSession({ frames: [openFrame, ...good.map((text) => arrayFrame([text])), broken, arrayFrame([last])] }, { transports: [name] });
        try {
          await session.opened();
          const ended = (): boolean => session.events.some((event) => event.kind === "error" || event.kind === "close");
          await until(() => ended() || session.messages.includes(last), 1_000);
          expect(session.messages.slice(0, good.length)).toEqual(good);
          expect(brokenOutcome({ before: good.length, got: session.messages, after: last, end: ended() ? "fault" : undefined }), JSON.stringify(session.events)).toBe(wanted);
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-sockjs/broken/${name}/${breaks}`, 10),
    );
  });
});
