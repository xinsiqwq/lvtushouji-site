import type { AccountSessionUser, SecurityPolicy } from '../shared/types';

export type AppBindings = Env & {
  ARENA_ROOM: DurableObjectNamespace;
  SESSION_SECRET: string;
  SETUP_TOKEN?: string;
  TIANDITU_KEY?: string;
  TIANDITU_BROWSER_KEY?: string;
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  CF_ZONE_ID?: string;
  CF_ZONE_NAME?: string;
  CF_WORKER_NAME?: string;
  CF_D1_DATABASE_ID?: string;
  CF_R2_BUCKET_NAME?: string;
  CF_TURN_KEY_ID?: string;
  CF_TURN_API_TOKEN?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_ORIGIN?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
};

export type CloudContext = {
  configured: boolean;
  authenticated: boolean;
  sessionId: string | null;
  csrfToken: string | null;
  visitorId: string;
  address: string;
  policy: SecurityPolicy;
  cookies: string[];
  user: AccountSessionUser | null;
  userSessionId: string | null;
  isAdmin: boolean;
};

export type AppVariables = {
  costEnv: AppBindings;
  cloudCtx: CloudContext;
};
