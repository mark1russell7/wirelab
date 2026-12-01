// The trace of a client. The replay gate (replay-gate.test-setup.ts) replays the trace of each client of each test file.
import { MQTTJS_CLIENT } from "@mark1russell7/machines";
import { afterEach, describe, expect, it } from "vitest";
import { brokerUrl, closeAll, marksView, open, replayGateArmed, uniqueName } from "./harness.ts";

const MARKS = ["ending", "closing", "stream", "connected", "timer"];

/** This function gives each subset of `MARKS`, with its marks in the order of `MARKS`. */
const subsets = (): string[] =>
  Array.from({ length: 2 ** MARKS.length }, (_, bits) => MARKS.filter((_, index) => (bits >> index) & 1).join(" "));

describe("the replay gate", () => {
  it("starts after the tests of each file, because Vitest loads its setup file", () => {
    expect(replayGateArmed()).toBe(true);
  });

  it("maps each set of marks of a client to a state of the document", () => {
    const states = Object.keys(MQTTJS_CLIENT.states);
    expect(Object.keys(marksView).sort()).toEqual(subsets().sort());
    for (const state of Object.values(marksView)) expect(states).toContain(state);
  });
});

describe.runIf(brokerUrl !== undefined)("the trace of a client", () => {
  afterEach(closeAll);

  it("gives the transitions of the document for a connect, a CONNACK and an end", async () => {
    const peer = await open({ clientId: uniqueName("replay"), protocolVersion: 5 });
    await new Promise<void>((resolve) => peer.client.end(false, {}, () => resolve()));
    const steps = peer.transitions().map(({ from, on, to }) => `${from} ${on} ${to}`);
    expect(steps.slice(0, 2)).toEqual(["DISCONNECTED connect CONNECTING", "CONNECTING rx.connack CONNECTED"]);
    expect(steps).toContain("CONNECTED close DISCONNECTING");
    expect(steps.at(-1)).toBe("DISCONNECTING end DISCONNECTED");
  });
});
