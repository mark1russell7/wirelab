// The sweeps of C039 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { jsonFormTargets } from "../targets/echo-sweeps.ts";
import { specFormTargets } from "../targets/form-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C039", "json-form", jsonFormTargets);
describeSweep("C039", "spec-form", specFormTargets);
