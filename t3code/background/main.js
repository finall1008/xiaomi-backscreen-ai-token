// T3 Code 用量卡片核心（无 ES Module、纯 ES5，兼容设置页 WebView 与 QuickJS 宿主）
(function (root) {
  'use strict';

  var PROVIDER_ID = 't3code';
  var MAX_CARD_PROVIDERS = 4;
  var KEYS = {
    authority: 't3.authority',
    visible: 't3.visible',
    snapshot: 't3.snapshot',
    error: 't3.lastError'
  };
  var DRIVER_LOGO = {
    codex: 'assets/openai.png',
    claude: 'assets/claude.png',
    claudeAgent: 'assets/claude.png',
    cursor: 'assets/cursor.png',
    opencode: 'assets/opencode.png',
    antigravity: 'assets/antigravity.png'
  };
  var SOURCE_HINTS = {
    cached_offline: '环境离线 · 显示缓存',
    cached_app_stopped: 'T3 Code 未在前台 · 显示缓存',
    cached_timeout: '刷新超时 · 显示缓存'
  };

  function nowSeconds() {
    return Math.floor(Date.now() / 1000);
  }

  function toEpochSeconds(value) {
    var num = Number(value);
    if (!isFinite(num) || num <= 0) return 0;
    return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
  }

  function clampPercent(value) {
    var num = Number(value);
    if (!isFinite(num)) return 0;
    return Math.max(0, Math.min(100, Math.round(num)));
  }

  function safeJsonParse(raw) {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); }
    catch (_) { return null; }
  }

  function logoForDriver(driver) {
    var key = typeof driver === 'string' ? driver : '';
    return Object.prototype.hasOwnProperty.call(DRIVER_LOGO, key) ? DRIVER_LOGO[key] : '';
  }

  function describeError(error) {
    var code = error && error.code ? String(error.code) : '';
    var rawMessage = error && error.message ? String(error.message) : '';
    if (code === 'PERMISSION_REQUIRED' || code === 'DISABLED') {
      return {
        code: code,
        message: '请在 T3 Code 的「设置 → 通用 → 背屏卡片桥」中开启「向背屏卡片桥共享用量」'
      };
    }
    if (code === 'CALLER_DENIED') {
      return { code: code, message: 'T3 Code 拒绝了当前卡片桥应用的访问' };
    }
    if (code === 'TIMEOUT') {
      return { code: code, message: '连接 T3 Code 超时，已保留上次缓存' };
    }
    if (code === 'WAKE_BLOCKED' || /unknown authority/i.test(rawMessage)) {
      return {
        code: 'WAKE_BLOCKED',
        message: '系统拦截了后台唤醒 T3 Code，请先打开 T3 Code 或在系统设置中为其开启自启动 / 关联启动'
      };
    }
    if (code === 'PROVIDER_NOT_FOUND' || code === 'PROVIDER_UNAVAILABLE' || code === 'NOT_FOUND') {
      return { code: code, message: '无法连接到本机 T3 Code 数据提供方' };
    }
    if (code === 'NOT_INSTALLED') {
      return { code: code, message: rawMessage || '未检测到支持背屏桥接的 T3 Code 应用' };
    }
    return {
      code: code || 'SYNC_FAILED',
      message: rawMessage || '同步失败，请稍后重试'
    };
  }

  function normalizeWindow(win) {
    if (!win || typeof win !== 'object') return null;
    if (typeof win.usedPercent !== 'number' || !isFinite(win.usedPercent)) return null;
    var out = {
      id: typeof win.id === 'string' && win.id ? win.id : 'window',
      kind: typeof win.kind === 'string' && win.kind ? win.kind : 'other',
      title: typeof win.title === 'string' && win.title ? win.title : '用量窗口',
      usedPercent: clampPercent(win.usedPercent),
      windowSeconds: typeof win.windowSeconds === 'number' && isFinite(win.windowSeconds) && win.windowSeconds >= 0
        ? Math.round(win.windowSeconds)
        : 0
    };
    var resetAt = toEpochSeconds(win.resetAt);
    if (resetAt > 0) out.resetAt = resetAt;
    return out;
  }

  function normalizeItem(item, sourceState) {
    if (!item || typeof item !== 'object') return null;
    var id = typeof item.id === 'string' ? item.id.trim() : '';
    var driver = typeof item.driver === 'string' ? item.driver.trim() : '';
    var name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : (driver || id);
    if (!id || !name) return null;

    var windows = [];
    var rawWindows = Array.isArray(item.windows) ? item.windows : [];
    for (var i = 0; i < rawWindows.length; i++) {
      var normalized = normalizeWindow(rawWindows[i]);
      if (normalized) windows.push(normalized);
    }

    var details = [];
    var rawDetails = Array.isArray(item.details) ? item.details : [];
    for (var d = 0; d < rawDetails.length; d++) {
      if (typeof rawDetails[d] === 'string' && rawDetails[d].trim()) {
        details.push(rawDetails[d].trim());
      }
    }

    var out = {
      id: id,
      kind: item.kind === 'http' ? 'http' : 'pool',
      driver: driver || id,
      name: name,
      updatedAt: toEpochSeconds(item.updatedAt),
      windows: windows
    };
    if (typeof item.plan === 'string' && item.plan.trim()) out.plan = item.plan.trim();
    if (typeof item.accentColor === 'string' && item.accentColor.trim()) out.accentColor = item.accentColor.trim();
    var logo = logoForDriver(out.driver);
    if (logo) out.logoAsset = logo;
    if (details.length) out.details = details;
    var hint = typeof item.hint === 'string' && item.hint.trim()
      ? item.hint.trim()
      : (SOURCE_HINTS[sourceState] || '');
    if (hint) out.hint = hint;
    return out;
  }

  function normalizeSnapshot(raw, authority) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || !Array.isArray(raw.items)) {
      return null;
    }
    var sourceState = typeof raw.sourceState === 'string' && raw.sourceState ? raw.sourceState : 'live';
    var items = [];
    for (var i = 0; i < raw.items.length; i++) {
      var item = normalizeItem(raw.items[i], sourceState);
      if (item) items.push(item);
    }
    return {
      schemaVersion: 1,
      authority: typeof authority === 'string' ? authority : '',
      generatedAt: toEpochSeconds(raw.generatedAt),
      fetchedAt: toEpochSeconds(raw.fetchedAt) || nowSeconds(),
      sourceState: sourceState,
      items: items
    };
  }

  function readVisibleConfig(raw) {
    var parsed = safeJsonParse(raw);
    if (Array.isArray(parsed)) {
      return { customized: true, ids: dedupeVisibleIds(parsed) };
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.ids)) {
      return {
        customized: parsed.customized !== false,
        ids: dedupeVisibleIds(parsed.ids)
      };
    }
    return { customized: false, ids: [] };
  }

  function dedupeVisibleIds(ids) {
    var seen = {};
    var out = [];
    if (!Array.isArray(ids)) return out;
    for (var i = 0; i < ids.length; i++) {
      var id = typeof ids[i] === 'string' ? ids[i].trim() : '';
      if (!id || seen[id]) continue;
      seen[id] = true;
      out.push(id);
      if (out.length >= MAX_CARD_PROVIDERS) break;
    }
    return out;
  }

  function selectT3Providers(list) {
    var out = [];
    var raw = Array.isArray(list) ? list : [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (!item || typeof item !== 'object') continue;
      if (item.providerId === PROVIDER_ID) out.push(item);
    }
    return out;
  }

  function create(options) {
    var opts = options || {};
    var storage = opts.storage;
    var provider = opts.provider;
    if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
      throw new Error('缺少 bridge.storage');
    }

    function readKey(key) {
      return Promise.resolve().then(function () {
        return storage.get(key);
      }).then(safeJsonParse, function () { return null; });
    }

    function writeKey(key, value) {
      return Promise.resolve().then(function () {
        return storage.set(key, value);
      });
    }

    function removeKey(key) {
      if (typeof storage.remove === 'function') {
        return Promise.resolve().then(function () {
          return storage.remove(key);
        }).catch(function () {});
      }
      return writeKey(key, null).catch(function () {});
    }

    function discover() {
      if (!provider || typeof provider.list !== 'function') {
        return Promise.resolve([]);
      }
      return Promise.resolve().then(function () {
        return provider.list();
      }).then(function (list) {
        return selectT3Providers(list);
      });
    }

    function setAuthority(authority) {
      var trimmed = typeof authority === 'string' ? authority.trim() : '';
      return writeKey(KEYS.authority, trimmed).then(function () {
        return removeKey(KEYS.error);
      }).then(function () {
        return trimmed;
      });
    }

    function setVisible(ids) {
      var cleaned = dedupeVisibleIds(ids);
      return writeKey(KEYS.visible, { customized: true, ids: cleaned }).then(function () {
        return cleaned;
      });
    }

    function getStatus(authority) {
      if (!provider || typeof provider.call !== 'function') {
        return Promise.reject(Object.assign(new Error('当前卡片桥不支持提供方接口'), { code: 'UNSUPPORTED' }));
      }
      return Promise.resolve().then(function () {
        return provider.call({ authority: authority, method: 'get_status', timeoutMs: 4000 });
      });
    }

    function recordError(err, authority) {
      var described = describeError(err);
      var payload = {
        code: described.code,
        message: described.message,
        updatedAt: nowSeconds()
      };
      if (authority) payload.authority = authority;
      return writeKey(KEYS.error, payload).catch(function () {}).then(function () {
        return payload;
      });
    }

    function resolveAuthority(requested) {
      if (typeof requested === 'string' && requested.trim()) {
        return Promise.resolve(requested.trim());
      }
      return Promise.all([readKey(KEYS.authority), discover()]).then(function (pair) {
        var saved = typeof pair[0] === 'string' ? pair[0].trim() : '';
        var list = pair[1] || [];
        if (!list.length) {
          var err = new Error('未检测到支持背屏桥接的 T3 Code 应用');
          err.code = 'NOT_INSTALLED';
          throw err;
        }
        var found = false;
        for (var i = 0; i < list.length; i++) {
          if (list[i].authority === saved) { found = true; break; }
        }
        var chosen = found ? saved : String(list[0].authority || '');
        if (!chosen) {
          var invalid = new Error('T3 Code 提供方缺少 authority');
          invalid.code = 'NOT_INSTALLED';
          throw invalid;
        }
        if (chosen !== saved) {
          return writeKey(KEYS.authority, chosen).then(function () { return chosen; });
        }
        return chosen;
      });
    }

    function sync(syncOptions) {
      var optsSync = syncOptions || {};
      var useRefresh = Boolean(optsSync.refresh);
      var activeAuthority = '';
      if (!provider || typeof provider.call !== 'function') {
        var unsupported = new Error('当前卡片桥不支持外部提供方接口');
        unsupported.code = 'UNSUPPORTED';
        return recordError(unsupported, '').then(function () { throw unsupported; });
      }
      return resolveAuthority(optsSync.authority).then(function (authority) {
        activeAuthority = authority;
        return provider.call({
          authority: authority,
          method: useRefresh ? 'refresh' : 'get_snapshot',
          timeoutMs: useRefresh ? 15000 : 5000
        });
      }).then(function (raw) {
        var normalized = normalizeSnapshot(raw, activeAuthority);
        if (!normalized) {
          var bad = new Error('T3 Code 返回了无法识别的额度格式');
          bad.code = 'INVALID_RESPONSE';
          throw bad;
        }
        return writeKey(KEYS.snapshot, normalized).then(function () {
          return removeKey(KEYS.error);
        }).then(function () {
          return normalized;
        });
      }).catch(function (err) {
        return recordError(err, activeAuthority).then(function (described) {
          var wrapped = new Error(described.message);
          wrapped.code = described.code;
          throw wrapped;
        });
      });
    }

    function cloneStateItem(item, selected) {
      var clone = {
        id: item.id,
        kind: item.kind,
        driver: item.driver,
        name: item.name,
        updatedAt: item.updatedAt,
        windows: item.windows,
        selected: Boolean(selected)
      };
      if (item.plan) clone.plan = item.plan;
      if (item.accentColor) clone.accentColor = item.accentColor;
      if (item.logoAsset) clone.logoAsset = item.logoAsset;
      if (item.details) clone.details = item.details;
      if (item.hint) clone.hint = item.hint;
      return clone;
    }

    function state() {
      return Promise.all([
        readKey(KEYS.authority),
        readKey(KEYS.visible),
        readKey(KEYS.snapshot),
        readKey(KEYS.error)
      ]).then(function (values) {
        var authority = typeof values[0] === 'string' ? values[0] : '';
        var visible = readVisibleConfig(values[1]);
        var snapshot = normalizeSnapshot(values[2], authority);
        var error = values[3] && typeof values[3] === 'object' ? values[3] : null;
        var rawItems = snapshot ? snapshot.items : [];
        var byId = {};
        for (var r = 0; r < rawItems.length; r++) {
          if (!byId[rawItems[r].id]) byId[rawItems[r].id] = rawItems[r];
        }
        var selectedIds = [];
        var selectedMap = {};
        if (visible.customized) {
          for (var i = 0; i < visible.ids.length; i++) {
            var vid = visible.ids[i];
            if (!byId[vid] || selectedMap[vid]) continue;
            selectedMap[vid] = true;
            selectedIds.push(vid);
            if (selectedIds.length >= MAX_CARD_PROVIDERS) break;
          }
        } else {
          for (var j = 0; j < rawItems.length && selectedIds.length < MAX_CARD_PROVIDERS; j++) {
            var rid = rawItems[j].id;
            if (selectedMap[rid]) continue;
            selectedMap[rid] = true;
            selectedIds.push(rid);
          }
        }
        var items = [];
        for (var s = 0; s < selectedIds.length; s++) {
          items.push(cloneStateItem(byId[selectedIds[s]], true));
        }
        for (var k = 0; k < rawItems.length; k++) {
          var item = rawItems[k];
          if (selectedMap[item.id]) continue;
          selectedMap[item.id] = true;
          items.push(cloneStateItem(item, false));
        }
        return {
          authority: authority,
          visibleIds: visible.ids,
          customizedVisible: visible.customized,
          snapshot: snapshot,
          error: error,
          items: items
        };
      });
    }

    function compactCardPlan(plan) {
    var text = typeof plan === 'string' ? plan.trim() : '';
    if (!text) return '';
    var simplified = text
      .replace(/^ChatGPT\s+/i, '')
      .replace(/^Claude\s+/i, '')
      .replace(/\s+(Subscription|Plan|Account)$/i, '')
      .trim();
    return simplified || text;
  }

  function buildProviders(snapshot, visible) {
      if (!snapshot || !snapshot.items.length) return [];
      var byId = {};
      for (var i = 0; i < snapshot.items.length; i++) {
        byId[snapshot.items[i].id] = snapshot.items[i];
      }
      var picked = [];
      if (visible.customized) {
        for (var j = 0; j < visible.ids.length; j++) {
          var found = byId[visible.ids[j]];
          if (found) picked.push(found);
          if (picked.length >= MAX_CARD_PROVIDERS) break;
        }
      } else {
        for (var k = 0; k < snapshot.items.length && k < MAX_CARD_PROVIDERS; k++) {
          picked.push(snapshot.items[k]);
        }
      }
      var out = [];
      for (var n = 0; n < picked.length; n++) {
        var src = picked[n];
        var cardItem = {
          id: src.id,
          name: src.name,
          updatedAt: src.updatedAt,
          windows: src.windows
        };
        var cardPlan = compactCardPlan(src.plan);
        if (cardPlan) cardItem.plan = cardPlan;
        if (src.accentColor) cardItem.accentColor = src.accentColor;
        if (src.logoAsset) cardItem.logoAsset = src.logoAsset;
        if (src.details) cardItem.details = src.details;
        if (src.hint) cardItem.hint = src.hint;
        out.push(cardItem);
      }
      return out;
    }

    function cardConfig() {
      return state().then(function (current) {
        var snapshot = current.snapshot;
        var providers = buildProviders(snapshot, {
          customized: current.customizedVisible,
          ids: current.visibleIds
        });
        var updatedAt = 0;
        if (snapshot) {
          updatedAt = snapshot.generatedAt || snapshot.fetchedAt || 0;
        }
        var emptyMessage = '请在卡片桥的模块设置中连接 T3 Code';
        if (current.error && current.error.message) {
          emptyMessage = current.error.message;
        } else if (snapshot && snapshot.sourceState === 'empty') {
          emptyMessage = '请在 T3 Code 中连接环境并刷新用量';
        } else if (snapshot && snapshot.items.length > 0 && providers.length === 0) {
          emptyMessage = '请在模块设置中勾选要在背屏显示的来源';
        } else if (snapshot && snapshot.items.length === 0) {
          emptyMessage = 'T3 Code 暂无可显示的订阅额度';
        }
        return {
          title: 'T3 Code 用量',
          updatedAt: updatedAt,
          emptyMessage: emptyMessage,
          providers: providers
        };
      });
    }

    return {
      discover: discover,
      setAuthority: setAuthority,
      setVisible: setVisible,
      getStatus: getStatus,
      sync: sync,
      state: state,
      cardConfig: cardConfig
    };
  }

  root.T3UsageCore = {
    PROVIDER_ID: PROVIDER_ID,
    MAX_CARD_PROVIDERS: MAX_CARD_PROVIDERS,
    KEYS: KEYS,
    DRIVER_LOGO: DRIVER_LOGO,
    create: create,
    describeError: describeError,
    normalizeSnapshot: normalizeSnapshot,
    logoForDriver: logoForDriver
  };
})(typeof window !== 'undefined' ? window : globalThis);

// 壁纸库与常显展示快照。无 DOM、网络或凭据；三端共用同一格式。
(function () {
  'use strict';
  var KEY = 'display.wallpapers';
  var PAGE_KEY = 'display.page';
  var LOCAL_KEY = 'aiUsage.presentation';
  var MAX_SNAPSHOT_CHARS = 800 * 1024;
  var JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/;

  function parsed(value) {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch (_) { return null; }
  }

  function image(value) {
    if (!value || typeof value !== 'object' ||
        typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.id) ||
        typeof value.sharp !== 'string' || !JPEG.test(value.sharp) ||
        typeof value.blur !== 'string' || !JPEG.test(value.blur) ||
        value.sharp.length > 180 * 1024 || value.blur.length > 30 * 1024) return null;
    return {
      id: value.id,
      name: typeof value.name === 'string' ? value.name : '壁纸',
      sharp: value.sharp,
      blur: value.blur,
      width: Number(value.width) || 912,
      height: Number(value.height) || 596
    };
  }

  function normalize(value) {
    value = parsed(value);
    var images = [], ids = [];
    var source = value && Array.isArray(value.images) ? value.images : [];
    source.forEach(function (entry) {
      var item = image(entry);
      if (!item || ids.indexOf(item.id) !== -1) return;
      ids.push(item.id);
      images.push(item);
    });
    return { revision: value && typeof value.revision === 'number' ? value.revision : 0, images: images };
  }

  function buildSnapshot(config, previous, appearance) {
    previous = previous || {};
    var next = { schemaVersion: 1, config: config };
    if (typeof previous.page === 'string') next.page = previous.page;
    var view = normalize(appearance === undefined ? previous.appearance : appearance);
    if (view.images.length || view.revision) next.appearance = view;
    if (view.images.some(function (entry) { return entry.id === previous.wallpaperId; })) {
      next.wallpaperId = previous.wallpaperId;
    }
    if (JSON.stringify(next).length > MAX_SNAPSHOT_CHARS) {
      throw new Error('壁纸与用量的常显快照合计超过 800K，请减少图片或选择更易压缩的图片。');
    }
    return next;
  }

  // bridge_snapshot 会在新运行环境收到首个共享快照时被替换。
  // 页码与轮换位置另存原生同步 localStorage，避免刚翻页便熄屏时被尚未确认的旧副本覆盖。
  function restoreLocal(storage, snapshot) {
    if (!storage) return snapshot;
    try {
      var saved = parsed(storage.getItem(LOCAL_KEY));
      if (!saved) return snapshot;
      if (typeof saved.page === 'string') snapshot.page = saved.page;
      if (saved.appearanceRevision === normalize(snapshot.appearance).revision &&
          typeof saved.wallpaperId === 'string') snapshot.wallpaperId = saved.wallpaperId;
    } catch (_) { /* 无原生本地存储时仍使用桥快照。 */ }
    return snapshot;
  }

  function saveLocal(storage, snapshot) {
    if (!storage) return;
    try {
      storage.setItem(LOCAL_KEY, JSON.stringify({ page: snapshot.page,
        wallpaperId: snapshot.wallpaperId, appearanceRevision: normalize(snapshot.appearance).revision }));
    } catch (_) { /* 共享快照与 bridge.storage 仍按原协议保存。 */ }
  }

  // 卡片启动及息屏恢复时调用；数据刷新和预览更新不会推进轮换。
  function advance(snapshot) {
    var next = buildSnapshot(snapshot.config, snapshot);
    var images = normalize(next.appearance).images;
    if (!images.length) return { snapshot: next, wallpaper: null };
    var index = -1;
    images.forEach(function (entry, i) { if (entry.id === next.wallpaperId) index = i; });
    var selected = images[(index + 1) % images.length];
    next.wallpaperId = selected.id;
    return { snapshot: next, wallpaper: selected };
  }

  async function read(storage) {
    var catalog = parsed(await storage.get(KEY));
    var entries = catalog && Array.isArray(catalog.images) ? catalog.images : [];
    var images = [];
    // 背屏的大值逐个读，不能 Promise.all 进入同一批 HostVar 返回。
    for (var i = 0; i < entries.length; i++) {
      var id = typeof entries[i] === 'string' ? entries[i] : entries[i] && entries[i].id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) continue;
      var value = image(parsed(await storage.get('wallpaper.' + id)));
      if (value && value.id === id) images.push(value);
    }
    return normalize({ revision: catalog && catalog.revision, images: images });
  }

  async function save(storage, images) {
    var next = normalize({ images: images });
    if (!Array.isArray(images) || next.images.length !== images.length) {
      throw new Error('壁纸数据无效，请重新选择图片。');
    }
    buildSnapshot({ providers: [] }, null, next);
    var old = parsed(await storage.get(KEY));
    next.revision = Math.max(Date.now(), ((old && Number(old.revision)) || 0) + 1);
    for (var i = 0; i < next.images.length; i++) {
      await storage.set('wallpaper.' + next.images[i].id, next.images[i]);
    }
    await storage.set(KEY, { revision: next.revision, images: next.images.map(function (entry) { return entry.id; }) });
    var prior = old && Array.isArray(old.images) ? old.images : [];
    for (var j = 0; j < prior.length; j++) {
      var id = typeof prior[j] === 'string' ? prior[j] : prior[j] && prior[j].id;
      if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) &&
          !next.images.some(function (entry) { return entry.id === id; })) {
        await storage.remove('wallpaper.' + id);
      }
    }
    return next;
  }

  window.AiUsageAppearance = {
    KEY: KEY, PAGE_KEY: PAGE_KEY, MAX_SNAPSHOT_CHARS: MAX_SNAPSHOT_CHARS,
    normalize: normalize, buildSnapshot: buildSnapshot, advance: advance,
    restoreLocal: restoreLocal, saveLocal: saveLocal,
    read: read, save: save
  };
})();

// 构建时在本文件前拼接 appearance.js 与 t3code/core.js，宿主在独立 WebView 中调用 refresh(ctx)。
async function refresh(ctx) {
  var client = window.T3UsageCore.create({
    storage: bridge.storage,
    provider: bridge.provider
  });
  var pushSync = !!(ctx && ctx.trigger === 'provider_updated');
  var requestedAuthority = ctx && typeof ctx.authority === 'string' && ctx.authority.trim()
    ? ctx.authority.trim()
    : undefined;
  if (pushSync && requestedAuthority) {
    var providers = await client.discover();
    var matched = false;
    for (var i = 0; i < providers.length; i++) {
      if (providers[i].authority === requestedAuthority) {
        matched = true;
        break;
      }
    }
    // 忽略非 T3 Code 提供方的推送，避免向其它提供方发 refresh 造成跨模块死循环。
    if (!matched) return;
  }
  var syncError = null;
  try {
    await client.sync({
      refresh: !pushSync,
      authority: requestedAuthority
    });
  } catch (err) {
    syncError = err;
  }
  var config = await client.cardConfig();
  var previous = bridge.card.readSnapshot ? bridge.card.readSnapshot() : null;
  var page = await bridge.storage.get(window.AiUsageAppearance.PAGE_KEY);
  if (typeof page === 'string') previous = Object.assign({}, previous || {}, { page: page });
  await bridge.card.saveSnapshot(window.AiUsageAppearance.buildSnapshot(config, previous));
  if (syncError && (!config.providers || !config.providers.length)) {
    throw new Error(syncError.message || 'T3 Code 后台同步失败');
  }
}
