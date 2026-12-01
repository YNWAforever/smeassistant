// Shared by the enqueue picker, send-time check and the read-only pilot report.
// The workspace, action and membership aliases are w, a and m.
export const WEEKLY_WORKSPACE_ELIGIBILITY_SQL = `NOT w.is_demo AND NOT w.is_internal AND w.slug IS NOT NULL`;

export const WEEKLY_ACTION_ELIGIBILITY_SQL = `a.action_state IN ('recommended', 'needs_input')
  AND (m.location_scope IS NULL OR a.location_id = ANY (m.location_scope))
  AND NOT EXISTS (
    SELECT 1 FROM public.output_versions v
      JOIN public.deliveries d ON d.version_id = v.id AND d.workspace_id = v.workspace_id AND d.counted
     WHERE v.action_id = a.id AND v.workspace_id = a.workspace_id
  )`;
