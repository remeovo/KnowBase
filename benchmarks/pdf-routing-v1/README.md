# PDF 解析路由对照 v1

四份跨格式冻结原件和一份四页混合原件，共 10 页。两条 MinerU 路线接收同一份 PDF 原始字节，使用同一套 KnowBase 归一化。第三路运行 KnowBase 的原生 PDF.js，供核对文字层。

- **整份 Auto**使用 MinerU 4.2.3 Flash 的现有 `auto` 请求。
- **按页分组**先用 PDFium 读取文字层和位图覆盖率。空文字页或单个位图覆盖页面至少 10% 时走 Flash `ocr`，其余页走 Flash `txt`。相邻同模式的页合为一个请求，返回的原始页码须与请求一致。10% 是本轮选定的实验阈值。它只看最大位图的外接矩形，细碎图片、矢量图、错误字形和文字层可信度仍需独立验证。
- **逐页拆分反例**对付款台账的两页分别提交 Flash `auto`，检查页号、表内容和上下文分类的变化。

两路 MinerU 每次各核对 13 项条件。评分使用归一化后的页与块。扫描表逐行检查单位、负号、零和空格。续表核对两个同名行的独立出处。多栏检查左栏结论和右栏行动的先后。混合页检查证据覆盖、隐藏层冲突及重复。原件图像和解析块关系见[执行记录](../../docs/modernization/document-parsing-roadmap.md#第-4-批pdf-解析路由对照)。

| 混合件原页 | 可见证据                                  | 文字层情况                               |
| ---------- | ----------------------------------------- | ---------------------------------------- |
| 1          | 常规巡检间隔 27 分钟                      | 原生文字                                 |
| 2          | Delta 传感器偏差 −2.75 mm                 | 整页扫描，无文字层                       |
| 3          | 调度窗口 32 分钟，扫描凭条写 Cedar Gate   | 只有正文可从文字层读取                   |
| 4          | 远程站限时 46 分钟，主管代码 Maple Bridge | 隐藏层写 64 分钟，并重复图片中的主管代码 |

[冻结输入摘要](manifest.json) · [四份原件原有检查](../ingestion-formats-v1/cases.json) · [归一化后评分条件](score.cjs)

## 复跑

使用 [跨格式基线](../ingestion-formats-v1/README.md#复现) 的四份原件。混合件和页面检查采用 Python 3.12、Pillow 13.0.0、reportlab 5.1.3 和 pypdfium2 5.15.2。启动本地 MinerU 4.2.3 Flash 并关闭图片语义增强。

```sh
mineru-kit api-server --host 127.0.0.1 --port 18983 --tier flash \
  --disable-image-analysis --upload-dir /path/to/isolated/tasks
```

在仓库根目录单独运行以下命令。将 `originals` 指向冻结集的原件目录。`comparison` 对应新增目录，每次复测换一个目录。

```sh
originals=/path/to/frozen/originals
fixture_dir=reports/modernization-m7/pdf-routing-v1/fixtures
comparison=reports/modernization-m7/pdf-routing-v1/comparison
python benchmarks/pdf-routing-v1/fixtures.py "$fixture_dir/mixed.pdf"
python benchmarks/pdf-routing-v1/inventory.py \
  "$originals/scanned-table-development.pdf" "$originals/cross-page-table-development.pdf" \
  "$originals/multicolumn-development.pdf" "$originals/service.pdf" \
  "$fixture_dir/mixed.pdf" > "$fixture_dir/inventory.json"
pdftoppm -scale-to 840 -png "$fixture_dir/mixed.pdf" "$fixture_dir/mixed"
pnpm --filter @knowbase/api build
node --test benchmarks/pdf-routing-v1/routes.test.cjs
node benchmarks/pdf-routing-v1/compare.cjs 18983 "$originals" "$fixture_dir" "$comparison"
node benchmarks/pdf-routing-v1/score.cjs "$comparison" > "$comparison/score.json"
```

对照器会核验冻结摘要和页码，并保留每次请求的任务 ID、页范围、实际模式、耗时、压缩包与质量状态。原生、整份和按页结果均可在输出目录回看。全部运行使用本地模型，无付费问答或视觉请求。

## 独立混合件与续表复测

新增两份合成原件共 5 页。

| 原件     | 页  | 原件核对项                                                                                                                                                              |
| -------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 扫描续表 | 1   | 表 7 包含 Station、Offset (mm)、Disposition 三列，North Gate 为 1.80 mm。                                                                                               |
| 扫描续表 | 2   | 显式续表且本页缺表头。Delta Pier 为 −4.80 mm、Pending。South Mill 的数值格为空、Not measured。West Dock 为 0.00 mm、Cleared。数据应定位到第 2 页，表头应定位到第 1 页。 |
| 扫描续表 | 3   | 独立的表 8 使用 Shift 列。同名 Delta Pier 行是 Night、Closed。                                                                                                          |
| 检查凭条 | 1   | 原生段落下夹有扫描凭条，图片占页面 5.57%，可见编号 Birch Harbor。                                                                                                       |
| 检查凭条 | 2   | 整页扫描的非工作时段响应时限为 53 分钟。                                                                                                                                |

沿用上节的环境和服务。复测增加整份强制 OCR 对照。按页候选先核对两种结构输出的原始页码覆盖和图像路径，再把页面汇总交给现有适配器做一次整文归一化。每组保留请求模式、任务 ID 和原始压缩包。汇总仅用于评测。 [复测原件摘要](followup-manifest.json) · [评分条件](followup-score.cjs)

```sh
fixture_dir=reports/modernization-m7/pdf-routing-followup/fixtures
comparison=reports/modernization-m7/pdf-routing-followup/comparison
python benchmarks/pdf-routing-v1/followup-fixtures.py "$fixture_dir"
python benchmarks/pdf-routing-v1/inventory.py \
  "$fixture_dir/scanned-continuation.pdf" "$fixture_dir/inspection-slips.pdf" \
  > "$fixture_dir/inventory.json"
pnpm --filter @knowbase/api build
node --test benchmarks/pdf-routing-v1/*.test.cjs
node benchmarks/pdf-routing-v1/compare.cjs 18983 "$fixture_dir" "$fixture_dir" "$comparison" --followup
node benchmarks/pdf-routing-v1/followup-score.cjs "$comparison" > "$comparison/score.json"
```

## 异常页 OCR 补跑

把四份跨格式基线原件放在 `originals`，把 `mixed.pdf`、`scanned-continuation.pdf` 和 `inspection-slips.pdf` 放在 `fixture_dir`。按前两节准备同一个 MinerU Flash 实例。两路全量结果及补跑压缩包会保留在新建的输出目录。

```sh
originals=/path/to/frozen/originals
fixture_dir=/path/to/pdf-routing-fixtures
comparison=reports/modernization-m7/pdf-routing-repair/comparison
python benchmarks/pdf-routing-v1/inventory.py \
  "$originals/"{scanned-table-development,cross-page-table-development,multicolumn-development,service}.pdf \
  "$fixture_dir/"{mixed,scanned-continuation,inspection-slips}.pdf > "$fixture_dir/inventory.json"
pnpm --filter @knowbase/api build
node benchmarks/pdf-routing-v1/compare.cjs 18983 "$originals" "$fixture_dir" "$comparison" --repair
node benchmarks/pdf-routing-v1/score.cjs "$comparison" --repair > "$comparison/baseline-score.json"
node benchmarks/pdf-routing-v1/followup-score.cjs "$comparison" --repair > "$comparison/followup-score.json"
node --test benchmarks/pdf-routing-v1/*.test.cjs
python -m unittest discover -s benchmarks/pdf-routing-v1 -p 'test_*.py'
```

续表边界的独立验算使用 Poppler 渲染、Pillow 检查表线、macOS Vision 逐格识别。再核对逐格拼回的各行与 MinerU 的扫描页行文本一致。运行后可查看逐格候选、原页坐标、两个渲染页和解析结果的摘要，以及表头关联与复核状态。

```sh
pdftoppm -scale-to 2100 -png "$fixture_dir/scanned-continuation.pdf" "$comparison/continuation"
swiftc apps/api/test/vision/local-ocr.swift -o "$comparison/local-ocr"
python benchmarks/pdf-routing-v1/ruled-grid.py \
  "$comparison/scanned-continuation.pdf.repaired.json" 1 2 \
  "$comparison/continuation-1.png" "$comparison/continuation-2.png" \
  "$comparison/local-ocr" > "$comparison/ruled-grid.json"
node benchmarks/pdf-routing-v1/link-grid.cjs "$comparison/scanned-continuation.pdf.repaired.json" \
  "$comparison/ruled-grid.json" > "$comparison/continuation-candidate.json"
```

[实测与下一批范围](../../docs/modernization/document-parsing-roadmap.md#异常页-ocr-补跑与续表边界)

## 第 5 批隔离入库与回退

准备上节生成的 `comparison`，以及对应的原件目录和夹具目录。启动本地 Ollama 和固定权重的 BGE。对照使用 `nomic-embed-text:latest` 的冻结摘要和 18081 端口的 BGE 实例。脚本为 PostgreSQL、MongoDB、MinIO 和 Elasticsearch 启动独立 Compose 项目，结束时清理测试资源。 [BGE 启动命令](../../docs/rerank.md#本机运行)

```sh
pnpm --filter @knowbase/api build
DELIVERY_TEST_PULL_POLICY=never node apps/api/test/ingestion/pdf-shadow/run.cjs \
  "$originals" "$fixture_dir" "$comparison" reports/modernization-m7/pdf-routing-shadow
```

脚本从冻结的 MinerU 压缩包重建基线和补 OCR 正文，使用同一批 PDF 做 15 道检索及原页定位检查。测试版元数据由脚本采纳，通过实际索引代际与授权读路径验证召回、回退、撤权和删除。指标为前 8 名中取到可定位原页的证据，逐题排名和来源结果写入 `shadow.private.json`。 [隔离实测记录](../../docs/modernization/document-parsing-roadmap.md#第-5-批pdf-异常页-ocr-影子验证)

## PDF 审核发布试点

沿用影子测试准备的原件、解析包和本地模型。下面运行隔离 API、Worker 和数据库。MinerU 测试端按原件 SHA-256 回放第 4 批的真实结果。扫描续表使用合并后的候选压缩包，其余用整份 Auto 压缩包。四份原件覆盖扫描续表、隐藏文字层冲突、同页小凭条和含空格的校准表。

```sh
pnpm --filter @knowbase/api build
DELIVERY_TEST_PULL_POLICY=never node apps/api/test/ingestion/pdf-pilot/run.cjs \
  "$originals" "$fixture_dir" "$comparison" reports/modernization-m7/pdf-routing-pilot
node --test apps/api/test/ingestion/pdf-pilot/*.test.cjs
```

通过 HTTP 上传、采纳提取结果、提交审核、管理员发布、检索、打开来源、拒绝重解析和删除。测试只用合成原件和本地模型。每次运行使用新目录，逐题排名、页码、HTTP 状态和清理结果保存在 `pilot.private.json`。

## 公开业务 PDF 实时补跑与答案引用

使用 IRS 的 2024 年 3 月版 W-9 填报说明。原件 SHA-256 为 `ec609a8bf9fac7da593355a57e49e0aa4d569eaceca3a7a84255104d864b1c34`。副本仅将第 2 页转成整页扫描图，保留其余 6 页。复现使用 Python 3.12、pypdf 7.3.0、pypdfium2 5.15.2 和 reportlab 5.1.3。 [IRS 原件](https://www.irs.gov/pub/irs-pdf/iw9.pdf)

```sh
input=reports/modernization-m7/public-pdf-fixtures
mkdir -p "$input"
curl -fLsS https://www.irs.gov/pub/irs-pdf/iw9.pdf -o "$input/irs-iw9.pdf"
python benchmarks/pdf-routing-v1/public-mixed.py "$input/irs-iw9.pdf" "$input/irs-iw9-mixed.pdf" 2
python benchmarks/pdf-routing-v1/inventory.py "$input/irs-iw9.pdf" "$input/irs-iw9-mixed.pdf" \
  > "$input/inventory.json"
pnpm --filter @knowbase/api build
DELIVERY_TEST_PULL_POLICY=never node apps/api/test/ingestion/pdf-pilot/run.cjs --live \
  "$input" http://127.0.0.1:18983 qwen2.5:0.5b reports/modernization-m7/pdf-routing-public
```

复用前节的本机 MinerU Flash、Ollama 和 BGE。脚本取得本次实时 MinerU 任务结果并保留压缩包，通过隔离测试 Tasks 接口交给正常上传、审核发布 Worker。两版文档分别检查 24%、30% 与 W-7 条款，独立核对召回原页和答案中支持该结论的引文。质量失败以非零退出并保留逐题报告。 [实测记录](../../docs/modernization/document-parsing-roadmap.md#公开业务-pdf-的实时补跑与回答)

### 用 DeepSeek Flash 对照问答

传入相同原件和已完成来源定位检查的本地试跑目录。预览会核对原件、解析包和问题，仅写入计划文件。

```sh
node apps/api/test/ingestion/pdf-pilot/run.cjs --flash "$input" "$local_run" "$plan_dir" \
  --model deepseek-flash --max-calls 36 --max-tokens 120000
```

使用新输出目录执行同一计划，并传入 `--execute --reviewed-plan "$plan_dir/plan.json"`。用 `--gateway-config` 指定本地私有网关配置，用 `--gateway-python` 指定固定 LiteLLM 运行时。预算按实际发往供应方的调用核算，响应缺失时停止后续模型请求。 [预算规则](../../docs/evaluation-token-budget.md)

### 独立业务 PDF 保留集

冻结 IRS 2026 W-4、同原件第 3 页的栅格化副本和 NIST TN 1297（1994 修订）。三个 PDF 的 SHA-256、页数、问句及原页都在 [holdout-inputs.cjs](../../apps/api/test/ingestion/pdf-pilot/holdout-inputs.cjs) 中。官方链接若返回新版，摘要检查会停止评测。沿用上面的 Python 版本及依赖、本机 MinerU、Ollama 和 BGE。

```sh
input=reports/modernization-m7/pdf-holdout-input
capture=reports/modernization-m7/pdf-holdout-capture
mkdir -p "$input"
curl -fLsS https://www.irs.gov/pub/irs-pdf/fw4.pdf -o "$input/irs-w4.pdf"
curl -fLsS https://www.nist.gov/system/files/documents/2017/05/09/tn1297s.pdf -o "$input/nist-calibration.pdf"
python benchmarks/pdf-routing-v1/public-mixed.py "$input/irs-w4.pdf" "$input/irs-w4-mixed.pdf" 3
python benchmarks/pdf-routing-v1/inventory.py \
  "$input/irs-w4.pdf" "$input/irs-w4-mixed.pdf" "$input/nist-calibration.pdf" > "$input/inventory.json"
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/pdf-pilot/holdout-capture.cjs "$input" http://127.0.0.1:18983 "$capture"
DELIVERY_TEST_PULL_POLICY=never node apps/api/test/ingestion/pdf-pilot/run.cjs --holdout-sources \
  "$input" "$capture" reports/modernization-m7/pdf-holdout-sources
node apps/api/test/ingestion/pdf-pilot/run.cjs --flash "$input" "$capture" "$plan_dir" \
  --holdout --model deepseek-flash --max-calls 36 --max-tokens 70000
```

采集和检索共零次付费调用。采集输出原始 Auto、局部 OCR 和合并压缩包及 SHA-256，另保留归一化块。检索通过独立的当前 HTTP 环境定位正确原页，未命中时检查证据在已建索引中是否存在。计划用 `--holdout` 固定本次捕获摘要、每份原件、每道问题的原页和回查规则。单轮筛查和正式三轮都使用新输出目录及已预览计划。正式三轮使用 `--rounds 3` 并单独预览预算。问答报告保留原始回答与引文，业务值的语言等价表述需逐题核对。 [独立保留集结果](../../docs/modernization/document-parsing-roadmap.md#第-5-批独立业务-pdf-验收)

## 缺裁图 OCR 页的原页渲染

在本地使用已安装 `pypdfium2` 和 `Pillow` 的 Python 环境。输入为视觉抽查冻结计划和对应原件。输出包含原始页码、原件和图片摘要、尺寸、大小与状态。评测工具不请求模型。

```sh
base=reports/modernization-m7/cross-format-baseline-2026-12-07
python -m unittest discover -s benchmarks/pdf-routing-v1 -p 'test_*.py'
python benchmarks/pdf-routing-v1/render-missing-ocr-pages.py \
  "$base/stage5-pdf-vision-full-plan/plan.json" \
  "$base/stage5-pdf-missing-crop-render" \
  "$base/stage4-pdf-repair-fixtures/mixed.pdf" \
  "$base/stage4-pdf-repair-fixtures/inspection-slips.pdf" \
  "$base/stage5-live-input/irs-iw9-mixed.pdf"
```

## 双路 OCR 路由回放

使用第 5 批逐项视觉复核计划、与该计划对应的原件补图 JPEG，以及保存的两路 OCR。每个原件目录含 `original.pdf`、按页记录 MinerU 块的 `ocr.json`，以及本地 OCR 输出 `<原始页码>.json`。本地 OCR 数据由 `apps/api/test/vision/local-ocr.swift` 读取 PDFium 渲染的原页图生成。保存的补图映射位于 `jpeg-plan.json`，包含 PDF 和 JPEG 摘要。回放会核对原件、候选图及主 OCR 文本的摘要，并验证原样本上的抽查计划与已冻结计划一致。

```sh
pnpm --filter @knowbase/api build
node --test benchmarks/pdf-routing-v1/*.test.cjs
base=reports/modernization-m7/cross-format-baseline-2026-12-07
node benchmarks/pdf-routing-v1/replay-ocr-disagreement.cjs \
  "$base/stage5-pdf-vision-v2-plan/plan.json" \
  "$base/stage5-independent-ocr" \
  "$base/stage5-pdf-missing-crop-render" \
  "$base/stage5-independent-ocr/route-replay-rerun.private.json"
```

## Flash 与 Standard 局部分档实测

使用开放到 Standard 且已准备本地模型的 MinerU 4.2.3 服务。`inventory.py` 为同一批原件生成页码、文字层与位图清单。脚本读取冻结计划和清单，校验原件摘要，输出每个阶段的原始 ZIP、页级结果与复核状态。

```sh
pnpm --filter @knowbase/api build
node --test benchmarks/pdf-routing-v1/*.test.cjs
node benchmarks/pdf-routing-v1/run-tiered-pdf.cjs \
  http://127.0.0.1:18997 "$frozen_vision_plan" "$page_inventory" "$new_report_dir" "${pdfs[@]}"
```
