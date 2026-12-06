#!/usr/bin/env node
/**
 * 构建 Wallpaper Engine Web 壁纸本地导入包。
 *
 * 注意：Wallpaper Engine 的 .pkg 是 Scene 壁纸归档，Web 壁纸没有官方
 * Web -> .pkg 编译路径；这里产出的是可解压后手动导入的 .zip 项目包。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const skipCompanion = args.has('--skip-companion');
const skipZip = args.has('--no-zip');

function argValue(name, fallback = '') {
  const prefix = `--${name}=`;
  const raw = process.argv.slice(2).find((item) => item.startsWith(prefix));
  return raw === undefined ? fallback : raw.slice(prefix.length);
}

const companionArch = argValue('companion-arch', process.env.COMPANION_ARCH || 'amd64');
const releaseLabel = argValue('label', process.env.RELEASE_LABEL || '').replace(/[^a-zA-Z0-9._-]/g, '');
const requireCompanion = args.has('--require-companion') || process.env.REQUIRE_COMPANION === '1';
const artifactSuffix = releaseLabel ? `-${releaseLabel}` : '';

const version = JSON.parse(fs.readFileSync(path.join(root, 'wallpaper_mypage/version.json'), 'utf8')).version;
const buildRoot = path.join(root, 'build', 'wallpaper_mypage');
const projectName = 'wallpaper_mypage';
const projectDir = path.join(buildRoot, projectName);
const distDir = path.join(root, 'dist');
const zipPath = path.join(distDir, `${projectName}-${version}${artifactSuffix}.zip`);
const updateZipPath = path.join(distDir, `${projectName}-${version}${artifactSuffix}-update.zip`);

function log(msg) { console.log(`[wallpaper_mypage] ${msg}`); }
function fail(msg) { console.error(`[wallpaper_mypage] ${msg}`); process.exitCode = 1; throw new Error(msg); }

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

function writeInstallGuide() {
  const guide = `wallpaper_mypage · Wallpaper Engine 本地导入包
版本：${version}
companion 目标：Windows ${companionArch}
类型：Web 壁纸项目（不是 .pkg，Wallpaper Engine 没有 Web -> .pkg 的官方编译路径）

一、导入
1. 解压本压缩包，得到 ${projectName} 文件夹。
2. 把整个文件夹放到：
   ...\\Steam\\steamapps\\common\\wallpaper_engine\\projects\\myprojects\\
   或者打开 Wallpaper Engine 编辑器，把文件夹里的 index.html 拖到 Create Wallpaper。
3. 在 Wallpaper Engine 的 Installed 里选择 Mypage（UI）。
4. 如果已有项目，用项目目录里的 project.json 打开：
   wallpaper32.exe -control openWallpaper -file "...\\${projectName}\\project.json"
   （64 位用 wallpaper64.exe）

二、桌面快捷方式 / 系统媒体控制（需要 companion）
1. 运行 companion\\wallpaper_mypage-companion.exe，默认隐藏到系统托盘并保持后台运行。
2. 托盘菜单「复制服务地址」可得到带 token 的地址，例如：
   http://127.0.0.1:17321/?token=...
3. 在壁纸属性里把「快捷方式 / 壁纸库助手地址」填成这个地址；Token 会从 URL 自动读取。
4. 壁纸底部系统媒体长条右侧的上一首 / 播放暂停 / 下一首会通过 companion 控制 SMTC；未设置「只监听媒体应用」时发送 Windows 媒体键，设置后精确控制该应用的会话。
5. 壁纸设置里不能输入文字时，点右下角「键盘输入」使用屏幕键盘；粘贴按钮优先通过 companion 读取剪贴板，浏览器剪贴板只做回退。
6. 不想显示桌面应用卡片时，把「显示桌面应用卡片」关掉；媒体控制仍可使用。
7. Windows amd64 的 companion 面板使用 Fyne（fyne.io）。打开面板 →「插件管理」可以查看壁纸页已安装的 JS 插件，并启用、禁用或删除；状态修改后壁纸页下一次加载/轮询时生效。
8. 如果通过 -control openWallpaper -file 打开后属性没生效（该命令可能按项目默认值启动），运行：
   wallpaper64.exe -control applyProperties -properties RAW~({"shortcutsurl":"http://127.0.0.1:17321/?token=...","shortcutstoken":"...","backgroundtype":"video","backgroundurl":"C:/path/to/bg.webm"})~END
9. 更新脚本会把开机启动写入 HKCU Run（wallpaper_mypage-companion），重启后以托盘后台方式拉起 companion；不想自启可运行：
   companion\\wallpaper_mypage-companion.exe -remove-autostart
10. 已有工程更新（保留 project.json 和配置）：
   powershell -ExecutionPolicy Bypass -File .\\install-update.ps1 -ProjectPath "...\\projects\\myprojects\\go-homepage-wallpaper"
   更新脚本会备份旧文件、覆盖页面与 companion、写开机启动并启动新版。
11. 调试壁纸：打开 companion 概览页 →「Wallpaper Engine 调试」→「以调试模式启动 WE」。companion 会请求 WE 退出、写入安装目录 config.json 的 general.user.cefdevtoolsport（默认 17398，原文件备份为 config.json.wallpaper_mypage.bak），再用独立进程重新启动 WE。就绪后点「打开调试页」，在 http://127.0.0.1:17398/ 的文件列表里选择 index.html 即可查看真实壁纸并打开 DevTools。WE 不是 companion 的子进程，关闭 companion 不会结束 WE。
12. 壁纸右下角会显示 companion 连接状态；第一次在 WE 里启动且未连接时，会弹出一次安装提示，可复制 Releases 下载地址。提示只在 WE 壁纸里出现，普通浏览器预览不弹；关闭后点状态胶囊可再次打开。下载地址复制不依赖 companion；如果 CEF 拦截剪贴板，地址会自动选中，按 Ctrl+C 即可。

三、界面与背景
- 左侧栏可收缩，页面列表支持多个主页面；设置入口在侧栏底部。
- 右上角设置浮窗包含页面 / 组件 / 插件 / 外观 / 背景 / 关于。
- 右键壁纸 → 属性可设置背景类型、背景文件、背景地址、背景不透明度、模糊和暗色遮罩。
-「全局组件不透明度」和「背景不透明度」是分开的两个滑块：前者只改卡片/Dock/媒体卡/状态条底色，后者只改图片或视频背景。
-「待机隐藏」可设置等待时间；超时后只保留背景，单击任意处恢复。
-「歌词组件」可设置独立显示不随组件淡出；开启待机展开后，桌面无操作默认 10 秒，歌词和歌曲信息从底部向上展开，鼠标移动或按键恢复。
-「性能监控」组件显示 CPU、内存、系统盘、运行时长和壁纸帧率，可在组件设置里逐项开关；CPU 内存磁盘经 companion 的 /sysinfo 读取，帧率来自 Wallpaper Engine API。
-「任务栏安全区」默认自动读取 Windows 任务栏高度；侧栏、Dock、状态条、播放条、Toast 和设置窗会停在任务栏上方。自动值不合适时可在 外观 → 任务栏安全区 手动调 0–120px。
- Web 壁纸的视频背景只保证 WebM / OGV / OGG；MP4、MOV、MKV 等格式不能直接播放（文件选择器也可能直接过滤掉）。壁纸库会自动把视频项目转成源目录的 mypage_output.webm，下次直接复用；也可以手动用网页插件「格式转换」或命令行：
  ffmpeg -i input.mp4 -c:v libvpx-vp9 -crf 32 -b:v 0 -c:a libopus output.webm
- 本地路径背景需要 companion 运行：WE 的 CEF 直接播放 file:/// 视频会报 Format error；会自动把本地 WebM/OGV/图片改写成 companion 的 /media-file 流式地址。
- 格式转换是网页内置插件，不在 companion 窗口里：保持 companion 运行，打开 设置 → 插件 → 安装「格式转换」；在壁纸卡片里拖入 MP4 / MOV / MKV / MP3 / WAV / 图片，选择 MP4 / MKV / WebM / MOV / AVI / GIF / MP3 / WAV / FLAC / M4A / OGG / OPUS / PNG / JPG / WebP 即可。转换由 companion 调本机 ffmpeg 完成，带进度和下载，自动探测 GPU 硬件编码，失败回退软件编码。

四、壁纸库快速选择（需要 companion）
1. 保持 companion 运行，右键托盘图标 →「复制服务地址」得到带 token 地址。
2. 设置 → 背景 → 在「助手地址」填入该地址，点「从壁纸库选择」。
3. companion 会读取 Wallpaper Engine 的 myprojects / 431960 / backup 和 Workshop 431960 项目；点卡片即可应用。
4. 图片/Scene/Web 项目使用 preview 封面；video 项目会自动挑选最可能的壁纸本体视频并转码到源目录的 mypage_output.webm，页面会显示“正在转码视频”和进度，转码完成后直接应用视频背景；再次打开壁纸库优先使用已有的 mypage_output.webm。

五、可交互 API
- 用户属性：时钟/组件/强调色/全局组件不透明度/媒体信息/音频可视化/快捷方式/背景。
- 系统媒体：歌名、艺术家、专辑、封面、主色、播放状态、进度；底部媒体条会从 LRCLIB 获取同步歌词，显示当前句 + 下一句，并可通过 companion 控制播放。
- 0.5.12 起 companion 额外读取网易云进程内存中的 Schedule/Duration，补齐网易云 SMTC 缺失的进度和时长；其它播放器仍走 SMTC。壁纸连上 companion 后标题、歌手、播放状态和进度优先走 companion（500ms 轮询，最多 1.2s 超时），Wallpaper Engine 只补封面。连接失败会自动回退 WE，恢复后自动切回。
- 网易云不向系统提供 seek：SMTC 的 TryChangePlaybackPositionAsync 会返回成功但不跳转，因此 companion 对网易云的 /media/seek 返回 502，页面把进度条标为只读并提示“仅同步显示”，避免假拖动。
- 键盘：WE 的 Web 壁纸物理键盘只在本地 URL + 隐藏桌面图标时实验性可用；设置里提供屏幕键盘和 companion 剪贴板粘贴作为兜底。
- 歌词请求只使用曲名/歌手，不经过 companion；没有网络或没有同步歌词时，媒体条仍显示曲目信息，不影响播放。
- 音频可视化：128 个频段（左 0-63，右 64-127）。
- 主机数据：FPS、音频、视口来自 Wallpaper API；媒体状态在 companion 可用时优先走 Go/SMTC。
- 鼠标/键盘：Web 壁纸的输入受 Wallpaper Engine 桌面层级限制；需要交互时先隐藏桌面图标：
  右键系统托盘的 Wallpaper Engine 图标 →「隐藏桌面图标」，或执行 wallpaper64.exe -control hideIcons。
  Wallpaper Engine 设置页没有给这个动作绑定热键；需要热键可给上面的命令建 Windows 快捷方式并在属性里设置。

六、插件安全（0.5.0 起）
- 每个插件必须同时有 <id>.js 和 <id>.manifest.json；manifest 里声明 cors / apis / companion / weapi。
- 插件只在 Web Worker 执行，不能直接 fetch、开 WebSocket、读 localStorage 或操作 DOM；所有数据请求统一走宿主 API。
- 未声明的域、API、companion 接口和 Wallpaper Engine 数据会被拒绝；安装/更新时会显示权限条。
- manifest 里写 * 表示不限制，会被标记为“高危”，安装时必须二次确认；只安装你信任来源的插件。
- 插件存储按插件 id 隔离；HTML 与设置面板会经过清洗。
- 插件协议与权限说明：docs/PLUGIN-SPEC.md（源码仓库内）。

七、重要限制
- 不要把这个包发布到 Steam Workshop；project.json 已设 visibility=private。
- .pkg 不能装 Web 壁纸；.mpkg 是 Android 的 Scene/Video 导出，也不支持 Web。
- 快捷方式枚举和壁纸库枚举都不在 Web Wallpaper API 里，必须由本地 companion 读取。
`;
  fs.writeFileSync(path.join(projectDir, 'INSTALL.txt'), guide, 'utf8');
}

function buildCompanion() {
  if (skipCompanion) {
    if (requireCompanion) fail('要求必须编译 companion，但传入了 --skip-companion');
    log('跳过 companion 编译');
    return;
  }
  const outDir = path.join(projectDir, 'companion');
  fs.mkdirSync(outDir, { recursive: true });
  // Windows amd64 使用 Fyne（需要 CGO/OpenGL）；Windows arm64 继续使用
  // 旧的 Win32/GDI 过渡 GUI，因此保持 CGO=0。
  const useFyne = companionArch === 'amd64';
  const cgoEnabled = useFyne ? '1' : '0';
  const env = { ...process.env, GOOS: 'windows', GOARCH: companionArch, CGO_ENABLED: cgoEnabled };
  if (useFyne) {
    const cc = process.env.MYPAGE_WINDOWS_CC
      || (process.platform === 'linux' ? 'x86_64-w64-mingw32-gcc' : '');
    if (cc) env.CC = cc;
  }
  try {
    execFileSync('go', [
      'build', '-trimpath', '-ldflags', '-s -w -H=windowsgui',
      '-o', path.join(outDir, 'wallpaper_mypage-companion.exe'),
      '.',
    ], {
      cwd: path.join(root, 'wallpaper_mypage/companion'),
      stdio: 'inherit',
      env,
    });
    fs.copyFileSync(path.join(root, 'wallpaper_mypage/companion/list-shortcuts.ps1'), path.join(outDir, 'list-shortcuts.ps1'));
    fs.copyFileSync(path.join(root, 'wallpaper_mypage/install/start-companion.bat'), path.join(outDir, 'start-companion.bat'));
    fs.copyFileSync(path.join(root, 'wallpaper_mypage/companion/FONT-LICENSE.txt'), path.join(outDir, 'FONT-LICENSE.txt'));
    fs.copyFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), path.join(outDir, 'THIRD-PARTY-NOTICES.md'));
    log(`companion.exe 已编译（windows/${companionArch}${useFyne ? ' · Fyne' : ' · legacy GUI'}）`);
  } catch (err) {
    if (requireCompanion) fail(`companion 编译失败：${err.message}`);
    log(`companion 编译失败（仍会打包源码）：${err.message}`);
    copyDir(path.join(root, 'wallpaper_mypage/companion'), outDir);
  }
}

function writeUpdatePackage() {
  const updateRoot = path.join(root, 'build', 'wallpaper_mypage-update');
  const updateZip = updateZipPath;
  fs.rmSync(updateRoot, { recursive: true, force: true });
  fs.mkdirSync(updateRoot, { recursive: true });
  for (const item of ['index.html', 'css', 'js', 'plugins', 'fixtures', 'vendor', 'scene', 'scene-demo.html', 'wallpaper.css', 'wallpaper-bridge.js', 'preview.png', 'companion', 'version.json', 'install-update.ps1']) {
    const source = path.join(projectDir, item);
    if (fs.existsSync(source)) {
      fs.cpSync(source, path.join(updateRoot, item), { recursive: true });
    }
  }
  fs.writeFileSync(path.join(updateRoot, 'UPDATE.txt'), `wallpaper_mypage ${version} 代码更新包

companion 目标：Windows ${companionArch}

这是给已有 Wallpaper Engine 工程用的覆盖包，不包含 project.json。
在解压后的本目录执行：
  powershell -ExecutionPolicy Bypass -File .\\install-update.ps1 -ProjectPath "F:\\...\\projects\\myprojects\\go-homepage-wallpaper"

脚本会先备份现有 index.html/css/js/companion，再覆盖，并注册 companion 开机启动。
`, 'utf8');
  fs.rmSync(updateZip, { force: true });
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-c', '-f', updateZip, '-C', updateRoot, '.'], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-qr', updateZip, '.'], { cwd: updateRoot, stdio: 'inherit' });
  }
  log(`更新包：${updateZip}`);
}

function main() {
  if (!['amd64', 'arm64'].includes(companionArch)) fail(`companion 架构必须是 amd64 或 arm64，收到：${companionArch}`);
  if (!fs.existsSync(path.join(root, 'static/index.html'))) fail('缺少 static/index.html');
  if (!fs.existsSync(path.join(root, 'wallpaper_mypage/project.json'))) fail('缺少 wallpaper_mypage/project.json');
  if (releaseLabel) log(`发布产物后缀：-${releaseLabel}`);

  fs.rmSync(buildRoot, { recursive: true, force: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });

  log('复制 static/ 到壁纸项目');
  copyDir(path.join(root, 'static'), projectDir);

  // 把壁纸桥接脚本注入到静态主页，保持原主页代码不动。
  const indexPath = path.join(projectDir, 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');
  // 所有静态资源的 ?v= 必须跟随这次的版本号。否则 Wallpaper Engine 的 CEF
  // 会继续用旧 URL 命中缓存，磁盘上的 wallpaper-bridge.js 已经更新，页面
  // 实际跑的还是上一版脚本。
  html = html.replace(/\?v=[^"']+/g, `?v=${version}`);
  if (!html.includes('wallpaper.css')) {
    html = html.replace('</head>', `  <link rel="stylesheet" href="./wallpaper.css?v=${version}">\n</head>`);
  }
  if (!html.includes('wallpaper-bridge.js')) {
    html = html.replace('</body>', `  <script src="./wallpaper-bridge.js?v=${version}"></script>\n</body>`);
  }
  fs.writeFileSync(indexPath, html, 'utf8');

  fs.copyFileSync(path.join(root, 'wallpaper_mypage/wallpaper.css'), path.join(projectDir, 'wallpaper.css'));
  fs.copyFileSync(path.join(root, 'wallpaper_mypage/wallpaper-bridge.js'), path.join(projectDir, 'wallpaper-bridge.js'));
  fs.copyFileSync(path.join(root, 'wallpaper_mypage/project.json'), path.join(projectDir, 'project.json'));
  fs.copyFileSync(path.join(root, 'wallpaper_mypage/version.json'), path.join(projectDir, 'version.json'));

  const preview = path.join(root, 'wallpaper_mypage/preview.png');
  const fallbackPreview = path.join(root, 'docs/preview.png');
  fs.copyFileSync(fs.existsSync(preview) ? preview : fallbackPreview, path.join(projectDir, 'preview.png'));

  writeInstallGuide();
  fs.copyFileSync(path.join(root, 'wallpaper_mypage/install/install.ps1'), path.join(projectDir, 'install.ps1'));
  fs.copyFileSync(path.join(root, 'wallpaper_mypage/install/install-update.ps1'), path.join(projectDir, 'install-update.ps1'));

  buildCompanion();

  fs.writeFileSync(path.join(projectDir, 'build-manifest.json'), JSON.stringify({
    name: projectName,
    version,
    companionArch,
    releaseLabel: releaseLabel || 'local',
    type: 'wallpaper-engine-web',
    generatedAt: new Date().toISOString(),
    entry: 'index.html',
    project: 'project.json',
    import: '手动解压到 wallpaper_engine/projects/myprojects 或把 index.html 拖进编辑器',
    packaging: 'zip (Web 壁纸没有官方 .pkg 编译路径)',
  }, null, 2));

  if (!skipZip) {
    fs.rmSync(zipPath, { force: true });
    if (process.platform === 'win32') {
      // Windows 10+ 自带 bsdtar；比 .NET ZipFile 更可靠地把路径写成标准 /
      execFileSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', buildRoot, projectName], { stdio: 'inherit' });
    } else {
      execFileSync('zip', ['-qr', zipPath, projectName], { cwd: buildRoot, stdio: 'inherit' });
    }
    log(`导入包：${zipPath}`);
  }
  writeUpdatePackage();
  log(`项目目录：${projectDir}`);
}

main();
