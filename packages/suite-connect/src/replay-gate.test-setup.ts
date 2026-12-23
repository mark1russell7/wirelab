// The replay gate of W11. Vitest loads this file before each test file. After the tests of the file, the trace of each
// connection of @grpc/grpc-js replays against the document grpc-js of @mark1russell7/machines. The clients grpc-js and
// protobuf-ts-grpc make these connections. Each disagreement fails the file.
import { afterAll, expect } from "vitest";
import { armReplayGate, replayProblems, traceGrpcJs } from "./trace.ts";

const restore = traceGrpcJs();
armReplayGate();

afterAll(() => {
  restore();
  expect(replayProblems()).toEqual([]);
});
