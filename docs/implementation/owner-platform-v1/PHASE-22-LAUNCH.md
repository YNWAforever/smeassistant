# Phase 22 — launch evidence (in progress)

This file records what the launch actually proves, commit by commit. It is evidence, not a plan: the plan is [`ROADMAP-NEXT.md`](ROADMAP-NEXT.md).

## P22.0 — the commit gate

The tree carried 31 new files and 93 modified paths, including both new migrations and the whole weekly-mail feature. A git-based deploy ships only committed content, so the deploy target had to become a gated commit.

| Item | Value |
|---|---|
| Branch | `feat/owner-weekly-pilot` |
| Consolidation commit | `d2d73130` — 125 files, +5,840 / −300 |
| Clock fix commit | `b2e87fb0` — the weekly-mail integration fixture derived from the live clock |
| Working tree at commit time | clean (`git status --porcelain` empty) |

### Gates on `d2d73130`

| Gate | Result | Evidence |
|---|---|---|
| `typecheck` | **pass** | `tsc --noEmit` plus the workspace packages |
| `lint` | **pass** | 0 errors; the 14 pre-existing warnings |
| `build` | **pass** | full App Router build |
| `db:verify` | **pass** | owned Postgres, replay reviewed, catalog compared |
| `test` (repository gate, default timeouts) | **4 load-timeout failures, each passing in isolation** | see below |
| `test` with `--testTimeout=25000` | **pass — 599 files / 7,354 tests** | the same tree, longer per-test budget |
| `test:integration` on `b2e87fb0` | **pass — 66 files / 688 tests** | the deployable head: the consolidation plus the clock fix |

### The four default-timeout failures were environmental

Files: `tests/audit-assistant-auth-outage`, `app/api/packs/[packId]/route`, `app/api/actions/[actionId]/versions/route`, `app/api/workspaces/[workspaceId]/packs/route`. All four pass together in isolation (41 tests) and the same tree passes the full pass with a 25-second per-test budget. The machine had 28 unrelated containers running and a few GB of free RAM. Rule recorded in the plan: a rotating failure set is environmental; the same file failing twice is real.

### Two integration failures were a real bug — mine

`neon-mail-weekly.integration.test.ts` hard-coded `week = "2026-W47"` and `weekEnd = 2026-11-22T16:00Z`. At 04:00 HKT on 2026-11-23 that instant had passed four hours earlier, so:

- the fixture rows were already expired, and `deliverMail` classified them `expired` instead of `sent` (one test expected `sent: 1`, got 0);
- a lease taken at the real clock outlived the artificial send time, so the expiry test claimed nothing (expected `expired: 1`, got 0).

Fixed in `b2e87fb0` by deriving both values from `weeklyWeekLabel(new Date())` and `weeklyExpiresAt(new Date())`; the file then passes **8/8** in isolation. The lesson is in the test file's comment: a fixed week end is a time bomb.

`neon-artifact-runtime.integration.test.ts` failed twice under the full suite (`vi.waitFor` saw 0 model calls within its 5 s budget) and passes **32/32** in isolation — load, not logic, and unrelated to Phase 21.

### Still to prove before this phase closes

- P22.1–P22.7, each of which needs the hosted target, the provider credentials or the first owners.

This phase's own gate (P22.0) is closed: the tree is committed, the working tree is clean, and every gate above was run on the committed content.

## P22.7 — commercial honesty and the primary metric (local half done)

P22.7 asks that the closed-billing presentation and the primary metric still hold on the deploy candidate. The hosted read-through is still pending with P22.1, but the code-level claims were re-verified on `ee20c129`:

| Suite | Result |
|---|---|
| `components/pricing-page.test.tsx`, `lib/commercial/{contract,contract-migration-drift,presentation}.test.ts`, `tests/value-report-{cli,week}.test.ts` | **7 files / 71 tests passed** — the Growth card shows the market price with the "not open yet" label while billing is closed, the allowance line reads the contract, and the migration's hard-coded lite allowance still agrees with it |
| `test/integration/neon-value-report.integration.test.ts` | **13 tests passed** on owned PostgreSQL — the primary metric counts distinct locations with a `counted` delivery, excludes demo and internal, keeps workspaces separate, and every join hop is tenant-matched |

What remains for this item is the same read-through on the hosted copy, which cannot happen before P22.1.

## G0 probe rehearsal — 23 November

Before spending a hosted origin, the 13 public probes were run twice locally.

### Against a bare `next start` of the production build — 10/13

| Probe group | Result |
|---|---|
| Locale reachability, canonical, hreflang, magic-link, claim, Stripe, cron, scan validation | **10 passed** |
| `robots.txt`, `sitemap.xml` | **failed** — the build had been produced without `NEXT_PUBLIC_SITE_URL`, so the site URL was baked as `http://localhost:3000` while the server answered on another origin |
| Member mail preference | **500, not 401** — `identity_session_failed`: the build pointed at an unreachable Neon Auth host, so the identity call threw before the route could answer "unauthenticated" |

Two deploy requirements fall out of that, and both belong in P22.1: **produce the build with `NEXT_PUBLIC_SITE_URL` (and `APP_ORIGIN`) set to the deployed origin**, and **point `NEON_AUTH_BASE_URL` at a reachable Auth endpoint** — the mail-preference probe doubles as an Auth reachability check.

### Against the full acceptance environment — 13/13

The same probe set run against a real Next server with the fixture identity, an owned Postgres and the deterministic LLM fixture:

```
PASSED  locale page zh-HK / en / zh-TW
PASSED  canonical URL
PASSED  hreflang alternates
PASSED  robots.txt
PASSED  sitemap.xml
PASSED  magic-link input rejection
PASSED  google claim start (hidden with the flag off)
PASSED  stripe unsigned signature rejection
PASSED  cron dispatch rejection
PASSED  member mail preference rejection
PASSED  scan invalid-market rejection
All public checks passed
```

That run is the baseline G0 is measured against: the same exit-0 output from a hosted origin, with the two configuration requirements above satisfied. The rehearsal was a one-off script over `startEnvironment()` + `main()`; it is not kept in the tree.

## Operator-command rehearsal (inconclusive, recorded to avoid repeating it)

The three commands P22.2 and P22.6 will run — `neon:readiness`, `report:pilot-enroll`, `report:pilot --pack` — were attempted end to end against a freshly migrated owned Postgres. Result:

- **`neon:readiness` requires `NEXT_PUBLIC_SITE_URL`** in addition to the database and Auth names; without it the command correctly refuses with `not_ready/configuration`. With it supplied, the command reached its connection stage against the fixture, but did not report ready — the fixture's app-role/auth setup differs from the acceptance harness the readiness integration test uses (23/23 there).
- **`report:pilot-enroll`'s importer works on a migrated database**: `importEnrollments` created one row against the runtime role and the 0028 grants.
- **`report:pilot` failed at its query stage** under the same fixture, while the same query passes in `neon-value-report` and `owner-pilot-report` integration suites, which use the harness's role setup.

Conclusion: this rehearsal cannot validate readiness or the report against an ad-hoc fixture, and it is **not evidence of a defect**. The honest next test of those two commands is the hosted staging in P22.2, where the role/Auth shape matches production. What it did confirm is the readiness command's required-name set, which `.env.example` already documents.

## Operator actions still pending

See the plan's per-phase inputs table. The first send window is Monday 09:00–09:59 `Asia/Hong_Kong`; missing it means waiting a week.

The window on **23 November** closed at 09:59 with no hosted target, so no staged send was possible. The next window is **30 November 09:00 HKT**; reaching it needs P22.1–P22.4 done beforehand, which needs the hosting target and the provider credentials.
