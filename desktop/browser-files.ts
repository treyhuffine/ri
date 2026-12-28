/** What a page downloads to this computer: where it goes, and the mark that says it came from the web. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** A name that isn't taken, as a browser does it: `report (1).pdf`. */
export function freeName(folder: string, name: string, taken: (file: string) => boolean = file => fs.existsSync(file)): string {
  // A site names the file, so it can only ever name one in this folder.
  const safe = path.basename(name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).replace(/^\.+/, '').slice(0, 200) || 'download';
  const { name: stem, ext } = path.parse(safe);
  let file = path.join(folder, safe);
  for (let count = 1; taken(file); count++) file = path.join(folder, `${stem} (${count})${ext}`);
  return file;
}

/** The system warns before it runs something that carries this, as it does for any browser's downloads. */
export async function markFromWeb(file: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'darwin') {
    const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};Ri;`;
    await new Promise<void>(resolve => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, file], () => resolve()));
  } else if (platform === 'win32') {
    await fs.promises.writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => { /* not on this kind of disk */ });
  }
}
