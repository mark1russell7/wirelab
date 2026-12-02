import { connectNodeTransport } from "./clients/connect-node.ts";
import { invokeGrpcJsClient } from "./clients/grpc-js.ts";
import { invokeConnectClient } from "./connect-es.ts";
import type { ClientCompatRequest, ClientResponseResult } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";

/**
 * A client under test. The function makes the call that the runner tells and gives its result. It throws only for a
 * request that the client cannot make.
 */
export type ConformanceClient = (request: ClientCompatRequest) => Promise<ClientResponseResult>;

/**
 * The clients under test, by name. `connect-node` is the control: the project of Connect tests it with this suite,
 * with no known failures. `grpc-js` is `@grpc/grpc-js`, which no project tests with this suite.
 */
export const clients: Readonly<Record<string, ConformanceClient>> = {
  "connect-node": (request) => invokeConnectClient(connectNodeTransport(request), request),
  "grpc-js": invokeGrpcJsClient,
};
