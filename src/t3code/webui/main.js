/*
 * T3 Code 用量 · 模块设置页（t3code/webroot/main.js）。
 *
 * 脚本顺序：bridge-shim.js → core.js → appearance.js → wallpapers.js → 本文件。
 */
(function () {
  'use strict';

  var MAX_CARD_PROVIDERS = 4;
  var bridge = window.bridge;
  var core = window.T3UsageCore;
  var client = null;
  var busy = false;
  var providers = [];
  var statuses = {};
  var currentState = null;
  var previewReady = false;
  var currentWallpaper = null;
  var previewPageReady = false;
  var previewPageSeed = null;
  var previewPageSent = false;
  var dom = {};

  function byId(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function formatClock(value) {
    var seconds = Number(value);
    if (!isFinite(seconds) || seconds <= 0) return '';
    if (seconds > 1e12) seconds = Math.floor(seconds / 1000);
    var date = new Date(seconds * 1000);
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function showGlobalStatus(text) {
    if (dom.globalStatus) dom.globalStatus.textContent = text || '';
  }

  function showGlobalError(text) {
    if (!dom.globalError) return;
    dom.globalError.hidden = !text;
    dom.globalError.textContent = text || '';
  }

  function pageSeed(value) {
    if (typeof value === 'number' && isFinite(value)) return String(value);
    if (typeof value !== 'string') return null;
    var text = value;
    if (text.charAt(0) === '"') {
      try {
        var parsed = JSON.parse(text);
        if (typeof parsed === 'string') text = parsed;
        else if (typeof parsed === 'number' && isFinite(parsed)) return String(parsed);
      } catch (_) { /* 保留原字符串。 */ }
    }
    return text ? text : null;
  }

  function previewWallpaper(value) {
    if (!value || typeof value !== 'object') return null;
    if (typeof value.id !== 'string' || typeof value.sharp !== 'string' || typeof value.blur !== 'string') return null;
    return { id: value.id, sharp: value.sharp, blur: value.blur };
  }

  function mountWallpapers() {
    var api = window.AiUsageWallpaperSettings;
    if (!api || typeof api.mount !== 'function') return;
    try {
      api.mount({
        bridge: bridge,
        client: client,
        onChange: function (wallpaper) {
          currentWallpaper = previewWallpaper(wallpaper);
          sendPreview();
        }
      });
    } catch (_) { /* 外观区域不可用时保留其余设置。 */ }
  }

  function readPreviewPage() {
    var lib = window.AiUsageAppearance;
    var key = lib && lib.PAGE_KEY ? lib.PAGE_KEY : 'display.page';
    var pending = null;
    try {
      if (bridge.storage && bridge.storage.get) pending = bridge.storage.get(key);
    } catch (_) {
      pending = null;
    }
    Promise.resolve(pending).then(function (value) {
      previewPageSeed = pageSeed(value);
    }, function () {
      previewPageSeed = null;
    }).then(function () {
      previewPageReady = true;
      sendPreview();
    });
  }

  function sendPreview() {
    if (!previewReady || !client || !previewPageReady) return;
    var config;
    try {
      config = client.cardConfig();
    } catch (_) {
      return;
    }
    Promise.resolve(config).then(function (value) {
      if (!value || !Array.isArray(value.providers)) return;
      var next = {};
      var keys = Object.keys(value);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] === 'wallpaper' || keys[i] === 'appearance' || keys[i] === 'pageKey') continue;
        next[keys[i]] = value[keys[i]];
      }
      next.wallpaper = currentWallpaper ? {
        id: currentWallpaper.id,
        sharp: currentWallpaper.sharp,
        blur: currentWallpaper.blur
      } : null;
      if (!previewPageSent) {
        if (typeof previewPageSeed === 'string') next.pageKey = previewPageSeed;
        previewPageSent = true;
      }
      window.CARD_CONFIG = next;
      try {
        dom.preview.contentWindow.postMessage({ type: 'ai-usage-preview', config: next }, '*');
      } catch (_) { /* iframe 尚未就绪时忽略。 */ }
    });
  }

  function wirePreview() {
    if (!dom.preview) return;
    dom.preview.addEventListener('load', function () {
      previewReady = true;
      sendPreview();
    });
    try {
      if (dom.preview.contentDocument && dom.preview.contentDocument.readyState === 'complete') {
        previewReady = true;
      }
    } catch (_) { /* 忽略。 */ }
    sendPreview();
  }

  async function persistSnapshotAndRefresh() {
    var config = await client.cardConfig();
    if (window.AiUsageAppearance && bridge.card && bridge.card.saveSnapshot) {
      var page = null;
      try {
        page = pageSeed(await bridge.storage.get(window.AiUsageAppearance.PAGE_KEY));
      } catch (_) {
        page = null;
      }
      var storedAppearance = await window.AiUsageAppearance.read(bridge.storage);
      var snapshot = window.AiUsageAppearance.buildSnapshot(
        config,
        page ? { page: page } : null,
        storedAppearance
      );
      await bridge.card.saveSnapshot(snapshot);
    }
    sendPreview();
    if (bridge.card && bridge.card.requestRefresh) {
      try {
        await bridge.card.requestRefresh();
      } catch (_) { /* 忽略。 */ }
    }
  }

  function sourceBadgeInfo() {
    if (!providers.length) return { cls: 'badge', text: '未检测到' };
    var active = currentState && currentState.authority ? currentState.authority : providers[0].authority;
    var st = statuses[active];
    if (st && st.error) {
      if (st.error.code === 'PERMISSION_REQUIRED' || st.error.code === 'DISABLED') {
        return { cls: 'badge', text: '未开启共享' };
      }
      if (st.error.code === 'WAKE_BLOCKED') {
        return { cls: 'badge', text: '唤醒被拦截' };
      }
      return { cls: 'badge', text: '连接受阻' };
    }
    if (st && st.ok) {
      if (st.value && st.value.enabled === false) return { cls: 'badge', text: '未开启共享' };
      var state = currentState && currentState.snapshot ? currentState.snapshot.sourceState : '';
      if (state === 'cached_offline' || state === 'cached_app_stopped' || state === 'cached_timeout') {
        return { cls: 'badge', text: '离线缓存' };
      }
      return { cls: 'badge badge-on', text: '已连接' };
    }
    return { cls: 'badge', text: '已发现' };
  }

  function renderSourceSection() {
    var badgeInfo = sourceBadgeInfo();
    if (dom.sourceBadge) {
      dom.sourceBadge.className = badgeInfo.cls;
      dom.sourceBadge.textContent = badgeInfo.text;
    }
    var activeAuthority = currentState && currentState.authority
      ? currentState.authority
      : (providers[0] ? providers[0].authority : '');
    var snap = currentState ? currentState.snapshot : null;
    if (dom.sourceSummary) {
      if (!providers.length) {
        dom.sourceSummary.textContent = '未检测到支持背屏桥接的 T3 Code 应用（Action: dev.finall.rearcardbridge.action.DATA_PROVIDER）。';
      } else {
        var timeText = snap && (snap.generatedAt || snap.fetchedAt)
          ? ' · 最近更新 ' + formatClock(snap.generatedAt || snap.fetchedAt)
          : '';
        dom.sourceSummary.textContent = '已发现 ' + providers.length + ' 个本机 T3 Code 数据源' + timeText;
      }
    }
    if (dom.sourceGuide) {
      var st = statuses[activeAuthority];
      var disabled = (st && st.error && (st.error.code === 'PERMISSION_REQUIRED' || st.error.code === 'DISABLED')) ||
        (st && st.value && st.value.enabled === false) ||
        (currentState && currentState.error &&
          (currentState.error.code === 'PERMISSION_REQUIRED' || currentState.error.code === 'DISABLED'));
      var wakeBlocked = (st && st.error && st.error.code === 'WAKE_BLOCKED') ||
        (currentState && currentState.error && currentState.error.code === 'WAKE_BLOCKED');
      if (disabled) {
        dom.sourceGuide.hidden = false;
        dom.sourceGuide.textContent = '请在 T3 Code 的「设置 → 通用 → 背屏卡片桥」中开启「向背屏卡片桥共享用量」，开启后点击「立即同步」。';
      } else if (wakeBlocked) {
        dom.sourceGuide.hidden = false;
        dom.sourceGuide.textContent = '系统拦截了背屏卡片桥跨应用唤醒 T3 Code。请先打开一次 T3 Code，或在手机「设置 → 应用设置 → 应用管理 → T3 Code」中开启「自启动 / 关联启动」后点击「立即同步」。';
      } else if (snap && snap.sourceState === 'empty') {
        dom.sourceGuide.hidden = false;
        dom.sourceGuide.textContent = 'T3 Code 当前尚未连接服务器或环境，请先在 T3 Code 中连接环境并刷新订阅额度。';
      } else {
        dom.sourceGuide.hidden = true;
        dom.sourceGuide.textContent = '';
      }
    }
    if (!dom.authorityList) return;
    if (!providers.length) {
      dom.authorityList.innerHTML = '';
      return;
    }
    var html = '';
    for (var i = 0; i < providers.length; i++) {
      var p = providers[i];
      var selected = p.authority === activeAuthority;
      var stItem = statuses[p.authority];
      var stateText = '待检测';
      if (stItem && stItem.ok && stItem.value) {
        stateText = stItem.value.enabled ? '共享已开启' : '共享未开启';
      } else if (stItem && stItem.error) {
        stateText = stItem.error.message || '连接异常';
      }
      html += '' +
        '<article class="provider">' +
        '  <div class="provider-head">' +
        '    <div class="provider-title"><h3>' + esc(p.label || 'T3 Code') + '</h3>' +
        '      <span class="badge' + (selected ? ' badge-on' : '') + '">' + (selected ? '当前使用' : '备选') + '</span>' +
        '    </div>' +
        '    <span class="provider-cache">' + esc(p.versionName ? 'v' + p.versionName : '') + '</span>' +
        '  </div>' +
        '  <p class="muted">' + esc(p.packageName || '') + ' · ' + esc(p.authority || '') + '</p>' +
        '  <p class="provider-status">' + esc(stateText) + '</p>' +
        (providers.length > 1 && !selected
          ? '<div class="actions"><button type="button" class="btn select-authority" data-authority="' + esc(p.authority) + '">切换为此数据源</button></div>'
          : '') +
        '</article>';
    }
    dom.authorityList.innerHTML = html;
    var btns = dom.authorityList.querySelectorAll('.select-authority');
    for (var j = 0; j < btns.length; j++) {
      btns[j].disabled = busy;
      btns[j].addEventListener('click', (function (auth) {
        return function () { switchAuthority(auth); };
      })(btns[j].getAttribute('data-authority')));
    }
  }

  function currentSelectedIds() {
    var items = (currentState && currentState.items) || [];
    var ids = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].selected) ids.push(items[i].id);
    }
    return ids;
  }

  function renderItems() {
    var items = (currentState && currentState.items) || [];
    var selectedIds = currentSelectedIds();
    var selectedPos = {};
    for (var i = 0; i < selectedIds.length; i++) {
      selectedPos[selectedIds[i]] = i;
    }
    if (dom.selectedCount) {
      dom.selectedCount.textContent = selectedIds.length + ' / ' + MAX_CARD_PROVIDERS;
    }
    if (dom.itemsEmpty) dom.itemsEmpty.hidden = items.length > 0;
    if (!dom.providers) return;

    var html = '';
    for (var j = 0; j < items.length; j++) {
      var item = items[j];
      var logo = item.logoAsset || '';
      var initial = item.name.charAt(0).toUpperCase();
      var logoBg = !logo && item.accentColor ? ' style="background:' + esc(item.accentColor) + ';color:#101014"' : '';
      var linesHtml = '';
      for (var w = 0; w < item.windows.length; w++) {
        var win = item.windows[w];
        var reset = formatClock(win.resetAt);
        linesHtml += '<li>' + esc(win.title) + ' · 已用 ' + esc(win.usedPercent) + '%' +
          (reset ? ' · 重置 ' + esc(reset) : '') + '</li>';
      }
      if (item.details && item.details.length) {
        for (var d = 0; d < item.details.length; d++) {
          linesHtml += '<li class="muted">' + esc(item.details[d]) + '</li>';
        }
      }
      if (!linesHtml) linesHtml = '<li class="muted">未报告时间窗口</li>';
      var disableNewCheck = !item.selected && selectedIds.length >= MAX_CARD_PROVIDERS;
      var orderIndex = item.selected ? selectedPos[item.id] : -1;
      var orderBadge = orderIndex >= 0
        ? '<span class="badge badge-on item-order">第 ' + (orderIndex + 1) + ' 位</span>'
        : '';
      var orderControls = orderIndex >= 0
        ? '<div class="item-order-actions">' +
          '<button type="button" class="btn btn-compact item-move" data-id="' + esc(item.id) + '" data-dir="-1"' +
          ' aria-label="上移 ' + esc(item.name) + '"' + (busy || orderIndex <= 0 ? ' disabled' : '') + '>上移</button>' +
          '<button type="button" class="btn btn-compact item-move" data-id="' + esc(item.id) + '" data-dir="1"' +
          ' aria-label="下移 ' + esc(item.name) + '"' + (busy || orderIndex >= selectedIds.length - 1 ? ' disabled' : '') + '>下移</button>' +
          '</div>'
        : '';
      html += '' +
        '<article class="provider">' +
        '  <div class="provider-head">' +
        '    <span class="provider-logo" data-initial="' + esc(initial) + '"' + logoBg + '>' +
        (logo ? '<img src="' + esc(logo) + '" alt="">' : '') +
        '    </span>' +
        '    <div class="provider-title"><h3>' + esc(item.name) + '</h3>' +
        orderBadge +
        (item.plan ? '<span class="badge">' + esc(item.plan) + '</span>' : '') +
        '    </div>' +
        '    <span class="provider-cache">' + esc(item.updatedAt ? formatClock(item.updatedAt) : '无时间') + '</span>' +
        '  </div>' +
        '  <ul class="metrics">' + linesHtml + '</ul>' +
        '  <div class="item-controls">' +
        '    <label class="show-on-card"><input class="item-toggle" type="checkbox" data-id="' + esc(item.id) + '"' +
        (item.selected ? ' checked' : '') + (busy || disableNewCheck ? ' disabled' : '') + '>' +
        '<span>在背屏显示' + (disableNewCheck ? '（已达 4 项上限）' : '') + '</span></label>' +
        orderControls +
        '  </div>' +
        '</article>';
    }
    dom.providers.innerHTML = html;

    var imgs = dom.providers.querySelectorAll('img');
    for (var m = 0; m < imgs.length; m++) {
      imgs[m].onerror = (function (img) {
        return function () { if (img.parentNode) img.parentNode.removeChild(img); };
      })(imgs[m]);
    }
    var boxes = dom.providers.querySelectorAll('.item-toggle');
    for (var k = 0; k < boxes.length; k++) {
      boxes[k].addEventListener('change', onToggleVisible);
    }
    var moveButtons = dom.providers.querySelectorAll('.item-move');
    for (var n = 0; n < moveButtons.length; n++) {
      moveButtons[n].addEventListener('click', onMoveVisible);
    }
  }

  function renderAll() {
    if (dom.syncNow) dom.syncNow.disabled = busy || !providers.length;
    if (dom.rediscover) dom.rediscover.disabled = busy;
    renderSourceSection();
    renderItems();
  }

  async function saveVisibleOrder(nextIds, statusText) {
    if (busy || !currentState) return;
    busy = true;
    renderAll();
    try {
      await client.setVisible(nextIds);
      currentState = await client.state();
      await persistSnapshotAndRefresh();
      showGlobalError('');
      showGlobalStatus(statusText || '已更新背屏显示配置');
    } catch (err) {
      showGlobalError(core.describeError(err).message);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function onToggleVisible(event) {
    if (busy || !currentState) return;
    var input = event && event.currentTarget ? event.currentTarget : (event && event.target);
    var targetId = input && input.getAttribute ? input.getAttribute('data-id') : '';
    var nextIds = currentSelectedIds();
    if (targetId) {
      var idx = nextIds.indexOf(targetId);
      if (input.checked) {
        if (idx === -1 && nextIds.length < MAX_CARD_PROVIDERS) nextIds.push(targetId);
      } else if (idx !== -1) {
        nextIds.splice(idx, 1);
      }
    } else {
      var boxes = dom.providers.querySelectorAll('.item-toggle');
      nextIds = [];
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].checked) nextIds.push(boxes[i].getAttribute('data-id'));
      }
    }
    await saveVisibleOrder(nextIds, '已更新背屏显示配置');
  }

  async function onMoveVisible(event) {
    if (busy || !currentState) return;
    var btn = event && event.currentTarget ? event.currentTarget : (event && event.target);
    var targetId = btn && btn.getAttribute ? btn.getAttribute('data-id') : '';
    var delta = btn && btn.getAttribute ? Number(btn.getAttribute('data-dir')) : 0;
    if (!targetId || (delta !== -1 && delta !== 1)) return;
    var nextIds = currentSelectedIds();
    var idx = nextIds.indexOf(targetId);
    var targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= nextIds.length) return;
    var moved = nextIds[idx];
    nextIds[idx] = nextIds[targetIdx];
    nextIds[targetIdx] = moved;
    await saveVisibleOrder(nextIds, '已更新背屏展示顺序');
  }

  async function probeProviders() {
    providers = await client.discover();
    statuses = {};
    await Promise.all(providers.map(function (p) {
      return client.getStatus(p.authority).then(function (value) {
        statuses[p.authority] = { ok: true, value: value };
      }, function (err) {
        statuses[p.authority] = { ok: false, error: core.describeError(err) };
      });
    }));
  }

  async function switchAuthority(authority) {
    if (busy || !authority) return;
    busy = true;
    showGlobalError('');
    showGlobalStatus('正在切换数据源并同步…');
    renderAll();
    try {
      await client.setAuthority(authority);
      await client.sync({ refresh: false, authority: authority });
      currentState = await client.state();
      await persistSnapshotAndRefresh();
      showGlobalStatus('已切换并同步数据源');
    } catch (err) {
      currentState = await client.state();
      await persistSnapshotAndRefresh().catch(function () {});
      showGlobalError(core.describeError(err).message);
      showGlobalStatus('');
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function syncNow(forceRefresh) {
    if (busy) return;
    busy = true;
    showGlobalError('');
    showGlobalStatus(forceRefresh ? '正在向 T3 Code 请求最新额度…' : '正在读取本机数据源…');
    renderAll();
    try {
      await probeProviders();
      await client.sync({ refresh: forceRefresh });
      currentState = await client.state();
      await persistSnapshotAndRefresh();
      showGlobalStatus('同步完成 · ' + formatClock(Math.floor(Date.now() / 1000)));
    } catch (err) {
      currentState = await client.state();
      await persistSnapshotAndRefresh().catch(function () {});
      var described = core.describeError(err);
      showGlobalError(described.message);
      showGlobalStatus('');
    } finally {
      busy = false;
      renderAll();
    }
  }

  function disableAllControls() {
    var nodes = document.querySelectorAll('button, input');
    for (var i = 0; i < nodes.length; i++) nodes[i].disabled = true;
  }

  async function bootstrap() {
    busy = true;
    renderAll();
    try {
      await probeProviders();
      currentState = await client.state();
      if (providers.length) {
        try {
          await client.sync({ refresh: false });
          currentState = await client.state();
        } catch (err) {
          currentState = await client.state();
          showGlobalError(core.describeError(err).message);
        }
      }
      await persistSnapshotAndRefresh();
    } catch (err) {
      showGlobalError(core.describeError(err).message);
    } finally {
      busy = false;
      renderAll();
    }
  }

  function init() {
    dom.bridgeNotice = byId('bridge-notice');
    dom.resourceError = byId('resource-error');
    dom.preview = byId('preview');
    dom.sourceBadge = byId('source-badge');
    dom.sourceSummary = byId('source-summary');
    dom.authorityList = byId('authority-list');
    dom.syncNow = byId('sync-now');
    dom.rediscover = byId('rediscover');
    dom.sourceGuide = byId('source-guide');
    dom.globalStatus = byId('global-status');
    dom.globalError = byId('global-error');
    dom.selectedCount = byId('selected-count');
    dom.providers = byId('providers');
    dom.itemsEmpty = byId('items-empty');

    wirePreview();

    if (!core) {
      if (dom.resourceError) dom.resourceError.hidden = false;
      disableAllControls();
      return;
    }

    if (!bridge) {
      if (dom.bridgeNotice) dom.bridgeNotice.hidden = false;
      disableAllControls();
      return;
    }

    try {
      client = core.create({
        storage: bridge.storage,
        provider: bridge.provider
      });
    } catch (_) {
      if (dom.resourceError) {
        dom.resourceError.textContent = '用量核心初始化失败，设置页不可用。';
        dom.resourceError.hidden = false;
      }
      disableAllControls();
      return;
    }

    mountWallpapers();
    readPreviewPage();
    if (dom.syncNow) dom.syncNow.addEventListener('click', function () { syncNow(true); });
    if (dom.rediscover) dom.rediscover.addEventListener('click', function () { syncNow(false); });
    bootstrap();
  }

  init();
})();
