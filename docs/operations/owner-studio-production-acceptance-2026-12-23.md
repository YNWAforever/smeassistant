# Owner Studio production acceptance — 2026-12-23

Bounded acceptance of the real production Studio and export path, using the existing UAT owner and UAT workspace. No mail, scan, billing or publishing operation was invoked.

## Target and baseline

| Item | Value |
|---|---|
| Production alias | `https://smeassistant.vercel.app` |
| Deployment | `https://smeassistant-izs6qbw4d-ynwaforevers-projects.vercel.app` |
| Source | `main` at `5716d04980e5c37aee0ad131aee107c428b5eec7` |
| Database | Neon project `morning-hill-92255530`, branch `br-wandering-field-azdc91yj`, `neondb`, journal 29 |
| Workspace | `smeassistant-uat-sme-uat-20261016-cb1419df` (`05b24968-2627-4631-8380-738b5c2712d7`), location `UAT primary cb1419df` (`fc33fcd8-c531-4110-9dfd-0df9052cbf5d`) |
| Confirmed offer used | `53fbc99f-6080-4017-a055-b4a4d25deaaa`, revision 1, HKD 88, valid 2026-12-14 to 2027-01-12 |
| Baseline usage | December 2026: 2 / 3 approved deliveries |
| Baseline rows | 7 actions, 19 action runs, 14 output versions, 10 deliveries (4 counted), 5 conversations, 3 action applications |

## Owner Studio flow

1. Opened Today as the signed-in UAT owner and followed **Promote an offer**.
2. The promotion brief showed the confirmed offer with its price, dates, inclusion and terms. Selected **Google Business post**; the existing brand voice was **Professional**. Entered a short brief grounded in the confirmed offer: fill weekday lunch tables with the HK$88 weekday lunch set, for nearby office workers, dine-in Monday to Friday lunch.
3. **Prepare draft** first returned the existing Google Business version 2 for inspection. This created no new run or version.
4. Clicked **Continue from version 2** once. Action run `15c6b1d9-2837-4fe9-a5b5-357b8b30f2ad` succeeded with model `deepseek-v4.1-flash`, 1,180 input tokens, 423 output tokens, and estimated cost `0.000574` USD. The new conversation is `6dafbabe-0f07-4a7b-947c-87713ceae2a6` ("Prepare a Google promotion").
5. The result was output version 3, `4a43f67e-e7f7-4a9c-96f3-b26eb9bbbf0b`, 299 characters, in existing action `d94c75bf-8cc4-4537-9ac6-680b14b3b779`. No new action was created. The review panel showed version 3 against the confirmed offer.
6. Clicked **Approve version 3**. Version 3 became approved and export-ready. Usage was still 2 / 3 and there were still 10 deliveries.
7. Clicked **Download text** once. The UI reported **"Download started. One delivery counted. Monthly usage 3 / 3"**.

## Export verification

- New delivery `21a84b38-b281-489e-869a-b7c8d62cd4ac`: mode `export`, state `exported`, `counted = true`, created at 2026-12-23 19:51:26.148 UTC, linked to version 3.
- Version `4a43f67e-e7f7-4a9c-96f3-b26eb9bbbf0b`: `approval_state = approved`, `delivery_state = exported`, `first_exported_at = 2026-12-23 19:51:26.148 UTC`.
- The downloaded file `offer-google-post-v3.txt` was 301 UTF-8 bytes / 299 characters after CRLF normalisation and matched the approved version 3 text exactly. File SHA-256: `c106d4eb9b84dae962c97520b8a08c2a3a982e35842fe109cc0c8b07527f137e`.
- A read-only reload showed **Version 3 · Google Business post · Approved**. The in-app "Did you post this version?" prompt appeared; no posting report, copy or second export was submitted.
- December usage is now **3 / 3**. No second download or copy was performed.

## Side-effect checks

- Row deltas from baseline: actions 7 → 7, action runs 19 → 20, output versions 14 → 15, deliveries 10 → 11, counted deliveries 4 → 5, conversations 5 → 6. Action applications stayed 3.
- New audit events for the window: one each of `run.provider_reserved`, `run.started`, `run.succeeded`, `run.usage_observed`, `version.created`, `version.approved`, `delivery.exported`, and `action.copy_follow_up_recorded`.
- After the run: `mail_outbox` 0, `workspace_billing_checkouts` 0, `workspace_scan_completions` 0, recent scan jobs 0, recent scan attempts 0, non-copy/export delivery modes 0, action applications 3.
- Mail remains closed (`APPLICATION_MAIL_APPROVED` and `INVITATION_MAIL_ENABLED` unset), billing remains closed (`COMMERCIAL_CONTRACT_APPROVED` unset), and Instagram/GBP publishing flags remain unset. No scan route was called. `STUDIO_HEALTH_TOKEN` remains unset.
