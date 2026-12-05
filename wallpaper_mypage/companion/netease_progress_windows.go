//go:build windows

package main

import (
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// NetEase Cloud Music does not publish a usable timeline through SMTC on
// current builds: duration stays 0 and canSeek is false. AF-Media-Bar solves
// this by reading the player's in-process schedule/duration fields. This file
// ports that read-only probe to Go so the companion can enrich its SMTC
// snapshot with the real position instead of leaving the page at 0:00.
const (
	neteaseProcessQueryInformation = 0x0400
	neteaseProcessVMRead           = 0x0010
	neteaseMemCommit               = 0x1000
	neteasePageGuard               = 0x100
	neteasePageNoAccess            = 0x01
	neteaseChunkBytes              = 1024 * 1024
	neteaseMaxScanBytes            = 64 * 1024 * 1024
)

const (
	neteaseAudioPlayerPattern   = "48 8D 0D ? ? ? ? E8 ? ? ? ? 48 8D 0D ? ? ? ? E8 ? ? ? ? 90 48 8D 0D ? ? ? ? E8 ? ? ? ? 48 8D 05 ? ? ? ? 48 8D A5 ? ? ? ? 5F 5D C3 CC CC CC CC CC 48 89 4C 24 ? 55 57 48 81 EC ? ? ? ? 48 8D 6C 24 ? 48 8D 7C 24"
	neteaseAudioSchedulePattern = "66 0F 2E 0D ? ? ? ? 7A ? 75 ? 66 0F 2E 15"
)

var (
	neteaseKernel32              = syscall.NewLazyDLL("kernel32.dll")
	neteaseProcOpenProcess       = neteaseKernel32.NewProc("OpenProcess")
	neteaseProcCloseHandle       = neteaseKernel32.NewProc("CloseHandle")
	neteaseProcReadProcessMemory = neteaseKernel32.NewProc("ReadProcessMemory")
	neteaseProcVirtualQueryEx    = neteaseKernel32.NewProc("VirtualQueryEx")
	neteaseProcCreateSnapshot    = neteaseKernel32.NewProc("CreateToolhelp32Snapshot")
	neteaseProcProcess32FirstW   = neteaseKernel32.NewProc("Process32FirstW")
	neteaseProcProcess32NextW    = neteaseKernel32.NewProc("Process32NextW")
	neteaseProcModule32FirstW    = neteaseKernel32.NewProc("Module32FirstW")
	neteaseProcModule32NextW     = neteaseKernel32.NewProc("Module32NextW")
)

type neteaseMemoryBasicInformation struct {
	BaseAddress       uintptr
	AllocationBase    uintptr
	AllocationProtect uint32
	PartitionID       uint16
	RegionSize        uintptr
	State             uint32
	Protect           uint32
	Type              uint32
}

type neteaseProcessEntry32 struct {
	Size            uint32
	Usage           uint32
	ProcessID       uint32
	DefaultHeapID   uintptr
	ModuleID        uint32
	Threads         uint32
	ParentProcessID uint32
	PriClassBase    int32
	Flags           uint32
	ExeFile         [260]uint16
}

type neteaseModuleEntry32 struct {
	Size         uint32
	ModuleID     uint32
	ProcessID    uint32
	GlblcntUsage uint32
	ProccntUsage uint32
	ModBaseAddr  uintptr
	ModBaseSize  uint32
	HModule      syscall.Handle
	SzModule     [256]uint16
	SzExePath    [260]uint16
}

type neteaseProgressReader struct {
	handle   syscall.Handle
	pid      uint32
	player   uintptr
	schedule uintptr
}

type neteaseProgress struct {
	mu       sync.RWMutex
	reader   *neteaseProgressReader
	position float64
	duration float64
	state    int32
	updated  time.Time

	lastAttachAttempt time.Time
}

func newNeteaseProgress() *neteaseProgress {
	return &neteaseProgress{}
}

func (n *neteaseProgress) Start() {
	if n == nil {
		return
	}
	go n.loop()
}

func (n *neteaseProgress) loop() {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for range ticker.C {
		n.mu.RLock()
		reader := n.reader
		n.mu.RUnlock()

		if reader == nil {
			if findNeteaseProcessID() == 0 {
				continue
			}
			// A running NetEase build whose pattern does not match must not
			// trigger a 64 MB scan four times per second. Retry at most every
			// five seconds until the player is updated or restarted.
			n.mu.Lock()
			if time.Since(n.lastAttachAttempt) < 5*time.Second {
				n.mu.Unlock()
				continue
			}
			n.lastAttachAttempt = time.Now()
			n.mu.Unlock()

			next, err := attachNeteaseProgress()
			if err != nil {
				continue
			}
			n.mu.Lock()
			n.reader = next
			n.mu.Unlock()
			reader = next
		}

		position, duration, state, err := reader.read()
		if err != nil {
			_ = reader.Close()
			n.mu.Lock()
			if n.reader == reader {
				n.reader = nil
			}
			n.mu.Unlock()
			continue
		}
		n.mu.Lock()
		n.position = position
		n.duration = duration
		n.state = state
		n.updated = time.Now()
		n.mu.Unlock()
	}
}

// apply overlays the memory timeline onto an SMTC snapshot. Metadata and
// controls remain SMTC-owned; this only replaces the empty timeline that
// NetEase exposes. The system's "current" session is often a launcher or
// browser, so the timeline must also be written into every NetEase session;
// the page may be pinned to NetEase even when it is not the current session.
func (n *neteaseProgress) apply(status *MediaStatus) {
	if n == nil || status == nil {
		return
	}
	if !neteaseApp(status.Source) && !neteaseSessions(status.Sessions) {
		return
	}
	n.mu.RLock()
	position, duration, updated := n.position, n.duration, n.updated
	n.mu.RUnlock()
	if updated.IsZero() || time.Since(updated) > 1500*time.Millisecond {
		return
	}
	if duration <= 0 || math.IsNaN(duration) || math.IsInf(duration, 0) {
		return
	}
	if position < 0 {
		position = 0
	}
	if position > duration {
		position = duration
	}
	if neteaseApp(status.Source) {
		status.Position = position
		status.Duration = duration
	}
	for i := range status.Sessions {
		if !neteaseApp(status.Sessions[i].App) {
			continue
		}
		status.Sessions[i].Position = position
		status.Sessions[i].Duration = duration
	}
}

func neteaseApp(app string) bool {
	return strings.Contains(strings.ToLower(app), "cloudmusic")
}

func neteaseSessions(sessions []MediaSession) bool {
	for i := range sessions {
		if neteaseApp(sessions[i].App) {
			return true
		}
	}
	return false
}

func attachNeteaseProgress() (*neteaseProgressReader, error) {
	pid := findNeteaseProcessID()
	if pid == 0 {
		return nil, errors.New("cloudmusic.exe not running")
	}
	base, size, err := findNeteaseModule(pid)
	if err != nil {
		return nil, err
	}
	handle, _, openErr := neteaseProcOpenProcess.Call(
		uintptr(neteaseProcessQueryInformation|neteaseProcessVMRead), 0, uintptr(pid))
	if handle == 0 {
		return nil, fmt.Errorf("OpenProcess: %v", openErr)
	}
	reader := &neteaseProgressReader{handle: syscall.Handle(handle), pid: pid}
	success := false
	defer func() {
		if !success {
			_ = reader.Close()
		}
	}()

	playerMatches, err := scanNeteasePattern(reader.handle, base, size, neteaseAudioPlayerPattern)
	if err != nil {
		return nil, err
	}
	if len(playerMatches) != 1 {
		return nil, fmt.Errorf("AudioPlayer pattern matches=%d", len(playerMatches))
	}
	scheduleMatches, err := scanNeteasePattern(reader.handle, base, size, neteaseAudioSchedulePattern)
	if err != nil {
		return nil, err
	}
	if len(scheduleMatches) != 1 {
		return nil, fmt.Errorf("Schedule pattern matches=%d", len(scheduleMatches))
	}
	reader.player, err = resolveNeteaseRIP(reader.handle, playerMatches[0], 3)
	if err != nil {
		return nil, err
	}
	reader.schedule, err = resolveNeteaseRIP(reader.handle, scheduleMatches[0], 4)
	if err != nil {
		return nil, err
	}
	if _, _, _, err := reader.read(); err != nil {
		return nil, err
	}
	success = true
	return reader, nil
}

func (r *neteaseProgressReader) read() (float64, float64, int32, error) {
	schedule, err := readNeteaseFloat64(r.handle, r.schedule)
	if err != nil {
		return 0, 0, 0, err
	}
	duration, err := readNeteaseFloat64(r.handle, r.player+0xa8)
	if err != nil {
		return 0, 0, 0, err
	}
	state, err := readNeteaseInt32(r.handle, r.player+0x60)
	if err != nil {
		return 0, 0, 0, err
	}
	if math.IsNaN(schedule) || math.IsInf(schedule, 0) ||
		math.IsNaN(duration) || math.IsInf(duration, 0) ||
		schedule < 0 || duration <= 0 || duration > 86400 || schedule > duration+2 {
		return 0, 0, 0, errors.New("invalid NetEase timeline")
	}
	return schedule, duration, state, nil
}

func (r *neteaseProgressReader) Close() error {
	if r == nil || r.handle == 0 {
		return nil
	}
	_, _, _ = neteaseProcCloseHandle.Call(uintptr(r.handle))
	r.handle = 0
	return nil
}

func findNeteaseProcessID() uint32 {
	snapshot, _, _ := neteaseProcCreateSnapshot.Call(0x00000002, 0) // TH32CS_SNAPPROCESS
	if snapshot == uintptr(syscall.InvalidHandle) || snapshot == 0 {
		return 0
	}
	defer neteaseProcCloseHandle.Call(snapshot)
	var entry neteaseProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	ok, _, _ := neteaseProcProcess32FirstW.Call(snapshot, uintptr(unsafe.Pointer(&entry)))
	for ok != 0 {
		if strings.EqualFold(syscall.UTF16ToString(entry.ExeFile[:]), "cloudmusic.exe") {
			return entry.ProcessID
		}
		entry.Size = uint32(unsafe.Sizeof(entry))
		ok, _, _ = neteaseProcProcess32NextW.Call(snapshot, uintptr(unsafe.Pointer(&entry)))
	}
	return 0
}

func findNeteaseModule(pid uint32) (uintptr, uint32, error) {
	const th32csSnapModule = 0x00000008
	const th32csSnapModule32 = 0x00000010
	snapshot, _, snapshotErr := neteaseProcCreateSnapshot.Call(th32csSnapModule|th32csSnapModule32, uintptr(pid))
	if snapshot == uintptr(syscall.InvalidHandle) || snapshot == 0 {
		return 0, 0, fmt.Errorf("module snapshot: %v", snapshotErr)
	}
	defer neteaseProcCloseHandle.Call(snapshot)

	var entry neteaseModuleEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	ok, _, _ := neteaseProcModule32FirstW.Call(snapshot, uintptr(unsafe.Pointer(&entry)))
	for ok != 0 {
		if strings.EqualFold(syscall.UTF16ToString(entry.SzModule[:]), "cloudmusic.dll") {
			return entry.ModBaseAddr, entry.ModBaseSize, nil
		}
		entry.Size = uint32(unsafe.Sizeof(entry))
		ok, _, _ = neteaseProcModule32NextW.Call(snapshot, uintptr(unsafe.Pointer(&entry)))
	}
	return 0, 0, errors.New("cloudmusic.dll not found")
}

func scanNeteasePattern(handle syscall.Handle, moduleBase uintptr, moduleSize uint32, pattern string) ([]uintptr, error) {
	needle, err := parseNeteasePattern(pattern)
	if err != nil {
		return nil, err
	}
	if moduleBase == 0 || moduleSize == 0 || moduleSize > 512*1024*1024 {
		return nil, errors.New("invalid module range")
	}
	moduleEnd := moduleBase + uintptr(moduleSize)
	cursor := moduleBase
	scanned := 0
	var matches []uintptr
	for cursor < moduleEnd && len(matches) < 2 && scanned < neteaseMaxScanBytes {
		var info neteaseMemoryBasicInformation
		result, _, _ := neteaseProcVirtualQueryEx.Call(uintptr(handle), cursor,
			uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info))
		if result == 0 {
			break
		}
		regionBase := info.BaseAddress
		regionEnd := regionBase + info.RegionSize
		if regionEnd <= cursor {
			break
		}
		start := cursor
		if regionBase > start {
			start = regionBase
		}
		end := moduleEnd
		if regionEnd < end {
			end = regionEnd
		}
		if info.State == neteaseMemCommit &&
			info.Protect&neteasePageGuard == 0 &&
			info.Protect&0xFF != neteasePageNoAccess &&
			isNeteaseReadable(info.Protect) {
			scanNeteaseRange(handle, start, end, needle, &matches, &scanned)
		}
		cursor = regionEnd
	}
	return matches, nil
}

func scanNeteaseRange(handle syscall.Handle, start, end uintptr, needle []byte, matches *[]uintptr, scanned *int) {
	overlap := len(needle) - 1
	cursor := start
	var carry []byte
	for cursor < end && len(*matches) < 2 && *scanned < neteaseMaxScanBytes {
		chunkSize := neteaseChunkBytes
		if remaining := end - cursor; uintptr(chunkSize) > remaining {
			chunkSize = int(remaining)
		}
		chunk, err := readNeteaseBytes(handle, cursor, chunkSize)
		if err != nil {
			cursor += uintptr(chunkSize)
			*scanned += chunkSize
			continue
		}
		combined := chunk
		base := cursor
		if len(carry) > 0 {
			combined = make([]byte, len(carry)+len(chunk))
			copy(combined, carry)
			copy(combined[len(carry):], chunk)
			base = cursor - uintptr(len(carry))
		}
		for index := 0; index+len(needle) <= len(combined) && len(*matches) < 2; index++ {
			if combined[index] != needle[0] {
				continue
			}
			found := true
			for offset := 1; offset < len(needle); offset++ {
				if needle[offset] != 0xFF && combined[index+offset] != needle[offset] {
					found = false
					break
				}
			}
			if found {
				*matches = append(*matches, base+uintptr(index))
			}
		}
		if len(combined) > overlap {
			carry = append(carry[:0], combined[len(combined)-overlap:]...)
		} else {
			carry = append(carry[:0], combined...)
		}
		cursor += uintptr(chunkSize)
		*scanned += chunkSize
	}
}

func parseNeteasePattern(pattern string) ([]byte, error) {
	parts := strings.Fields(pattern)
	if len(parts) == 0 {
		return nil, errors.New("empty pattern")
	}
	out := make([]byte, len(parts))
	for i, part := range parts {
		if part == "?" || part == "??" {
			out[i] = 0xFF
			continue
		}
		var value uint64
		if _, err := fmt.Sscanf(part, "%x", &value); err != nil || value > 0xFF {
			return nil, fmt.Errorf("invalid pattern byte %q", part)
		}
		out[i] = byte(value)
	}
	return out, nil
}

func resolveNeteaseRIP(handle syscall.Handle, match uintptr, displacementOffset int) (uintptr, error) {
	textAddress := match + uintptr(displacementOffset)
	displacement, err := readNeteaseInt32(handle, textAddress)
	if err != nil {
		return 0, err
	}
	return textAddress + 4 + uintptr(int64(displacement)), nil
}

func isNeteaseReadable(protect uint32) bool {
	switch protect & 0xFF {
	case 0x02, 0x04, 0x08, 0x20, 0x40, 0x80:
		return true
	default:
		return false
	}
}

func readNeteaseBytes(handle syscall.Handle, address uintptr, size int) ([]byte, error) {
	if size <= 0 || size > 16*1024*1024 {
		return nil, errors.New("invalid read size")
	}
	buffer := make([]byte, size)
	var read uintptr
	ok, _, readErr := neteaseProcReadProcessMemory.Call(uintptr(handle), address,
		uintptr(unsafe.Pointer(&buffer[0])), uintptr(size), uintptr(unsafe.Pointer(&read)))
	if ok == 0 || read != uintptr(size) {
		return nil, fmt.Errorf("ReadProcessMemory: %v", readErr)
	}
	return buffer, nil
}

func readNeteaseInt32(handle syscall.Handle, address uintptr) (int32, error) {
	data, err := readNeteaseBytes(handle, address, 4)
	if err != nil {
		return 0, err
	}
	return int32(uint32(data[0]) | uint32(data[1])<<8 | uint32(data[2])<<16 | uint32(data[3])<<24), nil
}

func readNeteaseFloat64(handle syscall.Handle, address uintptr) (float64, error) {
	data, err := readNeteaseBytes(handle, address, 8)
	if err != nil {
		return 0, err
	}
	bits := uint64(data[0]) | uint64(data[1])<<8 | uint64(data[2])<<16 | uint64(data[3])<<24 |
		uint64(data[4])<<32 | uint64(data[5])<<40 | uint64(data[6])<<48 | uint64(data[7])<<56
	return math.Float64frombits(bits), nil
}
