# M2 验收：正式 Milvus 路径与安全迁移

2026-12-03。分支 `codex/rag-modernization-m2`，起点 `813c589`。本阶段完成正式代码接线、迁移与回退管理、双库激活屏障及隔离验收。**没有修改用户业务 `.env`、重启业务 API 或迁移用户业务数据**；当前运行部署是否切换与代码交付分别记录，不能把测试 collection 当作业务库。

## 本轮交付

- 正式 `RagPipelineService → RagIndexGateway → RagGenerationWriter` 写 ES 与 Milvus，校验两个库的身份、行数和 Float32 摘要后保存完成凭证；激活事务在文档锁与路由共享锁内复核当前/在建 collection 的凭证。失败保留旧 head，版本变化或删除不会复活旧 generation。
- 正式 `RagQueryService` 的语义查询走受管理 Milvus 路由，关键词与原文继续 ES；原文按同 generation 的物理 ID 回取，再复查当前 head，原有权限与引用保护继续使用。Milvus 出错明确失败，缺失活动 collection 要求恢复，不自动返回空答案或未经核验回退。
- `prepare → index-upgrades(vectorCollection) → switch` 管理流程。迁移只复制已存向量，不调用解析器、Embedding 或图谱模型，复用原计划/Outbox/RabbitMQ/receipt/fencing；支持小批量后全量迁移。新正常任务双写当前和在建库。
- PG route 是业务权威，Milvus alias 同步用于运维管理；跨系统提交不假装原子。切换前验证全部当前有效来源，回退 ES 前重新核对当前完整向量，ES 过期或缺块拒绝回退。
- 默认代码使用 Milvus 受管理路由，默认 Compose 纳入 Milvus、etcd、专用 MinIO，Attu 仅本地 inspect profile。新增数据库迁移 012 和配置补充模板。旧部署必须按[迁移说明](m2-milvus-migration.md)排空旧消费者、备份、升级再切换，不能只改地址。
- 删除清理覆盖已登记 collection；active head 引用的 generation 不会被误清理。旧 ES 向量暂不删除，用于经过验证的回退。持久凭证不能替代物理备份，恢复材料必须包含完整来源与向量。

## 测试结论

1. **真实双库、RabbitMQ 和恢复测试**：部分 ES 写入、Milvus 部分写入/回读失败、凭证持久化失败均不能提前激活；旧 head 保留并可重试。缺少凭证、改变同 generation 内容被拒绝；版本更新、删除、在途 head 变化不可返回旧证据。
2. **在途建库与切换**：建库发生在任务 staging 后、activation 前时，缺少新库凭证拒绝激活；重试双写后成功。迁移任务发生真实 RabbitMQ 一次失败重试，重复完成任务与迟到 dispatch 均无效果，原 head 不改写。
3. **真实 SIGKILL**：子进程完成两库与凭证后、激活前被杀死，重启后可验证并恢复激活，不重新生成向量；不是只抛出一个普通异常。
4. **最小恢复/回退演练**：PG dump 恢复到新数据库，验证文档身份、权限、head；删除整个 ES 分块索引后，用原 mapping 和完整 `_source` 恢复，验证后回退 ES；删除 Milvus collection 后，在新库从 ES 重建并再次切到 Milvus。没有解析、Embedding 或付费模型调用。这是 M2 必要恢复，不代表 M10 全业务备份恢复已完成。
5. **Milvus 正式 HTTP 生命周期**：复用 27 项原有场景，实际 API/Worker 使用 Milvus、模型为确定性 fixture。问答、引用、账号停用/团队变化、私有/草稿/候选来源、版本更新、删除与在途撤权均通过，无外部模型 fetch。
6. **固定语料正式路径对照**：40 文档、89 块、32 题，使用 M1 的同一份 768 维向量，不重新生成。正式 gateway 在 `ES → Milvus → ES 回退 → Milvus` 下验证 Top10 和 Top30，共 64 项逐证据身份对照：Top10 两边 **38/61**，Top30 两边 **49/61**，没有新增证据损失。未更改正式候选预算；不把数量增加算作 Milvus 的质量收益。
7. 最终 **API 1017、Web 287、迁移故障/恢复 15、Milvus HTTP 生命周期 27、旧索引 26、离线工具 162、Python 3** 项通过，前后端构建、格式、锁文件和 Compose 配置通过；固定语料另有 64 项逐证据对照。日志摘要记录在[机器可读摘要](../baselines/modernization-m2-2026-12-03.json)。保留失败诊断和最终通过日志，最终以同名摘要对应的源码/日志 hash 为准。

历史协议冻结文件和 `.env.example` 保持原字节；Milvus 配置另放 `deploy/milvus.env.example`。新增测试工具与业务模块均按职责拆分；原始报告、模型数据、恢复 SQL、临时脚本和本地凭据不提交。

后续增加了[真实 BGE + DeepSeek 全链路补充验收](m2-fullchain-acceptance.md)：已采集 100 次 HTTP 回答，第 100 次触发 BGE 回退后停止，三轮尚未完成。该记录单列实际用量、选块差异和引用覆盖边界，不改变上文确定性模型测试的历史计数。

## 尚需按部署环境执行的动作

本机隔离验收已完成“可以切换”的代码与测试。用户现有部署仍需安装 migration 012、核实真实 Embedding 修订和原向量空间、停止旧 Worker，按管理员 API 完成真实语料回填与全量校验后开放 Milvus 路由。这一步不能用测试集成功替代。

M3 统一模型网关尚未启动。FLAT 在本阶段保持不变，大语料索引算法和生产容量未在本轮承诺；现有生成长尾也未重新启动优化。

## 合并 main 前复验（2026-12-04）

已整合 main `e73bd86`（阶段 6 恢复与阶段 7 复杂文档改动），仅路线文档发生冲突；保留 main 最新阶段记录并补充 M0–M2 入口。合并后的 API 1046、Web 289、免费工具 171、Python 3、真实双库迁移/故障恢复 15、Milvus HTTP 生命周期 27 项通过，前后端构建、冻结协议、锁文件及四组 Compose 配置通过。没有付费模型调用，没有修改历史质量结果或用户部署。

## 当前版本迁移复验（2026-12-26）

旧隔离夹具只执行到 `012`，与当前 API 不兼容，首次启动在读取管理员时因缺少 `super_admin` 失败。夹具改用正式的 `deploy/postgres/migrate.sh` 在隔离数据库应用当前迁移；真实 PostgreSQL/Elasticsearch/Milvus/RabbitMQ 的 15 项专项重新通过。覆盖部分写入、在途版本与删除、队列重试、进程中断、回退和恢复。不代表用户业务向量已回填，也没有补跑历史真实模型三轮。
