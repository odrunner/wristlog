import { assertEquals } from "https://deno.land/std@0.177.0/testing/asserts.ts";
import { BATCH, cutoffIso, EXPIRE_DAYS, photoPaths } from "./lib.ts";

Deno.test("a running wear test expires fourteen days after its start photo", () => {
  assertEquals(EXPIRE_DAYS, 14);
  assertEquals(BATCH, 200);
  assertEquals(cutoffIso(Date.UTC(2026, 11, 28, 1, 7, 13)), "2026-12-14T01:07:13.000Z");
});

Deno.test("photoPaths: every photo once, empty ones left out", () => {
  assertEquals(photoPaths([]), []);
  assertEquals(photoPaths([
    { id: "a", start_photo: "u/a-start.jpg", end_photo: null },
    { id: "b", start_photo: "u/b-start.jpg", end_photo: "u/b-end.jpg" },
    { id: "c", start_photo: null, end_photo: null },
    { id: "d", start_photo: "u/a-start.jpg", end_photo: "" },
  ]), ["u/a-start.jpg", "u/b-start.jpg", "u/b-end.jpg"]);
});
