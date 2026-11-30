/**
 * The helpers of the tests: a scripted Engine.IO server for HTTP long-polling and WebSocket, a client on that server, and
 * the records of the session. The server is a fixed list of replies and steps. Thus each test controls each byte that
 * the client gets.
 */
import { fileURLToPath } from "node:url";
import { recordTrace, replay, watchFields, type TraceRecorder, type Transition } from "@mark1russell7/algebra/replay";
import { ENGINEIO_CLIENT } from "@mark1russell7/machines";
import {
  messagesOf,
  startScriptedServer,
  type ScriptedReply,
  type ScriptedRequest,
  type ScriptedServer,
  type SendStep,
  type WebSocketConnection,
  type WebSocketSession,
} from "@mark1russell7/rigor-testkit/http";
import { runToStop } from "@mark1russell7/rigor-testkit/stop";
import { Fetch, NodeWebSocket, NodeXHR, Socket, type SocketOptions, type TransportCtor } from "engine.io-client";
import { decodePacket, decodePayload, encodePacket, encodePayload, openPacket, type Handshake, type Packet } from "./codec.ts";

/**
 * This value is true when the environment variable `SUITE_ENGINEIO` is `1`. The checks of the client run only then.
 * The suite is not a gate, thus the shared CI examines only the data and the codec.
 */
export const suiteEnabled: boolean = process.env["SUITE_ENGINEIO"] === "1";

/** A transport of HTTP long-polling that the suite examines. */
export interface PollingTransport {
  readonly name: string;
  readonly implementation: TransportCtor;
}

/** The transports of HTTP long-polling for Node.js. Each check examines each transport. */
export const transports: readonly PollingTransport[] = [
  { name: "NodeXHR", implementation: NodeXHR },
  { name: "Fetch", implementation: Fetch },
];

/** The WebSocket transport of the client on the package `ws`. It is the default WebSocket transport in Node.js. */
export const webSocketTransport: PollingTransport = { name: "NodeWebSocket", implementation: NodeWebSocket };

/** A start of a session on HTTP long-polling and an upgrade to WebSocket. */
export interface UpgradeCase {
  readonly name: string;
  /** The transports of the client. With no list, the client has its default transports: `NodeXHR` and `NodeWebSocket`. */
  readonly client: SocketOptions;
}

/** The upgrade cases. Each check of an upgrade examines each case. */
export const upgradeCases: readonly UpgradeCase[] = [
  { name: "default transports", client: {} },
  { name: "Fetch to NodeWebSocket", client: { transports: [Fetch, NodeWebSocket] } },
];

/** The path of the Engine.IO server. It is the default path of the client. */
export const enginePath: string = "/engine.io/";

/** The handshake of a session when the script does not change it. */
export const defaultHandshake: Handshake = { sid: "wirelab-sid-1", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 };

/** This function gives the reply that holds a list of packets. `extra` adds a delay or other parts of the reply. */
export function payload(packets: readonly Packet[], extra: ScriptedReply = {}): ScriptedReply {
  return { ...extra, fields: { "content-type": "text/plain; charset=UTF-8", ...extra.fields }, body: encodePayload(packets) };
}

/** This function gives the step of a WebSocket session that sends one packet in one frame. A binary message is a binary frame. */
export function frame(packet: Packet, delayMs: number = 0): SendStep {
  return { send: typeof packet.data === "string" ? encodePacket(packet) : packet.data, delayMs };
}

/** The reply of the server to a POST request that it accepts. */
export const accepted: ScriptedReply = { fields: { "content-type": "text/html" }, body: "ok" };

/** This function gives a message packet with the given data. */
export function message(data: string | Uint8Array): Packet {
  return { type: "message", data };
}

/** The replies of the scripted server for one session. */
export interface SessionScript {
  /** The fields of the open packet that change the default handshake. */
  readonly handshake?: Partial<Handshake>;
  /** The packet of the open reply. The default is the open packet of the handshake. A check of a malformed open packet changes it. */
  readonly open?: Packet;
  /** The parts of the open reply other than its body, for example a delay. */
  readonly openReply?: ScriptedReply;
  /** The replies to the GET requests after the handshake, in order. */
  readonly polls?: readonly ScriptedReply[];
  /** The reply to each GET request after the polls. The default is a `noop` packet after 30 s. */
  readonly hold?: ScriptedReply;
  /** The replies to the POST requests, in order. The server gives the last reply again. The default is `ok`. */
  readonly posts?: readonly ScriptedReply[];
  /**
   * The scripts of the WebSocket connections at the path of the server, in order. A session on WebSocket alone gets
   * no open packet from the HTTP routes. Thus its first step sends the open packet, for example with `openFrame`.
   */
  readonly webSockets?: readonly WebSocketSession[];
}

/** This function gives the step that sends the open packet of a handshake in one frame. */
export function openFrame(handshake: Partial<Handshake> = {}): SendStep {
  return frame(openPacket({ ...defaultHandshake, ...handshake }));
}

/** The kind of an event of the client. */
export type EventKind = "open" | "message" | "close" | "error" | "upgrading" | "upgrade" | "upgradeError";

/** One event of the client. */
export interface SessionEvent {
  /** The time of the event in ms after the start of the client. */
  readonly at: number;
  readonly kind: EventKind;
  /** The reason of a close, the text of an error, the text of a message, or the name of a transport. */
  readonly detail: string;
}

/** One session: the scripted server, the client and the records. */
export interface Session {
  readonly server: ScriptedServer;
  readonly socket: Socket;
  readonly handshake: Handshake;
  /** The events of the client, in order. */
  readonly events: readonly SessionEvent[];
  /** The data of each message event. Binary data is a plain `Uint8Array`. */
  readonly messages: readonly (string | Uint8Array)[];
  /** The time in ms after the start of the client. */
  elapsed(): number;
  /** This method waits for the open event. It gives the time of the event, or throws after the limit. */
  opened(limitMs?: number): Promise<number>;
  /** This method gives the first close event, or `undefined`. */
  closed(): SessionEvent | undefined;
  /** This method gives the records of the GET requests. */
  gets(): readonly ScriptedRequest[];
  /** This method gives the records of the POST requests. */
  posts(): readonly ScriptedRequest[];
  /** This method gives the packets of all POST bodies, in order. A part that is not a packet is `undefined`. */
  posted(): readonly (Packet | undefined)[];
  /** This method gives the records of the WebSocket connections of the client, in order. */
  webSockets(): readonly WebSocketConnection[];
  /**
   * This method gives the packets of the messages of the client on one WebSocket connection, in order. A binary
   * message is a binary packet. A text that is not a packet is `undefined`.
   */
  sent(connection?: number): readonly (Packet | undefined)[];
  /** This method gives the transitions of the state machine of the client, in order. */
  transitions(): readonly Transition[];
  /** This method closes the client and then the server. */
  end(): Promise<void>;
}

/** The events of the socket that the trace records, with the event of the document for each. */
const TRACED_EVENTS: Readonly<Record<string, string>> = {
  open: "open",
  message: "message",
  ping: "rx.ping",
  upgrading: "upgrading",
  upgrade: "upgrade",
  upgradeError: "upgrade-error",
  error: "error",
};

/** The trace recorder of each session of this test file, in the order of the start of the sessions. */
const recorders: TraceRecorder[] = [];

/**
 * This function records the transitions of `socket` for the document `engineio-client` of `@mark1russell7/machines`. A
 * write of the fields `readyState` and `upgrading` is a change of state. A call of `close()` is the event `close`.
 */
function traceOf(socket: Socket, instance: string, now: () => number): TraceRecorder {
  const recorder: TraceRecorder = recordTrace({
    instance,
    machine: ENGINEIO_CLIENT.id,
    view: ENGINEIO_CLIENT.observe?.["readyState"]?.states ?? {},
    start: watchFields(socket, ["readyState", "upgrading"], (value) => recorder.change(value)),
    now,
  });
  for (const [name, event] of Object.entries(TRACED_EVENTS)) socket.on(name as "open", () => recorder.event(event));
  // The event of a close is its reason, with a hyphen for each space.
  socket.on("close", (reason: string) => recorder.event(String(reason).replaceAll(" ", "-")));
  const close = socket.close.bind(socket);
  socket.close = (): Socket => {
    recorder.event("close");
    return close();
  };
  recorders.push(recorder);
  return recorder;
}

/** This value is true after the setup file of the replay gate loaded in this test file. */
let gateArmed = false;

/** This function records that the replay gate runs after the tests of this file. Only the setup file of the gate uses it. */
export function armReplayGate(): void {
  gateArmed = true;
}

/** This function gives true when the replay gate runs after the tests of this file. */
export const replayGateArmed = (): boolean => gateArmed;

/**
 * This function replays the trace of each session of this test file against the document `engineio-client`, and gives each
 * disagreement. Then it forgets the traces. The replay gate of `replay-gate.test-setup.ts` uses it after the tests of each file.
 */
export function replayProblems(): string[] {
  const transitions = recorders.splice(0).flatMap((recorder) => recorder.transitions());
  return replay(ENGINEIO_CLIENT, transitions);
}

/** This function gives data of a message as a string or as a plain `Uint8Array`. A Node.js `Buffer` becomes a copy. */
export function normalData(data: unknown): string | Uint8Array {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data)) return Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return String(data);
}

/** A scripted Engine.IO server and the handshake that its open reply gives. */
export interface EngineServer {
  readonly server: ScriptedServer;
  readonly handshake: Handshake;
}

/**
 * This function starts a scripted Engine.IO server for HTTP long-polling at the given path. The first GET request gets
 * the open packet. The suites of protocols on Engine.IO, for example Socket.IO, use it with their own client.
 */
export async function startEngineServer(script: SessionScript = {}, path: string = enginePath): Promise<EngineServer> {
  const handshake: Handshake = { ...defaultHandshake, ...script.handshake };
  const hold = script.hold ?? payload([{ type: "noop", data: "" }], { delayMs: 30_000 });
  const server = await startScriptedServer({
    routes: [
      { method: "GET", path, replies: [payload([script.open ?? openPacket(handshake)], script.openReply), ...(script.polls ?? []), hold] },
      { method: "POST", path, replies: script.posts ?? [accepted] },
    ],
    ...(script.webSockets === undefined ? {} : { webSockets: [{ path, sessions: script.webSockets }] }),
  });
  return { server, handshake };
}

/** This function gives the packets of a list of WebSocket messages. Bytes are a binary message. */
export function packetsOf(messages: readonly (string | Uint8Array)[]): readonly (Packet | undefined)[] {
  return messages.map((item) => (typeof item === "string" ? decodePacket(item) : { type: "message", data: item }));
}

/** This function starts a scripted server and a client of one transport on it. The client has no upgrade. */
export function startSession(transport: PollingTransport, script: SessionScript = {}, client: SocketOptions = {}): Promise<Session> {
  return openSession(script, { ...client, transports: [transport.implementation], upgrade: false });
}

/** This function starts a scripted server and a client on it with the transports of an upgrade case. The client can upgrade. */
export function startUpgrade(upgradeCase: UpgradeCase, script: SessionScript = {}): Promise<Session> {
  return openSession(script, upgradeCase.client);
}

/** This function starts a scripted server and a client with the given options on it. */
async function openSession(script: SessionScript, options: SocketOptions): Promise<Session> {
  const { server, handshake } = await startEngineServer(script);
  const start = performance.now();
  const elapsed = (): number => performance.now() - start;
  const events: SessionEvent[] = [];
  const messages: (string | Uint8Array)[] = [];
  const record = (kind: EventKind, detail: string): void => {
    events.push({ at: elapsed(), kind, detail });
  };
  const socket = new Socket(server.url, options);
  const trace = traceOf(socket, `session ${String(recorders.length + 1)}`, elapsed);
  socket.on("open", () => record("open", ""));
  socket.on("upgrading", (next: { readonly name: string }) => record("upgrading", next.name));
  socket.on("upgrade", (next: { readonly name: string }) => record("upgrade", next.name));
  socket.on("upgradeError", (error: Error) => record("upgradeError", error.message));
  socket.on("message", (data: unknown) => {
    const normal = normalData(data);
    messages.push(normal);
    record("message", typeof normal === "string" ? normal : `${normal.byteLength} bytes`);
  });
  socket.on("close", (reason: string) => record("close", reason));
  socket.on("error", (error: string | Error) => record("error", typeof error === "string" ? error : error.message));
  const requestsOf = (method: string): readonly ScriptedRequest[] => server.requests.filter((request) => request.method === method);
  return {
    server,
    socket,
    handshake,
    events,
    messages,
    elapsed,
    opened: async (limitMs = 5_000) => {
      const seen = await until(() => events.some((event) => event.kind === "open"), limitMs);
      const event = events.find((item) => item.kind === "open");
      if (!seen || event === undefined) throw new Error(`The client did not open in ${limitMs} ms. Events: ${JSON.stringify(events)}`);
      return event.at;
    },
    closed: () => events.find((event) => event.kind === "close"),
    gets: () => requestsOf("GET"),
    posts: () => requestsOf("POST"),
    posted: () => requestsOf("POST").flatMap((request) => decodePayload(request.body)),
    webSockets: () => server.webSockets,
    sent: (connection = 0) => packetsOf(messagesOf(server.webSockets[connection]?.frames ?? [])),
    transitions: () => trace.transitions(),
    end: async () => {
      socket.close();
      await server.close();
    },
  };
}

/** This function waits until `check` gives true, or until the limit. It gives true when `check` gave true. */
export async function until(check: () => boolean, limitMs: number): Promise<boolean> {
  const end = performance.now() + limitMs;
  while (!check()) {
    if (performance.now() >= end) return false;
    await pause(10);
  }
  return true;
}

/** This function gives the largest value of `measure` in samples 10 ms apart, for the given time. */
export async function largest(measure: () => number, durationMs: number): Promise<number> {
  const end = performance.now() + durationMs;
  let most = measure();
  while (performance.now() < end) {
    await pause(10);
    most = Math.max(most, measure());
  }
  return most;
}

/** This function waits for the given time. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** This function gives the number of requests that the server has not answered whole. */
export function active(requests: readonly ScriptedRequest[]): number {
  return requests.filter((request) => !request.wire.whole).length;
}

/** This function gives the query fields of the target of a request. */
export function queryOf(target: string): URLSearchParams {
  return new URL(target, "http://localhost").searchParams;
}

/** This function gives the number of UTF-8 bytes of a text. */
export function bytesOf(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** One uncaught error of the process of a client. */
export interface UncaughtError {
  /** The time of the error in ms after the start of the client. */
  readonly at: number;
  /** The event of the process: `uncaughtException` or `unhandledRejection`. */
  readonly origin: string;
  readonly name: string;
  readonly message: string;
}

/** The report of a client in a separate process. */
export interface ChildReport {
  /** The events of the client, in order. */
  readonly events: readonly SessionEvent[];
  /** The uncaught errors of the process, in order. */
  readonly uncaught: readonly UncaughtError[];
  /** The value of `readyState` of the client at the end. */
  readonly readyState: string;
  /** The exit code of the process. */
  readonly code: number | null;
  /** The text of the error output of the process. */
  readonly stderr: string;
}

/** The times of a client in a separate process. */
export interface ChildTimes {
  /** The time in ms from the start of the client to the report. The default is 5000 ms. */
  readonly limitMs?: number;
  /** The time in ms from the first error, close or uncaught error to the report. The default is 1000 ms. */
  readonly settleMs?: number;
}

/** The time in ms that the process of a client gets after its own limit. After that time, the harness stops it. */
const childMarginMs = 10_000;

/**
 * This function starts a client of one transport in a separate process, on the server at `url`. It gives the report
 * of the process. An uncaught error of the client stops only that process, not the worker of the test. `runToStop` of
 * `@mark1russell7/rigor-testkit` starts the process with no stop, and it stops a process that passes its time.
 */
export async function runChild(url: string, transport: PollingTransport, times: ChildTimes = {}): Promise<ChildReport> {
  const script = fileURLToPath(new URL("./child.ts", import.meta.url));
  const limitMs = times.limitMs ?? 5_000;
  const run = await runToStop({
    command: process.execPath,
    args: [script, url, transport.name, String(limitMs), String(times.settleMs ?? 1_000)],
    timeoutMs: limitMs + childMarginMs,
  });
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: Pick<ChildReport, "events" | "uncaught" | "readyState">;
  try {
    parsed = JSON.parse(line) as Pick<ChildReport, "events" | "uncaught" | "readyState">;
  } catch {
    throw new Error(`The client process gave no report. The exit code is ${String(run.exit.code)}. The error output is: ${run.stderr}`);
  }
  return { events: parsed.events, uncaught: parsed.uncaught, readyState: parsed.readyState, code: run.exit.code, stderr: run.stderr };
}
