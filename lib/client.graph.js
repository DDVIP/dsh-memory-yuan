/**
 * dsh-memory-yuan 的星图 UI chunk（由 __ModuleLoader__ 的 chunk 机制加载）。
 *
 * 原 lib/client.js 里的星图代码原样搬出；宿主提供 React 与客户端模块表，
 * 入口通过 deps: ['./client.graph.js'] 声明，require 同步拿到本文件导出。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory-yuan',
  chunk: 'client.graph.js',
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    exports.createGraphModule = function createGraphModule(shared) {
      const { T, S, request, requestPanelOpen, useGraphFocus, STATUS_LABEL, TYPE_LABEL, typeLabel } = shared;
    // ---- 记忆星图（侧边栏 tab，dsh-better-sidebar 的 tab 类型） ----
    //
    // 节点=一条记忆，连线=线索关联（同一 tag / 标题词重合）。
    // 布局自己算（斥力 + 弹簧 + 向心，迭代退火），坐标归一化到 0..1，
    // 所以窗口大小变化时只重绘、不重算布局。
    const TYPE_COLORS = {
      decision: '120,180,255',
      preference: '140,220,180',
      experience: '235,190,120',
      knowledge: '170,150,240',
      'project-state': '110,200,230',
      profile: '240,160,200',
    };

    function nodeColor(type, alpha) {
      return `rgba(${TYPE_COLORS[type] ?? '180,190,210'},${alpha})`;
    }

    function hashSeed(text) {
      let seed = 2166136261;
      for (const ch of String(text)) {
        seed ^= ch.charCodeAt(0);
        seed = Math.imul(seed, 16777619) >>> 0;
      }
      return seed >>> 0;
    }

    function makeRandom(seed) {
      let state = seed >>> 0;
      return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      };
    }

    const POSITION_KEY = 'memory-yuan:graph-positions';

    function readPositions() {
      const map = new Map();
      try {
        const raw = window.localStorage ? window.localStorage.getItem(POSITION_KEY) : '';
        if (!raw) return map;
        const parsed = JSON.parse(raw);
        for (const [id, point] of Object.entries(parsed ?? {})) {
          if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) map.set(id, { x: point.x, y: point.y });
        }
      } catch {
        /* 读不了当空 */
      }
      return map;
    }

    function writePositions(map) {
      try {
        const out = {};
        for (const [id, point] of map) {
          out[id] = { x: Number(point.x.toFixed(5)), y: Number(point.y.toFixed(5)) };
        }
        if (window.localStorage) window.localStorage.setItem(POSITION_KEY, JSON.stringify(out));
      } catch {
        /* 存不了就算了，布局会重算 */
      }
    }

    // 节点太多时按类型聚成簇：一簇一个圆，标数量；点簇展开那一类。
    // 阈值可以在「设置 → 星图」里改（存在 vault 的 ui.json）。
    const CLUSTER_LIMIT = 200;
    let uiPrefsCache = { at: 0, value: null };
    async function loadUiPrefs() {
      if (Date.now() - uiPrefsCache.at < 10000 && uiPrefsCache.value) return uiPrefsCache.value;
      try {
        const body = await request('/ui');
        uiPrefsCache = { at: Date.now(), value: body };
        return body;
      } catch {
        return uiPrefsCache.value;
      }
    }
    function clusterLayout(graph) {
      const counts = new Map();
      for (const node of graph.nodes) {
        counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
      }
      const types = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
      const total = graph.nodes.length || 1;
      const radiusOf = (count) => 0.055 + 0.05 * Math.sqrt(count / total);
      const maxR = radiusOf(Math.max(...types.map((type) => counts.get(type))));
      const ring = Math.max(0.12, 0.5 - 0.09 - maxR);
      return types.map((type, index) => {
        const angle = (index / types.length) * Math.PI * 2 - Math.PI / 2;
        return {
          id: `cluster:${type}`,
          type,
          cluster: true,
          clusterCount: counts.get(type),
          clusterRadius: radiusOf(counts.get(type)),
          title: `${typeLabel(type)} ${counts.get(type)}`,
          tags: [],
          importance: 90,
          pinned: false,
          reads: 0,
          hits: 0,
          x: 0.5 + Math.cos(angle) * ring,
          y: 0.5 + Math.sin(angle) * ring,
        };
      });
    }

    function computeLayout(graph, cached = null) {
      if (!graph?.nodes?.length) return [];
      const random = makeRandom(20261123);
      const nodes = graph.nodes.map((node) => {
        const hit = cached ? cached.get(node.id) : null;
        if (hit && Number.isFinite(hit.x) && Number.isFinite(hit.y)) {
          return { ...node, x: hit.x, y: hit.y, vx: 0, vy: 0 };
        }
        const angle = random() * Math.PI * 2;
        const radius = Math.sqrt(random()) * 0.3;
        return {
          ...node,
          x: 0.5 + Math.cos(angle) * radius,
          y: 0.5 + Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
        };
      });
      // 全都有缓存位置：直接用，不再跑力导向（确定性收敛也会小幅漂移）
      if (cached && nodes.every((node) => cached.has(node.id))) return nodes;
      const indexOf = new Map(nodes.map((node, i) => [node.id, i]));
      const edges = graph.edges
        .map((edge) => ({ ...edge, a: indexOf.get(edge.source), b: indexOf.get(edge.target) }))
        .filter((edge) => edge.a !== undefined && edge.b !== undefined);

      // 按类型分团：每种 type 一个锚点，节点被轻轻拉向自己那一团（第三层视觉）。
      const typeList = [...new Set(nodes.map((node) => node.type))].sort();
      const anchors = new Map(
        typeList.map((type, i) => {
          const angle = (i / Math.max(1, typeList.length)) * Math.PI * 2 - Math.PI / 2;
          return [type, { x: 0.5 + Math.cos(angle) * 0.26, y: 0.5 + Math.sin(angle) * 0.26 }];
        }),
      );

      const count = nodes.length;
      const iterations = count > 120 ? 120 : 200;
      const repulsion = 0.0009;
      const spring = 0.02;
      const gravity = 0.0012;

      for (let step = 0; step < iterations; step += 1) {
        const cooling = 1 - step / iterations;
        for (let i = 0; i < count; i += 1) {
          const p = nodes[i];
          for (let j = i + 1; j < count; j += 1) {
            const q = nodes[j];
            let dx = p.x - q.x;
            let dy = p.y - q.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 1e-8) {
              dx = (random() - 0.5) * 0.002;
              dy = (random() - 0.5) * 0.002;
              d2 = dx * dx + dy * dy;
            }
            const distance = Math.sqrt(d2);
            const force = Math.min(0.004, repulsion / d2);
            const fx = (dx / distance) * force;
            const fy = (dy / distance) * force;
            p.vx += fx;
            p.vy += fy;
            q.vx -= fx;
            q.vy -= fy;
          }
        }
        for (const edge of edges) {
          const p = nodes[edge.a];
          const q = nodes[edge.b];
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const distance = Math.hypot(dx, dy) || 1e-6;
          const target = 0.07 + 0.015 * Math.log2(1 + (edge.weight ?? 1));
          const force = spring * (distance - target) * cooling;
          const fx = (dx / distance) * force;
          const fy = (dy / distance) * force;
          p.vx += fx;
          p.vy += fy;
          q.vx -= fx;
          q.vy -= fy;
        }
        for (const node of nodes) {
          const anchor = anchors.get(node.type);
          if (anchor) {
            node.vx += (anchor.x - node.x) * 0.008 * cooling;
            node.vy += (anchor.y - node.y) * 0.008 * cooling;
          }
          node.vx += (0.5 - node.x) * gravity * cooling;
          node.vy += (0.5 - node.y) * gravity * cooling;
          const step = Math.max(-0.02, Math.min(0.02, node.vx));
          const stepY = Math.max(-0.02, Math.min(0.02, node.vy));
          node.x += step;
          node.y += stepY;
          node.vx *= 0.82;
          node.vy *= 0.82;
        }
      }

      // 归一化到留边 0.07..0.93（保留一点空白，节点圆不被裁）
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const node of nodes) {
        minX = Math.min(minX, node.x);
        maxX = Math.max(maxX, node.x);
        minY = Math.min(minY, node.y);
        maxY = Math.max(maxY, node.y);
      }
      const spanX = Math.max(1e-6, maxX - minX);
      const spanY = Math.max(1e-6, maxY - minY);
      for (const node of nodes) {
        node.x = 0.07 + ((node.x - minX) / spanX) * 0.86;
        node.y = 0.07 + ((node.y - minY) / spanY) * 0.86;
      }
      return nodes;
    }

    // 半径以「重要性」为主：importance 100 约 15px，importance 50 约 10px，importance 0 约 3px；
    // 读过/命中只做小加成（它们是「用过」，不是「重要」）。
    function nodeRadius(node) {
      if (node.cluster) return 20 + 46 * (node.clusterRadius ?? 0.1);
      const importance = Math.max(0, Math.min(100, Number(node.importance) || 0));
      const base = 3 + Math.pow(importance / 100, 0.8) * 12;
      const used = Math.min(3, (node.reads ?? 0) * 0.4 + (node.hits ?? 0) * 0.3);
      return base + used + (node.pinned ? 2.5 : 0);
    }

    function GraphTab() {
      const [graph, setGraph] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [view, setView] = useState('graph');
      const [review, setReview] = useState(null);
      const [reviewError, setReviewError] = useState('');
      const [reviewBusy, setReviewBusy] = useState(false);
      const [showAll, setShowAll] = React.useState(false);
      const [selected, setSelected] = React.useState(null);
      const [detail, setDetail] = React.useState(null);
      const [detailBusy, setDetailBusy] = React.useState(false);
      const [query, setQuery] = React.useState('');
      const [hoverNode, setHoverNode] = React.useState(null);
      const [hiddenTypes, setHiddenTypes] = React.useState(() => new Set());
      const [expandType, setExpandType] = React.useState('');
      // 伪 3D：只是投影算出来像 3D，没有 WebGL、没有依赖。开关记在 localStorage，跟聚团模式一样。
      const [is3d, setIs3d] = React.useState(() => {
        try {
          return window.localStorage.getItem('memory-yuan:graph-3d') === '1';
        } catch {
          return false;
        }
      });
      const camRef = React.useRef({ yaw: -18, pitch: 14 });
      // 自转帧率：0 = 关，15 / 30 / 60。默认关——它是“看形状”的辅助，不该常驻耗 CPU。
      const [spinFps, setSpinFps] = React.useState(() => {
        try {
          return Number(window.localStorage.getItem('memory-yuan:spin-fps')) || 0;
        } catch {
          return 0;
        }
      });
      const focusRequestValue = useGraphFocus();
      const [highlightId, setHighlightId] = useState('');
      const panRef = React.useRef({ x: 0, y: 0 });
      const scaleRef = React.useRef(1);
      // 惰性初始化：useRef 的初值每次渲染都会求值，读 localStorage 不必每次都跑
      const positionsRef = React.useRef(null);
      if (!positionsRef.current) positionsRef.current = readPositions();
      const dragRef = React.useRef(null);
      const movedRef = React.useRef(false);
      const onMoveRef = React.useRef(null);
      const [panning, setPanning] = React.useState(false);
      const [menu, setMenu] = React.useState(null);
      const canvasRef = React.useRef(null);
      const layoutRef = React.useRef([]);
      const hoverRef = React.useRef(null);
      const frameRef = React.useRef(0);
      const focusRef = React.useRef('');

      const load = useCallback(async () => {
        setBusy(true);
        setError('');
        try {
          const data = await request(`/graph${showAll ? '?all=1' : ''}`);
          // 节点太多就按类型聚团，免得画布糊成一片；点簇再展开
          const clusterMode = (() => { try { return window.localStorage.getItem('memory-yuan:cluster-mode') || ''; } catch { return ''; } })();
          const forceCluster = clusterMode === 'cluster';
          const plainMode = clusterMode === 'plain';
          const uiPrefs = await loadUiPrefs().catch(() => null);
          const clusterLimit = Math.round(Number(uiPrefs?.settings?.clusterLimit) || CLUSTER_LIMIT);
          const clustered = !expandType && (plainMode ? false : forceCluster || data.nodes.length > clusterLimit);
          const nodes = clustered ? clusterLayout(data) : computeLayout(data, positionsRef.current);
          // 伪 3D 的第三个坐标：按类型分层，转起来才看得出“不同类在不同深度”。
          const typeOrder = Object.keys(TYPE_LABEL);
          for (const node of nodes) {
            const index = Math.max(0, typeOrder.indexOf(node.type));
            node.z = 0.16 + (index / Math.max(1, typeOrder.length - 1)) * 0.68;
          }
          layoutRef.current = nodes;
          if (!clustered) {
            for (const node of nodes) positionsRef.current.set(node.id, { x: node.x, y: node.y });
            writePositions(positionsRef.current);
          }
          setGraph({ ...data, nodes, clustered });
          const pendingFocus = focusRef.current;
          if (pendingFocus && nodes.some((node) => node.id === pendingFocus)) {
            focusRef.current = '';
            setSelected(pendingFocus);
            setHighlightId(pendingFocus);
            setTimeout(() => setHighlightId(''), 2600);
            setDetail(null);
          } else {
            setSelected(null);
            setDetail(null);
          }
        } catch (failure) {
          setError(failure.message ?? String(failure));
        } finally {
          setBusy(false);
        }
      }, [showAll, expandType]);

      useEffect(() => {
        void load();
      }, [load]);

      const loadReview = useCallback(async () => {
        setReviewBusy(true);
        setReviewError('');
        try {
          setReview(await request('/review'));
        } catch (failure) {
          setReviewError(failure?.message ?? String(failure));
        } finally {
          setReviewBusy(false);
        }
      }, []);

      useEffect(() => {
        if (view === 'review') void loadReview();
      }, [view, loadReview]);

      const focusFromReview = (id, type) => {
        if (!id) return;
        setView('graph');
        setMenu(null);
        const node = graph?.nodes?.find((item) => item.id === id);
        if (node) {
          setHiddenTypes((previous) => {
            if (!previous.has(node.type)) return previous;
            const next = new Set(previous);
            next.delete(node.type);
            return next;
          });
          setSelected(id);
          setHighlightId(id);
          setDetail(null);
          setTimeout(() => setHighlightId(''), 2600);
          return;
        }
        focusRef.current = id;
        if (graph?.clustered) {
          setExpandType(type || '*');
          setHiddenTypes(type ? new Set(Object.keys(TYPE_LABEL).filter((item) => item !== type)) : new Set());
        }
        void load();
      };

      // 面板里点「在图里高亮」：等图就绪后选中它并亮 2.6 秒
      useEffect(() => {
        const id = focusRequestValue?.id;
        if (!id || !graph) return;
        if (!graph.nodes.some((node) => node.id === id)) return;
        setSelected(id);
        setHighlightId(id);
        const timer = setTimeout(() => setHighlightId(''), 2600);
        return () => clearTimeout(timer);
      }, [focusRequestValue, graph]);

      // 导出当前画布：toDataURL 拿到的就是所见（深空底 + 节点 + 连线，含当前缩放/平移）。
      const exportPng = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
          const link = document.createElement('a');
          link.href = canvas.toDataURL('image/png');
          link.download = `memory-graph-${new Date().toISOString().slice(0, 10)}.png`;
          document.body.appendChild(link);
          link.click();
          link.remove();
        } catch (error) {
          console.error('导出星图失败', error);
        }
      };

      // 投影：2D 就是原来那套；3D 先绕 y 轴转 yaw、再绕 x 轴转 pitch，最后按深度做透视缩放。
      const project = useCallback(
        (x, y, z = 0.5) => {
          const pan = panRef.current;
          const scale = scaleRef.current;
          const canvas = canvasRef.current;
          const rect = canvas ? canvas.getBoundingClientRect() : null;
          const width = rect?.width || 640;
          const height = rect?.height || 480;
          if (!is3d) {
            return [
              (x * width - width / 2) * scale + width / 2 + pan.x,
              (y * height - height / 2) * scale + height / 2 + pan.y,
              1,
              0,
            ];
          }
          const rad = Math.PI / 180;
          const yaw = camRef.current.yaw * rad;
          const pitch = camRef.current.pitch * rad;
          const dx = x - 0.5;
          const dy = y - 0.5;
          const dz = z - 0.5;
          const cy = Math.cos(yaw);
          const sy = Math.sin(yaw);
          const x1 = dx * cy + dz * sy;
          const z1 = -dx * sy + dz * cy;
          const cp = Math.cos(pitch);
          const sp = Math.sin(pitch);
          const y2 = dy * cp - z1 * sp;
          const z2 = dy * sp + z1 * cp;
          const distance = 2.4;
          const persp = distance / Math.max(0.55, distance - z2 * 1.6);
          const unit = Math.min(width, height);
          return [
            width / 2 + x1 * unit * 1.7 * scale + pan.x,
            height / 2 + y2 * unit * 1.7 * scale + pan.y,
            persp,
            z2,
          ];
        },
        [is3d],
      );

      const draw = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const width = canvas.clientWidth || 640;
        const height = canvas.clientHeight || 480;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr);
          canvas.height = Math.round(height * dpr);
        }
        const surface = canvas.getContext('2d');
        if (!surface) return;
        surface.setTransform(dpr, 0, 0, dpr, 0, 0);
        surface.clearRect(0, 0, width, height);

        // 深空底：中心一点冷光、四周压暗，再撒一层固定星点（seed 固定，不闪）。
        const backdrop = surface.createRadialGradient(
          width * 0.5,
          height * 0.4,
          Math.min(width, height) * 0.05,
          width * 0.5,
          height * 0.5,
          Math.max(width, height) * 0.78,
        );
        backdrop.addColorStop(0, 'rgba(30,42,70,0.92)');
        backdrop.addColorStop(0.5, 'rgba(15,19,31,0.96)');
        backdrop.addColorStop(1, 'rgba(7,9,15,1)');
        surface.fillStyle = backdrop;
        surface.fillRect(0, 0, width, height);
        const stars = makeRandom(20261124);
        for (let i = 0; i < 240; i += 1) {
          const sx = stars() * width;
          const sy = stars() * height;
          const size = 0.4 + stars() * 1.1;
          surface.fillStyle = `rgba(206,220,255,${0.05 + stars() * 0.22})`;
          surface.beginPath();
          surface.arc(sx, sy, size, 0, Math.PI * 2);
          surface.fill();
        }

        const nodes = layoutRef.current;
        const edges = graph?.clustered ? [] : (graph?.edges ?? []);
        const hidden = hiddenTypes;
        const visible = (node) => !hidden.has(node.type);
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const focus = selected ?? hoverRef.current;
        const focused = focus ? byId.get(focus) : null;
        const neighborIds = new Set();
        if (focused) {
          for (const edge of edges) {
            if (edge.source === focus) neighborIds.add(edge.target);
            if (edge.target === focus) neighborIds.add(edge.source);
          }
        }
        const needle = query.trim().toLowerCase();
        const matches = (node) =>
          !needle ||
          String(node.title).toLowerCase().includes(needle) ||
          node.tags.some((tag) => String(tag).toLowerCase().includes(needle));

        const scale = scaleRef.current;
        const at = (x, y, z = 0.5) => project(x, y, z);

        // 连线
        for (const edge of edges) {
          const a = byId.get(edge.source);
          const b = byId.get(edge.target);
          if (!a || !b || !visible(a) || !visible(b)) continue;
          const touched = focused && (edge.source === focus || edge.target === focus);
          const pa = at(a.x, a.y, a.z ?? 0.5);
          const pb = at(b.x, b.y, b.z ?? 0.5);
          // 3D 下线条也吃透视：远的淡、近的实，否则看着还是贴在平面上。
          const persp = is3d ? Math.max(0.35, Math.min(1.6, (pa[2] + pb[2]) / 2)) : 1;
          const baseAlpha = 0.035 + 0.025 * Math.min(9, edge.weight ?? 1);
          surface.strokeStyle = touched
            ? `rgba(120,180,255,${Math.min(0.7, 0.55 * persp)})`
            : `rgba(255,255,255,${Math.min(0.5, baseAlpha * persp)})`;
          surface.lineWidth = (touched ? 1.4 : 0.7) * (is3d ? Math.max(0.6, persp * 0.9) : 1);
          surface.beginPath();
          surface.moveTo(pa[0], pa[1]);
          surface.lineTo(pb[0], pb[1]);
          surface.stroke();
        }

        // 节点（3D 下按深度从远到近画，近的压住远的）
        const ordered = is3d
          ? [...nodes].sort((a, b) => at(a.x, a.y, a.z ?? 0.5)[3] - at(b.x, b.y, b.z ?? 0.5)[3])
          : nodes;
        for (const node of ordered) {
          if (!visible(node)) continue;
          const [px, py, persp] = at(node.x, node.y, node.z ?? 0.5);
          const radius = nodeRadius(node) * Math.min(1.6, Math.max(0.6, scale)) * (is3d ? Math.max(0.55, persp) : 1);
          const isFocus = focus === node.id;
          const isNeighbor = neighborIds.has(node.id);
          const dim = (focused && !isFocus && !isNeighbor) || (needle && !matches(node));
          const alpha = dim ? 0.16 : 0.92;

          if (node.id === highlightId) {
            for (const ring of [10, 16, 23]) {
              surface.beginPath();
              surface.arc(px, py, radius + ring, 0, Math.PI * 2);
              surface.strokeStyle = `rgba(120,180,255,${0.34 - ring * 0.01})`;
              surface.lineWidth = 1.4;
              surface.stroke();
            }
          }
          if (node.pinned) {
            surface.beginPath();
            surface.arc(px, py, radius + 3.5, 0, Math.PI * 2);
            surface.fillStyle = 'rgba(120,180,255,0.10)';
            surface.fill();
          }
          surface.save();
          surface.shadowBlur = dim ? 0 : isFocus ? 20 : 9;
          surface.shadowColor = nodeColor(node.type, dim ? 0 : 0.9);
          surface.beginPath();
          surface.arc(px, py, radius, 0, Math.PI * 2);
          surface.fillStyle = nodeColor(node.type, alpha);
          surface.fill();
          surface.restore();
          surface.beginPath();
          surface.arc(px, py, radius, 0, Math.PI * 2);
          surface.lineWidth = isFocus ? 2 : 0.8;
          surface.strokeStyle = isFocus ? 'rgba(255,255,255,0.95)' : 'rgba(10,12,18,0.55)';
          surface.stroke();
        }

        // 标签：只画选中的、悬停的，以及图上最重的 10 个，免得糊成一片
        surface.font = '11px system-ui, sans-serif';
        surface.textAlign = 'center';
        surface.textBaseline = 'top';
        const heavy = new Set(
          [...nodes].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)).slice(0, 10).map((node) => node.id),
        );
        for (const node of nodes) {
          if (!visible(node)) continue;
          if (!focused && !heavy.has(node.id)) continue;
          if (focused && !(node.id === focus || neighborIds.has(node.id))) continue;
          const [px, py] = at(node.x, node.y, node.z ?? 0.5);
          const label = String(node.title).slice(0, 14);
          surface.fillStyle = 'rgba(236,238,245,0.86)';
          surface.fillText(label, px, py + nodeRadius(node) + 4);
        }
      }, [graph, selected, query, hiddenTypes, highlightId, is3d, project]);

      useEffect(() => {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = requestAnimationFrame(() => draw());
        return () => cancelAnimationFrame(frameRef.current);
      }, [draw]);

      // 自转的定时器不能依赖 draw：draw 每次 hover / 拖拽都会重建，
      // 拿它当依赖会让 interval 反复重置，转起来一卡一卡的。
      const drawRef = React.useRef(draw);
      drawRef.current = draw;

      // 自转：只在 3D + 开了帧率时跑；拖拽时让位给人手。
      React.useEffect(() => {
        if (!is3d || !spinFps) return undefined;
        const step = Math.round(1000 / spinFps);
        const timer = setInterval(() => {
          if (dragRef.current || !canvasRef.current) return;
          const nextYaw = camRef.current.yaw + 0.35;
          camRef.current = {
            yaw: ((nextYaw + 180) % 360 + 360) % 360 - 180,
            pitch: camRef.current.pitch,
          };
          cancelAnimationFrame(frameRef.current);
          frameRef.current = requestAnimationFrame(() => {
            if (drawRef.current) drawRef.current();
          });
        }, Math.max(12, step));
        return () => clearInterval(timer);
      }, [is3d, spinFps]);



      useEffect(() => {
        const onResize = () => draw();
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, [draw]);

      // 类型被隐藏时，悬停高亮要一起清掉，否则「节点关了、卡片还在」。
      useEffect(() => {
        if (!hoverNode || !hiddenTypes.has(hoverNode.type)) return;
        hoverRef.current = null;
        setHoverNode(null);
      }, [hiddenTypes, hoverNode]);

      // 选中的节点所属类型被隐藏时，清掉选中与右侧详情。
      useEffect(() => {
        if (!selected) return;
        const node = layoutRef.current.find((item) => item.id === selected);
        if (!node || !hiddenTypes.has(node.type)) return;
        setSelected(null);
        setDetail(null);
      }, [hiddenTypes, selected]);

      React.useEffect(() => {
        const stop = () => {
          const drag = dragRef.current;
          if (!drag) return;
          if (drag.kind === 'node') {
            for (const node of layoutRef.current) positionsRef.current.set(node.id, { x: node.x, y: node.y });
            writePositions(positionsRef.current);
          }
          dragRef.current = null;
          setPanning(false);
        };
        // 拖拽时把 move 也挂到 window：鼠标划出画布还能继续转 / 继续拖，
        // 不然拖到边缘就“卡住”，旋转看着像有角度上限。
        const move = (event) => {
          if (!dragRef.current) return;
          if (typeof onMoveRef.current === 'function') onMoveRef.current(event);
        };
        window.addEventListener('mouseup', stop);
        window.addEventListener('mousemove', move);
        return () => {
          window.removeEventListener('mouseup', stop);
          window.removeEventListener('mousemove', move);
        };
      }, []);

      const pick = (event) => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        const mx = event.clientX - rect.left;
        const my = event.clientY - rect.top;
        let best = null;
        let bestDistance = 16;
        for (const node of layoutRef.current) {
          if (hiddenTypes.has(node.type)) continue;
          const scale = scaleRef.current;
          const [px, py, persp] = project(node.x, node.y, node.z ?? 0.5);
          const distance = Math.hypot(px - mx, py - my);
          const hitRange = 16 * Math.max(1, scale) * Math.max(0.6, persp);
          if (distance < hitRange && distance < bestDistance) {
            best = node;
            bestDistance = distance;
          }
        }
        return best;
      };

      const openDetail = async (id) => {
        setDetailBusy(true);
        try {
          setDetail(await request(`/memory?id=${encodeURIComponent(id)}`));
        } catch (failure) {
          setDetail({ error: failure.message ?? String(failure) });
        } finally {
          setDetailBusy(false);
        }
      };

      const onMove = (event) => {
        const drag = dragRef.current;
        if (drag) {
          const dx = event.clientX - drag.sx;
          const dy = event.clientY - drag.sy;
          if (Math.abs(dx) + Math.abs(dy) > 3) movedRef.current = true;
          if (drag.kind === 'orbit') {
            // yaw 取模到 ±180：连续朝一个方向拖能一直转，不靠数值无限增长。
            const rawYaw = drag.yaw + dx * 0.25;
            camRef.current = {
              yaw: ((rawYaw + 180) % 360 + 360) % 360 - 180,
              pitch: Math.max(-72, Math.min(72, drag.pitch - dy * 0.14)),
            };
            cancelAnimationFrame(frameRef.current);
            frameRef.current = requestAnimationFrame(() => draw());
            return;
          }
          if (drag.kind === 'node') {
            const canvas = canvasRef.current;
            if (canvas) {
              const rect = canvas.getBoundingClientRect();
              const scale = scaleRef.current;
              const node = layoutRef.current.find((item) => item.id === drag.id);
              if (node) {
                node.x = Math.max(0.02, Math.min(0.98, drag.ox + dx / (rect.width * scale)));
                node.y = Math.max(0.02, Math.min(0.98, drag.oy + dy / (rect.height * scale)));
              }
            }
          } else {
            panRef.current = { x: drag.ox + dx, y: drag.oy + dy };
          }
          cancelAnimationFrame(frameRef.current);
          frameRef.current = requestAnimationFrame(() => draw());
          return;
        }
        const hit = pick(event);
        const next = hit?.id ?? null;
        if (hoverRef.current === next) return;
        hoverRef.current = next;
        setHoverNode(hit ?? null);
        cancelAnimationFrame(frameRef.current);
        frameRef.current = requestAnimationFrame(() => draw());
      };

      onMoveRef.current = onMove;

      const onClick = (event) => {
        if (movedRef.current) {
          movedRef.current = false;
          return;
        }
        const hit = pick(event);
        setMenu(null);
        // 簇模式：点簇只看这一类（其它类型先藏起来）
        if (hit?.cluster) {
          const type = hit.type;
          setExpandType(type);
          setHiddenTypes(new Set(Object.keys(TYPE_LABEL).filter((item) => item !== type)));
          return;
        }
        const id = hit?.id ?? null;
        setSelected(id);
        setDetail(null);
        if (id) void openDetail(id);
      };

      const doAction = async (id, path, body) => {
        setMenu(null);
        try {
          await request(path, { method: 'POST', body: JSON.stringify({ id, ...body }) });
          await load();
        } catch (error) {
          setError(error?.message ?? String(error));
        }
      };

      const stats = graph?.stats;
      const summary = stats
        ? `${stats.nodes} 条 · ${stats.edges} 条连线 · ${stats.isolated} 个孤岛`
        : busy
          ? '正在算…'
          : '';
      const toggleType = (type) => {
        setHiddenTypes((previous) => {
          const next = new Set(previous);
          if (next.has(type)) next.delete(type);
          else next.add(type);
          return next;
        });
      };
      const emptyGraph = graph && (graph.nodes?.length ?? 0) === 0;

      const renderReviewView = () => {
        if (reviewError) {
          return h(
            'div',
            { style: { flex: 1, minHeight: 0, padding: 14, color: T.danger, fontSize: 12 } },
            `读不到体检单：${reviewError}`,
            h(
              'button',
              { type: 'button', onClick: () => void loadReview(), style: { ...S.button, marginLeft: 8, height: 24, fontSize: 11 } },
              '重试',
            ),
          );
        }
        if (!review) {
          return h('div', { style: { flex: 1, minHeight: 0, padding: 14, color: T.faint, fontSize: 12 } }, reviewBusy ? '正在读体检单…' : '还没有体检单');
        }
        const counts = review.counts ?? {};
        const total = ['stale', 'unused', 'merge', 'noEvidence', 'expired'].reduce((sum, key) => sum + (Number(counts[key]) || 0), 0);
        const groups = [
          ['stale', '快忘了的'],
          ['unused', '可能没用'],
          ['merge', '可能重复'],
          ['noEvidence', '已确认没出处'],
          ['expired', '已过期'],
        ];
        const buttonStyle = {
          display: 'block',
          width: '100%',
          textAlign: 'left',
          padding: '6px 8px',
          marginBottom: 4,
          borderRadius: 6,
          border: '1px solid ' + T.border,
          background: 'rgba(255,255,255,0.03)',
          color: T.text,
          cursor: 'pointer',
          fontSize: 12,
        };
        return h(
          'div',
          { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '12px 14px', fontSize: 12, lineHeight: 1.7, color: T.text } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
            h('span', { style: { fontWeight: 600 } }, '体检 · 只读'),
            h('span', { style: { fontSize: 11, color: T.faint } }, `扫描 ${review.scanned ?? 0} 条 · 待处理 ${total} 条`),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', onClick: () => void loadReview(), style: { ...S.button, height: 24, fontSize: 11 } }, reviewBusy ? '…' : '重新体检'),
          ),
          groups.map(([key, label]) => {
            const rows = Array.isArray(review[key]) ? review[key] : [];
            return h(
              'div',
              { key, style: { marginTop: 10 } },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 4 } },
                h('span', { style: { fontWeight: 600 } }, label),
                h('span', { style: { fontSize: 11, color: T.faint } }, `${rows.length} 条`),
              ),
              rows.length === 0
                ? h('div', { style: { fontSize: 11, color: T.faint } }, '没有')
                : rows.map((item, index) => {
                    if (key === 'merge') {
                      const pair = [item.a, item.b].filter(Boolean);
                      return h(
                        'div',
                        { key: `${item.a?.id ?? index}-${item.b?.id ?? index}`, style: { ...buttonStyle, cursor: 'default' } },
                        item.why ? h('div', { style: { fontSize: 11, color: T.faint, marginBottom: 4 } }, item.why) : null,
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          pair.map((entry) =>
                            h(
                              'button',
                              {
                                key: entry.id,
                                type: 'button',
                                onClick: () => focusFromReview(entry.id),
                                title: '在星图里高亮这条',
                                style: { ...S.button, height: 24, fontSize: 11 },
                              },
                              entry.title ?? entry.id,
                            ),
                          ),
                        ),
                      );
                    }
                    return h(
                      'button',
                      {
                        key: item.id ?? index,
                        type: 'button',
                        onClick: () => focusFromReview(item.id, item.type),
                        title: '在星图里高亮这条',
                        style: buttonStyle,
                      },
                      h('div', { style: { fontWeight: 500 } }, String(item.title ?? item.id ?? '')),
                      item.why ? h('div', { style: { fontSize: 11, color: T.faint, marginTop: 2 } }, item.why) : null,
                    );
                  }),
            );
          }),
        );
      };

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: 'rgba(16,18,24,0.6)', color: T.text } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: '1px solid ' + T.divider, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 13, fontWeight: 600, letterSpacing: 0.3 } }, '记忆星图'),
          h('span', { style: { fontSize: 11, color: T.faint } }, summary),
          h(
            'div',
            { style: { display: 'inline-flex', border: '1px solid ' + T.border, borderRadius: 6, overflow: 'hidden' } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => setView('graph'),
                title: '看记忆关系图',
                style: {
                  height: 24,
                  padding: '0 9px',
                  border: 'none',
                  background: view === 'graph' ? 'rgba(120,180,255,0.18)' : 'transparent',
                  color: view === 'graph' ? T.text : T.dim,
                  fontSize: 11,
                  cursor: 'pointer',
                },
              },
              '星图',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => setView('review'),
                title: '看体检单（只读），点条目回星图高亮',
                style: {
                  height: 24,
                  padding: '0 9px',
                  border: 'none',
                  borderLeft: '1px solid ' + T.border,
                  background: view === 'review' ? 'rgba(120,180,255,0.18)' : 'transparent',
                  color: view === 'review' ? T.text : T.dim,
                  fontSize: 11,
                  cursor: 'pointer',
                },
              },
              '体检',
            ),
          ),
          h('span', { style: { flex: 1 } }),
          h('input', {
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: '搜标题 / 标签',
            style: {
              width: 120,
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid ' + T.border,
              background: 'rgba(255,255,255,0.04)',
              color: T.text,
              fontSize: 11,
              outline: 'none',
            },
          }),
          h(
            'button',
            {
              type: 'button',
              onClick: () => setShowAll((value) => !value),
              style: { ...S.button, height: 24, fontSize: 11, opacity: showAll ? 1 : 0.7 },
              title: '把已废弃 / 有争议的也画出来',
            },
            showAll ? '含归档' : '只看在用',
          ),
          expandType
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    setExpandType('');
                    setHiddenTypes(new Set());
                    void load();
                  },
                  style: { ...S.button, height: 24, fontSize: 11 },
                  title: '回到聚团 / 全景',
                },
                '返回全景',
              )
            : h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    try {
                      window.localStorage.setItem('memory-yuan:cluster-mode', graph?.clustered ? 'plain' : 'cluster');
                    } catch {}
                    setExpandType('');
                    setHiddenTypes(new Set());
                    void load();
                  },
                  style: { ...S.button, height: 24, fontSize: 11 },
                  title: graph?.clustered ? '展开成一条条记忆' : '按类型聚成几个大圆，记忆多时看得清',
                },
                graph?.clustered ? '散开' : '聚团',
              ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => {
                const next = !is3d;
                try {
                  window.localStorage.setItem('memory-yuan:graph-3d', next ? '1' : '0');
                } catch {}
                setIs3d(next);
                camRef.current = { yaw: -18, pitch: 14 };
                panRef.current = { x: 0, y: 0 };
                cancelAnimationFrame(frameRef.current);
                frameRef.current = requestAnimationFrame(() => draw());
              },
              style: { ...S.button, height: 24, fontSize: 11 },
              title: is3d ? '转回平面的星图' : '把星图立起来：拖空白处转视角、滚轮缩放',
            },
            is3d ? '平面' : '3D',
          ),
          is3d
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    const order = [0, 15, 30, 60];
                    const next = order[(order.indexOf(spinFps) + 1) % order.length] ?? 0;
                    try {
                      window.localStorage.setItem('memory-yuan:spin-fps', String(next));
                    } catch {}
                    setSpinFps(next);
                  },
                  style: { ...S.button, height: 24, fontSize: 11, ...(spinFps ? { borderColor: T.accent, color: T.accent } : {}) },
                  title: '自动缓慢旋转：点一下换档（关 → 15 → 30 → 60 帧）',
                },
                spinFps ? `自转 ${spinFps}` : '自转',
              )
            : null,
          h('button', { type: 'button', onClick: exportPng, style: { ...S.button, height: 24, fontSize: 11 }, title: '把当前这一屏星图存成 PNG' }, '导出 PNG'),
          h('button', { type: 'button', onClick: () => { positionsRef.current = new Map(); writePositions(positionsRef.current); panRef.current = { x: 0, y: 0 }; scaleRef.current = 1; setExpandType(''); setHiddenTypes(new Set()); void load(); }, style: { ...S.button, height: 24, fontSize: 11 }, title: '忘掉记住的位置，重新算一遍布局' }, busy ? '…' : '重算'),
        ),
        // 图例：点一下按类型显隐，布局不动（不动会影响「一眼看结构」）
        view === 'graph'
          ? h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', borderBottom: '1px solid ' + T.divider, flexWrap: 'wrap' } },
          Object.keys(TYPE_COLORS).map((type) =>
            h(
              'button',
              {
                key: type,
                type: 'button',
                onClick: () => toggleType(type),
                title: `${hiddenTypes.has(type) ? '显示' : '隐藏'} ${type}`,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  border: 'none',
                  background: 'transparent',
                  color: hiddenTypes.has(type) ? T.faint : T.dim,
                  fontSize: 11,
                  cursor: 'pointer',
                  padding: 0,
                  opacity: hiddenTypes.has(type) ? 0.45 : 1,
                },
              },
              h('span', { style: { ...S.dot, width: 7, height: 7, background: nodeColor(type, 0.95) } }),
              typeLabel(type),
            ),
          ),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 10, color: T.faint } }, is3d ? '点节点看全文 · 拖空白转视角 · 拖节点挪位置 · 滚轮缩放 · 双击复位 · 右键菜单' : '点节点看全文 · 拖节点/拖空白移动 · 滚轮缩放 · 双击复位 · 右键菜单'),
        )
          : null,
        error
          ? h('div', { style: { padding: 14, color: T.danger, fontSize: 12 } }, `读不到星图：${error}`)
          : view === 'review'
            ? renderReviewView()
            : h(
              'div',
              { style: { display: 'flex', flex: 1, minHeight: 0 } },
              h(
                'div',
                { style: { position: 'relative', flex: 1, minWidth: 0 } },
                h('canvas', {
                  ref: canvasRef,
                  onMouseDown: (event) => {
                    if (event.button !== 0) return;
                    movedRef.current = false;
                    const hit = pick(event);
                    if (hit) {
                      dragRef.current = { kind: 'node', id: hit.id, sx: event.clientX, sy: event.clientY, ox: hit.x, oy: hit.y };
                    } else if (is3d) {
                      dragRef.current = {
                        kind: 'orbit',
                        sx: event.clientX,
                        sy: event.clientY,
                        yaw: camRef.current.yaw,
                        pitch: camRef.current.pitch,
                      };
                    } else {
                      dragRef.current = { kind: 'pan', sx: event.clientX, sy: event.clientY, ox: panRef.current.x, oy: panRef.current.y };
                    }
                    setPanning(true);
                  },
                  onDoubleClick: () => {
                    panRef.current = { x: 0, y: 0 };
                    scaleRef.current = 1;
                    camRef.current = { yaw: -18, pitch: 14 };
                    setPanning(false);
                    cancelAnimationFrame(frameRef.current);
                    frameRef.current = requestAnimationFrame(() => draw());
                  },
                  onWheel: (event) => {
                    event.preventDefault();
                    const canvas = event.currentTarget;
                    const rect = canvas ? canvas.getBoundingClientRect() : null;
                    const width = rect?.width || 0;
                    const height = rect?.height || 0;
                    const scale = scaleRef.current;
                    const next = Math.max(0.4, Math.min(3, scale * Math.exp(-event.deltaY * 0.0012)));
                    if (next === scale) return;
                    // 以鼠标为锚点：缩放前后鼠标下的那个点不动。
                    // 3D 下不走这套——反算出来的是 2D 的世界坐标，硬套会把画布整体
                    // 推走（看着像“转着转着方向变了”），所以 3D 只围绕中心缩放。
                    if (!is3d && width > 0 && height > 0) {
                      const mx = event.clientX - rect.left;
                      const my = event.clientY - rect.top;
                      const pan = panRef.current;
                      const wx = ((mx - width / 2 - pan.x) / scale + width / 2) / width;
                      const wy = ((my - height / 2 - pan.y) / scale + height / 2) / height;
                      panRef.current = {
                        x: mx - width / 2 - (wx * width - width / 2) * next,
                        y: my - height / 2 - (wy * height - height / 2) * next,
                      };
                    }
                    scaleRef.current = next;
                    cancelAnimationFrame(frameRef.current);
                    frameRef.current = requestAnimationFrame(() => draw());
                  },
                  onContextMenu: (event) => {
                    event.preventDefault();
                    const hit = pick(event);
                    setMenu(hit ? { id: hit.id, title: hit.title, pinned: Boolean(hit.pinned), x: event.clientX, y: event.clientY } : null);
                  },
                  onMouseMove: onMove,
                  onMouseLeave: () => {
                    hoverRef.current = null;
                    setHoverNode(null);
                    cancelAnimationFrame(frameRef.current);
                    frameRef.current = requestAnimationFrame(() => draw());
                  },
                  onClick,
                  style: { position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: panning ? 'grabbing' : hoverNode ? 'pointer' : 'grab' },
                }),
                menu
                  ? h(
                      'div',
                      {
                        style: {
                          position: 'fixed',
                          left: Math.min(menu.x, window.innerWidth - 190),
                          top: Math.min(menu.y, window.innerHeight - 160),
                          zIndex: 20,
                          minWidth: 168,
                          padding: '5px',
                          borderRadius: 8,
                          border: `1px solid ${T.border}`,
                          background: 'rgba(18,20,26,0.98)',
                          boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
                          fontSize: 12,
                        },
                      },
                      h('div', { style: { padding: '4px 8px 6px', color: T.faint, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 240 } }, String(menu.title ?? '').slice(0, 22)),
                      [
                        ['打开详情', () => { const id = menu.id; setMenu(null); void openDetail(id); setSelected(id); }],
                        ['设为已确认', () => doAction(menu.id, '/status', { status: 'verified' })],
                        [menu.pinned ? '取消每轮注入' : '每轮都带（进 L0）', () => doAction(menu.id, '/pin', { pinned: !menu.pinned })],
                        ['标为已废弃', () => doAction(menu.id, '/status', { status: 'superseded' })],
                        ['归档（可恢复）', () => doAction(menu.id, '/delete', { confirm: true })],
                      ].map(([label, run]) =>
                        h(
                          'button',
                          {
                            key: label,
                            type: 'button',
                            onClick: run,
                            style: { display: 'block', width: '100%', textAlign: 'left', padding: '6px 9px', border: 'none', borderRadius: 5, background: 'transparent', color: label.includes('归档') ? T.danger : T.text, fontSize: 12, cursor: 'pointer' },
                          },
                          label,
                        ),
                      ),
                    )
                  : null,
                // hover 卡：跟着节点走，显示一眼能判断的信息
                hoverNode && !detail
                  ? h(
                      'div',
                      {
                        style: {
                          position: 'absolute',
                          left: `${hoverNode.x * 100}%`,
                          top: `${hoverNode.y * 100}%`,
                          transform: 'translate(-50%, -118%)',
                          pointerEvents: 'none',
                          maxWidth: 260,
                          padding: '6px 8px',
                          borderRadius: 8,
                          border: `1px solid ${T.border}`,
                          background: 'rgba(18,20,26,0.96)',
                          boxShadow: '0 10px 26px rgba(0,0,0,0.42)',
                          fontSize: 11,
                          lineHeight: 1.5,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        },
                      },
                      h('div', { style: { fontWeight: 600, marginBottom: 2 } }, String(hoverNode.title).slice(0, 40)),
                      h(
                        'div',
                        { style: { color: T.faint } },
                        `${typeLabel(hoverNode.type)} · 重要度 ${hoverNode.importance} · 读过 ${hoverNode.reads ?? 0} 次`,
                      ),
                    )
                  : null,
                emptyGraph
                  ? h(
                      'div',
                      {
                        style: {
                          position: 'absolute',
                          inset: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: 18,
                        },
                      },
                      h(
                        'div',
                        {
                          style: {
                            maxWidth: 340,
                            padding: '14px 16px',
                            borderRadius: 10,
                            border: `1px solid ${T.border}`,
                            background: 'rgba(20,22,28,0.94)',
                            fontSize: 12,
                            lineHeight: 1.8,
                          },
                        },
                        h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '星图还是空的'),
                        h('div', { style: { color: T.dim } }, '① 在对话里说「记一下……」，我会写进 vault'),
                        h('div', { style: { color: T.dim } }, '② 或者直接调 memory_write（一条一个文件）'),
                        h('div', { style: { color: T.dim } }, '③ 数据在 ~/.dsh/worlds/default/memory，改文件也生效'),
                      ),
                    )
                  : null,
                !graph && !busy
                  ? h(
                      'div',
                      { style: { ...S.empty, position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' } },
                      '还没有记忆',
                    )
                  : null,
              ),
              // 右侧滑入详情：点节点就在这里看全文，不挤画布
              detail || detailBusy
                ? h(
                    'div',
                    {
                      style: {
                        width: 300,
                        flexShrink: 0,
                        borderLeft: '1px solid ' + T.divider,
                        overflow: 'auto',
                        padding: '10px 12px',
                        fontSize: 12,
                        lineHeight: 1.65,
                        background: 'rgba(20,22,28,0.92)',
                      },
                    },
                    detailBusy
                      ? h('span', { style: { color: T.dim } }, '读取全文…')
                      : detail?.error
                        ? h('span', { style: { color: T.danger } }, detail.error)
                        : h(
                            'div',
                            null,
                            h('div', { style: { fontWeight: 600, marginBottom: 4, fontSize: 13 } }, detail?.title),
                            h(
                              'div',
                              { style: { fontSize: 11, color: T.faint, marginBottom: 6 } },
                              `${typeLabel(detail?.type)} · ${STATUS_LABEL[detail?.status] ?? detail?.status} · 更新 ${detail?.updated ?? ''}` +
                                (detail?.expires ? ` · 过期 ${detail.expires}` : '') +
                                ` · 读过 ${detail?.reads ?? 0} 次`,
                            ),
                            detail?.evidence ? h('div', { style: { fontSize: 11, color: T.faint, marginBottom: 6 } }, `证据：${detail.evidence}`) : null,
                            h(
                              'button',
                              {
                                type: 'button',
                                style: { ...S.action, marginTop: 8, fontSize: 11 },
                                title: '打开「记忆」面板看这一条',
                                onClick: () => {
                                  if (detail?.id) requestPanelOpen(detail.id);
                                },
                              },
                              '在面板里打开',
                            ),
                            h(
                              'pre',
                              { style: { margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', color: T.dim, fontSize: 12 } },
                              String(detail?.text ?? ''),
                            ),
                          ),
                  )
                : null,
            ),
      );
    }

      return { GraphTab };
    };

    return module.exports;
  },
});
