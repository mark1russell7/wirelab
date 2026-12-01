// The trace of a session. The replay gate (replay-gate.test-setup.ts) replays the trace of each session of each test file.
import { SOCKETIO_CLIENT } from "@mark1russell7/machines";
import { describe, expect, it } from "vitest";
import { connectMain, managerView, replayGateArmed, startSioSession, suiteEnabled, transports } from "./harness.ts";

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });

  it("maps each value of the fields of the manager to a state of the document", () => {
    const states = Object.keys(SOCKETIO_CLIENT.states);
    const values = ["closed", "opening", "open"].flatMap((one) => [one, `${one} _reconnecting`]);
    expect(Object.keys(managerView).sort()).toEqual(values.sort());
    for (const state of Object.values(managerView)) expect(states).toContain(state);
  });
});

describe.runIf(suiteEnabled)("the trace of a session", () => {
  it("gives the transitions of the document for an open, a ping and a close of the application", async () => {
    const session = await startSioSession(transports[0]!, { polls: [connectMain()] });
    session.socket("/");
    await session.next("connect");
    await session.end();
    const steps = session.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps[0]).toBe("CONNECTING open CONNECTED");
    expect(steps.at(-1)).toBe("CONNECTED close DISCONNECTED");
  });
});
