#!/usr/bin/env node
// Keeps a copy of the backups away from the server. Run once a day on a
// computer that can ssh to it, with the server's DATA_KEY in <env file>:
//   node --env-file=<env file> fetch-backup.mjs ubuntu@server.example.org <folder> [--identity <ssh key>]
// Each run adds one encrypted file and checks every copy in it. It keeps the
// newest 60, and fails when nothing came or the backups themselves need a look;
// then no older file is cleared.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { checkBackups, copyOf, openBackup } from '../backup-file.mjs';

const KEEP = 60;
const EXPORT = 'sudo node --env-file=/etc/sparcd-next/gate.env /opt/sparcd-next/gate/backup.mjs export';

async function main(argv) {
  const { positionals: [target, folder], values: { identity } } = parseArgs({
    args: argv, allowPositionals: true, options: { identity: { type: 'string' } },
  });
  const host = /^[^@]+@([a-z0-9.-]+)$/i.exec(target ?? '')?.[1];
  if (!host || !folder) throw new Error('usage: fetch-backup.mjs <user>@<server> <folder> [--identity <ssh key>]');
  const dataKey = Buffer.from(process.env.DATA_KEY ?? '', 'base64');
  if (dataKey.length !== 32) throw new Error('DATA_KEY must be the server\'s, 32 bytes in base64');

  await mkdir(folder, { recursive: true });
  const part = join(folder, `${host}.part`);
  const file = await open(part, 'w');
  try {
    const ssh = spawn('ssh', [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30', '-o', 'ServerAliveInterval=30',
      ...(identity ? ['-i', identity] : []), target, EXPORT,
    ], { stdio: ['ignore', file.fd, 'inherit'], windowsHide: true });
    const [code] = await once(ssh, 'close');
    if (code !== 0) throw new Error(`the server sent no backup (ssh ended with ${code})`);
  } finally {
    await file.close();
  }

  const source = openBackup(dataKey, await readFile(part));
  for (const copy of await source.copies()) {
    for (const { sha256 } of Object.values((await source.set(copy)).files)) await copyOf(source, sha256);
  }
  const at = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  const saved = join(folder, `${host}_${at}Z.sparcdbackup`);
  await rename(part, saved);
  console.log(`saved ${saved}`);
  if (!await checkBackups(source, (line) => console.log(line))) throw new Error('the backups on the server need a look');

  const name = new RegExp(`^${RegExp.escape(host)}_\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}Z\\.sparcdbackup$`);
  const older = (await readdir(folder)).filter((f) => name.test(f)).sort().slice(0, -KEEP);
  for (const f of older) await unlink(join(folder, f));
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
});
