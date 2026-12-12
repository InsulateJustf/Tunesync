# Read-Only Audio Tags for Local Deduplication and Organization

Status: accepted

Local deduplication and MusicBee-style file organization read embedded audio tags strictly in read-only mode and never rewrite or mutate audio file bytes. Modifying embedded tags across FLAC, MP3, M4A, Ogg, and WAV containers introduces irreversible corruption risk and format-specific edge cases outside TuneSync's core scope, so tracks lacking embedded Core Tags are skipped by default rather than auto-tagged.
