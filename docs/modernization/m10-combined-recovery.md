# M10：组合恢复与发布回退

这一演练在隔离环境恢复文档、Wiki、全文与语义检索、图谱和问答，不接触生产资源。基础 Wiki 恢复仍可独立运行，见 [Wiki 恢复](m10-wiki-recovery.md)。

```sh
pnpm --filter @knowbase/api build
INDEX_TEST_STARTUP_SECONDS=150 node apps/api/test/ingestion/recovery/run.cjs --full
```

需要本机 Docker Compose、测试镜像及仓库中的基线提交。默认回退基线是 `8b3ff61`；`RECOVERY_TEST_ROLLBACK_REVISION` 可指定包含当前数据协议、但早于发布诊断接口的完整提交。回退快照复用当前锁定依赖，不等于重装历史锁文件。命令只创建新的隔离部署；退出时移除容器、卷和网络，报告留在 Git 忽略的 `reports/ingestion-recovery/`。不运行付费模型。

## 恢复顺序

1. 停入口、排空 Outbox/任务/队列，再停 API 与 Worker。保留同一个静止检查点的 PostgreSQL、MongoDB、对象和两套 Elasticsearch 索引；暂停隔离 Neo4j 后保存原生 dump。RabbitMQ 为空重启，不从未排空队列伪造完整检查点。
2. 新环境保持 HTTP 关闭，先核对版本、向量模型空间、归档和对象摘要，再恢复数据库、对象、ES 与 Neo4j。Wiki 引用绑定的证据代际必须保留，而不是用新分块替代。
3. 用已恢复的 ES 向量和 PostgreSQL 凭证验证现有有效代际；新建 Milvus 集合，逐文档回读比对后才切换活动路由和启动 API。恢复不重新生成向量或图谱，也不改业务文档及证据的代际。
4. 用管理员和不同权限成员验证正文、原件、候选、历史、全文、向量、图谱、问答引用与 Wiki。重放旧消息及换送达 ID 的重复消息，要求不能复活已删除数据或替换当前代际。单独重建一个 Wiki 来源后，旧证据必须失效并进入复核。
5. 分别演练 `Milvus → Elasticsearch → Milvus` 以及 `候选 API → 旧 API（仅开放读取侧、Worker 停止）→ 候选 API`。不做数据库反向迁移，恢复的权限、版本和引用保持不变。

## 门槛与边界

最新本机隔离演练：备份 5.6 秒，启动独立目标到完成首轮读取核对 48.2 秒；在静止检查点无数据丢失。用户和工作区额度行也随 PostgreSQL 整体恢复。向量回退、旧 API 读取和再次升级通过；五项损坏或不匹配场景均拒绝开放，三个隔离环境均已清理。详见本机报告 `reports/ingestion-recovery/2026-12-26T07-02-38.842Z/report.json`。

摘要错误、对象缺失或模型空间不匹配时，目标保持关闭。生产发布还须先从目标环境运行[只读发布核验](m10-release-verification.md)，核对备份保留、远端权限、生产数据量、可接受的恢复时间和回退包。仓库演练没有测跨版本存储升级、大规模数据搬迁、真实模型质量或线上容量；合成数据的恢复时间不能当成生产承诺。
