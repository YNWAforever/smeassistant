import type { PrototypeLocale } from "@/lib/copy"

const en = {
  title: "Send to Kinnso", code: "One-time Kinnso code", location: "Source location", choose: "Choose a location",
  offersUnavailable: "Offers couldn’t be loaded. You can still send the location on its own.",
  offer: "Offer (optional)", none: "No offer", noLocation: "Add a business location before sending.",
  intro: "Paste the code from the recipient’s Kinnso private inbox. It opens a one-time private handoff. Nothing syncs or goes public. No bookings, orders or financial transactions can be made.",
  preview: "Preview", recipient: "Private recipient", branch: "Receiving branch", expiry: "Code expires",
  business: "Business", market: "Market", address: "Address", district: "District", industry: "Industry",
  offerTitle: "Offer", details: "Details", terms: "Terms", price: "Price", from: "Valid from", until: "Valid until", revision: "Revision",
  approval: "I confirm these details contain no private contact or customer information and approve sending this snapshot to the recipient above.",
  sent: "Sent privately. The owner can review this snapshot in Kinnso.", again: "Send another",
  invalid: "This code can’t be used. Check that you copied it correctly.", denied: "Reload this page and sign in as the workspace owner.",
  changed: "The details changed or are unavailable. Check the location and offer, then preview again.",
  limit: "Too many attempts. Try again later.", unavailable: "Preview unavailable. Try again shortly.",
  unusable: "This code can’t be used. Check the private Kinnso inbox before requesting another code.",
  uncertain: "Delivery unconfirmed. Check the private Kinnso inbox before requesting another code.",
  retry: "If the snapshot is missing, retry with this same code and snapshot before the code expires.",
  waiting: "Please wait…", cancel: "Clear",
}
const zh = {
  title: "傳送至 Kinnso", code: "Kinnso 一次性代碼", location: "來源分店", choose: "選擇分店",
  offersUnavailable: "暫時無法載入優惠。你仍可單獨傳送分店資料。",
  offer: "優惠（選填）", none: "不附優惠", noLocation: "請先新增分店。",
  intro: "貼上收件人從 Kinnso 私人收件箱取得的代碼，即可私下傳送一次資料。資料不會同步或公開，亦不能用來預訂、下單或進行金錢交易。",
  preview: "預覽", recipient: "私人收件人", branch: "接收分店", expiry: "代碼到期時間",
  business: "商戶名稱", market: "市場", address: "地址", district: "地區", industry: "行業",
  offerTitle: "優惠", details: "詳情", terms: "條款", price: "價格", from: "生效日期", until: "到期日期", revision: "版本",
  approval: "我確認以上資料不含私人聯絡方式或顧客資料，並同意將這份資料傳送給上述收件人。",
  sent: "已私下傳送。店主可在 Kinnso 查看這份資料。", again: "傳送另一份",
  invalid: "此代碼無法使用，請檢查是否已正確複製。", denied: "請重新載入頁面並以工作台擁有人身分登入。",
  changed: "資料已更改或無法使用，請檢查分店和優惠後再預覽。",
  limit: "嘗試次數過多，請稍後再試。", unavailable: "暫時無法預覽，請稍後再試。",
  unusable: "此代碼無法使用。索取新代碼前，請先查看 Kinnso 私人收件箱。",
  uncertain: "未能確認是否送達。索取新代碼前，請先查看 Kinnso 私人收件箱。",
  retry: "如未收到，請在代碼到期前用相同代碼和資料再試。",
  waiting: "請稍候…", cancel: "清除",
}

export const senderCopy = {
  en, "zh-HK": zh,
  "zh-TW": {
    ...zh, business: "商家名稱", details: "優惠內容", from: "開始日期", until: "截止日期",
    intro: "貼上收件人從 Kinnso 私人收件匣取得的代碼，即可私下傳送一次資料。資料不會同步或公開，也不能用來預約、下單或進行金錢交易。",
    sent: "已私下傳送。商家負責人可在 Kinnso 查看這份資料。",
    denied: "請重新載入頁面並以工作區擁有者身分登入。",
    unusable: "此代碼無法使用。索取新代碼前，請先查看 Kinnso 私人收件匣。",
    uncertain: "無法確認是否送達。索取新代碼前，請先查看 Kinnso 私人收件匣。",
    retry: "若未收到，請在代碼到期前用相同代碼和資料再試。",
  },
} satisfies Record<PrototypeLocale, typeof en>
