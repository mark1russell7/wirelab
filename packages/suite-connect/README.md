# @wirelab/suite-connect

This package holds the conformance suite of Connect, gRPC and gRPC-Web for RPC clients. The runner of `connectrpc/conformance` starts its reference server. It sends each test case to a client program, and the client program makes the call. Then the runner compares the result to the expected result.

## The clients

| Name | Package | Protocols |
| --- | --- | --- |
| `connect-node` | `@connectrpc/connect-node` | Connect, gRPC and gRPC-Web, over HTTP/1.1 and HTTP/2 |
| `grpc-js` | `@grpc/grpc-js` | gRPC over HTTP/2, with the binary codec |
| `protobuf-ts-grpc` | `@protobuf-ts/grpc-transport` | gRPC over HTTP/2, on a channel of `grpc-js` |
| `protobuf-ts-grpcweb` | `@protobuf-ts/grpcweb-transport` | gRPC-Web over HTTP/1.1 with `fetch`: unary calls and server streams |

- `connect-node` is the control. The Connect project tests it with this suite, with no known failures.
- The control proves the suite. Version 2.3.2 has no known failure. Version 2.3.0 failed 24 of 6600 cases. Version 2.3.2 is the first release on npm with the two fixes.
- No project tests `grpc-js` with this suite. The client has no generated code: it calls each method by its path, with the codec of `@bufbuild/protobuf`.
- No project tests the transports of `protobuf-ts` with this suite. The clients give each transport the codec of `@bufbuild/protobuf`, thus the suite tests the transports.

## What the suite tests

The runner is a fixed reference: the release v1.0.7 at the checksum in the workflow. The code of the protocol comes from the same version.

| File | What it has |
| --- | --- |
| `src/client-main.ts` | The client program: `node src/client-main.ts <client>`. |
| `src/serve.ts` | The loop of the client program: a request in, a response out. |
| `src/protocol.ts` | The frames of the runner, the headers, the cancel timing and the errors. |
| `src/connect-es.ts` | The calls of each method with a client of `@connectrpc/connect`, for each transport of the Connect API. |
| `src/clients.ts` | The clients under test, by name. |
| `src/clients/connect-node.ts` | The transport of `connect-node` for each request. |
| `src/clients/grpc-js.ts` | The channel and the calls of `grpc-js` for each request. |
| `src/clients/protobuf-ts.ts` | The calls of the two `protobuf-ts` transports for each request. |
| `conformance/<client>.yaml` | The features of each client. The runner makes a test case for each mix of features. |
| `conformance/known-failing-<client>.txt` | The known failures of each client, with the identifier of each finding. |
| `conformance/known-flaky-<client>.txt` | The cases of each client that can pass or fail, with the cause: the cases that depend on time. |
| `src/known-flaky.test.ts` | The test of the flaky lists. It fails when a pattern names a case that does not depend on time. |
| `src/trace.ts` | The trace of each connection of `grpc-js`, for the replay gate. |
| `src/trace-session.ts` | The machine and the trace of each HTTP/2 session manager of `connect-node`, for the replay gate. |
| `src/session-manager.test.ts` | The states of the session manager, and its two known faults after an abort. |
| `src/replay-gate.test-setup.ts` | The replay gate: after each test file, each trace replays against its machine. |
| `src/gen` | The code of the protocol. `buf generate` makes it from `buf.gen.yaml`. |

- A known failure is a test name pattern. The runner fails when a test of the list passes. Then remove the line.
- The unit tests need no runner. They examine the frames, the headers, the errors and a call to a closed port.

## The replay gate

The clients `grpc-js` and `protobuf-ts-grpc` make their connections with `@grpc/grpc-js`. A trace records the states of each connection: the TCP connect, the first SETTINGS, the calls in flight and the end. After each test file, the gate replays each trace against the document. A step that the document does not have fails the file.

The document 0.4.11 does not have three steps of the client. They are a cancel of the application, a close of the client, and a ready transport with no call. `ADDED_STEPS` of `src/trace.ts` holds them. Remove a step when a new version of the document has it: a test tells you.

The client `connect-node` makes its HTTP/2 connections with the class `Http2SessionManager`. A second trace records the states that the function `state()` gives. The package `@mark1russell7/machines` has no document of this class. Thus `SESSION_MANAGER` of `src/trace-session.ts` holds the machine, and a test fails when the package has the document.

The replay found two faults of `@connectrpc/connect-node` 2.3.2. Each one comes after a call of `abort()`:

- During a connect, a new request in the same task has no end. The end of the first connect clears the second connect.
- During the check of a session, the manager opens a new connection for the request that it aborted.

## Start the suite on your computer

1. Download the runner for your system from the release v1.0.7 of `connectrpc/conformance`, and examine its checksum.
2. Start the suite from this folder:

   ```sh
   connectconformance --mode client --conf conformance/connect-node.yaml \
     --known-failing @conformance/known-failing-connect-node.txt \
     --known-flaky @conformance/known-flaky-connect-node.txt -- node src/client-main.ts connect-node
   ```

## Add a client

1. Write a function that makes the call of a request and gives its result. Add it to `src/clients.ts`.
2. Write `conformance/<client>.yaml` with the features of the client.
3. Write `conformance/known-failing-<client>.txt`. Each line names a finding.
4. Write `conformance/known-flaky-<client>.txt`. Each line names its cause.
5. Add the name of the client to the matrix of the workflow `suite-connect.yml`.
