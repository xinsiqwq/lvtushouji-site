import { useCopyTimer } from '../lib/use-async-guards';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AccountLoginResponse,
  AccountRecoverResponse,
  AccountRegisterChallengeResponse,
  AccountRegisterResponse,
  AccountSessionUser,
  SandstormProfile,
  UserPasskeysResponse,
} from '../../shared/types';
import { ApiClientError, apiJson, setCachedCsrfToken } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { solvePowChallenge } from '../lib/pow-solver';
import { useTheme } from '../lib/theme';
import {
  getPasskeyCapabilities,
  loginWithPasskeyButton,
  registerDevicePasskey,
  startConditionalPasskeyLogin,
  type PasskeyCapabilities,
} from '../lib/webauthn-client';

type DialogTab = 'login' | 'register' | 'recover';
type PostStep = null | 'recovery_codes' | 'passkey_promo';
type PowStatus = 'idle' | 'fetching' | 'solving' | 'ready' | 'closed' | 'error';

type PendingAuthPayload = {
  payload: {
    user: AccountSessionUser;
    csrfToken: string;
    sandstormProfile?: SandstormProfile | null;
  };
  kind: 'login' | 'register' | 'recover';
};

type TurnstileRenderOptions = {
  sitekey: string;
  action?: string;
  theme?: 'auto' | 'light' | 'dark';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
};

type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('仅浏览器环境支持人机验证'));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );
    const finishIfReady = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        reject(new Error('人机验证组件加载未就绪'));
      }
    };

    if (existing) {
      existing.addEventListener('load', finishIfReady, { once: true });
      existing.addEventListener(
        'error',
        () => {
          turnstileScriptPromise = null;
          reject(new Error('人机验证脚本加载失败'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', finishIfReady, { once: true });
    script.addEventListener(
      'error',
      () => {
        turnstileScriptPromise = null;
        reject(new Error('人机验证脚本加载失败'));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

function downloadRecoveryCodesFile(username: string, codes: readonly string[]): void {
  const safeName = username.replace(/[^A-Za-z0-9_-]/g, '') || 'account';
  const content = [
    'Secret · 账号恢复码备份',
    `账号名: ${username}`,
    `生成时间: ${new Date().toISOString()}`,
    '',
    '请妥善保存以下 8 组一次性恢复码（每组仅可使用一次）：',
    ...codes.map((code, idx) => `${idx + 1}. ${code}`),
    '',
  ].join('\n');

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `lvtushouji-recovery-${safeName}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AuthDialog() {
  const { authDialogState, closeAuthDialog, completeAuthSuccess, refreshAuth } = useAuth();
  const { resolved: resolvedTheme } = useTheme();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const loginUsernameRef = useRef<HTMLInputElement>(null);
  const regUsernameRef = useRef<HTMLInputElement>(null);
  const recoverUsernameRef = useRef<HTMLInputElement>(null);

  const backdropPressOutsideRef = useRef(false);
  const conditionalCtrlRef = useRef<{ abort: () => void } | null>(null);
  const powAbortRef = useRef<AbortController | null>(null);
  const pendingAuthRef = useRef<PendingAuthPayload | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const [activeTab, setActiveTab] = useState<DialogTab>('login');
  const [postStep, setPostStep] = useState<PostStep>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Passkey capabilities
  const [passkeyCaps, setPasskeyCaps] = useState<PasskeyCapabilities | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  // Login state
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Register state
  const [regUsername, setRegUsername] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regInviteCode, setRegInviteCode] = useState('');
  const [showOptionalInvite, setShowOptionalInvite] = useState(false);
  const [honeypotWebsite, setHoneypotWebsite] = useState('');

  // Challenge + PoW + Turnstile state
  const [challenge, setChallenge] = useState<AccountRegisterChallengeResponse | null>(null);
  const [powStatus, setPowStatus] = useState<PowStatus>('idle');
  const [powAttempts, setPowAttempts] = useState(0);
  const [powSolution, setPowSolution] = useState('');
  const [challengeError, setChallengeError] = useState('');
  const [challengeSlow, setChallengeSlow] = useState(false);
  const [challengeRetrying, setChallengeRetrying] = useState(false);
  const [turnstileStatus, setTurnstileStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [turnstileToken, setTurnstileToken] = useState('');

  // Post-registration recovery codes state
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [registeredUsername, setRegisteredUsername] = useState('');
  const [recoverySavedConfirmed, setRecoverySavedConfirmed] = useState(false);
  const recoveryCopiedTimer = useCopyTimer();
  const [recoveryCopied, setRecoveryCopied] = useState(false);
  const mustConfirmRecovery = postStep === 'recovery_codes' || recoveryCodes.length > 0;
  const mustConfirmRecoveryRef = useRef(false);
  mustConfirmRecoveryRef.current = mustConfirmRecovery;

  // Post-login passkey promotion state
  const [promoBusy, setPromoBusy] = useState(false);

  // Recover state
  const [recoverUsername, setRecoverUsername] = useState('');
  const [recoverCode, setRecoverCode] = useState('');
  const [recoverPassword, setRecoverPassword] = useState('');
  const [showRecoverPassword, setShowRecoverPassword] = useState(false);

  const abortConditional = useCallback(() => {
    conditionalCtrlRef.current?.abort();
    conditionalCtrlRef.current = null;
  }, []);

  const abortPow = useCallback(() => {
    powAbortRef.current?.abort();
    powAbortRef.current = null;
  }, []);

  const removeTurnstileWidget = useCallback(() => {
    const widgetId = turnstileWidgetIdRef.current;
    turnstileWidgetIdRef.current = null;
    if (widgetId && typeof window !== 'undefined' && window.turnstile) {
      try {
        window.turnstile.remove(widgetId);
      } catch {
        /* Ignore cleanup errors */
      }
    }
  }, []);

  const loadRegisterChallenge = useCallback(async () => {
    abortPow();
    const controller = new AbortController();
    powAbortRef.current = controller;

    setPowStatus('fetching');
    setPowAttempts(0);
    setPowSolution('');
    setChallengeError('');
    setChallengeSlow(false);
    setChallengeRetrying(false);
    setTurnstileToken('');

    const slowTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) setChallengeSlow(true);
    }, 4_000);

    const fetchWithTimeout = async (timeoutMs: number): Promise<AccountRegisterChallengeResponse> => {
      const attemptCtrl = new AbortController();
      let timedOut = false;
      const onOuterAbort = () => attemptCtrl.abort();
      controller.signal.addEventListener('abort', onOuterAbort, { once: true });
      const timer = window.setTimeout(() => {
        timedOut = true;
        attemptCtrl.abort();
      }, timeoutMs);
      try {
        return await apiJson<AccountRegisterChallengeResponse>('/api/account/register-challenge', {
          cache: 'no-store',
          signal: attemptCtrl.signal,
        });
      } catch (err) {
        if (timedOut && !controller.signal.aborted) {
          throw new DOMException('获取安全验证超时，请检查网络后点击重试', 'TimeoutError');
        }
        throw err;
      } finally {
        window.clearTimeout(timer);
        controller.signal.removeEventListener('abort', onOuterAbort);
      }
    };

    try {
      let res: AccountRegisterChallengeResponse | null = null;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (controller.signal.aborted) return;
        if (attempt > 0) {
          setChallengeRetrying(true);
        }
        try {
          res = await fetchWithTimeout(12_000);
          break;
        } catch (err) {
          lastErr = err;
          if (controller.signal.aborted) return;
          if (err instanceof ApiClientError && err.status >= 400 && err.status < 500) {
            throw err;
          }
          if (attempt === 0) {
            await new Promise((r) => window.setTimeout(r, 250));
          }
        }
      }
      window.clearTimeout(slowTimer);
      setChallengeSlow(false);
      setChallengeRetrying(false);

      if (!res) {
        throw lastErr ?? new Error('无法获取注册安全验证');
      }
      if (controller.signal.aborted) return;
      setChallenge(res);
      if (res.mode === 'closed') {
        setPowStatus('closed');
        return;
      }

      setPowStatus('solving');
      const solution = await solvePowChallenge(
        res.nonce,
        res.difficulty,
        (attempts) => {
          if (!controller.signal.aborted) {
            setPowAttempts(attempts);
          }
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPowSolution(solution);
      setPowStatus('ready');
    } catch (err) {
      window.clearTimeout(slowTimer);
      setChallengeSlow(false);
      setChallengeRetrying(false);
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      const isTimeout = err instanceof DOMException && err.name === 'TimeoutError';
      const message = isTimeout
        ? '获取安全验证超时，请检查网络后点击重试'
        : err instanceof Error
          ? err.message
          : '无法获取注册安全验证';
      setChallengeError(message);
      setPowStatus(message.includes('暂停') ? 'closed' : 'error');
    }
  }, [abortPow]);

  // Sync dialog open/close with native <dialog>.showModal() / .close()
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (authDialogState.open) {
      const mappedTab: DialogTab =
        authDialogState.tab === 'register'
          ? 'register'
          : authDialogState.tab === 'recover'
            ? 'recover'
            : 'login';

      pendingAuthRef.current = null;
      setActiveTab(mappedTab);
      setPostStep(null);
      setErrorMsg('');
      setStatusMsg('');
      setSubmitting(false);
      setPasskeyBusy(false);
      setPromoBusy(false);
      setRecoveryCodes([]);
      setRecoverySavedConfirmed(false);
      setRecoveryCopied(false);

      if (!dialog.open) {
        dialog.returnValue = '';
        dialog.showModal();
      }

      void getPasskeyCapabilities().then((caps) => {
        setPasskeyCaps(caps);
      });

      requestAnimationFrame(() => {
        if (mappedTab === 'login') loginUsernameRef.current?.focus();
        else if (mappedTab === 'register') regUsernameRef.current?.focus();
        else recoverUsernameRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [authDialogState.open, authDialogState.tab]);

  // Native <dialog> close + Safari closedBy fallback
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (event: Event) => {
      if (mustConfirmRecoveryRef.current) {
        event.preventDefault();
      }
    };

    const handleClose = () => {
      dialog.returnValue = '';
      abortConditional();
      abortPow();
      removeTurnstileWidget();

      const pending = pendingAuthRef.current;
      pendingAuthRef.current = null;
      if (pending) {
        void completeAuthSuccess(pending.payload, pending.kind);
      } else {
        closeAuthDialog();
      }
    };

    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    const isOutsideDialog = (clientX: number, clientY: number) => {
      const rect = dialog.getBoundingClientRect();
      return !(
        rect.top <= clientY &&
        clientY <= rect.top + rect.height &&
        rect.left <= clientX &&
        clientX <= rect.left + rect.width
      );
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (supportsClosedBy || mustConfirmRecoveryRef.current) return;
      backdropPressOutsideRef.current =
        event.target === dialog && isOutsideDialog(event.clientX, event.clientY);
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (supportsClosedBy || mustConfirmRecoveryRef.current) return;
      const startedOutside = backdropPressOutsideRef.current;
      backdropPressOutsideRef.current = false;
      if (
        startedOutside &&
        event.target === dialog &&
        isOutsideDialog(event.clientX, event.clientY)
      ) {
        dialog.close();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [abortConditional, abortPow, closeAuthDialog, completeAuthSuccess, removeTurnstileWidget]);

  // Conditional UI Passkey autofill on login tab
  useEffect(() => {
    if (
      !authDialogState.open ||
      activeTab !== 'login' ||
      postStep !== null ||
      !passkeyCaps?.supported ||
      !passkeyCaps.conditionalGet
    ) {
      abortConditional();
      return;
    }

    const handle = startConditionalPasskeyLogin(
      (loginRes) => {
        if (conditionalCtrlRef.current === handle) {
          conditionalCtrlRef.current = null;
        }
        void completeAuthSuccess(
          {
            user: loginRes.user,
            csrfToken: loginRes.csrfToken,
            sandstormProfile: loginRes.sandstormProfile,
          },
          'login',
        );
      },
      (err) => {
        if (conditionalCtrlRef.current === handle) {
          conditionalCtrlRef.current = null;
        }
        setErrorMsg(err.message);
      },
    );
    conditionalCtrlRef.current = handle;

    return () => {
      handle.abort();
      if (conditionalCtrlRef.current === handle) {
        conditionalCtrlRef.current = null;
      }
    };
  }, [
    abortConditional,
    activeTab,
    authDialogState.open,
    completeAuthSuccess,
    passkeyCaps?.conditionalGet,
    passkeyCaps?.supported,
    postStep,
  ]);

  // Fetch registration challenge & compute PoW on register tab
  useEffect(() => {
    if (!authDialogState.open || activeTab !== 'register' || postStep !== null) {
      abortPow();
      return;
    }
    void loadRegisterChallenge();
    return () => {
      abortPow();
    };
  }, [abortPow, activeTab, authDialogState.open, loadRegisterChallenge, postStep]);

  // Optional Turnstile explicit rendering on register tab
  useEffect(() => {
    const siteKey = challenge?.turnstileSiteKey;
    if (
      !authDialogState.open ||
      activeTab !== 'register' ||
      postStep !== null ||
      !siteKey
    ) {
      removeTurnstileWidget();
      setTurnstileStatus('idle');
      setTurnstileToken('');
      return;
    }

    let cancelled = false;
    setTurnstileStatus('loading');
    setTurnstileToken('');

    void loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled) return;
        const container = turnstileContainerRef.current;
        if (!container) return;
        removeTurnstileWidget();
        const widgetId = turnstile.render(container, {
          sitekey: siteKey,
          action: 'signup',
          theme: resolvedTheme,
          callback: (token) => {
            if (!cancelled) setTurnstileToken(token);
          },
          'expired-callback': () => {
            if (!cancelled) setTurnstileToken('');
          },
          'error-callback': () => {
            if (!cancelled) setTurnstileToken('');
          },
        });
        turnstileWidgetIdRef.current = widgetId;
        setTurnstileStatus('ready');
      })
      .catch(() => {
        if (!cancelled) {
          setTurnstileStatus('error');
        }
      });

    return () => {
      cancelled = true;
      removeTurnstileWidget();
    };
  }, [
    activeTab,
    authDialogState.open,
    challenge?.turnstileSiteKey,
    postStep,
    removeTurnstileWidget,
    resolvedTheme,
  ]);

  const switchTab = (nextTab: DialogTab) => {
    if (postStep !== null) return;
    setActiveTab(nextTab);
    setErrorMsg('');
    setStatusMsg('');
    if (nextTab === 'recover' && !recoverUsername && loginUsername.trim()) {
      setRecoverUsername(loginUsername.trim());
    }
    requestAnimationFrame(() => {
      if (nextTab === 'login') loginUsernameRef.current?.focus();
      else if (nextTab === 'register') regUsernameRef.current?.focus();
      else recoverUsernameRef.current?.focus();
    });
  };

  const handleRequestClose = () => {
    if (mustConfirmRecoveryRef.current) return;
    dialogRef.current?.close();
  };

  const finalizePendingAuth = async () => {
    mustConfirmRecoveryRef.current = false;
    setRecoveryCodes([]);
    setPostStep(null);
    const pending = pendingAuthRef.current;
    pendingAuthRef.current = null;
    if (!pending) {
      dialogRef.current?.close();
      return;
    }
    await completeAuthSuccess(pending.payload, pending.kind);
  };

  const handleLoginSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const cleanUsername = loginUsername.trim();
    if (!cleanUsername || !loginPassword) {
      setErrorMsg('请输入账号名和密码');
      return;
    }

    abortConditional();
    setSubmitting(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const res = await apiJson<AccountLoginResponse>('/api/account/login', {
        method: 'POST',
        json: {
          username: cleanUsername,
          password: loginPassword,
        },
      });
      setCachedCsrfToken(res.csrfToken ?? null);
      setLoginPassword('');

      // Check if we can promote Passkey on this device
      let shouldPromotePasskey = false;
      try {
        const caps = passkeyCaps ?? (await getPasskeyCapabilities());
        if (caps.supported && caps.platformAuthenticator && caps.conditionalGet) {
          const pkRes = await fetch('/api/account/passkeys', {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (pkRes.ok) {
            const pkData = (await pkRes.json()) as UserPasskeysResponse;
            if (Array.isArray(pkData.passkeys) && pkData.passkeys.length === 0) {
              shouldPromotePasskey = true;
            }
          }
        }
      } catch {
        shouldPromotePasskey = false;
      }

      if (shouldPromotePasskey) {
        pendingAuthRef.current = {
          payload: {
            user: res.user,
            csrfToken: res.csrfToken,
            sandstormProfile: res.sandstormProfile,
          },
          kind: 'login',
        };
        setPostStep('passkey_promo');
        return;
      }

      await completeAuthSuccess(
        {
          user: res.user,
          csrfToken: res.csrfToken,
          sandstormProfile: res.sandstormProfile,
        },
        'login',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '登录失败，请检查账号名或密码');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasskeyButtonLogin = async () => {
    if (passkeyBusy || submitting) return;
    abortConditional();
    setPasskeyBusy(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const res = await loginWithPasskeyButton();
      await completeAuthSuccess(
        {
          user: res.user,
          csrfToken: res.csrfToken,
          sandstormProfile: res.sandstormProfile,
        },
        'login',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '通行密钥登录失败');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleEnablePromotedPasskey = async () => {
    if (promoBusy) return;
    setPromoBusy(true);
    setErrorMsg('');
    try {
      await registerDevicePasskey('本机通行密钥', true);
      await finalizePendingAuth();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '通行密钥绑定未完成，可稍后在个人中心添加');
    } finally {
      setPromoBusy(false);
    }
  };

  const handleRegisterSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !challenge || challenge.mode === 'closed' || !powSolution) return;
    if (challenge.turnstileSiteKey && !turnstileToken) {
      setErrorMsg('请先完成人机安全验证');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const res = await apiJson<AccountRegisterResponse>('/api/account/register', {
        method: 'POST',
        json: {
          username: regUsername.trim(),
          ...(regDisplayName.trim() ? { displayName: regDisplayName.trim() } : {}),
          password: regPassword,
          challengeId: challenge.challengeId,
          powSolution,
          ...(regInviteCode.trim() ? { inviteCode: regInviteCode.trim() } : {}),
          ...(turnstileToken ? { turnstileToken } : {}),
          website: honeypotWebsite,
        },
      });

      setCachedCsrfToken(res.csrfToken ?? null);
      setRegPassword('');
      setRegisteredUsername(res.user.username);
      setRecoveryCodes(res.recoveryCodes);
      setRecoverySavedConfirmed(false);
      setRecoveryCopied(false);

      pendingAuthRef.current = {
        payload: {
          user: res.user,
          csrfToken: res.csrfToken,
          sandstormProfile: res.sandstormProfile,
        },
        kind: 'register',
      };
      setPostStep('recovery_codes');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '注册失败，请检查输入后重试');
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.reset(turnstileWidgetIdRef.current);
        } catch {
          /* Ignore widget reset failure */
        }
      }
      setTurnstileToken('');
      void loadRegisterChallenge();
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoverSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    setStatusMsg('');

    try {
      const res = await apiJson<AccountRecoverResponse>('/api/account/recover', {
        method: 'POST',
        json: {
          username: recoverUsername.trim(),
          recoveryCode: recoverCode.trim(),
          newPassword: recoverPassword,
        },
      });
      setRecoverCode('');
      setRecoverPassword('');
      await completeAuthSuccess(
        {
          user: res.user,
          csrfToken: res.csrfToken,
        },
        'recover',
      );
      void refreshAuth();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '密码重置失败，请核对账号名与恢复码');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (recoveryCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setRecoveryCopied(true);
      recoveryCopiedTimer(() => setRecoveryCopied(false), 2400);
    } catch {
      setErrorMsg('无法自动复制到剪贴板，请手动记录或下载 .txt 备份');
    }
  };

  const inviteRequired = Boolean(
    challenge && (challenge.mode === 'invite_only' || challenge.dailyRemaining <= 0),
  );
  const registerClosed = challenge?.mode === 'closed' || powStatus === 'closed';
  const registerDisabled =
    submitting ||
    registerClosed ||
    powStatus !== 'ready' ||
    !powSolution ||
    Boolean(challenge?.turnstileSiteKey && !turnstileToken);

  const dialogHeading =
    postStep === 'recovery_codes'
      ? '请妥善保存 8 组账号恢复码'
      : postStep === 'passkey_promo'
        ? '为此设备启用面容/指纹通行密钥？'
        : activeTab === 'register'
          ? '注册 Secret 账号'
          : activeTab === 'recover'
            ? '使用恢复码重置密码'
            : '登录 Secret';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: mustConfirmRecovery ? 'none' : 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      className="auth-dialog m-auto w-[min(94vw,472px)] max-h-[90dvh] overflow-y-auto rounded-[24px] border border-hairline-strong bg-surface p-0 text-ink shadow-2xl"
    >
      <div className="p-5 sm:p-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="m-0 text-[20px] font-medium tracking-[-0.02em] text-ink"
            >
              {dialogHeading}
            </h2>
            {postStep === null && (
              <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                同步沙暴军衔、街机纪录、观星点、旅图收藏与跨端闪传
              </p>
            )}
          </div>
          {!mustConfirmRecovery && (
            <button
              type="button"
              onClick={handleRequestClose}
              aria-label="关闭账号弹窗"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Optional trigger reason banner */}
        {authDialogState.reason && postStep === null && (
          <div className="mt-3.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5 text-[13px] text-ink">
            {authDialogState.reason}
          </div>
        )}

        {/* Tab strip (hidden on post-auth screens) */}
        {postStep === null && (
          <div
            role="tablist"
            aria-label="账号操作模式"
            className="mt-4 grid grid-cols-3 gap-1 rounded-full border border-hairline bg-paper p-1"
          >
            {(
              [
                { id: 'login', label: '登录' },
                { id: 'register', label: '注册账号' },
                { id: 'recover', label: '找回密码' },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => switchTab(tab.id)}
                  className={[
                    'rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors',
                    selected
                      ? 'bg-cta-bg text-cta-text shadow-xs'
                      : 'text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Feedback Alert */}
        {errorMsg && (
          <div
            role="alert"
            className="cf-tone-err mt-4 flex items-start gap-2 rounded-[14px] border border-current/20 px-3.5 py-2.5 text-[13px]"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}
        {statusMsg && !errorMsg && (
          <div
            role="status"
            className="cf-tone-ok mt-4 rounded-[14px] border border-current/20 px-3.5 py-2.5 text-[13px]"
          >
            {statusMsg}
          </div>
        )}

        {/* Post-registration Recovery Codes screen */}
        {postStep === 'recovery_codes' && (
          <div className="mt-4 space-y-4">
            <div className="rounded-[16px] border border-hairline bg-paper p-3.5 text-[13px] leading-relaxed text-ink-muted">
              账号 <strong className="font-medium text-ink">@{registeredUsername}</strong> 已注册并自动登录。
              以下恢复码只在当前界面展示一次，忘记密码时可用其中任意一组重设密码。
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-[16px] border border-hairline bg-page p-3">
              {recoveryCodes.map((code) => (
                <code
                  key={code}
                  className="tabular-nums-mono rounded-[10px] border border-hairline bg-surface px-2.5 py-1.5 text-center text-[12.5px] font-medium text-ink select-all"
                >
                  {code}
                </code>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopyRecoveryCodes()}
                className="pill-cta-secondary min-h-[40px] px-3 text-[13px]"
              >
                {recoveryCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>已复制恢复码</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>一键复制恢复码</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => downloadRecoveryCodesFile(registeredUsername, recoveryCodes)}
                className="pill-cta-secondary min-h-[40px] px-3 text-[13px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>下载 .txt 备份</span>
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5 text-[13.5px] text-ink">
              <input
                type="checkbox"
                checked={recoverySavedConfirmed}
                onChange={(e) => setRecoverySavedConfirmed(e.target.checked)}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              <span>我已妥善保存，继续</span>
            </label>

            <button
              type="button"
              disabled={!recoverySavedConfirmed}
              onClick={() => void finalizePendingAuth()}
              className="pill-cta-primary w-full disabled:cursor-not-allowed disabled:opacity-45"
            >
              完成并进入
            </button>
          </div>
        )}

        {/* Post-login Passkey Promotion screen */}
        {postStep === 'passkey_promo' && (
          <div className="mt-4 space-y-4">
            <div className="rounded-[18px] border border-hairline bg-paper p-4">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-accent">
                  <Fingerprint className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="m-0 text-[14.5px] font-medium text-ink">
                    为此设备启用面容/指纹通行密钥？
                  </p>
                  <p className="mt-1 mb-0 text-[13px] leading-relaxed text-ink-muted">
                    绑定后，下次在当前设备可直接通过面容、指纹或系统解锁一键登录，无需反复输入密码。
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={promoBusy}
                onClick={() => void handleEnablePromotedPasskey()}
                className="pill-cta-primary flex-1 disabled:opacity-50"
              >
                {promoBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>正在绑定…</span>
                  </>
                ) : (
                  <>
                    <Fingerprint className="h-4 w-4" aria-hidden="true" />
                    <span>启用通行密钥</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={promoBusy}
                onClick={() => void finalizePendingAuth()}
                className="pill-cta-secondary sm:min-w-[104px]"
              >
                暂不
              </button>
            </div>
          </div>
        )}

        {/* Login Form */}
        {postStep === null && activeTab === 'login' && (
          <form onSubmit={handleLoginSubmit} className="mt-4 space-y-3.5">
            <div>
              <label
                htmlFor="auth-login-username"
                className="block text-[13px] font-medium text-ink"
              >
                账号名
              </label>
              <input
                ref={loginUsernameRef}
                id="auth-login-username"
                name="username"
                type="text"
                autoComplete="username webauthn"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                required
                autoFocus
                aria-describedby={titleId}
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                placeholder="输入 3–24 位账号名"
                className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="auth-login-password"
                  className="block text-[13px] font-medium text-ink"
                >
                  密码
                </label>
                <button
                  type="button"
                  onClick={() => switchTab('recover')}
                  className="text-[12.5px] text-accent underline-offset-4 hover:underline"
                >
                  忘记密码？使用恢复码
                </button>
              </div>
              <div className="relative mt-1.5">
                <input
                  id="auth-login-password"
                  name="password"
                  type={showLoginPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="输入账号密码"
                  className="block w-full rounded-[12px] border border-hairline bg-page py-2.5 pr-11 pl-3.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((prev) => !prev)}
                  aria-label={showLoginPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showLoginPassword}
                  className="absolute inset-y-1 right-1 inline-flex w-9 items-center justify-center rounded-[9px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {showLoginPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || passkeyBusy}
              className="pill-cta-primary w-full disabled:cursor-not-allowed disabled:opacity-55"
            >
              {submitting ? '正在登录…' : '登录账号'}
            </button>

            {(passkeyCaps === null || passkeyCaps.supported) && (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-1 border-t border-hairline" />
                  <span className="px-2.5 text-[11.5px] text-ink-muted">或免密快速登录</span>
                  <div className="flex-1 border-t border-hairline" />
                </div>

                <button
                  type="button"
                  disabled={passkeyBusy || submitting}
                  onClick={() => void handlePasskeyButtonLogin()}
                  className="pill-cta-secondary w-full text-[14px] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {passkeyBusy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>正在验证通行密钥…</span>
                    </>
                  ) : (
                    <>
                      <Fingerprint className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>使用通行密钥（Passkey）一键登录</span>
                    </>
                  )}
                </button>
              </>
            )}
          </form>
        )}

        {/* Register Form */}
        {postStep === null && activeTab === 'register' && (
          <form onSubmit={handleRegisterSubmit} className="mt-4 space-y-3.5">
            {/* Subtle PoW / Registration Policy Shield Status */}
            <div className="flex items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                {powStatus === 'ready' ? (
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--cf-ok-fg)]" aria-hidden="true" />
                ) : powStatus === 'closed' || powStatus === 'error' ? (
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--cf-err-fg)]" aria-hidden="true" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" aria-hidden="true" />
                )}
                <span className="truncate text-ink-muted">
                  {powStatus === 'ready' && '安全验证准备就绪'}
                  {(powStatus === 'fetching' || powStatus === 'idle') &&
                    (challengeRetrying
                      ? '网络波动，正在重试获取安全验证…'
                      : challengeSlow
                        ? '正在获取安全验证（当前链路较慢）…'
                        : '正在获取安全验证…')}
                  {powStatus === 'solving' &&
                    `正在生成防刷证明…${powAttempts > 0 ? ` (${powAttempts})` : ''}`}
                  {powStatus === 'closed' && (challengeError || '当前已暂停新账号注册')}
                  {powStatus === 'error' && (challengeError || '安全验证加载失败')}
                </span>
              </div>
              {(powStatus === 'error' || (powStatus === 'fetching' && challengeSlow)) && (
                <button
                  type="button"
                  onClick={() => void loadRegisterChallenge()}
                  className="shrink-0 text-[12px] font-medium text-accent hover:underline"
                >
                  重试
                </button>
              )}
              {challenge && powStatus !== 'closed' && challenge.mode === 'open' && (
                <span className="tabular-nums-mono shrink-0 text-[11px] text-ink-muted">
                  今日余量 {challenge.dailyRemaining}
                </span>
              )}
            </div>

            <div>
              <label
                htmlFor="auth-reg-username"
                className="block text-[13px] font-medium text-ink"
              >
                账号名
              </label>
              <input
                ref={regUsernameRef}
                id="auth-reg-username"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                required
                minLength={3}
                maxLength={24}
                pattern={"[A-Za-z0-9_\\-]{3,24}"}
                value={regUsername}
                onChange={(e) => setRegUsername(e.target.value)}
                placeholder="3–24 位字母、数字、_ 或 -"
                className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="auth-reg-display"
                className="block text-[13px] font-medium text-ink"
              >
                游戏代号 / 昵称（可选）
              </label>
              <input
                id="auth-reg-display"
                name="displayName"
                type="text"
                autoComplete="nickname"
                enterKeyHint="next"
                maxLength={16}
                value={regDisplayName}
                onChange={(e) => setRegDisplayName(e.target.value)}
                placeholder="留空则默认使用账号名（1–16 字）"
                className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="auth-reg-password"
                className="block text-[13px] font-medium text-ink"
              >
                密码
              </label>
              <div className="relative mt-1.5">
                <input
                  id="auth-reg-password"
                  name="password"
                  type={showRegPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  enterKeyHint={inviteRequired || showOptionalInvite ? 'next' : 'done'}
                  required
                  minLength={8}
                  maxLength={256}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder="至少 8 位字符（支持粘贴密码管理器生成密码）"
                  className="block w-full rounded-[12px] border border-hairline bg-page py-2.5 pr-11 pl-3.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowRegPassword((prev) => !prev)}
                  aria-label={showRegPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showRegPassword}
                  className="absolute inset-y-1 right-1 inline-flex w-9 items-center justify-center rounded-[9px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {showRegPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {/* Invite code: required when invite_only or daily cap reached; collapsible optional otherwise */}
            {inviteRequired ? (
              <div>
                <label
                  htmlFor="auth-reg-invite"
                  className="block text-[13px] font-medium text-ink"
                >
                  注册邀请码
                </label>
                <p className="mt-0.5 mb-1 text-[12px] text-ink-muted">
                  {challenge?.mode === 'invite_only'
                    ? '当前站内处于受邀注册模式，请填写有效邀请码。'
                    : '今日公开注册名额已满，请凭邀请码继续注册。'}
                </p>
                <input
                  id="auth-reg-invite"
                  name="inviteCode"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="characters"
                  enterKeyHint="done"
                  required
                  value={regInviteCode}
                  onChange={(e) => setRegInviteCode(e.target.value.toUpperCase())}
                  placeholder="输入受邀注册码"
                  className="tabular-nums-mono block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setShowOptionalInvite((prev) => !prev)}
                  aria-expanded={showOptionalInvite}
                  className="inline-flex items-center gap-1 text-[12.5px] text-ink-muted transition-colors hover:text-ink"
                >
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showOptionalInvite ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                  <span>我有邀请码（可选）</span>
                </button>
                {showOptionalInvite && (
                  <input
                    id="auth-reg-invite"
                    name="inviteCode"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="characters"
                    enterKeyHint="done"
                    aria-label="邀请码（可选）"
                    value={regInviteCode}
                    onChange={(e) => setRegInviteCode(e.target.value.toUpperCase())}
                    placeholder="填写邀请码（选填）"
                    className="tabular-nums-mono mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2 text-[13.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                  />
                )}
              </div>
            )}

            {/* Honeypot input */}
            <input
              type="text"
              name="website"
              value={honeypotWebsite}
              onChange={(e) => setHoneypotWebsite(e.target.value)}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              className="sr-only"
              style={{ position: 'absolute', left: '-9999px' }}
            />

            {/* Optional Cloudflare Turnstile widget */}
            {challenge?.turnstileSiteKey && (
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                {turnstileStatus === 'loading' && (
                  <div className="flex items-center gap-2 py-2 text-[12.5px] text-ink-muted">
                    <span className="turnstile-spin" aria-hidden="true" />
                    <span>正在加载人机安全验证…</span>
                  </div>
                )}
                {turnstileStatus === 'error' && (
                  <div className="cf-tone-err rounded-[10px] px-3 py-2 text-[12.5px]">
                    人机验证加载受阻，请刷新或检查网络后重试。
                  </div>
                )}
                <div ref={turnstileContainerRef} />
              </div>
            )}

            <button
              type="submit"
              disabled={registerDisabled}
              className="pill-cta-primary w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? '正在创建账号…' : '创建账号'}
            </button>
          </form>
        )}

        {/* Recover Form */}
        {postStep === null && activeTab === 'recover' && (
          <form onSubmit={handleRecoverSubmit} className="mt-4 space-y-3.5">
            <p className="m-0 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ink-muted">
              输入账号名与注册时保存的任意一组 12 位恢复码即可重设密码。使用后该恢复码将自动失效，并下线其他设备会话。
            </p>

            <div>
              <label
                htmlFor="auth-recover-username"
                className="block text-[13px] font-medium text-ink"
              >
                账号名
              </label>
              <input
                ref={recoverUsernameRef}
                id="auth-recover-username"
                name="username"
                type="text"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                required
                value={recoverUsername}
                onChange={(e) => setRecoverUsername(e.target.value)}
                placeholder="输入需要找回的账号名"
                className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="auth-recover-code"
                className="block text-[13px] font-medium text-ink"
              >
                一次性恢复码
              </label>
              <input
                id="auth-recover-code"
                name="recoveryCode"
                type="text"
                autoComplete="one-time-code"
                spellCheck={false}
                autoCapitalize="characters"
                enterKeyHint="next"
                required
                value={recoverCode}
                onChange={(e) => setRecoverCode(e.target.value.toUpperCase())}
                placeholder="例如 XXXX-XXXX-XXXX"
                className="tabular-nums-mono mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="auth-recover-password"
                className="block text-[13px] font-medium text-ink"
              >
                新密码
              </label>
              <div className="relative mt-1.5">
                <input
                  id="auth-recover-password"
                  name="newPassword"
                  type={showRecoverPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  enterKeyHint="done"
                  required
                  minLength={8}
                  maxLength={256}
                  value={recoverPassword}
                  onChange={(e) => setRecoverPassword(e.target.value)}
                  placeholder="设置 8 位以上新密码"
                  className="block w-full rounded-[12px] border border-hairline bg-page py-2.5 pr-11 pl-3.5 text-[14.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowRecoverPassword((prev) => !prev)}
                  aria-label={showRecoverPassword ? '隐藏新密码' : '显示新密码'}
                  aria-pressed={showRecoverPassword}
                  className="absolute inset-y-1 right-1 inline-flex w-9 items-center justify-center rounded-[9px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {showRecoverPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="pill-cta-primary w-full disabled:cursor-not-allowed disabled:opacity-55"
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? '正在重置密码…' : '重置密码并登录'}</span>
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
}

export default AuthDialog;
