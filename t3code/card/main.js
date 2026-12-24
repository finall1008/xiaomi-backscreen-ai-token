function asyncGeneratorStep(n, t, e, r, o, a, c) { try { var i = n[a](c), u = i.value; } catch (n) { return void e(n); } i.done ? t(u) : Promise.resolve(u).then(r, o); }
function _asyncToGenerator(n) { return function () { var t = this, e = arguments; return new Promise(function (r, o) { var a = n.apply(t, e); function _next(n) { asyncGeneratorStep(a, r, o, _next, _throw, "next", n); } function _throw(n) { asyncGeneratorStep(a, r, o, _next, _throw, "throw", n); } _next(void 0); }); }; }
(function () {
  'use strict';

  if (typeof bridge === 'undefined' || !window.T3UsageCore || !window.AiUsageCard || !window.AiUsageAppearance) return;
  var appearance = window.AiUsageAppearance;
  var card = window.AiUsageCard;
  var client = window.T3UsageCore.create({
    storage: bridge.storage,
    provider: bridge.provider
  });
  var refreshing = false,
    reloadPending = false,
    loading = null;
  var current = window.CARD_SNAPSHOT || {
    schemaVersion: 1,
    config: {
      title: 'T3 Code 用量',
      providers: []
    }
  };
  var displayed = JSON.stringify(current.config);
  var snapshotConfig = displayed;
  var pageRevision = 0;
  function publishLocal() {
    snapshotConfig = JSON.stringify(current.config);
    appearance.saveLocal(typeof localStorage === 'undefined' ? null : localStorage, current);
  }
  function publish() {
    publishLocal();
    if (!bridge.card.saveSnapshot) return;
    try {
      var saved = bridge.card.saveSnapshot(current);
      if (saved && typeof saved.catch === 'function') saved.catch(function () {});
    } catch (_) {/* 保存失败不清除当前画面。 */}
  }
  function applySharedSnapshot(deferWallpaper, incoming) {
    var shared = incoming !== undefined ? incoming : bridge.card.readSnapshot ? bridge.card.readSnapshot() : null;
    if (!shared || !shared.config || !Array.isArray(shared.config.providers)) return;
    var serialized = JSON.stringify(shared.config);
    var configChanged = serialized !== snapshotConfig && serialized !== displayed;
    if (serialized !== snapshotConfig) snapshotConfig = serialized;
    var sharedAppearance = shared.appearance === undefined ? null : appearance.normalize(shared.appearance);
    var appearanceChanged = sharedAppearance !== null && sharedAppearance.revision !== appearance.normalize(current.appearance).revision;
    if (!configChanged && !appearanceChanged) return;
    current = appearance.buildSnapshot(configChanged ? shared.config : current.config, current, appearanceChanged ? sharedAppearance : undefined);
    if (appearanceChanged) {
      if (deferWallpaper) {
        delete current.wallpaperId;
      } else {
        var selected = sharedAppearance.images[0] || null;
        if (selected) current.wallpaperId = selected.id;else delete current.wallpaperId;
        card.setWallpaper(selected);
      }
    }
    if (configChanged) {
      displayed = serialized;
      card.update(current.config, function () {
        current.page = card.getState().pageKey;
        publishLocal();
      });
    } else if (!deferWallpaper) {
      publishLocal();
    }
  }
  function readAppearance() {
    return _readAppearance.apply(this, arguments);
  }
  function _readAppearance() {
    _readAppearance = _asyncToGenerator(function* () {
      var raw = yield bridge.storage.get(appearance.KEY);
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw);
        } catch (_) {
          return false;
        }
      }
      if (!raw || raw.revision === appearance.normalize(current.appearance).revision) return false;
      var next = yield appearance.read(bridge.storage);
      current = appearance.buildSnapshot(current.config, current, next);
      var selected = next.images[0] || null;
      if (selected) current.wallpaperId = selected.id;else delete current.wallpaperId;
      card.setWallpaper(selected);
      return true;
    });
    return _readAppearance.apply(this, arguments);
  }
  function syncIfStale() {
    return _syncIfStale.apply(this, arguments);
  }
  function _syncIfStale() {
    _syncIfStale = _asyncToGenerator(function* () {
      if (!bridge.provider || typeof bridge.provider.call !== 'function') return;
      var state = yield client.state();
      var fetchedAt = state.snapshot && state.snapshot.fetchedAt ? state.snapshot.fetchedAt : 0;
      var ageSec = Math.floor(Date.now() / 1000) - fetchedAt;
      if (state.snapshot && ageSec >= 0 && ageSec <= 60) return;
      try {
        yield client.sync({
          refresh: false
        });
      } catch (_) {
        // 同步失败时保留旧快照并在无快照时展现安全错误文案。
      }
    });
    return _syncIfStale.apply(this, arguments);
  }
  function display(_x) {
    return _display.apply(this, arguments);
  }
  function _display() {
    _display = _asyncToGenerator(function* (skipSilentSync) {
      if (!skipSilentSync) yield syncIfStale();
      var config = yield client.cardConfig();
      var changedAppearance = yield readAppearance();
      var serialized = JSON.stringify(config);
      if (serialized === displayed && !changedAppearance) return;
      displayed = serialized;
      current = appearance.buildSnapshot(config, current);
      card.update(config, function () {
        current.page = card.getState().pageKey;
        publish();
      });
    });
    return _display.apply(this, arguments);
  }
  function load() {
    if (refreshing || loading) {
      reloadPending = true;
      return loading;
    }
    loading = display(false).catch(function () {
      // 桥暂不可用时保留已绘制的本地快照。
    }).then(function () {
      loading = null;
      if (reloadPending) {
        reloadPending = false;
        load();
      }
    });
    return loading;
  }
  card.onPageChange(function (pageKey) {
    pageRevision++;
    current.page = pageKey;
    publishLocal();
    var saved = bridge.storage.set(appearance.PAGE_KEY, pageKey);
    if (saved && typeof saved.catch === 'function') saved.catch(function () {});
  });
  if (!current.page) {
    var initialRevision = pageRevision;
    bridge.storage.get(appearance.PAGE_KEY).then(function (pageKey) {
      if (pageRevision !== initialRevision || typeof pageKey !== 'string') return;
      card.restorePage(pageKey);
      current.page = card.getState().pageKey;
      publishLocal();
    }).catch(function () {});
  }
  card.onRefresh(/*#__PURE__*/_asyncToGenerator(function* () {
    if (loading) yield loading;
    refreshing = true;
    var syncError = null;
    try {
      try {
        yield client.sync({
          refresh: true
        });
      } catch (err) {
        syncError = err;
      }
      yield display(true);
      if (syncError) throw syncError;
    } finally {
      refreshing = false;
      if (reloadPending) {
        reloadPending = false;
        load();
      }
    }
  }));
  var wasHidden = document.hidden === true || document.visibilityState === 'hidden';
  var lastFrame = null,
    resumePending = false;
  function hidden() {
    return document.hidden === true || document.visibilityState === 'hidden';
  }
  function resume() {
    wasHidden = false;
    resumePending = false;
    lastFrame = Date.now();
    applySharedSnapshot(true);
    current.page = card.getState().pageKey;
    var restored = appearance.advance(current);
    current = restored.snapshot;
    card.setWallpaper(restored.wallpaper);
    publishLocal();
    load();
  }
  document.addEventListener('visibilitychange', function () {
    if (hidden()) {
      wasHidden = true;
      publishLocal();
    } else if (wasHidden) resumePending = true;
  });
  function observeFrame() {
    var time = Date.now();
    if (!hidden() && (resumePending || lastFrame !== null && time - lastFrame > 1000)) resume();
    lastFrame = time;
    window.requestAnimationFrame(observeFrame);
  }
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(observeFrame);
  if (typeof bridge.card.onSnapshotChange === 'function') {
    bridge.card.onSnapshotChange(function (shared) {
      applySharedSnapshot(false, shared);
    });
  }
  bridge.card.onRefresh(function () {
    if (refreshing || loading) {
      reloadPending = true;
      return;
    }
    loading = display(true).catch(function () {}).then(function () {
      loading = null;
      if (reloadPending) {
        reloadPending = false;
        load();
      }
    });
  });
  load();
})();