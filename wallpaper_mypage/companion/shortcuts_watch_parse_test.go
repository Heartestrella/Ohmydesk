package main

import (
	"encoding/binary"
	"path/filepath"
	"testing"
	"unicode/utf16"
)

func makeFileNotification(action uint32, name string, next int) []byte {
	units := utf16.Encode([]rune(name))
	buf := make([]byte, fileNotifyHeaderBytes+len(units)*2)
	binary.LittleEndian.PutUint32(buf[0:], uint32(next))
	binary.LittleEndian.PutUint32(buf[4:], action)
	binary.LittleEndian.PutUint32(buf[8:], uint32(len(units)*2))
	for i, unit := range units {
		binary.LittleEndian.PutUint16(buf[fileNotifyHeaderBytes+i*2:], unit)
	}
	return buf
}

func TestParseShortcutNotifications(t *testing.T) {
	first := makeFileNotification(fileActionAdded, "New App.lnk", 0)
	second := makeFileNotification(fileActionRemoved, "Old App.lnk", 0)
	// 第一条的 next 偏移指向第二条；重新写偏移，保持包体连续。
	binary.LittleEndian.PutUint32(first[0:], uint32(len(first)))
	buf := append(first, second...)

	var got []shortcutChange
	parseShortcutNotifications("/desktop", buf, func(change shortcutChange) {
		got = append(got, change)
	})
	if len(got) != 2 {
		t.Fatalf("got %d changes, want 2: %#v", len(got), got)
	}
	if got[0].path != filepath.Join("/desktop", "New App.lnk") || got[0].removed {
		t.Fatalf("unexpected add change: %#v", got[0])
	}
	if got[1].path != filepath.Join("/desktop", "Old App.lnk") || !got[1].removed {
		t.Fatalf("unexpected remove change: %#v", got[1])
	}
}

func TestParseShortcutNotificationsRename(t *testing.T) {
	old := makeFileNotification(fileActionRenamedOld, "old.lnk", 0)
	next := makeFileNotification(fileActionRenamedNew, "new.lnk", 0)
	binary.LittleEndian.PutUint32(old[0:], uint32(len(old)))
	buf := append(old, next...)

	var got []shortcutChange
	parseShortcutNotifications("/desktop", buf, func(change shortcutChange) {
		got = append(got, change)
	})
	if len(got) != 2 || !got[0].removed || got[1].removed {
		t.Fatalf("unexpected rename changes: %#v", got)
	}
}

func TestParseShortcutNotificationsRejectsTruncated(t *testing.T) {
	buf := makeFileNotification(fileActionAdded, "a.lnk", 0)
	buf = buf[:len(buf)-2]
	got := 0
	parseShortcutNotifications("/desktop", buf, func(shortcutChange) { got++ })
	if got != 0 {
		t.Fatalf("truncated buffer should be ignored, got %d changes", got)
	}
}
