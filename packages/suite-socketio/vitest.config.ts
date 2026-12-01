import { defineConfig } from "vitest/config";

// Some tests measure time (the delays of the scripted server). Thus the test files start one after the other.
export default defineConfig({
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // After the tests of each file, the trace of each session replays against the state machine of the client (W11).
    setupFiles: ["src/replay-gate.test-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});
