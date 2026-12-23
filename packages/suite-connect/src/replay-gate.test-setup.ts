// The replay gate of W11. Vitest loads this file before each test file. After the tests of the file, the trace of each
// connection of @grpc/grpc-js replays against the document grpc-js of @mark1russell7/machines. The clients grpc-js and
// protobuf-ts-grpc make these connections. The trace of each HTTP/2 session manager of @connectrpc/connect-node replays
// against the machine of trace-session.ts. Each disagreement fails the file.
import { afterAll, expect } from "vitest";
import { armReplayGate, replayProblems, traceGrpcJs } from "./trace.ts";
import { sessionProblems, traceSessionManagers } from "./trace-session.ts";

const restore = traceGrpcJs();
const restoreSessions = traceSessionManagers();
armReplayGate();

afterAll(() => {
  restore();
  restoreSessions();
  expect([...replayProblems(), ...sessionProblems()]).toEqual([]);
});
