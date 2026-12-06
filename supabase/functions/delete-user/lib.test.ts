import { assertEquals } from "jsr:@std/assert";
import { hasAuthHeader, isUndeletable, removalBatches } from "./lib.ts";

Deno.test("hasAuthHeader — true for a present header value", () => {
  assertEquals(hasAuthHeader("Bearer abc.def.ghi"), true);
  assertEquals(hasAuthHeader("anything"), true);
});

Deno.test("hasAuthHeader — false for null/undefined/empty", () => {
  assertEquals(hasAuthHeader(null), false);
  assertEquals(hasAuthHeader(undefined), false);
  assertEquals(hasAuthHeader(""), false);
});

Deno.test("isUndeletable — the shared demo account is protected (any case)", () => {
  assertEquals(isUndeletable("demo@wrotate.com"), true);
  assertEquals(isUndeletable(" Demo@WRotate.com "), true);
});

Deno.test("isUndeletable — ordinary accounts and missing email are not", () => {
  assertEquals(isUndeletable("someone@example.com"), false);
  assertEquals(isUndeletable(null), false);
  assertEquals(isUndeletable(undefined), false);
  assertEquals(isUndeletable(""), false);
});

Deno.test("removalBatches — groups by bucket and cuts into batches", () => {
  const rows = [
    { bucket_id: "media", name: "watches/u/1.jpg" },
    { bucket_id: "receipts", name: "u/w/1.pdf" },
    { bucket_id: "media", name: "logs/u/2.jpg" },
    { bucket_id: "media", name: "avatars/u.jpg" },
  ];
  assertEquals(removalBatches(rows, 2), [
    { bucket: "media", paths: ["watches/u/1.jpg", "logs/u/2.jpg"] },
    { bucket: "media", paths: ["avatars/u.jpg"] },
    { bucket: "receipts", paths: ["u/w/1.pdf"] },
  ]);
});

Deno.test("removalBatches — nothing to remove, bad rows and a bad size", () => {
  assertEquals(removalBatches(null), []);
  assertEquals(removalBatches([]), []);
  assertEquals(removalBatches([null, {}, { bucket_id: "media" }, { bucket_id: "", name: "x" }, { bucket_id: "media", name: 3 }]), []);
  assertEquals(removalBatches([{ bucket_id: "media", name: "a" }, { bucket_id: "media", name: "b" }], 0), [
    { bucket: "media", paths: ["a", "b"] },
  ]);
});
