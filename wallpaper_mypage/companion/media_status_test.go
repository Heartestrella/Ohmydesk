package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestMediaStatusHandler(t *testing.T) {
	service := newMediaStatusService()
	service.publish(MediaStatus{
		OK:       true,
		Title:    "Test Song",
		Artist:   "Test Artist",
		Position: 42.5,
		Duration: 180,
		State:    "Playing",
		CanSeek:  true,
		Source:   "test.exe",
	})
	s := &Server{token: "test-token", mediaStatus: service}

	req := httptest.NewRequest(http.MethodGet, "/media/status?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleMediaStatus(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var got MediaStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.OK || got.Title != "Test Song" || got.Position != 42.5 || got.Duration != 180 || !got.CanSeek {
		t.Fatalf("unexpected status: %#v", got)
	}

	badReq := httptest.NewRequest(http.MethodGet, "/media/status?token=bad", nil)
	badRec := httptest.NewRecorder()
	s.handleMediaStatus(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token status %d", badRec.Code)
	}
}

func TestMediaStatusSnapshotMarksStale(t *testing.T) {
	service := newMediaStatusService()
	service.publish(MediaStatus{OK: true, Title: "Old"})
	service.mu.Lock()
	service.updated = time.Now().Add(-5 * time.Second)
	service.mu.Unlock()

	got := service.Snapshot()
	if got.OK {
		t.Fatalf("expected stale status, got %#v", got)
	}
	if got.Error != "SMTC snapshot stale" {
		t.Fatalf("unexpected stale error: %q", got.Error)
	}
}
