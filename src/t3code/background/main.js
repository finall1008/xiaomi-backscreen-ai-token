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
