import { assertEquals } from "jsr:@std/assert";
import { dataSecretOk, isFresh, timingSafeEqual, triggerSecretOk } from "./trigger-auth.ts";

Deno.test("timingSafeEqual — equal / different / different lengths", () => {
  assertEquals(timingSafeEqual("abc", "abc"), true);
  assertEquals(timingSafeEqual("abc", "abd"), false);
  assertEquals(timingSafeEqual("abc", "abcd"), false);
  assertEquals(timingSafeEqual("", ""), true);
});

Deno.test("triggerSecretOk — matches only a configured, identical secret", () => {
  assertEquals(triggerSecretOk("s3cret", "s3cret"), true);
  assertEquals(triggerSecretOk("wrong", "s3cret"), false);
  assertEquals(triggerSecretOk(null, "s3cret"), false);
  assertEquals(triggerSecretOk("", ""), false, "unset secret authorises nobody");
  assertEquals(triggerSecretOk("anything", undefined), false);
});

Deno.test("dataSecretOk — the data secret, or the previous one during a rotation; never the senders' secret", () => {
  const env = (m: Record<string, string>) => (k: string) => m[k];
  const only = env({ DATA_TRIGGER_SECRET: "data-new", CAMPAIGN_TRIGGER_SECRET: "campaign" });
  assertEquals(dataSecretOk("data-new", only), true);
  assertEquals(dataSecretOk("campaign", only), false, "the senders' secret does not open a data job");
  assertEquals(dataSecretOk("", only), false);
  assertEquals(dataSecretOk(null, only), false);
  const rotating = env({ DATA_TRIGGER_SECRET: "data-new", DATA_TRIGGER_SECRET_PREVIOUS: "data-old" });
  assertEquals(dataSecretOk("data-old", rotating), true);
  assertEquals(dataSecretOk("data-new", rotating), true);
  assertEquals(dataSecretOk("other", rotating), false);
  assertEquals(dataSecretOk("anything", env({})), false, "nothing configured authorises nobody");
  assertEquals(dataSecretOk("", env({ DATA_TRIGGER_SECRET: "", DATA_TRIGGER_SECRET_PREVIOUS: "" })), false);
});

Deno.test("isFresh — recent rows only, tolerate small clock skew", () => {
  const now = Date.parse("2026-09-25T12:00:00Z");
  assertEquals(isFresh("2026-09-25T11:50:00Z", now), true);
  assertEquals(isFresh("2026-09-25T11:40:00Z", now), false);
  assertEquals(isFresh("2026-09-25T12:00:30Z", now), true);
  assertEquals(isFresh("2026-09-25T12:05:00Z", now), false);
  assertEquals(isFresh(null, now), false);
  assertEquals(isFresh("not a date", now), false);
});
