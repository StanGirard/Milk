import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { appRoute, demoQuery } from "../src/routes.js";

test("Studio and live Player links resolve to distinct panels", () => {
  deepEqual(appRoute("/studio/point-du-matin"), { panel: "studio", slug: "point-du-matin" });
  deepEqual(appRoute("/apps/signal"), { panel: "player", slug: "signal" });
});

test("preview IDs stay opaque and are decoded exactly once", () => {
  deepEqual(appRoute("/apps/pistes/preview/a%2Fb%2520"), {
    panel: "player",
    slug: "pistes",
    previewRevisionId: "a/b%20",
  });
});

test("invalid previews and slugs never open the live app", () => {
  for (const path of [
    "/apps/foo/preview",
    "/apps/foo/preview/%",
    "/apps/foo/preview/a/b",
    "/studio/foo/preview/id",
    "/apps/foo-",
    "/apps/Bad",
    "/apps/" + "a".repeat(64),
  ])
    equal(appRoute(path), undefined);
});

test("public examples carry a known model, never a return URL or another query parameter", () => {
  equal(demoQuery("?modele=stock&other=value"), "?modele=stock");
  equal(demoQuery("?modele=//example.test"), "");
  equal(demoQuery("?modele=unknown"), "");
  equal(demoQuery(""), "");
});
