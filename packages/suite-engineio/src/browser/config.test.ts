import { describe, expect, it } from "vitest";
import { browserSettings, suiteBrowserOf } from "./config.test-kit.ts";

const mode = { include: ["src/polling.test.ts"], env: ["SUITE_ENGINEIO"], clients: ["engine.io-client"] };

describe("the browser mode of a suite", () => {
  it("is off with no browser in the environment", () => {
    expect([suiteBrowserOf({}), suiteBrowserOf({ SUITE_BROWSER: "" }), browserSettings(mode, {})]).toEqual([undefined, undefined, {}]);
  });

  it("refuses a browser that it does not know", () => {
    expect(() => suiteBrowserOf({ SUITE_BROWSER: "webkit" })).toThrow('SUITE_BROWSER is "webkit". The browsers are chromium and firefox.');
  });

  it("runs only the test files of the client in the page, with the variables of the suite", () => {
    const { test } = browserSettings(mode, { SUITE_BROWSER: "firefox", SUITE_ENGINEIO: "1" });
    expect(test).toMatchObject({ include: mode.include, env: { SUITE_ENGINEIO: "1", SUITE_BROWSER: "firefox" }, browser: { enabled: true, headless: true, instances: [{ browser: "firefox" }] } });
  });

  it("puts the page form in the place of the scripted server and of the client process", () => {
    const alias = browserSettings(mode, { SUITE_BROWSER: "chromium" }).resolve?.alias as readonly { readonly find: RegExp; readonly replacement: string }[];
    const of = (name: string): string | undefined => alias.find((item) => item.find.test(name))?.replacement.split("/").slice(-2).join("/");
    expect([of("@mark1russell7/rigor-testkit/http"), of("./run-child.ts"), of("@mark1russell7/rigor-testkit")]).toEqual(["browser/scripted-server.test-kit.ts", "browser/run-child.ts", undefined]);
  });
});
