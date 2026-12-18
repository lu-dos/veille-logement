// Service du bouton « Tout chercher » (VPS).
//
// La page publiee est statique et le VPS n'expose aucun port public : le clic
// passe donc par ntfy.sh (deja utilise pour les notifications), et le PC vient
// chercher son job sur le reseau NetBird.
//
//   telephone / PC  --POST ntfy.sh/<topic> "scan"-->  ce service (SSE)
//   ce service      --> ci/vps-run.sh --force (collecte VPS immediate)
//   PC (NetBird)    --GET  /pc-next-->  LeBonCoin + Jinka  --POST /pc-result-->
//   ce service      --POST ntfy.sh/<topic> {"type":"status"}-->  la page se met a jour
//
// Aucune donnee ne transite par ntfy : uniquement des etats (VPS en cours,
// PC en attente, nombre d'annonces). Les annonces restent sur le VPS.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = '/home/ludo/veille-logement';
const STATE = path.join(ROOT, '.state');
const SCAN = path.join(STATE, 'scan');
const JOB = path.join(SCAN, 'job.json');
const PC_ADS = path.join(STATE, 'pc-ads.json');
const PORT = Number(process.env.SCAN_PORT || 8798);

const CFG = JSON.parse(readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const NTFY = String(CFG.scan?.ntfy || 'https://ntfy.sh').replace(/\/+$/, '');
const TOPIC = String(CFG.scan?.topic || '');
if (!TOPIC) {
  console.error('config.scan.topic absent');
  process.exit(1);
}
const PUB = `${NTFY}/${TOPIC}`;
const COOLDOWN_MS = 25 * 1000;
const JOB_TTL_MS = 15 * 60 * 1000;

// Origines autorisees a appeler l'API publique du bouton. Les deux adresses de
// la page (GitHub Pages et Surge) sont volontairement limitees : le declencheur
// reste public, mais pas ouvert a n'importe quel site.
const PUBLIC_ORIGINS = new Set([
  'https://veille-logement-ludo.surge.sh',
  'https://lu-dos.github.io',
  'http://127.0.0.1:8787',
  'http://localhost:8787',
]);

let pcAliveAt = 0;
let lastStart = 0;
const scanStarts = [];
let vpsChild = null;
let vpsRunningSince = 0;

const readJson = async (file, fallback = null) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
};

// Etat publie vers la page (jamais les annonces).
async function status(extra = {}) {
  const job = await readJson(JOB, null);
  const last = await readJson(path.join(STATE, 'last-run.json'), null);
  const pc = await readJson(PC_ADS, null);
  let build = '';
  try { build = readFileSync(path.join(ROOT, 'build.txt'), 'utf8').trim(); } catch {}
  const running = !!(vpsChild && vpsChild.exitCode === null);
  return {
    type: 'status',
    at: new Date().toISOString(),
    vps: running ? 'run' : 'idle',
    lastRun: last ? { ranAt: last.ranAt, total: last.total, kept: last.kept, matches: last.matches, maybes: last.maybes } : null,
    pc: {
      alive: pcAliveAt > 0 && Date.now() - pcAliveAt < 3 * 60 * 1000,
      ads: pc?.ads?.length || 0,
      at: pc?.at || null,
      sources: pc?.sources || [],
    },
    job: job && Date.now() - new Date(job.at).getTime() < JOB_TTL_MS ? { id: job.id, at: job.at, pc: job.pc } : null,
    build,
    ...extra,
  };
}

async function publish(obj) {
  try {
    await fetch(PUB, {
      method: 'POST',
      headers: { title: 'status', tags: 'mag' },
      body: JSON.stringify(obj),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.error(new Date().toISOString(), 'ntfy injoignable:', e.message);
  }
}

function runVps() {
  if (vpsChild && vpsChild.exitCode === null) return false;
  vpsRunningSince = Date.now();
  vpsChild = spawn(path.join(ROOT, 'ci', 'vps-run.sh'), ['--force'], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' },
  });
  vpsChild.on('exit', (code) => {
    console.log(new Date().toISOString(), 'collecte VPS terminee', code);
    status({ vpsDone: code === 0 ? 'ok' : 'echec' }).then(publish);
  });
  vpsChild.unref();
  return true;
}

async function handleScan(source) {
  const now = Date.now();
  const job = await readJson(JOB, null);
  if (now - lastStart < COOLDOWN_MS) {
    console.log(new Date().toISOString(), 'scan ignore (anti-rebond)', source);
    return { accepted: false, reason: 'scan deja lance', retry: Math.ceil((COOLDOWN_MS - (now - lastStart)) / 1000) };
  }
  // Plafond horaire : le declencheur public ne doit pas pouvoir faire tourner la
  // collecte en continu (LeBonCoin/Jinka voient le PC). 8 par heure suffisent
  // largement a l'usage reel.
  const recent = scanStarts.filter((t) => now - t < 3600000);
  if (recent.length >= 8) {
    console.log(new Date().toISOString(), 'scan refuse (plafond horaire)', source);
    return { accepted: false, reason: 'trop de recherches cette heure', retry: 300 };
  }
  recent.push(now);
  scanStarts.length = 0;
  scanStarts.push(...recent);
  lastStart = now;
  const fresh = { id: now.toString(36), at: new Date(now).toISOString(), pc: 'pending' };
  await mkdir(SCAN, { recursive: true });
  await writeFile(JOB, JSON.stringify(fresh));
  const started = runVps();
  console.log(new Date().toISOString(), 'scan', source, fresh.id, started ? 'run lance' : 'run deja en cours');
  await publish(await status({ started }));
  return { accepted: true, started, job: fresh };
}

// Abonnement SSE a ntfy : ancien canal public (et secours), il ne transporte
// que le mot "scan". Toute panne reseau est retentee toutes les 3 s.
async function ntfyLoop() {
  for (;;) {
    try {
      const r = await fetch(`${PUB}/sse`, { headers: { accept: 'text/event-stream' } });
      if (!r.ok || !r.body) throw new Error(`sse ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          let m;
          try { m = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (m.event !== 'message' || !m.message) continue;
          if (String(m.title || '').toLowerCase() === 'status') continue;
          if (String(m.message).trim().toLowerCase() !== 'scan') continue;
          handleScan('ntfy');
        }
      }
    } catch (e) {
      console.error(new Date().toISOString(), 'sse:', e.message);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

// --- API NetBird, pour le PC uniquement -------------------------------------
const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
};

const netbird = (req) => {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip.startsWith('10.200.') || ip === '127.0.0.1' || ip === '::1';
};

// L'API publique est exposee par nginx sur le VPS. Elle ne renvoie que l'etat
// (jamais les annonces) et n'accepte que les deux origines de la page.
function publicCors(req, res) {
  const origin = String(req.headers.origin || '');
  res.setHeader('vary', 'Origin');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (PUBLIC_ORIGINS.has(origin)) res.setHeader('access-control-allow-origin', origin);
}

function publicOriginOk(req) {
  const origin = String(req.headers.origin || '');
  return !origin || PUBLIC_ORIGINS.has(origin);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const action = url.pathname.replace(/^\/+|\/+$/g, '');
  try {
    // API publique : seulement l'etat et le declencheur, jamais les annonces.
    if (action === 'public/status' || action === 'public/scan') {
      publicCors(req, res);
      if (!publicOriginOk(req)) return json(res, 403, { error: 'origine non autorisee' });
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (action === 'public/status' && req.method === 'GET') return json(res, 200, await status());
      if (action === 'public/scan' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1000) return json(res, 413, { error: 'trop gros' });
        }
        if (String(body).trim().toLowerCase() !== 'scan') return json(res, 400, { error: 'demande invalide' });
        const out = await handleScan('api');
        if (!out.accepted) return json(res, 429, { error: out.reason || 'scan deja lance', retry: out.retry, status: await status() });
        return json(res, 202, { ok: true, job: out.job, status: await status({ started: out.started }) });
      }
      return json(res, 405, { error: 'methode non autorisee' });
    }
    if (!netbird(req)) return json(res, 403, { error: 'reseau NetBird uniquement' });
    if (action === 'pc-alive') {
      pcAliveAt = Date.now();
      return json(res, 200, { ok: true });
    }
    if (action === 'status') return json(res, 200, await status());
    if (action === 'pc-next') {
      const job = await readJson(JOB, null);
      if (!job || job.pc !== 'pending' || Date.now() - new Date(job.at).getTime() > JOB_TTL_MS) return json(res, 204, {});
      job.pc = 'taken';
      job.takenAt = new Date().toISOString();
      await writeFile(JOB, JSON.stringify(job));
      console.log(new Date().toISOString(), 'pc-next', job.id);
      await publish(await status());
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
      await publish(await status());
      return json(res, 200, { ok: true, ads: ads.length });
    }
    if (action === 'pc-status' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const info = JSON.parse(body || '{}');
      const job = await readJson(JOB, null);
      if (job) {
        job.pc = info.ok ? 'done' : 'error';
        job.error = info.error ? String(info.error).slice(0, 300) : null;
        job.doneAt = new Date().toISOString();
        await writeFile(JOB, JSON.stringify(job));
      }
      console.log(new Date().toISOString(), 'pc-status', info.ok ? 'ok' : 'erreur', info.error || '');
      await publish(await status());
      return json(res, 200, { ok: true });
    }
    // Annonces a verifier depuis le PC : toutes celles que la page affiche, aimees,
    // vues, postulees ou ecartees comprises, pour les sources que seul Brave voit.
    if (action === 'alive-list') {
      const store = await readJson(path.join(STATE, 'store.json'), {});
      const gone = await readJson(path.join(STATE, 'gone.json'), {});
      const BROWSER_ONLY = new Set(['leboncoin', 'jinka', 'les deux', 'pap']);
      const out = Object.values(store)
        .filter((a) => a && a.scored && BROWSER_ONLY.has(a.source) && !gone[a.id])
        .map((a) => ({ id: a.id, urls: [a.url, a.otherUrl].filter(Boolean) }));
      return json(res, 200, out);
    }
    if (action === 'alive-result' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024 * 1024) { req.destroy(); return json(res, 413, { error: 'trop gros' }); }
      }
      const ids = (JSON.parse(body || '{}').gone || []).map(String);
      const store = await readJson(path.join(STATE, 'store.json'), {});
      const gone = await readJson(path.join(STATE, 'gone.json'), {});
      // on n'accepte que des annonces connues : le PC ne peut pas inventer d'identifiants
      const fresh = ids.filter((id) => store[id] && !gone[id]);
      const at = new Date().toISOString();
      for (const id of fresh) gone[id] = { at, via: 'pc' };
      if (fresh.length) {
        await writeFile(path.join(STATE, 'gone.json'), JSON.stringify(gone));
        runVps();
      }
      console.log(new Date().toISOString(), 'alive-result', fresh.length, 'annonce(s) disparue(s)');
      return json(res, 200, { ok: true, gone: fresh.length });
    }
    return json(res, 404, { error: 'action inconnue' });
  } catch (e) {
    console.error(new Date().toISOString(), 'erreur', e.message);
    return json(res, 500, { error: e.message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`scan-server ${PORT} pret · ntfy ${PUB}`);
  ntfyLoop();
});
