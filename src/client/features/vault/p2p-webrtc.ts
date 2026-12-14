import type { P2PSignalRoomState } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';

export const P2P_CHUNK_BYTES = 64 * 1024;

export function* chunkRanges(size: number): Generator<[number, number]> {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('无效文件长度');
  for (let start = 0; start < size; start += P2P_CHUNK_BYTES) {
    yield [start, Math.min(start + P2P_CHUNK_BYTES, size)];
  }
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}

export async function verifyPayload(bytes: ArrayBuffer, expectedSize: number, expectedHash: string): Promise<boolean> {
  return bytes.byteLength === expectedSize && (await sha256Hex(bytes)) === expectedHash.toLowerCase();
}

export interface TransferMeta {
  name: string;
  size: number;
  sha256: string;
}
interface TransferOptions {
  signal: AbortSignal;
  onStatus: (text: string) => void;
  onProgress: (bytes: number, total: number) => void;
  onRoom: (code: string, expiresAt: number) => void;
  confirmReceive: (meta: TransferMeta) => Promise<boolean>;
}
export interface TransferResult extends TransferMeta {
  received?: Blob;
}

const endpoint = '/api/p2p/sessions';

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

// Exchange complete local candidates in SDP. A single write per side avoids
// racing the other peer's signal updates and never involves the file itself.
async function gather(pc: RTCPeerConnection, description: RTCSessionDescriptionInit, signal: AbortSignal) {
  await pc.setLocalDescription(description);
  const start = Date.now();
  while (pc.iceGatheringState !== 'complete' && Date.now() - start < 6000) await delay(100, signal);
  signal.throwIfAborted();
  if (!pc.localDescription) throw new Error('未能创建连接描述');
  return pc.localDescription.toJSON() as RTCSessionDescriptionInit;
}

async function negotiate(pc: RTCPeerConnection, code: string, options: TransferOptions) {
  const { signal, onRoom, onStatus } = options;
  const request = (url: string, json?: object) => apiJson<P2PSignalRoomState>(url, {
    signal, cache: 'no-store', ...(json ? { method: 'POST', json } : {}),
  });
  if (!code) {
    const offer = await gather(pc, await pc.createOffer(), signal);
    let room = await request(endpoint, { offer });
    if (!/^[A-Z0-9]{8}$/.test(room.code)) throw new Error('直传口令不可用');
    onRoom(room.code, room.expiresAt);
    onStatus('等待接收方输入口令');
    const start = performance.now();
    while (!room.answer) {
      if (Date.now() >= room.expiresAt) throw new Error('口令已过期，请重新创建');
      await delay(performance.now() - start < 30_000 ? 1500 : 5000, signal);
      room = await request(`${endpoint}/${room.code}/signal`);
    }
    await pc.setRemoteDescription(JSON.parse(room.answer));
  } else {
    if (!/^[A-Z0-9]{8}$/.test(code)) throw new Error('请输入 8 位直传口令');
    const room = await request(`${endpoint}/${code}/join`, {});
    if (!room.offer) throw new Error('未找到发送方连接信息');
    await pc.setRemoteDescription(JSON.parse(room.offer));
    const answer = await gather(pc, await pc.createAnswer(), signal);
    await request(`${endpoint}/${code}/signal`, { answer });
  }
}

async function sendBytes(channel: RTCDataChannel, file: File, options: TransferOptions) {
  for (const [start, end] of chunkRanges(file.size)) {
    // Bound the browser's SCTP queue even when the receiver is on a slow link.
    while (channel.bufferedAmount > P2P_CHUNK_BYTES * 16) await delay(20, options.signal);
    const chunk = await file.slice(start, end).arrayBuffer();
    options.signal.throwIfAborted();
    channel.send(chunk);
    options.onProgress(end, file.size);
  }
  channel.send('{"type":"end"}');
  options.onStatus('等待对端校验');
}

export async function transferOriginal(
  source: File | string,
  options: TransferOptions,
): Promise<TransferResult> {
  options.signal.throwIfAborted();
  const file = typeof source === 'string' ? null : source;
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const transfer = { ...options, signal };
  let channel: RTCDataChannel | undefined;
  let timeout: number | undefined;
  let meta: TransferMeta | undefined;
  let phase: 'waiting' | 'consent' | 'transfer' | 'verify' | 'ack' = 'waiting';
  const chunks: ArrayBuffer[] = [];
  let verifiedFile: Blob | undefined;
  let received = 0;
  const abort = () => lifetime.abort(options.signal.reason);
  options.signal.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise<TransferResult>((resolve, reject) => {
      const fail = () => reject(new Error('直连已断开，请重试或手动改走密匣'));
      const resetTimeout = (ms = 90_000) => {
        clearTimeout(timeout);
        timeout = window.setTimeout(fail, ms);
      };
      resetTimeout(16 * 60_000);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') fail();
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') fail();
      };
      transfer.onProgress = (sent, total) => {
        resetTimeout();
        options.onProgress(sent, total);
      };
      function attach(dc: RTCDataChannel) {
        if (channel || dc.label !== 'original-v1') {
          dc.close();
          return;
        }
        channel = dc;
        dc.binaryType = 'arraybuffer';
        dc.onclose = dc.onerror = fail;
        dc.onopen = () => {
          resetTimeout(180_000);
          if (!file) return options.onStatus('已连接，等待文件信息');
          options.onStatus('正在计算原件 SHA-256');
          void file.arrayBuffer().then(sha256Hex).then((sha256) => {
            signal.throwIfAborted();
            meta = { name: file.name, size: file.size, sha256 };
            phase = 'consent';
            dc.send(JSON.stringify({ type: 'file', ...meta }));
            options.onStatus('等待对方确认接收');
          }).catch(reject);
        };
        dc.onmessage = (event: MessageEvent<unknown>) => {
          void handle(event.data).catch(reject);
        };
        async function handle(data: unknown) {
          signal.throwIfAborted();
          resetTimeout();
          if (data instanceof ArrayBuffer) {
            if (file || !meta || phase !== 'transfer' || !data.byteLength ||
                data.byteLength > P2P_CHUNK_BYTES || received + data.byteLength > meta.size) {
              throw new Error('收到无效分片');
            }
            chunks.push(data);
            received += data.byteLength;
            options.onProgress(received, meta.size);
            return;
          }
          if (typeof data !== 'string' || data.length > 4096) throw new Error('直传消息异常');
          const msg = JSON.parse(data);
          if (file && meta && phase === 'consent' && msg.type === 'ready') {
            phase = 'transfer';
            options.onStatus('正在发送原件');
            await sendBytes(dc, file, transfer);
            phase = 'ack';
          } else if (file && meta && phase === 'ack' && msg.type === 'verified') {
            if (meta.sha256 !== msg.sha256 || meta.size !== msg.size) throw new Error('对方校验结果不一致');
            dc.send('{"type":"complete"}');
            resolve(meta);
          } else if (!file && phase === 'waiting' && msg.type === 'file') {
            if (!Number.isSafeInteger(msg.size) || msg.size < 0 || typeof msg.name !== 'string' ||
                !msg.name || msg.name.length > 512 || typeof msg.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(msg.sha256)) {
              throw new Error('文件信息无效');
            }
            meta = { name: msg.name.replace(/[\/\\\x00-\x1f]/g, '_'), size: msg.size, sha256: msg.sha256 };
            phase = 'consent';
            if (!await options.confirmReceive(meta)) throw new Error('已拒绝接收');
            signal.throwIfAborted();
            phase = 'transfer';
            options.onStatus('正在接收原件');
            dc.send('{"type":"ready"}');
          } else if (!file && meta && phase === 'transfer' && msg.type === 'end') {
            phase = 'verify';
            options.onStatus('正在校验 SHA-256');
            verifiedFile = new Blob(chunks, { type: 'application/octet-stream' });
            chunks.length = 0;
            const bytes = await verifiedFile.arrayBuffer();
            if (!await verifyPayload(bytes, meta.size, meta.sha256)) throw new Error('长度或 SHA-256 不符，已丢弃文件');
            signal.throwIfAborted();
            phase = 'ack';
            dc.send(JSON.stringify({ type: 'verified', size: meta.size, sha256: meta.sha256 }));
          } else if (!file && meta && verifiedFile && phase === 'ack' && msg.type === 'complete') {
            resolve({ ...meta, received: verifiedFile });
          } else {
            throw new Error('对方的直传协议不匹配');
          }
        }
      }
      if (file) attach(pc.createDataChannel('original-v1', { ordered: true }));
      else pc.ondatachannel = (event) => attach(event.channel);
      options.onStatus('正在交换连接信息');
      void negotiate(pc, typeof source === 'string' ? source : '', transfer).then(() => {
        if (!signal.aborted && channel?.readyState !== 'open') {
          options.onStatus('正在建立直连');
          resetTimeout(30_000);
        }
      }).catch(reject);
    });
  } finally {
    clearTimeout(timeout);
    options.signal.removeEventListener('abort', abort);
    lifetime.abort();
    channel?.close();
    pc.close();
  }
}
