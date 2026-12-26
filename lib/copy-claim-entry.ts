import type { Locale } from "./locale";

export const claimEntryCopy = {
  en: {
    destination: "Workspace",
    create: "Create a new workspace for this branch",
    recover: "Check this branch and your access before trying again, or ask for help with verification.",
    completeRecovery: "This branch or your access changed. Reload and try again.",
    help: "Request help with verification",
  },
  "zh-HK": {
    destination: "工作台",
    create: "為這間分店建立新工作台",
    recover: "請核對分店及存取權限後再試，或申請協助核實商戶。",
    completeRecovery: "這間分店或你的存取權限已變更，請重新載入後再試。",
    help: "申請協助核實商戶",
  },
  "zh-TW": {
    destination: "工作區",
    create: "為這個據點建立新的工作區",
    recover: "請確認據點和存取權限後再試，或申請協助驗證店家。",
    completeRecovery: "這個據點或您的存取權限已變更，請重新載入後再試。",
    help: "申請協助驗證店家",
  },
} satisfies Record<Locale, Record<"destination" | "create" | "recover" | "completeRecovery" | "help", string>>;
