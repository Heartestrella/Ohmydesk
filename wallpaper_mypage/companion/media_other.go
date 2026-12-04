//go:build !windows

package main

import "errors"

func sendMediaAction(string) error {
	return errors.New("系统媒体控制仅支持 Windows")
}

func sendMediaActionForApp(string, string) error {
	return errors.New("系统媒体控制仅支持 Windows")
}

func seekMedia(float64) error {
	return errors.New("系统媒体控制仅支持 Windows")
}

func seekMediaForApp(string, float64) error {
	return errors.New("系统媒体控制仅支持 Windows")
}
