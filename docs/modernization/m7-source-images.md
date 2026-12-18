# M7 引用定位与原图展示

点击回答里的引用可以核对对应索引块的片段和原件。PDF 复用已记录的页号，跨页表格支持切换两个原页。幻灯片和工作表显示已记录的页序或单元格范围，下载原件可进一步核对。网页快照显示记录的锚点。缺少定位信息的引用保留原件入口。

回答与来源页使用同一个授权来源接口查找原图。索引块必须属于当前发布的文档版本和活跃索引，原图必须来自该版本采用的正文。可接受的关联是索引块里的图片链接、重叠的 Markdown 范围或匹配的解析块标识。同页本身不足以建立关联。已引用的独立图片文档可以直接显示上传原件。

回答最多读取前六个具备索引来源身份的引用，每个来源最多展示六张不同原图。图片通过现有对象访问接口获取单对象短期票据。历史来源仍需要通过版本、索引和权限复查。缺少图片证据的旧文档仍可打开正文片段和原件。

实现复用现有证据存储、索引和对象访问接口。此功能根据已采用的解析证据展示图片，无需重新解析或重建向量索引。

## 隔离验收

2026-12-18，API 1,371 项和 Web 303 项测试通过，两端构建通过。使用 Elasticsearch 和 Milvus 的两套隔离 HTTP 生命周期各通过 32 项，模型使用确定性测试实现。原图用例从实际回答引用打开已采用的原图，同页无关图和未采用候选均未返回。撤权后来源及旧票据返回 403，换版后旧引用返回 409，删除后来源返回 404。两套隔离资源均已清理。

## 视觉模型接入与评测

API 和 LiteLLM 增加了可选部署接线。普通部署使用现有问答网关和 OCR 默认配置。启用视觉时，网关叠加 `deploy/docker-compose.litellm-vision.yml`，提供 `VISION_UPSTREAM_MODEL`、`VISION_UPSTREAM_BASE_URL` 和 `VISION_UPSTREAM_API_KEY`。API 通过同一 LiteLLM 地址访问 `knowledge-vision`，设置 `IMAGE_ANALYSIS_MODE=auto` 和实际 `VISION_MODEL_REVISION`。视觉服务异常或结构不合规时走 OCR 降级。

视觉记录使用 `visual_description`，通过 `inputEvidenceId` 与原图和原 OCR 记录关联。它独立保存结构化事实、关系、不确定项、输入摘要、模型标识和用量，并标记待人工核对。隔离 MongoDB 用本轮证据写入并读回 10 份正文，验证原 OCR 保留、视觉记录独立、清单摘要一致。

### 2026-12-18 同题对照

5 张冻结合成图覆盖文字截图、控件状态、扫描表格、流程图和统计图。用 MinerU 4.2.3 Flash 解析一次，增强组在同一份 OCR 上运行视觉增强。两组使用同一个 DeepSeek Flash 在实际分块的固定证据上回答。以下计分要求答案符合原图且引句支持结论。

| 场景 | 单用 OCR | OCR 加视觉路由 |
| --- | --- | --- |
| 文字截图 | 答对订单号、审批状态和负金额 | 同样答对，使用 OCR 降级结果 |
| 控件状态 | 证据不足 | 关系字段类型错误，降级后证据不足 |
| 扫描表格 | 将空白栏误作字母 O | 答案说是空白，但仍引用误识别的 O，未通过引文核对 |
| 流程图 | 证据不足 | 答对失败流向返工、返工后回审，引用两条视觉关系 |
| 统计图 | 证据不足 | 关系字段类型错误，降级后证据不足 |
| 严格通过 | 1/5 | 2/5 |

完整单轮使用 `visual-evidence-prompt-v3`。5 次视觉请求仅产生 1 份通过校验的描述，视觉调用 4,561 tokens，OCR 与增强回答分别消耗 5,988 和 6,629 tokens。合计 15 次请求、17,178 tokens，均有实测用量。

前置筛选在第二张图遇到必填描述缺失，保留 4 次调用和 4,015 tokens。完整对照暴露了模型将关系对象写成字符串的问题。`visual-evidence-prompt-v4` 在提示中明确示范关系对象。针对 4 个降级样本的复测在首个请求遇到传输中断，用量未知，预算保护停止该批次。以上通过率只对应已完成的 v3 对照。生产默认使用 OCR，真实业务文档召回与最新契约的真模型复测待做。

免费检查包括 API 1,371 项、Web 303 项、两端构建、20 项真实 LiteLLM 与本地假上游契约测试、配置和预算预览检查。视觉别名经独立网关配置验证，真实 Flash 质量对照经已有 Flash 路由完成。

### 复现

构建 API 后，先预览预算。样本和金标位于 `benchmarks/vision-flash-v1`。

```sh
pnpm --filter @knowbase/api build
node apps/api/test/vision/compare.cjs /new/vision-plan \
  --model deepseek-flash --cases screenshot-text,screenshot-state,table-grid,flow-arrows,chart-legend \
  --max-calls 26 --max-tokens 120000
```

执行时使用另一个新目录，并设置 `--execute --mineru http://127.0.0.1:8000 --gateway-config /private/gateway.json --gateway-python /path/to/pinned/python`。评测按 [模型用量规则](../evaluation-token-budget.md) 执行，原始输出留在本机私有报告。
