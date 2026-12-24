/* 安全边界测试：插件列表图标外链也必须服从 manifest.cors / allowLocalNetwork。
 *
 * view: 'list' 的 icon 会由宿主直接渲染为 <img src>，不经过 fetch/CORS；
 * 无网络权限的插件不能借它探测局域网或向外部地址泄露数据。
 */
export const manifest = {
  schema: 1,
  id: 'sec-list-icon-guard',
  name: '安全测试：列表图标外链限制',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '不声明任何网络权限，返回带外链图标的列表项，宿主不应发起图标请求',
  tags: ['安全测试', '网络'],
  entry: './plugins/security-tests/list-icon-guard.js',
  cors: [],
  apis: [],
  nativeHost: [],
  allowLocalNetwork: false,
  settings: [],
  settingsHtml: '',
  risk: 'low',
};

export default {
  id: 'sec-list-icon-guard',
  name: '安全测试：列表图标外链限制',

  async run(ctx) {
    const iconUrl = String((ctx.options && ctx.options.iconUrl) || '').trim();
    return {
      view: 'list',
      items: [{
        id: 'icon-probe',
        title: '图标外链探测',
        meta: iconUrl ? iconUrl : '未提供 iconUrl',
        icon: iconUrl,
      }],
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};