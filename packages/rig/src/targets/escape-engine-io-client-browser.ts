/**
 * The browser scenarios of C008 for the WebTransport transport of `engine.io-client`. Node.js has no WebTransport, so
 * each scenario starts its client on a page of a headless browser (`escape-page.ts`).
 */
import { HANDSHAKE } from "./engine-io-handshake.ts";
import { startWsPeer } from "./escape-peer.ts";
import { runInPage } from "./escape-page.ts";
import type { EscapeScenarios } from "./target.ts";

/** The scenarios of the target `engine.io-client/webtransport`. */
export const scenarios: EscapeScenarios = {
  // The same page and the same client on the WebSocket transport: the peer gives a valid open packet
  "page-ws-open-valid": async () => {
    const peer = await startWsPeer((socket) => socket.send(`0${HANDSHAKE}`));
    return runInPage({ url: `http://${peer.authority}`, options: { transports: ["websocket"] } });
  },
  // The constructor of WebTransport throws on a URL with a fragment. The client catches it, and the socket gives no event
  "page-wt-url-refused": () => runInPage({ options: { transports: ["webtransport"], path: "/engine.io/#part" } }),
  // The server of the page listens on TCP only. No HTTP/3 peer answers on the UDP port, so the promise ready rejects
  "page-wt-no-peer": () => runInPage({ options: { transports: ["webtransport"] } }),
};
