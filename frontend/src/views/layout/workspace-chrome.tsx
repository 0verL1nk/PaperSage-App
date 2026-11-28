import { type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { EMPTY_WORKSPACE_CHROME, WorkspaceChromeContext, useWorkspaceChrome } from './workspace-chrome-context'

/**
 * 手机端顶栏由 WorkspaceLayout 统一持有（48px 硬预算），页面通过 portal 把
 * 自己的「唯一主操作」和「⋯ 低频项」挂进去，避免各页再叠一层工具条。
 */
export function WorkspaceChromeProvider({
  primary,
  overflow,
  closeOverflow,
  children,
}: {
  primary: HTMLElement | null
  overflow: HTMLElement | null
  closeOverflow?: () => void
  children: ReactNode
}) {
  return (
    <WorkspaceChromeContext.Provider
      value={{ primary, overflow, closeOverflow: closeOverflow ?? EMPTY_WORKSPACE_CHROME.closeOverflow }}
    >
      {children}
    </WorkspaceChromeContext.Provider>
  )
}

/** 顶栏右侧唯一主操作（写作=编译，资料库=上传）。 */
export function WorkspaceTopBarAction({ children }: { children: ReactNode }) {
  const { primary } = useWorkspaceChrome()
  return primary ? createPortal(children, primary) : null
}

/** 顶栏 `⋯` 面板里的低频项（编译器、排版组件等）。 */
export function WorkspaceTopBarMenu({ children }: { children: ReactNode }) {
  const { overflow } = useWorkspaceChrome()
  return overflow ? createPortal(children, overflow) : null
}
