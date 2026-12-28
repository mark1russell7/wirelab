// The checks of the client behind a fault proxy. A fault plan is data with a seed, so a run applies the same faults
// again. The first check keeps each byte: the application must see no fault. The second check ends connections: the
// client must tell the application about each loss. The proxy needs TCP, so these checks operate only in Node.js.
import { faultPlan } from "@mark1russell7/rigor-chaos";
import { afterEach, describe, expect, it } from "vitest";
import {
  frame,
  message,
  openFrame,
  pause,
  payload,
  startSession,
  startUpgrade,
  suiteEnabled,
  transports,
  until,
  upgradeCases,
  webSocketTransport,
  type PollingTransport,
  type Session,
  type SessionScript,
} from "./harness.ts";
import { after, faultCounts, faulty, lossFaults, through, wholeFaults, type FaultRoute } from "./stress.ts";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((item) => item.end()));
});

const seeds = ["a", "b", "c"];
const fromServer = Array.from({ length: 12 }, (_, index) => `server ${String(index)} ✓ ${"x".repeat(index * 40)}`);
const fromClient = Array.from({ length: 12 }, (_, index) => `client ${String(index)} ✓ ${"y".repeat(index * 40)}`);

/** The same messages of the server on HTTP long-polling and on WebSocket. One payload holds two messages. */
const script: SessionScript = {
  polls: Array.from({ length: 6 }, (_, index) => payload(fromServer.slice(index * 2, index * 2 + 2).map((text) => message(text)), { delayMs: 10 })),
  webSockets: [{ steps: [openFrame(), ...fromServer.map((text) => frame(message(text), 5))] }],
};

interface Faulted {
  readonly session: Session;
  /** The counts of the faults that occurred. */
  faults(): Readonly<Record<string, number>>;
}

/** This function starts a session through a fault proxy. */
async function faulted(start: (script: SessionScript) => Promise<Session>, parts: SessionScript, route: (server: { readonly port: number }) => Promise<FaultRoute>): Promise<Faulted> {
  let started: FaultRoute | undefined;
  const session = await start({ ...parts, route: async (server) => (started = await route(server)) });
  sessions.push(session);
  return { session, faults: () => (started === undefined ? {} : faultCounts(started.proxy)) };
}

/** The texts of the messages of the client that the server got on the two transports. */
function arrived(s: Session): unknown[] {
  return [...s.posted(), ...s.webSockets().flatMap((_, index) => s.sent(index))].filter((packet) => packet === undefined || packet.type === "message").map((packet) => packet?.data);
}

const all: readonly PollingTransport[] = [...transports, webSocketTransport];

describe.runIf(suiteEnabled)("engine.io-client behind a fault proxy", () => {
  describe.each(all)("$name", (transport) => {
    it.each(seeds)("faults-whole: [EIO4-PT-3] [EIO4-LP-3] a split, a delay or a stall changes no message, seed %s", async (seed) => {
      const { session: s, faults } = await faulted((parts) => startSession(transport, parts), script, faulty(wholeFaults, seed));
      await s.opened();
      for (const text of fromClient) {
        s.socket.send(text);
        await pause(5);
      }
      await until(() => s.messages.length >= fromServer.length && arrived(s).length >= fromClient.length, 10_000);
      expect(s.messages).toEqual(fromServer);
      expect(arrived(s)).toEqual(fromClient);
      expect(s.closed()).toBeUndefined();
      expect(Object.keys(faults()).length, "The plan caused no fault, so this check examined nothing.").toBeGreaterThan(0);
    });

    it.each(seeds)("faults-loss: [EIO4-PT-3] after a cut or a reset, the client gives a prefix of the messages and one close event, seed %s", async (seed) => {
      // The first connection passes, so that the session can open on WebSocket too. A cut in the body of a reply of
      // `Fetch` is the finding F0026, so the faults of that transport are at the start of a connection.
      const spec = transport.name === "Fetch" ? { ...lossFaults, within: { frame: 1 } } : lossFaults;
      const route = transport === webSocketTransport ? faulty(spec, seed) : through(after(1, faultPlan(spec, seed)));
      const { session: s, faults } = await faulted((parts) => startSession(transport, parts), script, route);
      let sent = 0;
      const timer = setInterval(() => {
        const text = fromClient[sent];
        if (text !== undefined && s.socket.readyState === "open") {
          s.socket.send(text);
          sent += 1;
        }
      }, 5);
      try {
        await until(() => s.closed() !== undefined || (s.messages.length >= fromServer.length && arrived(s).length >= fromClient.length), 10_000);
        await pause(100);
      } finally {
        clearInterval(timer);
      }
      console.info(`faults of ${transport.name}, seed ${seed}: ${JSON.stringify(faults())}, ${String(s.messages.length)} of ${String(fromServer.length)} messages, close: ${s.closed()?.detail ?? "none"}`);
      expect(s.messages).toEqual(fromServer.slice(0, s.messages.length));
      expect(arrived(s)).toEqual(fromClient.slice(0, arrived(s).length));
      expect(s.events.filter((event) => event.kind === "close").length).toBeLessThanOrEqual(1);
      const lost = s.messages.length < fromServer.length || arrived(s).length < fromClient.length;
      if (lost) expect(s.closed(), "The client lost a message and gave no close event.").toBeDefined();
    });
  });

  describe.each(upgradeCases)("$name", (upgradeCase) => {
    it.each(seeds)("faults-upgrade: [EIO4-UP-5] a split, a delay or a stall loses no message across the upgrade, seed %s", async (seed) => {
      const parts: SessionScript = {
        handshake: { upgrades: ["websocket"] },
        // The server answers each GET request with a noop packet, so that the client can pause HTTP long-polling.
        hold: payload([{ type: "noop", data: "" }], { delayMs: 100 }),
        webSockets: [{ steps: [{ receive: 1 }, frame({ type: "pong", data: "probe" }), { receive: 2 }, ...fromServer.map((text) => frame(message(text), 5))] }],
      };
      const { session: s, faults } = await faulted((full) => startUpgrade(upgradeCase, full), parts, faulty(wholeFaults, seed));
      await s.opened();
      for (const text of fromClient) {
        s.socket.send(text);
        await pause(5);
      }
      await until(() => s.messages.length >= fromServer.length && arrived(s).length >= fromClient.length, 10_000);
      expect(s.messages).toEqual(fromServer);
      expect(arrived(s)).toEqual(fromClient);
      expect(s.closed()).toBeUndefined();
      expect(Object.keys(faults()).length).toBeGreaterThan(0);
    });
  });
});
