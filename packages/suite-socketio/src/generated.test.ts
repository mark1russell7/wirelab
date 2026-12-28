// The generated events of W12 for Socket.IO. An event has a generated name, JSON arguments and binary arguments. Each
// event arrives one time, in order and with no change, in the two directions of each transport.
import { until } from "@wirelab/suite-engineio";
import { generatedRuns, wireBytes, wireText } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { placeholder } from "./codec.ts";
import { connectMain, sioFrames, sioReply, startSioSession, transports, webSocketScript, webSocketTransport, type SioFrame } from "./harness.ts";

/** One event: its name and its arguments. An argument is JSON or bytes. */
interface Event {
  readonly name: string;
  readonly args: readonly unknown[];
}

// JSON.stringify writes -0 as 0, and the key `__proto__` is not a plain key of an object. Thus the values are values
// that JSON gives back with no change.
const json = fc.jsonValue({ maxDepth: 2 }).filter((value) => !JSON.stringify(value).includes("__proto__")).map((value) => JSON.parse(JSON.stringify(value)) as unknown);

// The names `connect`, `disconnect` and others are reserved. The prefix makes each generated name free.
const event: fc.Arbitrary<Event> = fc.record({ name: wireText.map((text) => `e${text}`), args: fc.array(fc.oneof(json, wireBytes), { maxLength: 4 }) });
const events = fc.array(event, { maxLength: 4 });

/** This function gives the packet of an event, with a placeholder and an attachment for each binary argument. */
function frameOf({ name, args }: Event): SioFrame {
  const attachments: Uint8Array[] = [];
  const data = [name, ...args.map((arg) => (arg instanceof Uint8Array ? placeholder(attachments.push(arg) - 1) : arg))];
  if (attachments.length === 0) return { packet: { type: "EVENT", nsp: "/", data }, attachments };
  return { packet: { type: "BINARY_EVENT", nsp: "/", data, attachments: attachments.length }, attachments };
}

/** This function gives the plain form of an event, for a comparison. */
const plain = ({ name, args }: Event): unknown => [name, ...args];

describe("the generated events of Socket.IO", () => {
  it.each([...transports, webSocketTransport].map((transport) => [transport.name, transport] as const))("%s: each event arrives one time and in order, in the two directions", async (name, transport) => {
    await fc.assert(
      fc.asyncProperty(events, events, async (down, up) => {
        const script = transport === webSocketTransport ? webSocketScript(sioFrames(down.map(frameOf))) : { polls: [connectMain(), ...(down.length === 0 ? [] : [sioReply(down.map(frameOf))])] };
        const session = await startSioSession(transport, script);
        try {
          const socket = session.socket("/");
          await session.next("connect");
          for (const item of up) socket.emit(item.name, ...item.args);
          const got = (): readonly unknown[] => session.eventsOf("/").filter((item) => item.kind === "event");
          const posted = (): readonly unknown[] => (transport === webSocketTransport ? session.sent() : session.posted()).frames.filter((item) => item?.packet.type !== "CONNECT");
          await until(() => got().length >= down.length && posted().length >= up.length, 3_000);
          expect(session.eventsOf("/").filter((item) => item.kind === "event").map((item) => plain({ name: item.detail, args: item.args }))).toEqual(down.map(plain));
          expect(posted()).toEqual(up.map(frameOf));
          expect(session.eventsOf("/").filter((item) => item.kind === "disconnect" || item.kind === "connect_error")).toEqual([]);
        } finally {
          await session.end();
        }
      }),
      generatedRuns(`suite-socketio/${name}`, 12),
    );
  });
});
