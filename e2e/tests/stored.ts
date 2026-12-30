import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { ORIGIN } from '../../apps/gate/local/up.mjs';
import { person, type Role } from './person';

const EMPTY_SHA = createHash('sha256').digest('hex');

/** A file of the person's package as storage has it. */
export async function storedText(role: Role, file: string): Promise<string> {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  return (await aws.fetch(`${ORIGIN}/sparcd-next-${code}/${file}`, { headers: { 'x-amz-content-sha256': EMPTY_SHA } })).text();
}

/** A table of the person's package. No value in these tests holds a comma. */
export async function storedTable(role: Role, file: 'media.csv' | 'observations.csv'): Promise<Record<string, string>[]> {
  const [head, ...lines] = (await storedText(role, file)).trim().split(/\r?\n/).map((l) => l.split(','));
  return lines.map((l) => Object.fromEntries(head.map((h, i) => [h, l[i]])));
}

/** Moves the time of an upload's first photo in media.csv, as `video-times.mjs` corrects one. Returns the new time. */
export async function correctFirstTime(role: Role, upload: string): Promise<string> {
  const { code, password } = person(role);
  const aws = new AwsClient({ accessKeyId: code, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  const url = `${ORIGIN}/sparcd-next-${code}/media.csv`;
  const text = await (await aws.fetch(url, { headers: { 'x-amz-content-sha256': EMPTY_SHA } })).text();
  const was = (await storedTable(role, 'media.csv')).filter((m) => m.deploymentID === upload).map((m) => m.timestamp).sort()[0];
  const now = was.replace('T06:', 'T05:');
  const body = text.replaceAll(was, now);
  const sha = createHash('sha256').update(body).digest('hex');
  const res = await aws.fetch(url, { method: 'PUT', body, headers: { 'content-type': 'text/csv; charset=utf-8', 'x-amz-content-sha256': sha } });
  if (!res.ok) throw new Error(`media.csv ${res.status}`);
  return now;
}

/** The tags stored on one photo of an upload, by its place there: "Canis latrans 2, Puma concolor 1". */
export async function storedTags(role: Role, upload: string, n: number): Promise<string> {
  const photos = (await storedTable(role, 'media.csv')).filter((m) => m.deploymentID === upload).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const rows = (await storedTable(role, 'observations.csv')).filter((o) => o.mediaID === photos[n - 1].mediaID);
  return rows.map((o) => `${o.scientificName} ${o.count}`).join(', ');
}
