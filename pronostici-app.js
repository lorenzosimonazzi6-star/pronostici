'use strict';

/* ═══════════════════════════════════════════════════════
   FIREBASE CONFIG
   (stesso progetto di fantamondiale_v6 — path separato)
═══════════════════════════════════════════════════════ */
const FIREBASE_CONFIG = {
  apiKey:            "AIzaSyAEBgXdXpXFbFbkh6MmDzfWxqJctNxvi1s",
  authDomain:        "pronostici-eac95.firebaseapp.com",
  databaseURL:       "https://pronostici-eac95-default-rtdb.europe-west1.firebasedatabase.app",
  projectId:         "pronostici-eac95",
  storageBucket:     "pronostici-eac95.firebasestorage.app",
  messagingSenderId: "1073498786448",
  appId:             "1:1073498786448:web:a49609660781cc0a26e615",
  measurementId:     "G-BNTXZQ862K"
};

/* ═══════════════════════════════════════════════════════
   COSTANTI
═══════════════════════════════════════════════════════ */
const SIMPLE  = ['1','X','2'];
const SPECIAL = ['GG','NG','U','O'];
const DOUBLE  = ['1X','X2','12'];

const MAX_SPECIAL = 2;
const MAX_DOUBLE  = 1;

// Punteggi
const PTS_BASE         = 1;
const PTS_JOLLY_SIMPLE = 3;   // jolly corretta con semplice o speciale
const PTS_JOLLY_DOUBLE = 2;   // jolly corretta con doppia chance
const PTS_BONUS        = 3;   // partita bonus admin (qualunque tipo)

const STORAGE_KEY = 'pron_v1';

/* ═══════════════════════════════════════════════════════
   STATO GLOBALE
═══════════════════════════════════════════════════════ */
let db, auth;
let uid = null;

let S = {
  user      : null,   // { uid, nome, legaId }
  legaInfo  : null,   // { nome, adminUid, pwdHash, createdAt }
  parti     : {},     // uid → { nome }
  calendario: [],     // [{ round, matches:[{home,away}] }]
  schedine  : {},     // schId → raw firebase data
  schList   : [],     // [{ id, round, status, deadline }] ordinati
  standing  : {},     // uid → { w,d,l,pf,pa,pts }
  sfide     : {},     // round → uid → { opponent, pts, oppPts, result }
  isAdmin   : false,
  tab       : 'schedina',
  selSchId  : null
};

// Draft locale — non inviato
let draft = { preds: {}, jolly: null };

/* ═══════════════════════════════════════════════════════
   INIT FIREBASE
═══════════════════════════════════════════════════════ */
firebase.initializeApp(FIREBASE_CONFIG);
db   = firebase.database();
auth = firebase.auth();

// Ascolta lo stato auth — gestisce login, logout e refresh pagina
auth.onAuthStateChanged(user => {
  if (user) {
    uid = user.uid;
    boot(user);
  } else {
    uid = null;
    showAuthScreen();
  }
});

/* ═══════════════════════════════════════════════════════
   BOOT
═══════════════════════════════════════════════════════ */
async function boot(user) {
  S.user = {
    uid:    user.uid,
    nome:   user.displayName || user.email.split('@')[0],
    email:  user.email,
    legaId: null
  };

  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  if (saved && saved.uid === uid && saved.legaId) {
    S.user.legaId = saved.legaId;
    loadLega(saved.legaId);
    return;
  }

  // Nessuna lega in localStorage: cerca le leghe dell'utente su Firebase
  loading(true);
  try {
    const snap    = await db.ref(`pronostici/users/${uid}/leghe`).once('value');
    const legheIds = snap.exists() ? Object.keys(snap.val()) : [];
    if (legheIds.length === 1) {
      const legaId = legheIds[0];
      S.user.legaId = legaId;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ uid, legaId }));
      loadLega(legaId);
    } else {
      await showLegaScreen(legheIds);
    }
  } catch(e) {
    await showLegaScreen([]);
  } finally {
    loading(false);
  }
}

/* ═══════════════════════════════════════════════════════
   SCHERMATE
═══════════════════════════════════════════════════════ */
function showAuthScreen() {
  document.getElementById('auth-screen').style.display  = '';
  document.getElementById('lega-screen').style.display  = 'none';
  document.getElementById('app-screen').style.display   = 'none';
}

async function showLegaScreen(legheIds) {
  document.getElementById('auth-screen').style.display  = 'none';
  document.getElementById('lega-screen').style.display  = '';
  document.getElementById('app-screen').style.display   = 'none';
  const label = document.getElementById('lega-user-label');
  if (label) label.textContent = `Ciao, ${S.user.nome}!`;

  // Se legheIds non è passato, interroga Firebase (es. dopo exitLega)
  if (!legheIds) {
    try {
      const snap = await db.ref(`pronostici/users/${uid}/leghe`).once('value');
      legheIds = snap.exists() ? Object.keys(snap.val()) : [];
    } catch(e) {
      legheIds = [];
    }
  }

  const mieEl = document.getElementById('lega-mie-leghe');
  if (!mieEl) return;

  if (legheIds.length === 0) {
    mieEl.style.display = 'none';
    return;
  }

  mieEl.style.display = '';
  mieEl.innerHTML = '<p class="admin-hint" style="text-align:center">Caricamento...</p>';

  const leghe = [];
  for (const id of legheIds) {
    try {
      const snap = await db.ref(`pronostici/leghe/${id}/info`).once('value');
      if (snap.exists()) leghe.push({ id, ...snap.val() });
    } catch(e) { /* lega non più accessibile */ }
  }

  if (leghe.length === 0) { mieEl.style.display = 'none'; return; }

  mieEl.innerHTML = `
    <p class="lega-mie-title">Le tue leghe</p>
    ${leghe.map(l => `
      <button class="btn-lega-item" onclick="rientraLega('${l.id}')">
        <span class="material-icons-round">groups</span>
        <span class="btn-lega-nome">${l.nome}</span>
        <span class="material-icons-round btn-lega-arrow">chevron_right</span>
      </button>
    `).join('')}
    <div class="lega-mie-sep"><span>oppure</span></div>
  `;
}

function rientraLega(legaId) {
  S.user.legaId = legaId;
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ uid, legaId }));
  loadLega(legaId);
}

function showApp() {
  document.getElementById('auth-screen').style.display  = 'none';
  document.getElementById('lega-screen').style.display  = 'none';
  document.getElementById('app-screen').style.display   = '';
}

/* ═══════════════════════════════════════════════════════
   AUTH — Email / Password
═══════════════════════════════════════════════════════ */
function switchAuthMode(mode) {
  document.querySelectorAll('#auth-screen .auth-sw-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('auth-login-form').style.display    = mode === 'login'    ? '' : 'none';
  document.getElementById('auth-register-form').style.display = mode === 'register' ? '' : 'none';
}

async function loginUser() {
  const email = v('login-email');
  const pwd   = document.getElementById('login-pwd').value;
  if (!email || !pwd) return toast('Inserisci email e password', 'err');

  loading(true);
  try {
    await auth.signInWithEmailAndPassword(email, pwd);
    // onAuthStateChanged chiama boot()
  } catch(e) {
    toast(authErrMsg(e.code), 'err');
  } finally {
    loading(false);
  }
}

async function registerUser() {
  const nome = v('reg-nome');
  const email = v('reg-email');
  const pwd   = document.getElementById('reg-pwd').value;
  const pwd2  = document.getElementById('reg-pwd2').value;

  if (!nome || !email || !pwd) return toast('Compila tutti i campi', 'err');
  if (pwd !== pwd2)            return toast('Le password non coincidono', 'err');
  if (pwd.length < 6)          return toast('Password minimo 6 caratteri', 'err');

  loading(true);
  try {
    const cred = await auth.createUserWithEmailAndPassword(email, pwd);
    await cred.user.updateProfile({ displayName: nome });
    boot(auth.currentUser); // updateProfile è async: forziamo boot col profilo aggiornato
  } catch(e) {
    toast(authErrMsg(e.code), 'err');
  } finally {
    loading(false);
  }
}

async function logoutUser() {
  if (!confirm('Vuoi uscire dall\'account?')) return;
  localStorage.removeItem(STORAGE_KEY);
  await auth.signOut();
  // onAuthStateChanged mostra auth screen
}

function authErrMsg(code) {
  const map = {
    'auth/email-already-in-use': 'Email già registrata — prova ad accedere',
    'auth/invalid-email':        'Email non valida',
    'auth/weak-password':        'Password troppo debole (minimo 6 caratteri)',
    'auth/user-not-found':       'Nessun account con questa email',
    'auth/wrong-password':       'Password errata',
    'auth/invalid-credential':   'Credenziali non valide',
    'auth/too-many-requests':    'Troppi tentativi — riprova tra qualche minuto'
  };
  return map[code] || 'Errore: ' + code;
}

/* ═══════════════════════════════════════════════════════
   LEGA — Crea / Unisciti
═══════════════════════════════════════════════════════ */
function switchLegaMode(mode) {
  document.querySelectorAll('#lega-screen .auth-sw-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('lega-join-form').style.display   = mode === 'join'   ? '' : 'none';
  document.getElementById('lega-create-form').style.display = mode === 'create' ? '' : 'none';
}

async function createLega() {
  const legaNom = v('create-lega-name');
  const pwd     = document.getElementById('create-password').value;
  if (!legaNom) return toast('Inserisci il nome della lega', 'err');

  loading(true);
  try {
    const pwdHash = pwd ? await sha256(pwd) : null;
    const ref     = db.ref('pronostici/leghe').push();
    const legaId  = ref.key;

    await ref.set({
      info: { nome: legaNom, adminUid: uid, pwdHash, createdAt: Date.now() },
      partecipanti: { [uid]: { nome: S.user.nome, joinedAt: Date.now() } }
    });

    await Promise.all([
      db.ref(`pronostici/users/${uid}/leghe/${legaId}`).set(true),
      db.ref(`pronostici/legheNomi/${legaId}`).set(legaNom)
    ]);
    S.user.legaId = legaId;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ uid, legaId }));
    toast(`Lega "${legaNom}" creata!`, 'ok', 5000);
    loadLega(legaId);
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

let _joinLegaId   = null;
let _searchTimer  = null;

function onJoinNameInput(val) {
  clearTimeout(_searchTimer);
  const q = val.trim();
  if (q.length < 2) {
    document.getElementById('join-search-results').innerHTML = '';
    document.getElementById('join-pwd-section').style.display = 'none';
    _joinLegaId = null;
    return;
  }
  _searchTimer = setTimeout(() => searchLeghe(q), 350);
}

async function searchLeghe(query) {
  const resultsEl = document.getElementById('join-search-results');
  resultsEl.innerHTML = '<p class="search-hint">Ricerca...</p>';

  const snap = await db.ref('pronostici/legheNomi').once('value');
  if (!snap.exists()) { resultsEl.innerHTML = '<p class="search-hint">Nessuna lega trovata</p>'; return; }

  const q = query.toLowerCase();
  const matches = [];
  snap.forEach(child => {
    if (child.val().toLowerCase().includes(q)) matches.push({ id: child.key, nome: child.val() });
  });

  if (matches.length === 0) {
    resultsEl.innerHTML = '<p class="search-hint">Nessuna lega trovata</p>';
    return;
  }

  // Un solo risultato: selezione automatica
  if (matches.length === 1) {
    resultsEl.innerHTML = '';
    selectLega(matches[0].id, matches[0].nome);
    return;
  }

  resultsEl.innerHTML = matches.map(l => `
    <button class="btn-lega-item" onclick="selectLega('${l.id}', '${l.nome.replace(/'/g,"\\'")}')">
      <span class="material-icons-round">groups</span>
      <span class="btn-lega-nome">${l.nome}</span>
      <span class="material-icons-round btn-lega-arrow">chevron_right</span>
    </button>
  `).join('');

  document.getElementById('join-pwd-section').style.display = 'none';
  _joinLegaId = null;
}

async function selectLega(legaId, legaNome) {
  _joinLegaId = legaId;
  const snap = await db.ref(`pronostici/leghe/${legaId}/info`).once('value');
  const info = snap.val() || {};
  const pwdSection = document.getElementById('join-pwd-section');
  document.getElementById('join-selected-name').textContent = legaNome;
  document.getElementById('join-password').value = '';
  document.getElementById('join-pwd-label').textContent = info.pwdHash ? 'Password richiesta' : 'Password (non richiesta)';
  pwdSection.style.display = '';
}

async function joinLega() {
  if (!_joinLegaId) return toast('Seleziona prima una lega dalla lista', 'err');
  const pwd = document.getElementById('join-password').value;

  loading(true);
  try {
    const snap = await db.ref(`pronostici/leghe/${_joinLegaId}/info`).once('value');
    if (!snap.exists()) return toast('Lega non trovata', 'err');

    const info = snap.val();
    if (info.pwdHash) {
      const h = await sha256(pwd);
      if (h !== info.pwdHash) { loading(false); return toast('Password errata', 'err'); }
    }

    const meSnap = await db.ref(`pronostici/leghe/${_joinLegaId}/partecipanti/${uid}`).once('value');
    if (!meSnap.exists()) {
      await db.ref(`pronostici/leghe/${_joinLegaId}/partecipanti/${uid}`).set({
        nome: S.user.nome, joinedAt: Date.now()
      });
    }

    await db.ref(`pronostici/users/${uid}/leghe/${_joinLegaId}`).set(true);
    S.user.legaId = _joinLegaId;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ uid, legaId: _joinLegaId }));
    loadLega(_joinLegaId);
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

function exitLega() {
  if (!confirm('Vuoi uscire dalla lega? Potrai rientrare con lo stesso ID.')) return;
  const oldLegaId = S.user?.legaId;
  if (oldLegaId) db.ref(`pronostici/leghe/${oldLegaId}`).off();
  localStorage.removeItem(STORAGE_KEY);
  S.user.legaId = null;
  S.legaInfo = null; S.parti = {}; S.calendario = []; S.schedine = {};
  S.schList = []; S.standing = {}; S.sfide = {}; S.selSchId = null;
  S.isAdmin = false; S.tab = 'schedina';
  draft = { preds:{}, jolly:null };
  showLegaScreen();
}

/* ═══════════════════════════════════════════════════════
   LOAD LEGA — Firebase listeners
═══════════════════════════════════════════════════════ */
function loadLega(legaId) {
  showApp();

  // ── Info lega ──
  db.ref(`pronostici/leghe/${legaId}/info`).on('value', snap => {
    S.legaInfo = snap.val() || {};
    S.isAdmin  = S.legaInfo.adminUid === uid;
    document.getElementById('nav-lega-name').textContent = S.legaInfo.nome || 'Lega';
    document.getElementById('nav-user-name').textContent  = S.user.nome;
    const adminTab = document.querySelector('.admin-tab');
    if (adminTab) adminTab.style.display = S.isAdmin ? '' : 'none';
    if (S.tab === 'admin') renderAdmin();
  });

  // ── Partecipanti ──
  db.ref(`pronostici/leghe/${legaId}/partecipanti`).on('value', snap => {
    S.parti = snap.val() || {};
    if (S.tab === 'classifica') renderClassifica();
    if (S.tab === 'calendario') renderCalendario(curCalView());
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Calendario ──
  db.ref(`pronostici/leghe/${legaId}/calendario`).on('value', snap => {
    const raw = snap.val() || {};
    S.calendario = Object.entries(raw)
      .map(([r, d]) => ({ round: parseInt(r), matches: d.matches || [] }))
      .sort((a, b) => a.round - b.round);
    populateCalRoundSelect();
    if (S.tab === 'calendario') renderCalendario(curCalView());
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Schedine ──
  db.ref(`pronostici/leghe/${legaId}/schedine`).on('value', snap => {
    S.schedine = snap.val() || {};
    S.schList  = Object.entries(S.schedine)
      .map(([id, v]) => ({ id, ...(v.info || {}) }))
      .sort((a, b) => a.round - b.round);

    // Auto-select schedina attiva o più recente
    if (!S.selSchId) {
      const active = S.schList.find(s => s.status === 'open');
      S.selSchId = active?.id || (S.schList.length ? S.schList[S.schList.length-1].id : null);
    }

    populateRoundSelect();
    if (S.tab === 'schedina')   renderSchedina();
    if (S.tab === 'classifica') renderClassifica();
    if (S.tab === 'calendario') renderCalendario(curCalView());
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Standing sfide ──
  db.ref(`pronostici/leghe/${legaId}/standing`).on('value', snap => {
    S.standing = snap.val() || {};
    if (S.tab === 'calendario') renderCalendario(curCalView());
  });

  showTab(S.tab);
}

/* ═══════════════════════════════════════════════════════
   NAVIGAZIONE TAB
═══════════════════════════════════════════════════════ */
function showTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.tab-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p =>
    p.classList.toggle('active', p.id === `tab-${tab}`));

  if (tab === 'schedina')   renderSchedina();
  if (tab === 'classifica') renderClassifica();
  if (tab === 'calendario') renderCalendario(curCalView());
  if (tab === 'admin')      renderAdmin();
}

/* ═══════════════════════════════════════════════════════
   SELECT HELPERS
═══════════════════════════════════════════════════════ */
function populateRoundSelect() {
  const sel = document.getElementById('round-select');
  const cur = sel.value;
  sel.innerHTML = '<option value="">Tutte le giornate</option>' +
    S.schList.map(s =>
      `<option value="${s.id}">${'G'+s.round} — ${fmtDateShort(s.deadline)} [${statusLabel(s.status)}]</option>`
    ).join('');
  if (cur && S.schList.find(x => x.id === cur)) sel.value = cur;
  else if (S.selSchId) sel.value = S.selSchId;
}

function populateCalRoundSelect() {
  const sel = document.getElementById('cal-round-select');
  const cur = sel.value;
  sel.innerHTML = '<option value="standing">Classifica Sfide</option>' +
    S.calendario.map(r => `<option value="${r.round}">Giornata ${r.round}</option>`).join('');
  if (cur && cur !== 'standing') sel.value = cur;
}

function onRoundChange(val) {
  S.selSchId = val || null;
  draft = { preds:{}, jolly:null };
  renderSchedina();
}

function curCalView() {
  return document.getElementById('cal-round-select')?.value || 'standing';
}

/* ═══════════════════════════════════════════════════════
   RENDER SCHEDINA
═══════════════════════════════════════════════════════ */
function renderSchedina() {
  const el = document.getElementById('schedina-content');
  if (!el) return;

  // Lista schedine
  if (!S.selSchId) {
    if (!S.schList.length) {
      el.innerHTML = emptyState('receipt_long', 'Nessuna schedina pubblicata');
      return;
    }
    el.innerHTML = `<div class="sch-list">` +
      S.schList.map(s => `
        <div class="sch-card" onclick="selectSchedina('${s.id}')">
          <div class="sch-card-round">G${s.round}</div>
          <div class="sch-card-info">
            <span class="sch-status ${s.status}">${statusLabel(s.status)}</span>
            <span class="sch-deadline">⏰ ${fmtDateFull(s.deadline)}</span>
          </div>
          <span class="material-icons-round" style="color:var(--text3)">chevron_right</span>
        </div>`).join('') +
      `</div>`;
    return;
  }

  const sch = S.schedine[S.selSchId];
  if (!sch) { el.innerHTML = emptyState('receipt_long', 'Caricamento...'); return; }

  const info      = sch.info || {};
  const matches   = info.matches || [];
  const threshold = info.ouThreshold || 2.5;
  const now       = Date.now();
  const expired   = now > (info.deadline || 0) || info.status === 'completed' || info.status === 'closed';
  const myPreds   = sch.predictions?.[uid];
  const submitted = !!myPreds?.submittedAt;
  const risultati = sch.risultati || {};
  const punteggi  = sch.punteggi  || {};
  const myScore   = punteggi[uid];

  // Trova avversario
  const calRound  = S.calendario.find(r => r.round === info.round);
  let oppUid = null;
  if (calRound) {
    const m = calRound.matches.find(m => m.home === uid || m.away === uid);
    oppUid = m ? (m.home === uid ? m.away : m.home) : null;
  }
  const oppPreds    = oppUid ? sch.predictions?.[oppUid] : null;
  const oppSubmitted = !!oppPreds?.submittedAt;
  const oppScore    = oppUid ? punteggi[oppUid] : null;

  // Reset draft se non ancora in editing
  if (!submitted && !expired && Object.keys(draft.preds).length === 0 && !draft.jolly) {
    draft = { preds: {}, jolly: null };
  }

  const canSubmit = !submitted && !expired;

  let html = `
    <div class="sch-header">
      <button class="btn-back-sch" onclick="S.selSchId=null;draft={preds:{},jolly:null};renderSchedina()">
        <span class="material-icons-round">arrow_back</span> Tutte le schedine
      </button>
      <div class="sch-meta">
        <span class="badge-round">Giornata ${info.round}</span>
        <span class="sch-status ${info.status}">${statusLabel(info.status)}</span>
        ${!expired ? `<span class="sch-deadline-badge">⏰ ${fmtDateFull(info.deadline)}</span>` : ''}
      </div>
      ${oppUid ? `
        <div class="sch-matchup">
          <span class="matchup-vs">VS</span>
          <span class="matchup-opp">${S.parti[oppUid]?.nome || 'Avversario'}</span>
          ${oppSubmitted
            ? '<span class="matchup-submitted">✓ Pronosticato</span>'
            : '<span class="matchup-waiting">⏳ In attesa</span>'}
        </div>` : ''}
    </div>`;

  // Banner punteggio (se calcolato)
  if (myScore !== undefined) {
    const res = oppScore !== undefined
      ? getMatchupResult(myScore.total, oppScore.total) : null;
    html += `
      <div class="my-score-banner">
        <span>Il tuo punteggio: <strong>${myScore.total} / 14 pt</strong></span>
        ${oppScore !== undefined ? `<span>${S.parti[oppUid]?.nome}: <strong>${oppScore.total} / 14 pt</strong></span>` : ''}
        ${res ? `<span class="matchup-result ${res}">${matchupLabel(res)}</span>` : ''}
      </div>`;
  }

  // Contatori draft
  if (canSubmit) {
    const nSP = countType('SP');
    const nDC = countType('DC');
    html += `
      <div class="submission-counters">
        <span class="counter ${nSP > MAX_SPECIAL ? 'over' : nSP > 0 ? 'ok' : ''}">
          Speciali: ${nSP}/${MAX_SPECIAL}
        </span>
        <span class="counter ${nDC > MAX_DOUBLE ? 'over' : nDC > 0 ? 'ok' : ''}">
          Doppia: ${nDC}/${MAX_DOUBLE}
        </span>
        ${draft.jolly
          ? `<span class="counter ok">⭐ Jolly: ${matchLabel(matches.find(m=>m.id===draft.jolly))}</span>`
          : `<span class="counter warn">⭐ Jolly: non selezionata</span>`}
      </div>`;
  }

  // Lista partite
  html += `<div class="matches-list">`;

  matches.forEach(match => {
    const isBonus   = match.id === info.bonusMatchId;
    const res       = risultati[match.id];
    const predType  = submitted ? myPreds.predictions?.[match.id] : draft.preds[match.id];
    const isJolly   = submitted ? myPreds.jolly === match.id : draft.jolly === match.id;
    const oppType   = oppSubmitted ? oppPreds.predictions?.[match.id] : null;
    const oppIsJolly = oppSubmitted && oppPreds.jolly === match.id;
    const correct   = (res && predType !== undefined) ? checkPred(predType, res, threshold) : null;
    const pts       = myScore?.breakdown?.[match.id]?.points;

    html += `
      <div class="match-card ${isBonus ? 'bonus-match' : ''} ${isJolly ? 'jolly-match' : ''}">
        <div class="match-card-header">
          <div class="match-badges">
            ${isBonus ? `<span class="badge-bonus">🔥 Bonus +3</span>` : ''}
            ${isJolly ? `<span class="badge-jolly">⭐ Jolly</span>` : ''}
          </div>
          <div class="match-teams-row">
            <div style="flex:1">
              <div class="match-comp">${match.competition || ''}</div>
              <div class="match-teams-names">
                <span>${match.home}</span>
                <span class="match-vs">vs</span>
                <span>${match.away}</span>
              </div>
              <div class="match-kickoff">${fmtDateFull(match.kickoff)}</div>
            </div>
            ${res ? `<div class="match-result">${res.homeGoals} — ${res.awayGoals}</div>` : ''}
          </div>
        </div>`;

    // Pronostico avversario
    if (oppSubmitted) {
      html += `
        <div class="opp-pred">
          <span class="opp-pred-label">${S.parti[oppUid]?.nome}:</span>
          <span class="pred-badge">${predLabel(oppType)}</span>
          ${oppIsJolly ? `<span class="badge-jolly" style="padding:.05rem .4rem;font-size:.68rem">⭐</span>` : ''}
        </div>`;
    }

    // Bottoni o display
    if (canSubmit) {
      html += buildPredButtons(match.id, info.bonusMatchId, threshold, oppPreds, oppSubmitted);
      html += buildJollyToggle(match.id, info.bonusMatchId, oppIsJolly && oppSubmitted);
    } else {
      html += buildPredDisplay(predType, correct, pts, isJolly, isBonus);
    }

    html += `</div>`;
  });

  html += `</div>`;

  if (!submitted && expired) {
    html += `<div class="warn-banner">⏰ Deadline scaduta — non hai inviato il pronostico per questa giornata</div>`;
  } else if (submitted && myScore === undefined) {
    html += `<div class="info-banner">✓ Pronostico inviato — in attesa dei risultati</div>`;
  } else if (canSubmit) {
    html += `
      <div class="submit-section">
        <button class="btn-primary btn-submit" onclick="submitPredictions()">
          <span class="material-icons-round">send</span> Invia Pronostico
        </button>
      </div>`;
  }

  el.innerHTML = html;
}

/* ── Bottoni prediction ─────────────────────────── */
function buildPredButtons(matchId, bonusId, threshold, oppPreds, oppSubmitted) {
  const btns = [
    { type:'1',  label:'1',  grp:'S'  },
    { type:'X',  label:'X',  grp:'S'  },
    { type:'2',  label:'2',  grp:'S'  },
    { type:'GG', label:'GG', grp:'SP' },
    { type:'NG', label:'NG', grp:'SP' },
    { type:'U',  label:`U${threshold}`, grp:'SP' },
    { type:'O',  label:`O${threshold}`, grp:'SP' },
    { type:'1X', label:'1X', grp:'DC' },
    { type:'X2', label:'X2', grp:'DC' },
    { type:'12', label:'12', grp:'DC' }
  ];

  return `<div class="pred-buttons">` +
    btns.map(({ type, label, grp }) => {
      const sel     = draft.preds[matchId] === type;
      const blocked = isBlockedByOpp(matchId, type, oppPreds, oppSubmitted);
      const dis     = !sel && isLimitReached(matchId, type);
      return `<button
        class="pred-btn ${grp} ${sel?'selected':''} ${blocked?'blocked':''}"
        onclick="setPred('${matchId}','${type}','${bonusId}')"
        ${dis || blocked ? 'disabled' : ''}
        title="${blocked ? 'Già usato dall\'avversario su questa partita' : ''}"
      >${label}</button>`;
    }).join('') +
  `</div>`;
}

function buildPredDisplay(type, correct, pts, isJolly, isBonus) {
  if (!type) return `<div class="pred-display"><span style="color:var(--text3)">—</span></div>`;
  const cls  = correct === true ? 'correct' : correct === false ? 'wrong' : '';
  const icon = correct === true ? 'check_circle' : correct === false ? 'cancel' : '';
  return `<div class="pred-display ${cls}">
    <span class="pred-badge">${predLabel(type)}</span>
    ${pts !== undefined && pts > 0 ? `<span class="pts-badge">+${pts} pt</span>` : ''}
    ${icon ? `<span class="material-icons-round">${icon}</span>` : ''}
  </div>`;
}

function buildJollyToggle(matchId, bonusId, oppHasJolly) {
  if (matchId === bonusId) return '';
  const sel = draft.jolly === matchId;
  if (oppHasJolly && !sel) {
    return `<div class="jolly-toggle">
      <button class="btn-jolly blocked" disabled>🚫 Jolly avversario</button>
    </div>`;
  }
  return `<div class="jolly-toggle">
    <button class="btn-jolly ${sel ? 'selected' : ''}"
            onclick="setJolly('${matchId}','${bonusId}')">
      ${sel ? '⭐ Jolly selezionata' : '☆ Imposta come Jolly'}
    </button>
  </div>`;
}

/* ═══════════════════════════════════════════════════════
   AZIONI PREDICTION
═══════════════════════════════════════════════════════ */
function setPred(matchId, type, bonusId) {
  if (isLimitReached(matchId, type) && draft.preds[matchId] !== type) return;
  draft.preds[matchId] = (draft.preds[matchId] === type) ? null : type;
  if (draft.preds[matchId] === null) delete draft.preds[matchId];
  // Se rimuoviamo il tipo che era jolly, manteniamo jolly (la partita esiste ancora)
  renderSchedina();
}

function setJolly(matchId, bonusId) {
  if (matchId === bonusId) return;
  draft.jolly = (draft.jolly === matchId) ? null : matchId;
  renderSchedina();
}

function isBlockedByOpp(matchId, type, oppPreds, oppSubmitted) {
  if (!oppSubmitted || SIMPLE.includes(type)) return false;
  return oppPreds?.predictions?.[matchId] === type;
}

function isLimitReached(matchId, type) {
  if (SIMPLE.includes(type)) return false;
  const isSP = SPECIAL.includes(type);
  const isDC = DOUBLE.includes(type);
  const curType = draft.preds[matchId];

  const spOther = Object.entries(draft.preds).filter(([id,t]) => SPECIAL.includes(t) && id !== matchId).length;
  const dcOther = Object.entries(draft.preds).filter(([id,t]) => DOUBLE.includes(t) && id !== matchId).length;

  if (isSP && spOther >= MAX_SPECIAL && !SPECIAL.includes(curType)) return true;
  if (isDC && dcOther >= MAX_DOUBLE  && !DOUBLE.includes(curType))  return true;
  return false;
}

function countType(grp) {
  if (grp === 'SP') return Object.values(draft.preds).filter(t => SPECIAL.includes(t)).length;
  if (grp === 'DC') return Object.values(draft.preds).filter(t => DOUBLE.includes(t)).length;
  return 0;
}

async function submitPredictions() {
  const sch = S.schedine[S.selSchId];
  if (!sch) return;
  const info = sch.info || {};

  const errs = validateDraft(info, sch);
  if (errs.length) { toast(errs[0], 'err', 5000); return; }

  // Controllo contro avversario
  const calRound = S.calendario.find(r => r.round === info.round);
  if (calRound) {
    const m = calRound.matches.find(m => m.home === uid || m.away === uid);
    const oppUid = m ? (m.home === uid ? m.away : m.home) : null;
    const oppPreds = oppUid ? sch.predictions?.[oppUid] : null;
    if (oppPreds?.submittedAt) {
      const errs2 = validateVsOpponent(info, oppPreds);
      if (errs2.length) { toast(errs2[0], 'err', 5000); return; }
    }
  }

  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${S.selSchId}/predictions/${uid}`).set({
      predictions: { ...draft.preds },
      jolly: draft.jolly,
      submittedAt: Date.now()
    });
    draft = { preds:{}, jolly:null };
    toast('Pronostico inviato!', 'ok');
  } catch(e) {
    toast('Errore invio: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

function validateDraft(info, sch) {
  const errs = [];
  const matches = info.matches || [];

  // Tutte le 10 partite pronosticate
  const missing = matches.filter(m => !draft.preds[m.id]);
  if (missing.length) errs.push(`Pronostica tutte le ${matches.length} partite (mancano ${missing.length})`);

  // Jolly impostata
  if (!draft.jolly) errs.push('Seleziona la tua partita jolly (☆)');

  // Jolly ≠ bonus
  if (draft.jolly && draft.jolly === info.bonusMatchId)
    errs.push('La jolly non può coincidere con la partita bonus 🔥');

  // Limiti speciali/doppia
  const nSP = countType('SP');
  const nDC = countType('DC');
  if (nSP > MAX_SPECIAL) errs.push(`Massimo ${MAX_SPECIAL} giocate speciali (hai ${nSP})`);
  if (nDC > MAX_DOUBLE)  errs.push(`Massimo ${MAX_DOUBLE} doppia chance (hai ${nDC})`);

  // Deadline
  if (Date.now() > (info.deadline || 0)) errs.push('Deadline scaduta');

  return errs;
}

function validateVsOpponent(info, oppPreds) {
  const errs = [];

  // Jolly collision
  if (draft.jolly && draft.jolly === oppPreds.jolly) {
    const m = (info.matches || []).find(x => x.id === draft.jolly);
    errs.push(`L'avversario ha già questa jolly (${m?.home||''} vs ${m?.away||''}) — scegline un'altra`);
  }

  // Special/DC collision
  for (const [matchId, type] of Object.entries(draft.preds)) {
    if (SIMPLE.includes(type)) continue;
    if (oppPreds.predictions?.[matchId] === type) {
      const m = (info.matches || []).find(x => x.id === matchId);
      errs.push(`${m?.home||'Partita'} vs ${m?.away||''}: stessa giocata (${predLabel(type)}) dell'avversario`);
      break;
    }
  }

  return errs;
}

function selectSchedina(id) {
  S.selSchId = id;
  draft = { preds:{}, jolly:null };
  document.getElementById('round-select').value = id;
  renderSchedina();
}

/* ═══════════════════════════════════════════════════════
   MOTORE SCORING
═══════════════════════════════════════════════════════ */
function checkPred(type, res, threshold = 2.5) {
  const { homeGoals: h, awayGoals: a } = res;
  const r   = h > a ? '1' : h < a ? '2' : 'X';
  const gg  = h > 0 && a > 0;
  const tot = h + a;
  switch(type) {
    case '1':  return r === '1';
    case 'X':  return r === 'X';
    case '2':  return r === '2';
    case '1X': return r === '1' || r === 'X';
    case 'X2': return r === 'X' || r === '2';
    case '12': return r === '1' || r === '2';
    case 'GG': return gg;
    case 'NG': return !gg;
    case 'U':  return tot < threshold;
    case 'O':  return tot > threshold;
    default:   return false;
  }
}

function calcScore(userId, schId) {
  const sch = S.schedine[schId];
  if (!sch) return null;
  const info  = sch.info || {};
  const pred  = sch.predictions?.[userId];
  const res   = sch.risultati || {};
  if (!pred?.submittedAt) return null;

  const thr = info.ouThreshold || 2.5;
  let total = 0;
  const breakdown = {};

  (info.matches || []).forEach(match => {
    const type   = pred.predictions?.[match.id];
    const result = res[match.id];
    if (!type) return;

    if (!result) { breakdown[match.id] = { type, points: 0, correct: null }; return; }

    const correct = checkPred(type, result, thr);
    let points = 0;

    if (correct) {
      if (match.id === pred.jolly) {
        points = DOUBLE.includes(type) ? PTS_JOLLY_DOUBLE : PTS_JOLLY_SIMPLE;
      } else if (match.id === info.bonusMatchId) {
        points = PTS_BONUS;
      } else {
        points = PTS_BASE;
      }
    }

    total += points;
    breakdown[match.id] = { type, points, correct };
  });

  return { total, breakdown };
}

async function calculateAllScores(schId) {
  const sch = S.schedine[schId];
  if (!sch?.risultati) return toast('Inserisci prima tutti i risultati', 'err');

  loading(true);
  try {
    const allPreds = sch.predictions || {};
    const punteggi = {};

    for (const userId of Object.keys(allPreds)) {
      const score = calcScore(userId, schId);
      if (score) punteggi[userId] = score;
    }

    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${schId}/punteggi`).set(punteggi);
    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${schId}/info/status`).set('completed');
    await updateSfide(schId, punteggi, sch.info.round);
    await rebuildStanding();

    toast('✅ Punteggi calcolati!', 'ok');
  } catch(e) {
    toast('Errore calcolo: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

async function updateSfide(schId, punteggi, round) {
  const calRound = S.calendario.find(r => r.round === round);
  if (!calRound) return;

  const base = `pronostici/leghe/${S.user.legaId}/sfide/${round}`;

  for (const match of calRound.matches) {
    const { home, away } = match;
    const hp = punteggi[home]?.total ?? null;
    const ap = punteggi[away]?.total ?? null;
    if (hp === null || ap === null) continue;

    let hRes, aRes;
    if (hp > ap)      { hRes = 'W'; aRes = 'L'; }
    else if (hp < ap) { hRes = 'L'; aRes = 'W'; }
    else              { hRes = 'D'; aRes = 'D'; }

    await db.ref(`${base}/${home}`).set({ opponent: away, pts: hp, oppPts: ap, result: hRes });
    await db.ref(`${base}/${away}`).set({ opponent: home, pts: ap, oppPts: hp, result: aRes });
  }
}

async function rebuildStanding() {
  const snap    = await db.ref(`pronostici/leghe/${S.user.legaId}/sfide`).once('value');
  const allSfide = snap.val() || {};
  const st = {};

  for (const uId of Object.keys(S.parti)) {
    st[uId] = { w:0, d:0, l:0, pf:0, pa:0, pts:0 };
  }

  for (const roundData of Object.values(allSfide)) {
    for (const [uId, sfida] of Object.entries(roundData)) {
      if (!st[uId]) st[uId] = { w:0, d:0, l:0, pf:0, pa:0, pts:0 };
      st[uId].pf += sfida.pts    || 0;
      st[uId].pa += sfida.oppPts || 0;
      if (sfida.result === 'W')      { st[uId].w++; st[uId].pts += 3; }
      else if (sfida.result === 'D') { st[uId].d++; st[uId].pts += 1; }
      else if (sfida.result === 'L')   st[uId].l++;
    }
  }

  await db.ref(`pronostici/leghe/${S.user.legaId}/standing`).set(st);
}

/* ═══════════════════════════════════════════════════════
   RENDER CLASSIFICA — due tabelle separate
═══════════════════════════════════════════════════════ */
function renderClassifica() {
  const el = document.getElementById('classifica-content');
  if (!el) return;

  el.innerHTML = buildSchedinaTable() + buildSfideTable();
}

function buildSchedinaTable() {
  // Accumula punti schedina per utente
  const totals = {};
  for (const uId of Object.keys(S.parti)) totals[uId] = { total:0, count:0 };

  for (const sch of Object.values(S.schedine)) {
    if (!sch.punteggi) continue;
    for (const [uId, score] of Object.entries(sch.punteggi)) {
      if (!totals[uId]) totals[uId] = { total:0, count:0 };
      totals[uId].total += score.total || 0;
      totals[uId].count++;
    }
  }

  const rows = Object.entries(totals)
    .sort((a,b) => b[1].total - a[1].total)
    .map(([uId, d], i) => ({ rank: i+1, uid: uId, nome: S.parti[uId]?.nome || '?', ...d }));

  const tableBody = rows.length
    ? rows.map(r => `
        <tr class="${r.uid === uid ? 'my-row' : ''}">
          <td><span class="rank-badge rank-${r.rank}">${r.rank}</span></td>
          <td class="nome-cell">
            ${r.nome}
            ${r.uid === uid ? '<span class="you-badge">Tu</span>' : ''}
          </td>
          <td class="pts-cell">${r.total}</td>
          <td>${r.count}</td>
          <td>${r.count ? (r.total/r.count).toFixed(1) : '—'}</td>
        </tr>`).join('')
    : `<tr><td colspan="5" style="text-align:center;color:var(--text3);padding:1.5rem">Nessun punteggio ancora</td></tr>`;

  return `
    <div class="classifica-block">
      <div class="classifica-block-header">
        <span class="material-icons-round">receipt_long</span>
        <h3>Punti Schedina</h3>
        <span class="classifica-subtitle">Somma dei punti accumulati su ogni schedina (max 14 per giornata)</span>
      </div>
      <table class="rank-table">
        <thead>
          <tr>
            <th>#</th><th>Nome</th><th>Punti Tot.</th><th>Giornate</th><th>Media</th>
          </tr>
        </thead>
        <tbody>${tableBody}</tbody>
      </table>
    </div>`;
}

function buildSfideTable() {
  const rows = Object.entries(S.standing)
    .map(([uId, s]) => ({
      uid: uId, nome: S.parti[uId]?.nome || '?',
      g: (s.w||0)+(s.d||0)+(s.l||0),
      w: s.w||0, d: s.d||0, l: s.l||0,
      pf: s.pf||0, pa: s.pa||0,
      dr: (s.pf||0)-(s.pa||0), pts: s.pts||0
    }))
    .sort((a,b) => b.pts - a.pts || b.dr - a.dr || b.pf - a.pf);

  const tableBody = rows.length
    ? rows.map((r, i) => `
        <tr class="${r.uid === uid ? 'my-row' : ''}">
          <td><span class="rank-badge rank-${i+1}">${i+1}</span></td>
          <td class="nome-cell">
            ${r.nome}
            ${r.uid === uid ? '<span class="you-badge">Tu</span>' : ''}
          </td>
          <td>${r.g}</td>
          <td>${r.w}</td><td>${r.d}</td><td>${r.l}</td>
          <td>${r.pf}</td><td>${r.pa}</td>
          <td class="${r.dr>0?'pos':r.dr<0?'neg':''}">${r.dr>0?'+':''}${r.dr}</td>
          <td class="pts-col"><strong>${r.pts}</strong></td>
        </tr>`).join('')
    : `<tr><td colspan="10" style="text-align:center;color:var(--text3);padding:1.5rem">Nessuna sfida completata</td></tr>`;

  return `
    <div class="classifica-block">
      <div class="classifica-block-header">
        <span class="material-icons-round">emoji_events</span>
        <h3>Classifica Sfide Dirette</h3>
        <span class="classifica-subtitle">Vittoria = 3 pt · Pareggio = 1 pt · Sconfitta = 0 pt</span>
      </div>
      <table class="standing-table">
        <thead>
          <tr>
            <th>#</th><th>Nome</th><th>G</th><th>V</th><th>N</th><th>P</th>
            <th>PF</th><th>PS</th><th>DR</th><th class="pts-col">Pts</th>
          </tr>
        </thead>
        <tbody>${tableBody}</tbody>
      </table>
    </div>`;
}

/* ═══════════════════════════════════════════════════════
   RENDER CALENDARIO
═══════════════════════════════════════════════════════ */
function renderCalendario(view) {
  view = view || 'standing';
  const el = document.getElementById('calendario-content');
  if (!el) return;

  if (!S.calendario.length) {
    el.innerHTML = emptyState('calendar_month', 'Calendario non ancora generato');
    return;
  }

  if (view === 'standing') {
    renderStanding(el);
  } else {
    renderRound(el, parseInt(view));
  }
}

function renderStanding(el) {
  const rows = Object.entries(S.standing)
    .map(([uId, s]) => ({
      uid: uId, nome: S.parti[uId]?.nome || '?',
      g: (s.w||0)+(s.d||0)+(s.l||0),
      w: s.w||0, d: s.d||0, l: s.l||0,
      pf: s.pf||0, pa: s.pa||0,
      dr: (s.pf||0)-(s.pa||0), pts: s.pts||0
    }))
    .sort((a,b) => b.pts - a.pts || b.dr - a.dr || b.pf - a.pf);

  if (!rows.length) {
    el.innerHTML = emptyState('emoji_events', 'Nessuna sfida completata');
    return;
  }

  el.innerHTML = `
    <table class="standing-table">
      <thead>
        <tr>
          <th>#</th><th>Nome</th><th>G</th><th>V</th><th>N</th><th>P</th>
          <th>PF</th><th>PS</th><th>DR</th><th class="pts-col">Pts</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((r, i) => `
          <tr class="${r.uid === uid ? 'my-row' : ''}">
            <td><span class="rank-badge rank-${i+1}">${i+1}</span></td>
            <td class="nome-cell">
              ${r.nome}
              ${r.uid === uid ? '<span class="you-badge">Tu</span>' : ''}
            </td>
            <td>${r.g}</td>
            <td>${r.w}</td><td>${r.d}</td><td>${r.l}</td>
            <td>${r.pf}</td><td>${r.pa}</td>
            <td class="${r.dr>0?'pos':r.dr<0?'neg':''}">${r.dr>0?'+':''}${r.dr}</td>
            <td class="pts-col"><strong>${r.pts}</strong></td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

function renderRound(el, round) {
  const calRound = S.calendario.find(r => r.round === round);
  if (!calRound) { el.innerHTML = emptyState('calendar_month', 'Giornata non trovata'); return; }

  const sch      = Object.values(S.schedine).find(s => s.info?.round === round);
  const punteggi = sch?.punteggi || {};

  el.innerHTML = `
    <div class="round-matchups">
      <p class="round-title">Giornata ${round}</p>
      ${calRound.matches.map(m => {
        const hp   = punteggi[m.home]?.total;
        const ap   = punteggi[m.away]?.total;
        const hWin = hp !== undefined && ap !== undefined && hp > ap;
        const aWin = hp !== undefined && ap !== undefined && ap > hp;
        return `
          <div class="matchup-card ${(m.home===uid||m.away===uid)?'my-matchup':''}">
            <div class="matchup-side ${hWin?'winner':''}">
              <span class="matchup-name">${S.parti[m.home]?.nome||'?'}</span>
              <span class="matchup-score">${hp!==undefined?hp:'—'}</span>
            </div>
            <span class="matchup-vs-badge">VS</span>
            <div class="matchup-side right ${aWin?'winner':''}">
              <span class="matchup-score">${ap!==undefined?ap:'—'}</span>
              <span class="matchup-name">${S.parti[m.away]?.nome||'?'}</span>
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

/* ═══════════════════════════════════════════════════════
   RENDER ADMIN
═══════════════════════════════════════════════════════ */
function renderAdmin() {
  const el = document.getElementById('admin-content');
  if (!el) return;
  if (!S.isAdmin) { el.innerHTML = '<p style="color:var(--danger);padding:1rem">Accesso negato</p>'; return; }

  const nParti     = Object.keys(S.parti).length;
  const hasCalendar = S.calendario.length > 0;
  const usedRounds  = new Set(S.schList.map(s => s.round));
  const openScheds  = S.schList.filter(s => s.status !== 'completed');

  el.innerHTML = `
    <!-- Partecipanti -->
    <div class="admin-section">
      <h3>👥 Partecipanti (${nParti})</h3>
      <p class="admin-info">${Object.values(S.parti).map(p=>p.nome).join(', ') || '—'}</p>
      <p class="admin-hint">
        ID Lega: <code class="lega-id-code" onclick="copyLegaId()" title="Clicca per copiare">${S.user.legaId}</code>
        <span style="font-size:.75rem;color:var(--text3);margin-left:.3rem">(clicca per copiare)</span>
      </p>
      ${!hasCalendar ? `
        <button class="btn-primary" onclick="generateCalendar()" ${nParti < 2 ? 'disabled':''}>
          📅 Genera Calendario Round-Robin
        </button>
        ${nParti < 2 ? '<p class="warn-text">Servono almeno 2 partecipanti</p>' : `
          <p class="admin-hint">Genererà ${(nParti + (nParti%2)) - 1} × 2 = ${((nParti+(nParti%2))-1)*2} giornate</p>`}
      ` : `<p class="ok-text">✓ Calendario generato — ${S.calendario.length} giornate</p>`}
    </div>

    <!-- Crea Schedina -->
    <div class="admin-section">
      <h3>📋 Pubblica Nuova Schedina</h3>
      <div class="form-row">
        <div class="form-group">
          <label>Giornata</label>
          <select id="adm-round">
            ${Array.from({length:38},(_,i)=>i+1).map(r =>
              `<option value="${r}" ${usedRounds.has(r)?'disabled':''}>
                G${r}${usedRounds.has(r)?' ✓':''}
              </option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label>Deadline</label>
          <input type="datetime-local" id="adm-deadline" style="color-scheme:dark">
        </div>
        <div class="form-group">
          <label>Over/Under</label>
          <select id="adm-ou">
            <option value="1.5">1.5</option>
            <option value="2.5" selected>2.5</option>
            <option value="3.5">3.5</option>
          </select>
        </div>
      </div>

      <div id="adm-matches-list">
        ${Array.from({length:10},(_,i) => `
          <div class="admin-match-row">
            <span class="match-num">${i+1}</span>
            <input type="text" id="adm-home-${i}" placeholder="Casa" class="inp-team">
            <span style="color:var(--text3)">vs</span>
            <input type="text" id="adm-away-${i}" placeholder="Ospite" class="inp-team">
            <input type="text" id="adm-comp-${i}" placeholder="Competizione" class="inp-comp">
            <input type="datetime-local" id="adm-kick-${i}" class="inp-kick" style="color-scheme:dark">
          </div>`).join('')}
      </div>

      <div class="form-group" style="margin-top:.75rem">
        <label>🔥 Partita Bonus (3 punti per tutti)</label>
        <select id="adm-bonus">
          <option value="">— seleziona —</option>
          ${Array.from({length:10},(_,i)=>`<option value="m${i}">Partita ${i+1}</option>`).join('')}
        </select>
      </div>

      <div class="admin-actions">
        <button class="btn-primary" onclick="createSchedina()">
          <span class="material-icons-round">publish</span> Pubblica Schedina
        </button>
      </div>
    </div>

    <!-- Inserimento risultati schedine aperte -->
    ${openScheds.length ? openScheds.map(s => `
      <div class="admin-section">
        <h3>⚽ Risultati — Giornata ${s.round}</h3>
        ${buildResultForm(s.id)}
      </div>`).join('') : ''}

    <!-- Storico -->
    <div class="admin-section">
      <h3>📊 Storico Schedine</h3>
      ${S.schList.length ? `
        <div class="result-form">
          ${S.schList.map(s => `
            <div class="sch-history-row">
              <span>G${s.round}</span>
              <span class="sch-status ${s.status}">${statusLabel(s.status)}</span>
              <span style="flex:1;color:var(--text3);font-size:.8rem">${fmtDateFull(s.deadline)}</span>
              <button class="btn-sm" onclick="selectSchedina('${s.id}');showTab('schedina')">Vedi</button>
            </div>`).join('')}
        </div>` : '<p class="admin-info">Nessuna schedina ancora</p>'}
    </div>`;
}

function buildResultForm(schId) {
  const sch = S.schedine[schId];
  if (!sch) return '';
  const res = sch.risultati || {};

  return `<div class="result-form">
    ${(sch.info?.matches || []).map(m => {
      const r = res[m.id];
      return `
        <div class="result-row">
          <span class="res-teams">${m.home} vs ${m.away}</span>
          <div class="res-inputs">
            <input type="number" id="rh-${schId}-${m.id}" value="${r?.homeGoals ?? ''}"
                   min="0" max="20" class="inp-score" placeholder="0">
            <span style="color:var(--text3)">—</span>
            <input type="number" id="ra-${schId}-${m.id}" value="${r?.awayGoals ?? ''}"
                   min="0" max="20" class="inp-score" placeholder="0">
          </div>
        </div>`;
    }).join('')}
    <div class="admin-actions">
      <button class="btn-secondary" onclick="saveResults('${schId}')">
        <span class="material-icons-round">save</span> Salva Risultati
      </button>
      <button class="btn-primary" onclick="calculateAllScores('${schId}')">
        <span class="material-icons-round">calculate</span> Calcola Punteggi
      </button>
    </div>
  </div>`;
}

/* ═══════════════════════════════════════════════════════
   AZIONI ADMIN
═══════════════════════════════════════════════════════ */
async function generateCalendar() {
  const ids = Object.keys(S.parti);
  if (ids.length < 2) return toast('Servono almeno 2 partecipanti', 'err');
  if (!confirm(`Generare il calendario con ${ids.length} partecipanti?\nNon sarà modificabile.`)) return;

  loading(true);
  try {
    const rounds = buildRoundRobin(ids);
    const calData = {};
    rounds.forEach(r => { calData[r.round] = { matches: r.matches }; });
    await db.ref(`pronostici/leghe/${S.user.legaId}/calendario`).set(calData);
    toast(`Calendario generato: ${rounds.length} giornate`, 'ok');
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

function buildRoundRobin(ids) {
  const players = [...ids];
  if (players.length % 2 !== 0) players.push('BYE');
  const n = players.length;
  const firstLeg = [];

  for (let r = 0; r < n-1; r++) {
    const matches = [];
    for (let i = 0; i < n/2; i++) {
      const h = players[i], a = players[n-1-i];
      if (h !== 'BYE' && a !== 'BYE') matches.push({ home: h, away: a });
    }
    firstLeg.push({ round: r+1, matches });
    // Ruota tenendo fisso indice 0
    players.splice(1, 0, players.pop());
  }

  const secondLeg = firstLeg.map((r, i) => ({
    round: i + 1 + (n-1),
    matches: r.matches.map(m => ({ home: m.away, away: m.home }))
  }));

  return [...firstLeg, ...secondLeg];
}

async function createSchedina() {
  const round    = parseInt(document.getElementById('adm-round').value);
  const deadlineStr = document.getElementById('adm-deadline').value;
  const ouThr    = parseFloat(document.getElementById('adm-ou').value);
  const bonusVal = document.getElementById('adm-bonus').value;

  if (!deadlineStr) return toast('Imposta la deadline', 'err');
  const deadline = new Date(deadlineStr).getTime();
  if (isNaN(deadline)) return toast('Deadline non valida', 'err');
  if (!bonusVal) return toast('Seleziona la partita bonus 🔥', 'err');
  if (S.schList.find(s => s.round === round)) return toast(`Giornata ${round} già creata`, 'err');

  const matches = [];
  for (let i = 0; i < 10; i++) {
    const home = (document.getElementById(`adm-home-${i}`)?.value || '').trim();
    const away = (document.getElementById(`adm-away-${i}`)?.value || '').trim();
    const comp = (document.getElementById(`adm-comp-${i}`)?.value || '').trim();
    const kickStr = document.getElementById(`adm-kick-${i}`)?.value;
    if (!home || !away) return toast(`Partita ${i+1}: inserisci casa e ospite`, 'err');
    matches.push({
      id: `m${i}`,
      home, away,
      competition: comp || '',
      kickoff: kickStr ? new Date(kickStr).getTime() : null
    });
  }

  loading(true);
  try {
    const ref = db.ref(`pronostici/leghe/${S.user.legaId}/schedine`).push();
    await ref.set({
      info: {
        round, matches, bonusMatchId: bonusVal,
        deadline, ouThreshold: ouThr,
        status: 'open', createdAt: Date.now()
      }
    });
    toast(`✅ Schedina G${round} pubblicata!`, 'ok');
    renderAdmin();
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

async function saveResults(schId) {
  const sch = S.schedine[schId];
  if (!sch) return;

  const risultati = {};
  for (const m of (sch.info?.matches || [])) {
    const hEl = document.getElementById(`rh-${schId}-${m.id}`);
    const aEl = document.getElementById(`ra-${schId}-${m.id}`);
    if (!hEl || !aEl) continue;
    const h = parseInt(hEl.value);
    const a = parseInt(aEl.value);
    if (isNaN(h) || isNaN(a)) continue;
    risultati[m.id] = {
      homeGoals: h, awayGoals: a,
      result: h > a ? '1' : h < a ? '2' : 'X',
      gg: h > 0 && a > 0,
      totalGoals: h + a
    };
  }

  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${schId}/risultati`).set(risultati);
    toast('Risultati salvati', 'ok');
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

async function copyLegaId() {
  try {
    await navigator.clipboard.writeText(S.user.legaId);
    toast('ID copiato!', 'ok', 2000);
  } catch {
    toast('Copia manuale: ' + S.user.legaId, 'info', 6000);
  }
}

/* ═══════════════════════════════════════════════════════
   UTILITIES
═══════════════════════════════════════════════════════ */
function predLabel(type) {
  const map = { '1':'1','X':'X','2':'2','GG':'GG','NG':'NG','U':'U2.5','O':'O2.5','1X':'1X','X2':'X2','12':'12' };
  return (type && map[type]) || type || '—';
}

function matchLabel(m) {
  if (!m) return '';
  return `${m.home} vs ${m.away}`;
}

function getMatchupResult(myPts, oppPts) {
  if (myPts > oppPts) return 'win';
  if (myPts < oppPts) return 'loss';
  return 'draw';
}

function matchupLabel(res) {
  return res === 'win' ? '🏆 Vittoria' : res === 'loss' ? '❌ Sconfitta' : '🤝 Pareggio';
}

function statusLabel(s) {
  return s === 'open' ? 'Aperta' : s === 'completed' ? 'Completata' : s === 'closed' ? 'Chiusa' : s || '?';
}

function fmtDateShort(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('it-IT', { day:'2-digit', month:'2-digit' });
}

function fmtDateFull(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('it-IT', {
    day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'
  });
}

function emptyState(icon, text) {
  return `<div class="empty-state">
    <span class="material-icons-round">${icon}</span>
    <p>${text}</p>
  </div>`;
}

function v(id) { return (document.getElementById(id)?.value || '').trim(); }

function toast(msg, type = 'info', duration = 3500) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), duration);
}

function loading(on) {
  document.getElementById('loading').style.display = on ? '' : 'none';
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
}
