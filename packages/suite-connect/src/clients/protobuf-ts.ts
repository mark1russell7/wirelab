import { create, fromBinary, isMessage, toBinary } from "@bufbuild/protobuf";
import type { DescMessage, DescMethod, Message, MessageShape } from "@bufbuild/protobuf";
import { GrpcTransport } from "@protobuf-ts/grpc-transport";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import type { IMessageType } from "@protobuf-ts/runtime";
import { RpcError } from "@protobuf-ts/runtime-rpc";
import type { MethodInfo, RpcMetadata, RpcOptions, RpcTransport, ServiceInfo } from "@protobuf-ts/runtime-rpc";
import { ClientResponseResultSchema } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest, ClientResponseResult } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code, Codec, Compression, HTTPVersion, Protocol, StreamType } from "../gen/connectrpc/conformance/v1/config_pb.js";
import { ConformancePayloadSchema, ConformanceService, ErrorSchema, HeaderSchema } from "../gen/connectrpc/conformance/v1/service_pb.js";
import type { ConformancePayload, Header } from "../gen/connectrpc/conformance/v1/service_pb.js";
import { cancelTiming, requestMessages, singleRequestMessage, wait } from "../protocol.ts";
import { grpcJsChannel, statusDetails } from "./grpc-js.ts";

/**
 * This function gives a message type of `protobuf-ts` for a message of `@bufbuild/protobuf`. The transports of
 * `protobuf-ts` use only `create`, `is`, `toBinary` and `fromBinary`. The other members throw. Thus the suite tests the
 * transports, with the codec of the generated messages of the control.
 */
export function messageType<T extends DescMessage>(schema: T): IMessageType<MessageShape<T>> {
  const absent = (member: string) => (): never => {
    throw new Error(`The message type of ${schema.typeName} has no member ${member}.`);
  };
  const type = {
    typeName: schema.typeName,
    create: () => create(schema),
    is: (value: unknown): value is MessageShape<T> => isMessage(value, schema),
    toBinary: (message: MessageShape<T>) => toBinary(schema, message),
    fromBinary: (bytes: Uint8Array) => fromBinary(schema, bytes),
    fromJson: absent("fromJson"),
    toJson: absent("toJson"),
    clone: absent("clone"),
    equals: absent("equals"),
  };
  return type as unknown as IMessageType<MessageShape<T>>;
}

/** The idempotency levels of `google.protobuf.MethodOptions` as `protobuf-ts` names them. */
const IDEMPOTENCY: Readonly<Partial<Record<number, MethodInfo["idempotency"]>>> = { 1: "NO_SIDE_EFFECTS", 2: "IDEMPOTENT" };

function methodInfo(service: ServiceInfo, method: DescMethod): MethodInfo<Message, Message> {
  return {
    service,
    name: method.name,
    localName: method.localName,
    idempotency: IDEMPOTENCY[method.idempotency],
    serverStreaming: method.methodKind === "server_streaming" || method.methodKind === "bidi_streaming",
    clientStreaming: method.methodKind === "client_streaming" || method.methodKind === "bidi_streaming",
    I: messageType(method.input),
    O: messageType(method.output),
    options: {},
  };
}

/** The conformance service as a service of `protobuf-ts`, with a method for each method of the protocol. */
export const conformanceServiceInfo: ServiceInfo = (() => {
  const service: { typeName: string; methods: MethodInfo[]; options: ServiceInfo["options"] } = {
    typeName: ConformanceService.typeName,
    methods: [],
    options: {},
  };
  service.methods = ConformanceService.methods.map((method) => methodInfo(service, method));
  return service;
})();

function method(name: string): MethodInfo<Message, Message> {
  const info = conformanceServiceInfo.methods.find((candidate) => candidate.name === name);
  if (info === undefined) throw new Error(`The client has no method ${name}.`);
  return info;
}

/** This function gives the request headers of `request` as metadata of `protobuf-ts`. */
export function rpcMetadata(request: ClientCompatRequest): RpcMetadata {
  const metadata: Record<string, string[]> = {};
  for (const header of request.requestHeaders) (metadata[header.name] ??= []).push(...header.value);
  return metadata;
}

/**
 * This function gives metadata of `protobuf-ts` as conformance headers. The value of a binary header becomes base64
 * text with no padding, as for the client `grpc-js`.
 */
export function rpcMetadataHeaders(metadata: RpcMetadata): Header[] {
  return Object.entries(metadata).map(([name, value]) =>
    create(HeaderSchema, {
      name,
      value: (typeof value === "string" ? [value] : value).map((text) =>
        name.endsWith("-bin") ? Buffer.from(text, "base64").toString("base64").replace(/=+$/, "") : text,
      ),
    }),
  );
}

/** The codes of `protobuf-ts` that do not have the name of a conformance code. */
const CODE_ALIASES: Readonly<Record<string, Code>> = { CANCELLED: Code.CANCELED };

/** This function gives the conformance code of a code name of `protobuf-ts`, for example `UNAVAILABLE`. */
export function rpcCode(name: string): Code {
  const code = CODE_ALIASES[name] ?? (Code as unknown as Record<string, Code | undefined>)[name];
  return code ?? Code.UNKNOWN;
}

/**
 * This function writes the error `thrown` of a call into `result`. The details come from the trailer
 * `grpc-status-details-bin` of the error. A value that is not an error of `protobuf-ts` goes up to the caller.
 */
export function recordRpcError(result: ClientResponseResult, thrown: unknown): void {
  if (!(thrown instanceof RpcError)) throw thrown;
  const details = thrown.meta["grpc-status-details-bin"];
  const text = typeof details === "string" ? details : details?.[0];
  result.error = create(ErrorSchema, {
    code: rpcCode(thrown.code),
    message: thrown.message,
    details: text === undefined ? [] : statusDetails(Buffer.from(text, "base64")),
  });
  // The trailers of a failed call come with its error.
  if (result.responseTrailers.length === 0) result.responseTrailers = rpcMetadataHeaders(thrown.meta);
}

/** A call of the conformance service with its result and the abort signal of its cancel. */
interface Call {
  readonly request: ClientCompatRequest;
  readonly result: ClientResponseResult;
  readonly abort: AbortController;
  readonly options: RpcOptions;
}

/** The parts of a call of `protobuf-ts` that each stream type has. */
interface RpcCall {
  readonly headers: Promise<RpcMetadata>;
  readonly trailers: Promise<RpcMetadata>;
}

type Response = { payload?: ConformancePayload | undefined };

function receive(call: Call, payload: ConformancePayload | undefined): void {
  call.result.payloads.push(payload ?? create(ConformancePayloadSchema));
  if (call.result.payloads.length === cancelTiming(call.request).afterNumResponses) call.abort.abort();
}

/** This function records the headers and the trailers of a call. A part that does not come stays empty. */
async function recordMetadata(call: Call, rpc: RpcCall): Promise<void> {
  const [headers, trailers] = await Promise.all([rpc.headers.catch(() => undefined), rpc.trailers.catch(() => undefined)]);
  if (headers !== undefined) call.result.responseHeaders = rpcMetadataHeaders(headers);
  if (trailers !== undefined) call.result.responseTrailers = rpcMetadataHeaders(trailers);
}

async function unary(transport: RpcTransport, call: Call, desc: DescMethod): Promise<void> {
  await wait(call.request.requestDelayMs);
  const { afterCloseSendMs } = cancelTiming(call.request);
  if (afterCloseSendMs >= 0) void wait(afterCloseSendMs).then(() => call.abort.abort());
  const rpc = transport.unary(method(desc.name), singleRequestMessage(call.request, desc.input), call.options);
  const metadata = recordMetadata(call, rpc);
  try {
    const response = (await rpc.response) as Response;
    if (desc !== ConformanceService.method.unimplemented) receive(call, response.payload);
  } finally {
    await metadata;
  }
}

async function serverStream(transport: RpcTransport, call: Call): Promise<void> {
  await wait(call.request.requestDelayMs);
  const info = method(ConformanceService.method.serverStream.name);
  const input = singleRequestMessage(call.request, ConformanceService.method.serverStream.input);
  const rpc = transport.serverStreaming(info, input, call.options);
  const metadata = recordMetadata(call, rpc);
  try {
    const { afterCloseSendMs } = cancelTiming(call.request);
    if (afterCloseSendMs >= 0) {
      await wait(afterCloseSendMs);
      call.abort.abort();
    }
    for await (const response of rpc.responses) receive(call, (response as Response).payload);
  } finally {
    await metadata;
  }
}

async function clientStream(transport: RpcTransport, call: Call): Promise<void> {
  const timing = cancelTiming(call.request);
  const info = method(ConformanceService.method.clientStream.name);
  const rpc = transport.clientStreaming(info, call.options);
  const metadata = recordMetadata(call, rpc);
  // A failed call rejects the response before the client sends each message. The rejection waits for the await below.
  rpc.response.catch(() => undefined);
  try {
    for (const message of requestMessages(call.request, ConformanceService.method.clientStream.input)) {
      await wait(call.request.requestDelayMs);
      await rpc.requests.send(message);
    }
    if (timing.beforeCloseSend) call.abort.abort();
    await rpc.requests.complete();
    if (timing.afterCloseSendMs >= 0) setTimeout(() => call.abort.abort(), timing.afterCloseSendMs);
    receive(call, ((await rpc.response) as Response).payload);
  } finally {
    await metadata;
  }
}

async function bidiStream(transport: RpcTransport, call: Call): Promise<void> {
  const timing = cancelTiming(call.request);
  const info = method(ConformanceService.method.bidiStream.name);
  const rpc = transport.duplex(info, call.options);
  const metadata = recordMetadata(call, rpc);
  try {
    const responses = rpc.responses[Symbol.asyncIterator]() as AsyncIterator<Response>;
    const fullDuplex = call.request.streamType === StreamType.FULL_DUPLEX_BIDI_STREAM;
    for (const message of requestMessages(call.request, ConformanceService.method.bidiStream.input)) {
      await wait(call.request.requestDelayMs);
      await rpc.requests.send(message);
      if (!fullDuplex) continue;
      if (timing.afterNumResponses === 0) call.abort.abort();
      const next = await responses.next();
      if (next.done !== true) receive(call, next.value.payload);
    }
    if (timing.beforeCloseSend) call.abort.abort();
    await rpc.requests.complete();
    if (timing.afterCloseSendMs >= 0) setTimeout(() => call.abort.abort(), timing.afterCloseSendMs);
    if (timing.afterNumResponses === 0) call.abort.abort();
    for (;;) {
      const next = await responses.next();
      if (next.done === true) break;
      receive(call, next.value.payload);
    }
  } finally {
    await metadata;
  }
}

/**
 * This function makes the call that `request` tells through a transport of `protobuf-ts`. The result holds the error
 * of a call that fails. The function throws only for a request that the client cannot make.
 */
export async function invokeProtobufTsClient(
  transport: RpcTransport,
  request: ClientCompatRequest,
): Promise<ClientResponseResult> {
  const abort = new AbortController();
  const call: Call = {
    request,
    result: create(ClientResponseResultSchema),
    abort,
    // A generated client merges the options of its call with the options of the transport, as here.
    options: transport.mergeOptions({
      meta: rpcMetadata(request),
      abort: abort.signal,
      ...(request.timeoutMs === undefined ? {} : { timeout: request.timeoutMs }),
    }),
  };
  const methods: Record<string, (() => Promise<void>) | undefined> = {
    [ConformanceService.method.unary.name]: () => unary(transport, call, ConformanceService.method.unary),
    [ConformanceService.method.idempotentUnary.name]: () =>
      unary(transport, call, ConformanceService.method.idempotentUnary),
    [ConformanceService.method.unimplemented.name]: () =>
      unary(transport, call, ConformanceService.method.unimplemented),
    [ConformanceService.method.serverStream.name]: () => serverStream(transport, call),
    [ConformanceService.method.clientStream.name]: () => clientStream(transport, call),
    [ConformanceService.method.bidiStream.name]: () => bidiStream(transport, call),
  };
  const run = methods[request.method ?? ""];
  if (run === undefined) throw new Error(`The client has no method ${String(request.method)}.`);
  try {
    await run();
  } catch (thrown) {
    // A fault of the client code leaves the call open. An abort ends it.
    if (!(thrown instanceof RpcError)) abort.abort();
    recordRpcError(call.result, thrown);
  }
  // A trailers-only response has no headers. Then its trailers go into the headers too, as for the client grpc-js.
  if (call.result.responseHeaders.length === 0) call.result.responseHeaders = call.result.responseTrailers;
  return call.result;
}

/**
 * This function gives the gRPC-Web transport of `protobuf-ts` for `request`. It uses the `fetch` of Node.js, thus
 * HTTP/1.1 with no TLS, and the binary format.
 */
export function grpcWebTransport(request: ClientCompatRequest): GrpcWebFetchTransport {
  if (request.protocol !== Protocol.GRPC_WEB) throw new Error(`The client has no protocol ${String(request.protocol)}.`);
  if (request.httpVersion !== HTTPVersion.HTTP_VERSION_1) {
    throw new Error(`The client has no HTTP version ${String(request.httpVersion)}.`);
  }
  if (request.codec !== Codec.PROTO) throw new Error(`The client has no codec ${String(request.codec)}.`);
  if (request.compression !== Compression.IDENTITY && request.compression !== Compression.UNSPECIFIED) {
    throw new Error(`The client has no compression ${String(request.compression)}.`);
  }
  if (request.serverTlsCert.byteLength > 0) throw new Error("The client has no TLS.");
  return new GrpcWebFetchTransport({ baseUrl: `http://${request.host}:${String(request.port)}`, format: "binary" });
}

/** This function gives the gRPC transport of `protobuf-ts` for `request`, on the channel of the client `grpc-js`. */
export function grpcTransport(request: ClientCompatRequest): GrpcTransport {
  const channel = grpcJsChannel(request);
  return new GrpcTransport({
    host: channel.target,
    channelCredentials: channel.credentials,
    clientOptions: channel.options,
  });
}

/** This function makes the call that `request` tells with the gRPC-Web transport of `protobuf-ts`. */
export function invokeProtobufTsGrpcWebClient(request: ClientCompatRequest): Promise<ClientResponseResult> {
  return invokeProtobufTsClient(grpcWebTransport(request), request);
}

/** This function makes the call that `request` tells with the gRPC transport of `protobuf-ts`. */
export async function invokeProtobufTsGrpcClient(request: ClientCompatRequest): Promise<ClientResponseResult> {
  const transport = grpcTransport(request);
  try {
    return await invokeProtobufTsClient(transport, request);
  } finally {
    transport.close();
  }
}
