import { setImmediate as turn } from "node:timers/promises";
import { expect, it } from "vitest";
import { partysocketEvents, type PartyClass } from "./terminal-peer.ts";

/** The turns of the event loop between the new inner socket and its open event. A fast loopback has a small count. */
const OPEN_TURNS = 3;

/** A client whose inner socket exists after one timer and opens `OPEN_TURNS` turns later. */
class FastClient extends EventTarget {
  url = "";
  readyState = 0;

  constructor() {
    super();
    setTimeout(() => void this.#connect(), 0);
  }

  async #connect(): Promise<void> {
    this.url = "ws://peer.test/";
    for (let turns = 0; turns < OPEN_TURNS; turns += 1) await turn();
    if (this.readyState === 0) this.readyState = 1;
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code: 1006, reason: "", wasClean: false }));
  }
}

it("calls close() while the inner socket connects, also when the socket opens before the next timer", async () => {
  expect(await partysocketEvents(FastClient as unknown as PartyClass, "close-connecting")).toEqual(['close 1006 "" clean=false']);
});
