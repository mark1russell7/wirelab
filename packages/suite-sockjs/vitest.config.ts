import { defineConfig, mergeConfig } from "vitest/config";
import { browserSettings } from "@wirelab/suite-engineio/browser";

const settings = defineConfig({
  test: {
    // After the tests of each file, the trace of each session replays against the state machine of the client (W11).
    setupFiles: ["src/replay-gate.test-setup.ts"],
    // Some tests measure time (the open frame, the time limit of a transport). Thus the test files start one after the other.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});

// With SUITE_BROWSER, the test files of the client run in a page. mergeConfig joins lists, thus only one side has `include`.
const browser = browserSettings({
  include: ["src/{frames,session,transports,findings,replay}.test.ts"],
  env: ["SUITE_SOCKJS"],
  clients: ["sockjs-client", "@mark1russell7/algebra/replay", "@mark1russell7/machines"],
});

export default mergeConfig(settings, browser.test === undefined ? { test: { include: ["src/**/*.{test,spec}.{ts,tsx}"] } } : browser);
