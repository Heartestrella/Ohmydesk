"""peripheral-battery HID 协议单元测试（不依赖真实外设）。

运行：
    python scripts/test_hid_battery.py
测试覆盖：
  * 各厂商协议帧构建 / 校验和 / 抓包回放解析；
  * Windows HID 枚举结构体在本机（x64）的冒烟测试；
  * scan_hid 在无匹配设备时不会崩溃、不会卡死。
"""

from __future__ import annotations

import os
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SIDECAR = ROOT / "static" / "plugins" / "peripheral-battery" / "sidecar"
sys.path.insert(0, str(SIDECAR))

import hid_protocols as hp  # noqa: E402
from hid_catalog import UNIVERSAL_CATALOG  # noqa: E402


class TestRazer(unittest.TestCase):
    def test_build_and_checksum(self):
        req = hp.razer_build_command(90, 0x1F, 0x07, 0x80)
        self.assertEqual(len(req), 90)
        self.assertEqual(req[0], 0)
        self.assertEqual(req[1], 0x1F)
        self.assertEqual(req[5], 2)
        self.assertEqual(req[6], 0x07)
        self.assertEqual(req[7], 0x80)
        crc = 0
        for b in req[2:88]:
            crc ^= b
        self.assertEqual(req[88], crc)

    def test_build_prepended_91(self):
        req = hp.razer_build_command(91, 0x1F, 0x07, 0x80)
        self.assertEqual(len(req), 91)
        self.assertEqual(req[0], 0x00)
        self.assertEqual(req[2], 0x1F)
        self.assertEqual(req[7], 0x07)
        self.assertEqual(req[8], 0x80)

    def test_parse_battery(self):
        resp = bytearray(90)
        resp[0] = 0x02
        resp[6] = 0x07
        resp[7] = 0x80
        resp[9] = 0x9E  # 158/255 => 62%
        parsed = hp.razer_parse_response(bytes(resp), 0, 0x07, 0x80)
        self.assertEqual(parsed, (0x02, 0x9E))
        self.assertEqual(max(1, min(100, round(parsed[1] * 100 / 255))), 62)

    def test_parse_prepended_91(self):
        resp = bytearray(91)
        resp[1] = 0x02
        resp[7] = 0x07
        resp[8] = 0x84
        resp[10] = 0x01
        self.assertEqual(hp.razer_parse_response(bytes(resp), 1, 0x07, 0x84), (0x02, 1))


class TestLogitech(unittest.TestCase):
    def test_ping_and_feature_requests(self):
        long_ping = hp.logitech_ping_long(2)
        self.assertEqual(len(long_ping), 20)
        self.assertEqual(long_ping[0], 0x11)
        self.assertEqual(long_ping[6], 0x5A)
        self.assertEqual(hp.logitech_ping_short(2), bytes([0x10, 2, 0, 0x18, 0, 0, 0x5A]))
        req = hp.logitech_get_feature_long(1, 0x1004)
        self.assertEqual(req[0], 0x11)
        self.assertEqual(req[3], 0x08)
        self.assertEqual((req[4], req[5]), (0x10, 0x04))
        call = hp.logitech_call_long(1, 6, 1)
        self.assertEqual(call[2], 6)
        self.assertEqual(call[3], 0x18)

    def test_parse_unified_battery_1004(self):
        rx = bytes([0x11, 0x02, 0x04, 0x19, 0x59, 0x04, 0x01])
        self.assertEqual(hp.logitech_parse_battery_1004(rx), (89, True))
        rx = bytes([0x11, 0x02, 0x04, 0x19, 0x59, 0x04, 0x00])
        self.assertEqual(hp.logitech_parse_battery_1004(rx), (89, False))
        rx_bad = bytes([0x11, 0x02, 0x04, 0x19, 0xFF])
        self.assertIsNone(hp.logitech_parse_battery_1004(rx_bad))

    def test_parse_battery_status_1000(self):
        rx = bytes([0x11, 0x01, 0x04, 0x08, 0x50, 0x01, 0x01])
        self.assertEqual(hp.logitech_parse_battery_1000(rx), (80, True))

    def test_parse_voltage_1001(self):
        rx = bytes([0x11, 0x01, 0x05, 0x08, 0x0F, 0x3C, 0x01])  # 3900mV
        parsed = hp.logitech_parse_battery_1001(rx)
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed[0], 54)  # (3900-3600)/550*100 = 54.5
        self.assertTrue(parsed[1])
        self.assertIsNone(hp.logitech_parse_battery_1001(bytes([0x11, 1, 5, 8, 0x05, 0x00])))

    def test_parse_legacy_1_0(self):
        rx = bytes([0x10, 0x02, 0x81, 0x0D, 0x50, 0x03, 0x30])
        self.assertEqual(hp.logitech_parse_legacy_1_0(rx), (80, True))
        rx_direct = bytes([0x10, 0x02, 0x0D, 0x32, 0x01, 0x00, 0x00])
        self.assertEqual(hp.logitech_parse_legacy_1_0(rx_direct), (50, True))
        rx_reg07 = bytes([0x10, 0x02, 0x81, 0x07, 0x05, 0x00, 0x00])
        self.assertEqual(hp.logitech_parse_legacy_1_0(rx_reg07), (50, False))


class TestCompxFamily(unittest.TestCase):
    def test_fa09_build_and_parse(self):
        tx = hp.compx_fa09_build_query()
        self.assertEqual(len(tx), 20)
        self.assertEqual(tx[:2], b"\x13\x4A")
        self.assertEqual(tx[19], sum(tx[:19]) & 0xFF)
        rx = bytearray(20)
        rx[0] = 0x13
        rx[1] = 0x4A
        rx[5] = 100
        rx[6] = 0x10
        rx[19] = sum(rx[:19]) & 0xFF
        self.assertEqual(hp.compx_fa09_parse_battery(bytes(rx)), (100, True))
        rx[6] = 0x01
        rx[19] = sum(rx[:19]) & 0xFF
        self.assertEqual(hp.compx_fa09_parse_battery(bytes(rx)), (100, False))
        rx[19] ^= 0xFF
        self.assertIsNone(hp.compx_fa09_parse_battery(bytes(rx)))

    def test_vgn_report17(self):
        tx = hp.vgn_build_report17(4)
        self.assertEqual(len(tx), 17)
        self.assertEqual(tx[0], 0x08)
        self.assertEqual(tx[1], 0x04)
        self.assertEqual(tx[16], hp.vgn_checksum(tx[1:17]))
        rx = bytes([0x08, 0x04, 0, 0, 0, 0, 66, 1, 0x0E, 0x4C])
        self.assertEqual(hp.vgn_parse_battery(rx), (66, True))

    def test_sinowealth_20b(self):
        tx = hp.sinowealth_build_frame(0x05)
        self.assertEqual(tx[19], sum(tx[:19]) & 0xFF)
        ident = bytearray(20)
        ident[0], ident[1], ident[2], ident[4] = 0x13, 0x05, 0x01, 0x06
        ident[5], ident[10] = 0x0A, 0x09
        ident[19] = sum(ident[:19]) & 0xFF
        self.assertEqual(hp.sinowealth_parse_identity(bytes(ident)), 0x09)
        bat = bytearray(20)
        bat[0], bat[1], bat[2], bat[4] = 0x13, 0x4A, 0x01, 0x02
        bat[5], bat[6] = 100, 0x20
        bat[19] = sum(bat[:19]) & 0xFF
        self.assertEqual(hp.sinowealth_parse_battery(bytes(bat)), (100, True))


class TestAtkAndVxe(unittest.TestCase):
    def test_we_checksum_and_parse(self):
        tx = hp.atk_build_we_battery_request()
        self.assertEqual(len(tx), 17)
        self.assertEqual(tx[0], 0x08)
        self.assertEqual(tx[1], 0x04)
        self.assertEqual(tx[16], 0x49)
        ident = hp.atk_build_a9_identity_request()
        self.assertEqual(ident[0], 0x08)
        self.assertEqual(ident[1], 0x10)
        self.assertEqual(ident[2], 0x00)
        self.assertEqual(ident[16], 0x3D)
        rx = bytes([0x08, 0x04, 0, 0, 0, 4, 66, 1, 0x0E, 0x4C])
        self.assertEqual(hp.atk_parse_we_battery(rx), (66, True, 0x0E4C))
        rx0 = bytes([0x04, 0, 0, 0, 4, 55, 0, 0x0E, 0x4C])
        self.assertEqual(hp.atk_parse_we_battery(rx0), (55, False, 0x0E4C))
        self.assertIsNone(hp.atk_parse_we_battery(bytes([0x08, 0x04, 0, 0, 0, 1, 0, 0])))

    def test_a9_identity(self):
        ident = bytearray(17)
        ident[0], ident[1], ident[5], ident[6], ident[7] = 0x08, 0x10, 3, 1, 3
        ident[16] = (0x55 - sum(ident[:16])) & 0xFF
        self.assertTrue(hp.atk_is_a9_identity(bytes(ident)))
        ident[16] ^= 1
        self.assertFalse(hp.atk_is_a9_identity(bytes(ident)))

    def test_a87(self):
        q = hp.atk_build_a87_query()
        self.assertEqual(len(q), 33)
        self.assertEqual(q[1:4], bytes([0x02, 0x96, 0x24]))
        rx = bytes([0x00, 0x02, 0x96, 0x24, 80, 0x00])
        self.assertEqual(hp.atk_a87_parse(rx), (80, False))
        rx = bytes([0x00, 0x02, 0x96, 0x24, 80, 0x01])
        self.assertEqual(hp.atk_a87_parse(rx), (80, True))
        self.assertIsNone(hp.atk_a87_parse(bytes([0, 2, 0x96, 0x24, 0, 0])))

    def test_vxe_nearlink(self):
        tx = hp.vxe_build_report64(0x07)
        self.assertEqual(len(tx), 64)
        self.assertEqual(tx[0], 0x08)
        self.assertEqual(tx[2], 0x72)
        self.assertEqual(tx[5], 0x01)
        self.assertEqual(tx[6], 0x07)
        self.assertEqual(tx[1], sum(tx[2:64]) & 0xFF)
        rx = bytearray(64)
        rx[1] = 0x72
        rx[5] = 0x07
        rx[7] = 88
        rx[8] = 0x4C
        rx[9] = 0x0E
        self.assertEqual(hp.vxe_parse_battery(bytes(rx)), (88, 0x0E4C))
        chg = bytearray(64)
        chg[1], chg[5], chg[7] = 0x72, 0x0F, 1
        self.assertTrue(hp.vxe_parse_charging(bytes(chg)))
        chg[7] = 0
        self.assertFalse(hp.vxe_parse_charging(bytes(chg)))


class TestMchoseKeychronRapoo(unittest.TestCase):
    def test_mchose4d_frame_and_parse(self):
        frame = hp.mchose4d_build_frame(0x0900)
        self.assertEqual(len(frame), 64)
        self.assertEqual(frame[:6], bytes([0x4D, 1, 1, 0, 0x00, 0x09]))
        expected = 0
        for b in frame[2:8]:
            expected ^= b
        self.assertEqual(frame[8], expected)
        rx = bytearray(64)
        rx[0] = 0x4D
        rx[4], rx[5] = 0x00, 0x09
        rx[8], rx[9] = 0x37, 0x38  # VID 0x3837
        rx[18], rx[19], rx[20] = 0x01, 0x01, 75
        info = hp.mchose4d_parse_device_info(bytes(rx))
        self.assertIsNotNone(info)
        self.assertEqual(info["battery"], 75)
        self.assertTrue(info["charging"])

    def test_mchose55_perf(self):
        rx = bytearray(65)
        rx[0] = 0x00
        rx[1] = 0xAA
        rx[2] = 0x05
        rx[41] = 0x80 | 50
        rx[43] = 0x02
        parsed = hp.mchose55_parse_perf(bytes(rx))
        self.assertEqual(parsed, (50, True, False))
        tx = hp.mchose55_build_perf_tx()
        self.assertEqual(len(tx), 65)
        self.assertEqual(tx[1], 0x55)

    def test_keychron(self):
        ident = bytearray(64)
        ident[0], ident[1] = 0xB6, 2
        ident[4:8] = bytes([0x34, 0x34, 0x60, 0xD0])
        self.assertTrue(hp.keychron_is_m6_identity(bytes(ident)))
        bat = bytearray(64)
        bat[0], bat[1], bat[20] = 0xB4, 6, 0x80 | 77
        self.assertEqual(hp.keychron_parse_battery(bytes(bat)), (77, True))

    def test_rapoo(self):
        req = hp.rapoo_mt760_build_request()
        self.assertEqual(req[:3], bytes([0xBA, 0x01, 0x03]))
        self.assertEqual(hp.rapoo_mt760_parse(bytes([1, 0, 90])), (90, False))
        self.assertEqual(hp.rapoo_mt760_parse(bytes([1, 2, 90])), (90, True))
        self.assertIsNone(hp.rapoo_mt760_parse(bytes([1, 2, 0x7F])))
        q = hp.rapoo19_build_query()
        self.assertEqual(q[0], 0x07)
        self.assertEqual(q[18], sum(q[:18]) & 0xFF)
        tele = bytearray(19)
        tele[0], tele[8], tele[9] = 0x07, 42, 1
        self.assertEqual(hp.rapoo19_parse_telemetry(bytes(tele)), (42, True))


class TestAcerValkyrieUniversal(unittest.TestCase):
    def test_acer(self):
        report = bytearray(33)
        report[0] = 0x00
        report[1] = 0x10
        report[2] = 0x00
        report[3] = 0x01
        report[4] = 0x0B
        report[5:9] = b"R332"
        report[9], report[10] = 0x84, 0x01
        report[11], report[12], report[13] = 0x11, 0x01, 0x00
        report[14] = 0x64
        info = hp.acer_parse_info(bytes(report))
        self.assertIsNotNone(info)
        self.assertEqual(info["dev_id"], "R332")
        self.assertEqual(info["battery"], 100)
        self.assertFalse(info["charging"])

    def test_valkyrie(self):
        rx = bytearray(65)
        rx[0], rx[1] = 0x00, 0x01
        rx[2], rx[3], rx[7] = 85, 62, 3
        self.assertEqual(hp.valkyrie_parse_status(bytes(rx)), [("kb", 85), ("mouse", 62)])
        rx[7] = 1
        self.assertEqual(hp.valkyrie_parse_status(bytes(rx)), [("kb", 85)])

    def test_compx83(self):
        tx = hp.compx83_build_request()
        self.assertEqual(len(tx), 65)
        self.assertEqual(tx[:7], bytes([0x00, 0x00, 0x00, 0x02, 0x02, 0x00, 0x83]))
        rx = bytes([0x00, 0xA1, 0x00, 0x02, 0x02, 0x00, 0x83, 0x01, 0x4B])
        self.assertEqual(hp.compx83_parse(rx), (75, True))
        self.assertIsNone(hp.compx83_parse(bytes([0x00, 0xA0, 0, 0, 0, 0, 0x83, 0, 0])))

    def test_vaxee(self):
        tx = hp.vaxee_build_page(0x0B)
        self.assertEqual(len(tx), 64)
        self.assertEqual(tx[:3], bytes([0x0E, 0xA5, 0x0B]))
        rx = bytes([0x0E, 0xA5, 0x0B, 1, 1, 16])
        self.assertEqual(hp.vaxee_parse_battery(rx), 80)
        chg = bytes([0x0E, 0xA5, 0x10, 0, 0, 1])
        self.assertTrue(hp.vaxee_parse_charging(chg))

    def test_angrymiao(self):
        tx = hp.angrymiao_build_battery_query(0x0703)
        self.assertEqual(len(tx), 62)
        self.assertEqual(tx[0], 0x14)
        self.assertEqual(tx[2], 0x80)
        self.assertEqual(tx[3:7], b"RACE")
        rx = bytearray(62)
        rx[0] = 0x14
        rx[3:7] = b"RACE"
        rx[7], rx[8] = 0x05, 0x5B
        rx[11], rx[12] = 0xCF, 0x30
        rx[13], rx[14] = 77, 1
        self.assertEqual(hp.angrymiao_parse(bytes(rx)), (77, True))

    def test_catalog(self):
        self.assertGreater(len(UNIVERSAL_CATALOG), 80)
        self.assertIn("093A:0001", UNIVERSAL_CATALOG)
        self.assertIn("3554:1010", UNIVERSAL_CATALOG)


class TestProbeWithFakeTransport(unittest.TestCase):
    """用假 HidDevice 走完整 probe 流程，防止探测函数里的引用错误。"""

    def test_probe_razer_flow(self):
        from unittest import mock
        from hidwin import HidDescriptor

        desc = HidDescriptor(
            path=r"\\?\hid#vid_1532&pid_00a5", vid=0x1532, pid=0x00A5,
            usage_page=0x0001, usage=0x0002, feature_len=90,
            product="Razer Viper V2 Pro",
        )

        class FakeRazer:
            def __init__(self, d):
                self.d = d
                self.last_req = None

            def open(self):
                return True

            def close(self):
                pass

            def set_feature(self, data):
                self.last_req = bytes(data)
                return True

            def get_feature(self, length=None, report_id=0):
                req = self.last_req
                resp = bytearray(90)
                resp[0] = 0x02
                resp[6] = req[6]
                resp[7] = req[7]
                if req[7] == 0x80:
                    resp[9] = 0x9E  # battery raw
                elif req[7] == 0x84:
                    resp[9] = 1
                return bytes(resp)

        with mock.patch.object(hp, "HidDevice", FakeRazer):
            readings = hp.probe_razer([desc], time.monotonic() + 3)
        self.assertEqual(len(readings), 1)
        self.assertEqual(readings[0].name, "Razer Viper V2 Pro")
        self.assertEqual(readings[0].percent, 62)
        self.assertTrue(readings[0].charging)

    def test_probe_logitech_flow(self):
        from unittest import mock
        from hidwin import HidDescriptor

        desc = HidDescriptor(
            path=r"\\?\hid#vid_046d&pid_c548", vid=0x046D, pid=0xC548,
            usage_page=0xFF00, usage=0x0002, input_len=20, output_len=20,
            feature_len=0, product="Logi Bolt Receiver",
        )
        name = b"MX1234"

        class FakeLogi:
            def __init__(self, d):
                self.d = d
                self.replies = []
                self.tx = None

            def open(self):
                return True

            def close(self):
                pass

            def drain(self, *a, **k):
                pass

            def write(self, data, timeout_ms=400):
                self.tx = bytes(data)
                self.replies = []
                if self.tx[0] == 0x11 and self.tx[3] == 0x18 and self.tx[6] == 0x5A:
                    # ping reply (dev 1 online; slot 2 silent)
                    if self.tx[1] == 1:
                        rx = bytearray(20)
                        rx[0], rx[1], rx[2], rx[3], rx[6] = 0x11, 1, 0x00, 0x18, 0x5A
                        self.replies.append(bytes(rx))
                elif self.tx[0] == 0x11 and self.tx[2] == 0x00 and self.tx[3] == 0x08:
                    fid = (self.tx[4] << 8) | self.tx[5]
                    rx = bytearray(20)
                    rx[0], rx[1], rx[2], rx[3] = 0x11, 1, 0x00, 0x08
                    rx[4] = {0x1004: 4, 0x0005: 5}.get(fid, 0)
                    self.replies.append(bytes(rx))
                elif self.tx[0] == 0x11 and self.tx[2] == 5 and self.tx[3] == 0x08:
                    rx = bytearray(20)
                    rx[0], rx[1], rx[2], rx[3], rx[4] = 0x11, 1, 5, 0x08, len(name)
                    self.replies.append(bytes(rx))
                elif self.tx[0] == 0x11 and self.tx[2] == 5 and self.tx[3] == 0x18:
                    off = self.tx[4]
                    chunk = name[off:off + 16]
                    rx = bytearray(20)
                    rx[0], rx[1], rx[2], rx[3] = 0x11, 1, 5, 0x18
                    rx[4:4 + len(chunk)] = chunk
                    self.replies.append(bytes(rx))
                elif self.tx[0] == 0x11 and self.tx[2] == 4 and self.tx[3] == 0x18:
                    rx = bytearray(20)
                    rx[0], rx[1], rx[2], rx[3] = 0x11, 1, 4, 0x18
                    rx[4], rx[5], rx[6] = 89, 4, 1
                    self.replies.append(bytes(rx))
                return True

            def read(self, timeout_ms=300, length=None):
                if self.replies:
                    return self.replies.pop(0)
                return None

        with mock.patch.object(hp, "HidDevice", FakeLogi):
            readings = hp.probe_logitech([desc], time.monotonic() + 3)
        self.assertEqual(len(readings), 1)
        self.assertEqual(readings[0].name, "MX1234")
        self.assertEqual(readings[0].percent, 89)
        self.assertTrue(readings[0].charging)


@unittest.skipUnless(os.name == "nt", "Windows only")
class TestWindowsHidSmoke(unittest.TestCase):
    def test_enumerate_hid(self):
        from hidwin import enumerate_hid

        descs = enumerate_hid(with_strings=True)
        self.assertIsInstance(descs, list)
        # 正常 Windows 机器至少有键盘/鼠标 HID 集合；虚拟机可能很少，但枚举本身不能抛异常。
        for desc in descs[:5]:
            self.assertTrue(desc.path)
            self.assertGreaterEqual(desc.vid, 0)
            self.assertGreaterEqual(desc.feature_len, 0)

    def test_scan_hid_bounded(self):
        started = time.monotonic()
        devices, warnings = hp.scan_hid(deadline_seconds=2.0)
        elapsed = time.monotonic() - started
        self.assertIsInstance(devices, list)
        self.assertIsInstance(warnings, list)
        self.assertLess(elapsed, 8.0, "scan_hid 不应长时间阻塞")


if __name__ == "__main__":
    unittest.main(verbosity=2)