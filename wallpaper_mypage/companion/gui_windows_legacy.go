//go:build windows && arm64

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

// legacy 仅用于 Windows ARM64：Fyne 的 Windows 构建链目前没有 arm64 产物，
// 因此 arm64 保留原有 Win32/GDI 面板；amd64 使用 Fyne。

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	comdlg32 = syscall.NewLazyDLL("comdlg32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	pRegisterClassExW      = user32.NewProc("RegisterClassExW")
	pCreateWindowExW       = user32.NewProc("CreateWindowExW")
	pDefWindowProcW        = user32.NewProc("DefWindowProcW")
	pGetMessageW           = user32.NewProc("GetMessageW")
	pTranslateMessage      = user32.NewProc("TranslateMessage")
	pDispatchMessageW      = user32.NewProc("DispatchMessageW")
	pPostQuitMessage       = user32.NewProc("PostQuitMessage")
	pPostMessageW          = user32.NewProc("PostMessageW")
	pShowWindow            = user32.NewProc("ShowWindow")
	pUpdateWindow          = user32.NewProc("UpdateWindow")
	pDestroyWindow         = user32.NewProc("DestroyWindow")
	pBeginPaint            = user32.NewProc("BeginPaint")
	pEndPaint              = user32.NewProc("EndPaint")
	pGetClientRect         = user32.NewProc("GetClientRect")
	pInvalidateRect        = user32.NewProc("InvalidateRect")
	pSetTimer              = user32.NewProc("SetTimer")
	pKillTimer             = user32.NewProc("KillTimer")
	pSendMessageW          = user32.NewProc("SendMessageW")
	pMessageBoxW           = user32.NewProc("MessageBoxW")
	pEnableWindow          = user32.NewProc("EnableWindow")
	pLoadCursorW           = user32.NewProc("LoadCursorW")
	pLoadIconW             = user32.NewProc("LoadIconW")
	pDestroyIcon           = user32.NewProc("DestroyIcon")
	pGetModuleHandleW      = syscall.NewLazyDLL("kernel32.dll").NewProc("GetModuleHandleW")
	pAdjustWindowRectEx    = user32.NewProc("AdjustWindowRectEx")
	pSetProcessDPIAware    = user32.NewProc("SetProcessDPIAware")
	pGetDC                 = user32.NewProc("GetDC")
	pReleaseDC             = user32.NewProc("ReleaseDC")
	pGetDeviceCaps         = gdi32.NewProc("GetDeviceCaps")
	pDragAcceptFiles       = shell32.NewProc("DragAcceptFiles")
	pDragQueryFileW        = shell32.NewProc("DragQueryFileW")
	pDragFinish            = shell32.NewProc("DragFinish")
	pShellExecuteW         = shell32.NewProc("ShellExecuteW")
	pOpenClipboard         = user32.NewProc("OpenClipboard")
	pEmptyClipboard        = user32.NewProc("EmptyClipboard")
	pSetClipboardData      = user32.NewProc("SetClipboardData")
	pCloseClipboard        = user32.NewProc("CloseClipboard")
	pGlobalAlloc           = syscall.NewLazyDLL("kernel32.dll").NewProc("GlobalAlloc")
	pGlobalLock            = syscall.NewLazyDLL("kernel32.dll").NewProc("GlobalLock")
	pGlobalUnlock          = syscall.NewLazyDLL("kernel32.dll").NewProc("GlobalUnlock")
	pGetOpenFileNameW      = comdlg32.NewProc("GetOpenFileNameW")
	pCreateSolidBrush      = gdi32.NewProc("CreateSolidBrush")
	pCreatePen             = gdi32.NewProc("CreatePen")
	pDeleteObject          = gdi32.NewProc("DeleteObject")
	pSelectObject          = gdi32.NewProc("SelectObject")
	pSetBkMode             = gdi32.NewProc("SetBkMode")
	pSetTextColor          = gdi32.NewProc("SetTextColor")
	pCreateFontW           = gdi32.NewProc("CreateFontW")
	pDrawTextW             = user32.NewProc("DrawTextW")
	pRoundRect             = gdi32.NewProc("RoundRect")
	pFillRect              = user32.NewProc("FillRect")
	pGetStockObject        = gdi32.NewProc("GetStockObject")
	pCreateCompatibleDC    = gdi32.NewProc("CreateCompatibleDC")
	pCreateCompatibleBmp   = gdi32.NewProc("CreateCompatibleBitmap")
	pBitBlt                = gdi32.NewProc("BitBlt")
	pDeleteDC              = gdi32.NewProc("DeleteDC")
	pDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
	pCreatePopupMenu       = user32.NewProc("CreatePopupMenu")
	pAppendMenuW           = user32.NewProc("AppendMenuW")
	pTrackPopupMenu        = user32.NewProc("TrackPopupMenu")
	pGetCursorPos          = user32.NewProc("GetCursorPos")
	pDestroyMenu           = user32.NewProc("DestroyMenu")
	pSetForegroundWindow   = user32.NewProc("SetForegroundWindow")
	pShellNotifyIconW      = shell32.NewProc("Shell_NotifyIconW")
	pFindWindowW           = user32.NewProc("FindWindowW")
	pExtractIconExW        = shell32.NewProc("ExtractIconExW")
)

const (
	wsOverlapped   = 0x00000000
	wsCaption      = 0x00C00000
	wsSysMenu      = 0x00080000
	wsMinimizeBox  = 0x00020000
	wsVisible      = 0x10000000
	wsChild        = 0x40000000
	wsTabStop      = 0x00010000
	wsClipChildren = 0x02000000
	bsOwnerDraw    = 0x0000000B

	csHRedraw = 0x0002
	csVRedraw = 0x0001
	swShow    = 5
	swHide    = 0
	swRestore = 9
	// SW_SHOWMINNOACTIVE：托盘不可用时回退到任务栏，不抢焦点。
	swShowMinNoActive = 7

	wmCreate        = 0x0001
	wmDestroy       = 0x0002
	wmPaint         = 0x000F
	wmClose         = 0x0010
	wmEraseBkgnd    = 0x0014
	wmDrawItem      = 0x002B
	wmCommand       = 0x0111
	wmTimer         = 0x0113
	wmDropFiles     = 0x0233
	wmSetFont       = 0x0030
	wmApp           = 0x8000
	wmAppDone       = wmApp + 1
	wmAppFailed     = wmApp + 2
	wmAppHide       = wmApp + 3
	wmAppTray       = wmApp + 10
	wmLButtonDblClk = 0x0203
	wmRButtonUp     = 0x0205

	bnClicked     = 0
	odsSelected   = 0x0001
	odsDisabled   = 0x0004
	dtLeft        = 0x0000
	dtCenter      = 0x0001
	dtVCenter     = 0x0004
	dtSingleLine  = 0x0020
	dtWordBreak   = 0x0010
	dtEndEllipsis = 0x8000
	dtNoPrefix    = 0x0800

	psSolid        = 0
	psDot          = 2
	nullBrush      = 5
	defaultGUIFont = 17

	mbOK              = 0x0000
	mbYesNo           = 0x0004
	mbIconError       = 0x0010
	mbIconQuestion    = 0x0020
	mbIconInformation = 0x0040
	idYes             = 6

	cfUnicodeText    = 13
	gmemMoveable     = 0x0042
	ofnFileMustExist = 0x00001000
	ofnPathMustExist = 0x00000800
	ofnExplorer      = 0x00080000
	ofnNoChangeDir   = 0x00000008
	ofnHideReadOnly  = 0x00000004
	srcCopy          = 0x00CC0020

	tpmReturnCmd = 0x0100
	mfString     = 0x00000000
	mfSeparator  = 0x00000800
	nimAdd       = 0
	nimModify    = 1
	nimDelete    = 2
	nifMessage   = 0x00000001
	nifIcon      = 0x00000002
	nifTip       = 0x00000004
	nifInfo      = 0x00000010
	niifInfo     = 0x00000001
)

const (
	idCopy = 1001 + iota
	idChoose
	idConvert
	idFolder
	idQHigh
	idQMid
	idQLow
	idAuto
	idFormat
	idGPU
)

const idFormatBase = 3000

const (
	idTrayOpen = 2001 + iota
	idTrayCopy
	idTrayFFmpeg
	idTrayQuit
)

type rect struct{ Left, Top, Right, Bottom int32 }

type point struct{ X, Y int32 }

type msg struct {
	Hwnd    syscall.Handle
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type paintStruct struct {
	Hdc        syscall.Handle
	FErase     int32
	RcPaint    rect
	FRestore   int32
	FIncUpdate int32
	Rgb        [32]byte
}

type drawItemStruct struct {
	CtlType    uint32
	CtlID      uint32
	ItemID     uint32
	ItemAction uint32
	ItemState  uint32
	HwndItem   syscall.Handle
	HDC        syscall.Handle
	RcItem     rect
	ItemData   uintptr
}

type wndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     syscall.Handle
	HIcon         syscall.Handle
	HCursor       syscall.Handle
	HbrBackground syscall.Handle
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       syscall.Handle
}

type openFileNameW struct {
	StructSize    uint32
	Owner         syscall.Handle
	Filter        *uint16
	CustomFilter  *uint16
	MaxCustFilter uint32
	FilterIndex   uint32
	File          *uint16
	MaxFile       uint32
	FileTitle     *uint16
	MaxFileTitle  uint32
	InitialDir    *uint16
	Title         *uint16
	Flags         uint32
	FileOffset    uint16
	FileExtension uint16
	DefExt        *uint16
	CustData      uintptr
	Hook          uintptr
	TemplateName  *uint16
	ReservedPtr   unsafe.Pointer
	ReservedInt   uint32
	FlagsEx       uint32
}

type notifyIconData struct {
	CbSize            uint32
	HWnd              syscall.Handle
	UID               uint32
	UFlags            uint32
	UCallbackMessage  uint32
	HIcon             syscall.Handle
	SzTip             [128]uint16
	DwState           uint32
	DwStateMask       uint32
	SzInfo            [256]uint16
	UTimeoutOrVersion uint32
	SzInfoTitle       [64]uint16
	DwInfoFlags       uint32
	GuidItem          [16]byte
	HBalloonIcon      syscall.Handle
}

type guiButton struct {
	hwnd    syscall.Handle
	text    string
	primary bool
}

type guiState struct {
	busy     bool
	auto     bool
	file     string
	output   string
	status   string
	progress float64
	lastErr  string
}

type companionGUI struct {
	srv        *Server
	hwnd       syscall.Handle
	scale      float64
	ffmpeg     string
	gpu        GPUInfo
	installing bool
	format     string
	useGPU     bool

	fontTitle  syscall.Handle
	fontBody   syscall.Handle
	fontSmall  syscall.Handle
	fontButton syscall.Handle
	fontMono   syscall.Handle

	buttons map[int]*guiButton
	quality int
	spin    int
	timer   uintptr

	mu         sync.Mutex
	state      guiState
	cancel     context.CancelFunc
	lastCount  int
	exiting    bool
	trayIcon   syscall.Handle
	trayAdded  bool
	trayHinted bool
}

const companionWindowClass = "WallpaperMypageCompanion"

var activeGUI *companionGUI

func rgb(r, g, b uint8) uint32 {
	return uint32(r) | uint32(g)<<8 | uint32(b)<<16
}

var (
	colBg     = rgb(10, 13, 19)
	colPanel  = rgb(19, 24, 34)
	colPanel2 = rgb(14, 19, 27)
	colBorder = rgb(38, 48, 63)
	colText   = rgb(244, 247, 251)
	colMuted  = rgb(138, 151, 170)
	colAccent = rgb(122, 162, 247)
	colGreen  = rgb(74, 222, 128)
	colDanger = rgb(248, 113, 113)
	colDark   = rgb(9, 13, 20)
)

func u16(s string) uintptr {
	p, _ := syscall.UTF16PtrFromString(s)
	return uintptr(unsafe.Pointer(p))
}

func (g *companionGUI) sc(v int) int {
	if g.scale <= 0 {
		g.scale = 1
	}
	return int(float64(v) * g.scale)
}

func rectOf(x, y, w, h int) rect {
	return rect{int32(x), int32(y), int32(x + w), int32(y + h)}
}

func (g *companionGUI) layout() (client rect, header, service, convert, drop, copyBtn, qHigh, qMid, qLow, convertBtn, folderBtn, progress rect) {
	pGetClientRect.Call(uintptr(g.hwnd), uintptr(unsafe.Pointer(&client)))
	w := int(client.Right)
	if w < g.sc(560) {
		w = g.sc(560)
	}
	m := g.sc(24)
	header = rectOf(m, g.sc(20), w-m*2, g.sc(54))
	service = rectOf(m, g.sc(84), w-m*2, g.sc(118))
	convert = rectOf(m, g.sc(216), w-m*2, g.sc(122))
	copyBtn = rectOf(int(service.Right)-g.sc(132), int(service.Top)+g.sc(14), g.sc(116), g.sc(30))
	// 转换 UI 已移到网页插件；这里保留空矩形，避免旧绘制/事件代码误命中。
	drop = rect{}
	qHigh = rect{}
	qMid = rect{}
	qLow = rect{}
	convertBtn = rect{}
	folderBtn = rect{}
	progress = rect{}
	return
}

func (g *companionGUI) formatRect() rect {
	_, _, _, convert, _, _, _, _, _, _, _, _ := g.layout()
	return rectOf(int(convert.Left)+g.sc(16), int(convert.Top)+g.sc(224), g.sc(196), g.sc(30))
}

func (g *companionGUI) gpuRect() rect {
	_, _, _, convert, _, _, _, _, _, _, _, _ := g.layout()
	return rectOf(int(convert.Left)+g.sc(224), int(convert.Top)+g.sc(224), g.sc(244), g.sc(30))
}

func (g *companionGUI) createFont(height int, weight int, face string) syscall.Handle {
	h, _, _ := pCreateFontW.Call(
		uintptr(-g.sc(height)), 0, 0, 0, uintptr(weight), 0, 0, 0,
		1, 0, 0, 5, 0, u16(face),
	)
	if h == 0 {
		h, _, _ = pGetStockObject.Call(defaultGUIFont)
	}
	return syscall.Handle(h)
}

func (g *companionGUI) addButton(id int, text string, r rect, primary bool) {
	h, _, _ := pCreateWindowExW.Call(
		0, u16("BUTTON"), u16(text),
		uintptr(wsChild|wsVisible|wsTabStop|bsOwnerDraw),
		uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top),
		uintptr(g.hwnd), uintptr(id), 0, 0,
	)
	if h == 0 {
		return
	}
	pSendMessageW.Call(h, wmSetFont, uintptr(g.fontButton), 1)
	g.buttons[id] = &guiButton{hwnd: syscall.Handle(h), text: text, primary: primary}
}

func (g *companionGUI) createButtons() {
	_, _, _, _, _, copyBtn, _, _, _, _, _, _ := g.layout()
	g.buttons = map[int]*guiButton{}
	g.addButton(idCopy, "复制地址", copyBtn, false)
	g.updateButtons()
}

func dropWidth(g *companionGUI) int32 {
	_, _, _, convert, _, _, _, _, _, _, _, _ := g.layout()
	return convert.Right - convert.Left - int32(g.sc(32))
}

func (g *companionGUI) updateButtons() {
	st := g.snapshot()
	for id, btn := range g.buttons {
		enabled := true
		switch id {
		case idChoose:
			enabled = !st.busy
		case idConvert:
			enabled = !st.busy && !g.installing && st.file != "" && g.ffmpeg != ""
		case idQHigh, idQMid, idQLow:
			enabled = !st.busy
		case idAuto:
			enabled = !st.busy
		case idFormat, idGPU:
			enabled = !st.busy
		case idFolder:
			_, err := os.Stat(st.output)
			enabled = st.output != "" && err == nil
		}
		var flag uintptr
		if enabled {
			flag = 1
		}
		pEnableWindow.Call(uintptr(btn.hwnd), flag)
		pInvalidateRect.Call(uintptr(btn.hwnd), 0, 1)
	}
	if btn := g.buttons[idConvert]; btn != nil {
		if st.busy {
			btn.text = "转换中…"
		} else {
			btn.text = "开始转换"
		}
	}
	if btn := g.buttons[idAuto]; btn != nil {
		if st.auto {
			btn.text = "自动转换：开"
		} else {
			btn.text = "自动转换：关"
		}
	}
	if btn := g.buttons[idFormat]; btn != nil {
		f, ok := FindTargetFormat(g.format)
		if !ok {
			f, _ = FindTargetFormat("webm")
		}
		btn.text = "格式：" + strings.ToUpper(f.Ext)
	}
	if btn := g.buttons[idGPU]; btn != nil {
		btn.text = g.gpuButtonText()
	}
}

func (g *companionGUI) gpuButtonText() string {
	if !g.useGPU {
		return "GPU：关（软件）"
	}
	switch g.gpu.Preferred {
	case "nvenc":
		return "GPU：自动（NVENC）"
	case "qsv":
		return "GPU：自动（QSV）"
	case "amf":
		return "GPU：自动（AMF）"
	case "videotoolbox":
		return "GPU：自动（VideoToolbox）"
	case "vaapi":
		return "GPU：自动（VAAPI）"
	default:
		return "GPU：自动（软件）"
	}
}

func (g *companionGUI) snapshot() guiState {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.state
}

func (g *companionGUI) setState(fn func(*guiState)) {
	g.mu.Lock()
	fn(&g.state)
	g.mu.Unlock()
	pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)
}

func (g *companionGUI) shortcutCount() int {
	g.srv.mu.RLock()
	defer g.srv.mu.RUnlock()
	return len(g.srv.snapshot.Items)
}

// ensureFFmpeg 在后台下载 ffmpeg；下载完成后自动刷新状态和按钮。
func (g *companionGUI) ensureFFmpeg() {
	g.mu.Lock()
	if g.installing {
		g.mu.Unlock()
		return
	}
	g.installing = true
	g.state.status = "正在下载 ffmpeg…"
	g.state.lastErr = ""
	g.mu.Unlock()
	g.updateButtons()
	pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)

	go func() {
		path, err := EnsureFFmpeg(context.Background(), func(_ float64, stage string) {
			if stage == "" {
				return
			}
			g.mu.Lock()
			g.state.status = stage
			g.mu.Unlock()
			pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)
		})
		gpu := gpuForFFmpeg(path)
		g.mu.Lock()
		g.installing = false
		auto := g.state.auto
		hasFile := g.state.file != ""
		if err != nil {
			g.state.lastErr = err.Error()
			g.state.status = "ffmpeg 下载失败"
		} else {
			g.ffmpeg = path
			g.gpu = gpu
			g.state.status = "ffmpeg 已就绪 · " + path
		}
		g.mu.Unlock()
		g.updateButtons()
		pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)
		if err == nil && auto && hasFile {
			g.startConvert()
		}
	}()
}

func (g *companionGUI) setFile(path string) {
	path = strings.TrimSpace(path)
	if path == "" || g.snapshot().busy {
		return
	}
	out := DefaultOutputPath(path, g.format)
	g.setState(func(s *guiState) {
		s.file = path
		s.output = out
		s.status = "已选择 · " + filepath.Base(path)
		s.progress = 0
		s.lastErr = ""
	})
	g.updateButtons()
	if st := g.snapshot(); st.auto {
		if g.ffmpeg == "" {
			g.ensureFFmpeg()
		} else {
			g.startConvert()
		}
	}
}

func (g *companionGUI) setFormat(ext string) {
	f, ok := FindTargetFormat(ext)
	if !ok {
		return
	}
	g.format = f.Ext
	g.mu.Lock()
	if g.state.file != "" {
		g.state.output = DefaultOutputPath(g.state.file, f.Ext)
	}
	g.state.status = "目标格式 · " + f.Label
	g.state.progress = 0
	g.state.lastErr = ""
	g.mu.Unlock()
	g.updateButtons()
	pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)
}

func (g *companionGUI) chooseFile() {
	fileBuf := make([]uint16, 2048)
	filter, _ := syscall.UTF16FromString("媒体文件 (*.mp4;*.mov;*.mkv;*.avi;*.webm;*.m4v;*.wmv;*.mp3;*.wav;*.flac;*.m4a;*.ogg;*.opus;*.png;*.jpg;*.jpeg;*.webp)\x00*.mp4;*.mov;*.mkv;*.avi;*.webm;*.m4v;*.wmv;*.mp3;*.wav;*.flac;*.m4a;*.ogg;*.opus;*.png;*.jpg;*.jpeg;*.webp\x00所有文件 (*.*)\x00*.*\x00\x00")
	title, _ := syscall.UTF16FromString("选择要转换的媒体文件")
	f, _ := FindTargetFormat(g.format)
	defExt, _ := syscall.UTF16FromString(f.Ext)
	ofn := openFileNameW{
		StructSize: uint32(unsafe.Sizeof(openFileNameW{})),
		Owner:      g.hwnd,
		Filter:     &filter[0],
		File:       &fileBuf[0],
		MaxFile:    uint32(len(fileBuf)),
		Title:      &title[0],
		Flags:      ofnFileMustExist | ofnPathMustExist | ofnExplorer | ofnNoChangeDir | ofnHideReadOnly,
		DefExt:     &defExt[0],
	}
	ret, _, _ := pGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	if ret != 0 {
		g.setFile(syscall.UTF16ToString(fileBuf))
	}
}

func (g *companionGUI) startConvert() {
	st := g.snapshot()
	if st.busy || st.file == "" {
		return
	}
	if g.ffmpeg == "" {
		// 第一次转换时本机没有 ffmpeg：自动下载一份到用户目录，下载完再转。
		g.ensureFFmpeg()
		return
	}
	f, ok := FindTargetFormat(g.format)
	if !ok {
		g.message("目标格式无效", "请重新选择输出格式。", mbOK|mbIconError)
		return
	}
	output := st.output
	if output == "" {
		output = DefaultOutputPath(st.file, f.Ext)
	}
	ctx, cancel := context.WithCancel(context.Background())
	opts := ConvertOptions{Format: f.Ext, CRF: g.quality, UseGPU: g.useGPU, GPU: g.gpu}
	g.mu.Lock()
	g.cancel = cancel
	g.state.output = output
	g.state.busy = true
	g.state.progress = 0
	g.state.lastErr = ""
	g.state.status = "正在启动 ffmpeg…"
	g.mu.Unlock()
	g.updateButtons()
	pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)

	input := st.file
	go func() {
		err := ConvertFile(ctx, g.ffmpeg, input, output, opts, func(p float64, stage string) {
			g.mu.Lock()
			if p > g.state.progress {
				g.state.progress = p
			}
			if stage != "" {
				g.state.status = stage
			}
			g.mu.Unlock()
			pInvalidateRect.Call(uintptr(g.hwnd), 0, 0)
		})
		g.mu.Lock()
		g.state.busy = false
		if err != nil {
			g.state.lastErr = err.Error()
			g.state.status = "转换失败"
		} else {
			g.state.progress = 1
			g.state.status = "完成 · " + filepath.Base(output)
		}
		g.mu.Unlock()
		message := uintptr(wmAppDone)
		if err != nil {
			message = wmAppFailed
		}
		pPostMessageW.Call(uintptr(g.hwnd), message, 0, 0)
	}()
}

func (g *companionGUI) cancelConvert() {
	g.mu.Lock()
	cancel := g.cancel
	g.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (g *companionGUI) copyAddress() bool {
	text := "http://" + g.srv.addr + "/?token=" + g.srv.token
	if !g.setClipboard(text) {
		return false
	}
	g.setState(func(s *guiState) { s.status = "带 token 的地址已复制到剪贴板" })
	return true
}

func (g *companionGUI) setClipboard(text string) bool {
	utf16, _ := syscall.UTF16FromString(text)
	if len(utf16) == 0 {
		return false
	}
	if r, _, _ := pOpenClipboard.Call(uintptr(g.hwnd)); r == 0 {
		return false
	}
	defer pCloseClipboard.Call()
	pEmptyClipboard.Call()
	size := uintptr(len(utf16) * 2)
	h, _, _ := pGlobalAlloc.Call(gmemMoveable, size)
	if h == 0 {
		return false
	}
	ptr, _, _ := pGlobalLock.Call(h)
	if ptr == 0 {
		return false
	}
	dst := unsafe.Slice((*uint16)(unsafe.Pointer(ptr)), len(utf16))
	copy(dst, utf16)
	pGlobalUnlock.Call(h)
	if r, _, _ := pSetClipboardData.Call(cfUnicodeText, h); r == 0 {
		return false
	}
	return true
}

func (g *companionGUI) openFolder() {
	st := g.snapshot()
	if st.output == "" {
		return
	}
	verb, _ := syscall.UTF16PtrFromString("open")
	file, _ := syscall.UTF16PtrFromString("explorer.exe")
	params, _ := syscall.UTF16PtrFromString("/select,\"" + st.output + "\"")
	pShellExecuteW.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(file)), uintptr(unsafe.Pointer(params)), 0, 1)
}

func (g *companionGUI) message(title, text string, flags uintptr) {
	pMessageBoxW.Call(uintptr(g.hwnd), u16(text), u16(title), flags)
}

func (g *companionGUI) showFormatMenu() {
	menu, _, _ := pCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer pDestroyMenu.Call(menu)
	for i, f := range TargetFormats() {
		if i == 6 || i == 12 {
			pAppendMenuW.Call(menu, mfSeparator, 0, 0)
		}
		text, _ := syscall.UTF16FromString(f.Label)
		pAppendMenuW.Call(menu, mfString, uintptr(idFormatBase+i), uintptr(unsafe.Pointer(&text[0])))
	}
	var pt point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	pSetForegroundWindow.Call(uintptr(g.hwnd))
	cmd, _, _ := pTrackPopupMenu.Call(menu, tpmReturnCmd, uintptr(pt.X), uintptr(pt.Y), 0, uintptr(g.hwnd), 0)
	if int(cmd) >= idFormatBase && int(cmd) < idFormatBase+len(targetFormats) {
		g.setFormat(targetFormats[int(cmd)-idFormatBase].Ext)
	}
}

func (g *companionGUI) toggleGPU() {
	g.useGPU = !g.useGPU
	g.setState(func(s *guiState) {
		if g.useGPU {
			if g.gpu.Preferred != "" {
				s.status = "GPU 加速：自动（" + g.gpu.Summary() + "）"
			} else {
				s.status = "GPU 加速：自动 · 未发现硬件编码器，将使用软件编码"
			}
		} else {
			s.status = "GPU 加速已关闭 · 使用软件编码"
		}
	})
	g.updateButtons()
}

func (g *companionGUI) handleCommand(id int) {
	switch id {
	case idTrayOpen:
		g.showWindow()
		return
	case idTrayCopy:
		if g.copyAddress() {
			g.notifyTray("Mypage companion", "带 token 的服务地址已复制到剪贴板。")
		} else {
			g.notifyTray("Mypage companion", "复制失败，请打开面板后点「复制地址」。")
		}
		return
	case idTrayFFmpeg:
		g.ensureFFmpeg()
		return
	case idTrayQuit:
		g.requestExit()
		return
	case idCopy:
		g.copyAddress()
	case idChoose:
		g.chooseFile()
	case idConvert:
		g.startConvert()
	case idFolder:
		g.openFolder()
	case idFormat:
		g.showFormatMenu()
		return
	case idGPU:
		g.toggleGPU()
		return
	case idQHigh:
		g.quality = QualityHigh
	case idQMid:
		g.quality = QualityBalanced
	case idQLow:
		g.quality = QualitySmall
	case idAuto:
		g.setState(func(s *guiState) {
			s.auto = !s.auto
			if s.auto {
				s.status = "自动转换已开启 · 选择视频后立即开始"
			} else {
				s.status = "自动转换已关闭 · 选择后点「开始转换」"
			}
		})
		g.updateButtons()
	default:
		if id >= idFormatBase && id < idFormatBase+len(targetFormats) {
			g.setFormat(targetFormats[id-idFormatBase].Ext)
		}
		return
	}
	for _, qid := range []int{idQHigh, idQMid, idQLow} {
		if btn := g.buttons[qid]; btn != nil {
			pInvalidateRect.Call(uintptr(btn.hwnd), 0, 1)
		}
	}
}

func (g *companionGUI) fillRound(hdc syscall.Handle, r rect, radius int, fill, border uint32) {
	brush, _, _ := pCreateSolidBrush.Call(uintptr(fill))
	pen, _, _ := pCreatePen.Call(psSolid, 1, uintptr(border))
	oldBrush, _, _ := pSelectObject.Call(uintptr(hdc), brush)
	oldPen, _, _ := pSelectObject.Call(uintptr(hdc), pen)
	pRoundRect.Call(uintptr(hdc), uintptr(r.Left), uintptr(r.Top), uintptr(r.Right), uintptr(r.Bottom), uintptr(g.sc(radius*2)), uintptr(g.sc(radius*2)))
	pSelectObject.Call(uintptr(hdc), oldBrush)
	pSelectObject.Call(uintptr(hdc), oldPen)
	pDeleteObject.Call(brush)
	pDeleteObject.Call(pen)
}

func (g *companionGUI) dashedRound(hdc syscall.Handle, r rect, radius int, fill, border uint32) {
	brush, _, _ := pCreateSolidBrush.Call(uintptr(fill))
	pen, _, _ := pCreatePen.Call(psDot, 1, uintptr(border))
	oldBrush, _, _ := pSelectObject.Call(uintptr(hdc), brush)
	oldPen, _, _ := pSelectObject.Call(uintptr(hdc), pen)
	pRoundRect.Call(uintptr(hdc), uintptr(r.Left), uintptr(r.Top), uintptr(r.Right), uintptr(r.Bottom), uintptr(g.sc(radius*2)), uintptr(g.sc(radius*2)))
	pSelectObject.Call(uintptr(hdc), oldBrush)
	pSelectObject.Call(uintptr(hdc), oldPen)
	pDeleteObject.Call(brush)
	pDeleteObject.Call(pen)
}

func (g *companionGUI) text(hdc syscall.Handle, s string, r rect, font syscall.Handle, color uint32, flags uintptr) {
	old, _, _ := pSelectObject.Call(uintptr(hdc), uintptr(font))
	pSetBkMode.Call(uintptr(hdc), 1)
	pSetTextColor.Call(uintptr(hdc), uintptr(color))
	ptr, _ := syscall.UTF16PtrFromString(s)
	pDrawTextW.Call(uintptr(hdc), uintptr(unsafe.Pointer(ptr)), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags)
	pSelectObject.Call(uintptr(hdc), old)
}

func (g *companionGUI) drawButton(dis *drawItemStruct) {
	btn := g.buttons[int(dis.CtlID)]
	if btn == nil {
		return
	}
	w := int(dis.RcItem.Right - dis.RcItem.Left)
	h := int(dis.RcItem.Bottom - dis.RcItem.Top)
	selected := int(dis.CtlID) == idQHigh && g.quality == QualityHigh ||
		int(dis.CtlID) == idQMid && g.quality == QualityBalanced ||
		int(dis.CtlID) == idQLow && g.quality == QualitySmall
	pressed := dis.ItemState&odsSelected != 0
	disabled := dis.ItemState&odsDisabled != 0
	fill := colPanel
	border := colBorder
	textColor := colText
	if btn.primary || selected {
		fill = colAccent
		border = colAccent
		textColor = colDark
	}
	if pressed && !disabled {
		fill = rgb(96, 136, 224)
	}
	if disabled {
		fill = colPanel2
		border = colBorder
		textColor = rgb(94, 104, 119)
	}
	if int(dis.CtlID) == idFormat {
		fill = colPanel2
		border = colAccent
		textColor = colText
	}
	if int(dis.CtlID) == idGPU && g.useGPU && g.gpu.Preferred != "" {
		border = colGreen
		textColor = colGreen
	}
	g.fillRound(dis.HDC, dis.RcItem, 8, fill, border)
	g.text(dis.HDC, btn.text, dis.RcItem, g.fontButton, textColor, dtCenter|dtVCenter|dtSingleLine|dtNoPrefix)
	_ = w
	_ = h
}

func (g *companionGUI) paint() {
	var ps paintStruct
	hdc, _, _ := pBeginPaint.Call(uintptr(g.hwnd), uintptr(unsafe.Pointer(&ps)))
	if hdc == 0 {
		return
	}
	defer pEndPaint.Call(uintptr(g.hwnd), uintptr(unsafe.Pointer(&ps)))
	var client rect
	pGetClientRect.Call(uintptr(g.hwnd), uintptr(unsafe.Pointer(&client)))
	w := int(client.Right)
	h := int(client.Bottom)
	memDC, _, _ := pCreateCompatibleDC.Call(hdc)
	bmp, _, _ := pCreateCompatibleBmp.Call(hdc, uintptr(w), uintptr(h))
	old, _, _ := pSelectObject.Call(memDC, bmp)
	g.paintContent(syscall.Handle(memDC), client)
	pBitBlt.Call(hdc, 0, 0, uintptr(w), uintptr(h), memDC, 0, 0, srcCopy)
	pSelectObject.Call(memDC, old)
	pDeleteObject.Call(bmp)
	pDeleteDC.Call(memDC)
}

func (g *companionGUI) paintContent(hdc syscall.Handle, client rect) {
	brush, _, _ := pCreateSolidBrush.Call(uintptr(colBg))
	pFillRect.Call(uintptr(hdc), uintptr(unsafe.Pointer(&client)), brush)
	pDeleteObject.Call(brush)

	_, _, service, convert, _, _, _, _, _, _, _, _ := g.layout()
	// 顶部品牌
	g.fillRound(hdc, rectOf(g.sc(24), g.sc(20), g.sc(40), g.sc(40)), 12, colAccent, colAccent)
	g.text(hdc, "M", rectOf(g.sc(24), g.sc(24), g.sc(40), g.sc(36)), g.fontTitle, colDark, dtCenter|dtVCenter|dtSingleLine)
	g.text(hdc, "Mypage（UI）", rectOf(g.sc(76), g.sc(18), g.sc(360), g.sc(30)), g.fontTitle, colText, dtLeft|dtVCenter|dtSingleLine)
	g.text(hdc, "wallpaper_mypage companion  ·  v"+version, rectOf(g.sc(76), g.sc(46), g.sc(430), g.sc(20)), g.fontSmall, colMuted, dtLeft|dtVCenter|dtSingleLine)

	// 服务面板
	g.fillRound(hdc, service, 12, colPanel, colBorder)
	g.text(hdc, "本地伴生服务", rectOf(int(service.Left)+g.sc(16), int(service.Top)+g.sc(10), g.sc(260), g.sc(20)), g.fontSmall, colMuted, dtLeft|dtVCenter|dtSingleLine)
	addr := "http://" + g.srv.addr
	g.text(hdc, addr, rectOf(int(service.Left)+g.sc(16), int(service.Top)+g.sc(28), g.sc(460), g.sc(24)), g.fontMono, colText, dtLeft|dtVCenter|dtSingleLine|dtEndEllipsis)
	g.text(hdc, "?token=••••••••  ·  仅监听本机回环", rectOf(int(service.Left)+g.sc(16), int(service.Top)+g.sc(50), g.sc(460), g.sc(18)), g.fontSmall, colMuted, dtLeft|dtVCenter|dtSingleLine)
	g.text(hdc, "●", rectOf(int(service.Left)+g.sc(16), int(service.Top)+g.sc(72), g.sc(12), g.sc(16)), g.fontSmall, colGreen, dtLeft|dtVCenter|dtSingleLine)
	g.text(hdc, fmt.Sprintf("运行中  ·  %d 个快捷方式  ·  媒体键 / 剪贴板 / 系统信息 / 壁纸库 / 格式转换 API", g.shortcutCount()),
		rectOf(int(service.Left)+g.sc(30), int(service.Top)+g.sc(71), g.sc(520), g.sc(18)), g.fontSmall, colMuted, dtLeft|dtVCenter|dtSingleLine|dtEndEllipsis)

	// 转换 UI 在网页插件里；这里只说明后端能力，不再放拖放区和转换按钮。
	g.fillRound(hdc, convert, 12, colPanel, colBorder)
	g.text(hdc, "格式转换 · 网页插件", rectOf(int(convert.Left)+g.sc(16), int(convert.Top)+g.sc(10), g.sc(280), g.sc(22)), g.fontBody, colText, dtLeft|dtVCenter|dtSingleLine)
	g.text(hdc, "在壁纸设置 → 插件安装「格式转换」", rectOf(int(convert.Left)+g.sc(16), int(convert.Top)+g.sc(38), int(convert.Right-convert.Left)-g.sc(32), g.sc(18)), g.fontSmall, colAccent, dtLeft|dtVCenter|dtSingleLine)
	g.text(hdc, "安装后把视频 / 音频 / 图片拖进卡片，选择格式并查看进度。", rectOf(int(convert.Left)+g.sc(16), int(convert.Top)+g.sc(58), int(convert.Right-convert.Left)-g.sc(32), g.sc(18)), g.fontSmall, colMuted, dtLeft|dtVCenter|dtSingleLine|dtEndEllipsis)
	ff := "未找到 ffmpeg · 首次转换会自动下载到用户目录（约 80MB）"
	if g.installing {
		ff = "正在下载 ffmpeg…"
	}
	ffColor := colDanger
	if g.ffmpeg != "" {
		ff = "后端 · " + g.ffmpeg + "  ·  " + g.gpu.Summary()
		ffColor = colMuted
	}
	g.text(hdc, ff, rectOf(int(convert.Left)+g.sc(16), int(convert.Top)+g.sc(84), int(convert.Right-convert.Left)-g.sc(32), g.sc(18)), g.fontSmall, ffColor, dtLeft|dtVCenter|dtSingleLine|dtEndEllipsis)

	// 底部
	g.text(hdc, "原生 Win32 GUI · 只做本机后端 · 转换界面在壁纸网页里", rectOf(g.sc(24), int(client.Bottom)-g.sc(22), int(client.Right)-g.sc(48), g.sc(16)), g.fontSmall, rgb(91, 103, 120), dtLeft|dtVCenter|dtSingleLine)
}

func (g *companionGUI) handleDrawItem(lparam uintptr) uintptr {
	dis := (*drawItemStruct)(unsafe.Pointer(lparam))
	g.drawButton(dis)
	return 1
}

func (g *companionGUI) handleDrop(wparam uintptr) {
	hdrop := syscall.Handle(wparam)
	buf := make([]uint16, 2048)
	n, _, _ := pDragQueryFileW.Call(uintptr(hdrop), 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	pDragFinish.Call(uintptr(hdrop))
	if n > 0 {
		g.setFile(syscall.UTF16ToString(buf))
	}
}

func (g *companionGUI) clickDrop(x, y int) {
	_, _, _, _, drop, _, _, _, _, _, _, _ := g.layout()
	if int32(x) >= drop.Left && int32(x) <= drop.Right && int32(y) >= drop.Top && int32(y) <= drop.Bottom {
		g.chooseFile()
	}
}

func copyUTF16(dst []uint16, value string) {
	src := syscall.StringToUTF16(value)
	copy(dst, src)
}

func (g *companionGUI) trayData(flags uint32) notifyIconData {
	n := notifyIconData{
		CbSize:           uint32(unsafe.Sizeof(notifyIconData{})),
		HWnd:             g.hwnd,
		UID:              1,
		UFlags:           flags,
		UCallbackMessage: wmAppTray,
		HIcon:            g.trayIcon,
	}
	copyUTF16(n.SzTip[:], "Mypage companion · 后台服务")
	return n
}

func (g *companionGUI) addTrayIcon() {
	if g.trayAdded || g.hwnd == 0 || g.trayIcon == 0 {
		return
	}
	n := g.trayData(nifMessage | nifIcon | nifTip)
	if r, _, _ := pShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&n))); r != 0 {
		g.trayAdded = true
	}
}

func (g *companionGUI) removeTrayIcon() {
	if !g.trayAdded {
		return
	}
	n := g.trayData(0)
	pShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&n)))
	g.trayAdded = false
}

func (g *companionGUI) updateTrayTip(tip string) {
	if !g.trayAdded {
		return
	}
	n := g.trayData(nifTip)
	copyUTF16(n.SzTip[:], tip)
	pShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&n)))
}

func (g *companionGUI) notifyTray(title, text string) {
	if !g.trayAdded {
		return
	}
	n := g.trayData(nifInfo)
	copyUTF16(n.SzInfoTitle[:], title)
	copyUTF16(n.SzInfo[:], text)
	n.DwInfoFlags = niifInfo
	n.UTimeoutOrVersion = 5000
	pShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&n)))
}

func (g *companionGUI) hideToTray() {
	if g.hwnd == 0 || g.exiting {
		return
	}
	if !g.trayAdded {
		g.addTrayIcon()
	}
	if !g.trayAdded {
		// 托盘不可用时不要凭空消失，退回到任务栏最小化。
		pShowWindow.Call(uintptr(g.hwnd), swShowMinNoActive)
		return
	}
	pShowWindow.Call(uintptr(g.hwnd), swHide)
	g.updateTrayTip("Mypage companion · 正在后台运行")
	if !g.trayHinted {
		g.trayHinted = true
		g.notifyTray("Mypage companion", "已隐藏到系统托盘，服务继续运行。右键托盘图标可打开面板或退出。")
	}
}

func (g *companionGUI) showWindow() {
	if g.hwnd == 0 {
		return
	}
	pShowWindow.Call(uintptr(g.hwnd), swRestore)
	pSetForegroundWindow.Call(uintptr(g.hwnd))
	g.updateTrayTip("Mypage companion · 正在运行")
}

func (g *companionGUI) showTrayMenu() {
	menu, _, _ := pCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer pDestroyMenu.Call(menu)
	pAppendMenuW.Call(menu, mfString, idTrayOpen, u16("打开面板"))
	pAppendMenuW.Call(menu, mfString, idTrayCopy, u16("复制服务地址"))
	if g.ffmpeg == "" {
		label := "下载 ffmpeg（约 80MB）"
		if g.installing {
			label = "正在下载 ffmpeg…"
		}
		pAppendMenuW.Call(menu, mfString, idTrayFFmpeg, u16(label))
	}
	pAppendMenuW.Call(menu, mfSeparator, 0, 0)
	pAppendMenuW.Call(menu, mfString, idTrayQuit, u16("退出 companion"))
	var pt point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	pSetForegroundWindow.Call(uintptr(g.hwnd))
	cmd, _, _ := pTrackPopupMenu.Call(menu, tpmReturnCmd, uintptr(pt.X), uintptr(pt.Y), 0, uintptr(g.hwnd), 0)
	// TrackPopupMenu 之后必须补一条消息，否则菜单可能残留在前台。
	pPostMessageW.Call(uintptr(g.hwnd), 0, 0, 0)
	if cmd != 0 {
		g.handleCommand(int(cmd))
	}
}

func (g *companionGUI) requestExit() {
	g.showWindow()
	if g.snapshot().busy {
		r, _, _ := pMessageBoxW.Call(uintptr(g.hwnd), u16("正在转换，确定要退出并终止 ffmpeg 吗？"), u16("wallpaper_mypage companion"), mbYesNo|mbIconQuestion)
		if int(r) != idYes {
			return
		}
		g.cancelConvert()
	}
	g.exiting = true
	pDestroyWindow.Call(uintptr(g.hwnd))
}

func activateExistingCompanion() bool {
	className, _ := syscall.UTF16PtrFromString(companionWindowClass)
	hwnd, _, _ := pFindWindowW.Call(uintptr(unsafe.Pointer(className)), 0)
	if hwnd == 0 {
		return false
	}
	pShowWindow.Call(hwnd, swRestore)
	pSetForegroundWindow.Call(hwnd)
	return true
}

func hideCompanionWindow() {
	g := activeGUI
	if g == nil || g.hwnd == 0 {
		return
	}
	pPostMessageW.Call(uintptr(g.hwnd), wmAppHide, 0, 0)
}

func (g *companionGUI) handleClose() {
	if g.exiting {
		pDestroyWindow.Call(uintptr(g.hwnd))
		return
	}
	g.hideToTray()
}

func (g *companionGUI) runMessageLoop() error {
	var m msg
	for {
		ret, _, _ := pGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) == -1 {
			return fmt.Errorf("GetMessage 失败")
		}
		if ret == 0 {
			break
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	return nil
}

func guiWndProc(hwnd, message, wparam, lparam uintptr) uintptr {
	g := activeGUI
	if g == nil {
		r, _, _ := pDefWindowProcW.Call(hwnd, message, wparam, lparam)
		return r
	}
	switch uint32(message) {
	case wmEraseBkgnd:
		return 1
	case wmPaint:
		g.paint()
		return 0
	case wmDrawItem:
		return g.handleDrawItem(lparam)
	case wmCommand:
		if int(wparam>>16) == bnClicked {
			g.handleCommand(int(wparam & 0xffff))
		}
		return 0
	case wmTimer:
		g.spin += 1
		count := g.shortcutCount()
		if count != g.lastCount {
			g.lastCount = count
			pInvalidateRect.Call(hwnd, 0, 0)
		}
		if g.snapshot().busy {
			pInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmDropFiles:
		g.handleDrop(wparam)
		return 0
	case 0x0202: // WM_LBUTTONUP
		x := int(int16(uint16(lparam)))
		y := int(int16(uint16(lparam >> 16)))
		g.clickDrop(x, y)
		return 0
	case wmAppHide:
		g.hideToTray()
		return 0
	case wmAppTray:
		switch uint32(lparam) & 0xffff {
		case wmLButtonDblClk:
			g.showWindow()
		case wmRButtonUp:
			g.showTrayMenu()
		}
		return 0
	case wmAppDone:
		st := g.snapshot()
		g.message("转换完成", "已生成："+st.output, mbOK|mbIconInformation)
		g.updateButtons()
		return 0
	case wmAppFailed:
		st := g.snapshot()
		g.message("转换失败", st.lastErr, mbOK|mbIconError)
		g.updateButtons()
		return 0
	case wmClose:
		g.handleClose()
		return 0
	case wmDestroy:
		g.removeTrayIcon()
		if activeGUI == g {
			activeGUI = nil
		}
		if g.timer != 0 {
			pKillTimer.Call(hwnd, g.timer)
		}
		pPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := pDefWindowProcW.Call(hwnd, message, wparam, lparam)
	return r
}

func dpiScale() float64 {
	pSetProcessDPIAware.Call()
	hdc, _, _ := pGetDC.Call(0)
	dpi, _, _ := pGetDeviceCaps.Call(hdc, 88)
	pReleaseDC.Call(0, hdc)
	if dpi == 0 {
		dpi = 96
	}
	scale := float64(dpi) / 96
	if scale < 1 {
		scale = 1
	}
	if scale > 1.5 {
		scale = 1.5
	}
	return scale
}

func loadCompanionIcon() syscall.Handle {
	exe, err := os.Executable()
	if err == nil {
		path, err := syscall.UTF16PtrFromString(exe)
		if err == nil {
			var large, small syscall.Handle
			if r, _, _ := pExtractIconExW.Call(uintptr(unsafe.Pointer(path)), 0, uintptr(unsafe.Pointer(&large)), uintptr(unsafe.Pointer(&small)), 1); r > 0 && large != 0 {
				if small != 0 {
					pDestroyIcon.Call(uintptr(small))
				}
				return large
			}
		}
	}
	icon, _, _ := pLoadIconW.Call(0, 32512)
	return syscall.Handle(icon)
}

func runGUI(s *Server, minimized bool) error {
	// Win32 窗口的消息队列属于创建窗口的那个 OS 线程。Go 调度器默认会把
	// goroutine 在不同线程之间迁移；一旦跑消息循环的 goroutine 被挪走，
	// 原窗口线程就再没人 GetMessage/DispatchMessage，Windows 会把窗口判定
	// 为“未响应”（AppHangB1），但 HTTP 服务仍正常。必须锁死 OS 线程。
	runtime.LockOSThread()
	g := &companionGUI{srv: s, quality: QualityBalanced, buttons: map[int]*guiButton{}}
	g.scale = dpiScale()
	g.ffmpeg = FindFFmpeg()
	g.gpu = DetectGPU(g.ffmpeg)
	g.format = "webm"
	g.useGPU = true
	g.state.auto = true
	activeGUI = g

	className, _ := syscall.UTF16PtrFromString(companionWindowClass)
	title, _ := syscall.UTF16PtrFromString("Mypage（UI） · wallpaper_mypage companion")
	hInst, _, _ := pGetModuleHandleW.Call(0)
	cursor, _, _ := pLoadCursorW.Call(0, 32512)
	icon := loadCompanionIcon()
	g.trayIcon = icon
	wc := wndClassExW{
		CbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		Style:         csHRedraw | csVRedraw,
		LpfnWndProc:   syscall.NewCallback(guiWndProc),
		HInstance:     syscall.Handle(hInst),
		HIcon:         icon,
		HCursor:       syscall.Handle(cursor),
		LpszClassName: className,
		HIconSm:       icon,
	}
	if atom, _, err := pRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		return fmt.Errorf("RegisterClassExW 失败：%v", err)
	}
	style := uintptr(wsOverlapped | wsCaption | wsSysMenu | wsMinimizeBox | wsClipChildren)
	wr := rect{0, 0, int32(g.sc(720)), int32(g.sc(376))}
	pAdjustWindowRectEx.Call(uintptr(unsafe.Pointer(&wr)), style, 0, 0)
	hwnd, _, err := pCreateWindowExW.Call(
		0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(title)), style,
		0x80000000, 0x80000000, uintptr(wr.Right-wr.Left), uintptr(wr.Bottom-wr.Top),
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowExW 失败：%v", err)
	}
	g.hwnd = syscall.Handle(hwnd)

	// Windows 10/11 深色标题栏。
	dark := int32(1)
	if r, _, _ := pDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&dark)), 4); r != 0 {
		pDwmSetWindowAttribute.Call(hwnd, 19, uintptr(unsafe.Pointer(&dark)), 4)
	}

	g.fontTitle = g.createFont(19, 600, "Microsoft YaHei UI")
	g.fontBody = g.createFont(13, 600, "Microsoft YaHei UI")
	g.fontSmall = g.createFont(11, 400, "Microsoft YaHei UI")
	g.fontButton = g.createFont(12, 600, "Microsoft YaHei UI")
	g.fontMono = g.createFont(12, 400, "Consolas")
	g.createButtons()
	g.addTrayIcon()
	pDragAcceptFiles.Call(hwnd, 0)
	show := swShow
	if minimized {
		show = swHide
		if !g.trayAdded {
			// 托盘创建失败时不要静默隐藏，退回任务栏。
			show = swShowMinNoActive
		}
	}
	pShowWindow.Call(hwnd, uintptr(show))
	pUpdateWindow.Call(hwnd)
	if minimized && g.trayAdded {
		g.trayHinted = true
		g.notifyTray("Mypage companion", "已在后台托盘运行，右键托盘图标可打开面板或退出。")
	}
	g.timer, _, _ = pSetTimer.Call(hwnd, 1, 120, 0)
	return g.runMessageLoop()
}
