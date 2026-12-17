"""外设电量 sidecar。

宿主用内置的 embeddable Python 3.12 拉起本文件，stdin/stdout 走私有协议。
插件（plugin.js）只调用两个方法：

    battery.scan  -> {"devices": [...], "warnings": [...], "durationMs": 123}
    ping          -> 运行时信息，排查问题用

为什么需要 sidecar：插件 Worker 里没有 BLE / HID 权限，而读取外设电量必须
调用 Windows 的 WinRT GATT 接口与 Win32 HID API。sidecar 以当前用户身份运行，
能直接碰系统，代价是 manifest 会被标成高危。
"""

import ctypes
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
# embeddable 发行版没有 site-packages；插件自己的纯 Python 依赖放 vendor/。
sys.path.insert(0, str(HERE / "vendor"))
sys.path.insert(0, str(HERE))

from sidecar_rt import log, serve  # noqa: E402

try:
    from hid_protocols import scan_hid  # noqa: E402
    HID_IMPORT_ERROR = ""
except Exception as _hid_exc:  # noqa: BLE001 - HID 模块异常不能影响 BLE / 本机电池
    scan_hid = None
    HID_IMPORT_ERROR = str(_hid_exc)

BATTERY_SERVICE = "0000180f-0000-1000-8000-00805f9b34fb"
BATTERY_LEVEL_CHAR = "00002a19-0000-1000-8000-00805f9b34fb"
MAX_BLE_DEVICES = 6
SCAN_CACHE_SECONDS = 60
_CACHE = {}

# WinRT 的 IAsyncOperation 没有同步等待接口，PowerShell 里只能用 AsTask 桥接。
# 每个等待最多 2.5s，整个脚本控制在 15s 内，宿主超时是 20s。
BLE_SCRIPT = r"""
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  if ($null -eq $op) { return $null }
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(1200)) { return $null }
  if ($task.IsFaulted -or -not $task.IsCompleted) { return $null }
  return $task.Result
}

$out = @()
$selector = [Windows.Devices.Bluetooth.BluetoothLEDevice]::GetDeviceSelector()
$infos = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($selector)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
$count = 0
foreach ($info in $infos) {
  if ($count -ge 6) { break }
  $paired = $false
  try { $paired = $info.Pairing.IsPaired } catch { $paired = $false }
  if (-not $paired) { continue }
  $count++

  $name = $info.Name
  $device = $null
  try {
    $device = Await ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromIdAsync($info.Id)) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
    if ($null -eq $device) { continue }

    $servicesResult = Await ($device.GetGattServicesAsync()) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceServicesResult])
    if ($null -eq $servicesResult) { continue }
    foreach ($service in $servicesResult.Services) {
      if ($service.Uuid -ne '0000180f-0000-1000-8000-00805f9b34fb') { continue }
      $charsResult = Await ($service.GetCharacteristicsAsync()) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicsResult])
      if ($null -eq $charsResult) { continue }
      foreach ($char in $charsResult.Characteristics) {
        if ($char.Uuid -ne '00002a19-0000-1000-8000-00805f9b34fb') { continue }
        $read = Await ($char.ReadValueAsync()) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadResult])
        if ($null -eq $read -or $null -eq $read.Value) { continue }
        $reader = [Windows.Storage.Streams.DataReader]::FromBuffer($read.Value)
        $percent = $reader.ReadByte()
        $out += [pscustomobject]@{
          name = $(if ($name) { $name } else { $info.Id })
          kind = 'ble'
          percent = [int]$percent
          charging = $false
          connected = [string]$device.ConnectionStatus
        }
      }
    }
  } catch {
    $out += [pscustomobject]@{
      name = $(if ($name) { $name } else { 'unknown' })
      kind = 'ble'
      percent = $null
      error = [string]$_.Exception.Message
    }
  } finally {
    if ($null -ne $device) { $device.Dispose() }
  }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
"""


class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_ubyte),
        ("BatteryFlag", ctypes.c_ubyte),
        ("BatteryLifePercent", ctypes.c_ubyte),
        ("Reserved1", ctypes.c_ubyte),
        ("BatteryLifeTime", ctypes.c_uint32),
        ("BatteryFullLifeTime", ctypes.c_uint32),
    ]


def system_battery():
    """本机电池（笔记本）。台式机返回 None。"""
    status = SYSTEM_POWER_STATUS()
    try:
        if not ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)):
            return None
    except Exception:
        return None
    # BatteryFlag 128 = 没有系统电池；255 = 未知
    if status.BatteryFlag == 128 or status.BatteryLifePercent == 255:
        return None
    return {
        "name": "本机电池",
        "kind": "system",
        "percent": int(status.BatteryLifePercent),
        "charging": status.ACLineStatus == 1,
    }


def powershell_path():
    root = os.environ.get("SYSTEMROOT", r"C:\Windows")
    return os.path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")


def run_ble_scan(timeout=15):
    """调用 PowerShell 读 BLE GATT 电量。失败时把原因塞进 warnings。"""
    warnings = []
    started = time.perf_counter()
    try:
        completed = subprocess.run(
            [
                powershell_path(),
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy", "Bypass",
                "-Command", BLE_SCRIPT,
            ],
            capture_output=True,
            timeout=timeout,
            creationflags=0x08000000,  # CREATE_NO_WINDOW
        )
    except subprocess.TimeoutExpired:
        return [], ["蓝牙扫描超时（%ds）" % timeout]
    except Exception as exc:  # noqa: BLE001 - 需要把任何失败反馈给插件
        return [], ["蓝牙扫描失败：%s" % exc]

    raw = completed.stdout.decode("utf-8", "replace").strip()
    if completed.returncode != 0:
        err = completed.stderr.decode("utf-8", "replace").strip().splitlines()
        warnings.append("PowerShell 退出码 %s%s" % (
            completed.returncode,
            ("：" + err[-1]) if err else "",
        ))
    if not raw:
        return [], warnings

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        warnings.append("蓝牙结果不是 JSON：%s" % exc)
        log("ble raw output: %r" % raw[:400])
        return [], warnings

    if isinstance(parsed, dict):
        parsed = [parsed]
    devices = []
    for item in parsed or []:
        if not isinstance(item, dict):
            continue
        if item.get("error"):
            warnings.append("%s：%s" % (item.get("name") or "蓝牙设备", item["error"]))
            continue
        percent = item.get("percent")
        if percent is None:
            continue
        try:
            percent = int(percent)
        except (TypeError, ValueError):
            continue
        devices.append({
            "name": str(item.get("name") or "蓝牙设备"),
            "kind": "ble",
            "percent": max(0, min(100, percent)),
            "charging": bool(item.get("charging")),
        })
    log("ble scan %.0fms -> %d devices" % ((time.perf_counter() - started) * 1000, len(devices)))
    return devices, warnings


def run_external_scan(include_hid=True):
    """BLE（PowerShell/WinRT）与 HID 厂商协议并行扫描。"""
    warnings = []
    ble_devices = []
    hid_devices = []

    if include_hid and scan_hid is not None:
        with ThreadPoolExecutor(max_workers=2) as pool:
            ble_future = pool.submit(run_ble_scan, 8)
            hid_future = pool.submit(scan_hid, 6.0)
            try:
                ble_devices, ble_warnings = ble_future.result()
            except Exception as exc:  # noqa: BLE001
                ble_warnings = ["蓝牙扫描失败：%s" % exc]
            try:
                hid_devices, hid_warnings = hid_future.result()
            except Exception as exc:  # noqa: BLE001
                hid_warnings = ["HID 扫描失败：%s" % exc]
    else:
        try:
            ble_devices, ble_warnings = run_ble_scan(8)
        except Exception as exc:  # noqa: BLE001
            ble_warnings = ["蓝牙扫描失败：%s" % exc]
        hid_warnings = []
        if include_hid and scan_hid is None:
            hid_warnings.append("HID 模块不可用：%s" % (HID_IMPORT_ERROR or "导入失败"))

    if include_hid and scan_hid is not None:
        log("hid scan -> %d devices%s" % (
            len(hid_devices),
            (" · " + "；".join(hid_warnings)) if hid_warnings else "",
        ))
    warnings.extend(ble_warnings)
    warnings.extend(hid_warnings)
    return ble_devices + hid_devices, warnings


def handle_scan(ctx, params):
    started = time.perf_counter()
    warnings = []
    devices = []
    include_system = bool(params.get("includeSystem"))
    include_hid = params.get("includeHid") is not False

    if include_system:
        local = system_battery()
        if local:
            devices.append(local)

    refresh = bool(params.get("refresh"))
    cache = _CACHE.get(include_hid) or {"at": 0.0, "devices": [], "warnings": []}
    fresh = (time.time() - cache["at"]) < SCAN_CACHE_SECONDS
    if not refresh and fresh:
        devices.extend(cache["devices"])
        warnings.extend(cache["warnings"])
    else:
        external, ext_warnings = run_external_scan(include_hid=include_hid)
        _CACHE[include_hid] = {"at": time.time(), "devices": external, "warnings": ext_warnings}
        devices.extend(external)
        warnings.extend(ext_warnings)

    # 同名设备去重，保留先出现的（本机电池优先）。
    seen = set()
    unique = []
    for device in devices:
        key = (device["kind"], device["name"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(device)

    return {
        "devices": unique,
        "warnings": warnings,
        "durationMs": round((time.perf_counter() - started) * 1000),
        "python": sys.version.split()[0],
        "pluginDataDir": ctx.data_dir,
    }


def handle_ping(ctx, params):
    return {
        "pong": True,
        "python": sys.version.split()[0],
        "pluginId": ctx.plugin_id,
        "cwd": os.getcwd(),
        "dataDir": ctx.data_dir,
        "trust": ctx.trust,
        "isolated": bool(sys.flags.isolated),
        "hidEnabled": scan_hid is not None,
    }


if __name__ == "__main__":
    serve({
        "battery.scan": handle_scan,
        "ping": handle_ping,
    })