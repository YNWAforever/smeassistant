export const rescanReminderCopy = {
  en: {
    enable: "Remind me monthly", pause: "Pause reminder", due: "Next check due on {date}",
    manual: "No automatic checks or alerts are active.", failed: "We couldn’t save the reminder.",
    no_place_id: "Add a verified place before enabling a reminder.",
    snapshot_not_v2: "Run a fresh check before enabling a reminder.",
    location_conflict: "This reminder needs staff review.",
    revision_conflict: "The reminder changed. Reload to see its current state.",
  },
  "zh-HK": {
    enable: "每個月提我一次", pause: "暫停提醒", due: "下次檢查日期係 {date}",
    manual: "目前未啟用自動檢查或通知。", failed: "未能儲存提醒。",
    no_place_id: "請先加入已核實的地點，再啟用提醒。",
    snapshot_not_v2: "請先重新檢查，再啟用提醒。",
    location_conflict: "呢個提醒需要職員核對。",
    revision_conflict: "提醒設定已變更，請重新載入。",
  },
  "zh-TW": {
    enable: "每月提醒我", pause: "暫停提醒", due: "下次檢查日期為 {date}",
    manual: "目前未啟用自動檢查或通知。", failed: "無法儲存提醒。",
    no_place_id: "請先新增已驗證的據點，再啟用提醒。",
    snapshot_not_v2: "請先重新檢查，再啟用提醒。",
    location_conflict: "這個提醒需要工作人員確認。",
    revision_conflict: "提醒設定已變更，請重新載入。",
  },
} as const;
