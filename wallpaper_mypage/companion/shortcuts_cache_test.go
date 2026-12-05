package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestShortcutCacheRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "shortcuts.json")
	want := Snapshot{
		UpdatedAt: time.Now().Format(time.RFC3339),
		Items: []Shortcut{{
			ID:   "abc123",
			Name: "Test App",
			Path: `C:\Users\Test\Desktop\Test App.lnk`,
			Icon: "data:image/png;base64,AA==",
		}},
	}
	if err := saveShortcutCache(path, want); err != nil {
		t.Fatalf("saveShortcutCache: %v", err)
	}
	got, loaded, ok := loadShortcutCache(path)
	if !ok {
		t.Fatal("cache was not loaded")
	}
	if loaded.IsZero() {
		t.Fatal("cache timestamp was not parsed")
	}
	if len(got.Items) != 1 || got.Items[0].Name != "Test App" {
		t.Fatalf("unexpected cache items: %#v", got.Items)
	}
	if got.Items[0].Path == "" {
		t.Fatal("cache must keep the private launch path")
	}
	if got.Refreshing {
		t.Fatal("cache must not persist refreshing state")
	}
}

func TestShortcutCacheRejectsCorruptFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "shortcuts.json")
	if err := os.WriteFile(path, []byte("not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := loadShortcutCache(path); ok {
		t.Fatal("corrupt cache should be ignored")
	}
}

func TestHandleShortcutsServesSnapshotWithoutPrivatePath(t *testing.T) {
	s := &Server{
		token: "test-token",
		snapshot: Snapshot{
			UpdatedAt: time.Now().Format(time.RFC3339),
			Items: []Shortcut{{
				ID:   "abc123",
				Name: "Test App",
				Path: `C:\Users\Test\Desktop\Test App.lnk`,
			}},
		},
		lastLoad: time.Now(),
	}
	req := httptest.NewRequest(http.MethodGet, "/shortcuts?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleShortcuts(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var got Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Items) != 1 || got.Items[0].Name != "Test App" {
		t.Fatalf("unexpected items: %#v", got.Items)
	}
	if got.Items[0].Path != "" {
		t.Fatal("private launch path leaked in /shortcuts")
	}
	if got.Refreshing {
		t.Fatal("fresh snapshot should not be marked refreshing")
	}
}

func TestHandleShortcutsStaleServesCacheWithoutTriggeringScan(t *testing.T) {
	s := &Server{
		token: "test-token",
		snapshot: Snapshot{
			UpdatedAt: time.Now().Add(-10 * time.Minute).Format(time.RFC3339),
			Items: []Shortcut{{
				ID:   "abc123",
				Name: "Cached App",
			}},
		},
		lastLoad: time.Now().Add(-10 * time.Minute),
	}
	req := httptest.NewRequest(http.MethodGet, "/shortcuts?token=test-token", nil)
	rec := httptest.NewRecorder()
	started := time.Now()
	s.handleShortcuts(rec, req)
	if elapsed := time.Since(started); elapsed > 500*time.Millisecond {
		t.Fatalf("stale shortcut request blocked for %v", elapsed)
	}

	var got Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Items) != 1 || got.Items[0].Name != "Cached App" {
		t.Fatalf("cached items = %#v", got.Items)
	}
	if got.Refreshing {
		t.Fatal("stale snapshot must not trigger a scan just because the page asked")
	}
}

func TestHandleShortcutsExplicitRefreshRequestsBackgroundScan(t *testing.T) {
	s := &Server{
		token: "test-token",
		snapshot: Snapshot{
			Items: []Shortcut{{ID: "abc123", Name: "Cached App"}},
		},
	}
	req := httptest.NewRequest(http.MethodGet, "/shortcuts?token=test-token&refresh=1", nil)
	rec := httptest.NewRecorder()
	s.handleShortcuts(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var got Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !got.Refreshing {
		t.Fatal("explicit refresh should report refreshing=true")
	}
}
