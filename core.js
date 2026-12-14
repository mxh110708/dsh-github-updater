export const SELF_PACKAGE_NAME = '@mxh110708/dsh-github-updater';

export const DEFAULT_BYPASS_DOMAINS = [
  'deepseek.com',
  'deepseeksvc.com',
  'npmmirror.com',
];

const VALID_PROXY_MODES = new Set(['system', 'manual', 'direct']);
const FULL_COMMIT_RE = /^[0-9a-f]{40}$/i;

export function normalizeConfig(raw = {}) {
  const checkOnStartup = raw.checkOnStartup !== undefined ? Boolean(raw.checkOnStartup) : true;
  const rawDelay = Number(raw.startupDelaySec);
  const startupDelaySec =
    Number.isFinite(rawDelay) && rawDelay >= 0 ? Math.min(120, Math.floor(rawDelay)) : 8;
  const autoUpdate = raw.autoUpdate !== undefined ? Boolean(raw.autoUpdate) : false;
  const proxyMode = VALID_PROXY_MODES.has(raw.proxyMode) ? raw.proxyMode : 'system';
  const proxyUrl = typeof raw.proxyUrl === 'string' ? raw.proxyUrl.trim() : '';
  const windowsGitSchannel =
    raw.windowsGitSchannel !== undefined ? Boolean(raw.windowsGitSchannel) : true;
  const excludePackages = Array.isArray(raw.excludePackages)
    ? [...new Set(raw.excludePackages.map((item) => String(item).trim()).filter(Boolean))]
    : [];

  return {
    checkOnStartup,
    startupDelaySec,
    autoUpdate,
    proxyMode,
    proxyUrl,
    windowsGitSchannel,
    excludePackages,
  };
}

export function normalizeProxyUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: '代理地址不能为空' };
  }
  const candidate = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: `无效的代理地址: "${trimmed}"` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `仅支持 http:// 或 https:// 协议代理，不支持 ${parsed.protocol}//`,
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: `代理地址缺少主机名: "${trimmed}"` };
  }
  const normalized = parsed.href.replace(/\/$/, '');
  return { ok: true, url: normalized };
}

function parseProxyOverride(rawOverride) {
  if (!rawOverride) return [];
  const result = [];
  for (const rawItem of String(rawOverride).split(/[;,\s]+/)) {
    const item = rawItem.trim();
    if (!item) continue;
    if (item.toLowerCase() === '<local>') continue;
    if (/^\d+\./.test(item) && item.includes('*')) continue;
    if (item.startsWith('*.')) {
      result.push(item.slice(1));
    } else {
      result.push(item);
    }
  }
  return [...new Set(result)];
}

function parseWindowsProxyServer(rawServer) {
  const trimmed = String(rawServer ?? '').trim();
  if (!trimmed) return { httpProxy: undefined, httpsProxy: undefined };

  if (trimmed.includes('=')) {
    const map = {};
    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const scheme = part.slice(0, idx).trim().toLowerCase();
      const addr = part.slice(idx + 1).trim();
      if (addr) map[scheme] = addr;
    }
    const httpRes = map.http ? normalizeProxyUrl(map.http) : { ok: false };
    const httpsRes = map.https ? normalizeProxyUrl(map.https) : { ok: false };
    const httpProxy = httpRes.ok ? httpRes.url : undefined;
    const httpsProxy = httpsRes.ok ? httpsRes.url : httpProxy;
    return { httpProxy, httpsProxy };
  }

  const single = normalizeProxyUrl(trimmed);
  if (!single.ok) return { httpProxy: undefined, httpsProxy: undefined };
  return { httpProxy: single.url, httpsProxy: single.url };
}

export function parseWindowsRegOutput(stdout) {
  let enabled = false;
  let rawProxyServer = '';
  let rawProxyOverride = '';

  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+REG_\w+\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawVal] = match;
    const keyLower = key.toLowerCase();
    const val = rawVal.trim();
    if (keyLower === 'proxyenable') {
      enabled = /^0x0*1$/i.test(val) || val === '1';
    } else if (keyLower === 'proxyserver') {
      rawProxyServer = val;
    } else if (keyLower === 'proxyoverride') {
      rawProxyOverride = val;
    }
  }

  const { httpProxy, httpsProxy } = parseWindowsProxyServer(rawProxyServer);
  const noProxy = parseProxyOverride(rawProxyOverride);

  return {
    enabled,
    httpProxy,
    httpsProxy,
    noProxy,
    rawProxyServer,
  };
}

function mergeLists(lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const clean = String(item ?? '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function toLaunchEnvMap(envObj = {}) {
  const map = new Map();
  for (const [key, val] of Object.entries(envObj)) {
    if (typeof val === 'string' && val.trim() !== '') {
      map.set(key, { value: val });
    }
  }
  return map;
}

export function buildUpdaterProxyEnv(config, systemProxy) {
  if (config.proxyMode === 'direct') {
    return {
      active: false,
      mode: 'direct',
      source: 'direct',
      httpProxy: undefined,
      httpsProxy: undefined,
      noProxy: [],
      env: {},
      summary: '直连 (direct)',
    };
  }

  if (config.proxyMode === 'manual') {
    const checked = normalizeProxyUrl(config.proxyUrl);
    if (!checked.ok) {
      return {
        active: false,
        mode: 'manual',
        source: 'manual-invalid',
        httpProxy: undefined,
        httpsProxy: undefined,
        noProxy: [],
        env: {},
        error: checked.error,
        summary: `手动代理配置无效（${checked.error}）`,
      };
    }
    const noProxy = [...DEFAULT_BYPASS_DOMAINS];
    return {
      active: true,
      mode: 'manual',
      source: 'manual',
      httpProxy: checked.url,
      httpsProxy: checked.url,
      noProxy,
      env: {
        HTTP_PROXY: checked.url,
        HTTPS_PROXY: checked.url,
        NO_PROXY: noProxy.join(','),
      },
      summary: `指定代理 ${checked.url}`,
    };
  }

  // system mode (default)
  if (!systemProxy?.enabled || (!systemProxy.httpProxy && !systemProxy.httpsProxy)) {
    return {
      active: false,
      mode: 'system',
      source: 'system-direct',
      httpProxy: undefined,
      httpsProxy: undefined,
      noProxy: [],
      env: {},
      summary: '系统代理（当前未启用，按直连访问）',
    };
  }

  const httpProxy = systemProxy.httpProxy;
  const httpsProxy = systemProxy.httpsProxy ?? systemProxy.httpProxy;
  const noProxy = mergeLists([systemProxy.noProxy, DEFAULT_BYPASS_DOMAINS]);
  const env = {
    ...(httpProxy ? { HTTP_PROXY: httpProxy } : {}),
    ...(httpsProxy ? { HTTPS_PROXY: httpsProxy } : {}),
    ...(noProxy.length > 0 ? { NO_PROXY: noProxy.join(',') } : {}),
  };

  return {
    active: true,
    mode: 'system',
    source: 'system',
    httpProxy,
    httpsProxy,
    noProxy,
    env,
    summary: `系统代理 ${httpsProxy || httpProxy}`,
  };
}

export function parseGitHubSpec(spec) {
  const raw = String(spec ?? '').trim();
  if (!raw) return null;

  const hashIdx = raw.indexOf('#');
  const basePart = hashIdx === -1 ? raw : raw.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? '' : raw.slice(hashIdx + 1);

  let ref = null;
  let pinnedCommit = null;
  let subpath = '';

  if (fragment) {
    const parts = fragment.split('&').filter(Boolean);
    for (const part of parts) {
      if (part.startsWith('path:')) {
        subpath = part.slice(5).replace(/^\/+|\/+$/g, '');
      } else if (part.startsWith('semver:')) {
        ref = part.slice(7);
      } else if (FULL_COMMIT_RE.test(part)) {
        pinnedCommit = part.toLowerCase();
      } else if (ref === null) {
        ref = part;
      }
    }
  }

  let owner = null;
  let repo = null;

  const shorthandMatch = /^github:([^/\s]+)\/([^/\s#?]+)$/i.exec(basePart);
  if (shorthandMatch) {
    owner = shorthandMatch[1];
    repo = shorthandMatch[2];
  } else {
    const scpMatch = /^(?:git\+)?git@github\.com:([^/\s]+)\/([^/\s#?]+)$/i.exec(basePart);
    if (scpMatch) {
      owner = scpMatch[1];
      repo = scpMatch[2];
    } else {
      const cleanedUrl = basePart.replace(/^git\+/i, '');
      let parsedUrl = null;
      try {
        parsedUrl = new URL(cleanedUrl);
      } catch {
        parsedUrl = null;
      }
      if (
        parsedUrl &&
        parsedUrl.hostname.toLowerCase() === 'github.com' &&
        (parsedUrl.protocol === 'https:' ||
          parsedUrl.protocol === 'http:' ||
          parsedUrl.protocol === 'ssh:' ||
          parsedUrl.protocol === 'git:')
      ) {
        const segs = parsedUrl.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
        if (segs.length >= 2) {
          owner = segs[0];
          repo = segs[1];
        }
      }
    }
  }

  if (!owner || !repo) return null;
  repo = repo.replace(/\.git$/i, '');
  if (!owner || !repo) return null;

  return {
    owner,
    repo,
    ref,
    pinnedCommit,
    subpath,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    repoUrl: `https://github.com/${owner}/${repo}`,
    originalSpec: raw,
  };
}

export function buildPinnedGitHubSpec(parsed, commitSha) {
  const sha = String(commitSha ?? '').trim().toLowerCase();
  if (!parsed?.owner || !parsed?.repo || !FULL_COMMIT_RE.test(sha)) {
    throw new Error(`Invalid GitHub spec or commit SHA: ${sha}`);
  }
  const suffix = parsed.subpath ? `${sha}&path:${parsed.subpath}` : sha;
  return `github:${parsed.owner}/${parsed.repo}#${suffix}`;
}

export function parsePnpmLockCommits(lockText) {
  const commits = {};
  const lines = String(lockText ?? '').split(/\r?\n/);

  let section = '';
  let inDependencies = false;
  let currentPkg = null;

  const extractCommit = (text) => {
    const codeload = /codeload\.github\.com\/[^/\s]+\/[^/\s]+\/tar\.gz\/([0-9a-f]{40})\b/i.exec(text);
    if (codeload) return codeload[1].toLowerCase();
    const gitHash = /github\.com[/:][^/\s#]+\/[^/\s#]+(?:\.git)?#([0-9a-f]{40})\b/i.exec(text);
    if (gitHash) return gitHash[1].toLowerCase();
    return null;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;

    if (!line.startsWith(' ')) {
      section = line.trim().replace(/:$/, '');
      inDependencies = false;
      currentPkg = null;
      continue;
    }

    if (section === 'importers') {
      const depHeader = /^\s{4}(dependencies|optionalDependencies|devDependencies):\s*$/.exec(line);
      if (depHeader) {
        inDependencies = true;
        currentPkg = null;
        continue;
      }
      if (/^\s{2}[^ ]/.test(line)) {
        inDependencies = false;
        currentPkg = null;
        continue;
      }
      if (inDependencies) {
        const pkgMatch = /^\s{6}['"]?([^'":\s][^'":]*)['"]?:\s*$/.exec(line);
        if (pkgMatch) {
          currentPkg = pkgMatch[1];
          continue;
        }
        const verMatch = /^\s{8}version:\s*(.+?)\s*$/.exec(line);
        if (verMatch && currentPkg) {
          const sha = extractCommit(verMatch[1]);
          if (sha) commits[currentPkg] = sha;
        }
      }
    } else if (section === 'packages') {
      const pkgKeyMatch = /^\s{2}['"]?((?:@[^/\s]+\/)?[^@\s'"]+)@([^'":]+)['"]?:\s*$/.exec(line);
      if (pkgKeyMatch) {
        const pkgName = pkgKeyMatch[1];
        const sha = extractCommit(pkgKeyMatch[2]);
        if (sha && !commits[pkgName]) {
          commits[pkgName] = sha;
        }
      }
    }
  }

  return commits;
}

export function parseGitLsRemoteOutput(stdout, ref = null) {
  const entries = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^([0-9a-f]{40})\s+(\S+)$/i.exec(line.trim());
    if (!match) continue;
    entries.push({ sha: match[1].toLowerCase(), refName: match[2] });
  }
  if (entries.length === 0) return null;

  if (!ref || ref === 'HEAD') {
    const head = entries.find((e) => e.refName === 'HEAD');
    return head ? head.sha : entries[0].sha;
  }

  const peeledTag = entries.find((e) => e.refName === `refs/tags/${ref}^{}`);
  if (peeledTag) return peeledTag.sha;

  const exactBranch = entries.find((e) => e.refName === `refs/heads/${ref}`);
  if (exactBranch) return exactBranch.sha;

  const exactTag = entries.find((e) => e.refName === `refs/tags/${ref}`);
  if (exactTag) return exactTag.sha;

  const exactRef = entries.find((e) => e.refName === ref);
  if (exactRef) return exactRef.sha;

  return entries[0].sha;
}

function parseSemver(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(version ?? '').trim(),
  );
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

export function evaluateBundleUpdate({
  installedVersion,
  installedCommit,
  remoteVersion,
  remoteCommit,
  isSelf = false,
}) {
  const normInstalledCommit = installedCommit ? String(installedCommit).toLowerCase() : null;
  const normRemoteCommit = remoteCommit ? String(remoteCommit).toLowerCase() : null;

  if (!normRemoteCommit && !remoteVersion) {
    return {
      status: 'unknown',
      updateAvailable: false,
      reason: '无法获取远端版本信息',
      canAutoUpdate: false,
    };
  }

  const versionCmp =
    remoteVersion && installedVersion ? compareSemver(remoteVersion, installedVersion) : null;

  if (versionCmp !== null && versionCmp > 0) {
    return {
      status: 'update-available',
      updateAvailable: true,
      reason: `发现新版本 v${installedVersion} → v${remoteVersion}`,
      canAutoUpdate: !isSelf,
    };
  }

  if (normInstalledCommit && normRemoteCommit && normInstalledCommit !== normRemoteCommit) {
    if (versionCmp !== null && versionCmp < 0) {
      return {
        status: 'up-to-date',
        updateAvailable: false,
        reason: `本地版本 v${installedVersion} 高于远端 v${remoteVersion}`,
        canAutoUpdate: false,
      };
    }
    return {
      status: 'update-available',
      updateAvailable: true,
      reason: `发现新提交 ${normInstalledCommit.slice(0, 7)} → ${normRemoteCommit.slice(0, 7)}`,
      canAutoUpdate: !isSelf,
    };
  }

  return {
    status: 'up-to-date',
    updateAvailable: false,
    reason: '已是最新',
    canAutoUpdate: false,
  };
}

export function parseCommandArgs(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return { action: 'status' };

  const parts = trimmed.split(/\s+/);
  const head = parts[0].toLowerCase();

  if (head === 'status') return { action: 'status' };
  if (head === 'check' || head === 'refresh') return { action: 'check' };
  if (head === 'help' || head === '-h' || head === '--help') {
    return { action: 'help' };
  }

  if (head === 'update') {
    const target = parts.slice(1).join(' ').trim();
    if (!target) {
      return { action: 'help', error: '请指定要更新的插件名，或使用 /plugin-update update all' };
    }
    if (target.toLowerCase() === 'all') {
      return { action: 'update-all' };
    }
    return { action: 'update-one', target };
  }

  if (head === 'proxy') {
    const mode = (parts[1] ?? '').toLowerCase();
    if (mode === 'system' || mode === 'auto') {
      return { action: 'proxy-mode', proxyMode: 'system' };
    }
    if (mode === 'direct' || mode === 'off') {
      return { action: 'proxy-mode', proxyMode: 'direct' };
    }
    if (mode === 'manual') {
      const rawUrl = parts.slice(2).join(' ').trim();
      const checked = normalizeProxyUrl(rawUrl);
      if (!checked.ok) {
        return { action: 'help', error: checked.error };
      }
      return { action: 'proxy-manual', proxyUrl: checked.url };
    }
    return {
      action: 'help',
      error: '代理模式仅支持 system（默认系统代理）、manual <url>（指定代理）或 direct（直连）',
    };
  }

  if (head === 'auto') {
    const val = (parts[1] ?? '').toLowerCase();
    if (val === 'on' || val === 'true' || val === 'enable') {
      return { action: 'auto', autoUpdate: true };
    }
    if (val === 'off' || val === 'false' || val === 'disable') {
      return { action: 'auto', autoUpdate: false };
    }
    return { action: 'help', error: '请使用 /plugin-update auto on 或 /plugin-update auto off' };
  }

  if (head === 'startup') {
    const val = (parts[1] ?? '').toLowerCase();
    if (val === 'on' || val === 'true' || val === 'enable') {
      return { action: 'startup', checkOnStartup: true };
    }
    if (val === 'off' || val === 'false' || val === 'disable') {
      return { action: 'startup', checkOnStartup: false };
    }
    return {
      action: 'help',
      error: '请使用 /plugin-update startup on 或 /plugin-update startup off',
    };
  }

  return {
    action: 'help',
    error: `无法解析参数 "${trimmed}"`,
  };
}

export function formatHelp() {
  return [
    '用法 / Usage:',
    '  /plugin-update                          查看 GitHub 插件更新状态与代理配置',
    '  /plugin-update check                    立即检查所有 GitHub 插件更新',
    '  /plugin-update update all               更新全部有新版本的 GitHub 插件（不含更新器自身）',
    '  /plugin-update update <包名>            更新指定 GitHub 插件',
    '  /plugin-update proxy system             使用默认系统代理',
    '  /plugin-update proxy manual <代理地址>   使用指定 HTTP/HTTPS 代理地址',
    '  /plugin-update proxy direct             使用直连（绕过代理）',
    '  /plugin-update startup on | off         开启或关闭启动时自动检查更新',
    '  /plugin-update auto on | off            开启或关闭启动检查后自动静默更新',
  ].join('\n');
}

export function formatStatusReport(state) {
  const { config, proxySummary, lastCheckedAt, lastError, bundles = [] } = state;
  const lines = [
    `启动检查更新: ${config.checkOnStartup ? `已开启（启动 ${config.startupDelaySec}s 后）` : '已关闭'}`,
    `自动静默更新: ${config.autoUpdate ? '已开启' : '已关闭'}`,
    `更新器网络模式: ${proxySummary || config.proxyMode}`,
    `上次检查时间: ${lastCheckedAt || '尚未检查'}`,
  ];
  if (lastError) {
    lines.push(`最近错误: ${lastError}`);
  }
  lines.push('');
  if (bundles.length === 0) {
    lines.push('当前未检测到通过 GitHub 安装的第三方插件。');
    return lines.join('\n');
  }
  lines.push(`已检测 GitHub 插件 (${bundles.length}):`);
  for (const item of bundles) {
    const curVer = item.installedVersion ? `v${item.installedVersion}` : '未知版本';
    const curSha = item.installedCommit ? `@${item.installedCommit.slice(0, 7)}` : '';
    const remVer = item.remoteVersion ? `v${item.remoteVersion}` : '';
    const remSha = item.remoteCommit ? `@${item.remoteCommit.slice(0, 7)}` : '';
    const tag = item.error
      ? `检查失败 (${item.error})`
      : item.updateAvailable
        ? item.isSelf
          ? `有更新 → ${remVer}${remSha}（更新器自身请手动重装）`
          : `有更新 → ${remVer}${remSha}`
        : item.isSelf
          ? '已是最新（更新器自身）'
          : '已是最新';
    lines.push(`  - ${item.name}  [${curVer}${curSha}]  ${tag}`);
  }
  return lines.join('\n');
}
