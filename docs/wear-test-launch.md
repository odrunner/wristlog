# Wear test launch

**Launched for everyone on 2026-12-17** at the owner's call, without the 20% trial and without waiting for iOS 2.13: experiment `won` at 100%, What's New note, promo card, onboarding day 10 and the day 7 and 9 lines all went on that day. The push and bell went out the same day (`sql/2026-12-17-wear-test-launch-push.sql`); the two emails are scheduled for 2026-12-18 11:00 UTC (6 am Eastern), everyone at once (Admin → Broadcast → Scheduled, where they can be cancelled). The table below is the original plan.

| When | What | How |
|---|---|---|
| Before the trial | Audiences, then the two functions | `sql/2026-12-17-wear-test-launch-audiences.sql`, then deploy `send-email` and `send-broadcast`, then `npm run test:smoke` |
| Before the trial | Drafts | `sql/2026-12-17-wear-test-launch-drafts.sql` |
| Dec 22 | On for 20%, no announcement | Admin → Experiments → Wear test |
| Jan 4 | Go or no-go | At least 10 members started, half of them finished, no camera dead ends (Admin → Usage) |
| Tue Jan 5 | Everyone; What's New note added; promo card on; onboarding day 10 on; day 7 and day 9 lines added | Admin |
| Thu Jan 7 | Push and bell, audience "Has a watch" | Admin → Broadcast → Announcement |
| Tue Jan 12 | The two emails | Admin → Broadcast → drafts |
| Jan 26 | Results | Goal: 60 members start, half finish |

iOS 2.13 (stops the repeated camera question) should be approved before Jan 5. The trial does not wait for it.

## Announcement text
There is no draft state for an announcement, so the text is here. Button action: "Open the wear test".

> New: the wear test. Two photos a day apart show what your watch gains or loses in real use.

## Onboarding lines, on launch day only
- Day 7, before "Tap below to measure your watch.": `There is a second way to measure, and it works for quartz watches too: the <b>wear test</b>, two photos a day apart.<br><br>`
- Day 9, before "The WRotate team": `You can also measure a watch over a day or more of real use: tap <b>Wear test</b> on the Measure page.<br><br>`

Edit them in Admin → campaigns. The translations refresh on the next daily run.

## What's New, on launch day only
Goes first under January 2027 in `#whats-new-modal`. Keep the wording: the translations are already in `i18n/<lang>.json`. After adding it, run `node scripts/i18n.mjs extract` and `build`.

```html
      <div class="stack-3">
        <div class="item-title">Wear Test: Accuracy on Your Wrist</div>
        <div class="body-muted">Two photos, a day apart, show how your watch runs while you wear it. On <strong>Measure</strong>, tap <strong>Wear test</strong>, photograph the dial and check the time it shows. We remind you in a day to take the second photo, and you get a rate in seconds per day. It works for quartz watches too. The photos are private unless you post them.</div>
      </div>
```

## Audiences
`broadcast_segment_ids(p_segment)`: `has_watch`, `wear_test_main`, `wear_test_tried_mic`. The last two share nobody. Reminder emails go only to a member whose phone does not show the push (`reminderNeedsEmail` in `send-email/lib.ts`).
