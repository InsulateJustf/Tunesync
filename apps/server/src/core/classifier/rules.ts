import * as OpenCC from 'opencc-js';
import type {
  CanonicalTrack,
  TrackVersionType,
  VersionClassification,
  VersionPolicy,
} from '@tunesync/shared';

const convertHkToCn = OpenCC.Converter({ from: 'hk', to: 'cn' });
const convertTwToCn = OpenCC.Converter({ from: 'tw', to: 'cn' });

export function toSimplifiedChinese(text: string): string {
  if (!/[\u3400-\u9fff]/.test(text)) return text;
  // Normalize HK & TW traditional variants + common lyric & Japanese Shinjitai kanji variants
  return convertTwToCn(convertHkToCn(text))
    .replace(/妳/g, '你')
    .replace(/隠/g, '隐')
    .replace(/廣/g, '广')
    .replace(/桜/g, '樱')
    .replace(/駅/g, '站')
    .replace(/剣/g, '剑')
    .replace(/悪/g, '恶')
    .replace(/黒/g, '黑')
    .replace(/竜/g, '龙')
    .replace(/涙/g, '泪')
    .replace(/恋/g, '恋');
}

// Known songs whose actual title contains "Live" so we never misclassify them
const LIVE_TITLE_FALSE_POSITIVES = [
  /\blive\s+forever\b/i,
  /\blive\s+while\s+we'?re\s+young\b/i,
  /\blive\s+your\s+life\b/i,
  /\blive\s+and\s+let\s+die\b/i,
  /\blive\s+like\s+we'?re\s+dying\b/i,
  /\blive\s+to\s+tell\b/i,
  /\blive\s+my\s+life\b/i,
  /\blive\s+is\s+life\b/i,
  /\blong\s+live\b/i,
  /\bhow\s+do\s+i\s+live\b/i,
  /\bwhere\s+i\s+live\b/i,
  /\bi\s+live\b/i,
  /\bwe\s+live\b/i,
  /\bi\s+live\s+for\b/i,
];

const INSTRUMENTAL_PATTERNS = [
  /(?:伴奏|纯音乐|消音版?|卡拉\s*ok|\bktv\s*版)/i,
  /[\(（\[【\s\-–—|/／·•+＋](?:钢琴|八音盒|铃声)版?(?:[\)）\]】\s|/／·•+＋]|$)/i,
  /\b(?:instrumental|karaoke|off\s*vocal|backing\s*track|minus\s*one|piano\s*cover)\b/i,
  /\b(?:type|trap|hip-?hop|rap|drill|lo-?fi|r&b|boom\s*bap|free)(?:\s*\/\s*(?:trap|hip-?hop|rap|drill|lo-?fi|r&b))*\s+beats?\b/i,
];

const REMIX_PATTERNS = [
  /[\(（\[【\s\-–—|/／·•+＋](?:dj版|dj[^\s)）\]】]*版|电音版|咚鼓版|串烧|慢摇|加速版|降速版|降调[^\s)）\]】]*版|升调[^\s)）\]】]*版|(?:0\.\d+|1\.\d+)x\s*(?:版|降速|加速)?|remix)(?:[\)）\]】\s|/／·•+＋]|伴奏|$)/i,
  /\b(?:remix|bootleg|mashup|club\s*mix|extended\s*mix|radio\s*edit|sped\s*up|slowed|reverb|8d\s*audio)\b/i,
  /(?:0\.\d+|1\.\d+)x\s*(?:降速|加速)/i,
];

const ACOUSTIC_PATTERNS = [
  /[\(（\[【\s\-–—](?:不插电|木吉他版|原声版|acoustic|unplugged)(?:[\)）\]】\s]|$)/i,
  /\b(?:acoustic\s*version|mtv\s*unplugged)\b/i,
];

// Explicit live tags attached as suffix/brackets in title or subtitle
const TITLE_LIVE_PATTERNS = [
  /[\(（\[【][^\)）\]】]*(?:\blive\b|live版|现场|现场版|演唱会|音乐节|音乐会|巡演|巡回|迷笛|草莓音乐|麦田音乐|跨年晚会|打歌|直拍|music\s*festival|in\s*concert|world\s*tour|from\s+the\s+first\s+take|tiny\s*desk)[^\)）\]】]*[\)）\]】]/i,
  /[-–—]\s*(?:live(?:\s+(?:at|in|from|on|version|recording|session|\d{4}))?|from\s+the\s+first\s+take|tiny\s*desk|现场版?|演唱会|音乐节)/i,
  /\blive\s+(?:at|in|from|on|version|recording|session)\b/i,
  /(?:^|\s)live版$/i,
];

// Album or subtitle indicators strongly signaling a live performance or music variety show
const ALBUM_OR_SUBTITLE_LIVE_PATTERNS = [
  /(?:演唱会|巡回演唱会|世界巡回|巡演|音乐会|音乐节|迷笛|草莓音乐|麦田音乐|红馆|鸟巢|小巨蛋|工体|梅赛德斯|现场实录|live\s*in|live\s*at|concert|music\s*festival|world\s*tour|tiny\s*desk|the\s*first\s*take|in\s*concert)/i,
  /(?:我是歌手|歌手\s*20\d{2}|声生不息|乐队的夏天|中国好声音|天赐的声音|我们的歌|梦想的声音|蒙面唱将|时光音乐会|披荆斩棘|乘风破浪|跨年演唱会|跨年晚会|春晚|中秋晚会|音综)/i,
  /\blive\b/i,
];

const STUDIO_EXPLICIT_PATTERNS = [
  /\b(?:studio\s*version|original\s*version|remastered|album\s*version)\b/i,
  /(?:录音室版|原版|重制版)/,
];

const KANA_RE = /[\u3040-\u30ff]/;
const HANGUL_RE = /[\uac00-\ud7af]/;
const HAN_RE = /[\u3400-\u9fff]/;

function stripCrossScriptTranslationBrackets(text: string): string {
  let current = text.trim();
  // Repeatedly strip trailing cross-script translation parentheses added by QQ Music / NetEase, e.g.:
  // "うっせぇわ (吵死了)" -> "うっせぇわ"
  // "老人と海 (老人与海)" -> "老人と海"
  // "ツバメ (燕子)" -> "ツバメ"
  // "봄날 (春日)" -> "봄날"
  // "Let It Go (随它吧)" -> "Let It Go"
  // "我的秘密 (MySecret)" -> "我的秘密"
  for (let i = 0; i < 2; i++) {
    const m = current.match(/^(.+?)\s*[\(（\[【]([^\)）\]】]+)[\)）\]】]\s*$/);
    if (!m?.[1] || !m[2]) break;
    const main = m[1].trim();
    const paren = m[2].trim();
    if (!main || !paren) break;

    const mainHasKanaOrHangul = KANA_RE.test(main) || HANGUL_RE.test(main);
    const parenHasKanaOrHangul = KANA_RE.test(paren) || HANGUL_RE.test(paren);
    const mainHasHan = HAN_RE.test(main);
    const parenHasHan = HAN_RE.test(paren);
    const mainHasLatin = /[A-Za-z]/.test(main);
    const parenHasLatin = /[A-Za-z]/.test(paren);

    // 1. Japanese/Korean main title + Chinese or English translation in parens
    if (mainHasKanaOrHangul && !parenHasKanaOrHangul) {
      current = main;
      continue;
    }
    // 2. Pure Latin/English main title + Chinese/CJK translation in parens
    if (mainHasLatin && !mainHasHan && !mainHasKanaOrHangul && (parenHasHan || parenHasKanaOrHangul)) {
      current = main;
      continue;
    }
    // 3. Chinese main title + pure English/Latin translation in parens
    if (mainHasHan && !mainHasKanaOrHangul && parenHasLatin && !parenHasHan && !parenHasKanaOrHangul) {
      current = main;
      continue;
    }
    break;
  }
  return current;
}

export function cleanTrackTitle(title: string): string {
  const normalized = title.normalize('NFKC').trim();
  // Preserve authentic Japanese Kanji (e.g. 駆, 櫻, 廣) when title contains Kana so Apple Music/Spotify JP search stays exact
  let cleaned = KANA_RE.test(normalized) ? normalized : toSimplifiedChinese(normalized);
  // Remove bracketed annotations like (Live), (2013长江迷笛音乐节), (有歌第二季第二期), (电视剧《xxx》主题曲), [Remastered], (feat. xxx)
  cleaned = cleaned.replace(
    /[\(（\[【][^\)）\]】]*(?:live|现场|演唱会|音乐节|音乐会|迷笛|草莓|巡演|remix|dj|伴奏|纯音乐|feat\.?|ft\.?|remaster|ver\.?|version|版|插曲|主题曲|片尾曲|片头曲|ost|电视剧|电影|动画|综艺|acoustic|unplugged|explicit|clean|国语|粤语|theme\s*song|第[一二三四五六七八九十\d]+[季期]|\d{4})[^\)）\]】]*[\)）\]】]/gi,
    ' ',
  );
  // Remove trailing " - Live ...", " - 2013 Remaster", " - Remastered ...", " - From ...", " - 国语", or bare trailing " Live"
  cleaned = cleaned.replace(
    /\s*[-–—]\s*(?:(?:\d{4}\s+)?(?:remaster|deluxe|anniversary)|live|from\s+|acoustic|unplugged|radio\s*edit|single\s*version|album\s*version|现场|演唱会|国语|粤语).*$/i,
    '',
  );
  if (!LIVE_TITLE_FALSE_POSITIVES.some((re) => re.test(cleaned))) {
    cleaned = cleaned.replace(/\s+(?:live|现场版?)$/i, '');
  }
  cleaned = stripCrossScriptTranslationBrackets(cleaned.replace(/\s+/g, ' ').trim());
  return cleaned.replace(/\s+/g, ' ').trim() || title.trim();
}

export function normalizeComparable(text: string): string {
  return toSimplifiedChinese(text.normalize('NFKC'))
    .toLowerCase()
    .replace(/['’`"“”.,!?;:()\[\]{}（）【】《》\-–—_/\\·•~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract bilingual title variants, e.g.:
 * "晴天 (Sunny Day)" -> ["晴天", "Sunny Day", "晴天 (Sunny Day)"]
 * "うっせぇわ (吵死了)" -> ["うっせぇわ", "吵死了", "うっせぇわ (吵死了)"]
 * "失蹤 - Missing"   -> ["失蹤 - Missing", "失蹤", "Missing"]
 */
export function extractTitleVariants(title: string): string[] {
  const cleaned = cleanTrackTitle(title);
  const raw = title.normalize('NFKC').trim();
  const variants = new Set<string>([cleaned, raw]);

  // Extract parenthetical bilingual subtitle from both raw & cleaned forms so translations remain available as fallback
  for (const candidate of [raw, cleaned]) {
    const parenMatch = candidate.match(/^(.+?)\s*[\(（\[【]([^\)）\]】]+)[\)）\]】]\s*$/);
    if (parenMatch?.[1] && parenMatch[2]) {
      const main = cleanTrackTitle(parenMatch[1].trim());
      const sub = parenMatch[2].trim();
      if (main) variants.add(main);
      if (sub && !/^(?:live|现场|feat\.?|ft\.?|remaster|ost|伴奏|纯音乐|remix|dj)/i.test(sub)) {
        variants.add(sub);
      }
    }
  }

  // Split dash / slash bilingual separator: "失蹤 - Missing" or "夜曲 / Nocturne"
  const sepParts = cleaned.split(/\s*(?:[-–—|/／])\s*/).filter((p) => p.trim().length > 0);
  if (sepParts.length >= 2) {
    for (const part of sepParts) {
      variants.add(part.trim());
    }
  }

  return [...variants].filter(Boolean);
}

export function classifyTrackByRules(track: CanonicalTrack): VersionClassification {
  const title = track.title.normalize('NFKC');
  const subtitle = (track.subtitle ?? '').normalize('NFKC');
  const album = (track.album ?? '').normalize('NFKC');
  const titleAndSub = `${title} ${subtitle}`.trim();
  const fullText = `${title} ${subtitle} ${album}`.trim();

  // 1. Instrumental / Karaoke
  if (INSTRUMENTAL_PATTERNS.some((re) => re.test(titleAndSub))) {
    return {
      versionType: 'INSTRUMENTAL',
      confidence: 0.94,
      source: 'RULE',
      reason: '标题/副标题命中伴奏或纯音乐特征',
    };
  }

  // 2. Remix / DJ
  if (REMIX_PATTERNS.some((re) => re.test(titleAndSub))) {
    return {
      versionType: 'REMIX',
      confidence: 0.92,
      source: 'RULE',
      reason: '标题/副标题命中 Remix / DJ / 加速变调特征',
    };
  }

  // 3. Explicit Live in title or subtitle (with false-positive guard)
  const isFalsePositiveTitle = LIVE_TITLE_FALSE_POSITIVES.some((re) => re.test(title));
  if (
    TITLE_LIVE_PATTERNS.some((re) => re.test(titleAndSub)) ||
    (!isFalsePositiveTitle && /\blive$/i.test(titleAndSub))
  ) {
    return {
      versionType: 'LIVE',
      confidence: 0.95,
      source: 'RULE',
      reason: '标题或副标题包含明确的 Live / 现场标注',
    };
  }

  // 4. Live in album or subtitle (concert / variety show)
  if (
    (subtitle && ALBUM_OR_SUBTITLE_LIVE_PATTERNS.some((re) => re.test(subtitle))) ||
    (album && ALBUM_OR_SUBTITLE_LIVE_PATTERNS.some((re) => re.test(album)))
  ) {
    return {
      versionType: 'LIVE',
      confidence: 0.88,
      source: 'RULE',
      reason: '专辑名或副标题命中演唱会/音乐节/音综现场特征',
    };
  }

  // 5. Acoustic / Unplugged (distinct from arena live, though often studio-acoustic)
  if (ACOUSTIC_PATTERNS.some((re) => re.test(titleAndSub))) {
    return {
      versionType: 'ACOUSTIC',
      confidence: 0.86,
      source: 'RULE',
      reason: '标题/副标题命中不插电/原声木吉他版本',
    };
  }

  // 6. Explicit Studio or Remastered
  if (STUDIO_EXPLICIT_PATTERNS.some((re) => re.test(fullText))) {
    return {
      versionType: 'STUDIO',
      confidence: 0.9,
      source: 'RULE',
      reason: '命中录音室版/重制原版标注',
    };
  }

  // 7. Default Studio heuristic (no live/remix/instrumental cues)
  return {
    versionType: 'STUDIO',
    confidence: isFalsePositiveTitle ? 0.82 : 0.76,
    source: 'RULE',
    reason: isFalsePositiveTitle
      ? '歌名本身含 Live 词汇，无现场专辑特征，判定为录音室版'
      : '无现场/混音/伴奏特征，默认归类为录音室版',
  };
}

export interface VersionDecision {
  desiredVersion: TrackVersionType | 'ANY';
  allowFallback: boolean;
  needsCrossVersion: boolean;
}

export function resolveVersionPolicy(
  policy: VersionPolicy,
  sourceVersion: TrackVersionType,
): VersionDecision {
  switch (policy) {
    case 'KEEP_ORIGINAL':
      return {
        desiredVersion: sourceVersion === 'UNKNOWN' ? 'ANY' : sourceVersion,
        allowFallback: true,
        needsCrossVersion: false,
      };
    case 'PREFER_STUDIO':
      return {
        desiredVersion: 'STUDIO',
        allowFallback: true,
        needsCrossVersion: sourceVersion !== 'STUDIO' && sourceVersion !== 'UNKNOWN',
      };
    case 'STRICT_STUDIO':
      return {
        desiredVersion: 'STUDIO',
        allowFallback: false,
        needsCrossVersion: sourceVersion !== 'STUDIO' && sourceVersion !== 'UNKNOWN',
      };
    case 'PREFER_LIVE':
      return {
        desiredVersion: 'LIVE',
        allowFallback: true,
        needsCrossVersion: sourceVersion !== 'LIVE',
      };
    case 'STRICT_LIVE':
      return {
        desiredVersion: 'LIVE',
        allowFallback: false,
        needsCrossVersion: sourceVersion !== 'LIVE',
      };
  }
}

const SPAM_TITLE_PATTERNS =
  /\bcover\b|cover\s+parody|\bparody\b|翻唱|翻自|改大调|改小调|治愈版|氛围版|降调[^\s)）\]】]*版|升调[^\s)）\]】]*版|emo版|吉他弹唱|弹唱版|烟嗓|网红翻唱|钢琴翻弹|八音盒|music\s*box|lullaby|8-?bit|tribute\s+to|made\s+famous\s+by|originally\s+performed\s+by|in\s+the\s+style\s+of|女生版|男生版|女声版|男声版|伤感版|抖音版|抖音热歌版/i;

const SPAM_ARTIST_PATTERNS =
  /karaoke|tribute\s*band|piano\s*tribute|piano\s*dreamland|acoustic\s*heartstrings|string\s*orchestra|lullaby\s*babies|8-?bit|ringtone|music\s*box|cover\s*version|prosound|hit\s*crew|翻唱|伴奏/i;

const MEDLEY_OR_MIXTAPE_PATTERNS =
  /(?:串烧|组曲|金曲联唱|联唱|\bmedley\b|\bmixtape\b|\bmegamix\b|\bmashup\b)/i;

/**
 * Returns true when a candidate is a multi-song medley or mixtape while the source is a single song,
 * e.g. "相见不如怀念 + 默 + 白天不懂夜的黑 + 征服 - Live" or "SKYCII MIXTAPE IN 广州".
 */
export function isMedleyOrMixtapeCandidate(
  source: CanonicalTrack,
  candidate: CanonicalTrack,
): boolean {
  const srcTitle = source.title.normalize('NFKC');
  const candTitle = candidate.title.normalize('NFKC');
  const srcText = toSimplifiedChinese(`${srcTitle} ${source.album ?? ''}`);
  const candText = toSimplifiedChinese(`${candTitle} ${candidate.album ?? ''}`);

  if (MEDLEY_OR_MIXTAPE_PATTERNS.test(candText) && !MEDLEY_OR_MIXTAPE_PATTERNS.test(srcText)) {
    return true;
  }

  if (!/[+＋]/.test(srcTitle) && /[+＋]/.test(candTitle)) {
    const mainCand = candTitle
      .replace(/\s*[\(（\[【][^\)）\]】]*[\)）\]】]\s*$/, '')
      .replace(/\s*[-–—]\s*(?:live|现场).*$/i, '');
    const segments = mainCand
      .split(/\s*[+＋]\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 1);
    if (segments.length >= 3) {
      return true;
    }
    if (
      segments.length === 2 &&
      segments[0]!.length >= 2 &&
      segments[1]!.length >= 2 &&
      source.durationMs &&
      candidate.durationMs &&
      (candidate.durationMs - source.durationMs) / 1000 >= 60
    ) {
      return true;
    }
  }

  return false;
}

export function isUnwantedSpamCandidate(
  source: CanonicalTrack,
  candidate: CanonicalTrack,
  candidateVersion: TrackVersionType,
): boolean {
  const sourceCls = classifyTrackByRules(source);
  const effectiveCandVersion =
    candidateVersion === 'INSTRUMENTAL' || candidateVersion === 'REMIX'
      ? candidateVersion
      : classifyTrackByRules(candidate).versionType;

  // Reject karaoke/instrumental/beat-packs unless source itself is instrumental
  if (effectiveCandVersion === 'INSTRUMENTAL' && sourceCls.versionType !== 'INSTRUMENTAL') {
    return true;
  }
  // Reject remix/DJ/sped-up/slowed unless source itself is remix
  if (effectiveCandVersion === 'REMIX' && sourceCls.versionType !== 'REMIX') {
    return true;
  }
  // Reject multi-song live medleys / mixtapes unless source itself is a medley / mixtape
  if (isMedleyOrMixtapeCandidate(source, candidate)) {
    return true;
  }
  const sourceText = toSimplifiedChinese(`${source.title} ${source.album ?? ''} ${source.artists.join(' ')}`);
  const candTitleAlbum = toSimplifiedChinese(`${candidate.title} ${candidate.album ?? ''}`);
  const candArtists = toSimplifiedChinese(candidate.artists.join(' '));

  // Reject explicit cover / parody / gender-swap / slowed-tiktok titles unless source itself carries them
  if (SPAM_TITLE_PATTERNS.test(candTitleAlbum) && !SPAM_TITLE_PATTERNS.test(sourceText)) {
    return true;
  }
  // Reject known cover-mill / karaoke / piano-tribute artist names unless source itself matches
  if (SPAM_ARTIST_PATTERNS.test(candArtists) && !SPAM_ARTIST_PATTERNS.test(sourceText)) {
    return true;
  }
  return false;
}
