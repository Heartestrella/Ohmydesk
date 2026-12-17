"""HID 厂商协议电量读取（2.4G 接收器 / 有线外设）。

协议帧格式参考 FerrisPulse (https://github.com/Ferris-echo/FerrisPulse) 的
HARDWARE_PROTOCOLS.md 与 Hardware/*Helper.cs 中的字节级说明，Python 实现独立编写。

每个协议拆成两部分：
  * 纯函数 build_xxx / parse_xxx —— 不碰系统，方便单元测试与抓包回放；
  * probe_xxx(descriptors, deadline) —— 严格按端点能力筛选后，

失败一律静默跳过，不抛异常、不阻塞 BLE 与本机电池。
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass

from hid_catalog import UNIVERSAL_CATALOG
from hidwin import HidDescriptor, HidDevice, sleep_ms

# ---------------------------------------------------------------------------
# 公共模型 / 工具
# ---------------------------------------------------------------------------


@dataclass
class HidReading:
    name: str
    percent: int | None
    charging: bool = False
    note: str = ""

    def to_device(self) -> dict:
        item = {
            "name": self.name,
            "kind": "hid",
            "percent": self.percent,
            "charging": bool(self.charging),
        }
        if self.note:
            item["note"] = self.note
        return item


def _clean(text: str | None) -> str:
    return " ".join((text or "").split())


def _product_name(desc: HidDescriptor, fallback: str) -> str:
    return _clean(desc.product) or fallback


def _valid_percent(value) -> int | None:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    if 0 <= n <= 100:
        return n
    return None


def _expired(deadline: float) -> bool:
    return time.monotonic() > deadline


# ---------------------------------------------------------------------------
# 1. 雷蛇 Razer (VID 0x1532)：90B / 91B Feature 控制帧
# ---------------------------------------------------------------------------


def razer_crc(report: bytes | bytearray, offset: int = 0) -> int:
    value = 0
    for b in report[offset + 2 : offset + 88]:
        value ^= b
    return value


def razer_build_command(
    report_len: int,
    tid: int,
    cmd_class: int,
    cmd_id: int,
    data_size: int = 2,
    args: bytes = b"",
) -> bytes:
    offset = 1 if report_len == 91 else 0
    buf = bytearray(report_len)
    buf[offset + 1] = tid & 0xFF
    buf[offset + 5] = data_size & 0xFF
    buf[offset + 6] = cmd_class & 0xFF
    buf[offset + 7] = cmd_id & 0xFF
    for i, b in enumerate(args[:80]):
        buf[offset + 8 + i] = b
    buf[offset + 88] = razer_crc(buf, offset)
    buf[offset + 89] = 0
    return bytes(buf)


def razer_parse_response(
    resp: bytes,
    offset: int,
    cmd_class: int,
    cmd_id: int,
) -> tuple[int, int] | None:
    """返回 (status, dataByte[9])；仅当 class/cmd 匹配。"""
    if not resp or len(resp) <= offset + 9:
        return None
    if resp[offset + 6] != (cmd_class & 0xFF) or resp[offset + 7] != (cmd_id & 0xFF):
        return None
    return resp[offset], resp[offset + 9]


def _razer_exchange(
    dev: HidDevice,
    report_len: int,
    tid: int,
    cmd_class: int,
    cmd_id: int,
    max_attempts: int,
) -> tuple[bytes | None, int]:
    offset = 1 if report_len == 91 else 0
    req = razer_build_command(report_len, tid, cmd_class, cmd_id)
    if not dev.set_feature(req):
        return None, 0
    delays = (15, 20, 25, 30)
    last_status = 0
    zero_count = 0
    for attempt in range(max_attempts):
        sleep_ms(delays[min(attempt, len(delays) - 1)])
        resp = dev.get_feature(report_len)
        if resp is None or len(resp) <= offset + 8:
            continue
        parsed = razer_parse_response(resp, offset, cmd_class, cmd_id)
        if parsed is None:
            # 可能是全 0 缓冲或状态错误：只读取 status 做判断
            status = resp[offset]
            if status == 0x01:
                last_status = status
                continue
            if status == 0x00:
                last_status = status
                zero_count += 1
                if zero_count < 2:
                    continue
            return None, status
        status, data = parsed
        last_status = status
        if status == 0x01:
            continue
        if status == 0x00:
            zero_count += 1
            if zero_count < 2:
                continue
        if status == 0x02:
            return resp, data
        return None, status
    return None, last_status


def probe_razer(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    seen: set[int] = set()
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x1532 or desc.pid in seen:
            continue
        if desc.feature_len not in (90, 91):
            continue
        seen.add(desc.pid)
        report_len = desc.feature_len
        dev = HidDevice(desc)
        if not dev.open():
            continue
        try:
            batt_raw = None
            success_tid = 0x1F
            for tid in (0x1F, 0x3F):
                resp, status = _razer_exchange(dev, report_len, tid, 0x07, 0x80, 4)
                if resp is not None and status > 0:
                    batt_raw = status
                    success_tid = tid
                    break
                if status == 0x05:  # NOT_SUPPORTED：纯有线型号，直接放弃
                    break
            if batt_raw is None or batt_raw <= 0:
                continue
            pct = max(1, min(100, int(round(batt_raw * 100.0 / 255.0))))
            charging = False
            chg_resp, chg_status = _razer_exchange(dev, report_len, success_tid, 0x07, 0x84, 3)
            if chg_resp is not None:
                charging = chg_status == 1
            name = _product_name(desc, "Razer 1532:%04X" % desc.pid)
            readings.append(HidReading(name, pct, charging))
        finally:
            dev.close()
    return readings


# ---------------------------------------------------------------------------
# 2. 罗技 Logitech HID++ 2.0 / 1.0 (VID 0x046D)
# ---------------------------------------------------------------------------


def logitech_ping_long(dev_idx: int) -> bytes:
    tx = bytearray(20)
    tx[0] = 0x11
    tx[1] = dev_idx & 0xFF
    tx[2] = 0x00
    tx[3] = 0x18
    tx[6] = 0x5A
    return bytes(tx)


def logitech_ping_short(dev_idx: int) -> bytes:
    return bytes([0x10, dev_idx & 0xFF, 0x00, 0x18, 0x00, 0x00, 0x5A])


def logitech_get_feature_long(dev_idx: int, feature_id: int) -> bytes:
    tx = bytearray(20)
    tx[0] = 0x11
    tx[1] = dev_idx & 0xFF
    tx[2] = 0x00
    tx[3] = 0x08
    tx[4] = (feature_id >> 8) & 0xFF
    tx[5] = feature_id & 0xFF
    return bytes(tx)


def logitech_call_long(dev_idx: int, feature_idx: int, func: int, params: bytes = b"") -> bytes:
    tx = bytearray(20)
    tx[0] = 0x11
    tx[1] = dev_idx & 0xFF
    tx[2] = feature_idx & 0xFF
    tx[3] = ((func & 0x0F) << 4) | 0x08
    for i, b in enumerate(params[:16]):
        tx[4 + i] = b
    return bytes(tx)


def logitech_parse_battery_1004(rx: bytes) -> tuple[int, bool] | None:
    if not rx or len(rx) < 5:
        return None
    pct = rx[4]
    if pct > 100:
        return None
    charging = len(rx) > 6 and 1 <= rx[6] <= 4
    return pct, charging


def logitech_parse_battery_1000(rx: bytes) -> tuple[int, bool] | None:
    if not rx or len(rx) < 5:
        return None
    pct = rx[4]
    if pct > 100:
        return None
    charging = len(rx) > 6 and rx[6] == 1
    return pct, charging


def logitech_parse_battery_1001(rx: bytes) -> tuple[int, bool] | None:
    if not rx or len(rx) < 6:
        return None
    mv = (rx[4] << 8) | rx[5]
    if not (3000 < mv < 4500):
        return None
    charging = len(rx) > 6 and rx[6] in (1, 2)
    pct = int((mv - 3600) * 100 / (4150 - 3600))
    return max(1, min(100, pct)), charging


def logitech_parse_legacy_1_0(rx: bytes) -> tuple[int, bool] | None:
    if not rx or len(rx) < 5:
        return None
    # HID++ 1.0 GET_REGISTER 回复：10 devIdx 81 reg ...
    if len(rx) >= 7 and rx[0] == 0x10 and rx[2] == 0x81:
        reg = rx[3]
        if reg == 0x0D:
            pct = rx[4]
            if pct <= 100:
                chg = rx[6]
                return pct, (chg == 0x30 or chg == 0x50 or (chg & 0xF0) == 0x30)
        elif reg == 0x07:
            mapped = {1: 5, 3: 20, 5: 50, 7: 90}.get(rx[4])
            if mapped is not None:
                return mapped, rx[5] in (0x21, 0x22, 0x24, 0x25, 0x26)
        return None
    # 部分固件直接回 10 devIdx 0D pct chg
    if len(rx) >= 5 and rx[0] == 0x10 and rx[2] == 0x0D:
        pct = rx[3]
        if pct <= 100:
            return pct, rx[4] == 1
    return None


def _hidpp_exchange(
    dev: HidDevice,
    tx: bytes,
    timeout_ms: int,
    dev_idx: int,
    feat_idx: int,
    swid: int | None = 0x08,
    drain: bool = True,
) -> bytes | None:
    if drain:
        dev.drain(5, 6)
    if not dev.write(tx, 400):
        return None
    end = time.monotonic() + max(1, timeout_ms) / 1000.0
    while time.monotonic() < end:
        remain = max(1, int((end - time.monotonic()) * 1000))
        rx = dev.read(timeout_ms=remain)
        if rx is None:
            return None
        if len(rx) < 4:
            continue
        if rx[1] != (dev_idx & 0xFF):
            continue
        if rx[2] == 0xFF:  # HID++ error
            return None
        if feat_idx is not None and rx[2] != (feat_idx & 0xFF):
            continue
        if swid is not None and (rx[3] & 0x0F) != swid:
            continue
        return rx
    return None


def _logitech_name(dev: HidDevice, dev_idx: int, long_io: bool) -> str | None:
    if not long_io:
        return None
    rx = _hidpp_exchange(dev, logitech_get_feature_long(dev_idx, 0x0005), 250, dev_idx, 0x00)
    if rx is None or len(rx) < 5 or rx[4] == 0:
        return None
    name_feat = rx[4]
    rx_len = _hidpp_exchange(dev, logitech_call_long(dev_idx, name_feat, 0), 200, dev_idx, name_feat)
    if rx_len is None or len(rx_len) < 5 or rx_len[4] == 0:
        return None
    name_len = rx_len[4]
    chars: list[str] = []
    for offset in range(0, name_len, 16):
        rx_part = _hidpp_exchange(
            dev,
            logitech_call_long(dev_idx, name_feat, 1, bytes([offset])),
            250,
            dev_idx,
            name_feat,
        )
        if rx_part is None or len(rx_part) <= 4:
            break
        reached_end = False
        for c in rx_part[4:]:
            if len(chars) >= name_len or c == 0:
                reached_end = True
                break
            if 32 <= c <= 126:
                chars.append(chr(c))
        if reached_end:
            break
    name = _clean("".join(chars))
    return name if len(name) > 2 else None


def _logitech_query_target(dev: HidDevice, dev_idx: int, long_io: bool) -> tuple[str | None, int | None, bool, bool]:
    """返回 (name, percent, charging, online)。与 _logitech_query_target 相同但保留 charging。"""
    if not long_io:
        rx = _hidpp_exchange(dev, logitech_ping_short(dev_idx), 250, dev_idx, 0x00)
        online = rx is not None and len(rx) >= 7 and rx[6] == 0x5A
        if not online:
            return None, None, False, False
        for reg in (0x0D, 0x07):
            tx = bytes([0x10, dev_idx & 0xFF, 0x81, reg, 0, 0, 0])
            rx = _hidpp_exchange(dev, tx, 250, dev_idx, None, swid=None)
            if rx is None:
                rx = _hidpp_exchange(dev, bytes([0x10, dev_idx & 0xFF, reg, 0, 0, 0, 0]), 250, dev_idx, None, swid=None)
            if rx is not None and len(rx) >= 5:
                # 1.0 reply may put reg at rx[2] or rx[3]; parser handles both.
                parsed = logitech_parse_legacy_1_0(rx)
                if parsed is not None:
                    return None, parsed[0], parsed[1], True
        return None, None, False, True

    rx = _hidpp_exchange(dev, logitech_ping_long(dev_idx), 350, dev_idx, 0x00)
    online = rx is not None and len(rx) >= 7 and rx[6] == 0x5A
    if not online:
        return None, None, False, False
    name = _logitech_name(dev, dev_idx, True)
    for feature_id, func, parser in (
        (0x1004, 1, logitech_parse_battery_1004),
        (0x1000, 0, logitech_parse_battery_1000),
        (0x1001, 0, logitech_parse_battery_1001),
    ):
        rx_feat = _hidpp_exchange(dev, logitech_get_feature_long(dev_idx, feature_id), 250, dev_idx, 0x00)
        if rx_feat is None or len(rx_feat) < 5 or rx_feat[4] == 0:
            continue
        feat_idx = rx_feat[4]
        rx_bat = _hidpp_exchange(dev, logitech_call_long(dev_idx, feat_idx, func), 300, dev_idx, feat_idx)
        parsed = parser(rx_bat) if rx_bat else None
        if parsed is not None:
            return name, parsed[0], parsed[1], True
    return name, None, False, True


def probe_logitech(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    groups: dict[int, list[HidDescriptor]] = {}
    for desc in descs:
        if desc.vid != 0x046D:
            continue
        if desc.usage_page != 0xFF00 or desc.usage != 0x0002:
            continue
        if desc.input_len not in (7, 20) or desc.output_len not in (7, 20):
            continue
        groups.setdefault(desc.pid, []).append(desc)

    for pid, group in groups.items():
        if _expired(deadline):
            break
        group = sorted(group, key=lambda d: (0 if d.input_len == 20 and d.output_len == 20 else 1))
        is_dongle = 0xC500 <= pid <= 0xC5FF
        indices = [1, 2, 3, 4, 5, 6] if pid in (0xC52B, 0xC542) else ([1, 2] if is_dongle else [0xFF, 0x01])

        for desc in group:
            if _expired(deadline):
                break
            long_io = desc.input_len >= 20 and desc.output_len >= 20
            dev = HidDevice(desc)
            if not dev.open():
                continue
            found_in_desc = 0
            try:
                for idx in indices:
                    if _expired(deadline):
                        break
                    name, pct, charging, online = _logitech_query_target(dev, idx, long_io)
                    if not online:
                        # 该槽位没设备，快速跳到下一个槽位
                        continue
                    if pct is None:
                        continue
                    display = name or _clean(desc.product) or ("Logitech 046D:%04X" % pid)
                    if is_dongle and len(indices) > 1 and not name:
                        display = "%s · 槽位 %d" % (display, idx)
                    readings.append(HidReading(display, _valid_percent(pct), charging))
                    found_in_desc += 1
            finally:
                dev.close()
            if found_in_desc:
                break  # 这个 PID 的长/短接口已经出结果，不再试另一个接口
    return readings


# ---------------------------------------------------------------------------
# 3. CompX 公版键盘 3554:FA09：20B 0x4A 帧
# ---------------------------------------------------------------------------


def compx_fa09_build_query() -> bytes:
    frame = bytearray(20)
    frame[0] = 0x13
    frame[1] = 0x4A
    frame[19] = sum(frame[:19]) & 0xFF
    return bytes(frame)


def compx_fa09_parse_battery(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) != 20:
        return None
    if report[0] != 0x13 or (report[1] & 0x7F) != 0x4A:
        return None
    if (sum(report[:19]) & 0xFF) != report[19]:
        return None
    pct = report[5]
    state = report[6]
    if pct > 100 or state not in (0x01, 0x10):
        return None
    return pct, state == 0x10


def probe_compx_fa09(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x3554 or desc.pid != 0xFA09:
            continue
        if desc.usage_page != 0xFF02 or desc.usage != 0x0002:
            continue
        if desc.input_len != 20 or desc.output_len != 20:
            continue
        dev = HidDevice(desc)
        if not dev.open():
            continue
        try:
            dev.drain(8, 20)
            if not dev.write(compx_fa09_build_query(), 650):
                continue
            for _ in range(3):
                rx = dev.read(timeout_ms=320)
                if rx is None:
                    break
                parsed = compx_fa09_parse_battery(rx)
                if parsed is not None:
                    return [HidReading("CompX 公版 2.4G 无线键盘", parsed[0], parsed[1])]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 4. VGN / CompX 17B：3554 非 FA09，FF02/0002 17/17
# ---------------------------------------------------------------------------


def vgn_checksum(data16: bytes | bytearray) -> int:
    total = sum(data16[:15]) & 0xFF
    crc = (85 - total) & 0xFF
    return (crc - 8) & 0xFF


def vgn_build_report17(cmd: int, extra: bytes = b"") -> bytes:
    body = bytearray(16)
    body[0] = cmd & 0xFF
    if extra:
        body[4] = len(extra) & 0xFF
        for i, b in enumerate(extra[:10]):
            body[5 + i] = b
    body[15] = vgn_checksum(body)
    report = bytearray(17)
    report[0] = 0x08
    report[1:17] = body
    return bytes(report)


def vgn_parse_battery(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) <= 8:
        return None
    pct = report[6]
    if pct > 100:
        return None
    return pct, report[7] == 1


def _vgn_exchange(dev: HidDevice, tx: bytes, timeout_ms: int) -> bytes | None:
    # drain max 8 reports, stop after 2 empty rounds
    empty = 0
    for _ in range(8):
        rx = dev.read(timeout_ms=15)
        if rx is not None:
            empty = 0
            continue
        empty += 1
        if empty >= 2:
            break
    if not dev.write(tx, 500):
        return None
    return dev.read(timeout_ms=timeout_ms)


def probe_vgn_compx(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    seen: set[int] = set()
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x3554 or desc.pid == 0xFA09 or desc.pid in seen:
            continue
        if desc.usage_page != 0xFF02 or desc.usage != 0x0002:
            continue
        if desc.input_len != 17 or desc.output_len != 17:
            continue
        seen.add(desc.pid)
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            rx_enc = _vgn_exchange(dev, vgn_build_report17(1, os.urandom(8)), 300)
            _vgn_exchange(dev, vgn_build_report17(2, b"\x01"), 200)
            rx_online = _vgn_exchange(dev, vgn_build_report17(3), 300)
            explicit_sleep = rx_online is not None and len(rx_online) > 6 and rx_online[6] == 0
            online = rx_online is not None and len(rx_online) > 6 and rx_online[6] > 0
            if not online and explicit_sleep:
                continue
            if not online and rx_online is not None:
                continue

            reply = None
            for _ in range(3):
                cand = _vgn_exchange(dev, vgn_build_report17(4), 400)
                if cand is not None and len(cand) > 8 and cand[1] == 0x04:
                    reply = cand
                    break
                if reply is None and cand is not None and len(cand) > 8 and cand[6] <= 100:
                    reply = cand
            parsed = vgn_parse_battery(reply) if reply else None
            if parsed is None:
                continue
            name = _product_name(desc, "VGN / CompX 无线鼠标 3554:%04X" % desc.pid)
            readings.append(HidReading(name, parsed[0], parsed[1]))
        finally:
            dev.close()
    return readings


# ---------------------------------------------------------------------------
# 5. SinoWealth 20B（MCHOSE Z75S 258A:01BB / G98V2 41E4:2004）
# ---------------------------------------------------------------------------


def sinowealth_build_frame(cmd: int) -> bytes:
    frame = bytearray(20)
    frame[0] = 0x13
    frame[1] = cmd & 0xFF
    frame[2] = 1
    frame[19] = sum(frame[:19]) & 0xFF
    return bytes(frame)


def sinowealth_parse_identity(report: bytes) -> int | None:
    if not report or len(report) != 20:
        return None
    if report[0] != 0x13 or report[1] != 0x05 or report[2] != 1 or report[3] != 0 or report[4] != 6:
        return None
    if (sum(report[:19]) & 0xFF) != report[19]:
        return None
    if report[5] != 0x0A or any(report[6:10]):
        return None
    value = report[10]
    return value if value in (0x09, 0x18) else None


def sinowealth_parse_battery(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) != 20:
        return None
    if report[0] != 0x13 or report[1] != 0x4A or report[2] != 1 or report[3] != 0 or report[4] != 2:
        return None
    if (sum(report[:19]) & 0xFF) != report[19]:
        return None
    pct = report[5]
    if pct > 100:
        return None
    return pct, (report[6] & 0xF0) != 0


def _sinowealth_exchange(dev: HidDevice, tx: bytes, timeout_ms: int) -> bytes | None:
    start = time.monotonic()
    remain = max(50, timeout_ms)
    if not dev.write(tx, remain):
        return None
    for _ in range(3):
        left = timeout_ms - int((time.monotonic() - start) * 1000)
        if left <= 0:
            break
        rx = dev.read(timeout_ms=left)
        if rx is None:
            break
        if len(rx) == 20 and rx[0] == 0x13 and rx[1] == tx[1] and rx[2] == 1:
            return rx
    return None


def probe_sinowealth(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    for desc in descs:
        if _expired(deadline):
            break
        known = (desc.vid == 0x258A and desc.pid == 0x01BB) or (desc.vid == 0x41E4 and desc.pid == 0x2004)
        if not known:
            continue
        if desc.usage_page != 0xFF02 or desc.usage != 0x0002:
            continue
        if desc.input_len != 20 or desc.output_len != 20:
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            dev.drain(3, 15)
            rx_id = _sinowealth_exchange(dev, sinowealth_build_frame(0x05), 400)
            model = sinowealth_parse_identity(rx_id) if rx_id else None
            if model is None:
                continue
            rx_bat = _sinowealth_exchange(dev, sinowealth_build_frame(0x4A), 400)
            parsed = sinowealth_parse_battery(rx_bat) if rx_bat else None
            if parsed is None:
                continue
            name = "MCHOSE Z75S" if model == 0x09 else "MCHOSE G98V2"
            readings.append(HidReading(name, parsed[0], parsed[1]))
        finally:
            dev.close()
    return readings


# ---------------------------------------------------------------------------
# 6. Beken / ATK 17B 协议（Feature 17B 与 Interrupt Out 17B 共用帧）
# ---------------------------------------------------------------------------


def atk_we_checksum(report_id: int, data15: bytes) -> int:
    total = report_id + sum(data15[:15])
    return (0x55 - (total & 0xFF)) & 0xFF


def atk_build_we_request(payload15: bytes = b"") -> bytes:
    body = bytearray(15)
    for i, b in enumerate(payload15[:15]):
        body[i] = b
    report = bytearray(17)
    report[0] = 0x08
    report[1:16] = body
    report[16] = atk_we_checksum(0x08, bytes(body))
    return bytes(report)


def atk_build_we_battery_request() -> bytes:
    # payload15[0] = 0x04 -> 08 04 00 ... 49
    body = bytearray(15)
    body[0] = 0x04
    return atk_build_we_request(bytes(body))


def atk_build_a9_identity_request() -> bytes:
    # report[1] 固定 0x10；checksum 的 payload 首字节同样是 0x10（其余为 0）。
    report = bytearray(17)
    report[0] = 0x08
    report[1] = 0x10
    payload = bytearray(15)
    payload[0] = 0x10
    report[16] = atk_we_checksum(0x08, bytes(payload))
    return bytes(report)


def atk_parse_we_battery(report: bytes) -> tuple[int, bool, int] | None:
    if not report or len(report) < 9:
        return None
    offset = 1 if report[0] == 0x08 else 0
    if len(report) <= offset + 8:
        return None
    if report[offset] != 0x04:
        return None
    length = report[offset + 4]
    if length < 1:
        return None
    pct = min(int(report[offset + 5]), 100)
    charging = bool(report[offset + 6]) if length >= 2 else False
    mv = ((report[offset + 7] << 8) | report[offset + 8]) if length >= 4 else 0
    if pct <= 0:
        return None
    return pct, charging, mv


def atk_is_a9_identity(report: bytes) -> bool:
    if not report or len(report) != 17:
        return False
    return (
        report[0] == 0x08
        and report[1] == 0x10
        and report[2] == 0
        and report[3] == 0
        and report[4] == 0
        and 2 <= report[5] <= 10
        and report[6] == 1
        and report[7] == 3
        and (sum(report) & 0xFF) == 0x55
    )


def atk_build_a87_query() -> bytes:
    frame = bytearray(33)
    frame[1] = 0x02
    frame[2] = 0x96
    frame[3] = 0x24
    return bytes(frame)


def atk_a87_parse(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) < 6:
        return None
    if report[0] != 0x00 or report[1] != 0x02 or report[2] != 0x96 or report[3] != 0x24:
        return None
    pct = report[4]
    status = report[5]
    if pct > 100:
        return None
    if pct == 0 and status == 0:
        return None
    return pct, bool(status & 1)


def probe_atk_output(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    """Pulsar / ATK / VXE 兼容设备使用 17B command-0x04 查询帧。"""
    supported_ids = {
        (0x373B, 0x10C9): "ATK A9 SE",
        (0x373B, 0x1085): "VXE Dragonfly R1 SE / SE+",
        (0x373B, 0x11D9): "ATK F1 Ultimate 2.0",
        (0x3554, 0xF508): "Pulsar X2 V2 Mini",
        (0x3554, 0xF507): "Pulsar X2 V2 Mini",
        (0x3554, 0xF58A): "VXE R1 Pro Max",
        (0x3554, 0xF58C): "VXE R1 Pro Max",
        (0x3554, 0xF58F): "ATK VXE R1 SE+",
        (0x3710, 0x5406): "Pulsar X2 CrazyLight Mini",
        (0x3710, 0x3414): "Pulsar X2 CrazyLight Mini",
    }
    for desc in descs:
        if _expired(deadline):
            break
        if (desc.vid, desc.pid) not in supported_ids:
            continue
        if desc.usage_page != 0xFF02 or desc.usage != 0x0002:
            continue
        if desc.input_len != 17 or desc.output_len != 17 or desc.feature_len != 0:
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            # Some Windows receiver collections return a valid interrupt reply
            # even when WriteFile reports a failure. Trust the validated reply.
            dev.write(atk_build_we_battery_request(), 500)
            reply = None
            for _ in range(3):
                rx = dev.read(timeout_ms=350)
                if rx is None:
                    continue
                if atk_parse_we_battery(rx) is not None:
                    reply = rx
                    break
            parsed = atk_parse_we_battery(reply) if reply else None
            if parsed is None:
                continue
            name = supported_ids[(desc.vid, desc.pid)]
            # F1 Ultimate 2.0 的 PID 可对应不同型号，尝试读取 A9 身份帧。
            if desc.pid == 0x11D9 and dev.write(atk_build_a9_identity_request(), 400):
                rx_id = dev.read(timeout_ms=250)
                if rx_id is not None and atk_is_a9_identity(rx_id):
                    name = "ATK A9 Ultimate"
            readings = [HidReading(name, parsed[0], parsed[1])]
            return readings
        finally:
            dev.close()
    return []


def probe_atk_a87(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x373B or desc.pid != 0x111F:
            continue
        if desc.usage_page != 0xFF60 or desc.usage != 0x0061:
            continue
        if desc.input_len != 33 or desc.output_len != 33:
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            # 严禁写前 drain
            if not dev.write(atk_build_a87_query(), 400):
                continue
            end = time.monotonic() + 1.2
            while time.monotonic() < end:
                rx = dev.read(timeout_ms=300)
                if rx is None:
                    continue
                parsed = atk_a87_parse(rx)
                if parsed is not None:
                    return [HidReading("ATK A87 PRO", parsed[0], parsed[1])]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 7. VXE 蜻蜓 R1 星闪版（373B:1216 / 373B:124C，64B BITMOUSE）
# ---------------------------------------------------------------------------


def vxe_checksum(data: bytes | bytearray) -> int:
    return sum(data[2:64]) & 0xFF


def vxe_build_report64(cmd: int, target: int = 0x01, sn: int = 1) -> bytes:
    buf = bytearray(64)
    buf[0] = 0x08
    buf[2] = 0x72
    buf[3] = 2
    buf[4] = sn & 0xFF
    buf[5] = target & 0xFF
    buf[6] = cmd & 0xFF
    buf[7] = 1
    buf[1] = vxe_checksum(buf)
    return bytes(buf)


def vxe_parse_battery(report: bytes) -> tuple[int, int] | None:
    if not report or len(report) < 10:
        return None
    if report[1] != 0x72 or report[5] != 0x07:
        return None
    pct = report[7]
    if pct > 100:
        return None
    mv = (report[9] << 8) | report[8]
    return pct, mv


def vxe_parse_charging(report: bytes) -> bool | None:
    if not report or len(report) < 8:
        return None
    if report[1] != 0x72 or report[5] != 0x0F:
        return None
    return report[7] != 0


def _vxe_query(dev: HidDevice, cmd: int, sn: int, timeout_ms: int = 600) -> bytes | None:
    if not dev.write(vxe_build_report64(cmd, 0x01, sn), 500):
        return None
    end = time.monotonic() + timeout_ms / 1000.0
    while time.monotonic() < end:
        remain = max(1, int((end - time.monotonic()) * 1000))
        rx = dev.read(timeout_ms=remain)
        if rx is None:
            return None
        if len(rx) >= 10 and rx[1] == 0x72 and rx[5] == cmd:
            return rx
    return None


def probe_vxe_nearlink(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x373B or desc.pid not in (0x1216, 0x124C):
            continue
        if desc.usage_page != 0xFF05 or desc.usage != 0x0001:
            continue
        if desc.input_len != 64 or desc.output_len != 64:
            continue
        if desc.path.lower().endswith("\\kbd"):
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            reply = _vxe_query(dev, 0x07, 1)
            if reply is None:
                sleep_ms(80)
                reply = _vxe_query(dev, 0x07, 2)
            parsed = vxe_parse_battery(reply) if reply else None
            if parsed is None:
                continue
            charging = False
            chg = _vxe_query(dev, 0x0F, 3, timeout_ms=500)
            if chg is not None:
                charging = bool(vxe_parse_charging(chg))
            name = "VXE 蜻蜓 R1 星闪版 (2.4G)" if desc.pid == 0x1216 else "VXE 蜻蜓 R1 星闪版 (USB)"
            return [HidReading(name, parsed[0], charging)]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 8. MCHOSE 4D 帧协议（3837 鼠标家族，64B，FF01）
# ---------------------------------------------------------------------------


MCHOSE_4D_PIDS = (0x1001, 0x1014, 0x1016, 0x1018, 0x101C, 0x101D, 0x4028)
MCHOSE_4D_WIRED_PID = 0x4028


def mchose4d_build_frame(cmd: int, data: bytes = b"") -> bytes:
    frame = bytearray(64)
    frame[0] = 0x4D
    frame[1] = 0x01
    frame[2] = 0x01
    frame[3] = len(data) & 0xFF
    frame[4] = cmd & 0xFF
    frame[5] = (cmd >> 8) & 0xFF
    for i, b in enumerate(data[:55]):
        frame[8 + i] = b
    crc = 0
    for b in frame[2 : 8 + min(len(data), 55)]:
        crc ^= b
    frame[8 + min(len(data), 55)] = crc
    return bytes(frame)


def mchose4d_parse_device_info(report: bytes) -> dict | None:
    if not report or len(report) < 22 or report[0] != 0x4D:
        return None
    vid = report[8] | (report[9] << 8)
    if vid != 0x3837:
        return None
    battery = report[20]
    if battery < 0 or battery > 100:
        return None
    return {
        "vid": vid,
        "pid": report[10] | (report[11] << 8),
        "connect": report[18],
        "charging": report[19] != 0,
        "battery": battery,
    }


def probe_mchose_4d(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    candidates: list[HidDescriptor] = []
    for desc in descs:
        if desc.vid != 0x3837 or desc.pid not in MCHOSE_4D_PIDS:
            continue
        if desc.usage_page != 0xFF01:
            continue
        if desc.input_len < 64 or desc.output_len < 64:
            continue
        candidates.append(desc)
    if not candidates:
        return []
    # 有线直连接口优先（插线时接收器可能仍插着但与鼠标断链）
    candidates.sort(key=lambda d: (0 if d.pid == MCHOSE_4D_WIRED_PID else 1, 0 if d.product else 1))
    for desc in candidates[:2]:
        if _expired(deadline):
            break
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            dev.drain(4, 15)
            reply = None
            for attempt in range(3):
                if _expired(deadline):
                    break
                if not dev.write(mchose4d_build_frame(0x0900), 300):
                    break
                for _ in range(2):
                    rx = dev.read(timeout_ms=350)
                    if rx is None:
                        break
                    if len(rx) >= 8 and rx[0] == 0x4D and (rx[4] | (rx[5] << 8)) == 0x0900:
                        if rx[8] == 0xFF:  # busy
                            sleep_ms(90)
                            rx = None
                            break
                        reply = rx
                        break
                if reply is not None:
                    break
            info = mchose4d_parse_device_info(reply) if reply else None
            if info is None or info["battery"] <= 0:
                continue
            name = _product_name(desc, "MCHOSE 无线游戏鼠标")
            return [HidReading(name, info["battery"], bool(info["charging"]))]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 9. MCHOSE G87 V2 / K99 V3 键盘（3837:3033 / 2020，65B 0x55 性能帧）
# ---------------------------------------------------------------------------


def mchose55_build_perf_frame() -> bytes:
    frame = bytearray(64)
    frame[0] = 0x55
    frame[1] = 0x05
    frame[3] = 0x38
    frame[4] = 0x38
    return bytes(frame)


def mchose55_build_perf_tx() -> bytes:
    return b"\x00" + mchose55_build_perf_frame()


def mchose55_parse_perf(report: bytes) -> tuple[int, bool, bool | None] | None:
    if not report or len(report) < 43:
        return None
    offset = -1
    if report[0] == 0xAA and report[1] == 0x05:
        offset = 0
    elif report[0] == 0x00 and len(report) >= 43 and report[1] == 0xAA and report[2] == 0x05:
        offset = 1
    if offset < 0:
        return None
    raw = report[offset + 40]
    battery = raw & 0x7F
    if battery > 100:
        return None
    charging = (raw & 0x80) != 0
    wired = None
    if len(report) > offset + 42:
        transport = report[offset + 42]
        if transport == 0x01:
            wired = True
        elif transport == 0x02:
            wired = False
    return battery, charging, wired


def probe_mchose_keyboard(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    by_pid: dict[int, list[HidDescriptor]] = {}
    for desc in descs:
        if desc.vid != 0x3837 or desc.pid not in (0x3033, 0x2020):
            continue
        if desc.input_len < 65 or desc.output_len < 65:
            continue
        by_pid.setdefault(desc.pid, []).append(desc)
    readings: list[HidReading] = []
    for pid, group in by_pid.items():
        if _expired(deadline):
            break
        group.sort(key=lambda d: (0 if d.usage_page == 1 and d.usage == 0 else 1))
        got = False
        for desc in group[:2]:
            if got or _expired(deadline):
                break
            dev = HidDevice(desc)
            if not dev.open(require_io=True):
                continue
            try:
                dev.drain(8, 15)
                tx = mchose55_build_perf_tx()
                if not dev.write(tx, 650):
                    continue
                for _ in range(3):
                    rx = dev.read(timeout_ms=320)
                    if rx is None:
                        continue
                    parsed = mchose55_parse_perf(rx)
                    if parsed is None:
                        continue
                    name = _product_name(desc, "MCHOSE G87 V2" if pid == 0x3033 else "MCHOSE K99 V3")
                    readings.append(HidReading(name, parsed[0], parsed[1]))
                    got = True
                    break
            finally:
                dev.close()
    return readings


# ---------------------------------------------------------------------------
# 10. Keychron M6（3434:D026 接收器 / 3434:D060 有线，FFC1/0001 64B）
# ---------------------------------------------------------------------------


def keychron_build_query(report_id: int, command: int, target: int) -> bytes:
    tx = bytearray(64)
    tx[0] = report_id & 0xFF
    tx[1] = command & 0xFF
    tx[2] = target & 0xFF
    return bytes(tx)


def keychron_is_m6_identity(report: bytes) -> bool:
    return (
        bool(report)
        and len(report) == 64
        and report[0] == 0xB6
        and report[1] == 2
        and report[4] == 0x34
        and report[5] == 0x34
        and report[6] == 0x60
        and report[7] == 0xD0
    )


def keychron_parse_battery(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) != 64:
        return None
    if report[0] != 0xB4 or report[1] != 6:
        return None
    value = report[20] & 0x7F
    if value > 100:
        return None
    return value, (report[20] & 0x80) != 0


def _keychron_query(dev: HidDevice, report_id: int, command: int, target: int) -> bytes | None:
    if not dev.write(keychron_build_query(report_id, command, target), 500):
        return None
    end = time.monotonic() + 0.5
    while time.monotonic() < end:
        remain = max(1, int((end - time.monotonic()) * 1000))
        rx = dev.read(timeout_ms=remain)
        if rx is None:
            return None
        if len(rx) >= 2 and rx[0] == ((report_id + 1) & 0xFF) and rx[1] == command:
            return rx
    return None


def probe_keychron_m6(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x3434 or desc.pid not in (0xD026, 0xD060):
            continue
        if desc.usage_page != 0xFFC1 or desc.usage != 1:
            continue
        if desc.input_len != 64 or desc.output_len != 64 or desc.feature_len != 0:
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            target = 1 if desc.pid == 0xD026 else 0
            identity = _keychron_query(dev, 0xB5, 2, target)
            if not identity or not keychron_is_m6_identity(identity):
                continue
            reply = _keychron_query(dev, 0xB3, 6, 0)
            parsed = keychron_parse_battery(reply) if reply else None
            if parsed is None:
                continue
            name = "Keychron M6 (2.4G)" if desc.pid == 0xD026 else "Keychron M6 (USB)"
            return [HidReading(name, parsed[0], parsed[1])]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 11. 雷柏 Rapoo：MT760 办公协议（24AE:1870, FF00/000E, 32B feature-like）
#     以及 19B 实时遥测（24AE 其它，FFxx，InputReportLength=19）
# ---------------------------------------------------------------------------


def rapoo_mt760_build_request() -> bytes:
    req = bytearray(32)
    req[0] = 0xBA
    req[1] = 0x01
    req[2] = 0x03
    return bytes(req)


def rapoo_mt760_parse(reply: bytes) -> tuple[int, bool] | None:
    if not reply or len(reply) < 3:
        return None
    if reply[0] != 0x01:
        return None
    state = reply[1]
    level = reply[2]
    if state == 0x02 and level == 0x7F:
        return None  # 充电中但电量尚未稳定：不伪造 100%
    if 1 <= level <= 100:
        return level, state == 0x02
    return None


def probe_rapoo_mt760(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x24AE or desc.pid != 0x1870:
            continue
        if desc.usage_page != 0xFF00 or desc.usage != 0x000E:
            continue
        if desc.input_len != 32 or desc.output_len != 32:
            continue
        dev = HidDevice(desc)
        if not dev.open():
            continue
        try:
            req = rapoo_mt760_build_request()
            for attempt in range(3):
                if not dev.set_output_report(req):
                    break
                sleep_ms(120 if attempt else 20)
                reply = None
                for _ in range(24):
                    sleep_ms(18)
                    rx = dev.get_input_report(b"\xBA" + b"\x00" * 31, 32)
                    if rx is None:
                        break
                    if rx[0] == 0x02:
                        continue
                    reply = rx
                    break
                parsed = rapoo_mt760_parse(reply) if reply else None
                if parsed is not None:
                    name = _product_name(desc, "雷柏无线鼠标 24AE:%04X" % desc.pid)
                    return [HidReading(name, parsed[0], parsed[1])]
                if reply is not None:
                    break
        finally:
            dev.close()
    return []


def rapoo19_build_query() -> bytes:
    query = bytearray(19)
    query[0] = 0x07
    query[1] = 0x10
    query[2] = 0x02
    query[18] = sum(query[:18]) & 0xFF
    return bytes(query)


def rapoo19_parse_telemetry(buf: bytes) -> tuple[int, bool] | None:
    if not buf or len(buf) < 18 or buf[0] != 0x07:
        return None
    pct = buf[8]
    if pct > 100:
        return None
    return pct, buf[9] != 0


def probe_rapoo_legacy(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid != 0x24AE or desc.pid in (0x1851, 0x1870):
            continue
        if desc.usage_page < 0xFF00 or desc.input_len != 19:
            continue
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            if not dev.set_output_report(rapoo19_build_query()):
                continue
            for _ in range(2):
                rx = dev.read(timeout_ms=300, length=19)
                parsed = rapoo19_parse_telemetry(rx) if rx else None
                if parsed is not None:
                    name = _product_name(desc, "雷柏无线鼠标 24AE:%04X" % desc.pid)
                    return [HidReading(name, parsed[0], parsed[1])]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 12. XCTECH 代工 33B 协议（Acer OMR / Valkyrie VK M3 / 249A:5C2F、248A:5C2E/5D2E）
# ---------------------------------------------------------------------------


def acer_build_query() -> bytes:
    frame = bytearray(33)
    frame[0] = 0x00
    frame[1] = 0x10
    return bytes(frame)


def acer_parse_info(report: bytes) -> dict | None:
    if not report or len(report) < 33:
        return None
    command_index = -1
    for i in range(3):
        if i + 1 < len(report) and report[i] == 0x10 and report[i + 1] == 0x00:
            command_index = i
            break
    if command_index < 0 or command_index + 13 >= len(report):
        return None
    payload_length = report[command_index + 3]
    if payload_length < 11:
        return None
    id_bytes = report[command_index + 4 : command_index + 8]
    if any(b < 0x20 or b > 0x7E for b in id_bytes):
        return None
    dev_id = id_bytes.decode("ascii", "ignore")
    battery = report[command_index + 13]
    if battery > 100:
        return None
    return {
        "dev_id": dev_id,
        "firmware": report[command_index + 8] | (report[command_index + 9] << 8),
        "battery": battery,
        "charging": report[command_index + 12] != 0,
    }


_ACER_MODEL_BY_ID = {
    "R331": "Acer OMR331 标准版无线鼠标",
    "R332": "Acer OMR331 旗舰版无线鼠标",
    "ZH41": "Acer OMR332 无线鼠标",
    "M220": "Valkyrie VK M3 Lite",
    "E023": "Valkyrie VK M3",
}


def probe_acer_xctech(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    candidates: list[HidDescriptor] = []
    for desc in descs:
        if not (
            (desc.vid == 0x249A and desc.pid == 0x5C2F)
            or (desc.vid == 0x248A and desc.pid in (0x5C2E, 0x5D2E))
        ):
            continue
        if desc.input_len < 33 or desc.output_len < 33:
            continue
        candidates.append(desc)
    # 优先 FF01/0010 厂商集合，其次 OutputReportLength==33 的兜底集合（VK M3 实测）
    candidates.sort(
        key=lambda d: (
            0 if d.usage_page == 0xFF01 and d.usage == 0x0010 else (1 if d.output_len == 33 else 2)
        )
    )
    for desc in candidates[:2]:
        if _expired(deadline):
            break
        dev = HidDevice(desc)
        if not dev.open(require_io=True):
            continue
        try:
            dev.drain(8, 15)
            if not dev.write(acer_build_query(), 650):
                continue
            for _ in range(4):
                rx = dev.read(timeout_ms=400)
                if rx is None:
                    continue
                parsed = acer_parse_info(rx)
                if parsed is None:
                    continue
                name = _ACER_MODEL_BY_ID.get(parsed["dev_id"], "XCTECH 无线鼠标 (%s)" % parsed["dev_id"])
                return [HidReading(name, parsed["battery"], parsed["charging"])]
        finally:
            dev.close()
    return []


# ---------------------------------------------------------------------------
# 13. 瓦尔基里 Valkyrie（374A / 347A，以及 3151 且产品名含 Valkyrie）
# ---------------------------------------------------------------------------


def valkyrie_build_command(cmd: int, length: int = 65) -> bytes:
    tx = bytearray(length)
    tx[0] = 0x00 if length >= 65 else cmd
    if length >= 65:
        tx[1] = cmd & 0xFF
    return bytes(tx)


def valkyrie_parse_status(rx: bytes) -> list[tuple[str, int]]:
    """返回 [('kb'|'mouse', pct), ...]。"""
    if not rx or len(rx) < 9:
        return []
    base = 0
    if rx[0] == 0x00 and len(rx) > 1 and rx[1] == 0x01:
        base = 1
    elif rx[0] == 0x01:
        base = 0
    elif rx[0] == 0x00 and len(rx) > 1 and rx[1] == 0xF7:
        base = 2
    elif rx[0] == 0x00:
        base = 1
    if base + 7 > len(rx):
        return []
    kb_batt = rx[base + 1]
    mouse_batt = rx[base + 2]
    dev_type = rx[base + 6]
    result: list[tuple[str, int]] = []
    if (dev_type == 1 or dev_type == 3 or (dev_type == 0 and 0 < kb_batt <= 100)) and 0 < kb_batt <= 100:
        result.append(("kb", kb_batt))
    if (dev_type == 2 or dev_type == 3 or (dev_type == 0 and 0 < mouse_batt <= 100)) and 0 < mouse_batt <= 100:
        result.append(("mouse", mouse_batt))
    return result


def _valkyrie_command(dev: HidDevice, cmd: int) -> bytes | None:
    feature_len = dev.d.feature_len
    lengths = [65, 64] if feature_len >= 65 else [feature_len] if feature_len > 0 else []
    for length in lengths:
        tx = valkyrie_build_command(cmd, length)
        ok = dev.set_feature(tx)
        if not ok and length == 65:
            tx = valkyrie_build_command(cmd, 64)
            ok = dev.set_feature(tx)
        if not ok:
            continue
        sleep_ms(10)
        rx = dev.get_feature(length, report_id=0)
        if rx:
            return rx
    return None


def probe_valkyrie(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid not in (0x374A, 0x347A) and not (
            desc.vid == 0x3151 and "valkyrie" in (desc.product or "").lower()
        ):
            continue
        if desc.feature_len < 64:
            continue
        if desc.usage_page == 0x0001 and desc.usage in (0x0002, 0x0006):
            continue
        dev = HidDevice(desc)
        if not dev.open():
            continue
        try:
            rx = None
            for cmd in (0xF7, 0xF5, 0x04):
                candidate = _valkyrie_command(dev, cmd)
                if candidate and len(candidate) >= 7:
                    rx = candidate
                    break
            items = valkyrie_parse_status(rx) if rx else []
            if not items:
                continue
            prefix = _product_name(desc, "Valkyrie 外设")
            for kind, pct in items:
                label = "键盘" if kind == "kb" else "鼠标"
                name = prefix if len(items) == 1 else "%s · 2.4G %s" % (prefix, label)
                readings.append(HidReading(name, pct, False))
            return readings
        finally:
            dev.close()
    return readings


# ---------------------------------------------------------------------------
# 14. 通用电竞外设：CompX 0x83 / Vaxee 64B / Angry Miao RACE / Beken Feature
# ---------------------------------------------------------------------------


UNIVERSAL_VIDS = {
    0x37B0, 0x373E, 0x3710, 0x36A7, 0x373B, 0x3554, 0x25A7, 0x1D57,
    0x3151, 0x1A2C, 0x258A, 0x093A, 0x22D4, 0x320F, 0x3794, 0x248A,
    0x361D, 0x3434, 0x31E3, 0x0B05, 0x1B1C, 0x260D, 0x0E8D, 0x35A1,
    0x33E4, 0x3404, 0x04D9, 0x045E,
}

DEDICATED_VIDS = {
    0x1532, 0x046D, 0x24AE, 0x19F5, 0x054C, 0x05AC, 0x004C, 0x03F0,
    0x0951, 0x1038, 0x374A, 0x3837, 0x048D, 0x04F3, 0x06CB, 0x17EF,
    0xFFAA, 0x3367, 0x347A, 0x249A, 0x248A,
}


def compx83_build_request() -> bytes:
    tx = bytearray(65)
    tx[0] = 0x00
    tx[1] = 0x00
    tx[2] = 0x00
    tx[3] = 0x02
    tx[4] = 0x02
    tx[5] = 0x00
    tx[6] = 0x83
    return bytes(tx)


def compx83_parse(report: bytes) -> tuple[int, bool] | None:
    if not report or len(report) < 8:
        return None
    data = report
    if len(report) >= 2 and report[0] == 0x00:
        data = report[1:]
    if data and data[0] == 0xA0:
        return None
    for i in range(0, len(data) - 7):
        if (
            data[i] == 0xA1
            and data[i + 1] == 0x00
            and data[i + 2] == 0x02
            and data[i + 3] == 0x02
            and data[i + 4] == 0x00
            and data[i + 5] == 0x83
        ):
            chg = data[i + 6]
            pct = data[i + 7]
            if chg in (0, 1) and 0 < pct <= 100:
                return pct, chg == 1
    return None


def vaxee_build_page(page: int) -> bytes:
    tx = bytearray(64)
    tx[0] = 0x0E
    tx[1] = 0xA5
    tx[2] = page & 0xFF
    tx[3] = 0x01
    tx[4] = 0x01
    tx[5] = 0x00
    return bytes(tx)


def vaxee_parse_battery(rx: bytes) -> int | None:
    if not rx or len(rx) < 6:
        return None
    if rx[0] != 0x0E or rx[1] != 0xA5 or rx[2] != 0x0B:
        return None
    raw = rx[5]
    if raw > 20:
        return None
    return raw * 5


def vaxee_parse_charging(rx: bytes) -> bool | None:
    if not rx or len(rx) < 6:
        return None
    if rx[0] != 0x0E or rx[1] != 0xA5 or rx[2] != 0x10:
        return None
    return rx[5] == 0x01


def angrymiao_build_battery_query(pid: int) -> bytes:
    tx = bytearray(62)
    tx[0] = 0x14
    tx[1] = 0x0A
    tx[2] = 0x80 if pid == 0x0703 else 0x00
    tx[3:7] = b"RACE"
    tx[7] = 0x05
    tx[8] = 0x5A
    tx[9] = 0x02
    tx[10] = 0x00
    tx[11] = 0xCF
    tx[12] = 0x30
    return bytes(tx)


def angrymiao_parse(rx: bytes) -> tuple[int, bool] | None:
    if not rx:
        return None
    offset = 1 if len(rx) >= 63 and rx[0] == 0x00 and rx[1] == 0x14 else 0
    data = rx[offset:]
    if len(data) < 12 or data[0] != 0x14 or data[3:7] != b"RACE":
        return None
    for j in range(7, len(data) - 7):
        if data[j] == 0x05 and data[j + 1] in (0x5B, 0x5D):
            cmd = data[j + 4] | (data[j + 5] << 8)
            if cmd == 0x30CF:
                pct = data[j + 6]
                chg = data[j + 7] if j + 7 < len(data) else 0
                if 0 < pct <= 100:
                    return pct, chg != 0
    return None


def _probe_compx83(dev: HidDevice) -> tuple[int, bool] | None:
    feature_len = dev.d.feature_len
    if feature_len < 64:
        return None
    tx65 = compx83_build_request()
    variants = []
    if feature_len >= 65:
        variants.append(tx65)
    if feature_len == 64:
        variants.append(tx65[1:])
    if not variants:
        # 多字节 feature：按 feature_len 截取/补齐
        variants.append(tx65[:feature_len].ljust(feature_len, b"\x00"))
    for tx in variants:
        if not dev.set_feature(tx):
            continue
        n = len(tx)
        for _ in range(12):
            sleep_ms(8)
            rx = dev.get_feature(n, report_id=0)
            parsed = compx83_parse(rx) if rx else None
            if parsed is not None:
                return parsed
    return None


def _probe_vaxee(dev: HidDevice) -> tuple[int, bool] | None:
    tx = vaxee_build_page(0x0B)
    if not dev.set_feature(tx):
        return None
    sleep_ms(10)
    rx = dev.get_feature(64, report_id=0x0E)
    pct = vaxee_parse_battery(rx) if rx else None
    if pct is None:
        return None
    charging = False
    tx10 = vaxee_build_page(0x10)
    if dev.set_feature(tx10):
        sleep_ms(10)
        rx10 = dev.get_feature(64, report_id=0x0E)
        c = vaxee_parse_charging(rx10) if rx10 else None
        if c is not None:
            charging = c
    return pct, charging


def _probe_angrymiao(dev: HidDevice, pid: int) -> tuple[int, bool] | None:
    feature_len = dev.d.feature_len
    tx = angrymiao_build_battery_query(pid)
    variants = []
    if feature_len == 62:
        variants.append((tx, 62, 0x14))
    elif feature_len >= 63:
        variants.append((b"\x00" + tx, feature_len if feature_len > 63 else 63, 0x00))
        variants.append((tx.ljust(feature_len, b"\x00"), feature_len, 0x14))
    else:
        return None
    for data, n, report_id in variants:
        if not dev.set_feature(data[:n].ljust(n, b"\x00")):
            continue
        for _ in range(8):
            sleep_ms(10)
            rx = dev.get_feature(n, report_id=report_id)
            parsed = angrymiao_parse(rx) if rx else None
            if parsed is not None:
                return parsed
    return None


def _probe_beken_feature(dev: HidDevice) -> tuple[int, bool] | None:
    feature_len = dev.d.feature_len
    tx = atk_build_we_battery_request()
    if feature_len >= 17:
        data = tx[:feature_len].ljust(feature_len, b"\x00")
        report_id = 0x08
    elif feature_len == 16:
        data = tx[1:]
        report_id = 0x00
    else:
        return None
    if not dev.set_feature(data):
        return None
    sleep_ms(10)
    rx = dev.get_feature(len(data), report_id=report_id)
    parsed = atk_parse_we_battery(rx) if rx else None
    if parsed is None:
        return None
    return parsed[0], parsed[1]


def _universal_name(desc: HidDescriptor) -> str:
    name = UNIVERSAL_CATALOG.get(desc.key)
    if name:
        return name
    cleaned = _clean(desc.product)
    if cleaned:
        return cleaned
    return "电竞外设 %04X:%04X" % (desc.vid, desc.pid)


def probe_universal_gaming(descs: list[HidDescriptor], deadline: float) -> list[HidReading]:
    readings: list[HidReading] = []
    seen_keys: set[str] = set()
    for desc in descs:
        if _expired(deadline):
            break
        if desc.vid in DEDICATED_VIDS or desc.vid not in UNIVERSAL_VIDS:
            continue
        if desc.path.lower().endswith("\\kbd"):
            continue
        if desc.feature_len <= 0:
            continue
        if desc.usage_page == 0x0001 and desc.usage in (0x0002, 0x0006):
            continue
        # 隔离使用专属协议的 PID
        if desc.path.lower().endswith("pid_fa09"):
            continue
        if desc.vid == 0x373B and desc.pid in (0x111F, 0x1216, 0x124C, 0x12CD, 0x11D9):
            continue  # 已由专属 ATK / VXE 协议处理
        if desc.vid in (0x0E8D, 0x35A1) and desc.pid not in (0x0703, 0x0880, 0x0035):
            continue
        if desc.vid == 0x3554 and desc.pid == 0xFA09:
            continue
        if desc.vid == 0x3554 and not (
            0x1010 <= desc.pid <= 0x101F or desc.key in UNIVERSAL_CATALOG
        ):
            continue
        if desc.vid == 0x3434 and desc.pid in (0xD026, 0xD060):
            continue
        if desc.vid == 0x258A and desc.pid == 0x01BB:
            continue
        if desc.vid == 0x41E4 and desc.pid == 0x2004:
            continue
        if desc.key in seen_keys:
            continue
        seen_keys.add(desc.key)

        dev = HidDevice(desc)
        if not dev.open():
            continue
        try:
            parsed = None
            if desc.vid in (0x0E8D, 0x35A1):
                parsed = _probe_angrymiao(dev, desc.pid)
            elif desc.vid == 0x3554 and 0x1010 <= desc.pid <= 0x101F:
                parsed = _probe_vaxee(dev)
            elif desc.vid == 0x373B:
                parsed = _probe_beken_feature(dev)
            elif desc.feature_len < 64:
                continue
            else:
                parsed = _probe_compx83(dev)
            if parsed is not None:
                readings.append(HidReading(_universal_name(desc), parsed[0], parsed[1]))
        finally:
            dev.close()
    return readings


# ---------------------------------------------------------------------------
# 汇总扫描
# ---------------------------------------------------------------------------


def scan_hid(deadline_seconds: float = 6.5, descriptors: list[HidDescriptor] | None = None) -> tuple[list[dict], list[str]]:
    """扫描当前机器上的 HID 外设电量，返回 (devices, warnings)。"""
    if os.name != "nt":
        return [], []
    from hidwin import enumerate_hid

    started = time.monotonic()
    deadline = started + max(0.5, deadline_seconds)
    try:
        descs = list(descriptors) if descriptors is not None else enumerate_hid(with_strings=True)
    except Exception as exc:  # noqa: BLE001
        return [], ["HID 枚举失败：%s" % exc]

    readings: list[HidReading] = []
    steps = (
        ("雷蛇", probe_razer),
        ("罗技", probe_logitech),
        ("CompX 键盘", probe_compx_fa09),
        ("VGN/CompX", probe_vgn_compx),
        ("SinoWealth", probe_sinowealth),
        ("ATK 17B", probe_atk_output),
        ("ATK A87", probe_atk_a87),
        ("VXE 星闪", probe_vxe_nearlink),
        ("MCHOSE 4D", probe_mchose_4d),
        ("MCHOSE 键盘", probe_mchose_keyboard),
        ("Keychron M6", probe_keychron_m6),
        ("雷柏 MT760", probe_rapoo_mt760),
        ("雷柏 19B", probe_rapoo_legacy),
        ("XCTECH 33B", probe_acer_xctech),
        ("Valkyrie", probe_valkyrie),
        ("通用电竞", probe_universal_gaming),
    )
    timed_out = False
    for label, func in steps:
        if time.monotonic() > deadline:
            timed_out = True
            break
        try:
            readings.extend(func(descs, deadline))
        except Exception:  # noqa: BLE001 - 单个协议异常不影响其它设备
            continue

    # 按展示名去重（同款设备多接口只保留第一条读数）
    seen: set[str] = set()
    devices: list[dict] = []
    for reading in readings:
        key = reading.name.casefold()
        if key in seen:
            continue
        seen.add(key)
        devices.append(reading.to_device())

    warnings: list[str] = []
    if timed_out:
        warnings.append("HID 扫描达到时间预算，部分设备未探测")
    return devices, warnings
