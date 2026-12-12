import type { PrototypeLocale } from "@/lib/copy";

/**
 * Copy for the Kinnso MCP server: the consent page an AI app opens to connect
 * (later tasks add the Connected AIs section and the tool texts). en, zh-HK
 * (Hong Kong workspace register) and zh-TW (Taiwan usage). Approval is 確認.
 */
export interface McpCopy {
  consent: {
    title: string;
    /** "{client}" is the AI app's self-declared name. */
    lead: string;
    unverified: string;
    workspaceLabel: string;
    canReadTitle: string;
    canRead: string[];
    neverTitle: string;
    never: string[];
    thirdParty: string;
    allow: string;
    cancel: string;
    noWorkspace: string;
    errorTitle: string;
    errorBody: string;
  };
}

export const mcpCopy: Record<PrototypeLocale, McpCopy> = {
  en: {
    consent: {
      title: "Connect an AI app to Kinnso OS",
      lead: "{client} wants to read your shop's information from Kinnso OS.",
      unverified: "This name is chosen by the app itself and Kinnso has not verified it. Only continue if you started this connection.",
      workspaceLabel: "Choose the shop this AI can see",
      canReadTitle: "This AI can read",
      canRead: [
        "A summary of your shop and its latest scan",
        "Your task list",
        "What changed since the last scan",
        "Your weekly brief",
        "Shop details you have confirmed",
      ],
      neverTitle: "This AI can never",
      never: [
        "Post anything, or confirm a draft, for you",
        "Copy or export anything",
        "Change your settings or start scans",
        "See other shops or other people's accounts",
        "See your password, payment details or customers' contact details",
      ],
      thirdParty: "Whatever the AI app reads is then covered by that AI company's own terms and privacy policy, not Kinnso's. You can disconnect it any time in Settings.",
      allow: "Allow read-only access",
      cancel: "Cancel",
      noWorkspace: "Your account has no shop to connect yet. Open a shop in Kinnso OS first, then try again.",
      errorTitle: "This connection link can't be used",
      errorBody: "The link is incomplete or doesn't match the AI app. Go back to the AI app and start the connection again.",
    },
  },
  "zh-HK": {
    consent: {
      title: "將 AI 應用程式連接到 Kinnso OS",
      lead: "{client} 想讀取你喺 Kinnso OS 入面嘅店舖資料。",
      unverified: "呢個名稱係應用程式自己填嘅，Kinnso 未核實過。只有你自己開始連接，先好繼續。",
      workspaceLabel: "揀呢個 AI 可以睇到邊間店",
      canReadTitle: "呢個 AI 可以睇到",
      canRead: [
        "你間店同最新掃描嘅摘要",
        "你嘅待辦事項",
        "自上次掃描以來有咩變化",
        "你嘅每週簡報",
        "你已確認嘅店舖資料",
      ],
      neverTitle: "呢個 AI 絕對唔可以",
      never: [
        "代你發佈任何內容，或者確認草稿",
        "複製或者匯出任何嘢",
        "更改你嘅設定或者開始掃描",
        "睇其他店舖或者其他人嘅帳戶",
        "睇你嘅密碼、付款資料或者顧客嘅聯絡資料",
      ],
      thirdParty: "AI 應用程式讀取咗嘅資料，之後受嗰間 AI 公司自己嘅條款同私隱政策約束，唔係 Kinnso 嘅。你隨時可以喺設定入面中斷連接。",
      allow: "允許只讀存取",
      cancel: "取消",
      noWorkspace: "你嘅帳戶暫時未有可以連接嘅店舖。請先喺 Kinnso OS 開設店舖，再試一次。",
      errorTitle: "呢條連接連結用唔到",
      errorBody: "連結唔齊全，或者同 AI 應用程式對唔上。請返去 AI 應用程式，重新開始連接。",
    },
  },
  "zh-TW": {
    consent: {
      title: "將 AI 應用程式連接到 Kinnso OS",
      lead: "{client} 想讀取你在 Kinnso OS 裡的店家資料。",
      unverified: "這個名稱是應用程式自己填寫的，Kinnso 尚未查證。只有在你自己發起連接時才繼續。",
      workspaceLabel: "選擇這個 AI 可以看到哪間店",
      canReadTitle: "這個 AI 可以看到",
      canRead: [
        "你的店家與最新掃描的摘要",
        "你的待辦事項",
        "自上次掃描以來有什麼變化",
        "你的每週簡報",
        "你已確認的店家資料",
      ],
      neverTitle: "這個 AI 絕對不能",
      never: [
        "代你發布任何內容，或確認草稿",
        "複製或匯出任何內容",
        "更改你的設定或開始掃描",
        "查看其他店家或其他人的帳號",
        "查看你的密碼、付款資料或顧客的聯絡資料",
      ],
      thirdParty: "AI 應用程式讀取的資料，之後受該 AI 公司自己的條款與隱私權政策約束，並非 Kinnso 的。你隨時可以在設定中中斷連接。",
      allow: "允許唯讀存取",
      cancel: "取消",
      noWorkspace: "你的帳號目前沒有可連接的店家。請先在 Kinnso OS 建立店家，再試一次。",
      errorTitle: "這個連接連結無法使用",
      errorBody: "連結不完整，或與 AI 應用程式不符。請回到 AI 應用程式，重新開始連接。",
    },
  },
};
