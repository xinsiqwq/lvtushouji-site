import type { BasemapPlaceAnchor } from '../../data/offline-world-geojson';
import { haversineKm } from '../atlas/atlas-geo';

export type PlaceCandidate = {
  name: string;
  region: string;
  lat: number;
  lng: number;
  source: 'tianditu' | 'offline';
};

type BuiltinPlaceSeed = {
  name: string;
  region: string;
  lat: number;
  lng: number;
  aliases?: readonly string[];
};

const BUILTIN_PLACE_SEEDS: readonly BuiltinPlaceSeed[] = [
  // 直辖市与国内核心城市
  { name: '北京', region: '中国 · 北京市', lat: 39.9042, lng: 116.4074, aliases: ['beijing', 'peking'] },
  { name: '上海', region: '中国 · 上海市', lat: 31.2304, lng: 121.4737, aliases: ['shanghai'] },
  { name: '天津', region: '中国 · 天津市', lat: 39.0842, lng: 117.201, aliases: ['tianjin'] },
  { name: '重庆', region: '中国 · 重庆市', lat: 29.563, lng: 106.5516, aliases: ['chongqing'] },
  { name: '广州', region: '中国 · 广东', lat: 23.1291, lng: 113.2644, aliases: ['guangzhou', 'canton'] },
  { name: '深圳', region: '中国 · 广东', lat: 22.5431, lng: 114.0579, aliases: ['shenzhen'] },
  { name: '杭州', region: '中国 · 浙江', lat: 30.2741, lng: 120.1551, aliases: ['hangzhou', '西湖'] },
  { name: '南京', region: '中国 · 江苏', lat: 32.0603, lng: 118.7969, aliases: ['nanjing'] },
  { name: '苏州', region: '中国 · 江苏', lat: 31.299, lng: 120.5853, aliases: ['suzhou'] },
  { name: '成都', region: '中国 · 四川', lat: 30.5728, lng: 104.0668, aliases: ['chengdu'] },
  { name: '西安', region: '中国 · 陕西', lat: 34.3416, lng: 108.9398, aliases: ['xian', "xi'an"] },
  { name: '武汉', region: '中国 · 湖北', lat: 30.5928, lng: 114.3055, aliases: ['wuhan'] },
  { name: '长沙', region: '中国 · 湖南', lat: 28.2282, lng: 112.9388, aliases: ['changsha'] },
  { name: '郑州', region: '中国 · 河南', lat: 34.7466, lng: 113.6254, aliases: ['zhengzhou'] },
  { name: '济南', region: '中国 · 山东', lat: 36.6512, lng: 117.1201, aliases: ['jinan'] },
  { name: '青岛', region: '中国 · 山东', lat: 36.0671, lng: 120.3826, aliases: ['qingdao'] },
  { name: '厦门', region: '中国 · 福建', lat: 24.4798, lng: 118.0894, aliases: ['xiamen', '鼓浪屿'] },
  { name: '福州', region: '中国 · 福建', lat: 26.0745, lng: 119.2965, aliases: ['fuzhou'] },
  { name: '泉州', region: '中国 · 福建', lat: 24.8741, lng: 118.6757, aliases: ['quanzhou'] },
  { name: '合肥', region: '中国 · 安徽', lat: 31.8206, lng: 117.2272, aliases: ['hefei'] },
  { name: '南昌', region: '中国 · 江西', lat: 28.6829, lng: 115.8582, aliases: ['nanchang'] },
  { name: '太原', region: '中国 · 山西', lat: 37.8706, lng: 112.5489, aliases: ['taiyuan'] },
  { name: '石家庄', region: '中国 · 河北', lat: 38.0428, lng: 114.5149, aliases: ['shijiazhuang'] },
  { name: '沈阳', region: '中国 · 辽宁', lat: 41.8057, lng: 123.4315, aliases: ['shenyang'] },
  { name: '大连', region: '中国 · 辽宁', lat: 38.914, lng: 121.6147, aliases: ['dalian'] },
  { name: '长春', region: '中国 · 吉林', lat: 43.8171, lng: 125.3235, aliases: ['changchun'] },
  { name: '哈尔滨', region: '中国 · 黑龙江', lat: 45.8038, lng: 126.535, aliases: ['harbin', 'haerbin'] },
  { name: '昆明', region: '中国 · 云南', lat: 25.0389, lng: 102.7183, aliases: ['kunming'] },
  { name: '贵阳', region: '中国 · 贵州', lat: 26.647, lng: 106.6302, aliases: ['guiyang'] },
  { name: '南宁', region: '中国 · 广西', lat: 22.817, lng: 108.3665, aliases: ['nanning'] },
  { name: '海口', region: '中国 · 海南', lat: 20.044, lng: 110.1999, aliases: ['haikou'] },
  { name: '三亚', region: '中国 · 海南', lat: 18.2528, lng: 109.512, aliases: ['sanya'] },
  { name: '兰州', region: '中国 · 甘肃', lat: 36.0611, lng: 103.8343, aliases: ['lanzhou'] },
  { name: '西宁', region: '中国 · 青海', lat: 36.6171, lng: 101.7782, aliases: ['xining'] },
  { name: '银川', region: '中国 · 宁夏', lat: 38.4872, lng: 106.2309, aliases: ['yinchuan'] },
  { name: '呼和浩特', region: '中国 · 内蒙古', lat: 40.8426, lng: 111.7492, aliases: ['hohhot', 'huhehaote'] },
  { name: '乌鲁木齐', region: '中国 · 新疆', lat: 43.8256, lng: 87.6168, aliases: ['urumqi', 'wulumuqi'] },
  { name: '拉萨', region: '中国 · 西藏', lat: 29.6525, lng: 91.1721, aliases: ['lhasa', 'lasa', '布达拉宫'] },
  { name: '宁波', region: '中国 · 浙江', lat: 29.8683, lng: 121.544, aliases: ['ningbo'] },
  { name: '扬州', region: '中国 · 江苏', lat: 32.3942, lng: 119.4129, aliases: ['yangzhou'] },
  { name: '珠海', region: '中国 · 广东', lat: 22.271, lng: 113.5767, aliases: ['zhuhai'] },
  { name: '香港', region: '中国 · 香港特别行政区', lat: 22.3193, lng: 114.1694, aliases: ['hong kong', 'hongkong', 'hk'] },
  { name: '澳门', region: '中国 · 澳门特别行政区', lat: 22.1987, lng: 113.5439, aliases: ['macau', 'macao'] },
  { name: '台北', region: '中国 · 台湾', lat: 25.033, lng: 121.5654, aliases: ['taipei', 'taibei'] },
  { name: '花莲', region: '中国 · 台湾', lat: 23.9872, lng: 121.6016, aliases: ['hualien', 'hualian'] },
  { name: '垦丁', region: '中国 · 台湾', lat: 21.9465, lng: 120.7988, aliases: ['kenting'] },

  // 云南、川西、西藏、青海、甘肃、新疆经典旅行地
  { name: '大理', region: '中国 · 云南', lat: 25.6065, lng: 100.2676, aliases: ['dali', '洱海', '大理古城'] },
  { name: '丽江', region: '中国 · 云南', lat: 26.8721, lng: 100.2299, aliases: ['lijiang', '玉龙雪山'] },
  { name: '香格里拉', region: '中国 · 云南迪庆', lat: 27.8269, lng: 99.7064, aliases: ['shangri-la', 'xianggelila', '迪庆'] },
  { name: '泸沽湖', region: '中国 · 云南 / 四川', lat: 27.7165, lng: 100.7885, aliases: ['luguhu', 'lugu lake'] },
  { name: '腾冲', region: '中国 · 云南保山', lat: 25.0206, lng: 98.4906, aliases: ['tengchong'] },
  { name: '西双版纳', region: '中国 · 云南', lat: 22.0082, lng: 100.7972, aliases: ['xishuangbanna', '景洪'] },
  { name: '稻城亚丁', region: '中国 · 四川甘孜', lat: 28.4586, lng: 100.3408, aliases: ['daocheng', 'yading', '稻城', '亚丁'] },
  { name: '九寨沟', region: '中国 · 四川阿坝', lat: 33.26, lng: 103.9186, aliases: ['jiuzhaigou'] },
  { name: '康定', region: '中国 · 四川甘孜', lat: 30.0506, lng: 101.9625, aliases: ['kangding', '折多山'] },
  { name: '新都桥', region: '中国 · 四川甘孜', lat: 30.0445, lng: 101.4876, aliases: ['xinduqiao'] },
  { name: '色达', region: '中国 · 四川甘孜', lat: 32.2679, lng: 100.3322, aliases: ['seda', 'serta'] },
  { name: '四姑娘山', region: '中国 · 四川阿坝', lat: 31.1057, lng: 102.9022, aliases: ['siguniangshan'] },
  { name: '峨眉山', region: '中国 · 四川乐山', lat: 29.5194, lng: 103.337, aliases: ['emeishan', 'mount emei'] },
  { name: '林芝', region: '中国 · 西藏', lat: 29.6491, lng: 94.3615, aliases: ['nyingchi', 'linzhi', '南迦巴瓦'] },
  { name: '日喀则', region: '中国 · 西藏', lat: 29.2669, lng: 88.8806, aliases: ['shigatse', 'rikaze'] },
  { name: '纳木错', region: '中国 · 西藏', lat: 30.7176, lng: 90.4785, aliases: ['namtso', 'namucuo'] },
  { name: '羊卓雍错', region: '中国 · 西藏山南', lat: 28.9519, lng: 90.7289, aliases: ['yamdrok', '羊湖'] },
  { name: '珠峰大本营', region: '中国 · 西藏日喀则', lat: 28.1412, lng: 86.8515, aliases: ['everest', '珠穆朗玛峰'] },
  { name: '喀什', region: '中国 · 新疆', lat: 39.4677, lng: 75.9898, aliases: ['kashgar', 'kashi'] },
  { name: '伊犁', region: '中国 · 新疆', lat: 43.9169, lng: 81.3241, aliases: ['ili', 'yili', '伊宁', '那拉提'] },
  { name: '赛里木湖', region: '中国 · 新疆博州', lat: 44.5974, lng: 81.1795, aliases: ['sayram', 'sailimuhu'] },
  { name: '阿勒泰', region: '中国 · 新疆', lat: 47.8449, lng: 88.1413, aliases: ['altay', 'aletai'] },
  { name: '禾木', region: '中国 · 新疆阿勒泰', lat: 48.5734, lng: 87.4342, aliases: ['hemu'] },
  { name: '喀纳斯', region: '中国 · 新疆阿勒泰', lat: 48.7165, lng: 87.0159, aliases: ['kanas', 'kanasi'] },
  { name: '吐鲁番', region: '中国 · 新疆', lat: 42.9513, lng: 89.1898, aliases: ['turpan', 'tulufan'] },
  { name: '敦煌', region: '中国 · 甘肃酒泉', lat: 40.1421, lng: 94.662, aliases: ['dunhuang', '莫高窟', '鸣沙山'] },
  { name: '张掖', region: '中国 · 甘肃', lat: 38.9259, lng: 100.4498, aliases: ['zhangye', '七彩丹霞'] },
  { name: '甘南', region: '中国 · 甘肃', lat: 34.9833, lng: 102.9112, aliases: ['gannan', '扎尕那', '郎木寺'] },
  { name: '青海湖', region: '中国 · 青海', lat: 36.8902, lng: 100.1956, aliases: ['qinghai lake', 'qinghaihu'] },
  { name: '茶卡盐湖', region: '中国 · 青海海西', lat: 36.7536, lng: 99.0837, aliases: ['chaka', 'chaka salt lake'] },
  { name: '祁连山', region: '中国 · 青海 / 甘肃', lat: 38.1753, lng: 100.2462, aliases: ['qilian'] },

  // 华东、华南、华中、华北与东北热门景区
  { name: '桂林', region: '中国 · 广西', lat: 25.2736, lng: 110.2902, aliases: ['guilin', '漓江'] },
  { name: '阳朔', region: '中国 · 广西桂林', lat: 24.7784, lng: 110.4966, aliases: ['yangshuo'] },
  { name: '黄山', region: '中国 · 安徽', lat: 30.1303, lng: 118.1714, aliases: ['huangshan', '宏村'] },
  { name: '婺源', region: '中国 · 江西上饶', lat: 29.2484, lng: 117.8617, aliases: ['wuyuan'] },
  { name: '景德镇', region: '中国 · 江西', lat: 29.2688, lng: 117.1784, aliases: ['jingdezhen'] },
  { name: '张家界', region: '中国 · 湖南', lat: 29.1171, lng: 110.4792, aliases: ['zhangjiajie', '武陵源'] },
  { name: '凤凰古城', region: '中国 · 湖南湘西', lat: 27.9483, lng: 109.5993, aliases: ['fenghuang'] },
  { name: '武夷山', region: '中国 · 福建南平', lat: 27.756, lng: 118.0352, aliases: ['wuyishan'] },
  { name: '乌镇', region: '中国 · 浙江嘉兴', lat: 30.7453, lng: 120.4879, aliases: ['wuzhen'] },
  { name: '千岛湖', region: '中国 · 浙江杭州', lat: 29.6041, lng: 119.0419, aliases: ['qiandaohu'] },
  { name: '平遥古城', region: '中国 · 山西晋中', lat: 37.2022, lng: 112.1759, aliases: ['pingyao'] },
  { name: '泰山', region: '中国 · 山东泰安', lat: 36.256, lng: 117.1008, aliases: ['taishan', 'mount tai'] },
  { name: '华山', region: '中国 · 陕西渭南', lat: 34.4886, lng: 110.0886, aliases: ['huashan'] },
  { name: '呼伦贝尔', region: '中国 · 内蒙古', lat: 49.2153, lng: 119.7657, aliases: ['hulunbuir', '海拉尔'] },
  { name: '长白山', region: '中国 · 吉林', lat: 42.0056, lng: 128.0558, aliases: ['changbaishan', '天池'] },
  { name: '漠河', region: '中国 · 黑龙江大兴安岭', lat: 52.9719, lng: 122.5363, aliases: ['mohe', '北极村'] },
  { name: '涠洲岛', region: '中国 · 广西北海', lat: 21.0445, lng: 109.1157, aliases: ['weizhou'] },

  // 热门国际旅行目的地
  { name: '东京', region: '日本 · 关东', lat: 35.6762, lng: 139.6503, aliases: ['tokyo', '東京'] },
  { name: '京都', region: '日本 · 关西', lat: 35.0116, lng: 135.7681, aliases: ['kyoto'] },
  { name: '大阪', region: '日本 · 关西', lat: 34.6937, lng: 135.5023, aliases: ['osaka'] },
  { name: '富士山', region: '日本 · 山梨 / 静冈', lat: 35.3606, lng: 138.7274, aliases: ['fuji', 'mount fuji', '河口湖'] },
  { name: '北海道', region: '日本 · 札幌', lat: 43.0618, lng: 141.3545, aliases: ['hokkaido', 'sapporo', '札幌', '小樽'] },
  { name: '冲绳', region: '日本 · 那霸', lat: 26.2124, lng: 127.6809, aliases: ['okinawa', 'naha'] },
  { name: '首尔', region: '韩国', lat: 37.5665, lng: 126.978, aliases: ['seoul'] },
  { name: '济州岛', region: '韩国 · 济州', lat: 33.4996, lng: 126.5312, aliases: ['jeju', '济州'] },
  { name: '曼谷', region: '泰国', lat: 13.7563, lng: 100.5018, aliases: ['bangkok'] },
  { name: '清迈', region: '泰国 · 泰北', lat: 18.7883, lng: 98.9853, aliases: ['chiang mai', 'chiangmai'] },
  { name: '普吉岛', region: '泰国 · 安达曼海', lat: 7.8804, lng: 98.3923, aliases: ['phuket'] },
  { name: '新加坡', region: '新加坡', lat: 1.3521, lng: 103.8198, aliases: ['singapore'] },
  { name: '巴厘岛', region: '印度尼西亚', lat: -8.4095, lng: 115.1889, aliases: ['bali'] },
  { name: '雷克雅未克', region: '冰岛', lat: 64.1466, lng: -21.9426, aliases: ['reykjavik', 'iceland', '冰岛'] },
  { name: '苏黎世', region: '瑞士', lat: 47.3769, lng: 8.5417, aliases: ['zurich', 'switzerland', '瑞士'] },
  { name: '因特拉肯', region: '瑞士 · 伯尔尼高地', lat: 46.6863, lng: 7.8632, aliases: ['interlaken', '少女峰'] },
  { name: '采尔马特', region: '瑞士 · 瓦莱州', lat: 46.0207, lng: 7.7491, aliases: ['zermatt', '马特洪峰'] },
  { name: '巴黎', region: '法国', lat: 48.8566, lng: 2.3522, aliases: ['paris', 'france'] },
  { name: '伦敦', region: '英国', lat: 51.5074, lng: -0.1278, aliases: ['london', 'uk'] },
  { name: '爱丁堡', region: '英国 · 苏格兰', lat: 55.9533, lng: -3.1883, aliases: ['edinburgh'] },
  { name: '罗马', region: '意大利', lat: 41.9028, lng: 12.4964, aliases: ['rome', 'roma', 'italy'] },
  { name: '佛罗伦萨', region: '意大利 · 托斯卡纳', lat: 43.7696, lng: 11.2558, aliases: ['florence', 'firenze'] },
  { name: '威尼斯', region: '意大利 · 威尼托', lat: 45.4408, lng: 12.3155, aliases: ['venice', 'venezia'] },
  { name: '巴塞罗那', region: '西班牙 · 加泰罗尼亚', lat: 41.3874, lng: 2.1686, aliases: ['barcelona', 'spain'] },
  { name: '阿姆斯特丹', region: '荷兰', lat: 52.3676, lng: 4.9041, aliases: ['amsterdam'] },
  { name: '维也纳', region: '奥地利', lat: 48.2082, lng: 16.3738, aliases: ['vienna'] },
  { name: '布拉格', region: '捷克', lat: 50.0755, lng: 14.4378, aliases: ['prague'] },
  { name: '圣托里尼', region: '希腊 · 爱琴海', lat: 36.3932, lng: 25.4615, aliases: ['santorini', 'greece'] },
  { name: '特罗姆瑟', region: '挪威 · 北极圈', lat: 69.6492, lng: 18.9553, aliases: ['tromso', 'norway'] },
  { name: '伊斯坦布尔', region: '土耳其', lat: 41.0082, lng: 28.9784, aliases: ['istanbul', 'turkey'] },
  { name: '迪拜', region: '阿联酋', lat: 25.2048, lng: 55.2708, aliases: ['dubai', 'uae'] },
  { name: '纽约', region: '美国 · 纽约州', lat: 40.7128, lng: -74.006, aliases: ['new york', 'nyc'] },
  { name: '旧金山', region: '美国 · 加利福尼亚', lat: 37.7749, lng: -122.4194, aliases: ['san francisco', 'sf'] },
  { name: '洛杉矶', region: '美国 · 加利福尼亚', lat: 34.0522, lng: -118.2437, aliases: ['los angeles', 'la'] },
  { name: '西雅图', region: '美国 · 华盛顿州', lat: 47.6062, lng: -122.3321, aliases: ['seattle'] },
  { name: '温哥华', region: '加拿大 · 不列颠哥伦比亚', lat: 49.2827, lng: -123.1207, aliases: ['vancouver', 'canada'] },
  { name: '班夫', region: '加拿大 · 艾伯塔', lat: 51.1784, lng: -115.5708, aliases: ['banff', '落基山'] },
  { name: '悉尼', region: '澳大利亚 · 新南威尔士', lat: -33.8688, lng: 151.2093, aliases: ['sydney', 'australia'] },
  { name: '墨尔本', region: '澳大利亚 · 维多利亚', lat: -37.8136, lng: 144.9631, aliases: ['melbourne'] },
  { name: '皇后镇', region: '新西兰 · 南岛', lat: -45.0312, lng: 168.6626, aliases: ['queenstown', 'new zealand'] },
];

export const BUILTIN_PLACE_GAZETTEER: readonly PlaceCandidate[] = BUILTIN_PLACE_SEEDS.map(
  ({ name, region, lat, lng }) => ({
    name,
    region,
    lat,
    lng,
    source: 'offline' as const,
  }),
);

const ALIAS_LOOKUP = new Map<string, readonly string[]>(
  BUILTIN_PLACE_SEEDS.filter((seed) => seed.aliases && seed.aliases.length > 0).map((seed) => [
    seed.name.toLowerCase(),
    seed.aliases!.map((alias) => alias.toLowerCase()),
  ]),
);

function normalizePlaceName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/(?:特别行政区|自治州|自治区|市|省|县|区)$/u, '');
}

function anchorRoleRegion(role: string): string {
  const normalized = role.trim().toLowerCase();
  if (normalized === 'capital') return '首都 / 首府';
  if (normalized === 'province') return '省级行政区';
  if (normalized === 'landmark' || normalized === 'scenic') return '地标';
  if (normalized === 'city') return '城市';
  return '';
}

function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

function mergeOfflinePool(basemapAnchors?: readonly BasemapPlaceAnchor[]): PlaceCandidate[] {
  const pool: PlaceCandidate[] = [...BUILTIN_PLACE_GAZETTEER];
  if (!basemapAnchors || basemapAnchors.length === 0) {
    return pool;
  }

  for (const anchor of basemapAnchors) {
    const cleanName = typeof anchor.name === 'string' ? anchor.name.trim() : '';
    if (!cleanName || !isValidLatLng(anchor.lat, anchor.lng)) continue;

    const normAnchor = normalizePlaceName(cleanName);
    const duplicate = pool.some((existing) => {
      const normExisting = normalizePlaceName(existing.name);
      if (normExisting === normAnchor) return true;
      const distKm = haversineKm(existing, anchor);
      if (distKm < 15 && (normExisting.includes(normAnchor) || normAnchor.includes(normExisting))) {
        return true;
      }
      return distKm < 3;
    });

    if (!duplicate) {
      pool.push({
        name: cleanName,
        region: anchorRoleRegion(anchor.role),
        lat: Number(anchor.lat.toFixed(5)),
        lng: Number(anchor.lng.toFixed(5)),
        source: 'offline',
      });
    }
  }

  return pool;
}

function scoreCandidate(candidate: PlaceCandidate, queryLower: string, tokens: readonly string[]): number {
  const nameLower = candidate.name.toLowerCase();
  const normName = normalizePlaceName(candidate.name);
  const regionLower = candidate.region.toLowerCase();
  const aliases = ALIAS_LOOKUP.get(nameLower) ?? [];

  if (nameLower === queryLower || normName === queryLower) return 100;
  if (nameLower.startsWith(queryLower) || normName.startsWith(queryLower)) return 84;
  if (aliases.some((alias) => alias === queryLower)) return 76;
  if (aliases.some((alias) => alias.startsWith(queryLower))) return 68;
  if (nameLower.includes(queryLower)) return 62;
  if (aliases.some((alias) => alias.includes(queryLower))) return 54;

  if (tokens.length > 1) {
    const haystack = `${nameLower} ${regionLower} ${aliases.join(' ')}`;
    if (tokens.every((token) => haystack.includes(token))) {
      return 50;
    }
  }

  if (regionLower === queryLower || regionLower.startsWith(queryLower)) return 42;
  if (regionLower.includes(queryLower)) return 28;
  return 0;
}

/**
 * Searches the built-in offline gazetteer plus optional basemap place anchors,
 * ranking exact/prefix name matches first and deduplicating nearby duplicates.
 */
export function searchOfflinePlaces(
  query: string,
  basemapAnchors?: readonly BasemapPlaceAnchor[],
  limit = 8,
): PlaceCandidate[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const maxResults = Math.max(1, Math.floor(limit));
  const queryLower = trimmed.toLowerCase();
  const tokens = queryLower.split(/\s+/).filter(Boolean);
  const pool = mergeOfflinePool(basemapAnchors);

  const scored: Array<{ place: PlaceCandidate; score: number; order: number }> = [];
  for (let i = 0; i < pool.length; i += 1) {
    const place = pool[i]!;
    const score = scoreCandidate(place, queryLower, tokens);
    if (score > 0) {
      scored.push({ place, score, order: i });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.place.region.length > 0) - Number(a.place.region.length > 0) ||
      a.place.name.length - b.place.name.length ||
      a.order - b.order,
  );

  return scored.slice(0, maxResults).map((entry) => entry.place);
}

/**
 * Finds the nearest offline gazetteer / basemap place within `maxDistanceKm` (default 80 km).
 */
export function findNearestPlace(
  lat: number,
  lng: number,
  basemapAnchors?: readonly BasemapPlaceAnchor[],
  maxDistanceKm = 80,
): { place: PlaceCandidate; distanceKm: number } | null {
  if (!isValidLatLng(lat, lng)) return null;
  if (typeof maxDistanceKm !== 'number' || !Number.isFinite(maxDistanceKm) || maxDistanceKm < 0) {
    return null;
  }

  const pool = mergeOfflinePool(basemapAnchors);
  let bestPlace: PlaceCandidate | null = null;
  let bestDistance = Infinity;

  for (const candidate of pool) {
    const dist = haversineKm({ lat, lng }, { lat: candidate.lat, lng: candidate.lng });
    if (dist < bestDistance) {
      bestDistance = dist;
      bestPlace = candidate;
    }
  }

  if (!bestPlace || bestDistance > maxDistanceKm) {
    return null;
  }

  return {
    place: bestPlace,
    distanceKm: Number(bestDistance.toFixed(2)),
  };
}
