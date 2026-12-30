import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { ORIGIN } from '../../apps/gate/local/up.mjs';
import { person, type Role } from './person';

const EMPTY_SHA = createHash('sha256').digest('hex');

/** A table of the person's package as storage has it. No value in these tests holds a comma. */
export async function storedTable(role: Role, file: 'media.csv' | 'observations.csv'): Promise<Record<string, string>[]> {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const res = await aws.fetch(`${ORIGIN}/sparcd-next-${code}/${file}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } });
  const [head, ...lines] = (await res.text()).trim().split(/\r?\n/).map((l) => l.split(','));
  return lines.map((l) => Object.fromEntries(head.map((h, i) => [h, l[i]])));
}

/** The tags stored on one photo of an upload, by its place there: "Canis latrans 2, Puma concolor 1". */
export async function storedTags(role: Role, upload: string, n: number): Promise<string> {
  const photos = (await storedTable(role, 'media.csv')).filter((m) => m.deploymentID === upload).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const rows = (await storedTable(role, 'observations.csv')).filter((o) => o.mediaID === photos[n - 1].mediaID);
  return rows.map((o) => `${o.scientificName} ${o.count}`).join(', ');
}
