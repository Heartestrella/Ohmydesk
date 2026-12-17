/* 外设电量：数据来自插件自带的 Python sidecar（ctx.sidecar.call）。
 *
 * 插件本身仍然跑在 Worker 里、没有任何直连网络/系统能力；
 * 蓝牙 GATT 与 2.4G/有线外设的 HID 厂商协议都交给 sidecar/main.py，
 * 由宿主拉起独立进程并通过 stdin/stdout 私有协议通信。
 */

/* @ohmydesk-manifest */
export const manifest = {
  schema: 1,
  id: 'peripheral-battery',
  name: '外设电量',
  version: '0.2.0',
  author: 'Ohmydesk',
  description: '读取蓝牙 / HID 外设电量：插件自带 Python sidecar，支持 BLE GATT、2.4G 接收器与有线外设的厂商 HID 协议',
  tags: ['系统与硬件', '外设'],
  entry: './plugins/peripheral-battery/plugin.js',
  cors: [],
  apis: ['storage', 'notify'],
  companion: [],
  weapi: [],
  sidecar: { entry: 'sidecar/main.py', timeoutMs: 15000 },
  settings: [
    { key: 'threshold', label: '低电量阈值', type: 'number', default: 20, min: 1, max: 100, hint: '低于该百分比时提醒' },
    { key: 'notify', label: '低电量提醒', type: 'switch', default: true },
    { key: 'includeSystem', label: '包含本机电池', type: 'switch', default: false, hint: '笔记本内置电池' },
    { key: 'includeHid', label: '读取 HID 外设', type: 'switch', default: true, hint: '2.4G 接收器 / 有线鼠标键盘的厂商协议电量' },
  ],
  risk: 'high',
};

const KIND_LABEL = {
  ble: '蓝牙',
  hid: 'HID',
  system: '本机',
};

const NOTIFY_INTERVAL = 30 * 60 * 1000;

function bar(percent) {
  if (!Number.isFinite(percent)) return '—';
  const filled = Math.max(0, Math.min(5, Math.round(percent / 20)));
  return `${'▰'.repeat(filled)}${'▱'.repeat(5 - filled)}`;
}

function percentText(percent) {
  return Number.isFinite(percent) ? `${Math.round(percent)}%` : '—';
}

function statusOf(percent, charging) {
  if (charging) return '充电中';
  if (!Number.isFinite(percent)) return '未知';
  if (percent <= 10) return '即将耗尽';
  if (percent <= 20) return '偏低';
  if (percent <= 50) return '正常';
  return '充足';
}

function toPercent(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

export default {
  id: 'peripheral-battery',
  name: '外设电量',
  settings: manifest.settings,

  async run(ctx) {
    const started = performance.now();
    const threshold = Math.min(100, Math.max(1, Number(ctx.options.threshold) || 20));
    const wantNotify = ctx.options.notify !== false;
    const includeSystem = ctx.options.includeSystem === true;
    const includeHid = ctx.options.includeHid !== false;

    if (!ctx.sidecar || typeof ctx.sidecar.call !== 'function') {
      return {
        view: 'text',
        text: '当前宿主没有启用 Python sidecar，读不到外设电量。',
        hint: '需要 0.8.4+ 桌面宿主，并且 runtime/python 已随安装包分发',
      };
    }

    let data;
    try {
      data = await ctx.sidecar.call('battery.scan', { includeSystem, includeHid });
    } catch (err) {
      return {
        view: 'text',
        text: `外设电量读取失败：${err && err.message ? err.message : err}`,
        hint: '检查设置 → 插件 → Python 运行时状态',
      };
    }

    const devices = (Array.isArray(data && data.devices) ? data.devices : [])
      .map((device) => ({
        name: String(device.name || '未命名设备'),
        kind: KIND_LABEL[device.kind] || String(device.kind || '其他'),
        percent: toPercent(device.percent),
        charging: Boolean(device.charging),
      }))
      .sort((a, b) => {
        const av = Number.isFinite(a.percent) ? a.percent : 999;
        const bv = Number.isFinite(b.percent) ? b.percent : 999;
        if (av !== bv) return av - bv;
        return a.name.localeCompare(b.name, 'zh-Hans');
      });

    if (!devices.length) {
      return {
        view: 'text',
        text: '没有找到带电量上报的外设。',
        hint: data && data.warnings && data.warnings.length
          ? data.warnings.join('；')
          : '蓝牙设备需要先配对并连接；2.4G / 有线外设需接收器在线且设备已唤醒',
      };
    }

    const low = devices.filter((device) => Number.isFinite(device.percent) && device.percent <= threshold && !device.charging);
    if (wantNotify && low.length) {
      const last = Number(await ctx.storage.get('lastNotifyAt', 0)) || 0;
      if (Date.now() - last > NOTIFY_INTERVAL) {
        const names = low.slice(0, 3).map((device) => `${device.name} ${percentText(device.percent)}`).join('、');
        await ctx.ui.notify(`外设电量偏低：${names}`, 'warn');
        await ctx.storage.set('lastNotifyAt', Date.now());
      }
    }

    const rows = devices.map((device) => ({
      device: device.name,
      kind: device.kind,
      level: `${percentText(device.percent)} ${bar(device.percent)}`,
      status: statusOf(device.percent, device.charging),
    }));

    const duration = Math.round(Number(data && data.durationMs) || (performance.now() - started));
    const python = data && data.python ? `Python ${data.python}` : 'Python sidecar';
    const warnText = data && Array.isArray(data.warnings) && data.warnings.length
      ? ` · ${data.warnings.join('；')}`
      : '';
    return {
      view: 'table',
      columns: [
        { key: 'device', label: '设备' },
        { key: 'kind', label: '类型' },
        { key: 'level', label: '电量' },
        { key: 'status', label: '状态' },
      ],
      rows,
      hint: `${python} · ${duration} ms · ${devices.length} 个设备${warnText}`,
    };
  },
};