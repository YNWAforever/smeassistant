import type { PriorityFactorKey } from "@/lib/workspace/priority";
import type { TemplateKey } from "@/lib/workspace/templates";
import type { MetricKey } from "@/lib/workspace/metrics";
import type { AttributionBasis } from "@/lib/workspace/applications";
import { ACTION_INPUT_KEYS, type DisplayPhaseKey, type InstagramPublishReasonKey, type PublishReasonKey } from "@/lib/copy-workspace-keys";

// The key lists live in a data-free module so client code can import them
// without pulling every locale's workspace dictionary into the browser.
export { ACTION_INPUT_KEYS, DISPLAY_PHASE_KEYS, INSTAGRAM_PUBLISH_REASON_KEYS, PUBLISH_REASON_KEYS, type DisplayPhaseKey, type InstagramPublishReasonKey, type PublishReasonKey } from "@/lib/copy-workspace-keys";

/**
 * Workspace copy (`copy[locale].workspace`, CLAUDE.md Phase 3 item 5): labels
 * for templates, priority factors, metrics, display phases and states, in all
 * three locales. Kept in its own module so lib/copy.ts stays navigable; it is
 * still reached only through `copy[locale].workspace`.
 */
export type StateLabelKey =
  | "measured" | "unavailable" | "unsupported" | "failed" | "pending"
  | "recommended" | "needs_input" | "ready" | "in_progress" | "completed" | "dismissed" | "cancelled" | "expired"
  | "queued" | "running" | "succeeded" | "timed_out"
  | "draft" | "changes_requested" | "approved" | "rejected" | "superseded"
  | "not_requested" | "export_ready" | "exported" | "scheduled" | "publishing" | "published"
  | "not_eligible" | "awaiting_comparable_scan" | "insufficient_coverage";

/**
 * P4.1 confirmed offers and promotion drafts (design 3.2). Every string the
 * Offers page, the promotion panel and the action detail's offer card show.
 * Interpolated strings use {name} placeholders. A raw error code never reaches
 * an owner: every code the routes answer is mapped to a sentence here.
 */
export type OffersCopy = {
  nav: string;
  page: { eyebrow: string; title: string; description: string };
  list: { empty: string; emptyBody: string };
  viewer: { title: string; body: string };
  actions: { newOffer: string; edit: string; confirm: string; archive: string; createDrafts: string; cancel: string; save: string; saveChanges: string; reload: string };
  status: { draft: string; confirmed: string; archived: string; expired: string };
  scope: { all: string };
  fields: { location: string; title: string; details: string; terms: string; price: string; currency: string; validFrom: string; validUntil: string; claims: string; prohibitedTerms: string; asset: string };
  hints: { price: string; currency: string; claims: string; prohibitedTerms: string; asset: string };
  noAsset: string;
  meta: { price: string; noPrice: string; valid: string; range: string; location: string; revision: string; terms: string; claims: string };
  confirm: { statement: string; action: string };
  archiveStep: { statement: string; action: string };
  errors: { required: string; dates: string; price: string; invalid: string; forbidden: string; network: string; rate: string; revisionChanged: string; archived: string; incomplete: string; currency: string; generic: string };
  toasts: { created: string; updated: string; confirmed: string; archived: string };
  promotion: {
    title: string;
    disclosure: string;
    usage: string;
    channels: { instagram: string; google: string };
    listSeparator: string;
    create: string;
    creating: string;
    states: { waiting: string; generating: string; ready: string; needs_input: string; failed: string };
    retry: string;
    open: string;
    needsInput: string;
    needsInputGeneric: string;
    failed: string;
    createFailed: string;
    noPermission: string;
    checkingUsage: string;
    /** Appended to the disclosure when the usage read failed: never imply the allowance is unlimited. */
    usageUnavailable: string;
  };
  stale: { offer_unavailable: string; offer_changed: string; offer_expired: string; offer_inactive: string };
  card: { heading: string; viewOffers: string };
};

/**
 * P4.2 work packs (spec 3.2): the Home card, the pack page and the "Earlier
 * staff drafts" heading. `states` are the per-item labels; `disclosure` and
 * `usage` state the delivery unit before anything is requested.
 */
export type PacksCopy = {
  title: string;
  startHeading: string;
  disclosure: string;
  usage: string;
  start: string;
  starting: string;
  chooseLocation: string;
  noPermission: string;
  progress: string;
  progressNeedsFacts: string;
  states: { generating: string; draftReady: string; needsFacts: string; approved: string; exported: string; published: string; failed: string; paused: string; done: string; dismissed: string; notStarted: string };
  retry: string;
  /** Runs the items not yet drafted, in order: after a refusal, a reload, or another tab's start. */
  continue: string;
  open: string;
  reviewNext: string;
  viewPack: string;
  /** The finished pack's page, beside Start for the next one. */
  viewLastPack: string;
  allLocations: string;
  closed: string;
  /** The pack page when a read failed: it may exist, so never say it does not. */
  unavailable: string;
  backToHome: string;
  pageEyebrow: string;
  pageDescription: string;
  errors: { startFailed: string; forbidden: string; network: string };
  earlierDrafts: string;
};

/**
 * P4.6: publishing an approved review reply to Google Business Profile (spec
 * §4, §5). `reasons` covers the §5 failure codes, the §2.5 eligibility codes
 * and the route errors the card can receive, plus four client-side keys
 * (`rate_limited`, `network`, `forbidden`, `generic`); a raw code never
 * reaches an owner. Interpolated strings use {n} / {time} placeholders.
 */


export type PublishCopy = {
  deliveryIntro: string;
  publishButton: string;
  dialogTitle: string;
  dialogDescription: string;
  pickReview: string;
  loadingTargets: string;
  noTargets: string;
  /** "{n}" is the version number. */
  versionLabel: string;
  confirm: string;
  publishConfirm: string;
  publishingNow: string;
  cancel: string;
  checkOnGoogle: string;
  deleteReply: string;
  deleteTitle: string;
  deleteConfirm: string;
  /** "{time}" is the verified time in the workspace timezone. */
  verifiedAt: string;
  /** "{n}" is 1-5. */
  stars: string;
  noRating: string;
  connectGoogle: string;
  noPermission: string;
  uncertainTitle: string;
  state: { published: string; publishing: string; failed: string; cancelled: string };
  reasons: Record<PublishReasonKey, string>;
};

/**
 * P20.2c: publishing one approved version to a connected Instagram
 * professional account as a single feed image. The owner supplies a public
 * HTTPS image URL; the caption is the immutable approved body and is not
 * editable here. Interpolated strings use {n} / {time} placeholders; a raw code
 * never reaches an owner.
 */
export type InstagramPublishCopy = {
  deliveryIntro: string;
  publishButton: string;
  dialogTitle: string;
  dialogDescription: string;
  imageUrlLabel: string;
  imageUrlHint: string;
  captionLabel: string;
  /** "{n}" is the used character count. */
  captionCount: string;
  confirm: string;
  publishConfirm: string;
  publishingNow: string;
  cancel: string;
  connectInstagram: string;
  noPermission: string;
  publishedTitle: string;
  /** "{time}" is the verified time in the workspace timezone. */
  verifiedAt: string;
  uncertainTitle: string;
  uncertainBody: string;
  checkStatus: string;
  checking: string;
  failedTitle: string;
  tryAgain: string;
  reasons: Record<InstagramPublishReasonKey, string>;
};

export type WorkspaceCopy = {
  /**
   * P4.2 work packs. `title` is also stored as the evidence detail of an action a
   * pack creates. Interpolated strings use {name} placeholders; a raw error code
   * never reaches an owner.
   */
  packs: PacksCopy;
  templates: Record<TemplateKey, { title: string; summary: string; workflow: string }>;
  factors: Record<PriorityFactorKey, string>;
  metrics: Record<MetricKey, string>;
  phases: Record<DisplayPhaseKey, string>;
  /**
   * P3.2 task 9: the signal that justified an `Attributed` measurement, shown
   * as a suffix beside the fact type so a self-report is never displayed as
   * though the product confirmed it (design doc §4 "Read surface").
   * `unknown` covers a `null` attribution_basis -- pre-migration-0006 rows --
   * and must render as "not recorded", never as a guessed basis.
   */
  basis: Record<AttributionBasis | "unknown", string>;
  states: Record<StateLabelKey, string>;
  priority: { urgent: string; high: string; medium: string; low: string };
  freshness: { today: string; days: string };
  scanInputs: {
    heading: string;
    fromScan: string;
    noOwnerReply: string;
    /** P2.2 "selected-review replies": the owner chooses which reviews the draft answers. */
    include: string;
    selectedNote: string;
    keepOne: string;
    limitation: string;
    population: string;
    addOwn: string;
    addOwnNote: string;
    addOwnSubmit: string;
  };
  inputs: Record<string, string>;
  verification: {
    heading: string;
    outcomes: Record<"verified" | "not_yet" | "source_unavailable" | "not_verifiable" | "pending", string>;
    unsupportedReview: string;
    unsupported: string;
    unknown: string;
    businessResults: string;
    source: string;
    checkedAt: string;
    noCheck: string;
    noSource: string;
    googleNext: string;
    scanNext: string;
    retryNext: string;
    verifiedNext: string;
    followUp: string;
    featureAvailable: string;
    featureHelp: string;
  };
  offers: OffersCopy;
  /**
   * P2.1 item 6 / P2.2 item 12. Templates whose `delivery` is "checklist" have
   * no agent: the owner does the work in Google Business Profile or Instagram.
   * Keyed partially on purpose -- a test asserts every checklist template has
   * steps in every locale, so a new one fails the suite instead of rendering an
   * empty card.
   */
  checklist: {
    heading: string;
    note: string;
    saveInputs: string;
  };
  checklistSteps: Partial<Record<TemplateKey, { where: string; steps: string[] }>>;
  /** P4.6: the Google publish card on the action detail page. */
  publish: PublishCopy;
  /** P20.2c: the Instagram feed-image publish card (social-post and offer-instagram-post). */
  instagramPublish: InstagramPublishCopy;
  /**
   * P2.2/item 13: the FAQ export must carry instructions for the owner's
   * website editor, and the website-basics export must read as an approved
   * checklist for implementation, NOT a claim the website was updated.
   * Keyed by template because the two website templates need different
   * "where does this go" instructions; the disclaimer is shared.
   */
  websiteExport: {
    heading: string;
    criteriaHeading: string;
    disclaimer: string;
    instructions: Partial<Record<TemplateKey, string>>;
  };
};



function inputs(labels: string[]): Record<string, string> {
  return Object.fromEntries(ACTION_INPUT_KEYS.map((key, index) => [key, labels[index]]));
}

export const workspaceEn: WorkspaceCopy = {
  verification: {
    heading: "External change check",
    outcomes: {
      verified: "Matching external change observed",
      not_yet: "No matching change observed yet",
      source_unavailable: "Unable to verify with current evidence",
      not_verifiable: "No comparable source evidence",
      pending: "Awaiting independent verification",
    },
    unsupportedReview: "Current sources cannot verify this specific Google review reply.",
    unsupported: "Current sources cannot independently verify this action.",
    unknown: "Missing or failed source data does not mean the work was not applied.",
    businessResults: "This checks an external change. It does not prove business results.",
    source: "Source",
    checkedAt: "Checked at",
    noCheck: "No independent check has been recorded.",
    noSource: "No matching verification source is available.",
    googleNext: "Check the reply in Google",
    scanNext: "Wait for the next scan",
    retryNext: "Check the source and try again later",
    verifiedNext: "Review business results separately",
    followUp: "Follow-up to completed work",
    featureAvailable: "Feature available",
    featureHelp: "Feature availability does not indicate publication or independent verification.",
  },
  packs: {
    title: "Visibility starter pack",
    startHeading: "Start your visibility starter pack",
    disclosure: "Creates up to 3 drafts. Nothing counts until you confirm a draft and copy or export it; each one counts as 1 use.",
    usage: " This month: {used} of {allowance} used.",
    start: "Start the pack",
    starting: "Starting the pack",
    chooseLocation: "Choose a location to start a starter pack",
    noPermission: "Only owners, and managers with access to this location, can start a pack.",
    progress: "{drafted} of {total} drafted",
    progressNeedsFacts: "{n} needs your facts",
    states: { generating: "Generating", draftReady: "Draft ready", needsFacts: "Needs your facts", approved: "Approved", exported: "Exported", published: "Published on Google", failed: "Failed — retry", paused: "Paused — continue later", done: "Done", dismissed: "Dismissed", notStarted: "Not started" },
    retry: "Retry",
    continue: "Continue",
    open: "Open",
    reviewNext: "Review next",
    viewPack: "View pack",
    viewLastPack: "View last pack",
    allLocations: "All locations",
    closed: "This pack is finished. It is shown here as history.",
    unavailable: "This pack could not be loaded right now. Nothing has changed; try again shortly.",
    backToHome: "Back to Home",
    pageEyebrow: "Work pack",
    pageDescription: "Drafts are reviewed, approved and exported one at a time on each action's own page. Nothing is published or sent from here.",
    errors: { startFailed: "The pack could not be started. Try again shortly.", forbidden: "Your role or location scope cannot start a pack here.", network: "Could not reach the server. Try again when you are back online." },
    earlierDrafts: "Earlier staff drafts",
  },
  offers: {
    nav: "Offers",
    page: {
      eyebrow: "Confirmed facts for promotions",
      title: "Offers",
      description: "Record an offer once, confirm it, then create promotion drafts from exactly those details. Nothing is published or sent.",
    },
    list: { empty: "No offers yet", emptyBody: "Add an offer with its price, dates and terms. Drafts only ever use what you confirm here." },
    viewer: { title: "Viewer access", body: "You can read offers here. Creating, confirming and archiving need an owner or a manager." },
    actions: {
      newOffer: "New offer",
      edit: "Edit",
      confirm: "Confirm",
      archive: "Archive",
      createDrafts: "Create promotion drafts",
      cancel: "Cancel",
      save: "Save offer",
      saveChanges: "Save changes",
      reload: "Reload",
    },
    status: { draft: "Draft", confirmed: "Confirmed", archived: "Archived", expired: "Expired" },
    scope: { all: "All locations" },
    fields: {
      location: "Location",
      title: "Offer name",
      details: "What the offer includes",
      terms: "Terms and limits",
      price: "Price",
      currency: "Currency",
      validFrom: "Starts",
      validUntil: "Ends",
      claims: "Statements you confirm are true",
      prohibitedTerms: "Words never to use",
      asset: "Photo",
    },
    hints: {
      price: "Optional. Leave empty when there is no fixed price.",
      currency: "Fixed to your market.",
      claims: "One per line. Drafts may only state these.",
      prohibitedTerms: "One per line. Drafts will avoid these words.",
      asset: "Optional. Only photos with confirmed rights are listed.",
    },
    noAsset: "No photo",
    meta: {
      price: "Price",
      noPrice: "No fixed price",
      valid: "Valid",
      range: "{from} to {until}",
      location: "Location",
      revision: "Revision",
      terms: "Terms",
      claims: "Confirmed statements",
    },
    confirm: { statement: "These details are correct and may be used in drafts.", action: "Confirm these details" },
    archiveStep: { statement: "Archive this offer? Its open promotion drafts are cancelled and it can no longer be used.", action: "Archive offer" },
    errors: {
      required: "A name and the offer details are required.",
      dates: "Enter both dates; the end date cannot be before the start date.",
      price: "Enter a price of 0 or more with at most 2 decimals, or leave it empty.",
      invalid: "Some details are not valid. Check the offer and try again.",
      forbidden: "You don't have permission for this. Ask the owner.",
      network: "The server could not be reached; what you typed is kept.",
      rate: "Too many requests; try again shortly.",
      revisionChanged: "This offer was changed elsewhere. Reload to see the latest version; what you typed is kept below.",
      archived: "This offer is archived and can no longer be changed.",
      incomplete: "This offer is missing details needed to confirm it. Fill them in and save first.",
      currency: "The price currency does not match your market. Save the offer again to fix it.",
      generic: "The request failed. Try again, or contact Fimmick if it keeps happening.",
    },
    toasts: {
      created: "Offer saved as a draft. Confirm it before it can be used.",
      updated: "Offer updated and returned to draft. Confirm it again to use it.",
      confirmed: "Offer confirmed.",
      archived: "Offer archived.",
    },
    promotion: {
      title: "Promotion drafts",
      disclosure: "Creates {n} drafts ({channels}). Nothing counts until you confirm a draft and copy or export it; each one counts as 1 use.",
      usage: " This month: {used} of {allowance} used.",
      channels: { instagram: "Instagram", google: "Google" },
      listSeparator: ", ",
      create: "Create drafts",
      creating: "Creating drafts",
      states: { waiting: "Waiting", generating: "Generating", ready: "Draft ready", needs_input: "Needs details", failed: "Failed" },
      retry: "Retry",
      open: "Open draft",
      needsInput: "More details are needed before this draft can be written: {facts}.",
      needsInputGeneric: "More details are needed before this draft can be written. Open the draft to add them.",
      failed: "This draft could not be written this time and nothing was counted. Try again, or open the draft.",
      createFailed: "The drafts could not be created. Try again shortly.",
      noPermission: "Your role or location scope cannot create drafts for this offer.",
      checkingUsage: "Checking this month's usage",
      usageUnavailable: " This month's usage could not be checked right now; each draft you export still counts.",
    },
    stale: {
      offer_unavailable: "The current offer is unavailable. Check your access or reload before approving or exporting this draft.",
      offer_changed: "The offer changed after this draft was written. Generate a new draft from the current offer.",
      offer_expired: "This offer has ended. Extend its dates and confirm it again to use it.",
      offer_inactive: "This offer is not confirmed or has been archived.",
    },
    card: { heading: "Offer behind this draft", viewOffers: "Open offers" },
  },
  templates: {
    "review-response": { title: "Reply to unanswered Google reviews", summary: "Drafts follow your brand voice and each review's content, ready for one review pass.", workflow: "Review reply workflow" },
    "review-request": { title: "Ask recent customers for a Google review", summary: "A short, polite request for WhatsApp, LINE or a QR card, matched to your brand voice.", workflow: "Review request workflow" },
    "gbp-profile-fix": { title: "Complete the Google Business Profile basics", summary: "Your opening hours or categories on Google are not filled in.", workflow: "Profile checklist" },
    "gbp-photo-pack": { title: "Refresh your Google photos", summary: "A photo brief listing the shots that would bring the profile up to date.", workflow: "Photo brief" },
    "gbp-post": { title: "Publish a Google Business post", summary: "The profile has no recent posts; a short update keeps it active in local results.", workflow: "Google post workflow" },
    "social-post": { title: "Fill the Instagram content gap", summary: "A social post draft about what is happening in the shop right now.", workflow: "Social post workflow" },
    "ig-bio": { title: "Sharpen the Instagram bio", summary: "Say what you do, where you are, and how to book, in the first two lines.", workflow: "Bio rewrite" },
    "ig-highlights": { title: "Add Instagram story highlights", summary: "Menu, location and booking highlights answer the questions visitors ask first.", workflow: "Highlights checklist" },
    "visibility-content": { title: "Add clear FAQ answers for search and AI", summary: "Answer the three questions search and AI surfaces could not find on your site.", workflow: "FAQ and JSON-LD workflow" },
    "website-basics": { title: "Fix the website basics", summary: "Make your website's title and description say clearly what you do.", workflow: "Website basics workflow" },
    "local-seo-brief": { title: "Local search brief", summary: "Where competitors appear above you and what evidence explains the gap.", workflow: "Local SEO brief" },
    "menu-translation": { title: "Review the English menu translation", summary: "Confirm the dish facts first, then finish the remaining English labels.", workflow: "Menu translation workflow" },
    "offer-instagram-post": { title: "Promote your offer on Instagram", summary: "A caption that states the offer's price, dates and terms exactly as you confirmed them.", workflow: "Offer Instagram post workflow" },
    "offer-google-post": { title: "Promote your offer on Google", summary: "A short post that states the offer's price, dates and terms exactly as you confirmed them.", workflow: "Offer Google post workflow" },
    "google-reconnect": { title: "Restore Google Business access", summary: "Reconnect Google so Kinnso can read your reviews and listing again.", workflow: "Connection recovery" },
  },
  factors: { impact: "Score impact", severity: "Severity", urgency: "Urgency", readiness: "Readiness", effort: "Effort", risk: "Brand risk", evidence: "Evidence confidence" },
  metrics: {
    "gbp.rating": "Google rating", "gbp.reviews_count": "Google reviews", "gbp.reviews_sampled": "Reviews sampled", "gbp.unanswered_sampled": "Unanswered in sample",
    "gbp.response_rate_pct": "Owner response rate", "gbp.days_since_last_review": "Days since last review", "gbp.photos_count": "Google photos", "gbp.hours_complete": "Opening hours complete",
    "ig.followers": "Instagram followers", "ig.posts_sampled": "Posts sampled", "ig.days_since_last_post": "Days since last post", "ig.reels_count": "Reels", "ig.highlights_count": "Story highlights", "ig.avg_engagement": "Average engagement",
    "aeo.runs_total": "Search runs inspected", "aeo.runs_usable": "Usable query runs", "aeo.ai_citation_count": "AI mentions (legacy)", "aeo.best_organic_rank": "Organic rank (legacy)", "aeo.best_maps_rank": "Maps rank (legacy)", "aeo.competitors_above": "Competitor mentions (legacy)",
    "aeo.v2.ai_mentions": "AI answers mentioning you", "aeo.v2.ai_answers": "AI answers checked",
    "aeo.v2.ai_cited_answers": "AI answers citing you", "aeo.v2.citation_answers": "Answers with verified citation evidence",
    "aeo.v2.organic_rank": "Best organic rank", "aeo.v2.organic_observations": "Organic results checked",
    "aeo.v2.maps_rank": "Best Maps rank", "aeo.v2.maps_observations": "Maps results checked",
    "aeo.ai_overview_presence_rate": "AI Overview presence", "aeo.ai_mode_presence_rate": "AI Mode presence", "aeo.organic_presence_rate": "Organic presence",
    "website.checks_passed": "Website checks passed", "website.checks_evaluated": "Website checks evaluated", "website.has_faq_schema": "FAQ schema present",
  },
  phases: {
    requires_connection: "Requires connection", needs_input: "Needs details", generating: "Generating", draft_ready: "Draft ready", changes_requested: "Changes requested",
    approved_export_ready: "Approved · ready to copy", verified: "Verified on site", exported: "Exported", applied: "Applied (reported)", awaiting_comparable_scan: "Awaiting comparable scan", measured: "Measured", recommended: "Recommended",
    draft_failed: "Draft didn't finish · try again", answers_saved: "Answers saved · ready to draft",
    publishing_to_google: "Publishing to Google · unconfirmed", published_on_google: "Published on Google",
  },
  basis: {
    exported: "legacy: exported or published",
    legacy_owner_asserted: "legacy: you reported applying this",
    legacy_verified: "legacy: verified on site",
    owner_asserted: "you reported applying this",
    verified: "application verified",
    unknown: "basis not recorded",
  } satisfies Record<AttributionBasis | "unknown", string>,
  states: {
    measured: "Measured", unavailable: "Unavailable", unsupported: "Unsupported", failed: "Failed", pending: "Pending",
    recommended: "Recommended", needs_input: "Needs input", ready: "Ready", in_progress: "In progress", completed: "Completed", dismissed: "Dismissed", cancelled: "Cancelled", expired: "Expired",
    queued: "Queued", running: "Running", succeeded: "Succeeded", timed_out: "Timed out",
    draft: "Draft", changes_requested: "Changes requested", approved: "Approved", rejected: "Rejected", superseded: "Superseded",
    not_requested: "Not requested", export_ready: "Export ready", exported: "Exported", scheduled: "Scheduled", publishing: "Publishing", published: "Published",
    not_eligible: "Not eligible", awaiting_comparable_scan: "Awaiting comparable scan", insufficient_coverage: "Insufficient coverage",
  },
  priority: { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" },
  freshness: { today: "Updated today", days: "Updated {n} days ago" },
  scanInputs: {
    heading: "Reviews the draft will use",
    fromScan: "Supplied by the scan",
    noOwnerReply: "No owner reply",
    include: "Reply to this review",
    selectedNote: "{n} of {total} reviews will be used in the next draft.",
    keepOne: "Keep at least one review selected.",
    // Says only what the pipeline guarantees: sanitizeReportProof keeps a
    // bounded sample in provider order, so no recency claim is made here.
    limitation: "The scan kept {inspected} reviews; {unanswered} have no owner reply.",
    population: " Google reported {total} reviews in total.",
    addOwn: "Add a review the scan did not capture (optional)",
    addOwnNote: "Text you type here is recorded as owner-supplied, never as collected evidence.",
    addOwnSubmit: "Save and generate",
  },
  inputs: inputs([
    "Brand voice", "Reviews without response", "Language", "Channel (WhatsApp / LINE / QR)", "Opening hours", "Categories", "Approved asset or text only", "Alt text",
    "Approved claim", "CTA link", "Owner fact 1", "Owner fact 2", "Owner fact 3", "Menu items (name, ingredients, allergens, price)", "Google account owner", "Confirmed offer",
  ]),
  checklist: {
    heading: "Steps to complete",
    note: "Do these steps in that app, not here. Marking them done only notes that you did them; the next scan checks the result.",
    saveInputs: "Save what you set",
  },
  checklistSteps: {
    "gbp-profile-fix": {
      where: "Do this in Google Business Profile",
      steps: [
        "Open your Google Business Profile and choose Edit profile → Hours.",
        "Set hours for every day you trade, and mark the days you are closed.",
        "Under Edit profile → Business category, confirm the primary category and add any secondary ones that apply.",
        "Save in Google, then record the hours and categories below so this task keeps what you set.",
      ],
    },
    "ig-highlights": {
      where: "Do this in the Instagram app",
      steps: [
        "Open your Instagram profile and tap New under the bio to start a highlight.",
        "Make one highlight for each thing customers ask about most.",
        "Give each highlight a cover image and a short name.",
        "Check that the highlights appear under your bio on the public profile.",
      ],
    },
  },
  publish: {
    deliveryIntro: "Publish the approved reply to the selected Google review as the owner's reply. Only a verified publish counts as one approved delivery, and a version already exported is not counted again.",
    publishButton: "Publish to Google",
    dialogTitle: "Publish this approved reply to Google?",
    dialogDescription: "Choose the review this reply answers. It will be posted publicly on your Google Business Profile.",
    pickReview: "Review to reply to",
    loadingTargets: "Loading reviews without a reply…",
    noTargets: "Google shows no reviews without a reply for this listing.",
    versionLabel: "Version {n} · approved",
    confirm: "I confirm this exact approved version will be posted publicly as the owner's reply to the selected review.",
    publishConfirm: "Publish",
    publishingNow: "Publishing…",
    cancel: "Cancel",
    checkOnGoogle: "Check on Google",
    deleteReply: "Delete reply",
    deleteTitle: "Delete this reply from Google?",
    deleteConfirm: "The owner's reply is removed from the review on Google. The approved delivery already counted is not refunded.",
    verifiedAt: "Verified on Google {time}",
    stars: "{n} of 5 stars",
    noRating: "No rating",
    connectGoogle: "Connect Google",
    noPermission: "Only the owner, or a manager for this location, can publish to Google.",
    uncertainTitle: "Couldn't confirm",
    state: {
      published: "Published on Google",
      publishing: "We couldn't confirm Google received it. Nothing will be sent again automatically.",
      failed: "Not published to Google",
      cancelled: "Deleted from Google",
    },
    reasons: {
      already_replied: "This review already has a reply on Google, so nothing was sent.",
      already_present: "This reply is already on Google. Nothing new was sent or counted.",
      connection_expired: "The Google connection has expired. Reconnect Google, then publish again.",
      provider_forbidden: "Google refused the request for this listing. Check that the connected account manages it, then try again.",
      review_not_found: "Google could not find this review. Pick another review.",
      provider_rate_limited: "Google is limiting requests right now. Try again later.",
      provider_unavailable: "Google could not be reached and nothing was sent. Try again.",
      not_applied: "Google shows no reply on this review, so nothing was posted. You can publish again.",
      flag_off: "Publishing to Google is not turned on.",
      not_review_response: "Only review replies can be published to Google.",
      not_approved: "Approve this exact version before publishing it.",
      no_location_listing: "This location has no Google Business Profile listing linked.",
      connection_missing: "Connect the Google account that manages this listing to publish replies.",
      too_long: "The reply is longer than Google allows (4,096 bytes). Shorten it and approve a new version.",
      empty_body: "The approved version is empty.",
      unbound_target: "Choose and bind one review before publishing.",
      bundle_export_only: "A reply set can be copied, not published.",
      review_binding_changed: "The selected review or branch changed. Review it again before sending.",
      version_changed: "A newer version was saved. Review the latest version before publishing.",
      target_not_in_location: "That review is not on this location's Google listing.",
      location_not_managed: "The connected Google account does not manage this location's listing.",
      already_publishing: "This version is already published or being published.",
      target_busy: "A reply to this review is already published or in progress.",
      allowance_exceeded: "This month's approved-delivery allowance is used up.",
      idempotency_key_conflict: "This request could not be matched. Close the dialog and try again.",
      reply_changed_on_google: "The reply on Google has changed since it was posted, so nothing was deleted.",
      delivery_not_published: "This reply is no longer published on Google.",
      not_enabled: "Publishing to Google is not available right now.",
      unavailable: "The service is unavailable right now. Try again shortly.",
      too_soon: "Google may still be processing it. Check again in a few seconds.",
      rate_limited: "Too many requests. Try again later.",
      network: "The server could not be reached. Try again; the same request is never posted twice.",
      forbidden: "You don't have permission for this. Ask the owner.",
      generic: "The request failed. Try again, or contact Fimmick if it keeps happening.",
    },
  },
  instagramPublish: {
    deliveryIntro: "Publish the approved version to Instagram as a single feed image. The image must be a public HTTPS URL; one approved delivery is counted only after Instagram confirms the post.",
    publishButton: "Publish to Instagram",
    dialogTitle: "Publish this approved version to Instagram?",
    dialogDescription: "The caption is the approved version's text and cannot be edited here. Instagram fetches the image from the public HTTPS URL you provide.",
    imageUrlLabel: "Public image URL (HTTPS)",
    imageUrlHint: "Anyone with the link can open the image, and it must stay reachable while Instagram processes the post.",
    captionLabel: "Caption (this approved version)",
    captionCount: "{n} of 2,200 characters",
    confirm: "I confirm this exact approved version will be posted publicly on Instagram.",
    publishConfirm: "Publish to Instagram",
    publishingNow: "Publishing…",
    cancel: "Cancel",
    connectInstagram: "Connect Instagram",
    noPermission: "Only the owner, or a manager for this location, can publish to Instagram.",
    publishedTitle: "Published on Instagram",
    verifiedAt: "Verified on Instagram {time}",
    uncertainTitle: "Couldn't confirm",
    uncertainBody: "We couldn't confirm Instagram received it. Nothing will be sent again automatically.",
    checkStatus: "Check status",
    checking: "Checking…",
    failedTitle: "Not published to Instagram",
    tryAgain: "Try again",
    reasons: {
      flag_off: "Publishing to Instagram is not turned on.",
      not_publishable_template: "Only social post versions can be published to Instagram.",
      not_approved: "Approve this exact version before publishing it.",
      invalid_image_url: "Enter a public HTTPS image URL. Private addresses, sign-in links and localhost are not accepted.",
      empty_caption: "The approved version has no caption text.",
      caption_too_long: "The caption is longer than Instagram allows (2,200 characters). Shorten it and approve a new version.",
      connection_missing: "Connect the Instagram professional account that can publish for this workspace.",
      connection_expired: "The Instagram connection has expired. Reconnect Instagram, then publish again.",
      version_changed: "A newer version was saved. Review the latest version before publishing.",
      already_publishing: "This version is already published or being published.",
      target_busy: "This version's target is already published or in progress.",
      allowance_exceeded: "This month's approved-delivery allowance is used up.",
      rate_limited: "Too many requests. Try again later.",
      provider_forbidden: "Instagram refused the request for this account. Check that the connected account manages it, then try again.",
      provider_rate_limited: "Instagram is limiting requests right now. Try again later.",
      provider_unavailable: "Instagram could not be reached and nothing was sent. Try again.",
      provider_invalid_request: "Instagram rejected the request. Check the image URL and try again.",
      media_url_unreachable: "Instagram could not fetch the image. Make sure the URL is public and reachable, then try again.",
      idempotency_key_conflict: "This request could not be matched. Close the dialog and try again.",
      not_enabled: "Publishing to Instagram is not available right now.",
      not_applied: "Instagram shows no post for this delivery, so nothing was posted. You can publish again.",
      too_soon: "Instagram may still be processing it. Check again in a few seconds.",
      unavailable: "The service is unavailable right now. Try again shortly.",
      network: "The server could not be reached. Try again; the same request is never posted twice.",
      forbidden: "You don't have permission for this. Ask the owner.",
      generic: "The request failed. Try again, or contact Fimmick if it keeps happening.",
    },
  },
  websiteExport: {
    heading: "How to apply this",
    criteriaHeading: "Checklist",
    disclaimer: "This is a draft for your website editor, not a claim that your website has changed. Approving and exporting it does not publish anything -- nothing on your website is different until you (or whoever manages it) applies it. The next scan will show whether it was applied.",
    instructions: {
      "visibility-content": 'Paste the <script type="application/ld+json"> block into your website\'s <head>, and add the Q&A text to a visible FAQ section on the page it concerns.',
      "website-basics": "Apply the title, meta description and H1 to the relevant page through your website editor or CMS.",
    },
  },
};

export const workspaceZhHK: WorkspaceCopy = {
  verification: {
    heading: "外部變更核對",
    outcomes: {
      verified: "已觀察到相符的外部變更",
      not_yet: "暫未觀察到相符變更",
      source_unavailable: "目前證據不足，暫時無法判定",
      not_verifiable: "沒有可比較的來源證據",
      pending: "待獨立核實",
    },
    unsupportedReview: "目前來源無法核實這則 Google 評論的指定回覆。",
    unsupported: "目前來源無法獨立核實此待辦。",
    unknown: "來源缺失或讀取失敗，不代表工作尚未套用。",
    businessResults: "此核對只確認外部變更，並不證明營業成效。",
    source: "來源",
    checkedAt: "檢查時間",
    noCheck: "尚未有獨立核對紀錄。",
    noSource: "暫無可核實此變更的來源。",
    googleNext: "到 Google 核對回覆",
    scanNext: "等待下次掃描",
    retryNext: "檢查來源，稍後再試",
    verifiedNext: "另行檢視營業成效",
    followUp: "已完成工作的後續事項",
    featureAvailable: "功能可用",
    featureHelp: "功能可用不代表內容已發佈或經獨立核實。",
  },
  packs: {
    title: "能見度入門套裝",
    startHeading: "開始你的能見度入門套裝",
    disclosure: "最多會建立 3 份草稿。草稿要確認後再複製或匯出才計算；每份計 1 次。",
    usage: "本月已使用 {used} / {allowance} 次。",
    start: "開始套裝",
    starting: "正在開始套裝",
    chooseLocation: "請先選擇地點，才可開始入門套裝",
    noPermission: "只有店主，以及可管理此地點的經理，才可開始套裝。",
    progress: "已有 {drafted} / {total} 份草稿",
    progressNeedsFacts: "{n} 份需要你補充資料",
    states: { generating: "生成中", draftReady: "草稿已寫好", needsFacts: "需要你補充資料", approved: "已確認", exported: "已匯出", published: "已發佈到 Google", failed: "失敗，請重試", paused: "已暫停，稍後可繼續", done: "已完成", dismissed: "已略過", notStarted: "未開始" },
    retry: "重試",
    continue: "繼續",
    open: "開啟",
    reviewNext: "審閱下一份",
    viewPack: "查看套裝",
    viewLastPack: "查看上一個套裝",
    allLocations: "所有地點",
    closed: "這個套裝已完成，在此只作紀錄顯示。",
    unavailable: "暫時未能載入這個套裝，內容沒有任何改變，請稍後再試。",
    backToHome: "返回主頁",
    pageEyebrow: "工作套裝",
    pageDescription: "草稿會逐份在各待辦自己的頁面審閱、確認及匯出。這裏不會發布或傳送任何內容。",
    errors: { startFailed: "未能開始套裝，請稍後再試。", forbidden: "你的角色或地點範圍不可在此開始套裝。", network: "無法連接伺服器，請在網絡恢復後再試。" },
    earlierDrafts: "較早前 Fimmick 準備嘅稿",
  },
  offers: {
    nav: "優惠",
    page: { eyebrow: "已確認的推廣資料", title: "優惠", description: "只需記錄優惠一次並確認，之後便可按這些資料建立推廣草稿。系統不會自動發佈或發送任何內容。" },
    list: { empty: "尚未有優惠", emptyBody: "加入優惠的價錢、日期及條款。草稿只會使用你在這裡確認的資料。" },
    viewer: { title: "檢視者權限", body: "你可以查看優惠；建立、確認及封存需要店主或經理。" },
    actions: {
      newOffer: "新增優惠",
      edit: "編輯",
      confirm: "確認",
      archive: "封存",
      createDrafts: "建立推廣草稿",
      cancel: "取消",
      save: "儲存優惠",
      saveChanges: "儲存修改",
      reload: "重新載入",
    },
    status: { draft: "草稿", confirmed: "已確認", archived: "已封存", expired: "已過期" },
    scope: { all: "所有地點" },
    fields: {
      location: "地點",
      title: "優惠名稱",
      details: "優惠內容",
      terms: "條款及限制",
      price: "價錢",
      currency: "貨幣",
      validFrom: "開始日期",
      validUntil: "結束日期",
      claims: "你確認屬實的說法",
      prohibitedTerms: "不可使用的字詞",
      asset: "相片",
    },
    hints: { price: "可不填。沒有固定價錢時請留空。", currency: "按你的市場固定。", claims: "每行一項。草稿只可使用這些說法。", prohibitedTerms: "每行一項。草稿會避免使用這些字詞。", asset: "可不選。只列出已確認使用權的相片。" },
    noAsset: "不使用相片",
    meta: { price: "價錢", noPrice: "沒有固定價錢", valid: "有效期", range: "{from} 至 {until}", location: "地點", revision: "修訂版本", terms: "條款", claims: "已確認的說法" },
    confirm: { statement: "這些資料正確，並可用於草稿。", action: "確認這些資料" },
    archiveStep: { statement: "要封存此優惠嗎？其進行中的推廣草稿會被取消，優惠亦不能再使用。", action: "封存優惠" },
    errors: {
      required: "必須填寫優惠名稱及內容。",
      dates: "請填寫兩個日期，結束日期不可早於開始日期。",
      price: "價錢須為 0 或以上，最多兩位小數；或留空。",
      invalid: "部分資料無效，請檢查優惠後再試。",
      forbidden: "你冇權限做呢樣嘢，請問店主。",
      network: "無法連接伺服器；你輸入的內容已保留。",
      rate: "請求過於頻繁，請稍後再試。",
      revisionChanged: "此優惠已在其他地方被修改。請重新載入查看最新版本；你輸入的內容會保留在下方。",
      archived: "此優惠已封存，不能再修改。",
      incomplete: "此優惠欠缺確認所需的資料。請先補上並儲存。",
      currency: "價錢貨幣與你的市場不符。請重新儲存優惠以更正。",
      generic: "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。",
    },
    toasts: { created: "優惠已儲存為草稿。確認後才可使用。", updated: "優惠已更新並回復為草稿。請重新確認才可使用。", confirmed: "優惠已確認。", archived: "優惠已封存。" },
    promotion: {
      title: "推廣草稿",
      disclosure: "會建立 {n} 份草稿（{channels}）。草稿要確認後再複製或匯出才計算；每份計 1 次。",
      usage: "本月已使用 {used} / {allowance} 次。",
      channels: { instagram: "Instagram", google: "Google" },
      listSeparator: "、",
      create: "建立草稿",
      creating: "正在建立草稿",
      states: { waiting: "等待中", generating: "生成中", ready: "草稿已寫好", needs_input: "需要補充資料", failed: "失敗" },
      retry: "重試",
      open: "開啟草稿",
      needsInput: "撰寫這份草稿前需要補充資料：{facts}。",
      needsInputGeneric: "撰寫這份草稿前需要補充資料。請開啟草稿並提供。",
      failed: "今次未能撰寫這份草稿，亦沒有計算用量。請重試，或開啟草稿。",
      createFailed: "未能建立草稿，請稍後再試。",
      noPermission: "你的角色或地點範圍不可為此優惠建立草稿。",
      checkingUsage: "正在查看本月用量",
      usageUnavailable: "暫時未能查看本月用量；每份匯出的草稿仍會計算。",
    },
    stale: { offer_unavailable: "暫時無法查看目前的優惠。請先檢查權限或重新載入，再確認或匯出草稿。", offer_changed: "優惠在這份草稿撰寫後已更改。請按目前的優惠重新生成草稿。", offer_expired: "此優惠已結束。請延長日期並重新確認後才可使用。", offer_inactive: "此優惠尚未確認或已封存。" },
    card: { heading: "這份草稿所依據的優惠", viewOffers: "前往優惠" },
  },
  templates: {
    "review-response": { title: "回覆未覆嘅 Google 評論", summary: "草稿已經跟你嘅品牌語氣同評論內容寫好，等你一次過睇。", workflow: "評論回覆流程" },
    "review-request": { title: "請最近嘅客人喺 Google 留評論", summary: "一段簡短有禮嘅邀請，啱用 WhatsApp、LINE 或者 QR 卡，跟足你嘅品牌語氣。", workflow: "評論邀請流程" },
    "gbp-profile-fix": { title: "填齊 Google 商家檔案基本資料", summary: "Google 上面嘅營業時間或者類別未填齊。", workflow: "檔案檢查清單" },
    "gbp-photo-pack": { title: "更新 Google 商家檔案嘅相", summary: "一份影相簡報，列出可以令檔案更貼近現況嘅相。", workflow: "影相簡報" },
    "gbp-post": { title: "喺 Google 商家檔案發一則帖文", summary: "檔案最近冇出帖文；一則簡短更新可以保持你喺本地搜尋嘅活躍度。", workflow: "Google 帖文流程" },
    "social-post": { title: "填返 Instagram 內容空檔", summary: "一則講你間舖近況嘅社交帖文草稿。", workflow: "社交帖文流程" },
    "ig-bio": { title: "改好 Instagram 簡介", summary: "頭兩行講清楚你做咩、喺邊、點樣預約。", workflow: "簡介改寫" },
    "ig-highlights": { title: "加 Instagram 精選故事", summary: "餐牌、位置同預約精選，先答訪客最常問嘅問題。", workflow: "精選檢查清單" },
    "visibility-content": { title: "加清楚嘅常見問題，畀搜尋同 AI 引用", summary: "答搜尋同 AI 喺你網站搵唔到嘅三條問題。", workflow: "常見問題同 JSON-LD 流程" },
    "website-basics": { title: "改好網站基本資料", summary: "寫清楚網站標題同簡介，講明你做咩。", workflow: "網站基本資料流程" },
    "local-seo-brief": { title: "本地搜尋簡報", summary: "對手喺邊啲搜尋排喺你前面，同埋證據點樣解釋呢個差距。", workflow: "本地 SEO 簡報" },
    "menu-translation": { title: "睇吓英文餐牌翻譯", summary: "先確認菜式資料，再完成其餘英文標籤。", workflow: "餐牌翻譯流程" },
    "offer-instagram-post": { title: "喺 Instagram 宣傳你嘅優惠", summary: "一則跟你已確認嘅價錢、日期同條款寫嘅文案。", workflow: "優惠 Instagram 帖文流程" },
    "offer-google-post": { title: "喺 Google 宣傳你嘅優惠", summary: "一則跟你已確認嘅價錢、日期同條款寫嘅簡短帖文。", workflow: "優惠 Google 帖文流程" },
    "google-reconnect": { title: "重新連接 Google 商家檔案權限", summary: "重新連接 Google，Kinnso 先讀到你嘅評論同資料。", workflow: "連接恢復" },
  },
  factors: { impact: "評分影響", severity: "嚴重程度", urgency: "急切程度", readiness: "準備程度", effort: "所需時間", risk: "品牌風險", evidence: "證據可信度" },
  metrics: {
    "gbp.rating": "Google 評分", "gbp.reviews_count": "Google 評論數", "gbp.reviews_sampled": "抽樣評論數", "gbp.unanswered_sampled": "抽樣中未回覆",
    "gbp.response_rate_pct": "店主回覆率", "gbp.days_since_last_review": "距離最近評論日數", "gbp.photos_count": "Google 相片數", "gbp.hours_complete": "營業時間完整",
    "ig.followers": "Instagram 追蹤者", "ig.posts_sampled": "抽樣帖文數", "ig.days_since_last_post": "距離最近帖文日數", "ig.reels_count": "Reels 數", "ig.highlights_count": "精選故事數", "ig.avg_engagement": "平均互動",
    "aeo.runs_total": "已檢視搜尋次數", "aeo.runs_usable": "可用查詢次數", "aeo.ai_citation_count": "AI 提及次數（舊版）", "aeo.best_organic_rank": "自然排名（舊版）", "aeo.best_maps_rank": "地圖排名（舊版）", "aeo.competitors_above": "競爭對手提及次數（舊版）",
    "aeo.v2.ai_mentions": "提及商戶的 AI 回答", "aeo.v2.ai_answers": "已檢視的 AI 回答",
    "aeo.v2.ai_cited_answers": "引用商戶的 AI 回答", "aeo.v2.citation_answers": "有可核實引用證據的回答",
    "aeo.v2.organic_rank": "最佳自然排名", "aeo.v2.organic_observations": "已檢視的自然搜尋結果",
    "aeo.v2.maps_rank": "最佳地圖排名", "aeo.v2.maps_observations": "已檢視的地圖搜尋結果",
    "aeo.ai_overview_presence_rate": "AI 概覽出現率", "aeo.ai_mode_presence_rate": "AI 模式出現率", "aeo.organic_presence_rate": "自然搜尋出現率",
    "website.checks_passed": "網站檢查通過", "website.checks_evaluated": "網站檢查項目", "website.has_faq_schema": "已有 FAQ 結構化資料",
  },
  phases: {
    requires_connection: "需先連接", needs_input: "需補資料", generating: "寫稿中", draft_ready: "草稿已寫好", changes_requested: "要求修改",
    approved_export_ready: "已確認 · 可複製", verified: "已在網站核實", exported: "已匯出", applied: "已套用（店主回報）", awaiting_comparable_scan: "等可以同上次比", measured: "掃完有結果", recommended: "建議",
    draft_failed: "草稿未寫成 · 再試一次", answers_saved: "答案已存 · 可以寫草稿",
    publishing_to_google: "發佈到 Google · 尚未確認", published_on_google: "已發佈到 Google",
  },
  basis: {
    exported: "舊記錄：已匯出或發佈",
    legacy_owner_asserted: "舊記錄：你回報已套用",
    legacy_verified: "舊記錄：已在網站核實",
    owner_asserted: "你回報已套用",
    verified: "已核實套用",
    unknown: "未記錄依據",
  } satisfies Record<AttributionBasis | "unknown", string>,
  states: {
    measured: "已量度", unavailable: "未能取得", unsupported: "未支援", failed: "失敗", pending: "處理中",
    recommended: "建議", needs_input: "需要輸入", ready: "準備就緒", in_progress: "進行中", completed: "已完成", dismissed: "已略過", cancelled: "已取消", expired: "已過期",
    queued: "排隊中", running: "執行中", succeeded: "已成功", timed_out: "逾時",
    draft: "草稿", changes_requested: "要求修改", approved: "已確認", rejected: "已拒絕", superseded: "已被取代",
    not_requested: "未申請", export_ready: "可匯出", exported: "已匯出", scheduled: "已排程", publishing: "發佈中", published: "已發佈",
    not_eligible: "不符合資格", awaiting_comparable_scan: "等待可比較掃描", insufficient_coverage: "覆蓋不足",
  },
  priority: { urgent: "緊急", high: "高", medium: "中", low: "低" },
  freshness: { today: "今日更新", days: "{n} 日前更新" },
  scanInputs: {
    heading: "草稿會用到的評論",
    fromScan: "由掃描提供",
    noOwnerReply: "未有店主回覆",
    include: "回覆這則評論",
    selectedNote: "下次生成將使用 {total} 則評論中的 {n} 則。",
    keepOne: "請至少保留一則評論。",
    limitation: "掃描保留了 {inspected} 則評論，其中 {unanswered} 則未有店主回覆。",
    population: "Google 顯示評論總數為 {total} 則。",
    addOwn: "補充掃描未收錄的評論（選填）",
    addOwnNote: "你在此輸入的內容會標示為店主提供，不會當作已收集的證據。",
    addOwnSubmit: "儲存並生成",
  },
  inputs: inputs([
    "品牌語氣", "未回覆的評論", "語言", "渠道（WhatsApp / LINE / QR）", "營業時間", "類別", "已確認相片或純文字", "替代文字",
    "已確認的主張", "待辦連結", "店主事實 1", "店主事實 2", "店主事實 3", "餐牌項目（名稱、材料、致敏原、價錢）", "Google 帳戶擁有人", "已確認優惠",
  ]),
  checklist: {
    heading: "完成步驟",
    note: "這些步驟要在上面所說的平台完成，不在這裡。標示完成只會記下你已做好；下次掃描才會核實結果。",
    saveInputs: "記錄你所設定的內容",
  },
  checklistSteps: {
    "gbp-profile-fix": {
      where: "請在 Google 商家檔案完成",
      steps: [
        "開啟 Google 商家檔案，選擇「編輯檔案」→「營業時間」。",
        "為每個營業日填寫時間，並標明休息日。",
        "在「編輯檔案」→「商家類別」確認主要類別，並加入適用的次要類別。",
        "在 Google 儲存後，在下面記下你設定的營業時間和類別。",
      ],
    },
    "ig-highlights": {
      where: "請在 Instagram 應用程式完成",
      steps: [
        "開啟 Instagram 個人檔案，在簡介下方按「新增」建立限時動態精選。",
        "為顧客最常查詢的每個主題各建立一個精選。",
        "為每個精選設定封面圖片及簡短名稱。",
        "確認精選已在公開個人檔案的簡介下方顯示。",
      ],
    },
  },
  publish: {
    deliveryIntro: "以店主身份將已確認的回覆發佈到所選的 Google 評論。只有經核實的發佈才計 1 次，已匯出的版本不會重複計算。",
    publishButton: "貼去 Google",
    dialogTitle: "將此已確認回覆發佈到 Google？",
    dialogDescription: "請選擇這則回覆所回應的評論。回覆會公開發佈在你的 Google 商家檔案。",
    pickReview: "要回覆的評論",
    loadingTargets: "正在載入未回覆的評論…",
    noTargets: "Google 顯示此商戶沒有未回覆的評論。",
    versionLabel: "第 {n} 版 · 已確認",
    confirm: "我確認會將這個已確認的指定版本，以店主回覆的身份公開發佈到所選評論。",
    publishConfirm: "發佈",
    publishingNow: "正在發佈…",
    cancel: "取消",
    checkOnGoogle: "到 Google 查核",
    deleteReply: "刪除回覆",
    deleteTitle: "從 Google 刪除這則回覆？",
    deleteConfirm: "店主回覆會從 Google 上的評論移除。已計算的次數不會退回。",
    verifiedAt: "已於 {time} 在 Google 核實",
    stars: "{n} 星（滿分 5 星）",
    noRating: "沒有評分",
    connectGoogle: "連接 Google",
    noPermission: "只有店主，或負責此地點的經理，才可發佈到 Google。",
    uncertainTitle: "未能確認",
    state: {
      published: "已發佈到 Google",
      publishing: "我們未能確認 Google 已收到回覆。系統不會自動再次發送。",
      failed: "未有發佈到 Google",
      cancelled: "已從 Google 刪除",
    },
    reasons: {
      already_replied: "此評論在 Google 上已有回覆，因此沒有發送任何內容。",
      already_present: "這則回覆已在 Google 上，沒有再次發送，也沒有計次。",
      connection_expired: "Google 連接已過期。請重新連接 Google，然後再發佈。",
      provider_forbidden: "Google 拒絕了此商戶的請求。請確認已連接的帳戶有管理此商戶，然後再試。",
      review_not_found: "Google 找不到這則評論。請選擇另一則評論。",
      provider_rate_limited: "Google 目前限制請求次數，請稍後再試。",
      provider_unavailable: "未能連接 Google，沒有發送任何內容。請再試一次。",
      not_applied: "Google 顯示此評論沒有回覆，即未有發佈任何內容。你可以再次發佈。",
      flag_off: "發佈到 Google 功能尚未開啟。",
      not_review_response: "只有評論回覆可以發佈到 Google。",
      not_approved: "請先確認這個指定版本，才可發佈。",
      no_location_listing: "此地點尚未連結 Google 商家檔案。",
      connection_missing: "請連接管理此商戶的 Google 帳戶，才可發佈回覆。",
      too_long: "回覆超出 Google 的長度上限（4,096 位元組）。請縮短內容並確認新版本。",
      empty_body: "已確認的版本沒有內容。",
      unbound_target: "請先選定並綁定一則評論，再發佈。",
      bundle_export_only: "多則回覆只可以複製，不可以直接發佈。",
      review_binding_changed: "已選評論或分店有變，請重新核對後再發送。",
      version_changed: "已有較新的版本。請先審閱最新版本，再發佈。",
      target_not_in_location: "該評論不屬於此地點的 Google 商家檔案。",
      location_not_managed: "已連接的 Google 帳戶沒有管理此地點的商家檔案。",
      already_publishing: "此版本已經發佈或正在發佈中。",
      target_busy: "這則評論已有回覆發佈或正在發佈中。",
      allowance_exceeded: "本月可用次數已用完。",
      idempotency_key_conflict: "未能配對此請求。請關閉對話框後再試。",
      reply_changed_on_google: "Google 上的回覆在發佈後已被更改，因此沒有刪除任何內容。",
      delivery_not_published: "此回覆已不再發佈在 Google 上。",
      not_enabled: "目前未能使用發佈到 Google 功能。",
      unavailable: "服務暫時未能使用，請稍後再試。",
      too_soon: "Google 可能仍在處理中，請數秒後再查核。",
      rate_limited: "請求過於頻繁，請稍後再試。",
      network: "無法連接伺服器。請再試一次；同一請求不會重複發佈。",
      forbidden: "你冇權限做呢樣嘢，請問店主。",
      generic: "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。",
    },
  },
  instagramPublish: {
    deliveryIntro: "將已核准版本以單張貼文圖片發佈到 Instagram。圖片必須係公開 HTTPS 網址；Instagram 確認貼文後，先會計算一次已核准交付。",
    publishButton: "貼去 Instagram",
    dialogTitle: "要將呢個已核准版本發佈到 Instagram 嗎？",
    dialogDescription: "說明文字用已核准版本嘅內容，喺呢度唔可以修改。Instagram 會從你提供嘅公開 HTTPS 網址擷取圖片。",
    imageUrlLabel: "公開圖片網址（HTTPS）",
    imageUrlHint: "任何人有條連結都睇到張圖，Instagram 處理貼文期間網址要保持可讀取。",
    captionLabel: "說明文字（呢個已核准版本）",
    captionCount: "已用 {n} / 2,200 字",
    confirm: "我確認呢個已核准版本會公開貼到 Instagram。",
    publishConfirm: "發佈",
    publishingNow: "正在發佈…",
    cancel: "取消",
    connectInstagram: "連接 Instagram",
    noPermission: "只有店主，或負責呢個地點嘅經理，先可以發佈到 Instagram。",
    publishedTitle: "已發佈到 Instagram",
    verifiedAt: "已於 {time} 喺 Instagram 核實",
    uncertainTitle: "未能確認",
    uncertainBody: "我哋未能確認 Instagram 有冇收到，系統唔會自動再發送。",
    checkStatus: "查核狀態",
    checking: "查核中…",
    failedTitle: "未發佈到 Instagram",
    tryAgain: "再試一次",
    reasons: {
      flag_off: "發佈到 Instagram 功能未開啟。",
      not_publishable_template: "只有社交貼文版本可以發佈到 Instagram。",
      not_approved: "發佈前請先核准呢個版本。",
      invalid_image_url: "請輸入公開 HTTPS 圖片網址。私人地址、需要登入嘅連結同 localhost 都唔接受。",
      empty_caption: "已核准版本冇說明文字。",
      caption_too_long: "說明文字超過 Instagram 上限（2,200 字）。請縮短並核准新版本。",
      connection_missing: "請連接可以為呢個工作區發佈嘅 Instagram 專業帳戶。",
      connection_expired: "Instagram 連接已過期。請重新連接 Instagram 後再發佈。",
      version_changed: "已儲存更新版本。發佈前請先查看最新版本。",
      already_publishing: "呢個版本已經發佈或正在發佈中。",
      target_busy: "呢個版本嘅目標已經發佈或正在處理中。",
      allowance_exceeded: "本月可用交付次數已用完。",
      rate_limited: "請求過於頻繁，請稍後再試。",
      provider_forbidden: "Instagram 拒絕咗呢個帳戶嘅請求。請確認已連接帳戶有管理權限後再試。",
      provider_rate_limited: "Instagram 目前限制請求，請稍後再試。",
      provider_unavailable: "無法連接 Instagram，未有發送任何內容。請再試一次。",
      provider_invalid_request: "Instagram 拒絕咗呢個請求。請檢查圖片網址後再試。",
      media_url_unreachable: "Instagram 擷取唔到圖片。請確認網址公開同可讀取後再試。",
      idempotency_key_conflict: "未能配對此請求。請關閉對話框後再試。",
      not_enabled: "目前未能使用發佈到 Instagram 功能。",
      not_applied: "Instagram 上見唔到呢次交付嘅貼文，即係未有發佈。你可以再發佈一次。",
      too_soon: "Instagram 可能仍在處理中，請數秒後再查核。",
      unavailable: "服務暫時未能使用，請稍後再試。",
      network: "無法連接伺服器。請再試一次；同一請求不會重複發佈。",
      forbidden: "你冇權限做呢樣嘢，請問店主。",
      generic: "操作失敗，請再試一次；如持續出現，請聯絡 Fimmick。",
    },
  },
  websiteExport: {
    heading: "如何套用",
    criteriaHeading: "檢查清單",
    disclaimer: "呢個係比你網站編輯用嘅草稿，唔係話你個網站已經改咗。確認同匯出唔會自動發佈任何嘢——喺你（或負責網站嘅人）套用之前，網站上乜都未變。下次掃描會顯示係咪已經套用。",
    instructions: {
      "visibility-content": "將 <script type=\"application/ld+json\"> 區塊貼入你網站嘅 <head>，並將問答文字加入相關頁面一個公開可見嘅 FAQ 部分。",
      "website-basics": "透過你嘅網站編輯器或 CMS，將標題、描述同 H1 套用到相關頁面。",
    },
  },
};

export const workspaceZhTW: WorkspaceCopy = {
  ...workspaceZhHK,
  verification: {
    ...workspaceZhHK.verification,
    outcomes: {
      ...workspaceZhHK.verification.outcomes,
      pending: "待獨立查證",
    },
    featureHelp: "功能可用不代表內容已發布或經獨立查證。",
  },
  packs: {
    title: "能見度入門套組",
    startHeading: "開始你的能見度入門套組",
    disclosure: "最多會建立 3 份草稿。草稿要確認後再複製或匯出才計算；每份計 1 次。",
    usage: "本月已使用 {used} / {allowance} 次。",
    start: "開始套組",
    starting: "正在開始套組",
    chooseLocation: "請先選擇據點，才能開始入門套組",
    noPermission: "只有店主，以及可管理此據點的經理，才能開始套組。",
    progress: "已有 {drafted} / {total} 份草稿",
    progressNeedsFacts: "{n} 份需要你補充資料",
    states: { generating: "產生中", draftReady: "草稿已寫好", needsFacts: "需要你補充資料", approved: "已確認", exported: "已匯出", published: "已發布到 Google", failed: "失敗，請重試", paused: "已暫停，稍後可繼續", done: "已完成", dismissed: "已略過", notStarted: "尚未開始" },
    retry: "重試",
    continue: "繼續",
    open: "開啟",
    reviewNext: "審閱下一份",
    viewPack: "查看套組",
    viewLastPack: "查看上一個套組",
    allLocations: "所有據點",
    closed: "這個套組已完成，在此僅作紀錄顯示。",
    unavailable: "目前無法載入這個套組，內容沒有任何變更，請稍後再試。",
    backToHome: "返回首頁",
    pageEyebrow: "工作套組",
    pageDescription: "草稿會逐份在各待辦自己的頁面審閱、確認及匯出。這裡不會發布或傳送任何內容。",
    errors: { startFailed: "無法開始套組，請稍後再試。", forbidden: "你的角色或據點範圍不能在此開始套組。", network: "無法連線至伺服器，請在網路恢復後再試。" },
    earlierDrafts: "先前 Fimmick 準備的稿",
  },
  offers: {
    nav: "優惠",
    page: { eyebrow: "已確認的推廣資訊", title: "優惠", description: "只要記錄優惠一次並確認，就能依這些資訊建立推廣草稿。系統不會自動發布或傳送任何內容。" },
    list: { empty: "還沒有優惠", emptyBody: "新增優惠的價格、日期與條款。草稿只會使用您在這裡確認的資訊。" },
    viewer: { title: "檢視者權限", body: "您可以查看優惠；建立、確認與封存需要店主或經理。" },
    actions: {
      newOffer: "新增優惠",
      edit: "編輯",
      confirm: "確認",
      archive: "封存",
      createDrafts: "建立推廣草稿",
      cancel: "取消",
      save: "儲存優惠",
      saveChanges: "儲存變更",
      reload: "重新載入",
    },
    status: { draft: "草稿", confirmed: "已確認", archived: "已封存", expired: "已過期" },
    scope: { all: "所有據點" },
    fields: {
      location: "據點",
      title: "優惠名稱",
      details: "優惠內容",
      terms: "條款與限制",
      price: "價格",
      currency: "幣別",
      validFrom: "開始日期",
      validUntil: "結束日期",
      claims: "您確認屬實的說法",
      prohibitedTerms: "不可使用的字詞",
      asset: "照片",
    },
    hints: { price: "可不填。沒有固定價格時請留空。", currency: "依您的市場固定。", claims: "每行一項。草稿只能使用這些說法。", prohibitedTerms: "每行一項。草稿會避免使用這些字詞。", asset: "可不選。只列出已確認使用權的照片。" },
    noAsset: "不使用照片",
    meta: { price: "價格", noPrice: "沒有固定價格", valid: "有效期間", range: "{from} 至 {until}", location: "據點", revision: "修訂版本", terms: "條款", claims: "已確認的說法" },
    confirm: { statement: "這些資訊正確，並可用於草稿。", action: "確認這些資訊" },
    archiveStep: { statement: "要封存此優惠嗎？其進行中的推廣草稿會被取消，優惠也不能再使用。", action: "封存優惠" },
    errors: {
      required: "必須填寫優惠名稱與內容。",
      dates: "請填寫兩個日期，結束日期不能早於開始日期。",
      price: "價格須為 0 以上，最多兩位小數；或留空。",
      invalid: "部分資訊無效，請檢查優惠後再試一次。",
      forbidden: "您沒有權限執行這項操作，請詢問店家。",
      network: "無法連線至伺服器；您輸入的內容已保留。",
      rate: "請求過於頻繁，請稍後再試。",
      revisionChanged: "此優惠已在其他地方被修改。請重新載入以查看最新版本；您輸入的內容會保留在下方。",
      archived: "此優惠已封存，無法再修改。",
      incomplete: "此優惠缺少確認所需的資訊。請先補齊並儲存。",
      currency: "價格幣別與您的市場不符。請重新儲存優惠以修正。",
      generic: "操作失敗，請再試一次；如果持續發生，請聯絡 Fimmick。",
    },
    toasts: { created: "優惠已儲存為草稿。確認後才能使用。", updated: "優惠已更新並回到草稿。請重新確認才能使用。", confirmed: "優惠已確認。", archived: "優惠已封存。" },
    promotion: {
      title: "推廣草稿",
      disclosure: "會建立 {n} 份草稿（{channels}）。草稿要確認後再複製或匯出才計算；每份計 1 次。",
      usage: "本月已使用 {used} / {allowance} 次。",
      channels: { instagram: "Instagram", google: "Google" },
      listSeparator: "、",
      create: "建立草稿",
      creating: "正在建立草稿",
      states: { waiting: "等待中", generating: "產生中", ready: "草稿已寫好", needs_input: "需要補充資訊", failed: "失敗" },
      retry: "重試",
      open: "開啟草稿",
      needsInput: "撰寫這份草稿前需要補充資訊：{facts}。",
      needsInputGeneric: "撰寫這份草稿前需要補充資訊。請開啟草稿並提供。",
      failed: "這次無法撰寫這份草稿，也沒有計算用量。請重試，或開啟草稿。",
      createFailed: "無法建立草稿，請稍後再試。",
      noPermission: "您的角色或據點範圍無法為此優惠建立草稿。",
      checkingUsage: "正在查看本月用量",
      usageUnavailable: "目前無法查看本月用量；每份匯出的草稿仍會計算。",
    },
    stale: { offer_unavailable: "目前無法查看這項優惠。請先確認存取權限或重新載入，再核准或匯出草稿。", offer_changed: "優惠在這份草稿撰寫後已變更。請依目前的優惠重新產生草稿。", offer_expired: "此優惠已結束。請延長日期並重新確認後才能使用。", offer_inactive: "此優惠尚未確認或已封存。" },
    card: { heading: "這份草稿所依據的優惠", viewOffers: "前往優惠" },
  },
  templates: {
    "review-response": { title: "回覆未回覆的 Google 評論", summary: "草稿已依品牌語氣與評論內容準備好，等你一次審閱。", workflow: "評論回覆流程" },
    "review-request": { title: "邀請最近的客人留下 Google 評論", summary: "一段簡短有禮的邀請，適用於 WhatsApp、LINE 或 QR 卡，並配合品牌語氣。", workflow: "評論邀請流程" },
    "gbp-profile-fix": { title: "補齊 Google 商家檔案基本資料", summary: "Google 上的營業時間或類別還沒填齊。", workflow: "檔案檢查清單" },
    "gbp-photo-pack": { title: "更新 Google 商家檔案照片", summary: "一份照片拍攝簡報，列出能讓檔案更貼近現況的照片。", workflow: "照片簡報" },
    "gbp-post": { title: "發布一則 Google 商家檔案貼文", summary: "檔案近期沒有貼文；一則簡短更新可維持在地搜尋的活躍度。", workflow: "Google 貼文流程" },
    "social-post": { title: "處理 Instagram 內容空檔", summary: "一則以店內近況為主的社群貼文草稿。", workflow: "社群貼文流程" },
    "ig-bio": { title: "優化 Instagram 簡介", summary: "前兩行說清楚你做什麼、在哪裡、怎麼預約。", workflow: "簡介改寫" },
    "ig-highlights": { title: "新增 Instagram 精選動態", summary: "菜單、位置和預約精選，先回答訪客最常問的問題。", workflow: "精選動態檢查清單" },
    "visibility-content": { title: "新增清楚的常見問題，讓搜尋和 AI 引用", summary: "回答搜尋和 AI 在你網站上找不到的三個問題。", workflow: "常見問題與 JSON-LD 流程" },
    "website-basics": { title: "修正網站基本資料", summary: "寫清楚網站標題和簡介，說明你做什麼。", workflow: "網站基本資料流程" },
    "local-seo-brief": { title: "在地搜尋簡報", summary: "競爭對手在哪些搜尋中排在你前面，以及證據怎麼解釋差距。", workflow: "在地 SEO 簡報" },
    "menu-translation": { title: "審閱英文菜單翻譯", summary: "先確認菜色資料，再完成其餘英文標籤。", workflow: "菜單翻譯流程" },
    "offer-instagram-post": { title: "在 Instagram 宣傳你的優惠", summary: "一則依你已確認的價格、日期及條款撰寫的文案。", workflow: "優惠 Instagram 貼文流程" },
    "offer-google-post": { title: "在 Google 宣傳你的優惠", summary: "一則依你已確認的價格、日期及條款撰寫的簡短貼文。", workflow: "優惠 Google 貼文流程" },
    "google-reconnect": { title: "重新連接 Google 商家檔案權限", summary: "重新連接 Google，Kinnso 才能讀取你的評論和資料。", workflow: "連線恢復" },
  },
  // Mirrors the 核實/查證 verb and 你/您 pronoun split Task 8 set in the
  // `applied` message namespace (lib/messages/{zh-HK,zh-TW}.json:
  // assertedOn) -- keep the two in sync if either changes. `unknown` carries
  // no verb or pronoun, so it stays inherited from zh-HK; `exported` uses the
  // zh-TW 發布 that the publish states above already use.
  basis: {
    ...workspaceZhHK.basis,
    exported: "舊紀錄：已匯出或發布",
    legacy_owner_asserted: "舊紀錄：您回報已套用",
    legacy_verified: "舊紀錄：已在網站查證",
    owner_asserted: "您回報已套用",
    verified: "已查證套用",
  } satisfies Record<AttributionBasis | "unknown", string>,
  // Same 核實/查證 split as `basis.verified` above -- inheritance from
  // zh-HK is NOT safe for this verb (that is exactly the inversion the
  // previous slice shipped), so this key needs its own override here.
  phases: { ...workspaceZhHK.phases, draft_failed: "草稿沒有完成 · 請再試一次", answers_saved: "答案已儲存 · 可以撰寫草稿", verified: "已在網站查證", publishing_to_google: "發布到 Google · 尚未確認", published_on_google: "已發布到 Google" },
  states: { ...workspaceZhHK.states, unavailable: "無法取得", publishing: "發布中", published: "已發布" },
  freshness: { today: "今天更新", days: "{n} 天前更新" },
  checklistSteps: {
    ...workspaceZhHK.checklistSteps,
    // Instagram ships these as "精選動態" in zh-TW.
    "ig-highlights": {
      where: "請在 Instagram 應用程式完成",
      steps: [
        "開啟 Instagram 個人檔案，在簡介下方點選「新增」建立精選動態。",
        "為顧客最常詢問的每個主題各建立一個精選動態。",
        "為每個精選動態設定封面圖片及簡短名稱。",
        "確認精選動態已在公開個人檔案的簡介下方顯示。",
      ],
    },
  },
  publish: {
    deliveryIntro: "以店家身分將已確認的回覆發布到所選的 Google 評論。只有經確認的發布才計 1 次，已匯出的版本不會重複計算。",
    publishButton: "發布到 Google",
    dialogTitle: "將這則已確認回覆發布到 Google？",
    dialogDescription: "請選擇這則回覆要回應的評論。回覆會公開發布在您的 Google 商家檔案。",
    pickReview: "要回覆的評論",
    loadingTargets: "正在載入尚未回覆的評論…",
    noTargets: "Google 顯示這個商家沒有尚未回覆的評論。",
    versionLabel: "第 {n} 版 · 已確認",
    confirm: "我確認會將這個已確認的指定版本，以店家回覆的身分公開發布到所選評論。",
    publishConfirm: "發布",
    publishingNow: "正在發布…",
    cancel: "取消",
    checkOnGoogle: "到 Google 確認",
    deleteReply: "刪除回覆",
    deleteTitle: "要從 Google 刪除這則回覆嗎？",
    deleteConfirm: "店家回覆會從 Google 上的評論移除。已計算的次數不會退還。",
    verifiedAt: "已於 {time} 在 Google 確認",
    stars: "{n} 顆星（滿分 5 顆星）",
    noRating: "沒有評分",
    connectGoogle: "連結 Google",
    noPermission: "只有店家，或負責此據點的經理，才能發布到 Google。",
    uncertainTitle: "無法確認",
    state: {
      published: "已發布到 Google",
      publishing: "我們無法確認 Google 已收到回覆。系統不會自動再次傳送。",
      failed: "未發布到 Google",
      cancelled: "已從 Google 刪除",
    },
    reasons: {
      already_replied: "這則評論在 Google 上已有回覆，因此沒有傳送任何內容。",
      already_present: "這則回覆已在 Google 上，沒有再次傳送，也沒有計次。",
      connection_expired: "Google 連結已過期。請重新連結 Google，再發布一次。",
      provider_forbidden: "Google 拒絕了這個商家的請求。請確認已連結的帳號有管理這個商家，然後再試一次。",
      review_not_found: "Google 找不到這則評論。請選擇另一則評論。",
      provider_rate_limited: "Google 目前限制請求次數，請稍後再試。",
      provider_unavailable: "無法連線至 Google，沒有傳送任何內容。請再試一次。",
      not_applied: "Google 顯示這則評論沒有回覆，所以沒有發布任何內容。您可以再發布一次。",
      flag_off: "發布到 Google 功能尚未開啟。",
      not_review_response: "只有評論回覆可以發布到 Google。",
      not_approved: "請先確認這個指定版本，才能發布。",
      no_location_listing: "這個據點尚未連結 Google 商家檔案。",
      connection_missing: "請連結管理這個商家的 Google 帳號，才能發布回覆。",
      too_long: "回覆超過 Google 的長度上限（4,096 位元組）。請縮短內容並確認新版本。",
      empty_body: "已確認的版本沒有內容。",
      unbound_target: "請先選定並綁定一則評論，再發布。",
      bundle_export_only: "多則回覆只能複製，不能直接發布。",
      review_binding_changed: "選定的評論或據點已變更，請重新確認後再傳送。",
      version_changed: "已有較新的版本。請先審閱最新版本，再發布。",
      target_not_in_location: "這則評論不屬於此據點的 Google 商家檔案。",
      location_not_managed: "已連結的 Google 帳號沒有管理這個據點的商家檔案。",
      already_publishing: "這個版本已經發布或正在發布中。",
      target_busy: "這則評論已有回覆發布或正在發布中。",
      allowance_exceeded: "本月可用次數已用完。",
      idempotency_key_conflict: "無法比對這個請求。請關閉對話框後再試一次。",
      reply_changed_on_google: "Google 上的回覆在發布後已被修改，因此沒有刪除任何內容。",
      delivery_not_published: "這則回覆已不在 Google 上發布。",
      not_enabled: "目前無法使用發布到 Google 功能。",
      unavailable: "服務暫時無法使用，請稍後再試。",
      too_soon: "Google 可能仍在處理中，請幾秒後再確認。",
      rate_limited: "請求過於頻繁，請稍後再試。",
      network: "無法連線至伺服器。請再試一次；同一個請求不會重複發布。",
      forbidden: "您沒有權限執行這項操作，請詢問店家。",
      generic: "操作失敗，請再試一次；如果持續發生，請聯絡 Fimmick。",
    },
  },
  instagramPublish: {
    deliveryIntro: "將已核准版本以單張貼文圖片發布到 Instagram。圖片必須是公開 HTTPS 網址；Instagram 確認貼文後，才會計算一次已核准交付。",
    publishButton: "發布到 Instagram",
    dialogTitle: "要將這個已核准版本發布到 Instagram 嗎？",
    dialogDescription: "說明文字使用已核准版本的內容，在這裡不能修改。Instagram 會從您提供的公開 HTTPS 網址擷取圖片。",
    imageUrlLabel: "公開圖片網址（HTTPS）",
    imageUrlHint: "任何人有連結都看得到圖片，Instagram 處理貼文期間網址必須保持可讀取。",
    captionLabel: "說明文字（這個已核准版本）",
    captionCount: "已用 {n} / 2,200 字",
    confirm: "我確認這個已核准版本會公開發布到 Instagram。",
    publishConfirm: "發布",
    publishingNow: "正在發布…",
    cancel: "取消",
    connectInstagram: "連接 Instagram",
    noPermission: "只有店主，或負責這個據點的經理，才能發布到 Instagram。",
    publishedTitle: "已發布到 Instagram",
    verifiedAt: "已於 {time} 在 Instagram 核實",
    uncertainTitle: "無法確認",
    uncertainBody: "我們無法確認 Instagram 是否收到，系統不會自動再次傳送。",
    checkStatus: "查核狀態",
    checking: "查核中…",
    failedTitle: "未發布到 Instagram",
    tryAgain: "再試一次",
    reasons: {
      flag_off: "發布到 Instagram 功能尚未開啟。",
      not_publishable_template: "只有社群貼文版本可以發布到 Instagram。",
      not_approved: "發布前請先核准這個版本。",
      invalid_image_url: "請輸入公開 HTTPS 圖片網址。私人位址、需要登入的連結和 localhost 都不接受。",
      empty_caption: "已核准版本沒有說明文字。",
      caption_too_long: "說明文字超過 Instagram 上限（2,200 字）。請縮短並核准新版本。",
      connection_missing: "請連接可以為這個工作區發布的 Instagram 專業帳號。",
      connection_expired: "Instagram 連接已過期。請重新連接 Instagram 後再發布。",
      version_changed: "已儲存更新版本。發布前請先查看最新版本。",
      already_publishing: "這個版本已經發布或正在發布中。",
      target_busy: "這個版本的目標已經發布或正在處理中。",
      allowance_exceeded: "本月可用交付次數已用完。",
      rate_limited: "請求過於頻繁，請稍後再試。",
      provider_forbidden: "Instagram 拒絕了這個帳號的請求。請確認已連接帳號有管理權限後再試。",
      provider_rate_limited: "Instagram 目前限制請求，請稍後再試。",
      provider_unavailable: "無法連接 Instagram，沒有傳送任何內容。請再試一次。",
      provider_invalid_request: "Instagram 拒絕了這個請求。請檢查圖片網址後再試。",
      media_url_unreachable: "Instagram 擷取不到圖片。請確認網址公開且可讀取後再試。",
      idempotency_key_conflict: "無法比對這個請求。請關閉對話框後再試一次。",
      not_enabled: "目前無法使用發布到 Instagram 功能。",
      not_applied: "Instagram 上看不到這次交付的貼文，也就是沒有發布。您可以再發布一次。",
      too_soon: "Instagram 可能仍在處理中，請幾秒後再確認。",
      unavailable: "服務暫時無法使用，請稍後再試。",
      network: "無法連線至伺服器。請再試一次；同一個請求不會重複發布。",
      forbidden: "您沒有權限執行這項操作，請詢問店家。",
      generic: "操作失敗，請再試一次；如果持續發生，請聯絡 Fimmick。",
    },
  },
  websiteExport: {
    heading: "如何套用",
    criteriaHeading: "檢查清單",
    disclaimer: "這是給您網站編輯者使用的草稿，不代表您的網站已經更新。確認並匯出不會自動發布任何內容——在您（或負責網站的人）套用之前，網站上什麼都沒有改變。下次掃描會顯示是否已經套用。",
    instructions: {
      "visibility-content": "將 <script type=\"application/ld+json\"> 區塊貼到您網站的 <head>，並將問答文字加到相關頁面一個公開可見的 FAQ 區塊。",
      "website-basics": "透過您的網站編輯器或 CMS，將標題、描述和 H1 套用到相關頁面。",
    },
  },
};
