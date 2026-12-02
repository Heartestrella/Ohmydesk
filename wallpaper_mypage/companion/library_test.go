package main

import (
	"os"
	"path/filepath"
	"testing"
)

func writeTestProject(t *testing.T, dir string, project string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "project.json"), []byte(project), 0o644); err != nil {
		t.Fatal(err)
	}
}

func touchFile(t *testing.T, path string) {
	t.Helper()
	if err := os.WriteFile(path, []byte("test"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestScanWallpaperLibrary(t *testing.T) {
	root := t.TempDir()
	writeTestProject(t, filepath.Join(root, "alpha"), `{
		"title": "Alpha Loop",
		"type": "video",
		"file": "loop.webm",
		"preview": "cover.png"
	}`)
	touchFile(t, filepath.Join(root, "alpha", "loop.webm"))
	touchFile(t, filepath.Join(root, "alpha", "cover.png"))

	writeTestProject(t, filepath.Join(root, "beta"), `{
		"title": "Beta MP4",
		"type": "video",
		"file": "loop.mp4",
		"preview": "cover.jpg"
	}`)
	touchFile(t, filepath.Join(root, "beta", "loop.mp4"))
	touchFile(t, filepath.Join(root, "beta", "cover.jpg"))

	writeTestProject(t, filepath.Join(root, "gamma"), `{
		"title": "Gamma Scene",
		"type": "scene",
		"file": "scene.pkg",
		"preview": "preview.png"
	}`)
	touchFile(t, filepath.Join(root, "gamma", "scene.pkg"))
	touchFile(t, filepath.Join(root, "gamma", "preview.png"))

	writeTestProject(t, filepath.Join(root, "no-preview"), `{
		"title": "No Preview",
		"type": "scene",
		"file": "scene.pkg"
	}`)

	t.Setenv("GO_HOMEPAGE_WALLPAPER_ROOTS", root)
	items, err := scanWallpaperLibrary()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 {
		t.Fatalf("expected 3 items, got %d: %#v", len(items), items)
	}

	byTitle := map[string]WallpaperItem{}
	for _, item := range items {
		byTitle[item.Title] = item
	}
	if got := byTitle["Alpha Loop"]; got.Kind != "video" || got.MediaPath == "" {
		t.Fatalf("alpha should be a video: %#v", got)
	}
	if got := byTitle["Beta MP4"]; got.Kind != "image" || got.MediaPath != "" || !got.NeedsConvert || got.SourcePath == "" || got.Note == "" {
		t.Fatalf("beta mp4 should expose an auto-convert source: %#v", got)
	}
	if got := byTitle["Gamma Scene"]; got.Kind != "image" || got.PreviewPath == "" {
		t.Fatalf("scene should use its preview: %#v", got)
	}
	if _, ok := byTitle["No Preview"]; ok {
		t.Fatalf("project without preview should be skipped")
	}
}

func TestGeneratedWallpaperOutputWins(t *testing.T) {
	dir := t.TempDir()
	writeTestProject(t, dir, `{
		"title": "Video With Cache",
		"type": "video",
		"file": "wallpaper.mp4",
		"preview": "cover.jpg"
	}`)
	touchFile(t, filepath.Join(dir, "wallpaper.mp4"))
	touchFile(t, filepath.Join(dir, "cover.jpg"))
	touchFile(t, filepath.Join(dir, "mypage_output.webm"))

	item, ok := readWallpaperProject(dir, "custom")
	if !ok {
		t.Fatal("project should be readable")
	}
	if item.Kind != "video" || !item.Converted || item.NeedsConvert || filepath.Base(item.MediaPath) != "mypage_output.webm" {
		t.Fatalf("generated output should win: %#v", item)
	}
}

func TestFindMostLikelyVideoSkipsPreview(t *testing.T) {
	dir := t.TempDir()
	touchFile(t, filepath.Join(dir, "preview.mp4"))
	touchFile(t, filepath.Join(dir, "wallpaper-main.mp4"))
	touchFile(t, filepath.Join(dir, "mypage_output.webm"))
	got := findMostLikelyVideo(dir)
	if filepath.Base(got) != "wallpaper-main.mp4" {
		t.Fatalf("unexpected video source: %s", got)
	}
}

func TestConvertedWallpaperPath(t *testing.T) {
	source := filepath.Join("C:", "wallpapers", "alpha", "video.mp4")
	want := filepath.Join("C:", "wallpapers", "alpha", "mypage_output.webm")
	if got := convertedWallpaperPath(source); got != want {
		t.Fatalf("convertedWallpaperPath()=%q want %q", got, want)
	}
}

func TestIsWebVideo(t *testing.T) {
	for _, name := range []string{"a.webm", "a.OGV", "a.ogg"} {
		if !isWebVideo(name) {
			t.Fatalf("%s should be a Web video", name)
		}
	}
	for _, name := range []string{"a.mp4", "a.mkv", "a.mov", ""} {
		if isWebVideo(name) {
			t.Fatalf("%s should not be a Web video", name)
		}
	}
}

func TestWithinDir(t *testing.T) {
	base := filepath.Join("C:", "wallpapers", "alpha")
	if !withinDir(base, filepath.Join(base, "cover.png")) {
		t.Fatal("child path should be within base")
	}
	if withinDir(base, filepath.Join(base, "..", "secret.txt")) {
		t.Fatal("parent traversal should be rejected")
	}
}
