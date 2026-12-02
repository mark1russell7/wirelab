// The trace of a client. The replay gate (replay-gate.test-setup.ts) replays the trace of each client of each test file.
import { SOCKJS_CLIENT } from "@mark1russell7/machines";
import { afterEach, describe, expect, it } from "vitest";
import { marksView, replayGateArmed, startSession, suiteEnabled, until, type Session } from "./harness.ts";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((item) => item.end()));
});

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });

  it("maps each value of the marks of a client to a state of the document", () => {
    const states = Object.keys(SOCKJS_CLIENT.states);
    expect(Object.keys(marksView).sort()).toEqual(["closed", "closing", "connecting info", "connecting transport", "open transport"]);
    for (const state of Object.values(marksView)) expect(states).toContain(state);
  });
});

describe.runIf(suiteEnabled)("the trace of a client", () => {
  it("gives the transitions of the document for the info reply, the open frame, a close and the close event", async () => {
    const s = await startSession({}, { transports: ["websocket"] });
    sessions.push(s);
    await s.opened(3_000);
    s.socket.close();
    expect(await until(() => s.closed() !== undefined, 3_000)).toBe(true);
    const steps = s.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps).toEqual(["INFO rx.info OPENING", "OPENING rx.open OPEN", "OPEN close CLOSING", "CLOSING closed CLOSED"]);
  });
});
