import { defineConfig, mergeConfig } from "vitest/config";
import { browserSettings } from "@wirelab/suite-engineio/browser";
import { bridgePort } from "./src/bridge-port.ts";

const settings = defineConfig({
  test: {
    // After the tests of each file, the trace of each client replays against the state machine of MQTT.js (W11).
    setupFiles: ["src/replay-gate.test-setup.ts"],
    // The tests share one broker, and some tests measure time. Thus the test files run one after the other.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});

// With SUITE_BROWSER, the test files of the client run in a page. mergeConfig joins lists, thus only one side has `include`.
const browser = browserSettings({
  include: ["src/{client-limits,paho-v311,paho-v5}.test.ts"],
  env: ["MQTT_BROKER_URL"],
  clients: ["mqtt", "mqtt-packet", "buffer", "events", "@mark1russell7/algebra/replay", "@mark1russell7/machines"],
});

// A page has no TCP. The global setup starts a WebSocket bridge in front of the broker, and the page uses its URL.
const page = {
  test: {
    env: process.env["MQTT_BROKER_URL"] ? { MQTT_BROKER_URL: `ws://127.0.0.1:${String(bridgePort)}` } : {},
    globalSetup: ["src/bridge.setup.ts"],
    setupFiles: ["src/browser.test-setup.ts"],
  },
};

export default mergeConfig(settings, browser.test === undefined ? { test: { include: ["src/**/*.{test,spec}.{ts,tsx}"] } } : mergeConfig(browser, page));
