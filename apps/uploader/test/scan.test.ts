import { describe, expect, it } from 'vitest';
import { SeveralFolders, mediaTypeOf, scanDrop, scanFileList } from '../src/send/scan';

const NAMES = ['IMG_1.JPG', 'img_2.jpeg', 'VID_1.MP4', 'clip.mov', 'CLIP.Mov', 'notes.txt', 'VID_2.AVI', 'movie.mp4.part'];
const KEPT = ['IMG_1.JPG', 'img_2.jpeg', 'VID_1.MP4', 'clip.mov', 'CLIP.Mov'];

/** Just enough of the File and Directory Entries API for a folder of files. */
function folder(name: string, files: string[]) {
  const fileEntry = (n: string) => ({ isFile: true, isDirectory: false, name: n, fullPath: `/${name}/${n}`, file: (ok: (f: File) => void) => ok(new File([n], n)) });
  let given = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath: `/${name}`,
    createReader: () => ({
      readEntries: (ok: (batch: unknown[]) => void) => {
        const batch = given ? [] : files.map(fileEntry);
        given = true;
        ok(batch);
      },
    }),
  };
}

describe('scan', () => {
  it('keeps JPEG photos and MP4 and MOV videos in any case from a chosen folder', () => {
    const found = scanFileList(NAMES.map((n) => new File([n], n)));
    expect(found.map((c) => c.path)).toEqual(KEPT);
  });

  it('keeps the same files from a dropped folder, with their paths', async () => {
    const items = [{ webkitGetAsEntry: () => folder('CARD', NAMES) }] as unknown as DataTransferItemList;
    const found = await scanDrop(items);
    expect(found.map((c) => c.path)).toEqual(KEPT.map((n) => `CARD/${n}`));
  });

  it('skips Mac ._ sidecars and other dot-files, chosen or dropped', async () => {
    const names = ['IMG_5.JPG', '._IMG_5.JPG', '._CLIP.MP4', '.hidden.jpg'];
    expect(scanFileList(names.map((n) => new File([n], n))).map((c) => c.path)).toEqual(['IMG_5.JPG']);
    const items = [{ webkitGetAsEntry: () => folder('CARD', names) }] as unknown as DataTransferItemList;
    expect((await scanDrop(items)).map((c) => c.path)).toEqual(['CARD/IMG_5.JPG']);
  });

  it('skips hidden folders and recycle bins on the card, but not a chosen folder with such a name', async () => {
    const names = ['.Trashes', '.Trash-1000', '$RECYCLE.BIN', '100MEDIA'];
    const chosen = (path: string) => Object.defineProperty(new File([path], 'IMG_5.JPG'), 'webkitRelativePath', { value: path });
    const paths = names.map((n) => `CARD/${n}/files/IMG_5.JPG`);
    expect(scanFileList([...paths, '.cards/IMG_5.JPG'].map(chosen)).map((c) => c.path)).toEqual(['CARD/100MEDIA/files/IMG_5.JPG', '.cards/IMG_5.JPG']);
    const drop = (entry: unknown) => scanDrop([{ webkitGetAsEntry: () => entry }] as unknown as DataTransferItemList);
    const of = (children: unknown[]) => {
      const batches = [children, []];
      return { isFile: false, isDirectory: true, name: 'CARD', createReader: () => ({ readEntries: (ok: (b: unknown[]) => void) => ok(batches.shift()!) }) };
    };
    expect((await drop(of(names.map((n) => folder(n, ['IMG_5.JPG']))))).map((c) => c.path)).toEqual(['100MEDIA/IMG_5.JPG']);
    expect((await drop(folder('.cards', ['IMG_5.JPG']))).map((c) => c.path)).toEqual(['.cards/IMG_5.JPG']);
  });

  it("takes one dropped folder at a time, unless they're the numbered ones a camera makes on one card", async () => {
    const drop = (...names: string[]) => scanDrop(names.map((n) => ({ webkitGetAsEntry: () => folder(n, ['IMG_5.JPG']) })) as unknown as DataTransferItemList);
    await expect(drop('site-a_09.28.26_2.images', 'site-b_10.05.26_1.images')).rejects.toBeInstanceOf(SeveralFolders);
    expect((await drop('100MEDIA', '101MEDIA')).map((c) => c.path)).toEqual(['100MEDIA/IMG_5.JPG', '101MEDIA/IMG_5.JPG']);
  });

  it('names each kind of file by its content type', () => {
    expect(['A.JPG', 'B.jpeg', 'C.MP4', 'D.mov'].map(mediaTypeOf)).toEqual(['image/jpeg', 'image/jpeg', 'video/mp4', 'video/quicktime']);
  });
});
