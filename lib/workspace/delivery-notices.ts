import { localized, type LocalizedText } from "@/lib/domain";
import { exportReadyTitle } from "@/lib/copy-delivery";
import type { Locale } from "@/lib/locale";
import { notificationRepository } from "@/lib/repositories/notifications";
import { completionId } from "./completion-id";
import {
  homeHrefWithRepository,
  notifyWithRepository,
  type NotificationRepository,
} from "@/lib/workspace/notify";
import { allowanceWarnAt, type Usage } from "@/lib/workspace/usage";

/**
 * The in-app notices that follow a delivery (Phase 6 item 4), shared by the
 * export route and the publish route (P4.6 spec §3.2):
 * - a delivery notice linking the action, with the period's usage;
 * - the allowance notice, once per period, when usage reaches the warning
 *   threshold (`allowanceWarnAt`).
 *
 * Best-effort by contract: the delivery is already committed, so nothing here
 * throws. Every insert is a `delivery.exported` / `usage.allowance_80` row.
 */
export type DeliveryNoticeKind = "export" | "copy" | "publish";

const DELIVERY_TITLES: Record<DeliveryNoticeKind, LocalizedText> = {
  // QA F-14: the owner glossary (2026-10-26) says "confirmed" and "Used this month".
  export: exportReadyTitle,
  copy: exportReadyTitle,
  publish: localized("Confirmed reply posted to Google", "確認回覆已貼上 Google", "確認回覆已發佈到 Google"),
};

function oncePerRecipient(repository: NotificationRepository, identity: string): NotificationRepository {
  return {
    ...repository,
    insert: rows => repository.insert(rows.map(row => ({
      ...row, id: completionId("delivery-notice", row.workspace_id, row.kind, identity, row.user_id),
    })), true),
  };
}

export async function sendDeliveryNotices(input: {
  workspaceId: string;
  actionId: string;
  kind: DeliveryNoticeKind;
  usage: Usage | null;
  versionId?: string;
  location?: string | null;
  locale?: Locale;
}): Promise<void> {
  try {
    const repository = notificationRepository();
    const { usage } = input;
    const home = await homeHrefWithRepository(repository, input.workspaceId);
    const query = input.versionId && input.location
      ? `?version=${encodeURIComponent(input.versionId)}&location=${encodeURIComponent(input.location)}` : "";
    const localizedHome = home && input.locale ? `/${input.locale}${home}` : home;
    await notifyWithRepository(input.versionId ? oncePerRecipient(repository, input.versionId) : repository, {
      workspaceId: input.workspaceId,
      kind: "delivery.exported",
      title: DELIVERY_TITLES[input.kind],
      body:
        !usage ? null : usage.allowance === null
          ? localized(
              `Used this month: ${usage.approvedDeliveries}.`,
              `本月已用 ${usage.approvedDeliveries} 次。`,
            )
          : localized(
              `Used this month: ${usage.approvedDeliveries} of ${usage.allowance}.`,
              `本月已用 ${usage.approvedDeliveries} / ${usage.allowance} 次。`,
            ),
      href: localizedHome && (!input.versionId || query) ? `${localizedHome}/actions/${input.actionId}${query}` : null,
    });
  } catch {
    console.error("[workspace/delivery-notices] delivery notice not sent", {
      category: "delivery_notice_failed",
    });
  }
  if (input.usage) await sendAllowanceNotice({ workspaceId: input.workspaceId, usage: input.usage });
}

/**
 * The allowance notice alone. The export route calls it for an idempotent
 * retry (no new delivery, so no delivery notice), exactly as it did before the
 * notices were extracted.
 */
export async function sendAllowanceNotice(input: { workspaceId: string; usage: Usage }): Promise<void> {
  try {
    const { usage } = input;
    const warnAt = allowanceWarnAt(usage.allowance);
    if (warnAt === null || usage.approvedDeliveries < warnAt) return;
    const repository = notificationRepository();
    if (await repository.hasInMonth(input.workspaceId, "usage.allowance_80", usage.period)) return;
    const home = await homeHrefWithRepository(repository, input.workspaceId);
    // The old title said "80%" directly above a body reading "3 of 3", two
    // contradictory numbers in one notification. Report what is actually
    // left, which is the number the owner needs.
    const left = Math.max(0, (usage.allowance ?? 0) - usage.approvedDeliveries);
    await notifyWithRepository(oncePerRecipient(repository, usage.period), {
      workspaceId: input.workspaceId,
      kind: "usage.allowance_80",
      // Two arguments, as everywhere else here: 已用次數 is the term both
      // Chinese locales use for approved deliveries, so an explicit
      // zh-TW form would imply a variant that does not exist.
      title: localized(
        left === 1 ? "1 use left this month" : `${left} uses left this month`,
        `本月仲有 ${left} 次可以用`,
        `本月還有 ${left} 次可用`,
      ),
      body: localized(
        `Used ${usage.approvedDeliveries} of ${usage.allowance} this month. The Growth plan has no monthly limit.`,
        `本月已用 ${usage.approvedDeliveries} / ${usage.allowance} 次。增長方案冇每月上限。`,
        `本月已用 ${usage.approvedDeliveries} / ${usage.allowance} 次。成長方案沒有每月上限。`,
      ),
      href: home ? `${home}/settings/plan` : null,
    });
  } catch {
    console.error("[workspace/delivery-notices] allowance notice not sent", {
      category: "allowance_notice_failed",
    });
  }
}
