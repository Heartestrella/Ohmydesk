#!/usr/bin/env node
/**
 * Wallpaper 工程静态检查。
 * 用法：
 *   node scripts/check-wallpaper.mjs           # 检查源码
 *   node scripts/check-wallpaper.mjs --built   # 再检查 build/ 产物
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
function ok(msg) { console.log(`  ✓ ${msg}`); }
function bad(msg) { console.error(`  ✗ ${msg}`); failed += 1; }
function must(cond, msg) { cond ? ok(msg) : bad(msg); }

console.log('检查 wallpaper 源文件');
const projectPath = path.join(root, 'wallpaper_mypage/project.json');
const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
must(project.type === 'web', 'project.json type=web');
must(project.file === 'index.html', 'project.json file=index.html');
must(project.visibility === 'private', 'project.json visibility=private（不发布 Workshop）');
must(!project.workshopid, 'project.json 不包含 workshopid');
must(project.supportsaudioprocessing === true, 'project.json 开启 supportsaudioprocessing');
must(Array.isArray(project.tags) && project.tags.length > 0, 'project.json 至少有 1 个 tag');
must(project.preview === 'preview.png', 'project.json preview=preview.png');
const props = project.general?.properties || {};
must(props.backgroundtype?.type === 'combo', 'project.json 有背景类型属性');
must(props.backgroundfile?.type === 'file', 'project.json 有背景文件属性');
must(props.backgroundopacity?.type === 'slider', 'project.json 有背景不透明度属性');
must(props.backgroundblur?.type === 'slider', 'project.json 有背景模糊属性');
must(props.backgrounddim?.type === 'slider', 'project.json 有背景暗色遮罩属性');
must(props.cardopacity?.type === 'slider' && String(props.cardopacity?.text || '').includes('全局组件'), 'project.json 有全局组件不透明度属性');
must(String(project.title || '').includes('Mypage（UI）'), 'project.json 标题使用 Mypage（UI）');

for (const rel of [
  'wallpaper_mypage/wallpaper-bridge.js',
  'wallpaper_mypage/wallpaper.css',
  'wallpaper_mypage/preview.png',
  'wallpaper_mypage/companion/main.go',
  'wallpaper_mypage/companion/library.go',
  'wallpaper_mypage/companion/webm.go',
  'wallpaper_mypage/companion/ffmpeg_fetch.go',
  'wallpaper_mypage/companion/ffmpeg_path_windows.go',
  'wallpaper_mypage/companion/ffmpeg_path_other.go',
  'wallpaper_mypage/companion/convert.go',
  'wallpaper_mypage/companion/convert_test.go',
  'wallpaper_mypage/companion/gui_windows.go',
  'wallpaper_mypage/companion/we_debug.go',
  'wallpaper_mypage/companion/we_debug_windows.go',
  'wallpaper_mypage/companion/we_debug_other.go',
  'wallpaper_mypage/companion/gui_other.go',
  'wallpaper_mypage/companion/list-shortcuts.ps1',
  'wallpaper_mypage/install/install.ps1',
  'wallpaper_mypage/install/start-companion.bat',
]) {
  must(fs.existsSync(path.join(root, rel)), `存在 ${rel}`);
}

try {
  execFileSync('node', ['--check', path.join(root, 'wallpaper_mypage/wallpaper-bridge.js')], { stdio: 'pipe' });
  ok('wallpaper-bridge.js 语法通过');
} catch (err) {
  bad(`wallpaper-bridge.js 语法失败：${err.stderr?.toString() || err.message}`);
}

try {
  execFileSync('go', ['test', './...'], {
    cwd: path.join(root, 'wallpaper_mypage/companion'),
    stdio: 'pipe',
    env: { ...process.env, CGO_ENABLED: process.env.CGO_ENABLED || '0' },
  });
  ok('companion go test 通过');
} catch (err) {
  bad(`companion go test 失败：${err.stderr?.toString() || err.message}`);
}

if (process.argv.includes('--built')) {
  console.log('检查 build 产物');
  const dir = path.join(root, 'build/wallpaper_mypage/wallpaper_mypage');
  must(fs.existsSync(path.join(dir, 'index.html')), '产物存在 index.html');
  must(fs.existsSync(path.join(dir, 'project.json')), '产物存在 project.json');
  must(fs.existsSync(path.join(dir, 'wallpaper-bridge.js')), '产物存在 wallpaper-bridge.js');
  must(fs.existsSync(path.join(dir, 'wallpaper.css')), '产物存在 wallpaper.css');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  must(html.includes('wallpaper.css'), 'index.html 注入 wallpaper.css');
  must(html.includes('wallpaper-bridge.js'), 'index.html 注入 wallpaper-bridge.js');
  must(html.includes('settings-window'), 'index.html 使用右上角设置浮窗');
  must(html.includes('pageBg'), 'index.html 包含背景层');
  must(html.includes('cfgUiOpacity'), 'index.html 包含全局组件不透明度');
  must(html.includes('cfgIdleFade') && html.includes('cfgIdleSeconds'), 'index.html 包含待机隐藏设置');
  must(html.includes('companionFirstRun'), 'index.html 包含 companion 首次安装提示');
  must(html.includes('cfgTaskbarInset') && html.includes('任务栏安全区'), 'index.html 包含任务栏安全区设置');
  must(html.includes('MP4') && html.includes('WebM'), 'index.html 包含视频格式说明');
  must(html.includes('bgLibraryBtn'), 'index.html 包含壁纸库选择入口');
  must((project.description || '').includes('歌词'), 'project.json 描述包含媒体歌词');
  const bridgeSource = fs.readFileSync(path.join(root, 'wallpaper_mypage/wallpaper-bridge.js'), 'utf8');
  must(bridgeSource.includes('we-np-current') && bridgeSource.includes('we-np-next'), 'bridge 包含双行歌词 DOM');
  const lyricSource = fs.readFileSync(path.join(root, 'static/plugins/lyrics.js'), 'utf8');
  must(lyricSource.includes('lrclib.net') && lyricSource.includes('findLRCLIB'), '歌词插件包含 LRCLIB 同步歌词解析');
  const builtApp = fs.readFileSync(path.join(dir, 'js/app.js'), 'utf8');
  must(builtApp.includes('libraryGrid') && builtApp.includes('/wallpapers'), 'app.js 包含壁纸库网格与接口');
  must(builtApp.includes('idle-hidden') && builtApp.includes('idleSeconds'), 'app.js 包含待机隐藏逻辑');
  must(builtApp.includes('applyTaskbarInset') && builtApp.includes('--we-safe-bottom'), 'app.js 包含任务栏安全区逻辑');
  const bridge = fs.readFileSync(path.join(dir, 'wallpaper-bridge.js'), 'utf8');
  must(bridge.includes('gh-wallpaper-host'), 'bridge 向页面广播 Wallpaper API 数据');
  must(bridge.includes('backgroundtype'), 'bridge 读取背景类型属性');
  const builtLyrics = fs.readFileSync(path.join(dir, 'plugins/lyrics.js'), 'utf8');
  must(bridge.includes('we-np-current') && builtLyrics.includes('lrclib.net'), 'bridge 产物包含长条歌词，歌词插件保留 LRCLIB');
  const zips = fs.existsSync(path.join(root, 'dist'))
    ? fs.readdirSync(path.join(root, 'dist')).filter((f) => f.endsWith('.zip'))
    : [];
  must(zips.length > 0, 'dist 中存在 .zip 导入包');
  must(!zips.some((f) => f.endsWith('.pkg')), '没有伪造 .pkg（Web 壁纸不支持 .pkg）');
}

if (failed) {
  console.error(`\n${failed} 项检查失败`);
  process.exit(1);
}
console.log('\nwallpaper 检查通过');
