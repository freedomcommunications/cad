// The web server only asks for an update. A separate root service does the work (deploy/update.sh).
import { readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { Say } from './engine.js';
const read = (f) => readFile(f, 'utf8').then((s) => s.trim(), () => '');
const REPO = process.env.CAD_REPO_FILE ?? '/etc/advanced-cad/repo', STATUS = process.env.CAD_UPDATE_STATUS ?? '/var/lib/advanced-cad-update/status';
const REQUEST = path.join(process.env.CAD_DATA ?? 'data', 'update-request');
export const newer = (a, b) => { const p = (v) => v.replace(/^v/, '').split('.').map(Number), [x, y] = [p(a), p(b)]; for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
let cache = { at: 0 };
export async function check(version) {
  const repo = await read(REPO), out = { version, repo, status: await read(STATUS), waiting: await access(REQUEST).then(() => true, () => false) };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ...out, error: "This copy wasn't installed from a GitHub release, so it can't update itself yet. Install once from the release page and updates will work here after that." };
  if (Date.now() - cache.at > 60e3) {                   // GitHub limits how often it can be asked
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'advanced-cad' }, signal: AbortSignal.timeout(10e3) });
      cache = r.ok ? { at: Date.now(), latest: String((await r.json()).tag_name).replace(/^v/, '') } : { at: Date.now(), error: r.status === 404 ? 'No release has been published on GitHub yet.' : 'GitHub is busy. Try again in a few minutes.' };
    } catch { cache = { at: 0, error: "Couldn't reach GitHub. Check the server's internet connection." }; }
  }
  return { ...out, latest: cache.latest, error: cache.error, available: !!cache.latest && newer(cache.latest, version) };
}
export async function request(version) {
  const s = await check(version);
  if (!s.available) throw new Say(s.error ?? 'You already have the newest version.');
  await writeFile(REQUEST, '');
}
