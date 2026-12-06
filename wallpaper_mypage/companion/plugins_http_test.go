package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestPluginHTTPFlow(t *testing.T) {
	s := &Server{token: "test-token", plugins: newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))}

	syncBody := mustJSON(t, map[string]any{
		"authoritative": true,
		"plugins": []map[string]any{
			{"id": "alpha", "name": "Alpha", "version": "1.0.0"},
		},
	})
	rec := httptest.NewRecorder()
	s.handlePluginsSync(rec, httptest.NewRequest(http.MethodPost, "/plugins/sync?token=test-token", bytes.NewReader(syncBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("sync status %d: %s", rec.Code, rec.Body.String())
	}
	var state PluginState
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 1 || state.Plugins[0].ID != "alpha" || !state.Plugins[0].Enabled {
		t.Fatalf("unexpected sync state: %#v", state)
	}

	rec = httptest.NewRecorder()
	s.handlePluginToggle(rec, httptest.NewRequest(http.MethodPost, "/plugins/toggle?token=test-token", bytes.NewReader(mustJSON(t, map[string]any{"id": "alpha", "enabled": false}))))
	if rec.Code != http.StatusOK {
		t.Fatalf("toggle status %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if state.Plugins[0].Enabled {
		t.Fatalf("alpha should be disabled: %#v", state)
	}

	rec = httptest.NewRecorder()
	s.handlePlugins(rec, httptest.NewRequest(http.MethodGet, "/plugins?token=test-token", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	s.handlePluginDelete(rec, httptest.NewRequest(http.MethodPost, "/plugins/delete?token=test-token", bytes.NewReader(mustJSON(t, map[string]any{"id": "alpha"}))))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 0 || len(state.Deleted) != 1 || state.Deleted[0] != "alpha" {
		t.Fatalf("unexpected delete state: %#v", state)
	}

	rec = httptest.NewRecorder()
	s.handlePlugins(rec, httptest.NewRequest(http.MethodGet, "/plugins?token=bad", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status %d: %s", rec.Code, rec.Body.String())
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
