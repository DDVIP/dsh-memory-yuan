/**
 * dsh-memory-yuan 的 Web 半边：右上角「记忆」按钮 + 浮层面板。
 *
 * 设计稿：不要做成「记忆管理器」，做成「这一轮我带了什么进来」。
 * 数据不走 IPC，全从 host 的 /memory-yuan/* 路由读（进程内 HTTP，不出机器）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory-yuan',
  deps: ['./client.graph.js'],
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    // 错误边界：面板渲染抛错时显示错误本身，而不是整块消失（class 组件才能接住）
    class ErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error, info) {
        try {
          console.error('[memory-yuan] 面板渲染出错', error, info);
        } catch {}
      }

      render() {
        const error = this.state.error;
        if (!error) return this.props.children;
        const detail = String((error && error.stack) || error || '未知错误');
        return h(
          'div',
          {
            style: {
              margin: 12,
              padding: '10px 12px',
              border: '1px solid rgba(255,140,140,0.4)',
              borderRadius: 8,
              background: 'rgba(255,140,140,0.08)',
              fontSize: 12,
              lineHeight: 1.6,
            },
          },
          h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '记忆面板渲染出错了'),
          h(
            'pre',
            {
              style: {
                margin: '0 0 8px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontSize: 11,
                opacity: 0.85,
                maxHeight: 240,
                overflow: 'auto',
              },
            },
            detail,
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => this.setState({ error: null }),
              style: {
                fontSize: 12,
                padding: '4px 10px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
              },
            },
            '重试',
          ),
          h(
            'div',
            { style: { marginTop: 6, opacity: 0.6, fontSize: 11 } },
            '完整堆栈也打进了控制台；重试只重新渲染，不改任何文件。',
          ),
        );
      }
    }

    function guarded(Component) {
      const Guarded = (props) => h(ErrorBoundary, null, h(Component, props));
      // 挂上原组件，测试与排查时能直接拿到（guarded(GraphTab).component === GraphTab）
      Guarded.component = Component;
      return Guarded;
    }

    // ---- 按钮与面板共享的开合状态（模块级，跨 slot 实例） ----
    const listeners = new Set();
    let open = false;
    function setOpen(next) {
      if (open === next) return;
      open = next;
      for (const listener of listeners) listener(open);
    }
    function useOpen() {
      const [value, setValue] = useState(open);
      useEffect(() => {
        const listener = (next) => setValue(next);
        listeners.add(listener);
        setValue(open);
        return () => listeners.delete(listener);
      }, []);
      return value;
    }

    const STATUS_NOTE = {
      verified: '已确认：不再占每轮预算，L1 按线索还能找到',
      disputed: '已标为有争议：L0/L1 都不带它',
      superseded: '已废弃：文件保留，只是不再被当成结论',
    };

    // ---- 从「记忆」面板跳到左栏星图：请求把某条记忆高亮（模块级，跨 slot） ----
    let focusRequest = null;
    const focusListeners = new Set();
    function requestGraphFocus(id) {
      focusRequest = { id, at: Date.now() };
      for (const listener of focusListeners) listener(focusRequest);
    }
    function useGraphFocus() {
      const [value, setValue] = useState(focusRequest);
      useEffect(() => {
        const listener = (next) => setValue(next);
        focusListeners.add(listener);
        setValue(focusRequest);
        return () => focusListeners.delete(listener);
      }, []);
      return value;
    }

    // ---- 从星图跳到「记忆」面板：请求面板打开某条（模块级，跨 slot） ----
    let panelRequest = null;
    const panelListeners = new Set();
    function requestPanelOpen(id) {
      panelRequest = { id, at: Date.now() };
      setOpen(true);
      for (const listener of panelListeners) listener(panelRequest);
    }
    function usePanelOpen() {
      const [value, setValue] = useState(panelRequest);
      useEffect(() => {
        const listener = (next) => setValue(next);
        panelListeners.add(listener);
        setValue(panelRequest);
        return () => panelListeners.delete(listener);
      }, []);
      return value;
    }

    async function request(path, init) {
      const res = await fetch(`/memory-yuan${path}`, {
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        ...init,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? body?.message ?? `HTTP ${res.status}`);
      return body;
    }

    // ---- 主题：深色半透明，跟随宿主观感的低饱和配色 ----
    const T = {
      panel: 'rgba(20, 22, 28, 0.97)',
      border: 'rgba(255, 255, 255, 0.12)',
      divider: 'rgba(255, 255, 255, 0.08)',
      text: 'rgba(236, 238, 245, 0.94)',
      dim: 'rgba(200, 205, 220, 0.62)',
      faint: 'rgba(200, 205, 220, 0.42)',
      accent: 'rgba(120, 180, 255, 0.95)',
      accentSoft: 'rgba(120, 180, 255, 0.14)',
      danger: 'rgba(255, 140, 140, 0.92)',
    };

    /** 按钮上的标题：整句标题太长，截到 14 个字。 */
    function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function shortTitle(text, max = 14) {
      const source = String(text ?? '');
      return source.length > max ? `${source.slice(0, max)}…` : source;
    }

    // ---- 原生左栏入口：sidebar.panellist 的图标 + main 面板用同一个 key ----
    const GRAPH_PANEL_ID = 'memory-yuan-graph';

    /** 左栏图标：一颗带渐变的圆点，旁边散着两个小星点（星图的样子）。 */
    function GraphIcon({ size = 18 }) {
      const edge = Math.max(14, Math.min(26, Number(size) || 18));
      return h(
        'span',
        { style: { position: 'relative', width: edge, height: edge, display: 'inline-block' } },
        h('span', {
          style: {
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: Math.round(edge * 0.52),
            height: Math.round(edge * 0.52),
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            background: 'radial-gradient(circle at 32% 30%, #ffe6a3, #78ecff 45%, #6b5bff 100%)',
            boxShadow: '0 0 8px rgba(120, 180, 255, 0.55)',
          },
        }),
        h('span', {
          style: {
            position: 'absolute',
            right: 0,
            top: 1,
            width: 4,
            height: 4,
            borderRadius: '50%',
            background: 'rgba(255, 230, 163, 0.95)',
          },
        }),
        h('span', {
          style: {
            position: 'absolute',
            left: 1,
            bottom: 1,
            width: 3,
            height: 3,
            borderRadius: '50%',
            background: 'rgba(120, 236, 255, 0.85)',
          },
        }),
      );
    }

    const S = {
      button: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        height: '26px',
        padding: '0 9px',
        fontSize: '12px',
        lineHeight: 1,
        borderRadius: '6px',
        border: `1px solid ${T.border}`,
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontFamily: 'inherit',
      },
      buttonActive: {
        border: `1px solid ${T.accent}`,
        background: T.accentSoft,
      },
      overlay: {
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(0, 0, 0, 0.28)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'flex-end',
      },
      panel: {
        width: 'min(960px, 96vw)',
        maxHeight: '86vh',
        margin: '54px 14px 14px',
        display: 'flex',
        flexDirection: 'column',
        background: T.panel,
        border: `1px solid ${T.border}`,
        borderRadius: '10px',
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.42)',
        backdropFilter: 'blur(10px)',
        color: T.text,
        fontSize: '13px',
        overflow: 'hidden',
      },
      header: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '12px 16px',
        borderBottom: `1px solid ${T.divider}`,
      },
      title: { flex: 1, fontSize: '13px', fontWeight: 600, letterSpacing: '0.2px' },
      iconButton: {
        width: '24px',
        height: '24px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: '6px',
        border: 'none',
        background: 'transparent',
        color: T.faint,
        cursor: 'pointer',
        fontSize: '14px',
      },
      body: { padding: '14px 16px 16px', overflowY: 'auto', flex: 1 },
      section: { marginBottom: '16px' },
      section: {
        marginTop: '18px',
      },
      strayNote: {
      marginTop: 10,
      padding: '8px 10px',
      border: '1px dashed ' + T.divider,
      borderRadius: 8,
      fontSize: 11,
      color: T.dim,
      lineHeight: 1.5,
    },
    empty: {
        fontSize: '12px',
        color: T.faint,
        padding: '6px 0',
      },
      // 一条记忆一个框：标题、问题行、按钮各自成行，多了也串不起来。
      reviewItem: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '10px 12px',
        border: `1px solid ${T.divider}`,
        borderRadius: '8px',
        background: 'rgba(255, 255, 255, 0.025)',
      },
      reviewTitle: {
        fontSize: '13px',
        fontWeight: 600,
        lineHeight: 1.45,
      },
      reviewWhy: {
        fontSize: '12px',
        color: T.dim,
        lineHeight: 1.5,
      },
      action: {
        alignSelf: 'flex-start',
        height: '24px',
        padding: '0 8px',
        fontSize: '11px',
        lineHeight: 1,
        borderRadius: '5px',
        border: `1px solid ${T.border}`,
        background: 'transparent',
        cursor: 'pointer',
        fontFamily: 'inherit',
        color: T.text,
      },
      sectionTitle: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '6px',
        margin: '0 0 6px',
        fontSize: '11.5px',
        fontWeight: 600,
        color: T.dim,
        letterSpacing: '0.3px',
      },
      reviewSection: {
        marginTop: '12px',
        padding: '8px 10px',
        border: `1px solid ${T.border}`,
        borderRadius: '8px',
        background: 'rgba(255,255,255,0.025)',
      },
      reviewSectionHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        width: '100%',
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: T.text,
        fontFamily: 'inherit',
        textAlign: 'left',
      },
      reviewSectionTitle: {
        color: T.text,
        fontSize: '13px',
        fontWeight: 700,
        letterSpacing: '0.2px',
      },
      reviewSectionCount: {
        color: T.dim,
        fontSize: '11.5px',
        fontWeight: 500,
        marginLeft: '6px',
      },
      reviewFoldHint: {
        color: T.accent,
        fontSize: '11px',
        flexShrink: 0,
      },
      row: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '6px',
        padding: '7px 8px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      tag: { color: T.faint, flexShrink: 0 },
      byTag: {
        color: T.accent,
        border: `1px solid ${T.border}`,
        borderRadius: 4,
        padding: '0 4px',
        fontSize: 10,
        lineHeight: '14px',
        flexShrink: 0,
      },
      rowTitle: {
        flex: 1,
        minWidth: 0,
        color: T.text,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      rowMeta: { color: T.faint, flexShrink: 0 },
      rowMetaLine: {
        fontSize: '11px',
        color: T.faint,
        lineHeight: 1.5,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      hit: { color: T.accent, marginLeft: '6px', wordBreak: 'break-all' },
      reviewWhy: { width: '100%', color: T.faint, fontSize: '11px', lineHeight: 1.6, marginTop: '2px' },
      reviewActions: { width: '100%', marginTop: '4px', display: 'flex', alignItems: 'center' },
      empty: { color: T.faint, padding: '4px 6px', lineHeight: 1.6 },
      // 顶部概览：条数 + 四状态分布 + 注入预算进度
      overview: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 9px',
        marginBottom: '12px',
        borderRadius: '8px',
        border: `1px solid ${T.divider}`,
        background: 'rgba(255,255,255,0.025)',
      },
      digestFail: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        marginTop: '2px',
        padding: '6px 8px',
        borderRadius: '6px',
        border: '1px solid rgba(255,140,140,0.35)',
        background: 'rgba(255,140,140,0.08)',
        fontSize: '11px',
        lineHeight: 1.6,
        color: T.text,
      },
      overviewRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      stat: { fontSize: '15px', fontWeight: 700, letterSpacing: '0.2px' },
      statHint: { fontSize: '11px', color: T.faint },
      statusChip: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: T.dim },
      dot: { width: '6px', height: '6px', borderRadius: '50%', display: 'inline-block' },
      barTrack: {
        position: 'relative',
        height: '5px',
        borderRadius: '999px',
        background: 'rgba(255,255,255,0.07)',
        overflow: 'hidden',
      },
      barFill: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        borderRadius: '999px',
        background: 'linear-gradient(90deg, rgba(120,180,255,0.6), rgba(120,180,255,0.95))',
        transition: 'width 240ms ease',
      },
      footer: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '8px 12px',
        borderTop: `1px solid ${T.divider}`,
        color: T.faint,
        fontSize: '11px',
      },
      detailTitle: { fontSize: '13px', fontWeight: 600, margin: '0 0 4px' },
      input: {
        height: '30px',
        padding: '0 9px',
        borderRadius: '6px',
        border: `1px solid ${T.border}`,
        background: 'rgba(255, 255, 255, 0.06)',
        color: T.text,
        fontSize: '12px',
        fontFamily: 'inherit',
      },
      detailMeta: { color: T.faint, fontSize: '11px', marginBottom: '8px', wordBreak: 'break-all' },
      pre: {
        margin: 0,
        padding: '8px 10px',
        background: 'rgba(0, 0, 0, 0.28)',
        border: `1px solid ${T.divider}`,
        borderRadius: '8px',
        color: T.text,
        fontSize: '12.5px',
        lineHeight: 1.7,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight: '46vh',
        overflowY: 'auto',
      },
      action: {
        marginTop: '10px',
        height: '26px',
        padding: '0 10px',
        borderRadius: '6px',
        border: `1px solid ${T.border}`,
        background: 'transparent',
        color: T.danger,
        cursor: 'pointer',
        fontSize: '12px',
      },
      error: { color: T.danger, padding: '6px', lineHeight: 1.6 },
    };

    function shortId(id) {
      const text = String(id ?? '');
      return text.length > 18 ? `${text.slice(0, 18)}…` : text;
    }

    function timeLabel(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    // ---- 右上角「记忆」按钮 ----
    function MemoryButton() {
      const isOpen = useOpen();
      return h(
        'button',
        {
          type: 'button',
          title: '这一轮带了什么记忆',
          onClick: () => setOpen(!isOpen),
          style: isOpen ? { ...S.button, ...S.buttonActive } : S.button,
        },
        '记忆',
      );
    }

    // ---- 浮层面板 ----
    // 设置页：L1 参数、备份目录、星图阈值。hooks 都在自己开头，和面板的渲染解耦。
    function SettingsView({ request, setError }) {
      const [uiConfig, setUiConfig] = useState(null);
      const [uiDraft, setUiDraft] = useState('');
      const loadUi = useCallback(async () => {
        try {
          setUiConfig(await request('/ui'));
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      }, [request, setError]);
      const saveUi = useCallback(async () => {
        if (!String(uiDraft).trim()) {
          flashReview('先填个数字（(20–2000)），再保存');
          return;
        }
        try {
          setUiConfig(await request('/ui', { method: 'POST', body: JSON.stringify({ clusterLimit: uiDraft }) }));
          setUiDraft('');
          flashReview('星图设置已保存');
        } catch (err) {
          flashReview(`保存失败：${err?.message ?? String(err)}`);
        }
      }, [uiDraft, request]);
      const resetUi = useCallback(async () => {
        try {
          setUiConfig(await request('/ui', { method: 'POST', body: JSON.stringify({ clusterLimit: '' }) }));
          setUiDraft('');
          flashReview('已恢复默认（200）');
        } catch (err) {
          flashReview(`恢复默认失败：${err?.message ?? String(err)}`);
        }
      }, [request]);
      const [note, setNote] = useState('');
      function flashReview(text) {
        setNote(text);
        setTimeout(() => setNote(''), 6000);
      }
      // L1 注入参数：默认值在代码里，覆盖值存 vault；面板上改完下一轮生效。
      const [l1Config, setL1Config] = useState(null);
      const [backups, setBackups] = useState(null);
      const [l1Draft, setL1Draft] = useState({});
      const loadL1 = useCallback(async () => {
        try {
          setL1Config(await request('/l1'));
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      }, [request, setError]);
      const loadBackups = useCallback(async () => {
        try {
          setBackups(await request('/backups'));
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      }, [request, setError]);
      const cleanBackups = async () => {
        try {
          const result = await request('/backups/clean', { method: 'POST' });
          const removed = result?.result?.removed ?? 0;
          flashReview(removed ? `清了 ${removed} 份最旧的备份` : '没超量，不用清');
          await loadBackups();
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      };
      const saveL1 = async () => {
        const patch = {};
        for (const [name, value] of Object.entries(l1Draft)) {
          if (value === undefined || value === null || value === '') continue;
          patch[name] = Number(value);
        }
        if (!Object.keys(patch).length) {
          flashReview('没改任何一项');
          return;
        }
        try {
          const saved = await request('/l1', { method: 'POST', body: patch });
          setL1Config(saved);
          setL1Draft({});
          flashReview('L1 参数已保存，下一轮生效');
        } catch (err) {
          flashReview(`保存失败：${err?.message ?? String(err)}`);
        }
      };
      const L1_LABELS = { maxItems: '最多几条', minHits: '至少命中词', minScore: '最低分', minStrongHits: '标题标签命中' };
      useEffect(() => {
        loadUi();
        loadL1();
        loadBackups();
      }, [loadUi, loadL1, loadBackups]);
      const backupBlock = h(
        'div',
        { style: S.section },
        h('div', { style: S.sectionTitle }, '备份目录'),
        h(
          'div',
          { style: S.reviewWhy },
          backups?.stats
            ? `${backups.stats.files} 份 · ${formatBytes(backups.stats.bytes)}（超过 ${backups.limits?.maxFiles ?? 300} 份或 ${formatBytes(backups.limits?.maxBytes ?? 20971520)} 会自动删最旧的）`
            : '正在读…',
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            style: S.action,
            onClick: cleanBackups,
            title: '删掉最旧的，留 100 份以内',
          }, '清理到 100 份以内'),
          h('span', { style: { color: T.faint, fontSize: '11px' } }, '每次改记忆都会备份一份；删的是备份，记忆原文还在。'),
        ),
      );
      const graphSettingsBlock = h(
        'div',
        { style: S.section },
        h('div', { style: S.sectionTitle }, '星图', h('span', { style: { color: T.faint, fontWeight: 400 } }, '改完下次打开星图生效')),
        h('div', { style: S.reviewWhy }, '节点超过这个数就不画单个节点，按类型聚成几团；点「聚团 / 散开」可以手动切。'),
        h(
          'div',
          { style: { display: 'flex', gap: '10px', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap' } },
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '12px', color: T.dim } },
            `聚团阈值（${uiConfig?.ranges?.clusterLimit?.[0] ?? 20}–${uiConfig?.ranges?.clusterLimit?.[1] ?? 2000}）`,
            h('input', {
              value: uiDraft || String(uiConfig?.settings?.clusterLimit ?? ''),
              placeholder: '200',
              onChange: (event) => setUiDraft(event.target.value),
              style: { width: '90px', height: '24px', padding: '0 6px', background: 'rgba(255,255,255,0.04)', color: T.text, border: `1px solid ${T.border}`, borderRadius: 6, font: 'inherit', fontSize: 12 },
            }),
          ),
          h('button', { type: 'button', style: S.action, onClick: saveUi }, '保存'),
          h('button', { type: 'button', style: { ...S.action, color: T.faint }, onClick: resetUi }, '恢复默认'),
          h('span', { style: { color: T.faint, fontSize: '11px' } }, uiConfig?.settings?.clusterLimit ? `现在是 ${uiConfig.settings.clusterLimit}` : '现在是默认 200'),
        ),
      );
      const l1SettingsBlock = h(
        'div',
        { style: S.section },
        h('div', { style: S.sectionTitle }, 'L1 参数', h('span', { style: { color: T.faint, fontWeight: 400 } }, '改完下一轮生效')),
        h('div', { style: S.reviewWhy }, l1Config?.settings && Object.keys(l1Config.settings).length
          ? `当前覆盖：${Object.entries(l1Config.settings).map(([name, value]) => `${L1_LABELS[name] ?? name} ${value}`).join(' · ')}`
          : '现在全用默认（没设覆盖）'),
        h(
          'div',
          { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '8px' } },
          ['maxItems', 'minHits', 'minScore', 'minStrongHits'].map((name) => {
            const [min, max] = l1Config?.ranges?.[name] ?? [0, 1];
            const current = l1Config?.settings?.[name] ?? '';
            return h(
              'label',
              { key: name, style: { display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11px', color: T.dim } },
              `${L1_LABELS[name] ?? name}（默认 ${l1Config?.defaults?.[name] ?? '?'}，${min}–${max}）`,
              h('input', {
                type: 'number',
                min,
                max,
                value: l1Draft[name] ?? current,
                onChange: (event) => setL1Draft((prev) => ({ ...prev, [name]: event.target.value })),
                style: { ...S.input, width: '76px', height: '26px' },
              }),
            );
          }),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', marginTop: '8px' } },
          h('button', { type: 'button', style: { ...S.action, marginTop: 0 }, onClick: saveL1 }, '保存'),
          h('button', { type: 'button', style: { ...S.action, marginTop: 0, color: T.faint }, onClick: async () => {
            try {
              const saved = await request('/l1', { method: 'POST', body: { maxItems: '', minHits: '', minScore: '', minStrongHits: '' } });
              setL1Config(saved);
              setL1Draft({});
              flashReview('已恢复默认，下一轮生效');
            } catch (err) {
              flashReview(`恢复默认失败：${err?.message ?? String(err)}`);
            }
          } }, '恢复默认'),
        ),
        h('div', { style: S.reviewWhy }, '「恢复默认」= 四张单子全清掉，回到代码里的默认值。'),
      );
      return h(
        'div',
        null,
        note ? h('div', { style: S.reviewWhy }, note) : null,
        l1SettingsBlock,
        backupBlock,
        graphSettingsBlock,
      );
    }

    // 流水页：搜 Daily/ 与 Projects/，命中行点开看所属文件全文。
    function StreamsView({ request, setError }) {
      const [streamQuery, setStreamQuery] = useState('');
      const [streamResult, setStreamResult] = useState(null);
      const [streamFile, setStreamFile] = useState(null);
      const [streamBusy, setStreamBusy] = useState(false);
      const [streamFrom, setStreamFrom] = useState('');
      const [streamTo, setStreamTo] = useState('');
      const searchStreamsNow = useCallback(async () => {
        const query = streamQuery.trim();
        if (!query) return;
        setStreamBusy(true);
        try {
          const params = new URLSearchParams({ query });
          if (streamFrom) params.set('from', streamFrom);
          if (streamTo) params.set('to', streamTo);
          setStreamResult(await request(`/streams?${params.toString()}`));
        } catch (err) {
          setError(err?.message ?? String(err));
        } finally {
          setStreamBusy(false);
        }
      }, [request, setError, streamQuery, streamFrom, streamTo]);
      const openStreamFile = useCallback(async (hit) => {
        if (!hit?.file) return;
        try {
          const result = await request(`/stream/file?file=${encodeURIComponent(hit.file)}`);
          if (!result?.ok) throw new Error(result?.message || '打不开这个文件');
          setStreamFile({ file: result.file, text: result.text, line: hit.line, snippet: hit.text });
        } catch (error) {
          setStreamFile({ error: error.message || String(error) });
        }
      }, [request]);
      const streamFileCard = streamFile
        ? h(
            'div',
            {
              style: {
                position: 'fixed',
                inset: 0,
                zIndex: 70,
                background: 'rgba(0,0,0,0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
              },
              onClick: (event) => {
                if (event.target === event.currentTarget) setStreamFile(null);
              },
            },
            h(
              'div',
              {
                style: {
                  background: T.panel,
                  border: `1px solid ${T.border}`,
                  borderRadius: 10,
                  padding: '14px 16px',
                  width: 'min(720px, 92vw)',
                  maxHeight: '78vh',
                  overflow: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
                h('div', { style: { ...S.detailTitle, flex: 1 } }, streamFile.file ?? '流水文件'),
                h('button', { type: 'button', style: { ...S.action, marginTop: 0 }, onClick: () => setStreamFile(null) }, '关闭'),
              ),
              streamFile.snippet
                ? h('div', { style: S.reviewWhy }, `第 ${streamFile.line ?? '?'} 行：${streamFile.snippet}`)
                : null,
              streamFile.error
                ? h('div', { style: { ...S.empty, color: T.danger } }, streamFile.error)
                : h('pre', { style: { ...S.pre, color: T.text, maxHeight: '52vh', whiteSpace: 'pre-wrap', overflow: 'auto' } }, streamFile.text),
            ),
          )
        : null;
      const streamsView = h(
        'div',
        { style: S.section },
        h('div', { style: S.sectionTitle }, '流水搜索'),
        h('div', { style: S.reviewWhy }, '在 Daily/ 每天的流水、Projects/ 项目日志里找；空格分隔多个词＝都要出现。只读，不改文件。'),
        h(
          'div',
          { style: { display: 'flex', gap: 6, marginTop: 8 } },
          h('input', {
            value: streamQuery,
            placeholder: '搜什么？（回车或点搜）',
            onChange: (event) => setStreamQuery(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') searchStreamsNow(); },
            style: {
              flex: 1,
              height: '26px',
              padding: '0 8px',
              background: 'rgba(255,255,255,0.04)',
              color: T.text,
              border: `1px solid ${T.border}`,
              borderRadius: 6,
              font: 'inherit',
              fontSize: 12,
            },
          }),
          h('button', { type: 'button', style: { ...S.action, marginTop: 0 }, onClick: searchStreamsNow, disabled: streamBusy }, streamBusy ? '搜…' : '搜'),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' } },
          h('span', { style: S.reviewWhy }, '日期'),
          h('input', {
            type: 'date',
            value: streamFrom,
            onChange: (event) => setStreamFrom(event.target.value),
            style: {
              height: '26px',
              padding: '0 6px',
              background: 'rgba(255,255,255,0.04)',
              color: T.text,
              border: `1px solid ${T.border}`,
              borderRadius: 6,
              font: 'inherit',
              fontSize: 12,
            },
          }),
          h('span', { style: S.reviewWhy }, '到'),
          h('input', {
            type: 'date',
            value: streamTo,
            onChange: (event) => setStreamTo(event.target.value),
            style: {
              height: '26px',
              padding: '0 6px',
              background: 'rgba(255,255,255,0.04)',
              color: T.text,
              border: `1px solid ${T.border}`,
              borderRadius: 6,
              font: 'inherit',
              fontSize: 12,
            },
          }),
          h('span', { style: S.reviewWhy }, '只写给 Daily/ 的日期；项目日志按修改时间跳过更早的文件'),
        ),
        streamResult
          ? streamResult.hits && streamResult.hits.length
            ? h(
                'div',
                null,
                h('div', { style: S.reviewWhy }, `扫了 ${streamResult.scanned ?? 0} 个文件，找到 ${streamResult.hits.length} 行`),
                streamResult.hits.slice(0, 60).map((hit, index) =>
                  h(
                    'div',
                    {
                      key: `stream-${index}`,
                      style: { ...S.row, cursor: 'pointer' },
                      onClick: () => openStreamFile(hit),
                      title: '点开看这个文件的全文',
                    },
                    h('span', { style: S.tag }, hit.kind === 'daily' ? hit.date : hit.project),
                    hit.time ? h('span', { style: S.rowMeta }, hit.time) : null,
                    hit.by ? h('span', { style: S.rowMeta }, hit.by) : null,
                    h('span', { style: S.rowTitle }, hit.text),
                  ),
                ),
              )
            : h('div', { style: S.empty }, '没找到。换个词，或者少给几个词。')
          : null,
      );
      return h('div', null, streamsView, streamFileCard);
    }

    function MemoryPanel() {
      const isOpen = useOpen();
      const panelRequest = usePanelOpen();
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [detail, setDetail] = useState(null);
      const [busy, setBusy] = useState(false);
      const [view, setView] = useState('round'); // round = 这一轮带了什么；review = 体检单
      const [review, setReview] = useState(null);
      const [lint, setLint] = useState(null);
      const [lintLimit, setLintLimit] = useState(8);
      const [foldedReviewGroups, setFoldedReviewGroups] = useState({});

      const [copyHint, setCopyHint] = useState('');
      const [statusView, setStatusView] = useState('');
      const [reviewNote, setReviewNote] = useState('');
      const [evidenceList, setEvidenceList] = useState(null); // null=还没查；[]=查过没命中
      const [evidenceBusy, setEvidenceBusy] = useState(false);
      const [evidenceNote, setEvidenceNote] = useState('');
      function flashReview(text) {
        setReviewNote(text);
        setTimeout(() => setReviewNote(''), 6000);
      }
      const [query, setQuery] = useState('');
      const [debouncedQuery, setDebouncedQuery] = useState('');
      const [sortBy, setSortBy] = useState('recent');
      const [pageIndex, setPageIndex] = useState(0);
      const [related, setRelated] = useState([]);
      const [editing, setEditing] = useState(null);
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [refreshedAt, setRefreshedAt] = useState('');
      const [summary, setSummary] = useState(null);
      const [summaryDraft, setSummaryDraft] = useState(null);

      const load = useCallback(async () => {
        setBusy(true);
        try {
          const next = await request('/state');
          setState(next);
          setError('');
        } catch (err) {
          setError(err?.message ?? String(err));
        } finally {
          setBusy(false);
        }
      }, []);

      // 收盘摘要：读 /summary，面板上直接看、直接改（写入走 writeSummary 的句子校验）。
      const loadSummary = useCallback(async () => {
        try {
          setSummary(await request('/summary'));
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      }, []);


      // 结构体检（frontmatter / type / tags / 时间）走 /lint，和内容层面的 /review 分两次拉。
      const loadLint = useCallback(async () => {
        try {
          setLint(await request('/lint'));
        } catch (err) {
          setError(err?.message ?? String(err));
        }
      }, []);

      useEffect(() => {
        if (!isOpen) return undefined;
        load();
        loadSummary();
        loadLint();
        const onVisible = () => {
          if (document.visibilityState === 'visible' && open) load();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
      }, [isOpen, load, loadSummary, loadLint]);

      useEffect(() => {
        if (!isOpen) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [isOpen]);

      // 250–300ms 防抖：边打字边搜会把每次按键都变成一次全库扫描。
      useEffect(() => {
        const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300);
        return () => clearTimeout(timer);
      }, [query]);

      const loadReview = useCallback(async () => {
        setBusy(true);
        try {
          setReview(await request('/review'));
          setError('');
        } catch (err) {
          setError(err?.message ?? String(err));
        } finally {
          setBusy(false);
        }
      }, []);

      // 手动保存收盘：每行一句，句子数/长度由服务端校验，不合格会红字提示。
      const saveSummary = useCallback(async () => {
        if (summaryDraft === null) return;
        const sentences = summaryDraft.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        setBusy(true);
        try {
          const saved = await request('/summary', { method: 'POST', body: JSON.stringify({ sentences }) });
          setSummary(saved);
          setSummaryDraft(null);
          flashReview('收盘已保存');
        } catch (err) {
          flashReview(`保存失败：${err?.message ?? String(err)}`);
        } finally {
          setBusy(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [summaryDraft]);

      // 体检单也可能被别处改掉（工具调用、另一个班次、收盘任务），
      // 打开「体检」时每 12 秒静默拉一遍，看到的就是最新单子。
      // 体检「可以合并」的一键合并：留一条，另一条标 superseded + 归档（不删文件）。
      const mergeReview = useCallback(async (keepId, dropId) => {
        setBusy(true);
        try {
          const result = await request('/review/merge', {
            method: 'POST',
            body: JSON.stringify({ keep: keepId, drop: dropId }),
          });
          flashReview(`已合并：留「${shortTitle(result.kept?.title ?? keepId)}」，废弃并归档「${shortTitle(result.dropped?.title ?? dropId)}」`);
          await Promise.all([loadReview(), load()]);
        } catch (err) {
          flashReview(`合并失败：${err?.message ?? String(err)}`);
        } finally {
          setBusy(false);
        }
      }, [loadReview, load]);

      // 两条其实不是一件事：都留着（各自标 kept 退出合并单），跟「忽略」同一个地方记录，能恢复。
      const keepBoth = useCallback(
        async (item) => {
          const left = item.suggest?.keep?.id;
          const right = item.suggest?.drop?.id;
          if (!left || !right) return;
          setBusy(true);
          try {
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id: left, action: 'kept' }) });
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id: right, action: 'kept' }) });
            flashReview('两条都留着，这组不再出现在合并单子里（「已保留」里能恢复）');
            await Promise.all([loadReview(), load()]);
          } catch (err) {
            flashReview(`留两条失败：${err?.message ?? String(err)}`);
          } finally {
            setBusy(false);
          }
        },
        [loadReview, load],
      );

      // 结构体检的「修」：只修文件本身（挪目录、补 frontmatter、清脏字段），不动内容。
      // 结构体检的「忽略」：人明确说「别管这条」，记进 review-ignored.json，之后不再列出。
      const ignoreLint = useCallback(
        async (id) => {
          setBusy(true);
          try {
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id, action: 'ignored' }) });
            flashReview('已忽略：结构体检不再列它（清 .dsh-memory/review-ignored.json 可恢复）');
            await loadLint();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [loadLint],
      );

      const fixLint = useCallback(
        async (id, code) => {
          setBusy(true);
          try {
            const result = await request('/lint/fix', { method: 'POST', body: JSON.stringify({ id, code }) });
            flashReview(`已修：${result.action ?? code}`);
            await Promise.all([loadLint(), load()]);
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [load, loadLint],
      );

      const silentRefreshReview = useCallback(async () => {
        try {
          setReview(await request('/review'));
        } catch {
          /* 静默失败：不弹错，等下一次 */
        }
        try {
          setLint(await request('/lint'));
        } catch {
          /* 静默失败 */
        }
      }, []);

      useEffect(() => {
        if (!isOpen || view !== 'review') return undefined;
        const timer = setInterval(() => {
          void silentRefreshReview();
        }, 12000);
        return () => clearInterval(timer);
      }, [isOpen, view, silentRefreshReview]);

      // 改完状态要连同当前视图一起刷新：体检页看的是 review，只刷 state 会「点了没反应」。
      const refresh = useCallback(
        async (targetView = view) => {
          await load();
          await loadLint();
          if (targetView === 'review') await loadReview();
        },
        [load, loadReview, loadLint, view],
      );

      // 右上角 ↻：不管在哪一页都重拉数据，并给一句「已刷新」回执——否则数据没变时看起来像点坏了。
      const reloadCurrent = useCallback(async () => {
        await refresh();
        setRefreshedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      }, [refresh]);

      // 出处回溯：翻会话存档找「这条记忆是哪次对话说的」。只给候选，人点了才写。
      const findEvidenceFor = useCallback(async (id) => {
        setEvidenceBusy(true);
        setEvidenceNote('正在翻会话存档……');
        try {
          const res = await request(`/evidence?id=${encodeURIComponent(id)}`);
          const candidates = res?.candidates ?? [];
          setEvidenceList(candidates);
          setEvidenceNote(candidates.length ? '' : '没找到：标题里的词，在用户说过的话里没同时出现过两次。');
        } catch (err) {
          setEvidenceList([]);
          setEvidenceNote(`找失败：${err?.message ?? err}`);
        } finally {
          setEvidenceBusy(false);
        }
      }, []);

      const writeEvidence = useCallback(
        async (text) => {
          if (!detail?.id) return;
          try {
            await request('/evidence', { method: 'POST', body: JSON.stringify({ id: detail.id, evidence: text }) });
            setEvidenceList(null);
            setEvidenceNote(text ? '已写进 frontmatter。' : '已清空出处。');
            await refresh();
            const found = await request(`/memory?id=${encodeURIComponent(detail.id)}`);
            setDetail(found);
          } catch (err) {
            setEvidenceNote(`写失败：${err?.message ?? err}`);
          }
        },
        [detail, refresh],
      );

      const applyEvidence = useCallback(
        (candidate) => {
          const day = String(candidate?.at ?? '').slice(0, 10);
          const session = String(candidate?.sessionId ?? '').replace(/^session-/, '').slice(0, 8);
          const quote = String(candidate?.quote ?? '').replace(/\s+/g, ' ').slice(0, 60);
          return writeEvidence(`${day} 会话 ${session}：「${quote}」`);
        },
        [writeEvidence],
      );

      const loadRelated = useCallback(async (id) => {
        try {
          const res = await request(`/related?id=${encodeURIComponent(id)}`);
          setRelated(res?.related ?? []);
        } catch {
          setRelated([]);
        }
      }, []);

      // 保存编辑：只发改过的字段，标题空着就别动。
      const saveEdit = useCallback(async () => {
        if (!detail || !editing) return;
        setBusy(true);
        try {
          const payload = { id: detail.id };
          if (editing.title.trim() && editing.title !== detail.title) payload.title = editing.title.trim();
          payload.tags = editing.tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter(Boolean);
          if (String(editing.importance).trim() !== '') payload.importance = Number(editing.importance);
          if (editing.content.trim() && editing.content !== detail.text) payload.content = editing.content;
          await request('/update', { method: 'POST', body: JSON.stringify(payload) });
          setEditing(null);
          await refresh();
          const found = await request(`/memory?id=${encodeURIComponent(detail.id)}`);
          setDetail(found);
        } catch (err) {
          setError(`保存失败：${err?.message ?? String(err)}`);
        } finally {
          setBusy(false);
        }
      }, [detail, editing, refresh]);

      // 归档 = 移到 Archive/（不删文件、随时能恢复），先点一下再点一下确认。
      const doDelete = useCallback(async () => {
        if (!detail) return;
        setBusy(true);
        try {
          await request('/delete', { method: 'POST', body: JSON.stringify({ id: detail.id, confirm: true }) });
          setConfirmDelete(false);
          setDetail(null);
          await refresh();
        } catch (err) {
          setError(`归档失败：${err?.message ?? String(err)}`);
        } finally {
          setBusy(false);
        }
      }, [detail, refresh]);
      // 合并单子里的两条没有 id（点不进去），单独做一个对比视图：左右并排看全文、选留哪边。
      const [compare, setCompare] = useState(null);
      const openCompare = async (item) => {
        const left = item.suggest?.keep ?? item.a;
        const right = item.suggest?.drop ?? item.b;
        if (!left?.id || !right?.id) {
          flashReview('这组没给建议保留哪边，先自己看');
          return;
        }
        setDetail(null);
        setCompare({ left: null, right: null, loading: true, error: '' });
        try {
          const [leftText, rightText] = await Promise.all([
            request(`/memory?id=${encodeURIComponent(left.id)}`),
            request(`/memory?id=${encodeURIComponent(right.id)}`),
          ]);
          setCompare((prev) => (prev ? { ...prev, left: leftText, right: rightText, loading: false } : prev));
        } catch (err) {
          setCompare((prev) => (prev ? { ...prev, loading: false, error: err?.message ?? String(err) } : prev));
        }
      };

      const openMemory = useCallback(async (id) => {
        setBusy(true);
        try {
          const found = await request(`/memory?id=${encodeURIComponent(id)}`);
          setDetail(found);
          setError('');
          setConfirmDelete(false);
          void loadRelated(found.id);
        } catch (err) {
          setDetail(null);
          setError(`打开失败：${err?.message ?? String(err)}。索引可能过期，点右上角 ↻ 刷新再来。`);
        } finally {
          setBusy(false);
        }
      }, [loadRelated]);

      // 星图里点「在面板里打开」：面板从别处打开并跳到那条详情
      useEffect(() => {
        if (!panelRequest?.id) return;
        setOpen(true);
        setView('pages');
        void openMemory(panelRequest.id);
      }, [panelRequest, openMemory]);

      const supersede = useCallback(
        async (id) => {
          setBusy(true);
          try {
            await request('/supersede', { method: 'POST', body: JSON.stringify({ id }) });
            flashReview('已标为废弃：文件保留，L0/L1 都不再带它');
            setDetail(null);
            await refresh();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [refresh],
      );

      // 状态是「人给的章」：verified 才能进 L0，disputed 不进 L0/L1。
      const setStatus = useCallback(
        async (id, status) => {
          setBusy(true);
          try {
            await request('/status', { method: 'POST', body: JSON.stringify({ id, status }) });
            flashReview(STATUS_NOTE[status] ?? `已改为 ${status}`);
            setDetail(null);
            await refresh();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [refresh],
      );

      // 确认（verified）与「每轮都带」（pinned）是两件事：常用但不必每轮看的记忆到这里就够。
      const setPinned = useCallback(
        async (id, pinned) => {
          setBusy(true);
          try {
            await request('/pin', { method: 'POST', body: JSON.stringify({ id, pinned }) });
            setDetail(await request(`/memory?id=${encodeURIComponent(id)}`));
            await load();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [load],
      );

      const ignoreReview = useCallback(
        async (id) => {
          setBusy(true);
          try {
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id }) });
            flashReview('已忽略：清掉 .dsh-memory/review-ignored.json 会重新出现');
            await loadReview();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [loadReview],
      );

      // 照体检单上的建议处理一条：先看建议是什么，再决定要不要点。
      // 工具侧只做可逆动作（不删文件、decision/preference 直接拒绝、每条留一行流水）。
      const tendItem = useCallback(
        async (id) => {
          setBusy(true);
          setReviewNote('按建议处理中…');
          try {
            const result = await request('/tend', {
              method: 'POST',
              body: JSON.stringify({ items: [{ id }], dryRun: false }),
            });
            const done = result.applied?.[0];
            const skipped = result.skipped?.[0];
            setReviewNote(
              done
                ? `已处理：${done.action}（${done.before} → ${done.after}），流水记了 ${result.logged ?? 0} 行`
                : `没处理：${skipped?.reason ?? '这条的建议是「不动」'}`,
            );
            await loadReview();
            await load();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [load, loadReview],
      );

      // 「留着」「30 天后过期」要真的把条目移出体检单：
      // 光改 status/expires 改不动那几组的判据（noEvidence 看 evidence、unused 看 candidate），
      // 所以这两个动作 = 改文件 + 记一笔 kept。记成 kept 后还能在「已保留」里恢复。
      const keepInReview = useCallback(
        async (id) => {
          setBusy(true);
          try {
            await request('/status', { method: 'POST', body: JSON.stringify({ id, status: 'verified' }) });
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id, action: 'kept' }) });
            setReviewNote('已留着：从体检单移到「已保留」，L1 按线索仍能找到');
            await loadReview();
            await load();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [load, loadReview],
      );

      // 手动重跑收盘：只在「上次失败」时出现（POST /digest/run）
      const runDigest = useCallback(async () => {
        setBusy(true);
        setError('');
        try {
          const result = await request('/digest/run', { method: 'POST', body: JSON.stringify({}) });
          if (result?.result?.skipped) setReviewNote('今天的收盘已经写过了，跳过');
          else setReviewNote('收盘重跑完成：摘要写进 Daily/');
          await load();
        } catch (err) {
          setError(`重跑失败：` + (err?.message ?? String(err)));
        } finally {
          setBusy(false);
        }
      }, [load]);

      const expireInReview = useCallback(
        async (id, days = 30) => {
          setBusy(true);
          try {
            const at = new Date();
            at.setDate(at.getDate() + days);
            const stamp = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
            await request('/expire', { method: 'POST', body: JSON.stringify({ id, expires: stamp }) });
            await request('/review/ignore', { method: 'POST', body: JSON.stringify({ id, action: 'kept' }) });
            setReviewNote(`已设 ${stamp} 过期：到期后不进 L1，到期会在体检单里单列`);
            await loadReview();
            await load();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [load, loadReview],
      );

      // 复制正文：详情页最常用的动作（发给别人 / 记到别处）
      const copyText = useCallback(async () => {
        try {
          await navigator.clipboard.writeText(String(detail?.text ?? ''));
          setCopyHint('已复制');
          setTimeout(() => setCopyHint(''), 1500);
        } catch (err) {
          setError(err?.message ?? `复制失败：${String(err)}`);
        }
      }, [detail]);

      // 到期日按本地日期算：设 30 天，就是 30 天后那天的 00:00 起不进 L1。
      const setExpiry = useCallback(
        async (id, days) => {
          setBusy(true);
          try {
            const target = new Date();
            target.setDate(target.getDate() + days);
            const stamp = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(
              target.getDate(),
            ).padStart(2, '0')}`;
            await request('/expire', { method: 'POST', body: JSON.stringify({ id, expires: stamp }) });
            flashReview(`已设 ${stamp} 过期：之后不进 L1，体检单里单列`);
            setDetail(null);
            await refresh();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [refresh],
      );

      const unignoreReview = useCallback(
        async (id) => {
          setBusy(true);
          try {
            await request('/review/unignore', { method: 'POST', body: JSON.stringify({ id }) });
            flashReview('已恢复显示');
            await loadReview();
          } catch (err) {
            setError(err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
        [loadReview],
      );
      // ===== hooks 区结束：下面只写渲染与动作，不要再出现 useState / useEffect / useCallback =====

      // 体检每条给几个出口：留着（确认）、30 天后再说、废弃、忽略。
      // 「小用但没到废弃」= 设为已确认（不进 L0，L1 按线索还能找到）；
      // 「暂时有用」= 30 天后过期（到期自动不进 L1，到那时再决定）。
      const reviewRow = (item, key) => {
        const action = (label, onClick, { tone = 'normal', title = '' } = {}) =>
          h(
            'button',
            {
              type: 'button',
              // color 显式给：<button> 不继承父级颜色，undefined 会退回 UA 的黑色，深色面板上就看不清了。
              style: { ...S.action, marginTop: 0, marginLeft: '6px', color: tone === 'faint' ? T.faint : T.text },
              title,
              disabled: busy,
              onClick,
            },
            label,
          );
        return h(
          'div',
          { key, style: { ...S.row, flexWrap: 'wrap' } },
          h(
            'span',
            { style: S.tag },
            item.fromIgnored
              ? item.action === 'kept'
                ? '已保留'
                : '已忽略'
              : item.type
                ? typeLabel(item.type)
                : '可合并',
          ),
          h(
            'span',
            {
              style: { ...S.rowTitle, cursor: item.id ? 'pointer' : 'default' },
              title: item.id ? '点开看全文和出处' : '',
              // 体检里点得开才有用：这条本来就没写出处，详情页里能直接「找出处」。
              onClick: item.id ? () => openMemory(item.id) : undefined,
            },
            item.title ?? `${item.a?.title ?? ''} ／ ${item.b?.title ?? ''}`,
          ),
          item.why ? h('div', { style: S.reviewWhy }, item.why) : null,
          item.suggest && item.suggest.action && item.suggest.action !== 'none'
            ? h('div', { style: S.reviewWhy }, `建议：${SUGGEST_LABEL[item.suggest.action] ?? item.suggest.action}${item.suggest.drop ? `（并掉「${item.suggest.drop.title}」）` : ''}${item.suggest.reason ? `——${item.suggest.reason}` : ''}`)
            : null,
          item.id
            ? h(
                'div',
                { style: S.reviewActions },
                item.fromIgnored
                  ? action('恢复显示', () => unignoreReview(item.id))
                  : action('留着（设为已确认）', () => keepInReview(item.id), {
                      title: '进 verified：不占每轮预算，L1 按线索还能找到；同时从体检单移走',
                    }),
                item.fromIgnored
                  ? null
                  : item.suggest && item.suggest.action && item.suggest.action !== 'none'
                    ? action('照建议处理', () => tendItem(item.id), { title: '按体检单给的建议执行：只做可逆动作、不删文件、每条件一行流水' })
                    : null,
                item.fromIgnored
                  ? null
                  : action('30 天后过期', () => expireInReview(item.id, 30), {
                      title: '暂时有用：到期后不再进 L1，同时从体检单移走',
                    }),
                item.fromIgnored
                  ? null
                  : action('标为已废弃', () => setStatus(item.id, 'superseded')),
                item.fromIgnored
                  ? null
                  : action('忽略', () => ignoreReview(item.id), { tone: 'faint' }),
              )
            : null,
          item.suggest && item.suggest.keep && item.suggest.drop
            ? h(
                'div',
                { style: S.reviewActions },
                action('对比两条', () => openCompare(item), {
                  title: '左右并排看两条全文，再决定留哪条',
                }),
                item.suggest.action === 'merge'
                  ? action('保留这条，废弃另一条', () => mergeReview(item.suggest.keep.id, item.suggest.drop.id), {
                      title: '内容多的那条留着；另一条标为已废弃，并归档到 Archive/（能恢复）',
                    })
                  : null,
                item.suggest.action === 'merge'
                  ? action('反过来：留另一条', () => mergeReview(item.suggest.drop.id, item.suggest.keep.id), {
                      title: '反向合并：以另一条为准',
                    })
                  : null,
                action('都留着（不是重复）', () => keepBoth(item), {
                  title: '两条都保留，这组从合并单子里移走（记在「已保留」，能恢复）',
                  tone: item.suggest.action === 'merge' ? 'normal' : 'faint',
                }),
              )
            : null,
        );
      };

      const REVIEW_FOLD_AT = 5;
      const reviewGroup = (label, items, keyPrefix) => {
        const foldable = items.length > REVIEW_FOLD_AT;
        const explicit = Object.prototype.hasOwnProperty.call(foldedReviewGroups, keyPrefix)
          ? foldedReviewGroups[keyPrefix]
          : null;
        const folded = explicit === null ? foldable : explicit;
        const toggle = () =>
          setFoldedReviewGroups((prev) => ({
            ...prev,
            [keyPrefix]: !(Object.prototype.hasOwnProperty.call(prev, keyPrefix) ? prev[keyPrefix] : foldable),
          }));
        const header = h(
          foldable ? 'button' : 'div',
          {
            type: foldable ? 'button' : undefined,
            style: foldable ? { ...S.reviewSectionHeader, cursor: 'pointer' } : S.reviewSectionHeader,
            onClick: foldable ? toggle : undefined,
            'aria-expanded': foldable ? !folded : undefined,
          },
          h(
            'span',
            { style: S.reviewSectionTitle },
            label,
            h('span', { style: S.reviewSectionCount }, `${items.length} 条`),
          ),
          foldable ? h('span', { style: S.reviewFoldHint }, folded ? '展开 ▸' : '折叠 ▾') : null,
        );
        return h(
          'div',
          { key: keyPrefix, style: S.reviewSection },
          header,
          folded
            ? null
            : items.length
              ? items.map((item, index) => reviewRow(item, `${keyPrefix}-${index}`))
              : h('div', { style: S.empty }, '没有'),
        );
      };

      const strayNote = lint?.strayFiles?.length
        ? h('div', { style: S.strayNote }, '库根目录还有 ' + lint.strayFiles.length + ' 个 md 没被当成记忆（随手放的笔记 / 拷进来的报告）：' + lint.strayFiles.join('、'))
        : null;
      const preflight = lint?.preflight;
      const pinnedExit = preflight?.pinnedWouldExitL0 ?? [];
      const preflightBanner = preflight
        ? h(
            'div',
            { style: S.reviewWhy },
            `迁移预检（只读）：旧格式 ${preflight.totalLegacy ?? 0} 条 / 旧 active ${preflight.legacyActive ?? 0} 条；` +
              `会变 candidate ${preflight.wouldBeCandidate ?? 0} 条 / unknown ${preflight.wouldBeUnknown ?? 0} 条（active 无 evidence ${preflight.activeWithoutEvidence ?? 0} 条）；` +
              `会退出 L0 ${(preflight.exits?.l0 ?? []).length} / 近期块 ${(preflight.exits?.recent ?? []).length} / L1 ${(preflight.exits?.l1 ?? []).length} 条` +
              (pinnedExit.length
                ? `；⚠ pinned 且会退出 L0：${pinnedExit.map((item) => `${item.title}（${item.id}）`).join('、')}`
                : '；pinned 且会退出 L0：无'),
          )
        : null;
      const lintSummary = lint
        ? h(
            'div',
            { style: S.section },
            h(
              'div',
              { style: S.sectionTitle },
              `结构：扫了 ${lint.scanned ?? 0} 条，${lint.flagged ?? 0} 条写得不对（错 ${lint.counts?.error ?? 0} / 警 ${lint.counts?.warning ?? 0}）`,
            ),
            h(
              'div',
              { style: S.reviewWhy },
              '只看文件本身：frontmatter 缺字段、type / status 不认识、tags 脏、正文空、时间倒挂。不改任何文件。',
            ),
            (lint.rows ?? []).slice(0, lintLimit).map((row, index) =>
              h(
                'div',
                { key: `lint-${index}`, style: { ...S.reviewItem, marginTop: index === 0 ? 8 : 6 } },
                h('div', { style: S.reviewTitle }, `${row.level === 'error' ? '错' : row.level === 'warning' ? '警' : '提示'} · ${row.title}`),
                h(
                  'div',
                  { style: S.reviewWhy },
                  (row.problems ?? []).map((item, pIndex) =>
                    h(
                      'div',
                      { key: `p-${pIndex}`, style: { marginTop: pIndex === 0 ? 0 : 3 } },
                      `${item.message}（${item.fix ?? '—'}）`,
                      (lint.fixable ?? []).includes(item.code)
                        ? h(
                            'button',
                            {
                              type: 'button',
                              style: { ...S.action, marginTop: 4, marginLeft: 0, color: T.text },
                              onClick: () => fixLint(row.id, item.code),
                            },
                            `修：${item.fix ?? item.code}`,
                          )
                        : null,
                    ),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...S.action, marginTop: 0, color: T.text },
                      onClick: () => openMemory(row.id),
                    },
                    '打开这条',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...S.action, marginTop: 0, color: T.dim },
                      onClick: () => ignoreLint(row.id),
                    },
                    '忽略这条',
                  ),
                ),
              ),
            ),
            (lint.rows ?? []).length > lintLimit
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: { ...S.action, marginTop: 8, color: T.text },
                    onClick: () => setLintLimit(lintLimit + 12),
                  },
                  `显示更多（还有 ${(lint.rows ?? []).length - lintLimit} 条）`,
                )
              : null,
          )
        : null;

      const reviewView = review
        ? h(
            'div',
            null,
            preflightBanner,
            strayNote,
            lintSummary,
            h(
              'div',
              { style: S.section },
              h(
                'div',
                { style: S.sectionTitle },
                `体检：扫了 ${review.scanned ?? 0} 条，待处理 ${
                  (review.counts?.stale ?? 0) +
                    (review.counts?.unused ?? 0) +
                    (review.counts?.merge ?? 0) +
                    (review.counts?.noEvidence ?? 0) +
                    (review.counts?.expired ?? 0)
                } 条`,
              ),
              h(
                'div',
                { style: S.reviewWhy },
                '只出单子，不自动改。「忽略」记在 .dsh-memory/review-ignored.json，清掉就能重新出现。',
              ),
              h(
                'div',
                { style: S.reviewWhy },
                '「可能没用」只列待确认的候选：点「留着」确认过的、或设了过期日的，会从这张单子上消失。',
              ),
              reviewNote ? h('div', { style: { ...S.reviewWhy, color: T.accent } }, reviewNote) : null,
              error ? h('div', { style: { ...S.reviewWhy, color: T.danger } }, error) : null,
            ),
            reviewGroup('疑似过时', review.stale ?? [], 'stale'),
            reviewGroup('可能没用', review.unused ?? [], 'unused'),
            reviewGroup('已确认没写出处', review.noEvidence ?? [], 'noev'),
            reviewGroup('已过期', review.expired ?? [], 'expired'),
            reviewGroup('可以合并', review.merge ?? [], 'merge'),
            reviewGroup(
              '已保留（不再提示）',
              (review.ignoredEntries ?? [])
                .filter((entry) => entry.action === 'kept')
                .map((entry) => ({
                  ...entry,
                  fromIgnored: true,
                  why: '你点过「留着」「30 天后过期」或「都留着」，从体检单里移走了；点「恢复显示」可以重新列出',
                })),
              'kept',
            ),
            reviewGroup(
              '已忽略',
              (review.ignoredEntries ?? [])
                .filter((entry) => entry.action !== 'kept')
                .map((entry) => ({
                  ...entry,
                  fromIgnored: true,
                  why: '你点过「忽略」，只是从体检单里隐藏，不改记忆本身的确认状态；点「恢复显示」可以重新列出',
                })),
              'ignored',
            ),
          )
        : h('div', { style: S.empty }, busy ? '读体检单…' : '还没有体检数据，点上面的 ↻ 刷新');

      if (!isOpen) return null;
      const lastInject = state?.lastInject ?? null;
      const entries = state?.index?.entries ?? [];
      const recent = [...entries]
        .filter((entry) => entry.updated)
        .sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
        .slice(0, 5);
      const budget = state?.budget ?? lastInject?.chars?.budget ?? 4000;
      const digest = state?.digest ?? null;
      const today = state?.today ?? { date: '', lines: [] };

      const l0 = lastInject?.l0 ?? [];
      const l1 = lastInject?.l1 ?? [];
      const recentInjected = Array.isArray(lastInject?.recent) ? lastInject.recent : null;
      const l0Chars = lastInject?.chars?.l0 ?? 0;
      const recentChars = lastInject?.chars?.recent ?? 0;
      const l1Chars = lastInject?.chars?.l1 ?? 0;
      const statusCounts = entries.reduce((acc, entry) => {
        const key = entry.status ?? 'verified';
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {});
      const usedChars = l0Chars + recentChars + l1Chars;
      const usedPct = budget ? Math.min(100, Math.round((usedChars / budget) * 100)) : 0;

      const statusEntries = statusView
        ? entries.filter((entry) => (entry.status ?? 'verified') === statusView)
        : [];

      // 详情卡片：单独抽出来，「全部」页要把它放在右栏，其它页还是在正文里铺开。
      const compareCard = compare
        ? h(
            'div',
            {
              style: {
                position: 'fixed',
                inset: 0,
                zIndex: 60,
                background: 'rgba(0,0,0,0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
              },
              onClick: (event) => {
                if (event.target === event.currentTarget) setCompare(null);
              },
            },
            h(
              'div',
              {
                style: {
                  width: 'min(940px, 94vw)',
                  maxHeight: '88vh',
                  overflow: 'auto',
                  background: T.panel,
                  border: `1px solid ${T.border}`,
                  borderRadius: '10px',
                  padding: '14px 16px',
                  boxShadow: '0 20px 60px rgba(0,0,0,0.55)',
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: '8px' } },
                h('div', { style: S.detailTitle }, '对比两条'),
                h(
                  'span',
                  { style: { color: T.faint, fontSize: 11 } },
                  compare.loading ? '读全文…' : compare.error ? '出错了' : '留一条，另一条标废弃并归档',
                ),
                h('span', { style: { flex: 1 } }),
                h(
                  'button',
                  { type: 'button', style: { ...S.action, marginTop: 0, color: T.faint }, onClick: () => setCompare(null) },
                  '关闭',
                ),
              ),
              compare.error ? h('div', { style: { ...S.reviewWhy, color: T.danger } }, compare.error) : null,
              compare.left && compare.right
                ? h(
                    'div',
                    { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '10px' } },
                    [
                      ['左边', compare.left, compare.right],
                      ['右边', compare.right, compare.left],
                    ].map(([label, memory, other]) =>
                      h(
                        'div',
                        {
                          key: label,
                          style: {
                            border: `1px solid ${T.divider}`,
                            borderRadius: '8px',
                            padding: '10px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                            minWidth: 0,
                          },
                        },
                        h(
                          'div',
                          { style: { fontSize: '11px', color: T.faint } },
                          `${label} · ${typeLabel(memory.type)} · ${STATUS_LABEL[memory.status] ?? memory.status} · 更新 ${memory.updated || '—'}`,
                        ),
                        h('div', { style: S.detailTitle }, memory.title),
                        h('pre', { style: { ...S.pre, maxHeight: '46vh', overflow: 'auto' } }, memory.text),
                        h(
                          'button',
                          {
                            type: 'button',
                            style: { ...S.action, marginTop: 0, alignSelf: 'flex-start' },
                            onClick: () => mergeReview(memory.id, other.id).then(() => setCompare(null)),
                          },
                          `保留${label}这条`,
                        ),
                      ),
                    ),
                  )
                : h('div', { style: S.empty }, '正在读两条全文…'),
            ),
          )
        : null;

      const detailCard = detail
              ? h(
                  'div',
                  null,
                  h('div', { style: S.detailTitle }, detail.title),
                  h(
                    'div',
                    { style: S.detailMeta },
                    `${typeLabel(detail.type)} · ${STATUS_LABEL[detail.status] ?? detail.status} · 更新 ${detail.updated || '—'}` +
                      (detail.expires ? ` · 过期 ${detail.expires}` : '') +
                      ` · 读过 ${detail.reads ?? 0} 次`,
                  ),
                  detail.evidence
                    ? h('div', { style: S.detailMeta }, `出处：${detail.evidence}`)
                    : null,
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 } },
                    h(
                      'button',
                      { type: 'button', style: S.action, onClick: () => findEvidenceFor(detail.id), disabled: evidenceBusy },
                      evidenceBusy ? '翻会话中…' : '找出处（翻会话存档）',
                    ),
                    detail.evidence
                      ? h('button', { type: 'button', style: S.action, onClick: () => writeEvidence(''), disabled: busy }, '清空出处')
                      : null,
                    evidenceNote ? h('span', { style: { fontSize: 11, color: T.faint } }, evidenceNote) : null,
                  ),
                  evidenceList && evidenceList.length
                    ? h(
                        'div',
                        { style: { marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 } },
                        evidenceList.map((candidate) =>
                          h(
                            'div',
                            {
                              key: `${candidate.sessionId}-${candidate.at}`,
                              // 用 div 不用 button：button 有固定行高，长原话换行会溢出到正文上（叠字）。
                              style: {
                                padding: '5px 8px',
                                borderRadius: 6,
                                cursor: 'pointer',
                                fontSize: 12,
                                lineHeight: 1.55,
                                whiteSpace: 'normal',
                                wordBreak: 'break-word',
                                color: T.text,
                                background: 'rgba(255,255,255,0.05)',
                                border: `1px solid ${T.border}`,
                              },
                              title: '点这条就把它写成这条记忆的出处',
                              onClick: () => applyEvidence(candidate),
                            },
                            `${String(candidate.at).slice(0, 10)} · ${String(candidate.quote).slice(0, 70)}`,
                          ),
                        ),
                      )
                    : null,
                  h('pre', { style: S.pre }, detail.text),
                  editing
                    ? h(
                        'div',
                        { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' } },
                        h('input', { style: S.input, value: editing.title, onChange: (event) => setEditing({ ...editing, title: event.target.value }) }),
                        h('textarea', {
                          style: { ...S.input, height: 'auto', minHeight: '130px', padding: '8px 9px', lineHeight: 1.6 },
                          value: editing.content,
                          onChange: (event) => setEditing({ ...editing, content: event.target.value }),
                        }),
                        h('input', { style: S.input, value: editing.tags, placeholder: '标签，空格或逗号分隔', onChange: (event) => setEditing({ ...editing, tags: event.target.value }) }),
                        h('input', { style: S.input, value: editing.importance, placeholder: '重要度 0–100', onChange: (event) => setEditing({ ...editing, importance: event.target.value }) }),
                        h(
                          'div',
                          null,
                          h('button', { type: 'button', style: S.action, onClick: saveEdit, disabled: busy }, '保存'),
                          h('button', { type: 'button', style: { ...S.action, color: T.faint, marginLeft: '8px' }, onClick: () => setEditing(null) }, '取消'),
                        ),
                      )
                    : null,
                  related.length
                    ? h(
                        'div',
                        { style: { ...S.detailMeta, marginTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } },
                        '关联：',
                        related.map((item) =>
                          h(
                            'button',
                            {
                              key: item.id,
                              type: 'button',
                              style: { ...S.action, marginTop: 0, height: '22px', padding: '0 8px', fontSize: '11px' },
                              title: item.kind,
                              onClick: () => openMemory(item.id),
                            },
                            item.title,
                          ),
                        ),
                      )
                    : null,
                  h(
                    'div',
                    null,
                    h(
                      'button',
                      {
                        type: 'button',
                        style: S.action,
                        title: '确认为真（人给的章）：L1 按线索能检索到；要每轮都带，再点「每轮都带（进 L0）」',
                        onClick: () => setStatus(detail.id, 'verified'),
                        disabled: busy || detail.status === 'verified',
                      },
                      detail.status === 'verified' ? '已确认' : '设为已确认',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...S.action, marginLeft: '8px', color: detail.pinned ? T.accent : T.dim },
                        title:
                          '每轮都带（只对「已确认 + 决策/偏好」生效）。不进 L0 的记忆仍会被 L1 按线索检索到。',
                        onClick: () => setPinned(detail.id, !detail.pinned),
                        disabled: busy,
                      },
                      detail.pinned ? '取消每轮注入' : '每轮都带（进 L0）',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...S.action, color: T.faint, marginLeft: '8px' },
                        title: '有争议：不进 L0/L1，等核对',
                        onClick: () => setStatus(detail.id, 'disputed'),
                        disabled: busy || detail.status === 'disputed',
                      },
                      detail.status === 'disputed' ? '有争议' : '标为有争议',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: S.action,
                        title: '只改 frontmatter 的 status 字段，文件保留',
                        onClick: () => supersede(detail.id),
                        disabled: busy || detail.status === 'superseded',
                      },
                      detail.status === 'superseded' ? '已废弃' : '标为已废弃',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...S.action, color: T.faint, marginLeft: '8px' },
                        title: '关掉这个面板，在左栏「记忆星图」里把它点亮',
                        onClick: () => {
                          if (detail?.id) requestGraphFocus(detail.id);
                          setOpen(false);
                        },
                      },
                      '在图里高亮',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...S.action, color: T.faint, marginLeft: '8px' },
                        title: '把这条的正文复制到剪贴板',
                        onClick: copyText,
                      },
                      copyHint || '复制正文',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        style: { ...S.action, color: T.dim, marginLeft: '8px' },
                        onClick: () => {
                          setEditing({
                            title: detail.title ?? '',
                            content: detail.text ?? '',
                            tags: (detail.tags ?? []).join(' '),
                            importance: String(detail.importance ?? ''),
                          });
                        },
                      },
                      '编辑',
                    ),
                    confirmDelete
                      ? h(
                          'button',
                          { type: 'button', style: { ...S.action, color: T.danger, marginLeft: '8px' }, onClick: doDelete, disabled: busy },
                          '确认归档（移到 Archive，可恢复）',
                        )
                      : h(
                          'button',
                          { type: 'button', style: { ...S.action, color: T.faint, marginLeft: '8px' }, onClick: () => setConfirmDelete(true) },
                          '归档',
                        ),
                    h(
                      'button',
                      { type: 'button', style: { ...S.action, color: T.faint, marginLeft: '8px' }, onClick: () => setDetail(null) },
                      '返回',
                    ),
                  ),
                )
        : null;




      // 「全部」页：搜索（防抖后）+ 排序 + 分页，一页 20 条。数据来自索引，不读文件。
      const PAGE_SIZE = 20;
      const loweredQuery = debouncedQuery.toLowerCase();
      const pagesEntries = entries
        .filter((entry) => {
          if (!loweredQuery) return true;
          const hay = `${entry.title ?? ''} ${(entry.tags ?? []).join(' ')}`.toLowerCase();
          return hay.includes(loweredQuery);
        })
        .slice();
      const sorters = {
        recent: (a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')),
        oldest: (a, b) => String(a.updated ?? '').localeCompare(String(b.updated ?? '')),
        reads: (a, b) =>
          (b.reads ?? 0) - (a.reads ?? 0) || String(b.updated ?? '').localeCompare(String(a.updated ?? '')),
        expiring: (a, b) => String(a.expires || '9999-99-99').localeCompare(String(b.expires || '9999-99-99')),
      };
      pagesEntries.sort(sorters[sortBy] ?? sorters.recent);
      const pageCount = Math.max(1, Math.ceil(pagesEntries.length / PAGE_SIZE));
      const safePage = Math.min(Math.max(0, pageIndex), pageCount - 1);
      const pageEntries = pagesEntries.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

      const sortButton = (key, label) =>
        h(
          'button',
          {
            key,
            type: 'button',
            style: {
              ...S.iconButton,
              width: 'auto',
              padding: '0 6px',
              color: sortBy === key ? T.text : T.faint,
            },
            onClick: () => {
              setSortBy(key);
              setPageIndex(0);
            },
          },
          label,
        );

      const pagesList = h(
        'div',
        { style: { flex: '1 1 44%', minWidth: 0 } },
        h(
          'div',
          { style: S.overviewRow },
          h('input', {
            type: 'search',
            value: query,
            placeholder: '搜标题或标签…',
            style: {
              flex: 1,
              background: 'rgba(255,255,255,0.06)',
              border: `1px solid ${T.border}`,
              borderRadius: 6,
              color: T.text,
              padding: '6px 8px',
              fontSize: 12,
              outline: 'none',
            },
            onChange: (event) => {
              setQuery(event.target.value);
              setPageIndex(0);
            },
          }),
          h('span', { style: S.statHint }, `${pagesEntries.length} 条`),
        ),
        h('div', { style: { ...S.overviewRow, marginTop: 6 } },
          sortButton('recent', '最近更新'),
          sortButton('oldest', '最久没动'),
          sortButton('reads', '读得最多'),
          sortButton('expiring', '快过期'),
        ),
        pageEntries.length
          ? pageEntries.map((entry) =>
              h(
                'div',
                { key: entry.id, style: { ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 2 }, onClick: () => openMemory(entry.id), title: entry.title },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
                  h('span', { style: S.tag }, typeLabel(entry.type)),
                  h('span', { style: S.rowTitle }, entry.title),
                ),
                h('span', { style: S.rowMetaLine }, `${entry.reads ?? 0} 读 · ${entry.updated || '—'}`),
              ),
            )
          : h('div', { style: S.empty }, debouncedQuery ? '没搜到' : '库里还没有记忆'),
        pageCount > 1
          ? h(
              'div',
              { style: { ...S.overviewRow, marginTop: 8 } },
              h(
                'button',
                { type: 'button', style: S.iconButton, title: '上一页', disabled: safePage <= 0, onClick: () => setPageIndex(safePage - 1) },
                '‹',
              ),
              h('span', { style: S.statHint }, `第 ${safePage + 1} / ${pageCount} 页`),
              h(
                'button',
                {
                  type: 'button',
                  style: S.iconButton,
                  title: '下一页',
                  disabled: safePage >= pageCount - 1,
                  onClick: () => setPageIndex(safePage + 1),
                },
                '›',
              ),
            )
          : null,
      );

      // 左列表、右详情：点条目不再把列表顶掉，能对照着看。
      const pagesView = h(
        'div',
        { style: { display: 'flex', gap: 12, alignItems: 'flex-start' } },
        pagesList,
        h(
          'div',
          {
            style: {
              flex: '1 1 56%',
              minWidth: 0,
              maxHeight: '66vh',
              overflow: 'auto',
              borderLeft: `1px solid ${T.border}`,
              paddingLeft: 12,
            },
          },
          detailCard ?? h('div', { style: S.empty }, '点左边一条看全文'),
        ),
      );

      const row = (memory, extra) =>
        h(
          'div',
          {
            key: memory.id,
            style: { ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 2 },
            onClick: () => openMemory(memory.id),
            title: memory.title,
          },
          h('span', { style: S.tag }, `[${typeLabel(memory.type)}${memory.importance != null ? `·${memory.importance}` : ''}]`),
          h('span', { style: S.rowTitle }, memory.title),
          extra ? h('span', { style: S.rowMeta }, extra) : null,
        );

      return h(
        'div',
        { style: S.overlay, onClick: (event) => { if (event.target === event.currentTarget) setOpen(false); } },
        h(
          'div',
          { style: S.panel },
          h(
            'div',
            { style: S.header },
            h(
              'span',
              { style: S.title },
              view === 'review' ? '记忆 · 体检' : view === 'pages' ? '记忆 · 全部' : view === 'streams' ? '记忆 · 流水' : view === 'settings' ? '记忆 · 设置' : '记忆 · 这一轮带了什么',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.iconButton, width: 'auto', padding: '0 8px', color: view === 'round' ? T.text : T.faint },
                title: '这一轮带进来的记忆',
                onClick: () => setView('round'),
              },
              '这一轮',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.iconButton, width: 'auto', padding: '0 8px', color: view === 'review' ? T.text : T.faint },
                title: '体检单：过时 / 没用 / 可合并 / 没出处',
                onClick: () => {
                  setView('review');
                  loadReview();
                  loadLint();
                },
              },
              '体检',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.iconButton, width: 'auto', padding: '0 8px', color: view === 'pages' ? T.text : T.faint },
                title: '全部记忆：搜索、筛选、排序',
                onClick: () => {
                  setDetail(null);
                  setStatusView('');
                  setView('pages');
                },
              },
              '全部',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.iconButton, width: 'auto', padding: '0 8px', color: view === 'streams' ? T.text : T.faint },
                title: '流水搜索：在每天的流水和项目日志里找词',
                onClick: () => {
                  setDetail(null);
                  setStatusView('');
                  setView('streams');
                },
              },
              '流水',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...S.iconButton, width: 'auto', padding: '0 8px', color: view === 'settings' ? T.text : T.faint },
                title: '设置：L1 注入参数',
                onClick: () => {
                  setDetail(null);
                  setStatusView('');
                  setView('settings');
                },
              },
              '设置',
            ),
            h('button', { type: 'button', style: S.iconButton, title: '刷新当前页', onClick: reloadCurrent, disabled: busy }, '↻'),
            h('button', { type: 'button', style: S.iconButton, title: '关闭', onClick: () => setOpen(false) }, '×'),
          ),
          h(
            'div',
            { style: S.body },
            error ? h('div', { style: S.error }, error) : null,
            refreshedAt ? h('div', { style: { fontSize: 11, color: T.faint, marginBottom: 6 } }, `已刷新 ${refreshedAt}`) : null,
            view === 'round' && preflightBanner ? preflightBanner : null,

            !detail && view === 'round' && entries.length
              ? h(
                  'div',
                  { style: S.overview },
                  h(
                    'div',
                    { style: S.overviewRow },
                    h('span', { style: S.stat }, String(entries.length)),
                    h('span', { style: S.statHint }, '条记忆'),
                    h('span', { style: { flex: 1 } }),
                    ['verified', 'candidate', 'disputed', 'superseded'].map((status) =>
                      h(
                        'button',
                        {
                          key: status,
                          type: 'button',
                          style: {
                            ...S.statusChip,
                            cursor: 'pointer',
                            border: 'none',
                            background: statusView === status ? T.accentSoft : 'transparent',
                            borderRadius: 5,
                            padding: '2px 5px',
                          },
                          title: `点开看「${STATUS_LABEL[status]}」的 ${statusCounts[status] ?? 0} 条`,
                          onClick: () => {
                            setDetail(null);
                            setStatusView(statusView === status ? '' : status);
                          },
                        },
                        h('span', {
                          style: { ...S.dot, background: `rgba(${STATUS_COLORS[status]},0.95)` },
                        }),
                        `${STATUS_LABEL[status]} ${statusCounts[status] ?? 0}`,
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { style: S.overviewRow },
                    h('span', { style: S.statHint }, `注入 ${usedChars} / ${budget} 字`),
                    h('span', { style: { flex: 1 } }),
                    h('span', { style: S.statHint }, `${usedPct}%`),
                  ),
                  h(
                    'div',
                    { style: S.barTrack },
                    h('div', { style: { ...S.barFill, width: `${usedPct}%` } }),
                  ),
                  digest && digest.lastResult === 'failed'
                    ? h(
                        'div',
                        { style: S.digestFail },
                        h(
                          'span',
                          { style: { flex: 1 } },
                          `上次收盘没跑成${digest.lastRunAt ? `（${timeLabel(digest.lastRunAt)}）` : ''}：${digest.lastError || '原因没记下来'}`,
                        ),
                        h(
                          'button',
                          { type: 'button', style: { ...S.action, marginTop: 0, marginLeft: 0, color: T.text, flexShrink: 0 }, onClick: runDigest, disabled: busy },
                          busy ? '重跑中…' : '重跑收盘',
                        ),
                      )
                    : null,
                )
              : null,

            detail && view !== 'pages'
              ? detailCard
              : view === 'pages'
                ? pagesView
                : view === 'review'
                  ? reviewView
                : view === 'streams'
                  ? h(StreamsView, { request, setError })
                : view === 'settings'
                  ? h(SettingsView, { request, setError })
                : statusView
                  ? h(
                      'div',
                      { style: S.section },
                      h(
                        'div',
                        { style: S.sectionTitle },
                        `${STATUS_LABEL[statusView]} · ${statusEntries.length} 条`,
                        h('span', { style: { color: T.faint, fontWeight: 400 } }, '点一行看全文'),
                      ),
                      statusEntries.length
                        ? statusEntries.map((entry) =>
                            h(
                              'div',
                              {
                                key: entry.id,
                                style: S.row,
                                onClick: () => openMemory(entry.id),
                                title: entry.title,
                              },
                              h('span', { style: S.tag }, typeLabel(entry.type)),
                              h('span', { style: S.rowTitle }, entry.title),
                              h('span', { style: S.rowMeta }, timeLabel(entry.updated)),
                            ),
                          )
                        : h('div', { style: S.empty }, '没有'),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.action, marginTop: '10px', color: T.faint },
                          onClick: () => setStatusView(''),
                        },
                        '返回这一轮',
                      ),
                    )
                  : h(
                  'div',
                  null,
                  h(
                    'div',
                    { style: S.section },
                    h(
                      'div',
                      { style: S.sectionTitle },
                      `L0 ${l0.length} 条 · 全量注入`,
                      h('span', { style: { color: T.faint, fontWeight: 400 } }, `约 ${l0Chars} 字`),
                    ),
                    l0.length
                      ? l0.map((memory) => row(memory, memory.chars != null ? `${memory.chars} 字` : ''))
                      : h('div', { style: S.empty }, '这轮没有 L0（没有同时 pinned 且为 decision/preference 的条目）'),
                  ),
                  recentInjected
                    ? h(
                        'div',
                        { style: S.section },
                        h(
                          'div',
                          { style: S.sectionTitle },
                          `近期 ${recentInjected.length} 条 · 可选（最近 7 天）`,
                          h('span', { style: { color: T.faint, fontWeight: 400 } }, `约 ${recentChars} 字`),
                        ),
                        recentInjected.length
                          ? recentInjected.map((memory) =>
                              h(
                                'div',
                                { key: memory.id, style: S.row, onClick: () => openMemory(memory.id), title: memory.title },
                                h('span', { style: S.tag }, `[${typeLabel(memory.type)}]`),
                                h('span', { style: S.rowTitle }, memory.title),
                              ),
                            )
                          : h('div', { style: S.empty }, '这轮没有近期条目'),
                      )
                    : null,
                  h(
                    'div',
                    { style: S.section },
                    h(
                      'div',
                      { style: S.sectionTitle },
                      `L1 ${l1.length} 条 · 按线索检索`,
                      h('span', { style: { color: T.faint, fontWeight: 400 } }, `约 ${l1Chars} 字`),
                    ),
                    l1.length
                      ? l1.map((memory) =>
                          h(
                            'div',
                            { key: memory.id, style: S.row, onClick: () => openMemory(memory.id), title: memory.title },
                            h('span', { style: S.tag }, `[${typeLabel(memory.type)}]`),
                            h(
                              'span',
                              { style: S.rowTitle },
                              memory.title,
                              memory.matched && memory.matched.length
                                ? h('span', { style: S.hit }, `命中：${memory.matched.join('、')}`)
                                : h('span', { style: S.hit }, `命中 ${memory.hits ?? 0} 个线索`),
                            ),
                          ),
                        )
                      : h('div', { style: S.empty }, '这轮没命中（线索词不够或都不够贴）'),
                  ),
                  h(
                    'div',
                    { style: S.section },
                    h('div', { style: S.sectionTitle }, '最近写入'),
                    recent.length
                      ? recent.map((entry) =>
                          h(
                            'div',
                            { key: entry.id, style: { ...S.row, flexDirection: 'column', alignItems: 'stretch', gap: 2 }, onClick: () => openMemory(entry.id), title: entry.title },
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
                              h('span', { style: S.tag }, timeLabel(entry.updated)),
                              h('span', { style: S.rowTitle }, entry.title),
                            ),
                            h('span', { style: S.rowMetaLine }, typeLabel(entry.type)),
                          ),
                        )
                      : h('div', { style: S.empty }, '还没有写入'),
                  ),
                ),
                h(
                  'div',
                  { style: S.section },
                  h(
                    'div',
                    { style: S.sectionTitle },
                    `今天的收盘${summary?.date ? ` · ${summary.date}` : ''}`,
                  ),
                  summaryDraft !== null
                    ? h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        h('textarea', {
                          value: summaryDraft,
                          rows: 5,
                          placeholder: '每行一句，3–6 句，单句不超过 80 字',
                          onChange: (event) => setSummaryDraft(event.target.value),
                          style: {
                            width: '100%',
                            resize: 'vertical',
                            background: 'rgba(255,255,255,0.04)',
                            color: T.text,
                            border: `1px solid ${T.border}`,
                            borderRadius: 6,
                            padding: '6px 8px',
                            font: 'inherit',
                            fontSize: 12,
                            lineHeight: 1.6,
                          },
                        }),
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                          h('button', { type: 'button', style: { ...S.action, marginTop: 0, color: T.text }, onClick: saveSummary, disabled: busy }, busy ? '保存中…' : '保存'),
                          h('button', { type: 'button', style: { ...S.action, marginTop: 0, color: T.dim }, onClick: () => setSummaryDraft(null) }, '取消'),
                          h('span', { style: S.rowMetaLine }, '每行一句 · 3–6 句 · 单句 ≤80 字'),
                        ),
                      )
                    : summary?.exists
                      ? h(
                          'div',
                          null,
                          summary.sentences.map((line, index) =>
                            h('div', { key: index, style: S.row }, h('span', { style: S.rowTitle }, line)),
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 } },
                            h('button', { type: 'button', style: { ...S.action, marginTop: 0 }, onClick: () => setSummaryDraft(summary.sentences.join('\n')) }, '改'),
                            summary.mtime
                              ? h(
                                  'span',
                                  { style: S.rowMetaLine },
                                  `写于 ${timeLabel(summary.mtime)}`,
                                )
                              : null,
                          ),
                        )
                      : h(
                          'div',
                          null,
                          h('div', { style: S.empty }, '今天还没收盘（23:00 自动跑）'),
                          h('button', { type: 'button', style: { ...S.action, marginTop: 0 }, onClick: () => setSummaryDraft('') }, '现在写一份'),
                        ),
                ),
                h(
                  'div',
                  { style: S.section },
                  h(
                    'div',
                    { style: S.sectionTitle },
                    `今天流水${today?.date ? ` · ${today.date}` : ''}`,
                  ),
                  today?.lines?.length
                    ? today.lines.map((line, index) =>
                        h(
                          'div',
                          { key: `${line.time}-${index}`, style: S.row },
                          h('span', { style: S.tag }, line.time),
                          line.by && line.by !== '家里'
                            ? h('span', { style: S.byTag }, line.by)
                            : null,
                          h('span', { style: S.rowTitle }, line.text),
                        ),
                      )
                    : h('div', { style: S.empty }, '今天还没有流水'),
                ),
          ),
          h(
            'div',
            { style: S.footer },
            h('span', null, `注入实算 ${l0Chars + l1Chars} 字 / 预算 ${budget}`),
            h('span', { style: { flex: 1 } }),
            lastInject?.at ? h('span', null, `快照 ${timeLabel(lastInject.at)}`) : null,
          ),
        ),
        compareCard,
      );
    }

    // 四态的人话与颜色（面板顶部概览用）
    const STATUS_LABEL = { verified: '已确认', candidate: '待确认', disputed: '有争议', superseded: '已废弃' };
    // 类型的显示名。开源时要变成可配置的（配置里给 label，这本字典只是默认）。
    const SUGGEST_LABEL = { supersede: '标为已废弃', evidence: '补出处', demote: '降为候选', renew: '续期', merge: '合并' };

const TYPE_LABEL = {
      decision: '决策',
      preference: '偏好',
      experience: '经验',
      knowledge: '知识',
      'project-state': '项目状态',
      profile: '画像',
    };
    const typeLabel = (type) => TYPE_LABEL[type] ?? type ?? '';
    const STATUS_COLORS = {
      verified: '120,200,160',
      candidate: '235,190,120',
      disputed: '240,140,140',
      superseded: '140,150,170',
    };
    const graphModule = require('./client.graph.js').createGraphModule({
      T,
      S,
      request,
      requestPanelOpen,
      useGraphFocus,
      STATUS_LABEL,
      TYPE_LABEL,
      typeLabel,
    });
    const { GraphTab } = graphModule;

    return {
      inject: ['slots'],
      // 只为测试导出的组件（运行时用不到）
      SettingsView,
      StreamsView,
      ErrorBoundary,
      guarded,
      apply(ctx) {
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: 'memory-yuan',
              order: 20,
              label: '记忆',
            },
            MemoryButton,
          ),
        );
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'memory-yuan-panel',
              order: 30,
              label: '记忆面板',
            },
            guarded(MemoryPanel),
          ),
        );

        // 原生左栏入口（DSH 自带，不依赖第三方插件）：sidebar.panellist 放图标，
        // main 用同一个 key 放面板。写法照 DSH-memory-kr 的 dsh-memory-net/client.js。
        ctx.slots.inject('sidebar.panellist', () => {
          ctx.slots.register({ name: 'main', key: GRAPH_PANEL_ID, label: '记忆星图' }, guarded(GraphTab));
          ctx.slots.register(
            { name: 'sidebar.panellist', id: GRAPH_PANEL_ID, order: 25, label: () => '记忆星图' },
            (owner) => h(GraphIcon, { size: owner?.size ?? 18 }),
          );
        });

      },
    };
  },
});
