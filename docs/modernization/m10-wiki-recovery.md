# M10：Wiki 跨存储恢复

备份 Wiki 不只是恢复数据库。每条引用绑定 `documentId`、`version`、`contentId`、`generation` 和 `chunkIndex`。恢复 PostgreSQL 指针却重新生成 Elasticsearch 片段，会让旧引用失效，即使原文内容没变化。应保留同一检查点的活动代际与片段索引，不改写引用，也不放宽来源校验。

## 隔离验收

```sh
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/recovery/run.cjs --wiki
```

使用合成资料、独立 Compose 项目和本地模型替身；不连接生产、不调用付费模型。原来的无参数命令仍仅验收文档恢复。`--wiki` 增加以下检查：

1. 停止源 API 与消费者后，记录 Wiki 和工作区表摘要，备份 PostgreSQL、MongoDB、对象及 Elasticsearch 证据索引的原生快照。
2. 在全新目标验证归档摘要，保持 API 停止，先恢复数据库和对象，再恢复同检查点的证据索引。其他文档索引和图谱仍按原方案重建，不重建该手册引用的证据代际。
3. 通过隔离 HTTP 比较发布版、未发布草稿、归档版、目录顺序、书内搜索、原文、负责人和到期提醒。非授权成员仍不能读，重放旧消息后结果不变。
4. 故意重建被引用的索引，确认旧正文、历史、目录和提醒不可用；管理员收到来源变化待办。损坏索引快照的摘要必须被拒绝，目标 HTTP 保持关闭。

在 `5ac99ca` 基线的本机隔离演练中，上述检查通过。静止检查点数据丢失为 0 秒，从启动目标到完成读取核对用时 18.2 秒；备份用时 0.7 秒。报告位于本机忽略目录 `reports/ingestion-recovery/2026-12-25T14-46-07.769Z/report.json`，测试容器及卷已清理。这不是生产 RPO/RTO 承诺。

## 生产范围

本页的早期演练只覆盖 Elasticsearch 证据索引；Milvus、Neo4j 和旧版 API 回退的隔离覆盖见[组合恢复](m10-combined-recovery.md)。上线使用前需确认目标的存储拓扑、ES 快照保留周期、RPO/RTO 和恢复窗口。若没有与数据库一致的证据快照，可恢复数据后重建索引，但旧 Wiki 不会因重建自动恢复可见，须由负责人核对新来源并重建草稿。不要为恢复可读性跳过来源校验或直接修改引用的代际。
