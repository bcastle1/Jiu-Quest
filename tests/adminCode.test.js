import assert from "node:assert/strict";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import test from "node:test";
import { verifyAdminCode } from "../src/adminCode.js";

test("the admin gate accepts only the code used to generate the verifier", async () => {
  const sample = randomBytes(8).toString("hex");
  const salt = randomBytes(16).toString("hex");
  const digest = pbkdf2Sync(sample, salt, 600000, 32, "sha256").toString("hex");
  const verifier = `${salt}:${digest}`;
  assert.equal(await verifyAdminCode(sample, verifier), true);
  assert.equal(await verifyAdminCode(sample + "0", verifier), false);
  assert.equal(await verifyAdminCode("", verifier), false);
  assert.equal(await verifyAdminCode(sample, ""), false);
  assert.equal(await verifyAdminCode(sample, "invalid"), false);
});
