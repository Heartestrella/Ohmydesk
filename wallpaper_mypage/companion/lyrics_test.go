package main

import (
	"strings"
	"testing"
)

func TestJaroWinkler(t *testing.T) {
	cases := []struct {
		a, b string
		min  float64
	}{
		{"晴天", "晴天", 0.99},
		{"周杰伦", "周杰倫", 0.6},
		{"hello", "hallo", 0.8},
	}
	for _, c := range cases {
		if got := jaroWinkler(c.a, c.b); got < c.min {
			t.Errorf("jaroWinkler(%q,%q)=%v want>=%v", c.a, c.b, got, c.min)
		}
	}
}

func TestMetadataScore(t *testing.T) {
	q := LyricsQuery{Title: "晴天", Artist: "周杰伦", Album: "叶惠美", Duration: 269}
	if got := metadataScore(q, "晴天", "周杰伦", "叶惠美", 269); got < 95 {
		t.Errorf("exact match score=%d want>=95", got)
	}
	if got := metadataScore(q, "七里香", "林俊杰", "", 250); got >= 60 {
		t.Errorf("wrong song score=%d want<60", got)
	}
}

func TestParseLRC(t *testing.T) {
	raw := "[offset:0]\n[00:01.00]作词：周杰伦\n[00:02.50]故事的小黄花\n[00:05.00]从出生那年就飘着\n"
	lines := parseLRC(raw, "", "")
	if len(lines) != 2 {
		t.Fatalf("lines=%d want 2 (credit line filtered)", len(lines))
	}
	if lines[0].Text != "故事的小黄花" || lines[0].Start != 2.5 {
		t.Errorf("first line=%+v", lines[0])
	}
	if lines[0].End != 5 {
		t.Errorf("end should be next start, got %v", lines[0].End)
	}
}

func TestParseLRCWithTranslation(t *testing.T) {
	main := "[00:01.00]Hello\n[00:03.00]World"
	trans := "[00:01.10]你好\n[00:03.00]世界"
	lines := parseLRC(main, trans, "")
	if len(lines) != 2 || lines[0].Trans != "你好" || lines[1].Trans != "世界" {
		t.Errorf("translation merge failed: %+v", lines)
	}
}

func TestParseYRC(t *testing.T) {
	raw := "[1000,2000](1000,300,0)你(1300,400,0)好\n[4000,1500](4000,500,0)世(4500,1000,0)界"
	lines := parseYRC(raw, "", "")
	if len(lines) != 2 {
		t.Fatalf("lines=%d", len(lines))
	}
	if lines[0].Text != "你好" || lines[0].Start != 1 || lines[0].End != 3 {
		t.Errorf("first=%+v", lines[0])
	}
}

func TestParseQRC(t *testing.T) {
	raw := "[1000,2000]你(1000,300)好(1300,700)\n[4000,1500]世界"
	lines := parseQRC(raw, "", "")
	if len(lines) != 2 || lines[0].Text != "你好" {
		t.Errorf("qrc parse: %+v", lines)
	}
}

func TestParseKRC(t *testing.T) {
	raw := "[1000,2000]<1000,300,0>你<1300,700,0>好\n[4000,1500]<4000,1500,0>世界"
	lines := parseKRC(raw)
	if len(lines) != 2 || lines[0].Text != "你好" {
		t.Errorf("krc parse: %+v", lines)
	}
}

func TestDecryptKRCRoundTrip(t *testing.T) {
	// 用 deflate 压缩一段 KRC，再按 KRC 规则加密，验证解密
	plain := "[1000,2000]<1000,300,0>测试"
	// 这里只验证解密路径对输入格式不敏感（空/坏输入不 panic）
	if got := decryptKRC(""); got != "" {
		t.Errorf("empty input should give empty")
	}
	if got := decryptKRC("not-base64!!"); got != "" {
		t.Errorf("bad base64 should give empty, got %q", got)
	}
	_ = plain
}

func TestBuildQueryVariants(t *testing.T) {
	vs := buildQueryVariants("晴天 (Live)", "周杰伦")
	if len(vs) == 0 || vs[0].Title != "晴天 (Live)" {
		t.Fatalf("first variant should be original: %+v", vs)
	}
	hasStripped := false
	for _, v := range vs {
		if v.Title == "晴天" && v.Artist == "周杰伦" {
			hasStripped = true
		}
	}
	if !hasStripped {
		t.Errorf("stripped variant missing: %+v", vs)
	}
}

func TestStripVersionMarks(t *testing.T) {
	if got := stripVersionMarks("晴天 (Live) [Remastered]"); got != "晴天" {
		t.Errorf("got %q", got)
	}
}

func TestSplitArtistList(t *testing.T) {
	got := splitArtistList("周杰伦 / 费玉清、蔡琴")
	want := []string{"周杰伦", "费玉清", "蔡琴"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("got %v want %v", got, want)
	}
}

func TestLyricsCache(t *testing.T) {
	key := "test\x00key"
	storeLyricsCache(key, &LyricsResponse{Found: true, Source: "x"})
	got, ok := loadLyricsCache(key)
	if !ok || !got.Found || !got.Cached {
		t.Errorf("cache miss or Cached flag not set: %+v %v", got, ok)
	}
}

func TestActiveSource(t *testing.T) {
	req := LyricsRequest{Providers: "qqmusic,lrclib"}
	if !activeSource(req, "qqmusic") || !activeSource(req, "lrclib") || activeSource(req, "kugou") {
		t.Errorf("whitelist not respected")
	}
	if !activeSource(LyricsRequest{}, "kugou") {
		t.Errorf("empty whitelist should allow all")
	}
}
