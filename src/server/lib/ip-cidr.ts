/**
 * Minimal IPv4 / IPv6 CIDR helpers (no dependencies, Workers-safe).
 * Used by admin allow-lists and VPS edge guard validation.
 */

export type ParsedIp = { version: 4 | 6; value: bigint };
export type ParsedCidr = ParsedIp & { bits: number };

function parseIpv4(text: string): bigint | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  let value = 0n;
  for (let i = 1; i <= 4; i += 1) {
    const part = m[i]!;
    const n = Number(part);
    if (n > 255 || String(n) !== part) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIpv6(text: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(text) || !text.includes(':')) return null;
  let work = text;
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4)
  const tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(work);
  if (tail) {
    const v4 = parseIpv4(tail[2]!);
    if (v4 === null) return null;
    const hi = ((v4 >> 16n) & 0xffffn).toString(16);
    const lo = (v4 & 0xffffn).toString(16);
    work = `${tail[1]}${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array(missing).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

export function parseIp(text: string): ParsedIp | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 45) return null;
  const v4 = parseIpv4(trimmed);
  if (v4 !== null) return { version: 4, value: v4 };
  const v6 = parseIpv6(trimmed);
  if (v6 === null) return null;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) behaves like the embedded IPv4 address.
  if (v6 >> 32n === 0xffffn) return { version: 4, value: v6 & 0xffffffffn };
  return { version: 6, value: v6 };
}

/** Accepts `1.2.3.4`, `1.2.3.0/24`, `2001:db8::/32`. A bare address becomes a host route. */
export function parseCidr(text: string): ParsedCidr | null {
  const trimmed = text.trim();
  const slash = trimmed.indexOf('/');
  const addr = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const ip = parseIp(addr);
  if (!ip) return null;
  const max = ip.version === 4 ? 32 : 128;
  let bits = max;
  if (slash !== -1) {
    const raw = trimmed.slice(slash + 1);
    if (!/^\d{1,3}$/.test(raw)) return null;
    bits = Number(raw);
    if (bits > max) return null;
  }
  return { ...ip, bits };
}

export function isValidIpOrCidr(text: string): boolean {
  return parseCidr(text) !== null;
}

function matches(ip: ParsedIp, cidr: ParsedCidr): boolean {
  if (ip.version !== cidr.version) return false;
  const total = ip.version === 4 ? 32 : 128;
  const shift = BigInt(total - cidr.bits);
  return ip.value >> shift === cidr.value >> shift;
}

export function ipInCidrs(ip: string, cidrs: readonly string[]): boolean {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  for (const entry of cidrs) {
    const cidr = parseCidr(entry);
    if (cidr && matches(parsed, cidr)) return true;
  }
  return false;
}
