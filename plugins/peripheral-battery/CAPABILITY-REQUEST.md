# 能力申请：设备电量（来自插件开发者）

写这个插件时，按现在公开的 `docs/PLUGIN-SPEC.md`，第三方插件拿不到任何外设硬件信息：

- Worker 里 `navigator.usb / hid / serial / bluetooth / gpu` 被封锁；
- `fetch / XMLHttpRequest / WebSocket` 被封锁；
- Native Host op 只有 `health / sysinfo / shortcuts / launch / wallpapers / lyrics / media / clipboard / open-url / convert ...`，没有设备类接口；
- `sysinfo` 只有 CPU、内存、磁盘、开机时长。

结论：**只用宿主 API，外设电量这类需求无法实现**。当前插件只能让用户额外跑一个本地桥接服务，体验和安全性都不理想：

| 问题 | 影响 |
| --- | --- |
| 用户要手动启动 `start-bridge.cmd` | 大多数用户不会做，插件等于不可用 |
| 多一个常驻 PowerShell 进程 | 约 40–60MB 内存 |
| 每个硬件类插件都要自带一套桥接 | 重复实现、权限面扩大 |
| 桥接是任意本地 HTTP 服务 | 其他网页也能读，缺少调用方鉴权 |

## 建议的宿主能力

新增一个只读 Native Host op，而不是放开浏览器设备 API：

```json
{ "companion": ["devices"] }
```

```js
const data = await ctx.companion.get('devices', {
  query: { kinds: 'battery', include: 'ble,hid,system' },
});

// {
//   devices: [{
//     id: 'ble:0c:35:26:d1:76:ec',
//     name: 'Xbox Wireless Controller',
//     kind: 'ble',
//     connected: true,
//     charging: false,
//     battery: 62,
//     updatedAt: 1797241849
//   }]
// }
```

要点：

1. **只读**：只返回设备名、类型、连接状态、电量；不返回路径、序列号、HID 报文。
2. **按需枚举**：插件声明 `companion: ["devices"]` 才可用，安装时显示“读取蓝牙/外设电量”。
3. **限流**：宿主侧缓存 5–10 秒，避免插件每次刷新都触发 GATT 读取。
4. **不暴露原始设备句柄**：插件拿不到 HID handle / GATT 对象，只能拿归一化后的 JSON。
5. **可关闭**：设置里给用户一个“禁止插件读取设备信息”的总开关。

这样硬件类插件不需要自建桥接，也不需要用户手动起进程；同时权限仍然收在宿主里，插件拿不到任意 HID/BLE 访问能力。

## 在宿主支持之前的过渡方案

本插件包里的 `bridge/` 是过渡实现，只做两件事：

- 蓝牙 LE GATT Battery Service（`0x180F` / `0x2A19`）；
- `GetSystemPowerStatus` 的本机电量。

桥接只监听 `127.0.0.1`，只处理 GET，不带凭据，不写磁盘。等 `companion: ["devices"]` 落地后，这个 bridge 可以直接删掉，插件只改 `run()` 里的数据源。