// 只做一件事：用 react-hooks 规则把「hook 写错位置」变成会报错的东西。
// 以前这类问题是人肉发现的——面板打开时 hook 数量一变，React 直接崩，整块面板没了。
module.exports = {
  root: true,
  env: { browser: true, es2022: true, node: true },
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  plugins: ['react-hooks'],
  rules: {
    // 必须顶层调用、不能写在 if/for/回调里、顺序必须稳定
    'react-hooks/rules-of-hooks': 'error',
    // 依赖数组漏项：先当警告，不挡构建
    'react-hooks/exhaustive-deps': 'warn',
  },
  ignorePatterns: ['node_modules/', 'scripts/', 'docs/'],
};
