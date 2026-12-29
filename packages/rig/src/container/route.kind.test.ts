/**
 * The probe of the route at the rung `kind`. The cases are the ones of `route.container.test.ts`: no traffic crosses
 * from one cell to a different cell, and a peer with a script operates in a pod of its own.
 */
import { holdKindArm } from "../kind/arm.test-kit.ts";
import "./route.container.test.ts";

holdKindArm("each class");
