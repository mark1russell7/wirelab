// The trace of a session. The replay gate (replay-gate.test-setup.ts) replays the trace of each session of each test file.
import { describe, expect, it } from "vitest";
import { message, payload, replayGateArmed, startSession, suiteEnabled, transports, until } from "./harness.ts";

describe("the replay gate", () => {
  it("runs after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });
});

describe.runIf(suiteEnabled)("the trace of a session", () => {
  it("gives the transitions of the document for an open, a message and a close of the application", async () => {
    const session = await startSession(transports[0]!, { polls: [payload([message("hi")])] });
    await session.opened();
    await until(() => session.messages.length > 0, 2_000);
    await session.end();
    const steps = session.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps.slice(0, 2)).toEqual(["OPENING open OPEN", "OPEN message OPEN"]);
    expect(steps).toContain("OPEN close CLOSING");
    expect(steps.at(-1)).toMatch(/ CLOSED$/);
  });
});
