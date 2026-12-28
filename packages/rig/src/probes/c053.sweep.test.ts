// The sweeps of C053 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { codecContractTargets } from "../targets/codec-sweeps.ts";
import { contractSweepTargets } from "../targets/contract-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C053", "codec-contract", codecContractTargets);
describeSweep("C053", "contract-sweep", contractSweepTargets);
