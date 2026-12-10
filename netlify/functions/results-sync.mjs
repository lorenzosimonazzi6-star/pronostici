// ─────────────────────────────────────────────────────────────────────────────
// results-sync — Netlify Scheduled Function (zero dipendenze: solo fetch)
//
// Ogni giorno recepisce da SofaScore i risultati + marcatori delle partite
// europee già iniziate e non ancora chiuse e li salva sul DB. I punti (compresi
// quelli del bomber, +3 per ogni partita europea in cui ha segnato) sono derivati
// lato app dai marcatori salvati: qui NON si ricalcola nulla lato server, per
// tenere al minimo le chiamate a SofaScore.
// È idempotente: elabora solo le partite con status !== 'finished' iniziate da
// almeno RESULT_DELAY_H ore; nei giorni senza nuove partite chiuse non fa alcuna
// chiamata a SofaScore (costo RapidAPI ~zero fuori dalle giornate).
//
// Variabili d'ambiente (Netlify → Site settings → Environment variables):
//   RAPIDAPI_KEY               chiave RapidAPI per host sofascore.p.rapidapi.com
//   FIREBASE_SERVICE_ACCOUNT   JSON del service account Firebase (grezzo o base64)
//   FIREBASE_DB_URL            (opz.) URL del Realtime Database
//   RESULT_DELAY_H             (opz.) ore dopo il kickoff prima di leggere il risultato, default 3
// ─────────────────────────────────────────────────────────────────────────────

import crypto from 'node:crypto';

// Ogni giorno alle 00:00 UTC (= 01:00 CET / 02:00 CEST). Nei giorni senza partite
// da chiudere la guardia esce subito (solo letture DB, zero chiamate a SofaScore):
// girare ogni giorno è quindi sicuro e rende la sync indipendente dal giorno della
// settimana in cui si gioca (Champions/Europa/Conference mar-mer-gio o recuperi).
export const config = { schedule: '0 0 * * *' };

// Le "date di gioco" NON sono più hardcodate: la sync decide se lavorare
// guardando i calci d'inizio reali delle partite nel calendario (DB). Elabora le
// partite non ancora chiuse iniziate da ≥ RESULT_DELAY_H ore e non più vecchie di
// RESULT_LOOKBACK_H ore; se non ce n'è nessuna esce senza chiamare SofaScore
// (salvo SYNC_FORCE=1, che ignora anche la finestra temporale per i recuperi).

const RAPID_HOST = 'sofascore.p.rapidapi.com';
const RAPID_KEY  = process.env.RAPIDAPI_KEY;
const DB_URL     = (process.env.FIREBASE_DB_URL
  || 'https://pronostici-eac95-default-rtdb.europe-west1.firebasedatabase.app').replace(/\/$/, '');
const SA_RAW     = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const RESULT_DELAY_H = Number(process.env.RESULT_DELAY_H || 3);
// Finestra massima all'indietro (ore) entro cui una partita non chiusa viene
// ancora recepita: copre eventuali run saltati. Default 7 giorni.
const RESULT_LOOKBACK_H = Number(process.env.RESULT_LOOKBACK_H || 168);
// Chiamate SofaScore in parallelo e budget di tempo (Netlify interrompe la
// function a ~30 s): dopo TIME_BUDGET_MS non si avviano nuove partite.
const CONCURRENCY    = Number(process.env.SYNC_CONCURRENCY || 4);
const TIME_BUDGET_MS = Number(process.env.SYNC_TIME_BUDGET_MS || 20000);

// ── Firebase Realtime Database (REST + OAuth2 da service account) ─────────────
function serviceAccount() {
  const json = SA_RAW.trim().startsWith('{') ? SA_RAW : Buffer.from(SA_RAW, 'base64').toString('utf8');
  return JSON.parse(json);
}

// Access token OAuth2 (scope firebase.database) firmando un JWT col crypto nativo.
let _token = null, _tokenExp = 0, _tokenInFlight = null;
function accessToken() {
  if (_token && Date.now() < _tokenExp - 60_000) return Promise.resolve(_token);
  if (_tokenInFlight) return _tokenInFlight;
  _tokenInFlight = fetchAccessToken().finally(() => { _tokenInFlight = null; });
  return _tokenInFlight;
}
async function fetchAccessToken() {
  const sa = serviceAccount();
  const iat = Math.floor(Date.now() / 1000);
  const claim = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat, exp: iat + 3600
  };
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claim)}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const jwt = `${unsigned}.${sig}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`
  });
  if (!r.ok) throw new Error(`OAuth token → HTTP ${r.status} ${await r.text()}`);
  const j = await r.json();
  _token = j.access_token;
  _tokenExp = Date.now() + (j.expires_in || 3600) * 1000;
  return _token;
}

async function dbGet(path) {
  const r = await fetch(`${DB_URL}/${path}.json`, {
    headers: { Authorization: `Bearer ${await accessToken()}` }
  });
  if (!r.ok) throw new Error(`DB GET ${path} → HTTP ${r.status}`);
  return r.json();
}
async function dbUpdate(path, data) {
  const r = await fetch(`${DB_URL}/${path}.json`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!r.ok) throw new Error(`DB PATCH ${path} → HTTP ${r.status}`);
  return r.json();
}

// ── SofaScore (RapidAPI) ─────────────────────────────────────────────────────
// Errore "fatale" di RapidAPI (chiave/abbonamento/quota): inutile continuare a
// chiamare, ogni richiesta successiva fallirebbe allo stesso modo.
class FatalApiError extends Error {}
const FATAL_STATUS = new Set([401, 403, 429]);
const FETCH_TIMEOUT_MS = Number(process.env.FETCH_TIMEOUT_MS || 8000);

// Limite al secondo del piano RapidAPI (BASIC): le chiamate partono distanziate
// di almeno RATE_MS (anche con piu' worker in parallelo) e, se arriva comunque
// un 429 "rate limit per second", si riprova dopo una pausa. Il 429 di quota
// mensile resta invece un errore fatale.
const RATE_MS     = Number(process.env.SOFA_RATE_MS || 350);
const MAX_RETRIES = 3;
let _nextSlot = 0;
async function rateSlot() {
  const now = Date.now();
  const at = Math.max(now, _nextSlot);
  _nextSlot = at + RATE_MS;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
}

async function sofa(path, attempt = 0) {
  await rateSlot();
  const r = await fetch(`https://${RAPID_HOST}${path}`, {
    headers: { 'x-rapidapi-key': RAPID_KEY, 'x-rapidapi-host': RAPID_HOST },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)      // niente chiamate appese
  });
  if (!r.ok) {
    const body = (await r.text().catch(() => '')).slice(0, 200);
    if (r.status === 429 && /per second/i.test(body) && attempt < MAX_RETRIES) {
      await new Promise(res => setTimeout(res, 1000 * (attempt + 1)));   // 1 s, 2 s, 3 s
      return sofa(path, attempt + 1);
    }
    const msg = `SofaScore ${path} → HTTP ${r.status} ${body}`;
    throw FATAL_STATUS.has(r.status) ? new FatalApiError(msg) : new Error(msg);
  }
  return r.json();
}
const eventsOf   = d => d?.events || d?.data?.events || d?.data || [];
const isFinished = e => e?.status?.type === 'finished' || e?.status?.code === 100;

// Marcatori (un elemento per gol) di una partita, con DUE livelli di cache per
// non richiamare mai due volte SofaScore per lo stesso evento:
//  1) _incCache      → cache in memoria, valida per la singola esecuzione;
//  2) _dbInc/_dbIncNew → cache PERSISTENTE su Realtime DB (pronostici/sofaCache/
//     incidents/$eventId = csv degli id, "" per 0 gol). Precaricata a inizio run
//     e riscritta a fine run con le sole voci nuove. Le partite chiuse hanno
//     marcatori definitivi, quindi la cache non scade.
const _incCache = new Map();   // eventId → [playerId,...]  (per-run)
let _dbInc = {};               // eventId → csv (cache DB precaricata)
const _dbIncNew = {};          // eventId → csv (voci nuove da persistere)
async function scorersOf(eventId) {
  const k = String(eventId);
  if (_incCache.has(k)) return _incCache.get(k);
  // Cache persistente: nessuna chiamata a SofaScore per eventi già visti.
  if (Object.prototype.hasOwnProperty.call(_dbInc, k)) {
    const csv = _dbInc[k];
    const cached = csv ? String(csv).split(',').filter(Boolean) : [];
    _incCache.set(k, cached);
    return cached;
  }
  let out = [];
  try {
    const d = await sofa(`/matches/get-incidents?matchId=${eventId}`);
    const inc = d?.incidents || d?.data?.incidents || [];
    out = inc
      .filter(i => i.incidentType === 'goal' && i.incidentClass !== 'ownGoal' && i.player?.id)
      .map(i => String(i.player.id));
    _dbIncNew[k] = out.join(',');   // persisti (anche "" per 0 gol); errori non cachati
  } catch (e) {
    // Nessun fallback a "0 marcatori": se i marcatori non arrivano la partita NON
    // va chiusa (altrimenti verrebbe salvata come finita senza marcatori e il run
    // successivo non la riprenderebbe). L'errore risale a resolveMatch.
    console.error('scorersOf', eventId, e.message);
    throw e;
  }
  _incCache.set(k, out);
  return out;
}

const _lastCache = new Map();  // "teamSofaId:pages" → [event,...]
async function lastMatches(teamSofaId, pages = 1) {
  const k = `${teamSofaId}:${pages}`;
  if (_lastCache.has(k)) return _lastCache.get(k);
  const all = [];
  for (let pg = 0; pg < pages; pg++) {
    try {
      const d = await sofa(`/teams/get-last-matches?teamId=${teamSofaId}&pageIndex=${pg}`);
      const evs = eventsOf(d);
      all.push(...evs);
      if (evs.length < 10) break;
    } catch (e) {
      if (e instanceof FatalApiError) throw e;
      console.error('lastMatches', teamSofaId, pg, e.message); break;
    }
  }
  _lastCache.set(k, all);
  return all;
}

// Risultato di una partita fra due squadre (per ID SofaScore).
const _matchCache = new Map(); // "home-away" → {homeGoals,awayGoals,scorers,eventId}|null
async function resolveMatch(f) {
  const key = `${f.homeSofaId}-${f.awaySofaId}`;
  if (_matchCache.has(key)) return _matchCache.get(key);
  let out = null;
  try {
    const events = await lastMatches(f.homeSofaId, 1);
    const ev = events.find(e =>
      isFinished(e) &&
      String(e.homeTeam?.id) === String(f.homeSofaId) &&
      String(e.awayTeam?.id) === String(f.awaySofaId));
    if (ev && ev.homeScore?.current != null && ev.awayScore?.current != null) {
      out = {
        homeGoals: ev.homeScore.current,
        awayGoals: ev.awayScore.current,
        // 0-0: nessun marcatore possibile, inutile chiamare get-incidents.
        scorers  : (ev.homeScore.current + ev.awayScore.current === 0) ? [] : await scorersOf(ev.id),
        eventId  : ev.id
      };
    }
  } catch (e) {
    if (e instanceof FatalApiError) throw e;
    console.error('resolveMatch', key, e.message);
  }
  _matchCache.set(key, out);
  return out;
}

// I punti del bomber NON si ricalcolano piu' qui: l'app li deriva dai marcatori
// (scorers) gia' salvati sulle partite, senza alcuna chiamata extra a SofaScore.

// ── Handler ──────────────────────────────────────────────────────────────────
export default async function handler() {
  if (!RAPID_KEY || !SA_RAW) {
    console.error('results-sync: variabili d\'ambiente mancanti (RAPIDAPI_KEY / FIREBASE_SERVICE_ACCOUNT)');
    return new Response('missing env', { status: 500 });
  }

  // Netlify riusa l'istanza "calda" fra esecuzioni ravvicinate: le cache a livello
  // di modulo sopravvivrebbero al run precedente (es. partite andate in timeout
  // rimaste in cache come "non trovate"). Ogni esecuzione riparte da zero.
  _incCache.clear(); _lastCache.clear(); _matchCache.clear();
  for (const k of Object.keys(_dbIncNew)) delete _dbIncNew[k];
  _nextSlot = 0;

  const now    = Date.now();
  const forced = process.env.SYNC_FORCE === '1';

  const [leghe, database, sofaInc] = await Promise.all([
    dbGet('pronostici/leghe'),
    dbGet('pronostici/database'),
    dbGet('pronostici/sofaCache/incidents')   // cache persistente marcatori
  ]);
  const db = { squadre: database?.squadre || {}, giocatori: database?.giocatori || {} };
  _dbInc = sofaInc || {};

  const cutoff = now - RESULT_DELAY_H    * 3600 * 1000;   // iniziata da ≥ RESULT_DELAY_H ore
  const oldest = now - RESULT_LOOKBACK_H * 3600 * 1000;   // non più vecchia di RESULT_LOOKBACK_H ore
  // Una partita è "da chiudere" se: non finita, con id SofaScore, calcio d'inizio
  // già passato di ≥ RESULT_DELAY_H ore e (salvo SYNC_FORCE) entro la finestra.
  const isClosable = f => !!f && f.status !== 'finished' && f.homeSofaId && f.awaySofaId
    && (f.kickoff || 0) <= cutoff
    && (forced || (f.kickoff || 0) >= oldest);

  // Guardia dedotta dal calendario reale (sostituisce PLAY_DATES): se nessuna lega
  // ha partite da chiudere, esci senza nessuna chiamata a SofaScore.
  const anyClosable = Object.values(leghe || {})
    .some(lega => Object.values(lega.fixtures || {}).some(isClosable));
  if (!forced && !anyClosable) {
    const m = 'results-sync: nessuna partita da chiudere nella finestra — skip';
    console.log(m);
    return new Response(m);
  }

  let fixturesClosed = 0, bomberPurged = 0;

  // 1) Partite uniche da risolvere (stessa coppia home-away in piu' leghe = una
  //    sola risoluzione). Prima venivano risolte in sequenza dentro il ciclo della
  //    prima lega e scritte solo a fine lega: con molte partite si sforava il
  //    limite di 30 s di Netlify e non veniva salvato NULLA.
  const unique = new Map();   // "home-away" → fixture
  for (const lega of Object.values(leghe || {}))
    for (const f of Object.values(lega.fixtures || {}))
      if (isClosable(f)) unique.set(`${f.homeSofaId}-${f.awaySofaId}`, f);

  // 2) Risoluzione in parallelo (concorrenza limitata) con budget di tempo: oltre
  //    TIME_BUDGET_MS non si avviano nuove partite, così resta il tempo per
  //    scrivere sul DB. Le partite rimaste aperte le prende il run successivo.
  const t0 = Date.now();
  const queue = [...unique.values()];
  let fatal = null, skippedForTime = 0;
  async function worker() {
    while (queue.length && !fatal) {
      if (Date.now() - t0 > TIME_BUDGET_MS) { skippedForTime = queue.length; queue.length = 0; break; }
      const f = queue.shift();
      try { await resolveMatch(f); }
      catch (e) { if (e instanceof FatalApiError) fatal = e; else console.error('worker', e.message); }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // 3) Scrittura per lega di tutto cio' che e' stato risolto (anche in caso di
  //    errore fatale: quanto ottenuto prima non va perso).
  for (const [legaId, lega] of Object.entries(leghe || {})) {
    // Pulizia una-tantum del vecchio nodo bomberPoints (non piu' usato).
    if (lega.bomberPoints !== undefined) {
      await dbUpdate(`pronostici/leghe/${legaId}`, { bomberPoints: null });
      bomberPurged++;
    }
    const updates = {};
    for (const [fxId, f] of Object.entries(lega.fixtures || {})) {
      if (!isClosable(f)) continue;
      const res = _matchCache.get(`${f.homeSofaId}-${f.awaySofaId}`);
      if (!res) continue;                                      // non trovata / non conclusa / non elaborata
      updates[`${fxId}/homeGoals`] = res.homeGoals;
      updates[`${fxId}/awayGoals`] = res.awayGoals;
      updates[`${fxId}/scorers`]   = res.scorers.filter(id => db.giocatori[id]); // solo id noti al DB
      updates[`${fxId}/status`]    = 'finished';
    }
    if (Object.keys(updates).length) {
      await dbUpdate(`pronostici/leghe/${legaId}/fixtures`, updates);
      fixturesClosed += Object.keys(updates).filter(k => k.endsWith('/status')).length;
    }
  }

  // Persisti le nuove voci nella cache marcatori (le usano i run/recuperi futuri).
  if (Object.keys(_dbIncNew).length) {
    await dbUpdate('pronostici/sofaCache/incidents', _dbIncNew);
  }

  if (fatal) {
    const m = `results-sync ERRORE RapidAPI (chiave/abbonamento/quota): ${fatal.message} — `
      + `salvate comunque ${fixturesClosed} partite`;
    console.error(m);
    return new Response(m, { status: 502 });   // run marcato come fallito
  }

  const msg = `results-sync ok: ${[...unique.keys()].filter(k => _matchCache.get(k)).length}/${unique.size} partite chiuse (${fixturesClosed} aggiornamenti nelle leghe), ${Object.keys(_dbIncNew).length} marcatori messi in cache`
    + (skippedForTime ? `, ${skippedForTime} rinviate per tempo (rilancia o attendi il prossimo run)` : '')
    + (bomberPurged ? `, ${bomberPurged} bomberPoints ripuliti` : '')
    + ` (punti bomber: derivati lato app dai marcatori)`;
  console.log(msg);
  return new Response(msg);
}
