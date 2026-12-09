import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformAsync } from '@babel/core';
import asyncToGenerator from '@babel/plugin-transform-async-to-generator';
import { zipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = relative => fs.readFile(path.join(root, relative));

async function collect(directory, prefix, entries) {
  for (const file of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${file.name}`;
    const target = `${prefix}/${file.name}`;
    if (file.isDirectory()) await collect(relative, target, entries);
    else if (file.isFile()) entries[target] = await read(relative);
  }
}

async function compileCardScripts(entries) {
  // 与 rear-card-bridge/tools/card-build 相同：仅 card/*.js 转换 async/await。
  for (const name of Object.keys(entries)) {
    if (!name.startsWith('card/') || !name.endsWith('.js')) continue;
    try {
      const result = await transformAsync(entries[name].toString('utf8'), {
        babelrc: false, configFile: false, sourceType: 'script',
        sourceMaps: false, compact: false, plugins: [asyncToGenerator]
      });
      entries[name] = Buffer.from(result.code);
    } catch (error) {
      throw new Error(`编译失败 ${name}: ${error.message}`);
    }
  }
  return entries;
}

export async function moduleEntries() {
  const entries = { 'module.json': await read('module.json'), 'icon.png': await read('icon.png') };
  await collect('src/card', 'card', entries);
  await collect('src/webui', 'webroot', entries);
  const core = await read('src/shared/core.js');
  const appearance = await read('src/shared/appearance.js');
  const renderer = await read('prototype/main.js');
  // 后台宿主只加载这一份入口，不解析 HTML；WebView 保持原生 async/await。
  entries['background/main.js'] = Buffer.concat([core, Buffer.from('\n'), appearance, Buffer.from('\n'), await read('src/background/main.js')]);
  for (const target of ['card', 'webroot']) {
    entries[`${target}/core.js`] = core;
    entries[`${target}/appearance.js`] = appearance;
    entries[`${target}/renderer.js`] = renderer;
    await collect('prototype/assets', `${target}/assets`, entries);
    // SVG 来源文件不是卡片运行资源，实际显示继续使用静态 PNG。
    delete entries[`${target}/assets/openai-source.svg`];
  }
  entries['webroot/preview.html'] = await read('src/preview/index.html');
  entries['webroot/preview.js'] = await read('src/preview/main.js');
  return compileCardScripts(entries);
}

export async function t3CodeModuleEntries() {
  const entries = { 'module.json': await read('t3code/module.json'), 'icon.png': await read('t3code/icon.png') };
  await collect('src/t3code/card', 'card', entries);
  await collect('src/t3code/webui', 'webroot', entries);
  const core = await read('src/t3code/core.js');
  const appearance = await read('src/shared/appearance.js');
  const renderer = await read('prototype/main.js');
  const styles = await read('src/webui/styles.css');
  const wallpapers = await read('src/webui/wallpapers.js');
  entries['background/main.js'] = Buffer.concat([core, Buffer.from('\n'), appearance, Buffer.from('\n'), await read('src/t3code/background/main.js')]);
  entries['webroot/styles.css'] = styles;
  entries['webroot/wallpapers.js'] = wallpapers;
  entries['webroot/preview.html'] = await read('src/preview/index.html');
  entries['webroot/preview.js'] = await read('src/preview/main.js');
  const claudeIcon = await read('src/t3code/assets/claude.png');
  const openaiIcon = await read('prototype/assets/openai.png');
  const cursorIcon = await read('prototype/assets/cursor.png');
  const opencodeIcon = await read('prototype/assets/opencode.png');
  const antigravityIcon = await read('src/t3code/assets/antigravity.png');
  for (const target of ['card', 'webroot']) {
    entries[`${target}/core.js`] = core;
    entries[`${target}/appearance.js`] = appearance;
    entries[`${target}/renderer.js`] = renderer;
    entries[`${target}/assets/openai.png`] = openaiIcon;
    entries[`${target}/assets/claude.png`] = claudeIcon;
    entries[`${target}/assets/cursor.png`] = cursorIcon;
    entries[`${target}/assets/opencode.png`] = opencodeIcon;
    entries[`${target}/assets/antigravity.png`] = antigravityIcon;
  }
  return compileCardScripts(entries);
}

async function writeStaticEntries(entries, baseDir, skipNames) {
  for (const [name, data] of Object.entries(entries)) {
    if (skipNames.has(name)) continue;
    const target = path.join(baseDir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }
}

export async function buildModule() {
  const entries = await moduleEntries();
  const manifest = JSON.parse(entries['module.json'].toString());
  const output = path.join(root, 'dist', `ai-usage-${manifest.version}.zip`);
  const zip = zipSync(entries);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, zip);
  // 仓库导入不执行构建：根目录同步提交与 ZIP 完全一致的静态模块。
  // module.json 本身就是根目录源码，不重复覆盖。
  await writeStaticEntries(entries, root, new Set(['module.json']));
  return { output, entries };
}

export async function buildT3CodeModule() {
  const entries = await t3CodeModuleEntries();
  const manifest = JSON.parse(entries['module.json'].toString());
  const output = path.join(root, 'dist', `t3code-usage-${manifest.version}.zip`);
  const zip = zipSync(entries);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, zip);
  const t3Root = path.join(root, 't3code');
  for (const dir of ['card', 'webroot', 'background']) {
    await fs.rm(path.join(t3Root, dir), { recursive: true, force: true });
  }
  await writeStaticEntries(entries, t3Root, new Set(['module.json', 'icon.png']));
  return { output, entries };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mainResult = await buildModule();
  console.log(`模块已生成：${path.relative(root, mainResult.output)}（${Object.keys(mainResult.entries).length} 个文件）`);
  const t3Result = await buildT3CodeModule();
  console.log(`模块已生成：${path.relative(root, t3Result.output)}（${Object.keys(t3Result.entries).length} 个文件）`);
}
