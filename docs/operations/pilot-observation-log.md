# Pilot observation log — sessions with the first owners

P23.3 needs one record per observed session, written the same day, in the same
shape. The goal is not a transcript; it is a defensible list of *where owners
hesitated*, so a repeat becomes a fix and a one-off stays a note.

## Rules

1. **Pseudonymous only.** Record the owner code from the enrolment CSV, never a name, phone number, address or account id.
2. **Write within the session's day.** A log written a week later records the operator's theory, not the event.
3. **Record what happened, then what you think.** Keep the two columns separate; an interpretation typed into the facts field is how a guess becomes evidence.
4. **One row per hesitation moment**, not per session. A session with no hesitation still gets a row (the empty case is data).
5. **Times are wall-clock in `Asia/Hong_Kong`**, with the session start. Time-to-first-task is measured, not estimated.

## Session header

| Field | Value |
|---|---|
| Owner code | `o-…` (from the enrolment CSV) |
| Market / locale | HK · zh-HK / en |
| Industry | 餐飲 / 零售 / … |
| Device | owner's phone / operator laptop / both |
| Date and start time | `2026-11-24 14:05 HKT` |
| Operator | initials |
| Consent to observe | yes / no (if no, stop here) |
| Cohort week | 2026-W48 |

## Hesitation rows

| # | Minute | Screen | What the owner did (fact) | What it might mean (interpretation) | Repeat? | Owner's own words (translated, quoted) |
|---|---|---|---|---|---|---|
| 1 | 0:00–2:10 | Sign-in | Asked which email to use; tried the shop's public address first | Confuses the sign-in address with the public contact address | | "我用舖頭個 email 得唔得？" |
| 2 | | | | | | |

**Repeat column:** `first time` / `seen again (n)` — only repeats are eligible to become fixes this week.

## Session footer

| Field | Value |
|---|---|
| Reached Today without help? | yes / no (and how much help) |
| Opened a task? | yes / no |
| Finished a task to delivery? | yes / no; minutes to first delivery: __ |
| Turned on the weekly email? | yes / no / not shown |
| Used the photo tool? | linked out / returned with an image / skipped |
| Anything the owner asked for that we do not have | free text |
| Follow-up promised | none / the specific thing, and by when |

## After ten sessions

Aggregate before deciding what to fix:

| Pattern | Sessions | Eligible for a fix? |
|---|---|---|
| | | |

Rules for that table: a pattern seen once is a note; seen twice is a candidate; seen three or more times is a fix this week, with the fix named and one test or check that proves it. Anything requiring a product decision rather than a repair goes to the owner, not into the code.

## What this log must never contain

Passwords, magic-link URLs, session cookies, customer data from the owner's shop, message text from the weekly email beyond the task title, or screenshots showing a personal email address. If a screenshot is needed, redact first and store it beside the dated decision pack, not in this file.
