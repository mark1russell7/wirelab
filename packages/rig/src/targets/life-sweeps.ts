/**
 * The sweeps on the life of the sessions of `session-clients.ts`. The classes are C006 (a listener that stays), C007 (a
 * session that does not end), C010 (a listener that throws), C011 (an old connection), C016 (a message after the
 * close), C045 (the wait before a retry) and C046 (a stalled handshake).
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { runScenario } from "../scenario-run.ts";
import { RETRY_MS, sessionClients, startSessionPeer, type Gate, type Listener, type PeerConnection, type SessionClient, type SessionHandle, type SessionOptions, type SessionPeer } from "./session-clients.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { EscapeScenarios, ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens its session or gets a message. */
const OPEN_MS = 4_000;

/** The time in ms in which a late event of a client occurs. */
export const LATE_MS = 300;

/** The time in ms in which a stop or a cut ends a session. */
const END_MS = 2_500;

/** One session of a probe. */
interface Session {
  readonly peer: SessionPeer;
  readonly handle: SessionHandle;
  /** The count of the open events, and of the end events. */
  readonly events: { opened: number; ended: number };
}

/** This function makes a client and its peer. It starts the client, and it waits for the open session when the peer accepts it. */
async function startSession(client: SessionClient, options: SessionOptions = {}, gate: Gate = "accept"): Promise<Session> {
  const peer = await startSessionPeer(client, gate);
  const handle = client.make(`${peer.origin}/base/x`, options);
  const events = { opened: 0, ended: 0 };
  handle.onOpen(() => (events.opened += 1));
  handle.onEnd(() => (events.ended += 1));
  handle.start();
  if (gate === "accept") await until("the open session", () => events.opened > 0 && peer.connections[0]?.ready() === true, OPEN_MS);
  return { peer, handle, events };
}

/** This function runs `use` on a session of `client`, and then ends the client and the peer. */
export async function withSessionOf<T>(client: SessionClient, use: (session: Session) => Promise<T>, options: SessionOptions = {}, gate: Gate = "accept"): Promise<T> {
  const session = await startSession(client, options, gate);
  try {
    return await use(session);
  } finally {
    const stopped = Promise.resolve(session.handle.stop()).catch(() => undefined);
    await session.peer.close();
    await Promise.race([stopped, tick(LATE_MS)]);
  }
}

/** This function gives the last connection of `peer`. */
export function lastConnection(peer: SessionPeer): PeerConnection {
  const connection = peer.connections.at(-1);
  if (connection === undefined) throw new Error("The peer has no connection.");
  return connection;
}

/** This function sends `value` until a listener gets it. A subscription of a client can be on its way to the peer. */
export async function delivered(peer: SessionPeer, value: string, done: () => boolean): Promise<void> {
  const end = Date.now() + OPEN_MS;
  while (!done()) {
    if (Date.now() > end) throw new Error(`No listener got the message "${value}".`);
    lastConnection(peer).send(value);
    await waitAtMost(done, 50);
  }
}

/** The control of each target: a listener gets a message of an open session. */
const messageControl = (client: SessionClient): SweepCase => ({
  detail: "control: a listener gets a message",
  control: true,
  expected: ["got a"],
  call: () =>
    withSessionOf(client, async ({ peer, handle }) => {
      const items: unknown[] = [];
      handle.on((value) => items.push(value));
      await delivered(peer, "a", () => items.length > 0);
      return [`got ${String(items[0])}`];
    }),
});

/** The cases of each topic of this module, for one client. */
const topics = new Map<string, (client: SessionClient) => readonly SweepCase[]>();

/** This function gives the cases of `topic` for `client`, with the control. A client that is not in the table of the sessions uses it. */
export function topicCases(topic: string, client: SessionClient): readonly SweepCase[] {
  const cases = topics.get(topic);
  if (cases === undefined) throw new Error(`No sweep of the sessions has the topic "${topic}".`);
  return [messageControl(client), ...cases(client)];
}

/** This function gives the targets `topic` of the clients that `select` takes. */
function sessionTargets(topic: string, select: (client: SessionClient) => boolean, cases: (client: SessionClient) => readonly SweepCase[]): readonly ValueTarget[] {
  topics.set(topic, cases);
  return sessionClients.filter(select).map((client) => sweepTarget(client.package, topic, topicCases(topic, client)));
}

setFlagsFromString("--expose-gc");

/** The garbage collection of the process. */
const collect = runInNewContext("gc") as () => void;

/** This function gives the count of the values of `refs` that stay after the garbage collection. A cache of the engine can hold one of them. */
export async function heldAfterGc(refs: readonly WeakRef<object>[]): Promise<number> {
  let held = refs.length;
  for (let turn = 0; turn < 10 && held > 1; turn += 1) {
    await tick();
    collect();
    held = refs.filter((one) => one.deref() !== undefined).length;
  }
  return held;
}

/** The count of the listeners that a case adds and removes. */
const CYCLES = 20;

/**
 * This function adds a listener to `handle`, waits for its message, and removes it. It gives a weak reference to the
 * listener. No frame of the caller holds the listener, so the garbage collection can free it.
 */
async function listenerCycle(peer: SessionPeer, handle: SessionHandle, round: number): Promise<WeakRef<Listener>> {
  const items: unknown[] = [];
  const listener: Listener = (value) => items.push(value);
  const off = handle.on(listener);
  await delivered(peer, `round ${String(round)}`, () => items.length > 0);
  await off();
  return new WeakRef(listener);
}

/** This function gives the count of the listeners that stay after `CYCLES` rounds of on and off. */
async function keptListeners(client: SessionClient): Promise<readonly string[]> {
  return withSessionOf(client, async ({ peer, handle }) => {
    // One listener stays for the whole session, so the removal of the others does not end it.
    handle.on(() => undefined);
    const kept: WeakRef<Listener>[] = [];
    for (let round = 0; round < CYCLES; round += 1) kept.push(await listenerCycle(peer, handle, round));
    const alive = await heldAfterGc(kept);
    return [alive <= 1 ? "each listener is free" : `kept listeners ${String(alive)}`];
  });
}

/** The targets of C006: a client keeps no listener that the app removed. `@supabase/realtime-js` has no function that removes one listener. */
export const keptListenerTargets: readonly ValueTarget[] = sessionTargets(
  "removed-listeners",
  (client) => client.package !== "@supabase/realtime-js",
  (client) => [{ dims: { cycle: "on/off", n: String(CYCLES), registration: "message handler" }, detail: `${String(CYCLES)} rounds of on and off`, expected: ["each listener is free"], call: () => keptListeners(client) }],
);

/** The targets of C007: the app gets the end of a session when the connection ends with no closing handshake. */
export const cutSessionTargets: readonly ValueTarget[] = sessionTargets(
  "cut-sessions",
  () => true,
  (client) => [
    {
      dims: { cause: "socket closes before the reply", phase: "open" },
      detail: "the peer cuts an open session",
      expected: ["the app gets the end"],
      call: () =>
        withSessionOf(client, async ({ peer, events }) => {
          lastConnection(peer).cut();
          return [(await waitAtMost(() => events.ended > 0, END_MS)) ? "the app gets the end" : "the app gets no end"];
        }),
    },
    {
      dims: { cause: "socket closes before the reply", phase: "connecting" },
      detail: "the peer cuts the connection before the handshake",
      expected: ["the app gets the end"],
      call: () => withSessionOf(client, async ({ events }) => [(await waitAtMost(() => events.ended > 0, END_MS)) ? "the app gets the end" : "the app gets no end"], {}, "refuse"),
    },
  ],
);

/** The clients whose listeners are the listeners of an event emitter. Its documentation stops the list at the first throw. */
const EMITTERS: readonly string[] = ["engine.io-client", "mqtt", "socket.io-client"];

/** This function gives what the second listener of `client` gets when the first one throws at the message a. */
export async function besideThrow(client: SessionClient, throws: boolean): Promise<string> {
  return withSessionOf(client, async ({ peer, handle }) => {
    const items: unknown[] = [];
    const first: unknown[] = [];
    handle.on((value) => {
      first.push(value);
      if (throws && value === "a") throw new Error("the listener of the rig throws");
    });
    handle.on((value) => items.push(value));
    // Each listener is on the peer after its first message.
    await delivered(peer, "start", () => first.length > 0 && items.length > 0);
    await tick(50);
    items.length = 0;
    const connection = lastConnection(peer);
    connection.send("a");
    // The two messages come in two reads of the socket.
    await tick(100);
    connection.send("b");
    await waitAtMost(() => items.includes("b"), LATE_MS * 3);
    return items.map(String).join(",");
  });
}

/** The scenarios of C010. A worker runs each one, because an exception of a listener can become an uncaught exception. */
export const scenarios: EscapeScenarios = Object.fromEntries(
  sessionClients.flatMap((client) => [true, false].map((throws) => [`${client.package} ${throws ? "throws" : "returns"}`, async () => ({ settled: true, outcome: await besideThrow(client, throws) })])),
);

/** This function gives the result of the scenario of a throw. The rule of an emitter is only that the next message comes. */
const throwText = (client: SessionClient, got: string): string => (EMITTERS.includes(client.package) && got.endsWith("b") ? "a,b" : got);

/** This function starts the scenario of `client` in a worker, and gives the messages of the second listener. */
async function throwRun(client: SessionClient, throws: boolean): Promise<readonly string[]> {
  const { report } = await runScenario(import.meta.url, `${client.package} ${throws ? "throws" : "returns"}`, { settleMs: 20 });
  if (report.fault !== undefined) throw new Error(report.fault);
  return [`the second listener gets ${throwText(client, report.outcome?.outcome ?? "") || "nothing"}`];
}

/** The targets of C010: a listener that throws does not stop the other listeners, and the next message comes. */
export const throwingListenerTargets: readonly ValueTarget[] = sessionTargets(
  "throwing-listener",
  () => true,
  (client) => [
    { dims: { callback: "addEventListener listener", event: "message" }, detail: "control: no listener throws", control: true, expected: ["the second listener gets a,b"], call: () => throwRun(client, false) },
    { dims: { callback: "addEventListener listener", event: "message" }, detail: "the first of two listeners throws at the first message", expected: ["the second listener gets a,b"], call: () => throwRun(client, true) },
  ],
);

/**
 * This function stops `client` and starts it again at once. The peer does not answer the closing handshake of the old
 * connection. The peer sends a late message on it and then cuts it, while the new connection is open.
 */
async function oldConnection(client: SessionClient, late: boolean): Promise<readonly string[]> {
  return withSessionOf(client, async ({ peer, handle, events }) => {
    const items: unknown[] = [];
    handle.on((value) => items.push(value));
    await delivered(peer, "first", () => items.length > 0);
    const old = lastConnection(peer);
    if (late) old.hold();
    void Promise.resolve(handle.stop()).catch(() => undefined);
    // The control starts the client after the end of the old connection.
    if (!late) {
      await until("the end of the old connection", () => !old.open(), OPEN_MS);
      await tick(LATE_MS);
    }
    // Each client that refuses a start before the end of its stop gets a second start after it.
    const restart = async (): Promise<void> => {
      try {
        await handle.start();
      } catch {
        // The client is not stopped yet.
      }
    };
    await restart();
    await waitAtMost(() => peer.connections.length > 1, LATE_MS);
    if (late) {
      old.send("late");
      await tick(20);
      old.cut();
    }
    const again = async (): Promise<boolean> => {
      for (let turn = 0; turn < 10 && peer.connections.length < 2; turn += 1) {
        await restart();
        await waitAtMost(() => peer.connections.length > 1, LATE_MS);
      }
      return peer.connections.length > 1;
    };
    if (!(await again())) throw new Error("The client did not start again.");
    await until("the second session", () => events.opened > 1, OPEN_MS);
    await tick(LATE_MS);
    items.length = 0;
    // A client with a subscription for each connection gets a new listener.
    if (client.package === "@stomp/stompjs" || client.package === "rxjs") handle.on((value) => items.push(value));
    await tick(50);
    const live = lastConnection(peer);
    if (!live.open()) return ["the new connection is closed"];
    live.send("next");
    await waitAtMost(() => items.includes("next"), END_MS);
    return [`the new connection gives ${items.join(",")}`, `connections ${String(peer.connections.filter((one) => one.open()).length)}`];
  });
}

/** The targets of C011: a late message and a late end of the old connection change nothing on the new connection. */
export const oldConnectionTargets: readonly ValueTarget[] = sessionTargets(
  "old-connection",
  (client) => client.restarts,
  (client) =>
    [false, true].map(
      (late): SweepCase => ({
        dims: { late: "close event", trigger: "stop() then start()" },
        detail: late ? "the old connection ends late" : "control: the old connection ends in time",
        control: !late,
        expected: ["the new connection gives next", "connections 1"],
        call: () => oldConnection(client, late),
      }),
    ),
);

/** The targets of C016: a message of the peer after the stop does not go to the app. A client whose stop is a handshake is not here. */
export const lateMessageTargets: readonly ValueTarget[] = sessionTargets(
  "message-after-close",
  // `deactivate()` of `@stomp/stompjs` waits for the receipt of the server. The messages before the receipt go to the app by design.
  (client) => client.package !== "@stomp/stompjs",
  (client) => [
    {
      dims: { after: "local close()", direction: "inbound", frame: "data" },
      detail: "a message that comes after the stop",
      expected: ["late messages 0"],
      call: () =>
        withSessionOf(client, async ({ peer, handle }) => {
          const items: unknown[] = [];
          handle.on((value) => items.push(value));
          await delivered(peer, "a", () => items.length > 0);
          const connection = lastConnection(peer);
          connection.hold();
          items.length = 0;
          void Promise.resolve(handle.stop()).catch(() => undefined);
          connection.send("late");
          await tick(LATE_MS);
          connection.release();
          return [`late messages ${String(items.filter((one) => one === "late").length)}`];
        }),
    },
  ],
);

/** The time in ms after a stop in which a client with a retry connects again. It is longer than the first wait of each client. */
const QUIET_MS = Math.max(RETRY_MS * 6, 1_200);

/** This function cuts a session of `client`. The app stops the client in the wait before its retry, or it does not. */
async function retryWait(client: SessionClient, stop: boolean): Promise<readonly string[]> {
  return withSessionOf(
    client,
    async ({ peer, handle, events }) => {
      peer.setGate("refuse");
      const before = peer.accepted();
      lastConnection(peer).cut();
      await until("the end of the session", () => events.ended > 0, END_MS);
      if (stop) void Promise.resolve(handle.stop()).catch(() => undefined);
      // A retry that started before the stop can get to the peer.
      await tick(20);
      const started = stop ? peer.accepted() : before;
      await waitAtMost(() => peer.accepted() > started, stop ? QUIET_MS : OPEN_MS);
      return [peer.accepted() > started ? "a new connection" : "no new connection"];
    },
    { retry: true },
  );
}

/** The targets of C045: a stop in the wait before a retry ends the wait. */
export const retryStopTargets: readonly ValueTarget[] = sessionTargets(
  "stop-in-backoff",
  (client) => client.reconnects,
  (client) => [
    { detail: "control: the client connects again after a cut", control: true, expected: ["a new connection"], call: () => retryWait(client, false) },
    { dims: { clients: "1", input: "abort during the delay" }, detail: "the app stops the client in the wait before the retry", expected: ["no new connection"], call: () => retryWait(client, true) },
  ],
);

/** The targets of C046: a stop ends a connection whose handshake gets no answer. */
export const stalledHandshakeTargets: readonly ValueTarget[] = sessionTargets(
  "stalled-handshake",
  // `viem` gives the object with `close()` only after the handshake. Its case is a call with a time-out.
  (client) => client.package !== "viem",
  (client) => [
    {
      dims: { control: "stop()", stall: "before headers", transport: "streaming" },
      detail: "the app stops the client while the peer does not answer the handshake",
      expected: ["the connection ends"],
      call: async () => {
        const { peer, handle } = await startSession(client, {}, "stall");
        try {
          await until("the request of the handshake", () => peer.stalled() > 0, OPEN_MS);
          void Promise.resolve(handle.stop()).catch(() => undefined);
          return [(await waitAtMost(() => peer.stalled() === 0, END_MS)) ? "the connection ends" : "the connection stays open"];
        } finally {
          await peer.close();
        }
      },
    },
  ],
);
