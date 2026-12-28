/**
 * Three small sweeps on the libraries that read a source of the app or a reply of a peer. They examine the first cause of
 * a failed call (C003) and a read that ends with its source (C007). They also examine a reply that a cut ends (C017).
 */
import { PassThrough } from "node:stream";
import { diag, DiagLogLevel, type DiagLogger } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { fetch as undiciFetch, request as undiciRequest, type RequestInit } from "undici";
import websocketNode from "websocket";
import { oneSpan, startRecorder } from "./http-callers.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick } from "./until.ts";

/** The time in ms in which a call ends. */
const END_MS = 1_500;

/** The error that the app gives to a client. */
const OWN = new Error("the rig refuses");

/** This function gives the texts of an error and of each error in the chain of its causes. */
function causes(error: unknown): string {
  const texts: string[] = [];
  for (let at = error; at instanceof Error && texts.length < 5; at = at.cause) texts.push(`${at.message} ${String((at as { readonly code?: unknown }).code ?? "")}`);
  return texts.join(" | ");
}

/** This function tells if the error of `call` names the cause `cause`. */
const names = async (cause: string, call: () => Promise<unknown>): Promise<readonly string[]> => {
  try {
    await call();
    return ["no error"];
  } catch (error) {
    const text = causes(error);
    return [text.includes(cause) ? `names ${cause}` : `hides the cause: ${text}`];
  }
};

/** This function gives an origin on which no peer listens. The peer closes before the call. */
async function closedOrigin(): Promise<string> {
  const peer = await startRecorder({ status: 200, headers: {}, body: "" });
  await peer.close();
  return peer.origin;
}

/** A body of the app that throws after its first bytes. */
async function* throwing(): AsyncGenerator<Buffer> {
  yield await Promise.resolve(Buffer.from("a"));
  throw OWN;
}

/** The two functions of `undici` that make a request. Each one gives the function that reads the reply as JSON. */
const undiciCalls: Readonly<Record<string, (url: string, options?: object) => Promise<() => Promise<unknown>>>> = {
  "request()": async (url, options = {}) => {
    const { body } = await undiciRequest(url, options);
    return () => body.json();
  },
  "fetch()": async (url, options = {}) => {
    const response = await undiciFetch(url, options as RequestInit);
    return () => response.json();
  },
};

/** This function runs `use` on a peer that gives the reply `body`. */
async function onBody<T>(body: string, use: (origin: string) => Promise<T>): Promise<T> {
  const peer = await startRecorder({ status: 200, headers: { "content-type": "application/json" }, body });
  try {
    return await use(peer.origin);
  } finally {
    await peer.close();
  }
}

/** This function connects the client of `websocket` to `url`, and rejects with the error of the event `connectFailed`. */
const connectNode = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const client = new websocketNode.client();
    client.on("connect", (connection) => {
      connection.drop();
      resolve("open");
    });
    client.on("connectFailed", reject);
    client.connect(url);
  });

/** The targets of C003: the error of a call names its first cause. */
export const firstCauseTargets: readonly ValueTarget[] = [
  sweepTarget(
    "undici",
    "first-cause",
    Object.entries(undiciCalls).flatMap(([name, call]): SweepCase[] => [
      { dims: { state: "before connect" }, detail: `${name === "request()" ? "control: " : ""}${name}: no peer listens`, ...(name === "request()" ? { control: true } : {}), expected: ["names ECONNREFUSED"], call: async () => names("ECONNREFUSED", async () => call(await closedOrigin())) },
      { dims: { state: "open", step: "serializer of the app throws" }, detail: `${name}: the body of the app throws`, expected: [`names ${OWN.message}`], call: () => onBody("{}", (origin) => names(OWN.message, () => call(origin, { method: "POST", body: throwing(), duplex: "half" }))) },
      { dims: { state: "open", step: "JSON.parse of an error body" }, detail: `${name}: the reply is not JSON`, expected: ["names JSON"], call: () => onBody("<p>", (origin) => names("JSON", async () => (await call(origin))())) },
      { dims: { state: "before connect" }, detail: `${name}: the app aborts with an error of its own`, expected: [`names ${OWN.message}`], call: async () => names(OWN.message, async () => call(await closedOrigin(), { signal: AbortSignal.abort(OWN) })) },
    ]),
  ),
  sweepTarget("websocket", "first-cause", [
    { dims: { state: "before connect" }, detail: "control: no peer listens", control: true, expected: ["names ECONNREFUSED"], call: async () => names("ECONNREFUSED", async () => connectNode((await closedOrigin()).replace("http:", "ws:"))) },
    { dims: { state: "before connect" }, detail: "the peer refuses the upgrade", expected: ["names 200"], call: () => onBody("{}", (origin) => names("200", () => connectNode(origin.replace("http:", "ws:")))) },
  ]),
];

/** The bytes of a table with one row. */
const ARROW = tableToIPC(tableFromArrays({ n: Int32Array.of(1) }), "stream");

/** This function reads a table from a stream of Node.js that `end` ends after a part of the bytes. */
async function readEnd(end: (stream: PassThrough) => void): Promise<readonly string[]> {
  const stream = new PassThrough();
  stream.on("error", () => undefined);
  stream.write(ARROW.subarray(0, 12));
  const read = tableFromIPC(stream).then(
    () => "settles",
    () => "settles",
  );
  await tick(50);
  end(stream);
  return [await Promise.race([read, tick(END_MS).then(() => "waits")])];
}

/** The targets of C007: a read ends when its source ends. */
export const endedSourceTargets: readonly ValueTarget[] = [
  sweepTarget("apache-arrow", "ended-source", [
    { detail: "control: the stream ends before the end of the message", control: true, expected: ["settles"], call: () => readEnd((stream) => stream.end()) },
    { detail: "the app destroys the stream with an error", expected: ["settles"], call: () => readEnd((stream) => stream.destroy(OWN)) },
    { detail: "the app destroys the stream with no error", expected: ["settles"], call: () => readEnd((stream) => stream.destroy()) },
  ]),
];

/** The message of the peer about the spans that it refused. */
const NOTE = "rig";

/** The reply of a collector: the field `partial_success` with one refused span and the message `NOTE`. */
const PARTIAL = Buffer.from([0x0a, 2 + 2 + NOTE.length, 0x08, 1, 0x12, NOTE.length, ...Buffer.from(NOTE)]);

/** This function exports one span to a collector with the reply `body`, and gives what the exporter tells the app about the reply. */
async function exportNotes(body: Uint8Array): Promise<readonly string[]> {
  const notes: string[] = [];
  const keep = (...parts: readonly unknown[]): void => void notes.push(parts.map((one) => (one instanceof Error ? one.message : (JSON.stringify(one) ?? ""))).join(" "));
  const none = (): void => undefined;
  const logger: DiagLogger = { error: keep, warn: keep, info: none, debug: none, verbose: none };
  diag.setLogger(logger, { logLevel: DiagLogLevel.WARN, suppressOverrideMessage: true });
  const peer = await startRecorder({ status: 200, headers: { "content-type": "application/x-protobuf" }, body });
  try {
    const exporter = new OTLPTraceExporter({ url: `${peer.origin}/v1/traces` });
    await new Promise((resolve) => exporter.export([oneSpan("rig")], resolve));
    await exporter.shutdown();
    const text = notes.join("\n");
    return [text.includes("deserialize") ? "an unreadable reply" : text.includes(NOTE) ? "the note" : text === "" ? "nothing" : text];
  } finally {
    diag.disable();
    await peer.close();
  }
}

/** The targets of C017: the exporter tells the app that a reply is cut. */
export const cutReplyTargets: readonly ValueTarget[] = [
  sweepTarget("@opentelemetry/exporter-trace-otlp-proto", "cut-reply", [
    { detail: "control: the whole reply", control: true, expected: ["the note"], call: () => exportNotes(PARTIAL) },
    ...Array.from({ length: PARTIAL.length - 1 }, (_, index) => index + 1).map((cut): SweepCase => ({
      dims: { frame: "first", cut: cut === 1 ? "1 byte into the prefix" : cut === 2 ? "after the full prefix with 0 payload bytes" : "inside the payload" },
      detail: `the first ${String(cut)} of ${String(PARTIAL.length)} bytes`,
      expected: ["an unreadable reply"],
      call: () => exportNotes(PARTIAL.subarray(0, cut)),
    })),
  ]),
];
