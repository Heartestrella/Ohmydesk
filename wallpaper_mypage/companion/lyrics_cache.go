package main

import (
	"sync"
	"time"
)

type lyricsCacheEntry struct {
	resp  *LyricsResponse
	expAt time.Time
}

const (
	lyricsCacheLimit   = 128
	lyricsCacheTTL     = time.Hour
	lyricsCacheFailure = 30 * time.Second
)

var (
	lyricsCacheMu sync.Mutex
	lyricsCache   = map[string]lyricsCacheEntry{}
)

func loadLyricsCache(key string) (*LyricsResponse, bool) {
	lyricsCacheMu.Lock()
	defer lyricsCacheMu.Unlock()
	e, ok := lyricsCache[key]
	if !ok || time.Now().After(e.expAt) {
		return nil, false
	}
	cp := *e.resp
	cp.Cached = true
	return &cp, true
}

func storeLyricsCache(key string, resp *LyricsResponse) {
	ttl := lyricsCacheTTL
	if !resp.Found {
		ttl = lyricsCacheFailure
	}
	lyricsCacheMu.Lock()
	defer lyricsCacheMu.Unlock()
	if len(lyricsCache) >= lyricsCacheLimit {
		var oldestKey string
		var oldest time.Time
		for k, v := range lyricsCache {
			if oldestKey == "" || v.expAt.Before(oldest) {
				oldestKey, oldest = k, v.expAt
			}
		}
		delete(lyricsCache, oldestKey)
	}
	cp := *resp
	cp.Cached = false
	lyricsCache[key] = lyricsCacheEntry{resp: &cp, expAt: time.Now().Add(ttl)}
}

