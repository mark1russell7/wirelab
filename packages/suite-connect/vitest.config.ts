import { defineConfig } from "vitest/config";

// The setup file arms the replay gate of W11.
export default defineConfig({
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    setupFiles: ["src/replay-gate.test-setup.ts"],
  },
});
