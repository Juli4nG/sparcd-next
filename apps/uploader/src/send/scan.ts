export type CardFile = { path: string; file: File };

export const isVideo = (name: string) => /\.(mp4|mov)$/i.test(name);
// Dot-files are never photos: macOS writes a `._` sidecar beside each file it touches on an SD card.
const isMedia = (name: string) => !name.startsWith('.') && (/\.jpe?g$/i.test(name) || isVideo(name));
/** A folder on the card, below the one chosen, that holds deleted photos or a program's own copies. */
const isHidden = (folder: string) => /^(\.|\$RECYCLE\.BIN$)/i.test(folder);

/** The content type of an original, as stored and as `fileMediatype`. */
export const mediaTypeOf = (name: string) =>
  /\.mp4$/i.test(name) ? 'video/mp4' : /\.mov$/i.test(name) ? 'video/quicktime' : 'image/jpeg';

export function scanFileList(list: ArrayLike<File>): CardFile[] {
  const out: CardFile[] = [];
  for (const file of Array.from(list)) {
    const path = file.webkitRelativePath || file.name;
    if (isMedia(file.name) && !path.split('/').slice(1, -1).some(isHidden)) out.push({ path, file });
  }
  return out;
}

function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const out: FileSystemEntry[] = [];
    const pump = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(out);
        out.push(...batch);
        pump();
      }, reject);
    pump();
  });
}

async function walk(entry: FileSystemEntry, out: CardFile[]): Promise<void> {
  if (entry.isFile) {
    if (!isMedia(entry.name)) return;
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ path: entry.fullPath.replace(/^\//, ''), file });
  } else if (entry.isDirectory) {
    for (const child of await readAllEntries((entry as FileSystemDirectoryEntry).createReader()))
      if (!(child.isDirectory && isHidden(child.name))) await walk(child, out);
  }
}

/** Folders dropped together that needn't be from one camera: an upload has one site and one date, and photos can't be moved after. */
export class SeveralFolders extends Error {}

/** What cameras name the folders on a card, such as 100MEDIA. */
const CAMERA_FOLDER = /^\d{3}\w{5}$/;

export async function scanDrop(items: DataTransferItemList): Promise<CardFile[]> {
  const roots = Array.from(items, (item) => item.webkitGetAsEntry()).filter((e): e is FileSystemEntry => !!e);
  const folders = roots.filter((r) => r.isDirectory);
  if (folders.length > 1 && !folders.every((r) => CAMERA_FOLDER.test(r.name))) throw new SeveralFolders();
  const out: CardFile[] = [];
  for (const root of roots) await walk(root, out);
  return out;
}
