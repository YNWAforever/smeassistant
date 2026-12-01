// Add these CTEs after a scoped `caption_versions` selection containing id,
// workspace_id, action_id, version_no, action_run_id and author_type.
// Manual saves record their base in the same transaction as the new version.
// Each child has at most one base, and the version order bounds recursion.
export const CAPTION_LINEAGE_SQL = `caption_edit_bases AS (
  SELECT v.id, min(e.payload->>'base_version_id') AS base_id
  FROM public.audit_events e JOIN caption_versions v ON v.id=e.entity_id AND v.workspace_id=e.workspace_id
  WHERE e.event='version.created' AND e.entity_type='output_version'
    AND e.payload->>'action_id'=v.action_id::text AND e.payload->>'author_type'='user'
    AND v.author_type='user' AND v.action_run_id IS NULL
  GROUP BY v.id
  HAVING count(DISTINCT e.payload->>'base_version_id')=1
),
caption_lineage(id, workspace_id, action_id, version_no, run_id, root_version_id) AS (
  SELECT id, workspace_id, action_id, version_no, action_run_id, id
  FROM caption_versions WHERE action_run_id IS NOT NULL
  UNION ALL
  SELECT child.id, child.workspace_id, child.action_id, child.version_no, parent.run_id, parent.root_version_id
  FROM caption_lineage parent JOIN caption_edit_bases edge ON edge.base_id=parent.id::text
  JOIN caption_versions child ON child.id=edge.id AND child.workspace_id=parent.workspace_id
    AND child.action_id=parent.action_id AND child.version_no>parent.version_no
)`;
