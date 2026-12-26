-- Repair current-period allowance snapshots left stale by a first-row/tier
-- race. Historical periods keep their snapshot; the live tier now lives behind
-- a workspace row lock in both the read/upsert path and the export/publish RPCs.
UPDATE public.workspace_usage u
SET allowance = CASE WHEN w.tier = 'paid' THEN NULL ELSE 3 END
FROM public.workspaces w
WHERE w.id = u.workspace_id
  AND w.tier IN ('paid', 'lite')
  AND u.period = to_char(now() at time zone coalesce(w.timezone, 'Asia/Hong_Kong'), 'YYYY-MM')
  AND u.allowance IS DISTINCT FROM CASE WHEN w.tier = 'paid' THEN NULL ELSE 3 END;
