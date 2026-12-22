# 狗蛋 · Codex Manager

在 Mac 上用一个本地页面查看 Codex 桌面工作区、管理多个 CLI 登录、对比 5 小时和每周剩余额度。接入 MCP 后，可以指定代理在 Git 项目里执行任务、查看进度和继续对话。

## 快速开始

准备好 macOS、Git、Node.js 24 和 Codex CLI。服务使用 `~/.local/bin/codex`。如果 CLI 装在其他位置，可先用 `command -v codex` 确认路径，再为它创建软链接。

```sh
git clone https://github.com/rkgkbk/goudan.git
cd goudan
sh install.sh
node ~/codex-manager/server.mjs
```

保持终端运行，打开 [本机管理页](http://127.0.0.1:49381)，点击「添加账号」并在浏览器完成登录。安装脚本把程序和本机数据放在源码目录外，已有安装不会被覆盖。

## 在 Codex 里派任务

在另一个终端注册 MCP，然后新开会话。

```sh
codex mcp add codex-manager -- "$(command -v node)" "$HOME/codex-manager/mcp.mjs"
```

可以试着说「用 codex-manager 查看可用代理，选一个只读审查当前 Git 仓库，列出最需要补的测试」。自动派工开关只保存偏好，需要主控在派工前读取 `~/codex-manager/auto-dispatch.json`。写任务会以当前用户权限运行，关闭沙箱和逐次审批，请只在可信项目中启用。

## 工作区与隐私

- 手动切换后，页面按本机选中的工作区显示。无法获取名称时显示短标识。登录信息尚未同步时，请先在桌面端核对身份。
- 桌面功能使用默认的 `~/.codex` 文件存储。账号存档和切换依赖 `/opt/homebrew/bin/codex-auth` 0.4.1。切换会退出并重开桌面应用，请先保存工作。
- 管理页无需密码，同机其他进程和用户也可能访问。仅在可信的个人电脑使用，不要转发端口。查询额度和工作区会访问 OpenAI 服务。
- 请勿分享安装目录，其中包含登录凭证、MCP 密钥、备份和任务记录。停止服务会中断运行中的任务。

在源码目录执行 `node desktop-test.mjs && node ui-test.mjs && node test.mjs` 可运行模拟测试。

本项目为非官方工具，采用 [MIT 许可](LICENSE)。图标许可见 [LICENSE-lucide](LICENSE-lucide)。
