# 插件 Python 运行时（sidecar）

宿主内置一份 **embeddable Python 3.12（win-x64）**，供声明了 `sidecar` 的插件启动自己的
Python 进程（T2 可信扩展，不是沙箱）。插件通过 stdin/stdout 的私有协议和宿主通信，
不占用端口、不经过 HTTP，也不需要 `cors` / `allowLocalNetwork`。

```
runtime/
├── sidecar_rt.py      # 插件侧 SDK（版本化，随仓库提交）
└── python/            # embeddable Python 本体（构建产物，不进 git）
    ├── python.exe
    ├── python312.zip
    ├── python312._pth
    └── sidecar_rt.py  # 由 scripts/fetch-python-runtime.ps1 复制进来
```

## 准备运行时

```powershell
# 从本机已有的 embeddable 副本复制（离线可用）
pwsh scripts/fetch-python-runtime.ps1 -LocalSource C:\path\to\python312

# 或者联网下载官方包
pwsh scripts/fetch-python-runtime.ps1
```

`desktop/build.ps1` 在发布前会自动执行一次，缺失时补下载；`runtime/python` 已加入
`.gitignore`，避免仓库里塞 21 MB 二进制。

## 插件怎么写

见 `docs/PLUGIN-SPEC.md` 的「Python sidecar」一节，最小示例：

```python
from sidecar_rt import serve

def scan(ctx, params):
    return {"devices": [{"name": "鼠标", "percent": 62}]}

serve({"battery.scan": scan})
```

`ctx` 提供 `plugin_id` / `data_dir` / `tmp_dir` / `trust`；`data_dir` 是
`%LOCALAPPDATA%\OhmydeskDesktop\plugin-data\<pluginId>`，可持久化插件自己的数据。

## 依赖

embeddable 发行版没有 pip。插件把纯 Python 依赖放进自己的 `sidecar/vendor/`，
在 `main.py` 开头把该目录插进 `sys.path` 即可（示例插件就是这么做的）。
需要编译扩展的包请改用宿主 API，或自行在插件目录内附带已编译的 `.pyd`。