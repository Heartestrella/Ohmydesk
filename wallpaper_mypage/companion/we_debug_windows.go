//go:build windows

package main

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	weDebugUser32        = syscall.NewLazyDLL("user32.dll")
	weDebugFindWindowW   = weDebugUser32.NewProc("FindWindowW")
	weDebugPostMessageW  = weDebugUser32.NewProc("PostMessageW")
	weDebugShell32       = syscall.NewLazyDLL("shell32.dll")
	weDebugShellExecuteW = weDebugShell32.NewProc("ShellExecuteW")
)

const (
	wmQuit                 = 0x0012
	createBreakawayFromJob = 0x01000000
	createNewProcessGroup  = 0x00000200
	detachedProcess        = 0x00000008
)

// wallpaperEngineRunning uses tasklist rather than a process handle so the
// companion never owns or waits on Wallpaper Engine.
func wallpaperEngineRunning() bool {
	for _, name := range []string{"wallpaper64.exe", "wallpaper32.exe"} {
		cmd := hideCommand(exec.Command("tasklist", "/FI", "IMAGENAME eq "+name, "/NH"))
		out, err := cmd.CombinedOutput()
		if err == nil && strings.Contains(strings.ToLower(string(out)), strings.ToLower(name)) {
			return true
		}
	}
	return false
}

// stopWallpaperEngineForDebug asks WE to quit through its hidden event window.
// If that does not exit within the timeout, it falls back to taskkill /T /F so
// the config.json can be rewritten before relaunch. The force-kill is limited
// to WE executables; companion/Steam are never touched.
func stopWallpaperEngineForDebug() error {
	if !wallpaperEngineRunning() {
		return nil
	}
	class, err := syscall.UTF16PtrFromString("WPEEventWindow")
	if err == nil {
		hwnd, _, _ := weDebugFindWindowW.Call(0, uintptr(unsafe.Pointer(class)))
		if hwnd != 0 {
			weDebugPostMessageW.Call(hwnd, wmQuit, 0, 0)
		}
	}
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) {
		if !wallpaperEngineRunning() {
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	for _, name := range []string{"wallpaper64.exe", "wallpaper32.exe"} {
		cmd := hideCommand(exec.Command("taskkill", "/IM", name, "/T", "/F"))
		_ = cmd.Run()
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !wallpaperEngineRunning() {
			return nil
		}
		time.Sleep(200 * time.Millisecond)
	}
	return fmt.Errorf("Wallpaper Engine 仍在运行，请手动退出后重试")
}

// launchWallpaperEngineDetached uses ShellExecuteW as the primary path. It
// hands the process to the Windows shell, so companion has neither a child
// handle nor a job relationship to WE. If ShellExecute fails (for example on
// a minimal desktop shell), it falls back to CreateProcess with
// DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP and releases the handle at once.
func launchWallpaperEngineDetached(exe string) error {
	if err := shellExecuteWallpaperEngine(exe); err == nil {
		return nil
	}
	cmd := exec.Command(exe)
	cmd.Dir = filepath.Dir(exe)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: detachedProcess | createNewProcessGroup | createBreakawayFromJob,
	}
	if err := cmd.Start(); err != nil {
		// CREATE_BREAKAWAY_FROM_JOB fails when the companion process belongs to
		// a job that does not allow breakaway. Retrying without that flag still
		// gives WE its own process group, and Windows does not kill a process
		// merely because its parent exits.
		cmd = exec.Command(exe)
		cmd.Dir = filepath.Dir(exe)
		cmd.SysProcAttr = &syscall.SysProcAttr{
			CreationFlags: detachedProcess | createNewProcessGroup,
		}
		if retryErr := cmd.Start(); retryErr != nil {
			return retryErr
		}
	}
	return cmd.Process.Release()
}

func shellExecuteWallpaperEngine(exe string) error {
	verb, err := syscall.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := syscall.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	params, _ := syscall.UTF16PtrFromString("")
	dir, _ := syscall.UTF16PtrFromString(filepath.Dir(exe))
	ret, _, callErr := weDebugShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		uintptr(unsafe.Pointer(params)),
		uintptr(unsafe.Pointer(dir)),
		1, // SW_SHOWNORMAL
	)
	if ret <= 32 {
		if callErr != nil && callErr != syscall.Errno(0) {
			return fmt.Errorf("ShellExecuteW 返回 %d：%v", ret, callErr)
		}
		return fmt.Errorf("ShellExecuteW 返回 %d", ret)
	}
	return nil
}
