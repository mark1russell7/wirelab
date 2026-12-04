/**
 * The targets of C009: a thrown or rejected value that is not an `Error`. Each case makes one call that fails, and gives
 * how the call settles. A call rejects with an `Error`, rejects with another value, or succeeds.
 */
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { createBirpc } from "birpc";
import { outcomeOf } from "../outcome.ts";
import { MemorySocket, memorySockets } from "./memory-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The source of the failure of a case. */
type Source = "remote function" | "transport send";

/** The value that a case throws or rejects with. */
type Thrown = "undefined" | "null" | "0" | "''" | "false" | "a string" | "Promise.reject() with no reason";

/** The settle of a call that rejects with an `Error`. */
const REJECTS_ERROR = "rejects an Error";

/**
 * This function gives the case of `call`. A control has only the dimension `source`, because the catalog names only the
 * values that a client mishandles.
 */
function thrownCase(source: Source, value: Thrown | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: value === undefined ? { source } : { source, value },
    detail: `${source} | ${what}`,
    ...(value === undefined ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** This function gives the kind of a rejected value: an `Error`, or the type of another value. */
function rejectedKind(error: unknown): string {
  if (error instanceof Error) return REJECTS_ERROR;
  return `rejects ${error === null ? "null" : `a ${typeof error}`}`;
}

/** This function makes `call`, and gives how it settles. */
async function settleOf(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
    return "resolves";
  } catch (error) {
    return rejectedKind(error);
  }
}

/** The functions of the `birpc` peer: `fail` fails with the value of the case. */
interface PeerFunctions {
  fail(): Promise<unknown>;
}

/**
 * This function connects two ends of `birpc` over a channel in memory. The function `fail` of the peer gives `fails()`,
 * and the client gives how its call of `fail` settles.
 */
async function remoteSettle(fails: () => Promise<unknown>): Promise<readonly string[]> {
  const toPeer: Array<(data: unknown) => void> = [];
  const toClient: Array<(data: unknown) => void> = [];
  const later = (listeners: Array<(data: unknown) => void>) => (data: unknown) => void setTimeout(() => listeners.forEach((one) => one(data)), 1);
  createBirpc<object, PeerFunctions>({ fail: fails }, { post: later(toClient), on: (fn) => void toPeer.push(fn) });
  const client = createBirpc<PeerFunctions, object>({}, { post: later(toPeer), on: (fn) => void toClient.push(fn), timeout: 1_000 });
  return [await settleOf(() => client.fail())];
}

/** This function gives a function of the peer that throws `value`. */
const throws =
  (value: unknown): (() => Promise<unknown>) =>
  () =>
    Promise.reject(value);

/**
 * This function keeps only the word `rejects` or `resolves` of each settle. The rule of C009 for a falsy value is that
 * the call does not succeed.
 */
function settledOnly(lines: readonly string[]): readonly string[] {
  return lines.map((line) => line.split(" ")[0] ?? line);
}

/**
 * The target `birpc/thrown-value`. The caller of a remote function that throws gets a rejection. A thrown `Error` is the
 * control. A falsy value or a rejection with no reason is a bad case.
 */
export const birpcThrownTarget: ValueTarget = {
  id: "birpc/thrown-value",
  package: "birpc",
  version: "4.2.0",
  cases: [
    thrownCase("remote function", undefined, "throws an Error", [REJECTS_ERROR], () => remoteSettle(throws(new Error("the peer fails")))),
    thrownCase("remote function", "undefined", "throws undefined", ["rejects"], () => remoteSettle(throws(undefined)).then(settledOnly)),
    thrownCase("remote function", "null", "throws null", ["rejects"], () => remoteSettle(throws(null)).then(settledOnly)),
    thrownCase("remote function", "0", "throws 0", ["rejects"], () => remoteSettle(throws(0)).then(settledOnly)),
    thrownCase("remote function", "''", "throws ''", ["rejects"], () => remoteSettle(throws("")).then(settledOnly)),
    thrownCase("remote function", "false", "throws false", ["rejects"], () => remoteSettle(throws(false)).then(settledOnly)),
    thrownCase("remote function", "Promise.reject() with no reason", "Promise.reject() with no reason", ["rejects"], () =>
      remoteSettle(() => Promise.reject()).then(settledOnly),
    ),
  ],
};

/**
 * This function starts a hub connection on a socket in memory, and then makes `invoke()` and `send()`. With `stopped`,
 * the connection stops before the calls. With `closing`, the socket starts to close before the calls, and its close
 * event does not arrive yet.
 */
async function hubSettle(state: "stopped" | "closing"): Promise<readonly string[]> {
  const { Socket, sockets } = memorySockets((socket, data) => {
    if (data.includes('"protocol"')) socket.deliver("{}\x1e");
  });
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: Socket };
  const connection = new HubConnectionBuilder().withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions).configureLogging(LogLevel.None).build();
  await connection.start();
  try {
    if (state === "stopped") await connection.stop();
    const socket = sockets[0];
    if (state === "closing" && socket !== undefined) socket.readyState = MemorySocket.CLOSING;
    return [`invoke ${await settleOf(() => connection.invoke("rig"))}`, `send ${await settleOf(() => connection.send("rig"))}`];
  } finally {
    await connection.stop();
  }
}

/**
 * The target `@microsoft/signalr/transport-send`. A call on a stopped connection rejects with an `Error`: this is the
 * control. A call while the socket closes gets the rejection of the transport.
 */
export const signalrSendTarget: ValueTarget = {
  id: "@microsoft/signalr/transport-send",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    thrownCase("transport send", undefined, "calls after stop()", [`invoke ${REJECTS_ERROR}`, `send ${REJECTS_ERROR}`], () => hubSettle("stopped")),
    thrownCase("transport send", "a string", "calls while the socket closes", [`invoke ${REJECTS_ERROR}`, `send ${REJECTS_ERROR}`], () => hubSettle("closing")),
  ],
};

/** The targets of C009, in the order of the report. */
export const thrownValueTargets: readonly ValueTarget[] = [birpcThrownTarget, signalrSendTarget];
