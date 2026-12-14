# 外设电量（peripheral-battery）

读取蓝牙外设和本机电池的电量。**这个插件是 Python sidecar（T2 可信扩展）的参考实现**：
插件主体仍然跑在 Worker 沙箱里，需要碰系统 BLE 的部分交给自带的 Python 脚本。

## 结构

```
peripheral-battery/
├── plugin.js               # 视图与提醒；通过 ctx.sidecar.call('battery.scan') 取数
├── plugin.manifest.json    # sidecar: { entry: "sidecar/main.py", timeoutMs: 20000 }
└── sidecar/
    └── main.py             # Python 3.12；WinRT GATT + GetSystemPowerStatus
```

插件目录必须放在 `static/plugins/<id>/`，入口脚本也必须在目录内——宿主会做路径校验，
越界、绝对路径、非 `.py` 一律拒绝。

## 权限

| 能力 | 说明 |
| --- | --- |
| `sidecar` | 以当前用户身份启动 Python 进程，manifest 自动判定为 **high** |
| `storage` | 低电量提醒的 30 分钟去重时间戳 |
| `notify` | 低于阈值时发一条提醒 |

没有 `cors`、没有 `allowLocalNetwork`：所有数据都从 sidecar 的私有管道回来，不经过 HTTP，
也不需要本机端口。

## 数据来源

- **BLE**：`Windows.Devices.Bluetooth` → GATT Battery Service `0x180F` / `0x2A19`。
  只有**配对过**的设备才会被枚举，扫描结果缓存 60 秒。
- **本机电池**：`kernel32!GetSystemPowerStatus`，台式机没有电池时自动跳过。

PowerShell 只作为 WinRT 的调用壳（`IAsyncOperation` 在 PS 里只能靠 `AsTask` 桥接），
每个等待最多 1.2 秒，整体控制在 12 秒内；宿主超时是 15 秒，插件卡片的执行预算也是 15 秒。

## 本地验证

```powershell
# 1) 前端回归：manifest 校验 + 渲染/排序/提醒去重/降级
node scripts/test-plugin-sidecar.mjs

# 2) 宿主 <-> Python 协议：冷启动、缓存、未知方法、超时强杀、重启
$env:OHMYDESK_PYTHON="$PWD\runtime\python\python.exe"
dotnet run --project tools\SidecarHarness -- "$PWD\static" peripheral-battery battery.scan '{"includeSystem":true}'

# 3) 完整路由（TestServer，无 WebView2）
dotnet run --project tools\HostProbe
```

## 已知限制

- 手柄、耳机这类型号如果固件不上报 `0x2A19`，扫不到电量；这是设备侧的问题，不是插件丢数据。
- 设备没连接过时 WinRT 会等满 1.2 秒再放弃；机器上完全没有配对设备时首次扫描约 1 秒，之后命中缓存。
- 开机第一次调用要拉起 Python（约 0.3–1 秒，取决于杀毒软件），建议保留目录里默认的 15 秒超时。