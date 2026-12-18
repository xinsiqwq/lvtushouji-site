import type { P2PSignalRoomState } from '../../../shared/v70-contracts';
import { ApiClientError, apiJson } from '../../lib/api';
import { logClientEvent } from '../../lib/logger';
import {
  createOpfsDiskWriter,
  supportsOpfsWorkerStreaming,
  type OpfsWriterSession,
} from '../../lib/opfs-download';
import { createSha256Hasher, hashFileStreaming } from '../toolkit/shared/streaming-hash';

// Preserve exported 64 KiB constant for chunkRanges / receiver ceiling / unit tests,
// while negotiating a safe SCTP frame size (<= 16 KiB) over the wire for cross-browser compatibility.
export const P2P_CHUNK_BYTES = 64 * 1024;
export const P2P_SAFE_SCTP_CHUNK_BYTES = 16 * 1024;
const P2P_OPFS_THRESHOLD_BYTES = 32 * 1024 * 1024;
const P2P_COMPLETE_GRACE_MS = 1_500;
const P2P_DISCONNECT_GRACE_MS = 10_000;
const P2P_MAX_SIGNAL_RETRIES = 3;

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
];

type SignalRoomResponse = P2PSignalRoomState & {
  iceServers?: RTCIceServer[];
};

export function* chunkRanges(
  size: number,
  chunkBytes: number = P2P_CHUNK_BYTES,
): Generator<[number, number]> {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('无效文件长度');
  const step = Math.max(1024, Math.min(P2P_CHUNK_BYTES, Math.floor(chunkBytes)));
  for (let start = 0; start < size; start += step) {
    yield [start, Math.min(start + step, size)];
  }
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
  }
  const hasher = createSha256Hasher();
  hasher.update(new Uint8Array(bytes));
  return hasher.digestHex();
}

export async function verifyPayload(
  bytes: ArrayBuffer,
  expectedSize: number,
  expectedHash: string,
): Promise<boolean> {
  return bytes.byteLength === expectedSize && (await sha256Hex(bytes)) === expectedHash.toLowerCase();
}

export interface TransferMeta {
  name: string;
  size: number;
  sha256: string;
}

export interface TransferOptions {
  signal: AbortSignal;
  onStatus: (text: string) => void;
  onProgress: (bytes: number, total: number) => void;
  onRoom: (code: string, expiresAt: number) => void;
  confirmReceive: (meta: TransferMeta) => Promise<boolean>;
}

export interface TransferResult extends TransferMeta {
  received?: Blob;
  cleanup?: () => Promise<void>;
}

const endpoint = '/api/p2p/sessions';

function checkAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const reason = (signal as AbortSignal & { reason?: unknown }).reason;
  if (reason !== undefined) throw reason;
  throw new DOMException('已取消直传', 'AbortError');
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    try {
      checkAborted(signal);
    } catch (err) {
      reject(err);
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      const reason = (signal as AbortSignal & { reason?: unknown }).reason;
      reject(reason !== undefined ? reason : new DOMException('已取消直传', 'AbortError'));
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

function resolveIceServers(serverIce?: RTCIceServer[]): RTCIceServer[] {
  if (Array.isArray(serverIce) && serverIce.length > 0) {
    const valid = serverIce.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        (typeof item.urls === 'string' ||
          (Array.isArray(item.urls) && item.urls.length > 0)),
    );
    if (valid.length > 0) return valid;
  }
  return DEFAULT_ICE_SERVERS;
}

export function negotiateSctpChunkSize(pc: Pick<RTCPeerConnection, 'sctp'>): number {
  const maxMsg = pc.sctp?.maxMessageSize;
  if (typeof maxMsg === 'number' && Number.isFinite(maxMsg) && maxMsg >= 1024) {
    return Math.max(1024, Math.min(P2P_SAFE_SCTP_CHUNK_BYTES, Math.floor(maxMsg)));
  }
  return P2P_SAFE_SCTP_CHUNK_BYTES;
}

// Exchange complete local candidates in SDP. A single write per side avoids
// racing the other peer's signal updates and never involves the file itself.
async function gather(
  pc: RTCPeerConnection,
  description: RTCSessionDescriptionInit,
  signal: AbortSignal,
): Promise<RTCSessionDescriptionInit> {
  await pc.setLocalDescription(description);
  const start = Date.now();
  while (pc.iceGatheringState !== 'complete' && Date.now() - start < 6000) {
    await delay(100, signal);
  }
  checkAborted(signal);
  if (!pc.localDescription) throw new Error('未能创建连接描述');
  return typeof pc.localDescription.toJSON === 'function'
    ? (pc.localDescription.toJSON() as RTCSessionDescriptionInit)
    : { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
}

async function pollSignalWithRetry(
  url: string,
  signal: AbortSignal,
): Promise<SignalRoomResponse> {
  let consecutiveErrors = 0;
  while (true) {
    checkAborted(signal);
    try {
      return await apiJson<SignalRoomResponse>(url, { signal, cache: 'no-store' });
    } catch (err) {
      if (signal.aborted) throw err;
      const isNonRetryable =
        err instanceof ApiClientError &&
        (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404 || err.status === 410);
      if (isNonRetryable) throw err;
      consecutiveErrors += 1;
      if (consecutiveErrors >= P2P_MAX_SIGNAL_RETRIES) {
        throw err;
      }
      await delay(1000 * consecutiveErrors, signal);
    }
  }
}

async function waitForBufferDrain(
  channel: RTCDataChannel,
  threshold: number,
  signal: AbortSignal,
): Promise<void> {
  if (channel.bufferedAmount <= threshold) return;
  if (channel.readyState !== 'open') {
    throw new Error('直连数据通道已关闭');
  }

  // Prefer native `bufferedAmountLowThreshold` + `onbufferedamountlow` event so
  // backgrounded tabs are never throttled by 1Hz setTimeout clamping.
  const supportsLowEvent = typeof (channel as unknown as Record<string, unknown>).bufferedAmountLowThreshold === 'number';
  if (supportsLowEvent) {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearInterval(fallbackTimer);
        signal.removeEventListener('abort', onAbort);
        channel.removeEventListener?.('bufferedamountlow', onLow);
        channel.removeEventListener?.('close', onClose);
        channel.removeEventListener?.('error', onClose);
        if (err !== undefined) reject(err);
        else resolve();
      };
      const onLow = () => {
        if (channel.bufferedAmount <= threshold) finish();
      };
      const onClose = () => finish(new Error('直连数据通道已断开'));
      const onAbort = () => {
        const reason = (signal as AbortSignal & { reason?: unknown }).reason;
        finish(reason !== undefined ? reason : new DOMException('已取消直传', 'AbortError'));
      };

      try {
        channel.bufferedAmountLowThreshold = threshold;
      } catch {
        /* ignore unsupported setter */
      }
      if (typeof channel.addEventListener === 'function') {
        channel.addEventListener('bufferedamountlow', onLow);
        channel.addEventListener('close', onClose, { once: true });
        channel.addEventListener('error', onClose, { once: true });
      }
      signal.addEventListener('abort', onAbort, { once: true });

      const fallbackTimer = globalThis.setInterval(() => {
        if (channel.readyState !== 'open') {
          finish(new Error('直连数据通道已断开'));
        } else if (channel.bufferedAmount <= threshold) {
          finish();
        }
      }, 250);

      if (channel.bufferedAmount <= threshold) {
        finish();
      }
    });
    return;
  }

  while (channel.bufferedAmount > threshold) {
    if (channel.readyState !== 'open') {
      throw new Error('直连数据通道已关闭');
    }
    await delay(25, signal);
  }
}

async function waitForChannelFlushAndPeerClose(
  channel: RTCDataChannel,
  signal: AbortSignal,
  graceMs = P2P_COMPLETE_GRACE_MS,
): Promise<void> {
  if (channel.readyState !== 'open') return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let closeDelayTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      clearInterval(pollTimer);
      if (closeDelayTimer !== null) clearTimeout(closeDelayTimer);
      signal.removeEventListener('abort', finish);
      channel.removeEventListener?.('close', finish);
      channel.removeEventListener?.('bufferedamountlow', onLow);
      resolve();
    };
    const schedulePostDrain = () => {
      if (closeDelayTimer !== null) return;
      // Allow a short window for the peer to receive `complete` and close first, without hanging forever
      closeDelayTimer = globalThis.setTimeout(finish, 350);
    };
    const onLow = () => {
      if (channel.bufferedAmount === 0) schedulePostDrain();
    };
    try {
      if ('bufferedAmountLowThreshold' in channel) {
        channel.bufferedAmountLowThreshold = 0;
      }
    } catch {
      /* ignore */
    }
    channel.addEventListener?.('close', finish, { once: true });
    channel.addEventListener?.('bufferedamountlow', onLow);
    signal.addEventListener('abort', finish, { once: true });

    const graceTimer = globalThis.setTimeout(finish, graceMs);
    const pollTimer = globalThis.setInterval(() => {
      if (channel.readyState !== 'open') {
        finish();
      } else if (channel.bufferedAmount === 0) {
        schedulePostDrain();
      }
    }, 50);

    if (channel.bufferedAmount === 0) {
      schedulePostDrain();
    }
  });
}

async function sendBytes(
  pc: RTCPeerConnection,
  channel: RTCDataChannel,
  file: File,
  options: TransferOptions,
): Promise<void> {
  const chunkSize = negotiateSctpChunkSize(pc);
  const highWaterMark = Math.max(chunkSize * 16, 256 * 1024);
  const lowWaterMark = Math.max(chunkSize * 4, 64 * 1024);

  for (const [start, end] of chunkRanges(file.size, chunkSize)) {
    checkAborted(options.signal);
    if (channel.readyState !== 'open') {
      throw new Error('直连数据通道已中断');
    }
    if (channel.bufferedAmount > highWaterMark) {
      await waitForBufferDrain(channel, lowWaterMark, options.signal);
    }
    const chunk = await file.slice(start, end).arrayBuffer();
    checkAborted(options.signal);
    if (channel.readyState !== 'open') {
      throw new Error('直连数据通道已中断');
    }
    channel.send(chunk);
    options.onProgress(end, file.size);
  }
  await waitForBufferDrain(channel, lowWaterMark, options.signal);
  checkAborted(options.signal);
  if (channel.readyState !== 'open') {
    throw new Error('直连数据通道已中断');
  }
  channel.send('{"type":"end"}');
  options.onStatus('等待对端校验');
}

export async function transferOriginal(
  source: File | string,
  options: TransferOptions,
): Promise<TransferResult> {
  checkAborted(options.signal);
  const file = typeof source === 'string' ? null : source;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const transfer = { ...options, signal };
  const abort = () =>
    lifetime.abort((options.signal as AbortSignal & { reason?: unknown }).reason);
  options.signal.addEventListener('abort', abort, { once: true });

  const request = (url: string, json?: object) =>
    apiJson<SignalRoomResponse>(url, {
      signal,
      cache: 'no-store',
      ...(json ? { method: 'POST', json } : {}),
    });

  let pc: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let meta: TransferMeta | undefined;
  let phase: 'waiting' | 'consent' | 'transfer' | 'verify' | 'ack' | 'done' = 'waiting';
  const chunks: ArrayBuffer[] = [];
  const opfsState: { session: OpfsWriterSession | null } = { session: null };
  let streamHasher = createSha256Hasher();
  let verifiedFile: Blob | undefined;
  let verifiedCleanup: (() => Promise<void>) | undefined;
  let received = 0;
  let handedOffCleanup = false;
  const startedAt = Date.now();

  logClientEvent('info', 'p2p', file ? '发起 P2P 原件直传（发送方）' : '加入 P2P 原件直传（接收方）', {
    meta: { role: file ? 'sender' : 'receiver', ...(file ? { sizeBytes: file.size } : {}) },
  });

  try {
    // Bootstrap room & ICE/TURN servers BEFORE creating RTCPeerConnection when possible:
    // - Sender: creates session first to retrieve server-issued TURN/STUN credentials, then posts offer.
    // - Receiver: joins room first to retrieve offer + TURN/STUN credentials, then builds answer.
    let initialRoom: SignalRoomResponse;
    let iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
    if (file) {
      options.onStatus('正在申请直传通道');
      initialRoom = await request(endpoint, {});
      if (!/^[A-Z0-9]{8}$/.test(initialRoom.code)) {
        throw new Error('直传口令不可用');
      }
      iceServers = resolveIceServers(initialRoom.iceServers);
    } else {
      const code = source as string;
      if (!/^[A-Z0-9]{8}$/.test(code)) throw new Error('请输入 8 位直传口令');
      options.onStatus('正在获取发送方连接信息');
      initialRoom = await request(`${endpoint}/${code}/join`, {});
      iceServers = resolveIceServers(initialRoom.iceServers);
      if (!initialRoom.offer) {
        // Sender creates room first then posts offer seconds later; poll briefly for offer arrival.
        const offerDeadline = Date.now() + 12_000;
        while (!initialRoom.offer && Date.now() < offerDeadline) {
          await delay(400, signal);
          initialRoom = await pollSignalWithRetry(`${endpoint}/${code}/signal`, signal);
        }
      }
      if (!initialRoom.offer) throw new Error('未找到发送方连接信息');
    }

    const hasTurn = iceServers.some((s) => {
      const list = Array.isArray(s.urls) ? s.urls : [s.urls];
      return list.some((u) => /^turns?:/i.test(u));
    });
    logClientEvent('info', 'p2p', `P2P ICE 配置就绪（${hasTurn ? '含 TURN 中继' : '仅 STUN 直连'}）`, {
      meta: { role: file ? 'sender' : 'receiver', hasTurn, serverCount: iceServers.length },
    });

    const peer = new RTCPeerConnection({ iceServers });
    pc = peer;

    return await new Promise<TransferResult>((resolve, reject) => {
      let settled = false;
      const safeResolve = (result: TransferResult) => {
        if (settled) return;
        settled = true;
        phase = 'done';
        clearTimeout(timeout);
        clearTimeout(disconnectTimer);
        resolve(result);
      };
      const safeReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(disconnectTimer);
        reject(err);
      };
      const fail = (message = '直连已断开，请重试或手动改走密匣') => {
        // P0-4: If receiver already verified SHA-256 and sent `verified`, deliver the file
        // even if the sender closes the channel before `complete` arrives.
        if (!file && meta && verifiedFile && phase === 'ack') {
          handedOffCleanup = true;
          safeResolve({ ...meta, received: verifiedFile, cleanup: verifiedCleanup });
          return;
        }
        safeReject(new Error(message));
      };
      const resetTimeout = (ms = 90_000) => {
        clearTimeout(timeout);
        timeout = globalThis.setTimeout(() => fail('直传连接超时，请检查网络或改走密匣'), ms);
      };
      const clearDisconnectGrace = () => {
        if (disconnectTimer !== undefined) {
          clearTimeout(disconnectTimer);
          disconnectTimer = undefined;
        }
      };

      resetTimeout(16 * 60_000);
      signal.addEventListener(
        'abort',
        () => {
          const reason = (signal as AbortSignal & { reason?: unknown }).reason;
          safeReject(reason !== undefined ? reason : new DOMException('已取消直传', 'AbortError'));
        },
        { once: true },
      );

      peer.oniceconnectionstatechange = () => {
        const st = peer.iceConnectionState;
        if (st === 'connected' || st === 'completed') {
          clearDisconnectGrace();
          return;
        }
        if (st === 'disconnected') {
          if (phase === 'done' || (!file && meta && verifiedFile && phase === 'ack')) return;
          options.onStatus('直连网络波动，正在尝试恢复（10 秒）…');
          clearDisconnectGrace();
          disconnectTimer = globalThis.setTimeout(() => {
            if (peer.iceConnectionState === 'disconnected' || peer.iceConnectionState === 'failed') {
              fail('直连网络中断超时（可能处于严格对称 NAT），请重试或改走密匣');
            }
          }, P2P_DISCONNECT_GRACE_MS);
          return;
        }
        if (st === 'failed') {
          fail('直连建链失败（网络 NAT 受限），请重试或改走密匣');
        }
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'connected') {
          clearDisconnectGrace();
        } else if (peer.connectionState === 'failed') {
          fail('直连已失败，请重试或改走密匣');
        }
      };

      transfer.onProgress = (sent, total) => {
        resetTimeout();
        options.onProgress(sent, total);
      };

      // Strictly serialize inbound DataChannel message processing to prevent concurrent
      // async chunk writes (`opfsSession.writer.write`) from interleaving with `end`.
      let inboundChain: Promise<void> = Promise.resolve();

      function attach(dc: RTCDataChannel) {
        if (channel || dc.label !== 'original-v1') {
          dc.close();
          return;
        }
        channel = dc;
        dc.binaryType = 'arraybuffer';
        dc.onclose = () => {
          if (phase === 'done') return;
          fail();
        };
        dc.onerror = () => {
          if (phase === 'done') return;
          fail();
        };
        dc.onopen = () => {
          clearDisconnectGrace();
          resetTimeout(180_000);
          if (!file) {
            options.onStatus('已连接，等待文件信息');
            return;
          }
          options.onStatus('正在流式计算原件 SHA-256');
          void hashFileStreaming(file, {
            algorithms: ['sha256'],
            signal,
            onProgress: (pct) => {
              if (!signal.aborted) {
                resetTimeout(180_000);
                options.onStatus(`正在流式计算原件 SHA-256（${pct}%）`);
              }
            },
          })
            .then(({ sha256 }) => {
              checkAborted(signal);
              if (!sha256) throw new Error('未能计算原件校验和');
              meta = { name: file.name, size: file.size, sha256 };
              phase = 'consent';
              dc.send(JSON.stringify({ type: 'file', ...meta }));
              options.onStatus('等待对方确认接收');
            })
            .catch(safeReject);
        };
        dc.onmessage = (event: MessageEvent<unknown>) => {
          inboundChain = inboundChain
            .then(() => handle(event.data))
            .catch(safeReject);
        };

        async function handle(data: unknown) {
          checkAborted(signal);
          resetTimeout();
          if (data instanceof ArrayBuffer) {
            if (
              file ||
              !meta ||
              phase !== 'transfer' ||
              !data.byteLength ||
              data.byteLength > P2P_CHUNK_BYTES ||
              received + data.byteLength > meta.size
            ) {
              throw new Error('收到无效分片');
            }
            const view = new Uint8Array(data);
            streamHasher.update(view);
            if (opfsState.session) {
              await opfsState.session.writer.write(received, view);
            } else {
              chunks.push(data);
            }
            received += data.byteLength;
            options.onProgress(received, meta.size);
            return;
          }
          if (typeof data !== 'string' || data.length > 4096) throw new Error('直传消息异常');
          const msg = JSON.parse(data) as Record<string, unknown>;
          if (file && meta && phase === 'consent' && msg.type === 'ready') {
            phase = 'transfer';
            options.onStatus('正在发送原件');
            await sendBytes(peer, dc, file, transfer);
            phase = 'ack';
          } else if (file && meta && phase === 'ack' && msg.type === 'verified') {
            if (meta.sha256 !== msg.sha256 || meta.size !== msg.size) {
              throw new Error('对方校验结果不一致');
            }
            phase = 'done';
            dc.send('{"type":"complete"}');
            options.onStatus('正在确认接收方完成落盘…');
            // P0-4: Wait for SCTP buffer flush + peer close (capped at 1.5s) before closing!
            await waitForChannelFlushAndPeerClose(dc, signal, P2P_COMPLETE_GRACE_MS);
            logClientEvent('info', 'p2p', 'P2P 原件发送完成并校验一致', {
              durationMs: Date.now() - startedAt,
              meta: { role: 'sender', sizeBytes: meta.size, hasTurn },
            });
            safeResolve(meta);
          } else if (!file && phase === 'waiting' && msg.type === 'file') {
            const rawSize = msg.size;
            const rawName = msg.name;
            const rawSha = msg.sha256;
            if (
              typeof rawSize !== 'number' ||
              !Number.isSafeInteger(rawSize) ||
              rawSize < 0 ||
              typeof rawName !== 'string' ||
              !rawName ||
              rawName.length > 512 ||
              typeof rawSha !== 'string' ||
              !/^[0-9a-f]{64}$/i.test(rawSha)
            ) {
              throw new Error('文件信息无效');
            }
            meta = {
              name: rawName.replace(/[\/\\\x00-\x1f]/g, '_'),
              size: rawSize,
              sha256: rawSha.toLowerCase(),
            };
            phase = 'consent';
            if (!(await options.confirmReceive(meta))) throw new Error('已拒绝接收');
            checkAborted(signal);
            streamHasher = createSha256Hasher();
            chunks.length = 0;
            received = 0;
            // For large files (>= 32 MiB), stream chunks to OPFS flash storage when supported to prevent mobile RAM OOM.
            if (meta.size >= P2P_OPFS_THRESHOLD_BYTES && supportsOpfsWorkerStreaming()) {
              try {
                opfsState.session = await createOpfsDiskWriter(meta.size);
              } catch {
                opfsState.session = null;
              }
            }
            phase = 'transfer';
            options.onStatus(opfsState.session ? '正在接收原件（OPFS 低内存写入）' : '正在接收原件');
            dc.send('{"type":"ready"}');
          } else if (!file && meta && phase === 'transfer' && msg.type === 'end') {
            phase = 'verify';
            options.onStatus('正在校验 SHA-256');
            const computedHash = streamHasher.digestHex();
            if (received !== meta.size || computedHash !== meta.sha256.toLowerCase()) {
              chunks.length = 0;
              if (opfsState.session) {
                await opfsState.session.writer.abort().catch(() => {});
                opfsState.session = null;
              }
              throw new Error('长度或 SHA-256 不符，已丢弃文件');
            }
            if (opfsState.session) {
              await opfsState.session.writer.close();
              const diskBlob = opfsState.session.getBlob();
              if (!diskBlob) {
                await opfsState.session.cleanup().catch(() => {});
                opfsState.session = null;
                throw new Error('未能读取本地直传缓存文件');
              }
              verifiedFile = diskBlob;
              verifiedCleanup = opfsState.session.cleanup;
              opfsState.session = null;
            } else {
              verifiedFile = new Blob(chunks, { type: 'application/octet-stream' });
              chunks.length = 0;
            }
            checkAborted(signal);
            phase = 'ack';
            dc.send(JSON.stringify({ type: 'verified', size: meta.size, sha256: meta.sha256 }));
          } else if (!file && meta && verifiedFile && phase === 'ack' && msg.type === 'complete') {
            handedOffCleanup = true;
            logClientEvent('info', 'p2p', 'P2P 原件接收完成并校验一致', {
              durationMs: Date.now() - startedAt,
              meta: { role: 'receiver', sizeBytes: meta.size, hasTurn },
            });
            safeResolve({ ...meta, received: verifiedFile, cleanup: verifiedCleanup });
          } else {
            throw new Error('对方的直传协议不匹配');
          }
        }
      }

      if (file) attach(peer.createDataChannel('original-v1', { ordered: true }));
      else peer.ondatachannel = (event) => attach(event.channel);

      void (async () => {
        if (file) {
          options.onStatus('正在收集网络候选');
          const offer = await gather(peer, await peer.createOffer(), signal);
          await request(`${endpoint}/${initialRoom.code}/signal`, { offer });
          options.onRoom(initialRoom.code, initialRoom.expiresAt);
          options.onStatus('等待接收方输入口令');
          let room = initialRoom;
          const start = performance.now();
          while (!room.answer) {
            if (Date.now() >= room.expiresAt) throw new Error('口令已过期，请重新创建');
            await delay(performance.now() - start < 30_000 ? 1500 : 5000, signal);
            room = await pollSignalWithRetry(`${endpoint}/${initialRoom.code}/signal`, signal);
          }
          await peer.setRemoteDescription(JSON.parse(room.answer));
        } else {
          const code = source as string;
          await peer.setRemoteDescription(JSON.parse(initialRoom.offer!));
          options.onStatus('正在生成连接应答');
          const answer = await gather(peer, await peer.createAnswer(), signal);
          await request(`${endpoint}/${code}/signal`, { answer });
        }

        if (!signal.aborted && channel?.readyState !== 'open') {
          options.onStatus('正在建立直连');
          resetTimeout(30_000);
        }
      })().catch(safeReject);
    });
  } catch (err) {
    if (!options.signal.aborted) {
      logClientEvent('warn', 'p2p', `P2P 原件直传失败：${err instanceof Error ? err.message : '未知错误'}`, {
        durationMs: Date.now() - startedAt,
        meta: { role: file ? 'sender' : 'receiver', phase },
      });
    }
    throw err;
  } finally {
    clearTimeout(timeout);
    clearTimeout(disconnectTimer);
    options.signal.removeEventListener('abort', abort);
    lifetime.abort();
    if (opfsState.session) {
      const pendingOpfs = opfsState.session;
      opfsState.session = null;
      await pendingOpfs.writer.abort().catch(() => {});
    }
    if (!handedOffCleanup && verifiedCleanup) {
      await verifiedCleanup().catch(() => {});
    }
    try {
      channel?.close();
    } catch {
      /* ignore */
    }
    try {
      pc?.close();
    } catch {
      /* ignore */
    }
  }
}
