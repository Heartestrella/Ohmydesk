// 各歌词来源适配器：LRCLIB、网易云、QQ 音乐、酷狗、汽水音乐。
//
// 接口路径与解密方式参考 Lyricify-Lyrics-Helper（Apache-2.0）与 AF Media Bar（MIT），
// Go 实现独立完成；所有请求均为匿名公开接口，不带任何账号凭据。
package main

import (
	"bytes"
	"crypto/des"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type providerBase struct{ name string }

func (p providerBase) Source() string { return p.name }

// searchHit 是各来源搜索结果的统一中间表示。
type searchHit struct {
	ID       string
	Mid      string
	Hash     string
	Title    string
	Artist   string
	Album    string
	Duration float64
	Score    int
}

// ---------- LRCLIB ----------

type lrclibProvider struct{ providerBase }

func newLrclibProvider() *lrclibProvider { return &lrclibProvider{providerBase{lyricsSourceLRCLIB}} }

type lrclibItem struct {
	ID           int     `json:"id"`
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	AlbumName    string  `json:"albumName"`
	Duration     float64 `json:"duration"`
	Instrumental bool    `json:"instrumental"`
	SyncedLyrics string  `json:"syncedLyrics"`
	PlainLyrics  string  `json:"plainLyrics"`
}

func (p *lrclibProvider) SearchAndFetch(q LyricsQuery) *LyricsResult {
	for _, v := range buildQueryVariants(q.Title, q.Artist) {
		items, err := p.search(v)
		if err != nil {
			continue
		}
		for _, it := range items {
			score := metadataScore(q, it.TrackName, it.ArtistName, it.AlbumName, it.Duration)
			if score < 60 {
				continue
			}
			if it.Instrumental || (it.SyncedLyrics == "" && it.PlainLyrics == "") {
				return &LyricsResult{Source: p.name, Score: score, NoLyrics: true, Duration: it.Duration}
			}
			raw := it.SyncedLyrics
			if raw == "" {
				raw = it.PlainLyrics
			}
			lines := parseLRC(raw, "", "")
			if len(lines) == 0 {
				continue
			}
			return &LyricsResult{Source: p.name, Score: score, Lines: lines, Duration: it.Duration}
		}
	}
	return nil
}

func (p *lrclibProvider) search(v lyricsQueryVariant) ([]lrclibItem, error) {
	u := "https://lrclib.net/api/search?track_name=" + url.QueryEscape(v.Title)
	if v.Artist != "" {
		u += "&artist_name=" + url.QueryEscape(v.Artist)
	}
	body, err := httpGet(u, nil)
	if err != nil {
		return nil, err
	}
	var items []lrclibItem
	if err := json.Unmarshal(body, &items); err != nil {
		return nil, err
	}
	return items, nil
}

// ---------- 网易云 ----------

type netEaseProvider struct{ providerBase }

func newNetEaseProvider() *netEaseProvider {
	return &netEaseProvider{providerBase{lyricsSourceNetEase}}
}

func (p *netEaseProvider) SearchAndFetch(q LyricsQuery) *LyricsResult {
	for _, v := range buildQueryVariants(q.Title, q.Artist) {
		hits, err := p.search(v)
		if err != nil {
			continue
		}
		best := pickBest(q, hits)
		if best == nil {
			continue
		}
		lines, word, err := p.lyrics(best.ID)
		if err != nil || len(lines) == 0 {
			continue
		}
		return &LyricsResult{Source: p.name, Score: best.Score, Lines: lines, WordLevel: word, Duration: best.Duration}
	}
	return nil
}

func (p *netEaseProvider) search(v lyricsQueryVariant) ([]searchHit, error) {
	keyword := v.Title
	if v.Artist != "" {
		keyword = v.Title + " " + v.Artist
	}
	var all []searchHit
	// 旧接口：无需加密，但翻唱/同名版本多
	if body, err := httpGet("http://music.163.com/api/search/get/web?s="+url.QueryEscape(keyword)+
		"&type=1&offset=0&total=true&limit=20", map[string]string{"Referer": "https://music.163.com/"}); err == nil {
		var r struct {
			Result struct {
				Songs []struct {
					Name    string      `json:"name"`
					ID      json.Number `json:"id"`
					Artists []struct {
						Name string `json:"name"`
					} `json:"artists"`
					Album struct {
						Name string `json:"name"`
					} `json:"album"`
					Duration float64 `json:"duration"`
				} `json:"songs"`
			} `json:"result"`
		}
		if decodeUseNumber(body, &r) == nil {
			for _, s := range r.Result.Songs {
				names := make([]string, 0, len(s.Artists))
				for _, a := range s.Artists {
					names = append(names, a.Name)
				}
				all = append(all, searchHit{ID: s.ID.String(), Title: s.Name, Artist: strings.Join(names, "/"),
					Album: s.Album.Name, Duration: s.Duration / 1000})
			}
		}
	}
	// eapi 搜索：官方客户端口径，原唱通常在前
	if raw, err := netEaseEapi("https://interface.music.163.com/eapi/cloudsearch/pc", map[string]string{
		"s": keyword, "type": "1", "limit": "30", "offset": "0", "total": "true",
	}); err == nil {
		var r struct {
			Result struct {
				Songs []struct {
					Name string      `json:"name"`
					ID   json.Number `json:"id"`
					Ar   []struct {
						Name string `json:"name"`
					} `json:"ar"`
					Al struct {
						Name string `json:"name"`
					} `json:"al"`
					Dt float64 `json:"dt"`
				} `json:"songs"`
			} `json:"result"`
		}
		if decodeUseNumber([]byte(raw), &r) == nil {
			for _, s := range r.Result.Songs {
				names := make([]string, 0, len(s.Ar))
				for _, a := range s.Ar {
					names = append(names, a.Name)
				}
				all = append(all, searchHit{ID: s.ID.String(), Title: s.Name, Artist: strings.Join(names, "/"),
					Album: s.Al.Name, Duration: s.Dt / 1000})
			}
		}
	}
	if len(all) == 0 {
		return nil, errors.New("netease: no result")
	}
	return all, nil
}

// lyrics 并发请求行级与逐字两个端点，再合并。
func (p *netEaseProvider) lyrics(songID string) ([]LyricsLine, bool, error) {
	type payload struct {
		lines []LyricsLine
		word  bool
	}
	legacyCh := make(chan payload, 1)
	wordCh := make(chan payload, 1)
	go func() {
		raw, err := netEaseWeapi("https://music.163.com/weapi/song/lyric?csrf_token=", map[string]string{
			"id": songID, "os": "pc", "lv": "-1", "kv": "-1", "tv": "-1", "rv": "-1", "csrf_token": "",
		})
		if err != nil {
			legacyCh <- payload{}
			return
		}
		legacyCh <- parseNetEaseLegacy(raw)
	}()
	go func() {
		raw, err := netEaseEapi("https://interface3.music.163.com/eapi/song/lyric/v1", map[string]string{
			"id": songID, "cp": "false", "lv": "0", "kv": "0", "tv": "0", "rv": "0", "yv": "0", "ytv": "0", "yrv": "0", "csrf_token": "",
		})
		if err != nil {
			wordCh <- payload{}
			return
		}
		wordCh <- parseNetEaseWord(raw)
	}()
	a := <-legacyCh
	b := <-wordCh
	lines := a.lines
	if len(b.lines) > 0 {
		lines = b.lines
	}
	if len(a.lines) > 0 && len(b.lines) > 0 {
		lines = mergeNetEase(a.lines, b.lines)
	}
	if len(lines) == 0 {
		return nil, false, errors.New("empty lyrics")
	}
	return lines, b.word, nil
}

func parseNetEaseLegacy(raw string) (out struct {
	lines []LyricsLine
	word  bool
}) {
	var r struct {
		Lrc struct {
			Lyric string `json:"lyric"`
		} `json:"lrc"`
		Tlyric struct {
			Lyric string `json:"lyric"`
		} `json:"tlyric"`
		Romalrc struct {
			Lyric string `json:"lyric"`
		} `json:"romalrc"`
		Nolyric bool `json:"nolyric"`
	}
	if json.Unmarshal([]byte(raw), &r) != nil {
		return
	}
	out.lines = parseLRC(r.Lrc.Lyric, r.Tlyric.Lyric, r.Romalrc.Lyric)
	return
}

func parseNetEaseWord(raw string) (out struct {
	lines []LyricsLine
	word  bool
}) {
	var r struct {
		Yrc struct {
			Lyric string `json:"lyric"`
		} `json:"yrc"`
		Ytlrc struct {
			Lyric string `json:"lyric"`
		} `json:"ytlrc"`
		Yromalrc struct {
			Lyric string `json:"lyric"`
		} `json:"yromalrc"`
	}
	if json.Unmarshal([]byte(raw), &r) != nil {
		return
	}
	if r.Yrc.Lyric == "" {
		return
	}
	out.lines = parseYRC(r.Yrc.Lyric, r.Ytlrc.Lyric, r.Yromalrc.Lyric)
	out.word = len(out.lines) > 0
	return
}

// mergeNetEase 以逐字行为主，缺行用行级补齐。
func mergeNetEase(legacy, word []LyricsLine) []LyricsLine {
	out := make([]LyricsLine, 0, len(word))
	for _, w := range word {
		l := w
		for _, lg := range legacy {
			if abs64(lg.Start-w.Start) <= 0.3 {
				if l.Trans == "" {
					l.Trans = lg.Trans
				}
				if l.Roma == "" {
					l.Roma = lg.Roma
				}
				break
			}
		}
		out = append(out, l)
	}
	return out
}

func abs64(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

// netEaseWeapi 用 weapi 双重 AES + RSA 加密后 POST。
func netEaseWeapi(endpoint string, data map[string]string) (string, error) {
	raw, _ := json.Marshal(data)
	nonce := "0CoJUm6Qyw8W8jud"
	secret := randomHex(16)
	iv := "0102030405060708"
	enc1, err := aesCBCEncode(string(raw), nonce, iv)
	if err != nil {
		return "", err
	}
	enc2, err := aesCBCEncode(enc1, secret, iv)
	if err != nil {
		return "", err
	}
	secKey, err := rsaEncryptReverse([]byte(secret))
	if err != nil {
		return "", err
	}
	form := url.Values{}
	form.Set("params", enc2)
	form.Set("encSecKey", secKey)
	req, _ := http.NewRequest("POST", endpoint, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Referer", "https://music.163.com/")
	req.Header.Set("User-Agent", netEaseUA)
	req.Header.Set("Cookie", "os=pc; appver=2.0.3.131777; channel=netease; __remember_me=true")
	resp, err := lyricsHTTPClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return string(b), nil
}

// netEaseEapi 用 eapi AES-ECB 加密后 POST。
func netEaseEapi(endpoint string, data map[string]string) (string, error) {
	header := map[string]any{
		"__csrf": "", "appver": "8.0.0", "buildver": fmt.Sprint(time.Now().Unix()),
		"channel": "", "deviceId": "", "mobilename": "", "resolution": "1920x1080",
		"os": "android", "osver": "", "versioncode": "140", "MUSIC_U": "",
	}
	hb, _ := json.Marshal(header)
	data["header"] = string(hb)
	data["requestId"] = fmt.Sprintf("%d_%04d", time.Now().UnixMilli(), time.Now().Nanosecond()%1000)
	urlPath := strings.Replace(strings.Replace(endpoint, "https://interface3.music.163.com/e", "/", 1), "https://interface.music.163.com/e", "/", 1)
	obj, _ := json.Marshal(data)
	msg := "nobody" + urlPath + "use" + string(obj) + "md5forencrypt"
	digest := fmt.Sprintf("%x", md5.Sum([]byte(msg)))
	payload := urlPath + "-36cd479b6b5-" + string(obj) + "-36cd479b6b5-" + digest
	enc, err := aesECBEncrypt([]byte(payload), []byte("e82ckenh8dichen8"))
	if err != nil {
		return "", err
	}
	form := url.Values{}
	form.Set("params", strings.ToUpper(hex.EncodeToString(enc)))
	target := endpoint
	req, _ := http.NewRequest("POST", target, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", netEaseUA)
	req.Header.Set("Cookie", "os=pc; appver=8.0.0")
	resp, err := lyricsHTTPClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return string(b), nil
}

const sodaUA = "com.luna.music/100198030 (Linux; U; Android 15; zh_CN_#Hans; ABR-AL80; Build/V417IR;tt-ok/3.12.13.19)"

const netEaseUA = "Mozilla/5.0 (Linux; Android 9; PCT-AL10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.64 HuaweiBrowser/10.0.3.311 Mobile Safari/537.36"

// ---------- QQ 音乐 ----------

type qqMusicProvider struct{ providerBase }

func newQQMusicProvider() *qqMusicProvider {
	return &qqMusicProvider{providerBase{lyricsSourceQQMusic}}
}

func (p *qqMusicProvider) SearchAndFetch(q LyricsQuery) *LyricsResult {
	for _, v := range buildQueryVariants(q.Title, q.Artist) {
		hits, err := p.search(v)
		if err != nil {
			continue
		}
		best := pickBest(q, hits)
		if best == nil {
			continue
		}
		main, trans, roma, ok := p.lyrics(best)
		if !ok || main == "" {
			continue
		}
		lines := parseQRC(main, trans, roma)
		if len(lines) == 0 {
			lines = parseLRC(main, trans, roma)
		}
		if len(lines) == 0 {
			continue
		}
		return &LyricsResult{Source: p.name, Score: best.Score, Lines: lines, WordLevel: true, Duration: best.Duration}
	}
	return nil
}

func (p *qqMusicProvider) search(v lyricsQueryVariant) ([]searchHit, error) {
	keyword := v.Title
	if v.Artist != "" {
		keyword = v.Title + " " + v.Artist
	}
	payload := map[string]any{
		"comm": map[string]any{"ct": "11", "v": "20080508", "tmeLoginType": "0", "tmeLoginMethod": "0"},
		"music.search.SearchCgiService.DoSearchForQQMusicMobile": map[string]any{
			"module": "music.search.SearchCgiService", "method": "DoSearchForQQMusicMobile",
			"param": map[string]any{
				"query": keyword, "highlight": 1, "searchid": "", "sub_searchid": 0,
				"search_type": 0, "nqc_flag": 0, "sin": 0, "ein": 30, "page_num": 1,
				"num_per_page": 30, "cat": 2, "grp": 1, "remoteplace": "", "from": "",
				"multi_zhida": 1, "sem": 0, "related_data": "", "ambi_data": "",
			},
		},
	}
	body, _ := json.Marshal(payload)
	req, _ := http.NewRequest("POST", "https://u6.y.qq.com/cgi-bin/musicu.fcg", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "QQMusic 20080508(android)")
	req.Header.Set("Accept", "*/*")
	resp, err := lyricsHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	type qqSong struct {
		ID     json.Number `json:"id"`
		Mid    string      `json:"mid"`
		Name   string      `json:"name"`
		Singer []struct {
			Name string `json:"name"`
		} `json:"singer"`
		Album struct {
			Name string `json:"name"`
		} `json:"album"`
		Interval float64 `json:"interval"`
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return nil, err
	}
	var hits []searchHit
	for key, rawItem := range top {
		if key == "code" || key == "ts" || key == "start_ts" || key == "traceid" {
			continue
		}
		var item struct {
			Code int `json:"code"`
			Data struct {
				Code int `json:"code"`
				Body struct {
					ItemSong []qqSong `json:"item_song"`
				} `json:"body"`
			} `json:"data"`
		}
		if decodeUseNumber(rawItem, &item) != nil || item.Code != 0 || item.Data.Code != 0 {
			continue
		}
		for _, s := range item.Data.Body.ItemSong {
			names := make([]string, 0, len(s.Singer))
			for _, a := range s.Singer {
				names = append(names, a.Name)
			}
			hits = append(hits, searchHit{
				ID: s.ID.String(), Mid: s.Mid, Title: s.Name, Artist: strings.Join(names, "/"),
				Album: s.Album.Name, Duration: s.Interval,
			})
		}
	}
	if len(hits) == 0 {
		return nil, errors.New("no result")
	}
	return hits, nil
}

func (p *qqMusicProvider) lyrics(h *searchHit) (main, trans, roma string, ok bool) {
	if h.ID != "" {
		form := url.Values{}
		form.Set("version", "15")
		form.Set("miniversion", "82")
		form.Set("lrctype", "4")
		form.Set("musicid", h.ID)
		req, _ := http.NewRequest("POST", "https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if resp, err := lyricsHTTPClient.Do(req); err == nil {
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			m, t, r := parseQQDownload(string(raw))
			if m != "" || t != "" {
				return m, t, r, true
			}
		}
	}
	if h.Mid == "" {
		return "", "", "", false
	}
	form := url.Values{}
	form.Set("songmid", h.Mid)
	form.Set("format", "json")
	form.Set("nobase64", "1")
	form.Set("g_tk", "5381")
	form.Set("inCharset", "utf8")
	form.Set("outCharset", "utf-8")
	req, _ := http.NewRequest("POST", "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Referer", "https://y.qq.com/")
	resp, err := lyricsHTTPClient.Do(req)
	if err != nil {
		return "", "", "", false
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var r struct {
		Lyric string `json:"lyric"`
		Trans string `json:"trans"`
	}
	if json.Unmarshal(raw, &r) != nil {
		return "", "", "", false
	}
	m := decodeQQText(r.Lyric)
	t := decodeQQText(r.Trans)
	return m, t, "", m != "" || t != ""
}

// parseQQDownload 解析新接口返回的 XML：正文/译文/音译都在 <content> 的 CDATA 里，均为 QRC 加密文本。
func parseQQDownload(raw string) (main, trans, roma string) {
	raw = strings.ReplaceAll(strings.ReplaceAll(raw, "<!--", ""), "-->", "")
	extract := func(tag string) string {
		re := regexp.MustCompile(`<` + tag + `\b[^>]*>\s*<!\[CDATA\[([^\]]*)\]\]>`)
		m := re.FindStringSubmatch(raw)
		if len(m) < 2 {
			return ""
		}
		return m[1]
	}
	main = decryptQRC(extract("content"))
	trans = decryptQRC(extract("contentts"))
	roma = decryptQRC(extract("contentroma"))
	// 有的版本把内容放在属性里
	if main == "" {
		re := regexp.MustCompile(`<Lyric_1\b[^>]*LyricContent\s*=\s*"([^"]*)"`)
		if m := re.FindStringSubmatch(raw); len(m) == 2 {
			main = decryptQRC(m[1])
		}
	}
	return
}

// decodeQQText 旧接口在 nobase64 下直接返回明文 LRC；否则按 hex 解密。
func decodeQQText(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return ""
	}
	if strings.HasPrefix(v, "[") {
		return v
	}
	return decryptQRC(v)
}

// decryptQRC 三重 DES 解密 + zlib 解压。
func decryptQRC(hexText string) string {
	if hexText == "" {
		return ""
	}
	data, err := hex.DecodeString(strings.TrimSpace(hexText))
	if err != nil {
		return ""
	}
	if len(data)%8 != 0 {
		return ""
	}
	key := []byte("!@#)(*$%123ZXC!@!@#)(NHL")
	block, err := des.NewTripleDESCipher(key)
	if err != nil {
		return ""
	}
	out := make([]byte, len(data))
	for i := 0; i+8 <= len(data); i += 8 {
		block.Decrypt(out[i:i+8], data[i:i+8])
	}
	plain := inflate(out)
	if len(plain) >= 3 && plain[0] == 0xEF && plain[1] == 0xBB && plain[2] == 0xBF {
		plain = plain[3:]
	}
	return string(plain)
}

// ---------- 酷狗 ----------

type kugouProvider struct{ providerBase }

func newKugouProvider() *kugouProvider { return &kugouProvider{providerBase{lyricsSourceKugou}} }

func (p *kugouProvider) SearchAndFetch(q LyricsQuery) *LyricsResult {
	keyword := q.Title
	if q.Artist != "" {
		keyword = q.Title + " " + q.Artist
	}
	hits, err := p.search(keyword)
	if err != nil {
		return nil
	}
	best := pickBest(q, hits)
	if best == nil {
		return nil
	}
	candidates, err := p.candidates(best.Hash, q)
	if err != nil || len(candidates) == 0 {
		return nil
	}
	// 同一 hash 可能有多份歌词，按时长挑最接近的。
	c := candidates[0]
	for _, cand := range candidates {
		if cand.Duration > 0 && q.Duration > 0 && abs64(cand.Duration-q.Duration) < abs64(c.Duration-q.Duration) {
			c = cand
		}
	}
	raw, err := p.download(c.ID, c.AccessKey)
	if err != nil || raw == "" {
		return nil
	}
	lines := parseKRC(raw)
	if len(lines) == 0 {
		return nil
	}
	return &LyricsResult{Source: p.name, Score: best.Score, Lines: lines, WordLevel: true, Duration: best.Duration}
}

func (p *kugouProvider) search(keyword string) ([]searchHit, error) {
	u := "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=" + url.QueryEscape(keyword) + "&page=1&pagesize=20&showtype=1"
	body, err := httpGet(u, nil)
	if err != nil {
		return nil, err
	}
	var r struct {
		Data struct {
			Info []struct {
				Hash       string  `json:"hash"`
				SongName   string  `json:"songname"`
				AlbumName  string  `json:"album_name"`
				SingerName string  `json:"singername"`
				Duration   float64 `json:"duration"`
			} `json:"info"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	hits := make([]searchHit, 0, len(r.Data.Info))
	for _, s := range r.Data.Info {
		hits = append(hits, searchHit{
			Hash: s.Hash, Title: s.SongName, Artist: s.SingerName, Album: s.AlbumName, Duration: s.Duration,
		})
	}
	return hits, nil
}

type kugouCandidate struct {
	ID        string
	AccessKey string
	Duration  float64
}

func (p *kugouProvider) candidates(hash string, q LyricsQuery) ([]kugouCandidate, error) {
	keyword := q.Title
	if q.Artist != "" {
		keyword = q.Title + " " + q.Artist
	}
	u := "https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=" + url.QueryEscape(keyword) +
		"&hash=" + url.QueryEscape(hash)
	if q.Duration > 0 {
		u += "&duration=" + fmt.Sprint(int(q.Duration))
	}
	body, err := httpGet(u, nil)
	if err != nil {
		return nil, err
	}
	var r struct {
		Status     int `json:"status"`
		ErrorCode  int `json:"errcode"`
		Candidates []struct {
			ID        string  `json:"id"`
			AccessKey string  `json:"accesskey"`
			Duration  float64 `json:"duration"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	if r.Status != 200 || (r.ErrorCode != 0 && r.ErrorCode != 200) {
		return nil, errors.New("kugou search lyrics failed")
	}
	out := make([]kugouCandidate, 0, len(r.Candidates))
	for _, c := range r.Candidates {
		if c.ID != "" && c.AccessKey != "" {
			out = append(out, kugouCandidate{ID: c.ID, AccessKey: c.AccessKey, Duration: c.Duration})
		}
	}
	return out, nil
}

func (p *kugouProvider) download(id, accessKey string) (string, error) {
	u := "https://lyrics.kugou.com/download?ver=1&client=pc&id=" + url.QueryEscape(id) +
		"&accesskey=" + url.QueryEscape(accessKey) + "&fmt=krc&charset=utf8"
	body, err := httpGet(u, nil)
	if err != nil {
		return "", err
	}
	var r struct {
		Content string `json:"content"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return "", err
	}
	return decryptKRC(r.Content), nil
}

// decryptKRC base64 去头 + XOR + zlib 解压。
func decryptKRC(b64 string) string {
	if b64 == "" {
		return ""
	}
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(data) <= 4 {
		return ""
	}
	data = data[4:]
	key := []byte{0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69}
	for i := range data {
		data[i] ^= key[i%len(key)]
	}
	plain := inflate(data)
	if len(plain) > 1 {
		return string(plain[1:])
	}
	return ""
}

// ---------- 汽水音乐 ----------

type sodaProvider struct{ providerBase }

func newSodaProvider() *sodaProvider { return &sodaProvider{providerBase{lyricsSourceSoda}} }

func (p *sodaProvider) SearchAndFetch(q LyricsQuery) *LyricsResult {
	keyword := q.Title
	if q.Artist != "" {
		keyword = q.Title + " " + q.Artist
	}
	hits, err := p.search(keyword)
	if err != nil {
		return nil
	}
	best := pickBest(q, hits)
	if best == nil {
		return nil
	}
	lines, noLyrics := p.detail(best.ID)
	if noLyrics {
		return &LyricsResult{Source: p.name, Score: best.Score, NoLyrics: true, Duration: best.Duration}
	}
	if len(lines) == 0 {
		return nil
	}
	return &LyricsResult{Source: p.name, Score: best.Score, Lines: lines, Duration: best.Duration}
}

func (p *sodaProvider) search(keyword string) ([]searchHit, error) {
	u := "https://api.qishui.com/luna/search/track?device_platform=android&os=android&ssmix=a&channel=xiaomi_8478_64&aid=386088&app_name=luna" +
		"&version_code=100198030&version_name=19.8.0&manifest_version_code=100198030&update_version_code=100198030&resolution=1080*1920&dpi=480" +
		"&device_type=ABR-AL80&device_brand=HUAWEI&language=zh&os_api=35&os_version=15&ac=wifi&device_model=ABR-AL80&tz_name=Asia/Shanghai&tz_offset=28800" +
		"&package=com.luna.music&sim_region=cn&iid=1&device_id=1&_rticket=" + fmt.Sprint(time.Now().UnixMilli()) +
		"&q=" + url.QueryEscape(keyword) + "&cursor=0&count=20"
	body, err := httpGet(u, map[string]string{"Accept": "*/*", "User-Agent": sodaUA})
	if err != nil {
		return nil, err
	}
	var r struct {
		ResultGroups []struct {
			Data []struct {
				Entity struct {
					Track struct {
						ID      json.Number `json:"id"`
						Name    string      `json:"name"`
						Artists []struct {
							Name string `json:"name"`
						} `json:"artists"`
						Album struct {
							Name string `json:"name"`
						} `json:"album"`
						Duration float64 `json:"duration"`
					} `json:"track"`
				} `json:"entity"`
			} `json:"data"`
		} `json:"result_groups"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	hits := make([]searchHit, 0)
	for _, g := range r.ResultGroups {
		for _, d := range g.Data {
			t := d.Entity.Track
			names := make([]string, 0, len(t.Artists))
			for _, a := range t.Artists {
				names = append(names, a.Name)
			}
			hits = append(hits, searchHit{
				ID: t.ID.String(), Title: t.Name, Artist: strings.Join(names, "/"),
				Album: t.Album.Name, Duration: t.Duration / 1000,
			})
		}
	}
	return hits, nil
}

func (p *sodaProvider) detail(id string) ([]LyricsLine, bool) {
	u := "https://beta-luna.douyin.com/luna/h5/seo_track?track_id=" + url.QueryEscape(id) + "&device_platform=web"
	body, err := httpGet(u, map[string]string{"Accept": "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"})
	if err != nil {
		return nil, false
	}
	var r struct {
		StatusCode int `json:"status_code"`
		Lyric      struct {
			Content          string `json:"content"`
			LangTranslations map[string]struct {
				Content string `json:"content"`
			} `json:"lang_translations"`
			Translations struct {
				CN string `json:"cn"`
			} `json:"translations"`
		} `json:"lyric"`
	}
	if err := json.Unmarshal(body, &r); err != nil || r.StatusCode != 0 {
		return nil, false
	}
	if strings.TrimSpace(r.Lyric.Content) == "" {
		return nil, true
	}
	trans := ""
	if z, ok := r.Lyric.LangTranslations["zh"]; ok && z.Content != "" {
		trans = z.Content
	} else if r.Lyric.Translations.CN != "" {
		trans = r.Lyric.Translations.CN
	}
	return parseLRC(r.Lyric.Content, trans, ""), false
}

// ---------- 通用 ----------

func pickBest(q LyricsQuery, hits []searchHit) *searchHit {
	var best *searchHit
	for i := range hits {
		h := &hits[i]
		h.Score = metadataScore(q, h.Title, h.Artist, h.Album, h.Duration)
		if h.Score < 60 {
			continue
		}
		if best == nil || h.Score > best.Score {
			best = h
		}
	}
	return best
}

func httpGet(u string, headers map[string]string) ([]byte, error) {
	req, _ := http.NewRequest("GET", u, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")
	}
	resp, err := lyricsHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("http %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 4<<20))
}
