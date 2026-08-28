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
const DOUBLE  = ['1X','X2','12'];
const SPECIAL = ['GG','NG','PARI','DISPARI','U15','O15','U25','O25','U35','O35'];

// Limiti per schedina (giocate opzionali)
const MAX_DOUBLE    = 1;   // 1 doppia
const MAX_SPECIAL   = 1;   // 1 speciale standalone
const MAX_COMBO     = 1;   // 1 combo o tricombo
const MAX_MARCATORE = 1;   // 1 marcatore

// Punteggi schedina (10 partite)
const PTS_BASE      = 1;   // secco / doppia / speciale corretti
const PTS_JOLLY     = 3;   // giocata base giusta sulla jolly (anche doppia)
const PTS_BONUS     = 3;   // partita bonus designata dall'admin
const PTS_COMBO     = 3;   // 1X2 + 1 speciale
const PTS_TRICOMBO  = 5;   // 1X2 + 2 speciali
const PTS_MARCATORE = 3;   // marcatore azzeccato

// Box stagionali (a parte, legati alla scelta unica squadra/giocatore)
const PTS_COMBO_SCORE   = 8;  // risultato esatto (box squadra)
const PTS_COMBO_COMBO   = 5;  // combo box squadra
const PTS_COMBO_SCORER  = 3;  // marcatore box squadra
const PTS_PERSONAL      = 3;  // gol del giocatore stagionale

// Etichette speciali
const SPECIAL_LABEL = {
  GG:'GG', NG:'NG', PARI:'PARI', DISPARI:'DISPARI',
  U15:'U1.5', O15:'O1.5', U25:'U2.5', O25:'O2.5', U35:'U3.5', O35:'O3.5'
};

const STORAGE_KEY = 'pron_v1';

// Accesso superadmin nascosto: Ctrl+Shift+S → password. Qui è memorizzato solo
// l'hash SHA-256 della password (la password in chiaro non è nel sorgente).
const SUPERADMIN_PWD_HASH = 'b056fab42da260419217a7de0a31d107bd6fd385d5b3a03f9f168e7ec90d0d05';

/* ═══════════════════════════════════════════════════════
   STATO GLOBALE
═══════════════════════════════════════════════════════ */
let db, auth;
let uid = null;

let S = {
  user      : null,
  legaInfo  : null,
  parti     : {},
  calendario: [],
  schedine  : {},
  schList   : [],
  standing  : {},
  sfide     : {},
  isAdmin   : false,
  isSuperadmin : false,
  superadminUid: null,
  tab       : 'schedina',
  selSchId  : null,
  database        : { squadre: {}, giocatori: {} },
  scelteStagionali: {},
  miaScelta       : null,
  fixtures        : {}     // partite europee: { $id: {homeSofaId,awaySofaId,home,away,kickoff,competizione,status,homeGoals,awayGoals,scorers} }
};

// Draft locale — schedina (legacy) e box "La mia squadra"
let draft = { preds: {}, jolly: null };
let draftBox = { pick: null, specials: [], esattoH: null, esattoA: null, marcatore: null };

// Draft combo
let draftCombo = { matchId: null, scoreHome: null, scoreAway: null, result: null, ggng: null, ou: null, goalscorerId: null };

let _booting       = false;   // guard contro double-boot
let _legaListeners = [];      // refs con .on() attivo — per cleanup in exitLega
let _globalListeners = [];    // listener globali (superadmin + database globale)
let _globalAttached  = false;
let _sceltaTimer     = null;  // interval del countdown scelta stagionale

/* ═══════════════════════════════════════════════════════
   INIT FIREBASE
═══════════════════════════════════════════════════════ */
firebase.initializeApp(FIREBASE_CONFIG);
db   = firebase.database();
auth = firebase.auth();

auth.onAuthStateChanged(user => {
  if (user) {
    uid = user.uid;
    boot(user);
  } else {
    uid = null;
    _globalListeners.forEach(r => r.off());
    _globalListeners = [];
    _globalAttached = false;
    S.isSuperadmin = false; S.superadminUid = null;
    closeSuperadminOverlay();
    showAuthScreen();
  }
});

/* ═══════════════════════════════════════════════════════
   BOOT
═══════════════════════════════════════════════════════ */
async function boot(user) {
  if (_booting) return;
  _booting = true;
  S.user = {
    uid:    user.uid,
    nome:   user.displayName || user.email.split('@')[0],
    email:  user.email,
    legaId: null
  };

  // Listener globali (superadmin + database giocatori condiviso), indipendenti dalla lega
  attachGlobalListeners();

  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  if (saved && saved.uid === uid && saved.legaId) {
    S.user.legaId = saved.legaId;
    loadLega(saved.legaId);
    return;
  }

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
    _booting = false;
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
      <button class="btn-lega-item" data-id="${esc(l.id)}" onclick="rientraLega(this.dataset.id)">
        <span class="material-icons-round">groups</span>
        <span class="btn-lega-nome">${esc(l.nome)}</span>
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
    await auth.currentUser.reload();
    // onAuthStateChanged può aver già eseguito boot() col displayName ancora
    // vuoto (mostrando il prefisso email): riallinea stato e UI al nome scelto.
    if (S.user) S.user.nome = nome;
    const label = document.getElementById('lega-user-label');
    if (label) label.textContent = `Ciao, ${nome}!`;
    const navName = document.getElementById('nav-user-name');
    if (navName) navName.textContent = nome;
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
  document.querySelectorAll('#lega-screen .auth-sw-btn[data-mode]').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('lega-join-form').style.display   = mode === 'join'   ? '' : 'none';
  document.getElementById('lega-create-form').style.display = mode === 'create' ? '' : 'none';
}

// Lega pubblica (nessuna password) vs privata (password scelta dal creatore)
function setLegaTipo(tipo) {
  document.querySelectorAll('#create-tipo-switcher .auth-sw-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tipo === tipo));
  const pwdGroup = document.getElementById('create-pwd-group');
  if (pwdGroup) pwdGroup.style.display = tipo === 'private' ? '' : 'none';
  if (tipo === 'public') {
    const p = document.getElementById('create-password');
    if (p) p.value = '';
  }
}

async function createLega() {
  const legaNom   = v('create-lega-name');
  const isPrivate = document.querySelector('#create-tipo-switcher .auth-sw-btn.active')?.dataset.tipo === 'private';
  const pwd       = document.getElementById('create-password').value;
  if (!legaNom) return toast('Inserisci il nome della lega', 'err');
  if (isPrivate && !pwd) return toast('Imposta una password per la lega privata', 'err');

  loading(true);
  try {
    const ref     = db.ref('pronostici/leghe').push();
    const legaId  = ref.key;

    const setObj = {
      info: { nome: legaNom, adminUid: uid, isPrivate, createdAt: Date.now() },
      partecipanti: { [uid]: { nome: S.user.nome, joinedAt: Date.now() } }
    };
    // L'hash finisce in un nodo separato non leggibile dai non-membri:
    // le regole confrontano la "prova" fornita al join senza esporlo.
    if (isPrivate) setObj.secret = { pwdHash: await sha256(pwd) };

    await ref.set(setObj);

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

  if (matches.length === 1) {
    resultsEl.innerHTML = '';
    selectLega(matches[0].id, matches[0].nome);
    return;
  }

  resultsEl.innerHTML = matches.map(l => `
    <button class="btn-lega-item" data-id="${esc(l.id)}" data-nome="${esc(l.nome)}" onclick="selectLegaFromBtn(this)">
      <span class="material-icons-round">groups</span>
      <span class="btn-lega-nome">${esc(l.nome)}</span>
      <span class="material-icons-round btn-lega-arrow">chevron_right</span>
    </button>
  `).join('');

  document.getElementById('join-pwd-section').style.display = 'none';
  _joinLegaId = null;
}

function selectLegaFromBtn(btn) {
  selectLega(btn.dataset.id, btn.dataset.nome);
}

async function selectLega(legaId, legaNome) {
  _joinLegaId = legaId;
  const snap = await db.ref(`pronostici/leghe/${legaId}/info`).once('value');
  const info = snap.val() || {};
  const isPrivate = info.isPrivate === true;
  const pwdSection = document.getElementById('join-pwd-section');
  const pwdField   = document.getElementById('join-password');
  document.getElementById('join-selected-name').textContent = legaNome;
  pwdField.value = '';
  document.getElementById('join-pwd-label').textContent = isPrivate ? 'Password richiesta' : '';
  // Nasconde il campo password per le leghe pubbliche
  pwdField.closest('.form-group').style.display = isPrivate ? '' : 'none';
  pwdSection.style.display = '';
}

async function joinLega() {
  if (!_joinLegaId) return toast('Seleziona prima una lega dalla lista', 'err');
  const pwd = document.getElementById('join-password').value;

  loading(true);
  try {
    const snap = await db.ref(`pronostici/leghe/${_joinLegaId}/info`).once('value');
    if (!snap.exists()) { loading(false); return toast('Lega non trovata', 'err'); }

    const info = snap.val();
    const isPrivate = info.isPrivate === true;
    if (isPrivate && !pwd) { loading(false); return toast('Questa lega è privata: inserisci la password', 'err'); }

    const meSnap = await db.ref(`pronostici/leghe/${_joinLegaId}/partecipanti/${uid}`).once('value');
    if (!meSnap.exists()) {
      const entry = { nome: S.user.nome, joinedAt: Date.now() };
      // Per le leghe private allega la "prova" (hash della password):
      // le regole la confrontano lato server e rifiutano il join se errata.
      if (isPrivate) entry.joinProof = await sha256(pwd);
      try {
        await db.ref(`pronostici/leghe/${_joinLegaId}/partecipanti/${uid}`).set(entry);
      } catch (permErr) {
        loading(false);
        return toast('Password errata', 'err');
      }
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
  _legaListeners.forEach(r => r.off());
  _legaListeners = [];
  _booting = false;
  localStorage.removeItem(STORAGE_KEY);
  S.user.legaId = null;
  S.legaInfo = null; S.parti = {}; S.calendario = []; S.schedine = {};
  S.schList = []; S.standing = {}; S.sfide = {}; S.selSchId = null;
  S.isAdmin = false; S.tab = 'schedina';
  // S.database, S.isSuperadmin, S.superadminUid restano: sono globali (non per-lega)
  S.scelteStagionali = {}; S.miaScelta = null;
  draft = { preds:{}, jolly:null };
  draftCombo = { matchId: null, scoreHome: null, scoreAway: null, result: null, ggng: null, ou: null, goalscorerId: null };
  showLegaScreen();
}

/* ═══════════════════════════════════════════════════════
   GLOBAL — Superadmin & Database giocatori condiviso
═══════════════════════════════════════════════════════ */
function updateTabsVisibility() {
  const adminTab = document.querySelector('.admin-tab');
  if (adminTab) adminTab.style.display = S.isAdmin ? '' : 'none';
  // Il superadmin NON è un tab: si apre come overlay separato via Ctrl+Shift+S.
}

function superadminOverlayOpen() {
  const ov = document.getElementById('superadmin-overlay');
  return !!ov && ov.style.display !== 'none';
}

function openSuperadminOverlay() {
  const ov = document.getElementById('superadmin-overlay');
  if (!ov) return;
  ov.style.display = '';
  renderSuperadmin();
}

function closeSuperadminOverlay() {
  const ov = document.getElementById('superadmin-overlay');
  if (ov) ov.style.display = 'none';
}

function attachGlobalListeners() {
  if (_globalAttached) return;
  _globalAttached = true;
  const onG = (path, cb) => { const ref = db.ref(path); ref.on('value', cb); _globalListeners.push(ref); };

  // Chi è il superadmin del sito
  onG('pronostici/config/superadminUid', snap => {
    S.superadminUid = snap.val() || null;
    S.isSuperadmin  = !!uid && S.superadminUid === uid;
    updateTabsVisibility();
    if (S.tab === 'admin')       renderAdmin();
    if (superadminOverlayOpen()) renderSuperadmin();
    if (S.tab === 'profilo')     renderProfilo();
  });

  // Database giocatori GLOBALE, condiviso da tutte le leghe
  onG('pronostici/database', snap => {
    const raw = snap.val() || {};
    S.database = { squadre: raw.squadre || {}, giocatori: raw.giocatori || {} };
    updateSquadreDatelist();
    if (S.tab === 'admin')       renderAdmin();
    if (superadminOverlayOpen()) renderSuperadmin();
    if (S.tab === 'profilo')     renderProfilo();
    if (S.tab === 'schedina')    renderSchedina();
  });
}

// Accesso superadmin nascosto: attivato da Ctrl+Shift+S, protetto da password.
// Apre un'interfaccia a parte (overlay), NON un tab visibile.
async function promptSuperadminAccess() {
  const pwd = prompt('Password superadmin:');
  if (pwd == null) return;                 // annullato
  const h = await sha256(pwd);
  if (h !== SUPERADMIN_PWD_HASH) return toast('Password errata', 'err');

  // Già superadmin: apri direttamente l'overlay
  if (S.isSuperadmin) { openSuperadminOverlay(); return; }

  if (S.superadminUid && S.superadminUid !== uid)
    return toast('Superadmin già assegnato a un altro account', 'err', 5000);

  // Primo accesso: reclama il ruolo, poi apri l'overlay
  loading(true);
  try {
    await db.ref('pronostici/config/superadminUid').set(uid);
    S.superadminUid = uid;                  // set ottimistico (il listener conferma)
    S.isSuperadmin  = true;
    toast('Accesso superadmin attivato!', 'ok', 4000);
    openSuperadminOverlay();
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

// Scorciatoia nascosta Ctrl+Shift+S (solo da loggati): apre il prompt superadmin.
document.addEventListener('keydown', e => {
  if (!uid) return;                        // da non loggati non fa nulla
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
    e.preventDefault();
    promptSuperadminAccess();
  }
});

/* ═══════════════════════════════════════════════════════
   LOAD LEGA — Firebase listeners
═══════════════════════════════════════════════════════ */
function loadLega(legaId) {
  // Rimuovi listener precedenti prima di attaccarne di nuovi
  _legaListeners.forEach(r => r.off());
  _legaListeners = [];
  showApp();

  const _on = (path, cb) => {
    const ref = db.ref(path);
    ref.on('value', cb);
    _legaListeners.push(ref);
  };

  // ── Info lega ──
  _on(`pronostici/leghe/${legaId}/info`, snap => {
    S.legaInfo = snap.val() || {};
    S.isAdmin  = S.legaInfo.adminUid === uid;
    document.getElementById('nav-lega-name').textContent = S.legaInfo.nome || 'Lega';
    document.getElementById('nav-user-name').textContent  = S.user.nome;
    updateTabsVisibility();
    if (S.tab === 'admin') renderAdmin();
  });

  // ── Partecipanti ──
  _on(`pronostici/leghe/${legaId}/partecipanti`, snap => {
    S.parti = snap.val() || {};
    if (S.tab === 'classifica') renderClassifica();
    if (S.tab === 'calendario') renderCalendario(curCalView());
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Fixtures (partite europee) ──
  _on(`pronostici/leghe/${legaId}/fixtures`, snap => {
    S.fixtures = snap.val() || {};
    if (S.tab === 'schedina')   renderMiaSquadra();
    if (S.tab === 'classifica') renderClassifica();
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Calendario ──
  _on(`pronostici/leghe/${legaId}/calendario`, snap => {
    const raw = snap.val() || {};
    S.calendario = Object.entries(raw)
      .map(([r, d]) => ({ round: parseInt(r), matches: d.matches || [] }))
      .sort((a, b) => a.round - b.round);
    populateCalRoundSelect();
    if (S.tab === 'calendario') renderCalendario(curCalView());
    if (S.tab === 'admin')      renderAdmin();
  });

  // ── Schedine ──
  _on(`pronostici/leghe/${legaId}/schedine`, snap => {
    S.schedine = snap.val() || {};
    S.schList  = Object.entries(S.schedine)
      .map(([id, v]) => ({ id, ...(v.info || {}) }))
      .sort((a, b) => a.round - b.round);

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
  _on(`pronostici/leghe/${legaId}/standing`, snap => {
    S.standing = snap.val() || {};
    if (S.tab === 'calendario') renderCalendario(curCalView());
  });

  // ── Database squadre/giocatori: ora è GLOBALE (vedi attachGlobalListeners) ──

  // ── Scelte stagionali ──
  _on(`pronostici/leghe/${legaId}/scelteStagionali`, snap => {
    S.scelteStagionali = snap.val() || {};
    S.miaScelta = S.scelteStagionali[uid] || null;
    if (S.tab === 'schedina') renderSchedina();
    if (S.tab === 'profilo')  renderProfilo();
  });

  showTab(S.tab);
}

/* ═══════════════════════════════════════════════════════
   DATALIST SQUADRE
═══════════════════════════════════════════════════════ */
function updateSquadreDatelist() {
  const datalist = document.getElementById('squadre-datalist');
  if (!datalist) return;
  datalist.innerHTML = '';
  const sq = S.database.squadre || {};
  Object.values(sq).forEach(s => {
    const opt = document.createElement('option');
    opt.value = s.nome;
    datalist.appendChild(opt);
  });
}

function onAdmCompChange(i) {
  const comp    = document.getElementById(`adm-comp-${i}`)?.value;
  const homeSel = document.getElementById(`adm-home-id-${i}`);
  const awaySel = document.getElementById(`adm-away-id-${i}`);
  if (!homeSel || !awaySel) return;
  const teams = Object.entries(S.database.squadre)
    .filter(([, s]) => !comp || s.competizione === comp)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
  const opts = teams.map(([id, s]) => `<option value="${esc(id)}">${esc(s.nome)}</option>`).join('');
  homeSel.innerHTML = `<option value="">— Casa —</option>${opts}`;
  awaySel.innerHTML = `<option value="">— Ospite —</option>${opts}`;
}

function onAdmTeamChange(i) {
  const homeId  = document.getElementById(`adm-home-id-${i}`)?.value;
  const comp    = document.getElementById(`adm-comp-${i}`)?.value;
  const awaySel = document.getElementById(`adm-away-id-${i}`);
  if (!awaySel) return;
  const teams = Object.entries(S.database.squadre)
    .filter(([id, s]) => id !== homeId && (!comp || s.competizione === comp))
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
  awaySel.innerHTML = `<option value="">— Ospite —</option>` +
    teams.map(([id, s]) => `<option value="${esc(id)}">${esc(s.nome)}</option>`).join('');
}

function onTeamBlur(inputEl, hiddenId) {
  const nome = inputEl.value.trim();
  const sq = S.database.squadre || {};
  const found = Object.entries(sq).find(([, s]) => s.nome.toLowerCase() === nome.toLowerCase());
  const hid = document.getElementById(hiddenId);
  if (hid) hid.value = found ? found[0] : '';
}

/* ═══════════════════════════════════════════════════════
   NAVIGAZIONE TAB
═══════════════════════════════════════════════════════ */
function showTab(tab) {
  if (tab !== 'profilo' && _sceltaTimer) { clearInterval(_sceltaTimer); _sceltaTimer = null; }
  S.tab = tab;
  document.querySelectorAll('.tab-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p =>
    p.classList.toggle('active', p.id === `tab-${tab}`));

  if (tab === 'schedina')   renderMiaSquadra();
  if (tab === 'classifica') renderClassifica();
  if (tab === 'admin')      renderAdmin();
  if (tab === 'profilo')    renderProfilo();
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
  draftCombo = { matchId: null, scoreHome: null, scoreAway: null, result: null, ggng: null, ou: null, goalscorerId: null };
  renderSchedina();
}

function curCalView() {
  return document.getElementById('cal-round-select')?.value || 'standing';
}

/* ═══════════════════════════════════════════════════════
   LA MIA SQUADRA (europea) — box pronostico partita
═══════════════════════════════════════════════════════ */
function myTeamSofaId() {
  if (!S.miaScelta) return null;
  return S.database.squadre?.[S.miaScelta.squadraId]?.sofaId || null;
}

// giocatori di un club dato il suo id SofaScore (squadre chiaviate per slug, con .sofaId)
function playersOfSofaTeam(sofaId) {
  if (!sofaId) return [];
  const slug = Object.entries(S.database.squadre).find(([, s]) => String(s.sofaId) === String(sofaId))?.[0];
  if (!slug) return [];
  return Object.entries(S.database.giocatori || {})
    .filter(([, g]) => g.squadraId === slug)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
}

function myFixtures() {
  const sofa = myTeamSofaId();
  if (!sofa) return [];
  return Object.entries(S.fixtures || {})
    .map(([id, f]) => ({ id, ...f }))
    .filter(f => String(f.homeSofaId) === String(sofa) || String(f.awaySofaId) === String(sofa))
    .sort((a, b) => (a.kickoff || 0) - (b.kickoff || 0));
}

function boxPredLabel(p) {
  if (!p) return '—';
  const out = [];
  if (p.pick) out.push(p.pick + ((p.specials || []).length ? '+' + p.specials.map(s => SPECIAL_LABEL[s] || s).join('+') : ''));
  if (p.esattoH != null && p.esattoA != null) out.push(p.esattoH + '-' + p.esattoA);
  if (p.marcatore) out.push('⚽ ' + (S.database.giocatori?.[p.marcatore]?.nome || p.marcatore));
  return out.join(' · ') || '—';
}

function renderMiaSquadra() {
  const el = document.getElementById('schedina-content');
  if (!el) return;
  if (!S.miaScelta) {
    el.innerHTML = emptyState('sports_soccer', 'Scegli prima la tua squadra e il bomber dal tab Profilo');
    return;
  }
  const now = Date.now();
  const fx = myFixtures();
  const upcoming = fx.filter(f => f.status !== 'finished' && (f.kickoff || 0) > now);
  const next = upcoming[0] || null;
  const past = fx.filter(f => f.status === 'finished' || (f.kickoff || 0) <= now).sort((a, b) => (b.kickoff || 0) - (a.kickoff || 0));

  let html = `<div class="sch-header">
    <div class="sch-meta">
      <span class="badge-round">⚽ ${esc(S.miaScelta.squadraNome)}</span>
      <span class="badge-round">🎯 ${esc(S.miaScelta.giocatoreName)}</span>
    </div>
  </div>`;

  html += next
    ? buildBoxPrediction(next)
    : `<div class="scelta-banner scelta-banner-cta"><span class="material-icons-round">event_busy</span><span>Nessuna prossima partita in programma per la tua squadra.</span></div>`;

  if (past.length) {
    html += `<div class="classifica-block"><div class="classifica-block-header">
      <span class="material-icons-round">history</span><h3>Le tue partite</h3></div>
      <div class="result-form">${past.map(f => `
        <div class="sch-history-row">
          <span>${esc(f.home)} vs ${esc(f.away)}</span>
          <span>${f.status === 'finished' ? `${f.homeGoals}—${f.awayGoals}` : '—'}</span>
          <span style="flex:1;color:var(--text3);font-size:.8rem">${f.preds?.[uid] ? 'Tuo: ' + esc(boxPredLabel(f.preds[uid])) : 'non pronosticato'}</span>
        </div>`).join('')}</div></div>`;
  }
  el.innerHTML = html;
}

function buildBoxPrediction(f) {
  const submitted = !!f.preds?.[uid]?.submittedAt;
  const expired   = (f.kickoff || 0) <= Date.now();
  const allPlayers = [...playersOfSofaTeam(f.homeSofaId), ...playersOfSofaTeam(f.awaySofaId)];

  const head = `<h3>${esc(f.home)} vs ${esc(f.away)}</h3>
    <p style="font-size:.85rem;color:var(--text2)">${esc(f.competizione || '')} · ⏰ ${fmtDateFull(f.kickoff)}</p>`;

  if (submitted || expired) {
    const p = f.preds?.[uid];
    return `<div class="combo-card">${head}
      <p style="font-size:.9rem">${submitted ? `✓ Pronostico inviato: <strong>${esc(boxPredLabel(p))}</strong>` : '⏰ Deadline scaduta — nessun pronostico inviato'}</p>
    </div>`;
  }

  return `<div class="combo-card">${head}
    <div class="combo-group">
      <label>Esito 1X2 — secco (1) · con speciali diventa combo (3) / tricombo (5)</label>
      <div class="pred-buttons">${['1','X','2'].map(s =>
        `<button class="pred-btn S ${draftBox.pick === s ? 'selected' : ''}" onclick="boxTogglePick('${s}')">${s}</button>`).join('')}</div>
    </div>
    <div class="combo-group">
      <label>Speciali (max 2, per combo/tricombo)</label>
      <div class="pred-buttons pred-specials">${SPECIAL.map(sp =>
        `<button class="pred-btn SP ${(draftBox.specials||[]).includes(sp) ? 'selected' : ''}" onclick="boxToggleSpecial('${sp}')">${SPECIAL_LABEL[sp]}</button>`).join('')}</div>
    </div>
    <div class="combo-group">
      <label>Risultato esatto (+8)</label>
      <div class="combo-score-inputs">
        <input type="number" min="0" max="20" placeholder="0" value="${draftBox.esattoH ?? ''}" oninput="draftBox.esattoH=this.value">
        <span style="color:var(--text3)">—</span>
        <input type="number" min="0" max="20" placeholder="0" value="${draftBox.esattoA ?? ''}" oninput="draftBox.esattoA=this.value">
      </div>
    </div>
    ${allPlayers.length ? `<div class="combo-group">
      <label>Marcatore (+3)</label>
      <select id="box-marc" class="scelta-select" onchange="draftBox.marcatore=this.value||null">
        <option value="">— Nessuno —</option>
        ${allPlayers.map(([id, g]) => `<option value="${esc(id)}" ${draftBox.marcatore === id ? 'selected' : ''}>${esc(g.nome)} (${esc(g.squadraNome || '')})</option>`).join('')}
      </select>
    </div>` : ''}
    <div style="margin-top:.75rem">
      <button class="btn-primary" onclick="submitBox('${f.id}')"><span class="material-icons-round">send</span> Invia pronostico</button>
    </div>
  </div>`;
}

function boxTogglePick(s) {
  draftBox.pick = (draftBox.pick === s) ? null : s;
  renderMiaSquadra();
}
function boxToggleSpecial(sp) {
  draftBox.specials = draftBox.specials || [];
  const i = draftBox.specials.indexOf(sp);
  if (i >= 0) draftBox.specials.splice(i, 1);
  else {
    if (draftBox.specials.length >= 2) return toast('Massimo 2 speciali (tricombo)', 'err');
    draftBox.specials.push(sp);
  }
  renderMiaSquadra();
}

async function submitBox(fixtureId) {
  if (!S.user?.legaId) return;
  const f = S.fixtures[fixtureId];
  if (!f) return;
  if ((f.kickoff || 0) <= Date.now()) return toast('Partita già iniziata — non modificabile', 'err');
  if (!draftBox.pick) return toast('Scegli almeno l\'esito 1X2', 'err');

  loading(true);
  try {
    const pred = {
      pick: draftBox.pick,
      specials: [...(draftBox.specials || [])],
      esattoH: (draftBox.esattoH !== '' && draftBox.esattoH != null) ? Number(draftBox.esattoH) : null,
      esattoA: (draftBox.esattoA !== '' && draftBox.esattoA != null) ? Number(draftBox.esattoA) : null,
      marcatore: draftBox.marcatore || null,
      submittedAt: Date.now()
    };
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${fixtureId}/preds/${uid}`).set(pred);
    draftBox = { pick: null, specials: [], esattoH: null, esattoA: null, marcatore: null };
    toast('Pronostico inviato!', 'ok');
  } catch(e) {
    toast('Errore invio: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

/* ═══════════════════════════════════════════════════════
   RENDER SCHEDINA (legacy, non più usato)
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
  const expired   = now > (info.deadline || 0) || info.status === 'completed';
  const myPreds   = sch.predictions?.[uid];
  const submitted = !!myPreds?.submittedAt;
  const risultati = sch.risultati || {};
  const punteggi  = sch.punteggi  || {};
  const myScore   = punteggi[uid];

  // Avversario: schedina "al buio" — si scopre solo a risultati usciti
  const calRound  = S.calendario.find(r => r.round === info.round);
  let oppUid = null;
  if (calRound) {
    const m = calRound.matches.find(m => m.home === uid || m.away === uid);
    oppUid = m ? (m.home === uid ? m.away : m.home) : null;
  }
  const oppScore = oppUid ? punteggi[oppUid] : null;

  const canSubmit = !submitted && !expired;

  let html = `
    <div class="sch-header">
      <button class="btn-back-sch" onclick="S.selSchId=null;draft={preds:{},jolly:null};draftCombo={matchId:null,scoreHome:null,scoreAway:null,result:null,ggng:null,ou:null,goalscorerId:null};renderSchedina()">
        <span class="material-icons-round">arrow_back</span> Tutte le schedine
      </button>
      <div class="sch-meta">
        <span class="badge-round">Giornata ${info.round}</span>
        <span class="sch-status ${info.status}">${statusLabel(info.status)}</span>
        ${!expired ? `<span class="sch-deadline-badge">⏰ ${fmtDateFull(info.deadline)}</span>` : ''}
      </div>
      <div class="sch-matchup">
        <span class="matchup-vs">🕶️ Schedina al buio — l'avversario si scopre a risultati usciti</span>
      </div>
    </div>`;

  // Banner scelta stagionale
  html += renderSceltaBanner();

  // Banner punteggio
  if (myScore !== undefined) {
    const res = oppScore !== undefined
      ? getMatchupResult(myScore.total, oppScore.total) : null;
    html += `
      <div class="my-score-banner">
        <span>Il tuo punteggio: <strong>${myScore.total} pt</strong></span>
        ${oppScore !== undefined ? `<span>${esc(S.parti[oppUid]?.nome)}: <strong>${oppScore.total} pt</strong></span>` : ''}
        ${res ? `<span class="matchup-result ${res}">${matchupLabel(res)}</span>` : ''}
      </div>`;
  }

  // Contatori draft
  if (canSubmit) {
    const nDC = countKind('double');
    const nSP = countKind('special');
    const nCB = nComboUsed();
    const nMA = countKind('marcatore');
    html += `
      <div class="submission-counters">
        <span class="counter ${nDC>0?'ok':''}">Doppia: ${nDC}/${MAX_DOUBLE}</span>
        <span class="counter ${nSP>0?'ok':''}">Speciale: ${nSP}/${MAX_SPECIAL}</span>
        <span class="counter ${nCB>0?'ok':''}">Combo/Tri: ${nCB}/${MAX_COMBO}</span>
        <span class="counter ${nMA>0?'ok':''}">Marcatore: ${nMA}/${MAX_MARCATORE}</span>
        ${draft.jolly
          ? `<span class="counter ok">⭐ Jolly: ${esc(matchLabel(matches.find(m=>m.id===draft.jolly)))}</span>`
          : `<span class="counter warn">⭐ Jolly: non selezionata</span>`}
      </div>`;
  }

  // Lista partite
  html += `<div class="matches-list">`;

  matches.forEach(match => {
    const isBonus = match.id === info.bonusMatchId;
    const res     = risultati[match.id];
    const p       = submitted ? myPreds.predictions?.[match.id] : draft.preds[match.id];
    const isJolly = submitted ? myPreds.jolly === match.id : draft.jolly === match.id;
    const correct = (res && playKind(p) !== 'none') ? playCorrect(p, res) : null;
    const pts     = myScore?.breakdown?.[match.id]?.points;

    // Badge marcatore personale (il punteggio è gestito nel box "Gol del tuo giocatore")
    let personalBadge = '';
    if (S.miaScelta?.giocatoreId) {
      const playerSq = S.database.giocatori?.[S.miaScelta.giocatoreId]?.squadraId;
      if (playerSq && (match.homeId === playerSq || match.awayId === playerSq)) {
        personalBadge = `<span class="badge-personal">⚡ Il tuo giocatore</span>`;
      }
    }

    html += `
      <div class="match-card ${isBonus ? 'bonus-match' : ''} ${isJolly ? 'jolly-match' : ''}">
        <div class="match-card-header">
          <div class="match-badges">
            ${isBonus ? `<span class="badge-bonus">🔥 Bonus +3</span>` : ''}
            ${isJolly ? `<span class="badge-jolly">⭐ Jolly</span>` : ''}
            ${personalBadge}
          </div>
          <div class="match-teams-row">
            <div style="flex:1">
              <div class="match-comp">${esc(match.competition || '')}</div>
              <div class="match-teams-names">
                <span>${esc(match.home)}</span>
                <span class="match-vs">vs</span>
                <span>${esc(match.away)}</span>
              </div>
              ${match.kickoff ? `<div class="match-kickoff">${fmtDateFull(match.kickoff)}</div>` : ''}
            </div>
            ${res ? `<div class="match-result">${res.homeGoals} — ${res.awayGoals}</div>` : ''}
          </div>
        </div>`;

    if (canSubmit) {
      html += buildPlayControls(match, info.bonusMatchId);
      html += buildJollyToggle(match.id, info.bonusMatchId);
    } else {
      html += buildPredDisplay(p, correct, pts);
    }

    html += `</div>`;
  });

  html += `</div>`;

  // Box Combo (squadra stagionale) + Box Gol del tuo giocatore
  html += buildComboSection(S.selSchId, matches, threshold, submitted);
  html += buildPersonalGoalSection(matches, submitted, sch);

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

/* ═══════════════════════════════════════════════════════
   SCELTA STAGIONALE BANNER (compatto, schedina)
═══════════════════════════════════════════════════════ */
// Deadline (opzionale) entro cui è possibile impostare/cambiare la scelta stagionale.
// Impostata dall'admin di lega. Se non impostata, la scelta resta sempre aperta.
function sceltaDeadlineTs() {
  return S.legaInfo?.sceltaDeadline || null;
}
function sceltaScaduta() {
  const d = sceltaDeadlineTs();
  return !!d && Date.now() > d;
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const g = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
        m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = n => String(n).padStart(2, '0');
  return (g > 0 ? `${g}g ` : '') + `${p(h)}:${p(m)}:${p(sec)}`;
}
function startSceltaCountdown(deadline) {
  clearInterval(_sceltaTimer);
  _sceltaTimer = null;
  if (!deadline) return;
  const tick = () => {
    const el = document.getElementById('scelta-countdown');
    if (!el) { clearInterval(_sceltaTimer); _sceltaTimer = null; return; }
    const ms = deadline - Date.now();
    if (ms <= 0) {
      clearInterval(_sceltaTimer); _sceltaTimer = null;
      renderProfilo();               // ri-render → blocca la scelta
      return;
    }
    el.textContent = fmtCountdown(ms);
  };
  tick();
  _sceltaTimer = setInterval(tick, 1000);
}
// Converte un timestamp ms nel valore per <input type="datetime-local">
function toLocalDatetimeValue(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderSceltaBanner() {
  const hasDB = Object.keys(S.database.squadre).length > 0;
  if (!hasDB) return '';
  const scaduta = sceltaScaduta();
  if (S.miaScelta) {
    return `<div class="scelta-banner">
      <h3>🏟️ La tua scelta stagionale</h3>
      <div class="scelta-chosen">
        <span class="badge-team">⚽ ${esc(S.miaScelta.squadraNome || '?')}</span>
        <span class="badge-team">🎯 ${esc(S.miaScelta.giocatoreName || '?')}</span>
        ${scaduta ? '' : `<button class="btn-sm" onclick="showTab('profilo')">Modifica</button>`}
      </div>
    </div>`;
  }
  if (scaduta) {
    return `<div class="scelta-banner scelta-banner-cta">
      <span class="material-icons-round" style="color:var(--text3)">lock</span>
      <span>Deadline scelta stagionale scaduta.</span>
    </div>`;
  }
  return `<div class="scelta-banner scelta-banner-cta">
    <span class="material-icons-round" style="color:var(--accent)">warning</span>
    <span>Nessuna scelta stagionale.</span>
    <button class="btn-sm" onclick="showTab('profilo')">Vai al Profilo</button>
  </div>`;
}

/* ═══════════════════════════════════════════════════════
   PROFILO TAB
═══════════════════════════════════════════════════════ */
function renderProfilo() {
  const el = document.getElementById('profilo-content');
  if (!el) return;
  clearInterval(_sceltaTimer); _sceltaTimer = null;   // reset countdown ad ogni render

  const hasDB = Object.keys(S.database.squadre).length > 0;
  const competizioni = hasDB
    ? [...new Set(Object.values(S.database.squadre).map(s => s.competizione).filter(Boolean))]
    : [];

  let html = `
    <div class="profilo-card">
      <div class="profilo-avatar">
        <span class="material-icons-round">person</span>
      </div>
      <div class="profilo-info">
        <p class="profilo-nome">${esc(S.user.nome || '—')}</p>
        <p class="profilo-email">${esc(S.user.email || '')}</p>
      </div>
    </div>`;

  // Superadmin del sito (l'accesso si attiva con la scorciatoia nascosta Ctrl+Shift+S)
  if (S.isSuperadmin) {
    html += `<div class="scelta-banner"><p style="color:var(--ok)"><span class="material-icons-round" style="font-size:1.1rem;vertical-align:middle">verified</span> Sei il <strong>superadmin</strong> del sito — gestisci il database globale dal tab Admin.</p></div>`;
  }

  if (!hasDB) {
    html += `<div class="scelta-banner"><p style="color:var(--text2);text-align:center">Il database giocatori non è ancora stato caricato dal superadmin.</p></div>`;
    el.innerHTML = html;
    return;
  }

  const deadline = sceltaDeadlineTs();
  const scaduta  = sceltaScaduta();
  const countdownBanner = (deadline && !scaduta)
    ? `<div class="scelta-banner scelta-banner-cta" style="border-color:var(--accent);margin-bottom:.75rem">
         <span class="material-icons-round" style="color:var(--accent)">timer</span>
         <span>Tempo per la scelta: <strong id="scelta-countdown">—</strong> · scade il ${fmtDateFull(deadline)}. Modificabile fino ad allora.</span>
       </div>`
    : '';

  if (S.miaScelta) {
    html += `<div class="scelta-banner">
      <h3>🏆 La tua squadra e bomber</h3>
      ${countdownBanner}
      <div class="scelta-chosen">
        <span class="badge-team">⚽ ${esc(S.miaScelta.squadraNome || '?')} <small style="opacity:.7">(${esc(S.miaScelta.competizione || '')})</small></span>
        <span class="badge-team">🎯 ${esc(S.miaScelta.giocatoreName || '?')}</span>
      </div>
      ${scaduta
        ? `<p class="admin-hint" style="margin-top:.75rem"><span class="material-icons-round" style="font-size:1rem;vertical-align:middle">lock</span> Deadline scaduta: la scelta non è più modificabile.</p>`
        : `<button class="btn-sm" style="margin-top:.75rem" onclick="S.miaScelta=null;renderProfilo()">Cambia scelta</button>`}
    </div>`;
    el.innerHTML = html;
    startSceltaCountdown(scaduta ? null : deadline);
    return;
  }

  if (scaduta) {
    html += `<div class="scelta-banner">
      <p style="color:var(--text2);text-align:center">
        <span class="material-icons-round" style="font-size:1.1rem;vertical-align:middle">lock</span>
        Deadline scaduta: non hai impostato la scelta stagionale in tempo e non è più disponibile.
      </p>
    </div>`;
    el.innerHTML = html;
    return;
  }

  html += `<div class="scelta-banner">
    <h3>🏆 Scegli la tua squadra europea e il bomber</h3>
    ${countdownBanner}
    <div class="form-group" style="margin-bottom:.5rem">
      <label>Competizione</label>
      <select id="scelta-comp" onchange="onSceltaCompChange(this.value)" class="scelta-select">
        <option value="">— Scegli competizione —</option>
        ${competizioni.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
      </select>
    </div>
    <div class="form-group" id="scelta-squadra-group" style="display:none;margin-bottom:.5rem">
      <label>La tua squadra (Champions / Europa / Conference)</label>
      <select id="scelta-squadra" class="scelta-select">
        <option value="">— Scegli squadra —</option>
      </select>
    </div>
    <div id="scelta-giocatore-block" style="display:none">
      <p class="admin-hint" style="margin:.25rem 0">Il tuo <strong>bomber</strong> stagionale — un giocatore qualsiasi (+3 in ogni partita in cui segna). Filtra e cerca:</p>
      <div class="form-row">
        <div class="form-group" style="margin-bottom:.5rem">
          <label>Competizione</label>
          <select id="scelta-bcomp" class="scelta-select" onchange="onBomberCompChange()">
            <option value="">Tutte</option>
            ${competizioni.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group" style="margin-bottom:.5rem">
          <label>Squadra</label>
          <select id="scelta-fsquadra" class="scelta-select" onchange="refreshSceltaGiocatori()">
            <option value="">Tutte le squadre</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:.5rem">
          <label>Ruolo</label>
          <select id="scelta-fruolo" class="scelta-select" onchange="refreshSceltaGiocatori()">
            <option value="">Tutti i ruoli</option>
            <option>Portiere</option>
            <option>Difensore</option>
            <option>Centrocampista</option>
            <option>Attaccante</option>
          </select>
        </div>
      </div>
      <div class="form-group" style="margin-bottom:.5rem">
        <label>Bomber</label>
        <input type="text" id="scelta-gio-search" class="scelta-select" style="margin-bottom:.4rem"
               placeholder="🔎 Cerca per nome…" oninput="refreshSceltaGiocatori()">
        <select id="scelta-giocatore" class="scelta-select" size="8">
          <option value="">— Scegli bomber —</option>
        </select>
      </div>
    </div>
    <button class="btn-primary" onclick="salvaSceltaStagionale()">
      <span class="material-icons-round">save</span> Salva Scelta
    </button>
  </div>`;

  el.innerHTML = html;
  startSceltaCountdown(deadline);
}

// Squadre e giocatori già scelti da ALTRI partecipanti (non selezionabili)
function getTakenScelte() {
  const teams = new Set(), players = new Set();
  for (const [pid, sc] of Object.entries(S.scelteStagionali || {})) {
    if (pid === uid || !sc) continue;
    if (sc.squadraId)   teams.add(sc.squadraId);
    if (sc.giocatoreId) players.add(sc.giocatoreId);
  }
  return { teams, players };
}

function onSceltaCompChange(comp) {
  const group  = document.getElementById('scelta-squadra-group');
  const sel    = document.getElementById('scelta-squadra');
  const gblock = document.getElementById('scelta-giocatore-block');
  if (!group || !sel) return;
  if (!comp) {
    group.style.display = 'none';
    if (gblock) gblock.style.display = 'none';
    return;
  }
  group.style.display = '';
  const taken = getTakenScelte();
  const squadre = Object.entries(S.database.squadre)
    .filter(([, s]) => s.competizione === comp)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
  // La tua squadra: quelle già prese da altri sono disabilitate
  sel.innerHTML = '<option value="">— Scegli squadra —</option>' +
    squadre.map(([id, s]) => {
      const t = taken.teams.has(id);
      return `<option value="${esc(id)}" ${t ? 'disabled' : ''}>${esc(s.nome)}${t ? ' — già scelta' : ''}</option>`;
    }).join('');
  if (gblock) gblock.style.display = '';
  onBomberCompChange();   // il bomber è indipendente: popola i suoi filtri
}

// Filtri del bomber (indipendente dalla squadra scelta): popola le squadre della competizione bomber
function onBomberCompChange() {
  const bcomp = document.getElementById('scelta-bcomp')?.value || '';
  const fsq   = document.getElementById('scelta-fsquadra');
  if (fsq) {
    const squadre = Object.entries(S.database.squadre)
      .filter(([, s]) => !bcomp || s.competizione === bcomp)
      .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
    fsq.innerHTML = '<option value="">Tutte le squadre</option>' +
      squadre.map(([id, s]) => `<option value="${esc(id)}">${esc(s.nome)}</option>`).join('');
  }
  const fruolo = document.getElementById('scelta-fruolo');
  if (fruolo) fruolo.value = '';
  const gsearch = document.getElementById('scelta-gio-search');
  if (gsearch) gsearch.value = '';
  refreshSceltaGiocatori();
}

// Ricostruisce la lista bomber (qualsiasi giocatore) filtrata per competizione + squadra + ruolo + testo
function refreshSceltaGiocatori() {
  const bcomp  = document.getElementById('scelta-bcomp')?.value || '';
  const fsq    = document.getElementById('scelta-fsquadra')?.value || '';
  const fruolo = document.getElementById('scelta-fruolo')?.value || '';
  const sel    = document.getElementById('scelta-giocatore');
  if (!sel) return;
  const norm = s => (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase()
    .replace(/ð/g,'d').replace(/þ/g,'th').replace(/ø/g,'o').replace(/ł/g,'l')
    .replace(/æ/g,'ae').replace(/œ/g,'oe').replace(/ı/g,'i').replace(/ß/g,'ss');
  const q = norm(document.getElementById('scelta-gio-search')?.value || '').trim();
  const okSquadre = new Set(
    Object.entries(S.database.squadre)
      .filter(([, s]) => !bcomp || s.competizione === bcomp)
      .map(([id]) => id)
  );
  const taken = getTakenScelte();
  const giocatori = Object.entries(S.database.giocatori || {})
    .filter(([, g]) => okSquadre.has(g.squadraId))
    .filter(([, g]) => !fsq || g.squadraId === fsq)
    .filter(([, g]) => !fruolo || g.ruolo === fruolo)
    .filter(([, g]) => !q || norm(g.nome).includes(q))
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
  // Cap per non renderizzare migliaia di opzioni: se troppi e nessuna ricerca, invita a filtrare
  if (giocatori.length > 300 && !q && !fsq) {
    sel.innerHTML = `<option value="">${giocatori.length} giocatori — affina con competizione/squadra/ruolo o cerca per nome</option>`;
    return;
  }
  sel.innerHTML = '<option value="">— Scegli bomber —</option>' +
    giocatori.map(([id, g]) => {
      const t = taken.players.has(id);
      return `<option value="${esc(id)}" ${t ? 'disabled' : ''}>${esc(g.nome)} — ${esc(g.squadraNome || '')}${g.ruolo ? ' (' + esc(g.ruolo) + ')' : ''}${t ? ' — già scelto' : ''}</option>`;
    }).join('');
}

async function salvaSceltaStagionale() {
  if (!S.user?.legaId) return;
  if (sceltaScaduta()) return toast('Deadline scaduta — la scelta stagionale non è più modificabile', 'err', 5000);
  const squadraId   = document.getElementById('scelta-squadra')?.value;
  const giocatoreId = document.getElementById('scelta-giocatore')?.value;
  if (!squadraId)   return toast('Seleziona una squadra', 'err');
  if (!giocatoreId) return toast('Seleziona un giocatore', 'err');

  const squadra   = S.database.squadre[squadraId];
  const giocatore = S.database.giocatori[giocatoreId];
  if (!squadra || !giocatore) return toast('Dati non validi', 'err');

  // Unicità per lega: squadra e giocatore non già presi da altri
  const taken = getTakenScelte();
  if (taken.teams.has(squadraId))    return toast('Squadra già scelta da un altro partecipante', 'err', 5000);
  if (taken.players.has(giocatoreId)) return toast('Giocatore già scelto da un altro partecipante', 'err', 5000);

  const legaId = S.user.legaId;
  const old    = S.scelteStagionali?.[uid] || {};   // scelta precedente (per rilasciare i lock)

  loading(true);
  try {
    const data = {
      squadraId,
      squadraNome   : squadra.nome,
      competizione  : squadra.competizione,
      giocatoreId,
      giocatoreName : giocatore.nome,
      setAt         : Date.now()
    };

    // Scrittura atomica: scelta + rilascio lock vecchi + acquisizione lock nuovi.
    // Se un altro ha già preso la squadra/il giocatore, le regole rifiutano l'intera update.
    const updates = { [`scelteStagionali/${uid}`]: data };
    if (old.squadraId   && old.squadraId   !== squadraId)   updates[`scelteLocks/squadre/${old.squadraId}`]     = null;
    if (old.giocatoreId && old.giocatoreId !== giocatoreId) updates[`scelteLocks/giocatori/${old.giocatoreId}`] = null;
    updates[`scelteLocks/squadre/${squadraId}`]     = uid;
    updates[`scelteLocks/giocatori/${giocatoreId}`] = uid;

    await db.ref(`pronostici/leghe/${legaId}`).update(updates);
    toast('Scelta salvata!', 'ok');
  } catch(e) {
    toast('Squadra o giocatore già scelti da un altro partecipante', 'err', 5000);
  } finally {
    loading(false);
  }
}

// ── Admin: deadline delle scelte stagionali ──
async function saveSceltaDeadline() {
  if (!S.isAdmin) return toast('Solo l\'admin di lega', 'err');
  const v = document.getElementById('adm-scelta-deadline')?.value;
  if (!v) return toast('Imposta una data e ora', 'err');
  const ts = new Date(v).getTime();
  if (isNaN(ts)) return toast('Data non valida', 'err');
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/info/sceltaDeadline`).set(ts);
    toast('Deadline scelte salvata', 'ok');
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

async function clearSceltaDeadline() {
  if (!S.isAdmin) return;
  if (!confirm('Rimuovere la deadline? Le scelte stagionali torneranno sempre modificabili.')) return;
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/info/sceltaDeadline`).remove();
    toast('Deadline rimossa', 'ok');
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

/* ═══════════════════════════════════════════════════════
   PARTITA COMBO
═══════════════════════════════════════════════════════ */
function buildComboSection(schId, matches, threshold, submitted) {
  if (!S.miaScelta) return '';
  const squadraId = S.miaScelta.squadraId;
  const comboMatch = matches.find(m => m.homeId === squadraId || m.awayId === squadraId);
  if (!comboMatch) return '';

  const sch = S.schedine[schId];
  const savedCombo = sch?.comboPreds?.[uid];

  // Giocatori del match
  const homeGiocatori = Object.entries(S.database.giocatori || {})
    .filter(([, g]) => g.squadraId === comboMatch.homeId);
  const awayGiocatori = Object.entries(S.database.giocatori || {})
    .filter(([, g]) => g.squadraId === comboMatch.awayId);
  const allGiocatori = [...homeGiocatori, ...awayGiocatori];

  // La combo viene inviata insieme alla schedina: se la schedina è già
  // stata inviata, mostra la combo in sola lettura.
  if (submitted) {
    const c = savedCombo || {};
    return `<div class="combo-card">
      <h3>⚡ Partita Combo — ${esc(comboMatch.home)} vs ${esc(comboMatch.away)}</h3>
      <p style="font-size:.85rem;color:var(--text2)">
        Risultato esatto: <strong>${c.scoreHome ?? '—'} - ${c.scoreAway ?? '—'}</strong> |
        Esito: <strong>${c.result || '—'}</strong> |
        GG/NG: <strong>${c.ggng || '—'}</strong> |
        U/O: <strong>${c.ou || '—'}</strong> |
        Marcatore: <strong>${c.goalscorerId ? esc(S.database.giocatori[c.goalscorerId]?.nome || c.goalscorerId) : '—'}</strong>
      </p>
    </div>`;
  }

  const dc = draftCombo;

  return `<div class="combo-card">
    <h3>⚡ Partita Combo — ${esc(comboMatch.home)} vs ${esc(comboMatch.away)}</h3>
    <div class="combo-group">
      <label>Risultato Esatto</label>
      <div class="combo-score-inputs">
        <input type="number" min="0" max="20" placeholder="0" id="combo-sh" value="${dc.scoreHome ?? ''}"
               oninput="draftCombo.scoreHome=this.value">
        <span style="color:var(--text3)">—</span>
        <input type="number" min="0" max="20" placeholder="0" id="combo-sa" value="${dc.scoreAway ?? ''}"
               oninput="draftCombo.scoreAway=this.value">
      </div>
    </div>
    <div class="combo-group">
      <label>Esito</label>
      <div class="combo-btns">
        ${['1','X','2'].map(v => `
          <button class="combo-btn ${dc.result === v ? 'active' : ''}"
                  onclick="draftCombo.result=draftCombo.result==='${v}'?null:'${v}';renderSchedina()">
            ${v}
          </button>`).join('')}
      </div>
    </div>
    <div class="combo-group">
      <label>Goal</label>
      <div class="combo-btns">
        ${['GG','NG'].map(v => `
          <button class="combo-btn ${dc.ggng === v ? 'active' : ''}"
                  onclick="draftCombo.ggng=draftCombo.ggng==='${v}'?null:'${v}';renderSchedina()">
            ${v}
          </button>`).join('')}
      </div>
    </div>
    <div class="combo-group">
      <label>Under / Over ${threshold}</label>
      <div class="combo-btns">
        ${['U','O'].map(v => `
          <button class="combo-btn ${dc.ou === v ? 'active' : ''}"
                  onclick="draftCombo.ou=draftCombo.ou==='${v}'?null:'${v}';renderSchedina()">
            ${v === 'U' ? 'U' + threshold : 'O' + threshold}
          </button>`).join('')}
      </div>
    </div>
    ${allGiocatori.length > 0 ? `
    <div class="combo-group">
      <label>Marcatore</label>
      <select id="combo-scorer" onchange="draftCombo.goalscorerId=this.value||null"
              style="width:100%;padding:.5rem;background:var(--bg2);border:1px solid var(--border2);border-radius:6px;color:var(--text)">
        <option value="">— Nessuno —</option>
        ${allGiocatori.map(([id, g]) =>
          `<option value="${esc(id)}" ${dc.goalscorerId === id ? 'selected' : ''}>${esc(g.nome)}</option>`
        ).join('')}
      </select>
    </div>` : ''}
    <p class="combo-hint" style="margin-top:.75rem;font-size:.8rem;color:var(--text2)">
      <span class="material-icons-round" style="font-size:1rem;vertical-align:middle">info</span>
      La combo viene inviata automaticamente insieme alla schedina.
    </p>
  </div>`;
}

/* ═══════════════════════════════════════════════════════
   BOX GOL DEL TUO GIOCATORE (marcatore personale, opt-in)
   Appare solo se la squadra del giocatore stagionale è in schedina.
═══════════════════════════════════════════════════════ */
function buildPersonalGoalSection(matches, submitted, sch) {
  if (!S.miaScelta?.giocatoreId) return '';
  const playerTeam = S.database.giocatori?.[S.miaScelta.giocatoreId]?.squadraId;
  if (!playerTeam) return '';
  const match = matches.find(m => m.homeId === playerTeam || m.awayId === playerTeam);
  if (!match) return '';   // il box compare solo se la squadra del giocatore gioca

  const playerName = S.miaScelta.giocatoreName || S.database.giocatori?.[S.miaScelta.giocatoreId]?.nome || '?';
  const res = (sch.risultati || {})[match.id];

  if (submitted) {
    const predicted = !!sch.predictions?.[uid]?.personalGoal;
    let esito = '';
    if (res) {
      const segnato = (res.scorers || []).includes(S.miaScelta.giocatoreId);
      esito = predicted
        ? (segnato ? `<span class="pts-badge">+${PTS_PERSONAL} 🎯 ha segnato!</span>` : `<span style="color:var(--text3)">non ha segnato</span>`)
        : `<span style="color:var(--text3)">non pronosticato</span>`;
    }
    return `<div class="combo-card">
      <h3>🎯 Il tuo giocatore — ${esc(playerName)}</h3>
      <p style="font-size:.85rem;color:var(--text2)">
        ${esc(match.home)} vs ${esc(match.away)} · Gol pronosticato: <strong>${predicted ? 'SÌ' : 'no'}</strong> ${esito}
      </p>
    </div>`;
  }

  const sel = !!draft.personalGoal;
  return `<div class="combo-card">
    <h3>🎯 Il tuo giocatore — ${esc(playerName)}</h3>
    <p style="font-size:.85rem;color:var(--text2)">Gioca in ${esc(match.home)} vs ${esc(match.away)}. Pronostica che segni per +${PTS_PERSONAL} punti.</p>
    <div class="jolly-toggle">
      <button class="btn-jolly ${sel ? 'selected' : ''}" onclick="draft.personalGoal=!draft.personalGoal;renderSchedina()">
        ${sel ? '🎯 Hai pronosticato: SEGNA' : '☆ Pronostica il gol del tuo giocatore'}
      </button>
    </div>
  </div>`;
}

/* ══════════════════════════════════════════════════════
   BOTTONI PREDICTION
══════════════════════════════════════════════════════ */
function curBonusId() { return S.schedine[S.selSchId]?.info?.bonusMatchId || null; }

function getPlay(matchId) {
  if (!draft.preds[matchId]) draft.preds[matchId] = { pick:null, specials:[], scorer:null };
  if (!draft.preds[matchId].specials) draft.preds[matchId].specials = [];
  return draft.preds[matchId];
}
function cleanPlay(matchId) {
  const p = draft.preds[matchId];
  if (p && !p.pick && !(p.specials||[]).length && !p.scorer) delete draft.preds[matchId];
}
function countKind(kind, exceptMatchId) {
  return Object.entries(draft.preds)
    .filter(([id,p]) => id !== exceptMatchId && playKind(p) === kind).length;
}
function nComboUsed(exceptMatchId) {
  return countKind('combo', exceptMatchId) + countKind('tricombo', exceptMatchId);
}

// UI giocate per una partita
function buildPlayControls(match, bonusId) {
  const matchId = match.id;
  const p = draft.preds[matchId] || { pick:null, specials:[], scorer:null };
  const kind = playKind(p);
  const isJolly = draft.jolly === matchId;
  const isBonus = matchId === bonusId;
  const comboForbidden = isJolly || isBonus;

  // Secco 1/X/2
  const secco = SIMPLE.map(s =>
    `<button class="pred-btn S ${p.pick===s?'selected':''}" onclick="togglePick('${matchId}','${s}')">${s}</button>`
  ).join('');

  // Doppia (max 1)
  const doppia = DOUBLE.map(d => {
    const sel = p.pick === d;
    const dis = !sel && countKind('double', matchId) >= MAX_DOUBLE;
    return `<button class="pred-btn DC ${sel?'selected':''}" ${dis?'disabled':''} onclick="togglePick('${matchId}','${d}')">${d}</button>`;
  }).join('');

  // Speciali (chip). Con un secco → combo/tricombo; da sole → speciale standalone.
  const specialChips = SPECIAL.map(sp => {
    const sel = (p.specials||[]).includes(sp);
    let dis = false;
    if (!sel) {
      const willBeCombo = SIMPLE.includes(p.pick);
      if (willBeCombo) {
        if (comboForbidden || (p.specials||[]).length >= 2 || nComboUsed(matchId) >= MAX_COMBO) dis = true;
      } else {
        if ((p.specials||[]).length >= 1 || countKind('special', matchId) >= MAX_SPECIAL || DOUBLE.includes(p.pick)) dis = true;
      }
    }
    return `<button class="pred-btn SP ${sel?'selected':''}" ${dis?'disabled':''} onclick="toggleSpecial('${matchId}','${sp}')">${SPECIAL_LABEL[sp]}</button>`;
  }).join('');

  // Marcatore (max 1) — giocatori delle due squadre
  const players = Object.entries(S.database.giocatori || {})
    .filter(([,g]) => g.squadraId === match.homeId || g.squadraId === match.awayId)
    .sort((a,b)=>a[1].nome.localeCompare(b[1].nome));
  const marcDisabled = countKind('marcatore', matchId) >= MAX_MARCATORE && !p.scorer;
  const marcatore = players.length ? `
    <div class="pred-marcatore">
      <select class="scelta-select" ${marcDisabled?'disabled':''} onchange="setMarcatore('${matchId}', this.value)">
        <option value="">⚽ Marcatore (sostituisce il pronostico)…</option>
        ${players.map(([id,g]) => `<option value="${esc(id)}" ${p.scorer===id?'selected':''}>${esc(g.nome)} (${esc(g.squadraNome||'')})</option>`).join('')}
      </select>
    </div>` : '';

  const kindBadge =
      kind==='combo'     ? `<span class="counter ok">Combo +3</span>`
    : kind==='tricombo'  ? `<span class="counter ok">Tricombo +5</span>`
    : kind==='marcatore' ? `<span class="counter ok">Marcatore +3</span>`
    : kind==='special'   ? `<span class="counter ok">Speciale</span>`
    : kind==='double'    ? `<span class="counter ok">Doppia</span>` : '';

  return `
    <div class="pred-buttons">${secco}${doppia}</div>
    <div class="pred-buttons pred-specials">${specialChips}</div>
    ${marcatore}
    ${kindBadge ? `<div class="pred-kind">${kindBadge}</div>` : ''}
  `;
}

function buildPredDisplay(p, correct, pts) {
  if (playKind(p) === 'none') return `<div class="pred-display"><span style="color:var(--text3)">—</span></div>`;
  const cls  = correct === true ? 'correct' : correct === false ? 'wrong' : '';
  const icon = correct === true ? 'check_circle' : correct === false ? 'cancel' : '';
  return `<div class="pred-display ${cls}">
    <span class="pred-badge">${esc(playLabel(p))}</span>
    ${pts !== undefined && pts > 0 ? `<span class="pts-badge">+${pts} pt</span>` : ''}
    ${icon ? `<span class="material-icons-round">${icon}</span>` : ''}
  </div>`;
}

function buildJollyToggle(matchId, bonusId) {
  const k = playKind(draft.preds[matchId]);
  const sel = draft.jolly === matchId;
  if ((k === 'combo' || k === 'tricombo') && !sel) {
    return `<div class="jolly-toggle"><button class="btn-jolly blocked" disabled>⭐ Jolly (non su combo)</button></div>`;
  }
  return `<div class="jolly-toggle">
    <button class="btn-jolly ${sel ? 'selected' : ''}" onclick="toggleJolly('${matchId}','${bonusId}')">
      ${sel ? '⭐ Jolly selezionata' : '☆ Imposta come Jolly'}
    </button>
  </div>`;
}

/* ═══════════════════════════════════════════════════════
   AZIONI PREDICTION
═══════════════════════════════════════════════════════ */
function togglePick(matchId, sign) {
  const p = getPlay(matchId);
  if (p.scorer) p.scorer = null;
  if (p.pick === sign) {
    p.pick = null;
  } else {
    if (DOUBLE.includes(sign)) {
      if (countKind('double', matchId) >= MAX_DOUBLE) { toast('Hai già usato la doppia', 'err'); return; }
      p.specials = [];               // doppia non combinabile con speciali
    }
    p.pick = sign;
  }
  cleanPlay(matchId);
  renderSchedina();
}

function toggleSpecial(matchId, sp) {
  const p = getPlay(matchId);
  if (p.scorer) p.scorer = null;
  if ((p.specials||[]).includes(sp)) {
    p.specials = p.specials.filter(x => x !== sp);
  } else {
    if (DOUBLE.includes(p.pick)) p.pick = null;   // sgancia la doppia se combino speciali
    const willBeCombo = SIMPLE.includes(p.pick);
    if (willBeCombo) {
      if (draft.jolly === matchId || matchId === curBonusId()) { toast('Niente combo su jolly o partita bonus', 'err'); return; }
      if ((p.specials||[]).length >= 2) { toast('Max 2 speciali (tricombo)', 'err'); return; }
      if (nComboUsed(matchId) >= MAX_COMBO) { toast('Hai già usato la combo/tricombo', 'err'); return; }
    } else {
      if ((p.specials||[]).length >= 1) { toast('La speciale standalone è una sola', 'err'); return; }
      if (countKind('special', matchId) >= MAX_SPECIAL) { toast('Hai già usato la speciale', 'err'); return; }
    }
    p.specials = [...(p.specials||[]), sp];
  }
  cleanPlay(matchId);
  renderSchedina();
}

function setMarcatore(matchId, playerId) {
  const p = getPlay(matchId);
  if (!playerId) { p.scorer = null; cleanPlay(matchId); renderSchedina(); return; }
  if (countKind('marcatore', matchId) >= MAX_MARCATORE) { toast('Hai già usato il marcatore', 'err'); renderSchedina(); return; }
  p.pick = null; p.specials = []; p.scorer = playerId;   // il marcatore sostituisce il pronostico
  renderSchedina();
}

function toggleJolly(matchId, bonusId) {
  if (draft.jolly !== matchId) {
    const k = playKind(draft.preds[matchId]);
    if (k === 'combo' || k === 'tricombo') { toast('La jolly non può stare su una combo', 'err'); return; }
  }
  draft.jolly = (draft.jolly === matchId) ? null : matchId;
  renderSchedina();
}

async function submitPredictions() {
  const sch = S.schedine[S.selSchId];
  if (!sch) return;
  const info = sch.info || {};

  const errs = validateDraft(info, sch);
  if (errs.length) { toast(errs[0], 'err', 5000); return; }

  // Schedina "al buio": nessun controllo/anti-specchio contro l'avversario.
  loading(true);
  try {
    const now = Date.now();

    // Schedina + combo vengono inviate insieme in un unico update atomico.
    const updates = {
      [`predictions/${uid}`]: {
        predictions: { ...draft.preds },
        jolly: draft.jolly,
        personalGoal: !!draft.personalGoal,
        submittedAt: now
      }
    };

    // Se la squadra stagionale dell'utente gioca in questa schedina,
    // includi anche la combo (i campi non compilati restano vuoti).
    const comboMatch = S.miaScelta
      ? (info.matches || []).find(m => m.homeId === S.miaScelta.squadraId || m.awayId === S.miaScelta.squadraId)
      : null;
    if (comboMatch) {
      updates[`comboPreds/${uid}`] = {
        ...draftCombo,
        matchId: comboMatch.id,
        submittedAt: now
      };
    }

    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${S.selSchId}`).update(updates);

    draft = { preds:{}, jolly:null };
    draftCombo = { matchId: null, scoreHome: null, scoreAway: null, result: null, ggng: null, ou: null, goalscorerId: null };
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

  const missing = matches.filter(m => playKind(draft.preds[m.id]) === 'none');
  if (missing.length) errs.push(`Pronostica tutte le ${matches.length} partite (mancano ${missing.length})`);

  // Jolly è opzionale; se presente non può stare su una combo/tricombo
  const jollyKind = playKind(draft.preds[draft.jolly]);
  if (draft.jolly && (jollyKind === 'combo' || jollyKind === 'tricombo'))
    errs.push('La jolly non può stare su una combo/tricombo');

  const nDC = countKind('double');
  const nSP = countKind('special');
  const nCB = nComboUsed();
  const nMA = countKind('marcatore');
  if (nDC > MAX_DOUBLE)    errs.push(`Massimo ${MAX_DOUBLE} doppia (hai ${nDC})`);
  if (nSP > MAX_SPECIAL)   errs.push(`Massimo ${MAX_SPECIAL} speciale (hai ${nSP})`);
  if (nCB > MAX_COMBO)     errs.push(`Massimo ${MAX_COMBO} combo/tricombo (hai ${nCB})`);
  if (nMA > MAX_MARCATORE) errs.push(`Massimo ${MAX_MARCATORE} marcatore (hai ${nMA})`);

  if (Date.now() > (info.deadline || 0)) errs.push('Deadline scaduta');

  return errs;
}

function selectSchedina(id) {
  S.selSchId = id;
  draft = { preds:{}, jolly:null };
  draftCombo = { matchId: null, scoreHome: null, scoreAway: null, result: null, ggng: null, ou: null, goalscorerId: null };
  document.getElementById('round-select').value = id;
  renderSchedina();
}

/* ═══════════════════════════════════════════════════════
   MOTORE SCORING
═══════════════════════════════════════════════════════ */
function checkPred(type, res, threshold) {
  if (threshold === undefined) threshold = 2.5;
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
    case 'U':  return tot < threshold;   // usato dal box combo stagionale (soglia admin)
    case 'O':  return tot > threshold;
    case 'PARI':    return tot % 2 === 0;
    case 'DISPARI': return tot % 2 === 1;
    case 'U15': return tot < 1.5;
    case 'O15': return tot > 1.5;
    case 'U25': return tot < 2.5;
    case 'O25': return tot > 2.5;
    case 'U35': return tot < 3.5;
    case 'O35': return tot > 3.5;
    default:   return false;
  }
}

/* ═══════════════════════════════════════════════════════
   GIOCATA PER-PARTITA (modello nuovo)
   p = { pick, specials:[], scorer } — kind derivato
═══════════════════════════════════════════════════════ */
function playKind(p) {
  if (!p) return 'none';
  if (p.scorer) return 'marcatore';
  if (DOUBLE.includes(p.pick)) return 'double';
  const nSp = (p.specials || []).length;
  if (SIMPLE.includes(p.pick) && nSp > 0) return nSp >= 2 ? 'tricombo' : 'combo';
  if (SIMPLE.includes(p.pick)) return 'simple';
  if (nSp === 1) return 'special';
  return 'none';
}

function playCorrect(p, res) {
  if (!p || !res) return null;
  const kind = playKind(p);
  switch (kind) {
    case 'marcatore': return (res.scorers || []).includes(p.scorer);
    case 'simple':
    case 'double':    return checkPred(p.pick, res);
    case 'special':   return checkPred(p.specials[0], res);
    case 'combo':
    case 'tricombo':  return checkPred(p.pick, res) && (p.specials || []).every(sp => checkPred(sp, res));
    default:          return null;
  }
}

// Punti della giocata (isJolly/isBonus valgono solo per secco/doppia/speciale)
function playPoints(p, res, isJolly, isBonus) {
  const kind = playKind(p);
  const ok = playCorrect(p, res);
  if (!ok) return 0;
  switch (kind) {
    case 'marcatore': return PTS_MARCATORE;
    case 'combo':     return PTS_COMBO;
    case 'tricombo':  return PTS_TRICOMBO;
    case 'simple':
    case 'double':
    case 'special':   return (isJolly || isBonus) ? PTS_JOLLY : PTS_BASE;
    default:          return 0;
  }
}

// Etichetta compatta della giocata (per display)
function playLabel(p) {
  if (!p) return '—';
  const kind = playKind(p);
  if (kind === 'marcatore') return '⚽ ' + (S.database.giocatori?.[p.scorer]?.nome || 'Marcatore');
  if (kind === 'combo' || kind === 'tricombo')
    return p.pick + '+' + (p.specials || []).map(sp => SPECIAL_LABEL[sp] || sp).join('+');
  if (kind === 'special') return SPECIAL_LABEL[p.specials[0]] || p.specials[0];
  if (kind === 'simple' || kind === 'double') return p.pick;
  return '—';
}

function calcScore(userId, schId) {
  const sch = S.schedine[schId];
  if (!sch) return null;
  const info  = sch.info || {};
  const pred  = sch.predictions?.[userId];
  const risultati = sch.risultati || {};
  if (!pred?.submittedAt) return null;

  const thr = info.ouThreshold || 2.5;
  let total = 0;
  const breakdown = {};

  (info.matches || []).forEach(match => {
    const p      = pred.predictions?.[match.id];
    const result = risultati[match.id];
    if (!p || playKind(p) === 'none') return;

    if (!result) { breakdown[match.id] = { p, points: 0, correct: null }; return; }

    const isJolly = match.id === pred.jolly;
    const isBonus = match.id === info.bonusMatchId;
    const correct = playCorrect(p, result);
    const points  = playPoints(p, result, isJolly, isBonus);

    total += points;
    breakdown[match.id] = { p, points, correct };
  });

  // Combo
  const comboPred = sch.comboPreds?.[userId];
  if (comboPred?.submittedAt && comboPred.matchId) {
    const cr = risultati[comboPred.matchId];
    if (cr) {
      // Risultato esatto: conta solo se ENTRAMBI i campi sono stati compilati
      // (Number('') === 0 darebbe 8 punti erronei su un vero 0-0)
      const shFilled = comboPred.scoreHome !== '' && comboPred.scoreHome !== null && comboPred.scoreHome !== undefined;
      const saFilled = comboPred.scoreAway !== '' && comboPred.scoreAway !== null && comboPred.scoreAway !== undefined;
      if (shFilled && saFilled &&
          Number(comboPred.scoreHome) === cr.homeGoals && Number(comboPred.scoreAway) === cr.awayGoals) {
        total += PTS_COMBO_SCORE;
      }
      const r1 = checkPred(comboPred.result, cr, thr);
      const r2 = checkPred(comboPred.ggng, cr, thr);
      const r3 = checkPred(comboPred.ou, cr, thr);
      if (r1 && r2 && r3) total += PTS_COMBO_COMBO;
      if (comboPred.goalscorerId && (cr.scorers || []).includes(comboPred.goalscorerId)) {
        total += PTS_COMBO_SCORER;
      }
    }
  }

  // Marcatore personale — solo se l'utente ha pronosticato il gol nel box dedicato
  const miaS = S.scelteStagionali?.[userId];
  if (miaS?.giocatoreId && pred.personalGoal) {
    const playerSquadra = S.database.giocatori?.[miaS.giocatoreId]?.squadraId;
    if (playerSquadra) {
      for (const match of info.matches || []) {
        if (match.homeId === playerSquadra || match.awayId === playerSquadra) {
          const mr = risultati[match.id];
          if ((mr?.scorers || []).includes(miaS.giocatoreId)) {
            total += PTS_PERSONAL;
          }
          break;
        }
      }
    }
  }

  return { total, breakdown };
}

async function calculateAllScores(schId) {
  if (!S.user?.legaId) return;
  const sch = S.schedine[schId];
  if (!sch?.risultati) return toast('Inserisci prima tutti i risultati', 'err');
  if (sch.info?.status === 'completed') {
    if (!confirm('Punteggi già calcolati. Ricalcolare? I dati esistenti verranno sovrascritti.')) return;
  }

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

    // Se nessuno dei due ha inviato la schedina, la sfida non si disputa
    if (hp === null && ap === null) continue;

    const hPts = hp ?? 0;
    const aPts = ap ?? 0;

    // Un no-show (punteggio assente) perde a tavolino contro chi ha inviato
    let hRes, aRes;
    if (hp === null)      { hRes = 'L'; aRes = 'W'; }
    else if (ap === null) { hRes = 'W'; aRes = 'L'; }
    else if (hPts > aPts) { hRes = 'W'; aRes = 'L'; }
    else if (hPts < aPts) { hRes = 'L'; aRes = 'W'; }
    else                  { hRes = 'D'; aRes = 'D'; }

    await db.ref(`${base}/${home}`).set({ opponent: away, pts: hPts, oppPts: aPts, result: hRes });
    await db.ref(`${base}/${away}`).set({ opponent: home, pts: aPts, oppPts: hPts, result: aRes });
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
   RENDER CLASSIFICA
═══════════════════════════════════════════════════════ */
function renderClassifica() {
  const el = document.getElementById('classifica-content');
  if (!el) return;

  el.innerHTML = buildSchedinaTable() + buildSfideTable();
}

function buildSchedinaTable() {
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
            ${esc(r.nome)}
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
            ${esc(r.nome)}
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
              ${esc(r.nome)}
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
              <span class="matchup-name">${esc(S.parti[m.home]?.nome||'?')}</span>
              <span class="matchup-score">${hp!==undefined?hp:'—'}</span>
            </div>
            <span class="matchup-vs-badge">VS</span>
            <div class="matchup-side right ${aWin?'winner':''}">
              <span class="matchup-score">${ap!==undefined?ap:'—'}</span>
              <span class="matchup-name">${esc(S.parti[m.away]?.nome||'?')}</span>
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

/* ═══════════════════════════════════════════════════════
   RENDER ADMIN — con accordion
═══════════════════════════════════════════════════════ */
function toggleAdminSection(id) {
  const body   = document.getElementById('adm-body-' + id);
  const icon   = document.getElementById('adm-icon-' + id);
  if (!body) return;
  const isOpen = !body.classList.contains('closed');
  body.classList.toggle('closed', isOpen);
  if (icon) icon.classList.toggle('open', !isOpen);
}

/* ═══════════════════════════════════════════════════════
   RENDER SUPERADMIN — Database globale giocatori
═══════════════════════════════════════════════════════ */
function renderSuperadmin() {
  const el = document.getElementById('superadmin-content');
  if (!el) return;
  if (!S.isSuperadmin) { el.innerHTML = '<p style="color:var(--danger);padding:1rem">Accesso negato</p>'; return; }

  const nSquadre   = Object.keys(S.database.squadre).length;
  const nGiocatori = Object.keys(S.database.giocatori).length;

  el.innerHTML = `
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('gdb')">
        <h3>🌐 Database Globale Giocatori</h3>
        <span class="admin-toggle-icon open material-icons-round" id="adm-icon-gdb">expand_more</span>
      </div>
      <div class="admin-section-body" id="adm-body-gdb">
        <p class="admin-hint">Carica un CSV con colonne: Competizione, Squadra, Giocatore (le colonne extra vengono ignorate). Vale per <strong>tutte</strong> le leghe del sito.</p>
        <div style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin-bottom:.5rem">
          <input type="file" id="db-csv-input" accept=".csv" style="color:var(--text2);font-size:.85rem">
          <button class="btn-secondary" onclick="uploadDatabase()">
            <span class="material-icons-round">upload</span> Carica CSV globale
          </button>
        </div>
        ${nSquadre > 0
          ? `<p class="ok-text">✓ ${nSquadre} squadre, ${nGiocatori} giocatori (database globale)</p>`
          : `<p class="admin-hint">Nessun database globale ancora caricato</p>`}
      </div>
    </div>`;
}

function renderAdmin() {
  const el = document.getElementById('admin-content');
  if (!el) return;
  if (!S.isAdmin) { el.innerHTML = '<p style="color:var(--danger);padding:1rem">Accesso negato</p>'; return; }

  const nParti     = Object.keys(S.parti).length;
  const hasCalendar = S.calendario.length > 0;
  const usedRounds  = new Set(S.schList.map(s => s.round));
  const openScheds  = S.schList.filter(s => s.status !== 'completed');

  const nSquadre   = Object.keys(S.database.squadre).length;
  const nGiocatori = Object.keys(S.database.giocatori).length;
  const hasDB      = nSquadre > 0;
  const competizioni = hasDB
    ? [...new Set(Object.values(S.database.squadre).map(s => s.competizione).filter(Boolean))]
    : [];

  // Nel tab Admin di lega il database è in sola lettura: l'upload è nel tab Superadmin.
  const dbSection = `
    <!-- Database giocatori (stato, sola lettura) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('db')">
        <h3>🗃️ Database Giocatori</h3>
        <span class="admin-toggle-icon open material-icons-round" id="adm-icon-db">expand_more</span>
      </div>
      <div class="admin-section-body" id="adm-body-db">
        ${nSquadre > 0
          ? `<p class="ok-text">✓ ${nSquadre} squadre, ${nGiocatori} giocatori disponibili</p>`
          : `<p class="admin-hint">Il database globale non è ancora stato caricato dal superadmin.</p>`}
        <p class="admin-hint">Il database giocatori è gestito a livello di sito dal superadmin.</p>
      </div>
    </div>`;

  const sqOptsAdm = Object.entries(S.database.squadre)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome))
    .map(([id, s]) => `<option value="${esc(id)}">${esc(s.nome)}${s.competizione ? ' (' + esc(s.competizione) + ')' : ''}</option>`).join('');
  const fxAll = Object.entries(S.fixtures || {}).map(([id, f]) => ({ id, ...f })).sort((a, b) => (a.kickoff || 0) - (b.kickoff || 0));
  const fxListHtml = fxAll.length ? `<div class="result-form" style="margin-top:.5rem">${fxAll.map(f => `
    <div class="sch-history-row">
      <span>${esc(f.home)} vs ${esc(f.away)}</span>
      <span style="flex:1;color:var(--text3);font-size:.78rem">${esc(f.competizione || '')} · ${fmtDateFull(f.kickoff)}${f.status === 'finished' ? ` · ${f.homeGoals}-${f.awayGoals}` : ''}</span>
      <button class="btn-sm" onclick="removeFixture('${f.id}')">✕</button>
    </div>`).join('')}</div>` : '<p class="admin-hint">Nessuna partita ancora.</p>';

  const leagueSections = S.isAdmin ? `

    <!-- Partite europee (fixtures) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('fx')">
        <h3>🗓️ Partite (fixtures)</h3>
        <span class="admin-toggle-icon open material-icons-round" id="adm-icon-fx">expand_more</span>
      </div>
      <div class="admin-section-body" id="adm-body-fx">
        <p class="admin-hint">Aggiungi le partite delle squadre scelte dai partecipanti (poi importerai i risultati). Le prime 3 colonne del JSON import: home, away, homeSofaId, awaySofaId, kickoff, competizione.</p>
        <div class="form-row">
          <div class="form-group"><label>Casa</label>
            <select id="adm-fx-home" class="scelta-select"><option value="">— Casa —</option>${sqOptsAdm}</select></div>
          <div class="form-group"><label>Ospite</label>
            <select id="adm-fx-away" class="scelta-select"><option value="">— Ospite —</option>${sqOptsAdm}</select></div>
          <div class="form-group"><label>Calcio d'inizio</label>
            <input type="datetime-local" id="adm-fx-kick" style="color-scheme:dark"></div>
        </div>
        <div class="admin-actions"><button class="btn-secondary" onclick="saveFixture()"><span class="material-icons-round">add</span> Aggiungi partita</button></div>
        <div class="form-group" style="margin-top:.5rem">
          <label>📥 Importa partite (JSON)</label>
          <textarea id="adm-fx-json" class="inp-team" style="width:100%;min-height:60px;font-family:monospace;font-size:.75rem" placeholder='[{"home":"...","away":"...","homeSofaId":"...","awaySofaId":"...","kickoff":..,"competizione":"Champions League"}]'></textarea>
        </div>
        <div class="admin-actions"><button class="btn-secondary" onclick="importFixtures()"><span class="material-icons-round">download</span> Importa partite</button></div>
        ${fxListHtml}
      </div>
    </div>

    <!-- Partecipanti (chiusa di default) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('parti')">
        <h3>👥 Partecipanti (${nParti})</h3>
        <span class="admin-toggle-icon material-icons-round" id="adm-icon-parti">expand_more</span>
      </div>
      <div class="admin-section-body closed" id="adm-body-parti">
        <p class="admin-info">${Object.values(S.parti).map(p=>esc(p.nome)).join(', ') || '—'}</p>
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
        ` : `
          <p class="ok-text">✓ Calendario generato — ${S.calendario.length} giornate</p>
          <button class="btn-danger" onclick="resetCalendar()" style="margin-top:.5rem">
            <span class="material-icons-round" style="font-size:1rem;vertical-align:middle">delete</span> Azzera calendario
          </button>`}
      </div>
    </div>

    <!-- Deadline scelte stagionali (chiusa di default) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('scelta')">
        <h3>🏟️ Deadline scelte stagionali</h3>
        <span class="admin-toggle-icon material-icons-round" id="adm-icon-scelta">expand_more</span>
      </div>
      <div class="admin-section-body closed" id="adm-body-scelta">
        <p class="admin-hint">Entro questa data i partecipanti possono impostare o cambiare la scelta stagionale (squadra + giocatore). Dopo la scadenza si blocca. Se vuota, la scelta resta sempre aperta.</p>
        <div class="form-group">
          <label>Deadline</label>
          <input type="datetime-local" id="adm-scelta-deadline" style="color-scheme:dark" value="${toLocalDatetimeValue(S.legaInfo?.sceltaDeadline)}">
        </div>
        <div class="admin-actions">
          <button class="btn-primary" onclick="saveSceltaDeadline()">
            <span class="material-icons-round">save</span> Salva deadline
          </button>
          ${S.legaInfo?.sceltaDeadline ? `<button class="btn-danger" onclick="clearSceltaDeadline()">
            <span class="material-icons-round" style="font-size:1rem;vertical-align:middle">delete</span> Rimuovi
          </button>` : ''}
        </div>
        ${S.legaInfo?.sceltaDeadline
          ? `<p class="ok-text">Deadline attuale: ${fmtDateFull(S.legaInfo.sceltaDeadline)}</p>`
          : `<p class="admin-hint">Nessuna deadline impostata.</p>`}
      </div>
    </div>

    <!-- Crea Schedina (aperta) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('crea')">
        <h3>📋 Pubblica Nuova Schedina</h3>
        <span class="admin-toggle-icon open material-icons-round" id="adm-icon-crea">expand_more</span>
      </div>
      <div class="admin-section-body" id="adm-body-crea">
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
        </div>

        <div id="adm-matches-list">
          ${Array.from({length:10},(_,i) => `
            <div class="admin-match-row">
              <span class="match-num">${i+1}</span>
              ${hasDB ? `
                <select id="adm-comp-${i}" class="inp-comp-sel" onchange="onAdmCompChange(${i})">
                  <option value="">— Competizione —</option>
                  ${competizioni.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
                </select>
                <select id="adm-home-id-${i}" class="inp-team-sel" onchange="onAdmTeamChange(${i})">
                  <option value="">— Casa —</option>
                </select>
                <span style="color:var(--text3)">vs</span>
                <select id="adm-away-id-${i}" class="inp-team-sel">
                  <option value="">— Ospite —</option>
                </select>
              ` : `
                <input type="text" id="adm-home-${i}" placeholder="Casa" class="inp-team"
                       list="squadre-datalist" onblur="onTeamBlur(this,'adm-home-id-${i}')">
                <input type="hidden" id="adm-home-id-${i}">
                <span style="color:var(--text3)">vs</span>
                <input type="text" id="adm-away-${i}" placeholder="Ospite" class="inp-team"
                       list="squadre-datalist" onblur="onTeamBlur(this,'adm-away-id-${i}')">
                <input type="hidden" id="adm-away-id-${i}">
                <input type="text" id="adm-comp-${i}" placeholder="Competizione" class="inp-comp">
              `}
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
    </div>

    <!-- Risultati schedine aperte (chiuse di default) -->
    ${openScheds.length ? openScheds.map(s => `
      <div class="admin-section">
        <div class="admin-section-header" onclick="toggleAdminSection('res-${s.id}')">
          <h3>⚽ Risultati — Giornata ${s.round}</h3>
          <span class="admin-toggle-icon material-icons-round" id="adm-icon-res-${s.id}">expand_more</span>
        </div>
        <div class="admin-section-body closed" id="adm-body-res-${s.id}">
          ${buildResultForm(s.id)}
        </div>
      </div>`).join('') : ''}

    <!-- Storico (chiuso di default) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('storico')">
        <h3>📊 Storico Schedine</h3>
        <span class="admin-toggle-icon material-icons-round" id="adm-icon-storico">expand_more</span>
      </div>
      <div class="admin-section-body closed" id="adm-body-storico">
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
      </div>
    </div>` : '';

  el.innerHTML = dbSection + leagueSections;
}

function buildResultForm(schId) {
  const sch = S.schedine[schId];
  if (!sch) return '';
  const res = sch.risultati || {};

  return `<div class="result-form">
    ${(sch.info?.matches || []).map(m => {
      const r = res[m.id];
      // Giocatori disponibili per questo match
      const homeGioc = Object.entries(S.database.giocatori || {})
        .filter(([, g]) => m.homeId && g.squadraId === m.homeId);
      const awayGioc = Object.entries(S.database.giocatori || {})
        .filter(([, g]) => m.awayId && g.squadraId === m.awayId);
      const allGioc  = [...homeGioc, ...awayGioc];
      const savedScorers = r?.scorers || [];
      return `
        <div class="result-row" style="flex-direction:column;align-items:flex-start;gap:.3rem">
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;flex-wrap:wrap;gap:.5rem">
            <span class="res-teams">${esc(m.home)} vs ${esc(m.away)}</span>
            <div class="res-inputs">
              <input type="number" id="rh-${schId}-${m.id}" value="${r?.homeGoals ?? ''}"
                     min="0" max="20" class="inp-score" placeholder="0">
              <span style="color:var(--text3)">—</span>
              <input type="number" id="ra-${schId}-${m.id}" value="${r?.awayGoals ?? ''}"
                     min="0" max="20" class="inp-score" placeholder="0">
            </div>
          </div>
          ${allGioc.length > 0 ? `
          <div class="scorers-row">
            <label>Marcatori:</label>
            <select id="sc-${schId}-${m.id}" multiple class="inp-scorers">
              ${allGioc.map(([id, g]) =>
                `<option value="${esc(id)}" ${savedScorers.includes(id) ? 'selected' : ''}>${esc(g.nome)}</option>`
              ).join('')}
            </select>
          </div>` : ''}
        </div>`;
    }).join('')}
    <div class="form-group" style="margin-top:.6rem">
      <label>📥 Importa risultati da JSON (SofaScore)</label>
      <textarea id="import-json-${schId}" class="inp-team" style="width:100%;min-height:64px;font-family:monospace;font-size:.75rem"
        placeholder='Incolla il JSON dei risultati generato da SofaScore'></textarea>
    </div>
    <div class="admin-actions">
      <button class="btn-secondary" onclick="importResults('${schId}')">
        <span class="material-icons-round">download</span> Importa da JSON
      </button>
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
   UPLOAD DATABASE CSV
═══════════════════════════════════════════════════════ */
function toSlug(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '_');
}

// Parser CSV: gestisce campi tra virgolette (con "" interne) e separatore configurabile
function parseCsvLine(line, delim) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i+1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else {
      if (c === '"') q = true;
      else if (c === delim) { out.push(cur); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

// Parsing del CSV database: BOM + separatore automatico + colonne da header
// (Competizione, Squadra, IdSquadra, Giocatore, IdGiocatore, Ruolo). Retrocompatibile.
function parseDbCsv(rawText) {
  const squadre = {}, giocatori = {};
  const text = (rawText || '').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { squadre, giocatori };

  const header = lines[0];
  const counts = { ';': header.split(';').length, ',': header.split(',').length, '\t': header.split('\t').length };
  const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];

  const hnorm = s => (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').trim().toLowerCase().replace(/\s+/g,'');
  const cols = parseCsvLine(header, delim).map(hnorm);
  const findCol = names => { for (const n of names){ const i = cols.indexOf(n); if (i >= 0) return i; } return -1; };
  const iComp  = findCol(['competizione','competition']);
  const iSq    = findCol(['squadra','team']);
  const iSqId  = findCol(['idsquadra','squadraid','idteam','teamid']);
  const iGio   = findCol(['giocatore','player','nome']);
  const iGioId = findCol(['idgiocatore','giocatoreid','idplayer','playerid']);
  const iRuolo = findCol(['ruolo','role']);
  const useHeader = iSq >= 0 && iGio >= 0;

  for (const line of lines.slice(1)) {
    const parts = parseCsvLine(line, delim);
    const at = (i, fb) => ((i >= 0 ? parts[i] : (fb != null ? parts[fb] : '')) || '').trim();
    const competizione = useHeader ? at(iComp, 0) : (parts[0] || '').trim();
    const squadraNome  = useHeader ? at(iSq, 1)   : (parts[1] || '').trim();
    const squadraSofa  = useHeader ? at(iSqId)    : '';
    const giocNome     = useHeader ? at(iGio, 2)  : (parts[2] || '').trim();
    const giocSofa     = useHeader ? at(iGioId)   : '';
    const ruolo        = useHeader ? at(iRuolo, 3): (parts[3] || '').trim();

    if (!squadraNome) continue;
    const sqId = toSlug(squadraNome);
    if (!squadre[sqId]) {
      squadre[sqId] = { nome: squadraNome, competizione };
      if (squadraSofa) squadre[sqId].sofaId = squadraSofa;
    }
    if (giocNome) {
      const gioId = giocSofa || (toSlug(giocNome) + '_' + sqId);   // chiave = ID SofaScore se presente
      if (!giocatori[gioId]) {
        giocatori[gioId] = { nome: giocNome, squadraId: sqId, squadraNome, ruolo };
        if (giocSofa) giocatori[gioId].sofaId = giocSofa;
      }
    }
  }
  return { squadre, giocatori };
}

async function uploadDatabase() {
  if (!S.isSuperadmin) return toast('Solo il superadmin può caricare il database globale', 'err');
  const input = document.getElementById('db-csv-input');
  if (!input?.files?.length) return toast('Seleziona un file CSV', 'err');
  const file = input.files[0];

  const { squadre: squadreMap, giocatori: gioMap } = parseDbCsv(await file.text());
  const nSq  = Object.keys(squadreMap).length;
  const nGio = Object.keys(gioMap).length;

  if (!nSq) return toast('Nessuna squadra trovata nel CSV', 'err');

  loading(true);
  try {
    await db.ref('pronostici/database').set({
      squadre   : squadreMap,
      giocatori : gioMap
    });
    toast(`✅ ${nSq} squadre, ${nGio} giocatori caricati (globale)`, 'ok', 5000);
  } catch(e) {
    toast('Errore upload: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

/* ═══════════════════════════════════════════════════════
   AZIONI ADMIN
═══════════════════════════════════════════════════════ */
async function resetCalendar() {
  if (!confirm('Azzerare il calendario? Gli abbinamenti verranno eliminati.\nSchedine e punteggi già creati NON verranno toccati.')) return;
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/calendario`).remove();
    toast('Calendario azzerato', 'ok');
  } catch(e) {
    toast('Errore: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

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
  const bonusVal = document.getElementById('adm-bonus').value;

  if (!deadlineStr) return toast('Imposta la deadline', 'err');
  const deadline = new Date(deadlineStr).getTime();
  if (isNaN(deadline)) return toast('Deadline non valida', 'err');
  if (!bonusVal) return toast('Seleziona la partita bonus 🔥', 'err');
  if (S.schList.find(s => s.round === round)) return toast(`Giornata ${round} già creata`, 'err');

  const dbLoaded = Object.keys(S.database.squadre).length > 0;
  const matches = [];
  for (let i = 0; i < 10; i++) {
    const comp   = (document.getElementById(`adm-comp-${i}`)?.value || '').trim();
    const homeId = (document.getElementById(`adm-home-id-${i}`)?.value || '').trim() || null;
    const awayId = (document.getElementById(`adm-away-id-${i}`)?.value || '').trim() || null;
    const home   = dbLoaded
      ? (homeId ? S.database.squadre[homeId]?.nome || '' : '')
      : (document.getElementById(`adm-home-${i}`)?.value || '').trim();
    const away   = dbLoaded
      ? (awayId ? S.database.squadre[awayId]?.nome || '' : '')
      : (document.getElementById(`adm-away-${i}`)?.value || '').trim();
    if (!home || !away) return toast(`Partita ${i+1}: inserisci casa e ospite`, 'err');
    matches.push({
      id: `m${i}`,
      home, away,
      homeId, awayId,
      competition: comp || '',
      kickoff: null
    });
  }

  loading(true);
  try {
    const ref = db.ref(`pronostici/leghe/${S.user.legaId}/schedine`).push();
    await ref.set({
      info: {
        round, matches, bonusMatchId: bonusVal,
        deadline, ouThreshold: 2.5,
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
  if (!S.user?.legaId) return;
  const sch = S.schedine[schId];
  if (!sch) return;

  const risultati = {};
  for (const m of (sch.info?.matches || [])) {
    const hEl = document.getElementById(`rh-${schId}-${m.id}`);
    const aEl = document.getElementById(`ra-${schId}-${m.id}`);
    if (!hEl || !aEl) continue;
    const h = parseInt(hEl.value);
    const a = parseInt(aEl.value);
    if (isNaN(h) || isNaN(a)) { toast(`Punteggio mancante: ${m.home} vs ${m.away}`, 'err'); loading(false); return; }

    // Raccoglie marcatori
    const scorerSel = document.getElementById(`sc-${schId}-${m.id}`);
    const scorers   = scorerSel
      ? Array.from(scorerSel.selectedOptions).map(o => o.value)
      : [];

    risultati[m.id] = {
      homeGoals: h, awayGoals: a,
      result: h > a ? '1' : h < a ? '2' : 'X',
      gg: h > 0 && a > 0,
      totalGoals: h + a,
      scorers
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

// Import assistito: abbina le partite per ID squadra SofaScore e i marcatori per ID giocatore
async function importResults(schId) {
  if (!S.user?.legaId) return;
  const ta = document.getElementById('import-json-' + schId);
  let data;
  try { data = JSON.parse(ta?.value || ''); } catch(e) { return toast('JSON non valido', 'err'); }
  if (!Array.isArray(data)) return toast('Il JSON deve essere un array di partite', 'err');

  const sch = S.schedine[schId];
  const matches = sch?.info?.matches || [];
  const risultati = { ...(sch?.risultati || {}) };
  let applied = 0; const nonAbb = [];

  for (const m of matches) {
    const hSofa = S.database.squadre[m.homeId]?.sofaId;
    const aSofa = S.database.squadre[m.awayId]?.sofaId;
    const e = data.find(x => hSofa && aSofa &&
      String(x.homeSofaId) === String(hSofa) && String(x.awaySofaId) === String(aSofa));
    if (!e) { nonAbb.push(`${m.home}-${m.away}`); continue; }
    const h = Number(e.homeGoals), a = Number(e.awayGoals);
    if (isNaN(h) || isNaN(a)) { nonAbb.push(`${m.home}-${m.away}`); continue; }
    // marcatori: tieni solo gli ID presenti nel DB (chiave = ID SofaScore)
    const scorers = (e.scorers || []).map(String).filter(id => S.database.giocatori[id]);
    risultati[m.id] = {
      homeGoals: h, awayGoals: a,
      result: h > a ? '1' : h < a ? '2' : 'X',
      gg: h > 0 && a > 0, totalGoals: h + a, scorers
    };
    applied++;
  }

  if (!applied) return toast('Nessuna partita abbinata — verifica gli ID squadra nel DB', 'err', 6000);
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/schedine/${schId}/risultati`).set(risultati);
    toast(`✅ ${applied}/${matches.length} risultati importati${nonAbb.length ? ` · non abbinate: ${nonAbb.join(', ')}` : ''}`, 'ok', 7000);
  } catch(e) {
    toast('Errore import: ' + e.message, 'err');
  } finally {
    loading(false);
  }
}

// ── Admin: gestione partite europee (fixtures) ──
async function saveFixture() {
  if (!S.isAdmin) return;
  const homeId = document.getElementById('adm-fx-home')?.value;
  const awayId = document.getElementById('adm-fx-away')?.value;
  const kick   = document.getElementById('adm-fx-kick')?.value;
  if (!homeId || !awayId) return toast('Scegli le due squadre', 'err');
  if (homeId === awayId)  return toast('Le squadre devono essere diverse', 'err');
  if (!kick)              return toast('Imposta data e ora', 'err');
  const home = S.database.squadre[homeId], away = S.database.squadre[awayId];
  const fx = {
    home: home.nome, away: away.nome,
    homeSofaId: home.sofaId || null, awaySofaId: away.sofaId || null,
    competizione: home.competizione || '',
    kickoff: new Date(kick).getTime(),
    status: 'scheduled'
  };
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`).push(fx);
    toast('Partita aggiunta', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function importFixtures() {
  if (!S.isAdmin) return;
  const ta = document.getElementById('adm-fx-json');
  let data;
  try { data = JSON.parse(ta?.value || ''); } catch(e) { return toast('JSON non valido', 'err'); }
  if (!Array.isArray(data)) return toast('Il JSON deve essere un array di partite', 'err');
  const base = db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`);
  const updates = {}; let n = 0;
  for (const f of data) {
    if (!f.homeSofaId || !f.awaySofaId) continue;
    const key = f.eventId ? String(f.eventId) : base.push().key;
    updates[key] = {
      home: f.home || '', away: f.away || '',
      homeSofaId: String(f.homeSofaId), awaySofaId: String(f.awaySofaId),
      competizione: f.competizione || '',
      kickoff: typeof f.kickoff === 'number' ? f.kickoff : new Date(f.kickoff).getTime(),
      status: 'scheduled'
    };
    n++;
  }
  if (!n) return toast('Nessuna partita valida nel JSON', 'err');
  loading(true);
  try { await base.update(updates); toast(`✅ ${n} partite importate`, 'ok'); }
  catch(e) { toast('Errore import: ' + e.message, 'err'); } finally { loading(false); }
}

async function removeFixture(id) {
  if (!S.isAdmin) return;
  if (!confirm('Rimuovere questa partita? (elimina anche i pronostici associati)')) return;
  loading(true);
  try { await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${id}`).remove(); toast('Partita rimossa', 'ok'); }
  catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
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
function predLabel(type, thr) {
  const t = thr || 2.5;
  const map = { '1':'1','X':'X','2':'2','GG':'GG','NG':'NG','U':`U${t}`,'O':`O${t}`,'1X':'1X','X2':'X2','12':'12' };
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
  return s === 'open' ? 'Aperta' : s === 'completed' ? 'Completata' : s || '?';
}

function fmtDateShort(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('it-IT', { day:'2-digit', month:'2-digit' });
}

function fmtDateFull(ts) {
  if (!ts || isNaN(Number(ts))) return '—';
  return new Date(Number(ts)).toLocaleString('it-IT', {
    day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'
  });
}

function emptyState(icon, text) {
  return `<div class="empty-state">
    <span class="material-icons-round">${icon}</span>
    <p>${text}</p>
  </div>`;
}

function esc(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g,'&amp;')
    .replace(/</g,'&lt;')
    .replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;')
    .replace(/'/g,'&#39;');
}

function v(id) { return (document.getElementById(id)?.value || '').trim(); }

function toast(msg, type, duration) {
  if (type === undefined) type = 'info';
  if (duration === undefined) duration = 3500;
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
