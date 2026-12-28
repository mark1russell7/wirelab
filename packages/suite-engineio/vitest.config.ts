import { defineConfig, mergeConfig } from "vitest/config";
import { browserSettings } from "./src/browser/config.test-kit.ts";

const settings = defineConfig({
  test: {
    // After the tests of each file, the trace of each session replays against the state machine of the client (W11).
    setupFiles: ["src/replay-gate.test-setup.ts"],
    // Some tests measure time (the heartbeat, the time limit of a request). Thus the test files run one after the other.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});

// With SUITE_BROWSER, the test files of the client run in a page. mergeConfig joins lists, thus only one side has `include`.
const browser = browserSettings({
  include: ["src/{polling,websocket,findings,replay}.test.ts"],
  env: ["SUITE_ENGINEIO"],
  clients: ["engine.io-client", "@mark1russell7/algebra/replay", "@mark1russell7/machines"],
});

export default mergeConfig(settings, browser.test === undefined ? { test: { include: ["src/**/*.{test,spec}.{ts,tsx}"] } } : browser);
