window.__ModuleLoader__.load({
  id: '@mxh110708/dsh-github-updater',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const SELF_PKG = '@mxh110708/dsh-github-updater';

    function apiUrl(path) {
      return new URL(path.replace(/^\/+/, ''), document.baseURI).href;
    }

    function parseList(text) {
      const seen = new Set();
      const out = [];
      for (const part of String(text || '').split(/[\r\n,;\s]+/)) {
        const item = part.trim();
        if (!item) continue;
        const k = item.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
      return out;
    }

    function formatTime(iso) {
      if (!iso) return '尚未检查';
      try {
        return new Date(iso).toLocaleString();
      } catch {
        return iso;
      }
    }

    function shortSha(sha) {
      return sha ? String(sha).slice(0, 7) : '';
    }

    // Shared client store so UpdaterConfigPanel, BundleUpdateBadge, and BundleUpdateAction stay in sync
    function createUpdaterStore() {
      let snapshot = {
        loaded: false,
        loading: false,
        busyAction: null,
        error: null,
        notice: null,
        data: null,
      };
      const listeners = new Set();
      let pollTimer = null;

      function emit() {
        for (const fn of listeners) fn();
      }

      function set(patch) {
        snapshot = { ...snapshot, ...patch };
        emit();
      }

      function scheduleFollowupIfPending(data) {
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (listeners.size === 0) return;
        if (data && (data.startupPending || data.checking || data.updatingBundle)) {
          pollTimer = setTimeout(() => {
            pollTimer = null;
            if (listeners.size > 0) void fetchStatus();
          }, 3000);
        }
      }

      async function fetchStatus() {
        if (snapshot.loading) return;
        set({ loading: true, error: null });
        try {
          const res = await fetch(apiUrl('api/github-updater/status'), {
            method: 'GET',
            credentials: 'same-origin',
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          set({ loaded: true, loading: false, data, error: null });
          scheduleFollowupIfPending(data);
        } catch (err) {
          set({
            loaded: true,
            loading: false,
            error: `读取状态失败: ${err?.message || String(err)}`,
          });
        }
      }

      async function runCheck() {
        set({ busyAction: 'check', error: null, notice: null });
        try {
          const res = await fetch(apiUrl('api/github-updater/check'), {
            method: 'POST',
            credentials: 'same-origin',
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const count = (data.bundles || []).filter((b) => b.updateAvailable).length;
          set({
            loaded: true,
            busyAction: null,
            data,
            notice: data.lastError
              ? { tone: 'error', text: `检查失败: ${data.lastError}` }
              : {
                  tone: 'success',
                  text: count > 0 ? `检查完成，发现 ${count} 个插件有更新` : '检查完成，所有 GitHub 插件均为最新',
                },
          });
          scheduleFollowupIfPending(data);
        } catch (err) {
          set({
            busyAction: null,
            notice: { tone: 'error', text: `检查更新失败: ${err?.message || String(err)}` },
          });
        }
      }

      async function runUpdate(payload) {
        const key = payload.all ? '__all__' : payload.name;
        set({ busyAction: `update:${key}`, error: null, notice: null });
        try {
          const res = await fetch(apiUrl('api/github-updater/update'), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await res.json().catch(() => ({}));
          if (body?.status) {
            set({ data: body.status });
          }
          const results = Array.isArray(body?.results) ? body.results : [];
          const failed = results.filter((r) => !r.ok);
          const succeeded = results.filter((r) => r.ok);
          let notice;
          if (failed.length > 0) {
            notice = {
              tone: 'error',
              text: failed.map((r) => `${r.name}: ${r.error || '更新失败'}`).join('；'),
            };
          } else if (succeeded.length > 0) {
            notice = {
              tone: 'success',
              text: `已完成更新：${succeeded.map((r) => r.name).join(', ')}`,
            };
          } else if (!res.ok) {
            notice = { tone: 'error', text: body?.error || `更新请求失败 (HTTP ${res.status})` };
          } else {
            notice = { tone: 'success', text: '没有需要更新的插件' };
          }
          set({ busyAction: null, notice });
        } catch (err) {
          set({
            busyAction: null,
            notice: { tone: 'error', text: `更新失败: ${err?.message || String(err)}` },
          });
        }
      }

      return {
        subscribe(fn) {
          listeners.add(fn);
          if (!snapshot.loaded && !snapshot.loading) {
            void fetchStatus();
          }
          return () => {
            listeners.delete(fn);
            if (listeners.size === 0 && pollTimer) {
              clearTimeout(pollTimer);
              pollTimer = null;
            }
          };
        },
        getSnapshot() {
          return snapshot;
        },
        fetchStatus,
        runCheck,
        runUpdate,
      };
    }

    function ToggleSwitch({ checked, disabled, onChange, label }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          disabled,
          onClick: () => !disabled && onChange(!checked),
          style: {
            width: 38,
            height: 22,
            borderRadius: 999,
            border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16))',
            background: checked ? '#22c55e' : 'rgba(255,255,255,0.12)',
            position: 'relative',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            padding: 0,
            transition: 'background 0.15s ease',
            flexShrink: 0,
          },
        },
        h('span', {
          style: {
            position: 'absolute',
            top: 2,
            left: checked ? 18 : 2,
            width: 16,
            height: 16,
            borderRadius: '50%',
            background: '#ffffff',
            transition: 'left 0.15s ease',
          },
        }),
      );
    }

    function UpdaterConfigPanel({ form, store }) {
      const formSub = React.useCallback((cb) => form.subscribe(cb), [form]);
      const formSnapFn = React.useCallback(() => form.getSnapshot(), [form]);
      const snap = React.useSyncExternalStore(formSub, formSnapFn);

      const storeSub = React.useCallback((cb) => store.subscribe(cb), [store]);
      const storeSnapFn = React.useCallback(() => store.getSnapshot(), [store]);
      const st = React.useSyncExternalStore(storeSub, storeSnapFn);

      const val = snap.value || {};
      const [checkOnStartup, setCheckOnStartup] = React.useState(val.checkOnStartup !== false);
      const [startupDelayText, setStartupDelayText] = React.useState(String(val.startupDelaySec ?? 8));
      const [autoUpdate, setAutoUpdate] = React.useState(Boolean(val.autoUpdate));
      const [proxyMode, setProxyMode] = React.useState(val.proxyMode || 'system');
      const [proxyUrl, setProxyUrl] = React.useState(val.proxyUrl || '');
      const [gitSchannel, setGitSchannel] = React.useState(val.windowsGitSchannel !== false);
      const [excludeText, setExcludeText] = React.useState(
        Array.isArray(val.excludePackages) ? val.excludePackages.join('\n') : '',
      );
      const [saving, setSaving] = React.useState(false);
      const [saveNotice, setSaveNotice] = React.useState(null);
      const [copiedPkg, setCopiedPkg] = React.useState(null);

      React.useEffect(() => {
        if (snap.status !== 'ready' || !snap.value) return;
        setCheckOnStartup(snap.value.checkOnStartup !== false);
        setStartupDelayText(String(snap.value.startupDelaySec ?? 8));
        setAutoUpdate(Boolean(snap.value.autoUpdate));
        setProxyMode(snap.value.proxyMode || 'system');
        setProxyUrl(snap.value.proxyUrl || '');
        setGitSchannel(snap.value.windowsGitSchannel !== false);
        setExcludeText(
          Array.isArray(snap.value.excludePackages) ? snap.value.excludePackages.join('\n') : '',
        );
      }, [snap.status, snap.revision]);

      const writable = snap.status === 'ready' && snap.writable && !saving;
      const busy = Boolean(st.busyAction) || Boolean(st.data?.checking) || Boolean(st.data?.updatingBundle);
      const bundles = st.data?.bundles || [];
      const updatableCount = bundles.filter((b) => b.updateAvailable && !b.isSelf).length;

      const handleSave = async () => {
        setSaveNotice(null);
        const delayNum = Number(startupDelayText.trim());
        if (!Number.isInteger(delayNum) || delayNum < 0 || delayNum > 120) {
          setSaveNotice({ tone: 'error', text: '启动检查延迟必须为 0 ~ 120 之间的整数秒' });
          return;
        }
        const trimmedUrl = proxyUrl.trim();
        if (proxyMode === 'manual') {
          if (!trimmedUrl) {
            setSaveNotice({ tone: 'error', text: '指定代理模式下请填写代理地址（例如 http://127.0.0.1:2080）' });
            return;
          }
          const normalized = trimmedUrl.includes('://') ? trimmedUrl : `http://${trimmedUrl}`;
          try {
            const u = new URL(normalized);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') {
              setSaveNotice({ tone: 'error', text: '仅支持 http:// 或 https:// 协议代理' });
              return;
            }
          } catch {
            setSaveNotice({ tone: 'error', text: '代理地址格式无效，请检查后重试' });
            return;
          }
        }

        setSaving(true);
        try {
          const ok = await form.mutate([
            { op: 'set', path: ['checkOnStartup'], value: checkOnStartup },
            { op: 'set', path: ['startupDelaySec'], value: delayNum },
            { op: 'set', path: ['autoUpdate'], value: autoUpdate },
            { op: 'set', path: ['proxyMode'], value: proxyMode },
            { op: 'set', path: ['proxyUrl'], value: trimmedUrl },
            { op: 'set', path: ['windowsGitSchannel'], value: gitSchannel },
            { op: 'set', path: ['excludePackages'], value: parseList(excludeText) },
          ]);
          setSaveNotice(
            ok
              ? { tone: 'success', text: '已保存并立即生效' }
              : { tone: 'error', text: '保存被拒绝，请检查配置值后重试' },
          );
          if (ok) void store.fetchStatus();
        } catch (err) {
          setSaveNotice({ tone: 'error', text: `保存失败: ${err?.message || String(err)}` });
        } finally {
          setSaving(false);
        }
      };

      const cardStyle = {
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12))',
        borderRadius: 12,
        padding: 18,
        background: 'var(--dsw-alias-bg-surface, rgba(255,255,255,0.03))',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      };
      const rowStyle = {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 16,
      };
      const labelStyle = { fontSize: 13, fontWeight: 500, color: 'var(--dsw-alias-label-primary, #f1f5f9)' };
      const hintStyle = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #94a3b8)', marginTop: 3 };
      const inputStyle = {
        width: '100%',
        boxSizing: 'border-box',
        padding: '8px 10px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16))',
        background: 'var(--dsw-alias-bg-base, rgba(0,0,0,0.22))',
        color: 'var(--dsw-alias-label-primary, #f1f5f9)',
        fontSize: 13,
        fontFamily: 'inherit',
      };
      const chipBtn = (active, disabledBtn = false) => ({
        padding: '6px 12px',
        borderRadius: 8,
        border: active
          ? '1px solid #38bdf8'
          : '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16))',
        background: active ? 'rgba(56,189,248,0.18)' : 'transparent',
        color: active ? '#e0f2fe' : 'var(--dsw-alias-label-primary, #e2e8f0)',
        fontSize: 12,
        cursor: disabledBtn ? 'not-allowed' : 'pointer',
        opacity: disabledBtn ? 0.55 : 1,
      });
      const primaryBtn = (disabledBtn) => ({
        padding: '7px 14px',
        borderRadius: 8,
        border: 'none',
        background: disabledBtn ? 'rgba(148,163,184,0.3)' : '#38bdf8',
        color: '#0b1220',
        fontWeight: 600,
        fontSize: 12,
        cursor: disabledBtn ? 'not-allowed' : 'pointer',
      });
      const badgeStyle = (tone) => {
        const map = {
          info: { bg: 'rgba(56,189,248,0.18)', fg: '#7dd3fc', bd: 'rgba(56,189,248,0.4)' },
          ok: { bg: 'rgba(34,197,94,0.15)', fg: '#86efac', bd: 'rgba(34,197,94,0.35)' },
          warn: { bg: 'rgba(245,158,11,0.16)', fg: '#fcd34d', bd: 'rgba(245,158,11,0.38)' },
          err: { bg: 'rgba(248,113,113,0.16)', fg: '#fca5a5', bd: 'rgba(248,113,113,0.4)' },
        };
        const c = map[tone] || map.ok;
        return {
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: 999,
          fontSize: 11,
          fontWeight: 500,
          background: c.bg,
          color: c.fg,
          border: `1px solid ${c.bd}`,
          whiteSpace: 'nowrap',
        };
      };

      const renderStatusCard = () =>
        h(
          'div',
          { style: cardStyle },
          h(
            'div',
            { style: { ...rowStyle, flexWrap: 'wrap' } },
            h(
              'div',
              null,
              h(
                'div',
                { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #f8fafc)' } },
                'GitHub 插件更新状态',
              ),
              h(
                'div',
                { style: hintStyle },
                `当前网络: ${st.data?.proxySummary || proxyMode} · 上次检查: ${formatTime(st.data?.lastCheckedAt)}`,
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h(
                'button',
                {
                  type: 'button',
                  disabled: busy,
                  style: chipBtn(false, busy),
                  onClick: () => void store.runCheck(),
                },
                st.busyAction === 'check' || st.data?.checking ? '检查中…' : '立即检查更新',
              ),
              updatableCount > 0
                ? h(
                    'button',
                    {
                      type: 'button',
                      disabled: busy,
                      style: primaryBtn(busy),
                      onClick: () => void store.runUpdate({ all: true }),
                    },
                    st.busyAction === 'update:__all__' ? '更新中…' : `全部更新 (${updatableCount})`,
                  )
                : null,
            ),
          ),
          st.error
            ? h('div', { style: { fontSize: 12, color: '#f87171' } }, st.error)
            : null,
          st.data?.lastError && (!st.notice || st.notice.tone !== 'error')
            ? h('div', { style: { fontSize: 12, color: '#f87171' } }, `检查出错: ${st.data.lastError}`)
            : null,
          st.notice
            ? h(
                'div',
                {
                  style: {
                    fontSize: 12,
                    color: st.notice.tone === 'error' ? '#f87171' : '#4ade80',
                  },
                },
                st.notice.text,
              )
            : null,
          st.data?.startupPending && !st.data?.lastCheckedAt
            ? h('div', { style: hintStyle }, '已排期启动检查，稍候将自动完成首次检测，或直接点击「立即检查更新」。')
            : null,
          bundles.length === 0
            ? h(
                'div',
                { style: hintStyle },
                st.data?.lastCheckedAt
                  ? '未检测到通过 GitHub 安装的第三方插件。'
                  : '点击「立即检查更新」扫描当前已安装的 GitHub 插件。',
              )
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                bundles.map((item) => {
                  const isUpdatingThis =
                    st.busyAction === `update:${item.name}` || st.data?.updatingBundle === item.name;
                  const pill = item.error
                    ? h('span', { style: badgeStyle('err') }, '检查失败')
                    : isUpdatingThis
                      ? h('span', { style: badgeStyle('info') }, '更新中…')
                      : item.updateAvailable
                        ? h(
                            'span',
                            { style: badgeStyle(item.isSelf ? 'warn' : 'info') },
                            item.remoteVersion ? `有更新 v${item.remoteVersion}` : '有新提交',
                          )
                        : h('span', { style: badgeStyle('ok') }, item.isSelf ? '已是最新 · 更新器自身' : '已是最新');

                  return h(
                    'div',
                    {
                      key: item.name,
                      style: {
                        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.1))',
                        borderRadius: 10,
                        padding: '10px 12px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        flexWrap: 'wrap',
                      },
                    },
                    h(
                      'div',
                      { style: { minWidth: 0, flex: '1 1 240px' } },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('span', { style: labelStyle }, item.name),
                        pill,
                      ),
                      h(
                        'div',
                        { style: hintStyle },
                        `当前: ${item.installedVersion ? `v${item.installedVersion}` : '未知'}${item.installedCommit ? ` (${shortSha(item.installedCommit)})` : ''}` +
                          (item.remoteCommit
                            ? ` · 远端: ${item.remoteVersion ? `v${item.remoteVersion}` : '未知'} (${shortSha(item.remoteCommit)})`
                            : '') +
                          (item.error ? ` · ${item.error}` : ''),
                      ),
                    ),
                    item.updateAvailable
                      ? item.isSelf
                        ? h(
                            'button',
                            {
                              type: 'button',
                              style: chipBtn(false, false),
                              onClick: () => {
                                if (navigator?.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(item.repoUrl || item.source);
                                  setCopiedPkg(item.name);
                                  setTimeout(() => setCopiedPkg(null), 2000);
                                }
                              },
                            },
                            copiedPkg === item.name ? '已复制仓库地址' : '自身请手动重装（复制地址）',
                          )
                        : h(
                            'button',
                            {
                              type: 'button',
                              disabled: busy,
                              style: primaryBtn(busy),
                              onClick: () => void store.runUpdate({ name: item.name }),
                            },
                            isUpdatingThis ? '更新中…' : '立即更新',
                          )
                      : null,
                  );
                }),
              ),
        );

      const renderConfigCard = () => {
        if (snap.status === 'loading') {
          return h('div', { style: cardStyle }, h('div', { style: hintStyle }, '正在加载更新器配置…'));
        }
        if (snap.status === 'unavailable') {
          return h(
            'div',
            { style: cardStyle },
            h('div', { style: hintStyle }, '插件当前未启用或未加载，启用后即可配置更新策略与代理。'),
          );
        }

        return h(
          'div',
          { style: cardStyle },
          h(
            'div',
            { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #f8fafc)' } },
            '更新策略与内置网络代理',
          ),
          // checkOnStartup
          h(
            'div',
            { style: rowStyle },
            h(
              'div',
              null,
              h('div', { style: labelStyle }, '启动时自动检查更新'),
              h('div', { style: hintStyle }, '每次启动 DSH 后自动检查一次所有 GitHub 插件是否有新版本或新提交。'),
            ),
            h(ToggleSwitch, {
              checked: checkOnStartup,
              disabled: !writable,
              label: '启动时自动检查更新',
              onChange: setCheckOnStartup,
            }),
          ),
          // startupDelaySec
          h(
            'div',
            { style: { ...rowStyle, opacity: checkOnStartup ? 1 : 0.55 } },
            h(
              'div',
              null,
              h('div', { style: labelStyle }, '启动检查延迟（秒）'),
              h('div', { style: hintStyle }, '启动后等待几秒再检查，避免与其他插件初始化争抢网络（默认 8 秒）。'),
            ),
            h('input', {
              type: 'number',
              min: 0,
              max: 120,
              value: startupDelayText,
              disabled: !writable,
              onChange: (e) => setStartupDelayText(e.target.value),
              style: { ...inputStyle, width: 96, textAlign: 'right' },
            }),
          ),
          // autoUpdate
          h(
            'div',
            { style: rowStyle },
            h(
              'div',
              null,
              h('div', { style: labelStyle }, '启动检查后自动静默更新'),
              h('div', { style: hintStyle }, '默认关闭。开启后启动检查发现新版本会自动更新（不含更新器自身）。'),
            ),
            h(ToggleSwitch, {
              checked: autoUpdate,
              disabled: !writable,
              label: '自动静默更新',
              onChange: setAutoUpdate,
            }),
          ),
          // proxyMode (3 built-in options)
          h(
            'div',
            null,
            h('div', { style: labelStyle }, '更新器网络模式（独立内置，不依赖代理插件）'),
            h(
              'div',
              { style: hintStyle },
              '即使未安装或正在更新系统代理插件，更新器仍可按此处设置独立访问 GitHub。',
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
              [
                ['system', '默认系统代理 (system)'],
                ['manual', '指定代理地址 (manual)'],
                ['direct', '直连 (direct)'],
              ].map(([m, text]) =>
                h(
                  'button',
                  {
                    key: m,
                    type: 'button',
                    disabled: !writable,
                    style: chipBtn(proxyMode === m, !writable),
                    onClick: () => setProxyMode(m),
                  },
                  text,
                ),
              ),
            ),
          ),
          // manual proxyUrl
          h(
            'div',
            { style: { opacity: proxyMode === 'manual' ? 1 : 0.55 } },
            h('div', { style: labelStyle }, '指定代理地址（manual 模式生效）'),
            h('div', { style: hintStyle }, '支持 http://127.0.0.1:2080 或直接填写 127.0.0.1:2080。'),
            h('input', {
              type: 'text',
              value: proxyUrl,
              disabled: !writable,
              placeholder: 'http://127.0.0.1:2080',
              onChange: (e) => setProxyUrl(e.target.value),
              style: { ...inputStyle, marginTop: 6 },
            }),
          ),
          // windowsGitSchannel
          h(
            'div',
            { style: rowStyle },
            h(
              'div',
              null,
              h('div', { style: labelStyle }, 'Windows Git 原生证书 (schannel)'),
              h('div', { style: hintStyle }, '通过代理访问 GitHub 时启用 GIT_SSL_BACKEND=schannel，避免证书报错。'),
            ),
            h(ToggleSwitch, {
              checked: gitSchannel,
              disabled: !writable,
              label: 'Windows Git 原生证书',
              onChange: setGitSchannel,
            }),
          ),
          // excludePackages
          h(
            'div',
            null,
            h('div', { style: labelStyle }, '忽略更新的插件包名（可选，每行一个）'),
            h('textarea', {
              rows: 2,
              value: excludeText,
              disabled: !writable,
              placeholder: '@scope/example-plugin',
              onChange: (e) => setExcludeText(e.target.value),
              style: { ...inputStyle, marginTop: 6, resize: 'vertical', lineHeight: 1.5 },
            }),
          ),
          // Save footer
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 4 } },
            h(
              'div',
              {
                style: {
                  fontSize: 12,
                  color: saveNotice
                    ? saveNotice.tone === 'error'
                      ? '#f87171'
                      : '#4ade80'
                    : 'var(--dsw-alias-label-secondary, #94a3b8)',
                },
              },
              saveNotice ? saveNotice.text : '修改后点击右侧按钮保存，无需重启 DSH 即可生效。',
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: !writable,
                onClick: handleSave,
                style: {
                  padding: '8px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: writable ? '#38bdf8' : 'rgba(148,163,184,0.3)',
                  color: '#0b1220',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: writable ? 'pointer' : 'not-allowed',
                },
              },
              saving ? '保存中…' : '保存并立即生效',
            ),
          ),
        );
      };

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        renderStatusCard(),
        renderConfigCard(),
      );
    }

    function BundleUpdateBadge({ subject, store }) {
      const storeSub = React.useCallback((cb) => store.subscribe(cb), [store]);
      const storeSnapFn = React.useCallback(() => store.getSnapshot(), [store]);
      const st = React.useSyncExternalStore(storeSub, storeSnapFn);

      if (subject?.kind !== 'bundle' || !subject?.pkg?.name) return null;
      const item = (st.data?.bundles || []).find((b) => b.name === subject.pkg.name);
      if (!item || !item.updateAvailable) return null;

      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            background: 'rgba(56,189,248,0.18)',
            color: '#7dd3fc',
            border: '1px solid rgba(56,189,248,0.4)',
            marginLeft: 6,
          },
        },
        item.remoteVersion ? `GitHub 有更新 v${item.remoteVersion}` : 'GitHub 有新提交',
      );
    }

    function BundleUpdateAction({ subject, store }) {
      const storeSub = React.useCallback((cb) => store.subscribe(cb), [store]);
      const storeSnapFn = React.useCallback(() => store.getSnapshot(), [store]);
      const st = React.useSyncExternalStore(storeSub, storeSnapFn);

      if (subject?.kind !== 'bundle' || !subject?.pkg?.name) return null;
      if (subject.pkg.name === SELF_PKG) return null;
      const item = (st.data?.bundles || []).find((b) => b.name === subject.pkg.name);
      if (!item || !item.updateAvailable) return null;

      const busy = Boolean(st.busyAction) || Boolean(st.data?.updatingBundle);
      const isThis =
        st.busyAction === `update:${item.name}` || st.data?.updatingBundle === item.name;

      return h(
        'button',
        {
          type: 'button',
          disabled: busy,
          onClick: () => void store.runUpdate({ name: item.name }),
          style: {
            padding: '5px 12px',
            borderRadius: 8,
            border: '1px solid rgba(56,189,248,0.55)',
            background: busy ? 'rgba(148,163,184,0.25)' : 'rgba(56,189,248,0.2)',
            color: '#e0f2fe',
            fontSize: 12,
            fontWeight: 600,
            cursor: busy ? 'not-allowed' : 'pointer',
          },
        },
        isThis
          ? '更新中…'
          : item.remoteVersion
            ? `更新到 v${item.remoteVersion}`
            : '更新到最新提交',
      );
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get('github-updater');
        const store = createUpdaterStore();

        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: SELF_PKG,
              id: 'github-updater-config',
              inject: () => ({ form, store }),
            },
            UpdaterConfigPanel,
          ),
        );

        ctx.slots.inject('plugins.detail.badge', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.badge',
              id: 'github-updater-badge',
              inject: () => ({ store }),
            },
            BundleUpdateBadge,
          ),
        );

        ctx.slots.inject('plugins.detail.actions', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.actions',
              id: 'github-updater-action',
              inject: () => ({ store }),
            },
            BundleUpdateAction,
          ),
        );
      },
    };
  },
});
