/**
 * The targets of C051: clients that read an optional global. Each case removes one global for one call in memory. It
 * compares the result of the call with the error or the fallback that the client documents.
 */
import PartySocket from "partysocket";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** The globals that a case can remove. Each one is a value of the dimension `global` of the catalog. */
export type OptionalGlobal = "WebSocket" | "crypto";

/**
 * This function starts `work` while `globalThis` has no property `name`, and then puts the property back. The work is
 * synchronous, so no other code runs while the global is absent.
 */
export function withoutGlobal<T>(name: OptionalGlobal | undefined, work: () => T): T {
  if (name === undefined) return work();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  if (descriptor === undefined) throw new Error(`The global ${name} is absent before the case.`);
  if (descriptor.configurable !== true) throw new Error(`The global ${name} cannot be removed.`);
  Reflect.deleteProperty(globalThis, name);
  try {
    return work();
  } finally {
    Object.defineProperty(globalThis, name, descriptor);
  }
}

/** This function gives the values of a call: "returns" and the shape of its value, or the name and message of its error. */
export function callValues(work: () => string): readonly string[] {
  try {
    return ["returns", work()];
  } catch (error) {
    return error instanceof Error ? [`throws ${error.name}`, `message ${error.message}`] : ["throws a value that is not an Error", ""];
  }
}

/** This function gives the case of `call` with the global `missing` absent, or with each global present when it is undefined. */
function globalCase(missing: OptionalGlobal | undefined, global: OptionalGlobal, detail: string, expected: readonly string[], call: () => string, control = false): ValueCase {
  return {
    dims: { global },
    detail,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(() => Promise.resolve(withoutGlobal(missing, () => callValues(call))), LIMIT_MS),
  };
}

/** The URL of each subject. No case opens a connection, so the port has no server. */
const URL = "ws://127.0.0.1:9/";

/** The `WebSocket` of Node.js, read before each case. A case without the global gives it as the option `WebSocketCtor`. */
const NODE_WEB_SOCKET = globalThis.WebSocket;

/** This function makes a subject of `rxjs/webSocket` with `config` and gives the shape of the subject. */
function makeSubject(config: Parameters<typeof webSocket>[0]): string {
  const subject = webSocket(config);
  return typeof subject.subscribe === "function" ? "a subject" : "no subject";
}

/** The error of `webSocket` with no global `WebSocket` and no `WebSocketCtor`, as `WebSocketSubject` documents it. */
const NO_CONSTRUCTOR = ["throws Error", "message no WebSocket constructor can be found"] as const;

/**
 * The target `rxjs/web-socket`. With no global `WebSocket` and no option `WebSocketCtor`, the subject throws the error of
 * the library. The cases with the global and with the option are the controls.
 */
export const rxjsWebSocketTarget: ValueTarget = {
  id: "rxjs/web-socket",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    globalCase(undefined, "WebSocket", "WebSocket | present", ["returns", "a subject"], () => makeSubject(URL), true),
    globalCase("WebSocket", "WebSocket", "WebSocket | absent, with WebSocketCtor", ["returns", "a subject"], () => makeSubject({ url: URL, WebSocketCtor: NODE_WEB_SOCKET }), true),
    globalCase("WebSocket", "WebSocket", "WebSocket | absent, with no WebSocketCtor", NO_CONSTRUCTOR, () => makeSubject(URL)),
  ],
};

/** The form of a UUID of version 4. */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** This function makes a closed `PartySocket` with the id `id` and gives the form of its id. */
function makeParty(id: string | undefined): string {
  const socket = new PartySocket({ host: "127.0.0.1:9", room: "rig", startClosed: true, ...(id === undefined ? {} : { id }) });
  const shown = UUID_V4.test(socket.id) ? "id a UUID" : `id ${socket.id}`;
  socket.close();
  return shown;
}

/**
 * The target `partysocket/id`. With no option `id`, `PartySocket` makes a UUID: from `crypto.randomUUID`, or from its
 * own fallback when `crypto` is absent. The cases with `crypto` and with an id are the controls.
 */
export const partysocketIdTarget: ValueTarget = {
  id: "partysocket/id",
  package: "partysocket",
  version: "1.3.0",
  cases: [
    globalCase(undefined, "crypto", "crypto | present, no id", ["returns", "id a UUID"], () => makeParty(undefined), true),
    globalCase("crypto", "crypto", "crypto | absent, with an id", ["returns", "id rig-1"], () => makeParty("rig-1"), true),
    globalCase("crypto", "crypto", "crypto | absent, no id", ["returns", "id a UUID"], () => makeParty(undefined)),
  ],
};

/** The targets of C051, in the order of the report. */
export const missingGlobalTargets: readonly ValueTarget[] = [rxjsWebSocketTarget, partysocketIdTarget];
