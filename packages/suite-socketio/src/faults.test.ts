// The checks of the client behind a fault proxy. A fault plan is data with a seed, so a run applies the same faults
// again. The first check keeps each byte: the application must see no fault. The other checks end connections: the
// client must tell the application about each loss. The proxy needs TCP, so these checks operate only in Node.js.
import { faultPlan, faultPlanOf } from "@mark1russell7/rigor-chaos";
import { openFrame, pause, until, type SessionScript } from "@wirelab/suite-engineio";
import { after, faultCounts, faulty, lossFaults, through, wholeFaults, type FaultRoute } from "@wirelab/suite-engineio/stress";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectMain,
  connectReply,
  framesOf,
  sioFrames,
  sioReply,
  startSioSession,
  suiteEnabled,
  transports,
  webSocketScript,
  webSocketTransport,
  type PollingTransport,
  type SioFrame,
  type SioSession,
  type SocketEventKind,
} from "./harness.ts";

const sessions: SioSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((item) => item.end()));
});

const seeds = ["a", "b", "c"];
const all: readonly PollingTransport[] = [...transports, webSocketTransport];

/** The events of the server. Each third event has bytes, thus its packet has an attachment. */
const fromServer: readonly SioFrame[] = Array.from({ length: 9 }, (_, index) => {
  const text = `server ${String(index)} ✓ ${"x".repeat(index * 40)}`;
  return index % 3 === 2
    ? { packet: { type: "BINARY_EVENT", nsp: "/", attachments: 1, data: ["news", text, { _placeholder: true, num: 0 }] }, attachments: [new Uint8Array([index, 0, 255])] }
    : { packet: { type: "EVENT", nsp: "/", data: ["news", text] }, attachments: [] };
});

/** The arguments of each event of the server, as the application gets them. */
const expected = fromServer.map((frame, index) => [`server ${String(index)} ✓ ${"x".repeat(index * 40)}`, ...frame.attachments]);

/** The arguments of each event of the client. */
const fromClient = Array.from({ length: 9 }, (_, index) => [`client ${String(index)} ✓ ${"y".repeat(index * 40)}`, ...(index % 3 === 2 ? [new Uint8Array([index, 0, 255])] : [])]);

/** The same events of the server on HTTP long-polling and on WebSocket. */
const script: SessionScript = {
  ...webSocketScript(fromServer.flatMap((frame) => sioFrames([frame], 5))),
  polls: [connectMain(), ...[0, 3, 6].map((from) => sioReply(fromServer.slice(from, from + 3), { delayMs: 10 }))],
};

interface Faulted {
  readonly session: SioSession;
  /** The counts of the faults that occurred. */
  faults(): Readonly<Record<string, number>>;
}

/** This function starts a session through a fault proxy. */
async function faulted(transport: PollingTransport, route: (server: { readonly port: number }) => Promise<FaultRoute>): Promise<Faulted> {
  let started: FaultRoute | undefined;
  const session = await startSioSession(transport, { ...script, route: async (server) => (started = await route(server)) });
  sessions.push(session);
  return { session, faults: () => (started === undefined ? {} : faultCounts(started.proxy)) };
}

/** The arguments of the events that the client gave to the application. */
const received = (s: SioSession): unknown[] => s.eventsOf("/").filter((event) => event.kind === "event").map((event) => event.args);

/** The arguments of the events of the client that the server got. The attachment comes in place of its placeholder. */
function arrived(s: SioSession): unknown[] {
  return s.delivered().frames.flatMap((frame) => (frame === undefined || !frame.packet.type.endsWith("EVENT") ? [] : [[(frame.packet.data as unknown[])[1], ...frame.attachments]]));
}

describe.runIf(suiteEnabled)("socket.io-client behind a fault proxy", () => {
  describe.each(all)("$name", (transport) => {
    it.each(seeds)("faults-whole: [SIO5-PE-3] [SIO5-PE-4] a split, a delay or a stall changes no event and no attachment, seed %s", async (seed) => {
      const { session: s, faults } = await faulted(transport, faulty(wholeFaults, seed));
      const socket = s.socket("/");
      await s.next("connect");
      for (const args of fromClient) {
        socket.emit("news", ...args);
        await pause(5);
      }
      await until(() => received(s).length >= expected.length && arrived(s).length >= fromClient.length, 10_000);
      expect(received(s)).toEqual(expected);
      expect(arrived(s)).toEqual(fromClient);
      expect(s.eventsOf("/").filter((event) => event.kind === "disconnect")).toEqual([]);
      expect(Object.keys(faults()).length, "The plan caused no fault, so this check examined nothing.").toBeGreaterThan(0);
    });

    it.each(seeds)("faults-loss: [SIO5-PE-4] after a cut or a reset, the client gives a prefix of the events and tells the loss, seed %s", async (seed) => {
      // A cut in the body of a reply of `Fetch` is the finding F0026, so its faults are at the start of a connection.
      const spec = transport.name === "Fetch" ? { ...lossFaults, within: { frame: 1 } } : lossFaults;
      const { session: s, faults } = await faulted(transport, transport === webSocketTransport ? faulty(spec, seed) : through(after(1, faultPlan(spec, seed))));
      s.socket("/");
      // A failure before the CONNECT packet of the server gives connect_error, and then also disconnect.
      const count = (kind: SocketEventKind): number => s.eventsOf("/").filter((event) => event.kind === kind).length;
      const ended = (): number => count("disconnect") + count("connect_error");
      await until(() => ended() > 0 || received(s).length >= expected.length, 10_000);
      await pause(100);
      console.info(`faults of ${transport.name}, seed ${seed}: ${JSON.stringify(faults())}, ${String(received(s).length)} of ${String(expected.length)} events`);
      expect(received(s)).toEqual(expected.slice(0, received(s).length));
      expect(count("disconnect")).toBeLessThanOrEqual(1);
      expect(count("connect_error")).toBeLessThanOrEqual(1);
      if (received(s).length < expected.length) expect(ended(), "The client lost an event and did not tell the application.").toBeGreaterThan(0);
    });
  });

  it("faults-reconnect: [SIO5-CN-1] after a reset, the client opens a new session and sends the events of the gap one time", async () => {
    let started: FaultRoute | undefined;
    // The reset is before the third frame of the server: after the open packet and the CONNECT packet.
    const plan = faultPlanOf([{ kind: "reset", connection: 0, direction: "down", at: { frame: 3 } }]);
    const s = await startSioSession(
      webSocketTransport,
      {
        webSockets: [
          { steps: [openFrame(), { receive: 1 }, ...sioFrames([connectReply("sid-one")], 50), ...sioFrames([{ type: "EVENT", nsp: "/", data: ["lost"] }], 100)] },
          { steps: [openFrame({ sid: "wirelab-sid-2" }), { receive: 1 }, ...sioFrames([connectReply("sid-two")], 50)] },
        ],
        route: async (server) => (started = await through(plan)(server)),
      },
      { reconnection: true, reconnectionDelay: 200, reconnectionDelayMax: 200, randomizationFactor: 0 },
    );
    sessions.push(s);
    const socket = s.socket("/");
    await s.next("connect");
    expect(socket.id).toBe("sid-one");
    await s.next("disconnect");
    for (const part of ["one", "two", "three"]) socket.emit("gap", part);
    await s.next("connect");
    expect(socket.id).toBe("sid-two");
    expect(await until(() => framesOf(s.sent(1), "EVENT").length >= 3, 3_000)).toBe(true);
    await pause(200);
    // The first packet of the new session is CONNECT, and then each event of the gap one time, in order.
    expect(s.sent(1).frames.map((frame) => [frame?.packet.type, frame?.packet.data])).toEqual([
      ["CONNECT", undefined],
      ["EVENT", ["gap", "one"]],
      ["EVENT", ["gap", "two"]],
      ["EVENT", ["gap", "three"]],
    ]);
    expect(s.webSockets()).toHaveLength(2);
    expect(started === undefined ? {} : faultCounts(started.proxy)).toEqual({ reset: 1 });
  });
});
