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

func TestWallpaperSettingsLoadProjectAndSave(t *testing.T) {
	dataDir := t.TempDir()
	projectDir := t.TempDir()
	t.Setenv("MYPAGE_DATA_DIR", dataDir)
	t.Setenv("MYPAGE_PROJECT_DIR", projectDir)

	project := map[string]any{
		"title": "Mypage（UI）",
		"file":  "index.html",
		"general": map[string]any{
			"properties": map[string]any{
				"theme":                map[string]any{"value": "light"},
				"showclock":            map[string]any{"value": false},
				"accentcolor":          map[string]any{"value": "0.1 0.2 0.3"},
				"cardopacity":          map[string]any{"value": 0.55},
				"lyricsambientseconds": map[string]any{"value": 20},
				"backgroundtype":       map[string]any{"value": "image"},
				"backgroundurl":        map[string]any{"value": "https://example.com/bg.jpg"},
			},
		},
	}
	raw, _ := json.Marshal(project)
	if err := os.WriteFile(filepath.Join(projectDir, "project.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}

	settings := (&Server{}).wallpaperSettings()
	if settings.Theme != "light" || settings.ShowClock {
		t.Fatalf("project properties not loaded: %#v", settings)
	}
	if settings.BackgroundType != "image" || settings.BackgroundURL == "" {
		t.Fatalf("background not loaded: %#v", settings)
	}
	if settings.LyricsAmbientSeconds != 20 {
		t.Fatalf("lyrics seconds = %d", settings.LyricsAmbientSeconds)
	}

	settings.Theme = "auto"
	settings.CardOpacity = 2
	settings.BackgroundType = "video"
	settings.BackgroundURL = "  https://example.com/a.webm  "
	settings.BackgroundBlur = 100
	if err := writeWallpaperSettings(settings); err != nil {
		t.Fatal(err)
	}
	loaded := (&Server{}).wallpaperSettings()
	if loaded.Theme != "auto" || loaded.CardOpacity != 1 || loaded.BackgroundBlur != 40 {
		t.Fatalf("settings not normalized/loaded: %#v", loaded)
	}
	if loaded.BackgroundURL != "https://example.com/a.webm" {
		t.Fatalf("url = %q", loaded.BackgroundURL)
	}
}

func TestWallpaperColorConversions(t *testing.T) {
	if got, ok := hexToWEColor("#38BDF8"); !ok || got != "0.220 0.741 0.973" {
		t.Fatalf("hexToWEColor = %q, %v", got, ok)
	}
	if got := weColorToHex("0.220 0.741 0.973"); got != "#38BDF8" {
		t.Fatalf("weColorToHex = %q", got)
	}
	if got := normalizeWEColor("nope"); got != "0.960 0.960 0.960" {
		t.Fatalf("invalid color = %q", got)
	}
}

func TestFindCompanionProjectDirFromEnv(t *testing.T) {
	projectDir := t.TempDir()
	t.Setenv("MYPAGE_PROJECT_DIR", projectDir)
	if err := os.WriteFile(filepath.Join(projectDir, "project.json"), []byte(`{"title":"Mypage（UI）","file":"index.html"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := findCompanionProjectDir(); got != projectDir {
		t.Fatalf("findCompanionProjectDir = %q, want %q", got, projectDir)
	}
}

func TestHandleWallpaperSettingsMergesPartialPost(t *testing.T) {
	dataDir := t.TempDir()
	projectDir := t.TempDir()
	t.Setenv("MYPAGE_DATA_DIR", dataDir)
	t.Setenv("MYPAGE_PROJECT_DIR", projectDir)
	if err := os.WriteFile(filepath.Join(projectDir, "project.json"), []byte(`{"title":"Mypage（UI）","file":"index.html"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{token: "test-token"}
	req := httptest.NewRequest(http.MethodPost, "/settings?token=test-token", strings.NewReader(`{"cardopacity":0.42}`))
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	s.handleWallpaperSettings(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rr.Code, rr.Body.String())
	}
	var result struct {
		OK       bool              `json:"ok"`
		Settings WallpaperSettings `json:"settings"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || result.Settings.CardOpacity != 0.42 {
		t.Fatalf("result = %#v", result)
	}
	if !result.Settings.ShowClock || result.Settings.BackgroundOpacity != 0.72 {
		t.Fatalf("partial post should preserve defaults: %#v", result.Settings)
	}
}

func TestEncodeWallpaperPropertiesUsesRawParentheses(t *testing.T) {
	got, err := encodeWallpaperProperties(map[string]any{"theme": "dark"})
	if err != nil {
		t.Fatal(err)
	}
	want := `RAW~({"theme":"dark"})~END`
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
