# 问答适用条件评测

三套虚构制度和 30 道已标注问题覆盖条件缺失、有效期断档、冲突、区域和人员范围。差旅资料用于复现问答问题。另用软件版本与申请费场景验证通用流程的分支行为，见 [决策流程测试](../../apps/api/src/modules/answer/decision/answer-decision-flow.spec.ts)。

复用现有问答决策、生成、复核与引用代码。评测夹具预先提供固定候选片段，未测真实检索或文档权限。对比使用同一组 12 道冻结题，另对其中 5 道调换候选顺序。逐例核对状态、问句、金额、依据和冲突双方。

| 场景                   | 基线符合预期 | 候选符合预期 |
| ---------------------- | ------------ | ------------ |
| 明确金额与引用         | 11/11        | 11/11        |
| 适用条件缺失，应追问   | 0/2          | 2/2          |
| 有效期断档，资料不足   | 1/2          | 2/2          |
| 有冲突，应展示两条依据 | 2/2          | 2/2          |
| 合计                   | 14/17        | 17/17        |

基线为 `8b3ff61`。缺目的地时基线先猜了上海，复核拦下错误金额，最终仍未追问。生效期断档用例在反转资料后生成了过期金额，复核拦截后仅提供背景说明，状态变为部分回答。候选让原问答在分析和证据判断两个阶段识别缺失条件。发布逻辑要求部分回答至少覆盖一个经过复核的必答项。[实现说明](../../docs/modernization/m6-decision-workflow.md#已实现的规则)

开发中的单轮定向筛选还观察到，只放宽分析步骤的追问指令时，缺目的地的用例曾将猜测金额发出。引入证据阶段澄清后，早期版本对该题仍可能返回资料不足。完整筛选用最终候选、同一合成样本运行一次。模型判断仍可能波动，这组已暴露样本用于验证已知场景。基线 66 次调用、48,849 tokens。最终候选 57 次调用、46,103 tokens。两次均使用 `deepseek-flash`，未观察到未知用量。

## 复现

先构建并预览调用预算，再选择新的输出目录执行。原始请求和答复保存在本地忽略目录。

```sh
pnpm --filter @knowbase/api build
mkdir -p reports/answer-policy-effective-date
node apps/api/test/answer-policy-dates/baseline.cjs \
  reports/answer-policy-effective-date/new-plan --screen --max-calls 80 --max-tokens 110000
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
  node apps/api/test/answer-policy-dates/baseline.cjs \
  reports/answer-policy-effective-date/new-screen --execute --screen --max-calls 80 --max-tokens 110000
```
