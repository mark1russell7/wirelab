# @wirelab/rig

The bug-class rig of wirelab. Each finding of the catalog is an instance of a bug class. A probe of the class finds the same fault again, and each permutation of it, in each package of the formats of the class. `docs/W26-RIG.md` gives the design.

## The parts

| Part | File | What it does |
| --- | --- | --- |
| The adapter of format 1 | `src/cuts.ts` | It cuts a valid stream of length-prefixed frames at one point inside one frame. A frame can give the fields of its prefix, and a cut goes to each field boundary. |
| The outcomes and the oracles | `src/outcome.ts` | It records the outcome of one call: a value, an error or a timeout. An oracle gives a verdict for each outcome. |
| The matrix | `src/matrix.ts` | It reads the dimensions of a class from the catalog and makes the rows of the matrix. |
| The targets | `src/targets/` | A target is one client of one package at one version. It gives a valid stream and the outcome of a call on bytes. |
| The probes | `src/probes/` | A probe examines each row of the matrix of its class on each target. |

## The probe C017

C017 is the class "a stream cut inside a length prefix or a header ends with no error". The probe cuts a valid stream at each place and each cut of the catalog. The oracle `errorOnCut` gives these verdicts:

- An error is a pass.
- A value is a fail.
- A timeout is inconclusive, because a hang is the class C007.

The targets are three calls of `@connectrpc/connect-web` 2.3.0: a Connect server stream, a gRPC-web server stream and a gRPC-web unary call. The scripted server of `@mark1russell7/rigor-testkit` sends each cut stream as the body of one response.

The target of `apache-arrow` 21.2.0 is `tableFromIPC` on an Arrow IPC stream of one schema and two record batches. Each message is one frame with a prefix of 8 bytes.

The target of `@aws-sdk/client-s3` 3.1175.0 is the event stream of `SelectObjectContentCommand`, with `@smithy/core` 3.41.0. A local request handler gives the bytes. Each event message is one frame with a prefix of 4 bytes: its total length.

The probe also has an arm at the rung `container`, `src/probes/c017.container.test.ts`. The job `container` of `rig.yml` starts a fault proxy in a Docker container. The proxy splits and delays each reply of the connect-web targets on a real socket. The arm expects the same fails as the rung `process`.

The probes C016 and C034 also have an arm at the rung `container`: `src/probes/c016.container.test.ts` and `src/probes/c034.container.test.ts`. The C016 arm sends the frames after the end marker of each connect-web stream through the proxy. The C034 arm sends the error bodies and the streams with no end marker of the connect-web calls through the proxy.

At the rung `process`, the session targets of C016 keep a connection open and end it in two ways. One end is a call of the client in its message listener, for example `unsubscribe()`. The other end is the end message of the peer. Then the peer sends one more item, and the client drops it. The targets of `@stomp/stompjs`, `engine.io-client`, `phoenix`, `@supabase/realtime-js`, `pusher-js` and `socket.io-client` use the record of `src/targets/session-record.ts`.

The reply probes C001, C003 and C033 also have an arm at the rung `container`. Each arm sends the error parts of the connect-web replies through the proxy. C001 sends code strings, C003 sends status messages with a bad escape, and C033 sends the status 13 with details of the code 0. `src/probes/reply-container.ts` holds their shared check of the controls.

At the rung `container`, each peer takes a pair of ports of its own. A pair is a port of the proxy and the one port that it connects to. Thus the traffic of one cell does not come to the peer of a different cell. The probe `src/container/route.container.test.ts` holds this rule. It makes a late request of one cell during the next cell, and it reads the record of the proxy.

The probes C008 and C013 also have an arm at the rung `container`. Their targets start their own WebSocket and HTTP peers. Each peer takes its listen address from `peerListen` and the address of its URLs from `peerAddress` of `src/peer-route.ts`. The C008 arm sends the malformed frames of the escape targets through the proxy. The C013 arm sends the upgrades, frames and polls of the lifecycle cells through the proxy.

The probe C008 also has browser targets, in `src/targets/escape-browser-targets.ts`. The test `src/probes/c008.browser.test.ts` starts them with the browser of the computer. Each scenario opens a page of a local server (`src/targets/escape-page.ts`). The page loads the client from its installed package, records each escape, and sends a report. A computer with no browser skips the run, but a CI runner with no browser fails it.

The probes C004, C007 and C032 also have an arm at the rung `container`. The C004 arm sends the drain scenarios through the proxy, also the scenarios of the scripted SockJS server. The C007 arm sends the WebSocket settle scenarios of `realtime-js` and `viem`. The C032 arm sends the trailers-only responses of connect-web and the replies of the wire targets of `rxjs`, `socket.io-client` and `mqtt`. Only `mqtt/offline-subscribe` stays at the rung `process`.

The probes C020, C021 and C041 also have an arm at the rung `container`. The C020 and C021 arms send each Arrow IPC input as the body of an HTTP response through the proxy. The decoder reads the response with `tableFromIPC`. The C041 arm sends the gRPC-web trailer frames with mixed-case names to `connect-web` and `protobuf-ts`.

The probes C037 and C046 also have an arm at the rung `container`. The C037 arm sends status messages with percent escapes to `connect-web` and `protobuf-ts`. The C046 arm sends responses that stall on a connection that stays open.

The probes C028, C029 and C030 also have an arm at the rung `container`. The C028 arm sends the PostgREST requests of `postgrest-js` through the proxy. The C029 and C030 arms send the packets of the `mqtt` and Socket.IO clients through the proxy. The C030 arm also sends the posts of `engine.io-client`.

The probes C027, C031 and C047 also have an arm at the rung `container`. The C027 arm sends the requests of `partysocket` and `tus-js-client` through the proxy. The C031 arm sends the packets of `mqtt` and the batches of `viem`. The C047 arm sends the broadcasts of `realtime-js` and the Topic Alias packets of `mqtt`.

The probes C014, C044 and C049 also have an arm at the rung `container`. The C014 arm sends the terminal events of `rxjs`, `partysocket` and `sockjs-client` through the proxy. The C044 arm sends the heartbeat handshake of `engine.io-client`. The C049 arm sends the first join of `realtime-js` and the Fetch requests of `engine.io-client`.

The probes C015 and C019 also have an arm at the rung `container`. The C015 arm sends the close calls of `rxjs`, `partysocket` and `sockjs-client` through the proxy. The C019 arm sends the WebSocket transport of `viem`.

The probes C022 and C023 also have an arm at the rung `container`. Each arm sends each Arrow IPC stream or file as the body of an HTTP response through the proxy. The reader reads the response with `tableFromIPC`. The C022 arm sends big-endian inputs. The C023 arm sends inputs with a bad dictionary or schema.

The probe C036 also has an arm at the rung `container`. A hub connection of `@microsoft/signalr` reads its handshake response from a WebSocket peer through the proxy. Each cut of a split of the plan is inside a UTF-8 sequence of the response. The `ethers` target stays at the rung `process`, because no transport of `ethers` decodes with `Utf8ErrorFuncs.replace`.

The probe C042 also has an arm at the rung `container`. Each case starts a peer on the route, and the client sends its requests to it through the proxy. The peer records the method and the target of each request, or the target of the upgrade request of `partysocket`. The arms `aws4fetch-90` and `aws4fetch-91` also operate at the rung.

The probe C043 also has an arm at the rung `container`. Each case starts a peer on the route, and the client connects to it through the proxy. A `Manager` of `socket.io-client` loses a real connection, and the test reads if it connects again. The two delay options of the manager stay at the rung `process`, because their verdict reads only a scheduled delay. The other targets read their replies and frames from the peer.

The probe C018 also has an arm at the rung `container`. Each case reads one stream of frames from a peer through the proxy. The Arrow IPC stream comes as the body of an HTTP response. The DNS messages come from a TCP peer. The reader calls `streamDecode` on each piece of the socket. `viem/ipc-frames` stays at the rung `process`, because the IPC transport of `viem` connects only to a socket path.

The probe C010 also has a target on a peer: `sockjs-client` on `xhr-polling`. A frame has three messages, and one callback throws at the first message. The client does not start the other callbacks, and it does not poll again (F0091). The rig starts each case in a worker that records the uncaught exception. The arm at the rung `container` starts only this target.

The probe C005 also has an arm at the rung `container`. `engine.io-client` with the transport `Fetch` closes on a peer on the route. A connection ledger of `@mark1russell7/rigor-testkit/http` gives the connections that stay open after `close()`, and the connections that open later. `src/targets/route-socket.ts` has the peers on the route with a ledger. `routeSockets` has the shape of `memorySockets`.

The probe C006 also has an arm at the rung `container`. `graphql-ws` and `@supabase/realtime-js` start 20 cycles on a WebSocket peer of `routeSockets`. After each cycle, the case reads the registration count and the open connections of the ledger.

The probes C011 and C012 also have arms at the rung `container`. The ledger ends the first connection of each client, and the case reads the second connection. `startRouteTcpPeer` gives the TCP peer of the `mqtt` broker. The option `refuse` of `routeSockets` fails an upgrade.

## The probe C003

C003 is the class "the error that the caller gets is not the real cause". A cause target makes one failure of a client in two forms:

- The reference is a form that the client reports with its real cause.
- The trigger is the form of the finding.

The oracle `sameCause` compares the kind of the two outcomes, and the class and the code of an error. It does not compare the message. The cause targets are `rxjs` (F0002), `mqtt` (F0117 and F0122), `bson` (F0165) and `graphql-request` (F0182). The reply cases of C003 examine `@connectrpc/connect-web`.

`deadline-race.ts` has the race of a deadline and a reset of the server, for `@connectrpc/connect-node` (F0256) and `@grpc/grpc-js` (F0257). At its deadline, a gRPC server resets the stream with `CANCEL`. The probe gives that reset to the client in 5 fixed orders:

| Order | Code | Right |
| --- | --- | --- |
| No reset | `DeadlineExceeded` | yes |
| A reset 200 ms after the deadline | `DeadlineExceeded` | yes |
| A reset 200 ms before the deadline | `Canceled` | yes |
| The two are due, and the event loop is in its timers phase first | `DeadlineExceeded` | yes |
| The two are due, and the event loop reads the socket first | `Canceled` | no |

The last order occurs on a loaded computer: a task of the poll phase stops the event loop across the deadline.

## The probe C032

C032 is the class "the result reported to the caller differs from what happened on the wire". The reply cases examine the trailers of `@connectrpc/connect-web`. A wire target examines one call of another client:

- The target gives the outcome of the call and the packets that the peer got.
- The rule of the protocol for the reply of the peer gives the expected kind of the outcome and the packets.

The oracle `wireVerdict` compares the kind and the packets in order. The reference of each target is a control. `mqtt` 5.17.0 passes the triggers of F0115 and F0121, so they are in `FIXED_FAILS` (`src/probes/fixed-fails.ts`). The wire targets are `mqtt` (F0115, F0120 and F0121), `rxjs` (F0004) and `socket.io-client` (F0064).

## The arms

A proven probe passes on the fixed version of each instance. When no fixed version is released, an arm builds the package from a commit. `src/arms.json` gives each arm: the repository, its base commit, the fix, the build command and the folders to copy. The fix is a commit, or a patch in the folder `arms` when no fix commit is public. An arm names each target that uses the package.

- The arm `base` builds the base commit. The probe must find the fault again. Thus the build alone does not change the result.
- The arm `fixed` builds the commit of the fix. The probe must find no fault.
- The workflow `rig-arms.yml` starts each arm in its own job, only for a pull request. The job puts the build in place of each installed release of the package.
- The workflow starts only the arms that the change can reach. Its plan starts for each path that can reach an arm (`startPaths`), for example the code of the catalog or the root `package.json`. `src/arm-reach.ts` follows the imports from the probe and the targets of each arm. A change to shared code reaches each arm. The lockfile and the root `package.json` are inputs of the install. When only such paths reach the arms, the plan starts one arm as a smoke run (`planOf`). The nightly starts each arm. A file with only types before and after the change reaches no arm, because it emits no JavaScript.
- A draft pull request starts no arm, and its check `Rig arms OK` fails. Open a draft while you push. Mark it ready when its head is the head to merge. Then the arms start on that head.

## The checks

- `pnpm test` examines the adapter, and compares its values with the dimensions of the catalog.
- The probes start only when the environment variable `RIG` is `1`. The workflow `rig.yml` sets it, and writes the report of each probe to an artifact.
- Each report goes through the gate of the outcome pins (`src/probes/outcome-pins.ts`). The rules of the pins are in `@mark1russell7/rigor-testkit/outcome-pins`. A pin holds the outcome of one known fail of one report. A fail with another outcome, a fail with no pin and a pin with no fail stop the test. When the outcome of a known fail changes on purpose, download the reports of the run with `gh run download <id> --dir <folder>/<id>`. Then start `node src/cli.ts rig pins update <folder>/<id>` in `packages/rig`, and examine the change of `outcome-pins.json`.

### The checks as procedures

The module `rigModule` of `src/procedures.ts` has the checks as procedures of `@procedures/client`. The file `src/cli.ts` is their command line. Start it with `node` in `packages/rig`. `--help` gives each input, and `--json` gives the result as JSON. A check with problems gives the exit code 1.

| Command | What it does |
| --- | --- |
| `rig report check <report> --results @<file>` | It checks one report file against the outcome pins. |
| `rig run check <folder>/<id>` | It checks each report of a downloaded run. |
| `rig pins update <folder>/<id>...` | It makes `outcome-pins.json` again from one or more runs. `--dry-run` writes no file. |
| `rig security check <class> <package>...` | It names each package that the public rig cannot examine for the class. |
| `rig arms reach <base>` | It tells which arms the change from the commit `<base>` to `HEAD` can alter, with the paths that reach each arm. The plan job of `rig-arms.yml` starts the same function. The environment variable `LOCK_READER` names the reader of the lockfile. |
| `rig map counts [<rung>]` | It counts the gated pairs, the planned pairs and the gaps at each rung of `docs/probe-map.json`, and names the classes of the gaps. |
| `rig map gaps [<rung>]` | It lists the gaps of the map. The class with the most findings comes first, and then the rung with the lowest price. It also gives the reason of each pair that cannot exist. `--limit` gives the first gaps only. |
| `rig fabric check <folder>` | It reads the records of a run at the rung `fabric`, and checks the proof of each class. `<folder>` is the folder `rig-proxy/fabric` of the artifact `rig-container`. |
| `rig vm run <folder> [--limit-seconds <seconds>]` | It starts the arm of each class at the rung `vm`, and checks the record. It operates only in a guest of QEMU, and it needs Docker. `<folder>` gets the record. |
| `rig vm check <folder>` | It reads the record of a run at the rung `vm`, and checks the machine of the run and the proof of each class. |
| `rig cluster records <folder>` | It reads the records of the cluster in a folder of downloaded runs of the rung `kind`. It gives each cell with no result, the state of the pods at that time, the longest wait and the slowest start of a pod. It names the cells that only the other runs have, and it counts the last runs in a row with a result for each cell. |
| `rig sweep list [<package>]` | It lists the pairs of a package and a class, with the state of each pair. The flags `--class`, `--state` and `--installed` select pairs. Write a scoped name with `@@`, because the command line reads `@<file>` as a file. |

### The telemetry of the checks

Each check gives the same signals in a probe test and in a call of a procedure (`src/check-telemetry.ts`):

- One span `rig.check <check>`, with the report or the class, the count of the problems and the outcome.
- The counter `rig.check.problems`, by check and by kind of problem.
- The histogram `rig.check.duration` in seconds, by check and by outcome.
- One log record of the severity ERROR for a check with problems. The field `record` of an `OutcomePinError` has the same id, and the id of the trace.

At a rung with a fault proxy, two more kinds of work give a span, a duration and, on an error, one log record:

- `rig.check cell` is one cell of a probe, with its class, its line and its rung. `limitCell` of `src/cell-limit.ts` ends a cell that gives no result.
- `rig.check pod-cut` is one deletion of the pod of the proxy, with the count of the connections that the cut reset.

The signals leave the process only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value. The variable operates for the command line and for `vitest`.
