import type { Membership } from "@/lib/auth";
import { copy, type PrototypeLocale } from "@/lib/copy";
import { localized, type LocalizedText } from "@/lib/domain";
import type { AssistantIntentId, AssistantNextStep, DemoQuestionId, EvidenceReference } from "@/lib/pocket-assistant/contracts";
import { formatDay, metricLabel, priorityLabel, stateLabel } from "@/lib/workspace/format";
import type { MetricKey } from "@/lib/workspace/metrics";
import type { ActionOverview } from "@/lib/workspace/overview";
import type { ModuleStateKey, ScanDiffRow, SnapshotRecord } from "@/lib/workspace/snapshots";
import { MODULE_NAMES, formatCoverage, formatMetricValue, formatScore, measuredMetricKeys, metricChange, pickRefs, type ModuleKey } from "./evidence";
import { canAct, missingInputKeys, type GoogleStatus, type SignalRows, type WaitingVersion } from "./signals";

/**
 * Deterministic assistant answers (CLAUDE.md §3.8 (a)): the explain/compare
 * intents never call the model. Every number is copied from the snapshot
 * metrics, `scan_diffs`, or the action rows handed in; when the rows needed
 * for an answer are missing the answer says so instead of inventing them.
 * zh-TW shares the zh-HK written register except where wording differs.
 */
export const TEMPLATE_INTENTS = [
  "explain_priority",
  "explain_change",
  "explain_limits",
  "fallback_plan",
  "compare_priorities",
  "explain_insights",
  "asset_next_step",
  "rescan_validation",
  "explain_missing_inputs",
  "where_to_continue",
] as const satisfies readonly DemoQuestionId[];

export type TemplateIntent = (typeof TEMPLATE_INTENTS)[number];

export function isTemplateIntent(value: unknown): value is TemplateIntent {
  return typeof value === "string" && (TEMPLATE_INTENTS as readonly string[]).includes(value);
}

export interface TemplateContext {
  locale: PrototypeLocale;
  timezone: string;
  locationName: string;
  snapshot: SnapshotRecord | null;
  /** The snapshot `snapshot.comparableTo` points at, when loaded. */
  base: SnapshotRecord | null;
  diff: ScanDiffRow | null;
  /** Open actions for the location, highest priority first. */
  actions: ActionOverview[];
  /** The action the sheet was opened from, if any. */
  action: ActionOverview | null;
  evidenceRefs: EvidenceReference[];
  /** The asking member's role and scope. Absent = no role restriction. */
  actor?: Pick<Membership, "role" | "locationScope">;
  /** Rows the two P4.3 intents decide from; no other intent reads them. */
  signals?: SignalRows;
  /** The version the sheet was opened from, if any. */
  focusedVersionId?: string;
}

export interface TemplateAnswer {
  answer: string;
  nextAction: string;
  evidenceRefs: EvidenceReference[];
  warnings: string[];
  /** A navigation link only; it grants nothing. Live runs drop it unless contextual. */
  nextStep?: AssistantNextStep;
}

const MODULES: ModuleKey[] = ["google_business", "instagram", "search_ai", "website"];
const INSIGHT_KEYS: MetricKey[] = ["gbp.response_rate_pct", "gbp.rating", "ig.days_since_last_post", "aeo.v2.ai_mentions", "aeo.v2.ai_cited_answers", "website.checks_passed"];

const NO_SNAPSHOT = localized(
  "There is no finished scan for {loc} yet, so there are no numbers to cite. Run a scan first; the assistant only answers from this workspace's snapshots.",
  "{loc} 仍未有已完成的掃描，因此沒有可引用的數字。請先進行掃描；助手只會根據此工作區的快照回答。",
);
const RUN_SCAN = localized("Run a scan for {loc} from the Rescan page, then ask again.", "先在「重新掃描」頁為 {loc} 進行掃描，再重新提問。");
const NO_ACTIONS = localized(
  "There are no open actions for {loc} right now, so there is nothing to prioritise. The latest scan ({date}) scored {score} with {cov} coverage.",
  "{loc} 目前沒有未完成的待辦，因此沒有可排序的項目。最新掃描（{date}）評分 {score}，覆蓋率 {cov}。",
);
const NOT_PROOF = localized("Priority is a recommendation; it does not prove rankings, revenue or bookings will improve.", "優先次序是建議，不代表已證明會提升排名、收入或預訂。");
const CAUSATION = localized("This is an observed change over time, not proof that any action caused it.", "這是時間上的已觀察變化，不能證明由某項待辦引致。");
const NO_LLM_NUMBERS = localized("Numbers come only from this workspace's scan snapshots and scan_diffs.", "數字只來自此工作區的掃描快照及 scan_diffs。");
const READY = localized("the required inputs are ready", "所需資料已齊備");
const MISSING = localized("it still needs: {inputs}", "仍需要：{inputs}");
const PRIORITY_ANSWER = localized(
  "“{title}” is the top priority ({priority}) because {factors}. Evidence: {value} ({source}, {fact}). Estimated effort {effort} minutes; {inputs}.",
  "「{title}」是首要待辦（{priority}），原因：{factors}。證據：{value}（{source}，{fact}）。預計需時 {effort} 分鐘；{inputs}。",
);
const PRIORITY_NEXT_READY = localized("Open the action and generate a draft; the owner approves a specific version before anything is exported.", "開啟該待辦並產生草稿；店主確認指定版本後才可匯出。");
const PRIORITY_NEXT_INPUT = localized("Open the action and supply the missing inputs before generating a draft.", "開啟該待辦，先補齊缺少的資料，再產生草稿。");
const CHANGE_NO_DIFF = localized(
  "The latest scan ({date}) has no earlier scan to compare with, so the change is Unknown rather than zero. Score {score}, coverage {cov}.",
  "最新掃描（{date}）沒有較早的掃描可供比較，因此變化屬「未知」而非零。評分 {score}，覆蓋率 {cov}。",
);
const CHANGE_INCOMPARABLE = localized(
  "The latest scan ({date}) cannot be compared with the previous one: {reason}. The two snapshots stay separate; no delta is drawn across them.",
  "最新掃描（{date}）不能與上一次比較：{reason}。兩個快照須分開看待，不會跨快照計算變化。",
);
const CHANGE_WITHHELD = localized(
  "The scans are comparable, but the composite delta is withheld ({reason}). Per-module facts: {ledger}.",
  "兩次掃描可比較，但綜合變化已保留（{reason}）。各模組事實：{ledger}。",
);
const CHANGE_OBSERVED = localized(
  "The composite score moved from {base} to {head} ({delta} points — points, not percent) between {baseDate} and {date}. {ledger}.{metrics}",
  "綜合評分由 {base} 變為 {head}（{delta} 分，是分數差而非百分比），比較 {baseDate} 與 {date} 兩次掃描。{ledger}。{metrics}",
);
const LEDGER = localized("{r} findings resolved, {g} regressed, {d} decayed by time", "{r} 項發現已解決，{g} 項退步，{d} 項因時間衰減");
const METRIC_LINE = localized(" {label}: {before} → {after}.", " {label}：{before} → {after}。");
const CHANGE_NEXT = localized("Keep both scan ids; compare the next rescan only if scan_diffs marks it comparable.", "保留兩個 scan id；下一次重掃只在 scan_diffs 標示可比較時才作比較。");
const REASONS: Record<string, LocalizedText> = {
  SCORING_VERSION_UNKNOWN: localized("the scoring version of one scan is unknown", "其中一次掃描的評分版本不明"),
  SCORING_VERSION_MISMATCH: localized("the two scans used different scoring versions", "兩次掃描使用了不同的評分版本"),
  NO_SHARED_MEASURED_MODULE: localized("no source was measured in both scans", "沒有來源在兩次掃描中都被量度"),
  INSUFFICIENT_INDEPENDENT_CHANNELS: localized("too few independent channels were measured", "已量度的獨立渠道太少"),
};
const LIMITS = localized(
  "The latest scan ({date}) measured {measured} of 4 sources ({names}); {unmeasured}. Score: {score}; coverage {cov}. The evidence supports what those public sources showed on that date. It does not prove revenue, bookings, ranking gains or customer intent, and an unmeasured source is not a zero.",
  "最新掃描（{date}）量度了 4 個來源中的 {measured} 個（{names}）；{unmeasured}。評分：{score}；覆蓋率 {cov}。證據只支持該日公開來源顯示的內容，不能證明收入、預訂、排名提升或顧客意圖；未量度的來源亦不等於零分。",
);
const UNMEASURED = localized("not measured: {list}", "未量度：{list}");
const ALL_MEASURED = localized("every source was measured", "所有來源均已量度");
const SCORE_WITHHELD = localized("withheld (fewer than two independent sources measured)", "已保留（少於兩個獨立來源被量度）");
const LIMITS_NEXT = localized("Treat revenue and bookings as unknown; rescan with the same sources, location and scoring version before drawing a trend.", "把收入及預訂視為未知；以相同來源、地點及評分版本重掃後，才可畫出趨勢。");
const PLAN = localized(
  "If the next scan shows no improvement: this week, work through “{title}” ({effort} minutes; evidence {value}). Once approved, record the version and the export time. Then rescan {loc} under the same scoring version ({version}) and read the delta only if scan_diffs marks the pair comparable.",
  "如下次掃描沒有改善：本星期先完成「{title}」（{effort} 分鐘；證據 {value}）。確認後記錄版本及匯出時間。之後以相同評分版本（{version}）為 {loc} 重掃，只在 scan_diffs 標示可比較時才解讀變化。",
);
const PLAN_NEXT = localized("Approve a version this week; check delivery within 7 days; rescan in the next comparable window.", "本星期確認一個版本；7 日內檢查是否已送出；下一個可比較窗口重掃。");
const PLAN_NO_ACTION = localized("There is no open action for {loc} to build a fallback plan from. {scan}", "{loc} 沒有未完成的待辦可用作後備計劃。{scan}");
const COMPARE_ONE = localized(
  "Only one open action exists for {loc}: “{title}” ({priority}). There is nothing to rank it against yet.",
  "{loc} 只有一項未完成的待辦：「{title}」（{priority}），暫時沒有其他項目可作比較。",
);
const COMPARE = localized("Ranked by priority score for {loc}: {list}. Priority reflects evidence confidence, urgency, readiness and effort; it changes as evidence, permissions and inputs change.", "{loc} 的待辦按優先分數排序：{list}。優先次序反映證據可信度、急切程度、準備程度及所需時間，會隨證據、權限及資料改變。");
const COMPARE_ITEM = localized("{n}. “{title}” — {priority}, {points} pts, top factor {factor}{missing}", "{n}. 「{title}」— {priority}，{points} 分，主要因素為{factor}{missing}");
const COMPARE_MISSING = localized(" (waiting for inputs)", "（等待補充資料）");
const COMPARE_NEXT = localized("Start with the first item; collect the missing inputs for the others rather than letting an agent guess them.", "先處理第一項；其餘項目先向店主收集缺少的資料，不交由 Agent 推測。");
const INSIGHTS = localized(
  "Latest scan {date}: score {score}, coverage {cov}. {earlier} {comparable}{metrics}",
  "最新掃描 {date}：評分 {score}，覆蓋率 {cov}。{earlier}{comparable}{metrics}",
);
const INSIGHTS_EARLIER = localized("Earlier scan {date}: score {score}, coverage {cov}.", "較早掃描 {date}：評分 {score}，覆蓋率 {cov}。");
const INSIGHTS_NO_EARLIER = localized("No earlier comparable scan exists yet, so the chart shows one point.", "尚未有較早的可比較掃描，圖表只有一個點。");
const INSIGHTS_COMPARABLE = localized(" The pair is comparable; {ledger}.", "兩者可比較；{ledger}。");
const INSIGHTS_INCOMPARABLE = localized(" The pair is not comparable ({reason}); read them as separate snapshots.", "兩者不可比較（{reason}）；請當作獨立快照解讀。");
const INSIGHTS_NEXT = localized("Keep scan id and observed time on every point; only join points that scan_diffs marks comparable.", "每個點都保留 scan id 及觀察時間；只連接 scan_diffs 標示可比較的點。");
const SEPARATE = localized("Snapshots from different dates must stay labelled separately.", "不同日期的快照必須分開標示。");
const ASSET = localized(
  "This answer does not read asset rights. Only assets marked approved in Assets can back a social draft; anything still under review stays out of public content. {ig}",
  "此回答不會讀取相片的使用權。只有在「相片」中標示為已確認的相片才可用於社交草稿；仍在審閱中的相片不可用於公開內容。{ig}",
);
const ASSET_IG = localized("Instagram evidence from {date}: {label} {value}.", "來自 {date} 的 Instagram 證據：{label} {value}。");
const ASSET_IG_NONE = localized("Instagram was {status} in the latest scan, so there is no posting-gap number to cite.", "最新掃描中 Instagram 的狀態為「{status}」，因此沒有可引用的內容空檔數字。");
const ASSET_NEXT = localized("Use an approved asset (or choose text-only) for the social draft; keep unreviewed uploads in Needs review.", "以已確認相片（或選擇純文字）建立社交草稿；未審閱的上載保留在「需要審閱」。");
const ASSET_WARN = localized("Uploading an asset does not grant the right to publish it.", "上載相片不等於已獲授權發佈。");
const RESCAN = localized(
  "A rescan of {loc} counts as comparable only when: the same location and Google Business profile are scanned; the scoring version matches the latest scan ({version}); at least one source measured now ({names}) is measured again; and scan_diffs marks the pair comparable. The composite delta is still withheld when too few independent channels are measured.",
  "{loc} 的重掃只在以下條件全部符合時才算可比較：掃描同一地點及 Google 商家檔案；評分版本與最新掃描相同（{version}）；現時已量度的來源（{names}）至少有一個再次被量度；且 scan_diffs 標示為可比較。若已量度的獨立渠道太少，綜合變化仍會被保留。",
);
const RESCAN_NEXT = localized("Start the rescan from the Rescan page after the approved version has been delivered; do not compare against a snapshot with a different scope.", "在確認版本送出後，於「重新掃描」頁啟動重掃；不要與範圍不同的快照比較。");
const RESCAN_WARN = localized("A result that is not comparable is a new snapshot, not a trend.", "不可比較的結果只是新快照，不是趨勢。");
// P4.3: "What detail do you need?" and "Where do I continue?". Both answer
// from fresh rows without a snapshot, never call the model, and never claim
// that anything was approved, sent or published (guardrails 5, 6 and 14).
const MISSING_INPUTS = localized(
  "“{title}” still needs: {inputs}. The template cannot draft without these details, and nothing is guessed: until you add them they stay Unknown.",
  "「{title}」仍需要：{inputs}。缺少這些資料，範本無法產生草稿，亦不會作任何推測；補充之前，這些資料一律視為「未知」。",
);
const MISSING_INPUTS_NEXT = localized("Open the action and add these details, then generate a draft.", "開啟該待辦並補充這些資料，然後再產生草稿。");
const MISSING_INPUTS_ASK = localized("Ask an owner or manager to add these details to the action.", "請店主或經理在該待辦中補充這些資料。");
const NOTHING_MISSING = localized("“{title}” has every detail it needs right now; nothing is missing.", "「{title}」目前已具備所需的全部資料，沒有缺少任何項目。");
const NOTHING_MISSING_NEXT = localized("Open the action to continue.", "開啟該待辦以繼續。");
const NOTHING_MISSING_ASK = localized("Ask an owner or manager to open the action and continue.", "請店主或經理開啟該待辦並繼續處理。");
const NO_ACTION_MISSING = localized("No open action for {loc} is waiting for details right now; nothing is missing.", "{loc} 目前沒有等待補充資料的未完成待辦，沒有缺少任何項目。");
// R5: when some rows were hidden by the member's location scope, the answer must
// not claim a whole location is clear, so it speaks about their locations only.
const NO_ACTION_MISSING_SCOPED = localized(
  "No open action in your locations is waiting for details right now; nothing is missing.",
  "你負責的地點目前沒有等待補充資料的未完成待辦，沒有缺少任何項目。",
  "你負責的據點目前沒有等待補充資料的未完成待辦，沒有缺少任何項目。",
);
const OPEN_ACTIONS_NEXT = localized("Open the actions list to choose what to do next.", "開啟待辦清單，選擇下一步。");
const OPEN_ACTIONS_ASK = localized("Ask an owner or manager to choose the next action.", "請店主或經理選擇下一項待辦。");
const MISSING_WARN = localized("Missing details stay Unknown; the assistant never guesses them.", "缺少的資料一律視為「未知」；助手不會推測。");
// Only the named version's own state is claimed: an earlier version of the
// same action may well have been approved and exported already.
const VERSION_FOCUSED = localized(
  "Version v{n} of “{title}” is “{state}”. An authorised person must approve this exact version before it can be exported; this version has not been approved or sent.",
  "「{title}」的 v{n} 版本目前狀態為「{state}」。須由獲授權人士確認此指定版本後才可匯出；此版本尚未獲確認或送出。",
  "「{title}」的 v{n} 版本目前狀態為「{state}」。須由獲授權人士確認此指定版本後才可匯出；此版本尚未確認或送出。",
);
const WAITING_ONE = localized(
  "1 version is waiting for review: v{n} of “{title}” (“{state}”). An authorised person must approve a specific version before it can be exported.",
  "有 1 個版本等待審閱：「{title}」的 v{n}（{state}）。須由獲授權人士確認指定版本後才可匯出。",
);
const WAITING_MANY = localized(
  "{count} versions are waiting for review. The oldest is v{n} of “{title}” (“{state}”). An authorised person must approve a specific version before it can be exported.",
  "有 {count} 個版本等待審閱，最早的是「{title}」的 v{n}（{state}）。須由獲授權人士確認指定版本後才可匯出。",
);
// Minor 1: `assistantWaitingVersions` (lib/repositories/artifacts.ts) reads at
// most this many rows, so at the cap the visible count is a floor, not a total.
const WAITING_VERSIONS_READ_LIMIT = 20;
const WAITING_CAPPED = localized(
  "{count} or more versions are waiting for review. The oldest is v{n} of “{title}” (“{state}”). An authorised person must approve a specific version before it can be exported.",
  "有 {count} 個或以上版本等待審閱，最早的是「{title}」的 v{n}（{state}）。須由獲授權人士確認指定版本後才可匯出。",
);
const VERSION_NEXT = localized("Open v{n} and review it.", "開啟 v{n} 進行審閱。");
const VERSION_ASK = localized("Ask an owner or manager to review v{n}.", "請店主或經理審閱 v{n}。");
const NOTHING_WAITING = localized(
  "Nothing is waiting for review now at {loc}; no draft or change request needs a decision.",
  "{loc} 目前沒有等待審閱的項目；沒有草稿或修改要求需要決定。",
);
const NOTHING_WAITING_SCOPED = localized(
  "Nothing is waiting for review now in your locations; no draft or change request needs a decision.",
  "你負責的地點目前沒有等待審閱的項目；沒有草稿或修改要求需要決定。",
  "你負責的據點目前沒有等待審閱的項目；沒有草稿或修改要求需要決定。",
);
const GOOGLE_STATE = localized(
  "The {google} connection is {state}. Google evidence and the “{reconnect}” action depend on it.",
  "{google} 的連接狀態：{state}。Google 證據及「{reconnect}」待辦都依賴此連接。",
  "{google} 的連線狀態：{state}。Google 證據及「{reconnect}」待辦都依賴此連線。",
);
// T3-d: with no connection row at all there is no state to report.
const GOOGLE_NONE = localized(
  "There is no {google} connection. Google evidence and the “{reconnect}” action depend on it.",
  "目前沒有 {google} 的連接。Google 證據及「{reconnect}」待辦都依賴此連接。",
  "目前沒有 {google} 的連線。Google 證據及「{reconnect}」待辦都依賴此連線。",
);
const GOOGLE_NEXT = localized(
  "Open Integrations in settings and reconnect Google.",
  "前往設定中的「連接與整合」，重新連接 Google。",
  "前往設定中的「連接與整合」，重新連線 Google。",
);
const GOOGLE_STATES: Record<Exclude<GoogleStatus, null | "active">, LocalizedText> = {
  expired: localized("expired", "已過期"),
  revoked: localized("revoked", "已被撤銷"),
  error: localized("reporting an error", "出現錯誤"),
};
const WHERE_WARN = localized("Nothing is approved, sent or published from here.", "這裡不會確認、送出或發佈任何內容。");
const THIS_ACTION = localized("this action", "此待辦");
const UNKNOWN_VERSION = localized("unknown", "不明");
const NONE = localized("none", "無");
const NO_FACTORS = localized("no priority factors were recorded", "沒有記錄優先因素");

type Vars = Record<string, string | number>;

function fill(text: LocalizedText, locale: PrototypeLocale, vars: Vars = {}): string {
  return text[locale].replace(/\{(\w+)\}/g, (_, key: string) => (key in vars ? String(vars[key]) : `{${key}}`));
}

function joinList(items: string[], locale: PrototypeLocale): string {
  return items.join(locale === "en" ? ", " : "、");
}

function reasonText(code: string | null, locale: PrototypeLocale): string {
  return code && REASONS[code] ? REASONS[code][locale] : (code ?? "UNKNOWN");
}

function ledger(diff: ScanDiffRow, locale: PrototypeLocale): string {
  return fill(LEDGER, locale, { r: diff.resolved_findings.length, g: diff.regressed_findings.length, d: diff.decayed_findings.length });
}

function factorPoints(action: ActionOverview): number {
  return action.priorityFactors.reduce((sum, f) => sum + f.points, 0);
}

function topFactors(action: ActionOverview, locale: PrototypeLocale, count: number): string {
  const sorted = [...action.priorityFactors].sort((a, b) => b.points - a.points).slice(0, count);
  if (!sorted.length) return NO_FACTORS[locale];
  return joinList(sorted.map((f) => `${f.label[locale]} +${f.points}`), locale);
}

function moduleNames(snapshot: SnapshotRecord, locale: PrototypeLocale, measured: boolean): string[] {
  return MODULES.filter((m) => (snapshot.moduleStates[m as ModuleStateKey].status === "measured") === measured).map((m) =>
    measured ? MODULE_NAMES[m][locale] : `${MODULE_NAMES[m][locale]} (${stateLabel(snapshot.moduleStates[m as ModuleStateKey].status, locale)})`,
  );
}

function metricLines(ctx: TemplateContext, snapshot: SnapshotRecord, keys: MetricKey[], limit: number): string {
  const lines: string[] = [];
  for (const key of keys) {
    const change = metricChange(key, snapshot, ctx.base, ctx.diff);
    if (!change || change.before === null) continue;
    lines.push(fill(METRIC_LINE, ctx.locale, { label: metricLabel(key, ctx.locale), before: formatMetricValue(key, change.before, ctx.locale), after: formatMetricValue(key, change.after, ctx.locale) }));
    if (lines.length >= limit) break;
  }
  return lines.join("");
}

function unavailable(ctx: TemplateContext): TemplateAnswer {
  const vars = { loc: ctx.locationName };
  return { answer: fill(NO_SNAPSHOT, ctx.locale, vars), nextAction: fill(RUN_SCAN, ctx.locale, vars), evidenceRefs: [], warnings: [NO_LLM_NUMBERS[ctx.locale]] };
}

function snapshotVars(ctx: TemplateContext, snapshot: SnapshotRecord): Vars {
  return {
    loc: ctx.locationName,
    date: formatDay(snapshot.observedAt, ctx.locale, ctx.timezone),
    score: snapshot.overallScore === null ? SCORE_WITHHELD[ctx.locale] : formatScore(snapshot.overallScore, ctx.locale),
    cov: formatCoverage(snapshot.coverage),
    version: snapshot.scoringVersion ?? UNKNOWN_VERSION[ctx.locale],
  };
}

function actionRefs(ctx: TemplateContext, snapshot: SnapshotRecord, action: ActionOverview | null, extra: string[] = []): EvidenceReference[] {
  return pickRefs(ctx.evidenceRefs, snapshot.id, [...(action ? [`action_${action.id}`] : []), "score", "coverage", ...extra]);
}

function explainPriority(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const action = ctx.action ?? ctx.actions[0] ?? null;
  if (!action) {
    return { answer: fill(NO_ACTIONS, locale, snapshotVars(ctx, snapshot)), nextAction: fill(RUN_SCAN, locale, { loc: ctx.locationName }), evidenceRefs: actionRefs(ctx, snapshot, null), warnings: [NOT_PROOF[locale]] };
  }
  const missing = action.missingInputs.length;
  const answer = fill(PRIORITY_ANSWER, locale, {
    title: action.title[locale],
    priority: priorityLabel(action.priority, locale),
    factors: topFactors(action, locale, 3),
    value: action.evidence.value,
    source: action.evidence.source,
    fact: action.evidence.factType,
    effort: action.effortMinutes,
    inputs: missing ? fill(MISSING, locale, { inputs: joinList(action.missingInputs, locale) }) : READY[locale],
  });
  return {
    answer,
    nextAction: (missing ? PRIORITY_NEXT_INPUT : PRIORITY_NEXT_READY)[locale],
    evidenceRefs: actionRefs(ctx, snapshot, action),
    warnings: [NOT_PROOF[locale]],
    nextStep: { kind: "open_action", actionId: action.id },
  };
}

function explainChange(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  return { ...changeAnswer(ctx, snapshot), nextStep: { kind: "open_actions" } };
}

function changeAnswer(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale, diff } = ctx;
  const vars = snapshotVars(ctx, snapshot);
  const refs = pickRefs(ctx.evidenceRefs, snapshot.id, ["composite", "score", "coverage"]);
  const warnings = [CAUSATION[locale]];
  if (!diff) return { answer: fill(CHANGE_NO_DIFF, locale, vars), nextAction: fill(RUN_SCAN, locale, vars), evidenceRefs: refs, warnings };
  if (!diff.comparable) return { answer: fill(CHANGE_INCOMPARABLE, locale, { ...vars, reason: reasonText(diff.incomparable_reason, locale) }), nextAction: CHANGE_NEXT[locale], evidenceRefs: refs, warnings };
  if (diff.composite_withheld_reason) {
    return { answer: fill(CHANGE_WITHHELD, locale, { reason: reasonText(diff.composite_withheld_reason, locale), ledger: ledger(diff, locale) }), nextAction: CHANGE_NEXT[locale], evidenceRefs: refs, warnings };
  }
  const changed = [...INSIGHT_KEYS, ...measuredMetricKeys(snapshot).filter((key) => !INSIGHT_KEYS.includes(key))].filter((key) => {
    const change = metricChange(key, snapshot, ctx.base, diff);
    return change?.factType === "Observed" && change.delta !== 0;
  });
  const answer = fill(CHANGE_OBSERVED, locale, {
    ...vars,
    base: diff.composite_base === null ? "—" : Math.round(Number(diff.composite_base)),
    head: diff.composite_head === null ? "—" : Math.round(Number(diff.composite_head)),
    delta: diff.composite_delta === null ? "—" : `${Number(diff.composite_delta) > 0 ? "+" : ""}${Math.round(Number(diff.composite_delta))}`,
    baseDate: ctx.base ? formatDay(ctx.base.observedAt, locale, ctx.timezone) : formatDay(diff.created_at, locale, ctx.timezone),
    ledger: ledger(diff, locale),
    metrics: metricLines(ctx, snapshot, changed, 3),
  });
  return { answer, nextAction: CHANGE_NEXT[locale], evidenceRefs: [...refs, ...pickRefs(ctx.evidenceRefs, snapshot.id, changed.slice(0, 3))], warnings };
}

function explainLimits(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const measured = moduleNames(snapshot, locale, true);
  const unmeasured = moduleNames(snapshot, locale, false);
  const answer = fill(LIMITS, locale, {
    ...snapshotVars(ctx, snapshot),
    measured: measured.length,
    names: measured.length ? joinList(measured, locale) : NONE[locale],
    unmeasured: unmeasured.length ? fill(UNMEASURED, locale, { list: joinList(unmeasured, locale) }) : ALL_MEASURED[locale],
  });
  return { answer, nextAction: LIMITS_NEXT[locale], evidenceRefs: pickRefs(ctx.evidenceRefs, snapshot.id, ["score", "coverage", "composite"]), warnings: [SEPARATE[locale]] };
}

function fallbackPlan(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const action = ctx.action ?? ctx.actions[0] ?? null;
  const vars = snapshotVars(ctx, snapshot);
  if (!action) {
    return { answer: fill(PLAN_NO_ACTION, locale, { ...vars, scan: fill(NO_ACTIONS, locale, vars) }), nextAction: fill(RUN_SCAN, locale, vars), evidenceRefs: actionRefs(ctx, snapshot, null), warnings: [NOT_PROOF[locale]] };
  }
  const answer = fill(PLAN, locale, { ...vars, title: action.title[locale], effort: action.effortMinutes, value: action.evidence.value });
  return { answer, nextAction: PLAN_NEXT[locale], evidenceRefs: actionRefs(ctx, snapshot, action), warnings: [NOT_PROOF[locale]] };
}

function comparePriorities(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const ranked = [...ctx.actions].sort((a, b) => factorPoints(b) - factorPoints(a)).slice(0, 3);
  const vars = snapshotVars(ctx, snapshot);
  if (!ranked.length) return { answer: fill(NO_ACTIONS, locale, vars), nextAction: fill(RUN_SCAN, locale, vars), evidenceRefs: actionRefs(ctx, snapshot, null), warnings: [NOT_PROOF[locale]] };
  const refs = pickRefs(ctx.evidenceRefs, snapshot.id, [...ranked.map((a) => `action_${a.id}`), "score"]);
  if (ranked.length === 1) {
    return { answer: fill(COMPARE_ONE, locale, { ...vars, title: ranked[0].title[locale], priority: priorityLabel(ranked[0].priority, locale) }), nextAction: COMPARE_NEXT[locale], evidenceRefs: refs, warnings: [NOT_PROOF[locale]] };
  }
  const list = ranked.map((a, i) =>
    fill(COMPARE_ITEM, locale, {
      n: i + 1,
      title: a.title[locale],
      priority: priorityLabel(a.priority, locale),
      points: factorPoints(a),
      factor: topFactors(a, locale, 1),
      missing: a.missingInputs.length ? COMPARE_MISSING[locale] : "",
    }),
  );
  return { answer: fill(COMPARE, locale, { ...vars, list: list.join(locale === "en" ? "; " : "；") }), nextAction: COMPARE_NEXT[locale], evidenceRefs: refs, warnings: [NOT_PROOF[locale]] };
}

function explainInsights(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale, base, diff } = ctx;
  const earlier = base ? fill(INSIGHTS_EARLIER, locale, { date: formatDay(base.observedAt, locale, ctx.timezone), score: formatScore(base.overallScore, locale), cov: formatCoverage(base.coverage) }) : INSIGHTS_NO_EARLIER[locale];
  const comparable = !diff ? "" : diff.comparable ? fill(INSIGHTS_COMPARABLE, locale, { ledger: ledger(diff, locale) }) : fill(INSIGHTS_INCOMPARABLE, locale, { reason: reasonText(diff.incomparable_reason, locale) });
  const keys = INSIGHT_KEYS.filter((key) => typeof snapshot.metrics[key] === "number");
  const answer = fill(INSIGHTS, locale, { ...snapshotVars(ctx, snapshot), earlier, comparable, metrics: metricLines(ctx, snapshot, keys, 5) });
  return { answer, nextAction: INSIGHTS_NEXT[locale], evidenceRefs: pickRefs(ctx.evidenceRefs, snapshot.id, ["score", "coverage", "composite", ...keys]), warnings: [SEPARATE[locale], CAUSATION[locale]] };
}

function assetNextStep(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const gap = snapshot.metrics["ig.days_since_last_post"];
  const ig = typeof gap === "number"
    ? fill(ASSET_IG, locale, { date: formatDay(snapshot.observedAt, locale, ctx.timezone), label: metricLabel("ig.days_since_last_post", locale), value: formatMetricValue("ig.days_since_last_post", gap, locale) })
    : fill(ASSET_IG_NONE, locale, { status: stateLabel(snapshot.moduleStates.instagram.status, locale) });
  return { answer: fill(ASSET, locale, { ig }), nextAction: ASSET_NEXT[locale], evidenceRefs: pickRefs(ctx.evidenceRefs, snapshot.id, ["ig.days_since_last_post", "ig.posts_sampled", "coverage"]), warnings: [ASSET_WARN[locale]] };
}

function rescanValidation(ctx: TemplateContext, snapshot: SnapshotRecord): TemplateAnswer {
  const { locale } = ctx;
  const measured = moduleNames(snapshot, locale, true);
  const answer = fill(RESCAN, locale, { ...snapshotVars(ctx, snapshot), names: measured.length ? joinList(measured, locale) : NONE[locale] });
  return { answer, nextAction: RESCAN_NEXT[locale], evidenceRefs: pickRefs(ctx.evidenceRefs, snapshot.id, ["score", "coverage", "composite"]), warnings: [RESCAN_WARN[locale]] };
}

/** Whether the member may follow a next step at this location. No actor = no restriction. */
function mayAct(ctx: TemplateContext, locationId: string | null): boolean {
  return !ctx.actor || canAct(ctx.actor, locationId);
}

/**
 * Whether a signal row is shown to the member at all, as in `buildSuggestions`:
 * only a scoped manager loses rows. Viewers read every location; they just
 * get no next step.
 */
function visible(ctx: TemplateContext, locationId: string | null): boolean {
  return !ctx.actor || ctx.actor.role === "viewer" || canAct(ctx.actor, locationId);
}

/** A step the member can follow, or the "Ask an owner or manager" sentence and no step. */
function step(ctx: TemplateContext, locationId: string | null, next: string, ask: string, nextStep: AssistantNextStep): Pick<TemplateAnswer, "nextAction" | "nextStep"> {
  return mayAct(ctx, locationId) ? { nextAction: next, nextStep } : { nextAction: ask };
}

function inputLabel(key: string, locale: PrototypeLocale): string {
  return copy[locale].workspace.inputs[key] ?? key;
}

/**
 * R6/R6a: an action the member opened lists every input it still lacks,
 * whatever its state and including offer actions (e.g. `brand_voice`), so the
 * answer never says "nothing is missing" when something is. Only `offer_id` is
 * dropped: the server satisfies it from the confirmed offer. The `needs_input`
 * gate and the offer exclusion of `missingInputKeys` apply to the unfocused
 * fallback only.
 */
function focusedMissingKeys(action: ActionOverview): string[] {
  return action.missingInputs.filter((key) => key !== "offer_id");
}

function explainMissingInputs(ctx: TemplateContext): TemplateAnswer {
  const { locale } = ctx;
  const needing = (ctx.signals?.actions ?? []).filter((a) => missingInputKeys(a).length > 0);
  const shown = needing.filter((a) => visible(ctx, a.location.id));
  // R4: a focused action is answered even outside the member's scope, read-only (see `step`).
  const action = ctx.action ?? shown[0] ?? null;
  const evidenceRefs = ctx.snapshot ? actionRefs(ctx, ctx.snapshot, action) : [];
  const warnings = [MISSING_WARN[locale]];
  if (!action) {
    return {
      answer: shown.length < needing.length ? NO_ACTION_MISSING_SCOPED[locale] : fill(NO_ACTION_MISSING, locale, { loc: ctx.locationName }),
      ...step(ctx, null, OPEN_ACTIONS_NEXT[locale], OPEN_ACTIONS_ASK[locale], { kind: "open_actions" }),
      evidenceRefs,
      warnings,
    };
  }
  const keys = ctx.action ? focusedMissingKeys(action) : missingInputKeys(action);
  const title = action.title[locale];
  if (!keys.length) {
    return {
      answer: fill(NOTHING_MISSING, locale, { title }),
      ...step(ctx, action.location.id, NOTHING_MISSING_NEXT[locale], NOTHING_MISSING_ASK[locale], { kind: "open_action", actionId: action.id }),
      evidenceRefs,
      warnings,
    };
  }
  return {
    answer: fill(MISSING_INPUTS, locale, { title, inputs: joinList(keys.map((key) => inputLabel(key, locale)), locale) }),
    ...step(ctx, action.location.id, MISSING_INPUTS_NEXT[locale], MISSING_INPUTS_ASK[locale], { kind: "provide_inputs", actionId: action.id }),
    evidenceRefs,
    warnings,
  };
}

function oldestFirst(a: WaitingVersion, b: WaitingVersion): number {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) || 0;
}

function whereToContinue(ctx: TemplateContext): TemplateAnswer {
  const { locale, signals } = ctx;
  const all = signals?.waitingVersions ?? [];
  const waiting = all.filter((v) => visible(ctx, v.locationId)).sort(oldestFirst);
  const actionOf = (actionId: string) => signals?.actions.find((a) => a.id === actionId) ?? (ctx.action?.id === actionId ? ctx.action : null);
  const refsFor = (action: ActionOverview | null) => (ctx.snapshot ? actionRefs(ctx, ctx.snapshot, action) : []);
  const warnings = [WHERE_WARN[locale]];
  const versionVars = (version: WaitingVersion): Vars => ({
    n: version.versionNo,
    title: actionOf(version.actionId)?.title[locale] ?? THIS_ACTION[locale],
    state: stateLabel(version.approvalState, locale),
  });
  const reviewAnswer = (version: WaitingVersion, answer: string): TemplateAnswer => ({
    answer,
    ...step(ctx, version.locationId, fill(VERSION_NEXT, locale, { n: version.versionNo }), fill(VERSION_ASK, locale, { n: version.versionNo }), {
      kind: "review_version",
      actionId: version.actionId,
      versionId: version.id,
    }),
    evidenceRefs: refsFor(actionOf(version.actionId)),
    warnings,
  });

  // 1. The version the sheet was opened from, while it is still waiting. One
  // approved meanwhile is absent from these fresh rows, so it is never named.
  // R4: it is named even outside a scoped manager's locations, read-only.
  const focused = ctx.focusedVersionId ? all.find((v) => v.id === ctx.focusedVersionId) : undefined;
  if (focused) return reviewAnswer(focused, fill(VERSION_FOCUSED, locale, versionVars(focused)));

  // 2. Google needs attention. Integrations settings are owner-only.
  if (signals && !ctx.focusedVersionId && (!ctx.actor || ctx.actor.role === "owner") && signals.google !== "active") {
    return {
      answer: fill(signals.google ? GOOGLE_STATE : GOOGLE_NONE, locale, {
        google: MODULE_NAMES.google_business[locale],
        state: signals.google ? GOOGLE_STATES[signals.google][locale] : "",
        reconnect: copy[locale].workspace.templates["google-reconnect"].title,
      }),
      nextAction: GOOGLE_NEXT[locale],
      nextStep: { kind: "open_integrations" },
      evidenceRefs: refsFor(null),
      warnings,
    };
  }

  // 3. The oldest waiting version the member can see.
  const oldest = waiting[0];
  if (oldest) {
    const text = all.length >= WAITING_VERSIONS_READ_LIMIT ? WAITING_CAPPED : waiting.length === 1 ? WAITING_ONE : WAITING_MANY;
    return reviewAnswer(oldest, fill(text, locale, { ...versionVars(oldest), count: waiting.length }));
  }

  // 4. Nothing is waiting.
  return {
    answer: waiting.length < all.length ? NOTHING_WAITING_SCOPED[locale] : fill(NOTHING_WAITING, locale, { loc: ctx.locationName }),
    ...step(ctx, null, OPEN_ACTIONS_NEXT[locale], OPEN_ACTIONS_ASK[locale], { kind: "open_actions" }),
    evidenceRefs: refsFor(null),
    warnings,
  };
}

/** Intents answered from fresh signal rows; they need no snapshot. */
type SnapshotFreeIntent = "explain_missing_inputs" | "where_to_continue";

const SNAPSHOT_FREE: Record<SnapshotFreeIntent, (ctx: TemplateContext) => TemplateAnswer> = {
  explain_missing_inputs: explainMissingInputs,
  where_to_continue: whereToContinue,
};

function isSnapshotFree(intent: TemplateIntent): intent is SnapshotFreeIntent {
  return Object.prototype.hasOwnProperty.call(SNAPSHOT_FREE, intent);
}

const HANDLERS: Record<Exclude<TemplateIntent, SnapshotFreeIntent>, (ctx: TemplateContext, snapshot: SnapshotRecord) => TemplateAnswer> = {
  explain_priority: explainPriority,
  explain_change: explainChange,
  explain_limits: explainLimits,
  fallback_plan: fallbackPlan,
  compare_priorities: comparePriorities,
  explain_insights: explainInsights,
  asset_next_step: assetNextStep,
  rescan_validation: rescanValidation,
};

export function templateAnswer(intent: TemplateIntent, ctx: TemplateContext): TemplateAnswer {
  if (isSnapshotFree(intent)) return SNAPSHOT_FREE[intent](ctx);
  if (!ctx.snapshot) return unavailable(ctx);
  return HANDLERS[intent](ctx, ctx.snapshot);
}

/** The template that stands in when a draft intent cannot run (no action, or the model is unavailable). */
export function fallbackIntentFor(intent: AssistantIntentId): TemplateIntent {
  switch (intent) {
    case "draft_review_reply":
    case "friendlier_review_reply":
    case "shorten_review_reply":
    case "contact_review_reply":
      return "explain_priority";
    case "generate_social":
      return "asset_next_step";
    default:
      return isTemplateIntent(intent) ? intent : "explain_limits";
  }
}
