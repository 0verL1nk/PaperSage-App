/**
 * Centralized API route definitions.
 * All endpoint URLs are defined here to avoid scattering across service files.
 */

const V1 = '/api/v1'

// --- 服务能力（裸 JSON，不带信封）---
export const SYSTEM = {
  health: '/health',
} as const

// --- Auth ---
export const AUTH = {
  login: `${V1}/auth/login`,
  me: `${V1}/auth/me`,
  register: `${V1}/auth/register`,
  logout: `${V1}/auth/logout`,
  refresh: `${V1}/auth/refresh`,
  passwordResetRequest: `${V1}/auth/password-reset/request`,
  passwordResetConfirm: `${V1}/auth/password-reset/confirm`,
  emailCodeSend: `${V1}/auth/email-code/send`,
  emailCodeVerify: `${V1}/auth/email-code/verify`,
  password: `${V1}/auth/password`,
} as const

// --- Projects ---
export const PROJECTS = {
  list: `${V1}/projects/`,
  detail: (id: string) => `${V1}/projects/${id}`,
  groups: `${V1}/projects/groups`,
  groupDetail: (id: string) => `${V1}/projects/groups/${id}`,
  trash: `${V1}/projects/trash`,
  restoreProject: (id: string) => `${V1}/projects/trash/project/${id}/restore`,
  deleteProjectPermanently: (id: string) => `${V1}/projects/trash/project/${id}`,
} as const

// --- Scenarios (public read-only) ---
export const SCENARIOS = {
  list: `${V1}/scenarios`,
} as const

// --- Project writing state ---
export const WRITING_STATE = {
  project: (projectId: string) => `${V1}/projects/${projectId}/writing-state`,
} as const

// --- Documents ---
export const DOCUMENTS = {
  listByProject: (projectId: string) => `${V1}/projects/${projectId}/documents`,
  listByFolder: (folderId: string) => `${V1}/folders/${folderId}/documents`,
  preview: (id: string) => `${V1}/documents/${id}/preview`,
  move: (id: string) => `${V1}/documents/${id}/move`,
  remark: (id: string) => `${V1}/documents/${id}/remark`,
  delete: (id: string) => `${V1}/documents/${id}`,
  upload: `${V1}/documents/upload`,
  confirm: (documentId: string) => `${V1}/documents/${documentId}/confirm`,
} as const

// --- Folders ---
export const FOLDERS = {
  listByProject: (projectId: string) => `${V1}/projects/${projectId}/folders`,
  create: `${V1}/folders`,
  delete: (id: string) => `${V1}/folders/${id}`,
} as const

// --- LaTeX ---
export const LATEX = {
  files: (projectId: string) => `${V1}/projects/${projectId}/latex-files/`,
  fileContent: (projectId: string, path: string) =>
    `${V1}/projects/${projectId}/latex-files/${encodeURIComponent(path)}`,
  renameFile: (projectId: string, path: string) =>
    `${V1}/projects/${projectId}/latex-files/${encodeURIComponent(path)}/rename`,
  renameFolder: (projectId: string) =>
    `${V1}/projects/${projectId}/latex-files/folder/rename`,
  deleteFolder: (projectId: string) =>
    `${V1}/projects/${projectId}/latex-files/folder`,
  moveFile: (projectId: string, path: string) =>
    `${V1}/projects/${projectId}/latex-files/${encodeURIComponent(path)}/move`,
  compile: (projectId: string) => `${V1}/projects/${projectId}/latex/compile/`,
  browserCompile: (projectId: string) => `${V1}/projects/${projectId}/latex/compile/browser`,
  browserCompileResult: (projectId: string, jobId: string) =>
    `${V1}/projects/${projectId}/latex/compile/${jobId}/browser-result`,
  browserCompileFailure: (projectId: string, jobId: string) =>
    `${V1}/projects/${projectId}/latex/compile/${jobId}/browser-failure`,
  browserCompileHeartbeat: (projectId: string, jobId: string) =>
    `${V1}/projects/${projectId}/latex/compile/${jobId}/browser-heartbeat`,
  compileStatus: (projectId: string, jobId: string) =>
    `${V1}/projects/${projectId}/latex/compile/${jobId}/status/`,
  compileHistory: (projectId: string) =>
    `${V1}/projects/${projectId}/latex/compile/history/`,
  outputZip: (projectId: string, buildId: string) =>
    `${V1}/projects/${projectId}/latex/output/${buildId}/output.zip`,
  outputPdf: (projectId: string, buildId: string) =>
    `${V1}/projects/${projectId}/latex/output/${buildId}/pdf`,
} as const

// --- Version history（项目版本）---
export const VERSIONS = {
  list: (projectId: string) => `${V1}/projects/${projectId}/version-snapshots`,
  create: (projectId: string) => `${V1}/projects/${projectId}/version-snapshots`,
  auto: (projectId: string) => `${V1}/projects/${projectId}/version-snapshots/auto`,
  remove: (projectId: string, versionId: string) =>
    `${V1}/projects/${projectId}/version-snapshots/${versionId}`,
  restore: (projectId: string, versionId: string) =>
    `${V1}/projects/${projectId}/version-snapshots/${versionId}/restore`,
  files: (projectId: string, versionId: string) =>
    `${V1}/projects/${projectId}/version-snapshots/${versionId}/files`,
  diff: (projectId: string, versionId: string) =>
    `${V1}/projects/${projectId}/version-snapshots/${versionId}/diff`,
  raw: (projectId: string, versionId: string) =>
    `${V1}/projects/${projectId}/version-snapshots/${versionId}/raw`,
} as const

// --- Compile diagnostics（浏览器 WASM 编译失败诊断）---
export const DIAGNOSTICS = {
  report: `${V1}/compile-diagnostics`,
} as const

// --- Settings ---
export const SETTINGS = {
  all: `${V1}/settings`,
  category: (category: string) => `${V1}/settings/${category}`,
  agentTest: `${V1}/settings/agent/test`,
} as const

// --- Agent ---
export const AGENT = {
  conversations: (projectId: string) => `${V1}/projects/${projectId}/agent/conversations`,
  conversation: (conversationId: string) => `${V1}/agent/conversations/${conversationId}`,
  messages: (conversationId: string) => `${V1}/agent/conversations/${conversationId}/messages`,
  /** 刷新后找回该会话仍在执行的 Run */
  activeRun: (conversationId: string) => `${V1}/agent/conversations/${conversationId}/runs/active`,
  /** 模式 B：先建 Run 再订阅事件 */
  createRun: (conversationId: string) => `${V1}/agent/conversations/${conversationId}/runs`,
  runEvents: (runId: string, afterSeq?: number) =>
    `${V1}/agent/runs/${runId}/events${afterSeq ? `?afterSeq=${afterSeq}` : ''}`,
  runEvidence: (runId: string) => `${V1}/agent/runs/${runId}/evidence`,
  cancelRun: (runId: string) => `${V1}/agent/runs/${runId}/cancel`,
  retryRun: (runId: string) => `${V1}/agent/runs/${runId}/retry`,
  suggestions: (projectId: string) => `${V1}/projects/${projectId}/agent/suggestions`,
  proposals: (projectId: string, status?: string) =>
    `${V1}/projects/${projectId}/agent/proposals${status ? `?status=${status}` : ''}`,
/** 一次性真模型调用：编译报错根因 + 可确认修复 Diff（不是 Agent Run） */
  compileDiagnosis: (projectId: string) => `${V1}/projects/${projectId}/agent/compile-diagnosis`,
  /** 实验数据表格 → 有据分析草稿（一次同步模型调用） */
  experimentAnalysis: (projectId: string) => `${V1}/projects/${projectId}/agent/experiment-analysis`,
  applyProposal: (id: string) => `${V1}/agent/change-proposals/${id}/apply`,
  rejectProposal: (id: string) => `${V1}/agent/change-proposals/${id}/reject`,
  undoProposal: (id: string) => `${V1}/agent/change-proposals/${id}/undo`,
  artifact: (id: string) => `${V1}/agent/artifacts/${id}`,
} as const

// --- Review runs（检查任务）---
export const REVIEW = {
  options: (projectId: string) => `${V1}/projects/${projectId}/review/options`,
  runs: (projectId: string) => `${V1}/projects/${projectId}/review-runs`,
  run: (projectId: string, runId: string) => `${V1}/projects/${projectId}/review-runs/${runId}`,
  runEvents: (projectId: string, runId: string) =>
    `${V1}/projects/${projectId}/review-runs/${runId}/events`,
  cancelRun: (projectId: string, runId: string) =>
    `${V1}/projects/${projectId}/review-runs/${runId}/cancel`,
} as const

// --- 文献元数据（DOI / arXiv）---
export const CITATIONS = {
  resolve: `${V1}/citations/resolve`,
} as const

// --- 结构化文献库（HELE-120）---
export const REFERENCES = {
  list: (projectId: string) => `${V1}/projects/${projectId}/references`,
  import: (projectId: string) => `${V1}/projects/${projectId}/references/import`,
  sync: (projectId: string) => `${V1}/projects/${projectId}/references/sync`,
  usage: (projectId: string) => `${V1}/projects/${projectId}/references/usage`,
  reference: (projectId: string, referenceId: string) =>
    `${V1}/projects/${projectId}/references/${referenceId}`,
  restore: (projectId: string, referenceId: string) =>
    `${V1}/projects/${projectId}/references/${referenceId}/restore`,
  reindex: (projectId: string, referenceId: string) =>
    `${V1}/projects/${projectId}/references/${referenceId}/source/reindex`,
  source: (projectId: string, referenceId: string) =>
    `${V1}/projects/${projectId}/references/${referenceId}/source`,
} as const

// --- Research organization artifacts ---
// --- 学术规范资源库 ---
export const NORMS = {
  packs: `${V1}/norms/packs`,
  pack: (packId: string) => `${V1}/norms/packs/${packId}`,
  entries: `${V1}/norms/entries`,
  entry: (entryId: string) => `${V1}/norms/entries/${entryId}`,
  projectNorms: (projectId: string) => `${V1}/projects/${projectId}/norms`,
  adopt: (projectId: string) => `${V1}/projects/${projectId}/norms/adopt`,
  adoption: (projectId: string, entryId: string) => `${V1}/projects/${projectId}/norms/${entryId}`,
} as const

// --- 资料变更后的待复查标记 ---
export const RECHECK = {
  list: (projectId: string, status: 'open' | 'resolved') =>
    `${V1}/projects/${projectId}/recheck-marks?status=${status}`,
  resolve: (projectId: string, markId: string) =>
    `${V1}/projects/${projectId}/recheck-marks/${markId}/resolve`,
} as const

// --- AI 用量（个人 / 管理端） ---
export const AI_USAGE = {
  personal: `${V1}/ai-usage`,
  admin: `${V1}/admin/ai-usage`,
  export: `${V1}/admin/ai-usage/export`,
} as const

export const RESEARCH = {
  list: (projectId: string) => `${V1}/projects/${projectId}/research-artifacts`,
  create: (projectId: string) => `${V1}/projects/${projectId}/research-artifacts`,
  revision: (artifactId: string, revision: number) => `${V1}/research-artifacts/${artifactId}/revisions/${revision}`,
  addRevision: (artifactId: string) => `${V1}/research-artifacts/${artifactId}/revisions`,
  adopt: (artifactId: string) => `${V1}/research-artifacts/${artifactId}/adopt`,
  reject: (artifactId: string) => `${V1}/research-artifacts/${artifactId}/reject`,
  restore: (artifactId: string) => `${V1}/research-artifacts/${artifactId}/restore`,
  delete: (artifactId: string) => `${V1}/research-artifacts/${artifactId}`,
} as const
