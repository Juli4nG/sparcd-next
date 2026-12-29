// The gate's own endpoints under /-/, each signed with the person's key like
// any S3 request. The admin ones change people and settings through the same
// code as the CLI.

import { ownBucket } from './rules.mjs';
import { access, refusal } from './people.mjs';
import { LOCATION_ID } from './settings.mjs';
import { entityTag } from './upstream.mjs';

const PEOPLE_BODY = 64 * 1024;
const SETTINGS_BODY = 1024 * 1024;
const ROUTES = [
  ['GET', /^\/-\/whoami$/, { name: 'whoami' }],
  ['GET', /^\/-\/lab$/, { name: 'lab' }],
  ['GET', /^\/-\/admin\/people$/, { name: 'list', admin: true }],
  ['POST', /^\/-\/admin\/people$/, { name: 'add', admin: true, maxBody: PEOPLE_BODY }],
  ['POST', /^\/-\/admin\/people\/([a-z][a-z0-9]{1,19})$/, { name: 'edit', admin: true, maxBody: PEOPLE_BODY }],
  ['POST', /^\/-\/admin\/people\/([a-z][a-z0-9]{1,19})\/password$/, { name: 'password', admin: true, maxBody: PEOPLE_BODY }],
  ['GET', /^\/-\/admin\/settings\/(lab\.json|species\.json|sites\.csv)$/, { name: 'getSettings', admin: true }],
  ['PUT', /^\/-\/admin\/settings\/(lab\.json|species\.json|sites\.csv)$/, { name: 'putSettings', admin: true, maxBody: SETTINGS_BODY }],
  ['POST', /^\/-\/admin\/uploads\/([a-z][a-z0-9]{1,19}\/[a-z0-9]+(?:-[a-z0-9]+)*_\d{4}-\d{2}-\d{2})$/, { name: 'removeUpload', admin: true, maxBody: PEOPLE_BODY }],
];
const CHANGES_PEOPLE = new Set(['add', 'edit', 'password']);
const LOGGED = new Set([...CHANGES_PEOPLE, 'putSettings', 'removeUpload']);
const ACCESS_FIELDS = ['canUpload', 'areas', 'sites', 'areaAccess', 'dataFrom', 'dataTo'];

/** `{ name, target, admin, maxBody }` for a signed endpoint, or null. */
export function apiRoute(method, pathname) {
  for (const [m, pattern, route] of ROUTES) {
    const hit = method === m && pattern.exec(pathname);
    if (hit) return { ...route, target: hit[1] };
  }
  return null;
}

/** A JSON body's fields, refusing any not named. No body is no fields. */
function fieldsOf(body, names) {
  if (body.length === 0) return {};
  let input;
  try {
    input = JSON.parse(body.toString('utf8'));
  } catch {
    throw refusal(400, 'the body is not JSON');
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw refusal(400, 'the body is not a JSON object');
  const unknown = Object.keys(input).find((name) => !names.includes(name));
  if (unknown !== undefined) throw refusal(400, `unknown field: ${unknown}`);
  return input;
}

/** The guard a settings PUT must carry: that there is no file yet, or which one it replaces. */
function settingsGuard(ifMatch, ifNoneMatch) {
  if (ifMatch === null && ifNoneMatch === '*') return { ifNoneMatch: '*' };
  const tag = ifNoneMatch === null ? entityTag(ifMatch) : null;
  if (tag === null) throw refusal(400, 'send If-Match with the tag of the file you opened, or If-None-Match: * when there was none');
  return { ifMatch: tag };
}

/**
 * Answers a verified request, whose person is an admin where the route needs
 * one, with `{ status, json }` or `{ status, bytes, contentType }`, and maybe
 * `headers`. `ifMatch` and `ifNoneMatch` are the headers' values only when signed.
 */
export function makeApi({ settingsBucket, people, registry, settings, labTagging, removals, log }) {
  /** Refuses an area or a site that isn't in the lab's exact site list as it is now. Their shape is the registry's to check. */
  async function checkGiven({ areas, sites }) {
    const named = (list) => (Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : []);
    const malformed = named(sites).find((id) => !LOCATION_ID.test(id));
    if (malformed !== undefined) throw refusal(400, `"${malformed}" is not a site ID: lowercase letters and digits joined by hyphens`);
    if (!named(areas).length && !named(sites).length) return;
    const known = await labTagging.known();
    const area = named(areas).find((a) => !known.areas.has(a));
    if (area !== undefined) throw refusal(400, `"${area}" is not an area in the lab's site list`);
    const site = named(sites).find((id) => !known.sites.has(id));
    if (site !== undefined) throw refusal(400, `"${site}" is not a site in the lab's site list`);
  }

  async function answer(route, person, { body, ifMatch, ifNoneMatch }) {
    // Another admin's record is the CLI's to change.
    const allow = ({ admin }) => {
      if (admin === true && route.target !== person.code) throw refusal(403, 'only the CLI changes another admin');
    };
    switch (route.name) {
      case 'whoami':
        return {
          status: 200,
          json: {
            name: person.name,
            code: person.code,
            bucket: ownBucket(person.code),
            settingsBucket,
            admin: person.admin === true,
            ...access(person),
            canShare: await labTagging.mayShare(person),
            gzipLists: true,
          },
        };
      case 'lab': {
        const tagging = await labTagging.mayTag(person);
        const readable = (await labTagging.readable(person))
          .map(({ code, name }) => ({ code, name, bucket: ownBucket(code) }))
          .sort((a, b) => a.name.localeCompare(b.name) || (a.code < b.code ? -1 : 1));
        return { status: 200, json: { tagging, people: readable } };
      }
      case 'list':
        return { status: 200, json: await registry.list() };
      case 'add': {
        const { code, name, ...more } = fieldsOf(body, ['code', 'name', ...ACCESS_FIELDS]);
        await checkGiven(more);
        return { status: 200, json: { password: await registry.add(code, name, { more }) } };
      }
      case 'edit': {
        const fields = fieldsOf(body, ['name', 'status', 'updatedAt', ...ACCESS_FIELDS]);
        await checkGiven(fields);
        if (route.target === person.code && fields.status === 'paused') throw refusal(400, 'you cannot pause yourself');
        // canUpload has no effect on an admin, and another admin is the CLI's to change.
        if (route.target === person.code && fields.canUpload === false) throw refusal(400, 'an admin always uploads');
        return { status: 200, json: await registry.edit(route.target, fields, allow) };
      }
      case 'password':
        fieldsOf(body, []);
        return { status: 200, json: { password: await registry.password(route.target, allow) } };
      case 'getSettings': {
        const got = await settings.get(route.target);
        if (!got) throw refusal(404, `there is no ${route.target} yet`);
        return { status: 200, bytes: got.bytes, contentType: got.contentType, headers: got.etag ? { etag: got.etag } : {} };
      }
      case 'putSettings': {
        const guard = settingsGuard(ifMatch, ifNoneMatch);
        const tags = await settings.put(new Map([[route.target, body]]), { [route.target]: guard })
          .finally(() => labTagging.forgetLab());
        return { status: 200, json: {}, headers: { etag: tags[route.target] } };
      }
      case 'removeUpload': {
        const { removed } = fieldsOf(body, ['removed']);
        const [owner, deploymentID] = route.target.split('/');
        return { status: 200, json: { removed: await removals.change(owner, deploymentID, removed, person.code) } };
      }
      default:
        throw new Error(`no endpoint ${route.name}`);
    }
  }

  return async function handle(route, person, request) {
    let answered;
    try {
      answered = await answer(route, person, request);
    } catch (err) {
      if (!err.status) throw err;
      answered = { status: err.status, json: { error: err.message } };
    }
    if (LOGGED.has(route.name)) {
      log(`admin ${person.code} ${route.name} ${route.target ?? ''}: ${answered.status}`);
    }
    // So a new login or a pause works now, not at the next poll. The change is
    // stored either way, and a new password has to reach the caller.
    if (CHANGES_PEOPLE.has(route.name) && answered.status === 200) {
      await people.reread().catch((err) => log('people refresh failed', err));
    }
    return answered;
  };
}
