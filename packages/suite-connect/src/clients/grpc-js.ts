import type { EventEmitter } from "node:events";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import type { DescMessage, DescMethod, Message, MessageShape } from "@bufbuild/protobuf";
import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";
import { AnySchema } from "@bufbuild/protobuf/wkt";
import type { Any } from "@bufbuild/protobuf/wkt";
import grpc from "@grpc/grpc-js";
import type { ChannelOptions, ClientDuplexStream, Metadata, ServiceError, StatusObject } from "@grpc/grpc-js";
import { ClientResponseResultSchema } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest, ClientResponseResult } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import {
  Codec,
  Compression,
  HTTPVersion,
  Protocol,
  StreamType,
} from "../gen/connectrpc/conformance/v1/config_pb.js";
import type { Code } from "../gen/connectrpc/conformance/v1/config_pb.js";
import { ConformancePayloadSchema, ConformanceService, ErrorSchema, HeaderSchema } from "../gen/connectrpc/conformance/v1/service_pb.js";
import type { ConformancePayload, Header } from "../gen/connectrpc/conformance/v1/service_pb.js";
import { cancelTiming, requestMessages, singleRequestMessage, wait } from "../protocol.ts";

/** The values of the channel option `grpc.default_compression_algorithm` of `@grpc/grpc-js`. */
const COMPRESSION_ALGORITHM: Partial<Record<Compression, number>> = {
  [Compression.UNSPECIFIED]: 0,
  [Compression.IDENTITY]: 0,
  [Compression.DEFLATE]: 1,
  [Compression.GZIP]: 2,
};

/** The channel of `@grpc/grpc-js` for one request: its target, its credentials and its options. */
export interface GrpcJsChannel {
  readonly target: string;
  readonly credentials: grpc.ChannelCredentials;
  readonly options: ChannelOptions;
}

/**
 * This function gives the channel of `@grpc/grpc-js` for `request`. The client has only the gRPC protocol, over HTTP/2,
 * with the binary codec. The function throws for a configuration that the client does not have.
 */
export function grpcJsChannel(request: ClientCompatRequest): GrpcJsChannel {
  if (request.protocol !== Protocol.GRPC) throw new Error(`The client has no protocol ${String(request.protocol)}.`);
  if (request.httpVersion !== HTTPVersion.HTTP_VERSION_2) {
    throw new Error(`The client has no HTTP version ${String(request.httpVersion)}.`);
  }
  if (request.codec !== Codec.PROTO) throw new Error(`The client has no codec ${String(request.codec)}.`);
  const algorithm = COMPRESSION_ALGORITHM[request.compression];
  if (algorithm === undefined) throw new Error(`The client has no compression ${String(request.compression)}.`);
  const tls = request.serverTlsCert.byteLength > 0;
  const credentials = tls
    ? grpc.credentials.createSsl(
        Buffer.from(request.serverTlsCert),
        request.clientTlsCreds === undefined ? null : Buffer.from(request.clientTlsCreds.key),
        request.clientTlsCreds === undefined ? null : Buffer.from(request.clientTlsCreds.cert),
      )
    : grpc.credentials.createInsecure();
  const options: ChannelOptions = {
    "grpc.default_compression_algorithm": algorithm,
    ...(request.messageReceiveLimit > 0 ? { "grpc.max_receive_message_length": request.messageReceiveLimit } : {}),
  };
  return { target: `${request.host}:${String(request.port)}`, credentials, options };
}

/** This function gives the request headers of `request` as metadata. The value of a binary header is base64 text. */
export function grpcMetadata(request: ClientCompatRequest): Metadata {
  const metadata = new grpc.Metadata();
  for (const header of request.requestHeaders) {
    for (const value of header.value) {
      metadata.add(header.name, header.name.endsWith("-bin") ? Buffer.from(value, "base64") : value);
    }
  }
  return metadata;
}

/**
 * This function gives metadata as conformance headers. A binary value becomes base64 text with no padding, as the gRPC
 * protocol tells a sender to write it.
 */
export function metadataHeaders(metadata: Metadata): Header[] {
  return Object.entries(metadata.toJSON()).map(([name, values]) =>
    create(HeaderSchema, {
      name,
      value: values.map((value) => (typeof value === "string" ? value : value.toString("base64").replace(/=+$/, ""))),
    }),
  );
}

/**
 * This function gives the details of the trailer `grpc-status-details-bin`: the field 3 of a `google.rpc.Status`.
 * The client `@grpc/grpc-js` keeps this trailer as bytes and does not decode it.
 */
export function statusDetails(bytes: Uint8Array): Any[] {
  const details: Any[] = [];
  const reader = new BinaryReader(bytes);
  while (reader.pos < reader.len) {
    const [field, wireType] = reader.tag();
    if (field === 3 && wireType === WireType.LengthDelimited) details.push(fromBinary(AnySchema, reader.bytes()));
    else reader.skip(wireType);
  }
  return details;
}

function isServiceError(thrown: unknown): thrown is ServiceError {
  return thrown instanceof Error && typeof (thrown as Partial<ServiceError>).code === "number" && "metadata" in thrown;
}

/** A call of the conformance service with its result, its request metadata and the call of `@grpc/grpc-js`. */
interface Call {
  readonly request: ClientCompatRequest;
  readonly result: ClientResponseResult;
  readonly metadata: Metadata;
  live: grpc.Call | undefined;
  status: Promise<StatusObject> | undefined;
  /** The first `error` event of a stream. A stream with no listener for it stops the process. */
  error: unknown;
}

function cancel(call: Call): void {
  call.live?.cancel();
}

/** This function keeps the call of `@grpc/grpc-js` and records its headers. The status gives the trailers. */
function watch<T extends grpc.Call>(call: Call, live: T): T {
  call.live = live;
  live.on("metadata", (metadata: Metadata) => {
    call.result.responseHeaders = metadataHeaders(metadata);
  });
  call.status = new Promise((resolve) => live.on("status", resolve));
  // The type of a unary call has no `error` event, but each call of `@grpc/grpc-js` is an event emitter.
  (live as EventEmitter).on("error", (error: unknown) => {
    call.error ??= error;
  });
  return live;
}

function callOptions(request: ClientCompatRequest): grpc.CallOptions {
  return request.timeoutMs === undefined ? {} : { deadline: Date.now() + request.timeoutMs };
}

function path(method: DescMethod): string {
  return `/${ConformanceService.typeName}/${method.name}`;
}

function serialize<T extends DescMessage>(schema: T): (message: MessageShape<T>) => Buffer {
  return (message) => Buffer.from(toBinary(schema, message));
}

function deserialize<T extends DescMessage>(schema: T): (bytes: Buffer) => MessageShape<T> {
  return (bytes) => fromBinary(schema, bytes);
}

/** This function adds the payload of a response to the result. It cancels when the cancel count is reached. */
function receive(call: Call, payload: ConformancePayload | undefined): void {
  call.result.payloads.push(payload ?? create(ConformancePayloadSchema));
  if (call.result.payloads.length === cancelTiming(call.request).afterNumResponses) cancel(call);
}

type Response = { payload?: ConformancePayload | undefined };

async function unary(client: grpc.Client, call: Call, method: DescMethod): Promise<void> {
  await wait(call.request.requestDelayMs);
  const { afterCloseSendMs } = cancelTiming(call.request);
  if (afterCloseSendMs >= 0) void wait(afterCloseSendMs).then(() => cancel(call));
  const message = singleRequestMessage(call.request, method.input);
  const response = await new Promise<Response>((resolve, reject) => {
    watch(
      call,
      client.makeUnaryRequest(path(method), serialize(method.input), deserialize(method.output), message, call.metadata, callOptions(call.request), (error, value) => {
        if (error !== null) reject(error);
        else resolve(value as Response);
      }),
    );
  });
  if (method !== ConformanceService.method.unimplemented) receive(call, response.payload);
}

async function serverStream(client: grpc.Client, call: Call, method: DescMethod): Promise<void> {
  await wait(call.request.requestDelayMs);
  const message = singleRequestMessage(call.request, method.input);
  const stream = watch(
    call,
    client.makeServerStreamRequest(path(method), serialize(method.input), deserialize(method.output), message, call.metadata, callOptions(call.request)),
  );
  const { afterCloseSendMs } = cancelTiming(call.request);
  if (afterCloseSendMs >= 0) {
    await wait(afterCloseSendMs);
    cancel(call);
  }
  for await (const response of stream) receive(call, (response as Response).payload);
  if (call.error !== undefined) throw call.error;
}

async function clientStream(client: grpc.Client, call: Call, method: DescMethod): Promise<void> {
  const timing = cancelTiming(call.request);
  const messages = requestMessages(call.request, method.input);
  let stream: grpc.ClientWritableStream<Message> | undefined;
  const response = new Promise<Response>((resolve, reject) => {
    stream = watch(
      call,
      client.makeClientStreamRequest(path(method), serialize(method.input), deserialize(method.output), call.metadata, callOptions(call.request), (error, value) => {
        if (error !== null) reject(error);
        else resolve(value as Response);
      }),
    );
  });
  // A failed call rejects the response before the client sends each message. The rejection waits for the await below.
  response.catch(() => undefined);
  for (const message of messages) {
    await wait(call.request.requestDelayMs);
    stream?.write(message);
  }
  if (timing.beforeCloseSend) cancel(call);
  stream?.end();
  if (timing.afterCloseSendMs >= 0) setTimeout(() => cancel(call), timing.afterCloseSendMs);
  receive(call, (await response).payload);
}

async function bidiStream(client: grpc.Client, call: Call, method: DescMethod): Promise<void> {
  const timing = cancelTiming(call.request);
  const stream: ClientDuplexStream<Message, Message> = watch(
    call,
    client.makeBidiStreamRequest(path(method), serialize(method.input), deserialize(method.output), call.metadata, callOptions(call.request)),
  );
  const responses = stream[Symbol.asyncIterator]() as AsyncIterator<Response>;
  const fullDuplex = call.request.streamType === StreamType.FULL_DUPLEX_BIDI_STREAM;
  for (const message of requestMessages(call.request, method.input)) {
    await wait(call.request.requestDelayMs);
    stream.write(message);
    if (!fullDuplex) continue;
    if (timing.afterNumResponses === 0) cancel(call);
    const next = await responses.next();
    if (next.done !== true) receive(call, next.value.payload);
  }
  if (timing.beforeCloseSend) cancel(call);
  stream.end();
  if (timing.afterCloseSendMs >= 0) setTimeout(() => cancel(call), timing.afterCloseSendMs);
  if (timing.afterNumResponses === 0) cancel(call);
  for (;;) {
    const next = await responses.next();
    if (next.done === true) break;
    receive(call, next.value.payload);
  }
  if (call.error !== undefined) throw call.error;
}

/**
 * This function writes the error `thrown` of a call into `result`. The status message and the details come from the
 * status of the call. A value that is not an error of `@grpc/grpc-js` goes up to the caller.
 */
export function recordGrpcError(result: ClientResponseResult, thrown: unknown): void {
  if (!isServiceError(thrown)) throw thrown;
  const [details] = thrown.metadata.get("grpc-status-details-bin");
  result.error = create(ErrorSchema, {
    code: thrown.code as number as Code,
    message: thrown.details,
    details: details instanceof Buffer ? statusDetails(details) : [],
  });
}

/**
 * This function makes the call that `request` tells with a client of `@grpc/grpc-js`. The client has no generated
 * code: it calls each method by its path, with the codec of the generated messages of `@bufbuild/protobuf`. The result
 * holds the error of a call that fails. The function throws only for a request that the client cannot make.
 */
export async function invokeGrpcJsClient(request: ClientCompatRequest): Promise<ClientResponseResult> {
  const channel = grpcJsChannel(request);
  const methods: Record<string, ((client: grpc.Client, call: Call) => Promise<void>) | undefined> = {
    [ConformanceService.method.unary.name]: (client, call) => unary(client, call, ConformanceService.method.unary),
    [ConformanceService.method.idempotentUnary.name]: (client, call) =>
      unary(client, call, ConformanceService.method.idempotentUnary),
    [ConformanceService.method.unimplemented.name]: (client, call) =>
      unary(client, call, ConformanceService.method.unimplemented),
    [ConformanceService.method.serverStream.name]: (client, call) =>
      serverStream(client, call, ConformanceService.method.serverStream),
    [ConformanceService.method.clientStream.name]: (client, call) =>
      clientStream(client, call, ConformanceService.method.clientStream),
    [ConformanceService.method.bidiStream.name]: (client, call) =>
      bidiStream(client, call, ConformanceService.method.bidiStream),
  };
  const method = methods[request.method ?? ""];
  if (method === undefined) throw new Error(`The client has no method ${String(request.method)}.`);
  const call: Call = {
    request,
    result: create(ClientResponseResultSchema),
    metadata: grpcMetadata(request),
    live: undefined,
    status: undefined,
    error: undefined,
  };
  const client = new grpc.Client(channel.target, channel.credentials, channel.options);
  try {
    await method(client, call);
  } catch (thrown) {
    // A fault of the client code leaves the call open. A cancel ends it, so the status below comes.
    if (!isServiceError(thrown)) cancel(call);
    recordGrpcError(call.result, thrown);
  } finally {
    const status = await call.status;
    if (status !== undefined) {
      call.result.responseTrailers = metadataHeaders(status.metadata);
      // A trailers-only response has no headers. Then its metadata goes into the headers too, as for the control.
      if (call.result.responseHeaders.length === 0) call.result.responseHeaders = call.result.responseTrailers;
    }
    client.close();
  }
  return call.result;
}
