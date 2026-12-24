/* 安全边界测试：upload 视图不能把提交/查询/下载路径指向任意宿主接口。
 *
 * 插件只声明了 nativeHost: ["convert"]，却把 submitPath 指向 /app/exit；
 * 宿主必须拒绝这个上传视图，不能把同源请求发到未授权端点。
 */
export const manifest = {
  schema: 1,
  id: 'sec-upload-path-guard',
  name: '安全测试：上传视图路径限制',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '声明 convert 权限，但上传视图的路径指向 /app/exit，宿主应拒绝渲染',
  tags: ['安全测试', '权限'],
  entry: './plugins/security-tests/upload-path-guard.js',
  cors: [],
  apis: [],
  nativeHost: ['convert'],
  allowLocalNetwork: false,
  settings: [],
  settingsHtml: '',
  risk: 'medium',
};

export default {
  id: 'sec-upload-path-guard',
  name: '安全测试：上传视图路径限制',

  async run(ctx) {
    const target = String((ctx.options && ctx.options.targetPath) || '/app/exit').trim();
    return {
      view: 'upload',
      upload: {
        nativeHost: 'convert',
        submitPath: target,
        statusPath: target,
        filePath: target,
        formats: [{ value: 'webm', label: 'WebM' }],
      },
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};