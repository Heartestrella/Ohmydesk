//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

// 只写用户环境变量（HKCU\Environment），不碰系统 PATH，不需要管理员。
// 值类型保持原来的 REG_SZ / REG_EXPAND_SZ，避免把 %USERPROFILE% 这类
// 需要展开的条目写死。

const (
	keyQueryValue = 0x0001
	keySetValue   = 0x0002
	regSZ         = 1
	regExpandSZ   = 2
)

var (
	pSendMessageTimeoutW = syscall.NewLazyDLL("user32.dll").NewProc("SendMessageTimeoutW")
	// 标准库 syscall 只暴露了 RegQueryValueEx，写值要自己拿 advapi32。
	pRegSetValueExW = syscall.NewLazyDLL("advapi32.dll").NewProc("RegSetValueExW")
)

func openUserEnvKey(write bool) (syscall.Handle, error) {
	name, err := syscall.UTF16PtrFromString("Environment")
	if err != nil {
		return 0, err
	}
	access := uint32(keyQueryValue)
	if write {
		access |= keySetValue
	}
	var h syscall.Handle
	if err := syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, name, 0, access, &h); err != nil {
		return 0, err
	}
	return h, nil
}

func readUserPath() (string, uint32, bool, error) {
	h, err := openUserEnvKey(false)
	if err != nil {
		if err == syscall.ERROR_FILE_NOT_FOUND {
			return "", regExpandSZ, false, nil
		}
		return "", 0, false, err
	}
	defer syscall.RegCloseKey(h)
	name, _ := syscall.UTF16PtrFromString("Path")
	var typ uint32
	var size uint32
	if err := syscall.RegQueryValueEx(h, name, nil, &typ, nil, &size); err != nil {
		if err == syscall.ERROR_FILE_NOT_FOUND {
			return "", regExpandSZ, false, nil
		}
		return "", 0, false, err
	}
	if size <= 2 {
		return "", typ, true, nil
	}
	buf := make([]uint16, size/2+1)
	if err := syscall.RegQueryValueEx(h, name, nil, &typ, (*byte)(unsafe.Pointer(&buf[0])), &size); err != nil {
		return "", 0, false, err
	}
	return syscall.UTF16ToString(buf), typ, true, nil
}

func writeUserPath(value string, typ uint32) error {
	if typ != regSZ && typ != regExpandSZ {
		typ = regExpandSZ
	}
	h, err := openUserEnvKey(true)
	if err != nil {
		return err
	}
	defer syscall.RegCloseKey(h)
	encoded, err := syscall.UTF16FromString(value)
	if err != nil {
		return err
	}
	name, _ := syscall.UTF16PtrFromString("Path")
	r1, _, callErr := pRegSetValueExW.Call(
		uintptr(h),
		uintptr(unsafe.Pointer(name)),
		0,
		uintptr(typ),
		uintptr(unsafe.Pointer(&encoded[0])),
		uintptr(len(encoded)*2),
	)
	if r1 != 0 {
		return callErr
	}
	return nil
}

// backupUserPath 在第一次改写前存一份旧的 PATH，出问题能照着改回来。
func backupUserPath(value string, existed bool) {
	if !existed {
		return
	}
	path := filepath.Join(AppDataDir(), "path-backup.txt")
	if _, err := os.Stat(path); err == nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	_ = os.WriteFile(path, []byte(value), 0o644)
}

func broadcastEnvironmentChange() {
	name, err := syscall.UTF16PtrFromString("Environment")
	if err != nil {
		return
	}
	// HWND_BROADCAST = 0xffff, WM_SETTINGCHANGE = 0x1a, SMTO_ABORTIFHUNG = 0x2
	pSendMessageTimeoutW.Call(0xffff, 0x1a, 0, uintptr(unsafe.Pointer(name)), 0x2, 5000, 0)
}

// EnsureUserPathEntry 把 dir 追加进用户 PATH；已存在则什么都不做。
func EnsureUserPathEntry(dir string) (bool, error) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return false, nil
	}
	current, typ, existed, err := readUserPath()
	if err != nil {
		return false, err
	}
	next, changed := upsertPathEntry(current, dir)
	if !changed {
		return false, nil
	}
	if len(next) > 8000 {
		return false, fmt.Errorf("用户 PATH 已过长（%d 字符），跳过写入", len(next))
	}
	backupUserPath(current, existed)
	if err := writeUserPath(next, typ); err != nil {
		return false, err
	}
	broadcastEnvironmentChange()
	return true, nil
}

// RemoveUserPathEntry 移除我们加进去的那一条，其余条目不动。
func RemoveUserPathEntry(dir string) (bool, error) {
	current, typ, _, err := readUserPath()
	if err != nil {
		return false, err
	}
	next, changed := removePathEntry(current, dir)
	if !changed {
		return false, nil
	}
	if err := writeUserPath(next, typ); err != nil {
		return false, err
	}
	broadcastEnvironmentChange()
	return true, nil
}

// UserPathHas 判断用户 PATH 里是否已经有这个目录。
func UserPathHas(dir string) bool {
	current, _, _, err := readUserPath()
	if err != nil {
		return false
	}
	return pathListHas(current, dir) || pathListHas(os.ExpandEnv(current), dir)
}
