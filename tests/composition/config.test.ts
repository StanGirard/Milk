import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { configuration } from "../../apps/server/src/composition/config.js";

test("require an explicit canonical origin and independent bootstrap credentials", () => {
  const env = {
    DATABASE_URL: "postgresql://milk@localhost/milk",
    PUBLIC_ORIGIN: "http://localhost:3000",
    MILK_SECRET: randomBytes(32).toString("hex"),
  };
  assert.equal(configuration(env).port, 3000);
  assert.equal(configuration({ ...env, PUBLIC_ORIGIN: "https://milk.example" }).postgrestBin, "postgrest");
  for (const overrides of [
    { PUBLIC_ORIGIN: "" }, { PUBLIC_ORIGIN: "https://milk.example/" },
    { PUBLIC_ORIGIN: "http://milk.example" }, { PUBLIC_ORIGIN: "https://user@milk.example" },
    { DATABASE_URL: "https://milk.example" }, { PORT: "65536" }, { PORT: "1.5" },
    { MILK_SECRET: "short" }, { MILK_BOOTSTRAP_TOKEN: env.MILK_SECRET },
    { MILK_CRISPY_URL: "https://127.0.0.1" },
  ]) assert.throws(() => configuration({ ...env, ...overrides }));
});
