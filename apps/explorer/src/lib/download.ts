import type { Photo } from '@/data';

/** Hand the browser a file to save. */
export function saveBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The name a photo or video saves under: its name on the card, else its media ID with the stored file's extension. */
export function downloadName(photo: Pick<Photo, 'fileName' | 'mediaID' | 'original'>): string {
  return photo.fileName || photo.mediaID + (/\.[^./]+$/.exec(photo.original)?.[0] ?? '');
}

/** Chromium ignores a download name on a link to another origin, as storage with no gate is, and opens the file instead. */
export const isCrossOrigin = (url: string) => new URL(url, location.href).origin !== location.origin;

/** Fetches a file and saves it under `name`. */
export async function saveFrom(url: string, name: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${res.status}`);
  saveBlob(name, await res.blob());
}
