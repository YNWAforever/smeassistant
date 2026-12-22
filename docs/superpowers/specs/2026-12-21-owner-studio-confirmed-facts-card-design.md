# Owner Studio Confirmed Facts Card — 短設計

**日期：** 2026 年 12 月 21 日
**狀態：** 設計已於 2026 年 12 月 21 日批准
**範圍：** Phase 4 第一個 impact slice，採用已選定的 B 方案

## 目的

Owner Studio 的推廣簡報已從同一個已確認優惠讀取標題、價錢、有效期、詳情及條款，但現在以普通段落顯示。價錢或條款空白時，該項會直接消失，Owner 無法分辨「未設定」和「系統不知道」。

這個 slice 把同一份已確認資料改成有清晰標籤的 Confirmed Facts Card。有權管理該優惠的 Owner 或 Manager 可以直接前往該優惠的現有編輯表單，補充或更正資料及重新確認。前台文案與後台事實繼續來自同一個 offers 紀錄。

## 用戶所見

有齊資料時：

```text
已確認優惠                         開啟優惠
────────────────────────────────────
價錢          HK$88
有效期        1–20 Dec 2026
詳情          平日午餐，一位用套餐
條款          只限堂食

[修改此優惠]
```

條款空白時：

```text
已確認優惠                         開啟優惠
────────────────────────────────────
價錢          HK$88
有效期        1–20 Dec 2026
詳情          平日午餐，一位用套餐
條款          未記錄

[修改此優惠]
```

### 顯示規則

| 欄位 | 內容來源 | 冇內容時 |
| --- | --- | --- |
| 標題 | `offer.title` | 不適用，已確認優惠必要有標題 |
| 價錢 | `offer.price` | 沿用 Offers 的「沒有固定價錢」／「沒有固定價格」 |
| 有效期 | `offer.validFrom`、`offer.validUntil` | 不適用，已確認優惠必有兩個日期 |
| 詳情 | `offer.details` | 顯示「未記錄」 |
| 條款 | `offer.terms` | 顯示「未記錄」 |

所有標籤都可直接閱讀，數值使用語意列表顯示，唔會用顏色單獨表達狀態。「未記錄」係中性資訊，唔用錯誤或警告樣式。

卡片只可以講優惠紀錄實際已有嘅欄位。如果 `details` 只寫「一位用套餐」，系統唔會自行推斷「飲品未記錄」或「不包飲品」。呢類結構化判斷留待日後有證據再考慮。

### 操作入口

保留現有「開啟優惠」連結作一般管理入口。具備管理權限的人另會見到「修改此優惠」。無權管理的人仍可看已確認事實，但唔會見到修改入口；伺服器及 Offers 頁繼續以 `canManageOffer` 作最終權限判斷。

## 修改及返回流程

1. Owner 或 Manager 在 `StudioCampaignBrief` 檢視目前選中的優惠資料卡。
2. 按「修改此優惠」會前往現有 Offers 頁，目標包含 `mode=offer`、`location`、`editOffer=<offerId>`，並帶上安全的 Studio 返回參照。
3. Offers 頁只在該優惠存在、位於可見範圍且呼叫者可管理時自動打開既有 `OfferForm`。無效、已移除或無權的 ID 會被忽略，回到一般 Offers 清單，唔會洩露其他範圍的優惠。
4. 關閉或儲存表單後會清除 `editOffer` 意圖，避免重新載入時再次自動打開。儲存後保留現有行為，由 Offers 清單顯示狀態變化。
5. 有實際更改的儲存會令優惠變成草稿並清除確認，Owner 要使用現有「確認這些資料」操作重新確認。無更改的儲存保留現有版本及確認。
6. 由 Studio 前往時，Offers 頁顯示「返回 Studio」連結。返回目標由固定站內路徑、目前語言、workspace、location 及原本的 conversation ID 產生；不接受任意外部或使用者提供的返回 URL。
7. 返回 Studio 會重新讀取該 scope 的最新 `StudioCampaignInputs`。未重新確認、已到期、已封存或修訂已改變的優惠不可再當作已確認資料；現有 `stale`／`changed` 提示及篩選規則繼續有效。舊已批准文案及其版本不會被自動改寫。

卡片係目前 brief 載入的伺服器快照，不新增即時輪詢。返回時的主動重新讀取確保剛完成的編輯或確認立即反映。

## 技術邊界

### 會改

- `lib/studio/campaign.ts`：在傳給 Studio 的 `StudioCampaignOffer` 加入由伺服器計算的 `canEdit`，由 `canManageOffer(membership, locationId)` 得出。
- `components/studio/campaign-brief.tsx`：用有標籤的 facts 結構取代現有無標籤段落，加入受權限控制的「修改此優惠」連結。
- `lib/copy-studio-campaign.ts` 及 `app/styles/screens/studio.css`：英文、香港繁中、台灣繁中三套文案及響應式排版。共用欄位標籤沿用 Offers 現有詞彙。
- `components/workspace/new/offers-mode.tsx` 及 `components/workspace/offers-view.tsx`：接受及驗證可選 `editOffer` 意圖，安全自動開啟現有表單，及提供受控的「返回 Studio」導覽。
- 相關單元、元件及導覽測試。

### 保持不變

- 不新增資料表、欄位或 migration。
- 不改 offer 建立、更新、確認或封存 API 及 SQL。
- 不改 `renderConfirmedOffer`、模型提示、AI 生成、批准、版本、複製、下載、發佈追蹤、用量、帳本、預算或 pause 控制。
- 不加入飲品、菜式、服務時間等新欄位或自動推斷。
- 不改 viewer 權限，也不新增分享或協作功能。

## 新文案

| Key | English | zh-HK | zh-TW |
| --- | --- | --- | --- |
| `factsNotRecorded` | Not recorded | 未記錄 | 未記錄 |
| `editOffer` | Edit this offer | 修改此優惠 | 編輯這項優惠 |
| `backToStudio` | Back to Studio | 返回 Studio | 返回 Studio |

價錢空白沿用 Offers 現有 `meta.noPrice`。價錢、有效期、詳情、條款等標籤沿用現有 Offers 對應詞彙，避免同一個概念有兩套說法。

## 驗收重點

1. 完整及缺價錢／缺條款的已確認優惠均能清楚顯示正確資料，唔會虛構資料。
2. 「修改此優惠」只在有管理權時出現，連結只打開同一個合資格優惠。
3. 可同時從 URL 進入正確編輯表單，亦會拒絕或忽略不存在、超出範圍或無權的 `editOffer`。
4. 修改後儲存會重設為草稿及清除確認。重新確認後返回 Studio，同一資料卡顯示最新確認版本。
5. 未更改的儲存不意外清除確認。舊已批准版本、複製、下載及發佈記錄不變。
6. 開啟資料卡、前往編輯、儲存或確認均不會呼叫 AI、增加 reservation、改動 ledger 或解除任何 pause。
7. 英文、zh-HK、zh-TW 及手機寬度都沒有截字、重疊或只靠顏色表達的狀態。

## 非目標

本 slice 唔包括 Studio 內直接編輯、結構化菜品／飲品欄位、自動確認、模型自動追問、額外 AI 使用、KinnsoOS、外部資料、MCP、skills 或 personal agent。

## 批准界線

本文件只交付設計審批。安靜窗口維持至 23 December 2026 18:00 HKT/SGT，AI、mail、scans 維持 paused。設計批准本身唔等於程式、測試部署或對外聯絡批准；下一步會先寫實作計劃，再另行開始修改。
