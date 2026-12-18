import type {
  AccountLoginResponse,
  UserPasskeySummary,
} from '../../shared/types';
import { ApiClientError, apiJson } from './api';
import { logClientEvent } from './logger';

type WebAuthnClientCapabilities = {
  conditionalGet?: boolean;
  passkeyPlatformAuthenticator?: boolean;
  userVerifyingPlatformAuthenticator?: boolean;
  signalUnknownCredential?: boolean;
  signalAllAcceptedCredentials?: boolean;
  signalCurrentUserDetails?: boolean;
};

type ExtendedPublicKeyCredentialStatic = typeof PublicKeyCredential & {
  parseRequestOptionsFromJSON?: (options: unknown) => PublicKeyCredentialRequestOptions;
  parseCreationOptionsFromJSON?: (options: unknown) => PublicKeyCredentialCreationOptions;
  isConditionalMediationAvailable?: () => Promise<boolean>;
  getClientCapabilities?: () => Promise<WebAuthnClientCapabilities>;
  signalUnknownCredential?: (opts: { rpId: string; credentialId: string }) => Promise<void>;
  signalAllAcceptedCredentials?: (opts: {
    rpId: string;
    userId: string;
    allAcceptedCredentialIds: string[];
  }) => Promise<void>;
  signalCurrentUserDetails?: (opts: {
    rpId: string;
    userId: string;
    name: string;
    displayName: string;
  }) => Promise<void>;
};

type SerializableCredential = PublicKeyCredential & {
  toJSON?: () => { id: string; [key: string]: unknown };
};

export type PasskeyCapabilities = {
  supported: boolean;
  conditionalGet: boolean;
  platformAuthenticator: boolean;
  signalUnknownCredential: boolean;
  signalAllAcceptedCredentials: boolean;
  signalCurrentUserDetails: boolean;
};

let polyfillsPromise: Promise<void> | null = null;

async function ensureWebAuthnPolyfills(): Promise<void> {
  if (typeof window === 'undefined' || typeof PublicKeyCredential === 'undefined') return;
  if (!polyfillsPromise) {
    polyfillsPromise = import('webauthn-polyfills')
      .then(() => undefined)
      .catch((err) => {
        // Clear cached promise on transient import failure so subsequent attempts can retry
        polyfillsPromise = null;
        logClientEvent('warn', 'passkey', 'WebAuthn polyfill 加载失败，将在下次操作重试', {
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      });
  }
  await polyfillsPromise;
}

function getPkStatic(): ExtendedPublicKeyCredentialStatic | null {
  if (typeof window === 'undefined' || typeof PublicKeyCredential === 'undefined') {
    return null;
  }
  return PublicKeyCredential as ExtendedPublicKeyCredentialStatic;
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function serializeCredential(cred: Credential | null): { id: string; [key: string]: unknown } {
  if (!cred || !(cred instanceof PublicKeyCredential)) {
    throw new Error('未获取到有效的通行密钥凭据');
  }
  const withToJson = cred as SerializableCredential;
  if (typeof withToJson.toJSON === 'function') {
    return withToJson.toJSON();
  }
  const resp = cred.response as AuthenticatorAssertionResponse & AuthenticatorAttestationResponse;
  const serializedResp: Record<string, unknown> = {
    clientDataJSON: bufferToBase64Url(resp.clientDataJSON),
  };
  if ('attestationObject' in resp && resp.attestationObject) {
    serializedResp.attestationObject = bufferToBase64Url(resp.attestationObject);
    if (typeof resp.getTransports === 'function') {
      serializedResp.transports = resp.getTransports();
    }
  }
  if ('authenticatorData' in resp && resp.authenticatorData) {
    serializedResp.authenticatorData = bufferToBase64Url(resp.authenticatorData);
  }
  if ('signature' in resp && resp.signature) {
    serializedResp.signature = bufferToBase64Url(resp.signature);
  }
  if ('userHandle' in resp && resp.userHandle) {
    serializedResp.userHandle = bufferToBase64Url(resp.userHandle);
  }
  return {
    id: cred.id,
    rawId: bufferToBase64Url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    response: serializedResp,
    clientExtensionResults: cred.getClientExtensionResults(),
  };
}

async function trySignalUnknownCredential(rpId: string, credentialId: string): Promise<void> {
  try {
    const pk = getPkStatic();
    if (pk && typeof pk.signalUnknownCredential === 'function' && rpId && credentialId) {
      await pk.signalUnknownCredential({ rpId, credentialId });
    }
  } catch {
    /* Signal API is strictly best-effort */
  }
}

export async function signalAllAcceptedPasskeys(
  rpId: string,
  userIdBase64Url: string,
  allAcceptedCredentialIds: string[],
): Promise<void> {
  try {
    await ensureWebAuthnPolyfills();
    const pk = getPkStatic();
    if (pk && typeof pk.signalAllAcceptedCredentials === 'function' && rpId && userIdBase64Url) {
      await pk.signalAllAcceptedCredentials({
        rpId,
        userId: userIdBase64Url,
        allAcceptedCredentialIds,
      });
    }
  } catch {
    /* Best-effort WebAuthn Signal API */
  }
}

export async function signalCurrentPasskeyUserDetails(
  rpId: string,
  userIdBase64Url: string,
  name: string,
  displayName: string,
): Promise<void> {
  try {
    await ensureWebAuthnPolyfills();
    const pk = getPkStatic();
    if (pk && typeof pk.signalCurrentUserDetails === 'function' && rpId && userIdBase64Url) {
      await pk.signalCurrentUserDetails({
        rpId,
        userId: userIdBase64Url,
        name,
        displayName,
      });
    }
  } catch {
    /* Best-effort WebAuthn Signal API */
  }
}

export async function getPasskeyCapabilities(): Promise<PasskeyCapabilities> {
  if (
    typeof window === 'undefined' ||
    typeof PublicKeyCredential === 'undefined' ||
    typeof navigator === 'undefined' ||
    !navigator.credentials
  ) {
    return {
      supported: false,
      conditionalGet: false,
      platformAuthenticator: false,
      signalUnknownCredential: false,
      signalAllAcceptedCredentials: false,
      signalCurrentUserDetails: false,
    };
  }

  await ensureWebAuthnPolyfills();
  const pk = getPkStatic();
  if (!pk) {
    return {
      supported: false,
      conditionalGet: false,
      platformAuthenticator: false,
      signalUnknownCredential: false,
      signalAllAcceptedCredentials: false,
      signalCurrentUserDetails: false,
    };
  }

  let caps: WebAuthnClientCapabilities = {};
  if (typeof pk.getClientCapabilities === 'function') {
    try {
      caps = await pk.getClientCapabilities();
    } catch {
      caps = {};
    }
  }

  let conditionalGet = Boolean(caps.conditionalGet);
  if (!conditionalGet && typeof pk.isConditionalMediationAvailable === 'function') {
    try {
      conditionalGet = await pk.isConditionalMediationAvailable();
    } catch {
      conditionalGet = false;
    }
  }

  let platformAuthenticator = Boolean(
    caps.passkeyPlatformAuthenticator ?? caps.userVerifyingPlatformAuthenticator,
  );
  if (
    !platformAuthenticator &&
    typeof pk.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
  ) {
    try {
      platformAuthenticator = await pk.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
      platformAuthenticator = false;
    }
  }

  return {
    supported: true,
    conditionalGet,
    platformAuthenticator,
    signalUnknownCredential:
      Boolean(caps.signalUnknownCredential) || typeof pk.signalUnknownCredential === 'function',
    signalAllAcceptedCredentials:
      Boolean(caps.signalAllAcceptedCredentials) ||
      typeof pk.signalAllAcceptedCredentials === 'function',
    signalCurrentUserDetails:
      Boolean(caps.signalCurrentUserDetails) || typeof pk.signalCurrentUserDetails === 'function',
  };
}

export function startConditionalPasskeyLogin(
  onSuccess: (result: AccountLoginResponse) => void,
  onError?: (error: Error) => void,
): { abort: () => void } {
  const controller = new AbortController();

  void (async () => {
    const caps = await getPasskeyCapabilities();
    if (controller.signal.aborted || !caps.supported || !caps.conditionalGet) return;

    const pk = getPkStatic();
    if (!pk || typeof pk.parseRequestOptionsFromJSON !== 'function') return;

    let challengeId = '';
    let publicKey: PublicKeyCredentialRequestOptions;
    try {
      const optsRes = await apiJson<{ challengeId: string; options: unknown }>(
        '/api/account/passkeys/login/options',
        { method: 'POST', json: {}, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      challengeId = optsRes.challengeId;
      publicKey = pk.parseRequestOptionsFromJSON(optsRes.options);
    } catch {
      return;
    }

    let assertionJson: { id: string; [key: string]: unknown };
    try {
      const cred = await navigator.credentials.get({
        publicKey,
        mediation: 'conditional',
        signal: controller.signal,
      } as CredentialRequestOptions);
      if (!cred || controller.signal.aborted) return;
      assertionJson = serializeCredential(cred);
    } catch (err) {
      if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
        return;
      }
      return;
    }

    try {
      const loginRes = await apiJson<AccountLoginResponse>(
        '/api/account/passkeys/login/verify',
        {
          method: 'POST',
          json: { challengeId, response: assertionJson },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      logClientEvent('info', 'passkey', '条件自动填充通行密钥登录成功');
      // Callers (e.g. AuthDialog -> completeAuthSuccess) emit AUTH_CHANGE_EVENT once; avoid duplicate notifyAuthChange
      onSuccess(loginRes);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiClientError && err.status === 404 && publicKey.rpId) {
        await trySignalUnknownCredential(publicKey.rpId, assertionJson.id);
      }
      logClientEvent('warn', 'passkey', '条件通行密钥登录校验失败', {
        status: err instanceof ApiClientError ? err.status : null,
      });
      onError?.(err instanceof Error ? err : new Error('通行密钥登录失败'));
    }
  })();

  return {
    abort: () => controller.abort(),
  };
}

export async function loginWithPasskeyButton(): Promise<AccountLoginResponse> {
  await ensureWebAuthnPolyfills();
  const pk = getPkStatic();
  if (!pk || typeof pk.parseRequestOptionsFromJSON !== 'function') {
    throw new Error('当前浏览器不支持通行密钥登录');
  }

  const { challengeId, options } = await apiJson<{ challengeId: string; options: unknown }>(
    '/api/account/passkeys/login/options',
    { method: 'POST', json: {} },
  );
  const publicKey = pk.parseRequestOptionsFromJSON(options);

  let assertionJson: { id: string; [key: string]: unknown };
  try {
    const cred = await navigator.credentials.get({ publicKey });
    assertionJson = serializeCredential(cred);
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
      throw new Error('已取消通行密钥登录');
    }
    logClientEvent('warn', 'passkey', '浏览器读取通行密钥凭据失败', {
      meta: { errorName: err instanceof Error ? err.name : 'UnknownError' },
    });
    throw new Error('未能从当前设备读取通行密钥，请改用账号密码登录');
  }

  try {
    const loginRes = await apiJson<AccountLoginResponse>('/api/account/passkeys/login/verify', {
      method: 'POST',
      json: { challengeId, response: assertionJson },
    });
    logClientEvent('info', 'passkey', '按钮通行密钥登录成功');
    // Caller (`completeAuthSuccess`) handles state update & `notifyAuthChange('login')` once.
    return loginRes;
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 404 && publicKey.rpId) {
      await trySignalUnknownCredential(publicKey.rpId, assertionJson.id);
    }
    logClientEvent('warn', 'passkey', '通行密钥登录验证失败', {
      status: err instanceof ApiClientError ? err.status : null,
    });
    throw err;
  }
}

export async function registerDevicePasskey(
  name?: string,
  promotion = false,
): Promise<UserPasskeySummary> {
  await ensureWebAuthnPolyfills();
  const pk = getPkStatic();
  if (!pk || typeof pk.parseCreationOptionsFromJSON !== 'function') {
    throw new Error('当前浏览器不支持创建通行密钥');
  }

  const { challengeId, options } = await apiJson<{ challengeId: string; options: unknown }>(
    '/api/account/passkeys/register/options',
    {
      method: 'POST',
      json: {
        ...(name ? { name } : {}),
        ...(promotion ? { promotion: true } : {}),
      },
    },
  );
  const publicKey = pk.parseCreationOptionsFromJSON(options);

  let attestationJson: { id: string; [key: string]: unknown };
  try {
    const cred = await navigator.credentials.create({ publicKey });
    attestationJson = serializeCredential(cred);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'InvalidStateError') {
      throw new Error('该设备上的通行密钥已绑定过当前账号');
    }
    if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
      throw new Error('已取消添加通行密钥');
    }
    logClientEvent('warn', 'passkey', '设备创建通行密钥失败', {
      meta: { errorName: err instanceof Error ? err.name : 'UnknownError' },
    });
    throw new Error('创建通行密钥失败，请检查系统生物识别或安全密钥设置');
  }

  try {
    const res = await apiJson<{ passkey: UserPasskeySummary }>(
      '/api/account/passkeys/register/verify',
      {
        method: 'POST',
        json: {
          challengeId,
          response: attestationJson,
          ...(name ? { name } : {}),
        },
      },
    );
    logClientEvent('info', 'passkey', '设备通行密钥注册绑定成功');
    return res.passkey;
  } catch (err) {
    if (err instanceof ApiClientError && (err.status === 404 || err.status === 400) && publicKey.rp?.id) {
      await trySignalUnknownCredential(publicKey.rp.id, attestationJson.id);
    }
    logClientEvent('warn', 'passkey', '设备通行密钥注册校验失败', {
      status: err instanceof ApiClientError ? err.status : null,
    });
    throw err;
  }
}
