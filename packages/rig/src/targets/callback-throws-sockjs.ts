/**
 * The target of C010 for `sockjs-client` on the transport `xhr-polling`. The scripted server of `@wirelab/suite-sockjs`
 * sends one frame with three messages, and then a frame with a fourth message on the next poll. In a bad case, one
 * callback throws at the first message.
 *
 * The client dispatches each event in the response handler of its HTTP driver. Thus the exception goes up into Node and
 * becomes an uncaught exception. The rig starts each case in a worker of `src/scenario-run.ts`, and the worker records
 * the exception. The parent gives the value that the scenario gives.
 *
 * The scripted server listens on the route of `src/peer-route.ts`. Thus at the rung `container`, each request of the
 * client goes through the fault proxy. The proxy splits and delays the response of a poll.
 */
import { arrayFrame, openFrame, until, type Session } from "@wirelab/suite-sockjs";
import { outcomeOf } from "../outcome.ts";
import { runScenario } from "../scenario-run.ts";
import { startRoutedSession } from "./routed-session.ts";
import type { EscapeOutcome, EscapeScenarios, ValueCase, ValueTarget } from "./target.ts";

/** The messages of the frame of the second poll. The callback of a bad case throws at the first one. */
const FRAME_MESSAGES = ["1", "2", "3"];

/** The message of the frame of the third poll. A client that polls again after the exception gets it. */
const LATE_MESSAGE = "4";

/**
 * The count of the receiving requests of a run with no throw. The client sends one request for each of the three
 * frames. Then it sends the request that the server holds.
 */
const RECEIVES_OF_A_FULL_RUN = 4;

/**
 * The time in ms that a case waits for the open event, and then for the held request. A run with no throw gets to the
 * held request in much less time. A bad case waits the full time, because its client stops its polls.
 */
const WINDOW_MS = 3_000;

/** The option `timeout` of the client in ms. */
const TIMEOUT_MS = 6_000;

/** The time in ms that the worker waits after the scenario for late escapes. */
const SETTLE_MS = 100;

/** The time limit of each case in ms. It is longer than the limit of a worker. Thus a fault of a worker gives its own report. */
const LIMIT_MS = 40_000;

/** The callback that throws at the first message, or `none`. */
type Thrower = "none" | "onmessage" | "listener 1";

/** The part of the client that the scenario sets: its `onmessage` handler. */
type HandlerClient = Session["socket"] & { onmessage: ((event: { readonly data?: unknown }) => void) | null };

/** The error that a callback of a bad case throws. */
const thrown = (): Error => new Error("the callback of the rig throws");

/**
 * This function opens a session on `xhr-polling` with an `onmessage` handler and two `message` listeners. The callback
 * `thrower` throws at the first message. The function gives each callback that started, each close event, and then the
 * value of `readyState`.
 */
async function listenerRun(thrower: Thrower): Promise<EscapeOutcome> {
  const frames = [openFrame, arrayFrame(FRAME_MESSAGES), arrayFrame([LATE_MESSAGE])];
  const s = await startRoutedSession({ info: { websocket: false }, frames }, { transports: ["xhr-polling"], timeout: TIMEOUT_MS });
  const ran: string[] = [];
  const socket = s.socket as HandlerClient;
  socket.onmessage = (event) => {
    ran.push(`onmessage ${String(event.data)}`);
    if (thrower === "onmessage" && event.data === FRAME_MESSAGES[0]) throw thrown();
  };
  socket.addEventListener("message", (event) => {
    ran.push(`listener 1 ${String(event.data)}`);
    if (thrower === "listener 1" && event.data === FRAME_MESSAGES[0]) throw thrown();
  });
  socket.addEventListener("message", (event) => ran.push(`listener 2 ${String(event.data)}`));
  socket.addEventListener("close", (event) => ran.push(`close ${String(event.code)}`));
  try {
    await s.opened(WINDOW_MS);
    await until(() => s.receives().length >= RECEIVES_OF_A_FULL_RUN, WINDOW_MS);
    return { settled: true, outcome: JSON.stringify([...ran, `readyState ${String(s.socket.readyState)}`]) };
  } finally {
    await s.end();
  }
}

/** The scenarios of this module. The worker of `src/scenario-run.ts` starts one of them by its name. */
export const scenarios: EscapeScenarios = {
  "no-throw": () => listenerRun("none"),
  "onmessage-throws": () => listenerRun("onmessage"),
  "listener-throws": () => listenerRun("listener 1"),
};

/**
 * This function gives the callbacks of a run in the DOM `EventTarget`. Each callback starts for each message. No close
 * occurs, so `readyState` stays 1 (open).
 */
function fullRun(): readonly string[] {
  return [...FRAME_MESSAGES, LATE_MESSAGE].flatMap((message) => [`onmessage ${message}`, `listener 1 ${message}`, `listener 2 ${message}`]).concat(["readyState 1"]);
}

/**
 * This function gives the value of the scenario `scenario`. A worker that gives no outcome is a fault of the rig, so the
 * function throws.
 */
async function scenarioValues(scenario: string): Promise<readonly string[]> {
  const { report } = await runScenario(import.meta.url, scenario, { settleMs: SETTLE_MS });
  if (report.outcome === undefined) throw new Error(report.fault ?? "The worker gave no outcome.");
  return JSON.parse(report.outcome.outcome) as string[];
}

/** This function gives the case of the scenario `scenario`. A control has only the dimension `event`. */
function sockCase(scenario: keyof typeof scenarios, callback: string | undefined, what: string): ValueCase {
  return {
    dims: callback === undefined ? { event: "message" } : { event: "message", callback },
    detail: `message | ${what}`,
    ...(callback === undefined ? { control: true } : {}),
    expected: fullRun(),
    run: () => outcomeOf(() => scenarioValues(scenario), LIMIT_MS),
  };
}

/**
 * The target `sockjs-client/listener-throws`. The event target of the client starts its callbacks with no catch. An
 * exception stops the other callbacks and the rest of the frame. The receiver of `xhr-polling` then does not emit its
 * close, so the client does not poll again and stays open (F0091).
 */
export const sockListenerTarget: ValueTarget = {
  id: "sockjs-client/listener-throws",
  package: "sockjs-client",
  version: "1.6.1",
  cases: [
    sockCase("no-throw", undefined, "no callback throws, on xhr-polling"),
    sockCase("onmessage-throws", "on* handler", "onmessage throws at the first message of a frame, on xhr-polling"),
    sockCase("listener-throws", "addEventListener listener", "the first listener throws at the first message of a frame, on xhr-polling"),
  ],
};
