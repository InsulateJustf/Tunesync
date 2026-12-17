import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  SUPPORTED_LOCALES,
  translateKey,
  type Locale,
  type TranslationKey,
  type TranslationParams,
} from '../locales';

export { SUPPORTED_LOCALES, type Locale, type TranslationKey, type TranslationParams };

export const LOCALE_STORAGE_KEY = 'tunesync:locale';

export type TranslateFn = (key: TranslationKey, params?: TranslationParams) => string;

export interface I18nContextValue {
  locale: Locale;
  isEn: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: TranslateFn;
}

function readStoredLocale(): Locale {
  try {
    if (typeof window !== 'undefined') {
      const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (stored === 'en-US' || stored === 'zh-CN') {
        return stored;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return 'zh-CN';
}

let activeLocale: Locale = readStoredLocale();

export function getActiveLocale(): Locale {
  return activeLocale;
}

function applyDocumentLang(locale: Locale): void {
  activeLocale = locale;
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
}

function makeTranslate(locale: Locale): TranslateFn {
  return (key: TranslationKey, params?: TranslationParams): string =>
    translateKey(locale, key, params);
}

const defaultI18nContext: I18nContextValue = {
  locale: 'zh-CN',
  isEn: false,
  setLocale: () => {},
  toggleLocale: () => {},
  t: makeTranslate('zh-CN'),
};

const I18nContext = createContext<I18nContextValue>(defaultI18nContext);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readStoredLocale);

  const setLocale = useCallback((next: Locale) => {
    applyDocumentLang(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
    setLocaleState(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'en-US' ? 'zh-CN' : 'en-US';
      applyDocumentLang(next);
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    applyDocumentLang(locale);
  }, [locale]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return;
      const next: Locale = event.newValue === 'en-US' ? 'en-US' : 'zh-CN';
      applyDocumentLang(next);
      setLocaleState(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const t = useMemo<TranslateFn>(() => makeTranslate(locale), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      isEn: locale === 'en-US',
      setLocale,
      toggleLocale,
      t,
    }),
    [locale, setLocale, toggleLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

function replaceFreeformChineseAiSegment(text: string): string {
  // Split by the standard " · " separator so nested AI Pick / AI Rejected free-form Chinese reasons
  // are cleanly replaced without breaking surrounding parentheses or neighboring metadata segments.
  return text
    .split(' · ')
    .map((part) => {
      if (!/[\u4e00-\u9fff]/.test(part)) return part;
      const aiRejIdx = part.indexOf('AI rejected all candidates:');
      if (aiRejIdx !== -1) {
        const prefix = part.slice(0, aiRejIdx);
        const tail = part.slice(aiRejIdx);
        const openBefore = (prefix.match(/\(/g) ?? []).length - (prefix.match(/\)/g) ?? []).length;
        const closingSuffix = openBefore > 0 && tail.endsWith(')') ? ')'.repeat(openBefore) : '';
        let replacement = 'AI rejected all candidates: no matching studio version found';
        if (/live|现场/i.test(tail)) {
          replacement = 'AI rejected all candidates: only Live or non-matching versions found';
        } else if (/翻唱|伴奏|混音|remix/i.test(tail)) {
          replacement = 'AI rejected all candidates: only cover/remix/instrumental versions found';
        }
        return `${prefix}${replacement}${closingSuffix}`;
      }
      const aiPickIdx = part.indexOf('AI Pick:');
      if (aiPickIdx !== -1) {
        const prefix = part.slice(0, aiPickIdx);
        const tail = part.slice(aiPickIdx);
        const openBefore = (prefix.match(/\(/g) ?? []).length - (prefix.match(/\)/g) ?? []).length;
        const closingSuffix = openBefore > 0 && tail.endsWith(')') ? ')'.repeat(openBefore) : '';
        return `${prefix}AI Pick: best matching candidate selected${closingSuffix}`;
      }
      return part;
    })
    .join(' · ');
}

/**
 * Translates structured Chinese backend match/classification notes into clean English
 * when `isEn` is true, covering both live responses and historical SQLite records.
 */
export function localizeMatchReason(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  let text = raw;

  // High-level sentence & prefix templates
  text = text
    .replace(
      /目标平台未检索到相关曲目（可能因版权缺失或中英文艺名差异过大）/g,
      'No tracks found on target platform (possible missing copyright or localized artist mismatch)',
    )
    .replace(
      /目标平台候选结果均为伴奏\/混音\/翻唱，已过滤/g,
      'All target candidates were instrumental/remix/cover versions and filtered out',
    )
    .replace(
      /未找到满足画质\/音质标准的视频，已跳过低清来源[（(]/g,
      'No video met quality threshold; skipped low-res source (',
    )
    .replace(/未找到符合条件的视频，已过滤[（(]/g, 'No qualifying video found; filtered (')
    .replace(
      /画质\/音质过低\s*\(([^)]+)\)[，,]\s*低于最低标准\s*(1080P|720P)/g,
      'Quality too low ($1), below $2 minimum',
    )
    .replace(
      /非高清低清视频[（(]无 HD\/4K 标识[）)][，,]\s*低于最低标准\s*1080P/g,
      'Low-res video (no HD/4K badge), below 1080P minimum',
    )
    .replace(
      /非高清低清视频[（(]无 HD 标识[）)][，,]\s*低于最低标准\s*720P/g,
      'Low-res video (no HD badge), below 720P minimum',
    )
    .replace(
      /视频时长偏差过大\s*\(([^ ]+)\s+vs\s+原曲\s+([^，,]+)[，,]\s*相差\s*([+-]?\d+)\s*秒[，,]\s*([^）)]+)\)/g,
      'Duration mismatch ($1 vs original $2, $3s, $4)',
    )
    .replace(/疑似夹杂剧情\/其他片段或合集/g, 'suspected storyline/extra clips or compilation')
    .replace(/疑似剪辑\/切片\/非完整版/g, 'suspected short clip/incomplete edit')
    .replace(/偏好创作者\s*#(\d+)\s*命中[：:]\s*/g, 'Preferred creator #$1: ')
    .replace(/命中屏蔽 UP 主\/频道黑名单[：:]\s*/g, 'Blocked creator: ')
    .replace(/未命中指定偏好 UP 主\/频道白名单/g, 'Not in preferred creator whitelist')
    .replace(/歌手本人官方号/g, "Artist's official channel")
    .replace(/官方版权方\/认证频道/g, 'Official label / verified channel')
    .replace(/官号原版MV优先/g, 'Official MV priority')
    .replace(/官号原版音源优先/g, 'Official studio audio priority')
    .replace(/官号现场优先/g, 'Official live priority')
    .replace(/千万级高播优质源/g, '10M+ views authoritative upload')
    .replace(/百万级高播优质源/g, '1M+ views authoritative upload')
    .replace(/高播优质源/g, 'High-view authoritative upload')
    .replace(/疑似粉丝剪辑\/标题党/g, 'Suspected fan clip / clickbait')
    .replace(/翻唱\/演奏分区/g, 'Cover / instrumental zone')
    .replace(/视频标题\/标签命中现场演出特征/g, 'Video title/tags indicate live performance')
    .replace(/多P合集\((\d+)P\)/g, 'Multi-part ($1P)')
    .replace(/MV含较长前奏\/尾声\(([+-]?\d+)秒\)/g, 'Extended MV intro/outro ($1s)')
    .replace(/高音质\/官方音源/g, 'Hi-Res / official audio')
    .replace(/音箱\/录音棚再收音降权/g, 'Demoted speaker/studio re-recording')
    .replace(/现场版与纯享偏好不符/g, 'Live version mismatches studio preference')
    .replace(/疑似翻唱\/二创\/教学/g, 'Suspected cover / remix / tutorial')
    .replace(/官方MV兼容命中/g, 'Official MV compatible match')
    .replace(/官方MV命中/g, 'Official MV match')
    .replace(/Live现场命中/g, 'Live performance match')
    .replace(/疑似非歌曲视频/g, 'Suspected non-music video')
    .replace(/目标平台未找到匹配曲目/g, 'No matching track found on target platform')
    .replace(
      /目标歌单中已存在该曲目，跳过重复搜索与写入/g,
      'Already in target playlist; skipped duplicate search and write',
    )
    .replace(/目标歌单中已存在该曲目/g, 'Already in target playlist')
    .replace(/匹配结果已存在于目标歌单中/g, 'Matched track already exists in target playlist')
    .replace(/目标歌单中已存在匹配曲目（/g, 'Matched track already in target playlist (')
    .replace(
      /曾已同步，但目标歌单中已不存在[（(]可能已在目标端删除[）)]/g,
      'Previously synced, but missing in target playlist (possibly deleted)',
    )
    .replace(/待同步的新增曲目/g, 'New track pending sync')
    .replace(
      /源歌单已删除[（(]镜像\/双向模式下下次同步将移除[）)]/g,
      'Deleted from source (will be removed on next mirror/bidirectional sync)',
    )
    .replace(/目标歌单独有\s*\/\s*新增曲目/g, 'Target-only / newly added track')
    .replace(
      /标题与歌手高度一致[（(]标题\s*(\d+)%\s*\/\s*歌手\s*(\d+)%[）)]/g,
      'Title & artist match (Title $1% / Artist $2%)',
    )
    .replace(
      /标题一致且中英歌手对应[（(]时长差\s*([0-9.]+)\s*秒[）)]/g,
      'Title matched with localized artist (diff $1s)',
    )
    .replace(/标题一致且中英歌手对应/g, 'Title matched with localized artist')
    .replace(
      /最高候选匹配度过低\s*\((\d+)%\)，疑似无版权或译名差异过大/g,
      'Top candidate score too low ($1%), possible missing copyright or naming mismatch',
    )
    .replace(
      /最高候选匹配度过低\s*\((\d+)%\)，未自动选中/g,
      'Top candidate score too low ($1%), not auto-selected',
    )
    .replace(
      /匹配置信度中等\s*\((\d+)%\)，建议人工确认（/g,
      'Medium match confidence ($1%), manual review recommended (',
    )
    .replace(
      /匹配度中等\s*\((\d+)%\)，建议人工确认版本/g,
      'Medium match score ($1%), manual version check recommended',
    )
    .replace(
      /未找到\s*([A-Z_]+)\s*版本，已降级匹配为\s*([A-Z_]+)（/g,
      'No $1 version found; downgraded to $2 (',
    )
    .replace(
      /严格模式要求\s*([A-Z_]+)，但最佳候选为\s*([A-Z_]+)（/g,
      'Strict mode requires $1, but best candidate is $2 (',
    )
    .replace(
      /AI 候选「([^」]+)」与源曲目「([^」]+)」歌名明显不同，已拦截防误匹配/g,
      'AI candidate "$1" differs clearly from source "$2"; blocked to prevent mismatch',
    )
    .replace(
      /AI 候选「([^」]+)」与源曲目歌名明显不同，已拦截防误匹配/g,
      'AI candidate "$1" differs clearly from source title; blocked to prevent mismatch',
    )
    .replace(
      /AI 候选「([^」]+)」为伴奏\/翻唱\/混音版本，已拦截防误匹配/g,
      'AI candidate "$1" is an instrumental/cover/remix version; blocked to prevent mismatch',
    )
    .replace(
      /防偏差拦截[：:]\s*命中已屏蔽山寨\/翻唱歌手[（(](.+?)[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: artist is on the knockoff/cover blocklist ($1); moved to review',
    )
    .replace(
      /防偏差拦截[：:]\s*疑似山寨\/翻唱歌手[（(](.+?)[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: suspected knockoff/cover artist ($1); moved to review',
    )
    .replace(
      /防偏差拦截[：:]\s*合唱变独唱[（(]缺失主唱[：:]\s*(.+?)[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: duet downgraded to solo (missing lead artist: $1); moved to review',
    )
    .replace(
      /防偏差拦截[：:]\s*歌手不一致[（(]源曲[：:]\s*(.+?)[，,]\s*候选[：:]\s*(.+?)[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: artist mismatch (source: $1, candidate: $2); moved to review',
    )
    .replace(
      /防偏差拦截[：:]\s*歌名明显不符[（(]源曲[：:]\s*(.+?)[，,]\s*候选[：:]\s*(.+?)[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: mutually exclusive titles (source: $1, candidate: $2); moved to review',
    )
    .replace(/合唱缺主唱\(([^)]+)\)/g, 'Duet missing lead artist ($1)')
    .replace(
      /防偏差拦截[：:]\s*时长与源曲偏差过大[（(]相差\s*(\d+)\s*秒[）)][，,]\s*已转入待审核/g,
      'Mismatch guard blocked auto-sync: duration differs by $1s; moved to review',
    )
    .replace(/命中山寨\/翻唱歌手黑名单\(([^)]+)\)/g, 'Blocked knockoff/cover artist ($1)')
    .replace(/疑似同音山寨\/翻唱歌手\(([^)]+)\)/g, 'Suspected homophone knockoff artist ($1)')
    .replace(/疑似增减字山寨\/翻唱歌手\(([^)]+)\)/g, 'Suspected extra/missing-char knockoff artist ($1)')
    .replace(/疑似形近\/差一字翻唱歌手\(([^)]+)\)/g, 'Suspected lookalike cover artist ($1)')
    .replace(/疑似标点仿冒歌手\(([^)]+)\)/g, 'Suspected punctuation-impersonator artist ($1)')
    .replace(
      /同歌手不同曲目[（(]标题\s*(\d+)%\s*\/\s*歌手\s*(\d+)%[）)]/g,
      'Different song by same artist (Title $1% / Artist $2%)',
    )
    .replace(
      /歌名不符[（(]标题\s*(\d+)%\s*\/\s*歌手\s*(\d+)%[）)]/g,
      'Title mismatch (Title $1% / Artist $2%)',
    )
    .replace(/专辑吻合/g, 'Album match')
    .replace(/发行年一致/g, 'Release year match')
    .replace(/按版本优先级顺位命中\s*([A-Z_]+)（/g, 'Matched via ranked version fallback $1 (')
    .replace(/顺位降级匹配为\s*([A-Z_]+)（/g, 'Ranked fallback matched $1 (')
    .replace(/已按顺位降级匹配为\s*([A-Z_]+)（/g, 'Matched by ranked fallback $1 (')
    .replace(/已将「([^」]+)」加入翻唱\/山寨歌手黑名单并忽略/g, 'Blocked knockoff/cover artist "$1" and ignored')
    .replace(/候选均为山寨\/翻唱或被拒收，已自动归档/g, 'All candidates were knockoff/cover or rejected; auto-archived')
    .replace(/目标平台无版权或无有效候选，已自动归档/g, 'No copyright or valid candidates on target platform; auto-archived')
    .replace(/已按版本顺位降级写入目标歌单，自动关闭历史降级提醒/g, 'Already synced via ranked version fallback; auto-closed legacy notice')
    .replace(/高置信度且通过防偏差校验/g, 'High confidence and passed anti-mismatch guard')
    .replace(/AI 批量复审确认匹配/g, 'AI batch triage confirmed match')
    .replace(/AI 批量复审判定无有效匹配/g, 'AI batch triage rejected all candidates')
    .replace(/AI 批量复审建议保留人工决策/g, 'AI batch triage kept for manual review')
    .replace(/AI 认为候选均不匹配：请人工核对/g, 'AI rejected all candidates: manual review needed')
    .replace(/AI 认为候选均不匹配：/g, 'AI rejected all candidates: ')
    .replace(/AI 判定为翻唱\/伴奏/g, 'AI flagged as cover/instrumental')
    .replace(/AI 精选：/g, 'AI Pick: ')
    .replace(/差异对比转存至源歌单/g, 'Copied from diff to source playlist')
    .replace(/差异对比转存至目标歌单/g, 'Copied from diff to target playlist')
    .replace(/差异对比直接补回/g, 'Restored from diff')
    .replace(
      /人工审核确认[（(]歌单中已存在，跳过重复写入[）)]/g,
      'Manually approved (already in playlist, skipped duplicate write)',
    )
    .replace(/人工审核确认并写入/g, 'Manually approved and synced')
    .replace(/人工审核确认（已存在目标歌单）/g, 'Manually approved (already in target playlist)')
    .replace(/人工审核确认/g, 'Manually approved')
    .replace(
      /视频音乐库手动替换为更佳版本/g,
      'Manually replaced with a better version in Video Library',
    )
    .replace(/用户手动忽略/g, 'Manually ignored')
    .replace(/批量清空并忽略/g, 'Batch cleared and ignored')
    .replace(/同平台曲目 ID 重复（/g, 'Duplicate track ID on same platform (')
    .replace(/ISRC 编码一致（/g, 'Matching ISRC (')
    .replace(/ISRC\s*精[确准]命中/g, 'Exact ISRC match')
    .replace(/映射等价图已确认为同一曲目（/g, 'Matched via equivalence graph (')
    .replace(/跨源元数据一致（/g, 'Cross-source metadata match (')
    // Metric fragments
    .replace(
      /疑似中英译名[（(]歌手\s*(\d+)%\s*\/\s*时长吻合[）)]/g,
      'Possible translated title (Artist $1% / Duration match)',
    )
    .replace(/疑似中英译名/g, 'Possible translated title')
    .replace(/时长吻合/g, 'Duration match')
    .replace(/标题\s*(\d+)%/g, 'Title $1%')
    .replace(/歌手\s*(\d+)%/g, 'Artist $1%')
    .replace(/疑似中英艺名差异/g, 'Possible localized artist name')
    .replace(/版本判定=([A-Z_]+)/g, 'Version=$1')
    .replace(/版本=([A-Z_]+)/g, 'Version=$1')
    .replace(/时长相近/g, 'Duration close')
    .replace(/时长差异较大/g, 'Duration differs')
    // Version classifier parenthetical explanations
    .replace(
      /无现场\/混音\/伴奏特征，默认归类为录音室版/g,
      'No live/remix/instrumental markers, classified as Studio',
    )
    .replace(
      /歌名本身含 Live 词汇，无现场专辑特征，判定为录音室版/g,
      'Title contains "Live" without live album markers, classified as Studio',
    )
    .replace(/标题\/副标题命中伴奏或纯音乐特征/g, 'Title/subtitle matches instrumental markers')
    .replace(
      /标题\/副标题命中 Remix \/ DJ \/ 加速变调特征/g,
      'Title/subtitle matches Remix/DJ/sped-up markers',
    )
    .replace(/标题或副标题包含明确的 Live \/ 现场标注/g, 'Title/subtitle contains explicit Live marker')
    .replace(
      /专辑名或副标题命中演唱会\/音乐节\/音综现场特征/g,
      'Album/subtitle matches concert/festival/live show markers',
    )
    .replace(
      /标题\/副标题命中不插电\/原声木吉他版本/g,
      'Title/subtitle matches acoustic/unplugged markers',
    )
    .replace(/命中录音室版\/重制原版标注/g, 'Matches studio/remastered original markers')
    .replace(/MusicBrainz 元数据判定/g, 'Classified via MusicBrainz metadata')
    // Common short AI pick / reject reasons
    .replace(/中文歌名匹配，且为录音室原版/g, 'Chinese title matched, original studio version')
    .replace(/歌名与歌手一致，且为录音室原版/g, 'Title & artist match, original studio version')
    .replace(/歌名匹配且为录音室原版/g, 'Title matched, original studio version')
    .replace(/简短中文理由/g, 'Best candidate selected by AI')
    // Normalize full-width parentheses/punctuation left over after substitutions
    .replace(/（/g, '(')
    .replace(/）/g, ')');

  // Replace any remaining free-form Chinese LLM reason fragments (both top-level and nested inside parentheses)
  if (/[\u4e00-\u9fff]/.test(text)) {
    text = replaceFreeformChineseAiSegment(text);
  }

  return text;
}

/**
 * Localizes backend Library Audit summaries and track warning flags when `isEn` is true.
 */
export function localizeAuditMessage(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  return raw
    .replace(
      /同一歌单中存在\s*(\d+)\s*首重复曲目/g,
      '$1 duplicate tracks in the same playlist',
    )
    .replace(
      /同一歌单中存在\s*(\d+)\s*首相似\s*\/\s*多版本曲目/g,
      '$1 similar / alternate versions in the same playlist',
    )
    .replace(
      /歌手不一致[（(]源曲[：:]\s*(.+?)[，,]\s*当前[：:]\s*(.+?)[）)]/g,
      'Artist mismatch (source: $1, current: $2)',
    )
    .replace(
      /合唱阵容缺失[（(]源曲为合唱[，,]\s*当前缺少[：:]\s*(.+?)[）)]/g,
      'Missing duet artist (source is a duet; missing: $1)',
    )
    .replace(
      /源曲为录音室版[，,]\s*当前同步为伴奏\/混音版/g,
      'Source is Studio; synced target is Instrumental/Remix',
    )
    .replace(
      /时长与源曲偏差过大[（(]相差\s*(\d+)\s*秒[）)]/g,
      'Duration differs significantly from source (diff $1s)',
    )
    .replace(/疑似翻唱版本/g, 'Suspected cover version')
    .replace(/疑似伴奏\s*\/\s*卡拉OK/g, 'Suspected instrumental / karaoke')
    .replace(/疑似器乐\/改编版本/g, 'Suspected instrumental / arrangement')
    .replace(/疑似变速\s*\/\s*DJ\s*\/\s*混剪版/g, 'Suspected sped-up / DJ / mashup')
    .replace(/歌手名疑似翻唱\/伴奏发行方/g, 'Artist name looks like cover/karaoke label')
    .replace(/重复曲目副本/g, 'Duplicate track copy')
    .replace(/同曲不同版本/g, 'Alternate version of same song')
    .replace(/（/g, '(')
    .replace(/）/g, ')');
}

/**
 * Localizes backend account health messages stored in SQLite into clean English when `isEn` is true.
 */
export function localizeHealthMessage(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  return raw
    .replace(/已连接\s*Tidal\s*账号\s*[:：]\s*/g, 'Connected Tidal: ')
    .replace(/已连接\s*Qobuz\s*账号\s*[:：]\s*/g, 'Connected Qobuz: ')
    .replace(/已连接\s*Deezer（ARL 会话）\s*[:：]\s*/g, 'Connected Deezer (ARL): ')
    .replace(/已连接\s*Deezer\s*账号\s*[:：]\s*/g, 'Connected Deezer: ')
    .replace(/已连接\s*Navidrome\s*[:：]?\s*/g, 'Connected Navidrome: ')
    .replace(/已连接\s*Jellyfin\s*[:：]?\s*/g, 'Connected Jellyfin: ')
    .replace(/已连接\s*Plex\s*[:：]?\s*/g, 'Connected Plex: ')
    .replace(/已登录\s*Bilibili\s*[:：]\s*/g, 'Signed in to Bilibili: ')
    .replace(
      /已登录[（(]([^）)]+)[）)][，,]\s*缺少\s*bili_jct[，,]\s*写入可能受限/g,
      'Signed in ($1), missing bili_jct (write may be restricted)',
    )
    .replace(
      /公开模式可用[（(]仅支持读取公开收藏夹与搜索[）)]/g,
      'Public mode active (read public folders & search only)',
    )
    .replace(
      /公开播放列表只读模式[（(]如需写入稍后观看\/自建列表请使用\s*Cookie\s*模式[）)]/g,
      'Public read-only mode (use Cookie mode to write Watch Later / playlists)',
    )
    .replace(
      /Cookie 有效[：:]\s*已登录\s*(.+?)[（(]支持稍后观看与自建播放列表读写[）)]/g,
      'Cookie valid: signed in as $1 (Watch Later & playlists)',
    )
    .replace(
      /OAuth 2\.0 已连接[：:]\s*(.+?)[（(]自动续期免 Cookie[，,]搜索走免登 0 配额[）)]/g,
      'OAuth 2.0 connected: $1 (auto-refresh, zero search quota)',
    )
    .replace(
      /尚未完成 Google OAuth 2\.0 授权[，,]请点击「前往 Google 授权」/g,
      'Pending Google OAuth 2.0 authorization. Click Re-authorize to continue.',
    )
    .replace(
      /缺少 Google OAuth Client ID[，,]请先编辑账号补全配置/g,
      'Missing Google OAuth Client ID. Update credentials to configure.',
    )
    .replace(
      /Bilibili Cookie 未登录或已过期[，,]\s*请重新复制浏览器 Cookie/g,
      'Bilibili Cookie signed out or expired; please copy Cookie again',
    )
    .replace(
      /YouTube Cookie 已失效或未登录[，,]\s*请重新复制 Cookie \/ cURL/g,
      'YouTube Cookie expired or signed out; please copy Cookie / cURL again',
    )
    .replace(/已授权[:：]\s*/g, 'Authorized: ')
    .replace(/Web Token 有效/g, 'Web Token valid')
    .replace(
      /Cookie 有效[:：]\s*已登录\s*(.+?)[（(]支持读写自建歌单与[“"]喜欢的音乐[”"][）)]/g,
      'Cookie valid: signed in as $1 (playlists & Liked Music)',
    )
    .replace(/Cookie 有效/g, 'Cookie valid')
    .replace(/公开歌单模式（仅读取 \+ 免费 ISRC 查询）/g, 'Public playlist mode (read-only + free ISRC)')
    .replace(/公开歌单模式（免登只读）/g, 'Public playlist mode (read-only)')
    .replace(/公开歌单模式/g, 'Public playlist mode')
    .replace(
      /已创建，请点击按钮完成\s*(Tidal|Spotify)\s*OAuth(?:\s*PKCE)?\s*授权/g,
      'Created; click Re-authorize to complete $1 OAuth',
    )
    .replace(/可读取\s*(\d+)\s*个自建歌单/g, '$1 playlists accessible')
    .replace(/(\d+)\s*个歌单/g, '$1 playlists')
    .replace(/区域[:：]?\s*中国大陆/g, 'Region: Mainland China')
    .replace(/区域[:：]?\s*香港/g, 'Region: Hong Kong')
    .replace(/区域[:：]?\s*台湾/g, 'Region: Taiwan')
    .replace(/区域[:：]?\s*美国/g, 'Region: United States')
    .replace(/区域[:：]?\s*日本/g, 'Region: Japan')
    .replace(/区域[:：]?\s*英国/g, 'Region: United Kingdom')
    .replace(/区域[:：]?\s*新加坡/g, 'Region: Singapore')
    .replace(/区域[:：]?\s*韩国/g, 'Region: South Korea')
    .replace(/区域[:：]?\s*未知/g, 'Region: Unknown')
    .replace(/区域[:：]?\s*/g, 'Region: ')
    .replace(/访问凭证无效或已过期/g, 'Credentials invalid or expired')
    .replace(/访问凭证无效/g, 'Invalid credentials')
    .replace(/凭证已过期/g, 'Credentials expired')
    .replace(/触发限流/g, 'Rate limited')
    .replace(/校验失败[:：]\s*/g, 'Verification failed: ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ', ');
}

/**
 * Localizes backend dead-track detail notes into English when `isEn` is true.
 */
export function localizeDeadDetail(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  return raw
    .replace(/Spotify 当前地区不可播放/g, 'Unavailable in current region on Spotify')
    .replace(
      /Apple Music 资料库曲目缺少播放参数\s*\(playParams 缺失\)/g,
      'Apple Music library track missing playParams',
    )
    .replace(/网易云音乐无版权/g, 'No copyright on NetEase Cloud Music')
    .replace(/网易云音乐歌曲下架或变灰/g, 'Track removed or grayed out on NetEase Cloud Music')
    .replace(/QQ 音乐当前不可播放/g, 'Unavailable on QQ Music')
    .replace(/QQ 音乐无版权/g, 'No copyright on QQ Music')
    .replace(/Deezer 当前地区不可播放/g, 'Unavailable in current region on Deezer')
    .replace(/Tidal 当前地区不可播放/g, 'Unavailable in current region on Tidal')
    .replace(/Qobuz 不可流式播放/g, 'Not streamable on Qobuz')
    .replace(/YouTube Music 视频不可播放/g, 'Unavailable on YouTube Music')
    .replace(/（/g, '(')
    .replace(/）/g, ')');
}

/**
 * Localizes backend sync run error/status messages into English when `isEn` is true.
 */
export function localizeRunError(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  return raw
    .replace(
      /服务重启导致该次同步中断，剩余曲目将在下次同步自动续传/g,
      'Sync interrupted by server restart; remaining tracks will resume on next sync',
    )
    .replace(
      /已完成本轮同步，其中\s*(\d+)\s*首因网络波动跳过（将在下次同步自动重试）/g,
      'Sync finished; $1 tracks skipped due to transient network errors (will retry next sync)',
    )
    .replace(
      /已先写入本批匹配成功的\s*(\d+)\s*首[；;]\s*/g,
      'Saved $1 matched tracks from this batch; ',
    )
    .replace(
      /已写入\s*(\d+)\s*首[；;]\s*写入阶段触发限流[（(](.+?)[）)][，,]\s*下次同步将继续/g,
      'Wrote $1 track(s); write stage rate limited ($2); will resume on next sync',
    )
    .replace(
      /已写入\s*(\d+)\s*首[；;]\s*尾批写入触发限流[（(](.+?)[）)][，,]\s*下次同步将继续/g,
      'Wrote $1 track(s); final write batch rate limited ($2); will resume on next sync',
    )
    .replace(
      /已实际写入\s*(\d+)\s*首[；;]\s*写入目标歌单失败[（(](.+?)[）)][，,]\s*已中止本轮同步以防继续空跑/g,
      'Wrote $1 track(s); target playlist write failed ($2); aborted run to prevent empty loop',
    )
    .replace(
      /已先写入\s*(\d+)\s*首[；;]\s*反向同步触发限流[（(](.+?)[）)][，,]\s*剩余曲目将在下次同步自动续传/g,
      'Wrote $1 track(s); reverse sync rate limited ($2); remaining tracks will resume next sync',
    )
    .replace(
      /反向同步连续\s*(\d+)\s*首网络失败[（(](.+?)[）)][，,]\s*已保存当前进度/g,
      'Reverse sync hit $1 consecutive network errors ($2); progress saved',
    )
    .replace(
      /已写入\s*(\d+)\s*首[；;]\s*反向写入触发限流[（(](.+?)[）)]/g,
      'Wrote $1 track(s); reverse write rate limited ($2)',
    )
    .replace(
      /连续\s*(\d+)\s*首曲目网络请求失败（/g,
      '$1 consecutive track requests failed (',
    )
    .replace(
      /[）)]，已保存本批写入的\s*(\d+)\s*首，剩余\s*(\d+)\s*首将在下次同步自动续传/g,
      '); saved $1 tracks from this batch; $2 remaining will resume next sync',
    )
    .replace(
      /已由用户手动停止[（(]已保存本批写入的\s*(\d+)\s*首[，,]\s*剩余\s*(\d+)\s*首将在下次同步继续[）)]/g,
      'Stopped by user (saved $1 tracks from this batch; $2 remaining will resume next sync)',
    )
    .replace(
      /已由用户手动停止[（(]已保存本批写入的\s*(\d+)\s*首[）)]/g,
      'Stopped by user (saved $1 tracks from this batch)',
    )
    // Bilibili & YouTube rate limit / WAF / auth messages inside run errors & live logs
    .replace(
      /([^\s；;]+(?:\s+[^\s；;]+)?)\s+连续\s*(\d+)\s*首搜索返回空结果[，,]\s*疑似触发静默风控[，,]\s*已撤回误判记录/g,
      '$1 returned 0 results for $2 consecutive searches (suspected silent WAF); rolled back false NOT_FOUND rows',
    )
    .replace(
      /Bilibili\s+触发静默风控\/人机校验\s*\(v_voucher\)[，,]\s*已进入\s*(\d+)\s*秒安全冷却[，,]\s*防止误判未找到/g,
      'Bilibili triggered silent WAF (v_voucher); cooling down $1s to prevent false NOT_FOUND',
    )
    .replace(
      /Bilibili\s+触发反爬\/限流\s*\(HTTP\s*(\d+)\)[，,]\s*需等待约\s*(\d+)\s*秒安全冷却/g,
      'Bilibili anti-bot rate limit (HTTP $1); cooling down ~$2s',
    )
    .replace(
      /Bilibili\s+写入触发限流\s*\(HTTP\s*(\d+)\)[，,]\s*需等待约\s*(\d+)\s*秒安全冷却/g,
      'Bilibili write rate limited (HTTP $1); cooling down ~$2s',
    )
    .replace(/Bilibili\s+写入触发限流\s*\(HTTP\s*(\d+)\)/g, 'Bilibili write rate limited (HTTP $1)')
    .replace(
      /Bilibili\s+搜索风控限流冷却中[，,]\s*请\s*(\d+)\s*秒后重试/g,
      'Bilibili search cooldown active; retry in $1s',
    )
    .replace(
      /Bilibili\s+写入限流冷却中[，,]\s*请\s*(\d+)\s*秒后重试/g,
      'Bilibili write cooldown active; retry in $1s',
    )
    .replace(
      /Bilibili\s+触发风控限流冷却[，,]\s*请\s*(\d+)\s*秒后重试/g,
      'Bilibili risk-control cooldown active; retry in $1s',
    )
    .replace(/Bilibili\s+请求过于频繁\s*\(([^)]+)\)/g, 'Bilibili rate limited ($1)')
    .replace(/Bilibili\s+写入限流\s*\(([^)]+)\)/g, 'Bilibili write rate limited ($1)')
    .replace(
      /Bilibili\s+登录凭证已过期[，,]\s*请更新 Cookie/g,
      'Bilibili session expired; please update Cookie',
    )
    .replace(
      /Bilibili\s+Cookie\s+或\s+bili_jct\s*\(CSRF\)\s*已失效[，,]\s*请重新导入/g,
      'Bilibili Cookie or bili_jct (CSRF) expired; please re-import',
    )
    .replace(
      /Bilibili\s+收藏夹或稍后再看已达容量上限\s*\(([^)]+)\)/g,
      'Bilibili folder or Watch Later reached capacity limit ($1)',
    )
    .replace(
      /YouTube\s+写入播放列表失败\s*\(([^)]+)\)[：:]\s*请确认该列表可编辑且\s*Cookie\s*有效/g,
      'YouTube playlist write failed ($1): verify playlist edit access and valid Cookie',
    )
    .replace(
      /YouTube\s+Cookie\s+已过期[（(]Google\s*检测到未登录状态[）)]。?建议在浏览器无痕窗口登录\s*www\.youtube\.com\s*复制\s*cURL\s*后直接关闭无痕窗口[（(]不要点退出登录[）)][，,]\s*并在「账号管理」更新凭证。?/g,
      'YouTube Cookie expired (Google detected signed-out session). Sign in via an Incognito window on www.youtube.com, copy cURL, close without signing out, and update credentials in Accounts.',
    )
    // Mirror / bidirectional circuit breakers and safety gates
    .replace(
      /本轮同步存在\s*(\d+)\s*首曲目匹配\/网络异常[，,]\s*为防误删存活曲目[，,]\s*已触发安全熔断并跳过镜像删除/g,
      '$1 track error(s) occurred this run; safety circuit breaker skipped mirror deletions',
    )
    .replace(
      /多源拉取存在告警[（(]([^）)]+)[）)][，,]\s*为防丢失该来源已同步曲目[，,]\s*已触发安全熔断并跳过镜像删除/g,
      'Multi-source fetch warning ($1); safety circuit breaker skipped mirror deletions',
    )
    .replace(
      /多源聚合中来源「([^」]+)」\(([^)]+)\)\s*本次拉取为空[，,]\s*为防接口异常误删该来源已同步曲目[，,]\s*已触发安全熔断并跳过镜像删除/g,
      'Multi-source playlist "$1" ($2) returned empty; safety circuit breaker skipped mirror deletions',
    )
    .replace(
      /待镜像移除\s*(\d+)\s*首[（(]超过已同步曲目\s*(\d+)%\s*安全阈值[）)][，,]\s*为防误删已暂停自动移除/g,
      'Paused mirror removal of $1 track(s) (exceeds $2% safety threshold)',
    )
    .replace(
      /目标平台[（(]([^）)]+)[）)]官方接口不支持删除歌单单曲[，,]\s*已跳过\s*(\d+)\s*首镜像移除/g,
      'Target platform ($1) API does not support track removal; skipped $2 mirror deletion(s)',
    )
    .replace(
      /源账号「([^」]+)」为(.+?)公开只读模式[，,]\s*无法执行反向[（(]B → A[）)]写入[，,]\s*请改用\s*Cookie\s*模式/g,
      'Source account "$1" ($2) is read-only; reverse (B → A) write requires Cookie mode',
    )
    .replace(/，平台要求等待约\s*(\d+)\s*分钟后再试/g, ', platform requires ~$1 min wait before retrying')
    .replace(/，平台要求等待约\s*(\d+)\s*秒/g, ', platform requires ~$1s wait')
    .replace(/，需等待约\s*(\d+)\s*秒/g, ', retry in ~$1s')
    .replace(/，请稍候约\s*(\d+)\s*秒后继续/g, ', retry in ~$1s')
    .replace(
      /，剩余\s*(\d+)\s*首将在下次同步自动续传/g,
      '; $1 remaining tracks will resume on next sync',
    )
    .replace(/网易云音乐搜索返回错误码\s*(\d+)/g, 'NetEase Music search returned error code $1')
    .replace(/网易云音乐/g, 'NetEase Music')
    .replace(/QQ 音乐/g, 'QQ Music')
    .replace(/触发限流/g, 'rate limited')
    .replace(/已由用户手动停止/g, 'Stopped by user')
    .replace(/已手动停止同步/g, 'Sync stopped manually')
    .replace(/触发防误删熔断/g, 'Delete circuit breaker triggered')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ', ')
    .replace(/；/g, '; ');
}

/**
 * Localizes real-time SSE sync progress log messages into English when `isEn` is true.
 */
export function localizeEventMessage(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';
  if (!isEn) return raw;

  const text = raw
    .replace(
      /([^\s]+(?:\s+[^\s]+)?)\s+(搜索|写入)触发安全限流[，,]\s*自动冷却\s*(\d+)\s*秒后继续[（(]已保存\s*(\d+)\s*首[，,]\s*可随时点击停止[）)]/g,
      (_m, platform: string, phase: string, sec: string, saved: string) =>
        `${platform} ${phase === '写入' ? 'write' : 'search'} hit safety rate limit; auto-cooling ${sec}s before resuming (${saved} saved, click Stop anytime)`,
    )
    .replace(
      /源歌单无变动且无待同步曲目，已零配额跳过目标端拉取/g,
      'Source playlist unchanged with no pending tracks; skipped target fetch (zero quota)',
    )
    .replace(
      /多源聚合：从\s*(\d+)\s*个来源共读取\s*(\d+)\s*首曲目，自动跨源去重\s*(\d+)\s*首，合并后待比对\s*(\d+)\s*首/g,
      'Multi-source merge: loaded $2 tracks from $1 sources, deduplicated $3 cross-source, $4 remaining to match',
    )
    .replace(
      /开始同步「([^」]+)」[（(]待处理\s*(\d+)\s*首[）)]/g,
      'Starting sync "$1" ($2 tracks pending)',
    )
    .replace(
      /开始反向同步[（(]B → A，待处理\s*(\d+)\s*首[）)]/g,
      'Starting reverse sync (B → A, $1 tracks pending)',
    )
    .replace(
      /开始试运行预览[（(]共\s*(\d+)\s*首待匹配曲目[）)]/g,
      'Starting dry-run preview ($1 tracks to match)',
    )
    .replace(
      /试运行完成：命中\s*(\d+)，降级\s*(\d+)，待确认\s*(\d+)，未找到\s*(\d+)/g,
      'Dry-run complete: $1 matched, $2 degraded, $3 to review, $4 not found',
    )
    .replace(
      /已跳过本轮定时同步「([^」]+)」：平台仍在限流冷却期[（(]剩余([^）)]+)[）)]，避免延长封禁/g,
      (_m, ruleName: string, wait: string) => {
        const enWait = wait
          .replace(/(\d+)\s*小时/g, '$1h ')
          .replace(/(\d+)\s*分钟/g, '$1m ')
          .replace(/(\d+)\s*秒/g, '$1s')
          .trim();
        return `Skipped scheduled sync "${ruleName}": platform still in rate-limit cooldown (${enWait} remaining)`;
      },
    )
    .replace(
      /双向同步[（(]A → B[）)]：已从目标歌单移除\s*(\d+)\s*首/g,
      'Bidirectional sync (A → B): removed $1 tracks from target playlist',
    )
    .replace(
      /双向同步[（(]B → A[）)]：已从源歌单移除\s*(\d+)\s*首/g,
      'Bidirectional sync (B → A): removed $1 tracks from source playlist',
    )
    .replace(
      /镜像模式已从目标歌单移除\s*(\d+)\s*首源歌单已删除的曲目/g,
      'Mirror mode removed $1 deleted tracks from target playlist',
    )
    .replace(
      /「([^」]+)」网络请求失败[（(]已跳过，下次自动重试[）)]:\s*/g,
      '"$1" network request failed (skipped, will retry next sync): ',
    )
    .replace(
      /反向同步「([^」]+)」网络请求失败[（(]已跳过，下次重试[）)]:\s*/g,
      'Reverse sync "$1" network request failed (skipped, will retry): ',
    )
    .replace(
      /批量写入目标歌单遇到网络波动[（(]([^）)]+)[）)]，将在批次结束时重试写入/g,
      'Batch write encountered network error ($1); will retry at end of batch',
    )
    .replace(
      /反向批量写入遇到网络波动[（(]([^）)]+)[）)]，将在结束时重试/g,
      'Reverse batch write encountered network error ($1); will retry at end',
    )
    .replace(
      /同步完成[：:]\s*新增\s*(\d+)\s*首/g,
      'Sync complete: +$1 added',
    )
    .replace(/，移除\s*(\d+)\s*首/g, ', -$1 removed')
    .replace(/，降级\s*(\d+)/g, ', $1 degraded')
    .replace(/，待审\s*(\d+)/g, ', $1 to review')
    .replace(/，未找到\s*(\d+)/g, ', $1 not found')
    .replace(/，跳过\s*(\d+)/g, ', $1 skipped');

  return localizeRunError(text, isEn);
}

const EXACT_ALERT_TRANSLATIONS: Record<string, string> = {
  // Local Music Folders
  '隔离目录设置参数无效': 'Invalid quarantine directory settings',
  '目录优先级参数无效': 'Invalid local music folder priority settings',
  '本地音乐目录参数无效': 'Invalid local music folder parameters',
  '查询本地目录曲目参数无效': 'Invalid local music folder track query parameters',
  '本地曲库比对参数无效': 'Invalid local music library match parameters',
  '本地音乐目录不能与隔离目录重叠': 'Local music folders cannot overlap the quarantine directory',
  '隔离目录不能与任何已注册本地音乐目录重叠': 'The quarantine directory cannot overlap a registered local music folder',
  '目录优先级必须包含每个已注册目录且不能重复': 'Priority order must include every registered folder exactly once',
  '该本地音乐目录已添加，可直接点击重新扫描': 'This local music folder is already added; rescan it from the folder list',
  '创建本地音乐目录失败': 'Failed to create local music folder',
  '隔离目录设置无法读取': 'Unable to read quarantine directory settings',
  '隔离目录设置无效': 'Quarantine directory settings are invalid',
  '本地音乐目录正在扫描，无法删除': 'A local music folder cannot be removed while it is being scanned',
  '本地音乐目录正在扫描，请稍后重试': 'This local music folder is already being scanned; try again later',
  '本地音乐目录不存在': 'Local music folder not found',
  '所选本地音乐目录不存在': 'Selected local music folder not found',
  '本地去重扫描参数无效': 'Invalid local deduplication scan parameters',
  '去重隔离参数无效': 'Invalid deduplication quarantine parameters',
  '操作历史查询参数无效': 'Invalid operation history query parameters',
  '恢复操作参数无效': 'Invalid restore parameters',
  '彻底清除操作必须明确确认': 'Permanent purge requires explicit confirmation',
  '请先配置隔离目录': 'Configure a quarantine directory first',
  '隔离路径不是文件夹': 'The quarantine path is not a directory',
  '文件操作批次不存在': 'File operation batch not found',
  '此批次类型不支持恢复': 'This batch type cannot be restored',
  '仅隔离批次可以彻底清除': 'Only quarantine batches can be purged',
  '操作明细不属于此批次': 'An operation item does not belong to this batch',
  '曲目真实路径超出本地音乐目录': 'The real track path is outside its local music folder',
  '文件在操作过程中已消失。': 'The file disappeared during the operation.',
  '磁盘 I/O 错误，TuneSync 未继续操作该文件。': 'A disk I/O error occurred; TuneSync stopped operating on this file.',
  '不能将任何保留曲目列入隔离名单': 'A keeper cannot be included in the quarantine selection',
  '不能隔离与保留曲目相同的物理目录项': 'A physical directory entry shared with a keeper cannot be quarantined',
  '同一物理曲目不能重复列入隔离名单': 'A physical track cannot appear more than once in a quarantine batch',
  '隔离曲目或保留曲目已不在索引中': 'A selected duplicate or keeper is no longer indexed',
  '隔离目标路径无效': 'Invalid quarantine target path',
  '索引曲目路径无效': 'Invalid indexed track path',
  '索引曲目路径超出本地音乐目录': 'Indexed track path is outside its local music folder',
  '目标目录超出允许根目录': 'Target directory is outside the allowed root',
  '目标路径中的目录组件不是文件夹': 'A target path component is not a directory',
  '目标目录解析后超出允许根目录': 'Resolved target directory is outside the allowed root',
  '隔离文件路径超出批次隔离目录': 'Quarantine file path is outside its batch root',
  '伴随文件路径超出批次隔离目录': 'Sidecar path is outside its batch root',
  '伴随文件恢复路径超出本地音乐目录': 'Sidecar restore path is outside its local music folder',
  '隔离音频文件已缺失。': 'The quarantined audio file is missing.',
  '隔离音频文件已被替换或修改，未执行彻底清除。': 'The quarantined audio file was replaced or modified; it was not purged.',
  '不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。': 'Cannot quarantine a hardlink that shares an inode with another path across filesystems.',
  '文件系统不支持硬链接移动，已降级为重命名；并发创建目标文件时，重命名可能覆盖该文件。': 'Hardlink-based moving was unavailable; TuneSync used a rename fallback. A concurrent target creation can be overwritten during this fallback.',
  '服务启动时已按磁盘状态对账；未自动续跑此批次。': 'Startup reconciliation checked the disk state; this batch was not resumed.',
  '启动对账发现伴随文件源与目标均存在，未删除任一文件。': 'Startup reconciliation found both sidecar paths; neither file was deleted.',
  '启动对账发现伴随文件源与目标均存在且无法证明目标归属，未删除任一文件。': 'Startup reconciliation found both sidecar paths without proof of target ownership; neither file was deleted.',
  '启动对账发现源文件与目标文件同时存在，未删除任一文件。': 'Startup reconciliation found both source and target files; neither file was deleted.',
  '启动对账未找到源文件或目标文件，需人工核查。': 'Startup reconciliation found neither source nor target; manual review is required.',
  '启动对账无法验证目标文件，已保留供人工核查。': 'Startup reconciliation could not verify the target file; it was preserved for manual review.',
  '启动对账发现目标文件大小不匹配，已保留供人工核查。': 'Startup reconciliation found a target file with the wrong size; it was preserved for manual review.',
  '启动对账无法验证目标硬链接身份，已保留供人工核查。': 'Startup reconciliation could not verify the target hardlink identity; it was preserved for manual review.',
  '启动对账无法验证目标文件的 SHA-256，已保留供人工核查。': 'Startup reconciliation could not verify the target file SHA-256; it was preserved for manual review.',
  '跨文件系统复制期间源文件发生变化；源文件与目标文件均已保留。': 'The source changed during a cross-filesystem copy; both source and target were preserved.',
  '跨文件系统移动落位后目标发生变化；源文件与当前目标均已保留。': 'The cross-filesystem target changed after publication; the source and current target were preserved.',
  '跨文件系统恢复期间源文件发生变化；隔离文件与恢复目标均已保留。': 'The source changed during cross-filesystem restore; both the quarantined file and restore target were preserved.',
  '原始路径已有新文件，未覆盖。': 'A newer file exists at the original path; it was not overwritten.',
  '原始本地音乐目录已移除，无法安全恢复。': 'The original local music folder is no longer registered; restore was skipped.',
  '待清除路径超出批次隔离目录': 'Purge path is outside its batch quarantine root',
  '无法验证待清除文件的真实路径': 'Unable to verify the real path of a file selected for purge',
  '待清除文件的真实路径超出批次隔离目录': 'A file selected for purge resolves outside its batch quarantine root',
  '隔离文件真实路径超出批次隔离目录': 'A quarantine file resolves outside its batch root',
  '无法验证隔离文件的真实路径': 'Unable to verify the real path of a quarantined file',

  // Auth & Security
  '请输入访问密码': 'Please enter the access password',
  '登录失败': 'Sign in failed',
  '参数校验失败': 'Invalid request parameters',
  '已使所有设备的登录会话失效': 'Signed out all devices',
  '访问密码已开启，如需更改请使用「修改密码」': 'Password protection is already enabled; use "Change Password" instead',
  '访问密码至少需要 6 位字符': 'Password must be at least 6 characters',
  '已开启访问密码保护，当前浏览器已自动保持登录状态': 'Access password protection enabled; this browser stays signed in',
  '当前尚未开启访问密码，请直接设置新密码': 'Password protection is not enabled yet; set a new password first',
  '当前密码验证失败，请检查后重试': 'Current password is incorrect; please try again',
  '新密码至少需要 6 位字符': 'New password must be at least 6 characters',
  '访问密码已更新，其他已登录设备已自动下线': 'Password updated; other signed-in devices have been logged out',
  '访问密码保护当前处于关闭状态': 'Access password protection is currently disabled',
  '当前密码验证失败，无法关闭密码保护': 'Current password is incorrect; cannot disable password protection',
  '已关闭访问密码保护（恢复为局域网/本地免登访问）': 'Access password protection disabled (reverted to local/LAN passwordless access)',

  // Accounts & Platform validation
  '平台账号不存在': 'Platform account not found',
  'Navidrome 连接参数无效': 'Invalid Navidrome connection parameters',
  'Jellyfin 连接参数无效': 'Invalid Jellyfin connection parameters',
  'Plex 连接参数无效': 'Invalid Plex connection parameters',
  'Tidal 连接参数无效': 'Invalid Tidal connection parameters',
  'Deezer 连接参数无效': 'Invalid Deezer connection parameters',
  'Qobuz 连接参数无效': 'Invalid Qobuz connection parameters',
  'Cookie 模式下请填写有效的 QQ 音乐 Cookie': 'Please enter a valid QQ Music cookie in Cookie mode',
  'Cookie 模式下请填写有效的网易云音乐 Cookie': 'Please enter a valid NetEase Music cookie in Cookie mode',
  'Cookie 模式下请粘贴来自 music.youtube.com 的 Cookie 或 Copy as cURL': 'Please paste a Cookie or Copy as cURL from music.youtube.com',
  '请粘贴来自 music.youtube.com 的 Cookie 或 Copy as cURL 内容': 'Please paste a Cookie or Copy as cURL from music.youtube.com',
  '请填写完整的 Authorization Bearer Token 与 Media-User-Token': 'Please enter both Authorization Bearer Token and Media-User-Token',
  '请填写完整的 Navidrome 服务器地址、用户名与密码': 'Please enter Navidrome server URL, username, and password',
  '请填写有效的 Jellyfin 服务器地址': 'Please enter a valid Jellyfin server URL',
  '请填写 Jellyfin API Key，或同时填写用户名与密码': 'Please enter a Jellyfin API Key, or both username and password',
  '请填写 API Key，或同时填写用户名与密码': 'Please enter an API Key, or both username and password',
  '请填写完整的 Plex 服务器地址与 X-Plex-Token': 'Please enter Plex server URL and X-Plex-Token',
  'Token 模式下请填写有效的 Tidal Access Token': 'Please enter a valid Tidal Access Token in Token mode',
  'Token 模式下请填写 Tidal Access Token': 'Please enter a Tidal Access Token in Token mode',
  'OAuth 模式下请填写有效的 Tidal Client ID': 'Please enter a valid Tidal Client ID in OAuth mode',
  'OAuth PKCE 模式下请填写 Tidal Client ID': 'Please enter a Tidal Client ID in OAuth PKCE mode',
  'ARL Cookie 模式下请填写有效的 Deezer arl Cookie': 'Please enter a valid Deezer arl cookie in ARL mode',
  'ARL Cookie 模式下请填写 Deezer arl Cookie': 'Please enter a Deezer arl cookie in ARL mode',
  'Token 模式下请填写有效的 Deezer Access Token': 'Please enter a valid Deezer Access Token in Token mode',
  'Token 模式下请填写 Deezer Access Token': 'Please enter a Deezer Access Token in Token mode',
  '请填写有效的 Qobuz App ID': 'Please enter a valid Qobuz App ID',
  '请输入 Qobuz App ID': 'Please enter a Qobuz App ID',
  'Token 模式下请填写 Qobuz User Auth Token': 'Please enter a Qobuz User Auth Token in Token mode',
  '账号登录模式下请填写 Qobuz 邮箱': 'Please enter your Qobuz email in Login mode',
  '账号登录模式下请填写 Qobuz 密码': 'Please enter your Qobuz password in Login mode',
  '请填写 Qobuz User Auth Token，或提供邮箱与密码重新登录': 'Please enter a Qobuz User Auth Token, or provide email and password to sign in',
  '该账号不是 Spotify 账号': 'This account is not a Spotify account',
  '该账号不是 Tidal 账号': 'This account is not a Tidal account',
  '该 Tidal 账号未配置 Client ID，无法发起 OAuth 授权': 'This Tidal account has no Client ID configured for OAuth',
  'Tidal 账号缺少 Client ID': 'Tidal account is missing Client ID',
  '缺少 code 或 state 参数': 'Missing code or state parameter',
  'PKCE state 无效或已过期，请重新发起授权': 'PKCE state is invalid or expired; please authorize again',
  'Tidal PKCE state 无效或已过期，请重新发起授权': 'Tidal PKCE state is invalid or expired; please authorize again',
  '已清除网页搜索加速配置，切回 Deezer/iTunes 免费预匹配 + 官方省配额模式。': 'Cleared web search acceleration; switched back to Deezer/iTunes free pre-matching + official quota-saving mode.',
  '当前平台暂不支持新建歌单': 'Creating playlists is not supported on this platform',
  '当前平台不支持触发媒体库扫描': 'Library scan trigger is not supported on this platform',
  '已触发 Jellyfin 媒体库扫描': 'Triggered Jellyfin library scan',
  '请输入有效的服务器地址': 'Please enter a valid server URL',
  '服务器地址需以 http:// 或 https:// 开头': 'Server URL must start with http:// or https://',
  '请输入用户名': 'Please enter a username',
  '请输入密码': 'Please enter a password',
  '请输入 X-Plex-Token': 'Please enter X-Plex-Token',
  '输入内容为空': 'Input is empty',

  // Rules, Sync & Reviews
  '规则不存在': 'Sync rule not found',
  '源歌单与目标歌单不能完全相同': 'Source and target playlists cannot be identical',
  '附加源歌单 ID 不能为空': 'Additional source playlist ID cannot be empty',
  '附加源歌单与目标歌单不能完全相同': 'Additional source playlist cannot be identical to target playlist',
  '多源聚合（N → 1）仅支持「单向只增」或「主从镜像」模式，不支持双向同步': 'Multi-source aggregation (N → 1) only supports Append Only or Mirror mode',
  '该规则正在同步中，请先停止同步后再重置状态': 'Rule is currently syncing; stop it before resetting state',
  '该规则当前未在同步中': 'This rule is not currently syncing',
  '已发送停止指令，将在当前曲目结束后安全保存进度并停止': 'Stop signal sent; progress will be saved after the current track finishes',
  '该同步规则正在运行中，请稍后再试': 'This sync rule is already running; please try again later',
  '该规则正在同步中，请先等待完成或停止后再执行补回操作': 'Rule is currently syncing; wait or stop it before restoring tracks',
  '该规则正在同步中，请先等待完成或停止后再删除曲目': 'Rule is currently syncing; wait or stop it before removing tracks',
  '该规则正在同步中，请先等待完成或停止后再执行转存': 'Rule is currently syncing; wait or stop it before copying tracks',
  '该规则正在同步中，请等待当前任务结束后再重试缺曲': 'Rule is currently syncing; wait until it finishes before retrying missing tracks',
  '该规则正在同步中，已跳过本次缺曲重试': 'Rule is currently syncing; skipped missing-track retry',
  '目标转存歌单不能与当前所在歌单相同': 'Destination playlist cannot be the same as the current playlist',
  '未选择要处理的曲目': 'No tracks selected',
  '所选曲目均已在目标歌单中或暂无可复用映射 ID（可尝试「重置映射并重新匹配」）': 'Selected tracks are already in target or have no reusable mapping (try "Reset & Re-search")',
  '审核项不存在': 'Review item not found',
  '关联曲目映射不存在': 'Associated track mapping not found',
  '关联同步规则不存在': 'Associated sync rule not found',
  '候选下标无效': 'Invalid candidate index',
  '未提供有效的目标曲目': 'No valid target track provided',

  // Settings, AI, MusicBrainz, Discogs & Notifications
  'MusicBrainz 配置参数无效': 'Invalid MusicBrainz settings',
  'Discogs 配置参数无效': 'Invalid Discogs settings',
  'AI 引擎当前已关闭，系统将仅使用本地 L1 规则引擎。': 'AI engine is currently disabled; Tunesync will use the local L1 rule engine only.',
  '通知未启用': 'Notifications are disabled',
  '请先填写 Telegram Bot Token 和 Chat ID': 'Please enter both Telegram Bot Token and Chat ID',
  'Telegram 通知发送成功': 'Telegram notification sent',
  '请先填写 Bark 推送地址（例如 https://api.day.app/YOUR_KEY）': 'Please enter a Bark push URL (e.g. https://api.day.app/YOUR_KEY)',
  'Bark 通知发送成功': 'Bark notification sent',
  '请先填写 Webhook URL': 'Please enter a Webhook URL',
  'Webhook 通知发送成功': 'Webhook notification sent',
  '缺曲推送未启用': 'Missing-track webhook is disabled',
  '缺曲推送已处理': 'Missing-track notification processed',
  '请先填写缺曲自动化 Webhook URL，或开启通知与缺曲提醒': 'Please enter a Missing-Track Webhook URL or enable notifications first',

  // Backup & WebDAV
  '自动备份配置参数无效': 'Invalid auto-backup settings',
  'WebDAV 配置参数无效': 'Invalid WebDAV settings',
  '导出备份参数无效': 'Invalid backup export parameters',
  '加密备份文件格式无效或缺少解密口令': 'Invalid encrypted backup format or missing passphrase',
  '备份文件格式无效或版本不兼容，请确认选择了有效的 Tunesync JSON 备份文件': 'Invalid or incompatible backup file; please select a valid Tunesync JSON backup',
  '恢复参数无效': 'Invalid restore parameters',
  '本地备份文件内容不是有效的 JSON': 'Local backup file is not valid JSON',
  '该本地备份已加密，请输入解密口令后再恢复': 'This local backup is encrypted; enter the passphrase to restore',
  '本地备份文件格式无效或版本不兼容': 'Invalid or incompatible local backup file',
  '非法的备份文件名': 'Invalid backup filename',
  '非法的备份文件路径': 'Invalid backup file path',
  '本地备份文件不存在': 'Local backup file not found',
  '已有自动备份任务正在执行中，请稍后再试': 'An auto-backup job is already running; please try again later',
  '请输入备份解密口令': 'Please enter the backup decryption passphrase',
  '加密口令至少需要 6 位字符': 'Encryption passphrase must be at least 6 characters',
  '密码至少需要 6 位字符': 'Password must be at least 6 characters',
  '加密备份文件格式无效或版本不兼容': 'Invalid or incompatible encrypted backup file',
  '加密备份参数超出安全范围，拒绝解密': 'Encrypted backup parameters exceed safe limits; decryption refused',
  '备份口令错误或文件已损坏，无法解密': 'Incorrect passphrase or corrupted backup file',
  '解密后的备份数据结构无效或版本不兼容': 'Decrypted backup data is invalid or incompatible',
  '当前有正在执行的同步任务，请先等待完成或手动停止后再导入备份': 'A sync task is currently running; wait or stop it before importing a backup',
  'WebDAV 地址必须以 http:// 或 https:// 开头': 'WebDAV URL must start with http:// or https://',
  'WebDAV 地址格式无效': 'Invalid WebDAV URL format',
  'WebDAV 地址仅支持 http:// 或 https://': 'WebDAV URL only supports http:// or https://',
  'WebDAV 远端目录不能包含非法路径段 ".."': 'WebDAV remote directory cannot contain ".."',
  'WebDAV 连接成功，目标目录可正常访问': 'WebDAV connected; target directory is accessible',
  'WebDAV 连接成功': 'WebDAV connected successfully',
  'WebDAV 认证失败（HTTP 401）：用户名或应用密码错误': 'WebDAV auth failed (HTTP 401): invalid username or app password',
  'WebDAV 访问被拒绝（HTTP 403）：请检查目录读写权限': 'WebDAV access denied (HTTP 403): check directory permissions',
  '时间格式需为 HH:mm（例如 03:00）': 'Time format must be HH:mm (e.g. 03:00)',
  '时间格式需为 HH:mm（例如 04:00）': 'Time format must be HH:mm (e.g. 04:00)',

  // Dead Tracks, Transfer, Discogs, Library, Insights
  '下架巡检配置参数无效': 'Invalid dead-track monitor settings',
  '扫描请求参数无效': 'Invalid scan request parameters',
  '批量状态更新参数无效': 'Invalid batch status update parameters',
  '搜索替代版本参数无效': 'Invalid alternative search parameters',
  '替换曲目参数无效': 'Invalid track replacement parameters',
  '状态更新参数无效': 'Invalid status update parameters',
  '未找到对应的下架歌曲记录': 'Dead-track record not found',
  '指定的平台账号不存在': 'Platform account not found',
  '目标平台账号不存在': 'Target platform account not found',
  '指定 playlistId 扫描时必须同时提供 accountId': 'accountId is required when scanning a specific playlistId',
  '已有下架巡检任务正在执行中，请稍后再试': 'A dead-track scan is already running; please try again later',
  '所选替代曲目当前不可播放，请选择其他可用版本': 'Selected alternative is not playable; please choose another version',
  '替代曲目所属平台与目标账号不一致': 'Alternative track platform does not match target account',
  '跨账号/跨平台救援替换必须指定目标歌单 targetPlaylistId': 'targetPlaylistId is required for cross-account/cross-platform rescue',
  '歌单文件解析参数无效': 'Invalid playlist file parse parameters',
  '歌单分享链接参数无效': 'Invalid share link parameters',
  'Discogs 收藏夹请求参数无效': 'Invalid Discogs collection request parameters',
  'Discogs 导入请求参数无效': 'Invalid Discogs import request parameters',
  '曲目匹配请求参数无效': 'Invalid track match request parameters',
  '曲目写入请求参数无效': 'Invalid track commit request parameters',
  '歌单导出参数无效': 'Invalid playlist export parameters',
  '请选择已有目标歌单或输入新建歌单名称': 'Please select a target playlist or enter a new playlist name',
  '待写入曲目列表不能为空': 'Track list cannot be empty',
  '请输入 Discogs 用户名': 'Please enter a Discogs username',
  '请填写 Discogs 用户名，或在系统设置中预先保存默认用户名': 'Please enter a Discogs username or save a default one in Settings',
  '该 Discogs 唱片条目中未包含可解析的曲目列表': 'No parseable tracklist found in this Discogs release',
  '所选 Discogs 唱片均未包含可解析的曲目列表': 'None of the selected Discogs releases contain parseable tracks',
  '无效的分享链接 URL': 'Invalid share link URL',
  '仅支持 http/https 协议的公开分享链接': 'Only http/https public share links are supported',
  '拒绝访问本地或内网地址': 'Access to local or private network addresses is blocked',
  '拒绝访问私有或回环 IP 地址': 'Access to private or loopback IP addresses is blocked',
  '拒绝访问私有或回环 IPv6 地址': 'Access to private or loopback IPv6 addresses is blocked',
  '无效的时间范围参数，仅支持 7d / 30d / all': 'Invalid time range; only 7d, 30d, or all are supported',
  '曲库查询参数无效': 'Invalid library query parameters',
  '歌词查询参数无效': 'Invalid lyrics query parameters',
  '试听音频查询参数无效': 'Invalid preview audio query parameters',

  // Adapter errors
  'Apple Music / iTunes 搜索均触发限流，请稍后继续': 'Apple Music / iTunes search rate limited; please try again shortly',
  'Apple Music 创建歌单失败：接口未返回歌单 ID': 'Failed to create Apple Music playlist: no playlist ID returned',
  '缺少 Deezer arl Cookie': 'Missing Deezer arl cookie',
  'Deezer 触发限流 (HTTP 429)': 'Deezer rate limited (HTTP 429)',
  '缺少 Deezer arl Cookie，请重新登录 deezer.com 复制 arl': 'Missing Deezer arl cookie; sign in to deezer.com and copy arl',
  '缺少 Deezer Access Token，请填写 Token 或切换为 ARL Cookie / 公开歌单模式': 'Missing Deezer Access Token; provide a Token or switch to ARL Cookie / Public mode',
  'Deezer 创建歌单失败：响应缺少歌单 ID': 'Failed to create Deezer playlist: missing playlist ID in response',
  'Jellyfin 缺少服务器地址': 'Missing Jellyfin server URL',
  'Jellyfin 缺少 API Key 或用户名密码': 'Missing Jellyfin API Key or username/password',
  'Jellyfin 登录响应缺少 AccessToken': 'Jellyfin login response missing AccessToken',
  'Jellyfin 服务器未返回可用用户，请手动填写 User ID': 'Jellyfin server returned no users; please enter User ID manually',
  'Navidrome 缺少服务器地址、用户名或密码': 'Missing Navidrome server URL, username, or password',
  'Navidrome 响应格式无效：缺少 subsonic-response 字段': 'Invalid Navidrome response: missing subsonic-response',
  'Plex 缺少服务器地址或 X-Plex-Token': 'Missing Plex server URL or X-Plex-Token',
  '未提供网易云音乐 Cookie': 'NetEase Music cookie not provided',
  '网易云音乐 Cookie 无效或已过期，请确认包含完整的 MUSIC_U 字段': 'NetEase Music cookie invalid or expired; ensure it includes MUSIC_U',
  '无法获取网易云音乐用户 UID，请检查 Cookie 是否有效': 'Unable to fetch NetEase Music user UID; check your cookie',
  '向网易云音乐写入歌单需要登录 Cookie，当前账号为仅公开只读模式': 'Writing to NetEase Music requires a login cookie (account is read-only)',
  '从网易云音乐移除曲目需要登录 Cookie，当前账号为仅公开只读模式': 'Removing tracks from NetEase Music requires a login cookie (account is read-only)',
  '创建网易云音乐歌单需要登录 Cookie，当前账号为仅公开只读模式': 'Creating a NetEase Music playlist requires a login cookie (account is read-only)',
  '向 QQ 音乐写入歌单需要登录 Cookie，当前账号为仅公开只读模式': 'Writing to QQ Music requires a login cookie (account is read-only)',
  '未能解析出有效的 QQ 音乐数字歌曲 ID，无法写入歌单': 'Failed to resolve a valid QQ Music numeric track ID',
  '从 QQ 音乐移除曲目需要登录 Cookie，当前账号为仅公开只读模式': 'Removing tracks from QQ Music requires a login cookie (account is read-only)',
  '创建 QQ 音乐歌单需要登录 Cookie，当前账号为仅公开只读模式': 'Creating a QQ Music playlist requires a login cookie (account is read-only)',
  'Spotify 账号尚未完成 OAuth 授权，请在账号管理页点击授权': 'Spotify account is not authorized yet; click Authorize on the Accounts page',
  '尚未完成 Spotify PKCE 授权': 'Spotify PKCE authorization not completed yet',
  '未配置网页搜索加速': 'Web search acceleration is not configured',
  'Spotify 网页搜索加速凭证已过期，已自动回退至省配额官方模式': 'Spotify web search token expired; reverted to quota-saving official mode',
  '未配置网页搜索加速（当前使用 Deezer/iTunes 免费预匹配 + 官方省配额模式）': 'Web search acceleration not configured (using Deezer/iTunes free pre-matching + official mode)',
  'Pathfinder 请求成功但未解析到曲目，请确认复制的是搜索歌曲触发的 searchDesktop / searchTracks 请求。': 'Pathfinder request succeeded but parsed 0 tracks; copy a searchDesktop/searchTracks request',
  'Tidal OAuth 响应缺少 access_token': 'Tidal OAuth response missing access_token',
  'Tidal Access Token 已过期且缺少 Refresh Token / Client ID，请重新授权': 'Tidal Access Token expired with no Refresh Token / Client ID; please re-authorize',
  'Tidal 刷新 Token 响应缺少 access_token': 'Tidal token refresh response missing access_token',
  'Tidal 账号缺少有效的 Access Token，请先完成授权或填写凭证': 'Tidal account missing valid Access Token; please authorize or enter credentials',
  '尚未完成 Tidal 授权，请填写 Access Token 或完成 OAuth 授权': 'Tidal not authorized yet; enter Access Token or complete OAuth',
  'Tidal 访问凭证无效或已过期，请重新填写或重新授权': 'Tidal credentials invalid or expired; update or re-authorize',
  '无法获取 Tidal 用户 ID，请先校验账号连接': 'Unable to fetch Tidal user ID; verify the account connection first',
  'Tidal 创建歌单失败：响应缺少歌单 ID': 'Failed to create Tidal playlist: missing playlist ID in response',
  'YouTube Music Cookie 缺少 SAPISID 字段，请重新复制 Cookie 或 cURL': 'YouTube Music cookie missing SAPISID; copy Cookie or cURL again',
  'Cookie 缺少 SAPISID 字段，请从 music.youtube.com 重新复制 Cookie 或 cURL': 'Cookie missing SAPISID; copy Cookie or cURL from music.youtube.com',
  'YouTube Music Cookie 已失效或未处于登录状态，请重新复制 Cookie / cURL': 'YouTube Music cookie expired or signed out; copy Cookie/cURL again',
  'YouTube Music 新建歌单失败：未返回歌单 ID，请检查 Cookie 是否有效': 'Failed to create YouTube Music playlist: no ID returned; check your cookie',
};

const EXACT_ALERT_TRANSLATIONS_ZH: Record<string, string> = {
  'Local folder path is invalid': '本地目录路径无效',
  'Selected release exceeds the 100,000 track limit. Choose a smaller directory.': '所选发行超过 100,000 首曲目的限制。请选择更小的目录。',
  'Local folder entry is not accessible': '无法访问本地目录条目',
  'Local folder directory was not found': '未找到本地目录',
  'Local release selection changed. Identify the directory again.': '本地发行选择已变化。请重新识别此目录。',
  'Could not read local directory': '无法读取本地目录',
  'The track has no embedded Core Tags.': '曲目缺少内嵌核心标签。',
  'The source path already matches the template.': '源路径已符合模板，无需变更。',
  'The target path already exists.': '目标路径已存在。',
  'The target path belongs to a track that will not move.': '目标路径被本批次不会移走的曲目占用。',
  'The same physical source path was selected more than once.': '同一实际源路径被重复选择。',
  'Organize preview request is invalid': '整理预览请求无效',
  'Organize execution request is invalid': '整理执行请求无效',
  'Target root must not overlap the Quarantine directory': '目标根目录不能与隔离目录重叠',
  'A selected track is not in the requested Local Music Folders': '所选曲目不在指定的本地音乐目录中',
  'A selected track is not in the organize preview': '所选曲目不在本次整理预览中',
  'A selected track is outside the requested Local Music Folders': '所选曲目超出指定的本地音乐目录',
  'A selected track is no longer indexed': '所选曲目已不在索引中',
  'A selected track no longer belongs to a Local Music Folder': '所选曲目已不属于任何本地音乐目录',
  'The rendered target path escaped its allowed root': '模板生成的目标路径超出允许的根目录',
  'The requested target path is outside its allowed root': '请求的目标路径超出允许的根目录',
  'The organize preview is stale; preview the selected tracks again': '整理预览已失效，请重新预览所选曲目',
  'The organize preview is stale or the requested target does not match its template.': '整理预览已失效，或请求的目标路径与模板不符。',
  'Multiple organize items target the same path': '多首待整理曲目的目标路径相同',
  'A physical source file was selected more than once': '同一实际源文件被重复选择',
  'The source Local Music Folder no longer exists': '源本地音乐目录已不存在',
  'The original Local Music Folder no longer exists': '原本地音乐目录已不存在',
  'Unable to resolve the organize move dependency cycle': '无法规划整理移动中的循环依赖',
  'The staged track could not be placed; its owned stage file has been preserved for Restore.': '暂存曲目无法移至目标路径，已保留暂存文件以便恢复。',
  'The target path became occupied; the existing file was not overwritten.': '目标路径已被占用，未覆盖现有文件。',
  'The source changed during a cross-device move; both source and target were retained.': '跨挂载点移动期间源文件发生变化，已保留源文件和目标文件。',
  'The target changed during a cross-device move; both paths were retained.': '跨挂载点移动期间目标文件发生变化，已保留两边文件。',
  'The original path is occupied; the owned staged track was preserved for a later Restore.': '原路径已被占用，已保留暂存曲目以便稍后恢复。',
  'The original path has a newer file; the organized track was left in place.': '原路径已有新文件，已保留整理后的曲目，未覆盖原路径。',
  'The organized track is missing or changed; it was not restored.': '整理后的曲目已缺失或发生变化，未执行恢复。',
  'Startup reconciliation preserved an owned stage file for Restore because its target identity did not match.': '启动对账发现目标文件身份不符，已保留暂存文件以便恢复。',
  'Startup reconciliation preserved an owned stage file for Restore; the planned target is not complete.': '启动对账发现计划目标尚未完成，已保留暂存文件以便恢复。',
  'Startup reconciliation found both the original file and its published target; neither was removed.': '启动对账发现原文件与已落位目标同时存在，未删除任一文件。',
  'IN_PLACE organization only supports MOVE transfer mode': '原地整理仅支持 MOVE 传输方式',
  'Source and target are on different filesystems.': '源目录与目标目录位于不同文件系统。',
  'The source changed during the copy; both source and target were retained.': '复制期间源文件发生变化；已保留源文件和目标文件。',
  'The target path is unsafe to remove; it was left in place.': '目标路径不适合安全删除，已保留原位。',
  'The selected source path is not a regular file.': '所选源路径不是普通文件。',
  'The target already exists; no file was overwritten.': '目标路径已存在，未覆盖任何文件。',
  'The source track changed or disappeared after preview; no file was transferred.': '预览后源曲目已变化或消失，未执行传输。',
  'A source or target file disappeared during transfer.': '传输期间源文件或目标文件已消失。',
  'A disk I/O error interrupted the transfer; original files were preserved.': '磁盘 I/O 错误中断了传输，已保留原始文件。',
  'The copied target changed before transfer completed; both paths were retained.': '复制目标在传输完成前发生变化，已保留两边路径。',
  'The source changed during hardlink creation; both paths were retained.': '创建硬链接期间源文件发生变化，已保留两边路径。',
  'The hardlink target changed before transfer completed; both paths were retained.': '硬链接目标在传输完成前发生变化，已保留两边路径。',
  'The source file is missing; the copied target was left in place.': '源文件已缺失，保留了复制目标。',
  'The source file no longer matches the recorded track; the copied target was left in place.': '源文件已不符合记录的曲目，保留了复制目标。',
  'The selected source file could not be inspected (EACCES).': '无法检查所选源文件（EACCES）。',
  'The source file is missing; the hardlink was left in place.': '源文件已缺失，保留了硬链接。',
  'The source file no longer matches the recorded track; the hardlink was left in place.': '源文件已不符合记录的曲目，保留了硬链接。',
  'The copied target no longer matches its recorded snapshot; it was left in place.': '复制目标已不符合记录的文件快照，已保留原位。',
  'The hardlink no longer matches the recorded source inode; it was left in place.': '硬链接已不再指向记录的源 inode，已保留原位。',
  'Startup reconciliation found a copied target with an incorrect size, modification time, or SHA-256; the file was preserved for review.': '启动对账发现复制目标的大小、修改时间或 SHA-256 不符，已保留文件供核查。',
  'Startup reconciliation found a hardlink target with an incorrect inode, size, or modification time; the file was preserved for review.': '启动对账发现硬链接目标的 inode、大小或修改时间不符，已保留文件供核查。',
  'The batch was reconciled against disk state at startup; unfinished work was not resumed.': '启动时已按磁盘状态对账此批次，未继续未完成的操作。',
};

/**
 * Central localizer for backend API responses, errors, toasts, and inline AlertBanners.
 * Covers exact backend messages, parameterized templates, and delegates to domain localizers.
 */
export function localizeAlertMessage(
  raw: string | null | undefined,
  isEn: boolean,
): string {
  if (!raw) return '';

  const trimmed = raw.trim();
  const staleDedupWarning = trimmed.match(/^(\d+) indexed track\(s\) changed or missing since the last scan and were skipped\.$/);
  if (staleDedupWarning) return isEn
    ? `Skipped ${staleDedupWarning[1]} indexed track(s) that changed or went missing since the last scan.`
    : `上次扫描后有 ${staleDedupWarning[1]} 首曲目已更改或缺失，已跳过。`;
  const hashDedupWarning = trimmed.match(/^(\d+) track\(s\) changed or could not be read while calculating duplicate hashes\.$/);
  if (hashDedupWarning) return isEn
    ? `Skipped ${hashDedupWarning[1]} track(s) that changed or could not be read while calculating duplicate hashes.`
    : `计算重复曲目哈希时有 ${hashDedupWarning[1]} 首曲目已更改或无法读取，已跳过。`;
  if (!isEn) {
    const exact = EXACT_ALERT_TRANSLATIONS_ZH[trimmed];
    if (exact) return exact;
    let text = raw;
    if (trimmed.includes('; ')) {
      for (const english in EXACT_ALERT_TRANSLATIONS_ZH) {
        text = text.replaceAll(english, EXACT_ALERT_TRANSLATIONS_ZH[english]!);
      }
    }
    text = text.replace(
      /Sidecar transfer did not complete [(]([^)]+)[)]: ([^]*?)(?=; Sidecar transfer (?:did not complete [(]|failed:)|$)|Sidecar transfer failed: ([^]*?) [(]([A-Z0-9_-]+)[)][.](?=; Sidecar transfer (?:did not complete [(]|failed:)|$)/g,
      (_match, transferCode: string | undefined, transferPath: string | undefined, failurePath: string | undefined, failureCode: string | undefined) =>
        transferCode !== undefined
          ? `伴随文件传输未完成（${transferCode}）：${transferPath}`
          : `伴随文件传输失败：${failurePath}（${failureCode}）。`,
    );
    return text
      .replace(/The source file no longer matches the recorded track; the copied target was left in place\./g, '源文件已不符合记录的曲目，保留了复制目标。')
      .replace(/The source file no longer matches the recorded track; the hardlink was left in place\./g, '源文件已不符合记录的曲目，保留了硬链接。')
      .replace(/The source file is missing; the copied target was left in place\./g, '源文件已缺失，保留了复制目标。')
      .replace(/The source file is missing; the hardlink was left in place\./g, '源文件已缺失，保留了硬链接。')
      .replace(/The copied target no longer matches its recorded snapshot; it was left in place\./g, '复制目标已不符合记录的文件快照，已保留原位。')
      .replace(/The hardlink no longer matches the recorded source inode; it was left in place\./g, '硬链接已不再指向记录的源 inode，已保留原位。')
      .replace(/The selected source file could not be inspected \(([^)]+)\)\./g, '无法检查所选源文件（$1）。')
      .replace(/The target directory could not be inspected \(([^)]+)\)\./g, '无法检查目标目录（$1）。')
      .replace(/The target filesystem does not permit hardlinks \(([^)]+)\)\./g, '目标文件系统不允许创建硬链接（$1）。')
      .replace(/The hardlink probe file could not be removed \(([^)]+)\)\./g, '无法删除硬链接探测文件（$1）。')
      .replace(/The filesystem does not permit hardlinks \(([^)]+)\)\./g, '文件系统不允许创建硬链接（$1）。')
      .replace(/The target filesystem cannot publish the verified copy without risking an overwrite \(([^)]+)\)\./g, '目标文件系统无法在避免覆盖风险的情况下安全落位已校验副本（$1）。')
      .replace(/Transfer failed \(([^)]+)\): ([^;]+)/g, '传输失败（$1）：$2')
      .replace(/The track (copy|hardlink) failed \(([^)]+)\)\./g, (_match, mode: string, result: string) =>
        `曲目${mode === 'copy' ? '复制' : '硬链接'}失败（${result}）。`)
      .replace(/The Sidecar could not be safely removed \(([^)]+)\): (.+?)\.(?=;|$)/g, '无法安全删除伴随文件（$1）：$2。')
      .replace(/Startup reconciliation could not verify (?:the )?target file \(([^)]+)\); it was preserved for review\./g, '启动对账无法核验目标文件（$1），已保留文件供核查。')
      .replace(/The Sidecar source is missing; its copied target was left in place: (.+?)\.(?=;|$)/g, '伴随文件源已缺失，保留了复制目标：$1。')
      .replace(/The source Sidecar no longer matches the recorded file; the copied target was left in place: (.+?)\.(?=;|$)/g, '源伴随文件已不符合记录的文件，保留了复制目标：$1。')
      .replace(/The copied Sidecar no longer matches its recorded snapshot; it was left in place: (.+?)\.(?=;|$)/g, '复制的伴随文件已不符合记录的文件快照，已保留原位：$1。')
      .replace(/The Sidecar source is missing; its hardlink was left in place: (.+?)\.(?=;|$)/g, '伴随文件源已缺失，保留了硬链接：$1。')
      .replace(/The source Sidecar no longer matches the recorded file; the hardlink was left in place: (.+?)\.(?=;|$)/g, '源伴随文件已不符合记录的文件，保留了硬链接：$1。')
      .replace(/The Sidecar hardlink no longer matches the recorded source inode; it was left in place: (.+?)\.(?=;|$)/g, '伴随文件硬链接已不再指向记录的源 inode，已保留原位：$1。')
      .replace(/Startup reconciliation found a copied Sidecar target with an incorrect snapshot; the file was preserved for review: (.+?)\.(?=;|$)/g, '启动对账发现复制的伴随文件目标快照不符，已保留文件供核查：$1。')
      .replace(/Startup reconciliation found a hardlink Sidecar target with an incorrect inode or snapshot; the file was preserved for review: (.+?)\.(?=;|$)/g, '启动对账发现硬链接伴随文件目标的 inode 或快照不符，已保留文件供核查：$1。')
      .replace(/Startup reconciliation could not verify a Sidecar target; the file was preserved for review: (.+?)\.(?=;|$)/g, '启动对账无法核验伴随文件目标，已保留文件供核查：$1。')
      .replace(/Unsupported template variable: <([^>]+)>/g, '不支持的模板变量：<$1>')
      .replace(/Cannot inspect target directory: (.+)/g, '无法检查目标目录：$1')
      .replace(/Unable to stage (.+) safely during Restore \(([^)]+)\)\./g, '恢复时无法安全暂存 $1（$2）。')
      .replace(/Unable to stage (.+) safely \(([^)]+)\)\./g, '无法安全暂存 $1（$2）。')
      .replace(/The track move failed \(([^)]+)\)\./g, '曲目移动失败（$1）。')
      .replace(/The original Sidecar path is occupied; the file was left in place: (.+?)(?=; |$)/g, '伴随文件原路径已被占用，未移动文件：$1')
      .replace(/The Sidecar could not be restored: (.+?)(?=; |$)/g, '无法恢复伴随文件：$1')
      .replace(/Startup reconciliation preserved a staged Sidecar for Restore: (.+?)(?=; |$)/g, '启动对账已保留暂存伴随文件以便恢复：$1')
      .replace(/Cannot create the target root: (.+)/g, (_match, detail: string) =>
        `无法创建目标根目录：${localizeAlertMessage(detail, false)}`)
      .replace(/Target Local Music Folder registration failed: (.+)/g, (_match, detail: string) =>
        `目标本地音乐目录注册失败：${localizeAlertMessage(detail, false)}`)
      .replace(/Index refresh after organize failed: (.+)/g, (_match, detail: string) =>
        `整理后索引刷新失败：${localizeAlertMessage(detail, false)}`)
      .replace(/Index refresh after Restore failed: (.+)/g, (_match, detail: string) =>
        `恢复后索引刷新失败：${localizeAlertMessage(detail, false)}`);
  }

  const exact = EXACT_ALERT_TRANSLATIONS[trimmed];
  if (exact) return exact;

  let text = trimmed;

  // Parameterized backend alerts & errors
  text = text
    .replace(
      /访问密码错误[（(]15 分钟内还可尝试\s*(\d+)\s*次[）)]/g,
      'Incorrect password ($1 attempts left in 15 min)',
    )
    .replace(
      /登录尝试过于频繁，请在\s*(\d+)\s*分钟后重试/g,
      'Too many login attempts; try again in $1 min',
    )
    .replace(/无法校验目录路径：(.+)/g, 'Cannot validate directory path: $1')
    .replace(/无法解析目录路径：(.+)/g, 'Cannot resolve directory path: $1')
    .replace(/目录不存在：(.+)/g, 'Directory not found: $1')
    .replace(/路径不是文件夹：(.+)/g, 'Path is not a folder: $1')
    .replace(/无法创建隔离目录：(.+)/g, 'Unable to create quarantine directory: $1')
    .replace(/隔离目录不可写或路径无效：(.+)/g, 'Quarantine directory is not writable or the path is invalid: $1')
    .replace(/目录不可访问或已被移除：(.+)/g, 'Local music folder is inaccessible or was removed: $1')
    .replace(/跳过无法解析的目录\s+(.+)/g, 'Skipped directory that could not be resolved: $1')
    .replace(/跳过无法校验的目录\s+(.+):\s*(.+)/g, 'Skipped directory that could not be checked: $1 ($2)')
    .replace(/跳过无法校验的目录\s+(.+)/g, 'Skipped directory that could not be checked: $1')
    .replace(/跳过无权限目录\s+(.+):\s*(.+)/g, 'Skipped inaccessible directory: $1 ($2)')
    .replace(/扫描超过单目录上限\s*(\d+)\s*首曲目，已截断；未访问曲目索引已保留。/g, 'Scan exceeded the per-folder limit of $1 tracks and was truncated; unvisited track indexes were preserved.')
    .replace(/加密口令至少需要\s*(\d+)\s*位字符/g, 'Encryption passphrase must be at least $1 characters')
    .replace(/暂不支持更新平台\s*(\S+)/g, 'Updating platform $1 is not supported')
    .replace(/源账号不存在:\s*(.+)/g, 'Source account not found: $1')
    .replace(/目标账号不存在:\s*(.+)/g, 'Target account not found: $1')
    .replace(/启动对账无法确认临时文件所有权或其他副本，已保留供人工核查：(.+)/g, 'Startup reconciliation could not verify temporary-file ownership or another copy; it was preserved for manual review: $1')
    .replace(/启动对账无法证明伴随文件目标归属：(.+)/g, 'Startup reconciliation could not prove ownership of the sidecar target: $1')
    .replace(/启动对账无法确认源挂载仍可用（([^）]+)），已保留索引并标记失败。/g, 'Startup reconciliation could not verify the source mount ($1); the index entry was kept and the item marked failed.')
    .replace(/启动对账无法清理已验证的临时文件：(.+)/g, 'Startup reconciliation could not remove a verified temporary file: $1')
    .replace(/启动对账无法验证伴随文件：(.+)/g, 'Startup reconciliation could not verify sidecar: $1')
    .replace(/启动对账读取文件失败（([^）]+)），已保留供人工核查。/g, 'Startup reconciliation could not read a file ($1); it was preserved for manual review.')
    .replace(/启动对账后的目标目录索引刷新失败：(.+)/g, (_match, detail: string) =>
      `Target folder index refresh failed after startup reconciliation: ${localizeAlertMessage(detail, true)}`,
    )
    .replace(/伴随文件跨文件系统复制期间发生变化，源文件与目标文件均已保留：(.+?)(?=; |$)/g, 'Sidecar changed during cross-filesystem copy; source and target were preserved: $1')
    .replace(/伴随文件跨文件系统恢复期间发生变化，隔离文件与恢复目标均已保留：(.+?)(?=; |$)/g, 'Sidecar changed during cross-filesystem restore; quarantined file and restore target were preserved: $1')
    .replace(/伴随文件目标落位后发生变化，源文件与当前目标均已保留：(.+?)(?=; |$)/g, 'The sidecar target changed after publication; the source and current target were preserved: $1')
    .replace(/伴随文件恢复目标落位后发生变化，隔离文件与当前目标均已保留：(.+?)(?=; |$)/g, 'The sidecar restore target changed after publication; the quarantined file and current target were preserved: $1')
    .replace(/文件操作失败（([^）]+)）：.*?(?=; |$)/g, 'File operation failed ($1).')
    .replace(/文件系统拒绝此操作（([^）]+)）。/g, 'The file system denied the operation ($1).')
    .replace(/伴随文件迁移失败（([^）]+)）：(.+?)(?=; |$)/g, 'Sidecar move failed ($2; $1).')
    .replace(/伴随文件在迁移时发生变化，已跳过：(.+?)(?=; |$)/g, 'Skipped the sidecar because it changed during quarantine: $1')
    .replace(/伴随文件恢复失败（([^）]+)）：(.+?)(?=; |$)/g, 'Sidecar restore failed ($2; $1).')
    .replace(/伴随文件在恢复时发生变化，已跳过：(.+?)(?=; |$)/g, 'Skipped the sidecar because it changed during restore: $1')
    .replace(/隔离伴随文件已缺失：(.+?)(?=; |$)/g, 'The quarantined sidecar is missing: $1')
    .replace(/隔离伴随文件已被替换或修改，未执行彻底清除：(.+?)(?=; |$)/g, 'The quarantined sidecar was replaced or modified; it was not purged: $1')
    .replace(/伴随文件目标已存在，未覆盖现有文件：(.+?)(?=; |$)/g, 'Sidecar destination already exists; left untouched: $1')
    .replace(/伴随文件恢复目标已存在，未覆盖：(.+?)(?=; |$)/g, 'Sidecar restore destination already exists; left untouched: $1')
    .replace(/恢复后索引刷新失败（([^）]+)）：(.+)/g, (_match, folderId: string, detail: string) =>
      `Index refresh after restore failed for ${folderId}: ${localizeAlertMessage(detail, true)}`,
    )
    .replace(/隔离目标已存在，未覆盖现有文件。/g, 'Quarantine destination already exists; the existing file was left untouched.')
    .replace(/重复文件在隔离落位时发生变化，已跳过隔离。/g, 'Skipped the duplicate because it changed while being placed in quarantine.')
    .replace(/重复文件(?:为空、缺失、不可读或)?自去重扫描后已变化，已跳过隔离。/g, 'Skipped the duplicate because it is empty, missing, unreadable, or changed since the deduplication scan.')
    .replace(/保留曲目缺失、不可读、为空或自扫描后已变化，已跳过隔离。/g, 'Skipped the duplicate because its keeper is missing, unreadable, empty, or changed since the scan.')
    .replace(/不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。/g, 'Cannot quarantine a hardlink that shares the keeper inode across filesystems.')
    .replace(/不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。/g, 'Cannot quarantine a hardlink that shares an inode with another path across filesystems.')
    .replace(/隔离音频文件已被替换或修改，未执行彻底清除。/g, 'The quarantined audio file was replaced or modified; it was not purged.')
    .replace(/隔离音频及伴随文件均已不存在，无文件可清除。/g, 'No quarantined audio or sidecar files remain to purge.')
    .replace(/隔离音频文件已缺失；剩余伴随文件仍可恢复或清除。/g, 'The quarantined audio is missing; remaining sidecars can still be restored or purged.')
    .replace(/文件操作批次正在修改，请稍后重试/g, 'This file operation batch is being modified; try again shortly')
    .replace(/原始路径已有新文件，未覆盖。/g, 'The original path has a new file; it was left untouched.')
    .replace(/隔离音频在恢复时发生变化，已保留；可继续恢复伴随文件。/g, 'The quarantined audio changed during restore and was preserved; sidecars can still be restored.')
    .replace(/隔离音频文件已缺失，未计入彻底清除。/g, 'The quarantined audio is missing and was not counted as purged.')
    .replace(/重复曲目或保留曲目无法验证（([^）]+)），已跳过隔离。/g, 'Skipped quarantine because the duplicate or keeper identity could not be verified ($1).')
    .replace(/重复曲目与保留曲目已指向同一物理目录项，已跳过隔离。/g, 'Skipped quarantine because the duplicate and keeper resolve to the same directory entry.')
    .replace(/(重复曲目|保留曲目)所在目录已消失，已跳过隔离。/g, (_match, role: string) =>
      `Skipped quarantine because the ${role === '保留曲目' ? 'keeper' : 'duplicate'} parent directory disappeared.`,
    )
    .replace(/(重复曲目|保留曲目)所在目录无法访问（([^）]+)），已跳过隔离。/g, (_match, role: string, code: string) =>
      `Skipped quarantine because the ${role === '保留曲目' ? 'keeper' : 'duplicate'} parent directory is inaccessible (${code}).`,
    )
    .replace(/(重复曲目|保留曲目)文件已消失，已跳过隔离。/g, (_match, role: string) =>
      `Skipped quarantine because the ${role === '保留曲目' ? 'keeper' : 'duplicate'} file disappeared.`,
    )
    .replace(/(重复曲目|保留曲目)无法访问（([^）]+)），已跳过隔离。/g, (_match, role: string, code: string) =>
      `Skipped quarantine because the ${role === '保留曲目' ? 'keeper' : 'duplicate'} file is inaccessible (${code}).`,
    )
    .replace(/隔离曲目的保留曲目集合不完整/g, 'The keeper set for the quarantine request is incomplete')
    .replace(/附加源账号不存在:\s*(.+)/g, 'Additional source account not found: $1')
    .replace(/同步规则不存在:\s*(.+)/g, 'Sync rule not found: $1')
    .replace(/账号不存在:\s*(.+)/g, 'Account not found: $1')
    .replace(/无效的状态筛选参数:\s*(.+)/g, 'Invalid status filter: $1')
    .replace(/无效的平台筛选参数:\s*(.+)/g, 'Invalid platform filter: $1')
    .replace(
      /已完成(覆盖替换导入|合并导入)[：:]\s*(\d+)\s*个账号[、,]\s*(\d+)\s*条规则[、,]\s*(\d+)\s*条曲目映射[、,]\s*(\d+)\s*份快照/g,
      (_m, mode, a, r, mp, sn) =>
        `${mode === '覆盖替换导入' ? 'Replace import' : 'Merge import'} completed: ${a} account(s), ${r} rule(s), ${mp} mapping(s), ${sn} snapshot(s)`,
    )
    .replace(
      /已完成导入[：:]\s*(\d+)\s*个账号/g,
      'Import completed: $1 account(s)',
    )
    .replace(
      /无法连接 Ollama \(([^)]+)\) HTTP (\d+)/g,
      'Cannot connect to Ollama ($1) HTTP $2',
    )
    .replace(
      /模型\s+([^\s]+)\s+未返回合法的结构化 JSON，请检查地址、API Key 或模型名称。?/g,
      'Model $1 did not return valid structured JSON; check endpoint, API key, or model name.',
    )
    .replace(
      /连接成功[（(](\d+)ms[）)][：:]\s*成功识别跨语种译名并选中下标\s*(\d+)[（(]([^）)]*)[）)]/g,
      'Connected ($1ms): matched cross-language title and selected index $2 ($3)',
    )
    .replace(
      /无法连接 MusicBrainz 服务 \(([^)]+)\)/g,
      'Cannot connect to MusicBrainz ($1)',
    )
    .replace(/未知错误/g, 'unknown error')
    .replace(/Discogs 接口请求失败 \(HTTP (\d+)\)/g, 'Discogs API request failed (HTTP $1)')
    .replace(/Telegram 返回 HTTP (\d+):\s*/g, 'Telegram returned HTTP $1: ')
    .replace(/Bark 返回 HTTP (\d+):\s*/g, 'Bark returned HTTP $1: ')
    .replace(/Webhook 返回 HTTP (\d+):\s*/g, 'Webhook returned HTTP $1: ')
    .replace(/通知发送失败[：:]\s*/g, 'Failed to send notification: ')
    .replace(/WebDAV 连接失败[：:]\s*/g, 'WebDAV connection failed: ')
    .replace(
      /(创建 WebDAV 目录|WebDAV 连接测试|WebDAV 上传备份|列出 WebDAV 备份)失败[（(]HTTP 401[）)][：:]用户名或应用密码错误/g,
      (_m, act) => `${act === '创建 WebDAV 目录' ? 'Create WebDAV directory' : act === 'WebDAV 上传备份' ? 'WebDAV upload' : act === '列出 WebDAV 备份' ? 'List WebDAV backups' : 'WebDAV test'} failed (HTTP 401): invalid username or app password`,
    )
    .replace(
      /(创建 WebDAV 目录|WebDAV 连接测试|WebDAV 上传备份|列出 WebDAV 备份)失败[（(]HTTP 403[）)][：:]无权访问或写入目标目录/g,
      (_m, act) => `${act === '创建 WebDAV 目录' ? 'Create WebDAV directory' : act === 'WebDAV 上传备份' ? 'WebDAV upload' : act === '列出 WebDAV 备份' ? 'List WebDAV backups' : 'WebDAV test'} failed (HTTP 403): permission denied`,
    )
    .replace(
      /(创建 WebDAV 目录|WebDAV 连接测试|WebDAV 上传备份|列出 WebDAV 备份)失败[（(]HTTP 404[）)][：:]目标路径不存在，请检查 WebDAV 地址或远端目录/g,
      (_m, act) => `${act === '创建 WebDAV 目录' ? 'Create WebDAV directory' : act === 'WebDAV 上传备份' ? 'WebDAV upload' : act === '列出 WebDAV 备份' ? 'List WebDAV backups' : 'WebDAV test'} failed (HTTP 404): path not found`,
    )
    .replace(
      /(创建 WebDAV 目录|WebDAV 连接测试|WebDAV 上传备份|列出 WebDAV 备份)失败[（(]HTTP (\d+)[）)]/g,
      (_m, act, st) => `${act === '创建 WebDAV 目录' ? 'Create WebDAV directory' : act === 'WebDAV 上传备份' ? 'WebDAV upload' : act === '列出 WebDAV 备份' ? 'List WebDAV backups' : 'WebDAV test'} failed (HTTP ${st})`,
    )
    .replace(
      /已重置\s*(\d+)\s*条旧映射记录，即将重新匹配同步/g,
      'Reset $1 old mapping(s); starting re-match sync',
    )
    .replace(
      /已直接补回\s*(\d+)\s*首曲目到目标歌单/g,
      'Restored $1 track(s) directly to target playlist',
    )
    .replace(
      /已从(源歌单|目标歌单)移除\s*(\d+)\s*首曲目/g,
      (_m, side, n) => `Removed ${n} track(s) from ${side === '源歌单' ? 'source playlist' : 'target playlist'}`,
    )
    .replace(
      /已转存\s*(\d+)\s*首曲目/g,
      'Copied $1 track(s)',
    )
    .replace(
      /已成功写入\s*(\d+)\s*首曲目/g,
      'Added $1 track(s)',
    )
    .replace(
      /平台\s*(\S+)\s*暂不支持从歌单移除曲目/g,
      'Removing tracks is not supported on platform $1',
    )
    .replace(
      /拉取来源歌单「([^」]+)」\(([^)]+)\)\s*失败:\s*/g,
      'Failed to load source playlist "$1" ($2): ',
    )
    .replace(
      /Pathfinder 网页搜索加速校验成功！实测搜到「([^」]+)」等\s*(\d+)\s*首（0 Dev Mode 搜歌配额消耗）。?/g,
      'Pathfinder web search verified! Found "$1" and $2 track(s) (0 Dev Mode search quota used).',
    )
    .replace(/网页凭证已过期 \(HTTP (\d+)\)/g, 'Web search token expired (HTTP $1)')
    .replace(/Pathfinder 搜索返回 HTTP (\d+)/g, 'Pathfinder search returned HTTP $1')
    .replace(/Pathfinder GraphQL 错误:\s*/g, 'Pathfinder GraphQL error: ')
    .replace(/校验网页搜索加速失败[：:]\s*/g, 'Web search verification failed: ')
    .replace(/Spotify OAuth 换取 Token 失败 HTTP (\d+):\s*/g, 'Spotify OAuth token exchange failed HTTP $1: ')
    .replace(/Spotify Token 刷新失败 HTTP (\d+):\s*/g, 'Spotify token refresh failed HTTP $1: ')
    .replace(/Spotify 授权失效[：:]\s*/g, 'Spotify authorization failed: ')
    .replace(/Tidal OAuth 换取 Token 失败 HTTP (\d+):\s*/g, 'Tidal OAuth token exchange failed HTTP $1: ')
    .replace(/Tidal 刷新 Token 失败 HTTP (\d+):\s*/g, 'Tidal token refresh failed HTTP $1: ')
    .replace(/Tidal 触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'Tidal rate limited (HTTP 429); retrying in $1s...')
    .replace(/Tidal 触发限流 \(HTTP 429\)，需等待约\s*(\d+)\s*秒/g, 'Tidal rate limited (HTTP 429); retry in ~$1s')
    .replace(/Deezer 触发限流 \(([^)]+)\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'Deezer rate limited ($1); retrying in $2s...')
    .replace(/Deezer 仍在限流冷却期，需等待约\s*(\d+)\s*秒/g, 'Deezer rate limit cooldown active; retry in ~$1s')
    .replace(/Deezer 触发限流 \(HTTP 429\)，需等待约\s*(\d+)\s*秒/g, 'Deezer rate limited (HTTP 429); retry in ~$1s')
    .replace(/Deezer 触发限流 \(code 4\):\s*/g, 'Deezer rate limited (code 4): ')
    .replace(/Qobuz 触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'Qobuz rate limited (HTTP 429); retrying in $1s...')
    .replace(/Qobuz 仍在限流冷却期，需等待约\s*(\d+)\s*秒/g, 'Qobuz rate limit cooldown active; retry in ~$1s')
    .replace(/Qobuz 触发限流 \(HTTP 429\)，需等待约\s*(\d+)\s*秒/g, 'Qobuz rate limited (HTTP 429); retry in ~$1s')
    .replace(/QQ 音乐触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'QQ Music rate limited (HTTP 429); retrying in $1s...')
    .replace(/QQ 音乐触发限流 \(HTTP 429\)，需等待约\s*(\d+)\s*秒/g, 'QQ Music rate limited (HTTP 429); retry in ~$1s')
    .replace(/网易云音乐触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'NetEase Music rate limited (HTTP 429); retrying in $1s...')
    .replace(/Apple Music 触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'Apple Music rate limited (HTTP 429); retrying in $1s...')
    .replace(/YouTube Music 触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'YouTube Music rate limited (HTTP 429); retrying in $1s...')
    .replace(/YouTube 触发限流 \(HTTP 429\)，等待\s*(\d+)\s*秒后自动重试\.\.\./g, 'YouTube rate limited (HTTP 429); retrying in $1s...')
    .replace(/正在批量预查\s*(\d+)\s*首曲目的 ISRC\.\.\./g, 'Batch-prefetching ISRCs for $1 tracks...')
    .replace(/批量预查 ISRC 触发限流，已自动降级为逐曲匹配/g, 'Batch ISRC prefetch hit rate limit; falling back to per-track matching')
    .replace(/正在读取目标歌单「([^」]+)」\.\.\./g, 'Loading target playlist "$1"...')
    .replace(/Deezer ARL 会话已失效:\s*/g, 'Deezer ARL session expired: ')
    .replace(/Deezer Gateway 调用 (\S+) 失败:\s*/g, 'Deezer Gateway call $1 failed: ')
    .replace(/Deezer 访问凭证无效 \(HTTP (\d+)\)/g, 'Deezer credentials invalid (HTTP $1)')
    .replace(/Deezer Access Token 无效或已过期 \(code ([^)]+)\):\s*/g, 'Deezer Access Token invalid or expired (code $1): ')
    .replace(/Deezer API 错误 \(code ([^)]+)\):\s*/g, 'Deezer API error (code $1): ')
    .replace(/Apple Music Token 校验失败[：:]\s*/g, 'Apple Music token check failed: ')
    .replace(/Jellyfin 连接正常 \(([^)]+)\)/g, 'Jellyfin connected ($1)')
    .replace(/Jellyfin 连接校验失败[：:]\s*/g, 'Jellyfin connection check failed: ')
    .replace(/Jellyfin 新建歌单「([^」]+)」失败[：:]响应缺少歌单 ID/g, 'Failed to create Jellyfin playlist "$1": missing playlist ID')
    .replace(/Navidrome 连接正常/g, 'Navidrome connected')
    .replace(/Navidrome 连接校验失败[：:]\s*/g, 'Navidrome connection check failed: ')
    .replace(/Navidrome 已创建歌单「([^」]+)」/g, 'Created Navidrome playlist "$1"')
    .replace(/网易云音乐 API HTTP (\d+)/g, 'NetEase Music API HTTP $1')
    .replace(/网易云音乐凭证校验失败[：:]\s*/g, 'NetEase Music check failed: ')
    .replace(/获取网易云音乐歌单列表失败 \(code=([^)]+)\)，Cookie 可能已过期/g, 'Failed to load NetEase playlists (code=$1); cookie may be expired')
    .replace(/批量拉取网易云歌曲详情失败 \(code=([^)]+)\)/g, 'Failed to fetch NetEase track details (code=$1)')
    .replace(/网易云音乐搜索接口 HTTP (\d+)/g, 'NetEase Music search API HTTP $1')
    .replace(/网易云音乐移除曲目触发频率限制 \(code=([^)]+)\)/g, 'NetEase Music track removal rate limited (code=$1)')
    .replace(/网易云音乐移除歌单曲目失败 \(code=([^)]+)\):\s*/g, 'Failed to remove NetEase playlist tracks (code=$1): ')
    .replace(/获取 QQ 音乐歌单列表失败 HTTP (\d+)/g, 'Failed to load QQ Music playlists HTTP $1')
    .replace(/QQ 音乐返回错误码 (\S+)，Cookie 可能已过期/g, 'QQ Music returned error code $1; cookie may be expired')
    .replace(/拉取 QQ 音乐歌单 (\S+) 失败 HTTP (\d+)/g, 'Failed to load QQ Music playlist $1 HTTP $2')
    .replace(/QQ 音乐歌单接口返回错误码 (\S+)/g, 'QQ Music playlist API returned error code $1')
    .replace(/QQ 音乐创建歌单失败 \(code=([^)]+)\):\s*/g, 'Failed to create QQ Music playlist (code=$1): ')
    .replace(/YouTube Music 移除曲目失败 \(([^)]+)\)/g, 'Failed to remove YouTube Music track ($1)')
    .replace(/已触发媒体库扫描/g, 'Triggered library scan')
    .replace(/已重试\s*(\d+)\s*条规则/g, 'Retried $1 rule(s)')
    .replace(/补回\s*(\d+)\s*首/g, 'restored $1 track(s)');

  // Run through existing domain localizers for events, health, dead details, match notes, audit text, run errors
  text = localizeEventMessage(text, true);
  text = localizeHealthMessage(text, true);
  text = localizeDeadDetail(text, true);
  text = localizeMatchReason(text, true);
  text = localizeAuditMessage(text, true);
  return text;
}
