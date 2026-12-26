/**
 * 浏览器信任闸：决定一个 HTTP 请求能不能进记忆路由。
 *
 * 为什么要单独成文件：index.js 里那个内联函数测不到（要造一个 cordis 上下文），
 * 而这块逻辑恰恰是安全边界——第一版是 fail-open（拿不到 connection 服务就放行），
 * 被代码审查指出「认证能力不存在时默认放行 = 等于没有闸」。这里改成 fail-closed：
 *
 *   - 宿主有 connection 服务 → 用它判断（requestRejection / admit）；
 *   - 宿主没有这个服务（老版本 DSH）→ 只信本机回环地址，外部来源一律拒；
 *   - 有服务但它两个方法都不认 → 同样只信本机；
 *   - 判断过程中抛异常 → 拒。
 *
 * 唯一的例外是显式配置 gateRoutes: false（排查用，会整个绕过闸）。
 */
export function makeTrustedRequest({ getConnection, gateRoutes } = {}) {
  // 区分三件事：服务不存在（老宿主，可降级到本机回环）、
  // 服务取不出来（抛错：不信它，直接拒）、服务正常。
  const readConnection = () => {
    if (typeof getConnection !== 'function') return { ok: true, value: undefined };
    try {
      return { ok: true, value: getConnection() };
    } catch {
      return { ok: false, value: null };
    }
  };

  return function trustedRequest(req) {
    if (gateRoutes === false) return true;

    const { ok, value: connection } = readConnection();
    if (!ok) return false;
    const remote = String(req?.socket?.remoteAddress ?? '');
    const isLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';

    if (connection === undefined || connection === null) {
      // 老宿主没有信任服务：只信本机回环。
      return isLoopback;
    }

    try {
      const rejection = connection.requestRejection;
      if (typeof rejection === 'function') {
        return rejection.call(connection, req) === undefined;
      }
      const admit = connection.admit;
      if (typeof admit === 'function') {
        const answer = admit.call(connection, req);
        return answer?.rejection === undefined;
      }
      // 服务在，但接口形状不认识：不猜，只信本机。
      return isLoopback;
    } catch {
      return false;
    }
  };
}

/**
 * 接入 DSH 的 connection:authentication 关联服务。
 *
 * DSH 0.4 起关联服务键名改用 `:`（`connection:authentication`）；
 * 0.3 及以前用 `connection.authentication`。两个键都声明，先就绪的那个生效；
 * 0.4-alpha.1 的兼容层会同时接受旧键，所以回调里用 bound 判重，避免重复绑定。
 *
 * @param {object} ctx Cordis 上下文
 * @param {(loginCtx: object | null) => void} onBind 绑定或解绑时回调
 * @returns {() => void} 清理函数
 */
export function watchAuthentication(ctx, onBind) {
  let bound = null;
  const scopes = [];
  const attach = (key) => {
    try {
      const scope = ctx.inject(['connection', key], (loginCtx) => {
        if (bound) return;
        bound = loginCtx;
        onBind(loginCtx);
        return () => {
          if (bound === loginCtx) {
            bound = null;
            onBind(null);
          }
        };
      });
      if (scope) scopes.push(scope);
    } catch {
      // 旧版 Cordis 可能不认识新键名；另一条兼容键会兜底。
    }
  };
  attach('connection:authentication');
  attach('connection.authentication');
  return () => {
    for (const scope of scopes) {
      try {
        scope?.dispose?.();
      } catch {}
    }
    if (bound !== null) {
      bound = null;
      onBind(null);
    }
  };
}
