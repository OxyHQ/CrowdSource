import { useAuth } from '@oxy.so/services/ui/client';
import {
  Suspense,
  createContext,
  lazy,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

const AskAliaSheet = lazy(() => import('@/components/AskAliaSheet'));

interface AskAliaContextValue {
  /**
   * Opens the Gemies chat sheet. Signed out there is no session to call Gemies with, so this opens the
   * Oxy sign-in dialog instead.
   */
  open: () => void;
}

const AskAliaContext = createContext<AskAliaContextValue | null>(null);

export function useAskAlia(): AskAliaContextValue {
  const value = useContext(AskAliaContext);
  if (!value) throw new Error('useAskAlia must be used within an AskAliaProvider');
  return value;
}

/**
 * Owns the one `GemieChatSheet` and the way to open it. The sheet mounts after the first press, so
 * the Gemies SDK stays out of the entry bundle. Must sit inside `AppProviders` (auth, i18n) and the
 * portal provider.
 */
export function AskAliaProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { isAuthenticated, signIn } = useAuth();
  const [askId, setAskId] = useState(0);

  const open = useCallback(() => {
    if (isAuthenticated) setAskId((id) => id + 1);
    else void signIn().catch(() => undefined);
  }, [isAuthenticated, signIn]);

  const value = useMemo(() => ({ open }), [open]);
  const welcomeSuggestions = useMemo(
    () => [
      { id: 'first', text: t('askAlia.suggestions.first') },
      { id: 'second', text: t('askAlia.suggestions.second') },
      { id: 'third', text: t('askAlia.suggestions.third') },
    ],
    [t],
  );

  return (
    <AskAliaContext.Provider value={value}>
      {children}
      {isAuthenticated && askId > 0 ? (
        <Suspense fallback={null}>
          <AskAliaSheet
            askId={askId}
            clientContext={t('askAlia.clientContext')}
            welcomeSuggestions={welcomeSuggestions}
          />
        </Suspense>
      ) : null}
    </AskAliaContext.Provider>
  );
}
