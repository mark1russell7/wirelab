import { defineConfig } from "vitest/config";

// The tests share one broker, and some tests measure time. Thus the test files run one after the other.
export default defineConfig({
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // After the tests of each file, the trace of each client replays against the state machine of MQTT.js (W11).
    setupFiles: ["src/replay-gate.test-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});
