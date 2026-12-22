/**
 * The record of the session targets whose client gives named events. The peer of each case sends one valid item with the
 * text `1`, and gives each item after the end the text `late`. The end is a call of the client in the listener of the
 * valid item, or an end frame of the peer.
 */
import type { SessionRun } from "./target.ts";

/** The text of the item of the valid session. */
export const VALID_ITEM = "1";

/** The text of each item after the end. */
export const LATE_ITEM = "late";

/** The time in ms between the end and a late item that comes in a read of its own. */
export const LATE_DELAY_MS = 20;

/** The time in ms that a target waits for late items. */
export const SESSION_WINDOW_MS = 200;

/** The events of one session, in order. */
export interface SessionLog {
  /** This method records an item that the client gave to the caller. */
  item(value: unknown): void;
  /** This method records an end event of the client, for example `close`. */
  end(name: string): void;
  /** This method gives the record of the run: each late item, and each end event after the first one, comes after the end. */
  run(): SessionRun;
}

/** This function gives the log of one session. */
export function sessionLog(): SessionLog {
  const items: string[] = [];
  const ends: string[] = [];
  return {
    item: (value) => void items.push(String(value)),
    end: (name) => void ends.push(name),
    run: () => ({
      before: items.filter((one) => one === VALID_ITEM).map((one) => `message ${one}`),
      after: [...items.filter((one) => one !== VALID_ITEM).map((one) => `message ${one}`), ...ends.slice(1)],
    }),
  };
}

/** This function waits for `ms` milliseconds. */
export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
