import { localized } from "./domain";
import type { Locale } from "./locale";

export const exportReadyTitle = localized("Confirmed text ready", "已確認嘅文字準備好喇", "已確認的文字已備妥");

interface DeliveryCopy {
  checking: string;
  pending: string;
  counted: string;
  recorded: string;
  retryCopy: string;
  retryDownload: string;
  manual: string;
  google: string;
  changes: string;
  missingVersion: string;
}

export const deliveryCopy = {
  en: {
    checking: "Checking whether the export was recorded…",
    pending: "Monthly usage pending.",
    counted: "Export counted. Copy again at no extra cost.",
    recorded: "Export recorded.",
    retryCopy: "Copy again",
    retryDownload: "Start download again",
    manual: "Text to copy",
    google: "Copying does not post anything. Confirm publishing separately to post to Google.",
    changes: "Record requested changes",
    missingVersion: "This version is unavailable.",
  },
  "zh-HK": {
    checking: "查緊今次匯出有冇記錄…",
    pending: "今個月用量待確認。",
    counted: "今次匯出已計咗一次。再複製唔會扣多次。",
    recorded: "已記錄匯出。",
    retryCopy: "再複製",
    retryDownload: "重新開始下載",
    manual: "可複製嘅文字",
    google: "複製唔會自動貼上；要貼去 Google，請再確認發佈。",
    changes: "記低呢版要改",
    missingVersion: "暫時開唔到呢個版本。",
  },
  "zh-TW": {
    checking: "正在確認這次匯出是否已記錄…",
    pending: "本月用量待確認。",
    counted: "這次匯出已計入用量。再次複製不會重複計次。",
    recorded: "已記錄匯出。",
    retryCopy: "再次複製",
    retryDownload: "重新開始下載",
    manual: "可複製的文字",
    google: "複製不會自動發布。若要發布到 Google，請另外確認發布。",
    changes: "記錄修改要求",
    missingVersion: "目前無法開啟這個版本。",
  },
} as const satisfies Record<Locale, DeliveryCopy>;
