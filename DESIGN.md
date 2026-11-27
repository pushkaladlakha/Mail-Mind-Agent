---
name: Mail Mind
description: An editorial campus inbox with paper-like surfaces, forest selection marks, and a keyboard-first reading
  layout.
colors:
  forest: '#1E4D3B'
  forest-hover: '#163B2D'
  night-forest: '#2D7358'
  night-forest-hover: '#358566'
  warm-paper: '#F7F6F2'
  white-sheet: '#FFFFFF'
  ink: '#171715'
  pencil: '#64635E'
  hairline: rgba(23, 23, 21, 0.08)
  charcoal: '#131312'
  night-sheet: '#1C1C1A'
  night-ink: '#F2F1EC'
  night-pencil: '#9B9A94'
  night-hairline: rgba(242, 241, 236, 0.1)
typography:
  display:
    fontFamily: Newsreader, Georgia, serif
    fontSize: 4.5rem
    fontWeight: 400
    lineHeight: 1
    letterSpacing: -0.025em
  display-mobile:
    fontFamily: Newsreader, Georgia, serif
    fontSize: 3rem
    fontWeight: 400
    lineHeight: 1
    letterSpacing: -0.025em
  reader-title:
    fontFamily: Newsreader, Georgia, serif
    fontSize: clamp(30px, 2.5vw, 38px)
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: -0.01em
  wordmark:
    fontFamily: Newsreader, Georgia, serif
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1
    letterSpacing: -0.01em
  body:
    fontFamily: Instrument Sans, ui-sans-serif, system-ui, sans-serif
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Instrument Sans, ui-sans-serif, system-ui, sans-serif
    fontSize: 12px
    fontWeight: 400
  landing-action:
    fontFamily: Instrument Sans, ui-sans-serif, system-ui, sans-serif
    fontSize: 12.5px
    fontWeight: 500
  metric:
    fontFamily: IBM Plex Mono, ui-monospace, monospace
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
rounded:
  count: 4px
  badge: 6px
  control: 8px
  summary: 12px
  plate: 16px
  showcase: 24px
spacing:
  step-4: 4px
  step-8: 8px
  step-12: 12px
  step-16: 16px
  step-24: 24px
  step-32: 32px
  step-48: 48px
  step-64: 64px
components:
  landing-action:
    backgroundColor: '{colors.forest}'
    textColor: '{colors.white-sheet}'
    typography: '{typography.landing-action}'
    rounded: '{rounded.control}'
    height: 34px
    padding: 0 14px
  landing-action-hover:
    backgroundColor: '{colors.forest-hover}'
  toolbar-action:
    width: 32px
    height: 32px
    rounded: '{rounded.control}'
  bucket-link:
    typography: '{typography.body}'
    rounded: '{rounded.control}'
    padding: 0 12px
  search-field:
    backgroundColor: '{colors.white-sheet}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    height: 36px
    padding: 0 12px
  category-chip:
    textColor: '{colors.pencil}'
    rounded: '{rounded.badge}'
    padding: 4px 8px 4px 4px
  summary-card:
    backgroundColor: '{colors.white-sheet}'
    textColor: '{colors.ink}'
    rounded: '{rounded.summary}'
  selected-message:
    backgroundColor: '{colors.warm-paper}'
    textColor: '{colors.ink}'
    padding: 10px 24px 10px 10px
---

# Design System: Mail Mind

## Overview

**Creative North Star: "The Campus Desk"**

A student can move from a row of campus mail to one sentence they need to act on. A serif subject establishes what they are reading. Sender, time, and model confidence sit on quieter lines, so the subject keeps its place when the selection changes.

Surfaces feel paper-like and tactile. A fine border marks the edge of a search field, a pane, or a sheet of extracted facts. The public landing page gives the same typography more room and uses motion to explain how a message passes through the system.

**Key characteristics**

- Warm paper in light mode and charcoal in dark mode
- Forest marks for actions and selection
- Editorial subjects, compact controls, and aligned metadata

## Colors

**Primary.** Forest fills the landing call to action. In the workspace its most useful appearance is narrow: the left edge of the selected email and the underline on the active queue tab. The hover color deepens on warm paper and lightens on charcoal.

**Neutrals.** The rail uses the page canvas. The queue, inspector, and extracted summary use the sheet surface. Ink carries the subject and sender; pencil carries previews, times, field labels, and secondary actions. Hairlines are translucent in each theme, so the same divider works over both canvas and sheet. Generic shadcn primary controls resolve to foreground ink; the branded landing action has its own forest treatment.

**Selection.** Pair the forest selection mark with a change in surface or text weight.

## Typography

Newsreader gives the Mail Mind wordmark, inbox heading, and email subject an editorial voice. The landing wordmark grows from 48px on phones to 72px on desktop. The reader subject reaches 38px on desktop and uses 32px on phones. Give long subjects room to wrap.

Instrument Sans carries controls and reading copy. Sender, subject, preview, and timestamp form a compact hierarchy using weight, placement, and secondary ink. Counts and times use tabular numerals. IBM Plex Mono identifies model output such as inference latency and RF confidence. The animated landing tagline has its own Inter/system-sans canvas stack; ordinary UI text follows the shared body family. Hindi subjects and notices retain their original script through font fallback.

## Layout

The desktop inbox fills the viewport. A 220px rail anchors the queue and wider inspector. The top bar is 56px tall; the queue and reader scroll independently. At 900px and below, the rail narrows to 192px. At 780px and below, navigation, queue, and inspector become separate panes. Opening a message gives its subject the full phone width.

**Reading measure.** Align the subject, sender, summary, and original message to the same reading column. The inspector caps that column at 38rem, with 48px horizontal padding on wide screens and 16px on phones. Rows use smaller insets so senders, times, and confidence scores line up across messages.

The public landing page centers its headline in a full-height hero and gives each scroll demonstration its own space. The embedded interface preview has its own responsive layout: its rail drops out at 950px, and at 767px the selected summary sits beneath the queue.

## Elevation & Depth

A one-pixel hairline separates adjacent inbox panes. A tonal shift identifies the selected row, and the summary is a bordered sheet inside the reading column. The floating landing navbar and dark interface bezel are distinct surfaces. The bezel casts a soft, downward shadow; its bottom-edge pivot brings the sample inbox level as it reaches reading position.

## Shapes

Small radii distinguish counts and category badges from controls. Search and rail items use 8px corners. The summary has a 12px perimeter with a divider above its trace disclosure. Larger radii belong to the hero plate and the 24px showcase bezel. Email rows meet edge to edge.

## Components

- **Actions.** The forest landing button uses white text and a short hover lift. Inbox toolbar actions use compact icon buttons, accessible names, a surface change on hover, and an inset focus outline.
- **Navigation.** The landing navbar contracts into a floating strip as the hero exits. In the inbox, each priority bucket has a text label, a four-bar signal, and a right-aligned count. The current rail item gains a border and a sheet-colored fill.
- **Search.** The input sits inside a 36px bordered field. A leading magnifier and the “Search mail…” placeholder identify its purpose. Focusing the field strengthens its border.
- **Queue.** Keep sender and time on the first line. Place the subject and preview underneath, with RF confidence at the trailing edge. An unread dot and stronger subject distinguish unread mail. Selection adds a 2px forest edge. Desktop rows truncate long lines; phone subjects can wrap.
- **Reader.** A category badge and editorial subject lead into the sender details. Group action items and deadlines in the summary sheet. Its Pipeline trace disclosure exposes model readings on demand. Keep the original message legible below it.
- **Landing motion.** The monochrome WebGL wave and canvas tagline sit behind and below the wordmark respectively. Scroll reveals the two-line paragraph and turns the wide wave figure into three cards. The interface preview flattens from 34° on desktop or 24° on mobile. Reduced motion supplies a still wave, readable tagline, and flat preview.

## Do's and Don'ts

- Do keep a deadline and its source email within the same reading flow.
- Do use neutral text labels alongside priority signals and keep keyboard focus visible.
- Don’t assign a decorative color to each priority bucket.
- Don’t carry the landing shader, card tilt, or particle animation into routine inbox controls.
