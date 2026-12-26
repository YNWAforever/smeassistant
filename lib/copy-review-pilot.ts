export const reviewPilotCopy = {
  en: {
    draft: "Draft a reply to one review", select: "Choose one review", empty: "No managed review can be selected.",
    answer: "Reply", save: "Save as draft", manual: "Other wording can still be saved and copied as a regular draft.",
    thanks: "Thank you for taking the time to share your feedback.", changed: "The review or branch changed. Choose the review again.",
    failed: "The review could not be loaded. Try again.", sending: "Send test reply", confirmed: "Test reply verified",
    label: "Google reply simulator", pending: "The test send is unconfirmed. Check status without sending again.",
    sendHelp: "This sends only to the local simulator. Nothing is posted on Google.",
    already: "Test reply already present", score: "{rating} stars",
  },
  "zh-HK": {
    draft: "為一則評論撰寫回覆", select: "揀一則評論", empty: "暫時冇可選嘅已管理評論。",
    answer: "回覆", save: "儲存草稿", manual: "其他內容仍可儲存為一般草稿，再自行複製。",
    thanks: "多謝你抽時間分享意見。", changed: "評論或分店有變，請重新選擇。",
    failed: "未能載入評論，請再試。", sending: "發送測試回覆", confirmed: "測試回覆已核實",
    label: "Google 回覆模擬器", pending: "測試回覆未核實。請查狀態，唔好再發。",
    sendHelp: "只會發送到本機模擬器，唔會發佈到 Google。",
    already: "測試回覆已存在", score: "{rating} 星",
  },
  "zh-TW": {
    draft: "為一則評論撰寫回覆", select: "選取一則評論", empty: "目前沒有可選取的已管理評論。",
    answer: "回覆", save: "儲存草稿", manual: "其他文字仍可儲存為一般草稿並自行複製。",
    thanks: "謝謝您撥空分享意見。", changed: "評論或據點已變更，請重新選取。",
    failed: "無法載入評論，請再試一次。", sending: "傳送測試回覆", confirmed: "測試回覆已確認",
    label: "Google 回覆模擬器", pending: "測試回覆尚未確認。請查看狀態，不要重複傳送。",
    sendHelp: "只會傳送到本機模擬器，不會發布到 Google。",
    already: "測試回覆已存在", score: "{rating} 星",
  },
} as const;
