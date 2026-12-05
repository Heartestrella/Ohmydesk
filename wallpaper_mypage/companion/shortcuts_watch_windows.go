//go:build windows

package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	shortcutWatchBufferSize = 64 * 1024
	errorNotifyEnumDir      = syscall.Errno(122)
)

var (
	shortcutShell32              = syscall.NewLazyDLL("shell32.dll")
	procShortcutSHGetFolderPathW = shortcutShell32.NewProc("SHGetFolderPathW")
)

// shortcutWatchDirectories 返回当前用户桌面的真实目录。
// 用户桌面可能被组策略或 OneDrive 重定向，所以先问 Shell，再补充环境变量。
func shortcutWatchDirectories() []string {
	dirs := make([]string, 0, 4)
	seen := map[string]bool{}
	add := func(path string) {
		path = filepath.Clean(strings.TrimSpace(path))
		if path == "" || path == "." {
			return
		}
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			return
		}
		key := strings.ToLower(path)
		if seen[key] {
			return
		}
		seen[key] = true
		dirs = append(dirs, path)
	}

	// CSIDL_DESKTOP / CSIDL_COMMON_DESKTOP；比 %USERPROFILE%\Desktop 更可靠。
	add(shellFolderPath(0x0000))
	add(shellFolderPath(0x0019))
	if public := strings.TrimSpace(os.Getenv("PUBLIC")); public != "" {
		add(filepath.Join(public, "Desktop"))
	}
	for _, env := range []string{"OneDrive", "OneDriveCommercial", "OneDriveConsumer"} {
		if root := strings.TrimSpace(os.Getenv(env)); root != "" {
			add(filepath.Join(root, "Desktop"))
		}
	}
	return dirs
}

func shellFolderPath(csidl uint32) string {
	buf := make([]uint16, syscall.MAX_PATH)
	r, _, _ := procShortcutSHGetFolderPathW.Call(
		0,
		uintptr(csidl),
		0,
		0,
		uintptr(unsafe.Pointer(&buf[0])),
	)
	if r != 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

// watchShortcutDirectories 为每个桌面目录启动一个阻塞式
// ReadDirectoryChangesW；有变化时把变化路径交给 emit。
// 与 Explorer 一样，不轮询目录内容。
func watchShortcutDirectories(emit func(shortcutChange)) {
	dirs := shortcutWatchDirectories()
	if len(dirs) == 0 {
		log.Printf("桌面 watcher：没有找到可监听的桌面目录")
		return
	}
	for _, dir := range dirs {
		dir := dir
		log.Printf("桌面 watcher：监听 %s", dir)
		go watchShortcutDirectory(dir, emit)
	}
}

func watchShortcutDirectory(dir string, emit func(shortcutChange)) {
	const flags = syscall.FILE_NOTIFY_CHANGE_FILE_NAME |
		syscall.FILE_NOTIFY_CHANGE_DIR_NAME |
		syscall.FILE_NOTIFY_CHANGE_ATTRIBUTES |
		syscall.FILE_NOTIFY_CHANGE_SIZE |
		syscall.FILE_NOTIFY_CHANGE_LAST_WRITE

	for {
		handle, err := openShortcutWatchHandle(dir)
		if err != nil {
			log.Printf("桌面 watcher：打开 %s 失败：%v", dir, err)
			time.Sleep(10 * time.Second)
			continue
		}

		buf := make([]byte, shortcutWatchBufferSize)
		for {
			var returned uint32
			err = syscall.ReadDirectoryChanges(
				handle,
				&buf[0],
				uint32(len(buf)),
				false,
				flags,
				&returned,
				nil,
				0,
			)
			if err != nil {
				// ERROR_NOTIFY_ENUM_DIR 表示内核缓冲区溢出，已经丢失了
				// 部分事件；让上层做一次全量校正，不能只增量合并。
				if err == errorNotifyEnumDir {
					emit(shortcutChange{full: true})
				} else {
					log.Printf("桌面 watcher：读取 %s 失败：%v", dir, err)
				}
				break
			}
			parseShortcutNotifications(dir, buf[:returned], emit)
		}
		_ = syscall.CloseHandle(handle)
		time.Sleep(time.Second)
	}
}

func openShortcutWatchHandle(dir string) (syscall.Handle, error) {
	name, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return 0, err
	}
	return syscall.CreateFile(
		name,
		syscall.FILE_LIST_DIRECTORY,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil,
		syscall.OPEN_EXISTING,
		syscall.FILE_FLAG_BACKUP_SEMANTICS,
		0,
	)
}
