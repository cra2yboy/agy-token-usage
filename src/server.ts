import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  loadPricingConfig,
  resetPricingConfig,
  savePricingConfig,
  type ModelRate,
  type PricingConfig,
} from './pricing.js';
import {
  buildUsageReport,
  getConversationDetail,
  getGroupDetail,
  type GroupByMode,
  type ProductSource,
  type RangeFilter,
  type SourceFilter,
  type UsageReport,
} from './scanner.js';

const APP_URI = 'ui://token-usage/dashboard.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseArgs(argv: string[]) {
  let dataDir = process.env.PLUGIN_DATA || '';
  let geminiHome = process.env.TOKEN_USAGE_GEMINI_HOME || path.join(os.homedir(), '.gemini');
  let htmlPath = process.env.TOKEN_USAGE_APP_HTML || '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--gemini-home=')) {
      geminiHome = arg.slice('--gemini-home='.length);
    } else if (arg === '--gemini-home' && argv[i + 1]) {
      geminiHome = argv[++i];
    } else if (arg.startsWith('--html=')) {
      htmlPath = arg.slice('--html='.length);
    } else if (arg === '--html' && argv[i + 1]) {
      htmlPath = argv[++i];
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  if (!dataDir) {
    dataDir = path.join(geminiHome, 'antigravity', 'plugin_data', 'token-usage');
  }
  if (!htmlPath) {
    htmlPath = path.resolve(here, '..', 'app', 'index.html');
  }
  return { dataDir, geminiHome, htmlPath };
}

const config = parseArgs(process.argv.slice(2));

function validateRange(val: unknown): RangeFilter {
  if (val === 'today' || val === '7d' || val === '30d' || val === 'all') return val;
  return '7d';
}

function validateSource(val: unknown): SourceFilter {
  if (
    val === 'all' ||
    val === 'antigravity' ||
    val === 'antigravity-cli' ||
    val === 'antigravity-ide'
  ) {
    return val;
  }
  return 'all';
}

function validateGroupBy(val: unknown): GroupByMode {
  if (val === 'flat' || val === 'root') return val;
  return 'root';
}

function validateProductSource(val: unknown): ProductSource | undefined {
  if (val === 'antigravity' || val === 'antigravity-cli' || val === 'antigravity-ide') {
    return val;
  }
  return undefined;
}

function formatSummaryText(report: UsageReport): string {
  const { totals, pricing, range } = report;
  const rangeLabel =
    range === 'today' ? '今天' : range === '7d' ? '最近 7 天' : range === '30d' ? '最近 30 天' : '全部历史';
  const currencySymbol = pricing.currency === 'CNY' ? '¥' : '$';
  const cost = pricing.currency === 'CNY' ? totals.costUsd * pricing.usdToCny : totals.costUsd;
  const hitPct = (totals.cacheHitRate * 100).toFixed(1);
  const subInfo = totals.subagentSessions > 0 ? `（含 ${totals.subagentSessions} 个子代理）` : '';

  return [
    `Token 消耗统计（${rangeLabel}）`,
    `- 大对话数: ${totals.conversations}${subInfo}，模型调用: ${totals.calls} 次`,
    `- 总 Token: ${totals.totalTokens.toLocaleString('en-US')} (新输入 ${totals.inputTokens.toLocaleString('en-US')} / 缓存命中 ${totals.cacheReadTokens.toLocaleString('en-US')} [${hitPct}%] / 输出 ${totals.outputTokens.toLocaleString('en-US')})`,
    `- 参考估算费用: ${currencySymbol}${cost.toFixed(4)} (${pricing.currency})`,
  ].join('\n');
}

const server = new Server(
  {
    name: 'token-usage',
    version: '1.2.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: 'Token 消耗仪表盘',
        description: '本地 Antigravity Token 消耗与参考费用估算面板',
        mimeType: APP_MIME,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  const html = fs.readFileSync(config.htmlPath, 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'open_token_usage',
        annotations: { readOnlyHint: true, openWorldHint: false },
        title: 'Token 消耗',
        description:
          '打开 Antigravity 本地 Token 消耗与参考费用估算仪表盘，默认按顶层大对话聚合主对话与所有子代理用量。所有参数均可选。',
        inputSchema: {
          type: 'object',
          properties: {
            range: {
              type: 'string',
              enum: ['today', '7d', '30d', 'all'],
              description: '时间范围（默认 7d）',
            },
            source: {
              type: 'string',
              enum: ['all', 'antigravity', 'antigravity-cli', 'antigravity-ide'],
              description: '数据来源筛选（默认 all）',
            },
            groupBy: {
              type: 'string',
              enum: ['root', 'flat'],
              description: '分组方式：root 按大对话聚合（默认），flat 平铺所有子会话',
            },
            search: {
              type: 'string',
              description: '按会话标题、ID 或模型名筛选',
            },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Token 消耗' },
              { type: 'global', title: 'Token 消耗' },
            ],
          },
        },
      },
      {
        name: 'get_usage_report',
        title: '查询 Token 用量数据',
        description: '供前端面板刷新和筛选 Token 消耗报表使用',
        inputSchema: {
          type: 'object',
          properties: {
            range: { type: 'string', enum: ['today', '7d', '30d', 'all'] },
            source: {
              type: 'string',
              enum: ['all', 'antigravity', 'antigravity-cli', 'antigravity-ide'],
            },
            groupBy: { type: 'string', enum: ['root', 'flat'] },
            search: { type: 'string' },
            limit: { type: 'number' },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'get_conversation_detail',
        title: '查询大对话或单会话明细',
        description: '供前端面板展开查看大对话的主对话/子代理拆解，或单个会话的每一步 Token 与参考费用',
        inputSchema: {
          type: 'object',
          properties: {
            conversationId: { type: 'string' },
            source: {
              type: 'string',
              enum: ['antigravity', 'antigravity-cli', 'antigravity-ide'],
            },
            mode: {
              type: 'string',
              enum: ['group', 'session'],
              description: 'group 查询整组大对话（主对话+子代理），session 查询单个会话的逐步骤明细',
            },
            range: { type: 'string', enum: ['today', '7d', '30d', 'all'] },
          },
          required: ['conversationId'],
          additionalProperties: false,
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'save_pricing',
        title: '保存单价配置',
        description: '保存自定义模型单价表、币种和汇率到插件数据目录',
        inputSchema: {
          type: 'object',
          properties: {
            currency: { type: 'string', enum: ['CNY', 'USD'] },
            usdToCny: { type: 'number' },
            defaultRate: {
              type: 'object',
              properties: {
                input: { type: 'number' },
                cacheRead: { type: 'number' },
                output: { type: 'number' },
              },
            },
            models: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                properties: {
                  input: { type: 'number' },
                  cacheRead: { type: 'number' },
                  output: { type: 'number' },
                },
              },
            },
            range: { type: 'string', enum: ['today', '7d', '30d', 'all'] },
            source: {
              type: 'string',
              enum: ['all', 'antigravity', 'antigravity-cli', 'antigravity-ide'],
            },
            groupBy: { type: 'string', enum: ['root', 'flat'] },
            search: { type: 'string' },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
      {
        name: 'reset_pricing',
        title: '重置默认单价',
        description: '将单价表恢复为内置默认参考值',
        inputSchema: {
          type: 'object',
          properties: {
            range: { type: 'string', enum: ['today', '7d', '30d', 'all'] },
            source: {
              type: 'string',
              enum: ['all', 'antigravity', 'antigravity-cli', 'antigravity-ide'],
            },
            groupBy: { type: 'string', enum: ['root', 'flat'] },
            search: { type: 'string' },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;

  if (name === 'open_token_usage' || name === 'get_usage_report') {
    const pricing = loadPricingConfig(config.dataDir);
    const report = await buildUsageReport({
      geminiHome: config.geminiHome,
      pricing,
      range: validateRange(args.range),
      source: validateSource(args.source),
      groupBy: validateGroupBy(args.groupBy),
      search: typeof args.search === 'string' ? args.search : '',
      limit: typeof args.limit === 'number' ? args.limit : 100,
    });
    const content = [{ type: 'text' as const, text: formatSummaryText(report) }];
    // The launcher is also visible to the model. Keep chat names and IDs in the app.
    if (name === 'open_token_usage') {
      return {
        content,
        structuredContent: { totals: report.totals, range: report.range, source: report.source, groupBy: report.groupBy },
        _meta: { report },
      };
    }
    return { content, structuredContent: report as unknown as Record<string, unknown> };
  }

  if (name === 'get_conversation_detail') {
    const conversationId =
      typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
    if (!conversationId) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'conversationId is required' }],
      };
    }
    const pricing = loadPricingConfig(config.dataDir);
    const mode = args.mode === 'session' ? 'session' : 'group';
    const range = validateRange(args.range);
    const source = validateProductSource(args.source);

    if (mode === 'group') {
      const detail = await getGroupDetail({
        geminiHome: config.geminiHome,
        pricing,
        rootConversationId: conversationId,
        source,
        range,
      });
      if (!detail) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Conversation group not found: ${conversationId}` }],
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: `大对话 ${detail.title}（${detail.totals.sessions} 个会话，${detail.totals.calls} 步）`,
          },
        ],
        structuredContent: detail as unknown as Record<string, unknown>,
      };
    }

    const detail = await getConversationDetail({
      geminiHome: config.geminiHome,
      pricing,
      conversationId,
      source,
      range,
    });
    if (!detail) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Conversation not found: ${conversationId}` }],
      };
    }
    return {
      content: [{ type: 'text', text: `会话 ${detail.title}（${detail.totals.calls} 步）` }],
      structuredContent: detail as unknown as Record<string, unknown>,
    };
  }

  if (name === 'save_pricing') {
    const patch: Partial<PricingConfig> = {};
    if (args.currency === 'CNY' || args.currency === 'USD') patch.currency = args.currency;
    if (typeof args.usdToCny === 'number') patch.usdToCny = args.usdToCny;
    if (args.defaultRate && typeof args.defaultRate === 'object') {
      patch.defaultRate = args.defaultRate as ModelRate;
    }
    if (args.models && typeof args.models === 'object') {
      patch.models = args.models as Record<string, ModelRate>;
    }
    const pricing = savePricingConfig(config.dataDir, patch);
    const report = await buildUsageReport({
      geminiHome: config.geminiHome,
      pricing,
      range: validateRange(args.range),
      source: validateSource(args.source),
      groupBy: validateGroupBy(args.groupBy),
      search: typeof args.search === 'string' ? args.search : '',
    });
    return {
      content: [{ type: 'text', text: '已保存单价配置' }],
      structuredContent: report as unknown as Record<string, unknown>,
    };
  }

  if (name === 'reset_pricing') {
    const pricing = resetPricingConfig(config.dataDir);
    const report = await buildUsageReport({
      geminiHome: config.geminiHome,
      pricing,
      range: validateRange(args.range),
      source: validateSource(args.source),
      groupBy: validateGroupBy(args.groupBy),
      search: typeof args.search === 'string' ? args.search : '',
    });
    return {
      content: [{ type: 'text', text: '已恢复默认单价配置' }],
      structuredContent: report as unknown as Record<string, unknown>,
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

async function main() {
  const i = process.argv.indexOf('--report');
  if (i !== -1) {
    const range = process.argv[i + 1] ?? '7d';
    if (validateRange(range) !== range) throw new Error('用法: --report today|7d|30d|all');
    const report = await buildUsageReport({
      geminiHome: config.geminiHome,
      pricing: loadPricingConfig(config.dataDir),
      range: validateRange(range),
    });
    console.log(formatSummaryText(report));
    return;
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[token-usage] fatal error:', err);
  process.exit(1);
});
