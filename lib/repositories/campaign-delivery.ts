import "server-only";

import { campaignOrigin } from "./campaign-access";

export const copiedVersion = `EXISTS(SELECT 1 FROM deliveries d
  WHERE d.workspace_id=a.workspace_id AND d.version_id=v.id AND d.mode='copy' AND d.state='exported')`;
export const downloadedCampaign = `(${campaignOrigin} AND EXISTS(SELECT 1 FROM deliveries d
  WHERE d.workspace_id=a.workspace_id AND d.version_id=v.id AND d.mode='export' AND d.state='exported'))`;
