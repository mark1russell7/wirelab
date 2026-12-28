/**
 * The sweeps on the life of one call: the timers and the connections that a call leaves (C004, C005), its registrations
 * (C006), a callback that throws (C010), a late event of an old call (C011), and a message after the end (C016). The
 * clients are the HTTP clients of `http-callers.ts`, the gRPC clients of `adapter-length-prefixed.ts` and `birpc`.
 */
import { EventEmitter, getEventListeners } from "node:events";
import { Readable } from "node:stream";
import { Client as GrpcClient, credentials } from "@grpc/grpc-js";
import { concatBytes } from "../cuts.ts";
import { runScenario } from "../scenario-run.ts";
import { RecordBatchReader, tableFromArrays, tableToIPC } from "apache-arrow";
import { createBirpc } from "birpc";
import { Upload, type UrlStorage } from "tus-js-client";
import { connectNodeUnary, grpcJsUnary, grpcUnaries, startGrpcPeer, UNARY, type GrpcConnection, type GrpcPeer } from "./adapter-length-prefixed.ts";
import { envelope, grpcWebTrailer, stringValue } from "./connect-web.ts";
import { httpCallers, startRecorder, type HttpCaller, type PeerMode, type PeerReply, type Recorder } from "./http-callers.ts";
import { rejection } from "./http-sweeps.ts";
import { heldAfterGc, LATE_MS } from "./life-sweeps.ts";
import { watchTimers } from "./socket-sweeps.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { EscapeScenarios, ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a call starts, settles or ends its connection. */
const CALL_MS = 3_000;

/** This function gives the HTTP caller `name`. */
function callerOf(name: string): HttpCaller {
  const caller = httpCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${name}".`);
  return caller;
}

/** This function gives the text of the end of `call`. */
const settleText = async (call: () => Promise<unknown>): Promise<string> => ((await rejection(call)) === undefined ? "resolves" : "rejects");

/** This function runs `use` on a recorder in the mode `mode`. */
async function withRecorder<T>(reply: PeerReply, mode: PeerMode, use: (peer: Recorder) => Promise<T>): Promise<T> {
  const peer = await startRecorder(reply, mode);
  try {
    return await use(peer);
  } finally {
    await peer.close();
  }
}

/** The gRPC reply with the message `text`. */
const grpcReply = (text: string): { readonly body: Uint8Array } => ({ body: envelope(0, stringValue(text)).bytes });

/** This function runs `use` on a gRPC client of `connect` and its peer. */
async function withGrpc<T>(connect: (authority: string) => GrpcConnection, answer: Parameters<typeof startGrpcPeer>[0], use: (client: GrpcConnection, peer: GrpcPeer) => Promise<T>): Promise<T> {
  const peer = await startGrpcPeer(answer);
  const client = connect(peer.authority);
  try {
    return await use(client, peer);
  } finally {
    client.close();
    await peer.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// C004: the timers that stay after a call.

/** The time limit in ms of a call whose timer can stay. It is longer than each case. */
const LONG_MS = 60_000;

/** This function runs `call` and gives its end and the count of its timers that stay. */
async function timersAfter(call: () => Promise<string>): Promise<readonly string[]> {
  const ledger = watchTimers();
  try {
    const end = await call();
    // A timer leaves the ledger after its callback.
    await tick(LATE_MS);
    await new Promise((resolve) => setImmediate(resolve));
    return [end, `timers ${String(ledger.active())}`];
  } finally {
    ledger.stop();
  }
}

/** The clients whose calls have a target of the timers in `settle-targets.ts` or `c004.test.ts`. The sweep of the calls has each other HTTP client. */
const HTTP_TIMERS = ["@apollo/client", "@connectrpc/connect-web", "@opentelemetry/exporter-trace-otlp-proto", "@supabase/postgrest-js", "@urql/core", "graphql-http", "graphql-request", "tus-js-client"];

/** The targets of C004: a call that ended leaves no timer. */
export const callTimerTargets: readonly ValueTarget[] = [
  ...HTTP_TIMERS.map(callerOf).map((caller) => {
    const run = (mode: PeerMode) => () => timersAfter(() => withRecorder(caller.reply, mode, (peer) => settleText(() => caller.call({ base: `${peer.origin}/base/x` }))));
    return sweepTarget(caller.package, "call-timers", [
      { dims: { phase: "after-end", trigger: "end()" }, detail: "control: a call that gets its reply", control: true, expected: ["resolves", "timers 0"], call: run("reply") },
      { dims: { phase: "connecting", trigger: "transport fails" }, detail: "a call whose connection ends before the headers", expected: ["rejects", "timers 0"], call: run("cut before headers") },
    ]);
  }),
  ...grpcUnaries.map((one) => {
    const run = (cut: boolean) => () =>
      timersAfter(() =>
        withGrpc(one.connect, () => (cut ? undefined : grpcReply("a")), async (client, peer) => {
          if (cut) void waitAtMost(() => peer.calls.length > 0, CALL_MS).then(() => peer.cut());
          return settleText(() => client.call({ timeoutMs: LONG_MS }));
        }),
      );
    return sweepTarget(one.package, "call-timers", [
      { dims: { phase: "after-end", timer: "request timeout", trigger: "end()" }, detail: "control: a call with a deadline that gets its reply", control: true, expected: ["resolves", "timers 0"], call: run(false) },
      { dims: { phase: "open", timer: "request timeout", trigger: "transport fails" }, detail: "a call with a deadline whose session ends", expected: ["rejects", "timers 0"], call: run(true) },
    ]);
  }),
];

// ---------------------------------------------------------------------------------------------------------------------
// C005: the connections and the requests that stay after a close or an abort.

/** This function aborts a call of `tus-js-client` that gets no reply, and gives the requests that the peer still has. */
const abortedUpload = (abort: boolean): Promise<readonly string[]> =>
  withRecorder(callerOf("tus-js-client").reply, "stall before headers", async (peer) => {
    const upload = new Upload(Buffer.from("rig"), { endpoint: `${peer.origin}/files`, retryDelays: [], onError: () => undefined });
    upload.start();
    await until("the request of the upload", () => peer.requests.length > 0, CALL_MS);
    if (abort) await upload.abort();
    await waitAtMost(() => peer.open() === 0, abort ? CALL_MS : LATE_MS);
    return [`open requests ${String(peer.open())}`];
  });

/** The targets of C005: an aborted call ends its stream, and a close ends the session. */
export const closedCallTargets: readonly ValueTarget[] = [
  ...grpcUnaries.map((one) =>
    sweepTarget(one.package, "closed-calls", [
      { detail: "control: a call with no reply has a session and a stream", control: true, expected: ["sessions 1", "streams 1"], call: () => withGrpc(one.connect, () => undefined, (client, peer) => leftAfter(client, peer, "nothing")) },
      { dims: { phase: "open" }, detail: "the app aborts a call with no reply", expected: ["sessions 1", "streams 0"], call: () => withGrpc(one.connect, () => undefined, (client, peer) => leftAfter(client, peer, "abort")) },
      { dims: { phase: "open" }, detail: "the app aborts a call with no reply and closes the client", expected: ["sessions 0", "streams 0"], call: () => withGrpc(one.connect, () => undefined, (client, peer) => leftAfter(client, peer, "close")) },
    ]),
  ),
  sweepTarget("tus-js-client", "closed-calls", [
    { detail: "control: an upload with no reply has a request", control: true, expected: ["open requests 1"], call: () => abortedUpload(false) },
    { dims: { phase: "open" }, detail: "the app aborts an upload with no reply", expected: ["open requests 0"], call: () => abortedUpload(true) },
  ]),
];

/** This function starts a call with no reply, does `action`, and gives the count of the sessions and streams that stay. */
async function leftAfter(client: GrpcConnection, peer: GrpcPeer, action: "nothing" | "abort" | "close"): Promise<readonly string[]> {
  const controller = new AbortController();
  void client.call({ signal: controller.signal }).catch(() => undefined);
  await until("the call", () => peer.calls.length > 0, CALL_MS);
  if (action !== "nothing") controller.abort();
  if (action === "close") client.close();
  await waitAtMost(() => peer.streams().length === 0 && (action === "abort" || peer.sessions() === 0), action === "nothing" ? LATE_MS : CALL_MS);
  return [`sessions ${String(peer.sessions())}`, `streams ${String(peer.streams().length)}`];
}

// ---------------------------------------------------------------------------------------------------------------------
// C006: the registrations that stay after a call.

/** The count of the calls with one signal. */
const CYCLES = 20;

/** This function gives the count of the abort listeners of one signal after `CYCLES` calls of `call`. */
async function listenersAfter(call: (signal: AbortSignal) => Promise<unknown>): Promise<number> {
  const { signal } = new AbortController();
  for (let round = 0; round < CYCLES; round += 1) await call(signal);
  return getEventListeners(signal, "abort").length;
}

/** The clients that take the signal of the app and make one HTTP request for each call. */
const SIGNAL_CLIENTS = ["@aws-sdk/client-s3", "@connectrpc/connect-node", "@connectrpc/connect-web", "@protobuf-ts/grpcweb-transport", "aws4fetch"];

/** This function gives the case of the abort listeners of `call`. The `fetch` of Node.js keeps weak listeners on a signal, so the count of the same calls of `fetch` is the limit. */
const listenerCase = (caller: HttpCaller): SweepCase => ({
  dims: { cycle: "subscribe/complete", n: String(CYCLES), registration: "abort listener" },
  detail: `${String(CYCLES)} calls with one signal`,
  expected: ["no more listeners than fetch"],
  call: () =>
    withRecorder(caller.reply, "reply", async (peer) => {
      const base = `${peer.origin}/base/x`;
      const own = await listenersAfter((signal) => caller.call({ base, signal }));
      const limit = await listenersAfter(async (signal) => (await fetch(base, { signal })).arrayBuffer());
      return [own <= limit ? "no more listeners than fetch" : `listeners ${String(own)}, and fetch has ${String(limit)}`];
    }),
});

/** This function gives the count of the callbacks that stay after `CYCLES` unary calls of `@grpc/grpc-js`. */
async function keptCallbacks(): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => grpcReply("a"));
  const client = new GrpcClient(peer.authority, credentials.createInsecure());
  const refs: WeakRef<object>[] = [];
  const one = (): Promise<WeakRef<object>> =>
    new Promise((resolve, reject) => {
      const done = (error: Error | null): void => (error === null ? resolve(new WeakRef(done)) : reject(error));
      client.makeUnaryRequest(UNARY, (text: string) => Buffer.from(stringValue(text)), (bytes: Buffer) => bytes, "a", done);
    });
  try {
    for (let round = 0; round < CYCLES; round += 1) refs.push(await one());
    const held = await heldAfterGc(refs);
    return [held <= 1 ? "each callback is free" : `kept callbacks ${String(held)}`];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function opens and closes `CYCLES` ends of `birpc` on one channel, and gives the listeners of the channel. */
async function birpcListeners(): Promise<readonly string[]> {
  const channel = new EventEmitter();
  for (let round = 0; round < CYCLES; round += 1) {
    const rpc = createBirpc({}, { post: () => undefined, on: (run) => channel.on("message", run), off: (run) => channel.off("message", run) });
    rpc.$close();
  }
  return [`listeners ${String(channel.listenerCount("message"))}`];
}

/** This function sends `CYCLES` uploads of a stream with a storage of the rig, and gives the entries that stay. */
const storedUploads = (): Promise<readonly string[]> =>
  withRecorder(callerOf("tus-js-client").reply, "reply", async (peer) => {
    const entries = new Map<string, object>();
    const urlStorage: UrlStorage = {
      findAllUploads: async () => [],
      findUploadsByFingerprint: async () => [],
      removeUpload: async (key) => void entries.delete(key),
      addUpload: async (fingerprint, upload) => {
        const key = `${fingerprint} ${String(entries.size)}`;
        entries.set(key, upload);
        return key;
      },
    };
    let listeners = 0;
    for (let round = 0; round < CYCLES; round += 1) {
      const source = Readable.from([Buffer.from("rig")]);
      await new Promise<void>((resolve, reject) => {
        const upload = new Upload(source, { endpoint: `${peer.origin}/files`, uploadSize: 3, chunkSize: 3, uploadDataDuringCreation: true, urlStorage, removeFingerprintOnSuccess: true, fingerprint: async () => "rig", retryDelays: [], onSuccess: () => resolve(), onError: reject });
        upload.start();
      });
      await tick(1);
      listeners += source.listenerCount("data") + source.listenerCount("readable");
    }
    return [`entries ${String(entries.size)}`, `listeners ${String(listeners)}`];
  });

/** The length in bytes of one part of the stream of `apache-arrow`. */
const PART_BYTES = 64;

/** This function reads a stream of `apache-arrow` and leaves the loop at the first batch. It tells if the source gets the end. */
async function brokenRead(leave: boolean): Promise<readonly string[]> {
  const one = tableFromArrays({ a: Int32Array.of(1, 2, 3) });
  const bytes = tableToIPC(one.concat(one), "stream");
  let ended = false;
  async function* source(): AsyncGenerator<Uint8Array> {
    try {
      for (let at = 0; at < bytes.length; at += PART_BYTES) yield bytes.slice(at, at + PART_BYTES);
    } finally {
      ended = true;
    }
  }
  const reader = await RecordBatchReader.from(source());
  for await (const batch of reader) if (batch.numRows > 0 && leave) break;
  await tick();
  return [ended ? "the source ends" : "the source stays open"];
}

/** The targets of C006: a call that ended leaves no registration. */
export const callListenerTargets: readonly ValueTarget[] = [
  ...SIGNAL_CLIENTS.map(callerOf).map((caller) =>
    sweepTarget(caller.package, "abort-listeners", [
      { detail: "control: a call with a signal", control: true, expected: ["resolves"], call: () => withRecorder(caller.reply, "reply", async (peer) => [await settleText(() => caller.call({ base: `${peer.origin}/base/x`, signal: new AbortController().signal }))]) },
      listenerCase(caller),
    ]),
  ),
  sweepTarget("@grpc/grpc-js", "call-callbacks", [
    { detail: "control: a call gets its reply", control: true, expected: ["resolves"], call: () => withGrpc(grpcJsUnary.connect, () => grpcReply("a"), async (client) => [await settleText(() => client.call())]) },
    { dims: { cycle: "subscribe/complete", n: String(CYCLES), registration: "message handler" }, detail: `${String(CYCLES)} calls on one client`, expected: ["each callback is free"], call: keptCallbacks },
  ]),
  sweepTarget("birpc", "closed-ends", [
    { detail: "control: a call gets its reply", control: true, expected: ["a"], call: async () => [await birpcPair().call("a")] },
    { dims: { cycle: "on/off", n: String(CYCLES), registration: "message handler" }, detail: `${String(CYCLES)} ends on one channel open and close`, expected: ["listeners 0"], call: birpcListeners },
  ]),
  sweepTarget("tus-js-client", "ended-uploads", [
    { detail: "control: an upload ends", control: true, expected: ["resolves"], call: () => withRecorder(callerOf("tus-js-client").reply, "reply", async (peer) => [await settleText(() => callerOf("tus-js-client").call({ base: `${peer.origin}/files` }))]) },
    { dims: { cycle: "subscribe/complete", n: String(CYCLES), registration: "upload stream subscription" }, detail: `${String(CYCLES)} uploads of a stream with a storage`, expected: ["entries 0", "listeners 0"], call: storedUploads },
  ]),
  sweepTarget("apache-arrow", "broken-reads", [
    { detail: "control: the app reads each batch", control: true, expected: ["the source ends"], call: () => brokenRead(false) },
    { dims: { cycle: "early break" }, detail: "the app leaves the loop at the first batch", expected: ["the source ends"], call: () => brokenRead(true) },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C010: a callback that throws.

/** Two ends of `birpc` in one process. */
interface BirpcPair {
  call(value: string): Promise<string>;
  /** This function calls the function of the peer that throws. */
  fail(): Promise<unknown>;
  close(): void;
  /** The peer holds its replies until `release`. */
  hold(): void;
  release(): void;
  /** The count of the calls that the functions of the peer got. */
  calls(): number;
}

/** This function connects two ends of `birpc`. */
function birpcPair(): BirpcPair {
  const [client, peer] = [new EventEmitter(), new EventEmitter()];
  let held: unknown[] | undefined;
  let calls = 0;
  const functions = {
    echo: (value: string): string => {
      calls += 1;
      return value;
    },
    fail: (): never => {
      throw new Error("the function of the rig throws");
    },
  };
  createBirpc(functions, { post: (data) => void (held === undefined ? client.emit("message", data) : held.push(data)), on: (run) => peer.on("message", run) });
  const rpc = createBirpc<typeof functions>({}, { post: (data) => void peer.emit("message", data), on: (run) => client.on("message", run), off: (run) => client.off("message", run), timeout: 500 });
  return {
    call: async (value) => rpc.echo(value),
    fail: async () => rpc.fail(),
    close: () => rpc.$close(),
    hold: () => (held = []),
    release: () => {
      const ready = held ?? [];
      held = undefined;
      for (const data of ready) client.emit("message", data);
    },
    calls: () => calls,
  };
}

/** The two calls of a case of C010: the callback of the first one throws. */
interface CallPair {
  readonly package: string;
  readonly callback: string;
  /** This function starts the two calls, and gives the end of the second one. */
  readonly run: (throws: boolean) => Promise<string>;
}

/** The error of the callback of the rig. */
const thrown = (): never => {
  throw new Error("the callback of the rig throws");
};

/** The table of the clients with a callback for each call. */
const callPairs: readonly CallPair[] = [
  {
    package: "@connectrpc/connect-node",
    callback: "the callback onHeader",
    run: (throws) =>
      withGrpc(connectNodeUnary.connect, () => grpcReply("a"), async (client) => {
        const first = client.call({ onHeader: throws ? thrown : () => undefined });
        const second = client.call();
        await first.catch(() => undefined);
        return `${await second},${await client.call()}`;
      }),
  },
  {
    package: "@grpc/grpc-js",
    callback: "the callback of the reply",
    run: async (throws) => {
      const peer = await startGrpcPeer(() => grpcReply("a"));
      const client = new GrpcClient(peer.authority, credentials.createInsecure());
      const call = (done: (error: Error | null) => void): unknown => client.makeUnaryRequest(UNARY, () => Buffer.from(stringValue("a")), (bytes: Buffer) => bytes, "a", done);
      const text = (): Promise<string> => new Promise((resolve) => call((error) => resolve(error === null ? "a" : error.message)));
      call(throws ? thrown : () => undefined);
      const second = await text();
      const third = await text();
      client.close();
      await peer.stop();
      return `${second},${third}`;
    },
  },
  {
    package: "birpc",
    callback: "a function of the peer",
    run: async (throws) => {
      const pair = birpcPair();
      const first = throws ? pair.fail().catch(() => undefined) : pair.call("x");
      const second = pair.call("a");
      await first;
      return `${await second},${await pair.call("a")}`;
    },
  },
  {
    package: "tus-js-client",
    callback: "the callback onProgress",
    run: (throws) =>
      withRecorder(callerOf("tus-js-client").reply, "reply", async (peer) => {
        const upload = (onProgress: () => void): Promise<string> =>
          new Promise((resolve) => {
            new Upload(Buffer.from("rig"), { endpoint: `${peer.origin}/files`, uploadDataDuringCreation: true, retryDelays: [], onProgress, onSuccess: () => resolve("a"), onError: (error) => resolve(error.message) }).start();
          });
        void upload(throws ? thrown : () => undefined);
        const second = await upload(() => undefined);
        return `${second},${await upload(() => undefined)}`;
      }),
  },
];

/** The scenarios of C010, each in a worker: an exception of a callback can become an uncaught exception. */
export const scenarios: EscapeScenarios = Object.fromEntries(callPairs.flatMap((one) => [true, false].map((throws) => [`${one.package} ${String(throws)}`, async () => ({ settled: true, outcome: await one.run(throws) })])));

/** This function starts the scenario of `one` in a worker, and gives the ends of the other calls. */
async function pairRun(one: CallPair, throws: boolean): Promise<readonly string[]> {
  const { report } = await runScenario(import.meta.url, `${one.package} ${String(throws)}`, { settleMs: 20 });
  if (report.fault !== undefined) throw new Error(report.fault);
  return [`the other calls give ${report.outcome?.outcome ?? "nothing"}`];
}

/** The targets of C010: a callback of one call that throws does not stop the other calls of the client. */
export const throwingCallbackTargets: readonly ValueTarget[] = callPairs.map((one) =>
  sweepTarget(one.package, "throwing-callback", [
    { dims: { callback: "on* handler", event: "message" }, detail: `control: ${one.callback} returns`, control: true, expected: ["the other calls give a,a"], call: () => pairRun(one, false) },
    { dims: { callback: "on* handler", event: "message" }, detail: `${one.callback} throws in one call`, expected: ["the other calls give a,a"], call: () => pairRun(one, true) },
  ]),
);

// ---------------------------------------------------------------------------------------------------------------------
// C011: a late event of an old call.

/** This function gives the end of a call after the peer cut the session of the call before it. */
const callAfterCut = (one: (typeof grpcUnaries)[number], cut: boolean): Promise<readonly string[]> => {
  let count = 0;
  return withGrpc(
    one.connect,
    () => {
      count += 1;
      return cut && count === 1 ? undefined : grpcReply("a");
    },
    async (client, peer) => {
      const first = settleText(() => client.call());
      if (cut) {
        await until("the first call", () => peer.calls.length > 0, CALL_MS);
        peer.cut();
      }
      const end = await first;
      // The next call starts at once, in the turn in which the old session ends.
      return [`the first call ${end}`, `the next call ${await settleText(() => client.call())}`, `calls ${String(peer.calls.length)}`];
    },
  );
};

/** This function aborts an upload and starts it again. The peer answers the two requests, with the old one last. */
const restartedUpload = (abort: boolean): Promise<readonly string[]> => {
  const ends: string[] = [];
  return withRecorder(callerOf("tus-js-client").reply, abort ? "stall before headers" : "reply", async (peer) => {
    const next = await startRecorder(callerOf("tus-js-client").reply);
    try {
      const options = { endpoint: `${peer.origin}/files`, uploadDataDuringCreation: true, retryDelays: [], onSuccess: () => ends.push("success"), onError: () => ends.push("error") };
      const upload = new Upload(Buffer.from("rig"), options);
      upload.start();
      if (abort) {
        await until("the first request", () => peer.requests.length > 0, CALL_MS);
        void upload.abort();
        upload.options.endpoint = `${next.origin}/files`;
        upload.start();
      }
      await waitAtMost(() => ends.length > 0, CALL_MS);
      await tick(LATE_MS);
      return [`ends ${ends.join(",")}`];
    } finally {
      await next.close();
    }
  });
};

/** The targets of C011: the end of an old session or an old request changes nothing in the next call. */
export const oldCallTargets: readonly ValueTarget[] = [
  ...grpcUnaries.map((one) =>
    sweepTarget(one.package, "old-session", [
      { dims: { late: "close event" }, detail: "control: the session stays", control: true, expected: ["the first call resolves", "the next call resolves", "calls 2"], call: () => callAfterCut(one, false) },
      { dims: { late: "close event", trigger: "fast transport failure" }, detail: "the peer ends the session of the first call", expected: ["the first call rejects", "the next call resolves", "calls 2"], call: () => callAfterCut(one, true) },
    ]),
  ),
  sweepTarget("tus-js-client", "old-request", [
    { detail: "control: one start", control: true, expected: ["ends success"], call: () => restartedUpload(false) },
    { dims: { late: "error event", trigger: "stop() then start()" }, detail: "the app aborts the upload and starts it again at once", expected: ["ends success"], call: () => restartedUpload(true) },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C016: a message after the end of a call.

/** This function reads a server stream. The app cancels it after the first message when `cancel` is true, and then the peer sends one more. */
const lateStreamMessage = (one: (typeof grpcUnaries)[number], cancel: boolean): Promise<readonly string[]> =>
  withGrpc(one.connect, () => undefined, async (client, peer) => {
    const items: string[] = [];
    const stop = client.stream((value) => items.push(value), () => undefined);
    await until("the stream", () => peer.streams().length > 0, CALL_MS);
    const [stream] = peer.streams();
    stream?.respond({ ":status": 200, "content-type": "application/grpc+proto" });
    stream?.write(envelope(0, stringValue("a")).bytes);
    await until("the first message", () => items.length > 0, CALL_MS);
    if (cancel) stop();
    if (stream?.writable === true) stream.write(envelope(0, stringValue("late")).bytes);
    await tick(LATE_MS);
    return [`messages ${items.join(",")}`];
  });

/** This function gives the result of a gRPC-web call whose reply has a second message after the trailers. */
const afterTrailers = (extra: boolean): Promise<readonly string[]> => {
  const frames = [envelope(0, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" }), ...(extra ? [envelope(0, stringValue("late")).bytes] : [])];
  const caller = callerOf("@protobuf-ts/grpcweb-transport");
  return withRecorder({ ...caller.reply, body: concatBytes(frames) }, "reply", async (peer) => {
    const failed: unknown[] = [];
    const value = await caller.call({ base: peer.origin }).catch((error: unknown) => failed.push(error));
    // The client drops the message, or it raises a protocol error.
    return [failed.length > 0 || value === "a" ? "no message after the end" : `message ${String(value)}`];
  });
};

/** This function closes an end of `birpc` with a call that waits, and gives what comes after the close. */
async function afterBirpcClose(close: boolean): Promise<readonly string[]> {
  const pair = birpcPair();
  const ends: string[] = [];
  pair.hold();
  const call = pair.call("a").then((value) => ends.push(value), () => ends.push("rejected"));
  await tick(5);
  if (close) pair.close();
  pair.release();
  await call;
  return [`ends ${ends.join(",")}`];
}

/** This function aborts an upload. The peer then answers the request, and the function gives the events of the app. */
async function abortedUploadEvents(abort: boolean): Promise<readonly string[]> {
  const { reply } = callerOf("tus-js-client");
  const peer = await startRecorder(reply, "reply", 2);
  const events: string[] = [];
  const start = (): Upload => {
    const upload = new Upload(Buffer.from("rig"), { endpoint: `${peer.origin}/files`, uploadDataDuringCreation: true, retryDelays: [], onSuccess: () => events.push("success"), onError: () => events.push("error") });
    upload.start();
    return upload;
  };
  try {
    const upload = start();
    await until("the request", () => peer.requests.length === 1, CALL_MS);
    if (abort) void upload.abort();
    // The second request releases the reply of the first one.
    start();
    await waitAtMost(() => events.length === (abort ? 1 : 2), CALL_MS);
    await tick(LATE_MS);
    return [`events ${events.join(",")}`];
  } finally {
    await peer.close();
  }
}

/** The targets of C016: the app gets no message after the end of a call. */
export const lateCallTargets: readonly ValueTarget[] = [
  ...grpcUnaries.map((one) =>
    sweepTarget(one.package, "message-after-cancel", [
      { dims: { direction: "inbound", frame: "data" }, detail: "control: the app reads the two messages", control: true, expected: ["messages a,late"], call: () => lateStreamMessage(one, false) },
      { dims: { after: "local close()", direction: "inbound", frame: "data" }, detail: "a message after the cancel of the app", expected: ["messages a"], call: () => lateStreamMessage(one, true) },
    ]),
  ),
  sweepTarget("@protobuf-ts/grpcweb-transport", "message-after-trailers", [
    { detail: "control: the trailers are the last frame", control: true, expected: ["no message after the end"], call: () => afterTrailers(false) },
    { dims: { after: "end-of-stream frame", direction: "inbound", frame: "data" }, detail: "a message after the trailers", expected: ["no message after the end"], call: () => afterTrailers(true) },
  ]),
  sweepTarget("birpc", "reply-after-close", [
    { detail: "control: the reply comes before the close", control: true, expected: ["ends a"], call: () => afterBirpcClose(false) },
    { dims: { after: "local close()", direction: "inbound", frame: "data" }, detail: "a reply after the close", expected: ["ends rejected"], call: () => afterBirpcClose(true) },
  ]),
  sweepTarget("tus-js-client", "reply-after-abort", [
    { detail: "control: the two uploads end", control: true, expected: ["events success,success"], call: () => abortedUploadEvents(false) },
    { dims: { after: "local close()", direction: "inbound", frame: "data" }, detail: "the reply comes after the abort of one upload", expected: ["events success"], call: () => abortedUploadEvents(true) },
  ]),
];
