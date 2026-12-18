import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);
const outDir = path.join(root, 'token-usage');
fs.mkdirSync(path.join(outDir, 'bin'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'app'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

// 1. Bundle MCP server into a standalone ESM file (Node 20+, no node_modules needed at runtime)
const serverResult = await build({
  metafile: true,
  entryPoints: [path.join(root, 'src', 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(outDir, 'bin', 'server.mjs'),
  banner: {
    js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`,
  },
  minify: false,
});

// 2. Bundle MCP App client JS (with @modelcontextprotocol/ext-apps) into memory and inline into single HTML
const appResult = await build({
  metafile: true,
  entryPoints: [path.join(root, 'src', 'app.ts')],
  bundle: true,
  platform: 'browser',
  target: ['es2022'],
  format: 'iife',
  write: false,
  minify: true,
});

const jsCode = appResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const cssCode = fs.readFileSync(path.join(root, 'src', 'app.css'), 'utf8');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Token 消耗</title>
  <style>${cssCode}</style>
</head>
<body>
  <div id="app"></div>
  <div id="toast" class="toast"></div>
  <script>${jsCode}</script>
</body>
</html>
`;

fs.writeFileSync(path.join(outDir, 'app', 'index.html'), html, 'utf8');
fs.copyFileSync(path.join(root, 'src', 'logo.svg'), path.join(outDir, 'assets', 'logo.svg'));

const serverSize = (fs.statSync(path.join(outDir, 'bin', 'server.mjs')).size / 1024).toFixed(1);
const htmlSize = (fs.statSync(path.join(outDir, 'app', 'index.html')).size / 1024).toFixed(1);
console.log(`Built successfully: server.mjs (${serverSize} KiB), index.html (${htmlSize} KiB)`);

// Retain notices for the packages esbuild actually includes, without machine paths.
const packages = new Set();
for (const result of [serverResult,appResult]) {
  for (const file of Object.keys(result.metafile.inputs)) {
    const m = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (m) packages.add(m[1]);
  }
}
const notices = [];
for (const dir of [...packages].sort()) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  const files = fs.readdirSync(dir).filter(f=>/^(license|notice|copying)(\.(md|txt))?$/i.test(f)).sort();
  if (!files.length) throw new Error('Missing license for '+name);
  notices.push(name+' '+version+'\n'+files.map(f=>fs.readFileSync(path.join(dir,f),'utf8').trim().replace(/[ \t]+$/gm,'')).join('\n'));
}
fs.writeFileSync(path.join(outDir,'THIRD_PARTY_NOTICES.txt'),notices.join('\n\n'+'-'.repeat(72)+'\n\n')+'\n');
