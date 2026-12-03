// Package reviewdim 是检查维度注册表的叶子包：review（规划与执行）与 research（落库校验）
// 共用同一份定义，避免「规划时拦住了、直写产物时没拦」的旁路。
// 维度只决定「问模型什么」，不预设任何结论。
package reviewdim

import "github.com/0verL1nk/GraduateProject/server/internal/store"

// Dimension 是一个语义检查维度。
type Dimension struct {
	Key         string   `json:"key"`
	Label       string   `json:"label"`
	Scope       string   `json:"scope"` // chapter | collection
	Description string   `json:"description"`
	Scenarios   []string `json:"scenarios,omitempty"`
}

var registry = []Dimension{
	{
		Key: "goal_conclusion", Label: "章节计划对齐", Scope: "chapter",
		Description: "章节计划中的目标、职责与研究问题，是否与正文实际结论一致。",
	},
	{
		Key: "evidence_support", Label: "论断证据支撑", Scope: "chapter",
		Description: "关键论断是否有已读资料或原文证据支撑；无据或过度断言逐条指出。",
	},
	{
		Key: "norm_compliance", Label: "学术规范合规", Scope: "chapter",
		Description: "是否符合作者已采用且锁定版本的学术规范条目。",
	},
	{
		Key: "cross_section", Label: "章节间重复/矛盾", Scope: "collection",
		Description: "不同章节之间的重复表述或相互矛盾（样本量、对象、方法、结论等）。",
	},
	{
		Key: "terminology_consistency", Label: "术语与符号统一", Scope: "collection",
		Description: "同一概念、符号、单位在不同章节的叫法、定义与口径是否一致。",
	},
	{
		Key: "thesis_engineering_closure", Label: "设计—实现—测试—结论闭环", Scope: "collection",
		Description: "本科毕设的设计、实现、测试与结论是否形成闭环。",
		Scenarios:   []string{store.ScenarioUndergraduateThesis},
	},
	{
		Key: "paper_contribution_closure", Label: "贡献—方法—结果—结论一致性", Scope: "collection",
		Description: "学术小论文声明的贡献、采用的方法、实验结果与结论是否一致。",
		Scenarios:   []string{store.ScenarioIntroPaper},
	},
}

// 早期报告固定跑这四项；scope 缺省的历史记录按它校验。
var legacyKeys = []string{"goal_conclusion", "evidence_support", "cross_section", "norm_compliance"}

// All 返回全部维度（只读，调用方不得修改）。
func All() []Dimension { return registry }

// ForScenario 返回该场景可用的维度（顺序稳定，前端直接渲染）。
func ForScenario(scenario string) []Dimension {
	out := make([]Dimension, 0, len(registry))
	for _, d := range registry {
		if allowed(d, scenario) {
			out = append(out, d)
		}
	}
	return out
}

// Lookup 按 key 取维度定义；不存在时 ok=false。
func Lookup(key string) (Dimension, bool) {
	for _, d := range registry {
		if d.Key == key {
			return d, true
		}
	}
	return Dimension{}, false
}

// Known 判断 key 是否是注册维度（不区分场景）。
func Known(key string) bool {
	_, ok := Lookup(key)
	return ok
}

// Allowed 判断维度是否适用于该场景（错场景返回 false）。
func Allowed(scenario, key string) bool {
	d, ok := Lookup(key)
	return ok && allowed(d, scenario)
}

// LegacyKeys 返回旧四维；scope 缺省的历史报告只能使用这些 key。
func LegacyKeys() []string { return legacyKeys }

// IsLegacy 判断 key 是否属于旧四维。
func IsLegacy(key string) bool {
	for _, k := range legacyKeys {
		if k == key {
			return true
		}
	}
	return false
}

func allowed(d Dimension, scenario string) bool {
	if len(d.Scenarios) == 0 {
		return true
	}
	for _, s := range d.Scenarios {
		if s == scenario {
			return true
		}
	}
	return false
}
