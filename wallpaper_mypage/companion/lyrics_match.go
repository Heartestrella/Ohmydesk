// 歌词匹配评分、查询变体与来源编排。
//
// 评分与取词顺序参考 AF Media Bar（MIT，Copyright (c) 2026 AmorFate）的设计，Go 实现独立完成。
package main

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
)

// ---------- 文本归一化 ----------

// lyrNorm 小写并只保留字母与数字，标点与空白全部丢弃。
func lyrNorm(v string) string {
	var b strings.Builder
	b.Grow(len(v))
	for _, r := range strings.ToLower(strings.TrimSpace(v)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var bracketRe = regexp.MustCompile(`[\(（\[【][^\)）\]】]*[\)）\]】]`)

// stripVersionMarks 去掉标题里的括号后缀（Live / Remastered / 伴奏 等）。
func stripVersionMarks(title string) string {
	return strings.Join(strings.Fields(bracketRe.ReplaceAllString(title, " ")), " ")
}

// compareText 两侧归一化后做 Jaro-Winkler；任一侧为空返回 0。
func compareText(left, right string) float64 {
	l := lyrNorm(left)
	r := lyrNorm(right)
	if l == "" || r == "" {
		return 0
	}
	if l == r {
		return 1
	}
	return jaroWinkler(l, r)
}

// ---------- Jaro-Winkler ----------

// jaroWinkler 口径与 F23.StringSimilarity 一致：p = 0.1，前缀最多 4。
func jaroWinkler(a, b string) float64 {
	x, y := []rune(a), []rune(b)
	if len(x) == 0 || len(y) == 0 {
		return 0
	}
	j := jaro(x, y)
	if j < 0.7 {
		return j
	}
	prefix := 0
	for prefix < 4 && prefix < len(x) && prefix < len(y) && x[prefix] == y[prefix] {
		prefix++
	}
	return j + 0.1*float64(prefix)*(1-j)
}

func jaro(x, y []rune) float64 {
	if len(x) == 0 || len(y) == 0 {
		return 0
	}
	window := len(x)
	if len(y) > window {
		window = len(y)
	}
	window = window/2 - 1
	if window < 0 {
		window = 0
	}
	xMatch := make([]bool, len(x))
	yMatch := make([]bool, len(y))
	matches := 0
	for i := range x {
		lo := i - window
		if lo < 0 {
			lo = 0
		}
		hi := i + window + 1
		if hi > len(y) {
			hi = len(y)
		}
		for j := lo; j < hi; j++ {
			if yMatch[j] || x[i] != y[j] {
				continue
			}
			xMatch[i], yMatch[j] = true, true
			matches++
			break
		}
	}
	if matches == 0 {
		return 0
	}
	transpositions := 0
	k := 0
	for i := range x {
		if !xMatch[i] {
			continue
		}
		for !yMatch[k] {
			k++
		}
		if x[i] != y[k] {
			transpositions++
		}
		k++
	}
	t := float64(transpositions) / 2
	m := float64(matches)
	return (m/float64(len(x)) + m/float64(len(y)) + (m-t)/m) / 3
}

// ---------- 评分 ----------

// metadataScore 标题 0.40 歌手 0.40 专辑 0.10 时长 0.10；60 分及格。
func metadataScore(req LyricsQuery, title, artist, album string, duration float64) int {
	titleScore := compareText(req.Title, title)
	// 候选没有标题（LRCLIB 常见）视为"未知"而非"不匹配"，给中性分，交给歌手+时长判定。
	if titleScore == 0 && strings.TrimSpace(lyrNorm(req.Title)) != "" && strings.TrimSpace(lyrNorm(title)) == "" {
		titleScore = 0.5
	}
	artistScore := 0.0
	for _, ra := range splitArtistList(req.Artist) {
		for _, ca := range splitArtistList(artist) {
			if s := compareText(ra, ca); s > artistScore {
				artistScore = s
			}
		}
	}
	albumScore := compareText(req.Album, album)
	durationScore := compareDuration(req.Duration, duration)
	total := 100 * (0.40*titleScore + 0.40*artistScore + 0.10*albumScore + 0.10*durationScore)
	return int(total + 0.5)
}

func compareDuration(local, remote float64) float64 {
	if local <= 0 || remote <= 0 {
		return 0
	}
	d := local - remote
	if d < 0 {
		d = -d
	}
	if d <= 1 {
		return 1
	}
	if d >= 10 {
		return 0
	}
	return 1 - (d-1)/9
}

// splitArtistList 按常见分隔符拆歌手，比较时逐人取最高。
func splitArtistList(artist string) []string {
	parts := strings.FieldsFunc(artist, func(r rune) bool {
		switch r {
		case ',', '，', '/', '、', ';', '；', '&', '＆':
			return true
		}
		return unicode.IsSpace(r)
	})
	if len(parts) == 0 {
		return []string{""}
	}
	return parts
}

// ---------- 查询变体 ----------

type lyricsQueryVariant struct {
	Title  string
	Artist string
}

// buildQueryVariants 生成有序的 (标题, 歌手) 查询：原名 → 去后缀 → 去歌手 → 去后缀且去歌手。
func buildQueryVariants(title, artist string) []lyricsQueryVariant {
	seen := map[string]bool{}
	out := make([]lyricsQueryVariant, 0, 4)
	add := func(t, a string) {
		t = strings.TrimSpace(t)
		a = strings.TrimSpace(a)
		if t == "" || seen[t+"\x00"+a] {
			return
		}
		seen[t+"\x00"+a] = true
		out = append(out, lyricsQueryVariant{Title: t, Artist: a})
	}
	stripped := stripVersionMarks(title)
	add(title, artist)
	add(stripped, artist)
	add(title, "")
	add(stripped, "")
	return out
}

// ---------- 协调器 ----------

type lyricsProvider interface {
	Source() string
	SearchAndFetch(q LyricsQuery) *LyricsResult
}

// activeSource 判断来源是否在用户白名单内。
func activeSource(req LyricsRequest, source string) bool {
	if req.Providers == "" {
		return true
	}
	for _, p := range strings.Split(req.Providers, ",") {
		if strings.TrimSpace(p) == source {
			return true
		}
	}
	return false
}

// FetchLyrics 跑完整条取词链：缓存 → QQ 优先 → 其余并发 → 按分数选。
func FetchLyrics(req LyricsRequest) *LyricsResponse {
	started := time.Now()
	key := lyricsCacheKey(req)
	if !req.Force {
		if hit, ok := loadLyricsCache(key); ok {
			hit.Cached = true
			return hit
		}
	}
	q := LyricsQuery{Title: req.Title, Artist: req.Artist, Album: req.Album, Duration: req.Duration}
	var tried []LyricsTried
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	var preferred *LyricsResult
	if activeSource(req, lyricsSourceQQMusic) {
		preferred = fetchWithBudget(ctx, 6*time.Second, func() *LyricsResult {
			return newQQMusicProvider().SearchAndFetch(q)
		})
		tried = appendTried(tried, lyricsSourceQQMusic, preferred)
		if preferred != nil && preferred.Score >= lyricsPreferredScore {
			return finishLyrics(req, key, preferred, tried, started)
		}
	}

	var mu sync.Mutex
	var wg sync.WaitGroup
	results := make([]*LyricsResult, 0, 6)
	for _, p := range activeFallbacks(req) {
		wg.Add(1)
		go func(p lyricsProvider) {
			defer wg.Done()
			r := fetchWithBudget(ctx, 6*time.Second, func() *LyricsResult { return p.SearchAndFetch(q) })
			mu.Lock()
			tried = appendTried(tried, p.Source(), r)
			results = append(results, r)
			mu.Unlock()
		}(p)
	}
	wg.Wait()

	best := preferred
	for _, r := range results {
		if r == nil || r.NoLyrics {
			continue
		}
		if best == nil || r.Score > best.Score {
			best = r
		}
	}
	// 同源优先：播放器就是该来源时，同分取它
	if best != nil {
		for _, r := range results {
			if r == nil || r.NoLyrics || r.Source != req.Source {
				continue
			}
			if r.Score >= best.Score {
				best = r
			}
		}
	}
	return finishLyrics(req, key, best, tried, started)
}

func activeFallbacks(req LyricsRequest) []lyricsProvider {
	var out []lyricsProvider
	if activeSource(req, lyricsSourceNetEase) {
		out = append(out, newNetEaseProvider())
	}
	if activeSource(req, lyricsSourceKugou) {
		out = append(out, newKugouProvider())
	}
	if activeSource(req, lyricsSourceSoda) {
		out = append(out, newSodaProvider())
	}
	if activeSource(req, lyricsSourceLRCLIB) {
		out = append(out, newLrclibProvider())
	}
	return out
}

// fetchWithBudget 给单个来源一个时间上限，超时返回 nil。
func fetchWithBudget(ctx context.Context, budget time.Duration, fn func() *LyricsResult) *LyricsResult {
	type box struct{ r *LyricsResult }
	done := make(chan box, 1)
	cctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	go func() {
		done <- box{fn()}
	}()
	select {
	case b := <-done:
		return b.r
	case <-cctx.Done():
		return nil
	}
}

func appendTried(tried []LyricsTried, source string, r *LyricsResult) []LyricsTried {
	state := "miss"
	if r != nil {
		if r.NoLyrics {
			state = "nolyrics"
		} else if len(r.Lines) > 0 {
			state = "hit"
		}
	}
	return append(tried, LyricsTried{Source: source, Score: scoreOr(r), State: state})
}

func scoreOr(r *LyricsResult) int {
	if r == nil {
		return 0
	}
	return r.Score
}

func finishLyrics(req LyricsRequest, key string, r *LyricsResult, tried []LyricsTried, started time.Time) *LyricsResponse {
	resp := &LyricsResponse{Tried: tried, LatencyMs: time.Since(started).Milliseconds()}
	if r == nil || r.NoLyrics {
		if r != nil {
			resp.Duration = r.Duration
			resp.Instrumental = r.NoLyrics
		}
		resp.Hint = "没有找到同步歌词"
		storeLyricsCache(key, resp)
		return resp
	}
	resp.Found = true
	resp.Source = r.Source
	resp.Score = r.Score
	resp.WordLevel = r.WordLevel
	resp.Duration = r.Duration
	resp.Lines = dropCreditLines(r.Lines, req.Title, req.Artist)
	if len(resp.Lines) == 0 {
		resp.Found = false
		resp.Hint = "歌词只有曲目信息"
	}
	storeLyricsCache(key, resp)
	return resp
}

// dropCreditLines 去掉「歌名 - 歌手」这类曲目信息行：QQ / 酷狗的逐字
// 歌词常把标题行也放进正文，画到媒体条上就是一行静态标题。
func dropCreditLines(lines []LyricsLine, title, artist string) []LyricsLine {
	if len(lines) == 0 {
		return lines
	}
	t := lyrNorm(title)
	a := lyrNorm(artist)
	out := lines[:0]
	for i, line := range lines {
		text := strings.TrimSpace(line.Text)
		norm := lyrNorm(text)
		credit := false
		if i < 3 && t != "" && strings.HasPrefix(norm, t) && strings.Contains(text, " - ") {
			// 「晴天 - 周杰伦 (Jay Chou)」：标题开头、带分隔符，且包含歌手
			if a == "" || strings.Contains(norm, a) {
				credit = true
			}
		}
		if credit {
			continue
		}
		out = append(out, line)
	}
	return out
}
