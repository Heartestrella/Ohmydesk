/**
 * 外设电量 · Ohmydesk 插件
 *
 * 只使用 docs/PLUGIN-SPEC.md 里公开的宿主 API：
 *   ctx.fetchJson / ctx.ui.notify / ctx.storage / ctx.fmtBytes
 *
 * 电量数据来自用户本机的桥接服务（bridge/），插件本身不碰 HID/BLE，
 * 也不保存、不转发任何设备信息。
 */

export const manifest = {
  schema: 1,
  id: 'peripheral-battery',
  name: '外设电量',
  version: '0.1.0',
  author: 'Ohmydesk Community',
  description: '显示蓝牙外设和本机的电量，低电量提醒',
  tags: ['硬件与设备', '电量'],
  entry: './plugin.js',
  cors: [
    'http://127.0.0.1:17890',
    'http://127.0.0.1:17891',
    'http://127.0.0.1:17892',
    'http://127.0.0.1:17893',
  ],
  apis: ['http', 'notify', 'storage'],
  allowLocalNetwork: true,
  risk: 'medium',
};

const DEFAULT_PORT = 17890;
// manifest.cors 是精确 origin 匹配，端口必须在声明列表里。
const PORTS = [17890, 17891, 17892, 17893];
const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;

function clampPort(value) {
  const port = Number(value);
  return PORTS.includes(port) ? port : DEFAULT_PORT;
}

function levelOf(battery, threshold) {
  if (battery == null) return 'unknown';
  if (battery <= threshold) return 'alert';
  if (battery <= threshold + 15) return 'low';
  return 'ok';
}

const LEVEL_TEXT = {
  ok: '充足',
  low: '偏低',
  alert: '需要充电',
  unknown: '未知',
};

function formatDevice(device, threshold) {
  const battery = Number.isFinite(device.battery) ? device.battery : null;
  const level = levelOf(battery, threshold);
  const connection = device.connected === false ? '未连接' : (device.connected ? '已连接' : '—');
  return {
    id: device.id || device.name || 'unknown',
    name: device.name || '未命名设备',
    kind: device.kind || 'ble',
    connection,
    battery: battery == null ? '—' : String(battery),
    level,
    levelText: LEVEL_TEXT[level],
  };
}

async function maybeNotifyLow(ctx, rows, threshold, enabled) {
  if (!enabled) return;
  const low = rows.filter((row) => row.level === 'alert');
  if (!low.length) return;

  const now = Date.now();
  const state = (await ctx.storage.get('lowAlert', {})) || {};
  const next = {};
  const fresh = [];
  for (const row of low) {
    const prev = state[row.id];
    if (!prev || prev.battery !== row.battery || now - prev.at > NOTIFY_COOLDOWN_MS) {
      fresh.push(row);
    }
    next[row.id] = { battery: row.battery, at: prev && prev.battery === row.battery ? prev.at : now };
  }
  await ctx.storage.set('lowAlert', next);

  if (!fresh.length) return;
  const text = fresh
    .slice(0, 3)
    .map((row) => `${row.name} ${row.battery}%`)
    .join('，');
  try {
    await ctx.ui.notify(`外设电量偏低：${text}`, 'err');
  } catch (_) {
    // 通知失败不影响主视图。
  }
}

function bridgeHelp(port, error) {
  return {
    view: 'text',
    text: [
      '外设电量桥接服务没有响应。',
      '',
      `目标：http://127.0.0.1:${port}/api/devices`,
      error ? `错误：${error}` : '',
      '',
      '在本机运行插件包里的 bridge/start-bridge.cmd 即可启动。',
      '桥接服务只监听 127.0.0.1，不会上传数据。',
      '如果改过端口，请在组件设置里同步修改。',
    ].filter(Boolean).join('\n'),
    actions: [{ key: 'refresh', label: '重新连接' }],
  };
}

export default {
  id: 'peripheral-battery',
  name: '外设电量',

  settings: [
    {
      key: 'port',
      label: '桥接端口',
      type: 'select',
      default: DEFAULT_PORT,
      options: PORTS.map((value, index) => ({
        value,
        label: index === 0 ? `${value}（默认）` : String(value),
      })),
    },
    {
      key: 'threshold',
      label: '低电量阈值（%）',
      type: 'number',
      default: 20,
    },
    {
      key: 'notifyLow',
      label: '低电量时提醒',
      type: 'switch',
      default: true,
    },
    {
      key: 'showSystem',
      label: '显示本机电量',
      type: 'switch',
      default: true,
    },
  ],

  settingsHtml:
    '<p class="css-hint">需要本机运行 bridge/start-bridge.cmd。桥接服务只读设备电量，只监听 127.0.0.1。</p>',

  async run(ctx) {
    const port = clampPort(ctx.options && ctx.options.port);
    const threshold = Math.min(90, Math.max(1, Number(ctx.options && ctx.options.threshold) || 20));
    const showSystem = !ctx.options || ctx.options.showSystem !== false;
    const notifyLow = !ctx.options || ctx.options.notifyLow !== false;

    let payload;
    try {
      payload = await ctx.fetchJson(`http://127.0.0.1:${port}/api/devices`, { timeout: 5000 });
    } catch (err) {
      const message = String((err && err.message) || err);
      return bridgeHelp(port, message);
    }

    if (!payload || payload.ok !== true || !Array.isArray(payload.devices)) {
      return bridgeHelp(port, '桥接服务返回了无法识别的数据');
    }

    let devices = payload.devices;
    if (!showSystem) devices = devices.filter((item) => item.kind !== 'system');

    const rows = devices.map((device) => formatDevice(device, threshold));
    await maybeNotifyLow(ctx, rows, threshold, notifyLow);

    if (!rows.length) {
      return {
        view: 'text',
        text: '桥接服务已连接，但没有发现会报告电量的外设。\n请确认设备已开机并处于连接状态。',
        actions: [{ key: 'refresh', label: '刷新' }],
      };
    }

    rows.sort((a, b) => {
      const av = Number.isFinite(Number(a.battery)) ? Number(a.battery) : 999;
      const bv = Number.isFinite(Number(b.battery)) ? Number(b.battery) : 999;
      return av - bv;
    });

    const alerts = rows.filter((row) => row.level === 'alert').length;
    return {
      view: 'table',
      columns: [
        { key: 'name', label: '设备' },
        { key: 'kind', label: '类型' },
        { key: 'connection', label: '连接' },
        { key: 'battery', label: '电量 %' },
        { key: 'levelText', label: '状态' },
      ],
      rows,
      hint: alerts
        ? `${alerts} 个设备需要充电 · 数据来自本机桥接服务`
        : '数据来自本机桥接服务，只读',
      actions: [{ key: 'refresh', label: '刷新' }],
      latencyMs: Number.isFinite(payload.elapsedMs) ? payload.elapsedMs : undefined,
      updatedAt: Number.isFinite(payload.updatedAt)
        ? payload.updatedAt
        : Math.floor(Date.now() / 1000),
    };
  },
};