// Petit service du bouton « Tout chercher » (VPS, 127.0.0.1:8799).
//
// La page publiee est statique : elle ne peut pas lancer une collecte elle-meme.
// Ce service est son seul point d'entree :
//   POST /scan/<jeton>/start      -> lance la collecte VPS tout de suite
//   GET  /scan/<jeton>/status     -> etat (collecte VPS, job PC, version publiee)
//   GET  /scan/<jeton>/pc-next    -> le PC vient prendre le job en attente
//   POST /scan/<jeton>/pc-result  -> le PC rend ses annonces (LeBonCoin + Jinka)
//   POST /scan/<jeton>/pc-status  -> le PC signale un echec
//   GET  /scan/<jeton>/pc-alive   -> le PC dit qu'il est la (aucune ecriture)
//
// Le jeton est dans l'URL : il ne donne acces qu'au declenchement et au statut,
// jamais aux annonces. Un declenchement est ignore s'il y en a deja un en cours.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = '/home/ludo/veille-logement';
const STATE = path.join(ROOT, '.state');
const SCAN = path.join(STATE, 'scan');
const JOB = path.join(SCAN, 'job.json');
const PC_ADS = path.join(STATE, 'pc-ads.json');
const PORT = Number(process.env.SCAN_PORT || 8799);
const COOLDOWN_MS = 40 * 1000;
const JOB_TTL_MS = 15 * 60 * 1000;

const CFG = JSON.parse(readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const TOKEN = process.env.SCAN_TOKEN || String(CFG.scan?.path || '').split('/').filter(Boolean).pop();
if (!TOKEN) {
  console.error('jeton absent (config.scan.path)');
  process.exit(1);
}
const PREFIX = '/scan/' + TOKEN;

let pcAliveAt = 0;
let lastStart = 0;
let vpsChild = null;

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
};

const readJson = async (file, fallback = null) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
};

function runVps() {
  if (vpsChild && vpsChild.exitCode === null) return false;
  vpsChild = spawn(path.join(ROOT, 'ci', 'vps-run.sh'), ['--force'], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' },
  });
  vpsChild.unref();
  return true;
}

function buildId() {
  try { return readFileSync(path.join(ROOT, 'build.txt'), 'utf8').trim(); } catch { return ''; }
}

async function status() {
  const job = await readJson(JOB, null);
  const last = await readJson(path.join(STATE, 'last-run.json'), null);
  const pc = await readJson(PC_ADS, null);
  return {
    now: new Date().toISOString(),
    job: job && Date.now() - new Date(job.at).getTime() < JOB_TTL_MS ? job : null,
    vpsRunning: !!(vpsChild && vpsChild.exitCode === null),
    lastRun: last ? { ranAt: last.ranAt, total: last.total, kept: last.kept, matches: last.matches, maybes: last.maybes } : null,
    pc: {
      alive: pcAliveAt > 0 && Date.now() - pcAliveAt < 3 * 60 * 1000,
      aliveAt: pcAliveAt ? new Date(pcAliveAt).toISOString() : null,
      ads: pc?.ads?.length || 0,
      at: pc?.at || null,
      sources: pc?.sources || [],
    },
    build: buildId(),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith(PREFIX + '/')) return json(res, 404, { error: 'not found' });
  const action = url.pathname.slice(PREFIX.length + 1);

  try {
    if (action === 'pc-alive') {
      pcAliveAt = Date.now();
      return json(res, 200, { ok: true });
    }
    if (action === 'status') return json(res, 200, await status());

    if (action === 'start' && req.method === 'POST') {
      const now = Date.now();
      const job = await readJson(JOB, null);
      if (job && job.pc === 'pending' && now - new Date(job.at).getTime() < JOB_TTL_MS) {
        return json(res, 200, { id: job.id, at: job.at, reused: true });
      }
      if (now - lastStart < COOLDOWN_MS) {
        return json(res, 200, { id: job?.id || null, at: job?.at || null, throttled: true });
      }
      lastStart = now;
      const fresh = { id: now.toString(36), at: new Date(now).toISOString(), pc: 'pending' };
      await mkdir(SCAN, { recursive: true });
      await writeFile(JOB, JSON.stringify(fresh));
      const started = runVps();
      console.log(new Date().toISOString(), 'start', fresh.id, started ? 'run lance' : 'run deja en cours');
      return json(res, 200, { ...fresh, started });
    }

    if (action === 'pc-next') {
      const job = await readJson(JOB, null);
      if (!job || job.pc !== 'pending' || Date.now() - new Date(job.at).getTime() > JOB_TTL_MS) {
        return json(res, 204, {});
      }
      job.pc = 'taken';
      job.takenAt = new Date().toISOString();
      await writeFile(JOB, JSON.stringify(job));
      console.log(new Date().toISOString(), 'pc-next', job.id);
      return json(res, 200, job);
    }

    if (action === 'pc-result' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8 * 1024 * 1024) { req.destroy(); return json(res, 413, { error: 'trop gros' }); }
      }
      const pack = JSON.parse(body || '{}');
      const ads = Array.isArray(pack.ads) ? pack.ads.filter((a) => a && a.id && a.url) : [];
      if (!ads.length) return json(res, 400, { error: 'aucune annonce' });
      await writeFile(PC_ADS, JSON.stringify({ at: new Date().toISOString(), sources: pack.sources || [], stats: pack.stats || {}, ads }));
      const job = await readJson(JOB, null);
      if (job) { job.pc = 'done'; job.doneAt = new Date().toISOString(); await writeFile(JOB, JSON.stringify(job)); }
      runVps();
      console.log(new Date().toISOString(), 'pc-result', ads.length, 'annonces', (pack.sources || []).join('+'));
      return json(res, 200, { ok: true, ads: ads.length });
    }

    if (action === 'pc-status' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const info = JSON.parse(body || '{}');
      const job = await readJson(JOB, null);
      if (job) {
        job.pc = info.ok ? 'done' : 'error';
        job.error = info.error ? String(info.error).slice(0, 500) : null;
        job.doneAt = new Date().toISOString();
        await writeFile(JOB, JSON.stringify(job));
      }
      console.log(new Date().toISOString(), 'pc-status', info.ok ? 'ok' : 'erreur', info.error || '');
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'action inconnue' });
  } catch (e) {
    console.error(new Date().toISOString(), 'erreur', e.message);
    return json(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`scan-server ${PORT} pret (${PREFIX})`));
