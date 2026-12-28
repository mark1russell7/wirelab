// The sweeps of C028 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { structuredTargets } from "../targets/echo-sweeps.ts";
import { structuredFormTargets } from "../targets/form-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C028", "structured", structuredTargets);
describeSweep("C028", "structured-form", structuredFormTargets);
