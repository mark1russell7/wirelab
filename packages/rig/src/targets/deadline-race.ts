/**
 * The race of a deadline on a gRPC unary call over HTTP/2. At its deadline, a gRPC server resets the stream with the
 * code `CANCEL`. The client has its own timer for the same deadline. Thus the timer and the reset race, and the caller
 * must get `DeadlineExceeded` when the deadline is over.
 *
 * The server of the race is `node:http2`. It resets each stream, and a relay in front of the client holds the bytes of
 * that reset. The race gives the reset to the client at a fixed time from the deadline. In two orders, a task of the
 * process stops the event loop across the deadline. Then the timer and the reset are both due, and the phase of the
 * event loop decides which one the client sees first:
 *
 * - A task of the check phase ends before the timers phase. The client sees its timer first.
 * - A task of the poll phase ends before the next socket of the same poll. The client sees the reset first, and the
 *   deadline is over.
 */
import http2 from "node:http2";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { createClient } from "@connectrpc/connect";
import { createGrpcTransport, Http2SessionManager } from "@connectrpc/connect-node";
import grpc from "@grpc/grpc-js";
import { outcomeOf, type Outcome } from "../outcome.ts";
import { codeName, service, stringValue } from "./connect-web.ts";
import { GRPC_JS, grpcCodeName } from "./grpc-js.ts";
import type { CauseTarget } from "./target.ts";

/** The deadline of each call of the race, in ms from its start. */
export const DEADLINE_MS = 500;

/** The time in ms between the deadline and a reset that comes before it or after it. */
const APART_MS = 200;

/** The time in ms between the deadline and the start or the end of a task that stops the event loop. */
const TASK_MS = 100;

/** The time in ms from the request to the reset of the server. The relay holds the reset after it. */
const RESET_MS = 50;

/** The number of runs of one order. A stall of the process can break an order, and then the race starts again. */
const TRIES = 5;

/** The time limit in ms of one call. */
const LIMIT_MS = 5_000;

/**
 * The orders of the race.
 * - `no reset`: the server does not end the call.
 * - `reset after`: the reset comes 200 ms after the deadline.
 * - `reset before`: the reset comes 200 ms before the deadline.
 * - `timer first`: the reset and the deadline are both due, and the timers phase comes first.
 * - `reset first`: the reset and the deadline are both due, and the poll phase reads the reset first.
 */
export const RACE_ORDERS = ["no reset", "reset after", "reset before", "timer first", "reset first"] as const;

/** One order of the race. */
export type RaceOrder = (typeof RACE_ORDERS)[number];

/** One run of the race: the outcome of the call, and the time in ms from the start of the call to its end. */
export interface RaceRun {
  readonly outcome: Outcome;
  readonly endMs: number;
}

/** A gRPC client of the race. */
export interface RaceClient {
  readonly id: string;
  readonly package: string;
  readonly version: string;
  /** This function opens a client on a port of the loopback address. */
  open(port: number): RaceCaller;
}

/** An open client of the race. */
interface RaceCaller {
  /** This function starts one unary call with a deadline, and gives its value. */
  unary(timeoutMs: number, signal: AbortSignal): Promise<string>;
  /** This function gives the name of a code of an error of the client. */
  readonly codeName: (code: unknown) => string;
  close(): void;
}

/** The parts of the client of `test.Svc` that the race uses. The descriptor is data, so the type comes from this interface. */
interface UnaryClient {
  unary(request: { value: string }, options: { readonly signal: AbortSignal; readonly timeoutMs: number }): Promise<{ value?: unknown }>;
}

/** The client `@connectrpc/connect-node` with the gRPC protocol. */
const connectNode: RaceClient = {
  id: "connect-node",
  package: "@connectrpc/connect-node",
  version: "2.3.0",
  open: (port) => {
    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const sessionManager = new Http2SessionManager(baseUrl);
    const client = createClient(service, createGrpcTransport({ baseUrl, sessionManager })) as unknown as UnaryClient;
    return {
      unary: async (timeoutMs, signal) => String((await client.unary({ value: "x" }, { signal, timeoutMs })).value),
      codeName,
      close: () => sessionManager.abort(),
    };
  },
};

/** The client `@grpc/grpc-js`. */
const grpcJs: RaceClient = {
  id: "grpc-js",
  ...GRPC_JS,
  open: (port) => {
    const client = new grpc.Client(`127.0.0.1:${String(port)}`, grpc.credentials.createInsecure());
    return {
      unary: (timeoutMs, signal) =>
        new Promise((resolve, reject) => {
          const call = client.makeUnaryRequest(
            "/test.Svc/Unary",
            (value: Buffer) => value,
            (value: Buffer) => value,
            Buffer.from(stringValue("x")),
            new grpc.Metadata(),
            { deadline: Date.now() + timeoutMs },
            (error, value) => (error === null ? resolve(String(value)) : reject(error)),
          );
          signal.addEventListener("abort", () => call.cancel(), { once: true });
        }),
      codeName: grpcCodeName,
      close: () => client.close(),
    };
  },
};

/** The clients of the race. */
export const RACE_CLIENTS: readonly RaceClient[] = [connectNode, grpcJs];

/** This function stops the event loop until the time `end` of `performance.now()`. */
function stopUntil(end: number): void {
  while (performance.now() < end) Math.sqrt(end);
}

/** The peer of the race: a server that resets each stream, and a relay that holds the bytes of the reset. */
interface RacePeer {
  /** The port of the relay. */
  readonly port: number;
  /** The relay has the bytes of the reset. */
  readonly holds: () => boolean;
  /** This function writes the bytes of the reset to the client. */
  release(): void;
  close(): Promise<void>;
}

/** This function closes `server` and destroys each socket of `sockets`. */
function closeServer(server: net.Server | http2.Http2Server, sockets: ReadonlySet<net.Socket>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    for (const socket of sockets) socket.destroy();
  });
}

/** This function listens on a free port of the loopback address and gives the port. */
async function listen(server: net.Server | http2.Http2Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** This function starts the peer of the race. When `reset` is false, the server keeps each stream open. */
async function startRacePeer(reset: boolean): Promise<RacePeer> {
  const sockets = new Set<net.Socket>();
  const keep = (socket: net.Socket): void => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => undefined);
  };
  let hold = false;
  const held: Buffer[] = [];
  let toClient: net.Socket | undefined;

  const server = http2.createServer();
  server.on("connection", keep);
  server.on("sessionError", () => undefined);
  server.on("stream", (stream) => {
    stream.on("error", () => undefined);
    if (!reset) return;
    // The acknowledgements of the request go to the client first. The hold then has only the reset.
    setTimeout(() => {
      hold = true;
      stream.close(http2.constants.NGHTTP2_CANCEL);
    }, RESET_MS);
  });
  const serverPort = await listen(server);

  const relay = net.createServer((client) => {
    keep(client);
    toClient = client;
    const upstream = net.connect(serverPort, "127.0.0.1");
    keep(upstream);
    client.on("data", (bytes) => upstream.write(bytes));
    client.on("close", () => upstream.destroy());
    upstream.on("data", (bytes: Buffer) => {
      if (hold) held.push(bytes);
      else client.write(bytes);
    });
    upstream.on("close", () => client.destroy());
  });
  const port = await listen(relay);

  return {
    port,
    holds: () => held.length > 0,
    release: () => {
      hold = false;
      if (held.length > 0) toClient?.write(Buffer.concat(held.splice(0)));
    },
    close: async () => {
      await closeServer(relay, sockets);
      await closeServer(server, sockets);
    },
  };
}

/** A pair of connected sockets. A write to `from` gives an event of the poll phase on `to`. */
interface SocketPair {
  readonly from: net.Socket;
  readonly to: net.Socket;
  close(): Promise<void>;
}

/** This function opens a pair of connected sockets on the loopback address. */
async function openPair(): Promise<SocketPair> {
  const server = net.createServer();
  const port = await listen(server);
  const accepted = new Promise<net.Socket>((resolve) => server.once("connection", resolve));
  const from = net.connect(port, "127.0.0.1");
  from.setNoDelay(true);
  const to = await accepted;
  return { from, to, close: () => closeServer(server, new Set([from, to])) };
}

/** The plan of one order: the timer of its task, and a check that the task came in time. */
interface Plan {
  readonly timer?: ReturnType<typeof setTimeout>;
  /** The relay had the reset, and the task started before the deadline. An order with no such task is always in time. */
  readonly inTime: () => boolean;
}

/** This function gives the reset to the client in `order`. The deadline is the time `deadline` of `performance.now()`. */
function planOf(order: RaceOrder, peer: RacePeer, pair: SocketPair, deadline: number): Plan {
  let inTime = false;
  const at = (offsetMs: number, task: () => void): Plan => ({ timer: setTimeout(task, deadline + offsetMs - performance.now()), inTime: () => inTime });
  const mark = (): void => {
    inTime = peer.holds() && performance.now() < deadline;
  };
  switch (order) {
    case "no reset":
      return { inTime: () => true };
    case "reset after":
      return { ...at(APART_MS, () => peer.release()), inTime: () => true };
    case "reset before":
      return at(-APART_MS, () => {
        mark();
        peer.release();
      });
    case "timer first":
      return at(-TASK_MS, () =>
        setImmediate(() => {
          mark();
          peer.release();
          stopUntil(deadline + TASK_MS);
        }),
      );
    case "reset first":
      // The poll gives the events of the two sockets in the order of the writes. The first event stops the event loop.
      pair.to.once("data", () => {
        inTime &&= performance.now() < deadline;
        stopUntil(deadline + TASK_MS);
      });
      return at(-TASK_MS, () =>
        setImmediate(() => {
          mark();
          pair.from.write("x");
          peer.release();
        }),
      );
  }
}

/** This function starts one call of the race. It gives `undefined` when a stall of the process broke the order. */
async function tryRace(client: RaceClient, order: RaceOrder): Promise<RaceRun | undefined> {
  const peer = await startRacePeer(order !== "no reset");
  const pair = await openPair();
  const caller = client.open(peer.port);
  let plan: Plan | undefined;
  try {
    const start = performance.now();
    const call = outcomeOf(async (signal) => [await caller.unary(DEADLINE_MS, signal)], LIMIT_MS, caller.codeName).then((outcome) => ({
      outcome,
      endMs: Math.round(performance.now() - start),
    }));
    plan = planOf(order, peer, pair, start + DEADLINE_MS);
    const run = await call;
    return plan.inTime() ? run : undefined;
  } finally {
    clearTimeout(plan?.timer);
    caller.close();
    await pair.close();
    await peer.close();
  }
}

/**
 * This function starts one unary call of `client` with a deadline, and gives the reset to it in `order`. When a stall
 * of the process breaks the order, it starts the race again. After 5 broken runs, it throws an error.
 */
export async function runRace(client: RaceClient, order: RaceOrder): Promise<RaceRun> {
  for (let i = 0; i < TRIES; i += 1) {
    const run = await tryRace(client, order);
    if (run !== undefined) return run;
  }
  throw new Error(`A stall of the process broke the order "${order}" of ${client.id} in ${String(TRIES)} runs.`);
}

/** This function gives the cause target `id` of the race of `client`. An arm finds the file of a target by its id. */
function raceTarget(id: string, client: RaceClient): CauseTarget {
  return {
    id,
    package: client.package,
    version: client.version,
    state: "open",
    step: "stream reset mapped with no check of the deadline",
    reference: "a deadline that passes on a stream with no reset",
    trigger: "a reset with CANCEL that the client reads after the deadline and before its timer",
    run: async (input) => (await runRace(client, input === "reference" ? "no reset" : "reset first")).outcome,
  };
}

/** The cause targets of the race: one for each client. */
export const deadlineRaceTargets: readonly CauseTarget[] = [
  raceTarget("connect-node/deadline-reset", connectNode),
  raceTarget("grpc-js/deadline-reset", grpcJs),
];
