/** The configuration of the test run at the rung `fabric`: the configuration of the rig, with the setup of a lane. */
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import rig from "../../vitest.config.ts";

export default mergeConfig(rig, {
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: { setupFiles: [fileURLToPath(new URL("./lane-setup.test-kit.ts", import.meta.url))] },
});
