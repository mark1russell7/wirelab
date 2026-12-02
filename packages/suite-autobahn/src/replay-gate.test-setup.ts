// The replay gate of W11. Vitest loads this file before each test file. After the tests of the file, the trace of each
// ws client replays against the document ws-client of @mark1russell7/machines. Each disagreement fails the file.
import { afterAll, expect } from "vitest";
import { armReplayGate, replayProblems } from "./trace.ts";

armReplayGate();

afterAll(() => {
  expect(replayProblems()).toEqual([]);
});
