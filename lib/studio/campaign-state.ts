import type { CampaignCommand } from "./types";

export interface CampaignVersion {
  versionId: string;
  versionNo: number;
  body: string;
  approval: string;
  warnings: string[];
}

type Identified = { requestId: string };
type Work = Identified & {
  actionId: string;
  runId: string;
  channel: CampaignCommand["channel"];
  /** Only editors can resume a brief. Never expose any other run fields. */
  command?: CampaignCommand;
};

export type CampaignState =
  | (Identified & { status: "unavailable" })
  | (Work & { status: "pending" | "needs_input" | "failed" | "changed"; usagePending: boolean })
  | (Work & {
      status: "ready";
      version: CampaignVersion;
      /** Only when the latest version is a member edit descended from this run. */
      latestEdit?: CampaignVersion;
      /** A different run or an unrelated version is now current. */
      newerWork: boolean;
    });
