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

func TestWallpaperListAndAssets(t *testing.T) {
	root := t.TempDir()
	writeTestProject(t, filepath.Join(root, "alpha"), `{
		"title": "Alpha Loop",
		"type": "video",
		"file": "loop.webm",
		"preview": "cover.png"
	}`)
	touchFile(t, filepath.Join(root, "alpha", "loop.webm"))
	touchFile(t, filepath.Join(root, "alpha", "cover.png"))
	t.Setenv("GO_HOMEPAGE_WALLPAPER_ROOTS", root)

	s := &Server{token: "test-token"}
	s.refreshWallpapers()

	req := httptest.NewRequest(http.MethodGet, "/wallpapers?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleWallpapers(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("list status %d: %s", rec.Code, rec.Body.String())
	}
	var list WallpaperSnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].Title != "Alpha Loop" {
		t.Fatalf("unexpected list: %#v", list)
	}
	if !strings.Contains(list.Items[0].CoverURL, "token=test-token") || !strings.Contains(list.Items[0].MediaURL, "wallpaper-media") {
		t.Fatalf("asset URLs missing token/media: %#v", list.Items[0])
	}

	coverReq := httptest.NewRequest(http.MethodGet, list.Items[0].CoverURL, nil)
	coverRec := httptest.NewRecorder()
	s.handleWallpaperCover(coverRec, coverReq)
	if coverRec.Code != http.StatusOK || coverRec.Body.Len() == 0 {
		t.Fatalf("cover status %d len %d", coverRec.Code, coverRec.Body.Len())
	}

	badReq := httptest.NewRequest(http.MethodGet, "/wallpapers?token=bad", nil)
	badRec := httptest.NewRecorder()
	s.handleWallpapers(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token status %d", badRec.Code)
	}
}

func TestWallpaperListRequiresProjectJSON(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "empty"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GO_HOMEPAGE_WALLPAPER_ROOTS", root)
	if _, err := scanWallpaperLibrary(); err == nil {
		t.Fatal("expected an error for an empty library")
	}
}
