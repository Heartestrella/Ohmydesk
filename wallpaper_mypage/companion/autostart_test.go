package main

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func decodeUTF16LE(t *testing.T, data []byte) string {
	t.Helper()
	if len(data) < 2 || data[0] != 0xFF || data[1] != 0xFE {
		t.Fatalf("not UTF-16LE BOM: % x", data[:min(len(data), 4)])
	}
	units := make([]uint16, 0, (len(data)-2)/2)
	for i := 2; i+1 < len(data); i += 2 {
		units = append(units, binary.LittleEndian.Uint16(data[i:i+2]))
	}
	return string(utf16.Decode(units))
}

func TestInstallAutostart(t *testing.T) {
	appdata := t.TempDir()
	t.Setenv("APPDATA", appdata)
	exe := `C:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects\go-homepage-wallpaper\companion\wallpaper_mypage-companion.exe`
	if err := installAutostart(exe, `gh039test`); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", autostartFileName)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	script := decodeUTF16LE(t, raw)
	for _, want := range []string{"WScript.Shell", exe, "-token", "gh039test", "-minimized", "go-homepage-wallpaper\\companion"} {
		if !strings.Contains(script, want) {
			t.Fatalf("autostart script missing %q:\n%s", want, script)
		}
	}
	if autostartPath() != path {
		t.Fatalf("autostartPath()=%q want %q", autostartPath(), path)
	}
	if err := removeAutostart(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("autostart still present: %v", err)
	}
}

func TestIsWallpaperEngineInstall(t *testing.T) {
	root := filepath.Join(t.TempDir(), "wallpaper_engine", "projects", "myprojects", "go-homepage-wallpaper")
	companion := filepath.Join(root, "companion")
	if err := os.MkdirAll(companion, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "project.json"), []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if !isWallpaperEngineInstall(filepath.Join(companion, "wallpaper_mypage-companion.exe")) {
		t.Fatal("expected WE project exe to be recognized")
	}
	if isWallpaperEngineInstall(filepath.Join(t.TempDir(), "wallpaper_mypage-companion.exe")) {
		t.Fatal("plain temp exe must not be treated as WE install")
	}
}

func TestTokenStore(t *testing.T) {
	cfg := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", cfg)
	saveStoredToken("gh039test")
	if got := loadStoredToken(); got != "gh039test" {
		t.Fatalf("loadStoredToken()=%q", got)
	}
	if !strings.Contains(tokenStorePath(), "wallpaper_mypage") {
		t.Fatalf("unexpected token path: %s", tokenStorePath())
	}
}
