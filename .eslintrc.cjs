// 两件事：① 用 react-hooks 规则把「hook 写错位置」变成会报错的东西
//          ② 用 max-lines / complexity 把「文件越写越长」变成会报警的东西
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
    // 单个文件超过 400 行，说明它在做两件事以上（设计文档 16.1）
    'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
    // 单个函数太绕，说明该抽子函数了
    complexity: ['warn', 15],
  },
  overrides: [
    {
      // 现状豁免：这个文件还没拆完（设计文档第 10 步会拆成多个视图组件）。
      // 拆完之后把这条 overrides 删掉，让 max-lines 重新管它。
      files: ['lib/client.js'],
      rules: { 'max-lines': 'off' },
    },
  ],
  ignorePatterns: ['node_modules/', 'scripts/', 'docs/'],
};
