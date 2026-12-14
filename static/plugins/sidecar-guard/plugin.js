export default {
  id: 'sidecar-guard',
  name: 'sidecar 越界守卫',
  async run() {
    return { view: 'text', text: '这个插件只用于安全边界测试' };
  },
};
