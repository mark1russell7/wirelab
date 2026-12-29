/**
 * The targets of C043: options, replies and serializers that take a falsy value. Each case starts a client with one
 * falsy value, and compares the result with the documented meaning of that value. Only a missing key takes the default.
 *
 * Each target has two forms. With `via` `memory`, the peer of the client is in memory, so the case opens no port. With
 * `via` `wire`, the client connects to a peer on the route of `src/peer-route.ts`. Thus at the rung `container`, the
 * falsy value comes through the fault proxy.
 */
import { HttpClient, HttpResponse, HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions, type ITransport } from "@microsoft/signalr";
import { PostgrestClient } from "@supabase/postgrest-js";
import pusherModule from "pusher-js";
import { webSocket, type WebSocketSubjectConfig } from "rxjs/webSocket";
import { Manager } from "socket.io-client";
import { WebSocket as WsSocket } from "ws";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import { startScriptPeer } from "../peer-route.ts";
import { closeScriptedPeer, countPeerConnections, openWsPeer } from "./escape-peer.ts";
import { ESTABLISHED, pusherOptions } from "./escape-pusher-js.ts";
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

/** The URL of each manager in memory. No case in memory connects, so the port has no server. */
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

/** The engine.io open packet that the peer of each manager sends. */
const ENGINE_OPEN = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/**
 * This function connects a `Manager` with the option `reconnectionAttempts` 0 to a WebSocket peer. The peer completes
 * the engine.io handshake and then closes the connection. When `setter` is true, the setter sets the option. Otherwise
 * the options of the constructor set it. A delay of 1 ms keeps the wait before a new connection short. The function
 * gives the first event of the manager: the end of the reconnection, a new connection, or an error.
 */
async function managerReconnect(setter: boolean): Promise<readonly string[]> {
  const peer = await openWsPeer((socket) => {
    countPeerConnections();
    socket.send(ENGINE_OPEN);
    socket.close();
  });
  const options = { autoConnect: false, transports: ["websocket" as const], reconnectionDelay: 1, reconnectionDelayMax: 1, randomizationFactor: 0 };
  const manager = new Manager(`http://${peer.authority}`, setter ? options : { ...options, reconnectionAttempts: 0 });
  if (setter) manager.reconnectionAttempts(0);
  try {
    return await new Promise<readonly string[]>((resolve) => {
      manager.on("reconnect_failed", () => resolve(["no reconnect attempt"]));
      manager.on("reconnect_attempt", (attempt) => resolve([`reconnect attempt ${String(attempt)}`]));
      manager.on("error", (error) => resolve([`error ${errorMessage(error)}`]));
      manager.open();
    });
  } finally {
    manager._close();
    await peer.close();
  }
}

/** This function gives the cases of the option `option` in memory: the setter is the control. */
function managerCases(option: ReconnectionOption): ValueCase[] {
  return [
    falsyCase("option", "0", `${option} by its setter`, ["value 0"], () => managerValue(option, true), true),
    falsyCase("option", "0", `${option} in the constructor`, ["value 0"], () => managerValue(option, false)),
  ];
}

/**
 * This function gives the target `socket.io-client/manager-options`. The documentation of `Manager` gives 0 as a valid
 * value of each reconnection option. The setter keeps 0, so its cases are the controls.
 *
 * With `via` `memory`, each case reads the getter of the option. With `via` `wire`, a manager with the option
 * `reconnectionAttempts` 0 loses a real connection. A correct manager then stops, and does not connect again. The wire
 * form has no case of the two delay options. Their verdict reads only the delay that the manager schedules, and a peer does not change that delay.
 */
export function managerOptionsTarget(via: "memory" | "wire"): ValueTarget {
  return {
    id: "socket.io-client/manager-options",
    package: "socket.io-client",
    version: "4.8.4",
    cases:
      via === "memory"
        ? [...managerCases("reconnectionAttempts"), ...managerCases("reconnectionDelay"), ...managerCases("reconnectionDelayMax")]
        : [
            falsyCase("option", "0", "reconnectionAttempts by its setter", ["no reconnect attempt"], () => managerReconnect(true), true),
            falsyCase("option", "0", "reconnectionAttempts in the constructor", ["no reconnect attempt"], () => managerReconnect(false)),
          ],
  };
}

/** The JSON text of each falsy body of a reply. */
const BODIES: Readonly<Record<Exclude<FalsyValue, "undefined">, string>> = { null: "null", false: "false", "0": "0", "''": '""' };

/** The path of the table of each `select`, under the base path `/rest/v1` of the client. */
const TABLE_PATH = "/rest/v1/rig";

/** This function makes one `select` of a `PostgrestClient` on `base`, and gives its field `success` and the kind of its field `error`. */
async function selectFrom(base: string, fetch?: typeof globalThis.fetch): Promise<readonly string[]> {
  const client = new PostgrestClient(base, fetch === undefined ? {} : { fetch });
  const result = await client.from("rig").select();
  const { error } = result as { readonly error: unknown };
  const kind = typeof error === "object" && error !== null ? "error an object" : `error the value ${JSON.stringify(error)}`;
  return [`success ${String(result.success)}`, kind];
}

/**
 * This function makes one `select` of `PostgrestClient` against a peer that answers with the status `status` and the
 * JSON body of `value`. With `via` `memory`, the peer is a fetch function. With `via` `wire`, it is an HTTP peer.
 */
async function selectValues(status: number, value: Exclude<FalsyValue, "undefined">, via: "memory" | "wire"): Promise<readonly string[]> {
  if (via === "memory") {
    const reply = (): Promise<Response> => Promise.resolve(new Response(BODIES[value], { status, headers: { "Content-Type": "application/json" } }));
    return selectFrom("http://peer.invalid/rest/v1", reply);
  }
  const peer = await startScriptPeer({ routes: [{ method: "GET", path: TABLE_PATH, replies: [{ status, fields: { "content-type": "application/json" }, body: BODIES[value] }] }] });
  try {
    return await selectFrom(`${peer.url}/rest/v1`);
  } finally {
    await closeScriptedPeer(peer);
  }
}

/** The values of a failed reply: no success, and an error object. */
const FAILED = ["success false", "error an object"] as const;

/**
 * This function gives the target `@supabase/postgrest-js/error-body`. A reply with a status of 500 is a failure for
 * each body. A reply with a status of 200 and the body `null` is the control.
 */
export function errorBodyTarget(via: "memory" | "wire"): ValueTarget {
  return {
    id: "@supabase/postgrest-js/error-body",
    package: "@supabase/postgrest-js",
    version: "2.119.2",
    cases: [
      falsyCase("result", "null", "a reply 200 with the body null", ["success true", "error the value null"], () => selectValues(200, "null", via), true),
      ...(["null", "false", "0", "''"] as const).map((value) => falsyCase("result", value, `a reply 500 with the body ${BODIES[value]}`, FAILED, () => selectValues(500, value, via))),
    ],
  };
}

/** The frame that the peer of each subject sends. */
const FRAME = '{"a":1}';

/** The text of each frame that a socket in memory got from the subject. */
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
 * This function makes a subject of `rxjs/webSocket` with `config` on the socket class `ctor` at `url`, and sends the
 * value `{ b: 2 }`. It gives the first value that the subject receives and the frames of `frames`, or the error of the
 * subject.
 */
function subjectOn(url: string, ctor: unknown, config: LooseConfig, frames: () => readonly string[]): Promise<readonly string[]> {
  return new Promise((resolve) => {
    const subject = webSocket<unknown>({ url, ...(config as Partial<WebSocketSubjectConfig<unknown>>), WebSocketCtor: ctor as typeof WebSocket });
    const end = (values: readonly string[]): void => {
      subscription.unsubscribe();
      resolve(values);
    };
    const subscription = subject.subscribe({
      next: (value) => end([`next ${JSON.stringify(value)}`, `sent ${frames().join(" ")}`]),
      error: (error: unknown) => end([`error ${errorMessage(error)}`, `sent ${frames().join(" ")}`]),
    });
    subject.next({ b: 2 });
  });
}

/**
 * This function gives the values of a subject with `config`. With `via` `memory`, the subject is on a `MemorySocket`.
 * With `via` `wire`, it is on a WebSocket peer. The peer keeps the first frame of the subject, and then sends `FRAME`.
 * Thus the peer has the frame of the subject before the subject receives a value.
 */
async function subjectValues(config: LooseConfig, via: "memory" | "wire"): Promise<readonly string[]> {
  if (via === "memory") {
    sent = [];
    return subjectOn("ws://peer.invalid/", MemorySocket, config, () => sent);
  }
  const got: string[] = [];
  const peer = await openWsPeer((socket) => {
    countPeerConnections();
    socket.once("message", (data: Buffer) => {
      got.push(data.toString("utf8"));
      socket.send(FRAME);
    });
  });
  try {
    return await subjectOn(`ws://${peer.authority}/`, WsSocket, config, () => got);
  } finally {
    await peer.close();
  }
}

/** The values of a subject that parses `FRAME` and sends JSON. */
const JSON_BOTH = [`next ${FRAME}`, 'sent {"b":2}'] as const;

/**
 * This function gives the target `rxjs/web-socket-serializers`. With no key `serializer` and no key `deserializer`, the
 * subject uses JSON. An explicit `undefined` is the same as a missing key. The config with no keys is the control.
 */
export function subjectSerializersTarget(via: "memory" | "wire"): ValueTarget {
  return {
    id: "rxjs/web-socket-serializers",
    package: "rxjs",
    version: "7.8.2",
    cases: [
      falsyCase("serializer", "undefined", "no key serializer or deserializer", JSON_BOTH, () => subjectValues({}, via), true),
      falsyCase("serializer", "undefined", "an explicit deserializer undefined", JSON_BOTH, () => subjectValues({ deserializer: undefined }, via)),
      falsyCase("serializer", "undefined", "an explicit serializer undefined", JSON_BOTH, () => subjectValues({ serializer: undefined }, via)),
    ],
  };
}

/** The event data of each case of `pusher-js`, as the JSON text of the event. */
const EVENT_DATA: Readonly<Record<Exclude<FalsyValue, "undefined">, unknown>> = { "0": 0, false: false, null: null, "''": "" };

/** This function gives the line of the arguments of a callback of `pusher-js`. */
const callbackLine = (args: readonly unknown[]): string => (args.length === 0 || args[0] === undefined ? "data none" : `data ${JSON.stringify(args[0])}`);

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
    calls.push(callbackLine(args));
  };
  if (global) pusher.bind("rig", record);
  else pusher.subscribe("rig").bind("rig", record);
  (pusher.connection as unknown as { emit(name: string, message: unknown): void }).emit("message", { event: "rig", channel: "rig", data });
  pusher.disconnect();
  return Promise.resolve(calls);
}

/**
 * This function connects a `Pusher` client to a WebSocket peer that speaks the Pusher protocol. The client subscribes
 * to the channel `rig`, and binds the event `rig` on the client when `global` is true, or on the channel otherwise.
 * After the subscription, the peer sends one event with the data `data` as JSON text, as a Pusher server does. The
 * function gives the arguments of the first callback.
 */
async function pusherOverWire(data: unknown, global: boolean): Promise<readonly string[]> {
  const peer = await openWsPeer((socket) => {
    countPeerConnections();
    socket.on("message", (raw: Buffer) => {
      const message = JSON.parse(raw.toString("utf8")) as { readonly event?: string };
      if (message.event !== "pusher:subscribe") return;
      socket.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: "rig", data: "{}" }));
      socket.send(JSON.stringify({ event: "rig", channel: "rig", data: JSON.stringify(data) }));
    });
    socket.send(ESTABLISHED);
  });
  const pusher = new Pusher("rig-key", pusherOptions(peer));
  try {
    return await new Promise<readonly string[]>((resolve) => {
      const record = (...args: unknown[]): void => resolve([callbackLine(args)]);
      const channel = pusher.subscribe("rig");
      if (global) pusher.bind("rig", record);
      else channel.bind("rig", record);
    });
  } finally {
    pusher.disconnect();
    await peer.close();
  }
}

/**
 * This function gives the target `pusher-js/event-data`. A callback of `bind` gets the data of each event. A callback
 * of the channel gets the falsy data, so its cases are the controls. A callback of the client gets no data (F0075).
 */
export function pusherEventDataTarget(via: "memory" | "wire"): ValueTarget {
  const read = via === "memory" ? pusherCallbacks : pusherOverWire;
  return {
    id: "pusher-js/event-data",
    package: "pusher-js",
    version: "8.6.0",
    cases: (["0", "false", "null", "''"] as const).flatMap((value) => {
      const expected = [`data ${JSON.stringify(EVENT_DATA[value])}`];
      return [
        falsyCase("event data", value, "a callback of the channel", expected, () => read(EVENT_DATA[value], false), true),
        falsyCase("event data", value, "a callback of the client", expected, () => read(EVENT_DATA[value], true)),
      ];
    }),
  };
}

/** The record separator at the end of each message of the JSON hub protocol of SignalR. */
const SEPARATOR = "\x1e";

/** The invocation of the method `m` that the peer sends. The peer expects a result. */
const INVOCATION = `{"type":1,"invocationId":"1","target":"m","arguments":[]}${SEPARATOR}`;

/** An HTTP client in memory. It answers the negotiate request, so no request leaves the process. */
class MemoryHttp extends HttpClient {
  send(): Promise<HttpResponse> {
    return Promise.resolve(new HttpResponse(200, "OK", JSON.stringify({ connectionId: "rig", connectionToken: "rig", negotiateVersion: 1, availableTransports: [] })));
  }
}

/**
 * This function reads the messages of the text `data` that a hub connection sent. It answers a handshake request with
 * `answer`, and gives each completion message (type 3) to `done`.
 */
function readHubMessages(data: string, answer: () => void, done: (message: unknown) => void): void {
  for (const text of data.split(SEPARATOR).filter(Boolean)) {
    const message = JSON.parse(text) as { readonly type?: number; readonly protocol?: string };
    if (message.protocol !== undefined) answer();
    if (message.type === 3) done(message);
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
    readHubMessages(
      String(data),
      () => setTimeout(() => this.onreceive?.(`{}${SEPARATOR}`), 0),
      (message) => this.done(message),
    );
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.onclose?.();
    return Promise.resolve();
  }
}

/** This function gives the line of a completion message: its result or its error. */
function completionLines(completion: unknown): readonly string[] {
  const { error, result } = completion as { readonly error?: string; readonly result?: unknown };
  return [error === undefined ? `result ${JSON.stringify(result)}` : `error ${error}`];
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
    transport.onreceive?.(INVOCATION);
    return completionLines(await transport.completion);
  } finally {
    await hub.stop();
  }
}

/**
 * This function starts a `HubConnection` on a WebSocket peer with one handler of the method `m` for each value of
 * `results`. The peer answers the handshake, then invokes `m` and expects a result. The function gives the result or
 * the error of the completion message that the peer gets.
 */
async function hubCompletionOverWire(results: readonly unknown[]): Promise<readonly string[]> {
  let done: (message: unknown) => void = () => undefined;
  const completion = new Promise<unknown>((resolve) => (done = resolve));
  const peer = await openWsPeer((socket) => {
    countPeerConnections();
    socket.on("message", (data: Buffer) => {
      const answer = (): void => {
        socket.send(`{}${SEPARATOR}`);
        socket.send(INVOCATION);
      };
      readHubMessages(data.toString("utf8"), answer, done);
    });
  });
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket };
  const hub = new HubConnectionBuilder()
    .withUrl(`http://${peer.authority}/hub`, options as IHttpConnectionOptions)
    .configureLogging(LogLevel.None)
    .build();
  for (const result of results) hub.on("m", () => result);
  try {
    await hub.start();
    return completionLines(await completion);
  } finally {
    await hub.stop();
    await peer.close();
  }
}

/** The error that a client sends when two handlers give a result. */
const MULTIPLE = ["error Client provided multiple results."] as const;

/**
 * This function gives the target `@microsoft/signalr/client-results`. A peer invokes a method that has two handlers,
 * and expects one result. The client sends an error when each handler gives a result, also a falsy one. One handler
 * that gives 0 and two truthy results are the controls.
 */
export function hubResultsTarget(via: "memory" | "wire"): ValueTarget {
  const read = via === "memory" ? hubCompletion : hubCompletionOverWire;
  return {
    id: "@microsoft/signalr/client-results",
    package: "@microsoft/signalr",
    version: "11.0.0",
    cases: [
      falsyCase("result", "0", "one handler gives 0", ["result 0"], () => read([0]), true),
      falsyCase("result", undefined, "two handlers give 5 and 7", MULTIPLE, () => read([5, 7]), true),
      falsyCase("result", "0", "two handlers give 0 and 7", MULTIPLE, () => read([0, 7])),
      falsyCase("result", "0", "two handlers give 7 and 0", MULTIPLE, () => read([7, 0])),
      falsyCase("result", "false", "two handlers give true and false", MULTIPLE, () => read([true, false])),
    ],
  };
}

/** This function gives the targets of C043 in the form `via`, in the order of the report. */
export function falsyTargets(via: "memory" | "wire"): ValueTarget[] {
  return [managerOptionsTarget(via), errorBodyTarget(via), subjectSerializersTarget(via), pusherEventDataTarget(via), hubResultsTarget(via)];
}

/** The targets of C043 in memory, in the order of the report. */
export const falsyValueTargets: readonly ValueTarget[] = falsyTargets("memory");
