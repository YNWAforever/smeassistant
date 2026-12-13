import type { CampaignCommand } from "./types";

export interface CampaignVersion {
  versionId: string;
  versionNo: number;
  body: string;
  approval: string;
  warnings: string[];
}

type Identified = { requestId: string };
export interface CampaignPosting {
  id: string;
  versionId: string;
  mode: "copy" | "export";
  status: "pending" | "later" | "not_yet" | "posted" | "unknown";
}
type Work = Identified & {
  actionId: string;
  runId: string;
  channel: CampaignCommand["channel"];
  /** Only editors can resume a brief. Never expose any other run fields. */
  command?: CampaignCommand;
  /** A readable version may belong to a closed action or one awaiting settlement. */
  canGenerate?: boolean;
};

export type CampaignState =
  | (Identified & { status: "unavailable" })
  | (Work & {
      status: "pending" | "needs_input" | "failed" | "changed";
      usagePending: boolean;
      canStartBrief?: boolean;
      retryable?: boolean;
      inputHint?: "brand_voice" | "offer_change_required" | "offer_conflict";
    })
  | (Work & {
      status: "ready";
      usagePending?: boolean;
      posting?: CampaignPosting;
      version: CampaignVersion;
      /** Only when the latest version is a member edit descended from this run. */
      latestEdit?: CampaignVersion;
      /** A different run or an unrelated version is now current. */
      newerWork: boolean;
    });
