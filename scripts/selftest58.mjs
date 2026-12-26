import assert from 'node:assert/strict';
import { makeTrustedRequest, watchAuthentication } from '../lib/gate.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

const loopback = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
const external = { socket: { remoteAddress: '10.1.2.3' }, headers: {} };

check('没有 connection 服务时，本机回环放行', () => {
  const trusted = makeTrustedRequest({ getConnection: () => undefined });
  assert.equal(trusted(loopback), true);
});

check('没有 connection 服务时，外部来源拒绝（fail-closed）', () => {
  const trusted = makeTrustedRequest({ getConnection: () => undefined });
  assert.equal(trusted(external), false);
});

check('gateRoutes:false 显式绕过', () => {
  const trusted = makeTrustedRequest({ getConnection: () => undefined, gateRoutes: false });
  assert.equal(trusted(external), true);
});

check('requestRejection 返回 403 就拒绝，返回 undefined 就放行', () => {
  const deny = makeTrustedRequest({
    getConnection: () => ({ requestRejection: () => 403 }),
  });
  assert.equal(deny(external), false);
  const allow = makeTrustedRequest({
    getConnection: () => ({ requestRejection: () => undefined }),
  });
  assert.equal(allow(external), true);
});

check('只有 admit 时按 rejection 字段判断', () => {
  const deny = makeTrustedRequest({
    getConnection: () => ({ admit: () => ({ rejection: 403 }) }),
  });
  assert.equal(deny(external), false);
  const allow = makeTrustedRequest({
    getConnection: () => ({ admit: () => ({ peer: { id: 'x' } }) }),
  });
  assert.equal(allow(external), true);
});

check('connection 在但接口形状不认识时只信本机；取服务抛错则拒绝', () => {
  const odd = makeTrustedRequest({ getConnection: () => ({}) });
  assert.equal(odd(loopback), true);
  assert.equal(odd(external), false);
  const boom = makeTrustedRequest({
    getConnection: () => {
      throw new Error('boom');
    },
  });
  assert.equal(boom(loopback), false);
});

function makeAuthCtx(available) {
  const log = [];
  const ctx = {
    inject(deps, callback) {
      const key = deps[deps.length - 1];
      log.push(`inject:${key}`);
      if (!deps.every((dep) => available.has(dep))) {
        return { dispose() {} };
      }
      let cleanup;
      const scope = {
        dispose() {
          if (typeof cleanup === 'function') cleanup();
        },
      };
      cleanup = callback({ key });
      log.push(`bind:${key}`);
      return scope;
    },
  };
  return { ctx, log };
}

check('认证服务键：0.4 优先 connection:authentication', () => {
  const { ctx, log } = makeAuthCtx(new Set(['connection', 'connection:authentication']));
  let bound = null;
  const off = watchAuthentication(ctx, (value) => {
    bound = value;
  });
  assert.deepEqual(log, [
    'inject:connection:authentication',
    'bind:connection:authentication',
    'inject:connection.authentication',
  ]);
  assert.equal(bound.key, 'connection:authentication');
  off();
  assert.equal(bound, null);
});

check('认证服务键：0.3 回退 connection.authentication', () => {
  const { ctx, log } = makeAuthCtx(new Set(['connection', 'connection.authentication']));
  let bound = null;
  const off = watchAuthentication(ctx, (value) => {
    bound = value;
  });
  assert.deepEqual(log, [
    'inject:connection:authentication',
    'inject:connection.authentication',
    'bind:connection.authentication',
  ]);
  assert.equal(bound.key, 'connection.authentication');
  off();
  assert.equal(bound, null);
});

check('认证服务键：兼容层两个键都认时只绑定一次', () => {
  const { ctx, log } = makeAuthCtx(
    new Set(['connection', 'connection:authentication', 'connection.authentication']),
  );
  const binds = [];
  const off = watchAuthentication(ctx, (value) => binds.push(value));
  assert.deepEqual(binds.map((item) => item?.key ?? null), ['connection:authentication']);
  assert.equal(log.filter((line) => line.startsWith('inject:')).length, 2);
  off();
  assert.deepEqual(binds.map((item) => item?.key ?? null), ['connection:authentication', null]);
});

console.log(`\n${passed} 项全过`);
