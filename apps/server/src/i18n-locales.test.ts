import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, '../../web/src');
const localesDir = path.resolve(webSrcDir, 'locales');

function loadLocale(fileName: string): Record<string, string> {
  const fullPath = path.join(localesDir, fileName);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, string>;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{\{(\w+)\}\}/g);
  return [...new Set([...matches].map((m) => m[1]!))].sort();
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'locales' || entry.name === 'assets') continue;
      out.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      if (full.endsWith(path.join('lib', 'i18n.tsx'))) continue;
      out.push(full);
    }
  }
  return out;
}

describe('Web UI i18n Locale Packs', () => {
  it('maintains 100% key and placeholder parity between zh-CN.json and en-US.json with zero CJK leaks in English', () => {
    const zh = loadLocale('zh-CN.json');
    const en = loadLocale('en-US.json');

    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();

    expect(zhKeys.length).toBeGreaterThan(500);
    expect(enKeys).toEqual(zhKeys);

    const placeholderMismatches: string[] = [];
    const emptyValues: string[] = [];
    const emDashLeaks: string[] = [];
    const cjkInEnglish: string[] = [];

    for (const key of zhKeys) {
      const zhVal = zh[key]!;
      const enVal = en[key]!;

      if (!zhVal.trim()) emptyValues.push(`zh-CN:${key}`);
      if (!enVal.trim()) emptyValues.push(`en-US:${key}`);
      if (zhVal.includes('—')) emDashLeaks.push(`zh-CN:${key}`);
      if (enVal.includes('—')) emDashLeaks.push(`en-US:${key}`);

      const zhPh = extractPlaceholders(zhVal);
      const enPh = extractPlaceholders(enVal);
      if (zhPh.join(',') !== enPh.join(',')) {
        placeholderMismatches.push(`${key}: zh=[${zhPh}] en=[${enPh}]`);
      }

      // Allow legitimate mentions of Chinese script names, block accidental CJK prose
      const strippedEn = enVal.replace(/简体中文|繁體中文|中文/g, '');
      if (/[\u4e00-\u9fff]/.test(strippedEn)) {
        cjkInEnglish.push(`${key}: ${enVal}`);
      }
    }

    expect(emptyValues).toEqual([]);
    expect(emDashLeaks).toEqual([]);
    expect(placeholderMismatches).toEqual([]);
    expect(cjkInEnglish).toEqual([]);
  });

  it('contains zero hardcoded CJK string/JSX literals outside locales/ and lib/i18n.tsx', () => {
    const cjkRe = /[\u4e00-\u9fff]/;
    const violations: string[] = [];

    for (const file of walkTsFiles(webSrcDir)) {
      const text = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const rel = path.relative(webSrcDir, file);
      const visit = (node: ts.Node) => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node) ||
          ts.isJsxText(node)
        ) {
          const val = node.text ?? '';
          if (cjkRe.test(val)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel}:${line}: ${JSON.stringify(val.trim().slice(0, 60))}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });

  it('localizes backend Match Notes, Live Logs, Run Errors, Health, and Audit strings into clean English with zero leftover Chinese boilerplate', async () => {
    const i18nModulePath = '../../web/src/lib/i18n.tsx';
    const {
      localizeMatchReason,
      localizeEventMessage,
      localizeRunError,
      localizeAuditMessage,
      localizeHealthMessage,
      localizeAlertMessage,
    } = (await import(i18nModulePath)) as {
      localizeMatchReason: (raw: string | null | undefined, isEn: boolean) => string;
      localizeEventMessage: (raw: string | null | undefined, isEn: boolean) => string;
      localizeRunError: (raw: string | null | undefined, isEn: boolean) => string;
      localizeAuditMessage: (raw: string | null | undefined, isEn: boolean) => string;
      localizeHealthMessage: (raw: string | null | undefined, isEn: boolean) => string;
      localizeAlertMessage: (raw: string | null | undefined, isEn: boolean) => string;
    };

    const matchNotes = [
      '标题 100% / 歌手 94% · 版本判定=STUDIO(无现场/混音/伴奏特征，默认归类为录音室版) · 偏好创作者 #1 命中: Sony Music · 官方版权方/认证频道 · 1920×1080',
      '标题 100% / 歌手 100% · 版本判定=STUDIO(无现场/混音/伴奏特征，默认归类为录音室版) · 歌手本人官方号 · 官方MV命中 · 高播优质源 · 3840×2160',
      '标题 100% / 歌手 94% · 版本判定=LIVE(视频标题/标签命中现场演出特征) · 现场版与纯享偏好不符 · 疑似粉丝剪辑/标题党 · 翻唱/演奏分区',
      '标题 100% / 歌手 100% · 版本判定=STUDIO(无现场/混音/伴奏特征，默认归类为录音室版) · 高音质/官方音源 · 3840×2160',
      '未找到满足画质/音质标准的视频，已跳过低清来源（画质/音质过低 (320×218)，低于最低标准 720P）',
      '未找到符合条件的视频，已过滤（视频时长偏差过大 (5:11 vs 原曲 4:44，相差 +27 秒，疑似夹杂剧情/其他片段或合集)）',
      'AI 精选：候选版本与源歌曲版本类型一致且为录音室原版',
      '[B→A] 差异对比转存至源歌单 · AI 精选：候选版本为原版录音室版本，符合desiredVersion要求',
      'AI 认为候选均不匹配：候选版本为现场版(Live)，不符合PREFER_STUDIO策略',
      '防偏差拦截：歌手不一致（源曲：Taylor Swift，候选：Tiffany Alvord），已转入待审核',
      '防偏差拦截：时长与源曲偏差过大（相差 126 秒），已转入待审核',
      '视频音乐库手动替换为更佳版本',
      '曾已同步，但目标歌单中已不存在（可能已在目标端删除）',
      '源歌单已删除（镜像/双向模式下下次同步将移除）',
    ];
    for (const note of matchNotes) {
      const en = localizeMatchReason(note, true);
      expect(en, `Match Note leaked CJK: ${note} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const liveLogs = [
      'Bilibili 搜索触发安全限流，自动冷却 35 秒后继续（已保存 12 首，可随时点击停止）',
      'Bilibili 写入触发安全限流，自动冷却 65 秒后继续（已保存 40 首，可随时点击停止）',
      '已先写入本批匹配成功的 12 首；Bilibili 连续 4 首搜索返回空结果，疑似触发静默风控，已撤回误判记录，剩余 100 首将在下次同步自动续传',
      '已先写入本批匹配成功的 5 首；Bilibili 触发静默风控/人机校验 (v_voucher)，已进入 35 秒安全冷却，防止误判未找到，剩余 80 首将在下次同步自动续传',
      '已写入 40 首；写入阶段触发限流（Bilibili 写入触发限流 (HTTP 412)），下次同步将继续',
      '已实际写入 0 首；写入目标歌单失败（YouTube 写入播放列表失败 (STATUS_FAILED)：请确认该列表可编辑且 Cookie 有效），已中止本轮同步以防继续空跑',
      '已跳过本轮定时同步「QQ to Bili」：平台仍在限流冷却期（剩余2分钟），避免延长封禁',
      '同步完成：新增 15 首，移除 2 首，降级 1，待审 0，未找到 3',
    ];
    for (const msg of liveLogs) {
      const en = localizeEventMessage(msg, true);
      expect(en, `Live Log leaked CJK: ${msg} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const runErrors = [
      '本轮同步存在 3 首曲目匹配/网络异常，为防误删存活曲目，已触发安全熔断并跳过镜像删除',
      '待镜像移除 50 首（超过已同步曲目 30% 安全阈值），为防误删已暂停自动移除',
      'Tidal 触发限流 (HTTP 429)，需等待约 4 秒',
    ];
    for (const err of runErrors) {
      const en = localizeRunError(err, true);
      expect(en, `Run Error leaked CJK: ${err} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const auditMsgs = [
      '同一歌单中存在 2 首重复曲目',
      '同一歌单中存在 3 首相似 / 多版本曲目',
      '歌手不一致（源曲：Artist A，当前：Artist B）',
      '源曲为录音室版，当前同步为伴奏/混音版',
      '时长与源曲偏差过大（相差 105 秒）',
      '疑似翻唱版本',
      '重复曲目副本',
    ];
    for (const msg of auditMsgs) {
      const en = localizeAuditMessage(msg, true);
      expect(en, `Audit msg leaked CJK: ${msg} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const healthMsgs = [
      '已登录 Bilibili：DemoUser',
      'Cookie 有效：已登录 DemoYT（支持稍后观看与自建播放列表读写）',
      '公开模式可用（仅支持读取公开收藏夹与搜索）',
    ];
    for (const msg of healthMsgs) {
      const en = localizeHealthMessage(msg, true);
      expect(en, `Health msg leaked CJK: ${msg} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const localFolderErrors = [
      '本地音乐目录不能与隔离目录重叠',
      '隔离目录不能与任何已注册本地音乐目录重叠',
      '目录优先级必须包含每个已注册目录且不能重复',
      '本地音乐目录正在扫描，无法删除',
      '本地音乐目录正在扫描，请稍后重试',
      '隔离目录设置参数无效',
      '目录优先级参数无效',
      '隔离目录设置无法读取',
      '隔离目录设置无效',
      '跳过无法解析的目录 /music/unresolved',
      '跳过无法校验的目录 /music/unreadable: EACCES',
      '跳过无权限目录 /music/private: EACCES',
      '重复曲目所在目录已消失，已跳过隔离。',
      '重复曲目文件已消失，已跳过隔离。',
      '保留曲目无法访问（EACCES），已跳过隔离。',
      '保留曲目所在目录无法访问（EACCES），已跳过隔离。',
      '重复曲目与保留曲目已指向同一物理目录项，已跳过隔离。',
      '隔离音频文件已缺失；剩余伴随文件仍可恢复或清除。',
      '隔离音频文件已被替换或修改，未执行彻底清除。',
      '隔离伴随文件已被替换或修改，未执行彻底清除：Song.lrc',
      '文件操作批次正在修改，请稍后重试',
      '原始路径已有新文件，未覆盖。',
      '隔离音频在恢复时发生变化，已保留；可继续恢复伴随文件。',
      '重复曲目或保留曲目无法验证（UNKNOWN），已跳过隔离。',
      '隔离音频文件已缺失，未计入彻底清除。',
      '隔离音频在恢复时发生变化，已保留；可继续恢复伴随文件。',
      '隔离曲目的保留曲目集合不完整',
      'The source changed during the copy; both source and target were retained.',
      'The target path is unsafe to remove; it was left in place.',
      '启动对账无法确认临时文件所有权或其他副本，已保留供人工核查：.tunesync.tmp.partial',
      '启动对账无法确认临时文件所有权或其他副本，已保留供人工核查：.tunesync.stage.only-copy',
      '启动对账无法证明伴随文件目标归属：signal.lrc',
      '启动对账无法确认源挂载仍可用（ENOENT），已保留索引并标记失败。',
      '启动对账无法确认源挂载仍可用（EACCES），已保留索引并标记失败。',
      '启动对账无法确认源挂载仍可用（UNKNOWN），已保留索引并标记失败。',
      '伴随文件目标落位后发生变化，源文件与当前目标均已保留：signal.lrc',
      '伴随文件恢复目标落位后发生变化，隔离文件与当前目标均已保留：signal.lrc',
    ];
    for (const message of localFolderErrors) {
      const en = localizeAlertMessage(message, true);
      expect(en, `Local folder error leaked CJK: ${message} => ${en}`).not.toMatch(/[\u4e00-\u9fff]/);
    }
    expect(localizeAlertMessage('无法创建隔离目录：EACCES: permission denied', true)).toBe('Unable to create quarantine directory: EACCES: permission denied');
    expect(localizeAlertMessage('无法校验目录路径：/music', true)).toBe('Cannot validate directory path: /music');
    expect(localizeAlertMessage('隔离目录不可写或路径无效：EACCES', true)).toBe('Quarantine directory is not writable or the path is invalid: EACCES');
    expect(localizeAlertMessage('目录不可访问或已被移除：/music/library', true)).toBe('Local music folder is inaccessible or was removed: /music/library');
    expect(localizeAlertMessage('所选本地音乐目录不存在', true)).toBe('Selected local music folder not found');
    expect(localizeAlertMessage('本地去重扫描参数无效', true)).toBe('Invalid local deduplication scan parameters');
    expect(localizeAlertMessage('所选本地音乐目录不存在', false)).toBe('所选本地音乐目录不存在');
    expect(localizeAlertMessage('本地去重扫描参数无效', false)).toBe('本地去重扫描参数无效');
    expect(localizeAlertMessage('2 indexed track(s) changed or missing since the last scan and were skipped.', true))
      .toBe('Skipped 2 indexed track(s) that changed or went missing since the last scan.');
    expect(localizeAlertMessage('3 track(s) changed or could not be read while calculating duplicate hashes.', true))
      .toBe('Skipped 3 track(s) that changed or could not be read while calculating duplicate hashes.');
    expect(localizeAlertMessage('2 indexed track(s) changed or missing since the last scan and were skipped.', false))
      .toBe('上次扫描后有 2 首曲目已更改或缺失，已跳过。');
    expect(localizeAlertMessage('3 track(s) changed or could not be read while calculating duplicate hashes.', false))
      .toBe('计算重复曲目哈希时有 3 首曲目已更改或无法读取，已跳过。');
    expect(localizeAlertMessage('扫描超过单目录上限 25000 首曲目，已截断；未访问曲目索引已保留。', true)).toBe('Scan exceeded the per-folder limit of 25000 tracks and was truncated; unvisited track indexes were preserved.');
    expect(localizeAlertMessage('恢复后索引刷新失败（lfold_1）：本地音乐目录正在扫描，请稍后重试', true))
      .toBe('Index refresh after restore failed for lfold_1: This local music folder is already being scanned; try again later');
    const compoundWarning = localizeAlertMessage(
      '隔离音频在恢复时发生变化，已保留；可继续恢复伴随文件。; 伴随文件恢复目标已存在，未覆盖：signal.lrc',
      true,
    );
    expect(compoundWarning).not.toMatch(/[\u4e00-\u9fff]/);
    const compoundSidecarWarning = localizeAlertMessage(
      'Sidecar transfer did not complete (EXISTS): Song; Live.lrc; Sidecar transfer did not complete (EIO): Song.txt',
      false,
    );
    expect(compoundSidecarWarning).toContain('伴随文件传输未完成（EXISTS）：Song; Live.lrc');
    expect(compoundSidecarWarning).toContain('伴随文件传输未完成（EIO）：Song.txt');
    expect(compoundSidecarWarning).not.toContain('Sidecar transfer did not complete');
    const mixedSidecarWarning = localizeAlertMessage(
      'Sidecar transfer failed: Song (Live).lrc (EIO).; Sidecar transfer did not complete (EXISTS): Song (Live).txt',
      false,
    );
    expect(mixedSidecarWarning).toBe('伴随文件传输失败：Song (Live).lrc（EIO）。; 伴随文件传输未完成（EXISTS）：Song (Live).txt');
    expect(mixedSidecarWarning).not.toMatch(/Sidecar transfer (?:failed|did not complete)/);
    const reverseMixedSidecarWarning = localizeAlertMessage(
      'Sidecar transfer did not complete (EXISTS): Song; Live.lrc; Sidecar transfer failed: Song (Live).txt (EIO).',
      false,
    );
    expect(reverseMixedSidecarWarning).toBe('伴随文件传输未完成（EXISTS）：Song; Live.lrc; 伴随文件传输失败：Song (Live).txt（EIO）。');
    expect(localizeAlertMessage('Source and target are on different filesystems.', false))
      .toBe('源目录与目标目录位于不同文件系统。');
    expect(localizeAlertMessage('IN_PLACE organization only supports MOVE transfer mode', false))
      .toBe('原地整理仅支持 MOVE 传输方式');
    expect(localizeAlertMessage('The selected source file could not be inspected (EACCES).', false))
      .toBe('无法检查所选源文件（EACCES）。');
    expect(localizeAlertMessage('The source changed during the copy; both source and target were retained.', false))
      .toBe('复制期间源文件发生变化；已保留源文件和目标文件。');
    expect(localizeAlertMessage('The target path is unsafe to remove; it was left in place.', false))
      .toBe('目标路径不适合安全删除，已保留原位。');
    expect(localizeAlertMessage('The source file is missing; the copied target was left in place.', false))
      .toBe('源文件已缺失，保留了复制目标。');
    expect(localizeAlertMessage('隔离音频文件已被替换或修改，未执行彻底清除。', true))
      .toBe('The quarantined audio file was replaced or modified; it was not purged.');
    const combinedPurgeWarning = localizeAlertMessage(
      '隔离音频文件已被替换或修改，未执行彻底清除。; 隔离伴随文件已被替换或修改，未执行彻底清除：song.lrc',
      true,
    );
    expect(combinedPurgeWarning).toBe(
      'The quarantined audio file was replaced or modified; it was not purged.; The quarantined sidecar was replaced or modified; it was not purged: song.lrc',
    );
    expect(combinedPurgeWarning).not.toMatch(/[\u4e00-\u9fff]/);
    expect(localizeAlertMessage('不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。', true))
      .toBe('Cannot quarantine a hardlink that shares an inode with another path across filesystems.');

    const joinedChineseSidecarWarnings = [
      [
        '伴随文件目标落位后发生变化，源文件与当前目标均已保留：song.lrc; 伴随文件目标落位后发生变化，源文件与当前目标均已保留：song.txt',
        'The sidecar target changed after publication; the source and current target were preserved: song.lrc; The sidecar target changed after publication; the source and current target were preserved: song.txt',
      ],
      [
        '隔离音频文件已被替换或修改，未执行彻底清除。; 隔离伴随文件已被替换或修改，未执行彻底清除：song.lrc; 隔离伴随文件已被替换或修改，未执行彻底清除：song.txt',
        'The quarantined audio file was replaced or modified; it was not purged.; The quarantined sidecar was replaced or modified; it was not purged: song.lrc; The quarantined sidecar was replaced or modified; it was not purged: song.txt',
      ],
      [
        '伴随文件迁移失败（EIO）：song.lrc; 伴随文件在迁移时发生变化，已跳过：song.txt',
        'Sidecar move failed (song.lrc; EIO).; Skipped the sidecar because it changed during quarantine: song.txt',
      ],
      [
        '伴随文件恢复失败（EACCES）：song.lrc; 伴随文件在恢复时发生变化，已跳过：song.txt',
        'Sidecar restore failed (song.lrc; EACCES).; Skipped the sidecar because it changed during restore: song.txt',
      ],
      [
        '文件操作失败（EIO）：song.lrc; 文件操作失败（EPERM）：song.txt',
        'File operation failed (EIO).; File operation failed (EPERM).',
      ],
    ];
    for (const [message, expected] of joinedChineseSidecarWarnings) {
      const en = localizeAlertMessage(message, true);
      expect(en).toBe(expected);
      expect(en).not.toMatch(/[\u4e00-\u9fff]/);
    }

    const joinedEnglishSidecarWarnings = [
      'The original Sidecar path is occupied; the file was left in place: song.lrc; The Sidecar could not be restored: song.txt; Startup reconciliation preserved a staged Sidecar for Restore: song.flac',
      '伴随文件原路径已被占用，未移动文件：song.lrc; 无法恢复伴随文件：song.txt; 启动对账已保留暂存伴随文件以便恢复：song.flac',
    ];
    const zhSidecarWarning = localizeAlertMessage(joinedEnglishSidecarWarnings[0], false);
    expect(zhSidecarWarning).toBe(joinedEnglishSidecarWarnings[1]);
    expect(zhSidecarWarning).not.toMatch(/Sidecar|Startup reconciliation/);
    expect(localizeAlertMessage('隔离伴随文件已被替换或修改，未执行彻底清除：Song.lrc', true))
      .toBe('The quarantined sidecar was replaced or modified; it was not purged: Song.lrc');
    expect(localizeAlertMessage('The source file no longer matches the recorded track; the copied target was left in place.', false))
      .toBe('源文件已不符合记录的曲目，保留了复制目标。');
    expect(localizeAlertMessage('The source file no longer matches the recorded track; the hardlink was left in place.', false))
      .toBe('源文件已不符合记录的曲目，保留了硬链接。');
    const combinedRestoreWarnings = [
      [
        'The source file no longer matches the recorded track; the copied target was left in place.; The source Sidecar no longer matches the recorded file; the copied target was left in place: Song.lrc.',
        '源文件已不符合记录的曲目，保留了复制目标。; 源伴随文件已不符合记录的文件，保留了复制目标：Song.lrc。',
      ],
      [
        'The source file is missing; the copied target was left in place.; The Sidecar source is missing; its copied target was left in place: Song.lrc.',
        '源文件已缺失，保留了复制目标。; 伴随文件源已缺失，保留了复制目标：Song.lrc。',
      ],
      [
        'The source file no longer matches the recorded track; the hardlink was left in place.; The source Sidecar no longer matches the recorded file; the hardlink was left in place: Song.lrc.',
        '源文件已不符合记录的曲目，保留了硬链接。; 源伴随文件已不符合记录的文件，保留了硬链接：Song.lrc。',
      ],
      [
        'The source file is missing; the hardlink was left in place.; The Sidecar source is missing; its hardlink was left in place: Song.lrc.',
        '源文件已缺失，保留了硬链接。; 伴随文件源已缺失，保留了硬链接：Song.lrc。',
      ],
      [
        'The copied target no longer matches its recorded snapshot; it was left in place.; The copied Sidecar no longer matches its recorded snapshot; it was left in place: Song.lrc.',
        '复制目标已不符合记录的文件快照，已保留原位。; 复制的伴随文件已不符合记录的文件快照，已保留原位：Song.lrc。',
      ],
      [
        'The hardlink no longer matches the recorded source inode; it was left in place.; The Sidecar hardlink no longer matches the recorded source inode; it was left in place: Song.lrc.',
        '硬链接已不再指向记录的源 inode，已保留原位。; 伴随文件硬链接已不再指向记录的源 inode，已保留原位：Song.lrc。',
      ],
    ];
    for (const [message, expected] of combinedRestoreWarnings) {
      expect(localizeAlertMessage(message, false)).toBe(expected);
    }
    expect(localizeAlertMessage('The source Sidecar no longer matches the recorded file; the copied target was left in place: Song.lrc.', false))
      .toBe('源伴随文件已不符合记录的文件，保留了复制目标：Song.lrc。');
    expect(localizeAlertMessage('The source Sidecar no longer matches the recorded file; the hardlink was left in place: Song.lrc.', false))
      .toBe('源伴随文件已不符合记录的文件，保留了硬链接：Song.lrc。');
    expect(localizeAlertMessage('The Sidecar source is missing; its hardlink was left in place: Song.lrc.', false))
      .toBe('伴随文件源已缺失，保留了硬链接：Song.lrc。');
    expect(localizeAlertMessage('Startup reconciliation found a copied target with an incorrect size, modification time, or SHA-256; the file was preserved for review.', false))
      .toBe('启动对账发现复制目标的大小、修改时间或 SHA-256 不符，已保留文件供核查。');
    expect(localizeAlertMessage('The track copy failed (EIO).', false))
      .toBe('曲目复制失败（EIO）。');
    expect(localizeAlertMessage('Transfer failed (EIO): copy stream closed', false))
      .toBe('传输失败（EIO）：copy stream closed');
    expect(localizeAlertMessage('Sidecar transfer failed: Song.lrc (EACCES).', false))
      .toBe('伴随文件传输失败：Song.lrc（EACCES）。');
    expect(localizeAlertMessage('The Sidecar could not be safely removed (EPERM): Song.lrc.', false))
      .toBe('无法安全删除伴随文件（EPERM）：Song.lrc。');
    expect(localizeAlertMessage('The target filesystem cannot publish the verified copy without risking an overwrite (EIO).', false))
      .toBe('目标文件系统无法在避免覆盖风险的情况下安全落位已校验副本（EIO）。');
    expect(localizeAlertMessage('Startup reconciliation could not verify target file (EIO); it was preserved for review.', false))
      .toBe('启动对账无法核验目标文件（EIO），已保留文件供核查。');
    for (const [message, expected] of [
      ['Local folder path is invalid', '本地目录路径无效'],
      ['Selected release exceeds the 100,000 track limit. Choose a smaller directory.', '所选发行超过 100,000 首曲目的限制。请选择更小的目录。'],
      ['Local folder entry is not accessible', '无法访问本地目录条目'],
      ['Local folder directory was not found', '未找到本地目录'],
      ['Local release selection changed. Identify the directory again.', '本地发行选择已变化。请重新识别此目录。'],
      ['Could not read local directory', '无法读取本地目录'],
    ]) {
      expect(localizeAlertMessage(message, false)).toBe(expected);
    }
  });
});
