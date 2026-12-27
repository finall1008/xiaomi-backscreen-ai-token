const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test, before } = require('node:test');
const { unzipSync } = require('fflate');

let entries;
let outputPath;

before(async () => {
  const { buildT3CodeModule } = await import('../scripts/build-module.mjs');
  const result = await buildT3CodeModule();
  outputPath = result.output;
  entries = unzipSync(fs.readFileSync(outputPath));
});

const text = (name) => Buffer.from(entries[name]).toString('utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function createMemoryStorage(initial = {}) {
  const map = { ...initial };
  return {
    data: map,
    get: async (key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null),
    set: async (key, value) => {
      map[key] = value;
    },
    remove: async (key) => {
      delete map[key];
    }
  };
}

function loadCore(storage, provider) {
  const sandbox = {
    Date,
    Math,
    Promise,
    Number,
    Object,
    Array,
    String,
    Boolean,
    JSON,
    Error
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(text('card/core.js'), context, { filename: 'core.js' });
  return sandbox.T3UsageCore.create({ storage, provider });
}

test('T3 Code module ZIP satisfies manifest, QuickJS, and asset constraints', () => {
  const manifest = JSON.parse(text('module.json'));
  assert.equal(manifest.id, 'dev.finall.t3usage');
  assert.equal(manifest.apiVersion, 2);
  assert.ok(Number.isInteger(manifest.versionCode) && manifest.versionCode >= 1);
  assert.deepEqual(manifest.capabilities, ['storage', 'provider']);
  assert.deepEqual(manifest.background, { intervalMinutes: 30 });
  assert.ok(!manifest.capabilities.includes('network'));

  const bg = text('background/main.js');
  assert.ok(bg.includes('async function refresh(ctx)'), 'background keeps native async function refresh(ctx)');
  assert.ok(bg.includes('window.T3UsageCore =') || bg.includes('T3UsageCore'), 'background embeds core');
  assert.ok(!bg.includes('getContext('), 'background does not touch Canvas');

  const scripts = [...text('webroot/index.html').matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['bridge-shim.js', 'core.js', 'appearance.js', 'wallpapers.js', 'main.js']);

  for (const name of ['main.js', 'core.js']) {
    assert.ok(!/\basync\s+function\b/.test(text('card/' + name)), `${name} has no native async function`);
  }

  for (const asset of ['openai.png', 'claude.png', 'cursor.png', 'opencode.png', 'antigravity.png']) {
    assert.ok(entries[`card/assets/${asset}`], `card/assets/${asset} exists`);
    assert.ok(entries[`webroot/assets/${asset}`], `webroot/assets/${asset} exists`);
  }
});

test('t3code/ repository files match the release ZIP byte for byte and reference valid entries', () => {
  for (const [name, bytes] of Object.entries(entries)) {
    const repoPath = path.join('t3code', name);
    assert.deepEqual(fs.readFileSync(repoPath), Buffer.from(bytes), repoPath);
  }
  for (const html of ['card/index.html', 'webroot/index.html', 'webroot/preview.html']) {
    const base = html.slice(0, html.lastIndexOf('/') + 1);
    for (const match of text(html).matchAll(/(?:src|href)="([^"]+)"/g)) {
      if (match[1] === 'bridge-shim.js') continue;
      assert.ok(entries[base + match[1]], `${html} references ${match[1]}`);
    }
  }
});

test('T3UsageCore discovers providers, preserves cache on failure, respects selection, and maps drivers cleanly', async () => {
  const storage = createMemoryStorage();
  const sampleSnapshot = {
    schemaVersion: 1,
    generatedAt: 1788620000,
    sourceState: 'live',
    items: [
      {
        id: 'pool:codex',
        kind: 'pool',
        driver: 'codex',
        name: 'Codex',
        plan: 'Pro',
        accentColor: '#e6e6e6',
        updatedAt: 1788620000000, // 毫秒兜底兼容
        windows: [{ id: 'session', kind: 'session', title: '5 小时窗口', usedPercent: 42, windowSeconds: 18000, resetAt: 1788625000 }]
      },
      {
        id: 'pool:claudeAgent',
        kind: 'pool',
        driver: 'claudeAgent',
        name: 'Claude Code',
        accentColor: '#d97757',
        updatedAt: 1788620000,
        windows: [{ id: 'session', kind: 'session', title: '5 小时窗口', usedPercent: 15, windowSeconds: 18000 }]
      },
      {
        id: 'pool:grok',
        kind: 'pool',
        driver: 'grok',
        name: 'Grok',
        accentColor: '#a1a1aa',
        updatedAt: 1788620000,
        windows: []
      },
      {
        id: 'pool:cursor',
        kind: 'pool',
        driver: 'cursor',
        name: 'Cursor',
        updatedAt: 1788620000,
        windows: []
      },
      {
        id: 'http:env-1:team:acct',
        kind: 'http',
        driver: 'http',
        name: 'Team Pool',
        accentColor: '#5b9bbd',
        updatedAt: 1788620000,
        windows: []
      }
    ]
  };

  let failWith = null;
  const calls = [];
  const provider = {
    list: async () => [
      { packageName: 'other.app', authority: 'other.provider', providerId: 'other.id', label: 'Other' },
      { packageName: 'com.t3tools.t3code.preview', authority: 'com.t3tools.t3code.preview.rear_card_provider', providerId: 't3code', label: 'T3 Code Preview', versionName: '2.4.0' }
    ],
    call: async (req) => {
      calls.push(req);
      if (failWith) throw failWith;
      return sampleSnapshot;
    }
  };

  const client = loadCore(storage, provider);
  assert.equal(client.cardConfig ? true : false, true);
  assert.equal(
    vm.runInNewContext(text('card/core.js') + '\nT3UsageCore.logoForDriver("antigravity")'),
    'assets/antigravity.png'
  );
  const discovered = await client.discover();
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].authority, 'com.t3tools.t3code.preview.rear_card_provider');

  const synced = await client.sync({ refresh: false });
  assert.equal(calls.at(-1).method, 'get_snapshot');
  assert.equal(synced.items[0].updatedAt, 1788620000);
  assert.equal(synced.items[0].logoAsset, 'assets/openai.png');
  assert.equal(synced.items[1].logoAsset, 'assets/claude.png');
  assert.equal(synced.items[2].logoAsset, undefined);
  assert.equal(synced.items[2].accentColor, '#a1a1aa');

  // 默认最多选 4 项。
  let cfg = await client.cardConfig();
  assert.equal(cfg.title, 'T3 Code 用量');
  assert.equal(cfg.providers.length, 4);

  // 自定义置空不会回退到默认全选。
  await client.setVisible([]);
  cfg = await client.cardConfig();
  assert.equal(cfg.providers.length, 0);
  assert.match(cfg.emptyMessage, /勾选/);

  await client.setVisible(['pool:claudeAgent', 'pool:grok']);
  cfg = await client.cardConfig();
  assert.deepEqual(Array.from(cfg.providers.map((p) => p.id)), ['pool:claudeAgent', 'pool:grok']);
  const orderedState = await client.state();
  assert.deepEqual(
    Array.from(orderedState.items.map((item) => [item.id, item.selected])),
    [
      ['pool:claudeAgent', true],
      ['pool:grok', true],
      ['pool:codex', false],
      ['pool:cursor', false],
      ['http:env-1:team:acct', false]
    ]
  );

  // 反向排序时，state().items 与 cardConfig().providers 保持用户设定的顺序。
  await client.setVisible(['http:env-1:team:acct', 'pool:codex', 'pool:claudeAgent']);
  cfg = await client.cardConfig();
  assert.deepEqual(
    Array.from(cfg.providers.map((p) => p.id)),
    ['http:env-1:team:acct', 'pool:codex', 'pool:claudeAgent']
  );
  const reorderedState = await client.state();
  assert.deepEqual(
    Array.from(reorderedState.items.map((item) => [item.id, item.selected])),
    [
      ['http:env-1:team:acct', true],
      ['pool:codex', true],
      ['pool:claudeAgent', true],
      ['pool:grok', false],
      ['pool:cursor', false]
    ]
  );

  await client.setVisible(['pool:claudeAgent', 'pool:grok']);
  cfg = await client.cardConfig();
  assert.deepEqual(Array.from(cfg.providers.map((p) => p.id)), ['pool:claudeAgent', 'pool:grok']);

  // 失败时保留之前同步到的快照。
  failWith = Object.assign(new Error('permission required'), { code: 'PERMISSION_REQUIRED' });
  await assert.rejects(() => client.sync({ refresh: true }), /设置 → 通用 → 背屏卡片桥/);
  assert.equal(calls.at(-1).method, 'refresh');
  const afterFailure = await client.cardConfig();
  assert.equal(afterFailure.providers.length, 2);

  failWith = Object.assign(new Error('disabled'), { code: 'DISABLED' });
  await assert.rejects(() => client.sync({ refresh: true }), /设置 → 通用 → 背屏卡片桥/);

  failWith = Object.assign(new Error('denied'), { code: 'CALLER_DENIED' });
  await assert.rejects(() => client.sync(), /拒绝了当前卡片桥/);

  failWith = Object.assign(
    new Error('Unknown authority com.t3tools.t3code.preview.rear_card_provider'),
    { code: 'INVALID_ARGS' }
  );
  await assert.rejects(() => client.sync(), (err) => {
    assert.equal(err.code, 'WAKE_BLOCKED');
    assert.match(err.message, /自启动/);
    return true;
  });
  const afterWakeBlocked = await client.cardConfig();
  assert.equal(afterWakeBlocked.providers.length, 2);
});

test('background runner uses get_snapshot on push triggers and refresh on periodic runs', async () => {
  const storage = createMemoryStorage();
  const calls = [];
  const snapshots = [];
  const provider = {
    list: async () => [
      { packageName: 'com.t3tools.t3code.preview', authority: 'com.t3tools.t3code.preview.rear_card_provider', providerId: 't3code', label: 'T3 Code Preview' }
    ],
    call: async (req) => {
      calls.push(req);
      return {
        schemaVersion: 1,
        generatedAt: 1788620100,
        sourceState: 'live',
        items: [{ id: 'pool:codex', kind: 'pool', driver: 'codex', name: 'Codex', updatedAt: 1788620100, windows: [] }]
      };
    }
  };
  const bridge = {
    storage,
    provider,
    card: {
      readSnapshot: () => null,
      saveSnapshot: async (snap) => { snapshots.push(snap); }
    }
  };
  const sandbox = { bridge, Promise, Date, Math, Number, Object, Array, String, Boolean, JSON, Error };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(text('background/main.js'), ctx, { filename: 'background/main.js' });

  await sandbox.refresh({ trigger: 'provider_updated', authority: 'com.t3tools.t3code.preview.rear_card_provider' });
  assert.equal(calls[0].method, 'get_snapshot');
  assert.equal(snapshots.at(-1).config.title, 'T3 Code 用量');
  assert.equal(snapshots.at(-1).config.providers[0].logoAsset, 'assets/openai.png');

  // 非 T3 Code 提供方的推送必须直接忽略，既不调用对方 provider 也不覆写快照。
  const callsBeforeUnrelated = calls.length;
  const snapshotsBeforeUnrelated = snapshots.length;
  await sandbox.refresh({ trigger: 'provider_updated', authority: 'dev.finall.ninebotrearcard.provider' });
  assert.equal(calls.length, callsBeforeUnrelated);
  assert.equal(snapshots.length, snapshotsBeforeUnrelated);

  await sandbox.refresh();
  assert.equal(calls[1].method, 'refresh');
});

test('compiled card renders synchronous snapshot first and triggers provider refresh on pull', async () => {
  const storage = createMemoryStorage();
  const frames = [];
  const texts = [];
  const calls = [];
  const listeners = {};
  let sharedSnapshot = {
    schemaVersion: 1,
    config: {
      title: 'T3 Code 用量',
      updatedAt: 1788620000,
      providers: [{ id: 'pool:codex', name: 'Codex', updatedAt: 1788620000, windows: [{ title: '5h', usedPercent: 31, windowSeconds: 18000 }] }]
    }
  };
  const ctx2d = new Proxy({
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: (v) => ({ width: String(v).length * 12 }),
    fillText: (v) => { texts.push(String(v)); }
  }, { get: (t, k) => t[k] || (() => {}) });
  const canvas = { getContext: () => ctx2d, addEventListener: () => {}, getBoundingClientRect: () => ({ width: 912, height: 596 }) };
  const bridge = {
    storage,
    provider: {
      list: async () => [{ providerId: 't3code', authority: 't3.auth', label: 'T3 Code' }],
      call: async (req) => {
        calls.push(req);
        return {
          schemaVersion: 1,
          generatedAt: 1788620200,
          sourceState: 'live',
          items: [{ id: 'pool:codex', kind: 'pool', driver: 'codex', name: 'Codex', updatedAt: 1788620200, windows: [{ id: 'session', kind: 'session', title: '5h', usedPercent: 55, windowSeconds: 18000 }] }]
        };
      }
    },
    card: {
      readSnapshot: () => sharedSnapshot,
      saveSnapshot: (val) => { sharedSnapshot = JSON.parse(JSON.stringify(val)); },
      onRefresh: (fn) => { listeners.refresh = fn; }
    }
  };
  const document = { hidden: false, visibilityState: 'visible', getElementById: () => canvas, addEventListener: () => {} };
  const sandbox = {
    bridge,
    document,
    Promise,
    Date,
    Math,
    Number,
    Object,
    Array,
    String,
    Boolean,
    JSON,
    Error,
    Image: class {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => frames.push(fn)
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  for (const name of ['appearance.js', 'bootstrap.js', 'renderer.js', 'core.js', 'main.js']) {
    vm.runInContext(text('card/' + name), context, { filename: name });
  }
  frames.splice(0).forEach((fn) => fn(Date.now()));
  assert.ok(texts.includes('31'), 'initial frame uses synchronous snapshot');
  await tick();
  await tick();
  await tick();
  assert.equal(calls[0].method, 'get_snapshot');
  frames.splice(0).forEach((fn) => fn(Date.now()));
  assert.ok(texts.includes('55'), 'updated after silent get_snapshot');
});

test('t3code running card updates wallpaper immediately when shared snapshot changes appearance', async () => {
  const storage = createMemoryStorage();
  const frames = [];
  const drawn = [];
  let now = 1000;
  class Clock extends Date { static now() { return now; } }
  class CardImage {
    set src(value) {
      this.source = value;
      this.complete = value.startsWith('data:image/');
      this.width = this.complete ? 912 : 0;
      this.height = this.complete ? 596 : 0;
    }
    get src() { return this.source; }
  }
  const wp1 = { id: 'w1', sharp: 'data:image/jpeg;base64,AA==', blur: 'data:image/jpeg;base64,Ag==' };
  const wp2 = { id: 'w2', sharp: 'data:image/jpeg;base64,AQ==', blur: 'data:image/jpeg;base64,Ag==' };
  const baseConfig = {
    title: 'T3 Code 用量',
    updatedAt: 1788620000,
    providers: [{ id: 'pool:codex', name: 'Codex', updatedAt: 1788620000, windows: [{ title: '5h', usedPercent: 31, windowSeconds: 18000 }] }]
  };
  let onSnapshotChangeCb = null;
  let saveCalls = 0;
  let sharedSnapshot = { schemaVersion: 1, config: baseConfig, appearance: { revision: 1, images: [wp1] }, wallpaperId: 'w1' };
  const ctx2d = new Proxy({
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: (v) => ({ width: String(v).length * 12 }),
    drawImage: (img) => { drawn.push(img.source); }
  }, { get: (t, k) => t[k] || (() => {}) });
  const canvas = { getContext: () => ctx2d, addEventListener: () => {}, getBoundingClientRect: () => ({ width: 912, height: 596 }) };
  const bridge = {
    storage,
    provider: { list: async () => [], call: async () => { throw new Error('offline'); } },
    card: {
      readSnapshot: () => sharedSnapshot,
      saveSnapshot: (val) => { saveCalls++; sharedSnapshot = JSON.parse(JSON.stringify(val)); },
      onRefresh: () => {},
      onSnapshotChange: (fn) => { onSnapshotChangeCb = fn; }
    }
  };
  const document = { hidden: false, visibilityState: 'visible', getElementById: () => canvas, addEventListener: () => {} };
  const sandbox = {
    bridge, document, Promise, Date: Clock, Math, Number, Object, Array, String, Boolean, JSON, Error,
    Image: CardImage, setTimeout, clearTimeout, requestAnimationFrame: (fn) => frames.push(fn)
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  for (const name of ['appearance.js', 'bootstrap.js', 'renderer.js', 'core.js', 'main.js']) {
    vm.runInContext(text('card/' + name), context, { filename: name });
  }
  const flush = (advance = 500) => {
    now += advance;
    drawn.length = 0;
    frames.splice(0).forEach((fn) => fn(now));
  };
  flush(100);
  assert.ok(drawn.includes(wp1.sharp));
  assert.equal(typeof onSnapshotChangeCb, 'function');
  await tick(); await tick();
  const savesAfterInit = saveCalls;

  // 同时更新 config 与清除壁纸（通过事件驱动 onSnapshotChange，不回传重复大快照）
  const nextConfig = { ...baseConfig, updatedAt: 1788620999 };
  sharedSnapshot = { schemaVersion: 1, config: nextConfig, appearance: { revision: 2, images: [] } };
  onSnapshotChangeCb(sharedSnapshot);
  flush(33);
  assert.ok(!drawn.includes(wp1.sharp), 'config 与 appearance 同时变化时立即清除旧壁纸');
  assert.equal(saveCalls, savesAfterInit, '接收桥端共享快照不再反向 saveSnapshot 回声');

  // 纯切换新壁纸
  sharedSnapshot = { schemaVersion: 1, config: nextConfig, appearance: { revision: 3, images: [wp2] } };
  onSnapshotChangeCb(sharedSnapshot);
  flush(33);
  assert.ok(drawn.includes(wp2.sharp), '纯壁纸变更立即应用新壁纸');
  assert.equal(saveCalls, savesAfterInit, '纯壁纸变更接收不回传 saveSnapshot');
});

test('t3code webui supports reordering visible items and preserves order on toggle', async () => {
  const storage = createMemoryStorage();
  const snapshots = [];
  const posted = [];
  let refreshCount = 0;

  const sampleSnapshot = {
    schemaVersion: 1,
    generatedAt: 1788620000,
    sourceState: 'live',
    items: [
      { id: 'pool:codex', kind: 'pool', driver: 'codex', name: 'Codex', updatedAt: 1788620000, windows: [] },
      { id: 'pool:claudeAgent', kind: 'pool', driver: 'claudeAgent', name: 'Claude Code', updatedAt: 1788620000, windows: [] },
      { id: 'pool:cursor', kind: 'pool', driver: 'cursor', name: 'Cursor', updatedAt: 1788620000, windows: [] },
      { id: 'pool:opencode', kind: 'pool', driver: 'opencode', name: 'OpenCode', updatedAt: 1788620000, windows: [] },
      { id: 'http:team', kind: 'http', driver: 'http', name: 'Team Pool', updatedAt: 1788620000, windows: [] }
    ]
  };

  function parseHtmlControls(html) {
    const checkboxes = [];
    for (const match of html.matchAll(/<input class="item-toggle"[^>]*data-id="([^"]+)"([^>]*)>/g)) {
      const attrs = match[2];
      const node = {
        id: match[1],
        checked: /\schecked\b/.test(attrs),
        disabled: /\sdisabled\b/.test(attrs),
        listeners: {},
        getAttribute(name) { return name === 'data-id' ? this.id : null; },
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
      };
      checkboxes.push(node);
    }
    const moveButtons = [];
    for (const match of html.matchAll(/<button[^>]*class="[^"]*item-move[^"]*"[^>]*data-id="([^"]+)"[^>]*data-dir="(-?1)"([^>]*)>/g)) {
      const attrs = match[3];
      const node = {
        id: match[1],
        dir: match[2],
        disabled: /\sdisabled\b/.test(attrs),
        listeners: {},
        getAttribute(name) {
          if (name === 'data-id') return this.id;
          if (name === 'data-dir') return this.dir;
          return null;
        },
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
      };
      moveButtons.push(node);
    }
    return { checkboxes, moveButtons };
  }

  function makeElement(id) {
    let rawHtml = '';
    let parsed = { checkboxes: [], moveButtons: [] };
    return {
      id,
      hidden: false,
      disabled: false,
      textContent: '',
      className: '',
      listeners: {},
      get innerHTML() { return rawHtml; },
      set innerHTML(val) {
        rawHtml = String(val);
        parsed = parseHtmlControls(rawHtml);
      },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      querySelectorAll(selector) {
        if (selector === '.item-toggle') return parsed.checkboxes;
        if (selector === '.item-move') return parsed.moveButtons;
        return [];
      },
      contentDocument: { readyState: 'complete' },
      contentWindow: { postMessage(msg) { posted.push(msg); } }
    };
  }

  const elements = {};
  const document = {
    getElementById(id) { return elements[id] || (elements[id] = makeElement(id)); },
    querySelectorAll() { return []; },
    addEventListener() {}
  };

  const bridge = {
    storage,
    provider: {
      list: async () => [
        { packageName: 'com.t3tools.t3code', authority: 't3.auth', providerId: 't3code', label: 'T3 Code', versionName: '2.4.0' }
      ],
      call: async (req) => {
        if (req.method === 'get_status') return { enabled: true };
        return sampleSnapshot;
      }
    },
    card: {
      saveSnapshot: async (snap) => { snapshots.push(JSON.parse(JSON.stringify(snap))); },
      requestRefresh: async () => { refreshCount += 1; }
    }
  };

  const sandbox = {
    bridge,
    document,
    Promise,
    Date,
    Math,
    Number,
    Object,
    Array,
    String,
    Boolean,
    JSON,
    Error,
    isFinite
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(text('webroot/core.js'), ctx, { filename: 'core.js' });
  vm.runInContext(text('webroot/appearance.js'), ctx, { filename: 'appearance.js' });
  vm.runInContext(text('webroot/main.js'), ctx, { filename: 'main.js' });

  const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
  };
  await settle();

  const providersEl = elements.providers;
  assert.equal(elements['selected-count'].textContent, '4 / 4');
  assert.match(providersEl.innerHTML, /第 1 位/);
  assert.match(providersEl.innerHTML, /第 4 位/);

  // 初始边界状态：第 1 项禁止上移，第 4 项禁止下移，未勾选第 5 项无排序按钮。
  let moves = providersEl.querySelectorAll('.item-move');
  assert.equal(moves.length, 8);
  assert.equal(moves[0].id, 'pool:codex');
  assert.equal(moves[0].dir, '-1');
  assert.equal(moves[0].disabled, true);
  assert.equal(moves[1].disabled, false);
  assert.equal(moves[6].id, 'pool:opencode');
  assert.equal(moves[6].disabled, false);
  assert.equal(moves[7].dir, '1');
  assert.equal(moves[7].disabled, true);

  // 点击第 2 项（Claude Code）上移：顺序变为 [claudeAgent, codex, cursor, opencode]。
  const claudeUp = moves.find((b) => b.id === 'pool:claudeAgent' && b.dir === '-1');
  await claudeUp.listeners.click[0]({ currentTarget: claudeUp });
  await settle();

  assert.deepEqual(
    Array.from(storage.data['t3.visible'].ids),
    ['pool:claudeAgent', 'pool:codex', 'pool:cursor', 'pool:opencode']
  );
  assert.deepEqual(
    snapshots.at(-1).config.providers.map((p) => p.id),
    ['pool:claudeAgent', 'pool:codex', 'pool:cursor', 'pool:opencode']
  );
  assert.deepEqual(
    Array.from(posted.at(-1).config.providers, (p) => p.id),
    ['pool:claudeAgent', 'pool:codex', 'pool:cursor', 'pool:opencode']
  );
  assert.ok(refreshCount >= 2);

  // 取消勾选第 2 项（Codex），其余已选项顺序保持不变。
  let boxes = providersEl.querySelectorAll('.item-toggle');
  const codexBox = boxes.find((b) => b.id === 'pool:codex');
  codexBox.checked = false;
  await codexBox.listeners.change[0]({ currentTarget: codexBox });
  await settle();
  assert.deepEqual(
    Array.from(storage.data['t3.visible'].ids),
    ['pool:claudeAgent', 'pool:cursor', 'pool:opencode']
  );

  // 勾选第 5 项（Team Pool），应追加到当前已选顺序末尾。
  boxes = providersEl.querySelectorAll('.item-toggle');
  const teamBox = boxes.find((b) => b.id === 'http:team');
  teamBox.checked = true;
  await teamBox.listeners.change[0]({ currentTarget: teamBox });
  await settle();
  assert.deepEqual(
    Array.from(storage.data['t3.visible'].ids),
    ['pool:claudeAgent', 'pool:cursor', 'pool:opencode', 'http:team']
  );

  // 将最后一项（Team Pool）上移一位，验证调序与快照更新。
  moves = providersEl.querySelectorAll('.item-move');
  const teamUp = moves.find((b) => b.id === 'http:team' && b.dir === '-1');
  await teamUp.listeners.click[0]({ currentTarget: teamUp });
  await settle();
  assert.deepEqual(
    Array.from(storage.data['t3.visible'].ids),
    ['pool:claudeAgent', 'pool:cursor', 'http:team', 'pool:opencode']
  );
  assert.deepEqual(
    snapshots.at(-1).config.providers.map((p) => p.id),
    ['pool:claudeAgent', 'pool:cursor', 'http:team', 'pool:opencode']
  );
});

test('t3code webui surfaces Chinese wake-blocked guidance on Unknown authority error', async () => {
  const storage = createMemoryStorage();
  const elements = {};
  const makeEl = (id) => ({
    id,
    hidden: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    className: '',
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    querySelectorAll() { return []; },
    contentDocument: { readyState: 'complete' },
    contentWindow: { postMessage() {} }
  });
  const document = {
    getElementById(id) { return elements[id] || (elements[id] = makeEl(id)); },
    querySelectorAll() { return []; },
    addEventListener() {}
  };
  const bridge = {
    storage,
    provider: {
      list: async () => [
        { packageName: 'com.t3tools.t3code.preview', authority: 'com.t3tools.t3code.preview.rear_card_provider', providerId: 't3code', label: 'T3 Code' }
      ],
      call: async () => {
        throw Object.assign(new Error('Unknown authority com.t3tools.t3code.preview.rear_card_provider'), { code: 'INVALID_ARGS' });
      }
    },
    card: {
      saveSnapshot: async () => {},
      requestRefresh: async () => {}
    }
  };
  const sandbox = {
    bridge, document, Promise, Date, Math, Number, Object, Array, String, Boolean, JSON, Error, isFinite
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(text('webroot/core.js'), ctx, { filename: 'core.js' });
  vm.runInContext(text('webroot/appearance.js'), ctx, { filename: 'appearance.js' });
  vm.runInContext(text('webroot/main.js'), ctx, { filename: 'main.js' });

  for (let i = 0; i < 8; i++) await tick();

  assert.equal(elements['source-badge'].textContent, '唤醒被拦截');
  assert.equal(elements['source-guide'].hidden, false);
  assert.match(elements['source-guide'].textContent, /自启动/);
  assert.match(elements['global-error'].textContent, /系统拦截了后台唤醒 T3 Code/);
});
