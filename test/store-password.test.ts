import { validatePassword } from "@midnightntwrk/midnight-js-utils";
import { expect, it } from "vitest";

import { STORE_PASSWORD } from "../src/store-password.js";

it("the fixed store password is one midnight-js accepts", () => {
  expect(() => validatePassword(STORE_PASSWORD)).not.toThrow();
});
