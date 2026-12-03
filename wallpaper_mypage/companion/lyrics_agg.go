// companion 歌词聚合接口的类型、请求解析与响应格式。
package main

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

// 歌词来源 id；与前端 lyrics 插件、docs/diff.md 中的名称保持一致。
const (
	lyricsSourceLRCLIB   = "lrclib"
	lyricsSourceNetEase  = "netease"
	lyricsSourceQQMusic  = "qqmusic"
	lyricsSourceKugou    = "kugou"
	lyricsSourceSoda     = "sodamusic"
	lyricsSourceApple    = "apple"
	lyricsSourceLocal    = "local"
	lyricsSourceNone     = ""
	lyricsPreferredScore = 80
)

// LyricsRequest 是前端发来的取词请求。
type LyricsRequest struct {
	Title     string
	Artist    string
	Album     string
	Duration  float64
	Source    string // 当前播放器标识 用来让同源结果优先
	Force     bool   // 忽略缓存
	Providers string // 逗号分隔的来源白名单 空表示全部
}

type LyricsQuery struct {
	Title    string
	Artist   string
	Album    string
	Duration float64
}

// LyricsLine 是统一的歌词行：起止时间（秒）、正文、可选译文与音译。
type LyricsLine struct {
	Start float64 `json:"start"`
	End   float64 `json:"end,omitempty"`
	Text  string  `json:"text"`
	Trans string  `json:"trans,omitempty"`
	Roma  string  `json:"roma,omitempty"`
}

// LyricsResult 是各来源返回给协调器的中间结果。
type LyricsResult struct {
	Source    string
	Score     int
	Lines     []LyricsLine
	NoLyrics  bool // 来源明确回复"没有歌词"（如纯音乐）
	WordLevel bool
	Duration  float64 // 来源给出的曲目时长，用于媒体条在缺元数据时对时
}

// LyricsResponse 是 /lyrics 接口最终返回的 JSON。
type LyricsResponse struct {
	Found     bool         `json:"found"`
	Source    string       `json:"source"`
	Score     int          `json:"score"`
	WordLevel bool         `json:"wordLevel"`
	Lines     []LyricsLine `json:"lines"`
	// 来源明细：每个尝试过的来源及其分数，便于前端展示与排查
	Tried []LyricsTried `json:"tried"`
	// 请求耗时
	LatencyMs int64 `json:"latencyMs"`
	// 没有歌词时的提示
	Hint string `json:"hint,omitempty"`
	// 命中缓存
	Cached bool `json:"cached"`
	// 曲目时长与纯音乐标记，播放器用来对时和显示「纯音乐」
	Duration     float64 `json:"duration,omitempty"`
	Instrumental bool    `json:"instrumental,omitempty"`
}

type LyricsTried struct {
	Source string `json:"source"`
	Score  int    `json:"score"`
	State  string `json:"state"` // hit / miss / error / skipped
}


// lyricsCacheKey 用于缓存：标题、歌手、时长（取整到秒）、来源白名单。
func lyricsCacheKey(req LyricsRequest) string {
	return strings.Join([]string{
		lyrNorm(req.Title),
		lyrNorm(req.Artist),
		strconv.Itoa(int(req.Duration)),
		req.Providers,
	}, "\x00")
}

var lyricsHTTPClient = &http.Client{Timeout: 8 * time.Second}
