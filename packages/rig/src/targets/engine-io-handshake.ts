/** The handshake of the scripted peers of `engine.io-client`. The scenarios in Node.js and in the browser use it. */

/** The data of a valid open packet. */
export const HANDSHAKE: string = JSON.stringify({ sid: "s1", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 });
