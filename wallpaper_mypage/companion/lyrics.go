package main

// 歌词检索代理：CEF 直接访问 LRCLIB / 网易云会被 CORS 或网络策略拦住，
// 由本机 companion 代取，并补上 LRCLIB 覆盖较弱的中文曲库。

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type lyricHit struct {
	ID           string  `json:"id"`
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	Duration     float64 `json:"duration"`
	SyncedLyrics string  `json:"syncedLyrics,omitempty"`
	PlainLyrics  string  `json:"plainLyrics,omitempty"`
	Instrumental bool    `json:"instrumental,omitempty"`
	Source       string  `json:"source,omitempty"`
}

var lyricsHTTP = &http.Client{Timeout: 7 * time.Second}

func fetchLyricsJSON(rawURL string, headers map[string]string, dst any) error {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := lyricsHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &url.Error{Op: "lyrics", URL: rawURL, Err: errStatus(resp.StatusCode)}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, dst)
}

type errStatus int

func (e errStatus) Error() string { return "HTTP " + strconv.Itoa(int(e)) }

func normalizeLyricText(value string) string {
	s := strings.ToLower(strings.TrimSpace(value))
	replacer := strings.NewReplacer(
		" ", "", "\t", "", "-", "", "_", "", "—", "", "|", "",
		"(", "", ")", "", "（", "", "）", "", "[", "", "]", "",
		"【", "", "】", "", "·", "", "•", "", ".", "", "，", "", ",", "",
		"!", "", "！", "", "?", "", "？", "", ":", "", "：", "", ";", "", "；", "",
		"'", "", "\"", "", "“", "", "”", "", "‘", "", "’", "",
	)
	return replacer.Replace(s)
}

func lyricTitleMatches(title, candidate string) bool {
	t := normalizeLyricText(title)
	c := normalizeLyricText(candidate)
	if t == "" || c == "" {
		return true
	}
	if strings.Contains(c, t) || strings.Contains(t, c) {
		return true
	}
	// 中文标题常带“ (原唱 ...)”等后缀，按前 8 个字符做一次宽松匹配。
	runes := []rune(t)
	if len(runes) >= 4 {
		head := string(runes[:min(8, len(runes))])
		if strings.Contains(c, head) {
			return true
		}
	}
	return false
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (s *Server) handleLyrics(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	// resolve=1 走多源聚合，直接返回已裁决的单条结果；不带时保持 0.4/0.5
	// 的旧契约（候选数组），页面里的旧引擎和第三方脚本还能继续用。
	if r.URL.Query().Get("resolve") == "1" {
		s.handleResolveLyrics(w, r)
		return
	}
	title := strings.TrimSpace(r.URL.Query().Get("title"))
	artist := strings.TrimSpace(r.URL.Query().Get("artist"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(title)) > 120 || len([]rune(artist)) > 120 || len([]rune(q)) > 160 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "query too long"})
		return
	}
	if title == "" && q == "" {
		writeJSON(w, http.StatusOK, []lyricHit{})
		return
	}
	out := make([]lyricHit, 0, 16)
	// 两个源并发取，避免中文歌等网易云时把 LRCLIB 的响应也拖慢。
	ch := make(chan []lyricHit, 2)
	go func() { ch <- fetchLRCLibLyrics(title, artist, q) }()
	go func() { ch <- fetchNetEaseLyrics(title, artist, q) }()
	for i := 0; i < 2; i++ {
		out = append(out, <-ch...)
	}
	seen := map[string]bool{}
	deduped := out[:0]
	for _, item := range out {
		key := item.TrackName + "\x00" + item.ArtistName + "\x00" + strconv.Itoa(int(item.Duration))
		if seen[key] {
			continue
		}
		seen[key] = true
		deduped = append(deduped, item)
	}
	out = deduped
	if len(out) > 16 {
		out = out[:16]
	}
	writeJSON(w, http.StatusOK, out)
}

func fetchLRCLibLyrics(title, artist, q string) []lyricHit {
	u, err := url.Parse("https://lrclib.net/api/search")
	if err != nil {
		return nil
	}
	values := u.Query()
	if q != "" {
		values.Set("q", q)
	} else {
		values.Set("track_name", title)
		if artist != "" {
			values.Set("artist_name", artist)
		}
	}
	u.RawQuery = values.Encode()
	var rows []struct {
		ID           int64   `json:"id"`
		TrackName    string  `json:"trackName"`
		ArtistName   string  `json:"artistName"`
		Duration     float64 `json:"duration"`
		SyncedLyrics string  `json:"syncedLyrics"`
		PlainLyrics  string  `json:"plainLyrics"`
		Instrumental bool    `json:"instrumental"`
	}
	if err := fetchLyricsJSON(u.String(), nil, &rows); err != nil {
		return nil
	}
	out := make([]lyricHit, 0, len(rows))
	for _, row := range rows {
		if row.TrackName == "" {
			continue
		}
		out = append(out, lyricHit{
			ID:           "lrclib:" + strconv.FormatInt(row.ID, 10),
			TrackName:    row.TrackName,
			ArtistName:   row.ArtistName,
			Duration:     row.Duration,
			SyncedLyrics: row.SyncedLyrics,
			PlainLyrics:  row.PlainLyrics,
			Instrumental: row.Instrumental,
			Source:       "LRCLIB",
		})
	}
	return out
}

type neteaseSong struct {
	ID       int64   `json:"id"`
	Name     string  `json:"name"`
	Duration float64 `json:"duration"`
	Artists  []struct {
		Name string `json:"name"`
	} `json:"artists"`
}

func fetchNetEaseLyrics(title, artist, q string) []lyricHit {
	query := strings.TrimSpace(strings.Join([]string{title, artist}, " "))
	if q != "" && title == "" {
		query = q
	}
	if query == "" {
		return nil
	}
	u, err := url.Parse("https://music.163.com/api/search/get/web")
	if err != nil {
		return nil
	}
	values := u.Query()
	values.Set("csrf_token", "")
	values.Set("s", query)
	values.Set("type", "1")
	values.Set("offset", "0")
	values.Set("total", "true")
	values.Set("limit", "8")
	u.RawQuery = values.Encode()
	var search struct {
		Result struct {
			Songs []neteaseSong `json:"songs"`
		} `json:"result"`
	}
	headers := map[string]string{"Referer": "https://music.163.com/"}
	if err := fetchLyricsJSON(u.String(), headers, &search); err != nil {
		return nil
	}
	out := make([]lyricHit, 0, 4)
	checked := 0
	for _, song := range search.Result.Songs {
		if song.ID == 0 || song.Name == "" {
			continue
		}
		if title != "" && !lyricTitleMatches(title, song.Name) {
			continue
		}
		if checked >= 4 {
			break
		}
		checked++
		names := make([]string, 0, len(song.Artists))
		for _, a := range song.Artists {
			if a.Name != "" {
				names = append(names, a.Name)
			}
		}
		lyricURL := "https://music.163.com/api/song/lyric?id=" + strconv.FormatInt(song.ID, 10) + "&lv=1&kv=1&tv=-1"
		var lyric struct {
			LRC struct {
				Lyric string `json:"lyric"`
			} `json:"lrc"`
			TLRC struct {
				Lyric string `json:"lyric"`
			} `json:"tlyric"`
		}
		if err := fetchLyricsJSON(lyricURL, headers, &lyric); err != nil {
			continue
		}
		synced := strings.TrimSpace(lyric.LRC.Lyric)
		if synced == "" || !strings.Contains(synced, "[") {
			continue
		}
		item := lyricHit{
			ID:           "netease:" + strconv.FormatInt(song.ID, 10),
			TrackName:    song.Name,
			ArtistName:   strings.Join(names, ", "),
			Duration:     song.Duration / 1000,
			SyncedLyrics: synced,
			Source:       "NetEase",
		}
		// 网易云的翻译单独返回；合并成同一时间戳的第二行，
		// 播放器现有的 LRC 解析会把它当成双语行。
		if trans := strings.TrimSpace(lyric.TLRC.Lyric); trans != "" && strings.Contains(trans, "[") {
			item.SyncedLyrics = mergeLyricTranslation(synced, trans)
		}
		out = append(out, item)
	}
	return out
}

func mergeLyricTranslation(orig, trans string) string {
	transMap := map[string][]string{}
	for _, line := range strings.Split(trans, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		close := strings.Index(line, "]")
		if close <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:close+1])
		value := strings.TrimSpace(line[close+1:])
		if value != "" {
			transMap[key] = append(transMap[key], value)
		}
	}
	if len(transMap) == 0 {
		return orig
	}
	lines := strings.Split(orig, "\n")
	out := make([]string, 0, len(lines)+len(transMap))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		out = append(out, line)
		close := strings.Index(line, "]")
		if close <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:close+1])
		for _, value := range transMap[key] {
			out = append(out, key+value)
		}
	}
	return strings.Join(out, "\n")
}

// handleResolveLyrics 是 0.5.11 起插件使用的聚合入口。
//
// 与旧 /lyrics 的区别：旧接口把「候选数组」交给前端自己评分，翻唱和
// 剪辑版经常靠运气；这里在 companion 侧按统一口径裁决，只需把结果
// 画出来。providers 仍可按逗号限定来源。
func (s *Server) handleResolveLyrics(w http.ResponseWriter, r *http.Request) {
	req := parseLyricsRequest(r)
	if strings.TrimSpace(req.Title) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "title required"})
		return
	}
	req.Providers = filterLyricsProviders(req.Providers)
	resp := FetchLyrics(req)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, resp)
}

func parseLyricsRequest(r *http.Request) LyricsRequest {
	q := r.URL.Query()
	duration, _ := strconv.ParseFloat(strings.TrimSpace(q.Get("duration")), 64)
	return LyricsRequest{
		Title:     strings.TrimSpace(q.Get("title")),
		Artist:    strings.TrimSpace(q.Get("artist")),
		Album:     strings.TrimSpace(q.Get("album")),
		Duration:  duration,
		Source:    strings.TrimSpace(q.Get("source")),
		Force:     q.Get("refresh") == "1",
		Providers: strings.TrimSpace(q.Get("providers")),
	}
}

func filterLyricsProviders(raw string) string {
	if raw == "" {
		return ""
	}
	known := map[string]bool{
		lyricsSourceLRCLIB: true, lyricsSourceNetEase: true, lyricsSourceQQMusic: true,
		lyricsSourceKugou: true, lyricsSourceSoda: true,
	}
	parts := strings.Split(raw, ",")
	kept := parts[:0]
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if known[p] {
			kept = append(kept, p)
		}
	}
	return strings.Join(kept, ",")
}
