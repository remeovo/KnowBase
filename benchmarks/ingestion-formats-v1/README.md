# KnowBase 跨格式基线 v1

冻结于 2026-12-07。七组各有 3 份开发原件和 1 份独立保留原件，每份有一个事实问题及一个结构、定位或拒答问题。共 28 份原件和 56 项检查。原件均为合成评测资料，同源的新旧 Office 转换件归在同一开发组。基线报告单列 14 项独立保留检查。

| 格式           | 开发样本                               | 独立保留样本                 |
| -------------- | -------------------------------------- | ---------------------------- |
| PDF            | 扫描校准表、跨页付款台账、多栏报告     | 服务时限与远程站例外         |
| Word           | DOCX、旧 DOC、带脚注的 DOCX            | 重复段落结构与不同审批部门   |
| Excel          | XLSX、旧 XLS、含空白与公式的预算工作簿 | 同名指标跨工作表，负数和空白 |
| PPT            | PPTX、旧 PPT、同页两个原生图表         | 同标题的两张幻灯片           |
| 图片           | 流程图、统计图、退款截图               | 同一界面的选中态             |
| HTML／网页快照 | 合同、分组跨行表格、静态快照           | 正文未说明自动续期           |
| Markdown／TXT  | 长 Markdown、短 TXT、运行手册          | CRLF 交接说明与缺失时限      |

[问题、标准答案及原件位置](cases.json) · [原件与标注摘要](freeze.json)

## 复现

在仓库根目录安装现有 Node 依赖。准备 Python 3.12、支持中文的 TrueType 字体及 LibreOffice。参考环境使用 Arial Unicode、LibreOfficeDev 26.8.0.0.alpha0、Pillow 13.0.0、reportlab 4.4.9、pypdf 6.21.4、pypdfium2 5.13.0、python-docx 1.2.0、openpyxl 3.1.5、python-pptx 1.0.2。LibreOffice 用于生成测试用旧 Office 原件。归档与字体渲染字节和工具链有关。

```sh
node apps/api/test/ingestion/format-baseline/corpus.cjs prepare \
  reports/format-baseline/v1 /path/to/python3.12 '/path/to/Arial Unicode.ttf'
node apps/api/test/ingestion/format-baseline/corpus.cjs verify reports/format-baseline/v1
cmp benchmarks/ingestion-formats-v1/freeze.json reports/format-baseline/v1/manifest.json
```

`prepare` 要求输出目录不存在，`verify` 回读本批标注及原件摘要。`cmp` 比较本地结果与参考环境冻结清单。两次参考环境生成均与冻结清单一致。由生成器创建的字节原件存于本地报告目录。网页快照由静态夹具封装，URL 捕获过程需在执行基线时单独验证。

## 评分与执行顺序

1. 使用冻结原件跑解析及保存回读，核对每项金标的内容和原件位置。只把原件交给解析器，标准答案留在评分侧。
2. 对同一批证据跑分块和真实召回。记录金标是否进入索引、返回位置及必要证据是否共同出现。
3. 用同一批问题评分回答和引用。分别记正确、错值、漏答、恰当拒答、错误拒答与错引。每项登记首次出现偏差的环节，记录格式、样本、原件位置、实际结果和复现步骤。按格式与开发、保留分组出结果。模型执行遵循项目预算。 [预算规则](../../docs/evaluation-token-budget.md)

[实测结果与逐题失败矩阵](../../docs/modernization/cross-format-baseline-v1.md)

## 执行基线

启动 MinerU 4.2.3 Flash、Ollama 和 BGE 重排服务。设置 `MINERU_BASE_URL`、`BGE_RERANK_URL`、`QUALITY_EMBEDDING_REVISION` 和带 xlrd 2.0.2 的 `XLS_EVIDENCE_PYTHON`。Ollama 在本机 11434 提供 `nomic-embed-text:latest`。Docker Compose 启动隔离的 MongoDB、对象存储和 Elasticsearch。以下各次运行使用独立的输出目录。示例基于上一步已生成的 `reports/format-baseline/v1`。

```sh
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/format-baseline/measure.cjs \
  reports/format-baseline/v1 reports/format-baseline/measured

node apps/api/test/ingestion/format-baseline/answers.cjs \
  reports/format-baseline/v1 reports/format-baseline/measured/measurements.private.json \
  reports/format-baseline/answer-plan --model deepseek-flash --max-tokens 250000
```

第二条命令为零调用预览。复核题号和预算后，用同一输入和上限执行一次，用 `--reviewed-plan` 指向上一步的 `plan.json`。私有网关配置为 JSON，提供 `DEEPSEEK_BASE_URL` 与 `DEEPSEEK_API_KEY`。网关运行时使用 Python 3.12 和 LiteLLM 1.112.0。 [真实模型评测预算](../../docs/evaluation-token-budget.md)

```sh
node apps/api/test/ingestion/format-baseline/answers.cjs \
  reports/format-baseline/v1 reports/format-baseline/measured/measurements.private.json \
  reports/format-baseline/answer-live --model deepseek-flash --max-tokens 250000 \
  --reviewed-plan reports/format-baseline/answer-plan/plan.json \
  --gateway-config /path/to/gateway.private.json \
  --gateway-python /path/to/gateway/bin/python3.12 --execute
```

## 复测图片证据

依照执行基线的方式启动本地依赖。使用同一冻结集预览图片增强计划，确认四张原件和预算后，在新目录执行。其余文档仍进入混合检索语料库。

```sh
node apps/api/test/ingestion/format-baseline/images.cjs \
  reports/format-baseline/v1 reports/format-baseline/image-plan \
  --model deepseek-flash --max-tokens 180000

node apps/api/test/ingestion/format-baseline/images.cjs \
  reports/format-baseline/v1 reports/format-baseline/image-live \
  --model deepseek-flash --max-tokens 180000 \
  --reviewed-plan reports/format-baseline/image-plan/plan.json \
  --gateway-config /path/to/gateway.private.json \
  --gateway-python /path/to/gateway/bin/python3.12 --execute
```

使用上节的问答命令，以 `image-live/measured/measurements.private.json` 为输入，加 `--format image`，预算设为 `--max-tokens 42000`，分别创建预览和执行目录。计划仅包含四张图片的八道题。

## 跨语言对照

用第 3 批 Excel OCR 语料结果和第 2 批图片增强语料结果为同一索引构建两组向量。保留现有本地 Ollama 服务和 BGE 重排服务。对照器记录 56 道题的两路候选、前 8 条结果、模型摘要和归档输入摘要。

```sh
ollama pull qwen3-embedding:0.6b
node apps/api/test/ingestion/format-baseline/cross-language.cjs \
  /path/to/reference /path/to/excel/measurements.private.json \
  /path/to/image/measured/measurements.private.json \
  reports/format-baseline/cross-language
```

可用 `--cases pdf-service,image-review` 定向预览和执行问答。先用下列命令生成候选问答输入，再按本页基线流程核对计划并执行。

```sh
jq '{manifestSha256,status:"collected",cleanupVerified,cases:.variants.qwen.rows}' \
  reports/format-baseline/cross-language/comparison.private.json \
  > reports/format-baseline/cross-language/qwen-answer-input.private.json
```
