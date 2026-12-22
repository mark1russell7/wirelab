// The checks of the client behind a fault proxy. A fault plan is data with a seed, so a run applies the same faults
// again. The first check keeps each byte: the application must see no fault. The second check ends connections: the
// client must tell the application about each loss. The proxy needs TCP, so these checks operate only in Node.js.
import { faultPlan, faultPlanOf } from "@mark1russell7/rigor-chaos";
import { after, faultCounts, faulty, lossFaults, through, wholeFaults, type FaultRoute } from "@wirelab/suite-engineio/stress";
import { afterEach, describe, expect, it } from "vitest";
import { arrayFrame, heartbeatFrame, openFrame } from "./codec.ts";
import { pause, startSession, suiteEnabled, transports, until, type Session, type SessionScript, type TransportName } from "./harness.ts";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((item) => item.end()));
});

const seeds = ["a", "b", "c"];
const fromServer = Array.from({ length: 12 }, (_, index) => `server ${String(index)} ${"x".repeat(index * 40)}`);
const fromClient = Array.from({ length: 12 }, (_, index) => `client ${String(index)} ${"y".repeat(index * 40)}`);

/** Each array frame holds two messages, and a heartbeat frame is in the middle. */
const script: SessionScript = {
  frames: [openFrame, arrayFrame(fromServer.slice(0, 2)), arrayFrame(fromServer.slice(2, 4)), arrayFrame(fromServer.slice(4, 6)), heartbeatFrame, arrayFrame(fromServer.slice(6, 8)), arrayFrame(fromServer.slice(8, 10)), arrayFrame(fromServer.slice(10))],
  gapMs: 10,
};

interface Faulted {
  readonly session: Session;
  /** The counts of the faults that occurred. */
  faults(): Readonly<Record<string, number>>;
}

/** This function starts a session through a fault proxy. */
async function faulted(name: TransportName, route: (server: { readonly port: number }) => Promise<FaultRoute>): Promise<Faulted> {
  let started: FaultRoute | undefined;
  const session = await startSession(script, { transports: [name] }, async (server) => (started = await route(server)));
  sessions.push(session);
  return { session, faults: () => (started === undefined ? {} : faultCounts(started.proxy)) };
}

describe.runIf(suiteEnabled)("sockjs-client behind a fault proxy", () => {
  describe.each(transports)("%s", (name) => {
    it.each(seeds)("faults-whole: [SJ-PF-3] [SJ-JU-1] a split, a delay or a stall changes no message, seed %s", async (seed) => {
      const { session: s, faults } = await faulted(name, faulty(wholeFaults, seed));
      await s.opened();
      for (const text of fromClient) {
        s.socket.send(text);
        await pause(5);
      }
      await until(() => s.messages.length >= fromServer.length && s.sent().length >= fromClient.length, 10_000);
      expect(s.messages).toEqual(fromServer);
      expect(s.sent()).toEqual(fromClient);
      expect(s.closed()).toBeUndefined();
      expect(Object.keys(faults()).length, "The plan caused no fault, so this check examined nothing.").toBeGreaterThan(0);
    });

    it.each(seeds)("faults-loss: [SJ-PF-3] after a cut or a reset, the client gives a prefix of the messages and one close event, seed %s", async (seed) => {
      // The first connection has the request of `/info`. It passes, so that the client chooses the transport.
      // A cut in the body of a reply is the finding F0097 on the two transports of XHR, so their faults are at the start
      // of a connection.
      const spec = name.startsWith("xhr") ? { ...lossFaults, within: { frame: 1 } } : lossFaults;
      const { session: s, faults } = await faulted(name, through(after(1, faultPlan(spec, seed))));
      await until(() => s.closed() !== undefined || s.messages.length >= fromServer.length, 10_000);
      await pause(100);
      console.info(`faults of ${name}, seed ${seed}: ${JSON.stringify(faults())}, ${String(s.messages.length)} of ${String(fromServer.length)} messages, close: ${String(s.closed()?.code)}`);
      expect(s.messages).toEqual(fromServer.slice(0, s.messages.length));
      expect(s.closes.length).toBeLessThanOrEqual(1);
      if (s.messages.length < fromServer.length) expect(s.closed(), "The client lost a message and gave no close event.").toBeDefined();
    });
  });

  // client bug: F0097. The XHR driver of Node.js listens for no error of a response. Thus a connection that ends in a
  // reply gives no close event, and readyState stays OPEN.
  it.fails("response-cut: a connection that ends in the reply of xhr_streaming gives a close event", async () => {
    // The down direction of the second connection has the head of the reply, the prelude, and then one frame each.
    const plan = faultPlanOf([{ kind: "cut", connection: 1, direction: "down", at: { frame: 4 } }]);
    const { session: s, faults } = await faulted("xhr-streaming", through(plan));
    await s.opened();
    // This check examines nothing when the plan did not cut the connection. Then it passes, and `it.fails` fails.
    if (!(await until(() => (faults()["cut"] ?? 0) > 0, 3_000))) {
      console.info("harness fault: the proxy did not cut the connection");
      return;
    }
    await until(() => s.closed() !== undefined, 1_000);
    if (s.closed() === undefined) console.info(`client bug evidence: 1 s after the cut, the client gave no close event, and readyState is ${String(s.socket.readyState)}`);
    expect(s.closed()).toBeDefined();
  });
});
