package main

import (
	"path/filepath"
	"testing"
)

func TestPluginRegistryQueueInstallAndClearOnSync(t *testing.T) {
	registry := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	state, err := registry.queueInstall(PendingPlugin{
		ID:          "rss",
		Name:        "RSS 订阅",
		Version:     "0.7.1",
		Entry:       "./plugins/rss.js",
		ManifestURL: "./plugins/rss.manifest.json",
		Source:      "bundled",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 0 {
		t.Fatalf("queue must not mark plugin installed: %#v", state.Plugins)
	}
	if len(state.Pending) != 1 || state.Pending[0].ID != "rss" {
		t.Fatalf("pending = %#v", state.Pending)
	}

	reloaded := newPluginRegistry(registry.path)
	if got := reloaded.snapshot(); len(got.Pending) != 1 {
		t.Fatalf("pending was not persisted: %#v", got)
	}

	state, err = registry.sync([]InstalledPlugin{{
		ID:          "rss",
		Name:        "RSS 订阅",
		Version:     "0.7.1",
		Entry:       "./plugins/rss.js",
		ManifestURL: "./plugins/rss.manifest.json",
		Source:      "bundled",
	}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Pending) != 0 {
		t.Fatalf("pending should clear after page sync: %#v", state.Pending)
	}
	if len(state.Plugins) != 1 || !state.Plugins[0].Enabled {
		t.Fatalf("plugin should be installed and enabled: %#v", state.Plugins)
	}
}

func TestPluginRegistryCancelPending(t *testing.T) {
	registry := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	if _, err := registry.queueInstall(PendingPlugin{ID: "rss", Name: "RSS", Version: "1", Entry: "./plugins/rss.js", ManifestURL: "./plugins/rss.manifest.json"}); err != nil {
		t.Fatal(err)
	}
	state, err := registry.cancelPending("rss")
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Pending) != 0 {
		t.Fatalf("pending = %#v", state.Pending)
	}
	if _, err := registry.cancelPending("rss"); err == nil {
		t.Fatal("cancelling a missing pending plugin should fail")
	}
}

func TestPluginRegistryQueueRejectsInstalledPlugin(t *testing.T) {
	registry := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	if _, err := registry.sync([]InstalledPlugin{{ID: "rss", Name: "RSS", Enabled: true}}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.queueInstall(PendingPlugin{ID: "rss", Name: "RSS"}); err == nil {
		t.Fatal("queueing an installed plugin should fail")
	}
}

func TestPluginRegistryQueueReplacesTombstone(t *testing.T) {
	registry := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	if _, err := registry.sync([]InstalledPlugin{{ID: "rss", Name: "RSS"}}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.remove("rss"); err != nil {
		t.Fatal(err)
	}
	state, err := registry.queueInstall(PendingPlugin{ID: "rss", Name: "RSS", Version: "1", Entry: "./plugins/rss.js", ManifestURL: "./plugins/rss.manifest.json"})
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Pending) != 1 {
		t.Fatalf("pending = %#v", state.Pending)
	}
	if len(state.Deleted) != 0 {
		t.Fatalf("tombstone should be cleared when re-installing: %#v", state.Deleted)
	}
}
