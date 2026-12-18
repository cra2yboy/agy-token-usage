import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type PricingConfig,
  type ModelRate,
  computeCostUsd,
  resolveModelRate,
} from './pricing.js';

export type ProductSource = 'antigravity' | 'antigravity-cli' | 'antigravity-ide';
export type SourceFilter = 'all' | ProductSource;
export type RangeFilter = 'today' | '7d' | '30d' | 'all';
export type GroupByMode = 'root' | 'flat';

export interface UsageStep {
  stepIndex: number;
  createdAt: string;
  timestampMs: number;
  dateKey: string; // Local YYYY-MM-DD
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

interface ParsedTranscript {
  conversationId: string;
  source: ProductSource;
  filePath: string;
  mtimeMs: number;
  size: number;
  title: string;
  subagentLabel: string;
  isUserInitiated: boolean;
  /** Parent conversation ID parsed from first SYSTEM_MESSAGE sender=<uuid> */
  senderParentId: string | null;
  steps: UsageStep[];
  firstTimestampMs: number;
  lastTimestampMs: number;
}

export interface ConversationRow {
  /** Root conversation ID (in 'root' mode) or individual conversation ID (in 'flat' mode) */
  conversationId: string;
  rootConversationId: string;
  source: ProductSource;
  title: string;
  isSubagent: boolean;
  /** Number of child/subagent transcripts rolled up into this row (0 in flat mode or single chats) */
  subagentCount: number;
  /** Number of active transcripts (main + subagents) with usage in the selected range */
  activeSessions: number;
  models: string[];
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  costUsd: number;
  firstAt: string;
  lastAt: string;
  lastTimestampMs: number;
}

export interface ModelRow {
  model: string;
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  costUsd: number;
  rate: ModelRate;
  rateSource: 'custom' | 'preset' | 'default';
  rateLabel: string;
}

export interface DailyPoint {
  date: string; // YYYY-MM-DD (local)
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface UsageReport {
  generatedAt: string;
  range: RangeFilter;
  source: SourceFilter;
  groupBy: GroupByMode;
  search: string;
  totals: {
    /** Number of top-level big conversations in range */
    conversations: number;
    /** Number of total transcripts (main + subagents) in range */
    totalSessions: number;
    /** Number of subagent transcripts in range */
    subagentSessions: number;
    calls: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
  };
  sourceCounts: Record<ProductSource, number>;
  daily: DailyPoint[];
  models: ModelRow[];
  allDiscoveredModels: Array<{
    model: string;
    rate: ModelRate;
    rateSource: 'custom' | 'preset' | 'default';
    rateLabel: string;
  }>;
  conversations: ConversationRow[];
  totalConversationsInRange: number;
  pricing: PricingConfig;
}

export interface ChildSessionSummary {
  conversationId: string;
  parentConversationId: string | null;
  isMain: boolean;
  title: string;
  models: string[];
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  costUsd: number;
  lastAt: string;
  lastTimestampMs: number;
}

export interface GroupDetail {
  mode: 'group';
  rootConversationId: string;
  source: ProductSource;
  title: string;
  range: RangeFilter;
  totals: {
    sessions: number;
    subagentCount: number;
    calls: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
    mainCostUsd: number;
    subagentCostUsd: number;
    mainTokens: number;
    subagentTokens: number;
  };
  models: Array<{
    model: string;
    calls: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
  }>;
  sessions: ChildSessionSummary[];
  /** Direct steps when there is only 1 session (no subagents) */
  steps?: Array<UsageStep & { totalTokens: number; costUsd: number }>;
  pricing: PricingConfig;
}

export interface SessionDetail {
  mode: 'session';
  conversationId: string;
  source: ProductSource;
  title: string;
  range: RangeFilter;
  totals: {
    calls: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
  };
  steps: Array<
    UsageStep & {
      totalTokens: number;
      costUsd: number;
    }
  >;
  pricing: PricingConfig;
}

const PRODUCT_SOURCES: Array<{ id: ProductSource; dirName: string }> = [
  { id: 'antigravity', dirName: 'antigravity' },
  { id: 'antigravity-cli', dirName: 'antigravity-cli' },
  { id: 'antigravity-ide', dirName: 'antigravity-ide' },
];

const UUID_SENDER_RE =
  /sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

// In-memory caches
const transcriptCache = new Map<string, ParsedTranscript>();

function formatLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function cleanSnippet(text: string, maxLen = 72): string {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}

function extractTitleFromUserInput(content: string): string {
  let text = content;
  const match = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (match && match[1]) {
    text = match[1];
  } else {
    text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
    text = text.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '');
  }
  return cleanSnippet(text, 72);
}

function extractSubagentLabelFromSystemMessage(content: string): string {
  const contentIdx = content.indexOf('content=');
  let body = contentIdx !== -1 ? content.slice(contentIdx + 'content='.length) : content;
  body = body.replace(/<\/SYSTEM_MESSAGE>[\s\S]*$/i, '').trim();
  // Take first non-empty line for clean readable role/task summary
  const firstLine = body.split(/\r?\n/).find((l) => l.trim().length > 0) ?? body;
  return cleanSnippet(firstLine, 76);
}

function parseTranscriptFile(
  filePath: string,
  conversationId: string,
  source: ProductSource,
  mtimeMs: number,
  size: number
): ParsedTranscript {
  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached;
  }

  let title = '';
  let subagentLabel = '';
  let isUserInitiated = false;
  let senderParentId: string | null = null;
  const steps: UsageStep[] = [];
  let firstTimestampMs = 0;
  let lastTimestampMs = 0;

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    let start = 0;
    let lineNo = 0;
    const len = raw.length;
    while (start < len) {
      let end = raw.indexOf('\n', start);
      if (end === -1) end = len;
      const line = raw.slice(start, end);
      start = end + 1;
      lineNo += 1;

      if (line.length < 2) continue;

      // Inspect first few lines for parent sender=<uuid> and subagent label
      if (lineNo <= 5 && (!senderParentId || !subagentLabel) && line.includes('"SYSTEM_MESSAGE"')) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj.type === 'SYSTEM_MESSAGE' && typeof obj.content === 'string') {
            if (!senderParentId) {
              const m = obj.content.match(UUID_SENDER_RE);
              if (m && m[1] && m[1].toLowerCase() !== conversationId.toLowerCase()) {
                senderParentId = m[1];
              }
            }
            if (!subagentLabel) {
              subagentLabel = extractSubagentLabelFromSystemMessage(obj.content);
            }
          }
        } catch {
          // ignore malformed line
        }
      }

      // Fast-path filter before JSON.parse to skip huge GENERIC tool-output lines
      const maybePlanner = line.includes('"PLANNER_RESPONSE"');
      const maybeUser = !title && line.includes('"USER_INPUT"');
      if (!maybePlanner && !maybeUser) continue;

      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (maybeUser && obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
        isUserInitiated = true;
        const extracted = extractTitleFromUserInput(obj.content);
        if (extracted) {
          title = extracted;
        }
        continue;
      }

      if (maybePlanner && obj.type === 'PLANNER_RESPONSE') {
        const inputTokens = Number(obj.input_tokens ?? 0);
        const cacheReadTokens = Number(obj.cache_read_tokens ?? 0);
        const outputTokens = Number(obj.output_tokens ?? 0);
        const safeInput = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0;
        const safeCache = Number.isFinite(cacheReadTokens) && cacheReadTokens > 0 ? cacheReadTokens : 0;
        const safeOutput = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0;
        if (safeInput === 0 && safeCache === 0 && safeOutput === 0) continue;

        const createdAt =
          typeof obj.created_at === 'string' ? obj.created_at : new Date(mtimeMs).toISOString();
        const parsedTs = Date.parse(createdAt);
        const timestampMs = Number.isFinite(parsedTs) ? parsedTs : mtimeMs;
        const model =
          typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : 'unknown';
        const stepIndex = typeof obj.step_index === 'number' ? obj.step_index : steps.length;

        steps.push({
          stepIndex,
          createdAt: new Date(timestampMs).toISOString(),
          timestampMs,
          dateKey: formatLocalDateKey(timestampMs),
          model,
          inputTokens: safeInput,
          cacheReadTokens: safeCache,
          outputTokens: safeOutput,
        });

        if (firstTimestampMs === 0 || timestampMs < firstTimestampMs) {
          firstTimestampMs = timestampMs;
        }
        if (timestampMs > lastTimestampMs) {
          lastTimestampMs = timestampMs;
        }
      }
    }
  } catch {
    // Ignore unreadable or partially written file
  }

  const fallbackTitle = title || subagentLabel || `会话 ${conversationId.slice(0, 8)}`;
  const parsed: ParsedTranscript = {
    conversationId,
    source,
    filePath,
    mtimeMs,
    size,
    title: fallbackTitle,
    subagentLabel: subagentLabel || title || `子代理 ${conversationId.slice(0, 8)}`,
    isUserInitiated,
    senderParentId,
    steps,
    firstTimestampMs: firstTimestampMs || mtimeMs,
    lastTimestampMs: lastTimestampMs || mtimeMs,
  };

  transcriptCache.set(filePath, parsed);
  return parsed;
}

function discoverTranscriptFiles(geminiHome: string): Array<{
  conversationId: string;
  source: ProductSource;
  filePath: string;
  mtimeMs: number;
  size: number;
}> {
  const results: Array<{
    conversationId: string;
    source: ProductSource;
    filePath: string;
    mtimeMs: number;
    size: number;
  }> = [];

  for (const prod of PRODUCT_SOURCES) {
    const brainDir = path.join(geminiHome, prod.dirName, 'brain');
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'scratch') continue;

      const convDir = path.join(brainDir, entry.name);
      const candidates = [
        path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl'),
        path.join(convDir, 'transcript.jsonl'),
      ];

      for (const candidate of candidates) {
        try {
          const stat = fs.lstatSync(candidate);
          if (stat.isFile() && stat.size > 0) {
            results.push({
              conversationId: entry.name,
              source: prod.id,
              filePath: candidate,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
            });
            break;
          }
        } catch {
          // try next candidate
        }
      }
    }
  }

  return results;
}

export function scanAllTranscripts(geminiHome = path.join(os.homedir(), '.gemini')): ParsedTranscript[] {
  const files = discoverTranscriptFiles(geminiHome);
  const activePaths = new Set(files.map((f) => f.filePath));
  for (const cachedPath of transcriptCache.keys()) {
    if (!activePaths.has(cachedPath)) {
      transcriptCache.delete(cachedPath);
    }
  }

  const parsed: ParsedTranscript[] = [];
  for (const f of files) {
    const item = parseTranscriptFile(f.filePath, f.conversationId, f.source, f.mtimeMs, f.size);
    if (item.steps.length > 0) {
      parsed.push(item);
    }
  }
  return parsed;
}

interface HierarchyMap {
  rootOf: Map<string, string>;
  parentOf: Map<string, string | null>;
  titleOf: Map<string, string>;
}

// Resolve nested agents from transcript sender links. No local service or account required.
function buildHierarchy(transcripts: ParsedTranscript[]): HierarchyMap {
  const parentOf = new Map(transcripts.map(t => [t.conversationId, t.senderParentId]));
  const titleOf = new Map(transcripts.map(t => [t.conversationId, t.title]));
  const rootOf = new Map<string, string>();
  for (const t of transcripts) {
    let id = t.conversationId;
    const chain = new Set<string>();
    while (!rootOf.has(id) && !chain.has(id)) {
      chain.add(id);
      const parent = parentOf.get(id);
      if (!parent) break;
      id = parent;
    }
    const root = rootOf.get(id) ?? id;
    for (const node of chain) rootOf.set(node, root);
  }
  return { rootOf, parentOf, titleOf };
}

function getRangeCutoffMs(range: RangeFilter, now: Date): number {
  if (range === 'all') return 0;
  const offset = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime();
}

function generateDateAxis(range: RangeFilter, now: Date, existingKeys: string[]): string[] {
  if (range === 'today') {
    return [formatLocalDateKey(now.getTime())];
  }
  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30;
    const keys: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      keys.push(formatLocalDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime()));
    }
    return keys;
  }
  return Array.from(new Set(existingKeys)).sort();
}

export async function buildUsageReport(options: {
  geminiHome?: string;
  pricing: PricingConfig;
  range?: RangeFilter;
  source?: SourceFilter;
  groupBy?: GroupByMode;
  search?: string;
  limit?: number;
}): Promise<UsageReport> {
  const range: RangeFilter = options.range ?? '7d';
  const source: SourceFilter = options.source ?? 'all';
  const groupBy: GroupByMode = options.groupBy ?? 'root';
  const search = (options.search ?? '').trim();
  const searchLower = search.toLowerCase();
  const limit = Math.max(1, Math.min(options.limit ?? 100, 300));
  const now = new Date();
  const cutoffMs = getRangeCutoffMs(range, now);

  const transcripts = scanAllTranscripts(options.geminiHome);
  const hierarchy = buildHierarchy(transcripts);

  // Track all discovered models & source counts (counting top-level roots per source)
  const discoveredModelSet = new Set<string>();
  const sourceRootSets: Record<ProductSource, Set<string>> = {
    antigravity: new Set(),
    'antigravity-cli': new Set(),
    'antigravity-ide': new Set(),
  };

  for (const t of transcripts) {
    const rootId = hierarchy.rootOf.get(t.conversationId) ?? t.conversationId;
    sourceRootSets[t.source].add(rootId);
    for (const step of t.steps) {
      discoveredModelSet.add(step.model);
    }
  }

  const sourceCounts: Record<ProductSource, number> = {
    antigravity: sourceRootSets.antigravity.size,
    'antigravity-cli': sourceRootSets['antigravity-cli'].size,
    'antigravity-ide': sourceRootSets['antigravity-ide'].size,
  };

  // Per-transcript metrics inside [cutoffMs, now] and matching source
  interface TranscriptAgg {
    transcript: ParsedTranscript;
    rootId: string;
    isSubagent: boolean;
    title: string;
    steps: UsageStep[];
    calls: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    costUsd: number;
    firstMs: number;
    lastMs: number;
    models: Set<string>;
  }

  const activeTranscripts: TranscriptAgg[] = [];
  for (const t of transcripts) {
    if (source !== 'all' && t.source !== source) continue;
    const matchingSteps = cutoffMs > 0 ? t.steps.filter((s) => s.timestampMs >= cutoffMs) : t.steps;
    if (matchingSteps.length === 0) continue;

    const rootId = hierarchy.rootOf.get(t.conversationId) ?? t.conversationId;
    const isSubagent = rootId !== t.conversationId;
    const title = hierarchy.titleOf.get(t.conversationId) ?? t.title;

    let calls = 0;
    let inputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    let firstMs = Infinity;
    let lastMs = 0;
    const models = new Set<string>();

    for (const step of matchingSteps) {
      const resolved = resolveModelRate(step.model, options.pricing);
      const stepCostUsd = computeCostUsd(
        step.inputTokens,
        step.cacheReadTokens,
        step.outputTokens,
        resolved.rate
      );
      calls += 1;
      inputTokens += step.inputTokens;
      cacheReadTokens += step.cacheReadTokens;
      outputTokens += step.outputTokens;
      costUsd += stepCostUsd;
      models.add(step.model);
      if (step.timestampMs < firstMs) firstMs = step.timestampMs;
      if (step.timestampMs > lastMs) lastMs = step.timestampMs;
    }

    activeTranscripts.push({
      transcript: t,
      rootId,
      isSubagent,
      title,
      steps: matchingSteps,
      calls,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      costUsd,
      firstMs,
      lastMs,
      models,
    });
  }

  // Group into big conversations (root) or flat rows, applying search filter cleanly
  const selectedTranscripts: TranscriptAgg[] = [];
  const convRows: ConversationRow[] = [];

  if (groupBy === 'root') {
    const groups = new Map<string, TranscriptAgg[]>();
    for (const agg of activeTranscripts) {
      const key = `${agg.transcript.source}:${agg.rootId}`;
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
      }
      list.push(agg);
    }

    for (const list of groups.values()) {
      const rootId = list[0].rootId;
      const prodSource = list[0].transcript.source;
      const rootTitle =
        hierarchy.titleOf.get(rootId) ??
        list.find((x) => !x.isSubagent)?.title ??
        list[0].title;

      if (searchLower) {
        const matchRootTitle = rootTitle.toLowerCase().includes(searchLower);
        const matchRootId = rootId.toLowerCase().includes(searchLower);
        const matchChild = list.some(
          (x) =>
            x.title.toLowerCase().includes(searchLower) ||
            x.transcript.conversationId.toLowerCase().includes(searchLower) ||
            Array.from(x.models).some((m) => m.toLowerCase().includes(searchLower))
        );
        if (!matchRootTitle && !matchRootId && !matchChild) continue;
      }

      let gCalls = 0;
      let gInput = 0;
      let gCache = 0;
      let gOutput = 0;
      let gCostUsd = 0;
      let gFirstMs = Infinity;
      let gLastMs = 0;
      let subagentCount = 0;
      const gModels = new Set<string>();

      for (const agg of list) {
        selectedTranscripts.push(agg);
        gCalls += agg.calls;
        gInput += agg.inputTokens;
        gCache += agg.cacheReadTokens;
        gOutput += agg.outputTokens;
        gCostUsd += agg.costUsd;
        if (agg.isSubagent) subagentCount += 1;
        if (agg.firstMs < gFirstMs) gFirstMs = agg.firstMs;
        if (agg.lastMs > gLastMs) gLastMs = agg.lastMs;
        for (const m of agg.models) gModels.add(m);
      }

      const gPrompt = gInput + gCache;
      convRows.push({
        conversationId: rootId,
        rootConversationId: rootId,
        source: prodSource,
        title: rootTitle,
        isSubagent: false,
        subagentCount,
        activeSessions: list.length,
        models: Array.from(gModels),
        calls: gCalls,
        inputTokens: gInput,
        cacheReadTokens: gCache,
        outputTokens: gOutput,
        totalTokens: gInput + gCache + gOutput,
        cacheHitRate: gPrompt > 0 ? gCache / gPrompt : 0,
        costUsd: gCostUsd,
        firstAt: new Date(gFirstMs).toISOString(),
        lastAt: new Date(gLastMs).toISOString(),
        lastTimestampMs: gLastMs,
      });
    }
  } else {
    for (const agg of activeTranscripts) {
      const label = agg.isSubagent ? agg.transcript.subagentLabel : agg.title;
      const rootTitle = hierarchy.titleOf.get(agg.rootId) ?? '';
      if (searchLower) {
        const ok =
          label.toLowerCase().includes(searchLower) ||
          rootTitle.toLowerCase().includes(searchLower) ||
          agg.transcript.conversationId.toLowerCase().includes(searchLower) ||
          Array.from(agg.models).some((m) => m.toLowerCase().includes(searchLower));
        if (!ok) continue;
      }
      selectedTranscripts.push(agg);
      const cPrompt = agg.inputTokens + agg.cacheReadTokens;
      convRows.push({
        conversationId: agg.transcript.conversationId,
        rootConversationId: agg.rootId,
        source: agg.transcript.source,
        title: label,
        isSubagent: agg.isSubagent,
        subagentCount: 0,
        activeSessions: 1,
        models: Array.from(agg.models),
        calls: agg.calls,
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        outputTokens: agg.outputTokens,
        totalTokens: agg.inputTokens + agg.cacheReadTokens + agg.outputTokens,
        cacheHitRate: cPrompt > 0 ? agg.cacheReadTokens / cPrompt : 0,
        costUsd: agg.costUsd,
        firstAt: new Date(agg.firstMs).toISOString(),
        lastAt: new Date(agg.lastMs).toISOString(),
        lastTimestampMs: agg.lastMs,
      });
    }
  }

  // Aggregate KPI totals, daily points, and model table over selectedTranscripts
  let totalCalls = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalCostUsd = 0;
  let subagentSessions = 0;
  const distinctRootsInRange = new Set<string>();

  const dailyMap = new Map<string, DailyPoint>();
  const modelMap = new Map<
    string,
    {
      calls: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      costUsd: number;
    }
  >();

  for (const agg of selectedTranscripts) {
    distinctRootsInRange.add(`${agg.transcript.source}:${agg.rootId}`);
    if (agg.isSubagent) subagentSessions += 1;

    for (const step of agg.steps) {
      const resolved = resolveModelRate(step.model, options.pricing);
      const stepCostUsd = computeCostUsd(
        step.inputTokens,
        step.cacheReadTokens,
        step.outputTokens,
        resolved.rate
      );

      totalCalls += 1;
      totalInput += step.inputTokens;
      totalCacheRead += step.cacheReadTokens;
      totalOutput += step.outputTokens;
      totalCostUsd += stepCostUsd;

      let dp = dailyMap.get(step.dateKey);
      if (!dp) {
        dp = {
          date: step.dateKey,
          calls: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: 0,
        };
        dailyMap.set(step.dateKey, dp);
      }
      dp.calls += 1;
      dp.inputTokens += step.inputTokens;
      dp.cacheReadTokens += step.cacheReadTokens;
      dp.outputTokens += step.outputTokens;
      dp.totalTokens += step.inputTokens + step.cacheReadTokens + step.outputTokens;
      dp.costUsd += stepCostUsd;

      let mb = modelMap.get(step.model);
      if (!mb) {
        mb = { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0 };
        modelMap.set(step.model, mb);
      }
      mb.calls += 1;
      mb.inputTokens += step.inputTokens;
      mb.cacheReadTokens += step.cacheReadTokens;
      mb.outputTokens += step.outputTokens;
      mb.costUsd += stepCostUsd;
    }
  }

  convRows.sort((a, b) => b.lastTimestampMs - a.lastTimestampMs);

  const dateKeys = generateDateAxis(range, now, Array.from(dailyMap.keys()));
  const daily: DailyPoint[] = dateKeys.map(
    (date) =>
      dailyMap.get(date) ?? {
        date,
        calls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      }
  );

  const models: ModelRow[] = Array.from(modelMap.entries())
    .map(([model, agg]) => {
      const resolved = resolveModelRate(model, options.pricing);
      const promptTotal = agg.inputTokens + agg.cacheReadTokens;
      return {
        model,
        calls: agg.calls,
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        outputTokens: agg.outputTokens,
        totalTokens: agg.inputTokens + agg.cacheReadTokens + agg.outputTokens,
        cacheHitRate: promptTotal > 0 ? agg.cacheReadTokens / promptTotal : 0,
        costUsd: agg.costUsd,
        rate: resolved.rate,
        rateSource: resolved.source,
        rateLabel: resolved.label,
      };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  for (const customModel of Object.keys(options.pricing.models)) {
    discoveredModelSet.add(customModel);
  }
  const allDiscoveredModels = Array.from(discoveredModelSet)
    .sort((a, b) => a.localeCompare(b))
    .map((model) => {
      const resolved = resolveModelRate(model, options.pricing);
      return {
        model,
        rate: resolved.rate,
        rateSource: resolved.source,
        rateLabel: resolved.label,
      };
    });

  const totalPrompt = totalInput + totalCacheRead;
  return {
    generatedAt: now.toISOString(),
    range,
    source,
    groupBy,
    search,
    totals: {
      conversations: distinctRootsInRange.size,
      totalSessions: selectedTranscripts.length,
      subagentSessions,
      calls: totalCalls,
      inputTokens: totalInput,
      cacheReadTokens: totalCacheRead,
      outputTokens: totalOutput,
      totalTokens: totalInput + totalCacheRead + totalOutput,
      cacheHitRate: totalPrompt > 0 ? totalCacheRead / totalPrompt : 0,
      costUsd: totalCostUsd,
    },
    sourceCounts,
    daily,
    models,
    allDiscoveredModels,
    conversations: convRows.slice(0, limit),
    totalConversationsInRange: convRows.length,
    pricing: options.pricing,
  };
}

export async function getGroupDetail(options: {
  geminiHome?: string;
  pricing: PricingConfig;
  rootConversationId: string;
  source?: ProductSource;
  range?: RangeFilter;
}): Promise<GroupDetail | null> {
  const range: RangeFilter = options.range ?? '7d';
  const cutoffMs = getRangeCutoffMs(range, new Date());

  const transcripts = scanAllTranscripts(options.geminiHome);
  const hierarchy = buildHierarchy(transcripts);

  const members = transcripts.filter((t) => {
    if (options.source && t.source !== options.source) return false;
    const r = hierarchy.rootOf.get(t.conversationId) ?? t.conversationId;
    return r === options.rootConversationId;
  });

  if (members.length === 0) return null;

  const prodSource = members[0].source;
  const rootTitle =
    hierarchy.titleOf.get(options.rootConversationId) ??
    members.find((m) => m.conversationId === options.rootConversationId)?.title ??
    members[0].title;

  let calls = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let mainCostUsd = 0;
  let subagentCostUsd = 0;
  let mainTokens = 0;
  let subagentTokens = 0;
  let subagentCount = 0;

  const modelMap = new Map<
    string,
    {
      calls: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      costUsd: number;
    }
  >();

  const sessions: ChildSessionSummary[] = [];
  let singleSessionSteps: Array<UsageStep & { totalTokens: number; costUsd: number }> | undefined;

  for (const m of members) {
    const matchingSteps = cutoffMs > 0 ? m.steps.filter((s) => s.timestampMs >= cutoffMs) : m.steps;
    if (matchingSteps.length === 0) continue;

    const isMain = m.conversationId === options.rootConversationId;
    if (!isMain) subagentCount += 1;

    let sInput = 0;
    let sCache = 0;
    let sOutput = 0;
    let sCost = 0;
    let sLastMs = 0;
    const sModels = new Set<string>();
    const detailedSteps: Array<UsageStep & { totalTokens: number; costUsd: number }> = [];

    for (const s of matchingSteps) {
      const resolved = resolveModelRate(s.model, options.pricing);
      const stepCost = computeCostUsd(s.inputTokens, s.cacheReadTokens, s.outputTokens, resolved.rate);
      sInput += s.inputTokens;
      sCache += s.cacheReadTokens;
      sOutput += s.outputTokens;
      sCost += stepCost;
      sModels.add(s.model);
      if (s.timestampMs > sLastMs) sLastMs = s.timestampMs;

      if (members.length === 1) {
        detailedSteps.push({
          ...s,
          totalTokens: s.inputTokens + s.cacheReadTokens + s.outputTokens,
          costUsd: stepCost,
        });
      }

      let mb = modelMap.get(s.model);
      if (!mb) {
        mb = { calls: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0 };
        modelMap.set(s.model, mb);
      }
      mb.calls += 1;
      mb.inputTokens += s.inputTokens;
      mb.cacheReadTokens += s.cacheReadTokens;
      mb.outputTokens += s.outputTokens;
      mb.costUsd += stepCost;
    }

    const sTotal = sInput + sCache + sOutput;
    const sPrompt = sInput + sCache;

    calls += matchingSteps.length;
    inputTokens += sInput;
    cacheReadTokens += sCache;
    outputTokens += sOutput;
    costUsd += sCost;
    if (isMain) {
      mainCostUsd += sCost;
      mainTokens += sTotal;
    } else {
      subagentCostUsd += sCost;
      subagentTokens += sTotal;
    }

    if (members.length === 1) {
      singleSessionSteps = detailedSteps;
    }

    sessions.push({
      conversationId: m.conversationId,
      parentConversationId: hierarchy.parentOf.get(m.conversationId) ?? null,
      isMain,
      title: isMain ? `主对话 · ${rootTitle}` : m.subagentLabel,
      models: Array.from(sModels),
      calls: matchingSteps.length,
      inputTokens: sInput,
      cacheReadTokens: sCache,
      outputTokens: sOutput,
      totalTokens: sTotal,
      cacheHitRate: sPrompt > 0 ? sCache / sPrompt : 0,
      costUsd: sCost,
      lastAt: new Date(sLastMs).toISOString(),
      lastTimestampMs: sLastMs,
    });
  }

  if (sessions.length === 0) return null;

  // Put main conversation first, then sort subagents by cost descending
  sessions.sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    return b.costUsd - a.costUsd || b.totalTokens - a.totalTokens;
  });

  const models = Array.from(modelMap.entries())
    .map(([model, agg]) => ({
      model,
      calls: agg.calls,
      inputTokens: agg.inputTokens,
      cacheReadTokens: agg.cacheReadTokens,
      outputTokens: agg.outputTokens,
      totalTokens: agg.inputTokens + agg.cacheReadTokens + agg.outputTokens,
      costUsd: agg.costUsd,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const promptTotal = inputTokens + cacheReadTokens;
  return {
    mode: 'group',
    rootConversationId: options.rootConversationId,
    source: prodSource,
    title: rootTitle,
    range,
    totals: {
      sessions: sessions.length,
      subagentCount,
      calls,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalTokens: inputTokens + cacheReadTokens + outputTokens,
      cacheHitRate: promptTotal > 0 ? cacheReadTokens / promptTotal : 0,
      costUsd,
      mainCostUsd,
      subagentCostUsd,
      mainTokens,
      subagentTokens,
    },
    models,
    sessions,
    steps: sessions.length === 1 ? singleSessionSteps : undefined,
    pricing: options.pricing,
  };
}

export async function getConversationDetail(options: {
  geminiHome?: string;
  pricing: PricingConfig;
  conversationId: string;
  source?: ProductSource;
  range?: RangeFilter;
}): Promise<SessionDetail | null> {
  const range: RangeFilter = options.range ?? '7d';
  const cutoffMs = getRangeCutoffMs(range, new Date());

  const transcripts = scanAllTranscripts(options.geminiHome);
  const found = transcripts.find(
    (t) =>
      t.conversationId === options.conversationId &&
      (!options.source || t.source === options.source)
  );
  if (!found) return null;

  const matchingSteps = cutoffMs > 0 ? found.steps.filter((s) => s.timestampMs >= cutoffMs) : found.steps;

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  const steps = matchingSteps.map((s) => {
    const resolved = resolveModelRate(s.model, options.pricing);
    const stepCostUsd = computeCostUsd(
      s.inputTokens,
      s.cacheReadTokens,
      s.outputTokens,
      resolved.rate
    );
    inputTokens += s.inputTokens;
    cacheReadTokens += s.cacheReadTokens;
    outputTokens += s.outputTokens;
    costUsd += stepCostUsd;
    return {
      ...s,
      totalTokens: s.inputTokens + s.cacheReadTokens + s.outputTokens,
      costUsd: stepCostUsd,
    };
  });

  const title = found.isUserInitiated ? found.title : found.subagentLabel;
  const promptTotal = inputTokens + cacheReadTokens;
  return {
    mode: 'session',
    conversationId: found.conversationId,
    source: found.source,
    title,
    range,
    totals: {
      calls: steps.length,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalTokens: inputTokens + cacheReadTokens + outputTokens,
      cacheHitRate: promptTotal > 0 ? cacheReadTokens / promptTotal : 0,
      costUsd,
    },
    steps,
    pricing: options.pricing,
  };
}
