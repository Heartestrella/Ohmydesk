"""Windows HID 枚举与 I/O（纯 ctypes，无第三方依赖）。

供 peripheral-battery sidecar 读取 2.4G 接收器 / 有线 HID 外设的厂商协议电量。
所有路径都用 FILE_FLAG_OVERLAPPED 打开，读操作不会卡死 sidecar；任何失败都返回
None / False，由上层决定是否展示「未知」，不影响 BLE 和本机电池扫描。
"""

from __future__ import annotations

import ctypes
import os
import time
import uuid
from ctypes import wintypes
from dataclasses import dataclass

GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
FILE_SHARE_READ = 0x00000001
FILE_SHARE_WRITE = 0x00000002
OPEN_EXISTING = 3
FILE_FLAG_OVERLAPPED = 0x40000000
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

ERROR_IO_PENDING = 997
WAIT_OBJECT_0 = 0x00000000

DIGCF_PRESENT = 0x00000002
DIGCF_DEVICEINTERFACE = 0x00000010


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _make_guid(text: str) -> GUID:
    raw = uuid.UUID(text).bytes_le
    value = GUID()
    ctypes.memmove(ctypes.addressof(value), raw, 16)
    return value


# GUID_DEVINTERFACE_HID {4d1e55b2-f16f-11cf-88cb-001111000030}
HID_GUID = _make_guid("4d1e55b2-f16f-11cf-88cb-001111000030")


class SP_DEVICE_INTERFACE_DATA(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("InterfaceClassGuid", GUID),
        ("Flags", wintypes.DWORD),
        ("Reserved", ctypes.c_void_p),
    ]


class HIDD_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ("Size", wintypes.ULONG),
        ("VendorID", wintypes.USHORT),
        ("ProductID", wintypes.USHORT),
        ("VersionNumber", wintypes.USHORT),
    ]


class HIDP_CAPS(ctypes.Structure):
    _fields_ = [
        ("Usage", wintypes.USHORT),
        ("UsagePage", wintypes.USHORT),
        ("InputReportByteLength", wintypes.USHORT),
        ("OutputReportByteLength", wintypes.USHORT),
        ("FeatureReportByteLength", wintypes.USHORT),
        ("Reserved", wintypes.USHORT * 17),
        ("NumberLinkCollectionNodes", wintypes.USHORT),
        ("NumberInputButtonCaps", wintypes.USHORT),
        ("NumberInputValueCaps", wintypes.USHORT),
        ("NumberInputDataIndices", wintypes.USHORT),
        ("NumberOutputButtonCaps", wintypes.USHORT),
        ("NumberOutputValueCaps", wintypes.USHORT),
        ("NumberOutputDataIndices", wintypes.USHORT),
        ("NumberFeatureButtonCaps", wintypes.USHORT),
        ("NumberFeatureValueCaps", wintypes.USHORT),
        ("NumberFeatureDataIndices", wintypes.USHORT),
    ]


class OVERLAPPED(ctypes.Structure):
    _fields_ = [
        ("Internal", ctypes.c_size_t),
        ("InternalHigh", ctypes.c_size_t),
        ("Offset", wintypes.DWORD),
        ("OffsetHigh", wintypes.DWORD),
        ("Pointer", ctypes.c_void_p),
        ("hEvent", wintypes.HANDLE),
    ]


@dataclass
class HidDescriptor:
    path: str
    vid: int
    pid: int
    version: int = 0
    usage_page: int = 0
    usage: int = 0
    input_len: int = 0
    output_len: int = 0
    feature_len: int = 0
    product: str = ""

    @property
    def key(self) -> str:
        return "%04X:%04X" % (self.vid, self.pid)


_API_READY = False
_setupapi = None
_hid = None
_kernel32 = None


def _load_api():
    global _API_READY, _setupapi, _hid, _kernel32
    if _API_READY or os.name != "nt":
        return
    _setupapi = ctypes.WinDLL("setupapi", use_last_error=True)
    _hid = ctypes.WinDLL("hid", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    _setupapi.SetupDiGetClassDevsW.argtypes = [
        ctypes.POINTER(GUID), wintypes.LPCWSTR, wintypes.HWND, wintypes.DWORD,
    ]
    _setupapi.SetupDiGetClassDevsW.restype = wintypes.HANDLE
    _setupapi.SetupDiEnumDeviceInterfaces.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, ctypes.POINTER(GUID),
        wintypes.DWORD, ctypes.POINTER(SP_DEVICE_INTERFACE_DATA),
    ]
    _setupapi.SetupDiEnumDeviceInterfaces.restype = wintypes.BOOL
    _setupapi.SetupDiGetDeviceInterfaceDetailW.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(SP_DEVICE_INTERFACE_DATA),
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    _setupapi.SetupDiGetDeviceInterfaceDetailW.restype = wintypes.BOOL
    _setupapi.SetupDiDestroyDeviceInfoList.argtypes = [wintypes.HANDLE]
    _setupapi.SetupDiDestroyDeviceInfoList.restype = wintypes.BOOL

    _hid.HidD_GetAttributes.argtypes = [wintypes.HANDLE, ctypes.POINTER(HIDD_ATTRIBUTES)]
    _hid.HidD_GetAttributes.restype = wintypes.BOOLEAN
    _hid.HidD_GetPreparsedData.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(ctypes.c_void_p),
    ]
    _hid.HidD_GetPreparsedData.restype = wintypes.BOOLEAN
    _hid.HidD_FreePreparsedData.argtypes = [ctypes.c_void_p]
    _hid.HidD_FreePreparsedData.restype = wintypes.BOOLEAN
    _hid.HidP_GetCaps.argtypes = [ctypes.c_void_p, ctypes.POINTER(HIDP_CAPS)]
    _hid.HidP_GetCaps.restype = ctypes.c_long
    _hid.HidD_GetProductString.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_GetProductString.restype = wintypes.BOOLEAN
    _hid.HidD_GetManufacturerString.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_GetManufacturerString.restype = wintypes.BOOLEAN
    _hid.HidD_GetFeature.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_GetFeature.restype = wintypes.BOOLEAN
    _hid.HidD_SetFeature.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_SetFeature.restype = wintypes.BOOLEAN
    _hid.HidD_GetInputReport.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_GetInputReport.restype = wintypes.BOOLEAN
    _hid.HidD_SetOutputReport.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.ULONG,
    ]
    _hid.HidD_SetOutputReport.restype = wintypes.BOOLEAN

    _kernel32.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    _kernel32.CreateFileW.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.CloseHandle.restype = wintypes.BOOL
    _kernel32.CreateEventW.argtypes = [
        ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR,
    ]
    _kernel32.CreateEventW.restype = wintypes.HANDLE
    _kernel32.ResetEvent.argtypes = [wintypes.HANDLE]
    _kernel32.ResetEvent.restype = wintypes.BOOL
    _kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    _kernel32.WaitForSingleObject.restype = wintypes.DWORD
    _kernel32.ReadFile.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(OVERLAPPED),
    ]
    _kernel32.ReadFile.restype = wintypes.BOOL
    _kernel32.WriteFile.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(OVERLAPPED),
    ]
    _kernel32.WriteFile.restype = wintypes.BOOL
    _kernel32.GetOverlappedResult.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(OVERLAPPED),
        ctypes.POINTER(wintypes.DWORD), wintypes.BOOL,
    ]
    _kernel32.GetOverlappedResult.restype = wintypes.BOOL
    _kernel32.CancelIoEx.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(OVERLAPPED),
    ]
    _kernel32.CancelIoEx.restype = wintypes.BOOL
    _API_READY = True


def _is_valid_handle(handle) -> bool:
    return bool(handle) and handle != INVALID_HANDLE_VALUE


def _open_path(path: str, access: int, flags: int = 0):
    if os.name != "nt":
        return None
    handle = _kernel32.CreateFileW(
        path,
        access,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        None,
        OPEN_EXISTING,
        flags,
        None,
    )
    return handle if _is_valid_handle(handle) else None


def _close_handle(handle):
    if _is_valid_handle(handle):
        try:
            _kernel32.CloseHandle(handle)
        except Exception:
            pass


def _read_utf16_string(func, handle, byte_length=512) -> str:
    buf = ctypes.create_string_buffer(byte_length)
    try:
        if not func(handle, buf, byte_length):
            return ""
    except Exception:
        return ""
    raw = buf.raw
    # 截断到第一个 UTF-16 NUL
    for i in range(0, len(raw) - 1, 2):
        if raw[i] == 0 and raw[i + 1] == 0:
            raw = raw[:i]
            break
    try:
        return raw.decode("utf-16-le", "ignore").strip("\x00 ").strip()
    except Exception:
        return ""


def _query_descriptor(path: str, with_strings: bool) -> HidDescriptor | None:
    handle = _open_path(path, 0, 0)
    if not handle:
        return None
    try:
        attr = HIDD_ATTRIBUTES()
        attr.Size = ctypes.sizeof(HIDD_ATTRIBUTES)
        if not _hid.HidD_GetAttributes(handle, ctypes.byref(attr)):
            return None
        desc = HidDescriptor(
            path=path,
            vid=int(attr.VendorID),
            pid=int(attr.ProductID),
            version=int(attr.VersionNumber),
        )
        preparsed = ctypes.c_void_p()
        if _hid.HidD_GetPreparsedData(handle, ctypes.byref(preparsed)) and preparsed.value:
            try:
                caps = HIDP_CAPS()
                if _hid.HidP_GetCaps(preparsed, ctypes.byref(caps)) >= 0:
                    desc.usage_page = int(caps.UsagePage)
                    desc.usage = int(caps.Usage)
                    desc.input_len = int(caps.InputReportByteLength)
                    desc.output_len = int(caps.OutputReportByteLength)
                    desc.feature_len = int(caps.FeatureReportByteLength)
            finally:
                _hid.HidD_FreePreparsedData(preparsed)

        # 对标准鼠标/键盘纯输入集合不额外发控制传输，避免干扰高速轮询。
        plain_input = (
            desc.usage_page == 0x0001
            and desc.usage in (0x0002, 0x0006)
            and desc.feature_len == 0
        )
        if with_strings and not plain_input:
            desc.product = _read_utf16_string(_hid.HidD_GetProductString, handle)
        return desc
    except Exception:
        return None
    finally:
        _close_handle(handle)


def enumerate_hid(with_strings: bool = True) -> list[HidDescriptor]:
    """枚举当前在线的全部 HID 顶层集合。"""
    if os.name != "nt":
        return []
    _load_api()
    result: list[HidDescriptor] = []
    dev_info = _setupapi.SetupDiGetClassDevsW(
        ctypes.byref(HID_GUID), None, None,
        DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
    )
    if not _is_valid_handle(dev_info):
        return result
    try:
        ifd = SP_DEVICE_INTERFACE_DATA()
        ifd.cbSize = ctypes.sizeof(SP_DEVICE_INTERFACE_DATA)
        index = 0
        while _setupapi.SetupDiEnumDeviceInterfaces(
            dev_info, None, ctypes.byref(HID_GUID), index, ctypes.byref(ifd)
        ):
            index += 1
            required = wintypes.DWORD(0)
            _setupapi.SetupDiGetDeviceInterfaceDetailW(
                dev_info, ctypes.byref(ifd), None, 0,
                ctypes.byref(required), None,
            )
            if required.value == 0:
                ifd.cbSize = ctypes.sizeof(SP_DEVICE_INTERFACE_DATA)
                continue
            detail = ctypes.create_string_buffer(required.value)
            # cbSize：x64 为 8，x86 为 6；DevicePath 从偏移 4 开始（WCHAR[]）。
            cb_size = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 6
            ctypes.c_uint32.from_buffer(detail).value = cb_size
            ok = _setupapi.SetupDiGetDeviceInterfaceDetailW(
                dev_info, ctypes.byref(ifd), detail, required.value,
                ctypes.byref(required), None,
            )
            if ok:
                path = ctypes.wstring_at(ctypes.addressof(detail) + 4)
                if path:
                    desc = _query_descriptor(path, with_strings)
                    if desc is not None:
                        result.append(desc)
            ifd.cbSize = ctypes.sizeof(SP_DEVICE_INTERFACE_DATA)
    finally:
        _setupapi.SetupDiDestroyDeviceInfoList(dev_info)
    return result


class HidDevice:
    """单个 HID 集合的句柄包装。

    - Feature / Output / InputReport（HidD_*）走控制传输；
    - Interrupt Read / Write 走 overlapped I/O，带超时取消。
    """

    def __init__(self, descriptor: HidDescriptor):
        self.d = descriptor
        self.handle = None
        self.overlapped = False
        self.access = 0
        self._load_failed = False

    def open(self, require_io: bool = False) -> bool:
        if self.handle:
            return True
        if os.name != "nt":
            return False
        if not _API_READY:
            _load_api()
        attempts = [
            (GENERIC_READ | GENERIC_WRITE, FILE_FLAG_OVERLAPPED, True),
            # 部分外设被系统独占读/写时，0 权限仍允许 HidD_*Feature 控制请求。
            (0, 0, False),
        ]
        for access, flags, overlapped in attempts:
            if require_io and not overlapped:
                continue
            handle = _open_path(self.d.path, access, flags)
            if handle:
                self.handle = handle
                self.overlapped = overlapped
                self.access = access
                return True
        self._load_failed = True
        return False

    def close(self):
        if self.handle:
            _close_handle(self.handle)
        self.handle = None

    def __enter__(self):
        self.open()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()

    # ---------- 控制传输（Feature / OutputReport / InputReport） ----------

    def _buf(self, data: bytes, length: int | None = None):
        size = len(data) if length is None else max(length, len(data))
        raw = bytes(data) + b"\x00" * max(0, size - len(data))
        return ctypes.create_string_buffer(raw, len(raw))

    def get_feature(self, length: int | None = None, report_id: int = 0) -> bytes | None:
        if not self.handle and not self.open():
            return None
        n = int(length if length is not None else self.d.feature_len)
        if n <= 0:
            return None
        buf = ctypes.create_string_buffer(n)
        if report_id:
            buf[0] = bytes([report_id & 0xFF])
        try:
            ok = _hid.HidD_GetFeature(self.handle, buf, n)
        except Exception:
            return None
        return buf.raw if ok else None

    def set_feature(self, data: bytes) -> bool:
        if not self.handle and not self.open():
            return False
        buf = self._buf(bytes(data))
        try:
            return bool(_hid.HidD_SetFeature(self.handle, buf, len(buf.raw)))
        except Exception:
            return False

    def get_input_report(self, data: bytes | None = None, length: int | None = None) -> bytes | None:
        if not self.handle and not self.open():
            return None
        n = int(length if length is not None else (len(data) if data else self.d.input_len))
        if n <= 0:
            return None
        buf = self._buf(bytes(data or b""), n)
        try:
            ok = _hid.HidD_GetInputReport(self.handle, buf, n)
        except Exception:
            return None
        return buf.raw if ok else None

    def set_output_report(self, data: bytes) -> bool:
        if not self.handle and not self.open():
            return False
        buf = self._buf(bytes(data))
        try:
            return bool(_hid.HidD_SetOutputReport(self.handle, buf, len(buf.raw)))
        except Exception:
            return False

    # ---------- Interrupt 读写（overlapped） ----------

    def _overlapped_io(self, is_write: bool, payload: bytes, read_len: int, timeout_ms: int) -> bytes | None:
        if not self.handle and not self.open():
            return None
        if not self.overlapped:
            return None
        event = _kernel32.CreateEventW(None, True, False, None)
        if not _is_valid_handle(event):
            return None
        ov = OVERLAPPED()
        ov.hEvent = event
        done = wintypes.DWORD(0)
        if is_write:
            buf = self._buf(payload)
            size = len(buf.raw)
        else:
            buf = ctypes.create_string_buffer(max(1, read_len))
            size = max(1, read_len)
        try:
            _kernel32.ResetEvent(event)
            if is_write:
                ok = _kernel32.WriteFile(self.handle, buf, size, ctypes.byref(done), ctypes.byref(ov))
            else:
                ok = _kernel32.ReadFile(self.handle, buf, size, ctypes.byref(done), ctypes.byref(ov))
            if not ok:
                err = ctypes.get_last_error()
                if err != ERROR_IO_PENDING:
                    return None
                wait = _kernel32.WaitForSingleObject(event, max(0, int(timeout_ms)))
                if wait != WAIT_OBJECT_0:
                    _kernel32.CancelIoEx(self.handle, ctypes.byref(ov))
                    _kernel32.GetOverlappedResult(self.handle, ctypes.byref(ov), ctypes.byref(done), True)
                    return None
                if not _kernel32.GetOverlappedResult(self.handle, ctypes.byref(ov), ctypes.byref(done), False):
                    return None
            if is_write:
                return b"" if done.value >= 0 else None
            return buf.raw[:done.value]
        except Exception:
            return None
        finally:
            _close_handle(event)

    def write(self, data: bytes, timeout_ms: int = 400) -> bool:
        """向中断 OUT 端点写入一条完整报告（含 Report ID 字节）。"""
        d = self.d
        target = d.output_len if d.output_len > 0 else len(data)
        if len(data) < target:
            data = bytes(data) + b"\x00" * (target - len(data))
        result = self._overlapped_io(True, bytes(data), 0, timeout_ms)
        return result is not None

    def read(self, timeout_ms: int = 300, length: int | None = None) -> bytes | None:
        """从中断 IN 端点读一条报告；超时返回 None。"""
        target = length if length is not None else (self.d.input_len or 64)
        data = self._overlapped_io(False, b"", target, timeout_ms)
        if data is None:
            return None
        # Windows 可能返回不足完整长度的数据，按实际长度返回，解析端自己检查长度。
        return data

    def drain(self, count: int = 4, timeout_ms: int = 15) -> None:
        """读掉残留的输入报告，最多 count 次。"""
        for _ in range(max(0, count)):
            if self.read(timeout_ms=timeout_ms) is None:
                break


def sleep_ms(ms: int) -> None:
    if ms > 0:
        time.sleep(ms / 1000.0)