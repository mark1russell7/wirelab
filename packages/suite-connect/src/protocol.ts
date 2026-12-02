import { create, createRegistry } from "@bufbuild/protobuf";
import type { Registry } from "@bufbuild/protobuf";
import type { DescMessage, MessageShape } from "@bufbuild/protobuf";
import { AnySchema, anyPack, anyUnpack } from "@bufbuild/protobuf/wkt";
import type { Any } from "@bufbuild/protobuf/wkt";
import { ConnectError } from "@connectrpc/connect";
import type {
  ClientCompatRequest,
  ClientResponseResult,
} from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { Code } from "./gen/connectrpc/conformance/v1/config_pb.js";
import {
  BidiStreamRequestSchema,
  ClientStreamRequestSchema,
  ErrorSchema,
  HeaderSchema,
  IdempotentUnaryRequestSchema,
  ServerStreamRequestSchema,
  UnaryRequestSchema,
} from "./gen/connectrpc/conformance/v1/service_pb.js";
import type { Error as ConformanceError, Header } from "./gen/connectrpc/conformance/v1/service_pb.js";

/**
 * This function reads a stream of size-delimited messages. Each message has a length of 4 bytes, big-endian, before it.
 * The runner sends each `ClientCompatRequest` in this form. The function throws when the stream ends in a message.
 */
export async function* readSizeDelimited(stream: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(0);
  for await (const chunk of stream) {
    const next = new Uint8Array(buffer.byteLength + chunk.byteLength);
    next.set(buffer);
    next.set(chunk, buffer.byteLength);
    buffer = next;
    for (;;) {
      if (buffer.byteLength < 4) break;
      const size = new DataView(buffer.buffer, buffer.byteOffset, 4).getUint32(0);
      if (buffer.byteLength < size + 4) break;
      yield buffer.slice(4, size + 4);
      buffer = buffer.slice(size + 4);
    }
  }
  if (buffer.byteLength > 0) throw new Error(`The stream ended in a message: ${String(buffer.byteLength)} bytes remain.`);
}

/** This function puts the length of `message` in 4 bytes, big-endian, before the message. */
export function writeSizeDelimited(message: Uint8Array): Uint8Array {
  const framed = new Uint8Array(message.byteLength + 4);
  new DataView(framed.buffer).setUint32(0, message.byteLength);
  framed.set(message, 4);
  return framed;
}

/**
 * The cancel instruction of a request. `afterCloseSendMs` and `afterNumResponses` are -1 when the request does not use
 * them.
 */
export interface CancelTiming {
  /** This value is true when the client cancels before it closes its side of the stream. */
  readonly beforeCloseSend: boolean;
  /** The time in milliseconds after the close of the send side, before the client cancels. */
  readonly afterCloseSendMs: number;
  /** The number of responses that the client reads before it cancels. */
  readonly afterNumResponses: number;
}

/** This function gives the cancel instruction of `request`. */
export function cancelTiming(request: ClientCompatRequest): CancelTiming {
  const timing = request.cancel?.cancelTiming;
  return {
    beforeCloseSend: timing?.case === "beforeCloseSend",
    afterCloseSendMs: timing?.case === "afterCloseSendMs" ? timing.value : -1,
    afterNumResponses: timing?.case === "afterNumResponses" ? timing.value : -1,
  };
}

/** This function gives the request headers of `request` as a `Headers` object. A header can have many values. */
export function requestHeaders(request: ClientCompatRequest): Headers {
  const headers = new Headers();
  for (const header of request.requestHeaders) {
    for (const value of header.value) headers.append(header.name, value);
  }
  return headers;
}

/**
 * This function gives the headers of `headers` as conformance headers. The `Headers` object joins the values of one
 * name with a comma, so each name has one value.
 */
export function protoHeaders(headers: Headers): Header[] {
  const result: Header[] = [];
  headers.forEach((value, name) => {
    result.push(create(HeaderSchema, { name, value: [value] }));
  });
  return result;
}

/** This function unpacks each request message of `request` into the message type `schema`. */
export function requestMessages<T extends DescMessage>(request: ClientCompatRequest, schema: T): MessageShape<T>[] {
  return request.requestMessages.map((any) => {
    const message = anyUnpack(any, schema);
    if (message === undefined) throw new Error(`The request message ${any.typeUrl} is not a ${schema.typeName}.`);
    return message;
  });
}

/** This function unpacks the one request message of `request`. It throws when the request has not exactly one. */
export function singleRequestMessage<T extends DescMessage>(request: ClientCompatRequest, schema: T): MessageShape<T> {
  const messages = requestMessages(request, schema);
  const [message] = messages;
  if (message === undefined || messages.length > 1) {
    throw new Error(`The request has ${String(messages.length)} request messages, not exactly 1.`);
  }
  return message;
}

/** The registry of the request messages, for the JSON codec of a client. */
export const requestRegistry: Registry = createRegistry(
  UnaryRequestSchema,
  IdempotentUnaryRequestSchema,
  ServerStreamRequestSchema,
  ClientStreamRequestSchema,
  BidiStreamRequestSchema,
);

/**
 * This function gives a `ConnectError` as a conformance error. The code numbers of Connect and of the conformance
 * protocol are the same. A detail that the client did not decode keeps its type and its bytes.
 */
export function protoError(error: ConnectError): ConformanceError {
  const details: Any[] = error.details.map((detail) =>
    "desc" in detail
      ? anyPack(detail.desc, create(detail.desc, detail.value))
      : create(AnySchema, { typeUrl: `type.googleapis.com/${detail.type}`, value: detail.value }),
  );
  return create(ErrorSchema, { code: error.code as number as Code, message: error.rawMessage, details });
}

/**
 * This function writes the error `thrown` of a call into `result`. The client cannot tell headers from trailers in the
 * metadata of an error. Thus the metadata goes into the trailers, and into the headers when the client read no headers.
 */
export function recordError(result: ClientResponseResult, thrown: unknown): void {
  const error = ConnectError.from(thrown);
  result.error = protoError(error);
  if (result.responseHeaders.length === 0) result.responseHeaders = protoHeaders(error.metadata);
  result.responseTrailers = protoHeaders(error.metadata);
}

/** This function resolves after `ms` milliseconds. It resolves at once when `ms` is 0 or less. */
export async function wait(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}
