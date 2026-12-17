import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CreateLocalMusicFolderSchema,
  LocalFolderDedupScanSchema,
  LocalFolderDedupQuarantineSchema,
  LocalFolderOrganizePreviewSchema,
  LocalFolderOrganizeExecuteRequestSchema,
  LocalFileOperationItemSelectionSchema,
  LocalFileOperationListQuerySchema,
  LocalFileOperationPurgeSchema,
  LocalFolderDirectoryEntriesQuerySchema,
  LocalFolderIdentifyReleaseSchema,
  LocalFolderReleaseOrganizeSelectionSchema,
  LocalMusicFolderTracksQuerySchema,
  MatchPlaylistToLocalFolderSchema,
  ReorderLocalMusicFoldersSchema,
  UpdateLocalMusicFolderSettingsSchema,
} from '@tunesync/shared';
import {
  LOCAL_FOLDER_DIRECTORY_READ_FAILED,
  LOCAL_FOLDER_PATH_INVALID,
  LocalFolderError,
  type LocalMusicFolderService,
} from '../core/local-folder.js';
import type { LocalFolderDedupService } from '../core/local-folder-dedup.js';
import type { LocalFileOpsService } from '../core/local-file-ops.js';
import type { LocalFolderOrganizeService } from '../core/local-folder-organize.js';
import { runMaybeAsync } from '../core/async-jobs.js';

const LOCAL_FOLDER_ORGANIZE_BODY_LIMIT_BYTES = 8 * 1024 * 1024;

function runDirectoryEntryMaybeAsync<T>(
  req: FastifyRequest,
  reply: FastifyReply,
  label: string,
  run: () => Promise<T>,
): Promise<unknown> {
  return runMaybeAsync(req, reply, label, async () => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof LocalFolderError) throw error;
      throw new LocalFolderError(LOCAL_FOLDER_DIRECTORY_READ_FAILED, 500);
    }
  }, {
    getErrorStatusCode: (error) => (error instanceof LocalFolderError ? error.statusCode : 500),
  });
}

export function registerLocalFolderRoutes(
  app: FastifyInstance,
  localFolderService: LocalMusicFolderService,
  localFolderDedupService: LocalFolderDedupService,
  localFileOpsService: LocalFileOpsService,
  localFolderOrganizeService: LocalFolderOrganizeService,
): void {
  app.get('/api/local-folders/settings', async (_req, reply) => {
    try {
      return localFolderService.getFolderSettings();
    } catch (err) {
      if (err instanceof LocalFolderError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.put('/api/local-folders/settings', async (req, reply) => {
    const parsed = UpdateLocalMusicFolderSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '隔离目录设置参数无效', details: parsed.error.flatten() });
    }
    try {
      return localFolderService.setQuarantineDir(parsed.data.quarantineDir);
    } catch (err) {
      if (err instanceof LocalFolderError) return reply.code(err.statusCode).send({ error: err.message });
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/local-folders/priority', async (req, reply) => {
    const parsed = ReorderLocalMusicFoldersSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '目录优先级参数无效', details: parsed.error.flatten() });
    }
    try {
      return localFolderService.reorderFolders(parsed.data.folderIds);
    } catch (err) {
      if (err instanceof LocalFolderError) return reply.code(err.statusCode).send({ error: err.message });
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/local-folders/dedup/scan', async (req, reply) => {
    const parsed = LocalFolderDedupScanSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '本地去重扫描参数无效', details: parsed.error.flatten() });
    }
    return runMaybeAsync(
      req,
      reply,
      `local-folder-dedup-scan:${parsed.data.folderIds.join(',')}`,
      () => localFolderDedupService.scan(parsed.data),
      {
        getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
      },
    );
  });

  app.post('/api/local-folders/dedup/quarantine', async (req, reply) => {
    const parsed = LocalFolderDedupQuarantineSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '去重隔离参数无效', details: parsed.error.flatten() });
    }
    return runMaybeAsync(req, reply, 'local-folder-dedup-quarantine', () =>
      localFileOpsService.quarantineDuplicates(parsed.data), {
      getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
    });
  });

  app.post(
    '/api/local-folders/organize/preview',
    { bodyLimit: LOCAL_FOLDER_ORGANIZE_BODY_LIMIT_BYTES },
    async (req, reply) => {
      const parsed = LocalFolderOrganizePreviewSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Organize preview request is invalid', details: parsed.error.flatten() });
      }
      return runMaybeAsync(req, reply, 'local-folder-organize-preview', () =>
        localFolderOrganizeService.preview(parsed.data), {
        getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
      });
    },
  );

  app.post('/api/local-folders/organize/execute', { bodyLimit: LOCAL_FOLDER_ORGANIZE_BODY_LIMIT_BYTES }, async (req, reply) => {
    const parsed = LocalFolderOrganizeExecuteRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Organize execution request is invalid', details: parsed.error.flatten() });
    }
    return runMaybeAsync(req, reply, 'local-folder-organize-execute', () =>
      localFolderOrganizeService.execute(parsed.data), {
      getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
    });
  });

  app.get('/api/local-folders/operations', async (req, reply) => {
    const parsed = LocalFileOperationListQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '操作历史查询参数无效' });
    return localFileOpsService.listOperations(parsed.data.limit);
  });

  app.get('/api/local-folders/operations/:batchId', async (req, reply) => {
    const { batchId } = req.params as { batchId: string };
    try {
      return localFileOpsService.getOperation(batchId);
    } catch (err) {
      if (err instanceof LocalFolderError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/local-folders/operations/:batchId/restore', async (req, reply) => {
    const { batchId } = req.params as { batchId: string };
    const parsed = LocalFileOperationItemSelectionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '恢复操作参数无效', details: parsed.error.flatten() });
    return runMaybeAsync(req, reply, `local-folder-operation-restore:${batchId}`, () =>
      localFileOpsService.restoreBatchItems(batchId, parsed.data.itemIds), {
      getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
    });
  });

  app.post('/api/local-folders/operations/:batchId/purge', async (req, reply) => {
    const { batchId } = req.params as { batchId: string };
    const parsed = LocalFileOperationPurgeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '彻底清除操作必须明确确认', details: parsed.error.flatten() });
    return runMaybeAsync(req, reply, `local-folder-operation-purge:${batchId}`, () =>
      localFileOpsService.purgeQuarantineItems(batchId, parsed.data), {
      getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
    });
  });

  app.get('/api/local-folders', async () => {
    return localFolderService.listFolders();
  });

  app.post('/api/local-folders', async (req, reply) => {
    const parsed = CreateLocalMusicFolderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: '本地音乐目录参数无效',
        details: parsed.error.flatten(),
      });
    }
    try {
      const result = await localFolderService.addFolder(parsed.data);
      return reply.code(201).send(result);
    } catch (err) {
      if (err instanceof LocalFolderError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.delete('/api/local-folders/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const deleted = localFolderService.deleteFolder(id);
      if (!deleted) {
        return reply.code(404).send({ error: '本地音乐目录不存在' });
      }
      return { deleted: true, id };
    } catch (err) {
      if (err instanceof LocalFolderError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/local-folders/:id/scan', async (req, reply) => {
    const { id } = req.params as { id: string };
    return runMaybeAsync(req, reply, `local-folder-scan:${id}`, () => localFolderService.scanFolder(id), {
      getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
    });
  });

  app.get('/api/local-folders/:id/entries', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = LocalFolderDirectoryEntriesQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: LOCAL_FOLDER_PATH_INVALID });
    }
    try {
      return await localFolderService.listDirectoryEntries(id, parsed.data);
    } catch (err) {
      if (err instanceof LocalFolderError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({ error: LOCAL_FOLDER_DIRECTORY_READ_FAILED });
    }
  });

  app.post('/api/local-folders/:id/entries/identify-release', (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = LocalFolderIdentifyReleaseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: LOCAL_FOLDER_PATH_INVALID });
    }
    return runDirectoryEntryMaybeAsync(
      req,
      reply,
      `local-folder-release-identify:${id}`,
      () => localFolderService.identifyDirectoryRelease(id, parsed.data),
    );
  });

  app.post('/api/local-folders/:id/entries/organize-selection', (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = LocalFolderReleaseOrganizeSelectionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: LOCAL_FOLDER_PATH_INVALID });
    }
    return runDirectoryEntryMaybeAsync(
      req,
      reply,
      `local-folder-release-selection:${id}`,
      () => localFolderService.prepareReleaseOrganizeSelection(id, parsed.data),
    );
  });

  app.get('/api/local-folders/:id/tracks', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = LocalMusicFolderTracksQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: '查询本地目录曲目参数无效',
        details: parsed.error.flatten(),
      });
    }
    try {
      return localFolderService.listFolderTracks(id, parsed.data);
    } catch (err) {
      if (err instanceof LocalFolderError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/local-folders/:id/transfer-tracks', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return localFolderService.getFolderAsTransferTracks(id);
    } catch (err) {
      if (err instanceof LocalFolderError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/local-folders/:id/match-playlist', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = MatchPlaylistToLocalFolderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: '本地曲库比对参数无效',
        details: parsed.error.flatten(),
      });
    }
    return runMaybeAsync(
      req,
      reply,
      `local-folder-match:${id}`,
      () => localFolderService.matchPlaylistToFolder(id, parsed.data),
      {
        getErrorStatusCode: (err) => (err instanceof LocalFolderError ? err.statusCode : 500),
      },
    );
  });
}
