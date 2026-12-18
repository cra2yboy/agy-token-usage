import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import os from 'node:os';
import { fileURLToPath } from 'node:url';

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-usage-'));
const tmpHome = path.join(fixture, 'gemini');
const tmpData = path.join(fixture, 'data');
const server = fileURLToPath(new URL('../token-usage/bin/server.mjs', import.meta.url));

const nowIso = new Date().toISOString();
const rootId = '11111111-1111-1111-1111-111111111111';
const childId = '22222222-2222-2222-2222-222222222222';
const grandChildId = '33333333-3333-3333-3333-333333333333';
const soloId = '44444444-4444-4444-4444-444444444444';

function writeTranscript(source, convId, lines) {
  const dir = path.join(tmpHome, source, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

// Root conversation
writeTranscript('antigravity', rootId, [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n整理示例项目\n</USER_REQUEST>' },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-2.5-pro', input_tokens: 10000, cache_read_tokens: 0, output_tokens: 1000 },
]);

// Level-1 child subagent referencing rootId via sender=
writeTranscript('antigravity', childId, [
  { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${rootId} priority=HIGH content=You are \`research_worker\` analyzing build files.\n</SYSTEM_MESSAGE>` },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-2.5-flash', input_tokens: 20000, cache_read_tokens: 30000, output_tokens: 2000 },
]);

// Level-2 grandchild subagent referencing childId via sender=
writeTranscript('antigravity', grandChildId, [
  { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${childId} priority=HIGH content=You are \`compile_validator\` verifying gradle build.\n</SYSTEM_MESSAGE>` },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-2.5-flash', input_tokens: 5000, cache_read_tokens: 15000, output_tokens: 500 },
]);

// Independent solo conversation
writeTranscript('antigravity-cli', soloId, [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Fix CLI flags' },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-2.5-flash', input_tokens: 4000, cache_read_tokens: 6000, output_tokens: 400 },
]);

const env = { ...process.env };
delete env.TOKEN_USAGE_APP_HTML;

const proc = spawn(
  process.execPath,
  [server, `--gemini-home=${tmpHome}`, `--data-dir=${tmpData}`],
  { stdio: ['pipe', 'pipe', 'pipe'], env }
);

let stderrBuf = '';
proc.stderr.on('data', (d) => (stderrBuf += d.toString()));

let buf = '';
const pending = new Map();
proc.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  while (true) {
    const nl = buf.indexOf('\n');
    if (nl === -1) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout waiting for ${method}; stderr=${stderrBuf}`)), 5000);
    pending.set(id, (msg) => {
      clearTimeout(t);
      if (msg.error) reject(new Error(`RPC error in ${method}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

try {
  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'smoke-test', version: '1.2.0' },
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  // 1. Default open_token_usage must group by root
  const openRes = await rpc('tools/call', { name: 'open_token_usage', arguments: {} });
  assert.equal(openRes.structuredContent.totals.totalTokens, 93900);
  assert.ok(!JSON.stringify([openRes.structuredContent,openRes.content]).includes(rootId));
  assert.ok(!JSON.stringify([openRes.structuredContent,openRes.content]).includes('整理示例项目'));
  const sc = openRes._meta.report;
  assert.equal(sc.groupBy, 'root');
  assert.equal(sc.totals.conversations, 2, 'Expected 2 big conversations (1 multi-level + 1 solo)');
  assert.equal(sc.totals.totalSessions, 4, 'Expected 4 total transcripts');
  assert.equal(sc.totals.subagentSessions, 2, 'Expected 2 subagent sessions');
  assert.equal(sc.conversations.length, 2);

  const bigRow = sc.conversations.find((c) => c.conversationId === rootId);
  assert.ok(bigRow, 'Root big conversation missing');
  assert.equal(bigRow.title, '整理示例项目');
  assert.equal(bigRow.subagentCount, 2, 'Expected 2 rolled-up subagents (child + grandchild)');
  assert.equal(bigRow.calls, 3);
  assert.equal(bigRow.inputTokens, 35000);
  assert.equal(bigRow.cacheReadTokens, 45000);
  assert.equal(bigRow.outputTokens, 3500);

  // 2. Group detail drill-down
  const groupRes = await rpc('tools/call', {
    name: 'get_conversation_detail',
    arguments: { conversationId: rootId, source: 'antigravity', mode: 'group', range: '7d' },
  });
  const gd = groupRes.structuredContent;
  assert.equal(gd.mode, 'group');
  assert.equal(gd.sessions.length, 3);
  assert.equal(gd.sessions[0].isMain, true);
  assert.ok(gd.totals.mainCostUsd > 0 && gd.totals.subagentCostUsd > 0);
  assert.equal(gd.models.length, 2);

  // 3. Session detail drill-down for grandchild subagent
  const subRes = await rpc('tools/call', {
    name: 'get_conversation_detail',
    arguments: { conversationId: grandChildId, source: 'antigravity', mode: 'session', range: '7d' },
  });
  const sd = subRes.structuredContent;
  assert.equal(sd.mode, 'session');
  assert.equal(sd.steps.length, 1);
  assert.ok(sd.title.includes('compile_validator'));

  // 4. Flat mode returns all 4 transcripts individually
  const flatRes = await rpc('tools/call', {
    name: 'get_usage_report',
    arguments: { groupBy: 'flat', range: '7d' },
  });
  assert.equal(flatRes.structuredContent.conversations.length, 4);

  // Surface registration and embedded resource.
  const tools = (await rpc('tools/list')).tools;
  const launcher = tools.find(t => t.name === 'open_token_usage');
  assert.deepEqual(launcher._meta['com.google.antigravity/ui'].entrypoints.map(e=>e.type), ['aux_pane','global']);
  for (const t of tools.filter(t => t !== launcher)) assert.deepEqual(t._meta.ui.visibility, ['app']);
  const resource = await rpc('resources/read', {uri: launcher._meta.ui.resourceUri});
  assert.ok(resource.contents[0].text.includes('<title>Token 消耗</title>'));

  // Preset cache pricing, overrides, persistence, reset and filters.
  const call = async (name, args) => (await rpc('tools/call', {name, arguments:args})).structuredContent;
  const cli = await call('get_usage_report', {source:'antigravity-cli', range:'today'});
  assert.equal(cli.totals.totalTokens, 10400);
  assert.equal(cli.totals.cacheHitRate, 0.6);
  assert.ok(Math.abs(cli.totals.costUsd - 0.00265) < 1e-9);
  const rate = {input: 1, cacheRead: 0.5, output: 2};
  await call('save_pricing',{currency:'USD',usdToCny:7,models:{'gemini-2.5-flash':rate}});
  const updated = await call('get_usage_report', {search:'CLI flags'});
  assert.equal(updated.totals.totalTokens, 10400);
  assert.equal(updated.totals.costUsd, 0.0078);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmpData, 'pricing.json'))).currency, 'USD');
  const reset = await call('reset_pricing', {});
  assert.deepEqual(reset.pricing.models,{});
  assert.equal(reset.totals.costUsd, sc.totals.costUsd);
  const empty = await call('get_usage_report', {source:'antigravity-ide'});
  assert.equal(empty.totals.totalTokens, 0);

  // Ignore malformed lines, include the last line with no trailing newline.
  const ideDir = path.join(tmpHome, 'antigravity-ide','brain','example');
  fs.mkdirSync(ideDir,{recursive:true});
  fs.writeFileSync(path.join(ideDir,'transcript.jsonl'), 'bad json\n' + JSON.stringify({
    type:'PLANNER_RESPONSE',model:'example',input_tokens:2,cache_read_tokens:-1,output_tokens:3,
    created_at:'2020-01-01T00:00:00Z'
  }));
  assert.equal((await call('get_usage_report',{range:'all',source:'antigravity-ide'})).totals.totalTokens,5);
  assert.equal((await call('get_usage_report',{range:'7d',source:'antigravity-ide'})).totals.totalTokens,0);
  console.log('MCP dashboard, grouping, drilldown, privacy, pricing and source filters passed.');
} finally {
  proc.kill();
  fs.rmSync(fixture, { recursive: true, force: true });
}
