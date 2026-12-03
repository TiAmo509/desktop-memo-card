# 桌面备忘录 · Desktop Memo Card

一张常驻桌面的轻量备忘录卡片：贴边自动隐藏，记完就走，不占地方。

![界面预览](docs/preview.png)

## 为什么做这个

桌面便签这东西，要么太重 —— 为了记一句话装一个完整的笔记客户端；要么太糙 —— 一个 txt 丢在桌面上，越攒越乱，最后找不到。

所以做了这张卡片：380×560 的一小块，拖到屏幕边缘就自动吸附，鼠标移开它自己缩成一条 14px 的窄条，几乎看不见。要记东西时鼠标往那边一放，它滑出来。

## 功能

### 备忘录

- **按标题分组**：顶部 chip 切换，一个标题下可以放多条记录
- **逐条处理**：每条记录可勾选，卡片顶部显示 `2/5 已处理` 的进度
- **图片**：支持粘贴、拖入、选择文件；自动缩放压缩后落盘，点开可看大图
- **备份**：导出 / 导入 JSON，图片以 base64 内嵌，单个文件就能完整还原
- **删除有二次确认**，误触不会直接丢数据

### 每日任务

- **按天查看**：左右箭头翻日期，点日期回到今天
- **字段**：标题、内容、完成状态、所属日期
- **进度条**：每条任务一条进度；已完成显示 100%，未完成按实际进度显示（没有进度数据时显示 0%）
- **跨天自动切换**：到了新的一天自动跳回当天，历史日期保留当时的完成状态，可以翻回去看

### 贴边隐藏

- 拖到屏幕**左边缘或右边缘**自动吸附
- 鼠标移开 420ms 后自动收起；移回边缘悬停 220ms 滑出
- 收起后不占任务栏位置
- `Ctrl+Shift+H` 全局热键随时唤回

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl + N` | 新建标题 / 新建当天任务（取决于当前视图） |
| `Ctrl + S` | 立即保存 |
| `Ctrl + Shift + H` | 展开 / 收起贴边窗口（全局生效） |
| `Enter` | 提交当前输入（`Shift + Enter` 换行） |
| `Esc` | 取消编辑 / 关闭大图 / 取消删除确认 |

## 下载使用

到 [Releases](../../releases) 页面下载 `DesktopMemo-<版本>-portable.exe`，双击即用，**不需要安装 Node.js 或任何运行时**。

- 系统要求：Windows 10 1809+ / Windows 11，x64
- 首次运行如果弹出「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」即可 —— 安装包未做代码签名，这是正常提示
- 便携版启动时会解压到 `%TEMP%\DesktopMemo`，约需 400 MB 临时空间，退出后自动清理

## 从源码运行

```bash
git clone https://github.com/TiAmo509/desktop-memo-card.git
cd desktop-memo-card
npm install
npm start
```

打包便携版：

```bash
npm run dist
# 产物：dist/DesktopMemo-1.0.1-portable.exe
```

> 如果打包卡在下载依赖（国内网络常见），设置镜像后再跑：
> ```bash
> ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ npm run dist
> ```

## 数据存在哪

应用数据固定在用户目录，不跟着 exe 走，所以 exe 放哪都行：

```
%APPDATA%\desktop-memo-card\
├── Local Storage\leveldb\   备忘录与任务正文（localStorage）
├── images\                  粘贴的图片
└── window-state.json        窗口位置、大小、置顶、贴哪一侧
```

换电脑时用卡片上的「导出」生成一个 JSON，到新机器「导入」即可，图片会一起带过去。

## 技术栈

Electron 43 + 原生 HTML / CSS / JS，没有前端框架，`node_modules` 里只有 electron 和 electron-builder 两个依赖。

```
main.js              主进程：窗口、托盘行为、IPC、全局热键
edge-service.js      贴边服务：吸附、收起、展开、多显示器适配
image-service.js     图片：自定义协议、缩放压缩、落盘
preload.js           上下文隔离下的安全桥接（memoAPI）
src/index.html       两个视图的 DOM 结构
src/tokens.css       设计令牌：颜色、字号、间距、动效时长
src/base.css         基础重置与排版
src/components.css   组件：卡片、记录行、任务行、进度条、浮层
src/app.css          外壳：标题栏、视图切换、日期条、状态栏
src/renderer.js      渲染层全部逻辑与状态管理
src/design-system.html  样式与组件的可视化清单（开发时对照用）
```

设计上有两条硬规则：

1. **动画全在 CSS，窗口位移瞬时**。收起时先让内容滑出屏幕，动画结束再挪窗口；展开反之。否则 240ms 的窗口位移在桌面上看就是「窗口在跳」。
2. **收起状态不用 DOM 事件判断鼠标**。14px 宽的窗口上鼠标事件不可靠，改用主进程轮询光标位置。

## 已知限制

- 只提供 Windows x64 打包产物，macOS / Linux 需要自行改 `electron-builder.yml`
- 安装包未签名，首次运行会有 SmartScreen 提示
- 数据只存本地，没有云同步，多设备需要手动导出导入
- 全局热键被其他软件占用时注册会静默失败，此时用边缘悬停或点击窄条仍可唤出

## 反馈

- **Bug / 功能建议**：提 [Issue](../../issues)，尽量带上版本号、Windows 版本和复现步骤
- **代码问题**：欢迎直接开 Pull Request
- 提 Issue 前可以先搜一下，避免重复

## License

[MIT](LICENSE)
