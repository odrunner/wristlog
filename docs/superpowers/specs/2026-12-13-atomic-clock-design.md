# Atomic Clock screen: design

Date: 2026-12-13. Status: approved by the owner 2026-12-13.

## Why

Members with analog watches need a trusted reference to set them: the exact
time, the date, the moon phase and the leap-year position. Hodinkee's app and a
competing timegrapher app both have this; WRotate has nothing. It is a helper
for setting an analog watch, so the dial comes first, not digits.

## What the member sees

Working mock-up: https://claude.ai/artifact/U33VsHorZCujxxUAyq2Lit (cream dial).

- **Entry:** a clock icon in the top bar, beside the other round header
  buttons (where the Admin gear sits for the owner). Visible to every signed-in
  member. The screen has no name yet (owner: "we don't need to name now"); the
  icon carries the hidden label "Clock" for screen readers only.
- **Top:** weekday and date, large hours and minutes with AM/PM on the left and
  seconds with tenths on the right, time zone (abbreviation and GMT offset).
- **Dial:** analog, cream face with dark hands and a gold seconds hand in both
  light and dark. Stick markers, day and month windows under 12, date window at
  3, moon window low on the dial next to 6. Seconds hand sweeps smoothly.
- **Changed after launch (owner, 2026-12-13):** UTC moved up beside the time zone ("PST GMT-08:00 · UTC 21:33:46", no UTC date) and the bottom row is two blocks, moon and leap cycle, in one row on every screen so the page fits a phone without scrolling.
- **Bottom row as first designed (three blocks):** a wide moon block (drawn disc, phase name with
  percent lit, and under it "Last full moon Nov 24 · 19 days ago", dated in the
  member's own time zone), UTC time and date, and the leap-cycle pointer
  (L / 1 / 2 / 3). The day count is what a member needs to set a moon phase the
  Patek way: set the watch to full moon, then press the corrector once per day
  since. No "next full moon" and no "last leap year".
- **No accuracy text** until the native time check ships. Then one small grey
  caption appears, only on devices where that check answered.

## How the time is checked

1. **Now (web, iOS, Android, on deploy):** a new small Supabase function
   returns the server's time in milliseconds. The page asks a few times, keeps
   the fastest round trip, corrects for half of it and shows the corrected time.
   About ±0.03 to 0.05 s. If the check fails, the screen runs on the phone's
   clock and shows nothing about it.
2. **Later (iOS 2.13, Android 1.10):** the shells ask a public time server
   directly and hand the offset to the page; the page prefers it when present.
   About ±0.01 s. The accuracy caption ships with this step.

## Approaches considered

- **Phone clock only:** no server work, but nothing backs the word "atomic".
  Rejected.
- **Our server only:** works everywhere with no release. Chosen as step 1.
- **Native time-server check only:** most precise, but needs two app releases
  and gives web nothing. Chosen as step 2, on top of step 1.

Dial options shown and rejected: plain sticks without calendar windows,
numerals, and four other colours (follows the app, black and gold, midnight
blue, slate).

## Decided by the owner

Top-bar entry; dial first; day-and-date dial; cream and gold; moon window near
6; all Hodinkee readouts (moon, UTC, leap year, leap cycle); last full moon
with a day count; no "your phone is fast" line; no accuracy text before the
native check; ships to everyone with no experiment; server check now and native
check with the next app releases; moon dates from an astronomical formula
(tested against published full moon times), not the average cycle; the hidden
Full Moon badge is fixed alongside, as its own commit, after checking the
earned-badge dates.

## My calls (correct me)

- It is a normal page like Measure or Stats, not a slide-up sheet.
- The dial's fixed colours become new tokens in `design-system.css` (cream face,
  dial ink, moon, the two sky blues).
- The new function needs no sign-in and returns only a timestamp.
- All text goes through the app's translation dictionary (six languages).
- 12 or 24 hour display follows the device.
- Help page and What's New get an entry.

## Not in this work

- Logging how far a watch is off (a time-offset accuracy mode).
- Alarms, a "set my watch" countdown, moon rise and set, hemisphere flip of the
  moon drawing.

## Left to the builder

SVG or canvas for the dial; the exact number of time requests; where the moon
maths lives so it can be unit tested (`wrotate_test.js` mirror); the bridge
name the shells will use in step 2.
