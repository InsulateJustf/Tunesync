# TuneSync Local Music Management

Manages user-mounted local audio folders, duplicate detection across folders, reversible quarantine, and tag-based file organization without modifying embedded audio tags.

## Language

### Library & Indexing

**Local Music Folder**:
A user-registered root directory containing local audio files that TuneSync indexes and assigns a keep-priority rank.
_Avoid_: Library, mount, source directory

**Truncated Scan**:
A folder scan that stops upon reaching the configured file-count limit, refreshing only visited tracks while preserving previously indexed tracks beyond the cutoff.
_Avoid_: Partial scan, failed scan

**Core Tags**:
Embedded audio metadata containing at least a title or an artist/album-artist, distinguishing genuinely tagged files from filename-inferred metadata.
_Avoid_: Valid tags, full tags

**Release Edition**:
A particular issue of an album, EP, or single that a user can confirm when identifying local audio tracks.
_Avoid_: Recording version, release group

**Sidecar**:
A same-stem lyric or text companion file (`.lrc`, `.txt`) paired with a single audio track, excluding shared album assets such as cover art.
_Avoid_: Attachment, companion asset, album art

### Deduplication

**Exact Duplicate**:
An independent file copy whose audio bytes match another track identically, so removing it reclaims disk space.
_Avoid_: Identical file, clone

**Fuzzy Duplicate**:
A distinct audio file (typically a different format, bitrate, or release) representing the same musical recording within the same version bucket.
_Avoid_: Similar track, near duplicate

**Version Bucket**:
A mutually exclusive recording variant classification (`MAIN`, `LIVE`, `REMIX`, `INSTRUMENTAL`, `ACOUSTIC`) that prevents different performances or mixes from being grouped as duplicates.
_Avoid_: Version tag, track type

**Hardlink**:
An additional directory entry pointing to the same underlying file data (`inode`) as another path; it occupies no extra disk space and is not a redundant byte copy.
_Avoid_: Duplicate copy, alias, symlink

**Keeper**:
The single designated surviving track in a duplicate group that must remain intact and unchanged before any duplicate in that group is moved.
_Avoid_: Master, primary, original

### File Operations & Lifecycle

**Quarantine**:
The non-overlapping staging directory where removed duplicates are isolated with reversible provenance instead of being deleted immediately.
_Avoid_: Trash, recycle bin, backup folder

**Purge**:
Permanent deletion of files that are already isolated inside a Quarantine batch.
_Avoid_: Delete, remove, clean

**Organize**:
Rearranging local audio files and their Sidecars into paths derived from read-only embedded tags, either within their current Local Music Folder (`In-Place`) or into a designated root (`Consolidate`). A confirmed Release Edition may supply the album name, album artist, and year for the destination path.
_Avoid_: Sync, migrate, tag edit

**Consolidate**:
An Organize mode that gathers tracks from one or more Local Music Folders into a single target root directory.
_Avoid_: Merge folders, move library

**Transfer Mode**:
The filesystem action used by Organize (`Move`, `Copy`, or `Hardlink`), orthogonal to whether tracks remain in place or consolidate into a target root.
_Avoid_: Organize mode, copy mode, sync strategy

**File Operation Batch**:
A persisted, auditable group of file operations for Quarantine or Organize that tracks per-item outcomes and supports reversal.
_Avoid_: Job, task, transaction

**Restore**:
Reversing completed items in a File Operation Batch—moving files back to their recorded source paths (for Quarantine and Move Organize) or removing unmodified target copies/hardlinks when the source still exists (for Copy and Hardlink Organize)—without overwriting newer files.
_Avoid_: Rollback, recover

**Interrupted Batch**:
A File Operation Batch whose process terminated mid-execution and whose disk state has been reconciled on startup without automatically resuming remaining items.
_Avoid_: Crashed batch, stuck job, failed batch
