import { create } from "@bufbuild/protobuf";
import { createClient } from "@connectrpc/connect";
import type { CallOptions, Client, Transport } from "@connectrpc/connect";
import { createWritableIterable } from "@connectrpc/connect/protocol";
import { ClientResponseResultSchema } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest, ClientResponseResult } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { StreamType } from "./gen/connectrpc/conformance/v1/config_pb.js";
import {
  BidiStreamRequestSchema,
  ClientStreamRequestSchema,
  ConformancePayloadSchema,
  ConformanceService,
  IdempotentUnaryRequestSchema,
  ServerStreamRequestSchema,
  UnaryRequestSchema,
  UnimplementedRequestSchema,
} from "./gen/connectrpc/conformance/v1/service_pb.js";
import type { BidiStreamRequest, ConformancePayload } from "./gen/connectrpc/conformance/v1/service_pb.js";
import { cancelTiming, protoHeaders, recordError, requestHeaders, requestMessages, singleRequestMessage, wait } from "./protocol.ts";

type ConformanceClient = Client<typeof ConformanceService>;

/** A call of the conformance service with its result, its abort controller and its call options. */
interface Call {
  readonly request: ClientCompatRequest;
  readonly result: ClientResponseResult;
  readonly controller: AbortController;
  readonly options: CallOptions;
}

function startCall(request: ClientCompatRequest): Call {
  const result = create(ClientResponseResultSchema);
  const controller = new AbortController();
  const options: CallOptions = {
    headers: requestHeaders(request),
    signal: controller.signal,
    onHeader(headers) {
      result.responseHeaders = protoHeaders(headers);
    },
    onTrailer(trailers) {
      result.responseTrailers = protoHeaders(trailers);
    },
  };
  return { request, result, controller, options };
}

/** This function adds the payload of a response to the result. It cancels when the cancel count is reached. */
function receive(call: Call, payload: ConformancePayload | undefined): void {
  call.result.payloads.push(payload ?? create(ConformancePayloadSchema));
  if (call.result.payloads.length === cancelTiming(call.request).afterNumResponses) call.controller.abort();
}

async function unary(client: ConformanceClient, call: Call, idempotent: boolean): Promise<void> {
  await wait(call.request.requestDelayMs);
  const { afterCloseSendMs } = cancelTiming(call.request);
  if (afterCloseSendMs >= 0) void wait(afterCloseSendMs).then(() => call.controller.abort());
  const response = idempotent
    ? await client.idempotentUnary(singleRequestMessage(call.request, IdempotentUnaryRequestSchema), call.options)
    : await client.unary(singleRequestMessage(call.request, UnaryRequestSchema), call.options);
  receive(call, response.payload);
}

/**
 * This function starts to read `responses` at once and gives its iterator. The promise client of `@connectrpc/connect`
 * starts a stream call before the first `next()`. It reads the result of the call only in the first `next()`. Thus a
 * call that fails before the first read gives an unhandled rejection, and Node.js stops the process. It is the finding F0254.
 */
function readNow<T>(responses: AsyncIterable<T>): AsyncIterator<T> {
  const iterator = responses[Symbol.asyncIterator]();
  const first = iterator.next();
  // The caller awaits `first` later. This handler only stops the report of an unhandled rejection before that await.
  first.catch(() => undefined);
  let read = false;
  return {
    next: () => {
      if (read) return iterator.next();
      read = true;
      return first;
    },
  };
}

async function serverStream(client: ConformanceClient, call: Call): Promise<void> {
  await wait(call.request.requestDelayMs);
  const responses = readNow(client.serverStream(singleRequestMessage(call.request, ServerStreamRequestSchema), call.options));
  const { afterCloseSendMs } = cancelTiming(call.request);
  if (afterCloseSendMs >= 0) {
    await wait(afterCloseSendMs);
    call.controller.abort();
  }
  for (;;) {
    const next = await responses.next();
    if (next.done === true) break;
    receive(call, next.value.payload);
  }
}

async function clientStream(client: ConformanceClient, call: Call): Promise<void> {
  const timing = cancelTiming(call.request);
  const messages = requestMessages(call.request, ClientStreamRequestSchema);
  const { request, controller } = call;
  const response = await client.clientStream(
    (async function* () {
      for (const message of messages) {
        await wait(request.requestDelayMs);
        yield message;
      }
      if (timing.beforeCloseSend) controller.abort();
      else if (timing.afterCloseSendMs >= 0) setTimeout(() => controller.abort(), timing.afterCloseSendMs);
    })(),
    call.options,
  );
  receive(call, response.payload);
}

async function bidiStream(client: ConformanceClient, call: Call): Promise<void> {
  const timing = cancelTiming(call.request);
  const requests = createWritableIterable<BidiStreamRequest>();
  const responses = readNow(client.bidiStream(requests, call.options));
  const fullDuplex = call.request.streamType === StreamType.FULL_DUPLEX_BIDI_STREAM;
  for (const message of requestMessages(call.request, BidiStreamRequestSchema)) {
    await wait(call.request.requestDelayMs);
    await requests.write(message);
    if (!fullDuplex) continue;
    if (timing.afterNumResponses === 0) call.controller.abort();
    const next = await responses.next();
    if (next.done !== true) receive(call, next.value.payload);
  }
  if (timing.beforeCloseSend) call.controller.abort();
  requests.close();
  if (timing.afterCloseSendMs >= 0) setTimeout(() => call.controller.abort(), timing.afterCloseSendMs);
  if (timing.afterNumResponses === 0) call.controller.abort();
  for (;;) {
    const next = await responses.next();
    if (next.done === true) break;
    receive(call, next.value.payload);
  }
}

async function unimplemented(client: ConformanceClient, call: Call): Promise<void> {
  await client.unimplemented(singleRequestMessage(call.request, UnimplementedRequestSchema), call.options);
}

/**
 * This function makes the call that `request` tells with a client of `@connectrpc/connect` on `transport`. Each
 * transport of the Connect API (`connect-node`, `connect-web` and others) uses it. The result holds the error of a call
 * that fails. The function throws only for a request that the client cannot make.
 */
export async function invokeConnectClient(
  transport: Transport,
  request: ClientCompatRequest,
): Promise<ClientResponseResult> {
  const client = createClient(ConformanceService, transport);
  const call = startCall(request);
  const methods: Record<string, (() => Promise<void>) | undefined> = {
    [ConformanceService.method.unary.name]: () => unary(client, call, false),
    [ConformanceService.method.idempotentUnary.name]: () => unary(client, call, true),
    [ConformanceService.method.serverStream.name]: () => serverStream(client, call),
    [ConformanceService.method.clientStream.name]: () => clientStream(client, call),
    [ConformanceService.method.bidiStream.name]: () => bidiStream(client, call),
    [ConformanceService.method.unimplemented.name]: () => unimplemented(client, call),
  };
  const method = methods[request.method ?? ""];
  if (method === undefined) throw new Error(`The client has no method ${String(request.method)}.`);
  try {
    await method();
  } catch (thrown) {
    recordError(call.result, thrown);
  }
  return call.result;
}
