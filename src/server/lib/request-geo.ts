import type { RequestGeoInfo, RequestIspGroup } from '../../shared/types';

const TELECOM_ASNS = new Set([4134, 4809, 4812, 4813, 4816, 23724, 134774, 137693]);
const UNICOM_ASNS = new Set([4837, 9929, 17621, 17622, 17623, 17816, 134542, 134543]);
const MOBILE_ASNS = new Set([9808, 24400, 24547, 56040, 56041, 56042, 56044, 56045, 56046, 56047, 56048, 134810]);
const CERNET_ASNS = new Set([4538, 7497, 23910, 23911, 24348, 24350]);

const NEAR_ASIA_COLOS = new Set([
  'HKG',
  'MFM',
  'TPE',
  'KHH',
  'SIN',
  'NRT',
  'KIX',
  'FUK',
  'OKA',
  'ICN',
  'MNL',
  'BKK',
  'KUL',
  'SGN',
  'HAN',
  // Mainland China partner PoPs
  'PEK',
  'PKX',
  'PVG',
  'SHA',
  'CAN',
  'SZX',
  'CTU',
  'CKG',
  'WUH',
  'CSX',
  'NKG',
  'HGH',
  'TSN',
  'TAO',
  'CGO',
  'XIY',
  'FOC',
  'XMN',
  'KMG',
  'NNG',
  'HAK',
  'DLC',
  'SHE',
  'HRB',
  'CGQ',
  'TYN',
  'SJW',
  'TNA',
  'HFE',
  'KHN',
  'ZUH',
]);

const COLO_LABELS: Record<string, string> = {
  HKG: '香港 (HKG)',
  TPE: '台北 (TPE)',
  MFM: '澳门 (MFM)',
  SIN: '新加坡 (SIN)',
  NRT: '东京 (NRT)',
  KIX: '大阪 (KIX)',
  ICN: '首尔 (ICN)',
  LAX: '洛杉矶 (LAX)',
  SJC: '圣何塞 (SJC)',
  SEA: '西雅图 (SEA)',
  SFO: '旧金山 (SFO)',
  DFW: '达拉斯 (DFW)',
  ORD: '芝加哥 (ORD)',
  IAD: '华盛顿 (IAD)',
  EWR: '纽约 (EWR)',
  FRA: '法兰克福 (FRA)',
  AMS: '阿姆斯特丹 (AMS)',
  LHR: '伦敦 (LHR)',
  CDG: '巴黎 (CDG)',
  SYD: '悉尼 (SYD)',
  PVG: '上海浦东 (PVG)',
  SHA: '上海虹桥 (SHA)',
  PEK: '北京 (PEK)',
  CAN: '广州 (CAN)',
  SZX: '深圳 (SZX)',
};

export const ISP_GROUP_LABELS: Record<RequestIspGroup, string> = {
  telecom: '中国电信',
  unicom: '中国联通',
  mobile: '中国移动',
  cernet: '教育/科技网',
  other_cn: '大陆其他网络',
  overseas: '海外/港澳台',
  local: '本地/未知',
};

export function formatColoLabel(colo: string | null | undefined): string {
  if (!colo) return '未知节点';
  const code = colo.trim().toUpperCase();
  return COLO_LABELS[code] || code;
}

export function isLongDetourColo(colo: string | null | undefined): boolean {
  if (!colo) return false;
  const code = colo.trim().toUpperCase();
  return !NEAR_ASIA_COLOS.has(code);
}

export function classifyIspGroup(
  country: string | null,
  asn: number | null,
  asOrganization: string | null,
): RequestIspGroup {
  if (!country) return 'local';
  const cc = country.trim().toUpperCase();
  if (cc !== 'CN') return 'overseas';

  const org = (asOrganization || '').trim();
  if (
    (asn !== null && TELECOM_ASNS.has(asn)) ||
    /chinanet|china\s*telecom|chinatelecom|ctnet|电信/i.test(org)
  ) {
    return 'telecom';
  }
  if (
    (asn !== null && UNICOM_ASNS.has(asn)) ||
    /unicom|cncgroup|china169|联通/i.test(org)
  ) {
    return 'unicom';
  }
  if (
    (asn !== null && MOBILE_ASNS.has(asn)) ||
    /china\s*mobile|cmnet|cmcc|tietong|移动|铁通/i.test(org)
  ) {
    return 'mobile';
  }
  if (
    (asn !== null && CERNET_ASNS.has(asn)) ||
    /cernet|cstnet|education|教育|科技网/i.test(org)
  ) {
    return 'cernet';
  }
  return 'other_cn';
}

function cleanStr(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : null;
}

export function extractRequestGeo(request: Request): RequestGeoInfo {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const headerCountry = cleanStr(request.headers.get('cf-ipcountry'), 8);
  const country = (cleanStr(cf?.country, 8) || headerCountry)?.toUpperCase() || null;
  const region = cleanStr(cf?.region, 80);
  const city = cleanStr(cf?.city, 80);
  const colo = cleanStr(cf?.colo, 16)?.toUpperCase() || null;
  const asn = typeof cf?.asn === 'number' && Number.isFinite(cf.asn) ? Math.round(cf.asn) : null;
  const asOrganization = cleanStr(cf?.asOrganization, 120);
  const httpProtocol = cleanStr(cf?.httpProtocol, 24);
  const tlsVersion = cleanStr(cf?.tlsVersion, 24);
  const clientTcpRttMs =
    typeof cf?.clientTcpRtt === 'number' && Number.isFinite(cf.clientTcpRtt) && cf.clientTcpRtt >= 0
      ? Math.round(cf.clientTcpRtt)
      : null;

  const isMainlandChina = country === 'CN';
  const ispGroup = classifyIspGroup(country, asn, asOrganization);

  return {
    country,
    region,
    city,
    colo,
    asn,
    asOrganization,
    httpProtocol,
    tlsVersion,
    clientTcpRttMs,
    isMainlandChina,
    ispGroup,
  };
}
