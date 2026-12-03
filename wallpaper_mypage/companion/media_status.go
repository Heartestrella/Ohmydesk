package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"time"
)

// MediaStatus is the latest SMTC snapshot exposed to the wallpaper page.
// Position and duration are seconds, matching the Wallpaper Engine media API.
type MediaStatus struct {
	OK       bool    `json:"ok"`
	Title    string  `json:"title,omitempty"`
	Artist   string  `json:"artist,omitempty"`
	Album    string  `json:"album,omitempty"`
	Position float64 `json:"position"`
	Duration float64 `json:"duration"`
	State    string  `json:"state,omitempty"`
	CanSeek  bool    `json:"canSeek"`
	Source   string  `json:"source,omitempty"`
	ReadAt   int64   `json:"readAt,omitempty"`
	AgeMS    int64   `json:"ageMs"`
	Error    string  `json:"error,omitempty"`
}

// mediaStatusService keeps one PowerShell SMTC reader alive and caches its
// last JSON line. Polling the cache is cheap enough for a 500ms frontend loop;
// launching PowerShell for every poll would cost hundreds of milliseconds.
type mediaStatusService struct {
	mu      sync.RWMutex
	status  MediaStatus
	updated time.Time
	started bool
	stop    chan struct{}
}

func newMediaStatusService() *mediaStatusService {
	return &mediaStatusService{stop: make(chan struct{})}
}

func (m *mediaStatusService) Start() {
	if m == nil || m.started || runtime.GOOS != "windows" {
		return
	}
	m.started = true
	go m.run()
}

func (m *mediaStatusService) run() {
	for {
		select {
		case <-m.stop:
			return
		default:
		}

		cmd, err := mediaStatusCommand()
		if err != nil {
			m.publish(MediaStatus{OK: false, Error: err.Error()})
			if !m.wait(3 * time.Second) {
				return
			}
			continue
		}

		stdout, err := cmd.StdoutPipe()
		if err != nil {
			m.publish(MediaStatus{OK: false, Error: err.Error()})
			if !m.wait(2 * time.Second) {
				return
			}
			continue
		}
		if err := cmd.Start(); err != nil {
			m.publish(MediaStatus{OK: false, Error: err.Error()})
			if !m.wait(2 * time.Second) {
				return
			}
			continue
		}

		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 4096), 64*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\ufeff"))
			if line == "" {
				continue
			}
			var status MediaStatus
			if err := json.Unmarshal([]byte(line), &status); err != nil {
				continue
			}
			m.publish(status)
		}

		_ = cmd.Wait()
		m.publish(MediaStatus{OK: false, Error: "SMTC reader stopped"})
		if !m.wait(2 * time.Second) {
			return
		}
	}
}

func (m *mediaStatusService) publish(status MediaStatus) {
	if status.ReadAt == 0 {
		status.ReadAt = time.Now().UnixMilli()
	}
	m.mu.Lock()
	m.status = status
	m.updated = time.Now()
	m.mu.Unlock()
}

func (m *mediaStatusService) wait(d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-m.stop:
		return false
	case <-timer.C:
		return true
	}
}

func (m *mediaStatusService) Snapshot() MediaStatus {
	if m == nil {
		return MediaStatus{OK: false, Error: "SMTC reader unavailable"}
	}
	m.mu.RLock()
	status := m.status
	updated := m.updated
	m.mu.RUnlock()
	if updated.IsZero() {
		return MediaStatus{OK: false, Error: "SMTC reader starting"}
	}
	status.AgeMS = time.Since(updated).Milliseconds()
	// A dead PowerShell process leaves the last good snapshot in memory. Do not
	// keep telling the page that stale data is live.
	if status.AgeMS > 2500 {
		status.OK = false
		status.Error = "SMTC snapshot stale"
	}
	return status
}

// handleMediaStatus is intentionally a plain GET endpoint: it is polled by the
// wallpaper page, and the payload shape is also used by the page's fallback
// logic when an older companion returns 404.
func (s *Server) handleMediaStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	if s.mediaStatus == nil {
		writeJSON(w, http.StatusServiceUnavailable, MediaStatus{OK: false, Error: "SMTC reader unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, s.mediaStatus.Snapshot())
}
