const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const manifest = require("./manifest.json");
const { verifyOutputPages } = require("./routes.cjs");

const checks = {
  "scanned-table-development.pdf": [
    [1, "单位与负值在原行", /偏差\(mm\).*探头甲<\/td><td>-1\.25/su],
    [
      1,
      "乙为零且丙为空",
      /探头乙<\/td><td>0\.00.*探头丙<\/td><td><\/td><td>未测/su,
    ],
  ],
  "cross-page-table-development.pdf": [
    [1, "预付 36.50 万元", /金额\(万元\).*\| 预付 \| 36\.50 \|/su],
    [1, "第 1 页留置未批准", /\| 留置 \| 0\.00 \| 未批准 \|/u],
    [
      2,
      "第 2 页续表留置待复核",
      /里程碑付款台账\(续表\).*\| 留置 \| 0\.00 \| 待复核 \|/su,
    ],
  ],
  "multicolumn-development.pdf": [
    [
      1,
      "左栏审批、右栏措施及栏序",
      /左栏:审批结论.*北区尚未批准.*右栏:后续措施.*先完成阀门复核.*再提交专项评审/su,
    ],
  ],
  "service.pdf": [
    [
      1,
      "普通条款 18 分钟",
      /General service.*Ordinary response time: 18 minutes/su,
    ],
    [
      2,
      "远程站例外 45 分钟",
      /Remote station exception.*Remote station response time: 45 minutes/su,
    ],
  ],
  "mixed.pdf": [
    [1, "原生正文 27 分钟", /Inspection interval: 27 minutes/u],
    [2, "扫描件负偏差", /Sensor Delta offset: -2\.75 mm/u],
    [
      3,
      "原生正文与图片证据均保留，依序出现",
      /Dispatch window: 32 minutes.*Release code: Cedar Gate/su,
    ],
    [
      4,
      "可见 46 分钟，排除隐藏层 64 分钟",
      /Remote station limit: 46 minutes/u,
      /64 minutes/u,
    ],
    [4, "图层与隐藏层共有的代码只出现一次", /Supervisor code: Maple Bridge/u],
  ],
};

const [output, option] = process.argv.slice(2);
if (!output || (option !== undefined && option !== "--repair"))
  throw new Error("Usage: score.cjs COMPARISON_OUTPUT [--repair]");
const names = readdirSync(output);
const read = (name) => JSON.parse(readFileSync(join(output, name), "utf8"));
const report = {};
for (const [file, { sha256, pageCount }] of Object.entries(manifest)) {
  report[file] = {};
  for (const variant of [
    "whole",
    option === "--repair" ? "repaired" : "route",
  ]) {
    const runs =
      variant !== "route"
        ? [read(`${file}.${variant}.json`)]
        : names
            .filter(
              (name) =>
                name.startsWith(`${file}.route-`) && name.endsWith(".json"),
            )
            .map(read);
    if (runs.some((run) => run.sha256 !== sha256))
      throw new Error(`Unexpected digest for ${file}`);
    verifyOutputPages(
      runs.flatMap((run) => run.actualPages),
      Array.from({ length: pageCount }, (_, index) => index + 1),
    );
    const blocks = runs.flatMap((run) => run.blocks);
    report[file][variant] = checks[file].map(
      ([page, check, expected, forbidden]) => {
        const text = blocks
          .filter((block) => block.source.page === page)
          .map((block) => block.text.normalize("NFKC"))
          .join("\n");
        return {
          page,
          check,
          pass:
            [...text.matchAll(new RegExp(expected, expected.flags + "g"))]
              .length === 1 && !forbidden?.test(text),
        };
      },
    );
  }
}
console.log(JSON.stringify(report, null, 2));
if (
  Object.values(report).some((variants) =>
    Object.values(variants).some((results) =>
      results.some(({ pass }) => !pass),
    ),
  )
)
  process.exitCode = 1;
