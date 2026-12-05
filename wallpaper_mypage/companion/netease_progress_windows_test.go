//go:build windows

package main

import (
	"testing"
	"time"
)

func TestNeteaseProgressApplySessions(t *testing.T) {
	n := &neteaseProgress{position: 129.32, duration: 188.944, updated: time.Now()}
	status := &MediaStatus{
		Source: "Games.exe",
		Sessions: []MediaSession{
			{App: "cloudmusic.exe", Title: "夜、萤火虫和你"},
			{App: "Games.exe", Title: "index.html", IsCurrent: true},
		},
	}
	n.apply(status)
	if status.Position != 0 || status.Duration != 0 {
		t.Fatalf("non-NetEase top-level timeline changed: %#v", status)
	}
	if got := status.Sessions[0].Position; got != 129.32 {
		t.Fatalf("session position = %v", got)
	}
	if got := status.Sessions[0].Duration; got != 188.944 {
		t.Fatalf("session duration = %v", got)
	}
	if got := status.Sessions[1].Position; got != 0 {
		t.Fatalf("non-NetEase session position = %v", got)
	}
}

func TestNeteaseProgressApplyTopLevel(t *testing.T) {
	n := &neteaseProgress{position: 42, duration: 180, updated: time.Now()}
	status := &MediaStatus{
		Source:   "cloudmusic.exe",
		Sessions: []MediaSession{{App: "cloudmusic.exe"}},
	}
	n.apply(status)
	if status.Position != 42 || status.Duration != 180 {
		t.Fatalf("top-level timeline = %#v", status)
	}
	if status.Sessions[0].Position != 42 || status.Sessions[0].Duration != 180 {
		t.Fatalf("session timeline = %#v", status.Sessions[0])
	}
}

func TestNeteaseProgressReader(t *testing.T) {
	if findNeteaseProcessID() == 0 {
		t.Skip("cloudmusic.exe is not running")
	}
	reader, err := attachNeteaseProgress()
	if err != nil {
		t.Skipf("NetEase memory reader unavailable: %v", err)
	}
	defer reader.Close()
	position, duration, state, err := reader.read()
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	t.Logf("position=%.3f duration=%.3f state=%d", position, duration, state)
	if duration <= 0 {
		t.Fatalf("duration = %.3f", duration)
	}
	if position < 0 || position > duration+2 {
		t.Fatalf("position %.3f outside duration %.3f", position, duration)
	}
}
