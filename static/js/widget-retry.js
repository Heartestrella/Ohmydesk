/* 小组件瞬时失败分类：供主页面决定是否快速重试。
 *
 * 开机/睡眠唤醒后的前几秒，网络、TLS、本机 HTTP 代理和 Python sidecar
 * 可能都还没就绪；这类错误不应直接停留成卡片错误，也不应该被误判成
 * 权限或配置错误去反复重试。
 */
(function initWidgetRetry(root) {
  const RETRY_DELAYS = [1500, 3000, 6000, 10000];

  function isTransientError(err) {
    const message = String(err && err.message ? err.message : err || '').replace(/\s+/g, ' ').trim();
    if (!message) return false;
    if (/HTTP 4\d\d/.test(message)) return false;
    if (/^CORS 拒绝：|未授权的|未声明|缺少 manifest|manifest.*不合法|格式无效|已拦截|超过 5MB/.test(message)) return false;
    return /请求超时|插件执行超时|脚本加载超时|sidecar 调用.*超时|sidecar 调用失败|Failed to fetch|NetworkError|Load failed|fetch failed|SSL|TLS|connection could not be established|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|HTTP 5\d\d|无法访问接口|本机代理也失败|网络或 CORS 拒绝|Service Unavailable|Bad Gateway|Gateway Timeout/i.test(message);
  }

  // 部分插件把网络错误包装成正常的 kv/空态视图（例如“查询失败 + 原因”）。
  // 只在结果明确是失败视图且原因命中瞬时错误时返回标记，凭证/权限错误不会命中。
  function transientDataMessage(data) {
    if (!data || typeof data !== 'object') return '';
    let text = '';
    try { text = JSON.stringify(data); } catch (_) { return ''; }
    if (!text || text.length > 8192) return '';
    if (!/查询失败|获取失败|加载失败|请求失败|读取失败/.test(text)) return '';
    return isTransientError(text) ? text.slice(0, 300) : '';
  }

  function effectiveWorkerTimeout(configuredMs, manifest) {
    const base = Math.min(30000, Math.max(1000, Number(configuredMs) || 8000));
    const rawSidecar = Number(manifest && manifest.sidecar && manifest.sidecar.timeoutMs) || 0;
    const sidecar = rawSidecar > 0 ? Math.min(120000, rawSidecar) : 0;
    // 宿主 sidecar 启动 init 自身有 10 秒上限，再加 1.5 秒 IPC 余量。
    return Math.max(base, sidecar ? sidecar + 11500 : 0);
  }

  root.OhmydeskWidgetRetry = { RETRY_DELAYS, isTransientError, transientDataMessage, effectiveWorkerTimeout };
})(typeof window !== 'undefined' ? window : globalThis);