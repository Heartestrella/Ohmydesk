export default {
  id: 'sidecar-slow',
  name: 'sidecar 超时守卫',
  async run() {
    return { view: 'text', text: '这个插件只用于超时测试' };
  },
};
