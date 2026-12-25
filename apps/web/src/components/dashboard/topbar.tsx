import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { BookOpen, ChevronRight, Menu, Moon, Search, Sun } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { WikiReviewReminder } from '@/components/wiki-review-reminder';
import { currentNavigation } from './navigation';
import { useTheme } from './theme-provider';

export function DashboardTopbar({
  onOpenMobile,
  mobileTriggerRef,
  canViewEvaluation,
  canManageOrganization,
  isPlatformAdmin,
  showWikiReminder,
}: {
  onOpenMobile: () => void;
  mobileTriggerRef: RefObject<HTMLButtonElement | null>;
  canViewEvaluation: boolean;
  canManageOrganization: boolean;
  isPlatformAdmin: boolean;
  showWikiReminder: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const page = currentNavigation(
    location.pathname,
    canViewEvaluation,
    canManageOrganization,
    isPlatformAdmin,
  );
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState(
    () => new URLSearchParams(location.search).get('q') ?? '',
  );
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setQuery(new URLSearchParams(location.search).get('q') ?? '');
  }, [location.search]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    navigate(
      query.trim()
        ? `/search?q=${encodeURIComponent(query.trim())}`
        : '/search',
    );
  };
  return (
    <header className="dashboard-topbar flex h-[66px] shrink-0 items-center gap-3 border-b px-4 md:gap-6 md:px-7">
      <button
        type="button"
        className="dashboard-icon-button md:hidden"
        ref={mobileTriggerRef}
        aria-label="打开导航"
        aria-haspopup="dialog"
        onClick={onOpenMobile}
      >
        <Menu size={20} />
      </button>
      <div className="hidden shrink-0 items-center gap-2 text-[14px] font-medium md:flex">
        <page.icon
          size={17}
          strokeWidth={1.7}
          className="text-muted-foreground"
          aria-hidden="true"
        />
        {page.label}
      </div>
      <form
        role="search"
        onSubmit={submit}
        className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg bg-secondary px-3 focus-within:ring-2 focus-within:ring-ring/30 md:max-w-[300px]"
      >
        <Search
          size={15}
          className="shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          ref={search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="全局搜索"
          placeholder="搜索团队的知识…"
          className="w-full min-w-0 bg-transparent text-xs outline-none placeholder:text-muted-foreground focus-visible:outline-none"
        />
        <kbd className="hidden shrink-0 rounded bg-background px-1.5 py-0.5 font-sans text-[10px] text-muted-foreground sm:block">
          ⌘ K
        </kbd>
      </form>
      <div className="ml-auto flex shrink-0 items-center gap-2.5">
        {showWikiReminder && <WikiReviewReminder />}
        <Link
          to="/documents"
          className="hidden items-center gap-2 rounded-full bg-secondary px-3.5 py-2 text-xs transition-colors hover:bg-accent lg:flex"
        >
          <BookOpen size={14} aria-hidden="true" />
          知识文档
          <ChevronRight size={12} aria-hidden="true" />
        </Link>
        <button
          type="button"
          className="dashboard-icon-button rounded-full border"
          aria-label={theme === 'light' ? '切换深色外观' : '切换浅色外观'}
          onClick={toggleTheme}
        >
          {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
        </button>
      </div>
    </header>
  );
}
