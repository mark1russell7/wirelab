// The import boundaries of the workspace (@mark1russell7/boundaries): another package is imported only
// through an entry of its package.json, and an import cycle is an error. Start the check with `pnpm check:boundaries`.
import { boundaries, type Config } from "@mark1russell7/boundaries";

const config: Config = boundaries(import.meta.dirname, { cycles: "error" });
export default config;
