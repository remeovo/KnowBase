# 可观测性

KnowBase 使用本地自托管 Langfuse 记录 RAG 问答链路。Langfuse 未启用或暂时不可用时，问答接口仍然正常工作，观测上报不会阻断业务请求。

当前 Compose 使用 Langfuse v4，并开启 `LANGFUSE_MIGRATION_V4_WRITE_MODE=dual`，兼容项目当前的 `langfuse@3` SDK。后续升级到支持 Langfuse v4 events-only ingestion 的 SDK 后，可以移除该迁移配置。

## 图谱与 Wiki 请求诊断

独立图谱搜索和定向路径分别记为 `graph.operation.completed` / `graph.operation.failed`，以服务端 `X-Request-Id` 对应操作、耗时、最终授权结果条数或固定错误码。只写本地日志，不包含查询词、路径端点、引用或候选内容。问答内调用图谱仍属于同一次问答的 `graph.retrieval`；正式多步工作流在同一个问答编号下计量，不把独立图谱与 Wiki 请求拼成虚构的一条 Trace。

生成草稿、重建草稿、列出来源复核待办分别记录为 `generate`、`rebuild` 和 `source_reviews`。进入控制器后由服务端生成 `X-Request-Id`；用该值即可在 API 日志中定位一次操作。认证或参数校验未进入控制器的失败不在此范围内。

- `wiki.operation.started` 标记开始；`wiki.operation.completed` 或 `wiki.operation.failed` 记录唯一终态、耗时、固定错误码及模型用量汇总。
- `wiki.operation.stage` 可区分编辑权限或版本检查、读取授权原文、申请配额、模型生成、草稿校验、来源复查和保存。`wiki.operation.model` 记录模型名、耗时、结果和用量，不记录输入或输出。取消时仍在执行的阶段记为中断，迟到结果不补写；中断日志不证明底层任务已停止。汇总 Token 仅累加已上报部分，须同时看 `usage.unknownCalls`。
- 来源复核终态中的 `review` 只统计**本次实际返回给当前用户的一页**：`returned` 是返回条数，`hasMore` 表示存在下一页，`reasons` 按返回条目的变化类型计数。一条可有多种原因，刷新或重复分页可重复观测，不能将这些计数当成全库或去重后的事故数。

Wiki 事件只写本地 API JSON 日志，不上报 Langfuse；不含标题、正文、来源内容、提示词、用户或业务实体 ID、分页游标及原始错误。日志写入异常不改变业务结果。

## 入库与索引告警

[巡检脚本](../apps/api/scripts/pipeline-alert.cjs) 独立于 API 和 Worker，从 PostgreSQL 读取任务状态。默认在 Outbox 记录未投递满 5 分钟、已投递索引或清理任务等待消费结果满 5 分钟、解析任务排队或执行满 30 分钟时告警。死信按最近 15 分钟的新增 `DEAD` receipt 统计。同一窗口内，巡检按 `finished_at` 统计进入 `failed` 终态的解析任务，单独发送 `parse_failed` 告警，`value` 为任务数。已完成的任务和已被更新重试取代的旧投递不计入积压。积压统计的来源是应用账本，RabbitMQ 的实际队列深度和未确认消息仍可在其管理端核对。

构建 API 后，将 [service](../deploy/systemd/knowbase-pipeline-alert.service.example) 和 [timer](../deploy/systemd/knowbase-pipeline-alert.timer.example) 安装为同名 systemd 单元，移除文件名的 `.example`，并按部署位置调整路径。向 `/etc/knowbase/pipeline-alert.env` 注入 `KNOWBASE_MONITOR_DATABASE_URL`，数据库账号需可读取 `kh_pipeline_outbox`、`kh_pipeline_receipt` 和 `kh_document_parse_task`。用 `KNOWBASE_PIPELINE_ALERT_WEBHOOK_URL` 接入值守接收端，或在日志平台为 `knowbase.pipeline.check` 中非空的 `alerts` 设置告警。Webhook 接收 JSON POST，按部署、`check_name` 和 `target` 去重。使用受限权限保存环境文件。

启用 `knowbase-pipeline-alert.timer` 后每 5 分钟检查一次，并在隔离环境让接收端确认一次告警送达。脚本退出码 0 表示无告警，1 表示发现告警，2 表示巡检失败或 Webhook 投递失败。值守侧应同时监视巡检连续缺报及 `knowbase.pipeline.notification_failed`。

用 `PIPELINE_DELIVERY_ALERT_SECONDS` 和 `PIPELINE_PARSE_ALERT_SECONDS` 调整积压阈值。死信和解析失败共用 `PIPELINE_DEAD_ALERT_WINDOW_SECONDS`，窗口应覆盖巡检间隔及预期短时停机。

可选 PNG 峰值核对在符合尺寸门槛且启用时写入 `ingestion.chart.review`，字段为 `documentId`、`outcome`、`durationMs`，不含图像内容、OCR、数值或供应商错误。`candidate` 是待审核候选，`unresolved` 是正常拒绝；`busy` 按未执行计，不能并入拒绝或失败；`timeout`、`failed`、`invalid` 分开统计，`canceled` 单列。命中率以 `candidate / (candidate + unresolved)` 观察已判定样本，并同时报告所有结局的计数。按 `parse` 任务另看排队和完成时间：该事件只计图表校准阶段，不是总入库耗时。

## 启动

```bash
docker compose --env-file .env -f deploy/docker-compose.yml --profile langfuse up -d langfuse-web langfuse-worker
```

打开 `http://localhost:13000`，使用初始化邮箱 `admin@knowbase.local` 和仓库根目录 `.env` 中的 `KB_LANGFUSE_ADMIN_PASSWORD` 登录。生成的 API 环境文件已有匹配的项目密钥。将 `LANGFUSE_ENABLED` 改为 `true` 后重启 API。旧实例按升级说明单独轮换已有账号和项目密钥。[已有实例升级说明](production-security.md)

## 请求关联与记录范围

每次进入问答控制器的请求由服务器生成 UUID，响应头 `X-Request-Id`、本地事件的 `requestId` 和 Langfuse Trace ID 使用同一编号。失败响应同样保留该头。不会使用调用方任意传入的编号覆盖服务器编号。

认证、DTO 校验等在进入控制器之前失败的请求不属于本轮问答观测范围。直接调用 `AnswerService` 时自动生成内部编号；不额外改变回答 JSON。

Langfuse 未启用时仍写本地单行 JSON 事件，保留 Nest 的日志前缀。事件包含 `schemaVersion: 1`，本地记录只含阶段、模型名、计数、状态与用量，不记录问题、Prompt、文档正文、引用原文、凭据或上游原始错误。开启 Langfuse 时，原有问题、Prompt 与回答内容的记录继续保留在其 Trace 中。

## 阶段与调用结构

```text
rag.answer（同一个 requestId）
├── retrieval.total
│   ├── recall.keyword / recall.semantic（并行）
│   │   ├── visibility
│   │   ├── embedding（仅 semantic）
│   │   ├── index
│   │   └── metadata
│   ├── recall.merge
│   ├── rerank.total
│   │   └── rerank.bge（实际调用时）
│   └── graph.retrieval（实际走图谱时）
├── context.build
├── generation.total
│   ├── model.call（每次实际传输调用，包括恢复与引用修正）
│   └── citation.validate（每次内容输出的结构与引句校验）
└── citation.build（生成最终引用结构）
```

耗时使用单调时钟。`rerank.bge` 包含请求序列化、HTTP 往返、模型评分与响应验证，不能当成纯 GPU 内核时间。父阶段包含子阶段，两条召回路径并行，不能将所有阶段耗时相加当作总耗时。

Langfuse 保留原有 `retrieval.hybrid-search`、`retrieval.grounding` 和 `generation.answer` 内容快照；查看实际模型调用时间与用量应使用新记录 `model.call`。新阶段与模型调用使用实际开始、结束时间导出。观测 SDK 的创建、记录创建、结束、刷新和关闭均隔离异常，不向业务抛出上报故障。

## 事件与统计口径

| 事件                                         | 用途                                                      |
| -------------------------------------------- | --------------------------------------------------------- |
| `rag.answer.started`                         | 标识一次问答开始；可识别截断日志中的未结束请求            |
| `rag.answer.stage`                           | 阶段耗时和 completed/error/interrupted 状态               |
| `rag.answer.rerank`                          | 最终使用 BGE 或规则，以及原因                             |
| `rag.answer.model`                           | 每次实际模型调用的耗时、结果、用途、完成原因与 Token 用量 |
| `rag.answer.retry`                           | 已安排的传输恢复及等待时间                                |
| `rag.answer.repair`                          | 开始一次引用结构修正；与传输恢复分别计数                  |
| `rag.answer.completed` / `rag.answer.failed` | 每请求唯一终态，包含各阶段统计、调用计数与用量汇总        |

终态记录后，仍在等待的阶段和模型调用记为 `interrupted`，迟到结果不修改终态或追加事件。该记录不代表基础设施已停止工作，取消边界仍见[问答可靠性](answer-reliability.md)。

已安排的同模型备用网关切换带 `strategy=gateway_failover`，计入原有传输恢复预算。实际是否发出备用请求仍以独立模型调用事件为准；不据此推断上游费用。

BGE 路径原因：`model_selected` 表示使用模型结果；`configured_rule` 表示显式规则配置；`empty_pool` 表示没有候选；其余包括 `api_busy`、`cooldown`、`unsupported_input`、`runtime_busy`、`timeout`、`unavailable`、`invalid_response`、`request_too_large`、`unknown_error`。运行时对忙碌和推理失败都返回 503，所以只有识别到固定的 `model busy` 响应才记为 `runtime_busy`；不能仅凭 503 判断繁忙。

本地回退继续归在 `path=rule`，实际采用 BM25 补齐的事件及终态 `reranks` 带 `strategy=rule_anchors_bm25`，剩余候选无正词项匹配而沿用 RRF 时带 `rule_anchors_rrf`。汇总 `rerank.bm25Fallback`、`rerank.rrfFallback` 分别统计，两者均是 `rule` 的子集；没有标记的历史日志不推断为新策略。回退率原口径保持不变，新选块不增加 BGE 容量。BM25 方案的质量取舍见[对照结果](answer-stage3-fallback-evidence-validation.md)，正式接入与并发验证见[结果](answer-stage3-bm25-adoption-validation.md)。

Token 使用 LangChain 标准 `usage_metadata`，兼容旧 Ollama 计数。缺失或无效字段记为 `null`，不会把没有上报用量当作零。只有输入、输出都已知时才可推导缺失总量。截断、空输出等响应仍保留其已上报用量，连接失败或超时的消耗通常未知。

模型失败事件可附带 `failure`：`phase=fetch|invoke` 标明最早观察到异常的边界，`names` 和 `codes` 仅保存固定白名单内、最多四层去重 cause 链中的异常名与传输码；未知名称为 `other`，`httpStatus` 只接受 400–599 整数。DeepSeek 在 SDK 归一化异常前捕获 fetch 原因，因此 `UND_ERR_CONNECT_TIMEOUT` 不会因 SDK 改抛 `TimeoutError` 而丢失。已观察到本地预算/取消时可有 `deadline=model|answer|caller`；提前终结的调用仍以 `interrupted` 与固定错误码为准，不补写迟到诊断。字段不含异常消息、URL、地址、头部、供应商错误正文或凭据，既有错误分类和恢复策略保持不变。只有笼统超时名称时不能推断连接或供应商根因；验证及现存限制见[传输诊断](answer-stage3-model-transport-validation.md)。

DeepSeek 的逐次 `rag.answer.model` 事件还可带 `transport`，由实际 fetch 边界计时，不全局挂接 Socket 或修改网络参数：

| 字段                                               | 含义                                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `fetchCount`                                       | 该次模型调用实际进入 fetch 委托的次数；不等于 TCP 连接数                                      |
| `responseCount`                                    | 终结前 fetch 已返回 Response 的次数，包括 HTTP 错误响应；不是模型成功数                       |
| `firstResponseHeadersMs` / `lastResponseHeadersMs` | 从本次模型调用开始，到首次/末次 fetch 返回响应头的单调时钟耗时；没有响应时省略                |
| `afterResponseHeadersMs`                           | 末次响应头返回后，到模型调用完成/失败/被中断的耗时，包含正文传输和 SDK 解析；没有响应头时省略 |

`responseCount=0` 只能说明终结前没有响应头返回到 fetch 调用方，不能证明服务端未收到请求，也不能因此自动重试。收到响应头后的失败，结合 `failure` 判断 HTTP 错误、正文读取或其他失败；不能将前后两段直接当作建连和纯推理耗时。没有经过此委托的提供方和旧日志省略 `transport`，不是零耗时。恢复与引用修正的各次调用单独计时，终态以后迟到响应、用量及诊断不修改已发布事件。新字段不含正文、地址或凭据，不改变原参数、Response 身份、body 使用或取消行为。

终态中的 `usage.reported*Tokens` 只累加已知部分，必须同时查看 `completeCalls` 与 `unknownCalls`。这些统计涵盖实际传输恢复和引用修正；`modelCalls` 不等于原始用户问题数，也不是账单费用。

## 日志汇总命令

下面的路径为已有日志文件的示例，不启动或重启服务：

```bash
node tools/observability/summarize-answers.cjs /path/to/api.log
# 合并轮转日志，按 requestId 去重终态
node tools/observability/summarize-answers.cjs /path/to/api.1.log /path/to/api.2.log
# 也支持从标准输入读取
cat /path/to/api.log | node tools/observability/summarize-answers.cjs
```

输出 JSON 包含：

- 请求终态数、开始数、缺失终态数、缺失开始记录数、重复终态数与无效事件数。
- 服务成功率、回答/拒答/错误数、错误类别和业务 outcome 分布。
- 全部终态及按状态分组的 P50/P95，各阶段的 P50/P95、失败和中断数。
- BGE 与规则次数、原因分布和回退率。
- 实际模型调用、传输恢复、引用修正次数，以及已上报用量和未知用量调用数。

服务成功率为 `(正常回答 + 正常拒答) / 已记录终态`，不能当作回答正确率。`invalid-evidence` 等业务 outcome 继续单列；日志没有人工标准答案，无法独立判断引用是否语义支持、答案是否完整。缺失终态不计成功或失败，而是明确列出。

回退率为“原计划使用 BGE、实际回到规则的次数 / 使用 BGE 或发生此类回退的次数”；显式规则模式和空候选不计该分母。阶段分位数是每请求该阶段累计耗时的分布，未出现的阶段不补零；P95 使用 nearest-rank 方法。重复读取同一终态只计一次，冲突或不完整日志应结合诊断计数排查。

汇总器顺序读取文件，但为去重与精确分位数会保留本次窗口的请求统计。应按压测批次或有限时间窗口运行，不作为无限日志流的常驻聚合器。生产日志保留、告警阈值与容量承诺在后续负载验收后确定。

## 验证与边界

[阶段 1 验证记录](answer-observability-validation.md)包含单元测试、实际 SDK 的本地 HTTP 合约及三种问答路径的编译产物检查。本轮未修改模型、提示词、选块规则、并发准入或超时预算，也未部署新的指标平台。

可在已运行且已更新代码的环境中发起一次正常问答，记录 `X-Request-Id`，然后对照本地 JSON 事件与 Langfuse 同编号 Trace。SDK 使用批量上报与 `flushAsync`；服务关闭时尝试发送剩余记录，上报失败不阻断业务。Langfuse v4 API 查询可使用 `/api/public/v2/observations`。

本地日志与 SDK 上报仍有运行开销，当前不做采样；持续流量下的影响属于阶段 2。当前没有承诺日志持久化、告警送达或服务异常退出时零丢失。

客户端断开取消使用固定错误码 `ANSWER_CANCELLED`，沿用每请求唯一失败终态，阶段及实际模型调用次数仍保留；汇总 errors 可按该码单独识别。当前汇总的 failed 包含用户取消，分析模型可用率时需将取消单列，不能将其解释为供应商故障。断开连接没有 HTTP 成功响应，日志中的终态不等于响应已交付。实现与验证见[取消修复](answer-cancellation-validation.md)。
