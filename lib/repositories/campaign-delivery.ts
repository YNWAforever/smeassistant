import "server-only";

// All consumers bind a=actions and v=output_versions. A download reminder is
// specific to a version descended from this action's guided promotion.
export const campaignOrigin = `(a.template_key IN ('offer-google-post','offer-instagram-post')
  AND EXISTS (SELECT 1 FROM action_runs origin
    WHERE origin.workspace_id=a.workspace_id AND origin.action_id=a.id
      AND origin.id::text=v.meta->>'campaign_run_id' AND origin.agent_key='promotion_copy'
      AND origin.state='succeeded' AND origin.input->'campaign'->>'offerId'=a.offer_id::text))`;

export const copiedVersion = `EXISTS(SELECT 1 FROM deliveries d
  WHERE d.workspace_id=a.workspace_id AND d.version_id=v.id AND d.mode='copy' AND d.state='exported')`;
export const downloadedCampaign = `(${campaignOrigin} AND EXISTS(SELECT 1 FROM deliveries d
  WHERE d.workspace_id=a.workspace_id AND d.version_id=v.id AND d.mode='export' AND d.state='exported'))`;
