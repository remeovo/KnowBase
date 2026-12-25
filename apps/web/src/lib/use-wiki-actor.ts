import { useSyncExternalStore } from 'react';
import { authStorage } from '@/lib/api';

export function useWikiActor() {
  const id = useSyncExternalStore(
    authStorage.subscribe,
    () => authStorage.getUser()?.id,
  );
  const role = useSyncExternalStore(
    authStorage.subscribe,
    () => authStorage.getUser()?.role,
  );
  const scope = useSyncExternalStore(authStorage.subscribe, () => {
    const user = authStorage.getUser();
    return `${user?.workspace?.id}:${user?.team}`;
  });
  return { key: `${id}:${role}:${scope}`, admin: role === 'ADMIN' };
}
