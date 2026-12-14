import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import z from '@deepseek-ai/schemastery';
import { brandString } from '@deepseek-ai/dsh-brand';
import {
  createRouteDispatcher,
  installProxyFromEnvironment,
} from '@deepseek-ai/dsh-http-proxy';
import {
  SELF_PACKAGE_NAME,
  buildPinnedGitHubSpec,
  buildUpdaterProxyEnv,
  evaluateBundleUpdate,
  formatHelp,
  formatStatusReport,
  normalizeConfig,
  parseCommandArgs,
  parseGitHubSpec,
  parseGitLsRemoteOutput,
  parsePnpmLockCommits,
  parseWindowsRegOutput,
  toLaunchEnvMap,
} from './core.js';

const execFileAsync = promisify(execFile);
const WIN_INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const API_STATUS_PATH = '/api/github-updater/status';
const API_CHECK_PATH = '/api/github-updater/check';
const API_UPDATE_PATH = '/api/github-updater/update';
const PROXY_ENV_LOWER = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);

export const name = 'github-updater';

export const Config = z.object({
  checkOnStartup: z
    .boolean()
    .default(true)
    .volatile()
    .description('DSH 启动时自动检查所有 GitHub 插件更新'),
  startupDelaySec: z
    .natural()
    .min(0)
    .max(120)
    .default(8)
    .volatile()
    .description('启动后延迟多少秒执行首次更新检查（默认 8 秒，避免与启动网络初始化冲突）'),
  autoUpdate: z
    .boolean()
    .default(false)
    .volatile()
    .description('启动检查发现新版本时自动静默更新（默认关闭；更新器自身不会自动更新）'),
  proxyMode: z
    .union(['system', 'manual', 'direct'])
    .default('system')
    .volatile()
    .description('更新器网络模式: system=默认系统代理，manual=指定代理地址，direct=直连'),
  proxyUrl: z
    .string()
    .default('')
    .volatile()
    .description('指定代理地址（proxyMode 为 manual 时使用，例如 http://127.0.0.1:2080）'),
  windowsGitSchannel: z
    .boolean()
    .default(true)
    .volatile()
    .description('Windows 下通过代理访问 GitHub 时自动启用 GIT_SSL_BACKEND=schannel'),
  excludePackages: z
    .array(z.string())
    .default([])
    .volatile()
    .description('忽略检查和自动更新的插件包名列表'),
});

function unwrap(val) {
  return val && typeof val.get === 'function' ? val.get() : val;
}

function readLiveConfig(raw = {}) {
  return normalizeConfig({
    checkOnStartup: unwrap(raw.checkOnStartup),
    startupDelaySec: unwrap(raw.startupDelaySec),
    autoUpdate: unwrap(raw.autoUpdate),
    proxyMode: unwrap(raw.proxyMode),
    proxyUrl: unwrap(raw.proxyUrl),
    windowsGitSchannel: unwrap(raw.windowsGitSchannel),
    excludePackages: unwrap(raw.excludePackages),
  });
}

async function detectSystemProxy(logger) {
  if (process.platform !== 'win32') {
    return { enabled: false, noProxy: [], rawProxyServer: '' };
  }
  try {
    const { stdout } = await execFileAsync('reg', ['query', WIN_INET_KEY], {
      windowsHide: true,
      timeout: 3000,
      encoding: 'utf8',
    });
    return parseWindowsRegOutput(stdout);
  } catch (error) {
    logger?.warn?.(
      `github-updater: failed to read Windows system proxy (${error instanceof Error ? error.message : String(error)})`,
    );
    return { enabled: false, noProxy: [], rawProxyServer: '' };
  }
}

function buildChildEnvForProxy(proxyEnv, windowsGitSchannel) {
  const childEnv = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    if (PROXY_ENV_LOWER.has(key.toLowerCase())) continue;
    childEnv[key] = val;
  }
  if (proxyEnv.active) {
    Object.assign(childEnv, proxyEnv.env);
    if (process.platform === 'win32' && windowsGitSchannel && !childEnv.GIT_SSL_BACKEND) {
      childEnv.GIT_SSL_BACKEND = 'schannel';
    }
  }
  childEnv.GIT_TERMINAL_PROMPT = '0';
  return childEnv;
}

async function fetchJsonWithDispatcher(url, dispatcher, timeoutMs = 10000) {
  const res = await fetch(url, {
    dispatcher,
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      accept: 'application/json',
      'user-agent': 'dsh-github-updater/1.0.0',
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function queryRemoteCommitViaGit(parsed, childEnv, useSchannel) {
  const args = [];
  if (process.platform === 'win32' && useSchannel) {
    args.push('-c', 'http.sslBackend=schannel');
  }
  args.push('ls-remote', parsed.cloneUrl);
  if (parsed.ref) {
    args.push(`refs/heads/${parsed.ref}`, `refs/tags/${parsed.ref}`, `refs/tags/${parsed.ref}^{}`);
  } else {
    args.push('HEAD');
  }
  const { stdout } = await execFileAsync('git', args, {
    env: childEnv,
    windowsHide: true,
    timeout: 15000,
    encoding: 'utf8',
  });
  return parseGitLsRemoteOutput(stdout, parsed.ref);
}

async function queryRemoteCommitViaApi(parsed, dispatcher) {
  const targetRef = parsed.ref ? encodeURIComponent(parsed.ref) : 'HEAD';
  const url = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/commits/${targetRef}`;
  const data = await fetchJsonWithDispatcher(url, dispatcher, 12000);
  if (typeof data?.sha === 'string' && /^[0-9a-f]{40}$/i.test(data.sha)) {
    return data.sha.toLowerCase();
  }
  return null;
}

async function fetchRemotePackageVersion(parsed, commitSha, dispatcher) {
  const subPrefix = parsed.subpath ? `${parsed.subpath}/` : '';
  const url = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${commitSha}/${subPrefix}package.json`;
  const pkg = await fetchJsonWithDispatcher(url, dispatcher, 12000);
  return typeof pkg?.version === 'string' ? pkg.version.trim() : null;
}

async function readLockCommits(profileDir) {
  if (!profileDir) return {};
  try {
    const lockText = await readFile(join(profileDir, 'pnpm-lock.yaml'), 'utf8');
    return parsePnpmLockCommits(lockText);
  } catch {
    return {};
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function apply(ctx, rawConfig) {
  let config = readLiveConfig(rawConfig);
  let disposed = false;
  let startupTimer = null;
  let startupPending = Boolean(config.checkOnStartup);
  let checking = false;
  let updatingBundle = null;
  let lastCheckedAt = null;
  let lastError = null;
  let lastProxySummary = config.proxyMode;
  let cachedBundles = [];
  let pluginManagerRef = null;
  let opQueue = Promise.resolve();

  function getSnapshot() {
    return {
      config: { ...config },
      proxySummary: lastProxySummary,
      checking,
      updatingBundle,
      startupPending,
      lastCheckedAt,
      lastError,
      bundles: cachedBundles.map((b) => ({ ...b })),
    };
  }

  async function resolveCurrentProxy() {
    const sys = config.proxyMode === 'system' ? await detectSystemProxy(ctx.logger) : null;
    const effective = buildUpdaterProxyEnv(config, sys);
    lastProxySummary = effective.summary;
    return effective;
  }

  async function checkAllInternal() {
    const pm = pluginManagerRef ?? ctx.get('pluginManager');
    if (!pm) {
      lastError = 'pluginManager 服务尚未就绪';
      return getSnapshot();
    }

    checking = true;
    startupPending = false;
    lastError = null;

    let dispatcher = null;
    try {
      const proxyEnv = await resolveCurrentProxy();
      if (proxyEnv.error) {
        lastError = proxyEnv.error;
      }
      const childEnv = buildChildEnvForProxy(proxyEnv, config.windowsGitSchannel);
      dispatcher = await createRouteDispatcher(toLaunchEnvMap(proxyEnv.env));

      const allBundles = await pm.listBundles({});
      const profileDir = pm.profile?.dir ?? ctx.get('profileContext')?.dir;
      const lockCommits = await readLockCommits(profileDir);
      const excludeSet = new Set(config.excludePackages.map((s) => s.toLowerCase()));

      const githubBundles = [];
      for (const bundle of allBundles) {
        if (!bundle.installed || bundle.official || !bundle.source) continue;
        const parsed = parseGitHubSpec(bundle.source);
        if (!parsed) continue;
        if (excludeSet.has(bundle.name.toLowerCase())) continue;

        const isSelf = bundle.name === SELF_PACKAGE_NAME;
        const installedCommit = parsed.pinnedCommit ?? lockCommits[bundle.name] ?? null;
        githubBundles.push({ bundle, parsed, isSelf, installedCommit });
      }

      const results = [];
      for (const entry of githubBundles) {
        const { bundle, parsed, isSelf, installedCommit } = entry;
        let remoteCommit = null;
        let remoteVersion = null;
        let checkError = null;

        try {
          try {
            remoteCommit = await queryRemoteCommitViaGit(
              parsed,
              childEnv,
              proxyEnv.active && config.windowsGitSchannel,
            );
          } catch (gitErr) {
            ctx.logger?.debug?.(
              `github-updater: git ls-remote failed for ${bundle.name}, falling back to API (${errorMessage(gitErr)})`,
            );
            remoteCommit = await queryRemoteCommitViaApi(parsed, dispatcher);
          }

          if (remoteCommit) {
            if (!installedCommit || remoteCommit !== installedCommit) {
              try {
                remoteVersion = await fetchRemotePackageVersion(parsed, remoteCommit, dispatcher);
              } catch (pkgErr) {
                ctx.logger?.warn?.(
                  `github-updater: failed to fetch remote package.json for ${bundle.name} (${errorMessage(pkgErr)})`,
                );
              }
            } else {
              remoteVersion = bundle.version ?? null;
            }
          } else {
            checkError = '未找到远端提交记录';
          }
        } catch (err) {
          checkError = errorMessage(err);
        }

        const evalRes = checkError
          ? {
              status: 'error',
              updateAvailable: false,
              reason: checkError,
              canAutoUpdate: false,
            }
          : evaluateBundleUpdate({
              installedVersion: bundle.version ?? null,
              installedCommit,
              remoteVersion,
              remoteCommit,
              isSelf,
            });

        results.push({
          name: bundle.name,
          title: bundle.meta?.title || bundle.name,
          source: bundle.source,
          repoUrl: parsed.repoUrl,
          enabled: Boolean(bundle.enabled),
          isSelf,
          isPinned: Boolean(parsed.pinnedCommit),
          installedVersion: bundle.version ?? null,
          installedCommit,
          remoteVersion,
          remoteCommit,
          status: evalRes.status,
          updateAvailable: evalRes.updateAvailable,
          canAutoUpdate: evalRes.canAutoUpdate,
          reason: evalRes.reason,
          error: checkError,
        });
      }

      cachedBundles = results;
      lastCheckedAt = new Date().toISOString();
    } catch (err) {
      lastError = errorMessage(err);
      ctx.logger?.warn?.(`github-updater: check failed (${lastError})`);
    } finally {
      checking = false;
      if (dispatcher) {
        try {
          await dispatcher.close();
        } catch {
          // Ignore dispatcher close errors
        }
      }
    }
    return getSnapshot();
  }

  async function updateSingleInternal(targetName) {
    const pm = pluginManagerRef ?? ctx.get('pluginManager');
    if (!pm) {
      return { name: targetName, ok: false, error: 'pluginManager 服务尚未就绪' };
    }
    if (targetName === SELF_PACKAGE_NAME) {
      return {
        name: targetName,
        ok: false,
        skipped: true,
        error: '更新器自身不支持在线自更新，请在插件页手动卸载后重新安装最新版。',
      };
    }

    const [bundle] = await pm.listBundles({ names: [targetName] });
    if (!bundle || !bundle.installed || !bundle.source) {
      return { name: targetName, ok: false, error: `未找到已安装的插件: ${targetName}` };
    }
    const parsed = parseGitHubSpec(bundle.source);
    if (!parsed) {
      return { name: targetName, ok: false, error: `${targetName} 不是通过 GitHub 安装的插件` };
    }

    const cached = cachedBundles.find((item) => item.name === targetName);
    const profileDir = pm.profile?.dir ?? ctx.get('profileContext')?.dir;
    const lockCommits = await readLockCommits(profileDir);
    const installedCommit = parsed.pinnedCommit ?? cached?.installedCommit ?? lockCommits[targetName] ?? null;

    let targetSpec = bundle.source;
    if (parsed.pinnedCommit) {
      if (!cached?.remoteCommit) {
        return { name: targetName, ok: false, error: '固定提交插件需要先执行检查更新以获取新提交哈希' };
      }
      targetSpec = buildPinnedGitHubSpec(parsed, cached.remoteCommit);
    }

    const rollbackSpec = parsed.pinnedCommit
      ? bundle.source
      : installedCommit
        ? buildPinnedGitHubSpec(parsed, installedCommit)
        : bundle.source;

    const wasEnabled = Boolean(bundle.enabled);
    const fromVersion = bundle.version ?? null;
    updatingBundle = targetName;

    try {
      const proxyEnv = await resolveCurrentProxy();
      if (proxyEnv.error) {
        return { name: targetName, ok: false, error: proxyEnv.error };
      }

      // Step 1: remove old bundle (preserves cordis.patch.yml config; cleanly disposes dsh-system-proxy if target is it)
      const removal = await pm.removeBundle(targetName);
      if (removal?.application === 'failed' || removal?.application === 'cancelled') {
        return {
          name: targetName,
          ok: false,
          error: `卸载旧版本失败: ${removal?.error?.diagnostic || removal?.error?.code || 'unknown'}`,
        };
      }

      // Step 2: install new bundle with enabled: false under temporary updater proxy
      let disposeTempProxy = null;
      let savedGitSslBackend;
      let savedGitConfigParams;
      let gitSslTouched = false;
      let installOk = false;
      let installErrText = null;
      let rolledBack = false;
      let newVersion = null;

      try {
        disposeTempProxy = await installProxyFromEnvironment(toLaunchEnvMap(proxyEnv.env), (msg) => {
          ctx.logger?.warn?.(`github-updater: proxy warning (${msg})`);
        });
        if (process.platform === 'win32' && proxyEnv.active && config.windowsGitSchannel) {
          savedGitSslBackend = process.env.GIT_SSL_BACKEND;
          savedGitConfigParams = process.env.GIT_CONFIG_PARAMETERS;
          if (!process.env.GIT_SSL_BACKEND) {
            process.env.GIT_SSL_BACKEND = 'schannel';
          }
          if (!String(process.env.GIT_CONFIG_PARAMETERS || '').includes('http.sslBackend')) {
            process.env.GIT_CONFIG_PARAMETERS = savedGitConfigParams
              ? `${savedGitConfigParams} 'http.sslBackend=schannel'`
              : "'http.sslBackend=schannel'";
          }
          gitSslTouched = true;
        }

        const installResult = await pm.installBundle(targetSpec, { enabled: false });
        if (installResult?.application !== 'failed' && installResult?.application !== 'cancelled') {
          installOk = true;
          newVersion = installResult?.version ?? null;
        } else {
          installErrText =
            installResult?.error?.diagnostic ||
            installResult?.packageResult?.output ||
            installResult?.error?.code ||
            '安装新版失败';
          // Attempt rollback while temp proxy is still active
          try {
            const rb = await pm.installBundle(rollbackSpec, { enabled: false });
            rolledBack = rb?.application !== 'failed' && rb?.application !== 'cancelled';
          } catch {
            rolledBack = false;
          }
        }
      } finally {
        // CRITICAL: unwind temporary proxy BEFORE enabling the updated bundle
        if (gitSslTouched) {
          if (savedGitSslBackend === undefined) {
            delete process.env.GIT_SSL_BACKEND;
          } else {
            process.env.GIT_SSL_BACKEND = savedGitSslBackend;
          }
          if (savedGitConfigParams === undefined) {
            delete process.env.GIT_CONFIG_PARAMETERS;
          } else {
            process.env.GIT_CONFIG_PARAMETERS = savedGitConfigParams;
          }
        }
        if (disposeTempProxy) {
          try {
            await disposeTempProxy();
          } catch {
            // Ignore proxy restore errors
          }
        }
      }

      // Step 3: re-enable bundle after temporary proxy has been unwound
      if ((installOk || rolledBack) && wasEnabled) {
        try {
          await pm.setBundleEnabled(targetName, true);
        } catch (enableErr) {
          if (installOk) {
            return {
              name: targetName,
              ok: false,
              error: `已安装新版但重新启用失败: ${errorMessage(enableErr)}`,
            };
          }
        }
      }

      if (!installOk) {
        return {
          name: targetName,
          ok: false,
          rolledBack,
          error: `${installErrText}${rolledBack ? '（已自动回滚到旧版本）' : '（回滚未成功，请手动重新安装）'}`,
        };
      }

      ctx.logger?.info?.(
        `github-updater: updated ${targetName} (${fromVersion ?? '?'} -> ${newVersion ?? 'latest'})`,
      );
      return {
        name: targetName,
        ok: true,
        fromVersion,
        toVersion: newVersion,
      };
    } catch (err) {
      return { name: targetName, ok: false, error: errorMessage(err) };
    } finally {
      updatingBundle = null;
    }
  }

  function enqueue(fn) {
    const next = opQueue.then(fn, fn);
    opQueue = next.catch(() => {});
    return next;
  }

  function checkAll() {
    return enqueue(() => checkAllInternal());
  }

  function updateOne(targetName) {
    return enqueue(async () => {
      const result = await updateSingleInternal(targetName);
      await checkAllInternal();
      return { ok: result.ok, results: [result], status: getSnapshot() };
    });
  }

  function updateAll() {
    return enqueue(async () => {
      if (lastCheckedAt === null) {
        await checkAllInternal();
      }
      const targets = cachedBundles.filter((b) => b.updateAvailable && !b.isSelf);
      if (targets.length === 0) {
        return { ok: true, results: [], status: getSnapshot() };
      }
      const results = [];
      for (const item of targets) {
        results.push(await updateSingleInternal(item.name));
      }
      await checkAllInternal();
      return {
        ok: results.every((r) => r.ok),
        results,
        status: getSnapshot(),
      };
    });
  }

  async function persistPatch(patch) {
    config = normalizeConfig({ ...config, ...patch });
    await resolveCurrentProxy();
    const entry = ctx.fiber?.entry;
    const editor = ctx.get('configEditor');
    if (!entry || !editor?.edit) {
      return { persisted: false };
    }
    await editor.edit(entry, (current) => ({
      ...(current && typeof current === 'object' ? current : {}),
      ...config,
    }));
    return { persisted: true };
  }

  ctx.on('loader/volatile-update', () => {
    config = readLiveConfig(rawConfig);
    void resolveCurrentProxy();
  });

  ctx.inject(['pluginManager'], (pmCtx) => {
    pluginManagerRef = pmCtx.pluginManager;

    pmCtx.effect(() => {
      disposed = false;
      void resolveCurrentProxy();

      if (config.checkOnStartup) {
        startupPending = true;
        const delayMs = config.startupDelaySec * 1000;
        startupTimer = setTimeout(() => {
          startupTimer = null;
          if (disposed) return;
          void enqueue(async () => {
            const snap = await checkAllInternal();
            if (disposed || !config.autoUpdate) return;
            const outdated = snap.bundles.filter((b) => b.updateAvailable && !b.isSelf);
            if (outdated.length === 0) return;
            ctx.logger?.info?.(
              `github-updater: startup auto-update starting for ${outdated.map((b) => b.name).join(', ')}`,
            );
            for (const item of outdated) {
              if (disposed) break;
              await updateSingleInternal(item.name);
            }
            if (!disposed) {
              await checkAllInternal();
            }
          });
        }, delayMs);
        startupTimer.unref?.();
      } else {
        startupPending = false;
      }

      return () => {
        disposed = true;
        pluginManagerRef = null;
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      };
    }, 'github-updater startup lifecycle');
  });

  ctx.inject(['connection'], (connCtx) => {
    connCtx.effect(
      () =>
        connCtx.connection.fetch.register({
          path: API_STATUS_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async () => {
            await resolveCurrentProxy();
            return jsonResponse(getSnapshot());
          },
        }),
      `github-updater: ${API_STATUS_PATH}`,
    );

    connCtx.effect(
      () =>
        connCtx.connection.fetch.register({
          path: API_CHECK_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async () => {
            const snapshot = await checkAll();
            return jsonResponse(snapshot);
          },
        }),
      `github-updater: ${API_CHECK_PATH}`,
    );

    connCtx.effect(
      () =>
        connCtx.connection.fetch.register({
          path: API_UPDATE_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let body = {};
            try {
              const text = await request.text();
              if (text.trim()) body = JSON.parse(text);
            } catch {
              return jsonResponse({ ok: false, error: '请求体 JSON 格式无效' }, 400);
            }
            if (body?.all === true) {
              const res = await updateAll();
              return jsonResponse(res, res.ok ? 200 : 207);
            }
            if (typeof body?.name === 'string' && body.name.trim()) {
              const res = await updateOne(body.name.trim());
              return jsonResponse(res, res.ok ? 200 : 400);
            }
            return jsonResponse({ ok: false, error: '请提供 name 或 all: true' }, 400);
          },
        }),
      `github-updater: ${API_UPDATE_PATH}`,
    );
  });

  ctx.inject(['commands'], (cmdCtx) => {
    cmdCtx.effect(() => {
      return cmdCtx.commands.register({
        definitionId: brandString(SELF_PACKAGE_NAME),
        name: 'plugin-update',
        description: 'Check or update GitHub-installed DSH plugins (check | update <name|all> | proxy ...)',
        handler: async (invocation) => {
          const parsed = parseCommandArgs(invocation.rawInput);
          if (parsed.action === 'help') {
            return {
              kind: parsed.error ? 'error' : 'success',
              text: parsed.error ? `${parsed.error}\n\n${formatHelp()}` : formatHelp(),
            };
          }

          if (parsed.action === 'status') {
            await resolveCurrentProxy();
            return {
              kind: 'success',
              text: formatStatusReport(getSnapshot()),
            };
          }

          if (parsed.action === 'check') {
            const snap = await checkAll();
            return {
              kind: 'success',
              text: `已完成 GitHub 插件更新检查。\n\n${formatStatusReport(snap)}`,
            };
          }

          if (parsed.action === 'update-all') {
            const res = await updateAll();
            if (res.results.length === 0) {
              return {
                kind: 'success',
                text: `所有可自动更新的 GitHub 插件均已是最新。\n\n${formatStatusReport(res.status)}`,
              };
            }
            const summaryLines = res.results.map((r) =>
              r.ok
                ? `  ✓ ${r.name}: ${r.fromVersion ?? '?'} → ${r.toVersion ?? '最新'}`
                : `  ✗ ${r.name}: ${r.error}`,
            );
            return {
              kind: res.ok ? 'success' : 'error',
              text: `批量更新完成:\n${summaryLines.join('\n')}\n\n${formatStatusReport(res.status)}`,
            };
          }

          if (parsed.action === 'update-one') {
            const res = await updateOne(parsed.target);
            const first = res.results[0];
            if (first?.ok) {
              return {
                kind: 'success',
                text: `已更新 ${first.name}（${first.fromVersion ?? '?'} → ${first.toVersion ?? '最新'}）。\n\n${formatStatusReport(res.status)}`,
              };
            }
            return {
              kind: 'error',
              text: `更新 ${parsed.target} 未成功: ${first?.error || '未知错误'}`,
            };
          }

          let patch = {};
          if (parsed.action === 'proxy-mode') {
            patch = { proxyMode: parsed.proxyMode };
          } else if (parsed.action === 'proxy-manual') {
            patch = { proxyMode: 'manual', proxyUrl: parsed.proxyUrl };
          } else if (parsed.action === 'auto') {
            patch = { autoUpdate: parsed.autoUpdate };
          } else if (parsed.action === 'startup') {
            patch = { checkOnStartup: parsed.checkOnStartup };
          }

          const { persisted } = await persistPatch(patch);
          const note = persisted
            ? '已保存配置并立即生效。'
            : '已在当前运行进程生效（请在插件配置面板中保存以持久化）。';
          return {
            kind: 'success',
            text: `${note}\n\n${formatStatusReport(getSnapshot())}`,
          };
        },
      });
    }, 'github-updater command');
  });
}
