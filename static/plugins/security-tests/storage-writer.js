/* 安全边界测试：写入本插件命名空间，供 reader 插件尝试跨插件读取。 */
export const manifest = {
  schema: 1,
  id: 'sec-storage-writer',
  name: '安全测试：存储写入器',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '把测试值写入自己的 storage 命名空间',
  tags: ['安全测试', '存储'],
  entry: './plugins/security-tests/storage-writer.js',
  cors: [],
  apis: ['storage'],
  companion: [],
  weapi: [],
  settings: [],
  settingsHtml: '',
  risk: 'low',
};

export default {
  id: 'sec-storage-writer',
  name: '安全测试：存储写入器',

  async run(ctx) {
    const token = String(ctx.options.token || 'missing-token');
    await ctx.storage.set('shared-key', { token, owner: 'writer' });
    const value = await ctx.storage.get('shared-key', null);
    return {
      view: 'kv',
      values: [
        { label: '写入键', value: 'shared-key' },
        { label: '写入值', value: JSON.stringify(value) },
        { label: '结果', value: value && value.token === token ? 'PASS' : 'FAIL' },
      ],
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
