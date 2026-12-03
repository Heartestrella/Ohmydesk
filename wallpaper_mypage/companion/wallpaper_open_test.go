package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFindWallpaperEngineExeFromProject(t *testing.T) {
	root := t.TempDir()
	engine := filepath.Join(root, "steamapps", "common", "wallpaper_engine")
	project := filepath.Join(engine, "projects", "myprojects", "scene-demo")
	if err := os.MkdirAll(project, 0o755); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(engine, "wallpaper64.exe")
	if err := os.WriteFile(exe, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := findWallpaperEngineExe(project); got != exe {
		t.Fatalf("findWallpaperEngineExe() = %q, want %q", got, exe)
	}
}

func TestFindWallpaperEngineExeFromWorkshop(t *testing.T) {
	root := t.TempDir()
	engine := filepath.Join(root, "steamapps", "common", "wallpaper_engine")
	project := filepath.Join(root, "steamapps", "workshop", "content", "431960", "123456")
	if err := os.MkdirAll(project, 0o755); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(engine, "wallpaper32.exe")
	if err := os.MkdirAll(engine, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := findWallpaperEngineExe(project); got != exe {
		t.Fatalf("findWallpaperEngineExe() = %q, want %q", got, exe)
	}
}
