/**
 * The targets of C010: an exception in one user callback stops the other callbacks. Each case registers callbacks for
 * one event on a socket in memory, and gives each callback that started. The DOM `EventTarget` starts each other listener
 * after an exception.
 *
 * The target of `sockjs-client` is in `callback-throws-sockjs.ts`. It reads its frames from a peer on the route.
 */
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { WebSocket as PartySocket } from "partysocket";
import { outcomeOf } from "../outcome.ts";
import { runScenario } from "../scenario-run.ts";
import { sockListenerTarget } from "./callback-throws-sockjs.ts";
import { memorySockets } from "./memory-socket.ts";
import type { EscapeOutcome, EscapeScenarios, ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. It is longer than the limit of a worker, so a fault of a worker gives its own report. */
const LIMIT_MS = 40_000;

/** The time in ms that a worker waits after its scenario for a late exception. */
const SETTLE_MS = 100;

/** The event of a case. */
type EventName = "message" | "close";

/** The callback that throws in a bad case. */
type Callback = "on* handler" | "onclose/onreconnect list";

/** This function gives a promise that settles after `ms` milliseconds. */
const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * This function gives the case of `call`. A control has only the dimension `event`, because no callback of a control
 * throws.
 */
function throwCase(event: EventName, callback: Callback | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: callback === undefined ? { event } : { event, callback },
    detail: `${event} | ${what}`,
    ...(callback === undefined ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The error that a callback of a bad case throws. */
const thrown = (): Error => new Error("the callback of the rig throws");

/**
 * This function opens a `partysocket` client on a socket in memory that echoes each frame. The client has an `onmessage`
 * handler and two `message` listeners. With `throws`, the handler throws. The outcome has each callback that started.
 */
async function partyMessage(throws: boolean): Promise<EscapeOutcome> {
  const { Socket } = memorySockets((socket, data) => socket.deliver(data));
  const client = new PartySocket("ws://peer.invalid/party", [], { WebSocket: Socket });
  const ran: string[] = [];
  client.onmessage = () => {
    ran.push("onmessage");
    if (throws) throw thrown();
  };
  client.addEventListener("message", () => ran.push("listener 1"));
  client.addEventListener("message", () => ran.push("listener 2"));
  try {
    await tick();
    client.send("rig");
    await tick();
    return { settled: true, outcome: JSON.stringify(ran) };
  } finally {
    client.close();
  }
}

/** The scenarios of this module. The worker of `src/scenario-run.ts` starts one of them by its name. */
export const scenarios: EscapeScenarios = {
  "no-throw": () => partyMessage(false),
  "onmessage-throws": () => partyMessage(true),
};

/**
 * This function gives the callbacks that the scenario `scenario` started, in their order. A worker runs the scenario,
 * because a client that obeys the rule reports the exception of a callback as an uncaught exception.
 */
async function scenarioValues(scenario: keyof typeof scenarios): Promise<readonly string[]> {
  const { report } = await runScenario(import.meta.url, scenario, { settleMs: SETTLE_MS });
  if (report.outcome === undefined) throw new Error(report.fault ?? "The worker gave no outcome.");
  return JSON.parse(report.outcome.outcome) as string[];
}

/**
 * The target `partysocket/handler-throws`. The `onmessage` handler starts before the listeners. An exception of the
 * handler stops the listeners.
 */
export const partyHandlerTarget: ValueTarget = {
  id: "partysocket/handler-throws",
  package: "partysocket",
  version: "1.3.0",
  cases: [
    throwCase("message", undefined, "no callback throws", ["onmessage", "listener 1", "listener 2"], () => scenarioValues("no-throw")),
    throwCase("message", "on* handler", "onmessage throws", ["onmessage", "listener 1", "listener 2"], () => scenarioValues("onmessage-throws")),
  ],
};

/**
 * This function starts a hub connection on a socket in memory with two `onclose` callbacks, and stops it. With `throws`,
 * the first callback throws. The function gives each callback that started.
 */
async function hubClose(throws: boolean): Promise<readonly string[]> {
  const { Socket } = memorySockets((socket, data) => {
    if (data.includes('"protocol"')) socket.deliver("{}\x1e");
  });
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: Socket };
  const connection = new HubConnectionBuilder()
    .withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions)
    .configureLogging(LogLevel.None)
    .build();
  const ran: string[] = [];
  connection.onclose(() => {
    ran.push("onclose 1");
    if (throws) throw thrown();
  });
  connection.onclose(() => ran.push("onclose 2"));
  await connection.start();
  await connection.stop();
  await tick();
  return ran;
}

/**
 * The target `@microsoft/signalr/onclose-throws`. The connection starts its `onclose` callbacks in a loop. An exception
 * of one callback stops the callbacks after it.
 */
export const hubCloseTarget: ValueTarget = {
  id: "@microsoft/signalr/onclose-throws",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    throwCase("close", undefined, "no callback throws", ["onclose 1", "onclose 2"], () => hubClose(false)),
    throwCase("close", "onclose/onreconnect list", "the first onclose throws", ["onclose 1", "onclose 2"], () => hubClose(true)),
  ],
};

/** The targets of C010, in the order of the report. */
export const callbackThrowTargets: readonly ValueTarget[] = [partyHandlerTarget, hubCloseTarget, sockListenerTarget];

/**
 * The targets of C010 that read their frames from a peer on the route. The rung `container` starts only these targets.
 * The targets of `partysocket` and `@microsoft/signalr` stay at the rung `process`. Their fault is in the dispatch of one
 * complete event. Thus a split of the stream does not change it.
 */
export const wireCallbackTargets: readonly ValueTarget[] = [sockListenerTarget];

/** The targets of C010 that run each case in a worker. A worker that gives no outcome is a fault of the rig. */
export const workerCallbackTargets: readonly ValueTarget[] = [partyHandlerTarget, sockListenerTarget];
