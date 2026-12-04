package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestMediaStatusHandler(t *testing.T) {
	service := newMediaStatusService()
	service.publish(MediaStatus{
		OK:       true,
		Title:    "Test Song",
		Artist:   "Test Artist",
		Position: 42.5,
		Duration: 180,
		State:    "Playing",
		CanSeek:  true,
		Source:   "test.exe",
	})
	s := &Server{token: "test-token", mediaStatus: service}

	req := httptest.NewRequest(http.MethodGet, "/media/status?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleMediaStatus(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var got MediaStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.OK || got.Title != "Test Song" || got.Position != 42.5 || got.Duration != 180 || !got.CanSeek {
		t.Fatalf("unexpected status: %#v", got)
	}

	badReq := httptest.NewRequest(http.MethodGet, "/media/status?token=bad", nil)
	badRec := httptest.NewRecorder()
	s.handleMediaStatus(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token status %d", badRec.Code)
	}
}

func TestMediaStatusSnapshotMarksStale(t *testing.T) {
	service := newMediaStatusService()
	service.publish(MediaStatus{OK: true, Title: "Old"})
	service.mu.Lock()
	service.updated = time.Now().Add(-5 * time.Second)
	service.mu.Unlock()

	got := service.Snapshot()
	if got.OK {
		t.Fatalf("expected stale status, got %#v", got)
	}
	if got.Error != "SMTC snapshot stale" {
		t.Fatalf("unexpected stale error: %q", got.Error)
	}
}

func TestMediaStatusSessionCovers(t *testing.T) {
	image := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}
	service := newMediaStatusService()
	service.publish(MediaStatus{
		OK: true,
		Sessions: []MediaSession{{
			App:          "cloudmusic.exe",
			Title:        "Beautiful Now",
			Artist:       "Zedd",
			State:        "Playing",
			ThumbnailKey: "cloudmusic.exe|Beautiful Now|Zedd|",
			Thumbnail:    "data:image/png;base64," + base64.StdEncoding.EncodeToString(image),
		}},
	})
	s := &Server{token: "test-token", mediaStatus: service}

	req := httptest.NewRequest(http.MethodGet, "/media/status?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleMediaStatus(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var got MediaStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Sessions) != 1 || got.Sessions[0].App != "cloudmusic.exe" {
		t.Fatalf("sessions missing: %#v", got.Sessions)
	}
	if !strings.Contains(got.Sessions[0].Cover, "/media/cover?token=test-token") {
		t.Fatalf("missing session cover URL: %#v", got.Sessions[0])
	}

	coverReq := httptest.NewRequest(http.MethodGet, got.Sessions[0].Cover, nil)
	coverRec := httptest.NewRecorder()
	s.handleMediaCover(coverRec, coverReq)
	if coverRec.Code != http.StatusOK {
		t.Fatalf("cover status %d", coverRec.Code)
	}
	if !bytes.Equal(coverRec.Body.Bytes(), image) {
		t.Fatalf("unexpected session cover bytes: %v", coverRec.Body.Bytes())
	}
}

func TestMediaStatusThumbnailRoundTrip(t *testing.T) {
	image := []byte{0xFF, 0xD8, 0xFF, 0xD9}
	service := newMediaStatusService()
	service.publish(MediaStatus{
		OK:           true,
		Title:        "Cover Song",
		ThumbnailKey: "Cover Song|Artist|Album",
		Thumbnail:    "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(image),
	})
	s := &Server{token: "test-token", mediaStatus: service}

	req := httptest.NewRequest(http.MethodGet, "/media/status?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleMediaStatus(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var got MediaStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got.Thumbnail, "/media/cover?token=test-token") {
		t.Fatalf("missing cover URL: %#v", got)
	}
	coverURL, err := url.Parse(got.Thumbnail)
	if err != nil {
		t.Fatal(err)
	}
	if version := coverURL.Query().Get("v"); len(version) != 12 {
		t.Fatalf("cover version should be a content hash, got %q", version)
	}

	coverReq := httptest.NewRequest(http.MethodGet, got.Thumbnail, nil)
	coverRec := httptest.NewRecorder()
	s.handleMediaCover(coverRec, coverReq)
	if coverRec.Code != http.StatusOK {
		t.Fatalf("cover status %d", coverRec.Code)
	}
	if !bytes.Equal(coverRec.Body.Bytes(), image) {
		t.Fatalf("unexpected cover bytes: %v", coverRec.Body.Bytes())
	}
	if contentType := coverRec.Header().Get("Content-Type"); contentType != "image/jpeg" {
		t.Fatalf("unexpected cover content type: %q", contentType)
	}

	badReq := httptest.NewRequest(http.MethodGet, "/media/cover?token=bad", nil)
	badRec := httptest.NewRecorder()
	s.handleMediaCover(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad cover token status %d", badRec.Code)
	}
}
