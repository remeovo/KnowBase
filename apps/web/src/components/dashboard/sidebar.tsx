import * as Dialog from '@radix-ui/react-dialog';
import {
  Building2,
  ChevronsUpDown,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  X,
} from 'lucide-react';
import { NavLink, useNavigate } from 'react-router-dom';
import { authApi, type AuthUser } from '@/lib/api';
import { cn } from '@/lib/utils';
import { DashboardBrand } from './brand';
import { WorkspacePicker } from './workspace-picker';
import {
  adminNavigation,
  evaluationNavigation,
  organizationNavigation,
  platformNavigation,
  workspaceNavigation,
} from './navigation';
import { useTheme } from './theme-provider';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface SidebarProps {
  user: AuthUser | null;
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onMobileChange: (open: boolean) => void;
  onMobileClosed: () => void;
}

// The supplied DashboardSidebar's organization card, grouped navigation and footer
// are wired to the existing user and routes rather than its sample organizations.
export function DashboardSidebar({
  user,
  collapsed,
  onToggle,
  mobileOpen,
  onMobileChange,
  onMobileClosed,
}: SidebarProps) {
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const name = user?.displayName || user?.username || '演示成员';
  const initials = name.slice(0, 1).toUpperCase();
  const roleLabel =
    user?.workspace?.kind === 'PERSONAL'
      ? '个人空间'
      : user?.superAdmin && !user.workspace
        ? '超级管理员'
        : user?.role === 'ADMIN'
          ? '管理员'
          : '成员';
  const contents = (compact: boolean, mobile = false) => (
    <>
      <div
        className={cn(
          'dashboard-organization rounded-2xl border bg-background p-3',
          compact && 'p-2',
        )}
      >
        <div
          className={cn(
            'mb-5 flex items-center justify-between gap-1',
            compact && 'mb-3 flex-col',
          )}
        >
          <NavLink
            to="/dashboard"
            aria-label="KnowBase 工作台"
            onClick={() => onMobileChange(false)}
          >
            <DashboardBrand compact={compact} />
          </NavLink>
          <button
            type="button"
            className="dashboard-icon-button"
            aria-label={mobile ? '关闭导航' : compact ? '展开侧栏' : '收起侧栏'}
            onClick={mobile ? () => onMobileChange(false) : onToggle}
          >
            {mobile ? (
              <X size={18} />
            ) : compact ? (
              <PanelLeftOpen size={17} />
            ) : (
              <PanelLeftClose size={17} />
            )}
          </button>
        </div>
        {user?.workspace ? (
          <WorkspacePicker
            key={user.workspace.id}
            current={user.workspace}
            compact={compact}
            onSwitch={() => onMobileChange(false)}
          />
        ) : (
          <div
            className={cn(
              'flex items-center gap-2.5 rounded-xl bg-secondary p-2.5',
              compact && 'justify-center px-1',
            )}
            title={compact ? user?.team || '团队知识空间' : undefined}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
              <Building2 size={15} aria-hidden="true" />
            </span>
            {!compact && (
              <div className="min-w-0">
                <p className="truncate text-[12px] font-semibold">
                  {user?.team || '团队知识空间'}
                </p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  企业知识工作区
                </p>
              </div>
            )}
          </div>
        )}
        {!compact && (
          <div className="mt-4 flex items-center gap-2.5 px-1">
            <span className="dashboard-avatar size-7 text-[11px]">
              {initials}
            </span>
            <div className="min-w-0">
              <p className="truncate text-[11px] text-muted-foreground">
                当前身份
              </p>
              <p className="truncate text-xs font-medium">{name}</p>
            </div>
            <span className="ml-auto rounded-md border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {roleLabel}
            </span>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-7">
        {[
          { label: '工作空间', items: workspaceNavigation },
          ...(user?.role === 'ADMIN'
            ? [{ label: '内容管理', items: adminNavigation }]
            : []),
          ...(user?.evaluationMaintainer ||
          (user?.superAdmin && !user.workspace)
            ? [{ label: '评测管理', items: evaluationNavigation }]
            : []),
          ...((user?.workspace?.kind === 'ORGANIZATION' &&
            user.role === 'ADMIN') ||
          (user?.superAdmin && !user.workspace)
            ? [{ label: '组织管理', items: organizationNavigation }]
            : []),
          ...(user?.superAdmin
            ? [{ label: '平台管理', items: platformNavigation }]
            : []),
        ].map((group) => (
          <nav
            key={group.label}
            aria-label={group.label === '工作空间' ? '主要导航' : group.label}
            className="mb-7"
          >
            {!compact && (
              <p className="mb-3 px-3 text-[11px] font-medium text-muted-foreground">
                {group.label}
              </p>
            )}
            <div className="space-y-1.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => onMobileChange(false)}
                  title={compact ? item.label : undefined}
                  aria-label={item.label}
                  className={({ isActive }) =>
                    cn(
                      'dashboard-nav-link',
                      isActive && 'dashboard-nav-link-active',
                      compact && 'justify-center px-0',
                    )
                  }
                >
                  <item.icon
                    className="size-[19px] shrink-0"
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                  {!compact && (
                    <>
                      <span>{item.label}</span>
                      {item.badge && (
                        <span className="ml-auto rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                          {item.badge}
                        </span>
                      )}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </nav>
        ))}
      </div>
      <div className="px-2 pb-3 pt-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className={cn(
                'flex w-full items-center gap-2.5 rounded-xl p-2 text-left hover:bg-accent',
                compact && 'justify-center px-0',
              )}
              aria-label="账号菜单"
            >
              <span className="dashboard-avatar size-10 shrink-0">
                {initials}
              </span>
              {!compact && (
                <>
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium">
                      {name}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {user?.username || 'KnowBase 演示'}
                    </span>
                  </span>
                  <ChevronsUpDown
                    size={15}
                    className="ml-auto shrink-0 text-muted-foreground"
                  />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel>
              <span className="block font-medium text-foreground">{name}</span>
              <span>
                {roleLabel} · {user?.team || '团队知识空间'}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={toggleTheme}>
              {theme === 'dark' ? <Sun /> : <Moon />}
              {theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => {
                authApi.logout();
                navigate('/login', { replace: true });
              }}
            >
              <LogOut />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
  return (
    <>
      <aside
        aria-label="工作区导航"
        className={cn(
          'dashboard-sidebar hidden h-svh shrink-0 flex-col p-1.5 md:flex',
          collapsed ? 'w-[82px]' : 'w-[260px]',
        )}
      >
        {contents(collapsed)}
      </aside>
      <Dialog.Root open={mobileOpen} onOpenChange={onMobileChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/35 backdrop-blur-sm md:hidden" />
          <Dialog.Content
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              onMobileClosed();
            }}
            aria-describedby={undefined}
            className="dashboard-sidebar fixed inset-y-0 left-0 z-50 flex w-[min(280px,calc(100vw-40px))] flex-col p-1.5 outline-none md:hidden"
          >
            <Dialog.Title className="sr-only">工作区导航</Dialog.Title>
            {contents(false, true)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
