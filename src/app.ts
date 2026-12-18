import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { PricingConfig, ModelRate } from './pricing.js';
import type {
  GroupByMode,
  GroupDetail,
  ProductSource,
  RangeFilter,
  SessionDetail,
  SourceFilter,
  UsageReport,
} from './scanner.js';

interface UiState {
  report: UsageReport | null;
  loading: boolean;
  error: string | null;
  range: RangeFilter;
  source: SourceFilter;
  groupBy: GroupByMode;
  search: string;
  sortBy: 'recent' | 'cost' | 'tokens' | 'calls';
  chartMode: 'tokens' | 'cost';
  hoveredDate: string | null;
  view: 'dashboard' | 'settings';
  /** Currently expanded top-level row ID (rootId in root mode, sessionId in flat mode) */
  expandedConvId: string | null;
  /** Currently expanded child session ID inside a GroupDetail drawer */
  expandedSubId: string | null;
  /** Whether to show all subagents when > 25 */
  showAllSubsFor: Record<string, boolean>;
  groupDetailCache: Record<string, GroupDetail | 'loading' | 'error'>;
  sessionDetailCache: Record<string, SessionDetail | 'loading' | 'error'>;
  savingPricing: boolean;
  // Draft state for pricing editor
  draftCurrency: 'CNY' | 'USD';
  draftUsdToCny: string;
  draftDefault: { input: string; cacheRead: string; output: string };
  draftModels: Array<{
    model: string;
    input: string;
    cacheRead: string;
    output: string;
    isCustom: boolean;
    rateLabel: string;
  }>;
  newModelName: string;
}

const state: UiState = {
  report: null,
  loading: true,
  error: null,
  range: '7d',
  source: 'all',
  groupBy: 'root',
  search: '',
  sortBy: 'recent',
  chartMode: 'tokens',
  hoveredDate: null,
  view: 'dashboard',
  expandedConvId: null,
  expandedSubId: null,
  showAllSubsFor: {},
  groupDetailCache: {},
  sessionDetailCache: {},
  savingPricing: false,
  draftCurrency: 'CNY',
  draftUsdToCny: '7.25',
  draftDefault: { input: '1.25', cacheRead: '0.125', output: '10' },
  draftModels: [],
  newModelName: '',
};

const app = new App({ name: 'Token 消耗', version: '1.2.0' }, {});
const root = document.getElementById('app') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;
let toastTimer: number | null = null;
let searchTimer: number | null = null;

function showToast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('en-US');
}

function fmtExact(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtCost(costUsd: number, pricing: PricingConfig): string {
  const sym = pricing.currency === 'CNY' ? '¥' : '$';
  const v = pricing.currency === 'CNY' ? costUsd * pricing.usdToCny : costUsd;
  if (v === 0) return `${sym}0.00`;
  if (v < 0.01) return `${sym}${v.toFixed(4)}`;
  if (v < 10) return `${sym}${v.toFixed(3)}`;
  return `${sym}${v.toFixed(2)}`;
}

function fmtPct(ratio: number): string {
  return `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(1)}%`;
}

function fmtRelTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtStepTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mi}:${ss}`;
}

function sourceLabel(src: ProductSource): string {
  if (src === 'antigravity') return '桌面端';
  if (src === 'antigravity-cli') return 'CLI';
  return 'IDE';
}

function syncDraftFromReport(report: UsageReport) {
  state.draftCurrency = report.pricing.currency;
  state.draftUsdToCny = String(report.pricing.usdToCny);
  state.draftDefault = {
    input: String(report.pricing.defaultRate.input),
    cacheRead: String(report.pricing.defaultRate.cacheRead),
    output: String(report.pricing.defaultRate.output),
  };
  state.draftModels = report.allDiscoveredModels.map((m) => ({
    model: m.model,
    input: String(m.rate.input),
    cacheRead: String(m.rate.cacheRead),
    output: String(m.rate.output),
    isCustom: m.rateSource === 'custom',
    rateLabel: m.rateLabel,
  }));
}

function applyReport(report: UsageReport) {
  state.report = report;
  state.range = report.range;
  state.source = report.source;
  state.groupBy = report.groupBy ?? 'root';
  state.loading = false;
  state.error = null;
  state.expandedConvId = null;
  state.groupDetailCache = {};
  state.sessionDetailCache = {};
  state.expandedSubId = null;
  if (state.view !== 'settings') {
    syncDraftFromReport(report);
  }
  render();
}

async function fetchReport(overrides?: {
  range?: RangeFilter;
  source?: SourceFilter;
  groupBy?: GroupByMode;
  search?: string;
}) {
  const range = overrides?.range ?? state.range;
  const source = overrides?.source ?? state.source;
  const groupBy = overrides?.groupBy ?? state.groupBy;
  const search = overrides?.search ?? state.search;
  if (overrides?.groupBy && overrides.groupBy !== state.groupBy) {
    state.expandedConvId = null;
    state.expandedSubId = null;
  }
  state.range = range;
  state.source = source;
  state.groupBy = groupBy;
  state.search = search;
  state.loading = true;
  render();

  try {
    const res = await app.callServerTool({
      name: 'get_usage_report',
      arguments: { range, source, groupBy, search },
    });
    const sc = (res as { structuredContent?: UsageReport }).structuredContent;
    if (sc) {
      applyReport(sc);
    } else {
      state.loading = false;
      state.error = '服务器未返回有效报表数据';
      render();
    }
  } catch (err) {
    state.loading = false;
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function toggleCurrency(next: 'CNY' | 'USD') {
  if (!state.report || state.report.pricing.currency === next) return;
  try {
    const res = await app.callServerTool({
      name: 'save_pricing',
      arguments: {
        currency: next,
        range: state.range,
        source: state.source,
        groupBy: state.groupBy,
        search: state.search,
      },
    });
    const sc = (res as { structuredContent?: UsageReport }).structuredContent;
    if (sc) {
      applyReport(sc);
      syncDraftFromReport(sc);
    }
  } catch (err) {
    showToast(`切换币种失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function toggleConversation(convId: string, source: ProductSource) {
  if (state.expandedConvId === convId) {
    state.expandedConvId = null;
    state.expandedSubId = null;
    render();
    return;
  }
  state.expandedConvId = convId;
  state.expandedSubId = null;

  if (state.groupBy === 'root') {
    if (!state.groupDetailCache[convId]) {
      state.groupDetailCache[convId] = 'loading';
      render();
      try {
        const res = await app.callServerTool({
          name: 'get_conversation_detail',
          arguments: {
            conversationId: convId,
            source,
            mode: 'group',
            range: state.range,
          },
        });
        const sc = (res as { structuredContent?: GroupDetail }).structuredContent;
        state.groupDetailCache[convId] = sc ?? 'error';
      } catch {
        state.groupDetailCache[convId] = 'error';
      }
    }
  } else {
    if (!state.sessionDetailCache[convId]) {
      state.sessionDetailCache[convId] = 'loading';
      render();
      try {
        const res = await app.callServerTool({
          name: 'get_conversation_detail',
          arguments: {
            conversationId: convId,
            source,
            mode: 'session',
            range: state.range,
          },
        });
        const sc = (res as { structuredContent?: SessionDetail }).structuredContent;
        state.sessionDetailCache[convId] = sc ?? 'error';
      } catch {
        state.sessionDetailCache[convId] = 'error';
      }
    }
  }
  render();
}

async function toggleSubSession(sessionId: string, source: ProductSource) {
  if (state.expandedSubId === sessionId) {
    state.expandedSubId = null;
    render();
    return;
  }
  state.expandedSubId = sessionId;
  if (!state.sessionDetailCache[sessionId]) {
    state.sessionDetailCache[sessionId] = 'loading';
    render();
    try {
      const res = await app.callServerTool({
        name: 'get_conversation_detail',
        arguments: {
          conversationId: sessionId,
          source,
          mode: 'session',
          range: state.range,
        },
      });
      const sc = (res as { structuredContent?: SessionDetail }).structuredContent;
      state.sessionDetailCache[sessionId] = sc ?? 'error';
    } catch {
      state.sessionDetailCache[sessionId] = 'error';
    }
  }
  render();
}

async function handleSavePricing() {
  if (!state.report || state.savingPricing) return;
  state.savingPricing = true;
  render();

  const parseNum = (s: string, fb: number) => {
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : fb;
  };

  const models: Record<string, ModelRate> = {};
  for (const row of state.draftModels) {
    if (!row.isCustom) continue;
    const key = row.model.trim();
    if (!key) continue;
    models[key] = {
      input: parseNum(row.input, 0),
      cacheRead: parseNum(row.cacheRead, 0),
      output: parseNum(row.output, 0),
    };
  }

  try {
    const res = await app.callServerTool({
      name: 'save_pricing',
      arguments: {
        currency: state.draftCurrency,
        usdToCny: parseNum(state.draftUsdToCny, 7.25) || 7.25,
        defaultRate: {
          input: parseNum(state.draftDefault.input, 1.25),
          cacheRead: parseNum(state.draftDefault.cacheRead, 0.125),
          output: parseNum(state.draftDefault.output, 10),
        },
        models,
        range: state.range,
        source: state.source,
        groupBy: state.groupBy,
        search: state.search,
      },
    });
    const sc = (res as { structuredContent?: UsageReport }).structuredContent;
    state.savingPricing = false;
    if (sc) {
      state.view = 'dashboard';
      applyReport(sc);
      syncDraftFromReport(sc);
      showToast('单价配置已保存并重新计算');
    }
  } catch (err) {
    state.savingPricing = false;
    render();
    showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function handleResetPricing() {
  if (state.savingPricing) return;
  state.savingPricing = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'reset_pricing',
      arguments: {
        range: state.range,
        source: state.source,
        groupBy: state.groupBy,
        search: state.search,
      },
    });
    const sc = (res as { structuredContent?: UsageReport }).structuredContent;
    state.savingPricing = false;
    if (sc) {
      applyReport(sc);
      syncDraftFromReport(sc);
      showToast('已恢复内置默认参考单价');
    }
  } catch (err) {
    state.savingPricing = false;
    render();
    showToast(`重置失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function renderChart(report: UsageReport): string {
  const pts = report.daily;
  if (pts.length === 0) {
    return `<div class="empty">当前时间范围内暂无调用记录</div>`;
  }

  const mode = state.chartMode;
  const maxVal = Math.max(
    1e-9,
    ...pts.map((p) => (mode === 'tokens' ? p.totalTokens : p.costUsd))
  );

  const containerW =
    root.querySelector<HTMLElement>('.chart-wrap')?.clientWidth ||
    (root.clientWidth ? root.clientWidth - 60 : 680);
  const W = Math.max(300, Math.min(1140, Math.round(containerW)));
  const H = 176;
  const padL = 50;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const stepW = plotW / Math.max(pts.length, 1);
  const barW = Math.min(34, stepW * 0.68);

  const gridTicks = [0, 0.5, 1];
  const gridSvg = gridTicks
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      const val = maxVal * ratio;
      const label =
        mode === 'tokens' ? fmtTokens(Math.round(val)) : fmtCost(val, report.pricing);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
              stroke="var(--border)" stroke-dasharray="${ratio === 0 ? 'none' : '3 3'}" stroke-width="1"/>
        <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end"
              fill="var(--fg-3)" font-size="10">${esc(label)}</text>
      `;
    })
    .join('');

  const labelEvery = Math.max(1, Math.ceil(46 / stepW));

  const barsSvg = pts
    .map((p, idx) => {
      const cx = padL + stepW * idx + stepW / 2;
      const x = cx - barW / 2;
      let stackSvg = '';

      if (mode === 'tokens') {
        const totalH = (p.totalTokens / maxVal) * plotH;
        const cacheH = p.totalTokens > 0 ? (p.cacheReadTokens / p.totalTokens) * totalH : 0;
        const inputH = p.totalTokens > 0 ? (p.inputTokens / p.totalTokens) * totalH : 0;
        const outputH = Math.max(0, totalH - cacheH - inputH);

        let curY = padT + plotH;
        if (cacheH > 0.3) {
          curY -= cacheH;
          stackSvg += `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${barW.toFixed(1)}" height="${cacheH.toFixed(1)}" fill="var(--cache)" rx="1.5"/>`;
        }
        if (inputH > 0.3) {
          curY -= inputH;
          stackSvg += `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${barW.toFixed(1)}" height="${inputH.toFixed(1)}" fill="var(--accent)" rx="1.5"/>`;
        }
        if (outputH > 0.3) {
          curY -= outputH;
          stackSvg += `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${barW.toFixed(1)}" height="${outputH.toFixed(1)}" fill="var(--output)" rx="1.5"/>`;
        }
      } else {
        const h = (p.costUsd / maxVal) * plotH;
        const y = padT + plotH - h;
        if (h > 0.3) {
          stackSvg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="var(--accent)" rx="2.5"/>`;
        }
      }

      const showTick = idx % labelEvery === 0 || idx === pts.length - 1;
      const shortDate = p.date.slice(5);
      const tickSvg = showTick
        ? `<text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--fg-3)" font-size="10">${esc(shortDate)}</text>`
        : '';

      return `
        <g class="chart-bar-group" data-date="${esc(p.date)}">
          <rect class="bar-hl" x="${(padL + stepW * idx).toFixed(1)}" y="${padT}" width="${stepW.toFixed(1)}" height="${plotH}" rx="3"/>
          ${stackSvg}
          ${tickSvg}
        </g>
      `;
    })
    .join('');

  const activePoint =
    (state.hoveredDate ? pts.find((p) => p.date === state.hoveredDate) : null) ??
    pts[pts.length - 1];

  const hoverHtml = activePoint
    ? `<span class="chart-hover-bar num">
         <strong>${esc(activePoint.date)}</strong>
         <span>${activePoint.calls} 次</span>
         <span>总 ${fmtTokens(activePoint.totalTokens)}</span>
         <span>缓存 ${fmtTokens(activePoint.cacheReadTokens)}</span>
         <span>输出 ${fmtTokens(activePoint.outputTokens)}</span>
         <strong>${esc(fmtCost(activePoint.costUsd, report.pricing))}</strong>
       </span>`
    : '';

  return `
    <div class="chart-legend">
      ${
        mode === 'tokens'
          ? `
        <span class="legend-item"><i class="dot" style="background:var(--cache)"></i>缓存命中</span>
        <span class="legend-item"><i class="dot" style="background:var(--accent)"></i>新输入</span>
        <span class="legend-item"><i class="dot" style="background:var(--output)"></i>输出</span>
      `
          : `<span class="legend-item"><i class="dot" style="background:var(--accent)"></i>每日参考估算费用 (${report.pricing.currency})</span>`
      }
      ${hoverHtml}
    </div>
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
        ${gridSvg}
        ${barsSvg}
      </svg>
    </div>
  `;
}

function renderModelsCard(report: UsageReport): string {
  if (report.models.length === 0) {
    return `
      <div class="card">
        <div class="card-head">
          <div class="card-title">按模型统计</div>
        </div>
        <div class="empty">当前筛选条件下暂无模型调用记录</div>
      </div>
    `;
  }

  const maxTokens = Math.max(1, ...report.models.map((m) => m.totalTokens));
  const rows = report.models
    .map((m) => {
      const share = Math.max(2, Math.round((m.totalTokens / maxTokens) * 100));
      const badgeClass = m.rateSource === 'custom' ? 'pill-accent' : 'pill-neutral';
      return `
        <tr>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="mono" style="font-weight:600">${esc(m.model)}</span>
              <span class="pill ${badgeClass}" title="输入 $${m.rate.input} / 缓存 $${m.rate.cacheRead} / 输出 $${m.rate.output} (每百万 Token)">${esc(m.rateLabel)}</span>
            </div>
          </td>
          <td class="r num">${m.calls}</td>
          <td class="r num hide-sm" title="${fmtExact(m.inputTokens)}">${fmtTokens(m.inputTokens)}</td>
          <td class="r num hide-sm" title="${fmtExact(m.cacheReadTokens)}">
            ${fmtTokens(m.cacheReadTokens)}
            <span style="color:var(--cache);font-size:10.5px">(${fmtPct(m.cacheHitRate)})</span>
          </td>
          <td class="r num hide-sm" title="${fmtExact(m.outputTokens)}">${fmtTokens(m.outputTokens)}</td>
          <td class="r num" title="${fmtExact(m.totalTokens)}">
            ${fmtTokens(m.totalTokens)}
            <span class="share-track hide-sm"><span class="share-fill" style="width:${share}%"></span></span>
          </td>
          <td class="r num" style="font-weight:650">${esc(fmtCost(m.costUsd, report.pricing))}</td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">按模型统计 <span class="pill pill-neutral">${report.models.length} 个模型</span></div>
        <button class="btn btn-ghost" data-action="open-settings">调整单价 →</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>模型</th>
              <th class="r">调用</th>
              <th class="r hide-sm">新输入</th>
              <th class="r hide-sm">缓存命中</th>
              <th class="r hide-sm">输出</th>
              <th class="r">总 Token</th>
              <th class="r">参考费用</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderStepsTable(
  steps: Array<{
    stepIndex: number;
    createdAt: string;
    model: string;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    costUsd: number;
  }>,
  pricing: PricingConfig
): string {
  const stepRows = steps
    .map(
      (s) => `
      <tr>
        <td class="num">#${s.stepIndex}</td>
        <td class="num" style="color:var(--fg-3)">${esc(fmtStepTime(s.createdAt))}</td>
        <td class="mono">${esc(s.model)}</td>
        <td class="r num">${fmtTokens(s.inputTokens)}</td>
        <td class="r num" style="color:var(--cache)">${fmtTokens(s.cacheReadTokens)}</td>
        <td class="r num" style="color:var(--output)">${fmtTokens(s.outputTokens)}</td>
        <td class="r num" style="font-weight:600">${esc(fmtCost(s.costUsd, pricing))}</td>
      </tr>
    `
    )
    .join('');

  return `
    <div class="steps-scroll">
      <table>
        <thead>
          <tr>
            <th>步骤</th>
            <th>时间</th>
            <th>模型</th>
            <th class="r">新输入</th>
            <th class="r">缓存读</th>
            <th class="r">输出</th>
            <th class="r">参考费</th>
          </tr>
        </thead>
        <tbody>${stepRows}</tbody>
      </table>
    </div>
  `;
}

function renderGroupDrawer(convId: string, source: ProductSource, report: UsageReport): string {
  const cached = state.groupDetailCache[convId];
  if (!cached || cached === 'loading') {
    return `<div class="conv-detail"><div class="empty" style="padding:14px">正在汇总大对话与子代理明细…</div></div>`;
  }
  if (cached === 'error') {
    return `<div class="conv-detail"><div class="empty" style="padding:14px">加载大对话明细失败</div></div>`;
  }

  const t = cached.totals;

  // Single conversation without subagents: show direct steps table
  if (cached.sessions.length <= 1 && cached.steps) {
    return `
      <div class="conv-detail">
        <div class="conv-detail-head num">
          <span>会话 ID: <span class="mono">${esc(convId.slice(0, 12))}…</span></span>
          <span>新输入 ${fmtExact(t.inputTokens)} · 缓存 ${fmtExact(t.cacheReadTokens)} (${fmtPct(t.cacheHitRate)}) · 输出 ${fmtExact(t.outputTokens)}</span>
        </div>
        ${renderStepsTable(cached.steps, report.pricing)}
      </div>
    `;
  }

  // Multi-session big conversation: show Main vs Subagent split + Per-model chips + Expandable child sessions
  const mainRatio = t.costUsd > 0 ? (t.mainCostUsd / t.costUsd) * 100 : t.totalTokens > 0 ? (t.mainTokens / t.totalTokens) * 100 : 100;
  const subRatio = Math.max(0, 100 - mainRatio);

  const modelChips = cached.models
    .map(
      (m) => `
      <span class="model-chip num">
        <span class="mono" style="font-weight:600">${esc(m.model)}</span>
        <span style="color:var(--fg-3)">${m.calls} 步 · ${fmtTokens(m.totalTokens)}</span>
        <strong>${esc(fmtCost(m.costUsd, report.pricing))}</strong>
      </span>
    `
    )
    .join('');

  const showAll = Boolean(state.showAllSubsFor[convId]);
  const visibleSessions = showAll ? cached.sessions : cached.sessions.slice(0, 25);
  const hiddenCount = cached.sessions.length - visibleSessions.length;

  const subRowsHtml = visibleSessions
    .map((s) => {
      const subExpanded = state.expandedSubId === s.conversationId;
      let subStepsHtml = '';
      if (subExpanded) {
        const sc = state.sessionDetailCache[s.conversationId];
        if (!sc || sc === 'loading') {
          subStepsHtml = `<div class="sub-steps-wrap"><div class="empty" style="padding:10px">正在加载单步明细…</div></div>`;
        } else if (sc === 'error') {
          subStepsHtml = `<div class="sub-steps-wrap"><div class="empty" style="padding:10px">加载失败</div></div>`;
        } else {
          subStepsHtml = `<div class="sub-steps-wrap">${renderStepsTable(sc.steps, report.pricing)}</div>`;
        }
      }

      return `
        <div class="sub-item">
          <button class="sub-row" data-sub-id="${esc(s.conversationId)}" data-sub-source="${esc(source)}">
            <div class="conv-main">
              <div class="conv-title" style="font-size:12px">
                ${subExpanded ? '▾ ' : '▸ '}
                <span class="pill ${s.isMain ? 'pill-accent' : 'pill-sub'}" style="margin-right:4px">${s.isMain ? '主对话' : '子代理'}</span>
                ${esc(s.title)}
              </div>
              <div class="conv-meta">
                <span class="mono">${esc(s.conversationId.slice(0, 8))}</span>
                ${s.models.slice(0, 2).map((m) => `<span class="mono">${esc(m)}</span>`).join('')}
                <span>· ${s.calls} 步</span>
                <span>· 缓存 ${fmtPct(s.cacheHitRate)}</span>
                <span>· ${esc(fmtRelTime(s.lastAt))}</span>
              </div>
            </div>
            <div class="conv-stats num">
              <div class="conv-cost" style="font-size:12px">${esc(fmtCost(s.costUsd, report.pricing))}</div>
              <div class="conv-tokens">${fmtTokens(s.totalTokens)} tok</div>
            </div>
          </button>
          ${subStepsHtml}
        </div>
      `;
    })
    .join('');

  return `
    <div class="conv-detail">
      <div class="split-box num">
        <div class="split-row">
          <span>
            <i class="dot" style="background:var(--accent);margin-right:5px"></i>
            <strong>主对话</strong> ${esc(fmtCost(t.mainCostUsd, report.pricing))} (${mainRatio.toFixed(1)}%) · ${fmtTokens(t.mainTokens)} tok
          </span>
          <span>
            <i class="dot" style="background:var(--output);margin-right:5px"></i>
            <strong>子代理 (${t.subagentCount} 个)</strong> ${esc(fmtCost(t.subagentCostUsd, report.pricing))} (${subRatio.toFixed(1)}%) · ${fmtTokens(t.subagentTokens)} tok
          </span>
        </div>
        <div class="split-bar">
          <div class="split-main" style="width:${mainRatio.toFixed(1)}%"></div>
          <div class="split-sub" style="width:${subRatio.toFixed(1)}%"></div>
        </div>
        <div class="split-row" style="color:var(--fg-3);font-size:11px">
          <span>大对话 ID: <span class="mono">${esc(convId.slice(0, 12))}…</span></span>
          <span>合计：新输入 ${fmtExact(t.inputTokens)} · 缓存 ${fmtExact(t.cacheReadTokens)} (${fmtPct(t.cacheHitRate)}) · 输出 ${fmtExact(t.outputTokens)}</span>
        </div>
      </div>

      <div class="model-chips">${modelChips}</div>

      <div class="conv-detail-head">
        <strong>内部会话构成（主对话 + ${t.subagentCount} 个子代理，按费用排序，点击可看单步明细）</strong>
      </div>

      <div class="sub-list">${subRowsHtml}</div>
      ${
        hiddenCount > 0
          ? `<div style="margin-top:8px;text-align:center">
               <button class="btn" data-show-all-subs="${esc(convId)}">展开剩余 ${hiddenCount} 个子代理</button>
             </div>`
          : ''
      }
    </div>
  `;
}

function renderSessionDrawer(convId: string, report: UsageReport): string {
  const cached = state.sessionDetailCache[convId];
  if (!cached || cached === 'loading') {
    return `<div class="conv-detail"><div class="empty" style="padding:14px">正在加载单步明细…</div></div>`;
  }
  if (cached === 'error') {
    return `<div class="conv-detail"><div class="empty" style="padding:14px">加载明细失败</div></div>`;
  }
  return `
    <div class="conv-detail">
      <div class="conv-detail-head num">
        <span>会话 ID: <span class="mono">${esc(convId.slice(0, 12))}…</span></span>
        <span>新输入 ${fmtExact(cached.totals.inputTokens)} · 缓存 ${fmtExact(cached.totals.cacheReadTokens)} (${fmtPct(cached.totals.cacheHitRate)}) · 输出 ${fmtExact(cached.totals.outputTokens)}</span>
      </div>
      ${renderStepsTable(cached.steps, report.pricing)}
    </div>
  `;
}

function renderConversationsCard(report: UsageReport): string {
  const sorted = [...report.conversations];
  if (state.sortBy === 'cost') {
    sorted.sort((a, b) => b.costUsd - a.costUsd);
  } else if (state.sortBy === 'tokens') {
    sorted.sort((a, b) => b.totalTokens - a.totalTokens);
  } else if (state.sortBy === 'calls') {
    sorted.sort((a, b) => b.calls - a.calls);
  } else {
    sorted.sort((a, b) => b.lastTimestampMs - a.lastTimestampMs);
  }

  const isGrouped = state.groupBy === 'root';

  const listHtml =
    sorted.length === 0
      ? `<div class="empty">没有匹配的对话记录</div>`
      : sorted
          .map((c) => {
            const expanded = state.expandedConvId === c.conversationId;
            const detailHtml = expanded
              ? isGrouped
                ? renderGroupDrawer(c.conversationId, c.source, report)
                : renderSessionDrawer(c.conversationId, report)
              : '';

            const subBadge =
              isGrouped && c.subagentCount > 0
                ? `<span class="pill pill-sub">含 ${c.subagentCount} 个子代理</span>`
                : !isGrouped && c.isSubagent
                  ? `<span class="pill pill-sub">子代理</span>`
                  : '';

            return `
              <div class="conv-item">
                <button class="conv-row" data-conv-id="${esc(c.conversationId)}" data-conv-source="${esc(c.source)}">
                  <div class="conv-main">
                    <div class="conv-title">${expanded ? '▾ ' : '▸ '}${esc(c.title)}</div>
                    <div class="conv-meta">
                      <span class="pill pill-neutral">${esc(sourceLabel(c.source))}</span>
                      ${subBadge}
                      ${c.models.slice(0, 2).map((m) => `<span class="mono">${esc(m)}</span>`).join('')}
                      ${c.models.length > 2 ? `<span>+${c.models.length - 2}</span>` : ''}
                      <span>· ${c.calls} 步</span>
                      <span>· 缓存 ${fmtPct(c.cacheHitRate)}</span>
                      <span>· ${esc(fmtRelTime(c.lastAt))}</span>
                    </div>
                  </div>
                  <div class="conv-stats num">
                    <div class="conv-cost">${esc(fmtCost(c.costUsd, report.pricing))}</div>
                    <div class="conv-tokens">${fmtTokens(c.totalTokens)} tok</div>
                  </div>
                </button>
                ${detailHtml}
              </div>
            `;
          })
          .join('');

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">
          ${isGrouped ? '大对话计费明细' : '全部子会话明细'}
          <span class="pill pill-neutral">${report.conversations.length}${report.totalConversationsInRange > report.conversations.length ? ` / ${report.totalConversationsInRange}` : ''}</span>
        </div>
        <div class="toolbar-inline">
          <div class="seg" role="group" aria-label="分组方式">
            <button class="${isGrouped ? 'active' : ''}" data-group-by="root">按大对话</button>
            <button class="${!isGrouped ? 'active' : ''}" data-group-by="flat">平铺子会话</button>
          </div>
          <input class="input search-input" type="search" id="conv-search" placeholder="${isGrouped ? '搜索大对话 / 模型…' : '搜索子会话 / 模型…'}" value="${esc(state.search)}"/>
          <select class="select" id="conv-sort">
            <option value="recent" ${state.sortBy === 'recent' ? 'selected' : ''}>最近活跃</option>
            <option value="cost" ${state.sortBy === 'cost' ? 'selected' : ''}>费用最高</option>
            <option value="tokens" ${state.sortBy === 'tokens' ? 'selected' : ''}>Token 最多</option>
            <option value="calls" ${state.sortBy === 'calls' ? 'selected' : ''}>调用最多</option>
          </select>
        </div>
      </div>
      <div class="conv-list">${listHtml}</div>
    </div>
  `;
}

function renderSettingsView(): string {
  const rows = state.draftModels
    .map(
      (m, idx) => `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="mono" style="font-weight:600">${esc(m.model)}</span>
            <span class="pill ${m.isCustom ? 'pill-accent' : 'pill-neutral'}">${m.isCustom ? '已自定义' : esc(m.rateLabel)}</span>
          </div>
        </td>
        <td class="r"><input class="input rate-input" type="number" step="0.001" min="0" data-model-idx="${idx}" data-field="input" value="${esc(m.input)}"/></td>
        <td class="r"><input class="input rate-input" type="number" step="0.001" min="0" data-model-idx="${idx}" data-field="cacheRead" value="${esc(m.cacheRead)}"/></td>
        <td class="r"><input class="input rate-input" type="number" step="0.001" min="0" data-model-idx="${idx}" data-field="output" value="${esc(m.output)}"/></td>
        <td class="r">
          ${
            m.isCustom
              ? `<button class="btn btn-ghost" data-remove-idx="${idx}" title="移除自定义覆盖，改用预设单价">还原</button>`
              : `<span style="color:var(--fg-3);font-size:11px">自动</span>`
          }
        </td>
      </tr>
    `
    )
    .join('');

  return `
    <div class="card">
      <div class="card-head">
        <div class="card-title">参考单价设置（美元 / 每百万 Token）</div>
        <div class="toolbar-inline">
          <button class="btn" data-action="close-settings">← 返回仪表盘</button>
          <button class="btn" data-action="reset-pricing" ${state.savingPricing ? 'disabled' : ''}>恢复默认</button>
          <button class="btn btn-primary" data-action="save-pricing" ${state.savingPricing ? 'disabled' : ''}>
            ${state.savingPricing ? '保存中…' : '保存并重新计算'}
          </button>
        </div>
      </div>
      <div class="card-body">
        <div class="notice">
          所有单价均以 <strong>USD / 1M Tokens</strong> 配置并保存在插件本地目录中。修改任意模型数值后会自动标记为「已自定义」并覆盖内置预设；反重力账号实际配额仍以官方为准。
        </div>

        <div class="settings-grid">
          <div class="field">
            <label>显示币种</label>
            <select class="select" id="set-currency">
              <option value="CNY" ${state.draftCurrency === 'CNY' ? 'selected' : ''}>人民币 (¥ CNY)</option>
              <option value="USD" ${state.draftCurrency === 'USD' ? 'selected' : ''}>美元 ($ USD)</option>
            </select>
          </div>
          <div class="field">
            <label>USD → CNY 汇率</label>
            <input class="input num" id="set-fx" type="number" step="0.01" min="0.1" value="${esc(state.draftUsdToCny)}"/>
          </div>
          <div class="field">
            <label>未知模型默认输入 ($/1M)</label>
            <input class="input num" id="set-def-in" type="number" step="0.001" min="0" value="${esc(state.draftDefault.input)}"/>
          </div>
          <div class="field">
            <label>未知模型默认缓存读 ($/1M)</label>
            <input class="input num" id="set-def-cache" type="number" step="0.001" min="0" value="${esc(state.draftDefault.cacheRead)}"/>
          </div>
          <div class="field">
            <label>未知模型默认输出 ($/1M)</label>
            <input class="input num" id="set-def-out" type="number" step="0.001" min="0" value="${esc(state.draftDefault.output)}"/>
          </div>
        </div>

        <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--radius-sm)">
          <table>
            <thead>
              <tr>
                <th>已发现 / 已配置模型</th>
                <th class="r">新输入 ($/1M)</th>
                <th class="r">缓存命中 ($/1M)</th>
                <th class="r">输出 ($/1M)</th>
                <th class="r">操作</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="5" class="empty">暂未从日志中发现模型，可在下方手动添加</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="toolbar-inline" style="margin-top:12px">
          <input class="input" style="flex:1;min-width:180px" id="new-model-name" placeholder="手动添加模型 ID（如 gemini-2.5-pro / deepseek-chat）" value="${esc(state.newModelName)}"/>
          <button class="btn" data-action="add-model">+ 添加模型</button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const report = state.report;
  const sc = report?.sourceCounts ?? {
    antigravity: 0,
    'antigravity-cli': 0,
    'antigravity-ide': 0,
  };
  const totalAllSources = sc.antigravity + sc['antigravity-cli'] + sc['antigravity-ide'];

  const updatedText = report
    ? `更新于 ${fmtStepTime(report.generatedAt)} · 共 ${totalAllSources} 个大对话`
    : state.loading
      ? '正在扫描本地会话日志…'
      : '尚未加载数据';

  const headerHtml = `
    <div class="topbar">
      <div class="brand">
        <div class="brand-icon">T</div>
        <div>
          <h1>Token 消耗</h1>
          <div class="brand-sub num">${esc(updatedText)}</div>
        </div>
      </div>

      <div class="controls">
        <div class="seg" role="group" aria-label="时间范围">
          ${(['today', '7d', '30d', 'all'] as RangeFilter[])
            .map((r) => {
              const label = r === 'today' ? '今天' : r === '7d' ? '7天' : r === '30d' ? '30天' : '全部';
              return `<button class="${state.range === r ? 'active' : ''}" data-range="${r}">${label}</button>`;
            })
            .join('')}
        </div>

        <select class="select" id="source-filter" aria-label="数据来源">
          <option value="all" ${state.source === 'all' ? 'selected' : ''}>全部来源 (${totalAllSources})</option>
          <option value="antigravity" ${state.source === 'antigravity' ? 'selected' : ''}>桌面端 (${sc.antigravity})</option>
          <option value="antigravity-cli" ${state.source === 'antigravity-cli' ? 'selected' : ''}>CLI (${sc['antigravity-cli']})</option>
          <option value="antigravity-ide" ${state.source === 'antigravity-ide' ? 'selected' : ''}>IDE (${sc['antigravity-ide']})</option>
        </select>

        ${
          report
            ? `
          <div class="seg" role="group" aria-label="币种">
            <button class="${report.pricing.currency === 'CNY' ? 'active' : ''}" data-currency="CNY">¥</button>
            <button class="${report.pricing.currency === 'USD' ? 'active' : ''}" data-currency="USD">$</button>
          </div>
        `
            : ''
        }

        <button class="btn ${state.view === 'settings' ? 'btn-active' : ''}" data-action="toggle-settings">单价设置</button>
        <button class="btn" data-action="refresh" ${state.loading ? 'disabled' : ''}>${state.loading ? '刷新中…' : '刷新'}</button>
      </div>
    </div>
  `;

  let bodyHtml = '';
  if (state.error) {
    bodyHtml = `<div class="card"><div class="empty">加载失败：${esc(state.error)}<br/><br/><button class="btn btn-primary" data-action="refresh">重试</button></div></div>`;
  } else if (!report) {
    bodyHtml = `<div class="card"><div class="empty">正在读取本地 Token 日志…</div></div>`;
  } else if (state.view === 'settings') {
    bodyHtml = renderSettingsView();
  } else {
    const t = report.totals;
    const avgOut = t.calls > 0 ? Math.round(t.outputTokens / t.calls) : 0;
    const avgCost = t.conversations > 0 ? t.costUsd / t.conversations : 0;
    const subSummary =
      t.subagentSessions > 0 ? `（含 ${t.subagentSessions} 个子代理）` : '';

    bodyHtml = `
      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-head">
            <span>参考估算费用</span>
            <span class="pill pill-accent">${report.pricing.currency}</span>
          </div>
          <div class="kpi-val accent num">${esc(fmtCost(t.costUsd, report.pricing))}</div>
          <div class="kpi-sub num">场均 ${esc(fmtCost(avgCost, report.pricing))} / 大对话</div>
        </div>

        <div class="kpi">
          <div class="kpi-head">
            <span>总 Token 消耗</span>
            <span class="pill pill-neutral num">${t.calls} 次调用</span>
          </div>
          <div class="kpi-val num" title="${fmtExact(t.totalTokens)}">${fmtTokens(t.totalTokens)}</div>
          <div class="kpi-sub num">${t.conversations} 个大对话${subSummary}</div>
        </div>

        <div class="kpi">
          <div class="kpi-head">
            <span>输入与缓存命中</span>
            <span class="pill pill-cache num">命中 ${fmtPct(t.cacheHitRate)}</span>
          </div>
          <div class="kpi-val num" title="${fmtExact(t.inputTokens + t.cacheReadTokens)}">${fmtTokens(t.inputTokens + t.cacheReadTokens)}</div>
          <div class="kpi-sub num">新输入 ${fmtTokens(t.inputTokens)} · 缓存 ${fmtTokens(t.cacheReadTokens)}</div>
        </div>

        <div class="kpi">
          <div class="kpi-head">
            <span>输出 Token</span>
            <span class="pill pill-neutral num">均值 ${fmtTokens(avgOut)}</span>
          </div>
          <div class="kpi-val num" title="${fmtExact(t.outputTokens)}">${fmtTokens(t.outputTokens)}</div>
          <div class="kpi-sub num">占总量 ${fmtPct(t.totalTokens > 0 ? t.outputTokens / t.totalTokens : 0)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="card-title">每日消耗趋势</div>
          <div class="seg">
            <button class="${state.chartMode === 'tokens' ? 'active' : ''}" data-chart-mode="tokens">Token</button>
            <button class="${state.chartMode === 'cost' ? 'active' : ''}" data-chart-mode="cost">费用</button>
          </div>
        </div>
        <div class="card-body">${renderChart(report)}</div>
      </div>

      ${renderModelsCard(report)}
      ${renderConversationsCard(report)}
    `;
  }

  const activeEl = document.activeElement;
  const preserveSearchFocus = activeEl instanceof HTMLInputElement && activeEl.id === 'conv-search';
  const selStart = preserveSearchFocus ? activeEl.selectionStart : null;
  const selEnd = preserveSearchFocus ? activeEl.selectionEnd : null;

  root.innerHTML = `
    <div class="shell">
      ${headerHtml}
      ${bodyHtml}
      <div class="footer">
        本地读取 ~/.gemini/{antigravity,antigravity-cli,antigravity-ide}/brain 日志 · 自动合并子代理至顶层大对话 · 费用为按本地单价表折算的参考估算值
      </div>
    </div>
  `;

  bindEvents();

  if (preserveSearchFocus) {
    const nextSearch = root.querySelector<HTMLInputElement>('#conv-search');
    if (nextSearch) {
      nextSearch.focus();
      if (selStart !== null && selEnd !== null) {
        nextSearch.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function bindEvents() {
  root.querySelectorAll<HTMLButtonElement>('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = btn.dataset.range as RangeFilter;
      state.hoveredDate = null;
      void fetchReport({ range: r });
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-group-by]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = btn.dataset.groupBy as GroupByMode;
      if (g !== state.groupBy) {
        void fetchReport({ groupBy: g });
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-currency]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = btn.dataset.currency as 'CNY' | 'USD';
      void toggleCurrency(c);
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-chart-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.chartMode as 'tokens' | 'cost';
      render();
    });
  });

  const sourceSelect = root.querySelector<HTMLSelectElement>('#source-filter');
  sourceSelect?.addEventListener('change', () => {
    state.hoveredDate = null;
    void fetchReport({ source: sourceSelect.value as SourceFilter });
  });

  const sortSelect = root.querySelector<HTMLSelectElement>('#conv-sort');
  sortSelect?.addEventListener('change', () => {
    state.sortBy = sortSelect.value as UiState['sortBy'];
    render();
  });

  const searchInput = root.querySelector<HTMLInputElement>('#conv-search');
  searchInput?.addEventListener('input', () => {
    const val = searchInput.value;
    state.search = val;
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      void fetchReport({ search: val });
    }, 260);
  });

  root.querySelectorAll<SVGGElement>('.chart-bar-group').forEach((g) => {
    g.addEventListener('mouseenter', () => {
      const date = g.dataset.date ?? null;
      if (date && date !== state.hoveredDate) {
        state.hoveredDate = date;
        updateHoverReadout();
      }
    });
    g.addEventListener('click', () => {
      const date = g.dataset.date ?? null;
      if (date) {
        state.hoveredDate = date;
        updateHoverReadout();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-conv-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.convId;
      const src = btn.dataset.convSource as ProductSource;
      if (id) void toggleConversation(id, src);
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-sub-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.subId;
      const src = btn.dataset.subSource as ProductSource;
      if (id) void toggleSubSession(id, src);
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-show-all-subs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.showAllSubs;
      if (cid) {
        state.showAllSubsFor[cid] = true;
        render();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.action;
      if (act === 'refresh') {
        void fetchReport();
      } else if (act === 'toggle-settings') {
        if (state.view === 'settings') {
          state.view = 'dashboard';
        } else {
          if (state.report) syncDraftFromReport(state.report);
          state.view = 'settings';
        }
        render();
      } else if (act === 'open-settings') {
        if (state.report) syncDraftFromReport(state.report);
        state.view = 'settings';
        render();
      } else if (act === 'close-settings') {
        state.view = 'dashboard';
        render();
      } else if (act === 'save-pricing') {
        void handleSavePricing();
      } else if (act === 'reset-pricing') {
        void handleResetPricing();
      } else if (act === 'add-model') {
        const name = state.newModelName.trim();
        if (!name) return;
        if (!state.draftModels.some((m) => m.model === name)) {
          state.draftModels.push({
            model: name,
            input: state.draftDefault.input,
            cacheRead: state.draftDefault.cacheRead,
            output: state.draftDefault.output,
            isCustom: true,
            rateLabel: '已自定义',
          });
        }
        state.newModelName = '';
        render();
      }
    });
  });

  root.querySelector<HTMLSelectElement>('#set-currency')?.addEventListener('change', (e) => {
    state.draftCurrency = (e.target as HTMLSelectElement).value as 'CNY' | 'USD';
  });
  root.querySelector<HTMLInputElement>('#set-fx')?.addEventListener('input', (e) => {
    state.draftUsdToCny = (e.target as HTMLInputElement).value;
  });
  root.querySelector<HTMLInputElement>('#set-def-in')?.addEventListener('input', (e) => {
    state.draftDefault.input = (e.target as HTMLInputElement).value;
  });
  root.querySelector<HTMLInputElement>('#set-def-cache')?.addEventListener('input', (e) => {
    state.draftDefault.cacheRead = (e.target as HTMLInputElement).value;
  });
  root.querySelector<HTMLInputElement>('#set-def-out')?.addEventListener('input', (e) => {
    state.draftDefault.output = (e.target as HTMLInputElement).value;
  });
  root.querySelector<HTMLInputElement>('#new-model-name')?.addEventListener('input', (e) => {
    state.newModelName = (e.target as HTMLInputElement).value;
  });

  root.querySelectorAll<HTMLInputElement>('[data-model-idx]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = Number(inp.dataset.modelIdx);
      const field = inp.dataset.field as 'input' | 'cacheRead' | 'output';
      const item = state.draftModels[idx];
      if (!item) return;
      item[field] = inp.value;
      if (!item.isCustom) {
        item.isCustom = true;
        item.rateLabel = '已自定义';
        const pill = inp.closest('tr')?.querySelector('.pill');
        if (pill) {
          pill.className = 'pill pill-accent';
          pill.textContent = '已自定义';
        }
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-remove-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removeIdx);
      const item = state.draftModels[idx];
      if (!item) return;
      item.isCustom = false;
      item.rateLabel = '待保存还原';
      render();
    });
  });
}

function updateHoverReadout() {
  if (!state.report || !state.hoveredDate) return;
  const pt = state.report.daily.find((p) => p.date === state.hoveredDate);
  const el = root.querySelector('.chart-hover-bar');
  if (!pt || !el) return;
  el.innerHTML = `
    <strong>${esc(pt.date)}</strong>
    <span>${pt.calls} 次</span>
    <span>总 ${fmtTokens(pt.totalTokens)}</span>
    <span>缓存 ${fmtTokens(pt.cacheReadTokens)}</span>
    <span>输出 ${fmtTokens(pt.outputTokens)}</span>
    <strong>${esc(fmtCost(pt.costUsd, state.report.pricing))}</strong>
  `;
}

app.ontoolinput = (input) => {
  const args = input.arguments;
  if (typeof args?.search === 'string') state.search = args.search;
  if (!state.report) {
    state.loading = true;
    render();
  }
};

app.ontoolresult = (result) => {
  const data = result as { _meta?: { report?: UsageReport }; structuredContent?: UsageReport };
  const sc = data._meta?.report ?? data.structuredContent;
  if (sc && Array.isArray(sc.conversations)) {
    state.search = sc.search;
    applyReport(sc);
  } else if (sc && sc.totals) {
    // Hosts that discard metadata can still fetch the report via the app-only tool.
    void fetchReport({ range: sc.range, source: sc.source, groupBy: sc.groupBy, search: state.search });
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

let resizeTimer: number | null = null;
window.addEventListener('resize', () => {
  if (state.view !== 'dashboard' || !state.report) return;
  if (resizeTimer !== null) window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const chartCardBody = root.querySelector<HTMLElement>('.chart-wrap')?.parentElement;
    if (chartCardBody && state.report) {
      chartCardBody.innerHTML = renderChart(state.report);
      root.querySelectorAll<SVGGElement>('.chart-bar-group').forEach((g) => {
        g.addEventListener('mouseenter', () => {
          const date = g.dataset.date ?? null;
          if (date && date !== state.hoveredDate) {
            state.hoveredDate = date;
            updateHoverReadout();
          }
        });
        g.addEventListener('click', () => {
          const date = g.dataset.date ?? null;
          if (date) {
            state.hoveredDate = date;
            updateHoverReadout();
          }
        });
      });
    }
  }, 120);
});

async function boot() {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  window.setTimeout(() => {
    if (!state.report && state.loading) {
      void fetchReport();
    }
  }, 1200);
  // Avoid disrupting a price edit, search or an open drilldown.
  window.setInterval(() => {
    if (document.hidden || state.loading || state.error || !state.report ||
        state.view !== 'dashboard' || state.expandedConvId || state.savingPricing ||
        document.activeElement instanceof HTMLInputElement) return;
    void fetchReport();
  }, 30000);
}

boot().catch((err) => {
  state.loading = false;
  state.error = err instanceof Error ? err.message : String(err);
  render();
});
