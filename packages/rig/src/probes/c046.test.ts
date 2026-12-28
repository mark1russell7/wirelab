// The sweep of C046 over the clients of the rig. The reply cases of the class are in `replies.test.ts`.
import { amplifyStallTargets } from "../targets/amplify-realtime.ts";
import { stalledCallTargets } from "../targets/http-sweeps.ts";
import { stalledHandshakeTargets } from "../targets/life-sweeps.ts";
import { stalledGrpcTargets } from "../targets/retry-sweeps.ts";
import { CLASS_ID } from "./c046.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep(CLASS_ID, "stalled-calls", stalledCallTargets);
describeSweep(CLASS_ID, "stalled-handshake", stalledHandshakeTargets);
describeSweep(CLASS_ID, "amplify-stall", amplifyStallTargets);
describeSweep(CLASS_ID, "stalled-grpc", stalledGrpcTargets);
