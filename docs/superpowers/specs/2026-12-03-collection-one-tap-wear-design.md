# One-tap wear log on Collection — short design

Date: 2026-12-03. Status: awaiting approval. Sketch: https://claude.ai/artifact/G6PDgjCSWFDnobgqKZgDG5

## Why

Member feedback: "Should be able to log wears from the Collection page, not only from the Track page."
Today a wear can only be logged on Track (pick from a text list, then a sheet). On Collection, tapping
a watch only opens its details. Collection cards had a one-tap log button once; it was removed in
96a3e57c ("Tidy up collection cards") and `quickLog()` plus the `.btn-quicklog` style are still in
`index.html`.

## Goals

- Log today's wear directly on a watch in Collection, in one tap, without leaving the page.
- The mark shows at a glance which watches were worn today.
- A mis-tap is cheap to reverse.

Non-goals: redesigning Track's picker; back-dating in one tap (that stays in the log sheet);
logging from the compact view; the wishlist segment; the What-if simulator.

Anti-goals: a tap that silently deletes a wear; a tap that opens the Track page or forces the sheet.

## Approaches considered

1. **In-place mark, one tap logs today (chosen).** Fastest, matches the feedback, and follows existing
   behaviour: the 5pm reminder's "Yes" already calls `quickLog()` at the member's default visibility.
2. **Mark opens a small Today / Yesterday chooser.** Covers back-dating but every log costs two taps.
3. **Page-wide "log mode"** like Share's select mode. Same in every view, but it is a button first,
   which the user ruled out.

The user picked 1 after trying the sketch.

## Behaviour

- Tap an empty mark: `quickLog(watchId)` saves a wear for today (default visibility, no strap, no
  occasion). The mark fills, and wears / cost per wear / last worn update in place.
- A confirmation strip appears for 6 seconds: "Logged for today: <watch>" with **Undo** and
  **Add details**.
  - **Undo** removes that wear (same removal as `deleteLog`, without its "Sure?" step).
  - **Add details** opens the existing edit-log sheet (`openEditLog`) for that wear.
- A filled mark on a wear that carries a photo, notes or an occasion offers only **Add details**, no Undo (found while planning: Undo there would delete a real post).
- Undo is offered only on a wear logged from a mark since the page loaded, and never on one carrying notes, an occasion, a strap, a club or a photo (final review, 2026-12-03). Add details has no photo field: it is the existing edit sheet (day, occasion, strap, notes, club).
- Tap a filled mark: never deletes. It shows the strip again ("Already logged today: <watch>") with
  the same two actions, acting on today's wear for that watch.
- The mark is hidden while Share's select mode or the What-if simulator is active, and in demo mode
  it goes through `demoGuard()` as `quickLog()` already does.

## Where the mark sits

| View | Mark |
|---|---|
| Cards | Full-width row at the bottom of the card: "Wear today" → green "Worn today" |
| Gallery | Round check in the picture's top-right corner; worn tile takes a gold border |
| List | Not built: the list view cannot be reached today (the view button cycles cards → gallery → compact), found while planning |
| Compact | No mark and no logging in this version (my call — press-and-hold exists nowhere else in the app) |
| Watch's own screen | "Wear today" button near the top, same states (my call) |

## Constraints

- Ships to everyone, no experiment (user decision 2026-12-03). ~~A/B experiment `collection_wear`~~. Original metric note:
  wears logged per active member; guardrail: wears deleted within a minute of creation should not jump.
- Every visual value from `design-system.css` tokens; reuse `.btn-quicklog` / `.btn-quicklog.logged`
  for the card row; add a role class for the round mark rather than one-off rules. No emoji.
- New strings go through the client-side translation path (`docs/i18n.md`).
- `quickLog()` must re-render Collection for whichever view is showing, and keep `clearNoWatchFor`,
  the reminder dismissal, fun fact and streak update it already does.
- SW cache bump, `ds-stamp` if `design-system.css` changes, unit + mocked e2e tests, Help page entry
  and What's New line (it is a feature).

## Left to the builder

- How the strip is built (extend `toast()` with actions or a sibling element); it must not block taps
  on the grid and must be reachable by keyboard.
- Which existing `experiment_metrics` row fits "wears per active member", or whether one is needed.
- Exact placement of the button on the watch's own screen.
