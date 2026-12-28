// The sweeps of C049 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyCredentialTargets } from "../targets/amplify-realtime.ts";
import { credentialTargets } from "../targets/header-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C049", "amplify-credential", amplifyCredentialTargets);
describeSweep("C049", "credential", credentialTargets);
