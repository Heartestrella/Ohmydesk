//go:build !windows

package main

import "errors"

func sendMediaAction(string) error {
	return errors.New("系统媒体控制仅支持 Windows")
}
