/**
 * The real-time provider of `aws-amplify` as a client of the session sweeps. The provider opens only a `wss:` URL, and
 * it takes the global WebSocket class. So each case runs in a worker, where a class of the rig opens the URL as `ws:`.
 * The provider waits 1 s after the last subscription before it closes, and 5 s after a cut before it connects again.
 */
import * as amplifyCore from "@aws-amplify/core";
import { generateClient } from "@aws-amplify/api-graphql/internals";
import { generateClient as fixedClient } from "amplify-api-graphql-4.10.3/internals";
import { WebSocket as UndiciWebSocket } from "undici";
import { runScenario } from "../scenario-run.ts";
import { besideThrow, delivered, lastConnection, LATE_MS, topicCases, withSessionOf } from "./life-sweeps.ts";
import type { PeerConnection, SessionClient } from "./session-clients.ts";
import { watchTimers } from "./socket-sweeps.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { EscapeScenarios, ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The package of the target: it has the GraphQL client of `aws-amplify`. */
const PACKAGE = "@aws-amplify/api-graphql";

/** The function that makes the client. A scenario of the release 4.10.3 changes it, and each scenario has its own worker. */
let makeClient: unknown = generateClient;

/** The last URL that the provider opened. */
let lastUrl = "";

/** The WebSocket class of the worker. */
class LocalWebSocket extends UndiciWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    lastUrl = String(url);
    super(String(url).replace(/^wss:/, "ws:"), protocols);
  }
}

/** The observer of one subscription. */
interface Observer {
  next(value: { readonly data?: { readonly a?: unknown } }): void;
  error(error: unknown): void;
}

/** The part of the client that the rig uses. */
interface RealtimeClient {
  graphql(options: object, headers?: object): { subscribe(observer: Observer): { unsubscribe(): void } };
}

/** A message of the AppSync real-time protocol. */
interface AppSyncMessage {
  readonly type: string;
  readonly id?: string;
}

/** The time in ms after which the peer lets the client expect a sign of life. */
const TIMEOUT_MS = 300_000;

/** This function makes the peer half of a session. The peer answers the subscription `refused` with an error. */
const appSyncPeer =
  (timeoutMs: number = TIMEOUT_MS, refused = 0): SessionClient["serve"] =>
  (socket, hooks) => {
    const live = new Set<string>();
    let count = 0;
    const send = (message: object): void => socket.send(JSON.stringify(message));
    socket.on("message", (data: Buffer) => {
      const { type, id = "" } = JSON.parse(data.toString("utf8")) as AppSyncMessage;
      if (type === "connection_init") send({ type: "connection_ack", payload: { connectionTimeoutMs: timeoutMs } });
      if (type === "start") {
        count += 1;
        if (count === refused) return send({ type: "error", id, payload: { errors: [{ errorType: "Rig", message: "the peer refuses the subscription" }] } });
        live.add(id);
        send({ type: "start_ack", id });
        hooks.ready();
      }
      if (type === "stop") {
        live.delete(id);
        send({ type: "complete", id });
      }
    });
    return (value) => {
      for (const id of live) send({ type: "data", id, payload: { data: { a: value } } });
    };
  };

/** This function subscribes on the endpoint `url`, and gives the function that ends the subscription. */
function subscribe(url: string, observer: Partial<Observer>): () => void {
  (globalThis as { WebSocket: unknown }).WebSocket = LocalWebSocket;
  amplifyCore.Amplify.configure({ API: { GraphQL: { endpoint: url, region: "us-east-1", defaultAuthMode: "apiKey", apiKey: "da2-wirelab" } } });
  const client = (makeClient as (params: object) => RealtimeClient)({ amplify: amplifyCore.Amplify });
  const live = client.graphql({ query: "subscription S { a }" }).subscribe({ next: () => undefined, error: () => undefined, ...observer });
  return () => live.unsubscribe();
}

/** The provider of the client. It comes with each event of a connection state. */
interface Provider {
  readonly subscriptionObserverMap: ReadonlyMap<string, unknown>;
  readonly reconnectionMonitor: { readonly reconnectObservers: readonly unknown[] };
}

/** This function calls `run` with each connection state of the provider. */
const onState = (run: (state: string, provider: Provider) => void): (() => void) =>
  amplifyCore.Hub.listen("api", ({ payload }) => {
    const { connectionState, provider } = (payload as unknown as { readonly data?: { readonly connectionState?: string; readonly provider: Provider } }).data ?? {};
    if (connectionState !== undefined && provider !== undefined) run(connectionState, provider);
  });

/** The session client: one subscription stays from the start to the stop. */
const amplifySession = (serve: SessionClient["serve"]): SessionClient => ({
  package: PACKAGE,
  reconnects: true,
  restarts: true,
  serve,
  make: (url) => {
    const live: (() => void)[] = [];
    const listeners: (() => void)[] = [];
    const add = (run: (value: unknown) => void): (() => void) => {
      const off = subscribe(url, { next: ({ data }) => run(data?.a) });
      live.push(off);
      return off;
    };
    return {
      start: () => add(() => undefined),
      stop: () => {
        for (const end of [...live.splice(0), ...listeners.splice(0)]) end();
      },
      on: add,
      onOpen: (run) => listeners.push(onState((state) => state === "Connected" && run())),
      onEnd: (run) => {
        // The first state of a provider is Disconnected. It is an end only after a connect.
        let connecting = false;
        listeners.push(
          onState((state) => {
            if (/Disconnected|Disrupted/.test(state)) {
              if (connecting) run();
            } else connecting = true;
          }),
        );
      },
    };
  },
});

/** The client of the sweeps, with a peer that accepts each subscription. */
const amplify = amplifySession(appSyncPeer());

/** The time in ms in which the provider closes after its last subscription. */
const CLOSE_MS = 2_500;

/** The time in ms in which the provider connects again after a cut. */
const RECONNECT_MS = 6_500;

/** The ids of the messages `type` that the client sent on `connection`. */
const idsOf = (connection: PeerConnection | undefined, type: string): string[] =>
  (connection?.frames ?? []).map((frame) => JSON.parse(frame) as AppSyncMessage).filter((one) => one.type === type).map((one) => one.id ?? "");

/** This function ends one of two subscriptions, cuts the connection, and gives the subscriptions of the next one. */
const subscriptionsAfterCut = (): Promise<readonly string[]> =>
  withSessionOf(amplify, async ({ peer, handle }) => {
    const off = handle.on(() => undefined);
    await until("two subscriptions", () => idsOf(peer.connections[0], "start").length === 2, LATE_MS * 10);
    await tick(50);
    off();
    await until("the end of a subscription", () => idsOf(peer.connections[0], "stop").length === 1, LATE_MS * 10);
    const [first] = peer.connections;
    first?.cut();
    await waitAtMost(() => idsOf(peer.connections[1], "start").length > 0, RECONNECT_MS);
    await tick(100);
    return [`subscriptions ${String(idsOf(peer.connections[1], "start").length)}`];
  });

/** This function stops the client in the wait before its next connection, or it does not. */
const stopInWait = (stop: boolean): Promise<readonly string[]> =>
  withSessionOf(amplify, async ({ peer, handle, events }) => {
    lastConnection(peer).cut();
    await until("the end of the session", () => events.ended > 0, LATE_MS * 10);
    if (stop) handle.stop();
    return [(await waitAtMost(() => peer.connections.length > 1, RECONNECT_MS)) ? "a new connection" : "no new connection"];
  });

/** The count of the subscriptions of the case that starts and ends them. */
const CYCLES = 20;

/** This function starts and ends `CYCLES` subscriptions, and gives what the provider keeps for them. */
const keptObservers = (): Promise<readonly string[]> => {
  let provider: Provider | undefined;
  const off = onState((_state, one) => (provider = one));
  return withSessionOf(amplify, async ({ handle, peer }) => {
    for (let round = 0; round < CYCLES; round += 1) {
      const end = handle.on(() => undefined);
      await until("the subscription", () => idsOf(peer.connections[0], "start").length === round + 2, LATE_MS * 10);
      await tick(5);
      end();
      await until("the end of the subscription", () => idsOf(peer.connections[0], "stop").length === round + 1, LATE_MS * 10);
    }
    await tick(50);
    off();
    if (provider === undefined) throw new Error("The provider gave no connection state.");
    return [`subscriptions ${String(provider.subscriptionObserverMap.size)}`, `reconnect observers ${String(provider.reconnectionMonitor.reconnectObservers.length)}`];
  });
};

/** This function gives the texts of the credentials in the subprotocol and the start message of each connection. */
const credentials = (): Promise<readonly string[]> =>
  withSessionOf(amplify, async ({ peer }) => {
    lastConnection(peer).cut();
    await waitAtMost(() => idsOf(peer.connections[1], "start").length > 0, RECONNECT_MS);
    return peer.connections.map(({ frames }) => {
      const start = frames.map((frame) => JSON.parse(frame) as AppSyncMessage & { readonly payload?: { readonly extensions?: { readonly authorization?: Readonly<Record<string, string>> } } }).find((one) => one.type === "start");
      return `key ${start?.payload?.extensions?.authorization?.["x-api-key"] ?? "none"}`;
    });
  });

/** This function gives what each of two subscriptions gets when the peer refuses the second one. */
const refusedSubscription = (): Promise<readonly string[]> =>
  withSessionOf(amplifySession(appSyncPeer(TIMEOUT_MS, 2)), async ({ peer }) => {
    const ends: string[] = [];
    const url = `${peer.origin}/base/x`;
    const off = subscribe(url, { error: () => ends.push("error") });
    await waitAtMost(() => ends.length > 0, LATE_MS * 10);
    const items: unknown[] = [];
    const next = subscribe(url, { next: ({ data }) => items.push(data?.a) });
    await delivered(peer, "a", () => items.length > 0);
    off();
    next();
    return [`the refused subscription ends with ${ends.join(",") || "nothing"}`, `the next subscription gets ${String(items[0])}`];
  });

/** This function gives the values that the app gets for `values`. */
export const amplifyValues = (sent: readonly unknown[]): Promise<readonly string[]> =>
  withSessionOf(amplify, async ({ peer, handle }) => {
    const items: unknown[] = [];
    handle.on((value) => items.push(value));
    await delivered(peer, "ready", () => items.length > 0);
    await tick(50);
    items.length = 0;
    for (const value of sent) lastConnection(peer).send(value);
    await waitAtMost(() => items.length >= sent.length, LATE_MS * 3);
    return items.map((value) => JSON.stringify(value) ?? "undefined");
  });

/** This function gives what the client does when the peer announces the time limit `timeoutMs` and then sends nothing. */
const silentPeer = (timeoutMs: number): Promise<readonly string[]> =>
  withSessionOf(amplifySession(appSyncPeer(timeoutMs)), async ({ events }) => [(await waitAtMost(() => events.ended > 0, RECONNECT_MS)) ? "the client tells the loss" : "the client tells no loss"]);

/** This function ends the last subscription of a session, and gives what stays open. */
async function afterEnd(): Promise<{ readonly connections: number; readonly timers: number }> {
  const ledger = watchTimers();
  try {
    return await withSessionOf(amplify, async ({ peer, handle }) => {
      handle.stop();
      await waitAtMost(() => !lastConnection(peer).open(), CLOSE_MS);
      await tick(LATE_MS);
      // In the next turn of the event loop, the timer of the last wait is gone.
      await new Promise((resolve) => setImmediate(resolve));
      return { connections: peer.connections.filter((one) => one.open()).length, timers: ledger.active() };
    });
  } finally {
    ledger.stop();
  }
}

/** This function gives the URL of the WebSocket for the endpoint `endpoint` of the app. The host does not exist, or it refuses. */
async function realtimeUrl(endpoint: string): Promise<readonly string[]> {
  const off = subscribe(endpoint, {});
  await until("the URL of the WebSocket", () => lastUrl !== "", LATE_MS * 10);
  off();
  return [lastUrl];
}

/** The host of an AppSync API, with `{kind}` in the place of the kind of its endpoint. */
const HOST = `${"a".repeat(26)}.{kind}.us-east-1.amazonaws.com`;

/** The falsy values of a field of the data. */
const FALSY = ["", 0, false, null];

/** One case of the provider, with its topic. */
const own: Readonly<Record<string, readonly SweepCase[]>> = {
  "removed-subscriptions": [{ dims: { cycle: "subscribe/complete", n: String(CYCLES), registration: "subscriber map entry" }, detail: `${String(CYCLES)} subscriptions start and end`, expected: ["subscriptions 1", "reconnect observers 1"], call: keptObservers }],
  "throwing-listener": [
    { dims: { callback: "addEventListener listener", event: "message" }, detail: "control: no listener throws", control: true, expected: ["the second listener gets a,b"], call: async () => [`the second listener gets ${await besideThrow(amplify, false)}`] },
    { dims: { callback: "addEventListener listener", event: "message" }, detail: "the first of two listeners throws at the first message", expected: ["the second listener gets a,b"], call: async () => [`the second listener gets ${await besideThrow(amplify, true)}`] },
  ],
  "closed-timers": [{ dims: { phase: "open", trigger: "close()" }, detail: "the app ends the last subscription", expected: ["timers 0"], call: async () => [`timers ${String((await afterEnd()).timers)}`] }],
  "closed-connection": [{ dims: { phase: "open" }, detail: "the app ends the last subscription", expected: ["connections 0"], call: async () => [`connections ${String((await afterEnd()).connections)}`] }],
  "realtime-url": [
    { dims: { derived: "service" }, detail: "an endpoint of AppSync", expected: [`wss://${HOST.replace("{kind}", "appsync-realtime-api")}/graphql`], call: () => realtimeUrl(`https://${HOST.replace("{kind}", "appsync-api")}/graphql`) },
    { dims: { derived: "service" }, detail: "an endpoint on a host of the app", expected: ["wss://127.0.0.1:1/graphql/realtime"], call: () => realtimeUrl("https://127.0.0.1:1/graphql") },
  ],
  "live-after-cut": [{ dims: { operation: "subscribe", phase: "open" }, detail: "one of two subscriptions ended before the cut", expected: ["subscriptions 1"], call: subscriptionsAfterCut }],
  "stop-in-backoff": [
    { detail: "control: the client connects again after a cut", control: true, expected: ["a new connection"], call: () => stopInWait(false) },
    { dims: { clients: "1", input: "abort during the delay" }, detail: "the app stops the client in the wait before the retry", expected: ["no new connection"], call: () => stopInWait(true) },
  ],
  "session-credentials": [{ dims: { credential: "access token", path: "after reconnect" }, detail: "the API key on the first connection and after a cut", expected: ["key da2-wirelab", "key da2-wirelab"], call: credentials }],
  "refused-subscription": [{ dims: { call: "subscribe", reply: "one failure code among grants" }, detail: "the peer refuses the second of three subscriptions", expected: ["the refused subscription ends with error", "the next subscription gets a"], call: refusedSubscription }],
  "falsy-messages": FALSY.map((value) => ({ dims: { slot: "event data", value: value === "" ? "''" : String(value) }, detail: `the message ${JSON.stringify(value)}`, expected: [JSON.stringify(value), '"end"'], call: () => amplifyValues([value, "end"]) })),
  "keep-alive-limit": [
    { detail: "control: the peer announces 300000 ms and is silent", control: true, expected: ["the client tells no loss"], call: () => silentPeer(TIMEOUT_MS) },
    { dims: { limit: "keep-alive time" }, detail: "the peer announces 1000 ms and is silent", expected: ["the client tells the loss"], call: () => silentPeer(1_000) },
  ],
};

/** This function gives the cases of `topic`: the cases of this module, or the cases of the session sweeps. */
const casesOf = (topic: string): readonly SweepCase[] => {
  const cases = own[topic];
  if (cases === undefined) return topicCases(topic, amplify);
  return cases.some((one) => one.control) ? cases : [...topicCases("message-after-close", amplify).slice(0, 1), ...cases];
};

/** The topics of the session sweeps that the provider takes as they are. */
const SHARED = ["removed-listeners", "cut-sessions", "message-after-close", "stalled-handshake"];

/** The start of the name of a scenario on the release 4.10.3. */
const FIXED = "4.10.3 | ";

/** The scenarios of the worker: one for each case, and one for each case of the timers on the release 4.10.3. */
export const scenarios: EscapeScenarios = Object.fromEntries([
  ...[...Object.keys(own), ...SHARED].flatMap((topic) => casesOf(topic).map((one) => [`${topic} | ${one.detail}`, async () => ({ settled: true, outcome: JSON.stringify(await one.call()) })] as const)),
  ...casesOf("closed-timers").map(
    (one) =>
      [
        `${FIXED}closed-timers | ${one.detail}`,
        async () => {
          makeClient = fixedClient;
          return { settled: true, outcome: JSON.stringify(await one.call()) };
        },
      ] as const,
  ),
]);

/** This function runs the scenario `name` in a worker, and gives the values of its case. */
async function inWorker(name: string): Promise<readonly string[]> {
  const { report } = await runScenario(import.meta.url, name, { settleMs: 0, drainMs: 0 });
  if (report.fault !== undefined || report.outcome === undefined) throw new Error(report.fault ?? "The scenario gave no outcome.");
  return JSON.parse(report.outcome.outcome) as readonly string[];
}

/** This function gives the target of `topics`, with each case in a worker. */
const amplifyTargets = (topic: string): readonly ValueTarget[] => [sweepTarget(PACKAGE, topic, casesOf(topic).map((one) => ({ ...one, call: () => inWorker(`${topic} | ${one.detail}`) })))];

/**
 * The cases of the timers on `aws-amplify` 6.22.3, the first release with the fix of F0299. They pass there. Thus the fail
 * on the release 4.10.2 comes from the fault, not from the peer.
 */
const fixedTimerTarget: ValueTarget = {
  ...sweepTarget(PACKAGE, "closed-timers", casesOf("closed-timers").map((one) => ({ ...one, call: () => inWorker(`${FIXED}closed-timers | ${one.detail}`) }))),
  id: "aws-amplify-4.10.3/closed-timers",
  version: "4.10.3",
};

/** The targets of C004: the provider has no timer after its last subscription. */
export const amplifyTimerTargets: readonly ValueTarget[] = [...amplifyTargets("closed-timers"), fixedTimerTarget];

/** The targets of C005: the provider closes its connection after its last subscription. */
export const amplifyCloseTargets: readonly ValueTarget[] = amplifyTargets("closed-connection");

/** The targets of C048: the URL of the WebSocket comes from the endpoint of the app. */
export const amplifyUrlTargets: readonly ValueTarget[] = amplifyTargets("realtime-url");

/** The targets of C006: the provider keeps nothing for a subscription that ended. */
export const amplifyListenerTargets: readonly ValueTarget[] = [...amplifyTargets("removed-listeners"), ...amplifyTargets("removed-subscriptions")];

/** The targets of C007: the app gets the end of a connection. */
export const amplifyCutTargets: readonly ValueTarget[] = amplifyTargets("cut-sessions");

/** The targets of C010: an observer that throws does not stop the others. */
export const amplifyThrowTargets: readonly ValueTarget[] = amplifyTargets("throwing-listener");

/** The targets of C012: the next connection has only the live subscriptions. */
export const amplifyLiveTargets: readonly ValueTarget[] = amplifyTargets("live-after-cut");

/** The targets of C016: no message comes after the end of the subscription. */
export const amplifyLateTargets: readonly ValueTarget[] = amplifyTargets("message-after-close");

/** The targets of C030: the provider reads the time limit of the peer. */
export const amplifyLimitTargets: readonly ValueTarget[] = amplifyTargets("keep-alive-limit");

/** The targets of C032: only the refused subscription gets an error. */
export const amplifyRefusedTargets: readonly ValueTarget[] = amplifyTargets("refused-subscription");

/** The targets of C043: each falsy value of the data goes to the app. */
export const amplifyFalsyTargets: readonly ValueTarget[] = amplifyTargets("falsy-messages");

/** The targets of C045: a stop ends the wait before the next connection. */
export const amplifyRetryTargets: readonly ValueTarget[] = amplifyTargets("stop-in-backoff");

/** The targets of C046: a stop ends a connection whose handshake gets no answer. */
export const amplifyStallTargets: readonly ValueTarget[] = amplifyTargets("stalled-handshake");

/** The targets of C049: each connection carries the API key. */
export const amplifyCredentialTargets: readonly ValueTarget[] = amplifyTargets("session-credentials");
