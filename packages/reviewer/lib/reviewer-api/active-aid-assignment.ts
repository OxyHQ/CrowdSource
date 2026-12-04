/**
 * The aid review open in this session: in memory only, like a moderation case
 * (`active-assignment.ts`), with the token that authorises it. A reload loses
 * it and the reviewer asks again. Never written to storage or a log.
 */

import type { AidAssignmentPackage, IssuedAidAssignmentPackage } from '@crowdsource.you/contracts';
import { useSyncExternalStore } from 'react';

let open: { readonly assignment: AidAssignmentPackage; readonly token: string } | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function setActiveAidAssignment(issued: IssuedAidAssignmentPackage): void {
  const { token, ...assignment } = issued;
  open = { assignment, token };
  emit();
}

export function clearActiveAidAssignment(): void {
  if (open === null) return;
  open = null;
  emit();
}

export function activeAidAssignmentToken(assignmentId: string): string | null {
  return open?.assignment.assignmentId === assignmentId ? open.token : null;
}

export function useActiveAidAssignment(): AidAssignmentPackage | null {
  return (
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => open,
      () => null,
    )?.assignment ?? null
  );
}
