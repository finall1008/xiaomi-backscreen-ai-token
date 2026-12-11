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
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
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
      return {
        code: code,
        message: 'T3 Code 拒绝了当前卡片桥应用的访问'
      };
    }
    if (code === 'TIMEOUT') {
      return {
        code: code,
        message: '连接 T3 Code 超时，已保留上次缓存'
      };
    }
    if (code === 'WAKE_BLOCKED' || /unknown authority/i.test(rawMessage)) {
      return {
        code: 'WAKE_BLOCKED',
        message: '系统拦截了后台唤醒 T3 Code，请先打开 T3 Code 或在系统设置中为其开启自启动 / 关联启动'
      };
    }
    if (code === 'PROVIDER_NOT_FOUND' || code === 'PROVIDER_UNAVAILABLE' || code === 'NOT_FOUND') {
      return {
        code: code,
        message: '无法连接到本机 T3 Code 数据提供方'
      };
    }
    if (code === 'NOT_INSTALLED') {
      return {
        code: code,
        message: rawMessage || '未检测到支持背屏桥接的 T3 Code 应用'
      };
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
      windowSeconds: typeof win.windowSeconds === 'number' && isFinite(win.windowSeconds) && win.windowSeconds >= 0 ? Math.round(win.windowSeconds) : 0
    };
    var resetAt = toEpochSeconds(win.resetAt);
    if (resetAt > 0) out.resetAt = resetAt;
    return out;
  }
  function normalizeItem(item, sourceState) {
    if (!item || typeof item !== 'object') return null;
    var id = typeof item.id === 'string' ? item.id.trim() : '';
    var driver = typeof item.driver === 'string' ? item.driver.trim() : '';
    var name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : driver || id;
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
    var hint = typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim() : SOURCE_HINTS[sourceState] || '';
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
      return {
        customized: true,
        ids: dedupeVisibleIds(parsed)
      };
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.ids)) {
      return {
        customized: parsed.customized !== false,
        ids: dedupeVisibleIds(parsed.ids)
      };
    }
    return {
      customized: false,
      ids: []
    };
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
      }).then(safeJsonParse, function () {
        return null;
      });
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
      return writeKey(KEYS.visible, {
        customized: true,
        ids: cleaned
      }).then(function () {
        return cleaned;
      });
    }
    function getStatus(authority) {
      if (!provider || typeof provider.call !== 'function') {
        return Promise.reject(Object.assign(new Error('当前卡片桥不支持提供方接口'), {
          code: 'UNSUPPORTED'
        }));
      }
      return Promise.resolve().then(function () {
        return provider.call({
          authority: authority,
          method: 'get_status',
          timeoutMs: 4000
        });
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
          if (list[i].authority === saved) {
            found = true;
            break;
          }
        }
        var chosen = found ? saved : String(list[0].authority || '');
        if (!chosen) {
          var invalid = new Error('T3 Code 提供方缺少 authority');
          invalid.code = 'NOT_INSTALLED';
          throw invalid;
        }
        if (chosen !== saved) {
          return writeKey(KEYS.authority, chosen).then(function () {
            return chosen;
          });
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
        return recordError(unsupported, '').then(function () {
          throw unsupported;
        });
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
      return Promise.all([readKey(KEYS.authority), readKey(KEYS.visible), readKey(KEYS.snapshot), readKey(KEYS.error)]).then(function (values) {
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
      var simplified = text.replace(/^ChatGPT\s+/i, '').replace(/^Claude\s+/i, '').replace(/\s+(Subscription|Plan|Account)$/i, '').trim();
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