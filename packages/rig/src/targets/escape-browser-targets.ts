/**
 * The targets of the probe of C008 that need a browser. The scenarios of each target start a headless browser. They are
 * not in `escapeTargets`, because a computer can have no browser. The test `c008.browser.test.ts` starts them.
 */
import type { EscapeTarget } from "./target.ts";

/** The browser targets of the probe of C008, in order. */
export const browserEscapeTargets: readonly EscapeTarget[] = [
  {
    id: "engine.io-client/webtransport",
    package: "engine.io-client",
    version: "6.6.8",
    module: new URL("./escape-engine-io-client-browser.ts", import.meta.url).href,
    cases: [
      { input: "malformed open packet", phase: "handshake", transport: "websocket", control: true, detail: "a valid open packet on the WebSocket transport of a browser", scenario: "page-ws-open-valid" },
      { input: "setup promise rejects", phase: "handshake", transport: "webtransport", control: true, detail: "a WebTransport constructor that throws on its URL", scenario: "page-wt-url-refused" },
      { input: "setup promise rejects", phase: "handshake", transport: "webtransport", detail: "a WebTransport session to a port with no HTTP/3 peer", scenario: "page-wt-no-peer" },
    ],
  },
];
