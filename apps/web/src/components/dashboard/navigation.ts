import {
  BookOpen,
  Building2,
  Files,
  FileCheck2,
  House,
  Layers3,
  MessageSquareText,
  Network,
  Search,
  ShieldCheck,
  UsersRound,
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
  { to: '/wiki', label: '知识手册', icon: BookOpen },
];
export const adminNavigation: DashboardNavigationItem[] = [
  { to: '/answer-feedback', label: '问答反馈', icon: MessageSquareText },
  { to: '/review', label: '审核队列', icon: ShieldCheck },
];
export const evaluationNavigation: DashboardNavigationItem[] = [
  { to: '/evaluation', label: '评测用例', icon: FileCheck2 },
];
export const organizationNavigation: DashboardNavigationItem[] = [
  { to: '/organization', label: '成员与团队', icon: UsersRound },
];
export const platformNavigation: DashboardNavigationItem[] = [
  { to: '/platform/organizations', label: '组织空间', icon: Building2 },
  { to: '/index-upgrades', label: '索引升级', icon: Layers3 },
];
export function currentNavigation(
  path: string,
  canViewEvaluation: boolean,
  canManageOrganization: boolean,
  isPlatformAdmin: boolean,
) {
  if (path.startsWith('/documents/'))
    return { label: '文档详情', icon: BookOpen };
  return (
    [
      ...workspaceNavigation,
      ...adminNavigation,
      ...(canViewEvaluation ? evaluationNavigation : []),
      ...(canManageOrganization ? organizationNavigation : []),
      ...(isPlatformAdmin ? platformNavigation : []),
    ].find((item) => path === item.to || path.startsWith(`${item.to}/`)) ??
    workspaceNavigation[0]
  );
}
