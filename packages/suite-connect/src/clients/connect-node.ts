import type { Transport } from "@connectrpc/connect";
import type { Compression } from "@connectrpc/connect/protocol";
import {
  compressionBrotli,
  compressionGzip,
  createConnectTransport,
  createGrpcTransport,
  createGrpcWebTransport,
} from "@connectrpc/connect-node";
import type { ClientCompatRequest } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import {
  Codec,
  Compression as WireCompression,
  HTTPVersion,
  Protocol,
} from "../gen/connectrpc/conformance/v1/config_pb.js";
import { requestRegistry } from "../protocol.ts";

function httpVersion(request: ClientCompatRequest): "1.1" | "2" {
  if (request.httpVersion === HTTPVersion.HTTP_VERSION_1) return "1.1";
  if (request.httpVersion === HTTPVersion.HTTP_VERSION_2) return "2";
  throw new Error(`The client has no HTTP version ${String(request.httpVersion)}.`);
}

function compression(request: ClientCompatRequest): Compression | undefined {
  switch (request.compression) {
    case WireCompression.UNSPECIFIED:
    case WireCompression.IDENTITY:
      return undefined;
    case WireCompression.GZIP:
      return compressionGzip;
    case WireCompression.BR:
      return compressionBrotli;
    default:
      throw new Error(`The client has no compression ${String(request.compression)}.`);
  }
}

/**
 * This function makes a transport of `@connectrpc/connect-node` for `request`: its protocol, HTTP version, codec,
 * compression, time limit and TLS certificates. It throws for a configuration that the transport does not have.
 */
export function connectNodeTransport(request: ClientCompatRequest): Transport {
  const tls = request.serverTlsCert.byteLength > 0;
  const send = compression(request);
  const nodeOptions = {
    ca: Buffer.from(request.serverTlsCert),
    ...(request.clientTlsCreds === undefined
      ? {}
      : { cert: Buffer.from(request.clientTlsCreds.cert), key: Buffer.from(request.clientTlsCreds.key) }),
  };
  const version =
    httpVersion(request) === "1.1"
      ? { httpVersion: "1.1" as const, nodeOptions }
      : { httpVersion: "2" as const, nodeOptions };
  const options = {
    ...version,
    baseUrl: `${tls ? "https" : "http"}://${request.host}:${String(request.port)}`,
    useBinaryFormat: request.codec === Codec.PROTO,
    ...(send === undefined ? {} : { sendCompression: send, acceptCompression: [send] }),
    ...(request.timeoutMs === undefined ? {} : { defaultTimeoutMs: request.timeoutMs }),
    // The value -1 also compresses an empty message.
    compressMinBytes: -1,
    jsonOptions: { registry: requestRegistry },
  };
  switch (request.protocol) {
    case Protocol.CONNECT:
      return createConnectTransport({ ...options, useHttpGet: request.useGetHttpMethod });
    case Protocol.GRPC:
      return createGrpcTransport(options);
    case Protocol.GRPC_WEB:
      return createGrpcWebTransport(options);
    default:
      throw new Error(`The client has no protocol ${String(request.protocol)}.`);
  }
}
