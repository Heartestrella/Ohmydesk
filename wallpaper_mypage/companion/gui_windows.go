//go:build windows && amd64

package main

import (
	_ "embed"
	"fmt"
	"net/url"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/app"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/driver/desktop"
	"fyne.io/fyne/v2/layout"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"
)

const companionWindowTitle = "Mypage（UI） · wallpaper_mypage companion"

//go:embed icon.png
var companionIconPNG []byte

//go:embed gui-font.ttf
var companionFontTTF []byte

var (
	companionIcon = fyne.NewStaticResource("wallpaper_mypage-companion.png", companionIconPNG)
	companionFont = fyne.NewStaticResource("wallpaper_mypage-ui.ttf", companionFontTTF)
)

type companionTheme struct {
	fyne.Theme
	font fyne.Resource
}

func (t *companionTheme) Font(fyne.TextStyle) fyne.Resource {
	return t.font
}

type companionGUI struct {
	srv *Server
	app fyne.App
	win fyne.Window

	pluginBox     *fyne.Container
	pluginSummary *widget.Label
	pluginStatus  *widget.Label

	statusLabel   *widget.Label
	countLabel    *widget.Label
	ffmpegLabel   *widget.Label
	gpuLabel      *widget.Label
	lastPluginRev int64
	mu            sync.Mutex
}

var activeGUI *companionGUI

var (
	fyneUser32              = syscall.NewLazyDLL("user32.dll")
	fyneFindWindowW         = fyneUser32.NewProc("FindWindowW")
	fyneShowWindow          = fyneUser32.NewProc("ShowWindow")
	fyneSetForegroundWindow = fyneUser32.NewProc("SetForegroundWindow")
)

func runGUI(s *Server, minimized bool) error {
	// Fyne 使用系统 OpenGL；自定义中文字体避免 Windows 默认字体缺字。
	a := app.NewWithID("github.com.heartestrella.wallpaper-mypage.companion")
	a.Settings().SetTheme(&companionTheme{Theme: theme.DefaultTheme(), font: companionFont})
	a.SetIcon(companionIcon)

	g := &companionGUI{srv: s, app: a}
	g.win = a.NewWindow(companionWindowTitle)
	g.win.SetIcon(companionIcon)
	g.win.Resize(fyne.NewSize(920, 640))
	g.win.CenterOnScreen()
	g.win.SetContent(g.buildContent())
	g.win.SetCloseIntercept(func() {
		g.win.Hide()
	})

	activeGUI = g
	g.setupTray()
	g.startStatusLoop()

	if minimized {
		// 开机启动时不弹出窗口；托盘图标仍然保留。
		g.win.Hide()
		a.Run()
		return nil
	}
	g.win.ShowAndRun()
	return nil
}

func (g *companionGUI) buildContent() fyne.CanvasObject {
	tabs := container.NewAppTabs(
		container.NewTabItemWithIcon("概览", theme.HomeIcon(), g.buildOverview()),
		container.NewTabItemWithIcon("插件管理", theme.ListIcon(), g.buildPlugins()),
	)
	tabs.SetTabLocation(container.TabLocationTop)
	return tabs
}

func (g *companionGUI) buildOverview() fyne.CanvasObject {
	title := widget.NewLabelWithStyle("Mypage companion", fyne.TextAlignLeading, fyne.TextStyle{Bold: true})
	subtitle := widget.NewLabel("本机伴生服务 · 只监听回环地址")
	subtitle.Importance = widget.LowImportance

	g.statusLabel = widget.NewLabel("服务运行中")
	g.statusLabel.Importance = widget.SuccessImportance
	g.countLabel = widget.NewLabel("快捷方式：读取中")
	g.ffmpegLabel = widget.NewLabel("ffmpeg：检测中")
	g.gpuLabel = widget.NewLabel("硬件编码：检测中")

	addr := widget.NewEntry()
	addr.SetText("http://" + g.srv.addr)
	addr.Disable()

	token := widget.NewPasswordEntry()
	token.SetText(g.srv.token)
	token.Disable()

	copyBtn := widget.NewButtonWithIcon("复制带 token 地址", theme.ContentCopyIcon(), func() {
		g.copyServiceURL()
	})
	copyBtn.Importance = widget.HighImportance
	openBtn := widget.NewButtonWithIcon("打开壁纸设置", theme.HomeIcon(), func() {
		g.openServiceURL()
	})
	folderBtn := widget.NewButtonWithIcon("打开数据目录", theme.FolderOpenIcon(), func() {
		if err := g.openDataDir(); err != nil {
			dialog.ShowError(err, g.win)
		}
	})

	form := widget.NewForm(
		widget.NewFormItem("服务地址", addr),
		widget.NewFormItem("访问 token", token),
	)
	buttons := container.NewHBox(copyBtn, openBtn, folderBtn)

	info := widget.NewCard("本机服务", "Wallpaper Engine Web 壁纸的本地能力入口", container.NewVBox(
		container.NewHBox(g.statusLabel, widget.NewLabel("  ·  "), g.countLabel),
		g.ffmpegLabel,
		g.gpuLabel,
	))
	pluginNote := widget.NewLabel("插件安装状态由壁纸页同步到 companion。修改后重新加载壁纸页生效；删除操作会保留 tombstone，壁纸页下一次加载时移除对应卡片。")
	pluginNote.Wrapping = fyne.TextWrapWord
	pluginTip := widget.NewCard("插件管理", "在「插件管理」页启用、禁用或删除壁纸页已安装的 JS 插件", pluginNote)

	body := container.NewVBox(
		title,
		subtitle,
		widget.NewSeparator(),
		info,
		form,
		buttons,
		widget.NewSeparator(),
		pluginTip,
	)
	return container.NewVScroll(body)
}

func (g *companionGUI) buildPlugins() fyne.CanvasObject {
	g.pluginSummary = widget.NewLabel("插件：读取中")
	g.pluginStatus = widget.NewLabel("启用状态修改后会写入本机，并在壁纸页下一次加载时生效。")
	g.pluginStatus.Importance = widget.LowImportance

	refreshBtn := widget.NewButtonWithIcon("刷新", theme.ViewRefreshIcon(), func() {
		g.refreshPlugins()
	})
	header := container.NewBorder(nil, nil, nil, refreshBtn, g.pluginSummary)
	g.pluginBox = container.NewVBox()
	scroll := container.NewVScroll(g.pluginBox)
	scroll.SetMinSize(fyne.NewSize(0, 360))

	top := container.NewVBox(
		header,
		widget.NewLabel("已安装插件（来自壁纸页同步）"),
		g.pluginStatus,
		widget.NewSeparator(),
	)
	body := container.NewBorder(top, nil, nil, nil, scroll)
	g.refreshPlugins()
	return body
}

func (g *companionGUI) refreshPlugins() {
	if g.srv == nil || g.srv.plugins == nil {
		g.pluginSummary.SetText("插件：状态库不可用")
		return
	}
	state := g.srv.plugins.snapshot()
	g.mu.Lock()
	g.lastPluginRev = state.Revision
	g.mu.Unlock()
	g.renderPlugins(state)
}

func (g *companionGUI) renderPlugins(state PluginState) {
	g.pluginBox.Objects = nil
	if len(state.Plugins) == 0 {
		empty := widget.NewLabel("还没有已安装插件。\n打开壁纸设置 → 插件，安装插件后这里会自动同步。")
		empty.Alignment = fyne.TextAlignCenter
		empty.Importance = widget.LowImportance
		g.pluginBox.Add(empty)
	} else {
		for _, plugin := range state.Plugins {
			g.pluginBox.Add(g.pluginRow(plugin))
		}
	}
	g.pluginBox.Refresh()
	g.pluginSummary.SetText(fmt.Sprintf("插件：%d 个已安装", len(state.Plugins)))
	if len(state.Deleted) > 0 {
		g.pluginStatus.SetText(fmt.Sprintf("有 %d 个删除操作等待壁纸页下次加载确认。", len(state.Deleted)))
	} else if g.pluginStatus != nil {
		g.pluginStatus.SetText("启用状态修改后会写入本机，并在壁纸页下一次加载时生效。")
	}
}

func (g *companionGUI) pluginRow(plugin InstalledPlugin) fyne.CanvasObject {
	name := widget.NewLabelWithStyle(plugin.Name, fyne.TextAlignLeading, fyne.TextStyle{Bold: true})
	version := strings.TrimSpace(plugin.Version)
	if version == "" {
		version = "未标注版本"
	}
	source := strings.TrimSpace(plugin.Source)
	if source == "" {
		source = "unknown"
	}
	meta := widget.NewLabel(fmt.Sprintf("v%s · %s · %s", version, source, plugin.ID))
	meta.Importance = widget.LowImportance
	meta.Wrapping = fyne.TextWrapBreak
	lines := []fyne.CanvasObject{name, meta}
	if strings.TrimSpace(plugin.Description) != "" {
		description := widget.NewLabel(strings.TrimSpace(plugin.Description))
		description.Importance = widget.LowImportance
		description.Wrapping = fyne.TextWrapWord
		lines = append(lines, description)
	}

	// 先设初值再挂 OnChanged：Fyne 的 SetChecked 会同步触发回调，
	// 如果回调已经挂上，renderPlugins 会重建 checkbox 并再次触发，直接递归爆栈。
	checked := widget.NewCheck("启用", nil)
	checked.SetChecked(plugin.Enabled)
	checked.OnChanged = func(enabled bool) {
		state, err := g.srv.plugins.setEnabled(plugin.ID, enabled)
		if err != nil {
			dialog.ShowError(err, g.win)
			g.refreshPlugins()
			return
		}
		g.renderPlugins(state)
		g.pluginStatus.SetText(fmt.Sprintf("「%s」已%s；重新加载壁纸页后生效。", plugin.Name, map[bool]string{true: "启用", false: "禁用"}[enabled]))
	}

	remove := widget.NewButtonWithIcon("删除", theme.DeleteIcon(), func() {
		dialog.ShowConfirm("删除插件",
			fmt.Sprintf("从 companion 插件列表删除「%s」？\n\n壁纸页下一次加载时会移除对应卡片；不会删除插件仓库或本地代码。", plugin.Name),
			func(ok bool) {
				if !ok {
					return
				}
				state, err := g.srv.plugins.remove(plugin.ID)
				if err != nil {
					dialog.ShowError(err, g.win)
					return
				}
				g.renderPlugins(state)
				g.pluginStatus.SetText(fmt.Sprintf("「%s」已标记删除；重新加载壁纸页后移除。", plugin.Name))
			}, g.win)
	})
	remove.Importance = widget.DangerImportance

	// Border 的右侧子项会被拉到整行高度；放 HBox 会让按钮变成整行高的色块。
	// 用带上下 Spacer 的 VBox 保持按钮原始高度并垂直居中。
	controls := container.NewVBox(layout.NewSpacer(), checked, remove, layout.NewSpacer())
	row := container.NewBorder(nil, nil, nil, controls, container.NewVBox(lines...))
	return container.NewVBox(row, widget.NewSeparator())
}

func (g *companionGUI) setupTray() {
	desk, ok := g.app.(desktop.App)
	if !ok {
		return
	}
	desk.SetSystemTrayIcon(companionIcon)
	desk.SetSystemTrayWindow(g.win)
	menu := fyne.NewMenu("Mypage companion",
		fyne.NewMenuItem("打开面板", func() {
			g.win.Show()
			g.win.RequestFocus()
		}),
		fyne.NewMenuItem("复制服务地址", func() {
			g.copyServiceURL()
		}),
		fyne.NewMenuItemSeparator(),
		fyne.NewMenuItem("退出 companion", func() {
			g.app.Quit()
		}),
	)
	desk.SetSystemTrayMenu(menu)
}

func (g *companionGUI) serviceURL() string {
	return "http://" + g.srv.addr + "/?token=" + url.QueryEscape(g.srv.token)
}

func (g *companionGUI) copyServiceURL() {
	g.app.Clipboard().SetContent(g.serviceURL())
	if g.statusLabel != nil {
		g.statusLabel.SetText("服务运行中 · 地址已复制")
	}
	if g.pluginStatus != nil {
		g.pluginStatus.SetText("带 token 的服务地址已复制到剪贴板。")
	}
}

func (g *companionGUI) openServiceURL() {
	u, err := url.Parse(g.serviceURL())
	if err != nil {
		dialog.ShowError(err, g.win)
		return
	}
	if err := g.app.OpenURL(u); err != nil {
		dialog.ShowError(err, g.win)
	}
}

func (g *companionGUI) startStatusLoop() {
	go func() {
		ffmpeg := FindFFmpeg()
		gpu := DetectGPU(ffmpeg)
		ticker := time.NewTicker(3 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			g.refreshOverview(ffmpeg, gpu)
			g.mu.Lock()
			last := g.lastPluginRev
			g.mu.Unlock()
			if g.srv != nil && g.srv.plugins != nil && g.srv.plugins.revisionValue() != last {
				fyne.Do(func() { g.refreshPlugins() })
			}
		}
	}()
}

func (g *companionGUI) refreshOverview(ffmpeg string, gpu GPUInfo) {
	g.srv.mu.RLock()
	count := len(g.srv.snapshot.Items)
	g.srv.mu.RUnlock()
	fyne.Do(func() {
		if g.countLabel != nil {
			g.countLabel.SetText(fmt.Sprintf("快捷方式：%d 个", count))
		}
		if g.ffmpegLabel != nil {
			if ffmpeg == "" {
				g.ffmpegLabel.SetText("ffmpeg：未找到（格式转换不可用）")
			} else {
				g.ffmpegLabel.SetText("ffmpeg：" + ffmpeg)
			}
		}
		if g.gpuLabel != nil {
			summary := gpu.Summary()
			if summary == "" {
				summary = "未检测到硬件编码，使用软件编码"
			}
			g.gpuLabel.SetText("硬件编码：" + summary)
		}
	})
}

func hideCompanionWindow() {
	g := activeGUI
	if g == nil || g.win == nil {
		return
	}
	fyne.Do(func() { g.win.Hide() })
}

func activateExistingCompanion() bool {
	title, err := syscall.UTF16PtrFromString(companionWindowTitle)
	if err != nil {
		return false
	}
	hwnd, _, _ := fyneFindWindowW.Call(0, uintptr(unsafe.Pointer(title)))
	if hwnd == 0 {
		return false
	}
	fyneShowWindow.Call(hwnd, 9) // SW_RESTORE
	fyneSetForegroundWindow.Call(hwnd)
	return true
}

func (g *companionGUI) openDataDir() error {
	return exec.Command("explorer.exe", AppDataDir()).Start()
}
