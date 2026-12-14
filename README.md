# @mxh110708/dsh-github-updater

Zero-dependency DeepSeek Harness (DSH) plugin that checks GitHub-installed plugins on startup and provides safe one-click / optional auto-updates with built-in **System Proxy / Manual Proxy / Direct** network options.

## Features

- **Startup Update Check**: Runs once after DSH boots (`checkOnStartup: true`, `startupDelaySec: 8`), plus manual checks from the plugin panel or `/plugin-update check`.
- **Rate-Limit Free Detection**: Uses `git ls-remote` (with GitHub API fallback) and compares both `pnpm-lock.yaml` commit SHAs and `package.json` semver versions.
- **Built-in 3-Mode Proxy**: Self-contained `system` (Windows Registry), `manual` (`http://127.0.0.1:2080`), and `direct` modes — works even without a proxy plugin or while updating `@mxh110708/dsh-system-proxy` itself.
- **Safe Atomic Updates**: Removes old bundle, installs new version with `enabled: false` under temporary updater proxy, unwinds the temporary proxy cleanly, then re-enables the bundle (preserving `cordis.patch.yml` settings and rolling back on failure).
- **Visual UI + Per-Plugin Badges**: Dedicated status & config panel in plugin details, plus native update badges/buttons on outdated GitHub plugin detail pages.

## Install in DSH

Open **Plugins → Add Plugin** in DeepSeek Harness and enter:

```
https://github.com/mxh110708/dsh-github-updater
```

## License

MIT
