import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type {
  AccountMeResponse,
  AccountSessionUser,
  SandstormProfile,
  SandstormSyncResponse,
  UserPreferencesResponse,
} from '../../shared/types';
import {
  AUTH_CHANGE_EVENT,
  AUTH_REQUIRED_EVENT,
  apiJson,
  invalidateCsrfCache,
  notifyAuthChange,
  readAccountMe,
  setCachedCsrfToken,
} from './api';
import { invalidateLibraryAndAuthzCaches } from './data-cache';
import { purgeOtherUsersOfflinePlans } from './offline-plans-db';
import { purgeOtherUsersOfflineQueues } from './offline-trip-queue';
import { setThemePreference, THEME_STORAGE_KEY } from './theme';

export type AuthDialogTab = 'login' | 'register' | 'recover' | 'passkey' | 'account';

export type AuthDialogOptions = {
  tab?: AuthDialogTab;
  reason?: string;
  onSuccess?: (user: AccountSessionUser) => void;
};

export type AuthDialogState = AuthDialogOptions & {
  open: boolean;
};

export type AuthContextValue = {
  user: AccountSessionUser | null;
  isAdmin: boolean;
  loading: boolean;
  csrfToken: string | null;
  hasLegacyPassword: boolean;
  sandstormProfile: SandstormProfile | null;
  authDialogState: AuthDialogState;
  openAuthDialog: (options?: AuthDialogOptions) => void;
  closeAuthDialog: () => void;
  refreshAuth: () => Promise<AccountMeResponse | null>;
  logout: () => Promise<void>;
  setSandstormProfile: Dispatch<SetStateAction<SandstormProfile | null>>;
  completeAuthSuccess: (
    payload: {
      user: AccountSessionUser;
      csrfToken: string;
      sandstormProfile?: SandstormProfile | null;
    },
    kind?: 'login' | 'register' | 'recover',
  ) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const SANDSTORM_SYNC_META_KEY = 'sandstorm_sync_meta_v1';
const SANDSTORM_CAREER_KEY = 'sandstorm_career_v1';
const SANDSTORM_GUEST_DELTA_KEY = 'sandstorm_guest_delta_v1';
const SANDSTORM_SETTINGS_KEY = 'sandstorm_fps_settings_v1';
const ARCADE_BEST_STORAGE_KEY = 'lvtushouji:arcade-best:v1';

type SandstormSyncMeta = {
  ownerUserId: string;
  legacyMigrated: boolean;
};

let inflightSyncPromise: Promise<void> | null = null;

function safeParseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore malformed storage */
  }
  return null;
}

function readSandstormSyncMeta(): SandstormSyncMeta {
  if (typeof window === 'undefined') return { ownerUserId: '', legacyMigrated: false };
  try {
    const parsed = safeParseJsonObject(window.localStorage.getItem(SANDSTORM_SYNC_META_KEY));
    if (!parsed) return { ownerUserId: '', legacyMigrated: false };
    return {
      ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : '',
      legacyMigrated: Boolean(parsed.legacyMigrated),
    };
  } catch {
    return { ownerUserId: '', legacyMigrated: false };
  }
}

function writeSandstormSyncMeta(meta: SandstormSyncMeta): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SANDSTORM_SYNC_META_KEY, JSON.stringify(meta));
  } catch {
    /* ignore storage errors */
  }
}

function clearOwnedSandstormCareerCacheOnLogout(): void {
  if (typeof window === 'undefined') return;
  try {
    const meta = readSandstormSyncMeta();
    const cachedCareer = safeParseJsonObject(window.localStorage.getItem(SANDSTORM_CAREER_KEY));
    if (meta.ownerUserId || (cachedCareer && typeof cachedCareer._ownerUserId === 'string')) {
      window.localStorage.removeItem(SANDSTORM_CAREER_KEY);
      writeSandstormSyncMeta({ ownerUserId: '', legacyMigrated: true });
    }
  } catch {
    /* ignore storage errors */
  }
}

export async function syncLocalDataToCloud(
  userId?: string,
  onProfileUpdated?: (profile: SandstormProfile) => void,
): Promise<void> {
  if (typeof window === 'undefined') return;
  if (inflightSyncPromise) {
    return inflightSyncPromise;
  }

  inflightSyncPromise = (async () => {
    const tasks: Promise<void>[] = [];

    // 1. Sandstorm local career/delta/settings -> POST /api/sandstorm/sync
    const syncMeta = readSandstormSyncMeta();
    if (userId && syncMeta.ownerUserId && syncMeta.ownerUserId !== userId) {
      try {
        window.localStorage.removeItem(SANDSTORM_CAREER_KEY);
      } catch {
        /* ignore */
      }
    }

    const guestDeltaRaw = safeParseJsonObject(
      window.localStorage.getItem(SANDSTORM_GUEST_DELTA_KEY),
    );
    const careerRaw = safeParseJsonObject(window.localStorage.getItem(SANDSTORM_CAREER_KEY));
    const hasUnownedLegacyCareer = Boolean(
      !syncMeta.legacyMigrated &&
        careerRaw &&
        !(typeof careerRaw._ownerUserId === 'string' && careerRaw._ownerUserId.trim().length > 0),
    );
    const careerDelta = guestDeltaRaw ?? (hasUnownedLegacyCareer ? careerRaw : null);
    const settingsRaw = safeParseJsonObject(window.localStorage.getItem(SANDSTORM_SETTINGS_KEY));
    const rangeBest =
      settingsRaw &&
      settingsRaw.rangeBest &&
      typeof settingsRaw.rangeBest === 'object' &&
      !Array.isArray(settingsRaw.rangeBest)
        ? (settingsRaw.rangeBest as Record<string, unknown>)
        : undefined;

    if (careerDelta || settingsRaw || rangeBest) {
      tasks.push(
        apiJson<SandstormSyncResponse>('/api/sandstorm/sync', {
          method: 'POST',
          json: {
            ...(settingsRaw ? { settings: settingsRaw } : {}),
            ...(careerDelta ? { careerDelta } : {}),
            ...(rangeBest ? { rangeBest } : {}),
          },
        })
          .then((res) => {
            try {
              window.localStorage.removeItem(SANDSTORM_GUEST_DELTA_KEY);
              if (userId) {
                writeSandstormSyncMeta({ ownerUserId: userId, legacyMigrated: true });
              }
              if (res?.profile?.careerTotal) {
                const cachedCareer = userId
                  ? { ...res.profile.careerTotal, _ownerUserId: userId }
                  : { ...res.profile.careerTotal };
                window.localStorage.setItem(SANDSTORM_CAREER_KEY, JSON.stringify(cachedCareer));
              }
              if (res?.profile?.settings && typeof res.profile.settings === 'object') {
                const latestLocal =
                  safeParseJsonObject(window.localStorage.getItem(SANDSTORM_SETTINGS_KEY)) ?? {};
                const mergedSettings = { ...latestLocal, ...res.profile.settings };
                window.localStorage.setItem(
                  SANDSTORM_SETTINGS_KEY,
                  JSON.stringify(mergedSettings),
                );
              }
            } catch {
              /* ignore storage write errors */
            }
            if (res?.profile) {
              onProfileUpdated?.(res.profile);
            }
          })
          .catch(() => {
            /* Best-effort sync; gracefully ignored if offline */
          }),
      );
    } else if (userId) {
      writeSandstormSyncMeta({ ownerUserId: userId, legacyMigrated: true });
    }

    // 2. Arcade bests -> POST /api/arcade/bests/merge
    const arcadeBests = safeParseJsonObject(window.localStorage.getItem(ARCADE_BEST_STORAGE_KEY));
    if (arcadeBests && Object.keys(arcadeBests).length > 0) {
      tasks.push(
        apiJson('/api/arcade/bests/merge', {
          method: 'POST',
          json: { bests: arcadeBests },
        })
          .then(() => undefined)
          .catch(() => {
            /* Best-effort sync */
          }),
      );
    }

    // 3. Theme / Ambience preferences -> PATCH or GET /api/account/preferences
    const themePref = window.localStorage.getItem(THEME_STORAGE_KEY);
    const ambiencePrefs = safeParseJsonObject(
      window.localStorage.getItem('travel:ambience-prefs:v1'),
    );
    if (themePref === 'light' || themePref === 'dark' || ambiencePrefs) {
      tasks.push(
        apiJson('/api/account/preferences', {
          method: 'PATCH',
          json: {
            ...(themePref === 'light' || themePref === 'dark' ? { theme: themePref } : {}),
            ...(ambiencePrefs ? { ambience: ambiencePrefs } : {}),
          },
        })
          .then(() => undefined)
          .catch(() => {
            /* Best-effort sync */
          }),
      );
    } else {
      tasks.push(
        apiJson<UserPreferencesResponse>('/api/account/preferences', { cache: 'no-store' })
          .then((res) => {
            const cloudTheme = res?.prefs?.theme;
            if (
              (cloudTheme === 'light' || cloudTheme === 'dark') &&
              !window.localStorage.getItem(THEME_STORAGE_KEY)
            ) {
              setThemePreference(cloudTheme);
            }
          })
          .catch(() => {
            /* Best-effort pull */
          }),
      );
    }

    await Promise.allSettled(tasks);
  })();

  try {
    await inflightSyncPromise;
  } finally {
    inflightSyncPromise = null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AccountSessionUser | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [hasLegacyPassword, setHasLegacyPassword] = useState(false);
  const [sandstormProfile, setSandstormProfile] = useState<SandstormProfile | null>(null);
  const [authDialogState, setAuthDialogState] = useState<AuthDialogState>({ open: false });

  const skipNextEventSyncRef = useRef(false);
  const authSeqRef = useRef(0);
  const lastActiveUserIdRef = useRef<string | null>(null);

  const applyMeResponse = useCallback((me: AccountMeResponse) => {
    const nextUserId = me.user?.id ?? null;
    const prevUserId = lastActiveUserIdRef.current;
    if (prevUserId !== nextUserId) {
      if (prevUserId !== null) {
        invalidateLibraryAndAuthzCaches();
      }
      lastActiveUserIdRef.current = nextUserId;
      void purgeOtherUsersOfflinePlans(nextUserId);
      void purgeOtherUsersOfflineQueues(nextUserId);
    } else if (nextUserId === null) {
      void purgeOtherUsersOfflinePlans(null);
      void purgeOtherUsersOfflineQueues(null);
    }
    setUser(me.user ?? null);
    setIsAdmin(Boolean(me.isAdmin));
    setHasLegacyPassword(Boolean(me.hasLegacyPassword));
    setCsrfToken(me.csrfToken ?? null);
    setCachedCsrfToken(me.csrfToken ?? null);
    setSandstormProfile(me.sandstormProfile ?? null);
  }, []);

  const refreshAuth = useCallback(async (): Promise<AccountMeResponse | null> => {
    const seq = ++authSeqRef.current;
    try {
      const me = await readAccountMe();
      if (seq !== authSeqRef.current) return null;
      applyMeResponse(me);
      return me;
    } catch {
      return null;
    } finally {
      if (seq === authSeqRef.current) {
        setLoading(false);
      }
    }
  }, [applyMeResponse]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onAuthChange = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: string }>).detail;
      const kind = detail?.kind;
      void refreshAuth().then((me) => {
        if (
          me?.user &&
          (kind === 'login' || kind === 'register' || kind === 'recover') &&
          !skipNextEventSyncRef.current
        ) {
          void syncLocalDataToCloud(me.user.id, (profile) => setSandstormProfile(profile));
        }
        skipNextEventSyncRef.current = false;
      });
    };
    const onAuthRequired = () => {
      void refreshAuth();
    };
    window.addEventListener(AUTH_CHANGE_EVENT, onAuthChange);
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => {
      window.removeEventListener(AUTH_CHANGE_EVENT, onAuthChange);
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    };
  }, [refreshAuth]);

  const openAuthDialog = useCallback((options?: AuthDialogOptions) => {
    setAuthDialogState({
      open: true,
      tab: options?.tab ?? 'login',
      reason: options?.reason,
      onSuccess: options?.onSuccess,
    });
  }, []);

  const closeAuthDialog = useCallback(() => {
    setAuthDialogState((prev) => ({ ...prev, open: false }));
  }, []);

  const completeAuthSuccess = useCallback(
    async (
      payload: {
        user: AccountSessionUser;
        csrfToken: string;
        sandstormProfile?: SandstormProfile | null;
      },
      kind: 'login' | 'register' | 'recover' = 'login',
    ) => {
      authSeqRef.current += 1;
      const nextUserId = payload.user.id;
      if (lastActiveUserIdRef.current && lastActiveUserIdRef.current !== nextUserId) {
        invalidateLibraryAndAuthzCaches();
      }
      lastActiveUserIdRef.current = nextUserId;
      await Promise.allSettled([
        purgeOtherUsersOfflinePlans(nextUserId),
        purgeOtherUsersOfflineQueues(nextUserId),
      ]);
      setUser(payload.user);
      setIsAdmin(payload.user.role === 'admin');
      setCsrfToken(payload.csrfToken ?? null);
      setCachedCsrfToken(payload.csrfToken ?? null);
      if (payload.sandstormProfile !== undefined) {
        setSandstormProfile(payload.sandstormProfile);
      }
      setLoading(false);

      skipNextEventSyncRef.current = true;
      notifyAuthChange(kind, payload.csrfToken ?? null);

      await syncLocalDataToCloud(payload.user.id, (profile) => setSandstormProfile(profile));

      const callback = authDialogState.onSuccess;
      setAuthDialogState((prev) => ({ ...prev, open: false, onSuccess: undefined }));
      callback?.(payload.user);
    },
    [authDialogState.onSuccess],
  );

  const logout = useCallback(async () => {
    try {
      await apiJson('/api/account/logout', { method: 'POST' });
    } finally {
      authSeqRef.current += 1;
      lastActiveUserIdRef.current = null;
      invalidateCsrfCache();
      invalidateLibraryAndAuthzCaches();
      clearOwnedSandstormCareerCacheOnLogout();
      await Promise.allSettled([
        purgeOtherUsersOfflinePlans(null),
        purgeOtherUsersOfflineQueues(null),
      ]);
      setUser(null);
      setIsAdmin(false);
      setSandstormProfile(null);
      setCsrfToken(null);
      notifyAuthChange('logout');
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAdmin,
      loading,
      csrfToken,
      hasLegacyPassword,
      sandstormProfile,
      authDialogState,
      openAuthDialog,
      closeAuthDialog,
      refreshAuth,
      logout,
      setSandstormProfile,
      completeAuthSuccess,
    }),
    [
      authDialogState,
      closeAuthDialog,
      completeAuthSuccess,
      csrfToken,
      hasLegacyPassword,
      isAdmin,
      loading,
      logout,
      openAuthDialog,
      refreshAuth,
      sandstormProfile,
      user,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth 必须在 <AuthProvider> 内部调用');
  }
  return ctx;
}
