# @wirelab/suite-socketio

This package holds the conformance suite of the Socket.IO client `socket.io-client`, for HTTP long-polling, WebSocket and the upgrade from one to the other. A scripted server gives a fixed list of replies, and the suite examines each packet of the client. Each test names the rules of the Socket.IO protocol, version 5, that it examines.

## What the suite tests

The suite tests the client. The server is the scripted Engine.IO server of `@wirelab/suite-engineio`, at the path `/socket.io/`. Thus each test controls each byte that the client gets, and the suite needs no Socket.IO server.

| File | What it has |
| --- | --- |
| `src/protocol.test.ts` | The conformance checks over HTTP long-polling: the connection to a namespace, events, acknowledgements, binary packets and the disconnection. |
| `src/websocket.test.ts` | The conformance checks over the transport `NodeWebSocket`, and over the upgrade from HTTP long-polling to WebSocket. |
| `src/findings.test.ts` | The checks that show known faults of `socket.io-client` 4.8.4. Each check is `it.fails`. |
| `src/faults.test.ts` | The checks behind a fault proxy. The plan of each check is data with a seed. |
| `src/load.test.ts` | The checks under a load schedule: many sessions, and many messages of one session. |
| `src/index.test.ts` | A check with no server: each check of `src/index.ts` has a test, and each test names its rules. |
| `src/codec.test.ts` | A check of the codec against the examples of the protocol document. |
| `src/codec.ts` | The Socket.IO packets, from the protocol document. The tests do not use `socket.io-parser`. |
| `src/harness.ts` | The helpers of the tests: the scripted session, the manager, its sockets and the records of the packets and the events. |
| `src/index.ts` | The rules and the checks as data. |

- Each check of `src/protocol.test.ts` examines the two transports of HTTP long-polling for Node.js: `NodeXHR` and `Fetch`.
- The checks of `src/websocket.test.ts` examine `NodeWebSocket` alone, and two upgrade cases: the default transports, and `Fetch` to `NodeWebSocket`.
- Over WebSocket, the harness joins the attachments over the frames of the client. Across an upgrade, it joins them over the POST bodies and then the frames.
- A rule has the form `[SIO5-<group>-<number>]`. The title of the test names it.
- The parts of a binary packet can go in different POST bodies. Thus the harness joins the attachments over all POST bodies, in order.
- A test that shows a fault of `socket.io-client` is `it.fails`, with a comment `// client bug:` and the identifier of the finding. The test passes while the fault stays. When a release removes the fault, the test fails. Then change it to `it`.
- A test of a fault writes a line `client bug evidence:` to the log. The log of the CI job keeps the measured values.
- Each test removes its manager and its server.

## Start the suite on your computer

Start the suite from the root of wirelab:

```sh
SUITE_SOCKETIO=1 pnpm --filter @wirelab/suite-socketio test
```

- When `SUITE_SOCKETIO` is not `1`, Vitest skips the checks of the client. Then only the checks of the data and the codec go. Thus the shared CI is not a test of the client.
- The suite needs no server and no network. It listens on a free port of `127.0.0.1`.
- Some tests use the delays of the scripted server. Thus the test files go one after the other. The full suite goes in CI, in the workflow `.github/workflows/suite-socketio.yml`.

## Run the checks in a browser

The checks of the client also run in a page of Chromium or Firefox, through Playwright. The test files are the same.

```sh
pnpm --filter @wirelab/suite-socketio exec playwright install chromium firefox
SUITE_BROWSER=chromium SUITE_SOCKETIO=1 pnpm --filter @wirelab/suite-socketio test
```

- `SUITE_BROWSER` is `chromium` or `firefox`. With no value, the suite runs in Node.js.
- In a page, the client uses the transports of the browser. They are its `XMLHttpRequest`, `fetch` and `WebSocket`.
- The scripted server stays in Node.js. The page has a copy of its records, which follows the server with a delay of some milliseconds.
- `SUITE_BROWSER_CHANNEL` names an installed browser of Chromium, for example `msedge`. Then Playwright downloads no browser.

## Faults and load

The files `src/faults.test.ts` and `src/load.test.ts` use the fault proxy and the load driver of `@wirelab/suite-engineio/stress`. The README of that package tells how they operate. These checks need TCP, so they operate only in Node.js.

The check `faults-reconnect` resets the first connection. The client then opens a new session, and it sends each event of the gap one time, in order.

## CI

The workflow `.github/workflows/suite-socketio.yml` starts the suite at these times:

- on each pull request that changes this package, the Engine.IO suite or the workflow,
- each Monday, so that a change of the runner or of its Node.js version gets a test,
- when a person starts it: `gh workflow run suite-socketio.yml`.

The client has an exact version in `package.json`. Thus the pull request of a client update starts the suite, and a new release gets its test there.

Each job uploads the artifact `suite-socketio`, with the JSON report of Vitest. The job `browser` runs the checks in Chromium and in Firefox. It uploads one report for each browser.

## The rules

The rules come from the protocol document `docs/socket.io-protocol/v5-current.md` of `socketio/socket.io`, for version 5. The column "Level" has the word of the document. `meaning` is the effect that the document gives to a packet.

| Rule | Section | Level | Rule in plain words |
| --- | --- | --- | --- |
| `SIO5-CN-1` | Connection to a namespace | `MUST` | The client sends a `CONNECT` packet for a namespace before the other packets of that namespace. |
| `SIO5-CN-2` | Connection to a namespace | `meaning` | A `CONNECT` packet of the server with a session ID connects the namespace. |
| `SIO5-CN-3` | Connection to a namespace | `meaning` | A `CONNECT_ERROR` packet of the server refuses the connection to the namespace. |
| `SIO5-CN-4` | Connection to a namespace | `meaning` | The payload of the `CONNECT` packet of the client has more data, for example a token. |
| `SIO5-CN-5` | Connection to a namespace | `meaning` | The client connects to two or more namespaces on one connection. |
| `SIO5-EV-1` | Sending and receiving data | `MUST` | The payload of an `EVENT` packet is a non-empty array. |
| `SIO5-EV-2` | Sending and receiving data | `MUST` | The receiver of an `EVENT` packet with a payload that is not a non-empty array closes the connection. |
| `SIO5-AK-1` | Acknowledgement | `meaning` | An event ID in an `EVENT` packet asks the receiver for an acknowledgement. |
| `SIO5-AK-2` | Acknowledgement | `MUST` | The receiver responds with an `ACK` packet with the same event ID. |
| `SIO5-AK-3` | Acknowledgement | `MUST` | The payload of an `ACK` packet is an array, and the array can be empty. |
| `SIO5-DC-1` | Disconnection from a namespace | `meaning` | A `DISCONNECT` packet ends the connection to one namespace, and it gets no response. |
| `SIO5-PE-1` | Format | `meaning` | A packet is its type, the number of attachments, the namespace, the event ID and the payload, in that order. |
| `SIO5-PE-2` | Format | `meaning` | A packet of the main namespace `/` has no namespace part. |
| `SIO5-PE-3` | Format | `meaning` | A binary packet has a placeholder for each attachment, and the attachments follow the packet in order. |
| `SIO5-PE-4` | Packet encoding | `meaning` | Each Socket.IO packet is one Engine.IO `message` packet. |

## The known faults of socket.io-client 4.8.4

| Finding | Check | Fault |
| --- | --- | --- |
| F0055 | `volatile-before-connect` | A volatile event before the connection of a namespace goes out after the connection. The client examines only the transport. |
| F0057 | `second-connect` | `connect()` during the handshake of a namespace sends a second `CONNECT` packet. |
| F0058 | `disconnect-during-connect` | `disconnect()` during the handshake of a namespace sends no `DISCONNECT` packet. The server keeps an orphan socket. |
| F0059 | `reconnection-attempts-zero` | The option `reconnectionAttempts: 0` becomes `Infinity`, thus the client reconnects. |
| F0060 | `recovered-false` | `socket.recovered` is `undefined`, not `false`, when the server does not use the recovery of the connection state. |
| F0066 | `offset-event-name` | With the recovery of the connection state, an event with only its name becomes the offset of the next `CONNECT` packet. |
| F0066 | `offset-string-argument` | With the recovery of the connection state, an event with a string as its last argument and no offset changes the offset of the next `CONNECT` packet. |
| F0064 | `retries-without-ack-timeout` | With `retries` and no `ackTimeout`, a positive acknowledgement goes to the callback as the error, and the client sends the event again. |
| F0067 | `eleven-attachments` | The decoder of the client accepts no more than 10 attachments, but the server sends more. An event with 11 buffers gives a parse error. |
