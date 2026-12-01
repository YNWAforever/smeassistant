/**
 * Action detail strings (Phase 6), reached as copy[locale].action: the draft
 * editor, approval and delivery panels, the history tab and their toasts.
 * Approval applies to one immutable version (guardrail 5); export is the only
 * delivery and the first export of a version is the one counted (guardrails 6, 7).
 * zh-HK is Hong Kong written Chinese; zh-TW keeps the zh-HK wording except where
 * Taiwan terms differ (店家, 確認, 量測, 據點).
 * {n}, {version} and {total} are filled with lib/copy-ui.ts `fill`.
 */

export type ActionCopy = {
  /** "Version {n}". */
  versionLabel: string
  noVersion: string
  guardrailBadge: { flagged: string; checked: string; notChecked: string }
  provenance: {
    aria: string
    scanEvidence: string
    finding: string
    action: string
    priorityRecorded: string
    agentInput: string
    inputsMissing: string
    inputsReady: string
    run: string
    notRun: string
    outputVersion: string
    approval: string
    unsaved: string
    export: string
    exportRecorded: string
    exportAfterApproval: string
    measurement: string
  }
  toasts: {
    runInProgress: string
    usagePending: string
    unreachable: string
    forbidden: string
    tooMany: string
    agentUnavailable: string
    failed: string
    factsNeeded: string
    runUnconfirmed: string
    runFailed: string
    versionCreated: string
    runCompleted: string
    fillAll: string
    checklistSaved: string
    inputsRecorded: string
    ownerReviewRecorded: string
    conflict: string
    nothingToSave: string
    emptyVersion: string
    savedAs: string
    cannotCreateVersion: string
    draftNotSaved: string
    saveBeforeApprove: string
    versionClosed: string
    alreadyApproved: string
    approved: string
    changesRequested: string
    rejected: string
    onlyApproved: string
    notApproved: string
    clipboard: string
    counted: string
    copied: string
    copiedAgain: string
    exportedAgain: string
    stillOffline: string
  }
  /** The role a member previews or holds, as the toolbar badge names it. */
  roles: { owner: string; manager: string; viewer: string }
  /** The same roles as the preview menu lists them. */
  roleOptions: { owner: string; manager: string; viewer: string }
  toolbar: { back: string; continueInStudio: string; previewRole: string; offline: string; online: string }
  header: {
    unsaved: string
    unassigned: string
    nextLabel: string
    due: string
    next: { inspect: string; inputs: string; saveFirst: string; export: string; review: string; generate: string }
  }
  offline: { title: string; body: string; reconnect: string }
  /** Shown when the owner arrives from a saved Studio draft and must edit/approve here. */
  studioHandoff: { title: string; body: string; back: string }
  tabs: { draft: string; evidence: string; workflow: string; history: string }
  /** The owner path on an action: edit, confirm, then send. Checklist actions do not use it. */
  ownerSteps: { aria: string; edit: string; confirm: string; send: string }
  editor: {
    generatedOutput: string
    captionPhoto: string
    savedCaptionSource: string
    editCaptionInputs: string
    inheritedCaptionPhoto: string
    captionPhotoUnavailable: string
    captionPhotoRights: { approved: string; needs_review: string; rejected: string }
    captionPhotoRightsWarning: string
    changeCaptionPhoto: string
    cancelCaptionPhoto: string
    sourceFinding: string
    sourcePreserved: string
    businessDetails: string
    businessDetailsHint: string
    editInBrand: string
    inputsAria: string
    neverGuesses: string
    assetPlaceholder: string
    captionPhotoReselect: string
    textOnly: string
    noAssets: string
    goToAssets: string
    prefilled: string
    saveAndGenerate: string
    inputSaveInterrupted: string
    caption: string
    draft: string
    placeholder: string
    characters: string
    altText: string
    altTextNote: string
    guardrailTitle: string
    guardrailSubtitle: string
    checkedClean: string
    notAgentChecked: string
    noInventedFacts: string
    reconcileTitle: string
    reconcileBody: string
    reconcileReload: string
    lastRunFailed: string
    reviseWithOperator: string
    regenerate: string
    generate: string
    saveManual: string
    saving: string
    saveFailed: string
    saveUnconfirmed: string
    checkingSavedDraft: string
    useMatchingVersion: string
    unsaved: string
    saved: string
    noSavedDraft: string
    compareAria: string
    latestSaved: string
    altTextPrefix: string
    compareHelp: string
    keepEdits: string
    discardEdits: string
    waitingLatest: string
    conflictTitle: string
    conflictBody: string
    loadLatest: string
  }
  checklistPanel: { eyebrow: string; title: string; action: string; measurement: string; note: string }
  approval: {
    eyebrow: string
    approvedTitle: string
    safeDecision: string
    scope: string
    comment: string
    commentPlaceholder: string
    approved: string
    saveFirst: string
    approve: string
    dialogTitle: string
    dialogBody: string
    versionChanged: string
    interrupted: string
    keepReviewing: string
    requestChanges: string
    editDraft: string
    recordChanges: string
    sourceReview: string
    sourceAbsent: string
    ratingOnly: string
    reject: string
    rejectTitle: string
    rejectBody: string
    cancel: string
    rejectVersion: string
  }
  delivery: {
    eyebrow: string
    titleSocial: string
    title: string
    noConnector: string
    allowanceTitle: string
    allowanceBody: string
    billing: string
    exportAgain: string
    exportApproved: string
    copyText: string
    copyConfirmed: string
    copyInterrupted: string
    downloadInterrupted: string
    publishDirect: string
  }
  history: {
    eyebrow: string
    title: string
    none: string
    agent: string
    member: string
    safetyEyebrow: string
    safetyTitle: string
    noConflict: string
    idempotent: string
    noAudit: string
  }
  sticky: { unsaved: string; viewer: string; note: string; save: string; export: string; approve: string }
}

export const actionEn: ActionCopy = {
  versionLabel: "Version {n}",
  noVersion: "No version yet",
  guardrailBadge: { flagged: "{n} flagged", checked: "Checked", notChecked: "Not checked" },
  provenance: {
    aria: "Action provenance and lifecycle",
    scanEvidence: "Scan evidence",
    finding: "Finding",
    action: "Action",
    priorityRecorded: "Priority factors recorded",
    agentInput: "Agent input",
    inputsMissing: "{n} inputs missing",
    inputsReady: "Inputs ready",
    run: "Run",
    notRun: "Not run yet",
    outputVersion: "Output version",
    approval: "Approval",
    unsaved: "Unsaved changes",
    export: "Export",
    exportRecorded: "Export recorded",
    exportAfterApproval: "Available once this version is confirmed",
    measurement: "Measurement",
  },
  toasts: {
    runInProgress: "A draft is still being written, so nothing new was started or charged; check back in a moment.",
    usagePending: "The previous generation is not yet confirmed. Reload its status first.",
    unreachable: "The server could not be reached; your text is kept on this device.",
    forbidden: "Your role or location scope does not allow this action.",
    tooMany: "Too many requests; try again shortly.",
    agentUnavailable: "No agent is available for this action yet.",
    failed: "The request failed. Try again, or contact Fimmick if it keeps happening.",
    factsNeeded: "The agent needs owner facts before drafting; nothing was guessed.",
    runUnconfirmed: "The generation is not yet confirmed; your existing draft is preserved. Reload its status.",
    runFailed: "Generation did not complete; your existing draft is preserved.",
    versionCreated: "Agent output created immutable version {n}; the previous draft was not overwritten.",
    runCompleted: "Run completed",
    fillAll: "Fill in every required input first.",
    checklistSaved: "Saved what you set.",
    inputsRecorded: "Owner inputs recorded; generating again.",
    ownerReviewRecorded: "Owner-supplied review recorded; generating again.",
    conflict: "Version conflict: load the latest version first.",
    nothingToSave: "There are no changes to save.",
    emptyVersion: "A version cannot be empty.",
    savedAs: "Saved as immutable version {n}",
    cannotCreateVersion: "Your current role or connection state cannot create a version.",
    draftNotSaved: "This draft was not saved and cannot become a version.",
    saveBeforeApprove: "Save changes before approving this exact version.",
    versionClosed: "This version is closed and can no longer be approved.",
    alreadyApproved: "{version} was already approved; nothing was duplicated.",
    approved: "{version} approved; safe export is now available.",
    changesRequested: "Changes requested for this version",
    rejected: "Version rejected",
    onlyApproved: "Only the selected saved and approved version can be exported.",
    notApproved: "This version is not approved.",
    clipboard: "Clipboard unavailable. You can download the approved text.",
    counted: "Export recorded; one approved delivery was added to monthly usage.",
    copied: "Approved text copied. One delivery was added to this month’s usage.",
    copiedAgain: "Approved text copied; this version was already counted, nothing more was used.",
    exportedAgain: "Exported again; this version was already counted, nothing more was used.",
    stillOffline: "Still offline; check your connection.",
  },
  roles: { owner: "Owner", manager: "Manager", viewer: "Viewer" },
  roleOptions: { owner: "Owner", manager: "Manager", viewer: "Viewer" },
  toolbar: { back: "Back to Tasks", continueInStudio: "Ask Kinnso", previewRole: "Preview role", offline: "Offline", online: "Online" },
  header: {
    unsaved: "Unsaved changes",
    unassigned: "Unassigned",
    nextLabel: "Direct next step",
    due: "Due ",
    next: {
      inspect: "Inspect the evidence",
      inputs: "Provide the required inputs",
      saveFirst: "Save a new version first",
      export: "Export approved version",
      review: "Review and approve {version}",
      generate: "Generate the first draft",
    },
  },
  offline: {
    title: "You are offline",
    body: "Text remains on this device, but save, approval and export stay blocked until the server confirms a safe transition.",
    reconnect: "Reconnect",
  },
  studioHandoff: {
    title: "Kinnso draft saved",
    body: "This version came from Kinnso. Edit below if needed, then approve this exact version; nothing publishes automatically.",
    back: "Back to Kinnso",
  },
  tabs: { draft: "Write & confirm", evidence: "Source evidence", workflow: "Workflow states", history: "History" },
  ownerSteps: { aria: "What you do", edit: "Edit", confirm: "Confirm", send: "Copy" },
  editor: {
    generatedOutput: "Generated output",
    captionPhoto: "Photo used for this version",
    savedCaptionSource: "Saved caption input",
    editCaptionInputs: "Edit caption inputs",
    inheritedCaptionPhoto: "Photo from the draft you edited",
    captionPhotoUnavailable: "Photo used for this version is unavailable",
    captionPhotoRights: { approved: "Usage rights confirmed", needs_review: "Usage rights need review", rejected: "Usage rights rejected" },
    captionPhotoRightsWarning: "Check the photo’s usage rights before posting it with this caption.",
    changeCaptionPhoto: "Change photo or use text only",
    cancelCaptionPhoto: "Cancel photo change",
    sourceFinding: "Source finding",
    sourcePreserved: "Source preserved as evidence",
    businessDetails: "Shop details used",
    businessDetailsHint: "What the next draft will use",
    editInBrand: "Edit in Brand settings",
    inputsAria: "Required inputs",
    neverGuesses: "The agent never guesses facts. Provide the inputs below, then generate again.",
    assetPlaceholder: "Choose an approved asset or text only",
    captionPhotoReselect: "This photo is no longer available for this task. Choose another approved photo or use text only.",
    textOnly: "Text only (no photo)",
    noAssets: "No approved assets yet; upload and confirm rights first, or choose text only.",
    goToAssets: "Go to assets",
    prefilled: "Prefilled from a fact already saved in Brand settings; edit as needed.",
    saveAndGenerate: "Save inputs and generate",
    inputSaveInterrupted: "The connection was interrupted while saving. Your inputs are still here. Try again.",
    caption: "Caption",
    draft: "Draft",
    placeholder: "No draft yet. Generate one, or write here and save it as version 1.",
    characters: "characters",
    altText: "Image alt text",
    altTextNote: "Required for accessible export; confirm it matches the approved asset.",
    guardrailTitle: "Brand guardrail check",
    guardrailSubtitle: "Generated content uses owner-confirmed facts only.",
    checkedClean: "This version was checked and nothing was flagged. It still needs your approval before export.",
    notAgentChecked: "This version was not agent-checked (edited by hand).",
    noInventedFacts: "Do not add ingredients, allergens, pricing or offer dates unless the owner confirmed them.",
    reconcileTitle: "The generation outcome is not confirmed",
    reconcileBody: "A draft may already have been created. Reload the saved draft and run status before deciding whether to generate again.",
    reconcileReload: "Reload draft and run status",
    lastRunFailed: "Last generation failed: ",
    reviseWithOperator: "Ask Kinnso to revise",
    regenerate: "Regenerate with the agent as a new version",
    generate: "Generate a draft",
    saveManual: "Save manual edits as a new version",
    saving: "Saving…",
    saveFailed: "Save failed; your content is retained. Retry or resolve the version conflict.",
    saveUnconfirmed: "Kinnso couldn’t confirm the save. Your edits are still here. Choose Load latest safely to check the saved draft.",
    checkingSavedDraft: "If a newer draft appears here, check its text before choosing it. If no newer draft appears, try saving again.",
    useMatchingVersion: "Use saved {version}",
    unsaved: "Unsaved changes",
    saved: "Saved · {version}",
    noSavedDraft: "No saved draft yet",
    compareAria: "Compare drafts",
    latestSaved: "Latest saved draft for comparison",
    altTextPrefix: "Image alt text: ",
    compareHelp: "Compare this saved draft with your retained edits. Keeping your edits still requires saving a new version and a new approval.",
    keepEdits: "Keep my edits over Version {n}",
    discardEdits: "Discard my edits and use the latest draft",
    waitingLatest: "Waiting for the latest draft; your local edits are retained. Use Load latest safely to retry.",
    conflictTitle: "Another reviewer changed this output",
    conflictBody: "Unsaved text is preserved locally. Load the latest version, compare, then create a new version.",
    loadLatest: "Load latest safely",
  },
  checklistPanel: {
    eyebrow: "How this is completed",
    title: "You complete this one, not an agent",
    action: "Action",
    measurement: "Measurement",
    note: "There is no version to approve or export, and no approved delivery is counted.",
  },
  approval: {
    eyebrow: "Approval decision",
    approvedTitle: "{version} approved",
    safeDecision: "One safe owner decision",
    scope: "Approval applies only to this immutable version. Any edit must be saved as a new version and approved again.",
    comment: "Reviewer comment",
    commentPlaceholder: "Optional note for the audit trail",
    approved: "Approved",
    saveFirst: "Save changes before approving an exact version.",
    approve: "Confirm this version",
    dialogTitle: "Confirm this version?",
    dialogBody: "You are confirming {version}. Nothing posts automatically to Google or Instagram.",
    versionChanged: "The version changed while this dialog was open. Close it and review the latest draft in History before confirming again.",
    interrupted: "Kinnso couldn’t check whether {version} was approved. Choose Confirm this version again to recover the result.",
    keepReviewing: "Keep reviewing",
    requestChanges: "Request changes",
    editDraft: "Edit this draft",
    recordChanges: "Record requested changes",
    sourceReview: "Currently selected reviews",
    sourceAbsent: "No reviews are currently selected for the next draft.",
    ratingOnly: "Rating only — the scan kept no review text.",
    reject: "Reject draft",
    rejectTitle: "Reject this version?",
    rejectBody: "The version remains in history but cannot be exported; a new version can be saved later.",
    cancel: "Cancel",
    rejectVersion: "Reject version",
  },
  delivery: {
    eyebrow: "Delivery",
    titleSocial: "Export for Instagram",
    title: "Export the approved version",
    noConnector: "Nothing posts automatically to Google or Instagram. Copy this text and paste it yourself.",
    allowanceTitle: "This month's approved-delivery allowance is used up",
    allowanceBody: "The version stays approved; upgrade the plan or wait for next month's allowance to export it.",
    billing: "View billing and plans",
    exportAgain: "Export again (not counted twice)",
    exportApproved: "Download text file",
    copyText: "Copy text",
    copyConfirmed: "Copied {version}",
    copyInterrupted: "Copy didn’t finish for {version}. Choose Copy text again. Retrying this version uses no extra deliveries.",
    downloadInterrupted: "Couldn’t start the text download for {version}. Try downloading this version again.",
    publishDirect: "Publish directly · Connection required",
  },
  history: {
    eyebrow: "Immutable output versions",
    title: "Version history",
    none: "No versions yet.",
    agent: "Agent",
    member: "Member",
    safetyEyebrow: "Conflict and idempotency",
    safetyTitle: "Safety states",
    noConflict: "No active conflict",
    idempotent: "Repeated approval or export returns the original transition without duplicate work or usage.",
    noAudit: "No audit events yet.",
  },
  sticky: {
    unsaved: "Unsaved",
    viewer: "Viewer access is read only",
    note: "Confirming does not publish. Copy the text to use it.",
    save: "Save",
    export: "Export",
    approve: "Approve",
  },
}

export const actionZhHK: ActionCopy = {
  versionLabel: "第 {n} 版",
  noVersion: "尚未有版本",
  guardrailBadge: { flagged: "{n} 項違規", checked: "已檢查", notChecked: "未經檢查" },
  provenance: {
    aria: "待辦來源及生命週期",
    scanEvidence: "掃描證據",
    finding: "發現",
    action: "待辦",
    priorityRecorded: "已記錄優先因素",
    agentInput: "Agent 輸入",
    inputsMissing: "缺 {n} 項資料",
    inputsReady: "資料齊備",
    run: "執行",
    notRun: "尚未執行",
    outputVersion: "輸出版本",
    approval: "確認",
    unsaved: "有未儲存修改",
    export: "匯出",
    exportRecorded: "已記錄匯出",
    exportAfterApproval: "確認指定版本後可用",
    measurement: "量度",
  },
  toasts: {
    runInProgress: "草稿仍在生成中，今次沒有重新開始，亦沒有額外收費；請稍候查看結果。",
    usagePending: "上次生成結果仍未確認，請先重新讀取狀態。",
    unreachable: "無法連接伺服器；文字已保留在此裝置。",
    forbidden: "你冇權限做呢樣嘢，請問店主。",
    tooMany: "請求過於頻繁，請稍後再試。",
    agentUnavailable: "此待辦目前沒有可用的 Agent。",
    failed: "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。",
    factsNeeded: "生成前需要店主提供資料；沒有猜測任何事實。",
    runUnconfirmed: "生成結果仍未確認；現有草稿已保留，請重新讀取狀態。",
    runFailed: "生成未能完成；現有草稿已保留。",
    versionCreated: "Agent 輸出已建立為不可變更的第 {n} 版；沒有覆蓋原稿。",
    runCompleted: "執行已完成",
    fillAll: "請先填妥所有所需資料。",
    checklistSaved: "已記錄你設定的內容。",
    inputsRecorded: "已記錄店主資料；正在重新生成。",
    ownerReviewRecorded: "已記錄店主提供的評論；正在重新生成。",
    conflict: "版本衝突：請先載入最新版本。",
    nothingToSave: "目前沒有需要儲存的修改。",
    emptyVersion: "版本內容不能為空。",
    savedAs: "已儲存為不可變更的第 {n} 版",
    cannotCreateVersion: "目前角色或連線狀態不允許建立版本。",
    draftNotSaved: "此草稿未能儲存，無法建立版本。",
    saveBeforeApprove: "請先儲存修改，再確認指定版本。",
    versionClosed: "此版本已關閉，不能再確認。",
    alreadyApproved: "{version}早已確認；沒有重複記錄。",
    approved: "{version}已確認；現在可安全匯出。",
    changesRequested: "已要求修改此版本",
    rejected: "已拒絕此版本",
    onlyApproved: "只有目前已儲存及已確認的指定版本可以匯出。",
    notApproved: "此版本尚未確認。",
    clipboard: "無法存取剪貼簿。你可以下載已確認的文字。",
    counted: "已記錄匯出；本月已用次數增加 1 次。",
    copied: "已複製確認文字。本月已用次數增加 1 次。",
    copiedAgain: "已複製確認文字；此版本已計算，不再重複扣除。",
    exportedAgain: "已再次匯出；此版本已計算，不再重複扣除。",
    stillOffline: "仍然離線；請檢查網絡連線。",
  },
  roles: { owner: "店主", manager: "經理", viewer: "檢視者" },
  roleOptions: { owner: "店主", manager: "經理", viewer: "檢視者" },
  toolbar: { back: "返回待辦", continueInStudio: "問 Kinnso", previewRole: "預覽角色", offline: "離線", online: "在線" },
  header: {
    unsaved: "未儲存修改",
    unassigned: "未指派",
    nextLabel: "下一步",
    due: "到期：",
    next: {
      inspect: "查看證據",
      inputs: "提供所需資料",
      saveFirst: "先儲存新版本",
      export: "匯出已確認版本",
      review: "審閱並確認{version}",
      generate: "生成第一份草稿",
    },
  },
  offline: {
    title: "你目前離線",
    body: "文字會保留在此裝置，但儲存、確認及匯出會暫停，直至伺服器確認安全轉換。",
    reconnect: "重新連接",
  },
  studioHandoff: {
    title: "Kinnso 草稿已儲存",
    body: "此版本來自 Kinnso。如需要可先在下方修改，然後確認這個指定版本；不會自動發佈。",
    back: "返回 Kinnso",
  },
  tabs: { draft: "寫稿同確認", evidence: "來源證據", workflow: "流程狀態", history: "紀錄" },
  ownerSteps: { aria: "你要做嘅三步", edit: "改稿", confirm: "確認", send: "複製文字" },
  editor: {
    generatedOutput: "改稿",
    captionPhoto: "呢一版用嘅相片",
    savedCaptionSource: "已儲存嘅帖文資料",
    editCaptionInputs: "更改帖文資料",
    inheritedCaptionPhoto: "修改前草稿用嘅相片",
    captionPhotoUnavailable: "暫時睇唔到呢一版用嘅相片",
    captionPhotoRights: { approved: "已確認使用權", needs_review: "有待確認使用權", rejected: "使用權已拒絕" },
    captionPhotoRightsWarning: "用呢段帖文出相之前，請確認相片嘅使用權。",
    changeCaptionPhoto: "換相或改用純文字",
    cancelCaptionPhoto: "取消更改相片",
    sourceFinding: "來源發現",
    sourcePreserved: "原始來源保留作證據",
    businessDetails: "寫稿用嘅舖頭資料",
    businessDetailsHint: "下次寫稿會用呢啲",
    editInBrand: "在品牌設定中修改",
    inputsAria: "所需資料",
    neverGuesses: "Agent 不會猜測事實。請提供以下資料，再重新生成。",
    assetPlaceholder: "選擇已確認相片或純文字",
    captionPhotoReselect: "呢張相而家唔可以用喺呢個待辦。請揀另一張已確認使用權嘅相，或者改用純文字。",
    textOnly: "純文字（不使用相片）",
    noAssets: "尚未有已確認相片；可先上載並確認使用權，或選擇純文字。",
    goToAssets: "前往相片",
    prefilled: "已按品牌設定中已儲存的資料預填，可自行修改。",
    saveAndGenerate: "儲存資料並重新生成",
    inputSaveInterrupted: "儲存資料期間連線中斷。資料仲喺表格入面，請再試。",
    caption: "帖文說明",
    draft: "草稿",
    placeholder: "尚未生成草稿。按「生成草稿」或直接撰寫，儲存後成為第 1 版。",
    characters: "個字元",
    altText: "圖片替代文字",
    altTextNote: "無障礙匯出所需；請確認描述與已確認相片相符。",
    guardrailTitle: "品牌保障檢查",
    guardrailSubtitle: "生成內容只使用店主確認的事實。",
    checkedClean: "已檢查這個版本，未發現違規。仍需你確認後才可匯出。",
    notAgentChecked: "這個版本沒有經過 Agent 檢查（手動編輯）。",
    noInventedFacts: "除非店主已確認，否則不要加入食材、致敏原、價格或優惠日期。",
    reconcileTitle: "暫時未能確認生成結果",
    reconcileBody: "草稿可能已經生成。請先重新讀取草稿同執行狀態，確認後先決定是否再生成。",
    reconcileReload: "重新讀取草稿與執行狀態",
    lastRunFailed: "上次生成失敗：",
    reviseWithOperator: "用 Kinnso 修改並建立新版本",
    regenerate: "以 Agent 重新生成為新版本",
    generate: "生成草稿",
    saveManual: "儲存手動修改為新版本",
    saving: "儲存中…",
    saveFailed: "儲存失敗；內容仍保留，請重試或處理版本衝突。",
    saveUnconfirmed: "未能確認修改有冇儲存。你嘅修改仲喺度。請撳「安全載入最新狀態」睇吓已儲存嘅草稿。",
    checkingSavedDraft: "如果呢度顯示較新嘅草稿，請先睇清楚內容。如果冇新版本，可以再試儲存。",
    useMatchingVersion: "用已儲存嘅{version}",
    unsaved: "有未儲存修改",
    saved: "已儲存 · {version}",
    noSavedDraft: "尚未儲存草稿",
    compareAria: "比較草稿",
    latestSaved: "最新已儲存草稿（供比較）",
    altTextPrefix: "圖片替代文字：",
    compareHelp: "比較以上內容與你保留嘅修改，再選擇下一步。保留修改後仍須儲存為新版本並重新確認。",
    keepEdits: "保留我的修改，以第 {n} 版為基礎",
    discardEdits: "放棄本機修改，使用最新草稿",
    waitingLatest: "正在讀取最新草稿；本機修改仍保留。請再按「安全載入最新狀態」重試。",
    conflictTitle: "另一位審閱者已更新輸出",
    conflictBody: "未儲存文字仍保留在本機。載入最新版本、比較內容，再建立新版本。",
    loadLatest: "安全載入最新狀態",
  },
  checklistPanel: {
    eyebrow: "如何完成",
    title: "此待辦由你完成，不經 Agent",
    action: "待辦",
    measurement: "量度",
    note: "沒有可確認或匯出的版本，也不會計入已用次數。",
  },
  approval: {
    eyebrow: "確認",
    approvedTitle: "{version}已確認",
    safeDecision: "確認呢一版",
    scope: "確認只計呢一版。改完要另存一版，再確認一次。",
    comment: "審閱者備註",
    commentPlaceholder: "審計紀錄的選填備註",
    approved: "已確認",
    saveFirst: "先儲存修改，才可確認指定版本。",
    approve: "確認呢一版",
    dialogTitle: "確認呢一版？",
    dialogBody: "只會確認{version}，唔會自動貼上 Google 或 Instagram。",
    versionChanged: "確認視窗開咗之後，草稿版本有變。請關閉視窗，去「紀錄」睇最新草稿，再確認。",
    interrupted: "Kinnso 未能核實{version}有冇確認成功。請再撳「確認呢一版」攞返結果。",
    keepReviewing: "繼續審閱",
    requestChanges: "要求改稿",
    editDraft: "改呢一版",
    recordChanges: "記低呢版要改",
    sourceReview: "而家選用嘅評論",
    sourceAbsent: "而家未揀任何評論；下一版草稿唔會用掃描評論。",
    ratingOnly: "只有評分，掃描冇留低評論文字。",
    reject: "拒絕草稿",
    rejectTitle: "拒絕這個版本？",
    rejectBody: "版本會保留在審計紀錄，但不能匯出；其後可另存新版本。",
    cancel: "取消",
    rejectVersion: "拒絕此版本",
  },
  delivery: {
    eyebrow: "發出",
    titleSocial: "發出去 Instagram",
    title: "發出呢一版",
    copyInterrupted: "未能完成{version}嘅複製。請再撳「複製」。重試同一版唔會額外扣次數。",
    downloadInterrupted: "未能開始下載{version}嘅文字檔，請再試下載呢一版。",
    noConnector: "未連接發佈，所以唔會自動貼上 Google 或 Instagram。複製後要你自己貼上。",
    allowanceTitle: "本月可用次數已用完",
    allowanceBody: "版本仍已確認並保留；升級方案或等待下月額度後即可匯出。",
    billing: "查看帳單與方案",
    exportAgain: "再次匯出（不重複計算）",
    exportApproved: "下載文字檔",
    copyText: "複製",
    copyConfirmed: "已複製{version}",
    publishDirect: "直接發佈 · 需要連接",
  },
  history: {
    eyebrow: "不可變更的輸出版本",
    title: "版本紀錄",
    none: "尚未有版本。",
    agent: "Agent",
    member: "成員",
    safetyEyebrow: "衝突及冪等性",
    safetyTitle: "安全狀態",
    noConflict: "目前沒有衝突",
    idempotent: "重複確認或匯出會返回原本結果，不會重複工作或用量。",
    noAudit: "尚未有審計事件。",
  },
  sticky: {
    unsaved: "未儲存",
    viewer: "檢視者只讀",
    note: "確認後都唔會自動發佈；複製後要自己貼上",
    save: "儲存",
    export: "匯出",
    approve: "確認",
  },
}

export const actionZhTW: ActionCopy = {
  versionLabel: "第 {n} 版",
  noVersion: "尚未有版本",
  guardrailBadge: { flagged: "{n} 項違規", checked: "已檢查", notChecked: "未經檢查" },
  provenance: {
    aria: "待辦來源及生命週期",
    scanEvidence: "掃描證據",
    finding: "發現",
    action: "待辦",
    priorityRecorded: "已記錄優先因素",
    agentInput: "Agent 輸入",
    inputsMissing: "缺 {n} 項資料",
    inputsReady: "資料齊備",
    run: "執行",
    notRun: "尚未執行",
    outputVersion: "輸出版本",
    approval: "確認",
    unsaved: "有未儲存修改",
    export: "匯出",
    exportRecorded: "已記錄匯出",
    exportAfterApproval: "確認指定版本後可用",
    measurement: "量測",
  },
  toasts: {
    runInProgress: "草稿仍在產生中，這次沒有重新開始，也沒有額外計費；請稍候查看結果。",
    usagePending: "上次生成結果仍未確認，請先重新讀取狀態。",
    unreachable: "無法連接伺服器；文字已保留在此裝置。",
    forbidden: "你沒有權限做這件事，請問店主。",
    tooMany: "請求過於頻繁，請稍後再試。",
    agentUnavailable: "此待辦目前沒有可用的 Agent。",
    failed: "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。",
    factsNeeded: "生成前需要店家提供資料；沒有猜測任何事實。",
    runUnconfirmed: "生成結果仍未確認；現有草稿已保留，請重新讀取狀態。",
    runFailed: "生成未能完成；現有草稿已保留。",
    versionCreated: "Agent 輸出已建立為不可變更的第 {n} 版；沒有覆蓋原稿。",
    runCompleted: "執行已完成",
    fillAll: "請先填妥所有所需資料。",
    checklistSaved: "已記錄你設定的內容。",
    inputsRecorded: "已記錄店家資料；正在重新生成。",
    ownerReviewRecorded: "已記錄店家提供的評論；正在重新生成。",
    conflict: "版本衝突：請先載入最新版本。",
    nothingToSave: "目前沒有需要儲存的修改。",
    emptyVersion: "版本內容不能為空。",
    savedAs: "已儲存為不可變更的第 {n} 版",
    cannotCreateVersion: "目前角色或連線狀態不允許建立版本。",
    draftNotSaved: "此草稿未能儲存，無法建立版本。",
    saveBeforeApprove: "請先儲存修改，再確認指定版本。",
    versionClosed: "此版本已關閉，不能再確認。",
    alreadyApproved: "{version}早已確認；沒有重複記錄。",
    approved: "{version}已確認；現在可安全匯出。",
    changesRequested: "已要求修改此版本",
    rejected: "已拒絕此版本",
    onlyApproved: "只有目前已儲存及已確認的指定版本可以匯出。",
    notApproved: "此版本尚未確認。",
    clipboard: "無法存取剪貼簿。你可以下載已確認的文字。",
    counted: "已記錄匯出；本月已用次數增加 1 次。",
    copied: "已複製確認文字。本月已用次數增加 1 次。",
    copiedAgain: "已複製確認文字；此版本已計算，不再重複扣除。",
    exportedAgain: "已再次匯出；此版本已計算，不再重複扣除。",
    stillOffline: "仍然離線；請檢查網絡連線。",
  },
  roles: { owner: "店主", manager: "經理", viewer: "檢視者" },
  roleOptions: { owner: "店家", manager: "經理", viewer: "檢視者" },
  toolbar: { back: "返回待辦", continueInStudio: "問 Kinnso", previewRole: "預覽角色", offline: "離線", online: "在線" },
  header: {
    unsaved: "未儲存修改",
    unassigned: "未指派",
    nextLabel: "下一步",
    due: "到期：",
    next: {
      inspect: "查看證據",
      inputs: "提供所需資料",
      saveFirst: "先儲存新版本",
      export: "匯出已確認版本",
      review: "審閱並確認{version}",
      generate: "生成第一份草稿",
    },
  },
  offline: {
    title: "你目前離線",
    body: "文字會保留在此裝置，但儲存、確認及匯出會暫停，直至伺服器確認安全轉換。",
    reconnect: "重新連接",
  },
  studioHandoff: {
    title: "Kinnso 草稿已儲存",
    body: "此版本來自 Kinnso。如需修改，可在下方編輯，然後確認這個指定版本；不會自動發佈。",
    back: "返回 Kinnso",
  },
  tabs: { draft: "寫稿與確認", evidence: "來源證據", workflow: "流程狀態", history: "紀錄" },
  ownerSteps: { aria: "你要做的三步", edit: "改稿", confirm: "確認", send: "複製文字" },
  editor: {
    generatedOutput: "生成輸出",
    captionPhoto: "這一版使用的照片",
    savedCaptionSource: "已儲存的貼文資料",
    editCaptionInputs: "編輯貼文資料",
    inheritedCaptionPhoto: "編輯前的草稿使用的照片",
    captionPhotoUnavailable: "目前無法顯示這一版使用的照片",
    captionPhotoRights: { approved: "已確認使用權", needs_review: "待確認使用權", rejected: "使用權已遭拒絕" },
    captionPhotoRightsWarning: "使用這段貼文搭配照片發布前，請確認照片的使用權。",
    changeCaptionPhoto: "更換照片或改用純文字",
    cancelCaptionPhoto: "取消更換照片",
    sourceFinding: "來源發現",
    sourcePreserved: "原始來源保留作證據",
    businessDetails: "寫稿用的店家資料",
    businessDetailsHint: "下次寫稿會用這些",
    editInBrand: "在品牌設定中修改",
    inputsAria: "所需資料",
    neverGuesses: "Agent 不會猜測事實。請提供以下資料，再重新生成。",
    assetPlaceholder: "選擇已確認照片或純文字",
    captionPhotoReselect: "這張照片目前無法用於這項待辦事項。請選擇另一張已確認使用權的照片，或改用純文字。",
    textOnly: "純文字（不使用相片）",
    noAssets: "尚未有已確認照片；可先上傳並確認使用權，或選擇純文字。",
    goToAssets: "前往照片",
    prefilled: "已按品牌設定中已儲存的資料預填，可自行修改。",
    saveAndGenerate: "儲存資料並重新生成",
    inputSaveInterrupted: "儲存資料時連線中斷。資料仍在這個表單內，請再試一次。",
    caption: "帖文說明",
    draft: "草稿",
    placeholder: "尚未生成草稿。按「生成草稿」或直接撰寫，儲存後成為第 1 版。",
    characters: "個字元",
    altText: "圖片替代文字",
    altTextNote: "無障礙匯出所需；請確認描述與已確認照片相符。",
    guardrailTitle: "品牌保障檢查",
    guardrailSubtitle: "生成內容只使用店家確認的事實。",
    checkedClean: "已檢查這個版本，未發現違規。仍需你確認後才可匯出。",
    notAgentChecked: "這個版本沒有經過 Agent 檢查（手動編輯）。",
    noInventedFacts: "除非店家已確認，否則不要加入食材、致敏原、價格或優惠日期。",
    reconcileTitle: "暫時未能確認生成結果",
    reconcileBody: "草稿可能已經生成。請先重新讀取草稿同執行狀態，確認後先決定是否再生成。",
    reconcileReload: "重新讀取草稿與執行狀態",
    lastRunFailed: "上次生成失敗：",
    reviseWithOperator: "用 Kinnso 修改並建立新版本",
    regenerate: "以 Agent 重新生成為新版本",
    generate: "生成草稿",
    saveManual: "儲存手動修改為新版本",
    saving: "儲存中…",
    saveFailed: "儲存失敗；內容仍保留，請重試或處理版本衝突。",
    saveUnconfirmed: "無法確認修改是否已儲存。您的修改仍保留在這裡。請按「安全載入最新狀態」查看已儲存的草稿。",
    checkingSavedDraft: "如果這裡顯示較新的草稿，請先檢查內容。如果沒有新版本，可以再試一次儲存。",
    useMatchingVersion: "使用已儲存的{version}",
    unsaved: "有未儲存修改",
    saved: "已儲存 · {version}",
    noSavedDraft: "尚未儲存草稿",
    compareAria: "比較草稿",
    latestSaved: "最新已儲存草稿（供比較）",
    altTextPrefix: "圖片替代文字：",
    compareHelp: "比較以上內容與你保留嘅修改，再選擇下一步。保留修改後仍須儲存為新版本並重新確認。",
    keepEdits: "保留我的修改，以第 {n} 版為基礎",
    discardEdits: "放棄本機修改，使用最新草稿",
    waitingLatest: "正在讀取最新草稿；本機修改仍保留。請再按「安全載入最新狀態」重試。",
    conflictTitle: "另一位審閱者已更新輸出",
    conflictBody: "未儲存文字仍保留在本機。載入最新版本、比較內容，再建立新版本。",
    loadLatest: "安全載入最新狀態",
  },
  checklistPanel: {
    eyebrow: "如何完成",
    title: "此待辦由你完成，不經 Agent",
    action: "待辦",
    measurement: "量測",
    note: "沒有可確認或匯出的版本，也不會計入已用次數。",
  },
  approval: {
    eyebrow: "確認決定",
    approvedTitle: "{version}已確認",
    safeDecision: "一項安全的店家決定",
    scope: "確認只適用於這個不可變更版本。任何修改都必須另存新版本，再次確認。",
    comment: "審閱者備註",
    commentPlaceholder: "審計紀錄的選填備註",
    approved: "已確認",
    saveFirst: "先儲存修改，才可確認指定版本。",
    approve: "確認這一版",
    dialogTitle: "確認這個指定版本？",
    dialogBody: "決定會記錄在{version}，不會自動發佈或扣除用量。",
    versionChanged: "確認視窗開啟後，草稿版本已變更。請關閉視窗，到「紀錄」審閱最新草稿後再確認。",
    interrupted: "Kinnso 無法核實{version}是否已確認。請再次選擇「確認這一版」取得結果。",
    keepReviewing: "繼續審閱",
    requestChanges: "要求修改",
    editDraft: "改這一版",
    recordChanges: "記錄這版要改",
    sourceReview: "目前選用的評論",
    sourceAbsent: "目前未選擇任何評論；下一版草稿不會使用掃描評論。",
    ratingOnly: "只有評分，掃描沒有保留評論文字。",
    reject: "拒絕草稿",
    rejectTitle: "拒絕這個版本？",
    rejectBody: "版本會保留在審計紀錄，但不能匯出；其後可另存新版本。",
    cancel: "取消",
    rejectVersion: "拒絕此版本",
  },
  delivery: {
    eyebrow: "送出",
    titleSocial: "匯出至 Instagram",
    title: "匯出已確認版本",
    copyInterrupted: "未能完成{version}的複製。請再次選擇「複製」。重試相同版本不會額外扣除次數。",
    downloadInterrupted: "無法開始下載{version}的文字檔，請再次下載此版本。",
    noConnector: "尚未連接發布，所以不會自動貼上 Google 或 Instagram。複製後請自行貼上。",
    allowanceTitle: "本月可用次數已用完",
    allowanceBody: "版本仍已確認並保留；升級方案或等待下月額度後即可匯出。",
    billing: "查看帳單與方案",
    exportAgain: "再次匯出（不重複計算）",
    exportApproved: "下載文字檔",
    copyText: "複製",
    copyConfirmed: "已複製{version}",
    publishDirect: "直接發佈 · 需要連接",
  },
  history: {
    eyebrow: "不可變更的輸出版本",
    title: "版本紀錄",
    none: "尚未有版本。",
    agent: "Agent",
    member: "成員",
    safetyEyebrow: "衝突及冪等性",
    safetyTitle: "安全狀態",
    noConflict: "目前沒有衝突",
    idempotent: "重複確認或匯出會返回原本結果，不會重複工作或用量。",
    noAudit: "尚未有審計事件。",
  },
  sticky: {
    unsaved: "未儲存",
    viewer: "檢視者只讀",
    note: "確認後也不會自動發布；複製後請自行貼上",
    save: "儲存",
    export: "匯出",
    approve: "確認",
  },
}
