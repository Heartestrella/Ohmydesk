/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "arknights",
  "name": "明日方舟",
  "version": "1.3.1",
  "author": "wallpaper_ohmydesk",
  "description": "森空岛长期凭证查询理智与恢复时间，卡片内签到并展示签到与账号信息；宿主自动换票",
  "tags": [
    "游戏与娱乐",
    "明日方舟"
  ],
  "entry": "./plugins/arknights.js",
  "cors": [
    "https://zonai.skland.com"
  ],
  "apis": [
    "http"
  ],
  "companion": [
    "arknights"
  ],
  "weapi": [],
  "settings": [
    {
      "key": "credential",
      "label": "森空岛凭证（长期）",
      "type": "textarea",
      "default": "",
      "placeholder": "登录网页后打开 web-api.skland.com/account/info/hg，把 {\"content\":\"...\"} 整段粘进来",
      "hint": "content 是长期票，Native Host 每次自动换短票；也兼容 {\"cred\":\"...\",\"token\":\"...\"}"
    },
    {
      "key": "role",
      "label": "角色（可选）",
      "type": "text",
      "default": "",
      "placeholder": "UID / 昵称，留空使用默认角色",
      "hint": "多角色账号可填其中任意一项"
    },
    {
      "key": "refresh",
      "label": "刷新间隔（秒）",
      "type": "number",
      "default": 600,
      "hint": "理智每 6 分钟恢复 1 点，建议 300–600"
    },
    {
      "key": "showMeta",
      "label": "显示角色和服务器",
      "type": "switch",
      "default": true
    }
  ],
  "settingsHtml": "<p class=\"css-hint\">取长期凭证：先登录 <a href=\"https://www.skland.com\" target=\"_blank\" rel=\"noopener\">www.skland.com</a>，再打开 <a href=\"https://web-api.skland.com/account/info/hg\" target=\"_blank\" rel=\"noopener\">web-api.skland.com/account/info/hg</a>，把页面上的 <code>{\"content\":\"...\"}</code> 整段粘到下面的「森空岛凭证」里。这串是长期票，改密码才会失效；正常情况下几十年不用再换。凭证只保存在本机，插件不会上传到其他服务器。</p>",
  "risk": "low"
};

const API_BASE = 'https://zonai.skland.com';
const RECOVERY_SECONDS = 360;

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normalizeUnix(value) {
  const n = toNumber(value);
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function parseCredential(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  if (!text.startsWith('{')) return { accountToken: text };
  let obj;
  try { obj = JSON.parse(text); }
  catch (_) { throw new Error('凭证 JSON 格式无效'); }
  const cred = String(obj.cred || '').trim();
  const token = String(obj.token || obj.signToken || '').trim();
  // 从 web-api.skland.com/account/info/hg 粘来的整页 JSON 是
  // {"code":0,"data":{"content":"..."},"msg":"..."}，content 也可能在顶层。
  const nested = obj.data && typeof obj.data === 'object' ? obj.data.content : '';
  let accountToken = String(obj.accountToken || obj.account_token || obj.content || nested || '').trim();
  if (!accountToken && !cred && token) accountToken = token;
  return { cred, token, accountToken };
}

function randomHex(length) {
  const bytes = new Uint8Array(Math.max(1, Math.ceil(length / 2)));
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, length);
}

const DEVICE_ID = randomHex(16);

// MD5 是森空岛签名里唯一没有 WebCrypto 原生实现的算法，这里保留一个纯 JS 版本。
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, index) => (
  Math.floor(Math.abs(Math.sin(index + 1)) * 4294967296) >>> 0
));

function md5Hex(input) {
  const bytes = Array.from(new TextEncoder().encode(String(input)));
  const bitLength = bytes.length * 8;
  const padded = bytes.slice();
  padded.push(0x80);
  while (padded.length % 64 !== 56) padded.push(0);
  const low = bitLength >>> 0;
  const high = Math.floor(bitLength / 4294967296) >>> 0;
  for (let i = 0; i < 4; i += 1) padded.push((low >>> (i * 8)) & 255);
  for (let i = 0; i < 4; i += 1) padded.push((high >>> (i * 8)) & 255);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const words = new Array(16);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      words[i] = (padded[at] | (padded[at + 1] << 8) | (padded[at + 2] << 16) | (padded[at + 3] << 24)) >>> 0;
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (f + a + MD5_K[i] + words[g]) >>> 0;
      const rotated = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const hexLE = (value) => {
    let out = '';
    for (let i = 0; i < 4; i += 1) out += ((value >>> (i * 8)) & 255).toString(16).padStart(2, '0');
    return out;
  };
  return `${hexLE(a0)}${hexLE(b0)}${hexLE(c0)}${hexLE(d0)}`;
}

async function hmacSha256Hex(key, data) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) {
    const error = new Error('当前环境不支持 WebCrypto');
    error.code = 'NO_WEBCRYPTO';
    throw error;
  }
  const encoder = new TextEncoder();
  const cryptoKey = await subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await subtle.sign('HMAC', cryptoKey, encoder.encode(data));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function directSigned(ctx, cred, token, path, query = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000) - 2);
  const rawQuery = new URLSearchParams(query).toString();
  const signatureHeaders = {
    platform: '3',
    timestamp,
    dId: DEVICE_ID,
    vName: '1.0.0',
  };
  const payload = path + rawQuery + timestamp + JSON.stringify(signatureHeaders);
  const hmac = await hmacSha256Hex(token, payload);
  const sign = md5Hex(hmac);
  const url = `${API_BASE}${path}${rawQuery ? `?${rawQuery}` : ''}`;
  const data = await ctx.fetchJson(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      ...signatureHeaders,
      cred,
      sign,
    },
    timeout: 12000,
  });
  if (data && data.code !== undefined && Number(data.code) !== 0) {
    throw new Error(data.message || '森空岛返回错误');
  }
  return data;
}

async function directSignedPost(ctx, cred, token, path, body) {
  const timestamp = String(Math.floor(Date.now() / 1000) - 2);
  // 签名覆盖的必须是实际发出的字节，所以 JSON 只序列化一次。
  const payloadBody = JSON.stringify(body || {});
  const signatureHeaders = {
    platform: '3',
    timestamp,
    dId: DEVICE_ID,
    vName: '1.0.0',
  };
  const payload = path + payloadBody + timestamp + JSON.stringify(signatureHeaders);
  const hmac = await hmacSha256Hex(token, payload);
  const sign = md5Hex(hmac);
  const data = await ctx.fetchJson(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...signatureHeaders,
      cred,
      sign,
    },
    body: payloadBody,
    timeout: 12000,
  });
  if (data && data.code !== undefined && Number(data.code) !== 0) {
    throw new Error(data.message || '森空岛返回错误');
  }
  return data;
}

const ARKNIGHTS_GAME_ID = 1;

// readAttendance 只关心“总共几天 / 今天签没签”，东八区日切与 Go 侧保持一致。
function readAttendance(payload) {
  const records = payload && payload.data && payload.data.records;
  if (!Array.isArray(records)) return null;
  const stamps = records
    .map((record) => normalizeUnix(record && record.ts))
    .filter((stamp) => stamp > 0);
  const serverNow = normalizeUnix(payload && payload.data && payload.data.currentTs)
    || Math.floor(Date.now() / 1000);
  const dayIndex = (stamp) => Math.floor((stamp + 8 * 3600) / 86400);
  const total = Number(payload && payload.data && payload.data.total);
  return {
    total: Number.isFinite(total) && total > 0 ? total : stamps.length,
    today: stamps.some((stamp) => dayIndex(stamp) === dayIndex(serverNow)),
    records: stamps,
  };
}

function statusExtras(status) {
  const out = {};
  Object.keys(status || {}).forEach((key) => {
    if (['ap', 'avatar', 'charInfo', 'name', 'level', 'server', 'channel', 'uid'].includes(key)) return;
    const value = status[key];
    if (typeof value === 'string' && value.trim()) out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  });
  return out;
}

async function directLegacy(ctx, cred) {
  const data = await ctx.fetchJson(`${API_BASE}/api/v1/user/me`, {
    method: 'GET',
    headers: { Cred: cred, Accept: 'application/json' },
    timeout: 12000,
  });
  if (data && data.code !== undefined && Number(data.code) !== 0) {
    throw new Error(data.message || '森空岛返回错误');
  }
  return data;
}

function pickNumberDeep(value, key, depth = 0) {
  if (!value || depth > 3) return undefined;
  if (Object.prototype.hasOwnProperty.call(value, key)) {
    const number = Number(value[key]);
    if (Number.isFinite(number)) return number;
  }
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') {
      const found = pickNumberDeep(child, key, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function roleMatches(role, binding, hint) {
  if (!hint) return false;
  const needle = hint.toLowerCase();
  if (String(role.uid || '').toLowerCase() === needle) return true;
  if (String(role.name || '').toLowerCase().includes(needle)) return true;
  if (String(role.server || '').toLowerCase().includes(needle)) return true;
  for (const item of binding.roles || []) {
    if (String(item.roleId || '').toLowerCase() === needle) return true;
    if (String(item.nickname || '').toLowerCase().includes(needle)) return true;
  }
  return false;
}

function chooseBindingRole(payload, hint) {
  const apps = payload?.data?.list || payload?.list || [];
  let fallback = null;
  for (const app of apps) {
    if (app.appCode !== 'arknights') continue;
    for (const binding of app.bindingList || []) {
      if (binding.isDelete) continue;
      const role = {
        uid: String(binding.uid || ''),
        name: String(binding.nickName || ''),
        server: String(binding.channelName || ''),
        level: 0,
      };
      const roles = binding.roles || [];
      const selected = roles.find((item) => item.isDefault) || roles[0];
      if (selected) {
        role.name = String(selected.nickname || role.name);
        role.server = String(selected.serverName || role.server);
        role.level = Number(selected.level) || 0;
      }
      if (roleMatches(role, binding, hint)) return role;
      if (!fallback || binding.isDefault) fallback = role;
    }
  }
  if (!fallback) throw new Error('该森空岛账号下没有找到明日方舟角色');
  return fallback;
}

async function queryDirect(ctx, credential, roleHint, action = '') {
  const parsed = parseCredential(credential);
  if (!parsed.cred || !parsed.token) {
    if (parsed.cred) {
      const data = await directLegacy(ctx, parsed.cred);
      const current = pickNumberDeep(data, 'current');
      const last = pickNumberDeep(data, 'lastApAddTime');
      if (current === undefined || last === undefined) {
        throw new Error('旧接口未返回 current/lastApAddTime');
      }
      const dataNode = data?.data && typeof data.data === 'object' ? data.data : data;
      return {
        ok: true,
        source: 'skland-legacy',
        role: {
          name: String(dataNode.nickName || dataNode.nickname || ''),
          server: String(dataNode.channelName || ''),
        },
        ap: {
          current,
          max: pickNumberDeep(data, 'max') || 0,
          lastApAddTime: normalizeUnix(last),
          completeRecoveryTime: normalizeUnix(pickNumberDeep(data, 'completeRecoveryTime') || 0),
        },
        serverTs: normalizeUnix(pickNumberDeep(data, 'currentTs') || Date.now() / 1000),
        fetchedAt: Math.floor(Date.now() / 1000),
        note: action === 'sign'
          ? '旧接口不支持签到，请填 {"cred":"...","token":"..."} 或交给 Native Host'
          : '旧接口只返回算术值；填 cred+token 可获得精确恢复时间和角色等级',
      };
    }
    const error = new Error('当前没有可直连的 cred+token');
    error.code = 'DIRECT_UNAVAILABLE';
    throw error;
  }

  const binding = await directSigned(ctx, parsed.cred, parsed.token, '/api/v1/game/player/binding');
  const role = chooseBindingRole(binding, roleHint);
  const info = await directSigned(ctx, parsed.cred, parsed.token, '/api/v1/game/player/info', { uid: role.uid });
  const status = info?.data?.status || {};
  const ap = status.ap || {};
  if (ap.current === undefined || ap.max === undefined) throw new Error('森空岛没有返回理智数据');
  const resultRole = {
    ...role,
    name: String(status.name || role.name || '博士'),
    level: Number(status.level) || role.level || 0,
  };

  let signed = false;
  let signMessage = '';
  if (action === 'sign') {
    try {
      await directSignedPost(ctx, parsed.cred, parsed.token, '/api/v1/game/attendance', {
        uid: role.uid,
        gameId: ARKNIGHTS_GAME_ID,
      });
      signed = true;
      signMessage = '签到成功';
    } catch (err) {
      // 重复签到（今天已签）不是错误，卡片照常展示记录。
      if (/已签到|重复/.test(String((err && err.message) || ''))) {
        signed = true;
        signMessage = '今天已经签到过了';
      } else {
        signMessage = `签到失败：${cleanError(err)}`;
      }
    }
  }

  let attendance = null;
  try {
    attendance = readAttendance(await directSigned(
      ctx,
      parsed.cred,
      parsed.token,
      '/api/v1/game/attendance',
      { uid: role.uid },
    ));
  } catch (err) {
    attendance = null;
  }

  return {
    ok: true,
    source: 'skland-direct',
    role: resultRole,
    ap: {
      current: Number(ap.current) || 0,
      max: Number(ap.max) || 0,
      lastApAddTime: normalizeUnix(ap.lastApAddTime),
      completeRecoveryTime: normalizeUnix(ap.completeRecoveryTime),
    },
    status: statusExtras(status),
    attendance,
    signed,
    signMessage,
    serverTs: normalizeUnix(info?.data?.currentTs || Date.now() / 1000),
    fetchedAt: Math.floor(Date.now() / 1000),
  };
}

async function queryCompanion(ctx, credential, roleHint, action = '') {
  if (!ctx.companion || typeof ctx.companion.post !== 'function') {
    throw new Error('Native Host 不可用');
  }
  let payload = await ctx.companion.post('arknights', {
    body: { credential, role: roleHint, action },
  });
  if (payload && payload.ok && payload.data && payload.data.ap) payload = payload.data;
  if (!payload || payload.ok === false || !payload.ap) {
    throw new Error((payload && payload.error) || 'Native Host 没有返回理智数据');
  }
  return payload;
}

function fmtDuration(seconds) {
  let total = Math.max(0, Math.ceil(toNumber(seconds)));
  if (total <= 0) return '已回满';
  if (total < 60) return `${total} 秒`;
  const days = Math.floor(total / 86400);
  total -= days * 86400;
  const hours = Math.floor(total / 3600);
  total -= hours * 3600;
  const minutes = Math.floor(total / 60);
  const secs = total - minutes * 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

function emptyView(message, hint = '', detail = '') {
  // 失败时把原因直接放在卡片里：hint 是小字，出了凭证问题根本看不清。
  const values = [
    { label: '当前理智', value: '—' },
    { label: '状态', value: message },
  ];
  if (detail) values.push({ label: '原因', value: detail });
  return {
    view: 'kv',
    values,
    hint,
  };
}

// 上游把“凭证过期/无权限”都塞在 message 里，这里统一识别，给一句能落地的提示。
function looksLikeAuthError(text) {
  return /401|403|cred|token|登录|凭证|失效|过期|未授权|unauthorized/i.test(String(text || ''));
}

function cleanError(err) {
  return String((err && err.message) || err || '未知错误')
    .replace(/\s+/g, ' ')
    .slice(0, 180);
}

function shouldFallback(err) {
  return err && (
    err.code === 'DIRECT_UNAVAILABLE'
    || err.code === 'NO_WEBCRYPTO'
    || /CORS|网络|Failed to fetch|fetch failed|WebCrypto/i.test(String(err.message || ''))
  );
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtDay(stamp) {
  const seconds = normalizeUnix(stamp);
  if (!seconds) return '';
  const date = new Date(seconds * 1000);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

// 与 companion 一致，按东八区切“天”，避免宿主机时区把签到日历算错。
function dayIndex(stamp) {
  return Math.floor((stamp + 8 * 3600) / 86400);
}

function statCell(label, value) {
  return `
    <div style="padding:7px 9px;border-radius:8px;background:var(--color-surface);min-width:0">
      <div style="font-size:10px;line-height:1.3;color:var(--color-foreground-subtlest);white-space:nowrap;overflow:hidden">${escapeHtml(label)}</div>
      <div style="margin-top:1px;font-size:15px;line-height:1.25;font-weight:600;color:var(--color-foreground);white-space:nowrap;overflow:hidden">${escapeHtml(value)}</div>
    </div>`;
}

function signDots(attendance, serverNow) {
  if (!attendance) return '';
  const today = dayIndex(serverNow);
  const marks = new Set(
    (Array.isArray(attendance.records) ? attendance.records : [])
      .map((stamp) => normalizeUnix(stamp))
      .filter((stamp) => stamp > 0)
      .map(dayIndex),
  );
  if (!marks.size && attendance.today) marks.add(today);
  const dots = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const index = today - offset;
    const on = marks.has(index);
    dots.push(`<span style="width:7px;height:7px;border-radius:999px;${
      on
        ? 'background:var(--color-foreground);opacity:.82'
        : 'background:transparent;box-shadow:inset 0 0 0 1px var(--color-border)'
    }"></span>`);
  }
  return `<div style="display:flex;align-items:center;gap:4px">${dots.join('')}</div>`;
}

function renderCard(result, options) {
  const ap = result.ap || {};
  const max = Math.max(0, Math.floor(toNumber(ap.max)));
  const current = Math.max(0, toNumber(ap.current));
  const last = normalizeUnix(ap.lastApAddTime);
  const serverNow = normalizeUnix(result.serverTs) || Math.floor(Date.now() / 1000);
  const elapsed = last > 0 ? Math.max(0, serverNow - last) : 0;
  let projected = current + elapsed / RECOVERY_SECONDS;
  projected = max > 0 ? Math.min(max, projected) : Math.max(current, projected);

  const complete = normalizeUnix(ap.completeRecoveryTime);
  const fullIn = complete > serverNow
    ? complete - serverNow
    : (max > 0 ? Math.max(0, (max - projected) * RECOVERY_SECONDS) : 0);
  const sinceLast = last > 0 ? Math.max(0, serverNow - last) : 0;
  const nextIn = max > 0 && projected >= max
    ? 0
    : (last > 0 ? Math.max(0, RECOVERY_SECONDS - (sinceLast % RECOVERY_SECONDS)) : 0);
  const isFull = max > 0 && projected >= max;

  const role = result.role || {};
  const status = result.status || {};
  const attendance = result.attendance || null;
  const signedToday = !!(attendance && attendance.today);
  const shown = Math.floor(projected + 1e-7);
  const percent = max > 0 ? Math.max(0, Math.min(100, (projected / max) * 100)) : 0;

  const roleName = escapeHtml(role.name || '博士');
  const level = Number(role.level) || 0;
  const serverName = escapeHtml(role.server || role.channel || '');

  const stats = [
    ['干员', status.charCnt],
    ['皮肤', status.skinCnt],
    ['家具', status.furnitureCnt],
    ['主线', status.mainStageProgress],
  ].filter(([, value]) => (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && value.trim() !== ''))
    .map(([label, value]) => [label, String(value)]);
  const columns = Math.min(4, Math.max(3, stats.length));

  const meta = [];
  if (status.registerTs) meta.push(`注册 ${escapeHtml(fmtDay(status.registerTs))}`);
  if (status.lastOnlineTs) meta.push(`上次在线 ${escapeHtml(fmtDay(status.lastOnlineTs))}`);

  const html = `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
      <div style="min-width:0">
        <div style="font-size:11px;letter-spacing:.06em;color:var(--color-foreground-subtlest)">理智</div>
        <div style="display:flex;align-items:baseline;gap:5px;margin-top:1px">
          <span style="font-size:32px;line-height:1;font-weight:650;letter-spacing:-.02em;color:var(--color-foreground)">${shown}</span>
          <span style="font-size:12px;color:var(--color-foreground-subtle)">/ ${max > 0 ? max : '?'}</span>
        </div>
      </div>
      <div style="text-align:right;min-width:0">
        <div style="font-size:12px;line-height:1.4;color:var(--color-foreground);white-space:nowrap;overflow:hidden">${roleName}${level ? ` · Lv.${level}` : ''}</div>
        ${serverName ? `<div style="margin-top:3px;display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;background:var(--color-surface);font-size:10px;color:var(--color-foreground-subtle)">${serverName}</div>` : ''}
      </div>
    </div>

    <div style="margin-top:10px;height:5px;border-radius:999px;background:var(--color-surface);overflow:hidden">
      <div style="width:${percent.toFixed(2)}%;height:5px;border-radius:999px;background:var(--color-foreground);opacity:.62"></div>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:7px;font-size:11px;color:var(--color-foreground-subtlest)">
      ${isFull
        ? '<span>理智已回满</span><span>无需等待</span>'
        : `<span>下一点　<b style="color:var(--color-foreground-subtle);font-weight:500">${last > 0 ? escapeHtml(fmtDuration(nextIn)) : '—'}</b></span>
           <span>完全恢复　<b style="color:var(--color-foreground-subtle);font-weight:500">${max > 0 ? escapeHtml(fmtDuration(fullIn)) : '上限未知'}</b></span>`}
    </div>

    ${attendance ? `
    <div style="margin-top:11px;padding-top:9px;border-top:1px solid var(--color-border);display:flex;align-items:center;justify-content:space-between;gap:10px">
      <div style="display:flex;align-items:center;gap:8px;min-width:0">
        ${signDots(attendance, serverNow)}
        <span style="font-size:11px;color:var(--color-foreground-subtlest)">本月 ${Number(attendance.total) || 0} 天</span>
      </div>
      <div style="display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;background:${signedToday ? 'color-mix(in srgb, var(--color-foreground) 8%, transparent)' : 'var(--color-surface)'};font-size:10px;color:${signedToday ? 'var(--color-foreground)' : 'var(--color-foreground-subtle)'}">
        <span style="width:5px;height:5px;border-radius:999px;background:${signedToday ? 'var(--color-foreground)' : 'var(--color-foreground-subtlest)'};opacity:${signedToday ? '.8' : '.5'}"></span>
        ${signedToday ? '今日已签到' : '今日未签到'}
      </div>
    </div>` : ''}

    ${stats.length ? `
    <div style="display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));gap:6px;margin-top:10px">
      ${stats.map(([label, value]) => statCell(label, value)).join('')}
    </div>` : ''}

    ${meta.length ? `
    <div style="margin-top:8px;font-size:10px;line-height:1.5;color:var(--color-foreground-subtlest)">${meta.join('　·　')}</div>` : ''}
  `;

  const source = {
    'skland-direct': '森空岛直连',
    'skland-legacy': '森空岛直连·旧接口',
    'skland-account': '长期凭证·自动换票',
  }[result.source] || '森空岛 Native Host';
  const updated = result.fetchedAt ? new Date(result.fetchedAt * 1000) : new Date();
  const hintParts = [
    source,
    `更新 ${updated.toLocaleTimeString('zh-CN', { hour12: false })}`,
  ];
  if (result.signMessage) hintParts.push(result.signMessage);
  if (result.note) hintParts.push(result.note);

  return {
    view: 'html',
    html,
    hint: hintParts.join(' · '),
    actions: signedToday ? [] : [{ key: 'sign', label: '一键签到', kind: 'primary' }],
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

export default {
  id: 'arknights',
  name: '明日方舟',
  settings: manifest.settings,
  settingsHtml: manifest.settingsHtml,

  async run(ctx) {
    const options = ctx.options || {};
    const credential = String(options.credential || '').trim();
    if (!credential) {
      return emptyView(
        '先填写森空岛凭证',
        '登录 www.skland.com 后打开 web-api.skland.com/account/info/hg，把 {"content":"..."} 整段填入设置；也兼容 {"cred":"...","token":"..."}。',
      );
    }
    if (credential.length > 16 * 1024) {
      return emptyView('凭证过长', '请只粘贴 {"content":"..."}，不要带整页 HTML。');
    }

    const roleHint = String(options.role || '').trim();
    // 宿主点「签到」时会带 __action 重跑，其余情况都是纯查询。
    const action = String(options.__action || '');
    let result;
    let directError;
    try {
      result = await queryDirect(ctx, credential, roleHint, action);
    } catch (err) {
      directError = err;
      if (!shouldFallback(err)) {
        const reason = cleanError(err);
        return emptyView(
          '查询失败',
          looksLikeAuthError(reason) ? '长期凭证可能失效（改密码会全失效）：重新打开 web-api.skland.com/account/info/hg 复制 content' : '',
          reason,
        );
      }
    }

    if (!result) {
      let companionCredential = credential;
      try {
        const parsed = parseCredential(credential);
        // 只传真正要用的那串，别把说明文案一起塞给 companion。
        if (parsed.accountToken) companionCredential = JSON.stringify({ accountToken: parsed.accountToken });
      } catch (_) { /* 解析失败就原样交给 Native Host 报错 */ }
      try {
        result = await queryCompanion(ctx, companionCredential, roleHint, action);
      } catch (err) {
        const reason = cleanError(err);
        return emptyView(
          '查询失败',
          looksLikeAuthError(reason)
            ? '长期凭证可能失效：重新打开 web-api.skland.com/account/info/hg 复制 content；长期票需要 Native Host 在运行'
            : (directError && directError.code === 'DIRECT_UNAVAILABLE'
              ? '长期票由 Native Host 换票；Native Host 没运行或改填 {"cred":"...","token":"..."} 可直连。'
              : ''),
          reason,
        );
      }
    }

    return renderCard(result, options);
  },
};
