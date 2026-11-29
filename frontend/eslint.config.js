import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import noBannedCopy from './eslint-rules/no-banned-copy.mjs'

export default defineConfig([
  globalIgnores(['dist']),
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
    files: ['src/components/ui/**/*.{ts,tsx}', 'src/app/router.tsx', 'src/routes/**/*.{ts,tsx}'],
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
    plugins: {
      local: { rules: { 'no-banned-copy': noBannedCopy } },
    },
    rules: {
      'local/no-banned-copy': 'error',
    },
  },
])
