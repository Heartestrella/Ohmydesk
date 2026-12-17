# 外设电量（peripheral-battery）

读取蓝牙外设、2.4G / 有线 HID 外设和本机电池的电量。**这个插件是 Python sidecar（T2 可信扩展）的参考实现**：
插件主体仍然跑在 Worker 沙箱里，需要碰系统 BLE / HID 的部分交给自带的 Python 脚本。

## 结构

这是独立的第三方插件仓库，目录结构如下（`plugin.js`、`plugin.manifest.json` 位于仓库根目录）：

```
peripheral-battery/
├── plugin.js               # 视图与提醒；通过 ctx.sidecar.call('battery.scan') 取数
├── plugin.manifest.json    # sidecar: { entry: "sidecar/main.py", timeoutMs: 15000 }
└── sidecar/
    ├── main.py             # Python 3.12；并行调度 BLE / HID，合并缓存与输出
    ├── hidwin.py           # 纯 ctypes Win32 HID：枚举、Feature/OutputReport、overlapped 读写
    ├── hid_protocols.py    # 各厂商 HID 协议帧构建 / 解析与探测流程
    └── hid_catalog.py      # 通用电竞外设 VID:PID → 型号名对照表
```

插件通过注册表的 `source: repo` 条目分发。安装/更新时 Ohmydesk 宿主会把固定 tag 的插件目录
下载到本机插件缓存，`sidecar.entry` 仍必须是插件目录内的相对 `.py` 路径——宿主会拒绝越界路径、
绝对路径和非 `.py` 入口。运行时的 `plugin.js` 由客户端从 jsDelivr 固定 tag 加载。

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
  只有**配对过**的设备才会被枚举。
- **HID 厂商协议**：Win32 HID（只发查询帧 / 只读 Feature 或 Input Report，不写配置），覆盖
  2.4G 接收器与有线外设。当前支持：
  - 雷蛇 Razer（`0x1532`，90/91B Feature 控制帧 `07:80` 电量、`07:84` 充电）
  - 罗技 Logitech HID++ 2.0 / 1.0（`0x046D`，Unifying / Bolt / Lightspeed 接收器多槽位，
    0x1004 / 0x1000 / 0x1001 电量特性与 1.0 寄存器回退）
  - CompX 公版键盘（`3554:FA09`，20B `0x4A` 帧）
  - VGN / CompX 17B 鼠标（`0x3554` 非 FA09，17B 握手 + 电量帧）
  - SinoWealth 20B（`258A:01BB` MCHOSE Z75S、`41E4:2004` G98V2）
  - ATK Beken 17B（`373B:11D9` Interrupt Out，含 A9 Ultimate 身份识别）
  - Pulsar / ATK / VXE 17B command-`0x04` 电量帧（含 `373B:10C9` ATK A9 SE，以及已知的 X2 V2 Mini、VXE R1 SE+、R1 Pro Max、X2 CrazyLight Mini 接收器/有线 PID）
  - ATK A87 PRO（`373B:111F`，33B `02 96 24` 查询）
  - VXE 蜻蜓 R1 星闪版（`373B:1216 / 124C`，64B BITMOUSE `0x07/0x0F`）
  - MCHOSE 4D 帧鼠标（`3837` 白名单，`0x0900` 设备信息）；MCHOSE G87 V2 / K99 V3（`3837:3033 / 2020`，65B 性能帧）
  - Keychron M6（`3434:D026 / D060`，Link-KM `0xB3 / 0xB5`）
  - 雷柏 MT760 办公协议（`24AE:1870`，`FF00/000E` 32B）与 19B 实时遥测
  - XCTECH 33B（`249A:5C2F`、`248A:5C2E/5D2E`，Acer OMR / Valkyrie VK M3 等）
  - Valkyrie 瓦尔基里（`374A / 347A`，`0xF7` 状态帧）
  - 通用电竞协议：CompX `0x83` 64B Feature（Lamzu / Pulsar / WLMouse / Attack Shark 等 115 款型号名）、
    Vaxee 64B 页面、Angry Miao RACE 62B、ATK 其它 PID 的 Beken 17B Feature
- **本机电池**：`kernel32!GetSystemPowerStatus`，台式机没有电池时自动跳过。

BLE 与 HID 在 sidecar 中并行扫描（HID 自带约 6 秒时间预算，超时会给出 warning 而不阻塞），
结果统一缓存 60 秒。PowerShell 只作为 WinRT 的调用壳，单次 BLE 扫描限制 8 秒；
宿主超时 15 秒。

## 设置

- `threshold`：低电量提醒阈值，默认 20。
- `notify`：低电量提醒开关，默认开启；30 分钟内不重复提醒。
- `includeSystem`：是否包含笔记本内置电池，默认关闭。
- `includeHid`：是否读取 HID 外设厂商协议电量，默认开启；遇到兼容问题可单独关闭，不影响 BLE。

## 本地验证

```bash
# 结构检查 + 安全扫描 + 禁网契约测试（与 CI 一致）
npm run check
npm run security:scan
npm test

# 生成主仓库注册表条目
npm run registry:entry -- --repo Heartestrella/ohmydesk-plugin-peripheral-battery
```

Python sidecar 的协议与 HID 单元测试仍放在 Ohmydesk 主仓库的 `scripts/test_hid_battery.py`，
由宿主联调时运行。

## 发布到 Ohmydesk 插件目录

1. 把本目录作为独立仓库根目录推送到 GitHub（例如 `Heartestrella/ohmydesk-plugin-peripheral-battery`）。
2. 打稳定 tag，例如 `git tag v0.2.0 && git push origin v0.2.0`。Ohmydesk 客户端会把安装地址固定到
   jsDelivr 解析出的 tag，并按同一 tag 下载仓库压缩包缓存 sidecar。
3. 在 `Heartestrella/Ohmydesk` 的 `static/plugins/plugins.json` 里增加一个只含仓库地址的条目：

   ```json
   { "source": "repo", "repo": "Heartestrella/ohmydesk-plugin-peripheral-battery" }
   ```

4. 向主仓库提 PR，通过 CI 审查后即可在设置 → 插件 → 未安装中安装；以后发版只需打新 tag。

## 已知限制

- HID 电量依赖各厂商的私有查询协议，同一型号不同固件版本可能不回应；扫描时会静默跳过失败设备。
- 2.4G 无线设备休眠或未唤醒时接收器可能不回复；请移动一下鼠标 / 按一下键盘后刷新。
- BLE 手柄、耳机如果固件不上报 `0x2A19`，扫不到电量；这是设备侧的问题。
- 设备没连接过时 WinRT 会等满 1.2 秒再放弃；机器上完全没有配对设备时首次扫描约 1 秒，之后命中缓存。
- 开机第一次调用要拉起 Python（约 0.3–1 秒，取决于杀毒软件），建议保留目录里默认的 15 秒超时。
