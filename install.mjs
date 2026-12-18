import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(root, 'token-usage');
const files = [
  'plugin.json', 'mcp_config.json', 'skills/token-usage/SKILL.md', 'bin/run-server.sh',
  'bin/server.mjs', 'app/index.html', 'assets/logo.svg', 'THIRD_PARTY_NOTICES.txt',
];
if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('请安装 Node.js 20 或更新版本');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--config-dir' || !args[1])) {
  throw new Error('用法: node install.mjs [--config-dir <Antigravity 配置目录>]');
}
const config = args.length ? path.resolve(args[1]) : path.join(os.homedir(), '.gemini', 'config');
const destination = path.join(config, 'plugins', 'token-usage');
const backupRoot = path.join(config, 'token-usage-backups');
for (const file of files) {
  if (!fs.lstatSync(path.join(source, file)).isFile()) throw new Error('插件文件缺失或不是常规文件 ' + file);
}
fs.mkdirSync(path.dirname(destination), {recursive:true});
if (fs.realpathSync(source) === path.join(fs.realpathSync(path.dirname(destination)), 'token-usage')) {
  throw new Error('请在解压后的项目根目录运行，避免覆盖源码。');
}
const stage = fs.mkdtempSync(path.join(config, '.token-usage-install-'));
let backup;
try {
  for (const file of files) {
    const out = path.join(stage, file);
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.copyFileSync(path.join(source, file), out);
  }
  // The desktop app can have a different PATH from the user's terminal.
  const settings = path.join(stage, 'mcp_config.json');
  const mcp = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const stableNode = ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find(file => {
    try { return fs.realpathSync(file) === process.execPath; } catch { return false; }
  });
  mcp.mcpServers.meter.command = stableNode || process.execPath;
  mcp.mcpServers.meter.args[0] = '${PLUGIN_ROOT}/bin/server.mjs';
  fs.writeFileSync(settings, JSON.stringify(mcp, null, 2) + '\n');

  const existing = fs.lstatSync(destination, {throwIfNoEntry:false});
  if (existing) {
    if (!existing.isDirectory() || JSON.parse(fs.readFileSync(path.join(destination, 'plugin.json'), 'utf8')).name !== 'token-usage') {
      throw new Error('目标目录不是现有的 token-usage 插件，已停止安装。');
    }
    fs.mkdirSync(backupRoot, {recursive:true});
    backup = path.join(backupRoot, 'token-usage-' + Date.now());
    fs.renameSync(destination, backup);
    console.log('旧版本备份', backup);
  }
  try {
    fs.renameSync(stage, destination);
  } catch (error) {
    if (backup) fs.renameSync(backup, destination);
    throw error;
  }
  console.log('已安装 Token 消耗', destination);
  console.log('请完全退出并重新启动 Antigravity，在插件列表中确认已启用。');
} finally {
  fs.rmSync(stage, {recursive:true,force:true});
}
