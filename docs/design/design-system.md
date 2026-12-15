# WRotate — design system

WRotate is a watch-collection app: people log which watch they wore, keep their collection and wishlist,
measure a mechanical watch's accuracy with the phone's microphone, and share to a small social feed.
It runs as one web app (also wrapped as an iOS app), phone-first, with public pages for a shared post,
a profile and a watch model.

This file is the whole visual system: every token with its light and dark value, the components built from
them, and the rules a redesign has to respect. It is generated from `design-system.css`, so it matches what
ships. **If you are proposing an alternative design, you are changing the values in the token tables — almost
nothing else needs to move.**

## The screens

Phone-first, five tabs plus a few full screens and about 44 modals:

| Where | What is on it |
|---|---|
| **Feed** | Posts from people you follow: photo, caption, the watch worn, likes and comments |
| **Track** | Today's pick and a one-tap "worn today" log; streaks |
| **Collection** | The user's watches as cards or a gallery; each opens a detail modal |
| **Wishlist** | Watches they want, in tiles or folders |
| **Stats** | Wear counts, cost-per-wear, collection value, charts |
| **Measure (timegrapher)** | The microphone instrument: a live scatter of beats, rate and amplitude readouts |
| **Watch model page** | A reference page per model: specs, owners, accuracy across owners |
| **Public pages** | A shared post, a public profile, a shared model page — seen by people with no account |
| **Sign-in** | The only logged-out screen: logo, tagline, three feature callouts, Google/Apple buttons |
| **Admin** | One person's back office: metrics, broadcasts, experiments. Ugly is acceptable here |

## How it is put together

- **One stylesheet.** `design-system.css` holds the tokens and the shared components. Every page links it and
  no page re-declares a token.
- **Two themes.** Light is the default; `[data-theme="dark"]` overrides 21 tokens. Everything else inherits,
  so most of the system is theme-independent. The sign-in screen is always light.
- **Nothing is hand-typed.** No colour, size, spacing, radius, shadow, duration or transparency appears as a
  literal anywhere in the app — they all read a token. A test fails the build if a literal reappears.
- **Elements say what they are.** ~370 elements carry a role (`.text-meta`, `.row-between`, `.panel`), so
  restyling "secondary text" or "a row" is one edit, not 79.

## The character today

Warm and quiet. A single gold accent (`--gold`) on near-neutral greys that carry a slight blue cast
(`#f5f5f8` / `#16161e`), the system font, generous 4px-based spacing, 10px corners, and shadows used sparingly.
Three areas break out of the neutral palette on purpose:

- **The timegrapher** (the measuring screen) is a fixed green-on-black instrument in both themes, like the
  bench tool it imitates.
- **Badges and achievements** use a warm parchment-and-gold palette of their own.
- **Promo cards** (in-feed announcements) are a fixed "paper ticket" palette, with a punched notch.

## What an alternative design can change freely

Every value in the tables below. In particular:

- the neutral ramp (`--bg`, `--surface`, `--surface2`, `--border`, `--text`, `--muted`) and their dark values
- the accent (`--gold` family) — including switching to a different hue entirely
- the type scale, weights, line heights and the font stacks
- spacing and size scales, corner radius, shadows, motion, transparency
- the character of the three break-out areas above

## What it must not break

These are not style preferences; they are the reasons the current values were chosen.

1. **Contrast.** Text tokens were measured to clear WCAG AA 4.5:1 on every surface they sit on. That is why
   text gold (`--gold-text`) differs from surface gold (`--gold`), and why danger and success each have a
   separate text value. Keep the pattern: one value for fills, a darker one for text.
2. **Tap targets.** Buttons are at least 44px tall on phones. The small size (`.btn-sm`) is 32px and exists
   only for toolbars that were measured to fit on one line.
3. **Form inputs stay at 16px on phones** (`--fs-input`). Anything smaller makes iOS zoom in when the field
   is focused.
4. **Watch colours are data, not styling.** The 12 `--watch-*` values are saved with each user's watches;
   changing them splits old and new records. A new palette needs a data migration, so treat them as fixed.
5. **Brand artwork is fixed:** the Google and Apple sign-in colours, and the app icon.
6. **Email is outside the system.** Mail clients cannot read CSS variables, so the email templates keep
   literal colours. A redesign should hand over new literal values for them separately.
7. **The dark theme must redeclare aliases.** A `var()` inside a token resolves where it is declared, so an
   alias written only in light freezes the light value into dark.

## Colour tokens


### Surfaces and text

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--bg` | `#e9edf1` | `#0b0b10` | 20 |  |
| `--surface` | `#ffffff` | `#141419` | 37 |  |
| `--surface2` | `#f1f4f7` | `#1c1c25` | 71 |  |
| `--border` | `#d3d9e1` | `#272734` | 124 |  |
| `--text` | `#141a24` | `#e6e6f0` | 65 |  |
| `--muted` | `#566070` | `#82829d` | 125 | #566070 (2a Mineral) measures 6.36 on --surface, 5.40 on --bg and 5.76 on --surface2 — clear of the 4.5:1 WCAG AA floor that the pre-Mineral values (#70708a, then #6a6a84) only just met. Audit U5. |
| `--overlay-bg` | `color-mix(in srgb, var(--bg) 96%, transparent)` | `color-mix(in srgb, var(--bg) 94%, transparent)` | 1 |  |

### Brand gold

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--gold` | `#87661a` | `#c9a84c` | 153 |  |
| `--gold-text` | `#8b6719` | `var(--gold)` | 99 | Gold as TEXT has its own token from when the surface gold (#9a7628) failed the 4.5:1 WCAG AA floor as text; darkening it would have broken the dark-on-gold buttons, so the two uses got two values… |
| `--gold-lt` | `#c9a84c` | `#dbbe72` | 17 |  |
| `--on-gold` | `var(--white)` | `var(--black)` | 10 | Text and glyphs ON a gold fill (the primary button, Follow, the Post button). It flips with the theme because the gold does: white on the light theme's dark gold (5.3:1; 7.1:1 on the --gold-deep… |
| `--gold-dim` | `color-mix(in srgb, var(--gold) 12%, transparent)` | same | 22 |  |
| `--ring` | `0 0 0 1px var(--gold)` | same | 7 | Hover / chosen outline on round header buttons and swatches. An alias of --gold, repeated in the dark block on purpose: a var() inside a custom property resolves where it is DECLARED, so an alias… |

### Feedback

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--danger` | `#bb3535` | `#e05555` | 65 |  |
| `--success` | `#26734f` | `#4caf7d` | 31 |  |
| `--danger-text` | `#b03636` | `var(--danger)` | 30 | Danger/success as TEXT have their own tokens from when the base values (#e05555 / #4caf7d) failed the 4.5:1 AA floor as text. The 2a Mineral bases #bb3535 / #26734f pass on all three light… |
| `--success-text` | `#27714b` | `var(--success)` | 18 |  |
| `--status-good` | `#22c55e` | same | 16 |  |
| `--status-warn` | `#eab308` | same | 32 |  |
| `--status-expiring` | `#ef7942` | same | 4 | warranty running out; not worn for a while |
| `--danger-fill` | `#b91c1c` | same | 2 | a solid destructive button (white text), the same in both themes |
| `--streak-frozen-bg` | `#cfe8f5` | same | 1 | a streak day covered by a freeze (ice) |
| `--streak-frozen-ink` | `#0c4a6e` | same | 1 | a streak day covered by a freeze (ice) |
| `--chip-warn-bg` | `#fde68a` | same | 1 | a warning chip (AI add-a-watch) |
| `--chip-warn-ink` | `#7c2d12` | same | 1 | a warning chip (AI add-a-watch) |
| `--verified` | `#4ea4f6` | same | 5 | the official-account tick |

### Fixed inks

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--scrim` | `rgba(0,0,0,.55)` | same | 4 | Dimmed backdrop behind sheets, viewers and popovers. |
| `--white` | `#fff` | same | 52 | Fixed ink: white text on a photo or a dark scrim, black on a gold disc. The same in both themes on purpose — these sit on surfaces that do not follow the theme. |
| `--black` | `#000` | same | 48 |  |
| `--paper` | `#f5f5f8` | same | 4 | fixed off-white and sand: demo, promo, badges, admin previews |
| `--sand` | `#F0E2B4` | same | 5 | fixed off-white and sand: demo, promo, badges, admin previews |

### Tags, ranks, visibility

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--tag-type` | `var(--watch-indigo)` | same | 15 | the watch-type tag (indigo) |
| `--tag-strap` | `var(--watch-slate)` | same | 1 | strap tag (slate) |
| `--tag-weather` | `var(--watch-sky)` | same | 2 | weather recommendation tag (sky) |
| `--vis-friends-lt` | `#cbb2ff` | same | 1 | visibility badges drawn on a photo scrim: lighter tints: --sand (followers) / --vis-friends-lt / --vis-private-lt |
| `--vis-private-lt` | `#ff9f9f` | same | 1 | visibility badges drawn on a photo scrim: lighter tints: --sand (followers) / --vis-friends-lt / --vis-private-lt |
| `--vis-friends` | `#a78bfa` | same | 14 | visibility-state semantic colors (one hue per state, all surfaces) |

### Watch colours (saved with a watch)

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--watch-gold` | `#c9a84c` | same | 16 | watch colours — the accent a watch carries (saved with the watch, so code reads these as plain hex through dsToken(), index.html). Changing one changes what new watches get, not saved ones. The… |
| `--watch-green` | `var(--success)` | same | 0 | watch colours — the accent a watch carries (saved with the watch, so code reads these as plain hex through dsToken(), index.html). Changing one changes what new watches get, not saved ones. The… |
| `--watch-indigo` | `#818cf8` | same | 2 | watch colours — the accent a watch carries (saved with the watch, so code reads these as plain hex through dsToken(), index.html). Changing one changes what new watches get, not saved ones. The… |
| `--watch-orange` | `var(--status-expiring)` | same | 0 | watch colours — the accent a watch carries (saved with the watch, so code reads these as plain hex through dsToken(), index.html). Changing one changes what new watches get, not saved ones. The… |
| `--watch-sky` | `#38bdf8` | same | 1 |  |
| `--watch-fuchsia` | `#e879f9` | same | 0 |  |
| `--watch-slate` | `#94a3b8` | same | 4 |  |
| `--watch-default` | `var(--watch-gold)` | same | 5 |  |

### Charts

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--uc-unspecified` | `#7a7a95` | same | 4 | use-case chart: no use case, or an unknown one |
| `--chart-grid` | `rgba(128,128,128,.15)` | same | 1 | charts (Chart.js draws on canvas: read through dsToken). Chosen to read on both themes. |
| `--chart-series-2` | `var(--watch-indigo)` | same | 1 | charts (Chart.js draws on canvas: read through dsToken). Chosen to read on both themes. |

### Timegrapher instrument

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--tg-ink` | `#4ade80` | same | 51 | Timegrapher instrument ── a fixed green-on-black readout in BOTH themes, like the screen of a bench timegrapher, so not overridden in dark. |
| `--tg-bg` | `#0a1a12` | same | 9 |  |
| `--tg-card-ink` | `#e8efd9` | same | 2 | the measurement share-card image |
| `--tg-error-bg` | `rgba(127,29,29,.3)` | same | 1 | the Listen button after a failed start |

### Badges and achievements

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--badge-text` | `var(--badge-ink)` | `#e7d9bd` | 3 | Badges / achievements ── warm theme; dark variants below. |
| `--badge-bg` | `#FAEEDA` | `#221a0e` | 7 |  |
| `--badge-border` | `#BA7517` | `color-mix(in srgb, var(--gold-lt) 35%, transparent)` | 7 |  |
| `--badge-ink` | `#3D2A14` | same | 59 | badge medallion glyph ink — fixed dark (disc is always --white, both themes), so NOT overridden in dark like --badge-text is. |
| `--badge-onboarding` | `#7A8B5C` | same | 2 | badge categories (BADGE_COLORS): a bezel and its ink (stroke + chip text), fixed hues, the same in both themes. Every category chip but Collection (sand) shares one neutral background,… |
| `--badge-onboarding-ink` | `color-mix(in srgb, var(--badge-onboarding) 58%, var(--black))` | same | 2 | badge categories (BADGE_COLORS): a bezel and its ink (stroke + chip text), fixed hues, the same in both themes. Every category chip but Collection (sand) shares one neutral background,… |
| `--badge-connoisseur` | `#6B3D52` | same | 2 |  |
| `--badge-connoisseur-ink` | `color-mix(in srgb, var(--badge-connoisseur) 58%, var(--black))` | same | 2 |  |
| `--badge-timegrapher` | `#4A6B7D` | same | 2 |  |
| `--badge-timegrapher-ink` | `color-mix(in srgb, var(--badge-timegrapher) 58%, var(--black))` | same | 2 |  |
| `--badge-habit` | `#B5663F` | same | 2 |  |
| `--badge-habit-ink` | `color-mix(in srgb, var(--badge-habit) 58%, var(--black))` | same | 2 |  |
| `--badge-hidden` | `#7A7A6A` | same | 3 |  |
| `--badge-hidden-ink` | `color-mix(in srgb, var(--badge-hidden) 58%, var(--black))` | same | 2 |  |
| `--badge-chip-bg` | `color-mix(in srgb, var(--badge-hidden) 20%, var(--white))` | same | 5 |  |
| `--badge-locked` | `#C9C2A8` | same | 1 | medallion face; a locked badge |
| `--badge-locked-ink` | `#A8A28C` | same | 2 | medallion face; a locked badge |

### Demo mode and previews

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--demo-gold` | `var(--watch-gold)` | same | 0 |  |
| `--demo-gold-deep` | `#a6842e` | same | 1 |  |
| `--demo-ink` | `#16161e` | same | 5 |  |

### Sign-in buttons (brand rules)

| Token | Light | Dark | Uses | What it is for |
|---|---|---|---|---|
| `--google-ink` | `#3c4043` | same | 1 | Sign-in buttons: the providers' own colours (Google and Apple brand rules), the same in both themes. |
| `--google-line` | `#dadce0` | same | 1 | Sign-in buttons: the providers' own colours (Google and Apple brand rules), the same in both themes. |


## Scales


### Type sizes

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--fs-body` | `.9375rem` | 29 | The root size every em and every unsized element inherits from. Exactly 15px at the default 16px root; deliberately NOT a step of the scale below — moving it moves the whole app (and the landing… |
| `--fs-input` | `1rem` | 4 | Text inside inputs. iOS zooms the page when a focused field is under 16px, so this is a floor, not a step: do not lower it. |
| `--fs-3xs` | `.56rem` | 11 | Below the UI range: badge counts and chart ticks only. |
| `--fs-2xs` | `.62rem` | 26 |  |
| `--fs-xs` | `.68rem` | 42 |  |
| `--fs-sm` | `.75rem` | 52 |  |
| `--fs-base` | `.82rem` | 72 |  |
| `--fs-md` | `.88rem` | 32 |  |
| `--fs-xl` | `1.1rem` | 27 |  |
| `--fs-2xl` | `1.3rem` | 13 |  |
| `--fs-3xl` | `1.6rem` | 13 |  |
| `--fs-4xl` | `2.5rem` | 5 |  |
| `--fs-display` | `2rem` | 4 |  |
| `--fs-icon` | `1.75rem` | 2 |  |
| `--fs-aside` | `.85em` | 1 |  |
| `--fs-aside-sm` | `.75em` | 1 |  |
| `--fs-clock` | `3.75rem` | 1 | the hours and minutes above the dial |

### Type weights

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--fw-normal` | `400` | 8 |  |
| `--fw-medium` | `500` | 16 |  |
| `--fw-semibold` | `600` | 83 |  |
| `--fw-bold` | `700` | 78 |  |
| `--fw-heavy` | `800` | 32 |  |

### Line heights

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--lh-none` | `1` | 24 | lh-none is for icons, numerals and single-line badges, never running text. |
| `--lh-tight` | `1.2` | 16 | lh-none is for icons, numerals and single-line badges, never running text. |
| `--lh-compact` | `1.3` | 2 | lh-none is for icons, numerals and single-line badges, never running text. |
| `--lh-snug` | `1.4` | 18 | lh-none is for icons, numerals and single-line badges, never running text. |
| `--lh-body` | `1.55` | 21 | lh-none is for icons, numerals and single-line badges, never running text. |
| `--lh-prose` | `1.7` | 1 | lh-none is for icons, numerals and single-line badges, never running text. |

### Letter spacing

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--ls-snug` | `.02em` | 6 |  |
| `--ls-wide` | `.16em` | 6 |  |
| `--ls-display` | `-.02em` | 12 |  |
| `--ls-tight` | `.04em` | 29 |  |
| `--ls-eyebrow` | `.08em` | 13 |  |

### Fonts

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--font-sans` | `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` | 14 |  |
| `--font-mono` | `ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace` | 13 |  |

### Spacing (rem, scales with text)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--space-1` | `.25rem` | 158 | Spacing is in rem, like every font size here, so it follows the reader's text-size setting. At the default 16px root: 4 / 8 / 12 / 16 / 20 / 24 / 32. |
| `--space-2` | `.5rem` | 161 | Spacing is in rem, like every font size here, so it follows the reader's text-size setting. At the default 16px root: 4 / 8 / 12 / 16 / 20 / 24 / 32. |
| `--space-3` | `.75rem` | 128 | Spacing is in rem, like every font size here, so it follows the reader's text-size setting. At the default 16px root: 4 / 8 / 12 / 16 / 20 / 24 / 32. |
| `--space-4` | `1rem` | 130 | Spacing is in rem, like every font size here, so it follows the reader's text-size setting. At the default 16px root: 4 / 8 / 12 / 16 / 20 / 24 / 32. |
| `--space-5` | `1.25rem` | 64 |  |
| `--space-6` | `1.5rem` | 31 |  |
| `--space-7` | `1.75rem` | 11 |  |
| `--space-8` | `2rem` | 12 |  |
| `--space-9` | `2.25rem` | 1 |  |
| `--space-10` | `2.5rem` | 4 | larger steps (2026-09-22): panel padding, empty states, page breathing room |
| `--space-12` | `3rem` | 5 | larger steps (2026-09-22): panel padding, empty states, page breathing room |
| `--space-16` | `4rem` | 5 | larger steps (2026-09-22): panel padding, empty states, page breathing room |
| `--space-px` | `1px` | 17 | optical nudges: a border's width, an icon settling onto a baseline |
| `--space-0-5` | `.125rem` | 97 | Half steps (2 / 6 / 10 / 14px), added 2026-09-20. The UI is built from 5-7px and 10px gaps; without these, snapping to the scale moved things by 2px+ and it added up across a card. With them… |
| `--space-1-5` | `.375rem` | 129 | Half steps (2 / 6 / 10 / 14px), added 2026-09-20. The UI is built from 5-7px and 10px gaps; without these, snapping to the scale moved things by 2px+ and it added up across a card. With them… |
| `--space-2-5` | `.625rem` | 99 | Half steps (2 / 6 / 10 / 14px), added 2026-09-20. The UI is built from 5-7px and 10px gaps; without these, snapping to the scale moved things by 2px+ and it added up across a card. With them… |
| `--space-3-5` | `.875rem` | 65 | Half steps (2 / 6 / 10 / 14px), added 2026-09-20. The UI is built from 5-7px and 10px gaps; without these, snapping to the scale moved things by 2px+ and it added up across a card. With them… |

### Sizes (px, boxes and positions)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--size-px` | `1px` | 10 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-0-5` | `2px` | 14 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-1` | `4px` | 24 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-1-5` | `6px` | 7 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-2` | `8px` | 39 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-2-5` | `10px` | 12 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-3` | `12px` | 20 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-3-5` | `14px` | 22 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-4` | `16px` | 45 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-5` | `20px` | 8 | Sizes: widths, heights and positions on one ladder, N x 4px — every 4px up to 96px, every 20px above, in px so boxes do not grow with the text. --size-max is 'no limit' / off-screen, not a size. |
| `--size-6` | `24px` | 23 |  |
| `--size-7` | `28px` | 21 |  |
| `--size-8` | `32px` | 34 |  |
| `--size-8-5` | `34px` | 2 |  |
| `--size-9` | `36px` | 16 |  |
| `--size-10` | `40px` | 11 |  |
| `--size-11` | `44px` | 21 |  |
| `--size-12` | `48px` | 17 |  |
| `--size-14` | `56px` | 9 |  |
| `--size-16` | `64px` | 19 |  |
| `--size-18` | `72px` | 7 |  |
| `--size-20` | `80px` | 10 |  |
| `--size-24` | `96px` | 6 |  |
| `--size-30` | `120px` | 6 |  |
| `--size-35` | `140px` | 8 |  |
| `--size-40` | `160px` | 8 |  |
| `--size-45` | `180px` | 6 |  |
| `--size-50` | `200px` | 9 |  |
| `--size-55` | `220px` | 5 |  |
| `--size-65` | `260px` | 8 |  |
| `--size-70` | `280px` | 3 |  |
| `--size-75` | `300px` | 2 |  |
| `--size-80` | `320px` | 7 |  |
| `--size-85` | `340px` | 2 |  |
| `--size-90` | `360px` | 5 |  |
| `--size-95` | `380px` | 2 |  |
| `--size-100` | `400px` | 4 |  |
| `--size-105` | `420px` | 4 |  |
| `--size-115` | `460px` | 2 |  |
| `--size-120` | `480px` | 10 |  |
| `--size-130` | `520px` | 5 |  |
| `--size-170` | `680px` | 3 |  |
| `--size-215` | `860px` | 1 |  |
| `--size-290` | `1160px` | 2 |  |
| `--size-22` | `88px` | 1 | Grid tile minimums, between the ladder's steps on purpose: the narrowest a tile may get before its grid drops a column (showcase 88, year-in-review stats 110, wishlist gallery 150, watch cards… |
| `--size-27-5` | `110px` | 1 | Grid tile minimums, between the ladder's steps on purpose: the narrowest a tile may get before its grid drops a column (showcase 88, year-in-review stats 110, wishlist gallery 150, watch cards… |
| `--size-37-5` | `150px` | 1 | Grid tile minimums, between the ladder's steps on purpose: the narrowest a tile may get before its grid drops a column (showcase 88, year-in-review stats 110, wishlist gallery 150, watch cards… |
| `--size-68` | `272px` | 1 | Grid tile minimums, between the ladder's steps on purpose: the narrowest a tile may get before its grid drops a column (showcase 88, year-in-review stats 110, wishlist gallery 150, watch cards… |
| `--size-max` | `9999px` | 3 |  |

### Sheet and viewer heights (share of the screen)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--vh-50` | `50vh` | 3 | Share of the screen (2026-12-04): how tall a sheet, a scrolling list or a full-screen photo may grow (five steps: 50, 60, 70, 85, and 88 for a dialog), and two widths. The whole screen is written… |
| `--vh-60` | `60vh` | 2 | Share of the screen (2026-12-04): how tall a sheet, a scrolling list or a full-screen photo may grow (five steps: 50, 60, 70, 85, and 88 for a dialog), and two widths. The whole screen is written… |
| `--vh-70` | `70vh` | 1 | Share of the screen (2026-12-04): how tall a sheet, a scrolling list or a full-screen photo may grow (five steps: 50, 60, 70, 85, and 88 for a dialog), and two widths. The whole screen is written… |
| `--vh-85` | `85vh` | 3 | Share of the screen (2026-12-04): how tall a sheet, a scrolling list or a full-screen photo may grow (five steps: 50, 60, 70, 85, and 88 for a dialog), and two widths. The whole screen is written… |
| `--vh-88` | `88vh` | 1 | Share of the screen (2026-12-04): how tall a sheet, a scrolling list or a full-screen photo may grow (five steps: 50, 60, 70, 85, and 88 for a dialog), and two widths. The whole screen is written… |
| `--vh-65` | `65vh` | 1 | Two that are not on the five-step scale, one use each, kept because the next step would push content off the screen: the price-update list (its Save row sits under it) and the suspended-account… |
| `--vh-80` | `80vh` | 1 | Two that are not on the five-step scale, one use each, kept because the next step would push content off the screen: the price-update list (its Save row sits under it) and the suspended-account… |
| `--vw-50` | `50vw` | 1 |  |

### Icon sizes and stroke weights

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--icon-11` | `11px` | 0 | Icons (2026-12-04). An <svg>'s width, height and stroke-width are attributes, and an attribute cannot read a variable, so these are the ONLY values an icon may type:… |
| `--icon-14` | `14px` | 0 | Icons (2026-12-04). An <svg>'s width, height and stroke-width are attributes, and an attribute cannot read a variable, so these are the ONLY values an icon may type:… |
| `--icon-16` | `16px` | 0 | Icons (2026-12-04). An <svg>'s width, height and stroke-width are attributes, and an attribute cannot read a variable, so these are the ONLY values an icon may type:… |
| `--icon-18` | `18px` | 0 | Icons (2026-12-04). An <svg>'s width, height and stroke-width are attributes, and an attribute cannot read a variable, so these are the ONLY values an icon may type:… |
| `--icon-20` | `20px` | 0 | Icons (2026-12-04). An <svg>'s width, height and stroke-width are attributes, and an attribute cannot read a variable, so these are the ONLY values an icon may type:… |
| `--icon-28` | `28px` | 0 |  |
| `--icon-30` | `30px` | 0 |  |
| `--icon-32` | `32px` | 0 |  |
| `--icon-36` | `36px` | 0 |  |
| `--icon-40` | `40px` | 0 |  |
| `--icon-48` | `48px` | 0 |  |
| `--icon-stroke-thin` | `1.3` | 0 |  |
| `--icon-stroke-light` | `1.5` | 0 |  |
| `--icon-stroke` | `1.8` | 1 |  |
| `--icon-stroke-medium` | `2` | 0 |  |
| `--icon-stroke-bold` | `2.5` | 0 |  |

### Corner radius

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--radius` | `10px` | 40 |  |
| `--radius-hair` | `2px` | 5 | bar tops, tiny chips |
| `--radius-xs` | `4px` | 9 |  |
| `--radius-sm` | `6px` | 34 |  |
| `--radius-btn` | `8px` | 43 |  |
| `--radius-lg` | `16px` | 8 |  |
| `--radius-pill` | `999px` | 24 |  |
| `--radius-round` | `50%` | 40 | A circle. Not the pill: 50% on a non-square box is an ellipse. |

### Line widths (borders, outlines, chart strokes)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--bw-hair` | `.5px` | 7 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |
| `--bw-1` | `1px` | 129 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |
| `--bw-1-5` | `1.5px` | 17 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |
| `--bw-2` | `2px` | 39 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |
| `--bw-2-5` | `2.5px` | 4 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |
| `--bw-3` | `3px` | 7 | Line widths: every border, outline, outline offset and chart stroke (2026-12-04). The hairline is half a pixel: one device pixel on a phone, a full pixel where the screen cannot draw a half. |

### Tint strengths (how much of a colour shows)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--tint-6` | `6%` | 2 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-8` | `8%` | 15 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-10` | `10%` | 12 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-12` | `12%` | 11 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-15` | `15%` | 14 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-20` | `20%` | 11 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-25` | `25%` | 6 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-30` | `30%` | 17 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-35` | `35%` | 12 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-40` | `40%` | 10 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-45` | `45%` | 10 | Tint strengths (2026-12-04): how much of a colour shows when it is mixed with nothing (a wash behind a row, a soft border, a quieter text colour, a scrim) or into another colour. Every 5% from 10… |
| `--tint-50` | `50%` | 6 |  |
| `--tint-55` | `55%` | 3 |  |
| `--tint-60` | `60%` | 18 |  |
| `--tint-65` | `65%` | 2 |  |
| `--tint-70` | `70%` | 20 |  |
| `--tint-75` | `75%` | 3 |  |
| `--tint-80` | `80%` | 7 |  |
| `--tint-85` | `85%` | 2 |  |
| `--tint-90` | `90%` | 1 |  |
| `--tint-95` | `95%` | 1 |  |

### Blur

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--blur-sm` | `4px` | 3 | Blur behind a floating label or bar (backdrop-filter). |
| `--blur-md` | `6px` | 2 | Blur behind a floating label or bar (backdrop-filter). |
| `--blur-lg` | `12px` | 1 | Blur behind a floating label or bar (backdrop-filter). |
| `--picker-icon-invert` | `.6` | 1 | the browser's own calendar glyph in a date field, greyed to sit with --muted |

### Shadows and glow

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--shadow-1` | `0 1px 4px rgba(0,0,0,.18)` | 7 | Elevation ── four levels, same light source: offset and blur double as a surface lifts. Pick by ROLE, never by eye: 1 a control on a surface (toggle knob, select box) 2 a card resting on the page… |
| `--shadow-2` | `0 2px 12px rgba(0,0,0,.18)` | 5 |  |
| `--shadow-3` | `0 4px 16px rgba(0,0,0,.25)` | 7 |  |
| `--shadow-4` | `0 8px 32px rgba(0,0,0,.4)` | 5 |  |
| `--glow-success` | `0 0 6px var(--success)` | 1 | the server-status dot |
| `--shadow-ring-tag` | `0 0 0 3px color-mix(in srgb, var(--tag-type) 20%, transparent)` | 1 | ranking game: hover |
| `--shadow-ring-win` | `0 0 0 3px color-mix(in srgb, var(--tg-ink) 25%, transparent)` | 1 | ranking game: winner |
| `--shadow-btn-hover` | `0 1px 6px color-mix(in srgb, var(--black) 20%, transparent)` | 2 |  |

### Chart and canvas marks (px: a canvas does not follow text size)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--chart-trace` | `1.2px` | 1 | the beat scope's waveform line |
| `--chart-glow` | `3px` | 1 | glow around a dot on the Measure plot (canvas shadow blur) |
| `--chart-fs-label` | `9px` | 2 | text drawn on a canvas chart: axis values, TICK / TOCK |
| `--chart-font-axis` | `monospace` | 1 | axis values on the Measure plot: the browser's own fixed-width face, as it always was |
| `--chart-dot-min` | `1.5px` | 1 | the smallest a plot dot may be drawn (radius) |
| `--chart-point` | `2.5px` | 1 | a point on a Stats line chart (radius) |
| `--chart-dot` | `3.5px` | 0 | one day's reading on the accuracy trend (radius; mirrored in CHART_DOT_R) |
| `--chart-dot-row` | `4.5px` | 0 | a watch's latest reading on its accuracy strip (radius; mirrored in CHART_DOT_R) |
| `--chart-dot-focus` | `5px` | 1 | the newest day's dot, and a hovered point (radius; mirrored in CHART_DOT_R) |
| `--chart-dash` | `5px` | 1 | dash length of the market-value line; its gap is --size-1 |
| `--chart-hole` | `62%` | 1 | the hole in the use-case doughnut |

### Share card (fixed bitmap, px on purpose)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--card-fs-name` | `44px` | 1 | share card: the watch name |
| `--card-fs-rate` | `72px` | 1 | share card: the rate |
| `--card-fs-sub` | `34px` | 2 | share card: beat error / bph line, and the wordmark |
| `--card-fs-amp` | `40px` | 1 | share card: the amplitude readout |
| `--card-radius` | `28px` | 3 | share card: corner of the plot and scope panels |
| `--card-yr-fs-label` | `30px` | 1 | year picture: the "2026 ON THE WRIST" line and the labels under the numbers |
| `--card-yr-fs-sub` | `38px` | 0 | year picture: the watch's brand, "% of members", the wrotate.com line |
| `--card-yr-fs-name` | `54px` | 0 | year picture: the member's name, the hero watch's name |
| `--card-yr-fs-num` | `88px` | 1 | year picture: the numbers |
| `--card-yr-fs-type` | `100px` | 0 | year picture: the type name |
| `--card-yr-fs-initials` | `170px` | 1 | year picture: the initials on the hero tile when there is no photo |
| `--card-yr-hero` | `480px` | 1 | year picture: the hero watch's circle (diameter) |
| `--card-yp-fs-label` | `22px` | 0 | year preview: the "2026 ON THE WRIST" line |
| `--card-yp-fs-name` | `34px` | 0 | year preview: the member's name |
| `--card-yp-fs-type` | `52px` | 0 | year preview: the type name |
| `--card-yp-fs-num` | `52px` | 0 | year preview: the numbers (a long one shrinks to fit its column) |
| `--card-yp-fs-sub` | `24px` | 0 | year preview: "% of members" and the hero watch's name |
| `--card-yp-fs-stat` | `15px` | 0 | year preview: the labels under the numbers |
| `--card-yp-fs-foot` | `20px` | 0 | year preview: the wrotate.com line |
| `--card-yp-fs-initials` | `64px` | 1 | year preview: the initials on the hero circle when there is no photo |
| `--card-yp-hero` | `260px` | 1 | year preview: the hero watch's circle (diameter) |

### Motion

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--dur-fast` | `.15s` | 85 | Motion |
| `--dur-base` | `.2s` | 22 | Motion |
| `--dur-slow` | `.3s` | 9 | Motion |
| `--dur-xslow` | `.5s` | 2 | Motion |
| `--dur-spin` | `.7s` | 3 | Loops, each named for what it is (2026-12-04): one turn of the spinner, one sweep of the loading shimmer, one breath of the gold pulse. --dur-none is "no motion" for people who ask for less of it:… |
| `--dur-shimmer` | `1.5s` | 1 | Loops, each named for what it is (2026-12-04): one turn of the spinner, one sweep of the loading shimmer, one breath of the gold pulse. --dur-none is "no motion" for people who ask for less of it:… |
| `--dur-pulse` | `2.4s` | 1 | Loops, each named for what it is (2026-12-04): one turn of the spinner, one sweep of the loading shimmer, one breath of the gold pulse. --dur-none is "no motion" for people who ask for less of it:… |
| `--dur-none` | `.01ms` | 2 | Loops, each named for what it is (2026-12-04): one turn of the spinner, one sweep of the loading shimmer, one breath of the gold pulse. --dur-none is "no motion" for people who ask for less of it:… |
| `--ease-standard` | `cubic-bezier(.4, 0, .2, 1)` | 1 |  |

### Opacity

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--opacity-ghost` | `.1` | 1 | a watermark |
| `--opacity-faint` | `.3` | 7 | disabled, not yet, empty |
| `--opacity-dim` | `.5` | 20 | set aside: dragging, skipped, inactive rows |
| `--opacity-soft` | `.7` | 15 | secondary: quieter text and icons, locked |
| `--opacity-hover` | `.85` | 3 | pressed / hovered |
| `--opacity-lifted` | `.9` | 1 | picked up: the card that follows the finger while reordering |

### Breakpoints

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--bp-xs` | `375px` | 0 | Breakpoints. A media query cannot read a CSS variable, so these are the ONLY widths any @media may use (tests/design-system-tokens.test.js enforces it). The variables are here to name them and for… |
| `--bp-sm` | `420px` | 0 | Breakpoints. A media query cannot read a CSS variable, so these are the ONLY widths any @media may use (tests/design-system-tokens.test.js enforces it). The variables are here to name them and for… |
| `--bp-md` | `640px` | 0 | Breakpoints. A media query cannot read a CSS variable, so these are the ONLY widths any @media may use (tests/design-system-tokens.test.js enforces it). The variables are here to name them and for… |
| `--bp-lg` | `760px` | 0 | Breakpoints. A media query cannot read a CSS variable, so these are the ONLY widths any @media may use (tests/design-system-tokens.test.js enforces it). The variables are here to name them and for… |
| `--bp-xl` | `1060px` | 0 | Breakpoints. A media query cannot read a CSS variable, so these are the ONLY widths any @media may use (tests/design-system-tokens.test.js enforces it). The variables are here to name them and for… |

### Layers (z-index)

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--z-fab` | `90` | 3 | Layers ── one name per stacking layer, lowest first. A new fixed or absolute surface picks one of these; it does not invent a number. |
| `--z-raised` | `1` | 6 | stacking inside one component: a badge over a photo, a menu over its card |
| `--z-raised-2` | `2` | 7 | stacking inside one component: a badge over a photo, a menu over its card |
| `--z-raised-3` | `3` | 3 | stacking inside one component: a badge over a photo, a menu over its card |
| `--z-dropdown` | `10` | 1 | stacking inside one component: a badge over a photo, a menu over its card |
| `--z-card-menu` | `20` | 1 | stacking inside one component: a badge over a photo, a menu over its card |
| `--z-header` | `100` | 2 |  |
| `--z-modal` | `200` | 3 |  |
| `--z-modal-top` | `210` | 1 |  |
| `--z-nav` | `300` | 1 |  |
| `--z-modal-high` | `300` | 3 |  |
| `--z-toast` | `400` | 2 |  |
| `--z-toast-top` | `410` | 1 |  |
| `--z-auth` | `500` | 1 |  |
| `--z-menu` | `999` | 2 |  |
| `--z-skip` | `4000` | 1 |  |
| `--z-popover-backdrop` | `9998` | 1 |  |
| `--z-popover` | `9999` | 5 |  |
| `--z-top` | `10000` | 1 |  |

### Everything else

| Token | Value | Uses | What it is for |
|---|---|---|---|
| `--gold-deep` | `var(--gold-deep-fixed)` | 41 | The deep gold: gold ink on the badge / promo cream (clears AA where --gold fails) and the pressed state of a gold button. Took over --badge-accent/-close/-deep and --promo-gold-deep 2026-09-23. |
| `--gold-deep-fixed` | `#6E5514` | 4 | The same deep gold where the ground does not follow the theme (the promo band is gold in dark too). The value lives here; --gold-deep points at it in light and is overridden in dark. |
| `--dial-face` | `#f6f0e1` | 4 | Clock dial ── a cream watch face with dark hands, the SAME in both themes (a dial is an object, like the timegrapher readout), so not overridden in dark. |
| `--dial-ink` | `#2a2416` | 4 | Clock dial ── a cream watch face with dark hands, the SAME in both themes (a dial is an object, like the timegrapher readout), so not overridden in dark. |
| `--dial-box` | `#fffdf7` | 1 | Clock dial ── a cream watch face with dark hands, the SAME in both themes (a dial is an object, like the timegrapher readout), so not overridden in dark. |
| `--dial-line` | `#d9cfb6` | 3 | Clock dial ── a cream watch face with dark hands, the SAME in both themes (a dial is an object, like the timegrapher readout), so not overridden in dark. |
| `--dial-acc` | `#87661a` | 3 | seconds hand: the light theme's gold, fixed |
| `--dial-moon` | `#f3dfa0` | 1 |  |
| `--dial-sky-1` | `#22346b` | 2 |  |
| `--dial-sky-2` | `#4c79b8` | 1 |  |


## Roles

What an element says it is. Change one of these to restyle every place that uses it.

| Role | Declarations |
|---|---|
| `.text-meta` | color: var(--muted); font-size: var(--fs-sm); |
| `.text-caption` | color: var(--muted); font-size: var(--fs-xs); |
| `.text-caption-xs` | color: var(--muted); font-size: var(--fs-2xs); |
| `.text-secondary` | color: var(--muted); font-size: var(--fs-base); |
| `.text-body` | color: var(--muted); font-size: var(--fs-base); line-height: var(--lh-body); |
| `.text-body-lg` | color: var(--muted); font-size: var(--fs-md); line-height: var(--lh-body); |
| `.text-default` | color: var(--text); font-size: var(--fs-base); |
| `.text-alert` | color: var(--danger-text); font-size: var(--fs-base); |
| `.title-lg` | color: var(--text); font-size: var(--fs-xl); font-weight: var(--fw-bold); |
| `.title-sm` | font-size: var(--fs-body); font-weight: var(--fw-bold); |
| `.title-xs` | font-size: var(--fs-md); font-weight: var(--fw-semibold); |
| `.label-xs` | color: var(--muted); font-size: var(--fs-2xs); letter-spacing: var(--ls-tight); text-transform: uppercase; |
| `.eyebrow-xs` | color: var(--gold-text); font-size: var(--fs-2xs); font-weight: var(--fw-bold); letter-spacing: var(--ls-eyebrow); text-transform: uppercase; |
| `.row` | display: flex; align-items: center; gap: var(--space-2); |
| `.row-tight` | display: flex; align-items: center; gap: var(--space-1-5); |
| `.row-lg` | display: flex; align-items: center; gap: var(--space-3); |
| `.row-between` | display: flex; align-items: center; justify-content: space-between; |
| `.row-center` | display: flex; align-items: center; justify-content: center; |
| `.row-start` | display: flex; align-items: flex-start; gap: var(--space-2); |
| `.row-start-lg` | display: flex; align-items: flex-start; gap: var(--space-3); |
| `.row-inline` | display: inline-flex; align-items: center; gap: var(--space-1-5); |
| `.row-pad` | padding: var(--space-1-5) 0; |
| `.list-row` | display: flex; align-items: center; gap: var(--space-3); padding-top: var(--space-3); padding-bottom: var(--space-3); |
| `.list-row-compact` | display: flex; align-items: center; gap: var(--space-2); padding-top: var(--space-1-5); padding-bottom: var(--space-1-5); |
| `.box-row` | display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2-5) var(--space-3-5); background: var(--surface2); border: var(--bw-1) solid var(--border); border-radius: var(--radius-btn); |
| `.panel` | background: var(--surface); border: var(--bw-1) solid var(--border); border-radius: var(--radius); |
| `.panel-pad-2-5x3` | padding: var(--space-2-5) var(--space-3); |
| `.panel-pad-3` | padding: var(--space-3); |
| `.panel-pad-3x3-5` | padding: var(--space-3) var(--space-3-5); |
| `.panel-pad-3x4` | padding: var(--space-3) var(--space-4); |
| `.panel-pad-3-5x4` | padding: var(--space-3-5) var(--space-4); |
| `.panel-pad-4x5` | padding: var(--space-4) var(--space-5); |
| `.img-cover` | display: block; width: 100%; height: 100%; object-fit: cover; |
| `.img-avatar` | width: 100%; height: 100%; object-fit: cover; border-radius: var(--radius-round); |
| `.img-avatar-sm` | width: var(--size-8); height: var(--size-8); border-radius: var(--radius-round); object-fit: cover; flex-shrink: 0; |
| `.avatar-2xs` | width: var(--size-6); height: var(--size-6); |
| `.avatar-xs` | width: var(--size-7); height: var(--size-7); |
| `.avatar-sm` | width: var(--size-8); height: var(--size-8); |
| `.avatar-md` | width: var(--size-9); height: var(--size-9); |
| `.avatar-lg` | width: var(--size-10); height: var(--size-10); |
| `.avatar-xl` | width: var(--size-12); height: var(--size-12); |
| `.avatar-2xl` | width: var(--size-18); height: var(--size-18); |
| `.modal-section-summary` | font-weight: var(--fw-normal); letter-spacing: 0; text-overflow: ellipsis; white-space: nowrap; flex: 1; margin-left: var(--space-2); |
| `.badge-body` | color: var(--badge-text); font-size: var(--fs-sm); line-height: var(--lh-body); |

Besides these, ~450 single-purpose classes carry one declaration each (`.u-mb-3` = `margin-bottom: var(--space-3)`).
They are generated, named after the token they read, and not something a redesign edits by hand.

## Components

| Selector | Declarations |
|---|---|
| `.yr-overlay, .promo-tag, .promo-band, .promo-recap` | --promo-line: #D9C48A; --promo-cta-fg: var(--white); --promo-radius: 14px; --promo-radius-shot: 12px; --promo-fs-streak: 52px; --promo-fs-mark: … |
| `.hidden` | display: none !important; |
| `.eyebrow, .profile-page-section-title, .help-section-title` | font-size: var(--fs-sm); font-weight: var(--fw-bold); letter-spacing: var(--ls-eyebrow); text-transform: uppercase; color: var(--gold-text); |
| `.eyebrow-muted` | color: var(--muted); |
| `.btn-close, .modal-close` | background: none; border: none; color: var(--muted); cursor: pointer; line-height: var(--lh-none); transition: color var(--dur-fast); |
| `.btn-close:hover, .modal-close:hover` | color: var(--text); |
| `.modal-close` | position: absolute; top: var(--size-2); right: var(--size-3); font-size: var(--fs-2xl); opacity: var(--opacity-soft); transition: opacity … |
| `.modal-close:hover` | opacity: 1; |
| `.pill, .vis-badge, .pi-card-conf` | display: inline-flex; align-items: center; gap: var(--space-1); font-size: var(--fs-xs); font-weight: var(--fw-semibold); padding: … |
| `.card` | background: var(--surface); border: var(--bw-1) solid var(--border); border-radius: var(--radius); padding: var(--space-5); min-width: 0; |
| `.card-label, .club-section-label, .notif-panel-header` | font-size: var(--fs-sm); font-weight: var(--fw-bold); letter-spacing: var(--ls-eyebrow); text-transform: uppercase; color: var(--muted); |
| `.card-label` | margin-bottom: var(--space-4); |
| `.form-group` | margin-bottom: var(--space-3-5); |
| `.form-row` | display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3-5); |
| `.field-error-msg` | color: var(--danger-text); font-size: var(--fs-sm); margin-top: var(--space-1); animation: fieldErrorIn var(--dur-base) ease; |
| `.btn` | padding: var(--space-2-5) var(--space-4); border-radius: var(--radius-btn); border: none; font-size: var(--fs-base); font-weight: … |
| `.btn-lg` | padding: var(--space-2-5) var(--space-4); font-size: var(--fs-base); |
| `.btn-primary` | background: var(--gold); color: var(--on-gold); |
| `.btn-primary:hover, .btn-cta:hover` | background: var(--gold-deep); |
| `.btn-primary:disabled` | opacity: var(--opacity-faint); cursor: not-allowed; |
| `.btn-ghost` | background: var(--surface2); color: var(--text); border: var(--bw-1) solid var(--border); |
| `.btn-ghost:hover` | border-color: var(--gold); color: var(--gold-text); |
| `.btn-danger` | background: color-mix(in srgb, var(--danger) var(--tint-10), transparent); color: var(--danger-text); border: var(--bw-1) solid color-mix(in srgb, … |
| `.btn-danger:hover` | background: color-mix(in srgb, var(--danger) var(--tint-20), transparent); |
| `.btn-danger-solid` | background: var(--danger-fill); color: var(--white); |
| `.btn-ai` | background: var(--badge-bg); color: var(--gold-deep); border: var(--bw-1) solid var(--badge-border); font-weight: var(--fw-medium); |
| `.btn-ai:hover` | border-color: var(--gold-deep); |
| `.btn-ai:disabled` | opacity: var(--opacity-soft); cursor: not-allowed; |
| `.btn-cta` | display: inline-block; background: var(--gold); color: var(--on-gold); font-weight: var(--fw-semibold); font-size: var(--fs-md); border: none; … |
| `.btn-round` | width: var(--size-8); height: var(--size-8); border-radius: var(--radius-round); background: none; border: none; color: var(--muted); cursor: … |
| `.btn-round:hover` | box-shadow: var(--ring); color: var(--text); |
| `.btn-scrim` | position: absolute; width: var(--size-7); height: var(--size-7); border-radius: var(--radius-round); background: var(--scrim); color: … |
| `.btn-sm` | padding: var(--space-1-5) var(--space-3); font-size: var(--fs-sm); |
| `.btn-icon` | padding: var(--space-1-5) var(--space-2); background: none; border: none; color: var(--muted); cursor: pointer; font-size: var(--fs-base); … |
| `.btn-icon:hover` | color: var(--danger-text); |
| `.chips` | display: flex; flex-wrap: wrap; gap: var(--space-2); |
| `.chip` | background: var(--surface2); border: var(--bw-1) solid var(--border); border-radius: var(--radius-pill); padding: var(--space-1-5) … |
| `.chip:hover` | border-color: var(--gold); color: var(--text); |
| `.chip.selected, .acc-chip.active` | background: var(--gold-dim); border-color: var(--gold); color: var(--gold-deep); |
| `.btn-loading` | opacity: var(--opacity-soft); cursor: not-allowed; |
| `.tag-pill, .coll-tag-chip, .coll-sort-chip, .acc-chip, .chart-range-btn, .mp-pill` | background: var(--surface2); border: var(--bw-1) solid var(--border); color: var(--muted); font-size: var(--fs-sm); font-weight: var(--fw-medium); … |
| `.tag-pill:hover` | border-color: var(--badge-border); color: var(--gold-deep); |
| `.tag-pill.active` | background: var(--badge-bg); border-color: var(--badge-border); color: var(--gold-deep); font-weight: var(--fw-semibold); |
| `.tag-pill.suggested` | border-color:var(--badge-border); color: var(--gold-deep); border-style: dashed; |
| `.modal-section` | border-top: var(--bw-1) solid var(--border); margin-top: var(--space-3-5); |
| `.modal-section-hdr, .prof-section-hdr` | display: flex; justify-content: space-between; align-items: center; background: none; border: none; width: 100%; text-align: left; cursor: … |
| `.modal-section-hdr` | padding: var(--space-2) 0 var(--space-1-5); |
| `.modal-section-hdr:hover .modal-section-hdr-label, .prof-section-hdr:hover .prof-section-label` | color: var(--text); |
| `.modal-section-hdr-label, .prof-section-label` | font-size: var(--fs-xs); font-weight: var(--fw-bold); letter-spacing: var(--ls-tight); text-transform: uppercase; color: var(--muted); transition: … |
| `.modal-section-chevron, .prof-section-chevron` | font-size: var(--fs-2xs); color: var(--muted); transition: transform var(--dur-base); display: inline-block; line-height: var(--lh-none); |
| `.modal-section-chevron` | margin-left: var(--space-1); |
| `.modal-section-chevron.open, .prof-section-chevron.open` | transform: rotate(90deg); |
| `.modal-section-body` | padding-bottom: var(--space-1); |
| `.modal-section-body.collapsed, .prof-section-body.collapsed` | display: none; |
| `.overlay` | position: fixed; inset: 0; background: color-mix(in srgb, var(--black) var(--tint-70), transparent); backdrop-filter: blur(var(--blur-sm)); … |
| `.overlay.hidden` | display: none; |
| `.modal-title` | font-size: var(--fs-xl); font-weight: var(--fw-bold); margin-bottom: var(--space-6); |
| `.modal-actions` | display: flex; gap: var(--space-2-5); margin-top: var(--space-6); |
| `.table-wrap` | overflow-x: auto; max-height: var(--size-80); overflow-y: auto; |
| `.empty` | text-align: center; padding: var(--space-10) var(--space-4); color: var(--muted); |
| `.empty-icon` | font-size: var(--fs-4xl); opacity: var(--opacity-faint); margin-bottom: var(--space-3); |
| `.empty-text` | font-size: var(--fs-body); font-weight: var(--fw-bold); color: var(--text); margin-bottom: var(--space-1); |
| `.empty-sub` | font-size: var(--fs-base); opacity: var(--opacity-soft); |
| `.empty-compact` | padding: var(--space-6) var(--space-4); font-size: var(--fs-base); |
| `.form-row-3` | display: grid; grid-template-columns: 1fr 1fr 1fr; gap: var(--space-3-5); |
| `.form-row-3 > .form-group` | min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; |
| `.dm-msg` | display: flex; align-items: flex-end; gap: var(--space-1); margin-bottom: var(--space-2); |
| `.dm-msg-own` | flex-direction: row-reverse; |
| `.dm-msg-pending` | opacity: var(--opacity-soft); |
| `.dm-bubble` | max-width: 80%; min-width: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius); background: var(--surface2); border: … |
| `.dm-msg-own .dm-bubble` | background: var(--gold-dim); border-color: var(--gold); |
| `.dm-card` | padding: var(--space-2); |
| `.dm-composer` | position: sticky; bottom: 0; z-index: var(--z-raised); background: var(--bg); padding: var(--space-2) 0; |
| `.form-label, label` | font-size: var(--fs-sm); color: var(--muted); letter-spacing: var(--ls-tight); text-transform: uppercase; display: block; margin-bottom: … |
| `.w-brand-display, .wl-brand-display` | background: transparent !important; border: none !important; border-bottom: var(--bw-1) dotted var(--muted) !important; border-radius: 0 … |
| `.w-brand-display:focus, .wl-brand-display:focus` | outline: none; border-bottom-color: var(--text) !important; box-shadow: none !important; |
| `.field-error input, .field-error select, .field-error textarea` | border-color: var(--danger) !important; |
| `.field-shake` | animation: fieldShake var(--dur-slow) ease; |
| `.toggle-row` | display:flex; align-items:center; justify-content:space-between; padding:var(--space-2) 0; |
| `.toggle-label` | font-size:var(--fs-base); color:var(--text); |
| `.toggle-switch` | position:relative; display:inline-block; width:var(--size-10); height:var(--size-6); flex-shrink:0; |
| `.toggle-switch input` | opacity:0; width:0; height:0; |
| `.toggle-slider` | position:absolute; top:0; left:0; right:0; bottom:0; background:var(--surface2); border:var(--bw-1) solid var(--border); border-radius: … |
| `.toggle-slider::before` | content:''; position:absolute; height:var(--size-4); width:var(--size-4); left:var(--size-0-5); bottom:var(--size-0-5); background:var(--muted); … |
| `.toggle-switch input:checked + .toggle-slider` | background:var(--gold); border-color:var(--gold); |
| `.toggle-switch input:checked + .toggle-slider::before` | transform:translateX(18px); background:var(--black); |
| `.modal` | background: var(--surface); border: var(--bw-1) solid var(--border); border-radius: var(--radius-lg); padding: var(--space-7); width: 100%; … |
| `.modal-fit` | display: flex; flex-direction: column; |
| `.modal-fit > *` | flex: none; |
| `.modal-fit > .modal-fit-img` | flex: 0 1 auto; min-height: 0; width: 100%; object-fit: contain; |
| `.modal-fit > .modal-fit-body` | flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; |
| `.modal-fit-body > *` | flex: none; |
| `.modal-fit-body > .modal-fit-pair` | flex: 0 1 auto; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: minmax(0, 1fr); gap: var(--space-2); … |
| `.modal-fit-pair > img` | width: 100%; height: 100%; min-height: 0; object-fit: contain; |
| `.toast` | position: fixed; bottom: var(--size-7); right: var(--size-7); background: var(--surface); border: var(--bw-1) solid var(--border); border-radius: … |
| `.toast.success` | border-color: color-mix(in srgb, var(--success) var(--tint-45), transparent); color: var(--success-text); |
| `.toast.error` | border-color: color-mix(in srgb, var(--danger) var(--tint-45), transparent); color: var(--danger-text); |
| `.toast.show` | transform: translateY(0); opacity: 1; |
| `.toast-tap` | z-index: var(--z-toast-top); |
| `.toast-tap.show` | pointer-events: auto; cursor: pointer; |
| `.spinner` | display: inline-block; width: var(--size-4); height: var(--size-4); border: var(--bw-2) solid var(--border); border-top-color: var(--gold); … |
| `.spinner-sm` | width: var(--size-3); height: var(--size-3); vertical-align: middle; |
| `.spinner-md` | width: var(--size-6); height: var(--size-6); |
| `.spinner-current` | border-color: color-mix(in srgb, currentColor var(--tint-30), transparent); border-top-color: currentColor; |
| `.spinner-lg` | width: var(--size-9); height: var(--size-9); border-width: var(--bw-3); |
| `.item-title` | font-size: var(--fs-base); font-weight: var(--fw-semibold); margin-bottom: var(--space-1); |
| `.note-md, .username-field .username-prefix, .af2-btn-skip, .feed-action-btn, .promo-recap-trend-sub` | font-size: var(--fs-md); color: var(--muted); |
| `.text-muted` | color: var(--muted); |
| `.text-gold` | color: var(--gold-text); |
| `.text-gold-strong` | color: var(--gold-text); font-weight: var(--fw-semibold); |
| `.text-danger` | color: var(--danger-text); |
| `.text-success` | color: var(--success-text); |
| `.divider-top` | margin: var(--space-3) 0; border-top: var(--bw-1) solid var(--border); padding-top: var(--space-3); |
| `.stack-1` | margin-bottom: var(--space-1); |
| `.stack-1-5` | margin-bottom: var(--space-1-5); |
| `.stack-2` | margin-bottom: var(--space-2); |
| `.stack-2-5` | margin-bottom: var(--space-2-5); |
| `.stack-3` | margin-bottom: var(--space-3); |
| `.stack-4` | margin-bottom: var(--space-4); |
| `.stack-5` | margin-bottom: var(--space-5); |
| `.grow` | flex: 1; |
| `.grow-clip` | flex: 1; min-width: 0; |
| `.btn-block` | width: 100%; |
| `.btn-grow` | flex: 1; |
| `.btn-xs` | font-size: var(--fs-sm); padding: var(--space-1) var(--space-2-5); |
| `.btn-md` | font-size: var(--fs-base); padding: var(--space-2) var(--space-3); |
| `.field.field-compact` | width: 100%; padding: var(--space-1); border-radius: var(--radius-sm); border: var(--bw-1) solid var(--border); background: var(--surface); color: … |
| `.btn-plain` | background: none; border: none; color: var(--muted); cursor: pointer; padding: var(--space-1); |
| `.sr-only` | position: absolute; width: var(--bw-1); height: var(--bw-1); padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; |
| `.btn-ghost-gold, .btn-ghost-gold:hover` | border-color: var(--gold); color: var(--gold-text); |
| `.btn-ghost-muted, .btn-ghost-muted:hover` | border-color: var(--border); color: var(--muted); |
| `.btn-ghost-danger, .btn-ghost-danger:hover` | border-color: var(--danger); color: var(--danger-text); |
| `.adm-panel` | margin: 0 0 var(--space-2-5); padding: var(--space-2) var(--space-2-5); border: var(--bw-hair) solid var(--border); border-radius: … |
| `.adm-panel-grid` | display: grid; grid-template-columns: minmax(0, 1.2fr) repeat(3, minmax(0, 1fr)); gap: var(--space-1) var(--space-2-5); align-items: baseline; |
| `.adm-panel-note` | margin-top: var(--space-1-5); |
| `.adm-panel-row` | display: contents; |
| `.adm-exp-name` | background: none; border: none; padding: 0; text-align: left; font: inherit; color: inherit; cursor: pointer; |
| `.adm-exp-name:hover` | color: var(--gold); |
| `.avatar, .profile-avatar-lg, .showcase-card-avatar, .wl-card-avatar, .pi-card-avatar, .af2-avatar, .profile-btn, .feed-user-avatar, .feed-wearing-watch-avatar, .promo-recap-thumb, .comment-avatar, .mention-ac-avatar, .club-card-avatar, .club-member-chip-avatar, .mp-owner-av, .post-avatar` | display: flex; align-items: center; justify-content: center; flex-shrink: 0; border-radius: var(--radius-round); |
| `.avatar-square, .showcase-card-avatar, .wl-card-avatar, .af2-avatar` | border-radius: var(--radius-btn); |
| `.avatar-gold, .profile-avatar-lg, .profile-btn, .feed-user-avatar, .comment-avatar, .mention-ac-avatar, .club-member-chip-avatar` | background: var(--gold); color: var(--black); font-weight: var(--fw-bold); |
| `.avatar-tint, .club-card-avatar, .club-detail-avatar, .rec-pick-avatar` | background: var(--gold-dim); color: var(--gold-text); |
| `.avatar img, .profile-avatar-lg img, .club-card-avatar img, .club-detail-avatar img, .club-member-chip-avatar img, .mp-owner-av img, .post-avatar img` | width: 100%; height: 100%; object-fit: cover; |
| `.tag, .card-tag, .enh-chip, .rec-tag, .af2-warn-chip` | font-size: var(--fs-2xs); color: var(--muted); background: var(--surface2); border-radius: var(--radius-xs); padding: var(--space-0-5) … |
| `.page-header, .stats-top` | display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--space-6); flex-wrap: wrap; gap: var(--space-4); |

## Promo cards (fixed palette)

A self-contained ticket palette, unaffected by the app theme except where noted.

| Token | Value | What it is for |
|---|---|---|
| `--promo-line` | `#D9C48A` |  |
| `--promo-cta-fg` | `var(--white)` |  |
| `--promo-edge` | `inset 0 1px 0 color-mix(in srgb, var(--watch-gold) 25%, transparent), inset 0 -1px 0 color-mix(in srgb, var(--watch-gold) 25%, transparent)` |  |

## If you want to propose a new look

The most useful deliverable is **a replacement set of token values** — the same names, new values, for both
themes — plus a note on anything in "What it must not break" you want to challenge and why. Everything in the
app rereads those tokens, so a full re-skin is a single file change, and I can render before/after screenshots
of every screen from it.
