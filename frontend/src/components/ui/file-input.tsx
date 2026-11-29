import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * 隐藏的文件选择框：由按钮或拖拽区触发，统一 type=file、键盘可达性与样式。
 * 页面不要手写 <input type="file">（local/no-native-form-control）。
 */
function FileInput({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      data-slot="file-input"
      type="file"
      className={cn("hidden", className)}
      {...props}
    />
  )
}

export { FileInput }
