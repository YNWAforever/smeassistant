# Bringing the Pocket Assistant agents into Kinnso OS

## Use the Fimmick tools directly

In Kinnso OS, go to **Tasks → New → Photo tools**. Owners and managers with access to the selected location can open the photo editor in a new tab. Each person uses their own Fimmick sign-in and sees the credit cost on Fimmick before submitting. The link carries no shop IDs, photos or sign-in credentials.

The portal localises these pages by URL path. Kinnso sends English shops to `/en/` and both Chinese shops to `/zh-HK/`, where the editor is named 「AI 圖像編輯器 PRO 多張照片」. The portal has no `/zh-TW/` page, so Taiwan owners also get the Traditional Chinese portal, with Hong Kong wording.

The local owner practice opens a handoff tab at the editor link. The owner downloads the sample JPEG there and returns it through Assets. [Local practice guide](../operations/pilot-observation-log.md#local-practice-session)

### Improve a dish or product photo

Open the [Fimmick photo editor](https://aip.fimmick.com/en/agents/ai-image-editor-PRO-multi-photo) and choose **Let's generate**, which reads 「開始生成」 in the Chinese portal, to open the form. Add a shop-owned photo, enter the instruction, and choose an image size and resolution. The inspected form offered four single-image slots and displayed **1,200 Fimmick credits** on the generation button. Check the quote for the settings you choose.

For a restaurant photo, write the instruction in Chinese — the portal form itself is Chinese for both Chinese shops. This Cantonese example is ready to paste.

> 請校正白平衡，稍為調亮張相，保留食物本身嘅顏色同質感。餸菜、份量、擺盤同背景入面嘅字樣都要同原相一致。

Compare the result with the original, especially ingredients, portion size, packaging text and colour. Download the version you want to keep.

### Poster designer: not offered yet

The [poster designer](https://aip.fimmick.com/en/agents/offline-printing-materials-creator) page loads, but on the pilot account its **Let's generate** button changes the URL to `?action=generate` and never renders an input form — verified twice in a fresh foreground window, in both English and Chinese, with real mouse clicks. Its **More options** menu exposes **Upload CSV file**, a batch path, and no single-item form appeared. The photo editor's form opens normally under the same conditions, so this is specific to the poster tool. Keep it out of the owner screen until someone confirms the single-item form, the CSV columns and the credit quote. When it works, the task is: product photo plus the exact offer wording, price, currency and dates, then check every character, digit and date at print size.

### Bring the image back to Kinnso

Return to the original Kinnso tab and choose **Upload the finished image to your shop**. The link opens the Assets upload dialog with the selected location filled in. Use JPEG, PNG or WebP up to 5 MiB. After upload, Kinnso opens the new photo’s card in the location you chose. Confirm the photo’s usage rights there. On its card, choose **Write an Instagram caption** to open the caption form in the appropriate location. Start the task. Kinnso reuses an open task for the same photo and objective. To start a separate caption using the same photo, enter what the new post is about in the objective field. Choosing a different photo also opens a separate task. When the task needs its first inputs, Kinnso selects the card’s photo and fills in its saved description. In Tasks, a custom objective appears under the task title and stays visible when you reopen it. Enter part of the objective in **Search tasks** to find it again. You can continue with the same photo while its usage rights are confirmed. Review or change both before generating the draft. If the photo becomes unavailable before you start the task, follow the link back to Assets and choose an approved photo. If that happens after the task opens, choose another approved photo or switch to text only. The picker remains available after reloading the task. If you reopen an existing draft, use its photo controls to change the image. Fimmick generation and Kinnso asset upload are separate manual steps. A portal visit or image upload does not count as an approved Kinnso delivery.

A generated caption shows the photo recorded for that saved version and its current usage rights. A manual edit carries over the source draft’s photo reference and needs its own approval. Check the photo and permission before posting it with the caption. Copy and export deliver the approved text. If permission is withdrawn, follow **Go to assets** to the photo’s card. On the latest caption, **Change photo or use text only** lets you choose another approved image or generate a fresh text-only draft. Review and approve the new version before copying it.

### Record an observed photo handoff

Use a copy of this record for a separately authorised live edit with a consenting owner and a shop-approved photo. Record an owner code and elapsed time from the handoff. Record what you or the owner actually saw in the portal. Use a private reference to the Assets card or task history when available. Omit photos, caption text, sign-in details and download links from the notes.

| Step | First time or outcome | Evidence to record |
| --- | --- | --- |
| Editor and form opened | | Portal locale and whether the owner reached the form with their own sign-in |
| Quote shown | | Displayed Fimmick credits for the chosen settings and whether the owner chose to proceed |
| Submission and result | | Whether the submission was confirmed, the result appeared, and an actual charge was visible. Record the charge separately from the quote and use `unknown` if it was not visible. |
| Owner compared the result | | Whether the dish, portion, packaging text and colour matched. Record the owner’s decision to keep the edited image, use the original or stop. |
| File downloaded and selected for upload | | Edited image or original, file type and whether the owner found it in the picker |
| Assets card opened and rights confirmed | | Selected location and whether the card confirmed the upload and usage rights |
| Caption approved and delivered | | Displayed version, Copy or export, and whether the owner completed delivery |
| Session ended | | Last step reached, help given and what remained unresolved |

If the owner sees a charge or progress state but the result is delayed, record the uncertainty and check the first submission in the portal before considering another paid attempt. Record use of the original photo as its own outcome. A completed portal edit and an approved Kinnso delivery can each be recorded when observed. A local practice run uses the sample worksheet, which records the simulated handoff. [Observation guide](../operations/pilot-observation-log.md#local-practice-session)

## Shop-owner shortlist from the signed-in Fimmick catalog

Only the first entry has a launch link in Kinnso today; the poster is blocked on the fault above. Retail product shots and short video are later candidates. The writing tools follow the photo tool on the same page, including Instagram captions, Google review replies and English menu translation for food shops (beta).

| Order | Shop task and Fimmick display name | Inputs to prepare | What to check before offering it to owners |
| --- | --- | --- | --- |
| 1 · Offered now | Improve a shop photo — **AI image editor PRO Multi Photo** | One shop-owned dish or product photo and instructions for light, colour and crop | Compare the original and returned image on a phone. Packaging text, portion, ingredients and product colour must still match. Pair the selected photo with Kinnso’s existing caption draft. |
| 2 · Blocked | Make a poster for a special — **Offline Print Material Designer** | Product photo, exact offer wording, currency, price and dates | Its generate form never rendered on the pilot account, so it is not offered. Once the form is confirmed, render one HK and one TW example and verify every character, digit and date at print size. |
| 3 · Retail follow-up | Show someone holding my product — **Model Holding Products** | Product image, desired framing and a permitted model reference if supplied | Check scale, logo legibility, packaging and likeness rights. A merchant should be able to choose the original image. |
| 4 · Later | Animate a product photo — **Image-to-Video Animator** | An approved still and intended motion | Check product stability across frames, playback on mobile, actual cost, completion time and recovery from a timeout. |

The tool names in the table match the signed-in portal. Access depends on the individual Fimmick account. The pilot verified the photo editor’s displayed form; output quality still needs a generation with a shop-approved photo.

### Limits of the direct-link pilot

- **A Fimmick seat per person.** Anyone opening a tool needs a Fimmick sign-in that can use it. Kinnso does not create accounts or share one merchant’s sign-in with another shop.
- **Credits are spent from that Fimmick account,** outside the Kinnso allowance. The owner sees the quote in Fimmick; Kinnso cannot show or cap it.
- **Nothing is recorded automatically.** Kinnso does not see the generation, its instruction or its result. Returning the image and confirming the caption facts stays a manual step, so time-to-first-delivery still depends on the owner.
- **This is a pilot path, not the 100,000-shop version.** Per-shop seats, external credit spending and a manual return step suit a small guided cohort. Serving many shops needs tool access brokered by Kinnso, cost metering, and the image stored against the shop and its approved version.

### Also not offered, and why

- **Text to image** would invent a dish, portion or packaging that the shop does not serve. Generated food imagery must never stand in for the shop's own food, so no text-only image tool is offered for menu or product photos.
- **Model holding products** and **image to video** need likeness rights, scale checks and a longer output review. They stay in the retail follow-up and later columns rather than the first cohort.

## Agent map from the proposal

The Kam Man Kitchen proposal lists seven tools in its WhatsApp package on p. 1, highlights four restaurant use cases on p. 8 and shows nine creative capabilities on p. 14. Moodboards and storyboards account for the two additional catalog entries. The demonstrations on pp. 15–25 show the intended outputs. Endpoint availability and response formats need to be confirmed from the actual workflows.

| Proposal capability | Job the owner sees | Product fit and sequence |
| --- | --- | --- |
| Image Beautifier, pp. 8, 14–15 | Improve this dish photo | Open the Fimmick photo editor directly. Compare the output with the original, including the food and portion size. |
| Social Media Post Creator, pp. 8, 14, 21 | Write a caption for this photo | Reuse the existing `social_post` agent for the Instagram caption. The owner supplies the image and confirms the facts. |
| Poster Creator, pp. 8, 14, 18–19 | Make a poster for this week’s special | Open the Fimmick poster designer directly. Preview the final lettering, price and dates before using the poster. |
| Menu Translator / Menu Creator, pp. 8, 14, 20 | Update my bilingual menu | Reuse the existing beta `menu_translation` agent for dish names. The example on p. 20 also lays out a menu. Treat translation and layout as two steps and let the owner correct the text before rendering the menu. |
| WhatsApp Sticker Creator, pp. 14, 16 | Make a sticker pack from my logo or mascot | An on-demand brand task. Export the pack for the owner to use in WhatsApp. WhatsApp chat as an entry point is a separate integration. |
| Person + Product Composer, pp. 14, 17 | Make a campaign image featuring my product | An optional Studio task for shops with approved product imagery and appropriate likeness rights. Mark the result as a created campaign image. |
| Moodboard Style Creator, pp. 14, 22 | Choose a look for my campaign | An optional Studio planning step. Save the owner’s selected direction for the poster or video task. |
| Storyboard Creator, pp. 14, 23 | Plan a short video shot by shot | Give the owner a chance to change the sequence before paying for video rendering. |
| Image to Video Creator, pp. 14, 24–25 | Turn my approved photo into a short clip | Later asynchronous workflow. Requires video storage, preview, cost limits and recovery of delayed jobs. |

**Other modules in the proposal.** Pages 29–33 describe topic discovery, a content calendar, editing and FB/IG scheduling. A useful first addition is a weekly queue of drafts that deep-links to the same approval screen. Scheduling or publishing needs an explicit action against an approved version and a connected channel. Booking alerts and confirmations, menu and wine pairing, invoice capture, multi-channel review management and VIP preferences are separate operational workflows (pp. 7, 10, 27, 34, 36). Booking and CRM need guest data access appropriate to each shop. Guest data has no role in the photo workflow. For reputation work, the owner-facing products are genuine feedback requests and merchant-authored replies.

## Deferred integration notes

The direct portal pilot above is the current path. These earlier technical notes describe a possible future server integration. The [catalog-check workflow](fimmick-shop-tool-check.n8n.json) is an optional reference if that work resumes.

Your existing Image Beautifier workflow can keep its webhook format. The following example describes the information Kinnso needs to map at its server boundary. The identifiers and field names are illustrative. The actual HTTP request can carry image bytes or a short-lived, scoped media reference, according to the workflow you already have.

```json
{
  "run_id": "run-example-01",
  "workflow": "image_beautifier",
  "input": {
    "source_asset_ref": "asset-example-01",
    "instruction": "Correct lighting and colour. Preserve the dish and portion."
  }
}
```

| At the boundary | Expected behaviour |
| --- | --- |
| Request | Kinnso verifies the owner’s workspace, shop and source asset, then creates a tracked run. The server selects the configured n8n workflow and supplies its credential. Translate the internal asset reference into the media transport that endpoint accepts. |
| Result | For an immediate response, take the returned image bytes or a result reference on the configured media service. For a queued job, store its execution reference, then collect the result through the workflow’s supported authenticated callback or status endpoint. Correlate the result to its original run. |
| Persistence | Verify the actual media type and size. Store the derivative privately for the same shop, link it to its original, and show it with the caption. Record the selected immutable asset and caption version together so changing either prompts a new approval. |
| Retry and costs | Use a stable request ID. On a timeout, check the original execution before resubmitting paid work. Repeated completion events must resolve to the same derivative. Track model and workflow cost per attempt separately from the owner’s allowance. |
| Delivery | Offer an explicit export or copy after approval. For the proposed photo-and-caption bundle, count the first completed delivery once even if the owner downloads the image and copies the caption separately. This bundle accounting is a product change to implement. |

**Fit with the current implementation.** The [agent registry](../../lib/agents/index.ts) includes social post, menu translation, promotion copy and photo brief. Photo brief produces a shot list. The [agent output contract](../../lib/agents/schema.ts) is text-oriented. The [asset store](../../lib/workspace/assets.ts) already supports private JPEG, PNG and WebP images, with a 5 MiB upload limit and short-lived signed previews. A media result needs its own asset record. The [action-run route](../../app/api/actions/%5BactionId%5D/run/route.ts) has a 60-second limit, so a long-running webhook needs an asynchronous job handoff. An early local test should cover one successful image, a missed or duplicate response, and an owner switching back to the original before approval.

**Measure the outcome.** Record owners who start the task, choose the enhanced image, deliver the finished post and return to deliver a different task at least seven days later. Compare with owners who choose the original photo, keeping selection bias in mind. Track elapsed time, failed renders and provider cost per delivered post. The proposal’s token package was a merchant-specific commercial offer. The pilot should measure actual generation costs before setting a media allowance.

**What is needed to wire the first workflow.** Use the catalog check to resolve the photo editor’s identifier and live input fields. Then verify the media transport, result format and completion behaviour from the tool detail and one authorised sample. The n8n credential belongs in its credential store. A separate owner approval and export step completes the shop task.
