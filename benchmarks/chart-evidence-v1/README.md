# 图表证据对照 v1

冻结六张合成 PNG 的字节摘要。两条路径都看同一份原图，模型提示词只包含通用转换或描述任务。

| 样本        | 原图核对项                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| return-rate | 返工率 A 线 2.5%、B 线 1.0%、C 线 0.0%                                                                                          |
| monthly     | 4 月 9 件、5 月 14 件、6 月 11 件                                                                                               |
| legend      | 第一季度蓝舟 20、青禾 30。第二季度蓝舟 35、青禾 15。单位为件，依据刻度。第一季度蓝柱在左，第二季度橙柱在左                      |
| signed      | 单位为千美元。East 的 Baseline 为 3.0、Current 为 −2.5。West 的 Current 为 4.5，Baseline 槽位标有 0.0，零点处没有可辨认的蓝色柱 |
| unknown     | North 标有 2.5%。South 高于 North，精确数值缺少标签和刻度                                                                       |
| nonchart    | 单选控件，Automatic review 未选中，Manual review 已选中                                                                         |

原图复现时将跨格式冻结集的 `chart-development.png`、`review-mode.png` 分别命名为 `return-rate.png`、`nonchart.png`。将视觉开发集已准备的 `chart-legend.png`、`chart-text.png` 分别命名为 `legend.png`、`monthly.png`。用 `fixtures.py` 和 Arial 常规字体生成另两张。按 [冻结摘要](manifest.json) 检查字节。

专用模型使用 [固定 PP-Chart2Table 权重](https://huggingface.co/PaddlePaddle/PP-Chart2Table_safetensors/tree/13f9fa591480881e8eba90080dee5f82020007b2)。参考环境为 Python 3.12、Torch 2.15.0、Transformers 5.26.0、Pillow 13.0.0，MPS 上用 FP16。核对权重文件 SHA-256 为 `725fec36a72e44cf5e1b5e8f1055b1a7d015b730919809a5cfa352f56b4d60bd`。

```sh
python benchmarks/chart-evidence-v1/fixtures.py path/to/pngs '/System/Library/Fonts/Supplemental/Arial.ttf'
python apps/api/test/vision/chart-table.py /path/to/model /path/to/table.private.jsonl \
  path/to/pngs/{return-rate,monthly,legend,signed,unknown,nonchart}.png
pnpm --filter @knowbase/api build
node apps/api/test/vision/chart-vision.cjs path/to/pngs /path/to/plan \
  --model deepseek-flash --max-tokens 180000
```

复核零调用计划后，用新输出目录重复视觉命令，并传入 `--reviewed-plan /path/to/plan/plan.json`、`--gateway-config /path/to/gateway.private.json`、`--gateway-python /path/to/python3.12` 以及 `--execute`。 [预算规则](../../docs/evaluation-token-budget.md)
