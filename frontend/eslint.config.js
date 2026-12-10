import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import noBannedCopy from './eslint-rules/no-banned-copy.mjs'
import noExternalCdn from './eslint-rules/no-external-cdn.mjs'
import noRawPaletteColor from './eslint-rules/no-raw-palette-color.mjs'
import noNativeFormControl from './eslint-rules/no-native-form-control.mjs'

// flat config 里同一插件只能有一处定义；本地规则共用一个对象，各自在独立 config 块按适用范围启用。
const localPlugin = {
  rules: {
    'no-banned-copy': noBannedCopy,
    'no-external-cdn': noExternalCdn,
    'no-raw-palette-color': noRawPaletteColor,
    'no-native-form-control': noNativeFormControl,
  },
}

export default defineConfig([
  // public/latex-engines 是构建出来的 WASM 绑定与类型声明，不参与源码 lint。
  globalIgnores(['dist', 'public/latex-engines']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    files: ['src/components/ui/**/*.{ts,tsx}', 'src/app/router.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    // 过期豁免即报错：src 里不得留下无用的 eslint-disable（生成的 public/latex-engines 不在此范围）。
    files: ['src/**/*.{ts,tsx}'],
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },
  {
    // 用户可见文案禁用内部术语（词表唯一来源 eslint-rules/banned-copy.mjs，口径见 docs/frontend/ux-copy.md）。
    // 本规则不允许行内豁免或按文件豁免；确需技术文案时收敛到共享组件后在 config 单点例外。
    files: ['src/views/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}', 'src/services/errors.ts'],
    ignores: ['src/components/ui/**', 'src/**/*.test.{ts,tsx}'],
    plugins: { local: localPlugin },
    rules: {
      'local/no-banned-copy': 'error',
    },
  },
  {
    // 可用性门禁：公共 CDN（unpkg/jsdelivr/cdnjs）在国内常超时，资源必须随构建自托管。
    // 测试文件不参与打包，允许在断言里出现 CDN 字符串。
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    plugins: { local: localPlugin },
    rules: {
      'local/no-external-cdn': 'error',
    },
  },
  {
    // 设计系统门禁：状态色只用语义 token，表单控件只用 components/ui 原语。
    // 不允许行内豁免；例外只在本 config 单点声明（文件类型色板、ui 原语与测试）。
    // frontend/index.html 的首屏内联样式是唯一不在 ESLint 覆盖内的裸色值：它必须早于
    // CSS bundle 生效、不能引用 CSS 变量，也不是 Tailwind 类名（本规则只匹配类名写法）。
    // 豁免理由与 token 同步责任写在 index.html 的 <style> 注释里。
    files: ['src/views/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'],
    ignores: [
      'src/components/ui/**',
      'src/**/*.test.{ts,tsx}',
      'src/views/projects/file-tree-icons.tsx',
    ],
    plugins: { local: localPlugin },
    rules: {
      'local/no-raw-palette-color': 'error',
      'local/no-native-form-control': 'error',
    },
  },
])
