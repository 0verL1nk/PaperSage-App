/**
 * 编译入口偏好按项目存在 localStorage：导入模板换过入口后，
 * 写作页与检查页必须用同一个入口，否则自检会去扫占位的 main.tex。
 */
const COMPILE_ROOT_STORAGE_PREFIX = 'papersage_compile_root:'

export interface CompileRootPreference {
  path: string
  compiler: string
}

export function loadCompileRoot(projectId: string): CompileRootPreference | null {
  if (!projectId) return null
  try {
    const raw = window.localStorage.getItem(COMPILE_ROOT_STORAGE_PREFIX + projectId)
    const parsed = raw ? JSON.parse(raw) as Partial<CompileRootPreference> | null : null
    if (!parsed || typeof parsed.path !== 'string' || !parsed.path) return null
    return { path: parsed.path, compiler: typeof parsed.compiler === 'string' ? parsed.compiler : 'pdflatex' }
  } catch {
    return null
  }
}

export function saveCompileRoot(projectId: string, preference: CompileRootPreference | null): void {
  if (!projectId) return
  try {
    if (preference) window.localStorage.setItem(COMPILE_ROOT_STORAGE_PREFIX + projectId, JSON.stringify(preference))
    else window.localStorage.removeItem(COMPILE_ROOT_STORAGE_PREFIX + projectId)
  } catch {
    // 存储不可用时只在本次会话生效。
  }
}
