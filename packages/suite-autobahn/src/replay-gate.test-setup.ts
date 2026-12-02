// The replay gate of W11. Vitest loads this file before each test file. After the tests of the file, the trace of each
// ws client and each faye-websocket client replays against its document of @mark1russell7/machines. Each disagreement
// fails the file.
import { afterAll, expect } from "vitest";
import { armReplayGate, replayProblems } from "./trace.ts";

armReplayGate();

afterAll(() => {
  expect(replayProblems()).toEqual([]);
});
