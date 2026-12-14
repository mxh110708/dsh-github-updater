import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BYPASS_DOMAINS,
  SELF_PACKAGE_NAME,
  buildPinnedGitHubSpec,
  buildUpdaterProxyEnv,
  compareSemver,
  evaluateBundleUpdate,
  formatStatusReport,
  normalizeConfig,
  parseCommandArgs,
  parseGitHubSpec,
  parseGitLsRemoteOutput,
  parsePnpmLockCommits,
  parseWindowsRegOutput,
  toLaunchEnvMap,
} from '../core.js';

test('normalizeConfig applies defaults and bounds', () => {
  const cfg = normalizeConfig({});
  assert.equal(cfg.checkOnStartup, true);
  assert.equal(cfg.startupDelaySec, 8);
  assert.equal(cfg.autoUpdate, false);
  assert.equal(cfg.proxyMode, 'system');
  assert.equal(cfg.proxyUrl, '');
  assert.equal(cfg.windowsGitSchannel, true);
  assert.deepEqual(cfg.excludePackages, []);

  const bounded = normalizeConfig({
    checkOnStartup: false,
    startupDelaySec: 999,
    autoUpdate: true,
    proxyMode: 'direct',
    excludePackages: [' @a/b ', '', '@a/b'],
  });
  assert.equal(bounded.checkOnStartup, false);
  assert.equal(bounded.startupDelaySec, 120);
  assert.equal(bounded.autoUpdate, true);
  assert.equal(bounded.proxyMode, 'direct');
  assert.deepEqual(bounded.excludePackages, ['@a/b']);
});

test('parseGitHubSpec handles shorthand, https, git+https, ssh, refs, commits, and subpaths', () => {
  const s1 = parseGitHubSpec('github:mxh110708/dsh-system-proxy');
  assert.equal(s1.owner, 'mxh110708');
  assert.equal(s1.repo, 'dsh-system-proxy');
  assert.equal(s1.ref, null);
  assert.equal(s1.pinnedCommit, null);
  assert.equal(s1.cloneUrl, 'https://github.com/mxh110708/dsh-system-proxy.git');

  const sha = 'e941fbfa6d08bc71505c820ba7610044387595f0';
  const s2 = parseGitHubSpec(`github:mxh110708/repo#${sha}&path:packages/plugin`);
  assert.equal(s2.pinnedCommit, sha);
  assert.equal(s2.subpath, 'packages/plugin');
  assert.equal(buildPinnedGitHubSpec(s2, sha), `github:mxh110708/repo#${sha}&path:packages/plugin`);

  const s3 = parseGitHubSpec('https://github.com/mxh110708/dsh-compaction-threshold.git#main');
  assert.equal(s3.owner, 'mxh110708');
  assert.equal(s3.repo, 'dsh-compaction-threshold');
  assert.equal(s3.ref, 'main');

  const s4 = parseGitHubSpec('git+ssh://git@github.com/mxh110708/foo.git#v1.2.0');
  assert.equal(s4.owner, 'mxh110708');
  assert.equal(s4.repo, 'foo');
  assert.equal(s4.ref, 'v1.2.0');

  assert.equal(parseGitHubSpec('^1.0.0'), null);
  assert.equal(parseGitHubSpec('file:../local-plugin'), null);
  assert.equal(parseGitHubSpec('gitlab:owner/repo'), null);
});

test('parsePnpmLockCommits extracts 40-char SHAs from pnpm-lock.yaml', () => {
  const sample = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@mxh110708/dsh-compaction-threshold':
        specifier: github:mxh110708/dsh-compaction-threshold
        version: https://codeload.github.com/mxh110708/dsh-compaction-threshold/tar.gz/ba9453a2a6a90cd625261a56f5b2acd12528752b
      '@mxh110708/dsh-system-proxy':
        specifier: github:mxh110708/dsh-system-proxy
        version: https://codeload.github.com/mxh110708/dsh-system-proxy/tar.gz/e941fbfa6d08bc71505c820ba7610044387595f0
`;
  const commits = parsePnpmLockCommits(sample);
  assert.equal(
    commits['@mxh110708/dsh-compaction-threshold'],
    'ba9453a2a6a90cd625261a56f5b2acd12528752b',
  );
  assert.equal(
    commits['@mxh110708/dsh-system-proxy'],
    'e941fbfa6d08bc71505c820ba7610044387595f0',
  );
});

test('parseGitLsRemoteOutput resolves HEAD, branch, and peeled annotated tags', () => {
  const headOut = 'e941fbfa6d08bc71505c820ba7610044387595f0\tHEAD\n';
  assert.equal(parseGitLsRemoteOutput(headOut, null), 'e941fbfa6d08bc71505c820ba7610044387595f0');

  const tagOut = [
    '1111111111111111111111111111111111111111\trefs/tags/v1.2.0',
    '2222222222222222222222222222222222222222\trefs/tags/v1.2.0^{}',
  ].join('\n');
  assert.equal(parseGitLsRemoteOutput(tagOut, 'v1.2.0'), '2222222222222222222222222222222222222222');
});

test('compareSemver & evaluateBundleUpdate detect version bumps, commit changes, and self guard', () => {
  assert.equal(compareSemver('1.2.0', '1.1.0'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.1.0-rc.1', '1.1.0'), -1);

  const verBump = evaluateBundleUpdate({
    installedVersion: '1.0.0',
    installedCommit: 'a'.repeat(40),
    remoteVersion: '1.1.0',
    remoteCommit: 'b'.repeat(40),
    isSelf: false,
  });
  assert.equal(verBump.updateAvailable, true);
  assert.equal(verBump.canAutoUpdate, true);

  const commitBump = evaluateBundleUpdate({
    installedVersion: '1.1.0',
    installedCommit: 'a'.repeat(40),
    remoteVersion: '1.1.0',
    remoteCommit: 'b'.repeat(40),
    isSelf: false,
  });
  assert.equal(commitBump.updateAvailable, true);
  assert.equal(commitBump.canAutoUpdate, true);

  const selfBump = evaluateBundleUpdate({
    installedVersion: '1.0.0',
    installedCommit: 'a'.repeat(40),
    remoteVersion: '1.1.0',
    remoteCommit: 'b'.repeat(40),
    isSelf: true,
  });
  assert.equal(selfBump.updateAvailable, true);
  assert.equal(selfBump.canAutoUpdate, false);

  const upToDate = evaluateBundleUpdate({
    installedVersion: '1.1.0',
    installedCommit: 'b'.repeat(40),
    remoteVersion: '1.1.0',
    remoteCommit: 'b'.repeat(40),
    isSelf: false,
  });
  assert.equal(upToDate.updateAvailable, false);
  assert.equal(upToDate.status, 'up-to-date');
});

test('buildUpdaterProxyEnv supports system, manual, and direct modes', () => {
  const regOut = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:2080
    ProxyOverride    REG_SZ    localhost;*.local;<local>
  `;
  const sys = parseWindowsRegOutput(regOut);
  assert.equal(sys.enabled, true);
  assert.equal(sys.httpsProxy, 'http://127.0.0.1:2080');

  const sysRes = buildUpdaterProxyEnv(normalizeConfig({ proxyMode: 'system' }), sys);
  assert.equal(sysRes.active, true);
  assert.equal(sysRes.env.HTTPS_PROXY, 'http://127.0.0.1:2080');
  for (const dom of DEFAULT_BYPASS_DOMAINS) {
    assert.ok(sysRes.noProxy.includes(dom));
  }

  const manRes = buildUpdaterProxyEnv(
    normalizeConfig({ proxyMode: 'manual', proxyUrl: '127.0.0.1:7890' }),
    sys,
  );
  assert.equal(manRes.active, true);
  assert.equal(manRes.env.HTTP_PROXY, 'http://127.0.0.1:7890');

  const badMan = buildUpdaterProxyEnv(normalizeConfig({ proxyMode: 'manual', proxyUrl: '' }), sys);
  assert.equal(badMan.active, false);
  assert.ok(badMan.error);

  const directRes = buildUpdaterProxyEnv(normalizeConfig({ proxyMode: 'direct' }), sys);
  assert.equal(directRes.active, false);
  assert.deepEqual(directRes.env, {});

  const envMap = toLaunchEnvMap({ HTTP_PROXY: 'http://127.0.0.1:2080', EMPTY: '   ' });
  assert.ok(envMap instanceof Map);
  assert.equal(envMap.get('HTTP_PROXY')?.value, 'http://127.0.0.1:2080');
  assert.equal(envMap.get('EMPTY'), undefined);
  assert.equal(toLaunchEnvMap({}).size, 0);
});

test('parseCommandArgs & formatStatusReport handle all subcommands', () => {
  assert.deepEqual(parseCommandArgs(''), { action: 'status' });
  assert.deepEqual(parseCommandArgs('check'), { action: 'check' });
  assert.deepEqual(parseCommandArgs('update all'), { action: 'update-all' });
  assert.deepEqual(parseCommandArgs('update @mxh110708/dsh-system-proxy'), {
    action: 'update-one',
    target: '@mxh110708/dsh-system-proxy',
  });
  assert.deepEqual(parseCommandArgs('proxy system'), { action: 'proxy-mode', proxyMode: 'system' });
  assert.deepEqual(parseCommandArgs('proxy direct'), { action: 'proxy-mode', proxyMode: 'direct' });
  assert.deepEqual(parseCommandArgs('proxy manual 127.0.0.1:2080'), {
    action: 'proxy-manual',
    proxyUrl: 'http://127.0.0.1:2080',
  });
  assert.deepEqual(parseCommandArgs('auto on'), { action: 'auto', autoUpdate: true });
  assert.deepEqual(parseCommandArgs('startup off'), { action: 'startup', checkOnStartup: false });

  const report = formatStatusReport({
    config: normalizeConfig({}),
    proxySummary: '系统代理 http://127.0.0.1:2080',
    lastCheckedAt: '2026-12-14T14:00:00.000Z',
    bundles: [
      {
        name: SELF_PACKAGE_NAME,
        installedVersion: '1.0.0',
        installedCommit: 'a'.repeat(40),
        remoteVersion: '1.0.0',
        remoteCommit: 'a'.repeat(40),
        updateAvailable: false,
        isSelf: true,
      },
    ],
  });
  assert.ok(report.includes(SELF_PACKAGE_NAME));
  assert.ok(report.includes('系统代理 http://127.0.0.1:2080'));
});
