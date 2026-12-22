import type { CampaignCommand } from "./types";

export interface CampaignVersion {
  versionId: string;
  versionNo: number;
  body: string;
  approval: string;
  warnings: string[];
}

type Identified = { requestId: string };
export interface CampaignPostingTarget {
  versionId: string;
  versionNo: number;
  locationName: string | null;
}
export interface CampaignPosting extends CampaignPostingTarget {
  id: string;
  mode: "copy" | "export";
  status: "pending" | "later" | "not_yet" | "posted" | "unknown";
  reportedByMe: boolean;
  /** A previously reported version may since have been superseded. */
  canReport: boolean;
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
      inputHint?: "brand_voice" | "offer_change_required" | "offer_conflict" | "booking_method" | "target_audience" | "promotion_goal"
        | "offer_price_mismatch" | "offer_dates_missing" | "offer_prohibited_term" | "no_model_output" | "campaign_too_long";
    })
  | (Work & {
      status: "ready";
      usagePending?: boolean;
      posting?: CampaignPosting;
      earlierReports?: CampaignPosting[];
      /** A delivery receipt alone permits manual reporting, never an automatic question. */
      manualPosting?: CampaignPostingTarget;
      version: CampaignVersion;
      /** Only when the latest version is a member edit descended from this run. */
      latestEdit?: CampaignVersion;
      /** A different run or an unrelated version is now current. */
      newerWork: boolean;
    });
