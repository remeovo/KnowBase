import type { HybridSearchItem } from '../search/hybrid-search.service';

export function routeInstructions(items: HybridSearchItem[]): string[] {
  if (!items.some((item) => item.directedRouteQuotes?.length)) return [];
  return [
    '有向路径原文的格式为 Route: [稳定ID|显示名] -关系-> [稳定ID|显示名]。两条声明前一条的终点ID与后一条的起点ID完全相同，表示同一系统，即使显示名不同。只能沿 forwards-to 或 archives-to 的箭头方向串联；links-to 是只读链接，不算流转。',
    '仅用“已核对路径原句”或 directedRouteQuotes 标出的声明拼接这条路径。核对起点、终点和每一跳，联合引用每一跳完整的 Route 原句，用这些引句证明中转ID一致；不能把路径摘要或未引用的句子当作证据，也不能因为显示名不同就否认已明确的相同ID。',
  ];
}
