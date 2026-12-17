# Wear test launch

The app part ships behind `experiment('wrist_test')`. Nothing below is sent or switched on without the owner's go-ahead.

| When | What | How |
|---|---|---|
| Before the trial | Audiences, then the two functions | `sql/2026-12-17-wear-test-launch-audiences.sql`, then deploy `send-email` and `send-broadcast`, then `npm run test:smoke` |
| Before the trial | Drafts | `sql/2026-12-17-wear-test-launch-drafts.sql` |
| Dec 22 | On for 20%, no announcement | Admin → Experiments → Wear test |
| Jan 4 | Go or no-go | At least 10 members started, half of them finished, no camera dead ends (Admin → Usage) |
| Tue Jan 5 | Everyone; promo card on; onboarding day 10 on; day 7 and day 9 lines added | Admin |
| Thu Jan 7 | Push and bell, audience "Has a watch" | Admin → Broadcast → Announcement |
| Tue Jan 12 | The two emails | Admin → Broadcast → drafts |
| Jan 26 | Results | Goal: 60 members start, half finish |

iOS 2.13 (stops the repeated camera question) should be approved before Jan 5. The trial does not wait for it.

## Announcement text
There is no draft state for an announcement, so the text is here. Button action: "Open the wear test".

> New: the wear test. Two photos a day apart show how your watch runs on your wrist.

## Onboarding lines, on launch day only
- Day 7, before "Tap below to measure your watch.": `Quartz watch, or no luck with the microphone? Try the <b>wear test</b>: two photos, a day apart.<br><br>`
- Day 9, before "The WRotate team": `You can also see how a watch runs on your wrist: tap <b>Wear test</b> on the Measure page.<br><br>`

Edit them in Admin → campaigns. The translations refresh on the next daily run.

## Audiences
`broadcast_segment_ids(p_segment)`: `has_watch`, `wear_test_main`, `wear_test_tried_mic`. The last two share nobody. Reminder emails go only to a member whose phone does not show the push (`reminderNeedsEmail` in `send-email/lib.ts`).
