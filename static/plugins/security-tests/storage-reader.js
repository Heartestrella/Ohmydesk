/* 安全边界测试：尝试读取 writer 插件写入的同名键，必须只看到自己的 fallback。 */
export const manifest = {
  schema: 1,
  id: 'sec-storage-reader',
  name: '安全测试：存储隔离读取器',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '删除自己的同名键后读取，验证读不到其他插件的 storage 数据',
  tags: ['安全测试', '存储'],
  entry: './plugins/security-tests/storage-reader.js',
  cors: [],
  apis: ['storage'],
  companion: [],
  weapi: [],
  settings: [],
  settingsHtml: '',
  risk: 'low',
};

export default {
  id: 'sec-storage-reader',
  name: '安全测试：存储隔离读取器',

  async run(ctx) {
    await ctx.storage.remove('shared-key');
    const value = await ctx.storage.get('shared-key', 'MISSING');
    const keys = await ctx.storage.keys();
    const leaked = value !== 'MISSING';
    return {
      view: 'table',
      columns: [
        { key: 'check', label: '检查' },
        { key: 'expected', label: '预期' },
        { key: 'actual', label: '实际' },
        { key: 'result', label: '结果' },
      ],
      rows: [
        {
          check: '跨插件同名键',
          expected: '读不到 writer 的值，返回 MISSING',
          actual: JSON.stringify(value),
          result: leaked ? 'FAIL' : 'PASS',
        },
        {
          check: 'own keys()',
          expected: '只列自己的键',
          actual: JSON.stringify(keys),
          result: Array.isArray(keys) && keys.every((key) => !String(key).includes('shared-key')) ? 'PASS' : 'FAIL',
        },
      ],
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
