/**
 * The type target of `engine.io-client`. F0033 is the known instance. The JSDoc of `perMessageDeflate` tells that `false`
 * turns it off. At run time, `send` takes its callback as the second argument.
 */
import type { TypeTarget } from "./target.ts";

/** The import of each case. */
const IMPORT = `import { Socket } from "engine.io-client";\nconst socket = new Socket("http://127.0.0.1:1", { transports: ["websocket"] });\n`;

/** The type target of `engine.io-client`. */
export const engineIoTypesTarget: TypeTarget = {
  id: "engine.io-client/types",
  package: "engine.io-client",
  version: "6.6.8",
  cases: [
    {
      fault: "documented value refused",
      control: true,
      detail: "perMessageDeflate with a threshold, and send with options and a callback",
      source: () => `${IMPORT}export const other = new Socket("http://127.0.0.1:1", { perMessageDeflate: { threshold: 1024 } });\nsocket.send("hello", {}, () => undefined);\n`,
    },
    {
      fault: "documented value refused",
      detail: "perMessageDeflate: false, which its JSDoc names as the value that turns it off",
      source: () => `${IMPORT}export const other = new Socket("http://127.0.0.1:1", { perMessageDeflate: false });\n`,
    },
    {
      fault: "documented value refused",
      detail: "send with a callback as its second argument, which the runtime accepts",
      source: () => `${IMPORT}socket.send("hello", () => undefined);\n`,
    },
  ],
};
