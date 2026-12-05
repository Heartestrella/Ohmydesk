package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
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

	// Thumbnail is a data URI emitted by the PowerShell SMTC reader only when
	// the track changes. It is decoded into mediaStatusService and exposed to
	// the page as a short /media/cover URL, so polling stays small.
	Thumbnail    string `json:"thumbnail,omitempty"`
	ThumbnailKey string `json:"thumbnailKey,omitempty"`

	// Sessions carries every SMTC session in the system, not just the current
	// one. The wallpaper page filters it by the user's app setting because
	// browsers and helper processes often publish a session of their own.
	Sessions []MediaSession `json:"sessions,omitempty"`
}

// MediaSession is one SMTC group. App is the SourceAppUserModelId, which the
// page matches against a substring such as "cloudmusic" or "Spotify".
type MediaSession struct {
	App          string  `json:"app,omitempty"`
	Title        string  `json:"title,omitempty"`
	Artist       string  `json:"artist,omitempty"`
	Album        string  `json:"album,omitempty"`
	Position     float64 `json:"position"`
	Duration     float64 `json:"duration"`
	State        string  `json:"state,omitempty"`
	CanSeek      bool    `json:"canSeek"`
	IsCurrent    bool    `json:"isCurrent,omitempty"`
	Thumbnail    string  `json:"thumbnail,omitempty"`
	ThumbnailKey string  `json:"thumbnailKey,omitempty"`
	Cover        string  `json:"cover,omitempty"`
}

type thumbEntry struct {
	data        []byte
	contentType string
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

	thumbKey     string
	thumb        []byte
	thumbType    string
	thumbVersion string

	// Per-session covers: app -> the thumbnailKey it was decoded from, and
	// app -> content hash used in /media/cover?v=. Keeping them separate lets
	// the page show the pinned app's cover even when it is not the current
	// session.
	thumbs        map[string]thumbEntry
	thumbOrder    []string
	sessionKeys   map[string]string
	sessionCovers map[string]string

	// netease supplies the timeline for NetEase Cloud Music, whose SMTC
	// session exposes no duration/position on current builds.
	netease *neteaseProgress
}

func newMediaStatusService() *mediaStatusService {
	service := &mediaStatusService{
		stop:          make(chan struct{}),
		thumbs:        make(map[string]thumbEntry),
		sessionKeys:   make(map[string]string),
		sessionCovers: make(map[string]string),
	}
	service.netease = newNeteaseProgress()
	return service
}

func (m *mediaStatusService) Start() {
	if m == nil || m.started || runtime.GOOS != "windows" {
		return
	}
	m.started = true
	if m.netease != nil {
		m.netease.Start()
	}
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
		scanner.Buffer(make([]byte, 4096), 8*1024*1024)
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
	if m.netease != nil {
		m.netease.apply(&status)
	}
	if status.ReadAt == 0 {
		status.ReadAt = time.Now().UnixMilli()
	}
	m.mu.Lock()
	// 换歌时先清掉上一首的封面；新封面可能在同一 key 下晚几百毫秒才到，
	// 所以解码不能只看“key 变了”，任何一次带 thumbnail 的行都要接住。
	if status.ThumbnailKey != m.thumbKey {
		m.thumbKey = status.ThumbnailKey
		m.thumb = nil
		m.thumbType = ""
		m.thumbVersion = ""
	}
	if status.Thumbnail != "" {
		if data, contentType, ok := decodeImageDataURI(status.Thumbnail); ok {
			sum := sha1.Sum(data)
			version := hex.EncodeToString(sum[:])[:12]
			m.thumb = data
			m.thumbType = contentType
			m.thumbVersion = version
			m.putThumbLocked(version, data, contentType)
		}
	}
	status.Thumbnail = ""
	status.ThumbnailKey = ""
	for i := range status.Sessions {
		sess := &status.Sessions[i]
		if sess.App == "" {
			continue
		}
		if sess.ThumbnailKey == "" {
			delete(m.sessionKeys, sess.App)
			delete(m.sessionCovers, sess.App)
			sess.Thumbnail = ""
			continue
		}
		oldKey, hadKey := m.sessionKeys[sess.App]
		if !hadKey || oldKey != sess.ThumbnailKey {
			m.sessionKeys[sess.App] = sess.ThumbnailKey
			delete(m.sessionCovers, sess.App)
		}
		// 同 app 的新封面常常在换歌后的下一行才出现，key 没变也要解码，
		// 否则封面会一直空白到下一首。
		if sess.Thumbnail != "" {
			if data, contentType, ok := decodeImageDataURI(sess.Thumbnail); ok {
				sum := sha1.Sum(data)
				version := hex.EncodeToString(sum[:])[:12]
				m.putThumbLocked(version, data, contentType)
				m.sessionCovers[sess.App] = version
			}
		}
		sess.Thumbnail = ""
		sess.ThumbnailKey = ""
	}
	m.status = status
	m.updated = time.Now()
	m.mu.Unlock()
}

// putThumbLocked stores a cover by content hash. Callers hold m.mu.
func (m *mediaStatusService) putThumbLocked(version string, data []byte, contentType string) {
	if m.thumbs == nil {
		m.thumbs = make(map[string]thumbEntry)
	}
	if _, exists := m.thumbs[version]; !exists {
		m.thumbOrder = append(m.thumbOrder, version)
	}
	m.thumbs[version] = thumbEntry{data: data, contentType: contentType}
	for len(m.thumbOrder) > 32 {
		old := m.thumbOrder[0]
		m.thumbOrder = m.thumbOrder[1:]
		if old == m.thumbVersion {
			continue
		}
		delete(m.thumbs, old)
	}
}

func decodeImageDataURI(value string) ([]byte, string, bool) {
	if !strings.HasPrefix(value, "data:") {
		return nil, "", false
	}
	comma := strings.IndexByte(value, ',')
	if comma < 0 {
		return nil, "", false
	}
	meta := value[5:comma]
	parts := strings.Split(meta, ";")
	if len(parts) < 2 || !strings.EqualFold(parts[len(parts)-1], "base64") {
		return nil, "", false
	}
	contentType := strings.TrimSpace(parts[0])
	if contentType == "" {
		contentType = "image/jpeg"
	}
	data, err := base64.StdEncoding.DecodeString(value[comma+1:])
	if err != nil || len(data) == 0 {
		return nil, "", false
	}
	return data, contentType, true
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
	if len(status.Sessions) > 0 {
		// The handler decorates each session with a cover URL; copy the slice so
		// that does not mutate the cached snapshot.
		status.Sessions = append([]MediaSession(nil), status.Sessions...)
	}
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

func (m *mediaStatusService) thumbnail() ([]byte, string, string) {
	if m == nil {
		return nil, "", ""
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.thumb) == 0 {
		return nil, "", ""
	}
	data := append([]byte(nil), m.thumb...)
	return data, m.thumbType, m.thumbVersion
}

func (m *mediaStatusService) thumbnailURL(r *http.Request, token string) string {
	_, _, thumbVersion := m.thumbnail()
	if thumbVersion == "" {
		return ""
	}
	host := r.Host
	if host == "" {
		host = "127.0.0.1:17321"
	}
	return fmt.Sprintf("http://%s/media/cover?token=%s&v=%s", host, url.QueryEscape(token), url.QueryEscape(thumbVersion))
}

func (m *mediaStatusService) coverURL(r *http.Request, token, version string) string {
	if version == "" {
		return ""
	}
	host := r.Host
	if host == "" {
		host = "127.0.0.1:17321"
	}
	return fmt.Sprintf("http://%s/media/cover?token=%s&v=%s", host, url.QueryEscape(token), url.QueryEscape(version))
}

func (m *mediaStatusService) coverVersion(app string) string {
	if m == nil || app == "" {
		return ""
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.sessionCovers[app]
}

func (m *mediaStatusService) thumbByVersion(version string) ([]byte, string) {
	if m == nil {
		return nil, ""
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	entry, ok := m.thumbs[version]
	if !ok || len(entry.data) == 0 {
		return nil, ""
	}
	return append([]byte(nil), entry.data...), entry.contentType
}

func (s *Server) handleMediaCover(w http.ResponseWriter, r *http.Request) {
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
		http.NotFound(w, r)
		return
	}
	var data []byte
	var contentType string
	if version := r.URL.Query().Get("v"); version != "" {
		data, contentType = s.mediaStatus.thumbByVersion(version)
	} else {
		data, contentType, _ = s.mediaStatus.thumbnail()
	}
	if len(data) == 0 {
		http.NotFound(w, r)
		return
	}
	if contentType == "" {
		contentType = "image/jpeg"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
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
	status := s.mediaStatus.Snapshot()
	status.Thumbnail = s.mediaStatus.thumbnailURL(r, s.token)
	for i := range status.Sessions {
		status.Sessions[i].Cover = s.mediaStatus.coverURL(r, s.token, s.mediaStatus.coverVersion(status.Sessions[i].App))
	}
	writeJSON(w, http.StatusOK, status)
}
