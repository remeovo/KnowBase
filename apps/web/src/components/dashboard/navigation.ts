import {
  BookOpen,
  Files,
  House,
  Layers3,
  MessageSquareText,
  Network,
  Search,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';

export interface DashboardNavigationItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: string;
}
export const workspaceNavigation: DashboardNavigationItem[] = [
  { to: '/dashboard', label: '工作台', icon: House },
  { to: '/documents', label: '文档库', icon: Files },
  { to: '/ask', label: 'AI 问答', icon: MessageSquareText, badge: 'AI' },
  { to: '/search', label: '检索工作台', icon: Search },
  { to: '/graph', label: '知识图谱', icon: Network },
];
export const adminNavigation: DashboardNavigationItem[] = [
  { to: '/answer-feedback', label: '问答反馈', icon: MessageSquareText },
  { to: '/review', label: '审核队列', icon: ShieldCheck },
  { to: '/index-upgrades', label: '索引升级', icon: Layers3 },
];
export function currentNavigation(path: string) {
  if (path.startsWith('/documents/'))
    return { label: '文档详情', icon: BookOpen };
  return (
    [...workspaceNavigation, ...adminNavigation].find(
      (item) => path === item.to || path.startsWith(`${item.to}/`),
    ) ?? workspaceNavigation[0]
  );
}
