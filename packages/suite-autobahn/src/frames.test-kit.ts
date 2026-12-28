/** The frames of a WebSocket server, for the tests that write their own frames on the TCP connection. */

/** The opcodes of RFC 6455, section 11.8. */
export const OPCODES: { readonly continuation: 0; readonly text: 1; readonly binary: 2; readonly close: 8; readonly ping: 9; readonly pong: 10 } = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };

/** This function gives one frame of a server, thus with no mask (RFC 6455, section 5.2). */
export function frame(opcode: number, payload: Uint8Array, fin = true): number[] {
  const size = payload.byteLength;
  const length = size < 126 ? [size] : size < 65_536 ? [126, size >> 8, size & 255] : [127, 0, 0, 0, 0, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255];
  return [(fin ? 0x80 : 0) | opcode, ...length, ...payload];
}
