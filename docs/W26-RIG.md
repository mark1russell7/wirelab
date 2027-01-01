# W26: the bug-class rig

## The goal

Each bug that wirelab finds becomes a bug class. A bug class is data. A probe uses the data to find the same bug again, and every permutation of it, in each package that uses the same wire format. The rig is the product of the campaign. The issues and the pull requests upstream come from it.

## Why the rig is necessary

Before W26, each review wrote its own fake server and its own candidate scripts for one package. A repro proved one bug in one package. It did not find the bug anywhere else. The same classes came back in each review. A stream cut inside a length prefix reads as a clean end. A frame boundary moves on a bad field. A lookup matches the keys of `Object.prototype`. A decode throws and replaces the real error. A timer runs after `close()`. Each time, a person wrote the check again by hand.

## The parts

| Part | What it is | Home |
| --- | --- | --- |
| Class | The rule that must hold, its oracle, its wire formats and its dimensions, as a row of the catalog | `packages/catalog` (table `classes`) |
| Dimensions | Named axes and their values: the field, the bad value, the phase of the connection, the size | `packages/catalog`. The draws and the seeds come from `@mark1russell7/rigor-generators` |
| Matrix | All the combinations of the dimensions of a class, or a covering array (pairwise or 3-way) when the full matrix is too large | covering arrays: `mark1russell7/rigor` (planned there, W26 adds them) |
| Adapter | One adapter for each wire format: it turns one combination into the bytes or frames that a hostile peer sends, and reads the result back | `packages/rig` (new, in wirelab) |
| Peer | A scripted server that sends the bytes of the adapter and records what the client sends | the scripted HTTP server of `@mark1russell7/rigor-testkit` (entry `/http`), widened for WebSocket and raw TCP where necessary. Faults on the path come from the fault plans of `rigor-chaos` through `rigor-proxy` |
| Target | One binding for each package: how to make a client, point it at the peer, and observe it (frames delivered, errors and their codes, memory, timers and handles after close, listener counts) | `packages/rig/targets` |
| Oracle | The check of the rule for one run: a fixed rule (for example "no handle after close resolves") or a differential (the same bytes give the same result in a reference implementation) | `packages/rig` |
| Gate | The catalog check: each finding has a class, each class has a probe, and each probe finds its known instances again on the bad versions | `packages/catalog` (`catalogProblems`) and CI |

Each general part goes to its home in the same step that needs it, not later. A wirelab PR that uses a new general part links the PR of its home.

## The formats

1. Length-prefixed envelopes: gRPC-web, Connect, MQTT remaining length, Avro, BSON, msgpack, CBOR.
2. Text frames with headers: STOMP, SockJS, Engine.IO, Socket.IO, SSE.
3. JSON over HTTP and WebSocket: GraphQL over HTTP and WebSocket, JSON-RPC, tRPC, oRPC.
4. URLs and headers: the URLs, the query strings and the headers that a client writes from the values of the app.

The first adapter is format 1.

## The steps

1. Classify the 225 public findings and the private findings into classes. The private findings map only in `wirelab-held`.
2. Add the table `classes`, the field `class` of each finding, and the gate.
3. Write the first adapter (format 1), the peer and the oracles, with the first classes.
4. Prove each class. The probe finds its known instances again on the bad versions, and it passes on the fixed versions. The first package to find again before its issues go out is `connect-web` 2.3.0.
5. Write the adapters of formats 2, 3 and 4.
6. Run each class across each package of its formats, in public CI. A gate holds the hit rate of each class.

## Security classes

Some classes are in the security set: injection, desync and smuggling, prototype pollution, cleartext, parser differentials, out-of-bounds reads and denial of service. A probe of such a class can find a fault that is not public yet. Its results go only to `wirelab-held`, and its runs on packages with an open report happen only in private. A result becomes public after the disclosure.

The gate `publicRunProblems` of `packages/rig/src/security-gate.ts` holds this rule. A probe of a security class runs in the public rig only on a package with a public finding of the class. A public finding tells that the project chose a public channel for faults of the class. The tests of the probes of C020 and C021 start the gate on each of their targets.

## Rungs

A rung is the environment of a run: `process`, `container`, `kind`, `fabric`, `vm`, `vendor` or `hardware`. These words are the `env` words of the rig map of `mark1russell7/rigor`.

The probe map `docs/probe-map.json` records each bug class at each rung. Its format is `rigor-rigs/1` of `@mark1russell7/rigor-testkit/rigs`.

- The rig `wirelab.probes` holds the classes with a written or proven probe. Each probe runs at the rung `process`, with a scripted server in the test process.
- The rig `wirelab.probes-container` holds the classes with a container arm. A fault proxy in a Docker container carries each reply to the client.
- The rig `wirelab.probes-kind` holds the classes with a kind arm. The same fault proxy runs in a pod of a kind cluster, behind a Service. The peers with a script run in a second pod.
- The rig `wirelab.probes-fabric` holds the classes with an arm across a routed fabric. The arm is the container arm of the class, and the fault proxy is at the near end of the fabric.
- The rig `wirelab.probes-planned` holds the classes with a planned probe. The map has this rig only while a probe is planned. Since W26-R116, no probe is planned.
- A code class has only the formats `api-surface`, `package-files` and `text-document`. The trait `code` keeps it at the rung `process` only.
- An in-process class has the layer `in-process` in the table `classes` of the catalog. The trait `in-process` keeps it at the rung `process` only.

#### The layer of a class

A higher rung adds a real network, a cluster, a kernel or a device. Each of these adds signal only to a class with a wire layer. Thus the layer is a property of the class, and the cell of each rung follows from it.

- A class has the layer `wire` when a peer, the network or a connection can change its input or verdict. A class with no `layer` has the layer `wire`.
- A class has the layer `in-process` when its verdict is a function of complete values in the process. A split, a delay or a cut keeps these values, or makes a case of another class. Thus a real peer on the route adds no signal.
- A class with the layer `in-process` gives its `layerReason` in the catalog. The check of the catalog refuses a reason on any other class.
- Only the rung `process` gives the trait `in-process`, and each in-process class needs it. Thus `rigCoverage` makes its higher pairs infeasible, and they are not gaps.
- The test of the map compares the classes with the trait to the catalog. It also finds each pair of an in-process or a code class above the rung `process`.

W26-R101 gives the layer `in-process` to 12 classes. W26-R105 gives it to C045. Each reason comes from the probe of the class and its findings.

| Class | Why it has no wire layer |
| --- | --- |
| C009 | A callback throws the value in the process. A split or a delay of the bytes does not change it. |
| C024 | The probe encodes and decodes complete values in memory. |
| C025 | The probe gives a value to a codec in memory. The width of a field does not change on a network. |
| C026 | The probe parses a complete text form. A split gives the same complete text to the parser. |
| C035 | The probe encodes strings from the app. |
| C038 | The probe makes storage keys from complete keys in a local file or a cache. |
| C039 | The probe parses complete values of a header or a schema text. |
| C040 | The verdict is the Accept value that the client makes before the request. |
| C045 | The verdict is the delay that the client schedules on a fake clock. A split or a delay of a reply keeps the `Retry-After` value. |
| C048 | The probe derives values from a URL from the app. A TLS peer at `process` can capture the server name of F0116. |
| C050 | The client decides the security of a URL before it connects. |
| C051 | The probe removes a global for one call. |
| C053 | The probe calls codec functions on buffers in memory. |

These classes keep the layer `wire`, because a real peer on the route adds signal:

| Class | Why it stays a gap |
| --- | --- |
| C005 | Its resources and closes come from a real connection. W26-R113 gives it a container arm with a connection ledger. |
| C006 | Its registrations come from a real connection. W26-R114 gives it a container arm with a connection ledger. |
| C011, C012 | Their closes and errors come from a real connection. W26-R115 gives each a container arm with a connection ledger. |
| C010 | F0091 stops the rest of a frame and the transport `xhr-polling`. The proxy splits frames. W26-R112 gives it a container arm. |
| C036 | A transport decoder reads bytes in network pieces. A split in a multi-byte sequence is an input of the class. W26-R104 gives it a container arm. |
| C042 | The method, the redirect mode and the signal act on real requests (F0176, F0194). W26-R106 gives it a container arm. |
| C043 | F0059 acts on a real reconnect. The values of F0075, F0169, F0007 and F0111 come in frames and replies of the peer. W26-R107 gives it a container arm. |
| C002 | Its keys come from the peer. W26-R116 gives it a probe and a container arm. |
| C018 | The decoder finds frame boundaries in a stream. The proxy splits the frames. W26-R111 gives it a container arm. |

The first map has 362 pairs of a class and a rung. A gate holds 14 pairs, 42 pairs are planned, and 306 pairs are gaps. The container arm of C017 (W26-R47) moves one gap to the gate: 15 gated pairs and 305 gaps. The container arms of C016 and C034 (W26-R48) move two more gaps to the gate: 17 gated pairs and 303 gaps. The container arms of C001, C003 and C033 (W26-R49) move three more gaps to the gate: 20 gated pairs and 300 gaps.

The container arms of C008 and C013 (W26-R50) move two more gaps to the gate: 22 gated pairs and 298 gaps. W34 gives C037 and C041 a probe at the rung `process`: 24 gated pairs and 40 planned pairs. The container arms of C004, C007 and C032 (W26-R51) move three more gaps to the gate: 27 gated pairs and 295 gaps. W34 gives C046 a probe at the rung `process`: 28 gated pairs and 39 planned pairs. The container arms of C020, C021 and C041 (W26-R54) move three more gaps to the gate: 31 gated pairs and 292 gaps.

C037 gets the format `url-and-headers` (W26-R55). Thus it is not a code class, and it has a pair at each rung: 368 pairs. The container arms of C037 and C046 (W26-R55) move two pairs to the gate: 33 gated pairs and 296 gaps. C037 adds 5 gaps, at `kind`, `fabric`, `vm`, `vendor` and `hardware`.

W26-R56 gives C025 and C053 a probe at the rung `process`: 35 gated pairs, 296 gaps and 37 planned pairs. Both probes operate on bytes in memory, so they stay at `process`.

W26-R58 gives C022 and C026 a probe at the rung `process`: 37 gated pairs, 296 gaps and 35 planned pairs. Both probes operate on bytes in memory, so they stay at `process`. W26-R103 gives the probe of C022 a container arm.

W26-R59 gives C035 a probe at the rung `process`: 38 gated pairs, 296 gaps and 34 planned pairs. The probe operates on strings in memory, so it stays at `process`.

W26-R60 gives C023 a probe at the rung `process`: 39 gated pairs, 296 gaps and 33 planned pairs. The probe changes the order and the count of the messages of Arrow IPC in memory, so it stays at `process`. W26-R103 gives it a container arm. F0252 is a finding after the first day of the gate, so the probe is proven. The patch arm `arrow-js-c023` builds `apache-arrow` 21.2.0 with three checks. Each fail of the class closes on that build.

W26-R62 gives C024 a probe at the rung `process`: 40 gated pairs, 296 gaps and 32 planned pairs. Each call encodes and decodes in memory, or compares two paths of one codec, so the probe stays at `process`. The fetch of the GET case is in memory too. The arm `viem-5571` proves the probe (W26-R63). It builds the ESM files of `viem` at the commit before viem#5571 and at its merge.

W26-R64 gives C042 a probe at the rung `process`: 41 gated pairs, 296 gaps and 31 planned pairs. Each case calls one option in two call forms in memory. The fetch of `graphql-request` is in memory, `aws4fetch` only signs, and each `partysocket` socket starts closed. So the probe stays at `process`. The arms `aws4fetch-90` and `aws4fetch-91` prove the probe (W26-R65). Each fix commits its built `dist` files, so the arms copy them with no build.
W26-R66 gives C048 a probe at the rung `process`: 42 gated pairs, 296 gaps and 30 planned pairs. Each case derives a value from a URL in memory: `aws4fetch` only guesses, `sockjs-client` only joins a path, and each `socket.io-client` manager starts closed. So the probe stays at `process`. F0116 of `mqtt` gives the SNI of a TLS connection, so the probe does not find it yet.
W26-R67 gives C036 a probe at the rung `process`: 43 gated pairs, 296 gaps and 29 planned pairs. Each case decodes bytes in memory, and the reference is a WHATWG `TextDecoder`. `ethers` decodes with `Utf8ErrorFuncs.replace`, and `@microsoft/signalr` parses a handshake response with no socket. So the probe stays at `process`.
W26-R68 gives C051 a probe at the rung `process`: 44 gated pairs, 296 gaps and 28 planned pairs. Each case removes one global for one synchronous call in memory, and then puts it back. A connection is not necessary, so the probe stays at `process`.
W26-R69 gives C052 a probe at the rung `process`: 45 gated pairs, 296 gaps and 27 planned pairs. Each case starts a function in memory and compares the text form of its input before and after the call. The tus peer is an `HttpStack` in memory, so the probe opens no port.

W26-R124 is the sweep of C052. The probe has new targets for `dns-packet`, `mqtt` and `@supabase/realtime-js`, and each one has a new finding (F0261, F0262 and F0263).

- An arm with a fix patch proves each finding of `phoenix`, `dns-packet`, `mqtt` and `@supabase/realtime-js`.
- `tus-js-client` 5.0.0-pre3 has the fix of F0192, so F0192 has no arm.
- A new target needs a control: a call that keeps its input. For `mqtt`, the control is `connect` with a URL.
W26-R70 gives C043 a probe at the rung `process`: 46 gated pairs, 296 gaps and 26 planned pairs. Each case starts a client in memory with one falsy value: an option, the body of a failed reply or a serializer. The peers are in memory, so the probe opens no port. The cases of `pusher-js` (F0075) and `@microsoft/signalr` (F0111) come in a later step.
W26-R71 gives C040 a probe at the rung `process`: 47 gated pairs, 296 gaps and 25 planned pairs. Each case starts one query against a `fetch` in memory, and reads the Accept field of the first request. The client of `graphql-http` has no control, because it writes its Accept field after the headers of the caller.
W26-R72 gives C056 a probe at the rung `process`: 48 gated pairs, 296 gaps and 24 planned pairs. Each case copies the package into the temp folder and links its dependencies in the layout of one package manager. The probe installs nothing and opens no port.
W26-R73 gives C038 a probe at the rung `process`: 49 gated pairs, 296 gaps and 23 planned pairs. Each case writes two uploads to a storage file in the temp folder. The probe opens no port.
W26-R74 gives C039 a probe at the rung `process`: 50 gated pairs, 296 gaps and 22 planned pairs. Each case gives a client one value in a permitted form of the spec. The probe opens no port.
W26-R75 adds the cases of `pusher-js` (F0075) and `@microsoft/signalr` (F0111) to the probe of C043. The counts do not change. A connection in memory gives each event and each invocation, so the probe opens no port.
W26-R76 gives C005 a probe at the rung `process`: 51 gated pairs, 296 gaps and 21 planned pairs. Each case closes a client on a peer in memory, or lets its try fail, and gives each resource that is still open. The probe opens no port.
W26-R77 gives C006 a probe at the rung `process`: 52 gated pairs, 296 gaps and 20 planned pairs. Each case starts 20 cycles of an operation, and gives the growth of a registration count. The probe opens no port.
W26-R78 gives C009 a probe at the rung `process`: 53 gated pairs, 296 gaps and 19 planned pairs. Each case makes one call that fails with a value that is not an `Error`, and gives how the call settles. The probe opens no port.
W26-R79 gives C010 a probe at the rung `process`: 54 gated pairs, 296 gaps and 18 planned pairs. Each case lets one callback of an event throw, and gives each callback that started. The probe opens no port.
W26-R80 gives C011 a probe at the rung `process`: 55 gated pairs, 296 gaps and 17 planned pairs. Each case ends the first connection of a client and opens a second one. The case gives the state of the second connection after the late event or timer of the first. The probe opens no port.
W26-R81 gives C012 a probe at the rung `process`: 56 gated pairs, 296 gaps and 16 planned pairs. Each case makes one operation, ends the connection, and gives the operations that the client sends again on the new connection. The probe opens no port.
W26-R82 gives C014 a probe at the rung `process`: 57 gated pairs, 296 gaps and 15 planned pairs. Each case starts one peer script on a client and on the native `WebSocket` of Node.js, and compares their `open`, `error` and `close` events. Each peer listens on the loopback address.
W26-R83 gives C015 a probe at the rung `process`: 58 gated pairs, 296 gaps and 14 planned pairs. Each case makes one close with a bad code or reason after the open. The case gives the result, the state and the first end. Each peer listens on the loopback address.
W26-R84 gives C018 a probe at the rung `process`: 59 gated pairs, 296 gaps and 13 planned pairs. Each case gives one stream of frames to a reader of the package and to a reference reader. The reference reader frames by the declared length. The IPC peer of `viem` listens on a local socket.
W26-R85 gives C019 a probe at the rung `process`: 60 gated pairs, 296 gaps and 12 planned pairs. Each case gives a bad frame to a transport of `viem`, and then valid replies. The IPC peer listens on a local socket, and the WebSocket peer listens on the loopback address.
W26-R86 gives C027 a probe at the rung `process`: 61 gated pairs, 296 gaps and 11 planned pairs. Each case gives one value to a client, and a peer parses the request into its fields. Each peer listens on the loopback address.
W26-R87 gives C028 a probe at the rung `process`: 62 gated pairs, 296 gaps and 10 planned pairs. Each case gives a structured value to a client call. A peer reads the value from the request. The HTTP peer listens on the loopback address. The hub peer is a scripted transport in the process.
W26-R88 gives C029 a probe at the rung `process`: 63 gated pairs, 296 gaps and 9 planned pairs. Each case gives one value from the app to a client. A peer checks the packet that the client sends. The MQTT peer listens on TCP, and the Socket.IO peer listens on WebSocket. Each peer uses the loopback address. Two cases publish to `c029/+` and `c029/#`, and `mqtt` 5.17.0 sends the wildcard (F0266). The arm `mqtt-c029` is a patch that refuses such a topic with an error.
W26-R89 gives C030 a probe at the rung `process`: 64 gated pairs, 296 gaps and 8 planned pairs. Each case gives a client one limit of a peer and one call. The peer measures each packet that the client sends. The MQTT peer listens on TCP, the Engine.IO peer on HTTP and the Socket.IO peer on WebSocket. Each peer uses the loopback address.
W26-R90 gives C031 a probe at the rung `process`: 65 gated pairs, 296 gaps and 7 planned pairs. Each case gives a set of requests and a peer that answers them. In a bad case, one reply is missing, has the id null or comes in an odd place. The MQTT peer listens on TCP, the JSON-RPC peer on HTTP and the GraphQL server on WebSocket. Each peer uses the loopback address. The hub peer is a scripted transport in the process.
W26-R91 gives C047 a probe at the rung `process`: 66 gated pairs, 296 gaps and 6 planned pairs. Each case makes one call of a client on one of 2 paths, and a peer records what it gets. The Realtime peer listens on HTTP and WebSocket, the MQTT peer on TCP and the Phoenix peer on HTTP. Each peer uses the loopback address.
W26-R92 gives C049 a probe at the rung `process`: 67 gated pairs, 296 gaps and 5 planned pairs. Each case gives a client one credential and one path. A peer records the credential of each message or request. The Realtime peer listens on WebSocket and the Engine.IO peer on HTTP. Each peer uses the loopback address. The Engine.IO cases use a `fetch` that plays a page with a cookie.
W26-R93 gives C045 a probe at the rung `process`: 68 gated pairs, 296 gaps and 4 planned pairs. Each case starts a client on a fake clock or with fixed random draws. The fake clock records the delay of each timer. Thus no verdict depends on the wall time. The PostgREST peer is a `fetch` in the process.
W26-R94 gives C044 a probe at the rung `process`: 69 gated pairs, 296 gaps and 3 planned pairs. C044 is a security class. Thus each target is a package with a public finding of the class, and the test of the probe starts the gate `publicRunProblems`. Each case starts a client on the fake clock of C045. The Engine.IO peer listens on WebSocket on the loopback address. The viem transports are in the process.
W26-R95 gives C050 a probe at the rung `process`: 70 gated pairs, 296 gaps and 2 planned pairs. C050 is a security class. Thus each target is a package with a public finding of the class, and the test of the probe starts the gate `publicRunProblems`. `sockjs-client` is a browser library. Each case runs in Node with a stub of `location` for a page on `https`. The timers of the client are held, so no request starts.
W26-R96 gives C055 a probe at the rung `process`: 71 gated pairs, 296 gaps and 1 planned pair. The source cases read the test files of 4 upstream commits. The workflow `rig.yml` fetches each commit by its id, with no history and no install. The commit id is the integrity check. Each control is the commit of the fix. The replay cases run a small test file alone with `node --test`. The oracle reads the exit code and the fail count, not the time.

The workflow `rig-suites.yml` has the full oracle of C055 (`src/targets/suite-runs.ts`). It installs the same 4 commits, and adds one failing test to the end of each test file. It runs each file alone, all files in turn, and the files in parallel. A correct suite reports each added failure. In MQTT.js `v5.16.1`, the 5 files of F0123 hide it. The record of each run also lists each test whose result is not the same in the 3 modes. That list is not a gate, because the shared port of F0071 depends on the time of 2 files.
W26-R97 gives C028, C029 and C030 a container arm: 74 gated pairs, 293 gaps and 1 planned pair. At the rung `container`, 19 pairs are gated and 33 are gaps.
W26-R98 gives C027, C031 and C047 a container arm: 77 gated pairs, 290 gaps and 1 planned pair. At the rung `container`, 22 pairs are gated and 30 are gaps.
W26-R99 gives C014, C044 and C049 a container arm: 80 gated pairs, 287 gaps and 1 planned pair. At the rung `container`, 25 pairs are gated and 27 are gaps.
W26-R100 gives C015 and C019 a container arm: 82 gated pairs, 285 gaps and 1 planned pair. At the rung `container`, 27 pairs are gated and 25 are gaps.
W26-R101 gives 12 classes the layer `in-process`, so their 72 higher pairs are infeasible: 296 pairs, 82 gated, 213 gaps and 1 planned. At `container`, 27 pairs are gated and 13 are gaps. Each higher rung has 40 gaps.
W26-R103 gives C022 and C023 a container arm: 84 gated pairs, 211 gaps and 1 planned pair. At `container`, 29 pairs are gated and 11 are gaps.
W26-R104 gives C036 a container arm: 85 gated pairs and 210 gaps. W26-R105 gives C045 the layer `in-process`, so its 6 higher pairs are infeasible. The map has 290 pairs: 85 gated, 204 gaps and 1 planned. At `container`, 30 pairs are gated and 9 are gaps. Each higher rung has 39 gaps.
W26-R106 gives C042 a container arm: 86 gated pairs, 203 gaps and 1 planned pair. At `container`, 31 pairs are gated and 8 are gaps.
W26-R107 gives C043 a container arm: 87 gated pairs, 202 gaps and 1 planned pair. At `container`, 32 pairs are gated and 7 are gaps.
W26-R111 gives C018 a container arm: 88 gated pairs, 201 gaps and 1 planned pair. At `container`, 33 pairs are gated and 6 are gaps.

W26-R112 gives C010 a container arm: 89 gated pairs, 200 gaps and 1 planned pair. At `container`, 34 pairs are gated and 5 are gaps.

W26-R113 gives C005 a container arm: 90 gated pairs, 199 gaps and 1 planned pair. At `container`, 35 pairs are gated and 4 are gaps.

W26-R114 gives C006 a container arm: 91 gated pairs, 198 gaps and 1 planned pair. At `container`, 36 pairs are gated and 3 are gaps.

W26-R115 gives C011 and C012 container arms: 93 gated pairs, 196 gaps and 1 planned pair. At `container`, 38 pairs are gated and 1 is a gap.

W26-R116 gives C002 a probe at the rung `process` and a container arm: 95 gated pairs, 195 gaps and no planned pair. At `process` and at `container`, each pair is gated.

The test `packages/rig/src/probe-map.test.ts` compares the map with the tables `classes`, `class-formats` and `probes` of the catalog. It also compares the coverage with the baseline `docs/probe-baseline.json`. A pair that becomes worse fails the test. A new gap also fails it. When the state of a probe changes, move its class to the other rig in the same change.

To add a rung to a class:

1. Write the target or the workflow that starts the probe of the class at the new rung.
2. Add a rig with the cells of the class at that rung to `docs/probe-map.json`.
3. In `packages/rig`, start `PROBE_BASELINE=update pnpm exec vitest run src/probe-map.test.ts`.
4. Commit the new baseline with the change. Thus the baseline holds the gain.

### The record of the sweep

`docs/class-sweep.json` has one line for each package of the catalog. The line gives the state of each class that applies to the package:

| State | What it means |
| --- | --- |
| `fails` | A target of the package gives a fail that an outcome pin holds. |
| `passes` | The package has a target for the class, and no pin holds a fail. |
| `open` | The package has no target for the class, and no reason. A new target closes the pair. |
| `excluded` | The class cannot occur in the package. `src/sweep-reasons.ts` tells why. |
| `waits` | The class can occur, but the probe needs a thing that the rig does not have. The same file tells what it is. This state is not a result. |
| `held` | The package has no target. The class is a security class, and the package has no public finding of it. |

- A class applies to a package when a protocol of the package has a format of the class. The table `protocolFormats` of the catalog has the formats of each protocol.
- A pass covers only the cases of the target. It does not tell that the package has no fault of the class.
- The test `class-sweep.test.ts` makes the record again and compares it. Start it with `CLASS_SWEEP=update` to write the record.
- `node src/cli.ts rig sweep list --state open --installed` lists the pairs that a new target can close with no new package.
- `rig sweep list --state excluded` gives the reason of each pair. A test refuses a reason that covers no pair.
- The test refuses each `open` pair. Thus a new package, a new class or a new protocol needs a target or a reason for each of its pairs.

W26-R129 gives C051 and C056 a target on each client that the rig installs by its own name:

- C056 loads each entry of the package with `import()` and `require`, in the strict layout and in the flat layout. A missing peer dependency is not a fault, because the package declares it.
- C051 loads the main entry with `WebSocket`, `crypto`, `fetch` or `EventSource` absent. It does not examine the calls of the client.

Two more classes have a target on almost each installed client:

- C052 gives the options or the value of an app to one call of each client (`src/targets/input-options.ts`). It compares the shape of the input before and after the call. Then it gives a frozen input. The targets find F0272 to F0275.
- C054 compiles the declarations of each client that publishes types (`src/targets/declaration-targets.ts`). A client with a browser build also compiles in a project with no types of Node.js. The targets find F0269 to F0271.

W26-R130 gives twelve classes one case on each client of a table:

- `src/targets/http-callers.ts` has one call of each HTTP client, and `src/targets/socket-callers.ts` has one session of each socket client. A new client needs one row.
- `http-sweeps.ts`, `socket-sweeps.ts` and `falsy-codecs.ts` make the targets of each class from the tables. A comment gives the reason for each client that a sweep leaves out.
- `src/probes/sweeps.ts` runs the targets in four lanes, and `src/probes/sweep-known.ts` has the finding of each line that fails. The sweep of C004 has one lane, because it counts the timers of the process.
- `describeSweep` declares the same tests for each sweep: the gate of the security classes, one control and one case for each target, the run and the arm.
- The arms `connect-node-c003`, `signalr-c003`, `protobuf-ts-c003` and `graphql-http-c003` complete the proof of C003. The seven arms of C043 and the arm `arrow-js-c022` prove C043 and C022.
- The arms `protobufjs-1525`, `graphql-http-162` and `protobuf-ts-c039` prove C039. The target of the third arm has its own list, `grpcWebFormTargets`, and `c039.test.ts` starts it (W26-R137).
- The arms `msgpackr-242`, `hls-js-c025` and `protobufjs-c025` prove C025. `c025.test.ts` starts the sweep `field-range`, because an arm names a target of it (W26-R135).
- Five arms prove C004, one for each package with a known finding of the class. Each patch is the public fix, on the source of the release.

W26-R141 closes the rest of the pairs. Each file below is in `src/targets`, and it has the adapters of its cases. The file `cNNN.sweep.test.ts` of a class starts its sweeps:

| File | What it examines | Classes |
| --- | --- | --- |
| `echo-sweeps.ts`, `form-sweeps.ts` | values, escapes and forms of a value that go through a client and come back | C024, C028, C031, C035, C037, C039 |
| `codec-sweeps.ts`, `contract-sweeps.ts` | cuts, ranges and the contract of a codec | C017, C025, C053 |
| `frame-sweeps.ts`, `source-sweeps.ts` | cut frames, regions, reserved values, limits and source streams | C003, C007, C017, C020, C023, C029, C030 |
| `life-sweeps.ts`, `call-life-sweeps.ts`, `reconnect-sweeps.ts`, `retry-sweeps.ts` | the life of a session, a call, a reconnect and a retry | C004, C005, C006, C007, C010 to C014, C016, C045, C046 |
| `amplify-realtime.ts` | the real-time provider of `aws-amplify`, in a worker | 14 classes of a session |
| `status-sweeps.ts`, `header-sweeps.ts`, `option-sweeps.ts`, `falsy-sweeps.ts` | statuses, headers, URL values, credentials and options | C032, C033, C034, C040 to C043, C048, C049 |
| `path-sweeps.ts`, `fallback-sweeps.ts` | the paths and the transports of one client, with the same call | C047 |
| `app-functions.ts` | a function of the app that throws | C003, C009 |

- The file of a sweep does not import the probe module of its class. Thus a change to a sweep starts no arm of the class.
- A fail has a finding when the probe of its class is proven. The sweeps gave F0288 to F0311.
- A fail of a class with no proven probe waits in a row of `docs/ROADMAP.md`. `SWEEP_WAITS` has the rows W26-R131 to W26-R140. When the class is proven, a test fails until each line has its finding.
- `sweep-reasons.ts` gives the reason of each other pair. Where the published code can show a reason, a test reads that code.
- The sweeps of the process rung run in `rig.yml`, and each sweep writes its own report into the artifact. That job runs in three parts, and each part has its own artifact.

### The rung `container`

At the rung `container`, the bytes of each call go across a real container network. A peer whose script is data operates in a second container. Each other peer stays in the test process. A fault proxy of `@mark1russell7/rigor-proxy` operates in a container of a stock Node image. The client connects to the published ports of the container, and the proxy connects to the peer through the gateway of Docker. The proxy splits and delays each reply with the plan of `src/container/plan.ts`. These faults keep each byte and the order of the bytes, so the oracle and the expectations do not change.

- `src/container/start-proxy.ts` starts the proxy. The job `container` of `rig.yml` and the arm jobs of `rig-arms.yml` start it.
- `src/peer-route.ts` reads the route from `RIG_PEER_PORTS`, `RIG_PROXY_PORTS` and `RIG_PROXY_RECORDS`. The two ranges have the same count of ports.
- `startScriptPeer` of the same file starts a peer whose script is data. `rigor-peer` of `@mark1russell7/rigor-testkit` is the program of its container. The test sends the script to the control server, and reads the records of the peer from it.
- `start-proxy.ts` starts that container first. It writes `RIG_SCRIPT_CONTROL` and the ranges of the ports of these peers to `GITHUB_ENV`. With no control server, the peer operates in the test process.
- A peer with code of its own stays in the test process: a ledger, a broker, a SockJS session or a server on TCP. Its script is not data.
- `route.container.test.ts` holds that a peer with a script is not in the test process. The record of the proxy has the address of the container of the peers.
- The route is a list of pairs of ports. A pair is one port of the proxy and one port of a peer. The proxy on the first port connects only to the second port.
- Each peer takes a pair of its own. Thus a request of the client of one peer has no way to a different peer.
- A cell stops its peer at once. A late request of its client finds no listener on the port of its pair, and the proxy ends that connection with the end `error`.
- `src/container/leases.ts` gives the pairs. Each lease is one line of `leases.jsonl` in the records folder, and the place of the line gives the pair.
- Thus the test files and the worker threads of one run take different pairs. A process takes a pair one time only, and it does not take a pair of a live process.
- A pair comes back only after a full cycle of the pairs, and only when the process of its last lease stopped. The clients of that process stopped with it.
- `src/container/route.container.test.ts` is the probe of the route. It makes a late request of one cell during the next cell, and it reads the record of the proxy.
- `src/peer-route.ts` is the one home of the route. `startPeer` starts a scripted server on it. A target with its own server takes its listen address from `peerListen` and the address of its URLs from `peerAddress` or `peerAddressOf`.
- The peer of a worker of a scenario takes its pair in the same way. The runner of the scenarios waits for the end of a worker, so its peer stops before the next scenario.
- The proxy writes the spec and the seeds of its plans, its faults and the summary of each connection to the records folder. The workflow keeps the folder as an artifact.
- Each line of a fault has the port of the proxy. Each line of a connection has the port of the proxy and the port of the peer of its pair.
- `src/container/records.ts` reads the records. A probe counts the connections and the faults before and after its run, because the files hold the lines of each probe.
- The files of the records hold the lines of each probe of a run. Thus the job `container` starts the files of the container arms one after the other.

The container arms are C001, C003, C016, C017, C033 and C034. Their targets are the calls of `@connectrpc/connect-web`. C034 also takes the targets of `@protobuf-ts/grpcweb-transport`. Each arm of these classes on those targets also runs at the rung: `connect-c001`, `connect-c003`, `connect-web-c016`, `connect-es-1901`, `connect-c033` and `connect-web-c034`.

The container arms of C008 and C013 take the targets with a peer in the test process on the route. C008 takes `realtime-js/socket`, `engine.io-client/handshake`, `pusher-js/socket` and `ethers/websocket`. C013 takes `partysocket/ws`, `socket.io-client/namespace`, `engine.io-client/socket` and `realtime-js/client`. Their arms also operate at the rung: `realtime-js-c008`, `engine-io-client-c008`, `pusher-js-c008`, `partysocket-c013`, `socket-io-client-c013`, `engine-io-client-c013` and `realtime-js-c013`. The peer of `engine.io-client/webtransport-streams` is a script in the process of the client, so this target stays at the rung `process`.

The arm `partysocket-c008` stays at the rung `process`. Its URL provider rejects before a connection, so its fault is not on the wire. The C013 targets of `sockjs-client`, `tus-js-client`, `aws-amplify` and `@connectrpc/connect-node` stay at the rung `process`, and the random sequences of C013 stay there too.

The container arm of C004 takes each drain target. The two `httpSend` cases of `realtime-js/timers` call a stub fetch with no socket, so they stay at the rung `process`. The `sockjs-client` targets start the scripted SockJS server with `startPeer`, from the options of `sockServerOptions` of `@wirelab/suite-sockjs`. The arms `realtime-js-c004`, `partysocket-c004`, `sockjs-client-c004`, `pusher-js-c004` and `stompjs-c004` prove C004 at the rung `process`. Each patch is the public fix of the findings.

The container arm of C007 takes `realtime-js/push-buffer` and the WebSocket cases of `viem/subscribe`. These targets stay at the rung `process`:

- `socket.io-client/volatile` has no peer. Its client connects to a port with no server.
- `mqtt/topic-alias` and `mqtt/unset-topic-alias` refuse the alias in the client, before it sends a byte.
- `birpc/on-request` connects its two ends with a channel in the process, with no socket. Thus its one arm, `birpc-39`, stays at the rung `process` too.
- The IPC cases of `viem/subscribe` use an IPC socket.
- `grpc-js/unary-messages` and `connect-node/session` start a server of `node:http2` in the scenario. The route has no HTTP/2 peer.
- The target `graphql-ws/app-functions` (W26-R125). A function of the app fails before the connection opens, so its fault is not on the wire.
- The arms `realtime-js-c007`, `socket-io-client-5622` and `mqtt-2119` (W36-R1) operate at the rung `process`.

The container arm of C032 takes the connect-web calls and the wire targets. The peers of the `mqtt` and `rxjs` targets listen on the route too. The arm `connect-web-c032` also operates at the rung. `mqtt/offline-subscribe` stays at the rung `process`. Its peer cuts the first connection 50 ms after the CONNACK, and the delay of the proxy can move the CONNACK past the cut. `mqtt/suback-partial` and `mqtt/unsuback-failure` are on the route since W26-R52: `rigor-proxy` 0.5.3 gives the bytes of a stream that is not HTTP at once.

The container arms of C020 and C021 take the Arrow IPC targets. At the rung `process`, a worker decodes the bytes from memory. In the container arm, `runDecode` starts a scripted peer with `withBytesPeer` of `src/peer-route.ts` for each input. The worker gives the promise of the `fetch` response to `tableFromIPC`. Thus the async reader of `apache-arrow` reads the body from the socket in the pieces of the proxy. The arms `arrow-js-551` and `arrow-js-552` also operate at the rung.

The container arm of C041 takes the gRPC-web targets of `@connectrpc/connect-web` and `@protobuf-ts/grpcweb-transport`. The peers of the `protobuf-ts` targets start with `startPeer` too. The arm `protobuf-ts-c041` proves the probe on a patch that reads each trailer name in lower case. It also operates at the rung `container`.

The second part of the C041 probe is the merge of request headers. A scripted peer records the request, and each case compares the headers that the peer read. The targets are `rpc()` of `@supabase/postgrest-js` (F0174), and `setHeader()` and the request headers of `graphql-request` (F0180, F0181). The arm `postgrest-js-c041` uses the fix commit upstream. The arm `graphql-request-c041` is a patch. These targets operate only at the rung `process`, because the fault is in the request that the client writes.

The container arms of C037 and C046 take the same gRPC-web targets. C037 sends status messages with percent escapes in the trailer frame and in the headers of a trailers-only response. C046 stalls each response before the headers, after the headers or after the first message. The peer and the proxy keep the connection open, so only the control of the caller ends the call. The arms `protobuf-ts-c037` and `protobuf-ts-c046` also operate at the rung.

The arm `protobuf-ts-c034` also operates at the rung. Its patch closes F0241, F0244 and F0245. It uses the HTTP status table of gRPC. A trailer with no `grpc-status` gives `UNKNOWN`. The other protocol faults give the codes of the gRPC table, and a trailer frame replaces an error status of the headers.

The container arms of C028, C029 and C030 (W26-R97) take the targets whose peers listen on the route since their probes started. Each peer reads the packets or the requests that the client sends. The proxy splits and delays the replies, so the client reads each limit and each answer in pieces.

- C028 takes `postgrest-js/filter` and `postgrest-js/rpc`. The target `signalr/stream-arguments` stays at the rung `process`, because its hub peer is a scripted transport in the process.
- C029 takes `mqtt/publish-fields` and `socket.io-client/recovery-offset`.
- C030 takes `mqtt/connack-limits`, `engine.io-client/max-payload` and `socket.io-client/attachments`.
- No arm of these classes exists.

The container arms of C027, C031 and C047 (W26-R98) also take the targets whose peers listen on the route. A target whose verdict depends on a timer stays at the rung `process`.

- C027 takes `partysocket/room-url`, `tus-js-client/metadata` and `tus-js-client-next/metadata`. C027 is a security class, so the arm also starts the gate `publicRunProblems`. A room with `#` makes a URL that `ws` refuses. That case opens no connection, so the arm does not count it in the connections of the proxy.
- C031 takes `mqtt/packet-identifiers`, `viem@2.58.0/http-batch` and `viem@2.58.1/http-batch`. `graphql-ws/reused-id` stays at the rung `process`. Its verdict depends on a race of an operation of 200 ms and an operation of 600 ms. `@microsoft/signalr/handshake-frame` stays there too, because its hub peer uses sockets in memory.
- C047 takes `realtime-js/broadcast-transports` and `mqtt/topic-alias-qos`. `phoenix/long-poll-serializer` stays at the rung `process`. Its refused path falls back to LongPoll on a timer of 2.5 s.
- No arm of these classes exists.

The container arms of C014, C044 and C049 (W26-R99) take each target with a socket.

- C014 takes each target. The peer of `terminal-peer.ts` listens on `peerListen()`, also in the worker of the `partysocket` runtimes. The `sockjs-client` cases start the scripted SockJS server with `startPeer`. The proxy writes the queued bytes of a reply before it ends the connection to the client. Thus a close frame comes before the end of the TCP connection. The 2 cases that call close() before the inner socket of `partysocket` exists open no connection. Thus the arm does not count them in the connections of the proxy.
- C044 takes `engine.io-client/heartbeat-delay`. C044 is a security class, so the arm also starts the gate `publicRunProblems`. The client reads the handshake on its fake clock, so the delay of the proxy does not change a timer. `socket.io-client/reconnect-delay` stays at the rung `process`, because its manager has no connection. `viem/fallback-rank` stays there too, because its two transports of `custom()` are in the process.
- C049 takes `realtime-js/join-token` and `engine.io-client/fetch-cookie`. `subscribe()` makes the payload of the first join before the socket opens. Thus the delay of the proxy does not change the token. The page `fetch` of the Engine.IO cases sends real requests to a port of the proxy. Each request has the cookie of that origin.
- No arm of these classes exists.

The container arms of C015 and C019 (W26-R100) are security arms. Each arm also starts the gate `publicRunProblems`.

- C015 takes each target. The cases of `rxjs` and `partysocket` use the peer of `terminal-peer.ts`. The `sockjs-client` cases start the scripted SockJS server with `startPeer`. The close frame and the next message of the client go to the peer with no fault.
- C019 takes `viem/ws-resync`. Its peer listens on the route (`openWsPeer` of `escape-peer.ts`). Each request has a timeout of 1 s. The proxy sends a reply at most approximately 30 ms late. Thus each request keeps more than 900 ms. The peer counts its open sockets 200 ms after the last request. The delay of a reply does not change that count.
- `viem/ipc-resync` stays at the rung `process`. Its peer listens on a local IPC socket, not on a TCP port.
- No arm of these classes exists.

The container arms of C022 and C023 (W26-R103) take the Arrow IPC value targets. Here "IPC" is the Arrow IPC format, not a local socket.

- `src/targets/ipc-read.ts` reads the bytes of each case from memory or over the wire. Over the wire, `withBytesPeer` sends the bytes as one HTTP response on the route.
- `tableFromIPC` gets the promise of the `fetch` response. Thus the async reader of `apache-arrow` reads the body in the pieces of the proxy.
- The async stream reader of `apache-arrow` 21.2.0 has the steps of the sync reader. The file reader reads the full body, and then the sync reader decodes it. Thus each verdict at `container` is the verdict at `process`.
- C022 takes `apache-arrow/ipc-endianness`. C022 is a security class, so the arm also starts the gate `publicRunProblems`.
- C023 takes `apache-arrow/ipc-state`. The patch arm `arrow-js-c023` also operates at the rung. Its patch changes the sync and the async readers.

The container arm of C018 (W26-R111) is a security arm, so it also starts the gate `publicRunProblems`. Each case reads one stream of frames from a peer on the route. A cut of a split falls in a frame or between two frames.

- `apache-arrow/stream-frames` reads its stream from `withBytesPeer`, as C022 does. The async stream reader has the branches of the sync reader. Thus it also reads the body of a skipped message as messages.
- `dns-packet/stream-frames` reads its stream from a TCP peer, as a DNS client over TCP does. The reader calls `streamDecode` on each piece of the socket. A null tells it to wait for the next piece.
- The reader of a read in memory and the reader of the socket are one function. A read in memory gives all the bytes in one piece.
- `viem/ipc-frames` stays at the rung `process`. The IPC transport of `viem` calls `connect` of `node:net` with a socket path. No TCP route gets to it.
- The rig job also starts the wire targets at the rung `process`, with the peers on the loopback address.
- No arm of C018 exists.

The container arm of C010 (W26-R112) starts a new target, `sockjs-client/listener-throws`. The probe at the rung `process` starts it too.

- A scripted SockJS server on the route sends a frame with the messages 1, 2 and 3 on `xhr-polling`. The next poll gets the message 4.
- In a bad case, the `onmessage` handler or the first listener throws at the message 1. The DOM `EventTarget` starts each other callback, and the client polls again.
- The client starts the callbacks in the response handler of its HTTP driver. Thus the exception becomes an uncaught exception of Node.
- Each case runs in a worker of `src/scenario-run.ts`. The worker records the exception, so the test runner does not get it.
- `sockjs-client` 1.6.1 stops the rest of the frame, and it does not poll again. It stays open with no close event (F0091).
- The value of a bad case depends on the pieces of the response. In one piece, the receiver gives the message 1 again at the end of the response.
- In several pieces, a local run shows that the response does not end. The verdict is a fail in the two values.
- `partysocket/handler-throws` and `@microsoft/signalr/onclose-throws` stay at the rung `process`. Their fault is in the dispatch of one complete event.
- The arms `partysocket-440`, `sockjs-client-c010` and `signalr-c010` prove C010 (W26-R133). The case of `partysocket` also runs in a worker, because the fix reports the exception as an uncaught exception.

The container arm of C005 (W26-R113) reads the connections of the peer from a connection ledger of `@mark1russell7/rigor-testkit/http`.

- `src/targets/route-socket.ts` starts a peer on the route with a ledger. The ledger records the open and end times, the side that ended each connection and its bytes.
- `routeSockets` has the shape of `memorySockets`. A WebSocket target swaps its peer in memory for a peer on the route with one argument.
- `engine.io-client/fetch-close` gets the switch `fetchCloseTargetOf(via)`. On the route, each reply of the peer closes its connection.
- Thus only a request in flight keeps a connection open. After `close()`, the case gives the connections that stay open after 1.5 s.
- It also gives the connections that open in the next 0.3 s. A control gives 0 and 0.
- `engine.io-client` 6.6.8 gives no abort signal to its requests. Each held request keeps its connection open after `close()` (F0031).
- `@microsoft/signalr/sse-connect` stays at the rung `process`, because Node.js has no `EventSource` for its transport.
- No arm of C005 exists.

The container arm of C006 (W26-R114) starts the cycles of each target on a WebSocket peer of `routeSockets`.

- `graphql-ws/iterate` and `@supabase/realtime-js/connect` get the switches `graphqlWsIterateTargetOf(via)` and `realtimeConnectTargetOf(via)`.
- After each cycle, the case reads the registration count. The ledger gives the connections that stay open after 0.2 s.
- The case gives the growth of the two counts from the first cycle to the last cycle. A control gives 0 and 0.
- The `graphql-ws` peer sends a ping after each cycle, and reads its count after the pong of the client.
- TCP keeps the order of the frames. Thus each `complete` of the cycle came before the pong.
- Each known fail keeps the outcome of the rung `process`: a growth of 19 registrations and no growth of the connections.
- The test pins the text of each outcome, not only the line of the case.
- No arm of C006 exists.

The container arms of C011 and C012 (W26-R115) start each target on a peer on the route. Each target has a switch `via`.

- The `rxjs`, `pusher-js` and `signalr` cases use a WebSocket peer of `routeSockets`. The `mqtt` cases use a broker on a TCP peer of `startRouteTcpPeer`.
- For a loss, the ledger resets the first connection. For a refused connection, the peer refuses an upgrade with the status 403.
- The `WebSocket` of Node.js sends an upgrade request again after a 401. Thus the peer does not use 401.
- Each case keeps the frames of each connection of the peer. It compares the frames of the new connection with the model.
- The `rxjs` cases use the `WebSocket` of the package `ws`. The `WebSocket` of Node.js 24 fires `error` and `close` in `close()` before the open.
- That order hides F0001, because the second subscriber does not exist at the time of the error. The standard puts the events in a later task.
- The `@microsoft/signalr/ack-timer` peer sends its invocation after the first ping. An invocation in the read of the handshake reply gets no sequence id (F0103).
- Each known fail keeps the outcome of the rung `process`. The tests pin the text of each outcome.
- No arm of C011 or C012 exists.

The probe of C002 (W26-R116) decodes documents of a peer with `bson` 7.3.4. C002 is a security class, so each test also starts the gate `publicRunProblems`.

- Each case gives one document with the key `__proto__` or the control key `alice`. The value of `__proto__` is an object or `null`.
- The 4 paths are `EJSON.parse` and `deserialize`, each of a document and of a DBRef. Each path has a control.
- The case gives the own keys and the prototype of the decoded fields. The oracle is `refusedOrExact`: an error is a pass.
- `EJSON.parse` of a DBRef sets the prototype of `DBRef.fields`, and the field is lost (F0253, js-bson#970). The other paths keep an own key.
- Each target has a switch `via`. Over the wire, a TCP peer of `startRouteTcpPeer` writes the document and ends the connection.
- The reader decodes after the end of the stream. Thus a split of the proxy does not change the verdict.
- The rig job also starts the wire targets at the rung `process`, with the peer on the loopback address.
- The tests pin the text of each outcome.
- The arm `js-bson-970` proves the probe. Its base commit gives the two known fails, from memory and over the wire. The commit of js-bson#970 gives no fail.

The session targets of C016 now include six more clients with JSON or text frames. Each peer sends one item, the end and one late item.

- `stompjs/session` ends the session with `unsubscribe()`, `forceDisconnect()` or `deactivate({ force: true })` in the message callback.
- The late frame is in the same WebSocket message, or in a later one. After the two closes, `@stomp/stompjs` 7.5.0 gives the late frame of the same message (F0254).
- A graceful `deactivate()` waits for a receipt, and messages can cross in that time. Thus the target has no case of it.
- The arm `stompjs-c016` has a patch. The patch sets a flag at each close, and the frame handler reads the flag.
- `engine.io-client/session-websocket` gives a message after the packet `close` of the peer. F0035 names this fault, and its primary class is C013.
- The two polling transports of `engine.io-client` drop each late packet of the same payload.
- `phoenix`, `@supabase/realtime-js`, `pusher-js` and `socket.io-client` pass each case.
- A message after `phx_error` is not a case, because a channel joins again after an error.

The probe of C035 now includes the string encoders of `msgpackr`, `bson`, `@bufbuild/protobuf` and `viem`. Each encoder passes at each length. `ethers` 6.17.0 has no target: an open issue already names its lone low surrogate (ethers #5223).

The catalog gives C037 the formats `text-document` and `url-and-headers`. The probe of C037 reads the percent escapes of the `grpc-message` header, and these bytes are on the wire.

C054 examines types, so it is a code class, only at the rung `process`.

To give a probe a container arm:

1. Make the targets of the class start their peer with `startPeer` of `src/peer-route.ts`. A target with its own server listens on `peerListen()` and gives the URL of `peerAddressOf(server)`. A decode target reads its input over the wire when its probe gives `"wire"` to `runDecodeProbe`. A value target of `apache-arrow` reads it over the wire with `columnLine` of `src/targets/ipc-read.ts`.
2. Write `src/probes/<class>.container.test.ts`. Import the probe and its expectations from the probe module. Do not copy the oracle.
3. Add the class to the rig `wirelab.probes-container` of `docs/probe-map.json`, and update the baseline.
4. Give each arm of the class with a target on the route the field `"rungs": ["container"]` in `src/arms.json`. Then its base build fails at the rung `container` too, and its fix passes.

The test `probe-map.test.ts` holds this rule: the rig `wirelab.probes-container` has exactly the classes with a file `src/probes/<class>.container.test.ts`. Each of these classes has a written or proven probe. Each arm with the rung `container` proves one of these classes.

### The rung `kind`

At the rung `kind`, a Kubernetes cluster is between the client and the peer. The labs home `@mark1russell7/kind` makes the cluster: one control plane, one worker, kube-proxy in the mode `iptables` and the CNI `kindnet`. The rig has no kind config of its own.

#### What the rung adds

The rung `container` gives a real socket and a proxy that splits and delays the bytes. The rung `kind` adds the parts of Kubernetes that a client meets in production:

- The rules of kube-proxy between the client and the proxy. A Service sends each new connection to a ready pod. A Service with no ready pod refuses each connection.
- The lifecycle of a pod. A deletion stops the process, and the ReplicaSet starts a new pod with a new address. The new pod gets connections only after its readiness probe passes.
- The address translation of kube-proxy and of `kindnet`. The pod reaches the peer through the gateway of the Docker network of the cluster.

Thus a cut at this rung is not a reset from the peer. It is the end of the pod that holds the connection, then failed tries, then a connection to a different pod. A try in the gap gets a refusal, or no answer when its packets go to the address of the deleted pod.

#### Which classes gain most

The classes about the state of a client across a lost connection gain most: C012, C011, C013 and C005. Their cut at `container` comes from the ledger of the peer. At `kind`, the cut comes from the cluster, and the client goes through refused tries before it connects again. A class whose verdict reads only the bytes of one connection gains little. Its verdict at `kind` is its verdict at `container`.

C046 gains from a different fault: a pod that goes away with no close. That fault needs the network namespace of the pod (`openKindLab` of `@mark1russell7/kind`), and the lab image of the labs home. It is a later step (W26-R120).

#### The shape of an arm

- `src/kind/start-cluster.ts` makes the cluster. It builds the image of the proxy with `imageOf` of `@mark1russell7/harness` and copies it into each node. The job `kind` of `rig.yml` starts it.
- `src/kind/context.ts` writes the build context of the image. It holds `fault-proxy.ts`, `plan.ts` and `ports.ts` of the rung `container`. It also holds the packages that they import, from the install of the workspace. The base is the Node image of the rung `container`, at its digest. The harness leaves each folder `node_modules` out of a build context. Thus the packages go into the folder `vendor`, and the Dockerfile copies them to `node_modules`.
- `src/kind/objects.ts` gives the Deployment and the Service of the proxy. The Service is of type NodePort, and each node port is a proxy port of the route. Thus the route of the rung `container` stays the same: `RIG_PROXY_HOST` is the address of the worker.
- The pod has one more pair of ports than the route. The readiness probe connects to that pair. Thus it does not reach the peer of a case.
- The pod shares one process namespace. Thus the pause container is process 1, and `node` stops at the signal TERM. A deletion closes each connection of the pod at once.
- `src/kind/route.ts` reads `RIG_RUNG`, `RIG_KIND_KUBECTL` and `RIG_KIND_KUBECONFIG`. Its cut deletes the pod that serves, and records the name of the pod.
- A target takes the cut of the rung where it ends a connection. In `src/targets/reconnect-state.ts`, `dropOnRoute` calls the cut in place of the reset of the ledger or the close of the peer.
- A new pod starts in each case with a cut. Thus the time limits of the C012 cases are longer at this rung: 60 s for a case and 45 s for the mark. The first green run of the arm took 213 s, and 288 s with each wire target.
- An arm is the file `src/probes/<class>.kind.test.ts`. It takes the known fails and the outcomes of the rung `container` for its targets. The test holds that they are the same.
- A known fail can pass at this rung, when a real deletion of a pod removes its cause. Then the arm pins the outcome of the pass, with the reason.
- An arm also reads the record of the cuts. Each case with a loss deleted one pod, and each cut deleted a different pod. The pod that serves at the end is a new pod.
- The job `kind` keeps the report and the manifest of the cluster. It also keeps the state of the pods and the Service, the events and the log of the proxy.

#### The arm of C012

W26-R117 gives C012 a kind arm. The targets are `mqtt/resend-flags` and `mqtt/session-state`. The 4 known fails of F0085 and F0086 come again with the outcomes of the rung `container`, and each control passes. With `mqtt` 5.17.0, only the case with Clean Start 1 (F0086) is a known fail. The other 3 cases pass.

The map has 290 pairs: 96 gated, 194 gaps and no planned pair. At `kind`, 1 pair is gated and 38 are gaps.

W26-R118 gives the arm the WebSocket targets of `rxjs`, `pusher-js` and `@microsoft/signalr`. Thus the arm takes each wire target of C012. The 8 known fails come again with the outcomes of the rung `container`, and each control passes.

- A cut ends the first connection of each case with a loss. The switch of the `rxjs` streams and the cases of `rxjs/websocket-buffer` have no loss. A refused upgrade of the peer fails the first try of the buffer case.
- A client at this rung needs a retry that survives the gap. The `rxjs` streams use `retry()` with no count, in place of `retry(1)`. A retry subscribes again at once, as before, so F0010 comes again.
- A try of `ws` in the gap can get no answer. Thus the `rxjs` sockets have a handshake limit of 5 s at this rung.
- A `pusher-js` client gets the code 1006 in place of 4200. It tries again after 1 s. After a failed try, its strategy waits 15 s.
- The stateful reconnect of `@microsoft/signalr` tries at once in the gap and fails. Thus the peer does not refuse an upgrade at this rung.
- The automatic reconnect of `@microsoft/signalr` tries each 250 ms until a new pod is ready, in place of one try at once.
- The new connection of each case is the last socket of the client. The tries in the gap do not get to the peer.

The map counts do not change.

#### The arms of C011 and C013

W26-R119 gives C011 and C013 a kind arm each. The targets are the targets of the rung `container`.

- The `pusher-js` cases of C011 cut the first connection. The `rxjs` and `@microsoft/signalr` cases end it with a call of the app, so they have no cut.
- F0001 and F0110 come again with the outcomes of the rung `container`, and each control passes.
- F0079 does not come again. It needs a connection that opens during the retry wait of 1 s. At this rung, no pod serves in that wait, so `connect()` fails. The retry timer then stops the try, and has no new connection to close. The arm pins the pass.
- The backoff cell of `partysocket/ws` in C013 cuts the first connection. It waits until a new pod serves the route, then calls `reconnect()` in the backoff wait of 10 s. F0048 comes again.
- A route serves again after three states in order (`untilRouteServes` of `src/kind/route.ts`). One pod is ready and Kubernetes does not delete it. The Service has the address of that pod only. A TCP connection to the proxy port opens. The connection sends no byte, so the peer gets no upgrade.
- The other cells of C013 have no loss of a connection, so they have no cut. Their known fails come again with the observations of the rung `container`.
- Each arm waits for a route that serves before its first case, in the same way.

The first green run took 36 s for C011 and 17 s for C013. The job `kind` took 7 min with the 3 arms, so the arms stay in one job.

The map has 290 pairs: 98 gated, 192 gaps and no planned pair. At `kind`, 3 pairs are gated and 36 are gaps.

#### The arms of the other classes

W26-R143 gives each other class of the rung `container` a kind arm. The fault of these classes is in the bytes of the peer, or in a call of the client. Thus these arms make no cut.

- The file of the kind arm imports the container arm. The probe, its healthy controls, its known fails and its targets are the same.
- The client connects to a node port. kube-proxy sends the connection to the pod of the proxy. The proxy connects to the peer through a Service, or through the gateway of the cluster.
- `peerObjects` of `src/kind/objects.ts` gives the pod of the peers with a script. The proxy gets the address of its Service, and not its name, so no case waits for the DNS.
- The records of the proxy are in its pod. `src/container/records.ts` reads their counts with kubectl.
- `holdKindArm` of `src/kind/arm.test-kit.ts` waits for a route that serves. After the probe, it holds that the same pod served each case.
- The report of a kind arm takes the outcome pins of the rung `container` (`pinsAtRung`). An outcome that changes in the cluster fails the gate.

These arms show that each verdict stays the same across the address translation and the pods of a cluster. They add no fault of the cluster itself. For such a fault, a class needs a cut, as C011, C012 and C013 have. The row W26-R120 has the next one: a pod that goes away with no close.

The map has 290 pairs: 134 gated, 156 gaps and no planned pair. At `kind`, 39 pairs are gated and no gap is left. The 156 gaps are at `fabric`, `vm`, `vendor` and `hardware`, 39 at each. `rig map counts` gives these counts.

#### The limit of each cell

A cell is one run of one target. A cell can wait for an event that never comes. In CI run 52602371389, the kind arm of C013 waited 600 s with no output. At the rungs `container` and `kind`, `limitCell` of `src/cell-limit.ts` ends such a cell first:

- Each runner starts its cells with `limitCell`. A test reads the runners and the arms, and refuses a cell with no limit.
- The limit is 45 s. The longest whole arm with no cut took 36.2 s in three CI runs. A cell of C011, C012 or C013 at `kind` has 75 s, because it waits for a new pod.
- A scenario in a worker has 25 s. Only the worker knows its own sockets.
- The error names the cell, and the last event of the client, the peer and the pod. `src/route-events.ts` keeps these events.
- The error stops the arm. There is no second try.

A cut can lose the close of a connection. The network of the pod can go before the last packet arrives, and then no host sends it again. A client that sends no data waits for ever. Thus `cutProxyPod` waits for the end of the pod. It then resets each connection from before the cut that did not close, at the client and at the peer. The span `rig.check pod-cut` has the count of these connections.

`src/kind/cut.test.ts` makes this bad order each time, with a relay in the place of the proxy. A client that waits with no reset is a fault class of its own, and the row W26-R120 has its probe.

#### The records of the cluster

Before these records, a cell with no result did not tell the state of its pods. Now each kind arm writes the file `rig-c0<id>-cluster-kind.json`, and the artifact of the job `kind` keeps it. The name of an arm with no class id starts with `rig-c000-`, for example `rig-c000-fleet-cluster-kind.json`.

- `limitCell` adds one record at the end of each cell, and at each failure. The arms and the server group add one when their start fails.
- A record has each pod with its conditions, its address and the state of its container. It has the addresses of each Service and the new events. It tells for each image if the node had it, and the time of a pull.
- A record has the time of each wait for the route, and the time that the read of the cluster took.
- A record of a failure also has the journal of the kubelet and of containerd of each node, for the time of the cell.
- A fault of the read does not change the result of a cell. The record then has the text of the error.
- The first run with the records (52676124761) has 612 records in 41 files, and each cell gave a result. The reads took 56 s of the 11 minutes of the job. The longest read took 167 ms.

`src/kind/cluster-state.ts` makes the state from one answer of `kubectl get --output json`, with no process. `src/kind/cluster-record.ts` writes the file. The command `rig cluster records <folder>` reads the files of downloaded runs. It gives each cell with no result, the state of the pods at that time and the longest times.

An arm that stops early writes no record for its other cells. Thus the command also reads the test report of each run, `rig-kind-report.json`. A run is complete when its tests passed and no record has a failure. The command counts the last complete runs in a row. Put each run in a folder with the id of the run as its name. A run folder with no records is a run that is not complete.

#### Two failures of the job

The last 30 runs of the job before 2026-12-30 have 27 green runs and 3 red runs, from the list of the jobs on GitHub. The red run 52501308040 found a true fault of its change. The run 52648080109 has two failures: one cell of C013, and the start of the server group. The run 52602371389 has one failure: C013 gave no result in 600 s, and its log has no state of the cluster.

The table has these three failures. The proof is the log of each job.

| Cause | Failures | What the log tells |
| --- | ---: | --- |
| The pull of an image | 0 | In run 52648080109, each event tells that the image was on the node. |
| A pod that waits for memory | 0 | In run 52648080109, no event tells of a pod without a node or of a lack of memory. |
| A probe of Kubernetes that is too early | 0 | A readiness probe failed one time for a new pod, and the pod was ready after it. |
| A wait of the rig that ended too early | 1 | Three cells of C013 took 3.2 s, and each one has a pause of 1 s. Thus the wait for the new pod took less than 0.2 s. The next cell got no answer. |
| A pod with an address and no container for 30 s | 1 | One pod of the server group was in the state `ContainerCreating` at the limit of 25 s. Its two siblings started at once. |
| A wait of a cell with no limit, after the cut | 1 | The log of run 52602371389 names no cell. Its events show the new pod of the cut, so the first two cells of C013 ended. |

The wait ended too early because the old pod still listened. A pod that stops closes its connections first, and its port some milliseconds later. A TCP connection in that time opens, and it tells nothing about the new pod. Thus the wait now reads the state of the pods and of the Service. In run 52676124761, the wait after the cut took 2.4 s. The limit of the wait is 8 s, as before.

The next cell of `socket.io-client` then waited for ever, because it did not listen for `connect_error`. Now a failed connection ends the cell with its error.

In run 52602371389, the cell with no result is the third cell of C013 or a later one. The code of that run had two waits with no limit there:

- The third cell waited for the close of its connection after the cut. A cut can lose that close.
- The next cells of `socket.io-client` waited for a connection, as in run 52648080109.

The records of the run cannot tell which wait it was. Each of the two has its repair: `cutProxyPod` resets a connection that did not close, and a failed connection ends the cell. For each other wait, `limitCell` ends the cell and names it.

The cause of the late pod of the server group is open, but two facts show where the 30 s went:

- The node gives the addresses of the pods in order. In each of 23 later runs, the three pods of the group have the addresses 21, 22 and 23 of the node. The late pod had 21, and its siblings had 22 and 23. The source is the file `events.txt` of the artifact `rig-kind` of run 52648080109. The readiness probe of each pod has its address there. The state of the pod at the limit has no address, because Kubernetes writes the address after the sandbox is complete. Thus the late pod got its address first.
- At the limit of 25 s, the condition `PodReadyToStartContainers` of the late pod was `False`. Thus the node did not complete the sandbox of the pod at that time. The events have no failed sandbox and no failed mount.

The limit of the server group stays at 25 s. In the 23 runs, each of its pods started in 1 s or less. The row W26-R152 keeps the open cause. The first record of such a failure has the journal of the node, and the second one tells when the pod started.

#### The proof of 20 runs in a row

The proof has 23 complete runs of the job `kind rung` in a row, from 52773645824 (2026-12-30) to 53138645825 (2027-01-01). All of them have the repair. A newer push stopped the run before them, 52772166592. Each of the 23 runs has 612 records in 41 files. The tests of the job passed in each run. The run 53110573806 is red because of the job `suite 3`, not because of this job. `rig cluster records` gives no cell with no result, and it counts 23 complete runs of 23. The longest wait for the route was 2.6 s, and the slowest start of a pod was 2 s.

#### The fleet

Some protocols keep the session in the memory of one server. A client of Socket.IO on HTTP long-polling then needs a balancer that sends each request of a session to the same server. The folder `src/fleet` has the checks of `socket.io-client` against three servers with no shared store:

- With affinity, a polling session stays on one server, and each message arrives one time.
- With no affinity, a polling request gets to a different server. The server answers "Session ID unknown", and the session ends.
- A WebSocket session needs no affinity, because it is one connection.
- After its server stops, the client opens a new session on a different server. It sends each message of the gap one time.

`fleet.test.ts` starts the servers as processes behind a TCP balancer, so it operates on each computer. `fleet.kind.test.ts` starts the same checks at the rung `kind`. There the servers are pods of a Deployment. One Service has the session affinity `ClientIP`, and the second Service has none. A deletion of a pod stops a server. The pods use the image of the fault proxy, and a ConfigMap holds the file of the server.

The fleet has no class of the catalog, so it is not in `docs/probe-map.json`.

#### A new class

To add a class at the rung `kind`:

1. Does a target of the class end a connection? Give it the cut of the rung at that place.
2. Write `src/probes/<class>.kind.test.ts`. A class with no cut imports its container arm and calls `holdKindArm`. A class with a cut imports the probe, its known fails and its outcomes from the probe module. Do not copy the oracle.
3. Add the class to the rig `wirelab.probes-kind` of `docs/probe-map.json`, and update the baseline.

The test `probe-map.test.ts` holds this rule: the rig `wirelab.probes-kind` has exactly the classes with a file `src/probes/<class>.kind.test.ts`. Each of these classes is at the rung `container` too.

### The rung `fabric`

W26-R147 adds the rung `fabric`. The client and the peers are at the two ends of a leaf and spine fabric. The fabric has four routers of FRRouting under containerlab, with eBGP and BFD. The topology, the configuration of the routers and the readiness rule come from `@mark1russell7/harness`.

The bytes of a reply go through these parts, in this order:

1. The peer. A peer with a script operates in the far container. For a peer in the test process, a relay in the far container brings its bytes.
2. The router `leaf2`, then the router `spine1` or `spine2`, then the router `leaf1`.
3. The fault proxy in the network of the near container. It splits and delays the bytes.
4. The client in the test process.

#### No copy of a probe

The rung has no file for each class. The test `src/fabric/fabric.container.test.ts` starts the fabric. It then starts the file `src/probes/<class>.container.test.ts` of each class in a test run of its own. That run has the configuration `src/fabric/vitest-config.test-kit.ts`, which only gives each arm a route across the fabric. The probe, its controls, its known fails and its outcome pins are the ones of the rung `container`.

The arms operate on four lanes at the same time. A lane is one fault proxy with its own ports and its own records. Thus the count of the records of an arm stays correct.

#### The proof of each class

`checkArms` of `src/fabric/arms.ts` reads the records of the run. A class with one of these problems fails:

| Problem | What it tells |
| --- | --- |
| `no-run` | No case of the arm passed. |
| `failed-case` | A case of the arm failed. |
| `no-planted-bug` | The probe did not find the known bug of its class in the pinned release. |
| `not-quiet` | The probe has no result where it was quiet on correct code. |
| `no-crossing` | No connection brought bytes from the far end of the fabric. |
| `around-the-route` | The route of a lane named a peer that is not at the far end. |

A proxy records the address of its target, and not the path of the packets. Thus the start of the rung also reads the path from the kernel of each end. It stops when a path is not on the interface of the fabric.

Two more cases examine the fabric itself. One case compares the bytes of the connections with the counter of the port of `leaf1`. The last case drops each packet in `spine1` while a response is open. At that time, `spine1` is the only path. BFD finds the loss, the routes go to `spine2`, and the response arrives complete.

The record `fabric/arms.json` of the artifact `rig-container` has the numbers of each class. `rig fabric check` reads the same folder again.

In CI run 52722748613, each of the 39 classes gave its proof. The probes found their known bugs in 252 results and were quiet in 333 results. The arms made 675 connections across the fabric. The counter of `leaf1` had 11,489,692 bytes, and the records of the proxies had 10,690,862 bytes. The arms took 62 s, and the rung added 96 s to its job.

These arms show that each verdict stays the same across four routers. They add no fault of a router to a probe. The last case only shows that the rung can make such a fault.

### The rung `vm`

W26-R149 adds the code of the rung `vm`. The client, the fault proxies and the peers operate in a guest of QEMU with a kernel of its own. The guest comes from the network labs. Their reusable workflow `vm-run.yml` builds the pinned kernel and starts one command in the guest. This rig gives only that command: `rig vm run`.

In the guest, the two ends are two containers on a bridge. They are the same containers as at the rung `fabric` (`src/fabric/nodes.ts`), and the arms are the container arms of each class. Thus no probe has a copy.

The command writes the record of the run to a folder, and `rig vm check` reads that folder again. Each class gives the same proof as at the rung `fabric`. The run also fails with one of these problems:

| Problem | What it tells |
| --- | --- |
| `no-facts` | The run has no file `vm.json`, because it stopped before its end. |
| `no-guest` | The machine of the run is not a guest of QEMU. |
| `uncounted-bytes` | The counter of the kernel has no more bytes than the records of the proxies. |
| `failed-run` | The test run of the arms failed or passed its limit. |

The job `container rung` starts the same route on the runner with two classes (`src/vm/vm.container.test.ts`). The record of that run must have the problem `no-guest` and no other problem. Thus a run on a runner cannot count as a proof of this rung.

No workflow starts the command in a guest yet, so the 39 pairs of this rung are planned and not gated. The patch `notes/rig-vm-job.patch` adds the job to `rig.yml` and makes the pairs gated. A test fails when the patch does not apply. `probe-map.test.ts` refuses a gated rig with no job, and a planned rig with a job.

These arms have no fault of a kernel. They show that each verdict stays the same on a second kernel.

#### The pairs that cannot exist

A pair cannot exist when the rung has no layer for the class. The list `absent` of `docs/probe-map.json` gives the reason of each such pair. The 17 classes with the trait `code` or `in-process` have 102 such pairs. The test of the map refuses a pair with no reason, an empty reason, and a reason for a pair that exists.

#### The order of the gaps

`rig map gaps` sorts the gaps with a query. The class with the most findings in the catalog comes first. For one class, the rung with the lowest price of one run comes first. `src/rung-prices.ts` has the price of each rung, with its CI run. A rung with no run has no price, and it comes last.

The map has 290 pairs: 173 gated, 39 planned and 78 gaps. The planned pairs are at `vm`. The gaps are at `vendor` and `hardware`, 39 at each.

A new class with a container arm is at the rungs `fabric` and `vm` with no more code. Add the class to the rigs `wirelab.probes-fabric` and `wirelab.probes-vm`, and update the baseline. The test of the map refuses a container arm that the rig does not have.
