/// <reference lib="dom" />
/**
 * This script is the client of one check in its own frame. The name of the frame has the settings as JSON. At the end,
 * the script sends its records to the page of the test. The page and the frame have one origin.
 */
import { startChildClient, type ChildSettings } from "../child-client.ts";

const recordUncaught = startChildClient(JSON.parse(window.name) as ChildSettings, (records) => {
  parent.postMessage(records, parent.location.origin);
});
addEventListener("error", (event) => recordUncaught("uncaughtException", event.error ?? event.message));
addEventListener("unhandledrejection", (event) => recordUncaught("unhandledRejection", event.reason));
