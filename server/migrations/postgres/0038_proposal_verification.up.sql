-- 建议的独立语义核查结论（HELE-119 §2.4 / HELE-121 验收 #4）。
-- 由真模型对「这条改动有没有被它自己声明的依据支持」单独判一次，与产出建议
-- 的那次调用分开。核查没做成时写 unverified，理由记在 verification_reason，
-- 前端据此显示「证据核查不可用」，不回退任何规则判断。
-- 空串表示这条建议还没跑过核查 pass。
ALTER TABLE agent_change_proposals ADD COLUMN IF NOT EXISTS verification varchar(16) NOT NULL DEFAULT '';
ALTER TABLE agent_change_proposals ADD COLUMN IF NOT EXISTS verification_reason text;
