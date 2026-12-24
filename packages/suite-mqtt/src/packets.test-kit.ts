/**
 * The packets of MQTT 3.1.1 and 5.0 for the tests that write their own bytes. This module is a codec from the documents
 * of MQTT. Thus the tests do not depend on `mqtt-packet`.
 */

/** One application message. */
export interface Sent {
  readonly topic: string;
  readonly payload: Uint8Array;
  readonly qos: 0 | 1 | 2;
  readonly retain: boolean;
}

/** The numbers of the packet types that the tests write and read. */
export const TYPES: { readonly connect: 1; readonly connack: 2; readonly publish: 3; readonly puback: 4; readonly pubrec: 5; readonly pubrel: 6; readonly pubcomp: 7 } = { connect: 1, connack: 2, publish: 3, puback: 4, pubrec: 5, pubrel: 6, pubcomp: 7 };

/** This function gives one packet: the type, the flags, the remaining length as a variable byte integer, and the body. */
export function packet(type: number, flags: number, body: readonly number[]): Uint8Array {
  const length: number[] = [];
  let rest = body.length;
  do {
    length.push((rest & 127) | (rest > 127 ? 128 : 0));
    rest >>= 7;
  } while (rest > 0);
  return Uint8Array.from([(type << 4) | flags, ...length, ...body]);
}

/** This function gives the two bytes of a number, the high byte first. */
export const uint16 = (value: number): number[] => [value >> 8, value & 255];

/** This function gives the PUBLISH packet of a message. MQTT 5.0 has a property length before the payload. */
export function publishPacket(message: Sent, id: number, version: 4 | 5): Uint8Array {
  const name = new TextEncoder().encode(message.topic);
  const body = [...uint16(name.byteLength), ...name, ...(message.qos === 0 ? [] : uint16(id)), ...(version === 5 ? [0] : []), ...message.payload];
  return packet(TYPES.publish, (message.qos << 1) | (message.retain ? 1 : 0), body);
}

/** One packet of the client. */
export interface Read {
  readonly type: number;
  readonly flags: number;
  readonly body: Uint8Array;
}

/** This function gives a reader that joins the chunks of a connection, and calls `take` for each full packet. */
export function reader(take: (packet: Read) => void): (chunk: Uint8Array) => void {
  let bytes: number[] = [];
  return (chunk) => {
    bytes.push(...chunk);
    for (;;) {
      let length = 0;
      let at = 1;
      for (; ; at += 1) {
        const byte = bytes[at];
        if (byte === undefined) return;
        length += (byte & 127) * 128 ** (at - 1);
        if (byte < 128) break;
      }
      const end = at + 1 + length;
      if (bytes.length < end) return;
      const first = bytes[0] ?? 0;
      const body = Uint8Array.from(bytes.slice(at + 1, end));
      bytes = bytes.slice(end);
      take({ type: first >> 4, flags: first & 15, body });
    }
  };
}

/** This function gives the number of two bytes of a body. */
export const idOf = (body: Uint8Array, at = 0): number => ((body[at] ?? 0) << 8) | (body[at + 1] ?? 0);

/** This function gives the CONNACK packet of a server that accepts the client. */
export const connack = (version: 4 | 5): Uint8Array => packet(TYPES.connack, 0, version === 5 ? [0, 0, 0] : [0, 0]);
