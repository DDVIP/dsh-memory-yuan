/**
 * selftest30：client 组件能不能「渲染」——用假 React 跑一遍 apply + 组件函数。
 *
 * 2026-11-24 主人撞到：右上角「记忆」按钮点了没反应。原因是组件里提前引用了还没定义的
 * useCallback 变量（TDZ），渲染时抛 ReferenceError，整块面板消失。node --check 查不出这种。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8');
const graphSource = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'client.graph.js'), 'utf8');

// ---- 假宿主：window.__ModuleLoader__.load 拿包，require('react') 给最小实现 ----
let loaded = null;
let loadedChunk = null;
const fakeElement = (type, props, children) => ({ type, props: props ?? {}, children });
class FakeComponent {
  constructor(props) {
    this.props = props ?? {};
    this.state = {};
  }

  setState(next) {
    this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) };
  }
}

const fakeReact = {
  Component: FakeComponent,
  createElement: (type, props, ...children) => fakeElement(type, props, children),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: (init) => ({ current: init }),
};
globalThis.window = {
  __ModuleLoader__: {
    load: (mod) => {
      if (mod.chunk) loadedChunk = mod;
      else loaded = mod;
    },
  },
};
let graphModule = null;
const fakeRequire = (name) => {
  if (name === 'react') return fakeReact;
  if (name === './client.graph.js') {
    if (!loadedChunk) throw new Error('unexpected require: graph chunk not registered');
    if (!graphModule) graphModule = loadedChunk.factory(fakeRequire);
    return graphModule;
  }
  throw new Error(`unexpected require: ${name}`);
};

// eslint-disable-next-line no-new-func
new Function('window', 'require', graphSource)(globalThis.window, fakeRequire);
// eslint-disable-next-line no-new-func
new Function('window', 'require', source)(globalThis.window, fakeRequire);

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  ✗ ${name}\n      ${error?.message ?? error}`);
  }
}

await check('bundle 能加载出 factory', () => {
  assert.ok(loaded, '没有调用 window.__ModuleLoader__.load');
  assert.equal(typeof loaded.factory, 'function');
  assert.ok(loaded.deps?.includes('./client.graph.js'), '入口没声明 graph chunk 依赖');
  assert.ok(loadedChunk && loadedChunk.chunk === 'client.graph.js', 'graph chunk 没注册');
});

const registrations = [];
const ctx = {
  // 可选依赖：apply 里用 ctx.inject([...], cb) 挂 webServer / betterSidebar
  inject: (deps, fn) => fn(ctx),
  get: (name) =>
    ({
      betterSidebar: { registerTab: () => () => {} },
    })[name],
  effect: (fn) => {
    const cleanup = fn();
    return typeof cleanup === 'function' ? cleanup : () => {};
  },
  slots: {
    inject: (name, fn) => fn(),
    register: (spec, component) => {
      registrations.push({ spec, component });
      return () => {};
    },
  },
};

await check('apply 能跑通并注册 main / sidebar.panellist / shell.overlay', () => {
  const mod = loaded.factory(fakeRequire);
  assert.equal(typeof mod.apply, 'function');
  mod.apply(ctx);
  const names = registrations.map((item) => item.spec.name);
  assert.ok(names.includes('main'), `缺 main：${names.join(',')}`);
  assert.ok(names.includes('sidebar.panellist'), `缺 sidebar.panellist：${names.join(',')}`);
  assert.ok(names.includes('shell.overlay'), `缺 shell.overlay：${names.join(',')}`);
});

await check('hooks 只能出现在「hooks 区」标记之前', () => {
  const marker = '// ===== hooks 区结束';
  const at = source.indexOf(marker);
  assert.ok(at >= 0, 'client.js 里没有 hooks 区结束标记');
  const rest = source.slice(at);
  // 到 MemoryPanel 结束（下一个同级 function）为止
  const nextFn = rest.indexOf('\n    function ');
  const segment = nextFn >= 0 ? rest.slice(0, nextFn) : rest;
  const bad = segment.match(/\b(useState|useEffect|useCallback|useMemo|useRef|useLayoutEffect)\s*\(/);
  assert.equal(bad, null, `hooks 区之后出现了 hook：${bad?.[1]}（面板打开/关闭时 hook 数量会变，React 直接崩）`);
});

await check('设置页组件渲染不抛错（抽成独立组件后）', () => {
  const mod = loaded.factory(fakeRequire);
  assert.equal(typeof mod.SettingsView, 'function', 'factory 没导出 SettingsView');
  const tree = mod.SettingsView({ request: async () => ({}), setError: () => {} });
  assert.ok(tree === null || typeof tree === 'object', '设置页返回了奇怪的东西');
});

await check('流水页组件渲染不抛错（抽成独立组件后）', () => {
  const mod = loaded.factory(fakeRequire);
  assert.equal(typeof mod.StreamsView, 'function', 'factory 没导出 StreamsView');
  const tree = mod.StreamsView({ request: async () => ({}), setError: () => {} });
  assert.ok(tree === null || typeof tree === 'object', '流水页返回了奇怪的东西');
});

await check('记忆面板组件渲染不抛错', () => {
  const panel = registrations.find((item) => item.spec.id === 'memory-yuan-panel');
  assert.ok(panel, '没注册 memory-yuan-panel');
  assert.equal(typeof panel.component, 'function');
  const tree = panel.component({});
  assert.ok(tree === null || typeof tree === 'object', '组件返回了奇怪的东西');
});

await check('星图组件渲染不抛错', () => {
  const graph = registrations.find(
    (item) => item.spec && item.spec.name === 'main' && item.spec.key === 'memory-yuan-graph',
  );
  assert.ok(graph, '没注册 GraphTab');
  const tree = graph.component({});
  assert.ok(tree === null || typeof tree === 'object');
});

await check('左栏图标渲染不抛错', () => {
  const icon = registrations.find(
    (item) => item.spec.name === 'sidebar.panellist' && typeof item.component === 'function',
  );
  assert.ok(icon);
  const tree = icon.component({ size: 18 });
  assert.ok(tree && typeof tree === 'object');
});

await check('错误边界能接住错误并显示原文', () => {
  const mod = loaded.factory(fakeRequire);
  assert.equal(typeof mod.ErrorBoundary, 'function', 'factory 没导出 ErrorBoundary');
  assert.equal(typeof mod.ErrorBoundary.getDerivedStateFromError, 'function', '缺 getDerivedStateFromError');
  const instance = new mod.ErrorBoundary({ children: 'ok' });
  instance.state = mod.ErrorBoundary.getDerivedStateFromError(new Error('boom-test'));
  const tree = instance.render();
  const flat = JSON.stringify(tree);
  assert.ok(flat.includes('记忆面板渲染出错了'), '没显示标题');
  assert.ok(flat.includes('boom-test'), '没显示错误原文');
  assert.ok(flat.includes('重试'), '没有重试按钮');
});

await check('面板与星图都包了错误边界', () => {
  const panel = registrations.find((item) => item.spec.id === 'memory-yuan-panel');
  const graph = registrations.find(
    (item) => item.spec && item.spec.name === 'main' && item.spec.key === 'memory-yuan-graph',
  );
  assert.ok(panel && graph, '没找到注册');
  assert.equal(panel.component.name, 'Guarded', '面板没包错误边界');
  assert.equal(graph.component.name, 'Guarded', '星图没包错误边界');
});

console.log(`\nselftest30：${passed} 通过，${failures.length} 失败`);
if (failures.length) process.exitCode = 1;
