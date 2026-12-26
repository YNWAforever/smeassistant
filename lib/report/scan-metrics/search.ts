import {
  MAX_EVIDENCE_ROWS,
  MAX_INPUT_RECORDS,
  MAX_SEARCH_GROUPS,
  type Coverage,
  type SearchMetric,
  type SearchObservation,
} from './types';
import type { QueryCohort, QueryFact } from '../comparison/types';

type RecordValue = Record<string, unknown>;
type Surface = SearchMetric['surface'];
type Outcome = SearchObservation['outcome'];
const ENGINES = new Set(['google', 'google_maps', 'google_ai_mode', 'google_ai_overview']);
const CONTEXT_KEYS = ['gl', 'hl', 'location', 'device', 'll'] as const;

function record(value: unknown): RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue : {};
}
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function text(value: unknown, limit: number): string {
  return typeof value === 'string'
    ? value.replace(/https?:\/\/\S+/gi, '[url]').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit)
    : '';
}
function date(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
function hasResult(value: unknown): boolean {
  return Array.isArray(value) && value.slice(0, MAX_INPUT_RECORDS).some(item => {
    const result = record(item);
    return nonempty(result.title) || nonempty(result.snippet) || nonempty(result.link) || nonempty(result.url);
  });
}
function referenceUrl(value: unknown): string | null {
  if (!nonempty(value) || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
function citation(presence: RecordValue, refs: RecordValue): boolean | undefined {
  if (!Array.isArray(refs.ai_references) || refs.ai_references.length > MAX_INPUT_RECORDS) return;
  const links = new Set(refs.ai_references.map(item => referenceUrl(record(item).link)));
  const urls = presence.ai_citation_urls;
  if (presence.ai_cited === true && Array.isArray(urls)) {
    const matched = urls.slice(0, MAX_INPUT_RECORDS).some(value => {
      const link = referenceUrl(value);
      return link !== null && links.has(link);
    });
    return matched ? true : undefined;
  }
  if (presence.ai_cited === false && refs.ai_references_complete === true && !links.has(null) &&
      (urls == null || (Array.isArray(urls) && !urls.length))) return false;
}
function hasSnippet(value: unknown, sources: string[]): boolean {
  return Array.isArray(value) && value.slice(0, MAX_INPUT_RECORDS).some(item => {
    const snippet = record(item);
    return typeof snippet.source === 'string' && sources.includes(snippet.source) && nonempty(snippet.text);
  });
}
function coverage(truncated: boolean): Coverage {
  return {
    inspected: 0, duplicates: 0,
    excluded: { unknown: 0, failed: 0, unsupported: 0, no_answer: 0, conflict: 0, unidentified: 0 },
    truncated, evidenceTruncated: false,
  };
}

interface Observation {
  index: number;
  identity: string;
  signature: string;
  groupKey: string;
  engine: string;
  queryType: string | null;
  context: string;
  surface: Surface;
  row: SearchObservation;
  rawQuery: string;
  cohortKey: string | null;
  cohortLabel: string;
  cohortScope: { queryType: string; gl: string; hl: string; location: string; device: string; ll: string | null } | null;
}

function normalize(value: unknown, legacy: boolean, index: number): Observation[] {
  const run = record(value);
  const settings = record(run.settings);
  // Full context is kept only as an internal key: display truncation must not merge markets.
  const contextValues = CONTEXT_KEYS.map(key => typeof settings[key] === 'string' ? settings[key] : null);
  const contextKey = JSON.stringify(contextValues);
  const context = JSON.stringify(Object.fromEntries(CONTEXT_KEYS.map((key, i) => [key, contextValues[i] === null ? null : text(contextValues[i], 200)])));
  const engine = typeof run.engine === 'string' ? run.engine : '';
  const queryType = typeof run.query_type === 'string' ? run.query_type : null;
  const rawQuery = typeof run.query === 'string' ? run.query : '';
  const hasRequiredContext = nonempty(engine) && nonempty(rawQuery) && nonempty(run.query_type)
    && CONTEXT_KEYS.every(key => key === 'll' ? (settings[key] === null || nonempty(settings[key])) : nonempty(settings[key]));
  const identity = nonempty(run.id)
    ? JSON.stringify(['id', run.id, contextKey])
    : rawQuery ? JSON.stringify(['query', rawQuery, engine, queryType, contextKey, run.requested_at ?? null])
      : JSON.stringify(['unidentified', index]);
  const surfaces: Surface[] = engine === 'google' ? ['organic', 'ai']
    : engine === 'google_maps' ? ['maps']
      : engine === 'google_ai_mode' || engine === 'google_ai_overview' ? ['ai'] : ['organic'];
  const meta = record(run.serpapi);
  const presence = legacy ? run : record(run.merchant_presence);
  const refs = legacy ? run : record(run.raw_refs);
  const answer = record(engine === 'google' ? run.ai_overview : run.ai_mode);
  const error = typeof meta.error === 'string' ? meta.error : '';
  const unsupported = (nonempty(engine) && !ENGINES.has(engine)) || run.unsupported === true || /unsupported|not supported|isn'?t supported|not available on your plan/i.test(error);
  const failed = nonempty(error) || (meta.error != null && typeof meta.error !== 'string') || run.available === false ||
    (nonempty(meta.status) && meta.status !== 'Success');
  const success = legacy ? run.available === true : meta.status === 'Success';
  const structural = ENGINES.has(engine) && (!legacy || engine === 'google' || engine === 'google_ai_mode') && nonempty(rawQuery) && (run.query_type == null || typeof run.query_type === 'string')
    && (legacy || (run.merchant_presence !== null && typeof run.merchant_presence === 'object' && !Array.isArray(run.merchant_presence)));

  return surfaces.map(surface => {
    const rank = legacy ? run.brand_organic_rank : presence[surface === 'maps' ? 'maps_rank' : 'organic_rank'];
    const surfaceProof = hasResult(refs[surface === 'maps' ? 'maps_results' : 'organic_results'])
      || (!legacy && hasSnippet(run.evidence_snippets, [surface]));
    const answerProof = legacy ? nonempty(answer.text)
      : engine === 'google_ai_mode' ? nonempty(refs.ai_mode_markdown) || hasSnippet(run.evidence_snippets, ['ai_mode'])
        : nonempty(refs.ai_overview_text) || hasSnippet(run.evidence_snippets, ['ai_overview']);
    // A retained legacy overview object is equivalent trigger evidence; bare booleans are not.
    const triggered = engine !== 'google' || (legacy ? Object.keys(answer).length > 0 : refs.ai_overview_triggered === true);
    const mention = legacy ? answer.brand_mentioned : presence.ai_mentioned;
    let outcome: Outcome;
    if (unsupported) outcome = 'unsupported';
    else if (failed) outcome = 'failed';
    else if (!success || !structural || run.truncated === true || refs.truncated === true) outcome = 'unknown';
    else if (surface === 'ai') {
      outcome = !triggered || !answerProof ? 'no_answer'
        : typeof mention !== 'boolean' ? 'unknown' : mention ? 'present' : 'absent';
    } else if (typeof rank === 'number' && Number.isSafeInteger(rank) && rank > 0) {
      outcome = 'present';
    } else {
      // Null rank can mean a fuzzy match. Never turn that hint into a measured absence.
      outcome = rank === null && surfaceProof && presence.found !== true && presence.confidence !== 'low'
        ? 'absent' : 'unknown';
    }
    const cited = !legacy && surface === 'ai' && (outcome === 'present' || outcome === 'absent')
      ? citation(presence, refs) : undefined;
    return {
      index, identity,
      // Compare validated measurement facts, not error text, provider URLs, or key ordering.
      signature: JSON.stringify([rawQuery, engine, queryType, contextKey, run.requested_at ?? null, surface,
        outcome, success, failed, unsupported, structural, typeof rank, String(rank), surfaceProof,
        answerProof, triggered, typeof mention === 'boolean' ? mention : null, cited, presence.found ?? null, presence.confidence ?? null]),
      groupKey: JSON.stringify([engine, queryType, contextKey, surface]),
      engine: ENGINES.has(engine) ? engine : nonempty(engine) ? 'unsupported' : 'unknown',
      queryType: queryType === null ? null : text(queryType, 100), context, surface,
      row: { query: text(rawQuery, 500), observedAt: date(run.requested_at), outcome,
        ...(surface !== 'ai' && outcome === 'present' && typeof rank === 'number' ? { rank } : {}),
        ...(cited === undefined ? {} : { cited }) },
      rawQuery,
      cohortKey: hasRequiredContext ? JSON.stringify([engine, run.query_type, settings.gl, settings.hl,
        settings.location, settings.device, settings.ll, surface]) : null,
      cohortLabel: text(settings.location, 200),
      cohortScope: hasRequiredContext ? { queryType: text(run.query_type, 100), gl: text(settings.gl, 20), hl: text(settings.hl, 35),
        location: text(settings.location, 200), device: text(settings.device, 35), ll: settings.ll === null ? null : text(settings.ll, 100) } : null,
    };
  });
}

function readRuns(rawAeo: unknown) {
  const aeo = record(rawAeo);
  const merchant = record(aeo.merchant_performance);
  const full = Object.hasOwn(merchant, 'runs');
  const input = full ? merchant.runs : aeo.serpapi_runs;
  const rows = Array.isArray(input) ? input : [];
  const truncated = rows.length > MAX_INPUT_RECORDS || merchant.truncated === true || aeo.truncated === true;
  const identities = new Map<string, Observation[][]>();
  for (const [index, value] of rows.slice(0, MAX_INPUT_RECORDS).entries()) {
    const observations = normalize(value, !full, index);
    const entries = identities.get(observations[0].identity) ?? [];
    entries.push(observations);
    identities.set(observations[0].identity, entries);
  }
  const facts: Observation[] = [];
  for (const entries of identities.values()) {
    const firstSignature = JSON.stringify(entries[0].map(item => item.signature));
    const conflict = entries.some(entry => JSON.stringify(entry.map(item => item.signature)) !== firstSignature);
    for (const item of entries.flat()) {
      if (conflict) item.row = { query: item.row.query, observedAt: item.row.observedAt, outcome: 'conflict' };
      facts.push(item);
    }
  }
  return { identities, facts, truncated, inspected: Math.min(rows.length, MAX_INPUT_RECORDS) };
}

export function searchObservations(rawAeo: unknown) {
  const { facts, truncated, inspected } = readRuns(rawAeo);
  const unique = new Map<string, Observation>();
  for (const fact of facts) {
    const key = JSON.stringify([fact.groupKey, fact.rawQuery]);
    const prior = unique.get(key);
    if (!prior) unique.set(key, fact);
    else if (prior.row.outcome !== fact.row.outcome || prior.row.cited !== fact.row.cited || prior.row.rank !== fact.row.rank) {
      unique.set(key, { ...fact, row: { query: fact.row.query, observedAt: null, outcome: 'conflict' } });
    }
  }
  const usable = [...unique.values()].filter(item => item.row.outcome === 'present' || item.row.outcome === 'absent');
  return {
    inspected, truncated, usable: new Set(usable.map(item => item.identity)).size,
    observations: usable.map(item => ({
      engine: item.engine, surface: item.surface, outcome: item.row.outcome, rank: item.row.rank, cited: item.row.cited,
      scope: item.cohortKey ? JSON.stringify([item.cohortKey, item.rawQuery]) : null,
    })),
  };
}

export function proofObservations(rawAeo: unknown) {
  const proof = new Map<number, Partial<Record<Surface, SearchObservation>>>();
  for (const item of readRuns(rawAeo).facts) {
    if (item.row.outcome !== 'present' && item.row.outcome !== 'absent') continue;
    proof.set(item.index, { ...proof.get(item.index), [item.surface]: item.row });
  }
  return proof;
}

/** Server-only exact query cohorts. Keys and unsliced queries must never enter report props. */
export function deriveComparisonSearchCohorts(rawAeo: unknown): QueryCohort[] {
  const { facts: observations, truncated: inputTruncated } = readRuns(rawAeo);
  const groups = new Map<string, { engine: string; surface: Surface; label: string; scope: NonNullable<Observation['cohortScope']>;
    facts: Map<string, SearchObservation[]> }>();
  for (const observation of observations) {
      if (observation.cohortKey === null) continue;
      const group = groups.get(observation.cohortKey) ?? {
        engine: observation.engine, surface: observation.surface, label: observation.cohortLabel, scope: observation.cohortScope!, facts: new Map(),
      };
      const facts = group.facts.get(observation.rawQuery) ?? [];
      facts.push(observation.row);
      group.facts.set(observation.rawQuery, facts);
      groups.set(observation.cohortKey, group);
  }
  const groupsTruncated = groups.size > MAX_SEARCH_GROUPS;
  return [...groups.entries()].slice(0, MAX_SEARCH_GROUPS).map(([key, group]) => {
    const facts: QueryFact[] = [];
    for (const [query, observations] of group.facts) {
      const factsSeen = new Set(observations.map(item => JSON.stringify([item.outcome, item.rank, item.cited])));
      const timestamps = new Set(observations.map(item => item.observedAt));
      const outcome = observations[0].outcome;
      const known = factsSeen.size === 1 && (outcome === 'present' || outcome === 'absent');
      facts.push({ query, outcome: known ? outcome : 'unknown',
        observedAt: factsSeen.size === 1 && timestamps.size === 1 ? observations[0].observedAt : null });
    }
    return { key, engine: group.engine, surface: group.surface, label: group.label, ...group.scope, facts,
      complete: !inputTruncated && !groupsTruncated && facts.length <= MAX_EVIDENCE_ROWS };
  });
}

/** Derive confirmed appearances within captured surfaces, never broad online absence. */
export function deriveSearchMetrics(rawAeo: unknown): { groups: SearchMetric[]; omittedGroups: number } {
  const { facts, identities, truncated } = readRuns(rawAeo);
  const groups = new Map<string, SearchMetric>();
  for (const observation of facts) {
      if (!groups.has(observation.groupKey)) {
        groups.set(observation.groupKey, {
          engine: observation.engine, queryType: observation.queryType,
          context: observation.context, surface: observation.surface,
          numerator: 0, denominator: 0, state: 'unavailable', coverage: coverage(truncated), observations: [],
        });
      }
      groups.get(observation.groupKey)!.coverage.inspected++;
  }
  for (const entries of identities.values()) {
    const affected = new Map<string, Observation[]>();
    for (const observation of entries.flat()) {
      const rows = affected.get(observation.groupKey) ?? [];
      rows.push(observation);
      affected.set(observation.groupKey, rows);
    }
    for (const [key, rows] of affected) {
      const group = groups.get(key)!;
      group.coverage.duplicates += rows.length - 1;
      const row = rows[0].row;
      if (row.outcome === 'present' || row.outcome === 'absent') {
        group.denominator++;
        if (row.outcome === 'present') group.numerator++;
        group.state = 'measured';
      } else group.coverage.excluded[row.outcome]++;
      if (group.observations.length < MAX_EVIDENCE_ROWS) group.observations.push(row);
      else group.coverage.evidenceTruncated = true;
    }
  }
  return {
    groups: [...groups.values()].slice(0, MAX_SEARCH_GROUPS),
    omittedGroups: Math.max(0, groups.size - MAX_SEARCH_GROUPS),
  };
}
