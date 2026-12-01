//go:build windows

package main

import (
	"os"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	kernel32DLL            = syscall.NewLazyDLL("kernel32.dll")
	getSystemTimesProc     = kernel32DLL.NewProc("GetSystemTimes")
	globalMemoryStatusProc = kernel32DLL.NewProc("GlobalMemoryStatusEx")
	getDiskFreeSpaceProc   = kernel32DLL.NewProc("GetDiskFreeSpaceExW")
	getTickCount64Proc     = kernel32DLL.NewProc("GetTickCount64")
)

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

var cpuSample struct {
	sync.Mutex
	idle uint64
	busy uint64
	at   time.Time
}

func filetimeValue(ft syscall.Filetime) uint64 {
	return uint64(ft.HighDateTime)<<32 | uint64(ft.LowDateTime)
}

func readSystemTimes() (idle, busy uint64, err error) {
	var idleFt, kernelFt, userFt syscall.Filetime
	r, _, callErr := getSystemTimesProc.Call(
		uintptr(unsafe.Pointer(&idleFt)),
		uintptr(unsafe.Pointer(&kernelFt)),
		uintptr(unsafe.Pointer(&userFt)),
	)
	if r == 0 {
		return 0, 0, callErr
	}
	idle = filetimeValue(idleFt)
	kernel := filetimeValue(kernelFt)
	user := filetimeValue(userFt)
	// kernel 时间包含 idle，因此总时间是 kernel + user。
	return idle, kernel + user, nil
}

func cpuPercentNow() float64 {
	idle, busy, err := readSystemTimes()
	if err != nil {
		return -1
	}
	cpuSample.Lock()
	defer cpuSample.Unlock()
	now := time.Now()
	if cpuSample.at.IsZero() || now.Sub(cpuSample.at) < 120*time.Millisecond {
		cpuSample.idle, cpuSample.busy, cpuSample.at = idle, busy, now
		return -1
	}
	idleDelta := idle - cpuSample.idle
	busyDelta := busy - cpuSample.busy
	cpuSample.idle, cpuSample.busy, cpuSample.at = idle, busy, now
	if busyDelta == 0 || idleDelta > busyDelta {
		return 0
	}
	return float64(busyDelta-idleDelta) / float64(busyDelta) * 100
}

func readSystemInfo() (SystemInfo, error) {
	out := SystemInfo{Supported: true}

	cpu := cpuPercentNow()
	if cpu < 0 {
		// 第一次调用没有历史样本，短暂等待后补一次。
		time.Sleep(120 * time.Millisecond)
		cpu = cpuPercentNow()
	}
	if cpu < 0 {
		cpu = 0
	}
	out.CPUPercent = cpu

	var mem memoryStatusEx
	mem.Length = uint32(unsafe.Sizeof(mem))
	if r, _, callErr := globalMemoryStatusProc.Call(uintptr(unsafe.Pointer(&mem))); r == 0 {
		return out, callErr
	}
	out.MemPercent = float64(mem.MemoryLoad)
	out.MemTotal = mem.TotalPhys
	out.MemUsed = mem.TotalPhys - mem.AvailPhys

	root := os.Getenv("SystemDrive")
	if root == "" {
		root = "C:"
	}
	root += `\`
	path, pathErr := syscall.UTF16PtrFromString(root)
	if pathErr == nil {
		var free, total, totalFree uint64
		r, _, _ := getDiskFreeSpaceProc.Call(
			uintptr(unsafe.Pointer(path)),
			uintptr(unsafe.Pointer(&free)),
			uintptr(unsafe.Pointer(&total)),
			uintptr(unsafe.Pointer(&totalFree)),
		)
		if r != 0 && total > 0 {
			out.DiskTotal = total
			out.DiskFree = free
			out.DiskPercent = float64(total-free) / float64(total) * 100
		}
	}

	if r, _, _ := getTickCount64Proc.Call(); r > 0 {
		out.UptimeSecond = uint64(r) / 1000
	}
	return out, nil
}
