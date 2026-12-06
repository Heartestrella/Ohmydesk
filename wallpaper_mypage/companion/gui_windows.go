//go:build windows && amd64

package main

import (
	_ "embed"
	"fmt"
	"image/color"
	"net/url"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/app"
	"fyne.io/fyne/v2/canvas"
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

// A fixed palette keeps the panel readable in the dark Wallpaper Engine
// desktop context. These are Fyne theme colors, not a custom-drawn UI.
var (
	paletteBackground    = color.NRGBA{R: 0x0B, G: 0x12, B: 0x20, A: 0xFF}
	paletteSidebar       = color.NRGBA{R: 0x0F, G: 0x1B, B: 0x2D, A: 0xFF}
	paletteSurface       = color.NRGBA{R: 0x12, G: 0x20, B: 0x34, A: 0xFF}
	paletteInput         = color.NRGBA{R: 0x0D, G: 0x19, B: 0x29, A: 0xFF}
	paletteButton        = color.NRGBA{R: 0x1B, G: 0x2C, B: 0x43, A: 0xFF}
	paletteButtonHover   = color.NRGBA{R: 0x22, G: 0x3A, B: 0x55, A: 0xFF}
	paletteButtonPressed = color.NRGBA{R: 0x2A, G: 0x47, B: 0x66, A: 0xFF}
	paletteAccent        = color.NRGBA{R: 0x38, G: 0xBD, B: 0xF8, A: 0xFF}
	paletteAccentSoft    = color.NRGBA{R: 0x38, G: 0xBD, B: 0xF8, A: 0x55}
	paletteText          = color.NRGBA{R: 0xE6, G: 0xEE, B: 0xF8, A: 0xFF}
	paletteMuted         = color.NRGBA{R: 0x8F, G: 0xA3, B: 0xBC, A: 0xFF}
	paletteDisabled      = color.NRGBA{R: 0xA8, G: 0xB7, B: 0xC8, A: 0xFF}
	paletteSeparator     = color.NRGBA{R: 0x24, G: 0x34, B: 0x4D, A: 0xFF}
	paletteSuccess       = color.NRGBA{R: 0x34, G: 0xD3, B: 0x99, A: 0xFF}
	paletteWarning       = color.NRGBA{R: 0xFB, G: 0xBF, B: 0x24, A: 0xFF}
	paletteDanger        = color.NRGBA{R: 0xFB, G: 0x71, B: 0x85, A: 0xFF}
	paletteDarkText      = color.NRGBA{R: 0x07, G: 0x11, B: 0x1F, A: 0xFF}
	paletteScrollBar     = color.NRGBA{R: 0x35, G: 0x4B, B: 0x68, A: 0xFF}
	paletteTransparent   = color.NRGBA{R: 0, G: 0, B: 0, A: 0}
	paletteShadow        = color.NRGBA{R: 0, G: 0, B: 0, A: 0x60}
)

type companionTheme struct {
	fyne.Theme
	font fyne.Resource
}

func (t *companionTheme) Font(style fyne.TextStyle) fyne.Resource {
	if style.Monospace {
		return theme.DefaultTextMonospaceFont()
	}
	return t.font
}

func (t *companionTheme) Color(name fyne.ThemeColorName, _ fyne.ThemeVariant) color.Color {
	switch name {
	case theme.ColorNameBackground:
		return paletteBackground
	case theme.ColorNameButton:
		return paletteButton
	case theme.ColorNameDisabled:
		return paletteDisabled
	case theme.ColorNameDisabledButton:
		return paletteSurface
	case theme.ColorNameError:
		return paletteDanger
	case theme.ColorNameForeground:
		return paletteText
	case theme.ColorNameForegroundOnError:
		return paletteDarkText
	case theme.ColorNameForegroundOnSuccess:
		return paletteDarkText
	case theme.ColorNameForegroundOnWarning:
		return paletteDarkText
	case theme.ColorNameHover:
		return paletteButtonHover
	case theme.ColorNameHeaderBackground:
		return paletteSidebar
	case theme.ColorNameInputBackground:
		return paletteInput
	case theme.ColorNameInputBorder:
		return paletteSeparator
	case theme.ColorNameMenuBackground:
		return paletteSurface
	case theme.ColorNameOverlayBackground:
		return color.NRGBA{R: 0x0B, G: 0x12, B: 0x20, A: 0xF2}
	case theme.ColorNamePlaceHolder:
		return paletteMuted
	case theme.ColorNamePressed:
		return paletteButtonPressed
	case theme.ColorNamePrimary:
		return paletteAccent
	case theme.ColorNameForegroundOnPrimary:
		return paletteDarkText
	case theme.ColorNameScrollBar:
		return paletteScrollBar
	case theme.ColorNameScrollBarBackground:
		return paletteTransparent
	case theme.ColorNameSeparator:
		return paletteSeparator
	case theme.ColorNameSelection:
		return paletteAccentSoft
	case theme.ColorNameShadow:
		return paletteShadow
	case theme.ColorNameSuccess:
		return paletteSuccess
	case theme.ColorNameWarning:
		return paletteWarning
	}
	return t.Theme.Color(name, theme.VariantDark)
}

func (t *companionTheme) Size(name fyne.ThemeSizeName) float32 {
	switch name {
	case theme.SizeNamePadding:
		return 8
	case theme.SizeNameInnerPadding:
		return 6
	case theme.SizeNameText:
		return 14
	case theme.SizeNameHeadingText:
		return 24
	case theme.SizeNameSubHeadingText:
		return 18
	case theme.SizeNameCaptionText:
		return 12
	case theme.SizeNameLineSpacing:
		return 4
	case theme.SizeNameSeparatorThickness:
		return 1
	case theme.SizeNameInputBorder:
		return 1
	case theme.SizeNameInputRadius:
		return 8
	case theme.SizeNameSelectionRadius:
		return 8
	case theme.SizeNameScrollBar:
		return 10
	case theme.SizeNameScrollBarSmall:
		return 6
	case theme.SizeNameScrollBarRadius:
		return 5
	}
	return t.Theme.Size(name)
}

type companionGUI struct {
	srv *Server
	app fyne.App
	win fyne.Window

	pageStack  *fyne.Container
	pages      []fyne.CanvasObject
	navButtons []*widget.Button

	pluginBox      *fyne.Container
	pluginStatus   *widget.Label
	pluginTotal    *widget.Label
	pluginEnabled  *widget.Label
	pluginDisabled *widget.Label
	pluginPending  *widget.Label

	catalogBox     *fyne.Container
	catalogSearch  *widget.Entry
	catalogStatus  *widget.Label
	catalogStats   *widget.Label
	catalogUpdated *widget.Label
	catalogEntries []PluginCatalogEntry

	settingsDraft   WallpaperSettings
	settingsSyncing bool
	settingsStatus  *widget.Label
	settingsApply   *widget.Button
	settingsReload  *widget.Button
	settingsSelects map[string]*widget.Select
	settingsEntries map[string]*widget.Entry
	settingsChecks  map[string]*widget.Check
	settingsSliders map[string]*widget.Slider
	settingsValues  map[string]*widget.Label

	weDebugStatus   *widget.Label
	weDebugDetail   *widget.Label
	weDebugStart    *widget.Button
	weDebugOpen     *widget.Button
	weDebugRefresh  *widget.Button
	weDebugChecking bool
	weDebugStarting bool

	statusLabel   *widget.Label
	sideStatus    *widget.Label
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
	// Fyne uses the system OpenGL backend. The embedded Noto CJK subset keeps
	// Chinese labels readable on Windows machines without a CJK UI font.
	a := app.NewWithID("github.com.heartestrella.wallpaper-mypage.companion")
	a.Settings().SetTheme(&companionTheme{Theme: theme.DarkTheme(), font: companionFont})
	a.SetIcon(companionIcon)

	g := &companionGUI{srv: s, app: a}
	g.win = a.NewWindow(companionWindowTitle)
	g.win.SetIcon(companionIcon)
	g.win.Resize(fyne.NewSize(980, 720))
	g.win.CenterOnScreen()
	g.win.SetContent(g.buildContent())
	g.win.SetCloseIntercept(func() {
		g.win.Hide()
	})

	activeGUI = g
	g.setupTray()
	g.startStatusLoop()

	if minimized {
		// Startup via the HKCU Run entry should not steal focus.
		g.win.Hide()
		a.Run()
		return nil
	}
	g.win.ShowAndRun()
	return nil
}

func (g *companionGUI) buildContent() fyne.CanvasObject {
	g.pages = []fyne.CanvasObject{
		g.buildOverview(),
		g.buildPlugins(),
		g.buildCatalog(),
		g.buildSettings(),
	}
	g.pageStack = container.NewStack(g.pages...)
	for i := 1; i < len(g.pages); i++ {
		g.pages[i].Hide()
	}

	sidebar := g.buildSidebar()
	g.showPage(0)
	return container.NewBorder(nil, nil, sidebar, nil, g.pageStack)
}

func (g *companionGUI) buildSidebar() fyne.CanvasObject {
	bg := canvas.NewRectangle(paletteSidebar)
	bg.SetMinSize(fyne.NewSize(220, 0))

	icon := canvas.NewImageFromResource(companionIcon)
	icon.FillMode = canvas.ImageFillContain
	icon.SetMinSize(fyne.NewSize(38, 38))

	brandTitle := widget.NewRichText(&widget.TextSegment{
		Style: widget.RichTextStyleSubHeading,
		Text:  "Mypage",
	})
	brandSubtitle := widget.NewLabel("COMPANION")
	brandSubtitle.Importance = widget.LowImportance
	brandSubtitle.SizeName = theme.SizeNameCaptionText
	brand := container.NewHBox(icon, container.NewVBox(brandTitle, brandSubtitle))

	g.navButtons = []*widget.Button{
		g.navButton("概览", theme.HomeIcon(), func() { g.showPage(0) }),
		g.navButton("插件管理", theme.ListIcon(), func() { g.showPage(1) }),
		g.navButton("插件市场", theme.SearchIcon(), func() { g.showPage(2) }),
		g.navButton("壁纸设置", theme.SettingsIcon(), func() { g.showPage(3) }),
	}

	g.sideStatus = widget.NewLabel("服务运行中")
	g.sideStatus.Importance = widget.SuccessImportance
	sideAddr := widget.NewLabel(g.srv.addr)
	sideAddr.Importance = widget.LowImportance
	sideAddr.SizeName = theme.SizeNameCaptionText
	sideAddr.TextStyle = fyne.TextStyle{Monospace: true}
	sideVersion := widget.NewLabel("v" + version)
	sideVersion.Importance = widget.LowImportance
	sideVersion.SizeName = theme.SizeNameCaptionText

	footer := container.NewVBox(
		widget.NewSeparator(),
		container.NewHBox(g.sideStatus, layout.NewSpacer(), sideVersion),
		sideAddr,
	)
	navCaption := widget.NewLabel("导航")
	navCaption.Importance = widget.LowImportance
	navCaption.SizeName = theme.SizeNameCaptionText
	navItems := []fyne.CanvasObject{widget.NewSeparator(), navCaption}
	for _, button := range g.navButtons {
		navItems = append(navItems, button)
	}
	nav := container.NewVBox(navItems...)
	content := container.NewBorder(brand, footer, nil, nil, nav)
	return container.NewStack(bg, container.NewPadded(content))
}

func (g *companionGUI) navButton(label string, icon fyne.Resource, tapped func()) *widget.Button {
	button := widget.NewButtonWithIcon(label, icon, tapped)
	button.Alignment = widget.ButtonAlignLeading
	button.Importance = widget.LowImportance
	return button
}

func (g *companionGUI) showPage(index int) {
	if len(g.pages) == 0 || index < 0 || index >= len(g.pages) {
		return
	}
	for i, page := range g.pages {
		if i == index {
			page.Show()
		} else {
			page.Hide()
		}
	}
	for i, button := range g.navButtons {
		if i == index {
			button.Importance = widget.HighImportance
		} else {
			button.Importance = widget.LowImportance
		}
		button.Refresh()
	}
	switch index {
	case 1:
		g.refreshPlugins()
	case 2:
		g.refreshCatalog()
	case 3:
		g.refreshSettingsUI()
	}
}

func (g *companionGUI) pageHeader(title, subtitle string, action fyne.CanvasObject) fyne.CanvasObject {
	titleText := canvas.NewText(title, paletteText)
	titleText.TextSize = 30
	titleText.TextStyle = fyne.TextStyle{Bold: true}
	subtitleLabel := widget.NewLabel(subtitle)
	subtitleLabel.Wrapping = fyne.TextWrapWord
	subtitleLabel.Importance = widget.LowImportance
	subtitleLabel.SizeName = theme.SizeNameCaptionText
	left := container.NewVBox(titleText, subtitleLabel)
	if action == nil {
		return left
	}
	actionWrap := container.NewVBox(layout.NewSpacer(), action, layout.NewSpacer())
	return container.NewBorder(nil, nil, nil, actionWrap, left)
}

func (g *companionGUI) statBlock(caption string, value *widget.Label) fyne.CanvasObject {
	captionLabel := widget.NewLabel(caption)
	captionLabel.Alignment = fyne.TextAlignCenter
	captionLabel.Importance = widget.LowImportance
	captionLabel.SizeName = theme.SizeNameCaptionText
	value.Alignment = fyne.TextAlignCenter
	value.SizeName = theme.SizeNameSubHeadingText
	value.TextStyle = fyne.TextStyle{Bold: true}
	return container.NewVBox(captionLabel, value)
}

func (g *companionGUI) buildOverview() fyne.CanvasObject {
	g.statusLabel = widget.NewLabel("服务运行中")
	g.statusLabel.Importance = widget.SuccessImportance
	g.statusLabel.SizeName = theme.SizeNameSubHeadingText
	g.countLabel = widget.NewLabel("读取中")
	g.ffmpegLabel = widget.NewLabel("检测中")
	g.ffmpegLabel.Wrapping = fyne.TextWrapWord
	g.gpuLabel = widget.NewLabel("检测中")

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
	openBtn.Importance = widget.LowImportance
	folderBtn := widget.NewButtonWithIcon("打开数据目录", theme.FolderOpenIcon(), func() {
		if err := g.openDataDir(); err != nil {
			dialog.ShowError(err, g.win)
		}
	})
	folderBtn.Importance = widget.LowImportance

	addrLabel := widget.NewLabel("http://" + g.srv.addr)
	addrLabel.Importance = widget.LowImportance
	addrLabel.SizeName = theme.SizeNameCaptionText
	addrLabel.Wrapping = fyne.TextWrapOff
	statusRow := container.NewHBox(g.statusLabel, layout.NewSpacer(), addrLabel)

	statusCard := g.surfaceCard(
		"本机服务",
		"只监听回环地址，不向局域网开放",
		container.NewVBox(
			statusRow,
			widget.NewSeparator(),
			container.NewGridWithColumns(3,
				g.statBlock("快捷方式", g.countLabel),
				g.statBlock("ffmpeg", g.ffmpegLabel),
				g.statBlock("硬件编码", g.gpuLabel),
			),
		),
	)

	form := widget.NewForm(
		widget.NewFormItem("服务地址", addr),
		widget.NewFormItem("访问 token", token),
	)
	connectionCard := g.surfaceCard(
		"连接信息",
		"把带 token 的地址填到 Wallpaper Engine 的壁纸属性",
		container.NewVBox(
			form,
			widget.NewSeparator(),
			container.NewHBox(copyBtn, openBtn, folderBtn),
		),
	)

	debugNote := widget.NewLabel("通过 Wallpaper Engine 的 CEF devtools port 在浏览器里查看真实壁纸。启动时会短暂重启 WE；WE 由系统独立拉起，companion 退出不会结束它。")
	debugNote.Wrapping = fyne.TextWrapWord
	debugNote.Importance = widget.LowImportance
	g.weDebugStatus = widget.NewLabel("检测中…")
	g.weDebugStatus.Importance = widget.LowImportance
	g.weDebugDetail = widget.NewLabel("")
	g.weDebugDetail.Importance = widget.LowImportance
	g.weDebugDetail.SizeName = theme.SizeNameCaptionText
	g.weDebugDetail.TextStyle = fyne.TextStyle{Monospace: true}
	g.weDebugDetail.Wrapping = fyne.TextWrapWord
	g.weDebugStart = widget.NewButtonWithIcon("以调试模式启动 WE", theme.MediaPlayIcon(), func() {
		g.startWEDebug()
	})
	g.weDebugStart.Importance = widget.HighImportance
	g.weDebugOpen = widget.NewButtonWithIcon("打开调试页", theme.ComputerIcon(), func() {
		g.openWEDebugPage()
	})
	g.weDebugOpen.Importance = widget.LowImportance
	g.weDebugOpen.Disable()
	g.weDebugRefresh = widget.NewButton("刷新", func() {
		g.refreshWEDebugStatus()
	})
	g.weDebugRefresh.Importance = widget.LowImportance
	debugCard := g.surfaceCard(
		"Wallpaper Engine 调试",
		"CEF devtools port · 独立进程启动，不随 companion 退出",
		container.NewVBox(
			debugNote,
			widget.NewSeparator(),
			container.NewHBox(g.weDebugStatus, layout.NewSpacer(), g.weDebugRefresh),
			g.weDebugDetail,
			container.NewHBox(g.weDebugStart, g.weDebugOpen),
		),
	)

	pluginNote := widget.NewLabel("插件安装状态由壁纸页同步到 companion。修改后重新加载壁纸页生效；删除操作会保留 tombstone，壁纸页下一次加载时移除对应卡片。")
	pluginNote.Wrapping = fyne.TextWrapWord
	pluginNote.Importance = widget.LowImportance
	openPlugins := widget.NewButtonWithIcon("打开插件管理", theme.ListIcon(), func() {
		g.showPage(1)
	})
	openPlugins.Importance = widget.LowImportance
	openCatalog := widget.NewButtonWithIcon("搜索插件", theme.SearchIcon(), func() {
		g.showPage(2)
	})
	openCatalog.Importance = widget.HighImportance
	pluginCard := g.surfaceCard(
		"插件",
		"管理已安装插件，或从内置目录搜索并安装",
		container.NewVBox(pluginNote, container.NewHBox(openCatalog, openPlugins)),
	)

	settingsNote := widget.NewLabel("主题、主页组件、强调色和背景等基础属性可以在 companion 里修改；保存后会尝试通过 Wallpaper Engine 的 applyProperties 接口立即应用。")
	settingsNote.Wrapping = fyne.TextWrapWord
	settingsNote.Importance = widget.LowImportance
	openSettings := widget.NewButtonWithIcon("打开壁纸设置", theme.SettingsIcon(), func() {
		g.showPage(3)
	})
	openSettings.Importance = widget.LowImportance
	settingsCard := g.surfaceCard(
		"壁纸设置",
		"不用再打开 Wallpaper Engine 属性面板调整基础项",
		container.NewVBox(settingsNote, openSettings),
	)

	header := g.pageHeader("概览", "Mypage companion · 本机伴生服务", nil)
	body := container.NewVBox(
		header,
		widget.NewSeparator(),
		statusCard,
		widget.NewSeparator(),
		connectionCard,
		widget.NewSeparator(),
		debugCard,
		widget.NewSeparator(),
		pluginCard,
		widget.NewSeparator(),
		settingsCard,
	)
	return container.NewVScroll(container.NewPadded(body))
}

func (g *companionGUI) buildPlugins() fyne.CanvasObject {
	g.pluginTotal = widget.NewLabel("0")
	g.pluginEnabled = widget.NewLabel("0")
	g.pluginDisabled = widget.NewLabel("0")
	g.pluginPending = widget.NewLabel("0")
	g.pluginStatus = widget.NewLabel("启用状态修改后会写入本机，并在壁纸页下一次加载时生效。")
	g.pluginStatus.Wrapping = fyne.TextWrapWord
	g.pluginStatus.Importance = widget.LowImportance

	refreshBtn := widget.NewButtonWithIcon("刷新", theme.ViewRefreshIcon(), func() {
		g.refreshPlugins()
	})
	refreshBtn.Importance = widget.LowImportance
	header := g.pageHeader("插件管理", "管理壁纸页已安装的 JS 插件；状态会同步回壁纸页。", refreshBtn)

	statsCard := g.surfaceCard(
		"同步概览",
		"来自壁纸页的 jsplugin 卡片与待安装队列",
		container.NewGridWithColumns(4,
			g.statBlock("已安装", g.pluginTotal),
			g.statBlock("已启用", g.pluginEnabled),
			g.statBlock("已禁用", g.pluginDisabled),
			g.statBlock("待安装", g.pluginPending),
		),
	)

	infoIcon := widget.NewIcon(theme.InfoIcon())
	statusRow := container.NewBorder(nil, nil, container.NewGridWrap(fyne.NewSize(24, 24), infoIcon), nil, g.pluginStatus)
	g.pluginBox = container.NewVBox()
	scroll := container.NewVScroll(g.pluginBox)
	scroll.SetMinSize(fyne.NewSize(0, 320))

	top := container.NewVBox(
		header,
		widget.NewSeparator(),
		statsCard,
		statusRow,
		widget.NewSeparator(),
	)
	body := container.NewBorder(top, nil, nil, nil, scroll)
	g.refreshPlugins()
	return container.NewPadded(body)
}

func (g *companionGUI) surfaceCard(title, subtitle string, content fyne.CanvasObject) fyne.CanvasObject {
	bg := canvas.NewRectangle(paletteSurface)
	bg.CornerRadius = 12
	bg.StrokeColor = paletteSeparator
	bg.StrokeWidth = 1
	return container.NewStack(bg, widget.NewCard(title, subtitle, content))
}

func (g *companionGUI) refreshPlugins() {
	if g.srv == nil || g.srv.plugins == nil {
		if g.pluginStatus != nil {
			g.pluginStatus.SetText("插件状态库不可用。")
		}
		return
	}
	state := g.srv.plugins.snapshot()
	g.mu.Lock()
	g.lastPluginRev = state.Revision
	g.mu.Unlock()
	g.renderPlugins(state)
}

func (g *companionGUI) renderPlugins(state PluginState) {
	if g.pluginBox == nil {
		return
	}
	g.pluginBox.Objects = nil
	enabled := 0
	for _, plugin := range state.Plugins {
		if plugin.Enabled {
			enabled++
		}
	}
	disabled := len(state.Plugins) - enabled
	if g.pluginTotal != nil {
		g.pluginTotal.SetText(fmt.Sprintf("%d", len(state.Plugins)))
	}
	if g.pluginEnabled != nil {
		g.pluginEnabled.SetText(fmt.Sprintf("%d", enabled))
	}
	if g.pluginDisabled != nil {
		g.pluginDisabled.SetText(fmt.Sprintf("%d", disabled))
	}
	if g.pluginPending != nil {
		g.pluginPending.SetText(fmt.Sprintf("%d", len(state.Pending)))
	}

	for _, pending := range state.Pending {
		g.pluginBox.Add(g.pendingPluginCard(pending))
	}
	if len(state.Plugins) == 0 {
		empty := g.surfaceCard(
			"还没有已安装插件",
			"到插件市场搜索安装，壁纸页下一次同步后会出现在这里。",
			container.NewVBox(
				container.NewCenter(widget.NewIcon(theme.InfoIcon())),
				widget.NewLabel("已安装的插件会显示在列表中，可在这里启用、禁用或删除。"),
			),
		)
		g.pluginBox.Add(container.NewPadded(empty))
	} else {
		for _, plugin := range state.Plugins {
			g.pluginBox.Add(g.pluginCard(plugin))
		}
	}
	g.pluginBox.Refresh()

	switch {
	case len(state.Deleted) > 0:
		g.pluginStatus.SetText(fmt.Sprintf("有 %d 个删除操作等待壁纸页下次加载确认。", len(state.Deleted)))
	case len(state.Pending) > 0:
		g.pluginStatus.SetText(fmt.Sprintf("有 %d 个插件等待壁纸页下一次同步安装。", len(state.Pending)))
	default:
		g.pluginStatus.SetText("启用状态修改后会写入本机，并在壁纸页下一次加载时生效。")
	}
}

func (g *companionGUI) pluginCard(plugin InstalledPlugin) fyne.CanvasObject {
	version := strings.TrimSpace(plugin.Version)
	if version == "" {
		version = "未标注版本"
	}
	subtitle := fmt.Sprintf("v%s · %s · %s", version, pluginSourceLabel(plugin.Source), plugin.ID)

	content := container.NewVBox()
	if description := strings.TrimSpace(plugin.Description); description != "" {
		descriptionLabel := widget.NewLabel(description)
		descriptionLabel.Wrapping = fyne.TextWrapWord
		descriptionLabel.Importance = widget.LowImportance
		content.Add(descriptionLabel)
		content.Add(widget.NewSeparator())
	}

	status := widget.NewLabel("● 已启用")
	status.Importance = widget.SuccessImportance
	status.SizeName = theme.SizeNameCaptionText
	if !plugin.Enabled {
		status.SetText("○ 已禁用")
		status.Importance = widget.LowImportance
	}

	// Fyne's SetChecked invokes OnChanged synchronously. Set the initial value
	// before attaching the callback, otherwise renderPlugins would rebuild the
	// check and recurse on every render.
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

	remove := widget.NewButtonWithIcon("删除", theme.NewErrorThemedResource(theme.DeleteIcon()), func() {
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
	remove.Importance = widget.LowImportance

	actions := container.NewHBox(checked, remove)
	footer := container.NewBorder(nil, nil, status, nil, actions)
	content.Add(footer)
	return container.NewPadded(g.surfaceCard(plugin.Name, subtitle, content))
}

func (g *companionGUI) buildSettings() fyne.CanvasObject {
	g.settingsSelects = map[string]*widget.Select{}
	g.settingsEntries = map[string]*widget.Entry{}
	g.settingsChecks = map[string]*widget.Check{}
	g.settingsSliders = map[string]*widget.Slider{}
	g.settingsValues = map[string]*widget.Label{}
	if g.srv != nil {
		g.settingsDraft = g.srv.wallpaperSettings()
	} else {
		g.settingsDraft = defaultWallpaperSettings()
	}

	refreshBtn := widget.NewButtonWithIcon("重新读取", theme.ViewRefreshIcon(), func() {
		g.refreshSettingsUI()
	})
	refreshBtn.Importance = widget.LowImportance
	header := g.pageHeader("壁纸设置", "保存到 companion，并尝试应用到当前 Wallpaper Engine 壁纸", refreshBtn)

	percent := func(v float64) string { return fmt.Sprintf("%.0f%%", v*100) }
	pixels := func(v float64) string { return fmt.Sprintf("%.0f px", v) }
	count := func(v float64) string { return fmt.Sprintf("%.0f 个", v) }
	seconds := func(v float64) string { return fmt.Sprintf("%.0f 秒", v) }

	appearance := g.surfaceCard(
		"外观",
		"主题、强调色和组件卡片透明度",
		container.NewVBox(
			settingsField("主题", g.settingsSelect("theme", "主题", []string{"深色", "浅色", "跟随系统"},
				settingsThemeLabel(g.settingsDraft.Theme), func(label string) {
					if g.settingsSyncing {
						return
					}
					g.settingsDraft.Theme = settingsThemeValue(label)
					g.markSettingsDirty()
				})),
			settingsField("强调色", g.settingsEntry("accent", "#38BDF8",
				weColorToHex(g.settingsDraft.AccentColor), func(value string) {
					if g.settingsSyncing {
						return
					}
					g.settingsDraft.AccentColor = normalizeWEColor(value)
					g.markSettingsDirty()
				})),
			g.settingsSlider("cardopacity", "组件不透明度", 0.2, 1, g.settingsDraft.CardOpacity, percent, func(v float64) {
				g.settingsDraft.CardOpacity = v
			}),
		),
	)

	checks := container.NewGridWithColumns(2,
		g.settingsCheck("showclock", "显示时钟", g.settingsDraft.ShowClock, func(v bool) { g.settingsDraft.ShowClock = v }),
		g.settingsCheck("showwidgets", "显示主页组件", g.settingsDraft.ShowWidgets, func(v bool) { g.settingsDraft.ShowWidgets = v }),
		g.settingsCheck("showstatus", "显示状态条", g.settingsDraft.ShowStatus, func(v bool) { g.settingsDraft.ShowStatus = v }),
		g.settingsCheck("visualizer", "音频可视化", g.settingsDraft.Visualizer, func(v bool) { g.settingsDraft.Visualizer = v }),
		g.settingsCheck("nowplaying", "系统媒体歌词", g.settingsDraft.NowPlaying, func(v bool) { g.settingsDraft.NowPlaying = v }),
		g.settingsCheck("lyricsindependent", "歌词独立显示", g.settingsDraft.LyricsIndependent, func(v bool) { g.settingsDraft.LyricsIndependent = v }),
		g.settingsCheck("lyricsambient", "待机展开歌词", g.settingsDraft.LyricsAmbient, func(v bool) { g.settingsDraft.LyricsAmbient = v }),
		g.settingsCheck("shortcuts", "显示桌面应用卡片", g.settingsDraft.Shortcuts, func(v bool) { g.settingsDraft.Shortcuts = v }),
	)
	home := g.surfaceCard(
		"主页组件",
		"控制壁纸页上显示哪些组件",
		container.NewVBox(
			checks,
			g.settingsSlider("shortcutlimit", "最多快捷方式", 4, 24, float64(g.settingsDraft.ShortcutLimit), count, func(v float64) {
				g.settingsDraft.ShortcutLimit = int(v)
			}),
			g.settingsSlider("lyricsambientseconds", "歌词展开停留", 3, 120, float64(g.settingsDraft.LyricsAmbientSeconds), seconds, func(v float64) {
				g.settingsDraft.LyricsAmbientSeconds = int(v)
			}),
		),
	)

	background := g.surfaceCard(
		"背景",
		"主题渐变、静态图片、循环视频或纯色背景",
		container.NewVBox(
			settingsField("背景类型", g.settingsSelect("backgroundtype", "背景类型",
				[]string{"主题渐变", "静态图片", "循环视频", "纯色"},
				settingsBackgroundLabel(g.settingsDraft.BackgroundType), func(label string) {
					if g.settingsSyncing {
						return
					}
					g.settingsDraft.BackgroundType = settingsBackgroundValue(label)
					g.markSettingsDirty()
				})),
			settingsField("背景地址", g.settingsEntry("backgroundurl", "https://example.com/background.webm",
				g.settingsDraft.BackgroundURL, func(value string) {
					if g.settingsSyncing {
						return
					}
					g.settingsDraft.BackgroundURL = value
					g.markSettingsDirty()
				})),
			g.settingsSlider("backgroundopacity", "背景不透明度", 0, 1, g.settingsDraft.BackgroundOpacity, percent, func(v float64) {
				g.settingsDraft.BackgroundOpacity = v
			}),
			g.settingsSlider("backgroundblur", "背景模糊", 0, 40, g.settingsDraft.BackgroundBlur, pixels, func(v float64) {
				g.settingsDraft.BackgroundBlur = v
			}),
			g.settingsSlider("backgrounddim", "暗色遮罩", 0, 0.8, g.settingsDraft.BackgroundDim, percent, func(v float64) {
				g.settingsDraft.BackgroundDim = v
			}),
		),
	)

	g.settingsStatus = widget.NewLabel("正在读取壁纸设置…")
	g.settingsStatus.Wrapping = fyne.TextWrapWord
	g.settingsStatus.Importance = widget.LowImportance
	statusRow := container.NewBorder(nil, nil,
		container.NewGridWrap(fyne.NewSize(24, 24), widget.NewIcon(theme.InfoIcon())), nil, g.settingsStatus)

	g.settingsApply = widget.NewButtonWithIcon("保存并应用", theme.ConfirmIcon(), func() {
		g.saveSettings()
	})
	g.settingsApply.Importance = widget.HighImportance
	g.settingsReload = widget.NewButtonWithIcon("重新读取", theme.ViewRefreshIcon(), func() {
		g.refreshSettingsUI()
	})
	g.settingsReload.Importance = widget.LowImportance

	body := container.NewVBox(
		header,
		widget.NewSeparator(),
		appearance,
		widget.NewSeparator(),
		home,
		widget.NewSeparator(),
		background,
		widget.NewSeparator(),
		statusRow,
		container.NewHBox(g.settingsApply, g.settingsReload),
	)
	g.refreshSettingsUI()
	return container.NewVScroll(container.NewPadded(body))
}

func settingsField(label string, control fyne.CanvasObject) fyne.CanvasObject {
	caption := widget.NewLabel(label)
	caption.Importance = widget.LowImportance
	caption.SizeName = theme.SizeNameCaptionText
	return container.NewVBox(caption, control)
}

func (g *companionGUI) settingsSelect(key, label string, options []string, selected string, apply func(string)) *widget.Select {
	selectWidget := widget.NewSelect(options, nil)
	selectWidget.SetSelected(selected)
	selectWidget.OnChanged = func(value string) {
		if g.settingsSyncing {
			return
		}
		apply(value)
		g.markSettingsDirty()
	}
	g.settingsSelects[key] = selectWidget
	return selectWidget
}

func (g *companionGUI) settingsEntry(key, placeholder, value string, apply func(string)) *widget.Entry {
	entry := widget.NewEntry()
	entry.SetPlaceHolder(placeholder)
	entry.SetText(value)
	entry.OnChanged = func(value string) {
		if g.settingsSyncing {
			return
		}
		apply(value)
		g.markSettingsDirty()
	}
	g.settingsEntries[key] = entry
	return entry
}

func (g *companionGUI) settingsCheck(key, label string, checked bool, apply func(bool)) *widget.Check {
	check := widget.NewCheck(label, nil)
	check.SetChecked(checked)
	check.OnChanged = func(value bool) {
		if g.settingsSyncing {
			return
		}
		apply(value)
		g.markSettingsDirty()
	}
	g.settingsChecks[key] = check
	return check
}

func (g *companionGUI) settingsSlider(key, label string, min, max, value float64, format func(float64) string, apply func(float64)) fyne.CanvasObject {
	valueLabel := widget.NewLabel(format(value))
	valueLabel.Importance = widget.LowImportance
	valueLabel.SizeName = theme.SizeNameCaptionText
	slider := widget.NewSlider(min, max)
	// Fyne 的 Slider 默认 Step=1；0..1 的透明度/遮罩必须改成小数步长，
	// 否则 SetValue 会把 0.78 夹到 1，保存时丢失真实值。
	if max-min <= 1 {
		slider.Step = 0.01
	} else if max-min <= 10 {
		slider.Step = 0.1
	} else {
		slider.Step = 1
	}
	slider.SetValue(value)
	slider.OnChanged = func(v float64) {
		valueLabel.SetText(format(v))
		if g.settingsSyncing {
			return
		}
		apply(v)
		g.markSettingsDirty()
	}
	g.settingsSliders[key] = slider
	g.settingsValues[key] = valueLabel
	caption := widget.NewLabel(label)
	caption.Importance = widget.LowImportance
	caption.SizeName = theme.SizeNameCaptionText
	header := container.NewHBox(caption, layout.NewSpacer(), valueLabel)
	return container.NewVBox(header, slider)
}

func (g *companionGUI) markSettingsDirty() {
	if g.settingsSyncing || g.settingsStatus == nil {
		return
	}
	g.settingsStatus.Importance = widget.WarningImportance
	g.settingsStatus.SetText("有未保存的修改；保存后会尝试应用到当前壁纸。")
}

func (g *companionGUI) refreshSettingsUI() {
	if g.srv == nil {
		if g.settingsStatus != nil {
			g.settingsStatus.SetText("companion 服务不可用。")
		}
		return
	}
	draft := g.srv.wallpaperSettings()
	g.settingsDraft = draft
	g.settingsSyncing = true
	defer func() { g.settingsSyncing = false }()

	if widget := g.settingsSelects["theme"]; widget != nil {
		widget.SetSelected(settingsThemeLabel(draft.Theme))
	}
	if widget := g.settingsSelects["backgroundtype"]; widget != nil {
		widget.SetSelected(settingsBackgroundLabel(draft.BackgroundType))
	}
	if widget := g.settingsEntries["accent"]; widget != nil {
		widget.SetText(weColorToHex(draft.AccentColor))
	}
	if widget := g.settingsEntries["backgroundurl"]; widget != nil {
		widget.SetText(draft.BackgroundURL)
	}
	checks := map[string]bool{
		"showclock":         draft.ShowClock,
		"showwidgets":       draft.ShowWidgets,
		"showstatus":        draft.ShowStatus,
		"visualizer":        draft.Visualizer,
		"nowplaying":        draft.NowPlaying,
		"lyricsindependent": draft.LyricsIndependent,
		"lyricsambient":     draft.LyricsAmbient,
		"shortcuts":         draft.Shortcuts,
	}
	for key, value := range checks {
		if widget := g.settingsChecks[key]; widget != nil {
			widget.SetChecked(value)
		}
	}
	sliders := map[string]float64{
		"cardopacity":          draft.CardOpacity,
		"shortcutlimit":        float64(draft.ShortcutLimit),
		"lyricsambientseconds": float64(draft.LyricsAmbientSeconds),
		"backgroundopacity":    draft.BackgroundOpacity,
		"backgroundblur":       draft.BackgroundBlur,
		"backgrounddim":        draft.BackgroundDim,
	}
	formats := map[string]func(float64) string{
		"cardopacity":          func(v float64) string { return fmt.Sprintf("%.0f%%", v*100) },
		"shortcutlimit":        func(v float64) string { return fmt.Sprintf("%.0f 个", v) },
		"lyricsambientseconds": func(v float64) string { return fmt.Sprintf("%.0f 秒", v) },
		"backgroundopacity":    func(v float64) string { return fmt.Sprintf("%.0f%%", v*100) },
		"backgroundblur":       func(v float64) string { return fmt.Sprintf("%.0f px", v) },
		"backgrounddim":        func(v float64) string { return fmt.Sprintf("%.0f%%", v*100) },
	}
	for key, value := range sliders {
		if widget := g.settingsSliders[key]; widget != nil {
			widget.SetValue(value)
		}
		if valueLabel := g.settingsValues[key]; valueLabel != nil && formats[key] != nil {
			valueLabel.SetText(formats[key](value))
		}
	}
	if g.settingsStatus != nil {
		path := wallpaperSettingsPath()
		project := findCompanionProjectDir()
		if project == "" {
			g.settingsStatus.Importance = widget.LowImportance
			g.settingsStatus.SetText("配置文件：" + path + "\n未找到壁纸工程目录；设置仍会保存，但无法应用。")
		} else {
			g.settingsStatus.Importance = widget.LowImportance
			g.settingsStatus.SetText("配置文件：" + path + "\n工程目录：" + project)
		}
	}
}

func (g *companionGUI) collectSettings() {
	if widget := g.settingsSelects["theme"]; widget != nil {
		g.settingsDraft.Theme = settingsThemeValue(widget.Selected)
	}
	if widget := g.settingsSelects["backgroundtype"]; widget != nil {
		g.settingsDraft.BackgroundType = settingsBackgroundValue(widget.Selected)
	}
	if widget := g.settingsEntries["accent"]; widget != nil {
		g.settingsDraft.AccentColor = normalizeWEColor(widget.Text)
	}
	if widget := g.settingsEntries["backgroundurl"]; widget != nil {
		g.settingsDraft.BackgroundURL = strings.TrimSpace(widget.Text)
	}
	checks := map[string]*bool{
		"showclock":         &g.settingsDraft.ShowClock,
		"showwidgets":       &g.settingsDraft.ShowWidgets,
		"showstatus":        &g.settingsDraft.ShowStatus,
		"visualizer":        &g.settingsDraft.Visualizer,
		"nowplaying":        &g.settingsDraft.NowPlaying,
		"lyricsindependent": &g.settingsDraft.LyricsIndependent,
		"lyricsambient":     &g.settingsDraft.LyricsAmbient,
		"shortcuts":         &g.settingsDraft.Shortcuts,
	}
	for key, target := range checks {
		if widget := g.settingsChecks[key]; widget != nil {
			*target = widget.Checked
		}
	}
	if widget := g.settingsSliders["cardopacity"]; widget != nil {
		g.settingsDraft.CardOpacity = widget.Value
	}
	if widget := g.settingsSliders["shortcutlimit"]; widget != nil {
		g.settingsDraft.ShortcutLimit = int(widget.Value)
	}
	if widget := g.settingsSliders["lyricsambientseconds"]; widget != nil {
		g.settingsDraft.LyricsAmbientSeconds = int(widget.Value)
	}
	if widget := g.settingsSliders["backgroundopacity"]; widget != nil {
		g.settingsDraft.BackgroundOpacity = widget.Value
	}
	if widget := g.settingsSliders["backgroundblur"]; widget != nil {
		g.settingsDraft.BackgroundBlur = widget.Value
	}
	if widget := g.settingsSliders["backgrounddim"]; widget != nil {
		g.settingsDraft.BackgroundDim = widget.Value
	}
}

func (g *companionGUI) saveSettings() {
	if g.srv == nil || g.settingsStatus == nil {
		return
	}
	g.collectSettings()
	draft := g.settingsDraft
	if g.settingsApply != nil {
		g.settingsApply.SetText("保存中…")
	}
	g.settingsStatus.Importance = widget.LowImportance
	g.settingsStatus.SetText("正在保存并应用…")
	go func() {
		saved, applied, message, err := g.srv.saveAndApplyWallpaperSettings(draft)
		fyne.Do(func() {
			g.settingsDraft = saved
			g.refreshSettingsUI()
			if g.settingsApply != nil {
				g.settingsApply.SetText("保存并应用")
			}
			if g.settingsStatus == nil {
				return
			}
			switch {
			case err != nil:
				g.settingsStatus.Importance = widget.WarningImportance
				g.settingsStatus.SetText("设置已保存，但应用失败：" + err.Error())
			case !applied:
				g.settingsStatus.Importance = widget.WarningImportance
				g.settingsStatus.SetText(firstNonEmpty(message, "设置已保存；当前环境未连接 Wallpaper Engine。"))
			default:
				g.settingsStatus.Importance = widget.SuccessImportance
				g.settingsStatus.SetText(firstNonEmpty(message, "设置已保存并应用到当前壁纸。"))
			}
		})
	}()
}

func settingsThemeLabel(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "light":
		return "浅色"
	case "auto":
		return "跟随系统"
	default:
		return "深色"
	}
}

func settingsThemeValue(label string) string {
	switch label {
	case "浅色":
		return "light"
	case "跟随系统":
		return "auto"
	default:
		return "dark"
	}
}

func settingsBackgroundLabel(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "image":
		return "静态图片"
	case "video":
		return "循环视频"
	case "none":
		return "纯色"
	default:
		return "主题渐变"
	}
}

func settingsBackgroundValue(label string) string {
	switch label {
	case "静态图片":
		return "image"
	case "循环视频":
		return "video"
	case "纯色", "纯色背景":
		return "none"
	default:
		return "theme"
	}
}

func (g *companionGUI) buildCatalog() fyne.CanvasObject {
	g.catalogSearch = widget.NewEntry()
	g.catalogSearch.SetPlaceHolder("搜索插件名称、ID 或标签")
	g.catalogSearch.OnChanged = func(string) { g.renderCatalog() }
	g.catalogStats = widget.NewLabel("读取中…")
	g.catalogStats.Importance = widget.LowImportance
	g.catalogStats.SizeName = theme.SizeNameCaptionText
	g.catalogStatus = widget.NewLabel("正在读取插件目录…")
	g.catalogStatus.Wrapping = fyne.TextWrapWord
	g.catalogStatus.Importance = widget.LowImportance
	g.catalogUpdated = widget.NewLabel("")
	g.catalogUpdated.Wrapping = fyne.TextWrapWord
	g.catalogUpdated.Importance = widget.LowImportance
	g.catalogUpdated.SizeName = theme.SizeNameCaptionText

	refreshBtn := widget.NewButtonWithIcon("刷新目录", theme.ViewRefreshIcon(), func() {
		g.refreshCatalog()
	})
	refreshBtn.Importance = widget.LowImportance
	header := g.pageHeader("插件市场", "从壁纸工程的 plugins.json 搜索并安装内置 JS 插件", refreshBtn)

	searchRow := container.NewBorder(nil, nil, widget.NewIcon(theme.SearchIcon()), nil, g.catalogSearch)
	searchCard := g.surfaceCard(
		"搜索插件",
		"安装请求会先进入 companion 待安装队列，由壁纸页下一次同步真正落地",
		container.NewVBox(searchRow, g.catalogStats, g.catalogUpdated),
	)

	statusRow := container.NewBorder(nil, nil, container.NewGridWrap(fyne.NewSize(24, 24), widget.NewIcon(theme.InfoIcon())), nil, g.catalogStatus)
	g.catalogBox = container.NewVBox()
	scroll := container.NewVScroll(g.catalogBox)
	scroll.SetMinSize(fyne.NewSize(0, 320))

	top := container.NewVBox(
		header,
		widget.NewSeparator(),
		searchCard,
		statusRow,
		widget.NewSeparator(),
	)
	body := container.NewBorder(top, nil, nil, nil, scroll)
	g.refreshCatalog()
	return container.NewPadded(body)
}

func (g *companionGUI) refreshCatalog() {
	if g.catalogBox == nil {
		return
	}
	if g.srv == nil {
		g.catalogStatus.SetText("companion 服务不可用。")
		return
	}
	catalog := g.srv.pluginCatalog()
	g.catalogEntries = catalog.Plugins
	g.catalogBox.Objects = nil
	if !catalog.OK {
		g.catalogStatus.SetText(catalog.Error)
		g.catalogStatus.Importance = widget.DangerImportance
		g.catalogStats.SetText("共 0 个 · 可安装 0")
		if g.catalogUpdated != nil {
			g.catalogUpdated.SetText("")
		}
		errorCard := g.surfaceCard(
			"没有找到插件目录",
			"插件市场需要壁纸工程里的 plugins/plugins.json",
			container.NewVBox(
				widget.NewLabel("确认安装包完整，或检查 MYPAGE_PLUGIN_CATALOG 环境变量。"),
				widget.NewButtonWithIcon("重新读取", theme.ViewRefreshIcon(), func() { g.refreshCatalog() }),
			),
		)
		g.catalogBox.Add(container.NewPadded(errorCard))
		g.catalogBox.Refresh()
		return
	}
	g.catalogStatus.SetText("选择内置插件加入待安装队列；壁纸页下一次同步会自动创建卡片。")
	g.catalogStatus.Importance = widget.LowImportance
	if g.catalogUpdated != nil {
		updated := strings.TrimSpace(catalog.Updated)
		if updated == "" {
			updated = "未标注更新时间"
		}
		g.catalogUpdated.SetText(fmt.Sprintf("目录更新时间：%s · %s", updated, catalog.Path))
	}
	g.renderCatalog()
}

func (g *companionGUI) renderCatalog() {
	if g.catalogBox == nil || g.catalogStatus == nil {
		return
	}
	query := strings.ToLower(strings.TrimSpace(g.catalogSearch.Text))
	var installed map[string]bool
	var pending map[string]bool
	if g.srv != nil && g.srv.plugins != nil {
		state := g.srv.plugins.snapshot()
		installed = make(map[string]bool, len(state.Plugins))
		for _, plugin := range state.Plugins {
			installed[plugin.ID] = true
		}
		pending = make(map[string]bool, len(state.Pending))
		for _, item := range state.Pending {
			pending[item.ID] = true
		}
	}

	installable := 0
	for _, entry := range g.catalogEntries {
		if entry.Installable {
			installable++
		}
	}
	if g.catalogStats != nil {
		g.catalogStats.SetText(fmt.Sprintf("共 %d 个 · 可安装 %d · 已安装 %d · 待安装 %d",
			len(g.catalogEntries), installable, len(installed), len(pending)))
	}

	g.catalogBox.Objects = nil
	shown := 0
	for _, entry := range g.catalogEntries {
		entry := entry
		haystack := strings.ToLower(strings.Join([]string{
			entry.ID, entry.Name, entry.Description, entry.Repo, entry.Author,
			strings.Join(entry.Tags, " "),
		}, " "))
		if query != "" && !strings.Contains(haystack, query) {
			continue
		}
		shown++
		g.catalogBox.Add(g.catalogCard(entry, installed[entry.ID], pending[entry.ID]))
	}
	if shown == 0 {
		empty := g.surfaceCard(
			"没有匹配的插件",
			"换一个关键词试试",
			container.NewVBox(
				container.NewCenter(widget.NewIcon(theme.SearchIcon())),
				widget.NewLabel("可以搜索插件名称、ID、描述或标签。"),
			),
		)
		g.catalogBox.Add(container.NewPadded(empty))
	}
	g.catalogBox.Refresh()
}

func (g *companionGUI) catalogCard(entry PluginCatalogEntry, installed, pending bool) fyne.CanvasObject {
	version := strings.TrimSpace(entry.Version)
	if version == "" {
		version = "未标注版本"
	}
	subtitleParts := []string{"v" + version, pluginSourceLabel(entry.Source), entry.ID}
	if entry.Official {
		subtitleParts = append(subtitleParts, "官方")
	}
	subtitle := strings.Join(subtitleParts, " · ")

	body := container.NewVBox()
	if entry.Description != "" {
		description := widget.NewLabel(entry.Description)
		description.Wrapping = fyne.TextWrapWord
		description.Importance = widget.LowImportance
		body.Add(description)
	}
	if len(entry.Tags) > 0 {
		tags := widget.NewLabel(strings.Join(entry.Tags, " · "))
		tags.Wrapping = fyne.TextWrapWord
		tags.Importance = widget.LowImportance
		tags.SizeName = theme.SizeNameCaptionText
		body.Add(tags)
	}
	if entry.Note != "" && !installed && !pending {
		note := widget.NewLabel(entry.Note)
		note.Wrapping = fyne.TextWrapWord
		note.Importance = widget.WarningImportance
		note.SizeName = theme.SizeNameCaptionText
		body.Add(note)
	}
	if entry.Repo != "" {
		repo := widget.NewLabel("仓库：" + entry.Repo)
		repo.Importance = widget.LowImportance
		repo.SizeName = theme.SizeNameCaptionText
		body.Add(repo)
	}

	status := widget.NewLabel("")
	var action fyne.CanvasObject
	switch {
	case installed:
		status.SetText("● 已安装")
		status.Importance = widget.SuccessImportance
		manage := widget.NewButtonWithIcon("管理", theme.ListIcon(), func() { g.showPage(1) })
		manage.Importance = widget.LowImportance
		action = manage
	case pending:
		status.SetText("● 待安装")
		status.Importance = widget.WarningImportance
		cancel := widget.NewButtonWithIcon("取消", theme.CancelIcon(), func() {
			if g.srv == nil || g.srv.plugins == nil {
				return
			}
			state, err := g.srv.plugins.cancelPending(entry.ID)
			if err != nil {
				dialog.ShowError(err, g.win)
				return
			}
			g.renderPlugins(state)
			g.refreshCatalog()
		})
		cancel.Importance = widget.LowImportance
		action = cancel
	case entry.Installable:
		status.SetText("○ 可安装")
		status.Importance = widget.LowImportance
		install := widget.NewButtonWithIcon("安装", theme.DownloadIcon(), func() {
			g.installCatalogEntry(entry)
		})
		install.Importance = widget.HighImportance
		action = install
	default:
		status.SetText("○ 不可用")
		status.Importance = widget.LowImportance
		unavailable := widget.NewButtonWithIcon("不可安装", theme.CancelIcon(), nil)
		unavailable.Disable()
		unavailable.Importance = widget.LowImportance
		action = unavailable
	}
	status.SizeName = theme.SizeNameCaptionText
	body.Add(widget.NewSeparator())
	// 用 HBox + spacer 收紧底部：Border 的右槽位容易把按钮拉满整行。
	body.Add(container.NewHBox(status, layout.NewSpacer(), action))
	return container.NewPadded(g.surfaceCard(entry.Name, subtitle, body))
}

func (g *companionGUI) installCatalogEntry(entry PluginCatalogEntry) {
	if g.srv == nil || g.srv.plugins == nil {
		dialog.ShowError(fmt.Errorf("插件状态库不可用"), g.win)
		return
	}
	state, err := g.srv.installPendingFromCatalog(entry.ID)
	if err != nil {
		dialog.ShowError(err, g.win)
		return
	}
	g.renderPlugins(state)
	if g.catalogStatus != nil {
		g.catalogStatus.Importance = widget.SuccessImportance
		g.catalogStatus.SetText(fmt.Sprintf("「%s」已加入待安装队列；壁纸页下一次同步时安装。", entry.Name))
	}
	g.renderCatalog()
}

func (g *companionGUI) pendingPluginCard(plugin PendingPlugin) fyne.CanvasObject {
	version := strings.TrimSpace(plugin.Version)
	if version == "" {
		version = "未标注版本"
	}
	status := widget.NewLabel("● 等待壁纸页安装")
	status.Importance = widget.WarningImportance
	status.SizeName = theme.SizeNameCaptionText
	cancel := widget.NewButtonWithIcon("取消", theme.CancelIcon(), func() {
		if g.srv == nil || g.srv.plugins == nil {
			return
		}
		state, err := g.srv.plugins.cancelPending(plugin.ID)
		if err != nil {
			dialog.ShowError(err, g.win)
			return
		}
		g.renderPlugins(state)
		if g.catalogBox != nil {
			g.renderCatalog()
		}
	})
	cancel.Importance = widget.LowImportance
	content := container.NewVBox(
		widget.NewLabel("壁纸页下一次同步时会创建这个插件；无需重新打开面板。"),
		widget.NewSeparator(),
		container.NewBorder(nil, nil, status, nil, cancel),
	)
	return container.NewPadded(g.surfaceCard(plugin.Name, "v"+version+" · 待安装 · "+plugin.ID, content))
}

func pluginSourceLabel(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "bundled", "builtin", "built-in":
		return "内置"
	case "repo", "repository":
		return "仓库"
	case "manifest", "url", "remote":
		return "远程"
	case "", "unknown":
		return "未知来源"
	default:
		return source
	}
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
	if g.sideStatus != nil {
		g.sideStatus.SetText("服务运行中 · 已复制")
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
	g.refreshWEDebugStatus()
	go func() {
		ffmpeg := FindFFmpeg()
		gpu := DetectGPU(ffmpeg)
		ticker := time.NewTicker(3 * time.Second)
		debugTicker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		defer debugTicker.Stop()
		for {
			select {
			case <-ticker.C:
				g.refreshOverview(ffmpeg, gpu)
				g.mu.Lock()
				last := g.lastPluginRev
				g.mu.Unlock()
				if g.srv != nil && g.srv.plugins != nil && g.srv.plugins.revisionValue() != last {
					fyne.Do(func() {
						g.refreshPlugins()
						// pending 被页面消费后，插件市场里的“待安装”状态也要跟着消失。
						if g.catalogBox != nil {
							g.refreshCatalog()
						}
					})
				}
			case <-debugTicker.C:
				g.refreshWEDebugStatus()
			}
		}
	}()
}

func (g *companionGUI) refreshWEDebugStatus() {
	if g.srv == nil || g.weDebugStatus == nil {
		return
	}
	g.mu.Lock()
	if g.weDebugChecking || g.weDebugStarting {
		g.mu.Unlock()
		return
	}
	g.weDebugChecking = true
	g.mu.Unlock()
	go func() {
		state := g.srv.weDebugState(true)
		fyne.Do(func() {
			g.applyWEDebugState(state)
			g.mu.Lock()
			g.weDebugChecking = false
			g.mu.Unlock()
		})
	}()
}

func (g *companionGUI) applyWEDebugState(state WEDebugState) {
	if g.weDebugStatus == nil {
		return
	}
	headline := ""
	switch {
	case !state.Supported:
		headline = "仅 Windows 支持调试启动"
		g.weDebugStatus.Importance = widget.LowImportance
	case state.Ready:
		headline = "调试端口已就绪"
		g.weDebugStatus.Importance = widget.SuccessImportance
	case state.Running:
		headline = "WE 运行中，端口未就绪"
		g.weDebugStatus.Importance = widget.WarningImportance
	case state.Exe == "":
		headline = "未找到 Wallpaper Engine"
		g.weDebugStatus.Importance = widget.WarningImportance
	default:
		headline = "WE 未运行"
		g.weDebugStatus.Importance = widget.LowImportance
	}
	g.weDebugStatus.SetText(headline)
	if g.weDebugDetail != nil {
		lines := []string{}
		if state.Exe != "" {
			lines = append(lines, "exe  "+state.Exe)
		}
		if state.ConfigPath != "" {
			lines = append(lines, "cfg  "+state.ConfigPath)
		}
		if state.URL != "" {
			lines = append(lines, "url  "+state.URL)
		}
		if state.Message != "" && state.Message != headline {
			lines = append(lines, state.Message)
		}
		g.weDebugDetail.SetText(strings.Join(lines, "\n"))
	}
	if g.weDebugOpen != nil {
		if state.Ready {
			g.weDebugOpen.Enable()
		} else {
			g.weDebugOpen.Disable()
		}
	}
	if g.weDebugStart != nil && !g.weDebugStarting {
		if state.Supported && state.Exe != "" {
			g.weDebugStart.Enable()
		} else {
			g.weDebugStart.Disable()
		}
	}
}

func (g *companionGUI) startWEDebug() {
	if g.srv == nil || g.weDebugStart == nil {
		return
	}
	g.mu.Lock()
	if g.weDebugStarting {
		g.mu.Unlock()
		return
	}
	g.weDebugStarting = true
	g.mu.Unlock()
	g.weDebugStart.Disable()
	g.weDebugStart.SetText("正在启动…")
	if g.weDebugStatus != nil {
		g.weDebugStatus.Importance = widget.LowImportance
		g.weDebugStatus.SetText("正在重启 Wallpaper Engine…")
	}
	if g.weDebugDetail != nil {
		g.weDebugDetail.SetText("关闭 WE → 写入 cefdevtoolsport → 独立启动 → 等待端口")
	}
	go func() {
		state, err := g.srv.startWEDebug(0)
		fyne.Do(func() {
			g.mu.Lock()
			g.weDebugStarting = false
			g.mu.Unlock()
			g.weDebugStart.SetText("以调试模式启动 WE")
			if state.Supported && state.Exe != "" {
				g.weDebugStart.Enable()
			} else {
				g.weDebugStart.Disable()
			}
			g.applyWEDebugState(state)
			if err != nil && g.weDebugStatus != nil {
				g.weDebugStatus.Importance = widget.WarningImportance
				g.weDebugStatus.SetText("启动失败：" + err.Error())
			}
		})
	}()
}

func (g *companionGUI) openWEDebugPage() {
	if g.srv == nil {
		return
	}
	if g.weDebugStatus != nil {
		g.weDebugStatus.Importance = widget.LowImportance
		g.weDebugStatus.SetText("正在检查调试端口…")
	}
	go func() {
		state := g.srv.weDebugState(true)
		if !state.Ready {
			fyne.Do(func() {
				g.applyWEDebugState(state)
				if g.weDebugStatus != nil {
					g.weDebugStatus.Importance = widget.WarningImportance
					g.weDebugStatus.SetText("调试端口还没就绪，请先以调试模式启动 WE")
				}
			})
			return
		}
		err := openExternalURL(state.URL)
		fyne.Do(func() {
			g.applyWEDebugState(state)
			if err != nil {
				if g.weDebugStatus != nil {
					g.weDebugStatus.Importance = widget.WarningImportance
					g.weDebugStatus.SetText("打开浏览器失败：" + err.Error())
				}
				return
			}
			if g.weDebugStatus != nil {
				g.weDebugStatus.Importance = widget.SuccessImportance
				g.weDebugStatus.SetText("已打开调试页；在列表中选择 index.html")
			}
		})
	}()
}

func (g *companionGUI) refreshOverview(ffmpeg string, gpu GPUInfo) {
	g.srv.mu.RLock()
	count := len(g.srv.snapshot.Items)
	g.srv.mu.RUnlock()
	fyne.Do(func() {
		if g.countLabel != nil {
			g.countLabel.SetText(fmt.Sprintf("%d 个", count))
		}
		if g.ffmpegLabel != nil {
			if ffmpeg == "" {
				g.ffmpegLabel.SetText("未安装")
			} else {
				g.ffmpegLabel.SetText("可用")
			}
		}
		if g.gpuLabel != nil {
			summary := gpu.Summary()
			if summary == "" {
				summary = "软件编码"
			}
			g.gpuLabel.SetText(summary)
		}
		if g.sideStatus != nil {
			g.sideStatus.SetText("服务运行中")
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
