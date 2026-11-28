import { createContext, useContext } from 'react'

/** 手机端顶栏插槽：primary=唯一主操作，overflow=⋯ 面板低频项。 */
export interface WorkspaceChromeSlots {
  primary: HTMLElement | null
  overflow: HTMLElement | null
  closeOverflow: () => void
}

export const EMPTY_WORKSPACE_CHROME: WorkspaceChromeSlots = {
  primary: null,
  overflow: null,
  closeOverflow: () => {},
}

export const WorkspaceChromeContext = createContext<WorkspaceChromeSlots>(EMPTY_WORKSPACE_CHROME)

/** 供 `⋯` 面板内的条目在选中后收起面板。 */
export function useWorkspaceChrome() {
  return useContext(WorkspaceChromeContext)
}
