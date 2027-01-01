/** The configuration of the test run at the rungs `fabric` and `vm`: the configuration of the rig, with the setup of a lane. */
import { fileURLToPath } from "node:url";
import { mergeConfig, type ViteUserConfig } from "vitest/config";

// The type check of the sources has the root folder `src`, so the configuration of the rig loads at run time.
const { default: rig } = (await import(new URL("../../vitest.config.ts", import.meta.url).href)) as { default: ViteUserConfig };

const config: ViteUserConfig = mergeConfig(rig, {
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: { setupFiles: [fileURLToPath(new URL("./lane-setup.test-kit.ts", import.meta.url))] },
});

export default config;
