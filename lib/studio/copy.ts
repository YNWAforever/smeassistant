import type { PrototypeLocale } from "@/lib/copy"

/**
 * Conversation Studio copy (design §7). One object per locale: the Studio is
 * rendered client-side and its server orchestrator also writes localised
 * message text, so both sides read the same table. The module is static and
 * small enough to belong to the page bundle; unlike the workspace dictionaries
 * it is not split per locale.
 *
 * Interpolated strings use `{name}` placeholders resolved by `formatStudioCopy`.
 */
export type StudioCopy = {
  transcript: { export: string; exporting: string; failed: string; empty: string }
  nav: { label: string; aria: string }
  rail: {
    loadFailed: string
    noMatches: string
    title: string
    newChat: string
    search: string
    emptyTitle: string
    emptyBody: string
    untitled: string
    listLabel: string
    archive: string
    rename: string
    open: string
    close: string
  }
  thread: { loadEarlier: string; jumpToLatest: string }
  header: {
    title: string
    subtitle: string
    context: string
    hideContext: string
    newChat: string
    openStudio: string
    back: string
    more: string
    oldNotes: string
  }
  deepLink: {
    explainPriority: { label: string; message: string }
    comparePriorities: { label: string; message: string }
    reviseAction: { label: string; message: string }
  }
  empty: {
    eyebrow: string
    title: string
    body: string
    boundary: string
    actionStarterLabel: string
    actionStarterMessage: string
    appendStarter: string
    starters: Array<{ id: string; label: string; message: string }>
  }
  composer: {
    label: string
    placeholder: string
    send: string
    sending: string
    stop: string
    hint: string
    tooLong: string
    voiceStart: string
    voiceStop: string
    listening: string
    voiceDenied: string
    voiceFailed: string
  }
  evidence: {
    title: string
    hint: string
    empty: string
    loading: string
    failed: string
    remove: string
    limit: string
    documents: string
    briefs: string
    upload: string
    uploading: string
    uploadHint: string
    uploadNotText: string
    uploadTooLarge: string
    uploadFailed: string
  }
  status: { reading: string; thinking: string; drafting: string; finishing: string }
  message: {
    participant: string
    you: string
    assistant: string
    copy: string
    copied: string
    copyFailed: string
    saveVersion: string
    savingVersion: string
    versionSaved: string
    reviewVersion: string
    openAction: string
    startTask: string
    evidence: string
    documents: string
    artifactReady: string
    carousel: string
    carouselPlanOnly: string
    warnings: string
    retry: string
    checkResponse: string
    responsePending: string
    stoppedPending: string
    stopping: string
    stoppedNotSaved: string
    ambiguousRecovery: string
    historyLoadFailed: string
  }
  context: {
    unavailable: string
    title: string
    location: string
    latestScan: string
    score: string
    coverage: string
    observed: string
    noScan: string
    openActions: string
    newAction: string
    waitingReview: string
    google: string
    pendingInputs: string
    brandFacts: string
    none: string
    limit: string
  }
  errors: {
    unauthenticated: string
    forbidden: string
    not_found: string
    invalid_input: string
    rate_limited: string
    ai_paused: string
    ai_budget_reached: string
    ai_unavailable: string
    ai_allowance_exhausted: string
    ai_rate_limited: string
    ai_configuration: string
    ai_accounting_pending: string
    archived: string
    conversation_busy: string
    // Action-version refusals the owner can resolve on the task page.
    offer_changed: string
    offer_expired: string
    version_conflict: string
    assistant_draft_not_found: string
    unavailable: string
    network: string
    stream: string
  }
  share: {
    title: string
    action: string
    hint: string
    members: string
    candidates: string
    permission: string
    roleEditor: string
    roleViewer: string
    add: string
    remove: string
    loading: string
    failed: string
    /** A failed initial read or post-mutation reload; unlike `failed`, this is retryable in place. */
    loadFailed: string
    empty: string
    close: string
    owner: string
  }
  notices: {
    boundary: string
    viewer: string
    viewerShared: string
    aiUnavailable: string
    archived: string
    needsFacts: string
    noDraftTarget: string
    failed: string
    stopped: string
  }
}

/** Replace `{name}` placeholders from a flat record; unknown keys are left visible. */
export function formatStudioCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{([a-z_]+)\}/g, (match, key: string) => {
    const value = values[key]
    return value === undefined ? match : String(value)
  })
}

const en: StudioCopy = {
  transcript: { export: "Export transcript", exporting: "Exporting…", failed: "Could not export this transcript.", empty: "No messages in this conversation yet." },
  share: {
    title: "Share conversation",
    action: "Share",
    hint: "Only the creator can add or remove members.",
    members: "Members",
    candidates: "Add a teammate",
    permission: "Conversation permission",
    roleEditor: "Can continue",
    roleViewer: "Can view",
    add: "Share",
    remove: "Remove",
    loading: "Loading…",
    failed: "Could not update sharing.",
    loadFailed: "Could not load sharing settings.",
    empty: "Not shared yet.",
    close: "Close",
    owner: "Owner",
  },

  evidence: {
    title: "Evidence",
    hint: "Choose a location to attach documents and approved search briefs.",
    empty: "No documents or approved search briefs for this location.",
    loading: "Loading evidence…",
    failed: "Could not load evidence.",
    remove: "Remove",
    limit: "Up to 5 items, including up to 3 search briefs",
    documents: "Documents",
    briefs: "Search briefs",
    upload: "Upload document",
    uploading: "Uploading…",
    uploadHint: "TXT, MD or CSV · up to 128 KB",
    uploadNotText: "Choose a TXT, MD or CSV file.",
    uploadTooLarge: "That document is larger than 128 KB.",
    uploadFailed: "Could not upload that document.",
  },

  nav: { label: "Kinnso", aria: "Kinnso conversation" },
  rail: {
    loadFailed: "Could not load conversations for this location.",
    noMatches: "No matching conversations.",
    title: "Conversations",
    newChat: "New conversation",
    search: "Search conversations",
    emptyTitle: "No conversations yet",
    emptyBody: "Start one below and it will stay here across sessions.",
    untitled: "New conversation",
    listLabel: "Your conversations",
    archive: "Archive",
    rename: "Rename",
    open: "Open conversation",
    close: "Close conversations",
  },
  thread: { loadEarlier: "Load earlier messages", jumpToLatest: "Jump to latest" },
  header: {
    title: "Ask Kinnso",
    subtitle: "One continuous conversation about this workspace",
    context: "Workspace context",
    hideContext: "Hide context",
    newChat: "New conversation",
    openStudio: "Open Kinnso",
    back: "Back to Today",
    more: "More actions",
    oldNotes: "Old notes",
  },
  deepLink: {
    explainPriority: {
      label: "Why this comes first",
      message: "Explain why this task is the next thing I should do, using only the workspace's confirmed evidence. Do not invent a score or a result.",
    },
    comparePriorities: {
      label: "Compare what needs me",
      message: "Compare the open tasks and tell me which one to do first, using only their recorded priority, effort and evidence. Do not invent an aggregate score.",
    },
    reviseAction: {
      label: "Revise this task",
      message: "Help me revise this task: {title}. Use only confirmed shop facts; ask for anything missing instead of inventing it.",
    },
  },
  empty: {
    eyebrow: "Ask, decide, draft",
    title: "What should we work on?",
    body: "I can see this workspace's latest scan, open actions, drafts and brand facts. Ask a question, or tell me what you want to get done.",
    boundary: "Nothing is approved, exported or published from this conversation. You confirm every version.",
    actionStarterLabel: "Help with: {title}",
    appendStarter: "Add “{label}” to draft",
    actionStarterMessage: "Help me work on \"{title}\". What should I do first?",
    starters: [
      { id: "starter_priorities", label: "What should I do first?", message: "What should I do first, and why?" },
      { id: "starter_week", label: "Plan this week", message: "Suggest three priorities for the next seven days. Give each one a date and a way to check the result. Tell me where information is missing." },
      { id: "starter_changed", label: "What changed?", message: "What changed since the last comparable scan?" },
      { id: "starter_missing", label: "What details do you need?", message: "What details do you need from me before you can draft?" },
      { id: "starter_draft", label: "Draft a review reply", message: "Draft a reply to the unanswered Google reviews." },
      { id: "starter_ig", label: "Plan this week's IG post", message: "Help me plan and draft this week's Instagram post. Draft a caption and a short carousel outline, then offer to save it as a version for approval on the action page. Use only confirmed shop facts; ask me for the product/offer, dates, price and photos that are missing instead of inventing them." },
    ],
  },
  composer: {
    label: "Message Kinnso",
    placeholder: "Ask about this workspace, or say what you want done…",
    send: "Send",
    sending: "Sending",
    stop: "Stop",
    hint: "Enter to send · Shift+Enter for a new line",
    tooLong: "That message is too long. Keep it under {max} characters.",
    voiceStart: "Dictate",
    voiceStop: "Stop dictation",
    listening: "Listening…",
    voiceDenied: "Microphone access is blocked. Allow it in your browser, or type instead.",
    voiceFailed: "Voice input stopped. Try again, or type instead.",
  },
  status: {
    reading: "Reading the latest evidence…",
    thinking: "Thinking with this workspace's evidence…",
    drafting: "Preparing a draft…",
    finishing: "Saving the answer…",
  },
  message: {
    participant: "Team member",
    you: "You",
    assistant: "Kinnso",
    copy: "Copy text",
    copied: "Copied",
    copyFailed: "Could not copy",
    saveVersion: "Save as a version",
    savingVersion: "Saving…",
    versionSaved: "Version saved. Review and approve it on the action page.",
    reviewVersion: "Review version",
    openAction: "Open action",
    startTask: "Make this a task",
    evidence: "Evidence used",
    artifactReady: "Draft ready for review",
    carousel: "Carousel outline",
    carouselPlanOnly: "Planning aid only: the saved version is the caption above.",
    documents: "Attached documents",
    warnings: "Before you use this",
    retry: "Try again",
    checkResponse: "Check response",
    responsePending: "The response may still be finishing. Check its status without sending your message again.",
    stoppedPending: "Stopped. Kinnso may still finish this reply in the background. If it does, it will appear here.",
    stopping: "Stopping this reply…",
    stoppedNotSaved: "Stopped before your message was saved. It is back in the message box.",
    ambiguousRecovery: "We couldn’t confirm that your message was sent. Another tab or a teammate may have sent the same question. Your draft is still here. Check the conversation before sending again.",
    historyLoadFailed: "The answer is saved, but the earlier messages between turns could not be loaded. Choose Check response to try again.",
  },
  context: {
    unavailable: "Workspace context could not be loaded. Refresh to try again.",
    title: "Workspace context",
    location: "Location",
    latestScan: "Latest scan",
    score: "Score",
    coverage: "Coverage",
    observed: "Observed",
    noScan: "No scan for this location yet",
    openActions: "Open actions",
    newAction: "Create a new action",
    waitingReview: "Waiting for review",
    google: "Google connection",
    pendingInputs: "Need details",
    brandFacts: "Confirmed brand facts",
    none: "None",
    limit: "Read-only. The conversation cites these rows; it never changes them.",
  },
  errors: {
    unauthenticated: "Your session has expired. Sign in again to continue.",
    forbidden: "Your role or location scope does not allow this.",
    not_found: "That conversation no longer exists.",
    invalid_input: "That message could not be sent.",
    rate_limited: "You're sending messages quickly. Wait a moment and try again.",
    ai_paused: "AI drafting is paused for maintenance. Your conversation is unchanged.",
    ai_budget_reached: "The AI budget for this period is used up. Your conversation is unchanged.",
    ai_unavailable: "The AI provider is unavailable right now. Your conversation is unchanged. Try again shortly.",
    ai_allowance_exhausted: "The AI service's usage allowance is exhausted. Your conversation is unchanged. Try again later or ask an administrator to review the allowance.",
    ai_rate_limited: "The AI service is handling too many requests right now. Your conversation is unchanged. Wait a moment and try again.",
    ai_configuration: "AI drafting is unavailable because the service configuration needs attention. Your conversation is unchanged. Ask an administrator to check it.",
    ai_accounting_pending: "AI drafting is paused while we check the last request. You can still open saved work.",
    archived: "This conversation is archived. Start a new one to continue.",
    conversation_busy: "An answer is already being written for this conversation.",
    offer_changed: "This offer changed after the draft was written. Reload the task, review the current confirmed offer, then save again.",
    offer_expired: "This offer has ended. Review the task before saving this draft.",
    version_conflict: "A newer draft now exists for this task. Reload the task before saving this version.",
    assistant_draft_not_found: "This draft is no longer available. Ask again for a new draft.",
    unavailable: "Something went wrong. Nothing was changed.",
    network: "You appear to be offline. Check the connection and try again.",
    stream: "The answer stopped before it finished. Try again.",
  },
  notices: {
    boundary: "Drafts stay drafts until an authorised person approves one exact version. Nothing publishes automatically.",
    viewer: "You can ask questions here. Drafting needs an owner or manager in scope.",
    viewerShared: "This conversation is shared with you as read-only.",
    aiUnavailable: "Kinnso cannot answer right now because the AI provider is unavailable. No message was sent.",
    archived: "This conversation is archived and read-only.",
    needsFacts: "I still need these confirmed details before drafting: {facts}.",
    noDraftTarget: "I could not match that request to an open action, so there is nothing safe to draft from yet.",
    failed: "I could not answer that turn. Nothing was approved, exported or published.",
    stopped: "You stopped this reply before Kinnso finished. Nothing was approved, exported or published.",
  },
}

const zhHK: StudioCopy = {
  transcript: { export: "匯出對話記錄", exporting: "匯出中…", failed: "未能匯出對話記錄。", empty: "呢個對話未有訊息。" },
  share: {
    title: "分享討論",
    action: "分享",
    hint: "只有建立者可以加入或移除成員。",
    members: "成員",
    candidates: "加入團隊成員",
    permission: "對話權限",
    roleEditor: "可以繼續對話",
    roleViewer: "只可查看",
    add: "分享",
    remove: "移除",
    loading: "載入中…",
    failed: "未能更新分享。",
    loadFailed: "未能載入分享設定。",
    empty: "未分享。",
    close: "關閉",
    owner: "建立者",
  },

  evidence: {
    title: "證據",
    hint: "選擇一個分店，先可以附加文件同已確認搜尋簡報。",
    empty: "呢個分店未有文件或已確認搜尋簡報。",
    loading: "載入證據中…",
    failed: "未能載入證據。",
    remove: "移除",
    limit: "最多 5 項，其中搜尋摘要最多 3 項",
    documents: "文件",
    briefs: "搜尋簡報",
    upload: "上載文件",
    uploading: "上載中…",
    uploadHint: "TXT、MD 或 CSV · 最多 128 KB",
    uploadNotText: "請選擇 TXT、MD 或 CSV 檔案。",
    uploadTooLarge: "文件超過 128 KB。",
    uploadFailed: "未能上載文件。",
  },

  nav: { label: "Kinnso", aria: "Kinnso 對話" },
  rail: {
    loadFailed: "暫時載入唔到呢個地點嘅對話。",
    noMatches: "搵唔到符合嘅對話。",
    title: "對話",
    newChat: "新對話",
    search: "搜尋對話",
    emptyTitle: "還沒有對話",
    emptyBody: "在下方開始，對話會一直保留，下次回來可繼續。",
    untitled: "新對話",
    listLabel: "你的對話",
    archive: "封存",
    rename: "重新命名",
    open: "開啟對話",
    close: "關閉對話清單",
  },
  thread: { loadEarlier: "載入更早訊息", jumpToLatest: "跳到最新訊息" },
  header: {
    title: "問 Kinnso",
    subtitle: "就這個工作台，持續對話",
    context: "工作台資料",
    hideContext: "收起資料",
    newChat: "新對話",
    openStudio: "開啟 Kinnso",
    back: "返回今日",
    more: "更多操作",
    oldNotes: "舊筆記",
  },
  deepLink: {
    explainPriority: {
      label: "點解呢件排第一",
      message: "解釋點解呢件待辦係我下一步要做嘅事，只用作業入面已確認嘅證據。唔好自己編分數或者結果。",
    },
    comparePriorities: {
      label: "比較邊件要我先做",
      message: "比較手上嘅待辦，話我知邊件應該做先，只根據記錄咗嘅優先次序、工作量同證據。唔好自己砌一個總分。",
    },
    reviseAction: {
      label: "改呢件待辦",
      message: "幫我改呢件待辦：{title}。只用已確認嘅舖頭資料；未有嘅嘢問我攞，唔好自己填。",
    },
  },
  empty: {
    eyebrow: "提問、決定、起草",
    title: "我們先處理哪一件事？",
    body: "我看得到這個工作台最新的掃描、未完成行動、草稿及品牌事實。你可以直接提問，或告訴我想完成甚麼。",
    boundary: "這個對話不會核准、匯出或發佈任何內容；每個版本都由你確認。",
    actionStarterLabel: "幫我處理：{title}",
    appendStarter: "將「{label}」加落草稿",
    actionStarterMessage: "幫我處理「{title}」。我應該先做甚麼？",
    starters: [
      { id: "starter_priorities", label: "我應該先做甚麼？", message: "我應該先做甚麼？為甚麼？" },
      { id: "starter_week", label: "計劃今個星期", message: "幫我揀未來七日最值得做嘅三件事。每件事寫低日期，同埋點樣睇成效。如果欠資料，話我知。" },
      { id: "starter_changed", label: "有甚麼變化？", message: "同上次可比較掃描相比，有甚麼變化？" },
      { id: "starter_missing", label: "你需要甚麼資料？", message: "起草之前，你需要我補充甚麼資料？" },
      { id: "starter_draft", label: "起草評論回覆", message: "為未回覆的 Google 評論起草回覆。" },
      { id: "starter_ig", label: "計劃今個星期 IG 帖文", message: "幫我計劃同起草今個星期嘅 Instagram 帖文。先出 caption 同簡短 carousel 大綱，再問我要唔要儲存成版本，去動作頁審批。只用已確認嘅舖頭資料；產品、日期、價錢、相片等如果未有，問我攞，唔好自己填。" },
    ],
  },
  composer: {
    label: "向 Kinnso 講",
    placeholder: "問這個工作台的狀況，或直接說你想完成甚麼…",
    send: "傳送",
    sending: "傳送中",
    stop: "停止",
    hint: "Enter 傳送 · Shift+Enter 換行",
    tooLong: "訊息太長，請保持在 {max} 字以內。",
    voiceStart: "語音輸入",
    voiceStop: "停止語音輸入",
    listening: "正在聆聽…",
    voiceDenied: "麥克風權限被封鎖。請在瀏覽器允許使用，或直接輸入。",
    voiceFailed: "語音輸入已停止。請再試一次，或直接輸入。",
  },
  status: {
    reading: "正在讀取最新證據…",
    thinking: "正在根據這個工作台的證據思考…",
    drafting: "正在準備草稿…",
    finishing: "正在儲存回答…",
  },
  message: {
    participant: "團隊成員",
    you: "你",
    assistant: "Kinnso",
    copy: "複製文字",
    copied: "已複製",
    copyFailed: "未能複製",
    saveVersion: "儲存為版本",
    savingVersion: "儲存中…",
    versionSaved: "版本已儲存。請到行動頁審閱及核准。",
    reviewVersion: "審閱版本",
    openAction: "開啟行動",
    startTask: "建立待辦",
    evidence: "引用的證據",
    artifactReady: "草稿已準備好審閱",
    carousel: "輪播圖大綱",
    carouselPlanOnly: "僅供規劃用途：儲存版本只包含上方文案。",
    documents: "已附加文件",
    warnings: "使用前請注意",
    retry: "再試一次",
    checkResponse: "查看回答",
    responsePending: "回答可能仍在處理中。你可以查看最新狀態，不用再次傳送訊息。",
    stoppedPending: "已停止。Kinnso 可能仍會喺背景完成呢個回答，完成後會喺度顯示。",
    stopping: "正在停止呢個回答…",
    stoppedNotSaved: "你嘅訊息未儲存就已經停止，內容已放返入輸入框。",
    ambiguousRecovery: "呢句可能已經喺另一個分頁或者由同事傳送過，所以未能確認今次係咪你嘅訊息。你嘅草稿已保留，請檢查對話再決定係咪再傳送。",
    historyLoadFailed: "答案已經儲存，但中間嘅訊息暫時載入唔到。請揀「查看回答」再試。",
  },
  context: {
    unavailable: "暫時載入唔到工作空間資料，請重新整理再試。",
    title: "工作台資料",
    location: "分店",
    latestScan: "最新掃描",
    score: "評分",
    coverage: "覆蓋率",
    observed: "觀察於",
    noScan: "此分店還沒有掃描",
    openActions: "未完成行動",
    newAction: "建立新行動",
    waitingReview: "等待審閱",
    google: "Google 連接",
    pendingInputs: "需要補充",
    brandFacts: "已確認品牌事實",
    none: "沒有",
    limit: "只讀。對話會引用這些資料，但不會改動它們。",
  },
  errors: {
    unauthenticated: "登入已逾時，請重新登入後繼續。",
    forbidden: "你的角色或分店範圍不允許這個操作。",
    not_found: "這個對話已不存在。",
    invalid_input: "未能傳送這則訊息。",
    rate_limited: "你傳送得太快了，請稍後再試。",
    ai_paused: "AI 草稿功能正在維護中，對話內容沒有改變。",
    ai_budget_reached: "本期的 AI 額度已用完，對話內容沒有改變。",
    ai_unavailable: "AI 供應商暫時無法使用，對話內容沒有改變。請稍後再試。",
    ai_allowance_exhausted: "AI 服務嘅用量額度已用完，對話內容沒有改變。請稍後再試，或者請管理員檢查額度。",
    ai_rate_limited: "AI 服務而家收到太多請求，對話內容沒有改變。請稍等片刻再試。",
    ai_configuration: "AI 服務設定需要處理，暫時未能起草，對話內容沒有改變。請管理員檢查設定。",
    ai_accounting_pending: "AI 草稿暫時停用，等我哋核對上一次請求。你仍然可以開啟已儲存的內容。",
    archived: "這個對話已封存，請開始新對話。",
    conversation_busy: "這個對話正在產生回答，請稍等。",
    offer_changed: "草稿寫好之後，優惠已經改過。請重新載入任務，睇返最新已確認優惠再儲存。",
    offer_expired: "呢個優惠已經完結。儲存草稿前請先審核任務。",
    version_conflict: "呢個任務已經有更新嘅草稿。儲存呢個版本前請重新載入任務。",
    assistant_draft_not_found: "呢份草稿已經冇得再儲存。請重新要求一份新草稿。",
    unavailable: "出了點問題，沒有改動任何內容。",
    network: "似乎離線了，請檢查網絡後再試。",
    stream: "回答中途中斷，請再試一次。",
  },
  notices: {
    boundary: "草稿在獲授權人士核准指定版本之前仍屬草稿，不會自動發佈。",
    viewer: "你可以在這裡提問；起草需要店主或範圍內的經理。",
    viewerShared: "呢個討論以唯讀方式分享畀你。",
    aiUnavailable: "AI 供應商暫時無法使用，Kinnso 未能回答，亦沒有傳送訊息。",
    archived: "這個對話已封存，只供閱讀。",
    needsFacts: "起草前仍需要你確認以下資料：{facts}。",
    noDraftTarget: "未能把這項要求對應到未完成行動，暫時沒有可安全起草的基礎。",
    failed: "這一輪未能回答，沒有核准、匯出或發佈任何內容。",
    stopped: "你在 Kinnso 完成前停止了這個回答，沒有確認、匯出或發佈任何內容。",
  },
}

const zhTW: StudioCopy = {
  transcript: { export: "匯出對話記錄", exporting: "匯出中…", failed: "未能匯出對話記錄。", empty: "這個對話沒有訊息。" },
  share: {
    title: "分享討論",
    action: "分享",
    hint: "只有建立者可以加入或移除成員。",
    members: "成員",
    candidates: "加入團隊成員",
    permission: "對話權限",
    roleEditor: "可以繼續對話",
    roleViewer: "只可查看",
    add: "分享",
    remove: "移除",
    loading: "載入中…",
    failed: "未能更新分享。",
    loadFailed: "未能載入分享設定。",
    empty: "未分享。",
    close: "關閉",
    owner: "建立者",
  },

  evidence: {
    title: "證據",
    hint: "選擇一個分店，才能附加文件和已確認搜尋簡報。",
    empty: "這個分店沒有文件或已確認搜尋簡報。",
    loading: "載入證據中…",
    failed: "未能載入證據。",
    remove: "移除",
    limit: "最多 5 項，其中搜尋摘要最多 3 項",
    documents: "文件",
    briefs: "搜尋簡報",
    upload: "上傳文件",
    uploading: "上傳中…",
    uploadHint: "TXT、MD 或 CSV · 最多 128 KB",
    uploadNotText: "請選擇 TXT、MD 或 CSV 檔案。",
    uploadTooLarge: "檔案超過 128 KB。",
    uploadFailed: "未能上傳檔案。",
  },

  nav: { label: "Kinnso", aria: "Kinnso 對話" },
  rail: {
    loadFailed: "暫時無法載入這個地點的對話。",
    noMatches: "找不到相符的對話。",
    title: "對話",
    newChat: "新對話",
    search: "搜尋對話",
    emptyTitle: "還沒有對話",
    emptyBody: "在下方開始，對話會一直保留，下次回來可繼續。",
    untitled: "新對話",
    listLabel: "你的對話",
    archive: "封存",
    rename: "重新命名",
    open: "開啟對話",
    close: "關閉對話清單",
  },
  thread: { loadEarlier: "載入更早訊息", jumpToLatest: "跳到最新訊息" },
  header: {
    title: "問 Kinnso",
    subtitle: "就這個工作區，持續對話",
    context: "工作區資料",
    hideContext: "收起資料",
    newChat: "新對話",
    openStudio: "開啟 Kinnso",
    back: "返回今天",
    more: "更多操作",
    oldNotes: "舊筆記",
  },
  deepLink: {
    explainPriority: {
      label: "為什麼這件排第一",
      message: "解釋為什麼這件待辦是我下一步要做的事，只用作業裡已確認的證據。不要自己編分數或結果。",
    },
    comparePriorities: {
      label: "比較哪件要我先做",
      message: "比較手上的待辦，告訴我哪件應該先做，只根據記錄的優先順序、工作量和證據。不要自己拼一個總分。",
    },
    reviseAction: {
      label: "改這件待辦",
      message: "幫我改這件待辦：{title}。只用已確認的店裡資料；沒有的東西問我拿，不要自己填。",
    },
  },
  empty: {
    eyebrow: "提問、決定、起草",
    title: "我們先處理哪一件事？",
    body: "我看得到這個工作區最新的掃描、未完成行動、草稿及品牌事實。你可以直接提問，或告訴我想完成什麼。",
    boundary: "這個對話不會核准、匯出或發布任何內容；每個版本都由你確認。",
    actionStarterLabel: "幫我處理：{title}",
    appendStarter: "將「{label}」加到草稿",
    actionStarterMessage: "幫我處理「{title}」。我應該先做什麼？",
    starters: [
      { id: "starter_priorities", label: "我應該先做什麼？", message: "我應該先做什麼？為什麼？" },
      { id: "starter_week", label: "規劃這個星期", message: "幫我排出未來七天最重要的三件事，分別列出日期和確認成效的方法。有缺少的資料請告訴我。" },
      { id: "starter_changed", label: "有什麼變化？", message: "和上次可比較掃描相比，有什麼變化？" },
      { id: "starter_missing", label: "你需要什麼資料？", message: "起草之前，你需要我補充什麼資料？" },
      { id: "starter_draft", label: "起草評論回覆", message: "為未回覆的 Google 評論起草回覆。" },
      { id: "starter_ig", label: "規劃這週的 IG 貼文", message: "幫我規劃並撰寫這週的 Instagram 貼文。先提供貼文文案和簡短的輪播大綱，再問我要不要儲存這個版本，到待辦頁面審核。只用已確認的店家資料。如果缺少產品、優惠、日期、價格或照片，請先問我，不要自行編造。" },
    ],
  },
  composer: {
    label: "向 Kinnso 講",
    placeholder: "問這個工作區的狀況，或直接說你想完成什麼…",
    send: "傳送",
    sending: "傳送中",
    stop: "停止",
    hint: "Enter 傳送 · Shift+Enter 換行",
    tooLong: "訊息太長，請維持在 {max} 字以內。",
    voiceStart: "語音輸入",
    voiceStop: "停止語音輸入",
    listening: "正在聆聽…",
    voiceDenied: "麥克風權限被封鎖。請在瀏覽器允許使用，或直接輸入。",
    voiceFailed: "語音輸入已停止。請再試一次，或直接輸入。",
  },
  status: {
    reading: "正在讀取最新證據…",
    thinking: "正在根據這個工作區的證據思考…",
    drafting: "正在準備草稿…",
    finishing: "正在儲存回答…",
  },
  message: {
    participant: "團隊成員",
    you: "你",
    assistant: "Kinnso",
    copy: "複製文字",
    copied: "已複製",
    copyFailed: "未能複製",
    saveVersion: "儲存為版本",
    savingVersion: "儲存中…",
    versionSaved: "版本已儲存。請到行動頁審閱及核准。",
    reviewVersion: "審閱版本",
    openAction: "開啟行動",
    startTask: "建立待辦",
    evidence: "引用的證據",
    artifactReady: "草稿已準備好審閱",
    carousel: "輪播圖大綱",
    carouselPlanOnly: "僅供規劃用途：儲存版本只包含上方文案。",
    documents: "已附加文件",
    warnings: "使用前請注意",
    retry: "再試一次",
    checkResponse: "查看回答",
    responsePending: "回答可能仍在處理中。你可以查看最新狀態，不用再次傳送訊息。",
    stoppedPending: "已停止。Kinnso 可能仍會在背景完成這個回答，完成後會顯示在這裡。",
    stopping: "正在停止這個回答…",
    stoppedNotSaved: "你的訊息尚未儲存就已停止，內容已放回輸入框。",
    ambiguousRecovery: "無法確認這次傳送是否成功。其他分頁或團隊成員也可能送出相同的問題。草稿已保留，請先查看對話紀錄再決定是否重送。",
    historyLoadFailed: "答案已儲存，但中間的訊息暫時無法載入。請選擇「查看回答」再試。",
  },
  context: {
    unavailable: "暫時無法載入工作區資料，請重新整理後再試。",
    title: "工作區資料",
    location: "分店",
    latestScan: "最新掃描",
    score: "評分",
    coverage: "覆蓋率",
    observed: "觀察於",
    noScan: "此分店還沒有掃描",
    openActions: "未完成行動",
    newAction: "建立新行動",
    waitingReview: "等待審閱",
    google: "Google 連結",
    pendingInputs: "需要補充",
    brandFacts: "已確認品牌事實",
    none: "沒有",
    limit: "唯讀。對話會引用這些資料，但不會改動它們。",
  },
  errors: {
    unauthenticated: "登入已逾時，請重新登入後繼續。",
    forbidden: "你的角色或分店範圍不允許這個操作。",
    not_found: "這個對話已不存在。",
    invalid_input: "未能傳送這則訊息。",
    rate_limited: "你傳送得太快了，請稍後再試。",
    ai_paused: "AI 草稿功能正在維護中，對話內容沒有改變。",
    ai_budget_reached: "本期的 AI 額度已用完，對話內容沒有改變。",
    ai_unavailable: "AI 供應商暫時無法使用，對話內容沒有改變。請稍後再試。",
    ai_allowance_exhausted: "AI 服務的使用額度已用完，對話內容沒有改變。請稍後再試，或請管理員檢查額度。",
    ai_rate_limited: "AI 服務目前收到太多請求，對話內容沒有改變。請稍等片刻再試。",
    ai_configuration: "AI 服務設定需要處理，暫時無法起草，對話內容沒有改變。請管理員檢查設定。",
    ai_accounting_pending: "AI 草稿暫時停用，我們正在核對上一次請求。您仍然可以開啟已儲存的內容。",
    archived: "這個對話已封存，請開始新對話。",
    conversation_busy: "這個對話正在產生回答，請稍等。",
    offer_changed: "草稿寫好之後，優惠已經變更。請重新載入任務，查看最新已確認優惠後再儲存。",
    offer_expired: "這個優惠已經結束。儲存草稿前請先審核任務。",
    version_conflict: "這個任務已有更新的草稿。儲存這個版本前請重新載入任務。",
    assistant_draft_not_found: "這份草稿已無法再儲存。請重新要求一份新草稿。",
    unavailable: "出了點問題，沒有改動任何內容。",
    network: "似乎離線了，請檢查網路後再試。",
    stream: "回答中途中斷，請再試一次。",
  },
  notices: {
    boundary: "草稿在獲授權人士核准指定版本之前仍屬草稿，不會自動發布。",
    viewer: "你可以在這裡提問；起草需要店主或範圍內的經理。",
    viewerShared: "這個討論以唯讀方式分享給你。",
    aiUnavailable: "AI 供應商暫時無法使用，Kinnso 未能回答，也沒有傳送訊息。",
    archived: "這個對話已封存，僅供閱讀。",
    needsFacts: "起草前仍需要你確認以下資料：{facts}。",
    noDraftTarget: "未能把這項要求對應到未完成行動，暫時沒有可安全起草的基礎。",
    failed: "這一輪未能回答，沒有核准、匯出或發布任何內容。",
    stopped: "你在 Kinnso 完成前停止了這個回答，沒有確認、匯出或發布任何內容。",
  },
}

export const studioCopy: Readonly<Record<PrototypeLocale, StudioCopy>> = Object.freeze({
  en,
  "zh-HK": zhHK,
  "zh-TW": zhTW,
})

export function studioMessageAuthor(copy: StudioCopy, message: { role: "assistant" | "user"; isOwn?: boolean }): string {
  if (message.role === "assistant") return copy.message.assistant
  return message.isOwn ? copy.message.you : copy.message.participant
}

/** The single copy lookup used by every Studio module. */
export function studioText(locale: PrototypeLocale): StudioCopy {
  return studioCopy[locale] ?? studioCopy["zh-HK"]
}
