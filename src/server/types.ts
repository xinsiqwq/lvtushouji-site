import type { AccountSessionUser, SecurityPolicy } from '../shared/types';

export type AppBindings = Omit<Env, 'SETUP_TOKEN' | 'TIANDITU_KEY'> & {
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
  CF_TURN_TOKEN_ID?: string;
  CF_TURN_API_TOKEN?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_ORIGIN?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
  GDRIVE_SERVICE_ACCOUNT_JSON?: string;
  GDRIVE_SERVICE_ACCOUNT_EMAIL?: string;
  GDRIVE_PRIVATE_KEY?: string;
  GDRIVE_ROOT_FOLDER_ID?: string;
  GDRIVE_EXTRA_ROOTS?: string;
  GDRIVE_OAUTH_CLIENT_ID?: string;
  GDRIVE_OAUTH_CLIENT_SECRET?: string;
  GDRIVE_OAUTH_REFRESH_TOKEN?: string;
  GDRIVE_UPLOAD_FOLDER_ID?: string;
  GDRIVE_WRITE_MODE?: string;
  DOWNLOAD_ACCEL_ORIGINS?: string;
  CLOUDFRONT_ORIGIN_VERIFY?: string;
  VPS_AGENT_TOKEN?: string;
  IP_GEO_THIRD_PARTY_ENABLED?: string;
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
  isSharedMirrorEgress?: boolean;
};

export type AppVariables = {
  costEnv: AppBindings;
  cloudCtx: CloudContext;
};
