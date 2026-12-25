import { useState } from 'react';
import { Building2, Check, ChevronsUpDown, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { authApi, authStorage, workspaceApi, type Workspace } from '@/lib/api';
import { requestFailure } from '@/lib/api-error';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function WorkspacePicker({
  current,
  compact,
  onSwitch,
}: {
  current: Workspace;
  compact: boolean;
  onSwitch: () => void;
}) {
  const navigate = useNavigate();
  const [spaces, setSpaces] = useState<Workspace[]>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const load = async () => {
    setSpaces(undefined);
    setFailure('');
    try {
      setSpaces(await workspaceApi.list());
    } catch (error) {
      setFailure(requestFailure(error).message);
    }
  };
  const select = async (id: string) => {
    const token = authStorage.getToken();
    if (!token || id === current.id || busy) return;
    setBusy(true);
    setFailure('');
    try {
      const user = await authApi.me(undefined, id);
      if (authStorage.getToken() !== token) return;
      navigate('/dashboard', { replace: true });
      authStorage.set({ accessToken: token, user });
      onSwitch();
    } catch (error) {
      setFailure(requestFailure(error).message);
    } finally {
      setBusy(false);
    }
  };
  const Icon = current.kind === 'PERSONAL' ? UserRound : Building2;
  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) void load();
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`切换工作空间，当前为 ${current.name}`}
            disabled={busy}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-xl bg-secondary p-2.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              compact && 'justify-center px-1',
            )}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
              <Icon size={15} aria-hidden="true" />
            </span>
            {!compact && (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">
                    {current.name}
                  </span>
                  <span className="block text-[10px] text-muted-foreground">
                    {current.kind === 'PERSONAL' ? '个人空间' : '组织空间'}
                  </span>
                </span>
                <ChevronsUpDown size={15} aria-hidden="true" />
              </>
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56" align="start">
          {!spaces && (
            <DropdownMenuItem disabled>
              {failure || '正在读取工作空间…'}
            </DropdownMenuItem>
          )}
          {spaces?.map((workspace) => (
            <DropdownMenuItem
              key={workspace.id}
              disabled={busy}
              onSelect={() => void select(workspace.id)}
            >
              {workspace.kind === 'PERSONAL' ? <UserRound /> : <Building2 />}
              <span className="truncate">{workspace.name}</span>
              {workspace.id === current.id && (
                <Check className="ml-auto" aria-label="当前工作空间" />
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {failure && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {failure}
        </p>
      )}
    </>
  );
}
