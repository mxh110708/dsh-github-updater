# GitHub 插件更新器（GitHub Plugin Updater）

零第三方依赖的 DeepSeek Harness (DSH) 插件，专门为通过 GitHub 仓库安装的第三方插件提供**启动时自动检查更新**、**面板一键更新**、**可选静默自动更新**以及 `/plugin-update` 命令。

## 核心特性

- **启动时自动检查**：默认在 DSH 启动 8 秒后检查一次所有已安装的 GitHub 插件（同时比对 `package.json` 版本号与 `pnpm-lock.yaml` 中的真实提交 SHA，不消耗 GitHub API 配额）。
- **内置三种网络模式**：独立内置 **默认系统代理 (`system`)**、**指定代理地址 (`manual`)**、**直连 (`direct`)** 三个选项，不依赖其他代理插件；即使正在更新 `@mxh110708/dsh-system-proxy` 自身也能在卸载重装期间自动保活代理并安全交还控制权。
- **保留插件配置**：更新过程仅替换包版本并重新启用，你在 `cordis.patch.yml` 中的插件配置项会自动保留；若新版安装失败会自动尝试回滚到旧版本。
- **原生界面集成**：除本插件详情页的集中更新面板外，还会在有更新的 GitHub 插件详情页直接显示「有更新」徽章和「更新」按钮。
- **自身防误操作保护**：更新器自身发现新版本时仅提示并提供一键复制仓库地址，避免在线自卸载中断。

## 配置项

- `checkOnStartup`：启动时自动检查更新（默认 `true`）
- `startupDelaySec`：启动检查延迟秒数（默认 `8`，范围 `0 ~ 120`）
- `autoUpdate`：启动检查发现新版本时自动静默更新（默认 `false`）
- `proxyMode`：`system`（默认系统代理）/ `manual`（指定代理地址）/ `direct`（直连）
- `proxyUrl`：`manual` 模式下使用的代理地址（例如 `http://127.0.0.1:2080`）
- `windowsGitSchannel`：Windows 下走代理时启用 `GIT_SSL_BACKEND=schannel`（默认 `true`）
- `excludePackages`：忽略检查和更新的插件包名列表

## 对话命令

- `/plugin-update`：查看所有 GitHub 插件更新状态与更新器网络配置
- `/plugin-update check`：立即检查更新
- `/plugin-update update all`：一键更新所有有新版本的 GitHub 插件
- `/plugin-update update <包名>`：更新指定 GitHub 插件
- `/plugin-update proxy system | manual <url> | direct`：切换更新器内置代理模式
- `/plugin-update startup on | off`：开关启动检查
- `/plugin-update auto on | off`：开关自动静默更新
