import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

interface MusicBrainzReleaseLinkProps {
  mbid: string;
  className: string;
  children: ReactNode;
}

export function MusicBrainzReleaseLink({ mbid, className, children }: MusicBrainzReleaseLinkProps) {
  return (
    <a
      href={`https://musicbrainz.org/release/${mbid}`}
      target="_blank"
      rel="noreferrer"
      className={className}
    >
      {children}
      <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}
