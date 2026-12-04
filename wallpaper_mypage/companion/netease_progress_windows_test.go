//go:build windows

package main

import "testing"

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
