// ─────────────────────────────────────────────────────────────────────────────
// results-sync — Netlify Scheduled Function (zero dipendenze: solo fetch)
//
// Ogni giorno recepisce da SofaScore i risultati + marcatori delle partite
// europee già iniziate e non ancora chiuse, poi ricalcola i punti bomber.
// È idempotente: elabora solo le partite con status !== 'finished' iniziate da
// almeno RESULT_DELAY_H ore; nei giorni senza nuove partite chiuse non fa alcuna
// chiamata a SofaScore (costo RapidAPI ~zero fuori dalle giornate).
//
// Variabili d'ambiente (Netlify → Site settings → Environment variables):
//   RAPIDAPI_KEY               chiave RapidAPI per host sofascore.p.rapidapi.com
//   FIREBASE_SERVICE_ACCOUNT   JSON del service account Firebase (grezzo o base64)
//   FIREBASE_DB_URL            (opz.) URL del Realtime Database
//   EURO_TOURNAMENTS           (opz.) id uniqueTournament europei, default "7,679,17015"
//                              (Champions=7, Europa=679, Conference=17015)
//   RESULT_DELAY_H             (opz.) ore dopo il kickoff prima di leggere il risultato, default 3
// ─────────────────────────────────────────────────────────────────────────────

import crypto from 'node:crypto';

// Mer/Gio/Ven alle 00:00 UTC (= 01:00 CET / 02:00 CEST): recepisce le partite del
// giorno prima (Champions/Europa mar-mer, Europa/Conference gio).
export const config = { schedule: '0 0 * * 3,4,5' };

// Date (fuso Europe/Rome) in cui si giocano le partite della fase campionato: la
// sync lavora solo il giorno DOPO una di queste (imposta SYNC_FORCE=1 per forzare).
const PLAY_DATES = new Set([
  '2026-09-08', '2026-09-09', '2026-09-10',   // 1ª giornata
  '2026-10-13', '2026-10-14',                 // 2ª
  '2026-10-20', '2026-10-21',                 // 3ª
  '2026-11-03', '2026-11-04',                 // 4ª
  '2026-11-24', '2026-11-25',                 // 5ª
  '2026-12-08', '2026-12-09',                 // 6ª
  '2027-01-19', '2027-01-20',                 // 7ª
  '2027-01-27'                                // 8ª
]);
function romeDate(ms) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(ms));
  const g = t => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function yesterdayRome(now) {
  const today = romeDate(now);
  return romeDate(new Date(`${today}T12:00:00Z`).getTime() - 24 * 3600 * 1000);
}

const RAPID_HOST = 'sofascore.p.rapidapi.com';
const RAPID_KEY  = process.env.RAPIDAPI_KEY;
const DB_URL     = (process.env.FIREBASE_DB_URL
  || 'https://pronostici-eac95-default-rtdb.europe-west1.firebasedatabase.app').replace(/\/$/, '');
const SA_RAW     = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const RESULT_DELAY_H = Number(process.env.RESULT_DELAY_H || 3);
const EURO_TOURNAMENTS = new Set(
  (process.env.EURO_TOURNAMENTS || '7,679,17015').split(',').map(s => Number(s.trim()))
);
const BOMBER_PTS_PER_MATCH = 3;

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
async function sofa(path) {
  const r = await fetch(`https://${RAPID_HOST}${path}`, {
    headers: { 'x-rapidapi-key': RAPID_KEY, 'x-rapidapi-host': RAPID_HOST }
  });
  if (!r.ok) throw new Error(`SofaScore ${path} → HTTP ${r.status}`);
  return r.json();
}
const eventsOf   = d => d?.events || d?.data?.events || d?.data || [];
const isFinished = e => e?.status?.type === 'finished' || e?.status?.code === 100;

const _incCache = new Map();   // eventId → [playerId,...]
async function scorersOf(eventId) {
  const k = String(eventId);
  if (_incCache.has(k)) return _incCache.get(k);
  let out = [];
  try {
    const d = await sofa(`/matches/get-incidents?matchId=${eventId}`);
    const inc = d?.incidents || d?.data?.incidents || [];
    out = inc
      .filter(i => i.incidentType === 'goal' && i.incidentClass !== 'ownGoal' && i.player?.id)
      .map(i => String(i.player.id));
  } catch (e) { console.error('scorersOf', eventId, e.message); }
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
    } catch (e) { console.error('lastMatches', teamSofaId, pg, e.message); break; }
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
        scorers  : await scorersOf(ev.id),
        eventId  : ev.id
      };
    }
  } catch (e) { console.error('resolveMatch', key, e.message); }
  _matchCache.set(key, out);
  return out;
}

// Punti bomber stagionali: +3 per ogni partita europea in cui il giocatore ha
// segnato (doppietta/tripletta contano comunque +3). Ricalcolo cumulativo.
const _bomberCache = new Map(); // playerId → points|null
async function bomberPoints(playerId, database) {
  const k = String(playerId);
  if (_bomberCache.has(k)) return _bomberCache.get(k);
  let pts = null;
  try {
    const g = database.giocatori?.[k];
    const teamSofa = g && database.squadre?.[g.squadraId]?.sofaId;
    if (teamSofa) {
      const events = (await lastMatches(teamSofa, 3))
        .filter(e => isFinished(e) && EURO_TOURNAMENTS.has(e.tournament?.uniqueTournament?.id));
      let scored = 0;
      for (const ev of events) {
        const scorers = await scorersOf(ev.id);
        if (scorers.includes(k)) scored++;
      }
      pts = scored * BOMBER_PTS_PER_MATCH;
    }
  } catch (e) { console.error('bomberPoints', playerId, e.message); }
  _bomberCache.set(k, pts);
  return pts;
}

// ── Handler ──────────────────────────────────────────────────────────────────
export default async function handler() {
  if (!RAPID_KEY || !SA_RAW) {
    console.error('results-sync: variabili d\'ambiente mancanti (RAPIDAPI_KEY / FIREBASE_SERVICE_ACCOUNT)');
    return new Response('missing env', { status: 500 });
  }

  const now = Date.now();
  // Attiva solo il giorno dopo una giornata di gioco (salvo SYNC_FORCE=1).
  const yest = yesterdayRome(now);
  if (process.env.SYNC_FORCE !== '1' && !PLAY_DATES.has(yest)) {
    const m = `results-sync: nessuna giornata giocata il ${yest} — skip`;
    console.log(m);
    return new Response(m);
  }

  const [leghe, database] = await Promise.all([
    dbGet('pronostici/leghe'),
    dbGet('pronostici/database')
  ]);
  const db = { squadre: database?.squadre || {}, giocatori: database?.giocatori || {} };
  const cutoff = now - RESULT_DELAY_H * 3600 * 1000;

  let fixturesClosed = 0, bombersUpdated = 0;

  for (const [legaId, lega] of Object.entries(leghe || {})) {
    const fixtures = lega.fixtures || {};
    const updates = {};

    for (const [fxId, f] of Object.entries(fixtures)) {
      if (f.status === 'finished' || !f.homeSofaId || !f.awaySofaId) continue;
      if ((f.kickoff || 0) > cutoff) continue;                 // non ancora (probabilmente) finita
      const res = await resolveMatch(f);
      if (!res) continue;                                      // non trovata / non conclusa
      updates[`${fxId}/homeGoals`] = res.homeGoals;
      updates[`${fxId}/awayGoals`] = res.awayGoals;
      updates[`${fxId}/scorers`]   = res.scorers.filter(id => db.giocatori[id]); // solo id noti al DB
      updates[`${fxId}/status`]    = 'finished';
    }

    const closedThisLega = Object.keys(updates).length > 0;
    if (closedThisLega) {
      await dbUpdate(`pronostici/leghe/${legaId}/fixtures`, updates);
      fixturesClosed += Object.keys(updates).filter(k => k.endsWith('/status')).length;
    }

    // Ricalcolo bomber solo se in questa lega si è appena chiusa almeno una partita
    if (!closedThisLega) continue;
    const scelte = lega.scelteStagionali || {};
    const bomberUpdates = {};
    for (const [puid, sc] of Object.entries(scelte)) {
      if (!sc?.giocatoreId) continue;
      const pts = await bomberPoints(sc.giocatoreId, db);
      if (pts != null) bomberUpdates[puid] = pts;
    }
    if (Object.keys(bomberUpdates).length) {
      await dbUpdate(`pronostici/leghe/${legaId}/bomberPoints`, bomberUpdates);
      bombersUpdated += Object.keys(bomberUpdates).length;
    }
  }

  const msg = `results-sync ok: ${fixturesClosed} partite chiuse, ${bombersUpdated} bomber aggiornati`;
  console.log(msg);
  return new Response(msg);
}
