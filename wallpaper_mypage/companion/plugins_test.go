package main

import (
	"path/filepath"
	"testing"
)

func pluginByID(state PluginState, id string) *InstalledPlugin {
	for i := range state.Plugins {
		if state.Plugins[i].ID == id {
			return &state.Plugins[i]
		}
	}
	return nil
}

func TestPluginRegistrySyncToggleDelete(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plugins.json")
	r := newPluginRegistry(path)
	state, err := r.sync([]InstalledPlugin{
		{ID: "lyrics", Name: "歌词", Version: "1.2.0", Source: "bundled"},
		{ID: "github", Name: "GitHub", Version: "2.0.0", Source: "repo"},
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 2 || !state.Plugins[0].Enabled || !state.Plugins[1].Enabled {
		t.Fatalf("unexpected initial state: %#v", state)
	}

	state, err = r.setEnabled("lyrics", false)
	if err != nil {
		t.Fatal(err)
	}
	if p := pluginByID(state, "lyrics"); p == nil || p.Enabled {
		t.Fatalf("lyrics should be disabled: %#v", state)
	}

	state, err = r.remove("github")
	if err != nil {
		t.Fatal(err)
	}
	if pluginByID(state, "github") != nil || len(state.Deleted) != 1 || state.Deleted[0] != "github" {
		t.Fatalf("github should be hidden as a tombstone: %#v", state)
	}

	// 模拟页面刷新后仍报告被 GUI 删除的插件：tombstone 必须保留，页面才能移除卡片。
	state, err = r.sync([]InstalledPlugin{
		{ID: "lyrics", Name: "歌词", Version: "1.2.0"},
		{ID: "github", Name: "GitHub", Version: "2.0.0"},
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Deleted) != 1 || state.Deleted[0] != "github" {
		t.Fatalf("tombstone should survive a page sync: %#v", state)
	}

	// 页面确认移除 github 后，下一次 authoritative sync 清理 tombstone。
	state, err = r.sync([]InstalledPlugin{{ID: "lyrics", Name: "歌词", Version: "1.2.0"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Deleted) != 0 || pluginByID(state, "github") != nil {
		t.Fatalf("tombstone should be cleaned up: %#v", state)
	}

	// 重新加载文件后，GUI 的禁用状态仍然存在。
	reloaded := newPluginRegistry(path)
	state = reloaded.snapshot()
	if p := pluginByID(state, "lyrics"); p == nil || p.Enabled {
		t.Fatalf("disabled state should persist: %#v", state)
	}
}

func TestPluginRegistryAuthoritativeSyncRemovesUninstalled(t *testing.T) {
	r := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	if _, err := r.sync([]InstalledPlugin{
		{ID: "a", Name: "A"},
		{ID: "b", Name: "B"},
	}, true); err != nil {
		t.Fatal(err)
	}
	state, err := r.sync([]InstalledPlugin{{ID: "a", Name: "A"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 1 || state.Plugins[0].ID != "a" {
		t.Fatalf("uninstalled plugin should be removed: %#v", state)
	}
}

func TestPluginRegistryNonAuthoritativeKeepsUnknown(t *testing.T) {
	r := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	if _, err := r.sync([]InstalledPlugin{{ID: "a", Name: "A"}}, true); err != nil {
		t.Fatal(err)
	}
	state, err := r.sync([]InstalledPlugin{{ID: "b", Name: "B"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Plugins) != 2 {
		t.Fatalf("non-authoritative sync should keep unknown records: %#v", state)
	}
}

func TestPluginRegistryUnchangedSyncDoesNotChurn(t *testing.T) {
	r := newPluginRegistry(filepath.Join(t.TempDir(), "plugins.json"))
	input := []InstalledPlugin{{ID: "alpha", Name: "Alpha", Version: "1.0.0", Entry: "./alpha.js"}}
	first, err := r.sync(input, true)
	if err != nil {
		t.Fatal(err)
	}
	second, err := r.sync(input, true)
	if err != nil {
		t.Fatal(err)
	}
	if second.Revision != first.Revision {
		t.Fatalf("unchanged sync should not bump revision: %d -> %d", first.Revision, second.Revision)
	}
}
