package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadPluginCatalogFromRegistry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	raw := map[string]any{
		"schema":  2,
		"updated": "2026-12-06",
		"plugins": []any{
			map[string]any{
				"id": "rss", "source": "bundled", "entry": "./plugins/rss.js",
				"manifest": "./plugins/rss.manifest.json", "name": "RSS 订阅",
				"version": "0.7.1", "description": "订阅", "tags": []string{"工具"},
				"official": true,
			},
			map[string]any{
				"id": "external", "source": "repo", "repo": "owner/repo",
				"entry": "plugin.js", "manifest": "plugin.manifest.json",
				"name": "外部插件", "version": "1.0.0",
			},
			map[string]any{
				"id": "dev", "source": "bundled", "entry": "plugins/dev.js",
				"name": "开发插件",
			},
		},
	}
	data, _ := json.Marshal(raw)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	catalog := loadPluginCatalogFrom(path)
	if !catalog.OK {
		t.Fatalf("catalog error: %s", catalog.Error)
	}
	if len(catalog.Plugins) != 3 {
		t.Fatalf("plugins = %#v", catalog.Plugins)
	}
	byID := map[string]PluginCatalogEntry{}
	for _, entry := range catalog.Plugins {
		byID[entry.ID] = entry
	}
	if !byID["rss"].Installable {
		t.Fatalf("bundled plugin should be installable: %#v", byID["rss"])
	}
	if byID["rss"].Entry != "./plugins/rss.js" || byID["rss"].ManifestURL != "./plugins/rss.manifest.json" {
		t.Fatalf("bad URLs: %#v", byID["rss"])
	}
	if byID["external"].Installable || byID["external"].Note == "" {
		t.Fatalf("repo plugin must be marked non-installable: %#v", byID["external"])
	}
	if byID["dev"].ManifestURL != "./plugins/dev.manifest.json" {
		t.Fatalf("manifest should be derived: %#v", byID["dev"])
	}
}

func TestPluginCatalogEnvironmentOverride(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	if err := os.WriteFile(path, []byte(`{"plugins":[{"id":"x","name":"X"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MYPAGE_PLUGIN_CATALOG", path)
	if got := pluginCatalogPath(); got != path {
		t.Fatalf("pluginCatalogPath = %q, want %q", got, path)
	}
	catalog := loadPluginCatalogFrom(path)
	if len(catalog.Plugins) != 1 || catalog.Plugins[0].ID != "x" {
		t.Fatalf("catalog = %#v", catalog)
	}
}

func TestPluginInstallAndCancelHandlers(t *testing.T) {
	dir := t.TempDir()
	catalogPath := filepath.Join(dir, "plugins.json")
	raw := `{"plugins":[{"id":"rss","name":"RSS","version":"1.0.0","source":"bundled","entry":"./plugins/rss.js","manifest":"./plugins/rss.manifest.json"}]}`
	if err := os.WriteFile(catalogPath, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MYPAGE_PLUGIN_CATALOG", catalogPath)
	s := &Server{token: "test-token", plugins: newPluginRegistry(filepath.Join(dir, "installed.json"))}

	req := httptest.NewRequest(http.MethodPost, "/plugins/install?token=test-token", strings.NewReader(`{"id":"rss"}`))
	rr := httptest.NewRecorder()
	s.handlePluginInstall(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("install status = %d, body = %s", rr.Code, rr.Body.String())
	}
	var state PluginState
	if err := json.Unmarshal(rr.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if len(state.Pending) != 1 || state.Pending[0].ID != "rss" {
		t.Fatalf("pending = %#v", state.Pending)
	}

	req = httptest.NewRequest(http.MethodPost, "/plugins/install/cancel?token=test-token", strings.NewReader(`{"id":"rss"}`))
	rr = httptest.NewRecorder()
	s.handlePluginInstallCancel(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("cancel status = %d, body = %s", rr.Code, rr.Body.String())
	}
	state = PluginState{}
	if err := json.Unmarshal(rr.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if len(state.Pending) != 0 {
		t.Fatalf("pending after cancel = %#v", state.Pending)
	}
}
