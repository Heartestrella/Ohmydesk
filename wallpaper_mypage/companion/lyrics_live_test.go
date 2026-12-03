package main

import (
	"fmt"
	"testing"
)

func TestLiveLyrics(t *testing.T) {
	if testing.Short() {
		t.Skip("live")
	}
	req := LyricsRequest{Title: "晴天", Artist: "周杰伦", Duration: 269}
	for _, p := range []lyricsProvider{newLrclibProvider(), newNetEaseProvider(), newQQMusicProvider(), newKugouProvider(), newSodaProvider()} {
		r := p.SearchAndFetch(LyricsQuery{Title: req.Title, Artist: req.Artist, Duration: req.Duration})
		if r == nil {
			fmt.Printf("%-10s nil\n", p.Source())
			continue
		}
		fmt.Printf("%-10s score=%d lines=%d word=%v first=%q\n", p.Source(), r.Score, len(r.Lines), r.WordLevel, firstLine(r))
	}
	resp := FetchLyrics(req)
	fmt.Printf("final: found=%v source=%s score=%d lines=%d\n", resp.Found, resp.Source, resp.Score, len(resp.Lines))
}

func firstLine(r *LyricsResult) string {
	if len(r.Lines) == 0 {
		return ""
	}
	return r.Lines[0].Text
}
