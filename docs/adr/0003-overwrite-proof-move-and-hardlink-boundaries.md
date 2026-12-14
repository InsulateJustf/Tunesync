# Overwrite-Proof Moves and Strict Hardlink Boundaries

Status: accepted

Same-filesystem moves prefer `linkSync(src, dest)` followed by `unlinkSync(src)` so an unexpected concurrent target file fails atomically with `EEXIST` instead of being silently overwritten by `renameSync`, falling back to `existsSync` + `renameSync` (with a batch warning) only when the filesystem rejects hardlinks (`EPERM`/`ENOTSUP`/`EACCES`). Cross-mount (`EXDEV`) moves stream-copy to a sibling temp file, verify exact byte size and SHA-256 digest, `fsync` the temp file and best-effort `fsync` the target parent directory, atomically link into place, and re-verify source `(size, mtimeMs)` immediately before unlinking the source.

Because a Hardlink shares an inode and occupies no additional bytes, Hardlinks are excluded from reclaimable-space calculations, blocked from cross-mount Quarantine (which would copy bytes and increase disk usage), and Hardlink Organize fails fast at preview rather than silently downgrading to Copy when source and target cross mounts or lack hardlink support.
