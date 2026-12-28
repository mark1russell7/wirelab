// The sweeps of C046 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyStallTargets } from "../targets/amplify-realtime.ts";
import { stalledHandshakeTargets } from "../targets/life-sweeps.ts";
import { stalledGrpcTargets } from "../targets/retry-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C046", "stalled-handshake", stalledHandshakeTargets);
describeSweep("C046", "amplify-stall", amplifyStallTargets);
describeSweep("C046", "stalled-grpc", stalledGrpcTargets);
