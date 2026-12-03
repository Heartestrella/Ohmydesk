// 歌词文本解析：LRC、YRC（网易云逐字）、QRC（QQ 逐字）、KRC（酷狗逐字）。
package main

import (
	"regexp"
	"strconv"
	"strings"
)

var (
	lrcTimeRe     = regexp.MustCompile(`\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`)
	creditRe      = regexp.MustCompile(`^(?:作词|作曲|编曲|制作人|监制|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|OP|SP|出品|发行|统筹|企划|封面|人声|制作助理|艺人统筹|宣传|文案|导演|剪辑|摄影|美术|造型|化妆|发型|舞蹈|编舞|乐队队长)\s*[:：]`)
	instrRe       = regexp.MustCompile(`(?i)纯音乐|instrumental`)
	yrcLineRe     = regexp.MustCompile(`^\[(\d+),(\d+)\](?:\((-?\d+),(\d+),-?\d+\))?(.*)$`)
	krcLineRe     = regexp.MustCompile(`^\[(\d+),(\d+)\]<(-?\d+),(\d+),-?\d+>(.*)$`)
	qrcLineRe     = regexp.MustCompile(`^\[(\d+),(\d+)\](.*)$`)
	yrcSyllableRe = regexp.MustCompile(`\(-?\d+,\d+,-?\d+\)`)
)

// parseLRC 解析行级 LRC，可附带独立译文与音译；同一时间戳成组行按出现顺序合并。
func parseLRC(main, trans, roma string) []LyricsLine {
	tr := parseTimedText(trans)
	rm := parseTimedText(roma)
	offset := 0.0
	if m := lrcTimeRe.FindStringSubmatch(""); m != nil {
		_ = m
	}
	if idx := strings.Index(main, "[offset:"); idx >= 0 {
		if end := strings.Index(main[idx:], "]"); end > 0 {
			if v, err := strconv.ParseFloat(strings.TrimSpace(main[idx+8:idx+end]), 64); err == nil {
				offset = v / 1000
			}
		}
	}
	var lines []LyricsLine
	seen := map[string]bool{}
	for _, row := range strings.Split(strings.ReplaceAll(main, "\r", ""), "\n") {
		stamps := lrcTimeRe.FindAllStringSubmatch(row, -1)
		if len(stamps) == 0 {
			continue
		}
		text := strings.TrimSpace(lrcTimeRe.ReplaceAllString(row, ""))
		if text == "" || creditRe.MatchString(text) {
			continue
		}
		for _, st := range stamps {
			start := stampTime(st) + offset
			if start < 0 {
				start = 0
			}
			key := strconv.FormatFloat(start, 'f', 2, 64) + "\x00" + text
			if seen[key] {
				continue
			}
			seen[key] = true
			lines = append(lines, LyricsLine{Start: start, Text: text,
				Trans: nearestText(tr, start), Roma: nearestText(rm, start)})
		}
	}
	sortLines(lines)
	for i := range lines {
		if i+1 < len(lines) {
			lines[i].End = lines[i+1].Start
		}
	}
	if len(lines) == 0 && instrRe.MatchString(main) {
		return nil
	}
	return lines
}

// parseTimedText 把独立译文/音译按时间戳拆成 (时间 → 文本)。
func parseTimedText(raw string) map[float64]string {
	out := map[float64]string{}
	if raw == "" {
		return out
	}
	for _, row := range strings.Split(strings.ReplaceAll(raw, "\r", ""), "\n") {
		stamps := lrcTimeRe.FindAllStringSubmatch(row, -1)
		if len(stamps) == 0 {
			continue
		}
		text := strings.TrimSpace(lrcTimeRe.ReplaceAllString(row, ""))
		if text == "" {
			continue
		}
		for _, st := range stamps {
			out[stampTime(st)] = text
		}
	}
	return out
}

// nearestText 在 0.5 秒容差内找最接近的译文。
func nearestText(m map[float64]string, t float64) string {
	best := ""
	bestDiff := 0.5
	for k, v := range m {
		d := k - t
		if d < 0 {
			d = -d
		}
		if d <= bestDiff {
			bestDiff = d
			best = v
		}
	}
	return best
}

func stampTime(st []string) float64 {
	m, _ := strconv.ParseFloat(st[1], 64)
	s, _ := strconv.ParseFloat(st[2], 64)
	f := 0.0
	if len(st) > 3 && st[3] != "" {
		f, _ = strconv.ParseFloat("0."+st[3], 64)
	}
	return m*60 + s + f
}

// parseYRC 解析网易云逐字格式：[行起,行长](字起,字长,0)字...
func parseYRC(main, trans, roma string) []LyricsLine {
	if strings.TrimSpace(main) == "" {
		return nil
	}
	tr := parseTimedText(trans)
	rm := parseTimedText(roma)
	var lines []LyricsLine
	for _, row := range strings.Split(strings.ReplaceAll(main, "\r", ""), "\n") {
		m := yrcLineRe.FindStringSubmatch(strings.TrimSpace(row))
		if m == nil {
			continue
		}
		start, _ := strconv.ParseFloat(m[1], 64)
		length, _ := strconv.ParseFloat(m[2], 64)
		start /= 1000
		length /= 1000
		// 去掉每个字后面的 (起,长,0)
		text := strings.TrimSpace(yrcSyllableRe.ReplaceAllString(m[5], ""))
		if text == "" || creditRe.MatchString(text) {
			continue
		}
		lines = append(lines, LyricsLine{
			Start: start, End: start + length, Text: text,
			Trans: nearestText(tr, start), Roma: nearestText(rm, start),
		})
	}
	sortLines(lines)
	return lines
}

// parseQRC 解析 QQ 逐字格式：[行起,行长]字(字起,字长)...
func parseQRC(main, trans, roma string) []LyricsLine {
	if strings.TrimSpace(main) == "" {
		return nil
	}
	tr := parseTimedText(trans)
	rm := parseTimedText(roma)
	var lines []LyricsLine
	for _, row := range strings.Split(strings.ReplaceAll(main, "\r", ""), "\n") {
		m := qrcLineRe.FindStringSubmatch(strings.TrimSpace(row))
		if m == nil {
			continue
		}
		start, _ := strconv.ParseFloat(m[1], 64)
		length, _ := strconv.ParseFloat(m[2], 64)
		start /= 1000
		length /= 1000
		// 去掉每个字后面的 (起,长)
		text := strings.TrimSpace(regexp.MustCompile(`\(-?\d+,\d+\)`).ReplaceAllString(m[3], ""))
		if text == "" || creditRe.MatchString(text) {
			continue
		}
		lines = append(lines, LyricsLine{
			Start: start, End: start + length, Text: text,
			Trans: nearestText(tr, start), Roma: nearestText(rm, start),
		})
	}
	sortLines(lines)
	return lines
}

// parseKRC 解析酷狗逐字格式：[行起,行长]<字起,字长,0>字...
func parseKRC(main string) []LyricsLine {
	if strings.TrimSpace(main) == "" {
		return nil
	}
	var lines []LyricsLine
	for _, row := range strings.Split(strings.ReplaceAll(main, "\r", ""), "\n") {
		m := krcLineRe.FindStringSubmatch(strings.TrimSpace(row))
		if m == nil {
			continue
		}
		start, _ := strconv.ParseFloat(m[1], 64)
		length, _ := strconv.ParseFloat(m[2], 64)
		start /= 1000
		length /= 1000
		text := strings.TrimSpace(regexp.MustCompile(`<(-?\d+),(\d+),(-?\d+)>`).ReplaceAllString(row[strings.Index(row, ">")+1:], ""))
		if text == "" || creditRe.MatchString(text) {
			continue
		}
		lines = append(lines, LyricsLine{Start: start, End: start + length, Text: text})
	}
	sortLines(lines)
	return lines
}

func sortLines(lines []LyricsLine) {
	for i := 1; i < len(lines); i++ {
		for j := i; j > 0 && lines[j].Start < lines[j-1].Start; j-- {
			lines[j], lines[j-1] = lines[j-1], lines[j]
		}
	}
}
