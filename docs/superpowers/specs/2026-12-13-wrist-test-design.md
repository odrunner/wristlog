# Wrist test (accuracy from two photos): design

Date: 2026-12-13. Status: approved by the owner 2026-12-13.

## Why

The microphone measures a watch for a minute, lying on a desk. Members also
want to know how the watch runs over a day of real wear, and the microphone
cannot measure a quartz watch at all. A competing timegrapher app sells exactly
this ("Accuracy over a day of wear. Two photos, a day apart"). WRotate has
nothing like it.

The idea: the member photographs the watch, we record the true time of the
shot, and the member tells us what time the watch shows in the photo. A day or
so later they do it again. The change in the watch's error, divided by the true
time between the shots, is the rate in seconds per day. No image recognition is
involved; the photo is there so the member can read the dial at leisure from a
frozen picture, and so we know the moment the dial was captured.

## Goals, non-goals, anti-goals

Goals
- A rate in seconds per day from two photos taken at least 12 hours apart,
  saved into the same accuracy history as microphone readings.
- The true time of each shot is the moment of the shot, to about a tenth of a
  second, on iPhone, Android and the web.
- Works for any watch in the collection, quartz included.

Non-goals
- Reading the dial by image recognition.
- Accepting a photo from the library.
- A running chain of checks. A test is one start photo and one finish photo
  (owner's decision; see Approaches).
- Posting the result or the photos to the feed.
- A reminder by email (push and bell only in this version).

Anti-goals
- A number that looks precise and is not. Every rate is shown with its ±.
- A rate computed across a stop or a reset of the watch.
- A test photo that becomes visible to anyone but its owner.

## What was measured before this design (2026-12-13)

A throwaway panel in Admin → Dev (commits `45cf8ff4`, `4daa32cd`) took a photo
three ways inside both store apps, photographing the app's own Clock page on a
second device.

| | Phone's own camera, through the photo picker | Live camera on our own screen |
|---|---|---|
| iPhone, iOS app 2.12 | The photo arrives with no capture time at all (iOS strips it). The file's own date is the hand-over moment, not the shot. Unusable. | Opens and works. Shot time is the shutter tap: clock in the photo 3:49:50.7, recorded 15:49:50.813. |
| Pixel 7, Android app (1.8 live) | The photo carries one timestamp ("saved", with milliseconds and zone; the "taken" field is absent). It is the shutter moment: clock in the photo 3:39:09.8, recorded 15:39:09.735, with the confirm tap 11 s later. | "Permission denied". The app's web view is not set up to grant a camera. |

Also seen: the Pixel's clock was 1.45 s fast, the iPhone's 0.01 s. The
server-checked correction the Clock page already uses removed that error.

Not measured: Android phones other than the Pixel 7; whether iOS asks for camera permission every session; whether "camera only"
skips the chooser in the Android app (the app builds its own chooser, so
probably not).

## Approaches

How two shots become a reading
1. Chain: every shot is a time check, each compared with the one before.
   Fewer photos per reading, but one more switch to explain ("I set the watch").
2. **Start and finish pair (chosen by the owner).** Simpler to picture; a
   stopped or reset watch spoils one test and nothing else.

How we learn the moment of the shot
1. Live camera on our own screen: exact, no library photos, but blocked in the
   Android app until a native change.
2. The phone's own camera, reading the timestamp in the photo: works in the
   Android app today, gives nothing on iPhone.
3. A native camera screen in both apps: two store releases for the same result.
4. **Chosen: live camera first, the phone's camera as the fallback.** iPhone
   and web get 1. Android gets 2 now and 1 after its next release, with no
   further change to the page. The measurements above are the reason: neither
   route alone works on both phones today.

How the member tells us the watch's time
- Seconds only was rejected by the owner: a watch showing 11:13:55 at a true
  11:14:05 cannot be told from one showing 11:14:55.
- **Chosen: the full time, prefilled with the true time of the shot, edited by
  the member.**

## What the member sees

Name: **Wear test** (owner, 2026-12-13), with the line "Two photos, a day apart." under the button. Readings are labelled "Wear test" (was "On the wrist" until 2026-12-17: the labels use the name and do not say where the watch was) in the history. Entry is on the Measure page only (owner). Older text below still says "wrist test"; the member-facing name is Wear test.

Entry (builder's choice of exact placement, see Left to the builder): on the
Measure page, for the watch selected there, beside the microphone measurement.

Start
1. "Start a wrist test" opens the camera screen.
2. The member takes one photo of the watch.
3. The frozen photo is shown with the question and the prefilled time:

```
[ frozen photo of the watch ]

What time does the watch show?
   11 : 14 : 05          hour, minute, second; prefilled with the true
                         time of the shot; whole seconds
[ Retake ]   [ Save ]
```

4. After Save: "Test running since Tue 11:38. Come back after 11:38 pm for a
   reading; a full day gives a better one."

While a test is running
- The Measure page (and wherever the entry sits) shows the running test for
  that watch: when it started, when a reading becomes possible, "Finish" and
  "Cancel test".
- One running test per watch. Several watches can each have one.
- Finish is not offered before 12 hours have passed; the screen says when it
  will be.
- One reminder, a push and a bell row, 24 hours after the start photo: "Your
  wrist test on <watch> is ready to finish." A tap opens the finish step.
- A test nobody finishes expires after 14 days and disappears.

Finish
1. "Finish" opens the same camera screen and the same question.
2. The result:

```
RATE ON THE WRIST
Omega Speedmaster

      +4.6
  seconds per day
  ±1.2 s/day over 1d 4h

The watch gained 5.5 s in that time.

Microphone                     +2.4 s/d      (latest microphone reading for
                                              this watch, when there is one)
It is normal for these to differ.   (one line, see below)
[ start photo ]  [ finish photo ]
 Tue 11:38:20     Wed 4:10:36 pm
 watch 11:38:25   watch 4:10:46     (the time the member entered, as the
                                     competitor shows "hand at 45.0 s")

[ Discard ]   [ Save ]
```

   The line under the microphone number (owner, 2026-12-13): when the two
   differ by more than the wear test's ±, "It is normal for these to differ. The
   microphone reads the movement right now. The wear test shows what the
   watch gained or lost in real use between the photos, where position,
   temperature and how fully it is wound all play a part." (reworded
   2026-12-17: it does not say the watch was worn, and it does not talk the
   microphone down; the two are different ways to measure.) When
   they agree within the ±, "This matches your microphone reading." With no
   microphone reading for the watch, neither the number nor a line is shown.
   It never says which number is right.
3. If the rate is beyond ±60 s/day the result is held back and the screen asks
   "Did the watch stop or get set since the first photo?" Yes discards the
   test. No shows the result as usual.
4. After Save, one tap offers "Start the next test from this photo": the
   finish photo and its time become the start of a new test.

The saved reading appears in the watch's accuracy history with the others,
labelled as a wrist reading with its duration and ±, and without beat error or
amplitude. Deleting it there deletes its test and both photos.

## How it works

True time
- True time is the device clock plus the correction the Clock page already
  uses (`clockSync()` / `pickClockOffset()` over the `server-time` function).
- A shot is not accepted without a successful check in this session. Today a
  failed check is silent and leaves the correction at 0; this feature needs to
  know that it succeeded. With no connection the screen says a connection is
  needed. (My call: a phone clock can be more than a second off.)

Camera, in this order
1. Live camera (`getUserMedia`, rear camera, asking for a large frame; the
   test's default was only 480 × 640). The shot time is the shutter tap. The
   frame is frozen at the same instant.
2. If the live camera is unavailable or refused: a photo request marked
   camera-only (`capture`). The shot time is read from the photo: the "taken"
   time with its fraction and zone when present, otherwise the "saved" time
   with its fraction and zone (the Pixel case); with no zone it is read as the
   phone's local time. The photo is accepted only when it has such a time and
   that time is after the member tapped the button. Anything else (a library
   photo, a phone that writes no time, iPhone) gets "Take a new photo with the
   camera", and on iPhone a line on allowing camera access.
- The reader written for the test panel (`ptReadExif`, `ptExifEpoch`) is the
  starting point; it moves into the tested module with tests.
- Which route produced a shot is stored with it.

The arithmetic
- Error of the watch at a shot = the time the member entered minus the true
  local time of the shot, taken on a 12-hour dial (so am/pm never matters).
- Drift = finish error minus start error, taken to the nearest multiple of 15
  minutes away from zero. Every time-zone and daylight-saving change is a
  multiple of 15 minutes, so travel or a clock change between the photos does
  not matter. A real drift under 7.5 minutes passes through unchanged.
- Rate = drift divided by the true time between the shots, in s/day.
- ± = 1.4 s divided by the days between the shots (two readings of a seconds
  hand, about 1 s each). 12 hours gives ±2.8, a day ±1.4, three days ±0.5.

Storage
- New table for tests (one row per test): owner, watch, state (running,
  finished, discarded, expired), and for each of the two shots the true time,
  the entered error in milliseconds, the phone's UTC offset, the route (live or
  photo) and the photo's path; plus the saved reading's id. Own-rows rules,
  explicit grants, removed with the account.
- Photos go in a new private bucket, readable only by their owner. They are
  resized before upload like other photos in the app.
- Finish writes a `timegrapher_results` row: `source = 'wrist'`, `rate`,
  `duration_seconds`, `rate_std` = the ±, `beat_error` and `amplitude` empty.

Reminder
- A scheduled database job finds tests 24 hours old with no reminder sent and
  creates one notification each, in the member's language, with a tap target
  that opens the finish step for that watch. Several watches can have a
  running test, so the tap must carry the watch; the fixed `go` keys do not,
  so this is its own push route with the watch id. Both shells already hand an
  unknown route to the page, so no app release is needed for it. It respects the
  existing reminders opt-out. A new notification type has to be added to the
  allowed list and to the push sender's texts.

Rollout
- Behind `experiment('wrist_test')`, as every feature idea ships.
- Android before its next release uses the photo route. The next Android
  release (1.10) lets the web view grant the camera, and honours camera-only
  so the chooser is skipped. That native change is part of this work, but it
  is built and uploaded only after 1.9 (in Play review, carrying the age check
  due before 2027-01-01) is live, so it cannot displace it. The web feature
  does not wait for it. iOS needs no release; if testing shows it asks for
  camera permission every session, a grant handler goes into 2.13.
- The Admin → Dev test panel is removed when this ships.
- All new text goes through the app's translation flow (six languages); Help
  and What's New get an entry.

## Constraints

- Vanilla JS in `index.html`; every visual value from `design-system.css`
  (ratchets), inputs at 16px so iOS does not zoom, no emoji.
- New table and bucket follow the closed-by-default grant rules in CLAUDE.md.
- Other code reads `timegrapher_results` and must be checked for what a
  `source = 'wrist'` row does to it: the day-3 / day-7 / day-14 re-measure
  follow-ups ("first kept reading"), the admin usage counts, the accuracy
  overview and its averages, the year recap build.
- Also reading every row, found in review: badges (`checkAndAwardBadges`:
  the rate-within-range badge, the 10-readings badge, Full Audit), the
  `has_measurement` drip audience and its skip rule, the `never_measured`
  broadcast segment, the review prompt after a first good measurement, and the
  `accuracy_reading_saved` event.
- **Owner's decision (2026-12-13): a wrist reading counts everywhere a reading
  counts (badges, "has measured" audiences, the review prompt, the saved-reading
  event) except the re-measure nudges on days 3, 7 and 14, which stay
  microphone-only.** My call on top: admin usage counts show wrist readings as
  their own line, so microphone use stays readable.
- `timegrapher_results.bph` is required: a wrist row carries the watch's known
  beat rate, or the same default a manual reading uses.
- "Start the next test from this photo" makes one photo belong to two tests;
  deleting one test must not remove a photo the other still shows.
- The Sunday accuracy loop reads tick logs, not this table, and is unaffected.

## Calls I made (the owner can overrule any of them)

- Minimum 12 hours between photos; expiry at 14 days; one test per watch.
- The ±60 s/day question, and "Start the next test from this photo".
- Reminder: one push and bell row at 24 hours, no email.
- A shot needs a successful server time check.
- ± of 1.4 s over the days elapsed.
- The latest microphone reading shown beside the result.
- Both photos are kept, private, until the reading or the test is deleted.
- The 15-minute rule for time zones.

## Left to the builder

- Exact placement and wording of the entry on the Measure page, and whether
  the watch page also shows a running test.
- Table, column, bucket, notification-type and `go`-key names; job schedule.
- The experiment's metric, following `docs/experiments.md`. Starting point:
  members who save at least one accuracy reading of either kind within 7 days
  of first seeing the entry, with microphone readings saved as the guardrail.
- How the history list and chart mark a wrist reading.
- The size of the stored photos and of the live frame.
- Order of work. Suggested: arithmetic and photo-time reader with tests; table
  and bucket; camera screen and the start/finish flow; history display;
  reminder; Android and iOS native items.

## Open before launch

- Nothing.
