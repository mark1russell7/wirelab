// The setup of a page. The tests and mqtt-packet use the global Buffer of Node.js, and a page has none. MQTT.js brings
// its own copy in its browser build.
import { Buffer } from "buffer";

Object.assign(globalThis, { Buffer });
