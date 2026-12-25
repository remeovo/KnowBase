import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { ToastHost } from '@/components/toast';
import { authApi, authStorage, workspaceApi } from '@/lib/api';
import { DashboardSidebar } from '@/components/dashboard/sidebar';
import { ApiError } from '@/lib/api-error';
import { DashboardTopbar } from '@/components/dashboard/topbar';

// Adapted from the supplied dashboard-layout: separate sidebar and an inset,
// framed workspace. Existing React Router routes continue to own navigation.
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState(authStorage.getUser);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('knowbase-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => authStorage.subscribe(() => setUser(authStorage.getUser())),
    [],
  );
  useEffect(() => {
    let pending: AbortController | undefined;
    const refresh = () => {
      const token = authStorage.getToken();
      if (!token) return;
      const selected = authStorage.getUser()?.workspace?.id;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const current = () =>
        !controller.signal.aborted &&
        authStorage.getToken() === token &&
        authStorage.getUser()?.workspace?.id === selected;
      void authApi.me(controller.signal).then(
        (next) => {
          if (current()) authStorage.set({ accessToken: token, user: next });
        },
        async (error: unknown) => {
          if (
            !current() ||
            !(error instanceof ApiError) ||
            error.status !== 403 ||
            !selected
          )
            return;
          // A revoked space is removed immediately, even if loading the fallback fails.
          setUser(null);
          try {
            const spaces = await workspaceApi.list(controller.signal);
            const personal = spaces.find(({ kind }) => kind === 'PERSONAL');
            if (!personal || !current()) return;
            const next = await authApi.me(controller.signal, personal.id);
            if (!current()) return;
            navigate('/dashboard', { replace: true });
            authStorage.set({ accessToken: token, user: next });
          } catch {
            // Refresh on focus can retry while the revoked workspace stays hidden.
          }
        },
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [navigate]);
  useEffect(() => {
    setMobileOpen(false);
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [location.pathname]);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(min-width: 768px)');
    const resize = () => {
      if (media.matches) setMobileOpen(false);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const toggleSidebar = () =>
    setCollapsed((current) => {
      try {
        localStorage.setItem('knowbase-sidebar-collapsed', current ? '0' : '1');
      } catch {
        /* Keep the session usable without browser storage. */
      }
      return !current;
    });
  return (
    <div className="dashboard-layout flex h-svh gap-0 overflow-hidden md:gap-5 lg:gap-6">
      <a
        href="#main-content"
        className="sr-only z-[80] rounded-lg bg-primary p-3 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        跳到主要内容
      </a>
      <DashboardSidebar
        user={user}
        collapsed={collapsed}
        onToggle={toggleSidebar}
        mobileOpen={mobileOpen}
        onMobileChange={setMobileOpen}
        onMobileClosed={() => mobileTriggerRef.current?.focus()}
      />
      <div className="flex min-w-0 flex-1 flex-col md:py-1.5 md:pr-1.5">
        <div className="dashboard-frame flex min-h-0 flex-1 flex-col overflow-hidden border bg-background md:rounded-2xl">
          <DashboardTopbar
            mobileTriggerRef={mobileTriggerRef}
            canViewEvaluation={Boolean(
              user?.evaluationMaintainer ||
              (user?.superAdmin && !user.workspace),
            )}
            canManageOrganization={Boolean(
              (user?.workspace?.kind === 'ORGANIZATION' &&
                user.role === 'ADMIN') ||
              (user?.superAdmin && !user.workspace),
            )}
            isPlatformAdmin={user?.superAdmin === true}
            showWikiReminder={Boolean(user)}
            onOpenMobile={() => setMobileOpen(true)}
          />
          <div
            ref={scrollRef}
            className="dashboard-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <main
              id="main-content"
              tabIndex={-1}
              className="mx-auto min-h-[calc(100%-52px)] w-full max-w-[1440px] px-4 py-6 outline-none sm:px-6 md:px-7 md:py-8 xl:px-10"
            >
              <div
                key={`${user?.workspace?.id}:${location.pathname}`}
                className="page-enter"
              >
                {user || !authStorage.getToken() ? (
                  <Outlet context={user} />
                ) : (
                  <p role="status">正在恢复工作空间…</p>
                )}
              </div>
            </main>
            <footer className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 pb-5 pt-3 text-[10px] text-muted-foreground sm:px-6 md:px-7 xl:px-10">
              <span>KnowBase · 团队知识空间</span>
              <span>文档沉淀 · 知识连接 · 有据可依</span>
            </footer>
          </div>
        </div>
      </div>
      <ToastHost />
    </div>
  );
}
