/**
 * The targets of C043: options, replies and serializers that take a falsy value. Each case starts a client in memory
 * with one falsy value, and compares the result with the documented meaning of that value. Only a missing key takes the
 * default.
 */
import { HttpClient, HttpResponse, HubConnectionBuilder, LogLevel, type ITransport } from "@microsoft/signalr";
import { PostgrestClient } from "@supabase/postgrest-js";
import pusherModule from "pusher-js";
import { webSocket, type WebSocketSubjectConfig } from "rxjs/webSocket";
import { Manager } from "socket.io-client";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The class `Pusher`. The CommonJS build gives it as the default export. */
const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The slots of the class. Each one is a value of the dimension `slot` of the catalog. */
export type FalsySlot = "option" | "event data" | "result" | "serializer";

/** The falsy values of the cases. Each one is a value of the dimension `value` of the catalog. */
export type FalsyValue = "undefined" | "null" | "0" | "false" | "''";

/**
 * This function gives the case of `call` for the slot `slot` and the value `value`. A control with no falsy value has
 * only the dimension `slot`.
 */
function falsyCase(slot: FalsySlot, value: FalsyValue | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: value === undefined ? { slot } : { slot, value },
    detail: `${slot} | ${value ?? "no falsy value"} | ${what}`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The reconnection options of a `Manager` of `socket.io-client`. Each one accepts 0. */
type ReconnectionOption = "reconnectionAttempts" | "reconnectionDelay" | "reconnectionDelayMax";

/** The URL of each manager. No case connects, so the port has no server. */
const SOCKET_IO_URL = "http://127.0.0.1:9";

/**
 * This function makes a `Manager` that does not connect, and sets the option `option` to 0. When `setter` is true, the
 * setter sets it. Otherwise the options of the constructor set it. It gives the value that the getter reads.
 */
function managerValue(option: ReconnectionOption, setter: boolean): Promise<readonly string[]> {
  const manager = new Manager(SOCKET_IO_URL, { autoConnect: false, ...(setter ? {} : { [option]: 0 }) });
  if (setter) manager[option](0);
  return Promise.resolve([`value ${String(manager[option]())}`]);
}

/** This function gives the cases of the option `option`: the setter is the control. */
function managerCases(option: ReconnectionOption): ValueCase[] {
  return [
    falsyCase("option", "0", `${option} by its setter`, ["value 0"], () => managerValue(option, true), true),
    falsyCase("option", "0", `${option} in the constructor`, ["value 0"], () => managerValue(option, false)),
  ];
}

/**
 * The target `socket.io-client/manager-options`. The documentation of `Manager` gives 0 as a valid value of each
 * reconnection option. The setter keeps 0, so its cases are the controls.
 */
export const managerOptionsTarget: ValueTarget = {
  id: "socket.io-client/manager-options",
  package: "socket.io-client",
  version: "4.8.4",
  cases: [...managerCases("reconnectionAttempts"), ...managerCases("reconnectionDelay"), ...managerCases("reconnectionDelayMax")],
};

/** The JSON text of each falsy body of a reply. */
const BODIES: Readonly<Record<Exclude<FalsyValue, "undefined">, string>> = { null: "null", false: "false", "0": "0", "''": '""' };

/**
 * This function makes one `select` of `PostgrestClient` against a peer in memory that answers with the status `status`
 * and the JSON body of `value`. It gives the field `success` and the kind of the field `error` of the result.
 */
async function selectValues(status: number, value: Exclude<FalsyValue, "undefined">): Promise<readonly string[]> {
  const reply = (): Promise<Response> => Promise.resolve(new Response(BODIES[value], { status, headers: { "Content-Type": "application/json" } }));
  const client = new PostgrestClient("http://peer.invalid/rest/v1", { fetch: reply });
  const result = await client.from("rig").select();
  const { error } = result as { readonly error: unknown };
  const kind = typeof error === "object" && error !== null ? "error an object" : `error the value ${JSON.stringify(error)}`;
  return [`success ${String(result.success)}`, kind];
}

/** The values of a failed reply: no success, and an error object. */
const FAILED = ["success false", "error an object"] as const;

/**
 * The target `@supabase/postgrest-js/error-body`. A reply with a status of 500 is a failure for each body. A reply with
 * a status of 200 and the body `null` is the control.
 */
export const errorBodyTarget: ValueTarget = {
  id: "@supabase/postgrest-js/error-body",
  package: "@supabase/postgrest-js",
  version: "2.119.2",
  cases: [
    falsyCase("result", "null", "a reply 200 with the body null", ["success true", "error the value null"], () => selectValues(200, "null"), true),
    ...(["null", "false", "0", "''"] as const).map((value) => falsyCase("result", value, `a reply 500 with the body ${BODIES[value]}`, FAILED, () => selectValues(500, value))),
  ],
};

/** The frame that the peer of each subject sends after the open. */
const FRAME = '{"a":1}';

/** The text of each frame that a socket of the peer got from the subject. */
let sent: string[] = [];

/** A `WebSocket` in memory. It opens, then sends `FRAME`, and keeps each frame that the subject sends. */
class MemorySocket {
  binaryType = "blob";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;

  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
      this.onmessage?.({ data: FRAME });
    }, 0);
  }

  send(data: unknown): void {
    sent.push(typeof data === "string" ? data : `a value of type ${typeof data}`);
  }

  close(): void {
    this.readyState = 3;
  }
}

/** A config of a subject in which each key can have the value `undefined`, as a JavaScript caller gives it. */
type LooseConfig = { readonly [K in keyof WebSocketSubjectConfig<unknown>]?: WebSocketSubjectConfig<unknown>[K] | undefined };

/**
 * This function makes a subject of `rxjs/webSocket` on a `MemorySocket` with `config`, and sends the value `{ b: 2 }`.
 * It gives the first value that the subject receives and the frames that the socket got, or the error of the subject.
 */
function subjectValues(config: LooseConfig): Promise<readonly string[]> {
  sent = [];
  return new Promise((resolve) => {
    const subject = webSocket<unknown>({ url: "ws://peer.invalid/", ...(config as Partial<WebSocketSubjectConfig<unknown>>), WebSocketCtor: MemorySocket as unknown as typeof WebSocket });
    const end = (values: readonly string[]): void => {
      subscription.unsubscribe();
      resolve(values);
    };
    const subscription = subject.subscribe({
      next: (value) => end([`next ${JSON.stringify(value)}`, `sent ${sent.join(" ")}`]),
      error: (error: unknown) => end([`error ${errorMessage(error)}`, `sent ${sent.join(" ")}`]),
    });
    subject.next({ b: 2 });
  });
}

/** The values of a subject that parses `FRAME` and sends JSON. */
const JSON_BOTH = [`next ${FRAME}`, 'sent {"b":2}'] as const;

/**
 * The target `rxjs/web-socket-serializers`. With no key `serializer` and no key `deserializer`, the subject uses JSON.
 * An explicit `undefined` is the same as a missing key. The config with no keys is the control.
 */
export const subjectSerializersTarget: ValueTarget = {
  id: "rxjs/web-socket-serializers",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    falsyCase("serializer", "undefined", "no key serializer or deserializer", JSON_BOTH, () => subjectValues({}), true),
    falsyCase("serializer", "undefined", "an explicit deserializer undefined", JSON_BOTH, () => subjectValues({ deserializer: undefined })),
    falsyCase("serializer", "undefined", "an explicit serializer undefined", JSON_BOTH, () => subjectValues({ serializer: undefined })),
  ],
};

/** The event data of each case of `pusher-js`, as the JSON text of the event. */
const EVENT_DATA: Readonly<Record<Exclude<FalsyValue, "undefined">, unknown>> = { "0": 0, false: false, null: null, "''": "" };

/**
 * This function makes a `Pusher` client that does not connect. It binds the event `rig` on the client when `global` is
 * true, or on the channel `rig` otherwise. The connection of the client then gives one message of the event with the data
 * `data`. The function gives the arguments of each callback.
 */
function pusherCallbacks(data: unknown, global: boolean): Promise<readonly string[]> {
  const ready = Pusher.isReady;
  Pusher.isReady = false;
  let pusher: InstanceType<typeof Pusher>;
  try {
    pusher = new Pusher("rig-key", { cluster: "mt1" });
  } finally {
    Pusher.isReady = ready;
  }
  const calls: string[] = [];
  const record = (...args: unknown[]): void => {
    calls.push(args.length === 0 || args[0] === undefined ? "data none" : `data ${JSON.stringify(args[0])}`);
  };
  if (global) pusher.bind("rig", record);
  else pusher.subscribe("rig").bind("rig", record);
  (pusher.connection as unknown as { emit(name: string, message: unknown): void }).emit("message", { event: "rig", channel: "rig", data });
  pusher.disconnect();
  return Promise.resolve(calls);
}

/**
 * The target `pusher-js/event-data`. A callback of `bind` gets the data of each event. A callback of the channel gets the
 * falsy data, so its cases are the controls. A callback of the client gets no data (F0075).
 */
export const pusherEventDataTarget: ValueTarget = {
  id: "pusher-js/event-data",
  package: "pusher-js",
  version: "8.6.0",
  cases: (["0", "false", "null", "''"] as const).flatMap((value) => {
    const expected = [`data ${JSON.stringify(EVENT_DATA[value])}`];
    return [
      falsyCase("event data", value, "a callback of the channel", expected, () => pusherCallbacks(EVENT_DATA[value], false), true),
      falsyCase("event data", value, "a callback of the client", expected, () => pusherCallbacks(EVENT_DATA[value], true)),
    ];
  }),
};

/** The record separator at the end of each message of the JSON hub protocol of SignalR. */
const SEPARATOR = "\x1e";

/** An HTTP client in memory. It answers the negotiate request, so no request leaves the process. */
class MemoryHttp extends HttpClient {
  send(): Promise<HttpResponse> {
    return Promise.resolve(new HttpResponse(200, "OK", JSON.stringify({ connectionId: "rig", connectionToken: "rig", negotiateVersion: 1, availableTransports: [] })));
  }
}

/** A transport in memory. It answers the handshake, and gives the first completion message that the client sends. */
class MemoryTransport implements ITransport {
  onreceive: ((data: string | ArrayBuffer) => void) | null = null;
  onclose: ((error?: Error) => void) | null = null;
  private done: (message: unknown) => void = () => undefined;
  /** The first completion message (type 3) that the client sends. */
  readonly completion = new Promise<unknown>((resolve) => (this.done = resolve));

  connect(): Promise<void> {
    return Promise.resolve();
  }

  send(data: unknown): Promise<void> {
    for (const text of String(data).split(SEPARATOR).filter(Boolean)) {
      const message = JSON.parse(text) as { readonly type?: number; readonly protocol?: string };
      if (message.protocol !== undefined) setTimeout(() => this.onreceive?.(`{}${SEPARATOR}`), 0);
      if (message.type === 3) this.done(message);
    }
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.onclose?.();
    return Promise.resolve();
  }
}

/**
 * This function starts a `HubConnection` of `@microsoft/signalr` on a `MemoryTransport` with one handler of the method
 * `m` for each value of `results`. The peer then invokes `m` and expects a result. The function gives the result or the
 * error of the completion message that the client sends.
 */
async function hubCompletion(results: readonly unknown[]): Promise<readonly string[]> {
  const transport = new MemoryTransport();
  const hub = new HubConnectionBuilder().withUrl("http://peer.invalid/hub", { transport, httpClient: new MemoryHttp() }).configureLogging(LogLevel.None).build();
  for (const result of results) hub.on("m", () => result);
  await hub.start();
  try {
    transport.onreceive?.(`{"type":1,"invocationId":"1","target":"m","arguments":[]}${SEPARATOR}`);
    const { error, result } = (await transport.completion) as { readonly error?: string; readonly result?: unknown };
    return [error === undefined ? `result ${JSON.stringify(result)}` : `error ${error}`];
  } finally {
    await hub.stop();
  }
}

/** The error that a client sends when two handlers give a result. */
const MULTIPLE = ["error Client provided multiple results."] as const;

/**
 * The target `@microsoft/signalr/client-results`. A peer invokes a method that has two handlers, and expects one result.
 * The client sends an error when each handler gives a result, also a falsy one. One handler that gives 0 and two truthy
 * results are the controls.
 */
export const hubResultsTarget: ValueTarget = {
  id: "@microsoft/signalr/client-results",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    falsyCase("result", "0", "one handler gives 0", ["result 0"], () => hubCompletion([0]), true),
    falsyCase("result", undefined, "two handlers give 5 and 7", MULTIPLE, () => hubCompletion([5, 7]), true),
    falsyCase("result", "0", "two handlers give 0 and 7", MULTIPLE, () => hubCompletion([0, 7])),
    falsyCase("result", "0", "two handlers give 7 and 0", MULTIPLE, () => hubCompletion([7, 0])),
    falsyCase("result", "false", "two handlers give true and false", MULTIPLE, () => hubCompletion([true, false])),
  ],
};

/** The targets of C043, in the order of the report. */
export const falsyValueTargets: readonly ValueTarget[] = [managerOptionsTarget, errorBodyTarget, subjectSerializersTarget, pusherEventDataTarget, hubResultsTarget];
