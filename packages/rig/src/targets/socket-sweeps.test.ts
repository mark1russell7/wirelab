import { afterEach, describe, expect, it } from "vitest";
import { socketCallers, type SocketCaller } from "./socket-callers.ts";
import { receivedTexts, sessionEnd, targetValues, watchTimers } from "./socket-sweeps.ts";

const planted: NodeJS.Timeout[] = [];
afterEach(() => {
  for (const timer of planted.splice(0)) clearTimeout(timer);
});

/** This function starts a timer that keeps the process alive for a minute. The test ends it. */
function plant(): NodeJS.Timeout {
  const timer = setTimeout(() => undefined, 60_000);
  planted.push(timer);
  return timer;
}

const ws = socketCallers.find((one) => one.package === "ws") as SocketCaller;

describe("the ledger of the timers", () => {
  it("counts the timers that start after it and that keep the process alive", () => {
    plant();
    const ledger = watchTimers();
    expect(ledger.active()).toBe(0);
    plant();
    expect(ledger.active()).toBe(1);
    plant().unref();
    expect(ledger.active()).toBe(1);
    ledger.stop();
    plant();
    expect(ledger.active()).toBe(1);
  });

  it("does not count a timer that ended or that the client cleared", async () => {
    const ledger = watchTimers();
    clearTimeout(plant());
    await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ledger.active()).toBe(0);
    ledger.stop();
  });
});

describe("the end of a session", () => {
  it("finds the connection and the timer of a client whose close() ends neither", async () => {
    const sessions: (() => unknown)[] = [];
    const leaky: SocketCaller = {
      ...ws,
      open: (url, hooks) => {
        sessions.push(ws.open(url, hooks));
        return () => void plant();
      },
    };
    const end = await sessionEnd(leaky, "open");
    for (const close of sessions) close();
    expect(end).toMatchObject({ open: 1, timers: 1 });
  });

  it("finds nothing after the close of ws", async () => {
    expect(await sessionEnd(ws, "open")).toEqual({ open: 0, later: 0, opened: 0, timers: 0 });
  });
});

describe("the messages of a session", () => {
  it("show a falsy message that a client drops", async () => {
    const dropping: SocketCaller = {
      ...ws,
      open: (url, hooks) =>
        ws.open(url, {
          ...hooks,
          item: (value) => {
            if (value) hooks.item(value);
          },
        }),
    };
    expect(await receivedTexts(ws, [""])).toEqual(['""', '"end"']);
    expect(await receivedTexts(dropping, [""])).toEqual(['"end"']);
  });

  it("read the parameter a of a request target", () => {
    expect(targetValues("/base/x?a=1%202", true)).toEqual(["path /base/x", 'a "1 2"']);
    expect(targetValues("/base/x", true)).toEqual(["path /base/x", "a null"]);
  });
});
