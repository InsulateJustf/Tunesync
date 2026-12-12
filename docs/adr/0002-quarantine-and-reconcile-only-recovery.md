# Non-Overlapping Quarantine and Reconcile-Only Crash Recovery

Status: accepted

Deduplication never deletes duplicates directly; removed tracks must first move into a configured Quarantine directory that does not overlap any registered Local Music Folder, with permanent Purge gated as an explicit second step strictly scoped inside that batch's quarantine root. If the server crashes or restarts while a File Operation Batch is `RUNNING`, startup reconciles each `PENDING` item against disk state, cleans orphan temp files, and marks the batch `INTERRUPTED` instead of automatically resuming remaining disk mutations.

## Considered Options

- **Direct deletion with trash/recycle bin**: Rejected because NAS/Docker mounts lack uniform OS trash semantics and accidental fuzzy-match deletions are unrecoverable.
- **Automatic batch resumption on startup**: Rejected because resuming file moves without user action after a container restart or mount repair can silently mutate files under unexpected conditions.
