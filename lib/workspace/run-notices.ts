import { localized } from "@/lib/domain";
import { notificationRepository } from "@/lib/repositories/notifications";
import { homeHrefWithRepository, notifyWithRepository } from "@/lib/workspace/notify";

/**
 * QA F-14: a draft that did not finish left no notice, so an owner who left
 * the page while it was writing never learned it had failed. One in-app row,
 * for the person who started the draft only, linking back to the task.
 * Best-effort: the run's terminal state is already saved, so nothing here
 * throws or delays that result beyond one insert.
 */
export async function sendDraftFailedNotice(input: { workspaceId: string; actionId: string; userId: string }): Promise<void> {
  try {
    const repository = notificationRepository();
    const home = await homeHrefWithRepository(repository, input.workspaceId);
    await notifyWithRepository(repository, {
      workspaceId: input.workspaceId,
      kind: "run.failed",
      userIds: [input.userId],
      title: localized("A draft didn't finish", "有份草稿未寫成", "有一份草稿沒有完成"),
      body: localized(
        "Nothing was used up. Open the task and try again.",
        "冇用到任何次數。打開待辦再試一次。",
        "沒有用掉任何次數。打開待辦再試一次。",
      ),
      href: home ? `${home}/actions/${input.actionId}` : null,
    });
  } catch {
    console.error("[workspace/run-notices] draft failed notice not sent", { category: "run_notice_failed" });
  }
}
