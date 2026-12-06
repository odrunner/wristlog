# Year on the Wrist — yearly recap (design)

Date: 2026-12-05. Status: approved by the owner 2026-12-05.

Lines marked **(decided)** are the owner's decisions from the brainstorm. Lines marked **(call)** are proposals made while writing this up; the owner can overturn any of them. Everything else is left to the builder.

## Intent

A once-a-year, full-screen recap of a member's year in WRotate, in the spirit of Spotify Wrapped and Strava's Year in Sport. It opens by itself the first time a member opens the app after launch in mid-December, plays as a tap-through story, and ends on one picture made to be posted outside the app.

Why, in the owner's order of priority **(decided)**:

1. **Get shared outside** and bring new people in. This matters most.
2. Pull back the members who measure but rarely return.
3. Reward the regulars with something rich.

The watch community already posts "most worn of the year" pictures by hand every December and January. The recap makes that picture for them.

## What exists today

- **Monthly recap card** (`monthRecap()` in `index.html`, promo slot variant `recap`): a swipe deck in the feed on the 1st–10th. Shares as a link through the `share-recap` edge function (public page + SVG preview image), authorised by a per-(member, period) token in `recap_shares`; views are counted in `recap_share_views`. Watches marked private are counted but never named or pictured. The month's numbers are computed twice: in the page (`monthRecap`) and in the edge function (`computeRecap`).
- **Stats "Year in Review"** (`renderYearInReview()`): a numbers grid with a year picker. Not shareable.
- **A drawn picture card** already exists for a single measurement (`renderMsrShareCard`, canvas, `--card-*` tokens), shared with `navigator.share({ files })` when the browser allows it.

## Who has what (2026, internal accounts excluded, queried 2026-12-05)

| Activity | Members (of 1,093) |
|---|---|
| Added a watch | 791 (193 added 3+) |
| Saved a reading | 506 (313 saved 3+, 201 measured 2+ watches) |
| Logged any wear | 357 (median 1 wear) |
| Posted a photo | 104 |
| Received kudos | 195 (36 received 10+) |
| 10+ wears across 2+ watches | 39 |
| 100+ wears | 17 |

The first wear log in the database is dated 2025-09-02, so 2026 is the first full year. Monthly recap sharers: 14 (Jul), 19, 23, 22, 31 (Nov).

**Consequence:** a recap built on wears alone is empty for most members. Collection and timegrapher slides have to carry it for the majority.

## Research that shaped this

- Rankings ("top 3%") get shared mainly by top users: Duolingo reported its top 10% made over half of all shares. Giving every member a named "type" raised share rates; YouTube publishes how rare each type is.
- Every app sets a minimum and drops slides with nothing on them. Sections that vanish silently get read as bugs.
- The usual share is one summary card on the last slide. Reddit was criticised for per-card sharing only.
- Big apps launch Dec 2–4 with a mid-November cutoff, which draws complaints. Letterboxd and Monzo wait for January and count the whole year.
- Strava drew heavy criticism for putting members' own data behind a paywall.
- Among watch apps only Wristly advertises a December recap (most and least worn, no sharing).

## Goals

- Every eligible member ends on a picture worth posting, including members who only measured or only added watches.
- The picture works where watch people post (Instagram stories, Reddit, forums, chats) and a link travels with it so tap-throughs and signups can be counted.
- A stranger who opens the link sees the member's year and a clear way to make their own.
- All seven languages.

## Non-goals

- No change to the monthly recap card or the Stats "Year in Review" grid, beyond an entry point to replay the story.
- No per-slide sharing.
- No leaderboards or percentile ranks against other members.
- No email or push announcing it in this version. Either would need the owner's separate go-ahead.
- No AI-written text.
- No changes to the sign-in (landing) screen.

## Anti-goals

- A story that shames: "you only wore…", "you stopped logging in March", least-worn framed as neglect.
- Anything private in the shared picture or page: prices, values, cost per wear, locations, private watches, other members' names.
- An empty or two-slide story. Better no recap than a thin one.
- A takeover that cannot be closed at once, or that comes back after being closed.
- Emoji anywhere.

## The experience

### Opening

- **(decided)** Full-screen, shown at first app open, a one-off event, not a feed promo.
- **(decided)** It goes live about a week from 2026-12-05: target **December 12 to 15, 2026**. It does not wait for the full year; the app was not live for all of it anyway.
- **(call)** It counts January 1 up to and including the day before launch, one cutoff for everyone. Nothing on screen claims a full year; the title is "Your 2026 on the wrist".
- **(call)** The takeover appears on a member's first open from launch day until January 10. It shows once. A close button is always visible. Closing it, or reaching the end, means it never opens by itself again on any device.
- **(decided)** It can also be opened from a promo card on the home feed, and that card says the recap is in Stats too.
- **(call)** The feed card shows to eligible members for the same window (launch to January 10) and follows the usual promo-card rules for dismissing. In Stats the story stays, beside the existing Year in Review, with no end date.
- **(call)** It never opens over onboarding, an open sheet, a deep link from an email or push, or the age-check block screen. In those cases it waits for the next plain open.

### Format

- **(decided)** Tap-through story: tap right for next, left for back, progress bars across the top, as in Spotify and Instagram stories.
- **(call)** Light motion only (numbers count up, slides fade or slide). No sound, no video.
- **(call)** Seven to ten slides for a busy member, four at the least.

### Slides

A slide appears only when its minimum is met. Order as listed. Thresholds are starting values for the builder to tune against real data before launch.

| # | Slide | Says | Appears when |
|---|---|---|---|
| 1 | Cover | "Your 2026 on the wrist" | always |
| 2 | The year in numbers | wears, days logged, watches worn | 10+ wears |
| 3 | Most worn | the watch, its photo, days worn; then the top three | 10+ wears across 2+ watches |
| 4 | Your day | "Wednesday was your day", with the watch that owned it if one did | 20+ wears and a clear leading weekday |
| 5 | Your month and your run | busiest month; longest streak of logged days | 20+ wears; streak 5+ days |
| 6 | Comeback | the watch that returned after the longest gap | a gap of 60+ days |
| 7 | New arrivals | watches added this year, with photos | 1+ added |
| 8 | Your brands | top brand and its share of wears, or of the collection for members with few wears | 3+ watches |
| 9 | On the timegrapher | readings saved, watches measured, total ticks listened to | 2+ readings |
| 10 | Most accurate | the best-running watch and its rate | 2+ watches with a believable reading |
| 11 | Kudos | kudos received, the most-liked post with its photo; kudos given | 3+ kudos received |
| 12 | Biggest fan | the member who gave them the most kudos | 3+ from one member; in-app only |
| 13 | The community | WRotate's year: most-worn brand, total wears, total readings | always |
| 14 | Your type | see below | always |
| 15 | Summary | the share picture, with Share and Copy link | always |

Rules that follow the monthly recap: a measurement share is not a wear; a watch worn twice in a day counts once; a reading past 60 s/day is counted but never quoted; a watch no longer in the collection is not counted.

**(call)** Cost per wear, value and anything with money stay out of the story entirely, not only out of the share. A member showing their phone to a friend should not be surprised by a price.

**(call)** "Least worn" is left out. It reads as a rebuke and the Stats page already shows not-worn watches.

### Your type

Every eligible member gets exactly one, chosen by a fixed ladder so the same year always gives the same type. The slide and the share picture show the name, one line on why, and how many members share it ("12% of members").

**(call)** Starting set, names and rules to be tuned so that no type holds more than about a third of members:

| Type | Rule of thumb |
|---|---|
| The Loyalist | one watch took more than half the wears |
| The Rotator | wears spread evenly over four or more watches |
| The Regulator | many readings across the collection; measures more than logs |
| The Collector | several watches added this year |
| The Weekender | most wears fall on Saturday and Sunday |
| The Daily | logged on most days of the year |
| The Newcomer | joined late in the year, or too little yet to tell |

The share is of members who got a recap, not of all accounts, and internal accounts are excluded.

### Frozen, and kept

- **(decided)** A member's year is built once and stored. The story, the picture and the public page all read that stored copy, so a link posted in January still matches the picture next to it in June, even if the member later back-dates a wear or removes a watch.
- **(call)** The type shares and the community slide are worked out once for everyone, in a single pass at the cutoff, before launch is switched on. They do not move afterwards.
- **(call)** Stored years are kept for good. Year links never expire, like monthly links. A past year's story stays reachable from the Stats year picker.

### Who gets one

**(call)** A member is eligible when at least two of the earned slides (2 to 12) qualify. On the numbers above that is roughly the 500 to 800 members who measured or added watches, not only the 39 heavy loggers; the builder confirms the real count before launch. Members below that see nothing: no takeover and no empty state.

### The share picture

- **(decided)** One summary picture on the last slide, shared as an image with the link attached; "Copy link" beside it. Where a device cannot share an image, the share sheet gets the link alone.
- **(call)** Tall story format, 1080 × 1920, drawn on the device like the existing measurement card.
- **(call)** It carries: the year; the member's most-worn watch photo, or their best-measured or newest watch when there is no wear data; three or four numbers picked from what the member actually has; their type and its share; the WRotate name and wrotate.com. The member's display name, never the @username.
- Never on it: prices, locations, private watches (counted, not named or pictured), other members' names.
- **(call)** Watch photos only from the member's own collection images, the same source the monthly card uses.

### What a stranger sees

- The link opens a public year page served the same way as the monthly share page: token-authorised, private watches unnamed, in the visitor's language.
- **(call)** The link preview image is the same summary design, so a pasted link looks like the picture.
- **(call)** The page shows the summary and a short scroll of slides, then one button: "Make yours", which leads to sign-up. The scroll leaves out Biggest fan, and shows the most-liked post's photo only when that post was public; a followers-only or close-friends post is counted in the kudos number but not pictured.
- **(decided)** The picture and the public page show the member's display name for everyone, as the monthly share page does today, and never the @username, so a non-public profile is not led to.
- Views are counted as they are for the monthly page, with crawlers excluded.

## Measuring it

- Opened, reached the last slide, closed early (and on which slide), tapped Share, tapped Copy link, replayed.
- Outside: human views of year pages, taps on "Make yours", and sign-ups that came from a year page.
- **(call)** Success for the first year: more sharers than the best monthly recap (31), and at least one sign-up traced to a year page. These are modest on purpose; there is no baseline.

## Constraints from the project

- Vanilla JS, no frameworks. Every visual value from `design-system.css`; the picture's fixed sizes are `--card-*` px tokens read through `dsNum()`.
- Text in all seven languages through the existing client dictionary; the share page through the edge functions' `strings.ts` pattern. English first.
- New SQL functions and tables need explicit grants; a public page needs its tokens from `page-tokens.ts`.
- **(call)** Ship behind `experiment('year_recap')` set to everyone, so Kill in Admin is the off switch. It is a one-off event, so there is no control group and nothing for the nightly judge to decide.
- Test accounts only for UAT, private visibility. Internal accounts are never assigned an experiment, so the test accounts and the owner see the takeover through the Dev tab's "force my variant".
- Help page and What's New get an entry on launch day.

## Approaches

**How the share works.** Three were considered:

- **Link only**, as the monthly card does. Smallest build and already counted, but cannot go in an Instagram story and a preview is easy to ignore.
- **Picture only.** Fits where watch people post, but gives no tap-through and nothing to count.
- **Picture first with the link attached** **(decided)**. Works in both places and keeps the counting. Most work: the picture is drawn on the device and image sharing has to be checked in both native shells.

**Where it lives.** A year edition of the feed card was the cheap option but is easy to scroll past and feels like another monthly. A full-screen story at first open, replayable from Stats, with a feed card that opens it and a permanent place in Stats, was chosen **(decided)**.

**When.** January 1 with the full year was proposed; the owner chose mid-December **(decided)**, accepting a cutoff, since the app was not live all year and December is when recaps are in the air.

## What launch depends on besides the build

Everything in this document is in the launch build. Two things are outside the builder's control:

1. **Picture sharing inside the iOS and Android apps.** Check first what each WebView's share sheet accepts. If a shell needs a native change, that is a new app version and store review; until it is live, members in that app share the link alone, and browser members get the picture from day one.
2. **The owner's look at it.** The slides and the picture are shown to the owner before they reach members.

## Left to the builder

- **Where the numbers are computed.** The monthly recap computes in the page and again in the edge function. The year needs the type shares and the community slide from the server in any case. A single server-side source used by both the app and the public page would avoid two copies drifting; the builder decides, keeping in mind that reads must be per-member and small (never a bulk read of production tables).
- How "seen" is remembered across devices.
- Image sharing inside the iOS and Android shells: check what each WebView allows. If a shell cannot pass an image to the share sheet, it falls back to the link without a native release being required for launch. If a small native change would fix it, raise it with the owner, since Android 1.9 and the next iOS build are already queued.
- Final thresholds, type names and rules, tuned against the live distribution.
- The look of each slide, within the design system. The owner prefers to decide looks from a mock-up page with one recommendation.
- How the picture loads watch photos onto a canvas without cross-origin failures.
- Timezone edges at the cutoff.
- How the feed card is built: a new promo slot variant like the monthly `recap`, or a fixed card.
- Tests: the recap builder as a pure function with full branch coverage, the share page with a golden file like the monthly one.
