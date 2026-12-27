# 多格式解析、证据保存与核对

本文记录本分支已经实现的入库能力及验证边界。MinerU 是文档/OCR 主引擎；原生 Excel 和网页快照通过独立适配器补充。音频、视频当前不支持上传或解析；待办见 [音视频 TODO](media-ingestion-todo.md)。召回、重排、Prompt 和视觉向量空间未在本次修改。

## 输入能力

| 输入                      | 已实现路线                                               | 使用边界                                                                                                             |
| ------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| PDF、DOCX、PPTX、HTML/HTM | MinerU → 结构与 Markdown → 独立证据                      | 部分页、无文字页、缺失图片等保留质量问题                                                                             |
| DOC、XLS、PPT             | 原始 OLE 二进制直接交给 MinerU Flash                     | 生产不依赖 LibreOffice 转换                                                                                          |
| XLSX                      | MinerU 阅读视图 + ExcelJS 原生单元格                     | 保存 sheet、A1、原生值、类型、numFmt、合并、公式及已有缓存、日期系统；不执行公式、不把 cell.text 当 Excel 格式化显示 |
| XLS                       | MinerU + 可配置 xlrd 2.0.2 原生读取                      | 保存真实地址、类型、保存值、合并、格式、日期系统；xlrd 不提供公式表达式，因此明确进入核对                            |
| PNG/JPG/JPEG/WebP         | MinerU OCR + 原图证据                                    | 原图、OCR、图注独立可查；默认不声称理解流程关系或图表含义                                                            |
| 图片语义增强              | 可配置 OpenAI 兼容 VLM → 独立描述证据                    | 描述/事实/关系/未知项与 OCR 分开，必须人工核对；本次只有协议和失败测试，没有真实 VLM 准确率评测                      |
| 网页 URL                  | 受控 HTTP → 固定 `.websnapshot` 原件 → 静态主体 → MinerU | 公开 UTF-8 HTML，单响应 ≤5 MiB、最多 3 次重定向；不执行脚本、不下载外链图片；静态快照进入核对                        |
| TXT/MD                    | 原生解析                                                 | 手工 Markdown 不继承原二进制的页码、坐标或时间位置                                                                   |

网页会优先选择 main/article，去除 script、nav、aside、表单等常见噪声，保留表格和链接；没有 h1 时补入页面 title。完整响应仍保留在原件快照中，不能用主体提取后的文字代替原快照。跳转逐次解析 DNS，拒绝私网/回环/链路本地及过渡地址，并把连接固定到已校验的地址；不携带登录 Cookie 或 Authorization。

文件扩展名只是路由入口，不是有效内容判定。损坏容器、空内容、超时及预算超限会失败或进入核对。音频、视频格式始终被 API 拒绝，旧 MEDIA/ASR 环境变量不会重新开启入口。

## 证据与资源怎样保存

```mermaid
flowchart LR
  A[原件/网页快照] --> B[MinerU/原生表格]
  B --> C[OCR/单元格]
  C --> D[可选视觉描述]
  D --> E[独立证据与对象资源]
  E --> F[数量/摘要/资源清单校验]
  F --> G[不可变提取检查点]
  G --> H[核对/采用或放弃]
  H --> I[既有审核发布与索引]
```

- **对象存储**保留原件、图片和引擎原始 JSON。新增资源登记到 `document_assets`，保存 documentId、objectKey、MIME、字节数、SHA-256 和创建时间。先登记所有权，再上传对象，覆盖写入中断窗口。
- **MongoDB 正文**保存可读 Markdown、结构块、兼容的表格、质量摘要和 `evidenceManifest`。正文仍受 15 MiB BSON 上限约束，超限明确失败。
- **MongoDB `document_evidence`**按 contentId + evidenceId 保存独立证据。表格保留唯一锚点单元格，分片不复制合并格；Excel 按真实工作表行保存；已有音视频历史证据继续兼容读取、授权回看和清理。单条 ≤1 MiB，证据合计 ≤64 MiB、最多 100,000 条。
- 每个证据有 schema、kind、producer、来源和资源引用；清单绑定顺序、数量和规范化 SHA-256。保存后回读验证；丢片、值改变或重复 ID 不能通过验证。
- 新资源在保存和采用前检查对象是否存在，以及大小、类型和 SHA-256 元数据是否匹配。真实测试还逐对象下载计算 SHA-256，验证字节往返。历史无摘要记录保持兼容。

位置不做猜测：MinerU 的 Office partition 不是 Word 页码或 Excel 工作表名；bbox 保留引擎原坐标，未声明归一化或高亮换算。Excel 原生地址独立保存，不与 MinerU 表格按行序强行拼接。历史媒体证据的时间信息保留原含义，仅用于兼容回看。

## 三个闭环

### 1. 提取检查点与恢复

任务仍使用 PostgreSQL、Outbox、租约、runId 和文档版本 fencing。提取结果、证据和资源通过校验后，写入不可变正文，再登记 `checkpoint_content_id`。之后保存/采用失败，可以恢复该检查点，不重复读取原件或调用解析器。丢失/损坏的检查点作废并重新提取；暂时数据库/对象存储故障不立即销毁有效检查点。

进程内排队解析支持立即取消，取消等待不必等长任务结束；仍在执行的任务保留其并发槽。检查点粒度是**整次提取完成之后**。提取中途退出仍需重跑本次提取；VLM 请求尚无独立持久检查点。

### 2. 核对、采用与拒绝

重新解析生成独立候选，保留当前已采用正文、发布状态与索引版本。初次提取出现质量问题时，也保留独立候选供核对。

上传者/管理员可以对照当前正文、候选正文、原件和分页证据；采用/拒绝必须有说明。有质量问题的候选还需显式确认已核对。采用在事务内重新校验任务、正文指针和文档版本，记录处理人、时间和说明，递增版本，回到 DRAFT，之后仍走原有审核发布流程。人工采用不抹掉原机器质量标记。

拒绝保留当前已采用正文，并安排候选资源清理。取消、手工修改、重新提取或删除会使旧候选失效；旧任务不能覆盖新正文。

### 3. 受权回看与清理

资源可按权限查看原图、PDF 页或下载表格原件；历史音视频资源保留时间点回看。原生播放器使用 5 分钟、绑定单个 objectKey 的访问票据，并支持正确的 HTTP 206/416 和字节范围读取。票据不能访问其他对象或接口，用户及当前文档权限每次重新检查。普通读者只能访问当前已采用正文中的资源；上传者/管理员可核对自己的候选。

删除覆盖原件、历史正文、证据与资源登记。对象删除失败保留可重试引用。超过一天的资源只有在既无活动/待核对任务、又无正文引用时才回收；登记游标会循环，避免有效旧资源阻塞后面的孤儿。

## 接口与配置

新增接口沿用现有登录鉴权：

| 接口                                                            | 用途                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------ |
| `POST /documents/import-web`                                    | `{url, title?, ...}` 保存快照并提交既有解析流程        |
| `GET /documents/:id/evidence?offset=0&limit=20&draftTaskId=...` | 分页证据，limit 1–100，默认当前采用版本                |
| `GET /documents/:id/parse-drafts/:taskId`                       | 上传者/管理员读取当前候选                              |
| `POST /documents/:id/parse-review`                              | `{taskId,accept,acknowledgeIssues,note}` 核对采用/拒绝 |
| `GET /storage/access?key=...`                                   | 获取对象专用短期访问 URL                               |
| `GET /storage/object?key=...`                                   | Bearer 或对象票据鉴权，支持 Range                      |

三个闭环需要 `INGESTION_ASYNC_ENABLED=true`（`.env.example` 已启用）；同步模式用于短文件验证，不提供任务恢复与候选采用界面。

升级前执行 PostgreSQL [008_parse_checkpoints.sql](../deploy/postgres/migrations/008_parse_checkpoints.sql)，保留此前 006/007 迁移；禁用自动建索引的部署还需执行 MongoDB [004_document_evidence.js](../deploy/mongodb/migrations/004_document_evidence.js)。新库 init 已包含相同结构，迁移可重复执行。

原生 XLS 单元格证据可使用独立 Python 环境，仅需 xlrd：

```bash
python3.12 -m venv .venv-xls
.venv-xls/bin/pip install -r apps/api/scripts/xls/requirements.txt
```

设置 `XLS_EVIDENCE_PYTHON` 指向该环境；部署保留 `apps/api/scripts/xls/extract_xls.py`，特殊打包可用 `XLS_EVIDENCE_SCRIPT` 指定绝对路径。不需要安装 ASR、音视频解码依赖或模型。

部署默认使用 `IMAGE_ANALYSIS_MODE=ocr`。如需试用视觉增强，可叠加 `deploy/docker-compose.litellm-vision.yml` 配置独立模型，并将 API 设置为 `IMAGE_ANALYSIS_MODE=auto`、`VISION_MODEL=knowledge-vision`，填写提供方实际模型版本 `VISION_MODEL_REVISION`。网关供应方密钥在 `deploy/litellm.env.example` 中声明。原有 `describe` 模式兼容历史直连配置。

`auto` 在服务不可用或输出不符合契约时保留原图和 OCR。通过校验的视觉描述以独立证据记录保存，在采用前需要对照原图核对。相同图片仅在同一文档处理过程中复用调用结果。PDF 页级 `standard` 复核沿用 MinerU。 [M7 接线与评测](modernization/m7-source-images.md#视觉模型接入与评测) · [PDF 配置与回退](mineru-ingestion.md#pdf-页级回退与核对)

### 可选：PNG 折线峰值核对

`CHART_CALIBRATION_ENABLED=false` 是默认值。开关对部署进程生效，**不是工作区级开关**；试点使用独立 API/Worker 和队列，不在共用生产 Worker 上只为单个工作区开启。试点仅适用于独立 PNG 上传，不处理 PDF 嵌图、JPG 或多条折线。

启用要求 `INGESTION_ASYNC_ENABLED=true`、本机已安装的 MinerU 4.2.3 ONNX OCR 环境及离线已缓存权重。除 API 构建产物外，部署包须保留同一提交的 `apps/api/scripts/chart/`。设置 `CHART_CALIBRATION_PYTHON`（Python 可执行文件绝对路径）、`CHART_CALIBRATION_MODEL_HOME`（MinerU 模型根目录绝对路径）、`CHART_CALIBRATION_MODEL_REVISION`（固定权重版本）。不需要 LLM 网关。提交与执行解析任务的进程必须使用同一配置；切换前先排空在途任务，关闭开关即可回退，新旧配置不会复用抽取检查点。

单图最多 2 MiB，尺寸 160×120 至 1600×1200；每个 API/worker 进程至多同时做一次，忙时跳过，不排队。`CHART_CALIBRATION_TIMEOUT_MS` 默认 8000 ms（1000–30000 ms），OCR 和校准共用该期限。超时、出错或刻度证据不足时只保留原解析结果。只有经绑定和校验的峰值会成为独立 `chart_calibration` 核对项；采用草稿仍只发布原正文，不会将该候选提升到问答索引。界面复用「查看原件与解析证据」。

## 验证记录

当前支持的文档、图片、静态网页和原生表格验证，以及 PDF 续表改进与保存回归，见 [业务解析评测](ingestion-quality.md)。音视频解析器、实验脚本、专用依赖与合成样本已移除，只保留历史数据读取和清理兼容；部署不再加载媒体模型。

删除格式入口不删除历史文档及证据，已有对象仍沿用授权回看与清理规则。后续重点是文档、表格、图片与网页；音视频需求暂停，见 [音视频 TODO](media-ingestion-todo.md)。

2026-11-27 首轮真实 HTTP/Worker 生命周期及浏览器核对通过，格式、权限、存储清理和未完成边界见 [完整链路报告](ingestion-acceptance-report.md)。
