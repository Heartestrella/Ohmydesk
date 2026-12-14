# 外设电量

Ohmydesk 插件：在卡片里显示蓝牙外设和本机的电量，低电量时提醒。

- 插件 ID：`peripheral-battery`
- 版本：`0.1.0`
- 权限：`cors: ["http://127.0.0.1:17890" … 17893]`、`apis: ["http", "notify", "storage"]`、`allowLocalNetwork: true`

## 为什么需要桥接服务

按 `docs/PLUGIN-SPEC.md`，插件只在 Worker 里执行，并且：

- `navigator.usb` / `hid` / `serial` / `bluetooth` / `gpu` 被宿主封锁；
- `fetch` / `XMLHttpRequest` / `WebSocket` 也被封锁；
- 唯一合法的外部访问是 `ctx.fetchJson`，目标必须写在 `manifest.cors` 里；
- 本机 / 局域网地址还要求 `allowLocalNetwork: true`。

宿主目前也没有“设备电量”类的 Native Host op（`companion` 只有 sysinfo / shortcuts / launch / media / lyrics / convert 等）。所以第三方插件想读 HID / BLE 电量，只能：

1. 由用户在本机运行一个只读桥接服务；
2. 插件通过 `http://127.0.0.1:<port>/api/devices` 取 JSON。

这个包里 `bridge/` 就是那个桥接服务，用 Windows 自带的 PowerShell 5.1 写成，不需要安装运行时。

## 启动

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File bridge\battery-bridge.ps1
```

或者双击 `bridge\start-bridge.cmd`。默认端口 `17890`，只绑定 `127.0.0.1`。换端口用 `-Port 17891`，同时在插件设置里选同一个端口；只支持 17890–17893。

调试 UI 时可以用假数据，不碰真实设备：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File bridge\battery-bridge.ps1 -Mock
```

只想看一次采集结果：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File bridge\battery-bridge.ps1 -Once
```

## 接口

```text
GET /health        → { ok, version, mock, uptimeSec }
GET /api/devices   → { ok, version, mock, updatedAt, elapsedMs, devices[] }
```

`devices[]`：

```json
{
  "id": "ble:BluetoothLE#...",
  "name": "Xbox Wireless Controller",
  "kind": "ble",
  "connected": true,
  "charging": false,
  "battery": 62,
  "source": "gatt:0x2A19"
}
```

`battery` 为 `null` 表示设备没连上或不上报电量。

## 数据来源

| 类型 | 方式 | 说明 |
| --- | --- | --- |
| 蓝牙 LE 外设 | GATT Battery Service `0x180F` / `0x2A19` | 需要设备处于连接状态；未连接时只显示“未连接” |
| 本机电池 | `GetSystemPowerStatus` | 台式机没有电池时不会出现这一行 |

Windows 10/11 的蓝牙 LE 电池服务不是所有设备都实现；只支持厂商私有协议的鼠标（部分 2.4G 接收器）不会出现在列表里，这是当前实现的边界。

## 插件设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 桥接端口 | 17890 | 只能选 17890–17893；`manifest.cors` 是精确 origin 匹配，端口必须提前声明 |
| 低电量阈值 | 20 | 低于等于该值标记“需要充电” |
| 低电量时提醒 | 开 | 通过 `ctx.ui.notify` 提醒，同一设备同一电量 30 分钟内不重复 |
| 显示本机电量 | 开 | 过滤 `kind: "system"` |

## 安全说明

- 桥接只监听回环地址，不开放局域网；
- 只读电量，不读写文件，不记录设备名到磁盘；
- 返回 `Access-Control-Allow-Origin: *` 是因为插件页可能来自 `file://` 或本地静态端口；服务本身不带任何凭据，也不接受写操作；
- 插件不上传设备信息，只把 `battery` 和 `name` 渲染到卡片。

## 已知限制

- 需要用户手动启动桥接服务；插件没有启动进程的权限（`launch` 只能启动已登记快捷方式）。
- 桥接进程常驻会占一个 PowerShell 进程，空闲时 CPU 接近 0，内存约 40–60MB。
- 非 BLE 的 HID 设备（USB 接收器、有线鼠标）没有通用电量读取方式，未实现。