import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import * as agentApi from '@/services/agent-api'
import { describeAgentError } from '@/services/agent-errors'
import { latexKeys } from '@/lib/query-keys'
import type { ParagraphFocus } from '@/lib/latex/paragraph'

/**
 * 动态写作建议的触发层。
 *
 * 默认「专注写作」：不自动建 Run，只有用户点「批注本段」才发请求。
 * Opt-In 自动检查默认关闭；开启后：
 * - 段落完成（光标离开刚编辑的段落 / 空行 / 标题）→ 3s 后检查该段；
 * - 仍停在本段继续写 → 停止输入 8s 后才检查。
 * 不在连续输入中弹窗、不抢焦点、不 toast，结果只进侧栏徽标。
 */

const AUTO_STORAGE_KEY = 'papersage.writing-suggestion.auto'
export const AUTO_CHECK_IDLE_MS = 8000
export const AUTO_PARAGRAPH_DONE_MS = 3000

export interface SuggestionFocusTarget {
  filePath: string
  focus: ParagraphFocus
}

export type SuggestionNotice = { kind: 'ok' | 'skip' | 'error'; text: string }

export interface RewriteRequest {
  mode: agentApi.RewriteMode
  instruction?: string
}

/** 会话内记住每次改写用的选区与模式，「重新生成」才不用重选。刷新即失效。 */
const rewriteMemory = new Map<string, { target: SuggestionFocusTarget; request: RewriteRequest }>()

const SKIP_TEXT: Record<agentApi.SuggestionSkipReason, string> = {
  pending: '本段已有待处理批注，先处理完再试。',
  duplicate: '本段刚批注过，修改或处理完已有批注后再试。',
  running: '正在批注上一段，稍等片刻。',
  rate_limited: '批注太频繁，稍后再试。',
  too_short: '这一段还太短，写完一两句再试。',
}

export function useWritingSuggestion(
  projectId: string,
  getFocus: () => SuggestionFocusTarget | null,
  enabled: boolean,
  beforeApply?: () => Promise<void>,
  afterApply?: (proposal: agentApi.AgentChangeProposal) => void,
) {
  const queryClient = useQueryClient()
  const proposalsQuery = useQuery({
    queryKey: ['agent-proposals', projectId, 'visible'],
    // 不带 status：待处理之外还要保留刚应用的卡片，用户才能一键撤销。
    queryFn: () => agentApi.listProposals(projectId),
    enabled: enabled && !!projectId,
  })
  const [autoCheck, setAutoCheckState] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.localStorage.getItem(AUTO_STORAGE_KEY) === '1'
  })
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState<SuggestionNotice | null>(null)
  const [lastCheckedText, setLastCheckedText] = useState('')
  const lastEdited = useRef<SuggestionFocusTarget | null>(null)
  const autoChecked = useRef(new Set<string>())
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const checkingRef = useRef(false)
  const streamRef = useRef<AbortController | null>(null)

  // 列表只展示待处理与最近 24 小时内已应用/已撤销的建议；其余状态留在审计里。
  const visible = (proposalsQuery.data ?? []).filter((p) => {
    if (p.status === 'pending') return true
    if (p.status !== 'applied' && p.status !== 'reverted') return false
    if (!p.createdAt) return true
    return Date.now() - new Date(p.createdAt).getTime() < 24 * 60 * 60 * 1000
  })
  const pending = visible.filter((p) => p.status === 'pending')

  const clearTimers = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    if (doneTimer.current) clearTimeout(doneTimer.current)
    idleTimer.current = null
    doneTimer.current = null
  }, [])

  const setAutoCheck = useCallback((next: boolean) => {
    setAutoCheckState(next)
    if (!next) clearTimers()
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AUTO_STORAGE_KEY, next ? '1' : '0')
    }
  }, [clearTimers])

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['agent-proposals', projectId] }),
    [projectId, queryClient],
  )

  const refreshAfterDecision = useCallback(async (proposal: agentApi.AgentChangeProposal, content?: string) => {
    await invalidate()
    await queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    if (content !== undefined) {
      // 服务端已把写入后的正文带回：直接写缓存，省一次整份回拉与预检。
      queryClient.setQueryData(
        latexKeys.content(projectId, proposal.filePath),
        { path: proposal.filePath, content },
      )
      return
    }
    await queryClient.invalidateQueries({ queryKey: latexKeys.content(projectId, proposal.filePath) })
  }, [invalidate, projectId, queryClient])

  const applyComment = useCallback(async (proposal: agentApi.AgentChangeProposal) => {
    // 采纳前先落盘本地草稿：否则旧缓冲会在采纳后覆盖服务端的新正文
    if (beforeApply) await beforeApply()
    const applied = await agentApi.applyProposal(proposal.id)
    // 服务端已写入，但编辑器缓冲有本地修改时不会自动刷新；
    // 交给页面用 executeEdits 同步，才能保留 Monaco 原生撤销栈（Ctrl+Z）。
    afterApply?.(proposal)
    await refreshAfterDecision(proposal, applied.content)
  }, [afterApply, beforeApply, refreshAfterDecision])

  const rejectComment = useCallback(async (
    proposal: agentApi.AgentChangeProposal, reasonCode?: string, note?: string,
  ) => {
    await agentApi.rejectProposal(proposal.id, reasonCode, note)
    await invalidate()
  }, [invalidate])

  const undoComment = useCallback(async (proposal: agentApi.AgentChangeProposal) => {
    await agentApi.undoProposal(proposal.id)
    await refreshAfterDecision(proposal)
  }, [refreshAfterDecision])

  const runCheck = useCallback(
    async (
      trigger: agentApi.SuggestionTrigger,
      override?: SuggestionFocusTarget,
      rewrite?: RewriteRequest,
    ) => {
      if (!enabled || checkingRef.current) return
      const target = override ?? getFocus()
      if (!target) {
        setNotice({ kind: 'skip', text: rewrite ? '先选中要改写的文字。' : '把光标放在正文段落里再批注。' })
        return
      }
      const text = target.focus.paragraphText
      if (rewrite ? !text.trim() : [...text.trim()].length < 20) {
        setNotice({ kind: 'skip', text: rewrite ? '先选中要改写的文字。' : '这一段还太短，写完一两句再试。' })
        return
      }
      // 同一段文本只自动检查一次；手动检查也登记，避免随后自动重复。
      autoChecked.current.add(`${target.filePath}\u0000${text}`)
      checkingRef.current = true
      setChecking(true)
      setNotice(null)
      const toolsSeen = new Set<string>()
      let proposalID = ''
      try {
        const result = await agentApi.createSuggestion(projectId, {
          filePath: target.filePath,
          paragraphText: text,
          sectionPath: target.focus.sectionPath,
          trigger,
          clientRequestId: crypto.randomUUID(),
          ...(rewrite ? { rewrite: { mode: rewrite.mode, instruction: rewrite.instruction } } : {}),
        })
        if ('skipped' in result) {
          setNotice({ kind: 'skip', text: SKIP_TEXT[result.skipped] ?? '本次没有检查：稍后再试。' })
          return
        }
        const controller = new AbortController()
        streamRef.current = controller
        await agentApi.streamRun(result.runId, {
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'tool-input-available') {
              const name = typeof event.toolName === 'string' ? event.toolName : ''
              if (name) toolsSeen.add(name)
            }
            if (event.type === 'data-proposal') {
              const data = (event.data ?? {}) as { id?: string }
              if (data.id) proposalID = data.id
            }
          },
        })
        setLastCheckedText(text)
        await invalidate()
        if (proposalID && rewrite) {
          // 记住这次用的选区与模式，卡片上的「重新生成」直接复用。
          rewriteMemory.set(proposalID, { target, request: rewrite })
        }
        if (proposalID) {
          setNotice({
            kind: 'ok',
            text: rewrite ? '已生成改写建议，确认后才会替换原文。' : '已生成批注，请在右侧查看。',
          })
        } else if (toolsSeen.has('skip_suggestion')) {
          setNotice({ kind: 'ok', text: '本段暂未发现需要修改的问题。' })
        } else {
          setNotice({
            kind: 'error',
            text: rewrite
              ? '这段暂时没有可用的改写，请调整要求或稍后再试。'
              : '本次未生成可采纳的批注，可稍后再试。',
          })
        }
      } catch (error) {
        setNotice({ kind: 'error', text: describeAgentError(error) })
      } finally {
        streamRef.current = null
        checkingRef.current = false
        setChecking(false)
      }
    },
    [enabled, getFocus, invalidate, projectId],
  )

  const checkNow = useCallback(() => runCheck('manual'), [runCheck])

  const rewriteSelection = useCallback(
    (request: RewriteRequest, target?: SuggestionFocusTarget) => runCheck('manual', target, request),
    [runCheck],
  )

  /** 用同一选区与模式再跑一次；会话里没记录（刷新过）就请用户重新选中。 */
  const regenerate = useCallback((proposalID: string) => {
    const remembered = rewriteMemory.get(proposalID)
    if (!remembered) {
      setNotice({ kind: 'skip', text: '请重新选中这段文字再改写。' })
      return
    }
    void runCheck('manual', remembered.target, remembered.request)
  }, [runCheck])

  const autoCheckParagraph = useCallback(
    (target: SuggestionFocusTarget) => {
      if (!enabled || !autoCheck || checkingRef.current) return
      if ([...target.focus.paragraphText.trim()].length < 20) return
      if (autoChecked.current.has(`${target.filePath}\u0000${target.focus.paragraphText}`)) return
      void runCheck('auto', target)
    },
    [autoCheck, enabled, runCheck],
  )

  /**
   * 编辑器每次内容变化调用：记住最后编辑的段落，并排一个 8s 段内空闲检查。
   * 用户继续在段内输入会重置计时；光标离开该段则由 notifyCursorMove 走 3s。
   */
  const notifyActivity = useCallback(() => {
    if (!enabled || !autoCheck) return
    const target = getFocus()
    if (!target) return
    lastEdited.current = target
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null
      const current = lastEdited.current
      const now = getFocus()
      if (!current || !now) return
      if (now.filePath !== current.filePath || now.focus.paragraphText !== current.focus.paragraphText) return
      autoCheckParagraph(current)
    }, AUTO_CHECK_IDLE_MS)
  }, [autoCheck, enabled, autoCheckParagraph, getFocus])

  /**
   * 光标移动时调用：离开刚编辑的段落即视为段落完成，3s 后检查该段。
   * 仍在同一段内移动不会触发。
   */
  const notifyCursorMove = useCallback(() => {
    if (!enabled || !autoCheck) return
    const edited = lastEdited.current
    if (!edited) return
    const now = getFocus()
    if (now && now.filePath === edited.filePath && now.focus.paragraphText === edited.focus.paragraphText) return
    if (idleTimer.current) {
      clearTimeout(idleTimer.current)
      idleTimer.current = null
    }
    if (doneTimer.current) clearTimeout(doneTimer.current)
    doneTimer.current = setTimeout(() => {
      doneTimer.current = null
      // 3s 内用户又回到该段继续写：撤销「段落完成」，交给 8s 段内计时。
      const current = lastEdited.current ?? edited
      const now = getFocus()
      if (now && now.filePath === current.filePath && now.focus.paragraphText === current.focus.paragraphText) return
      autoCheckParagraph(current)
    }, AUTO_PARAGRAPH_DONE_MS)
  }, [autoCheck, enabled, autoCheckParagraph, getFocus])

  useEffect(
    () => () => {
      if (idleTimer.current) clearTimeout(idleTimer.current)
      if (doneTimer.current) clearTimeout(doneTimer.current)
      streamRef.current?.abort()
    },
    [],
  )

  return {
    pending,
    visible,
    pendingCount: pending.length,
    checking,
    notice,
    lastCheckedText,
    autoCheck,
    setAutoCheck,
    checkNow,
    rewriteSelection,
    regenerate,
    notifyActivity,
    notifyCursorMove,
    applyComment,
    rejectComment,
    undoComment,
    refetch: proposalsQuery.refetch,
    isLoading: proposalsQuery.isLoading,
    isError: proposalsQuery.isError,
  }
}
