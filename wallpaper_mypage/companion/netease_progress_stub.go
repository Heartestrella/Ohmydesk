//go:build !windows

package main

type neteaseProgress struct{}

func newNeteaseProgress() *neteaseProgress { return nil }

func (n *neteaseProgress) Start() {}

func (n *neteaseProgress) apply(*MediaStatus) {}
