package agent

import "strings"

// extractJSONObject 从模型回复里框出 JSON 对象：先剥 ``` 围栏，再取第一个 { 到最后一个 }。
// 模型常会把 JSON 包在代码块里或在前后带一句话，这里只做定位、不做修复——
// 内容仍要交给 json.Unmarshal 判定，解析失败就显式报错，不猜。
func extractJSONObject(raw string) string {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```") {
		if i := strings.IndexByte(text, '\n'); i >= 0 {
			text = text[i+1:]
		}
		text = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(text), "```"))
	}
	if start, end := strings.IndexByte(text, '{'), strings.LastIndexByte(text, '}'); start > 0 && end > start {
		text = text[start : end+1]
	}
	return text
}
