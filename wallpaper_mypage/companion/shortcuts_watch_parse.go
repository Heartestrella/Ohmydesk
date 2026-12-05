package main

import (
	"encoding/binary"
	"path/filepath"
	"unicode/utf16"
)

// FILE_NOTIFY_INFORMATION.Action 的值（Win32）。
const (
	fileActionAdded       = 1
	fileActionRemoved     = 2
	fileActionModified    = 3
	fileActionRenamedOld  = 4
	fileActionRenamedNew  = 5
	fileNotifyHeaderBytes = 12
)

// parseShortcutNotifications 解析 ReadDirectoryChangesW 返回的
// FILE_NOTIFY_INFORMATION 链。保留成平台无关函数，方便在 Linux 上做单测。
func parseShortcutNotifications(dir string, buf []byte, emit func(shortcutChange)) {
	for offset := 0; offset+fileNotifyHeaderBytes <= len(buf); {
		next := int(binary.LittleEndian.Uint32(buf[offset:]))
		action := binary.LittleEndian.Uint32(buf[offset+4:])
		nameBytes := int(binary.LittleEndian.Uint32(buf[offset+8:]))
		if nameBytes < 0 || offset+fileNotifyHeaderBytes+nameBytes > len(buf) {
			return
		}

		name := ""
		if nameBytes >= 2 {
			units := make([]uint16, nameBytes/2)
			for i := range units {
				units[i] = binary.LittleEndian.Uint16(buf[offset+fileNotifyHeaderBytes+i*2:])
			}
			name = string(utf16.Decode(units))
		}
		if name != "" {
			path := filepath.Join(dir, name)
			switch action {
			case fileActionRemoved, fileActionRenamedOld:
				emit(shortcutChange{path: path, removed: true})
			case fileActionAdded, fileActionModified, fileActionRenamedNew:
				emit(shortcutChange{path: path})
			}
		}

		if next == 0 {
			return
		}
		if next < fileNotifyHeaderBytes || offset+next+fileNotifyHeaderBytes > len(buf) {
			return
		}
		offset += next
	}
}
