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

	pageStack    *fyne.Container
	overviewPage fyne.CanvasObject
	pluginsPage  fyne.CanvasObject
	overviewBtn  *widget.Button
	pluginsBtn   *widget.Button

	pluginBox      *fyne.Container
	pluginStatus   *widget.Label
	pluginTotal    *widget.Label
	pluginEnabled  *widget.Label
	pluginDisabled *widget.Label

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
	g.overviewPage = g.buildOverview()
	g.pluginsPage = g.buildPlugins()
	g.pageStack = container.NewStack(g.overviewPage, g.pluginsPage)
	g.pluginsPage.Hide()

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

	g.overviewBtn = g.navButton("概览", theme.HomeIcon(), func() { g.showPage(0) })
	g.pluginsBtn = g.navButton("插件管理", theme.ListIcon(), func() { g.showPage(1) })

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
	nav := container.NewVBox(
		widget.NewSeparator(),
		navCaption,
		g.overviewBtn,
		g.pluginsBtn,
	)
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
	if g.overviewPage == nil || g.pluginsPage == nil {
		return
	}
	if index == 0 {
		g.overviewPage.Show()
		g.pluginsPage.Hide()
	} else {
		g.overviewPage.Hide()
		g.pluginsPage.Show()
		g.refreshPlugins()
	}
	if g.overviewBtn != nil {
		if index == 0 {
			g.overviewBtn.Importance = widget.HighImportance
		} else {
			g.overviewBtn.Importance = widget.LowImportance
		}
		g.overviewBtn.Refresh()
	}
	if g.pluginsBtn != nil {
		if index == 1 {
			g.pluginsBtn.Importance = widget.HighImportance
		} else {
			g.pluginsBtn.Importance = widget.LowImportance
		}
		g.pluginsBtn.Refresh()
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

	pluginNote := widget.NewLabel("插件安装状态由壁纸页同步到 companion。修改后重新加载壁纸页生效；删除操作会保留 tombstone，壁纸页下一次加载时移除对应卡片。")
	pluginNote.Wrapping = fyne.TextWrapWord
	pluginNote.Importance = widget.LowImportance
	openPlugins := widget.NewButtonWithIcon("打开插件管理", theme.ListIcon(), func() {
		g.showPage(1)
	})
	openPlugins.Importance = widget.LowImportance
	pluginCard := g.surfaceCard(
		"插件管理",
		"在独立页面启用、禁用或删除已安装的 JS 插件",
		container.NewVBox(pluginNote, openPlugins),
	)

	header := g.pageHeader("概览", "Mypage companion · 本机伴生服务", nil)
	body := container.NewVBox(
		header,
		widget.NewSeparator(),
		statusCard,
		widget.NewSeparator(),
		connectionCard,
		widget.NewSeparator(),
		pluginCard,
	)
	return container.NewVScroll(container.NewPadded(body))
}

func (g *companionGUI) buildPlugins() fyne.CanvasObject {
	g.pluginTotal = widget.NewLabel("0")
	g.pluginEnabled = widget.NewLabel("0")
	g.pluginDisabled = widget.NewLabel("0")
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
		"来自壁纸页的 jsplugin 卡片",
		container.NewGridWithColumns(3,
			g.statBlock("已安装", g.pluginTotal),
			g.statBlock("已启用", g.pluginEnabled),
			g.statBlock("已禁用", g.pluginDisabled),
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

	if len(state.Plugins) == 0 {
		empty := g.surfaceCard(
			"还没有已安装插件",
			"打开壁纸设置 → 插件，安装后这里会自动同步。",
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

	if len(state.Deleted) > 0 {
		g.pluginStatus.SetText(fmt.Sprintf("有 %d 个删除操作等待壁纸页下次加载确认。", len(state.Deleted)))
	} else {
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
