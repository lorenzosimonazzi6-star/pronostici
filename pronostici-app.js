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

// Punteggi box "La mia squadra" (partita della squadra europea scelta)
const PTS_BOX_ESATTO   = 8;  // risultato esatto
const PTS_BOX_TRICOMBO = 5;  // tricombo: 1X2 + GG/NG + Over/Under 2.5 (tutto giusto)
const PTS_BOX_SCORER   = 3;  // marcatore libero della partita
const PTS_BOX_SECCO    = 2;  // pronostico secco 1X2
const PTS_BOMBER       = 3;  // gol del bomber stagionale (per match, cap +3)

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
  isAdmin   : false,
  isSuperadmin : false,
  superadminUid: null,
  tab       : 'schedina',
  database        : { squadre: {}, giocatori: {} },
  scelteStagionali: {},
  miaScelta       : null,
  myLeghe         : [],    // leghe a cui l'utente partecipa: [{id, nome}]
  fixtures        : {},    // partite europee: { $id: {homeSofaId,awaySofaId,home,away,kickoff,competizione,status,homeGoals,awayGoals,scorers} }
  bomberPoints    : {},    // punti bomber per utente: { $uid: n } (importati)
  pointsAdjust    : {}     // rettifiche punti manuali dell'admin: { $uid: n } (anche negativi)
};

// Draft locale del box "La mia squadra" (inizializzato dal pronostico salvato per la partita)
let draftBox = { fixtureId: null, secco: null, triEsito: null, triGgng: null, triOu: null, esattoH: '', esattoA: '', marcatore: null };

// Selezione corrente nel pannello admin "Gestione partecipanti"
let admSel = { user: null, fx: null };
// Selezione corrente per l'inserimento manuale dei risultati
let admRes = { comp: '', giornata: '', fx: null, scorerGoals: {} };
// Stato aperto/chiuso delle sezioni admin (persistito tra i re-render)
let admOpen = { db: true, fx: true, gdb: true };

let _booting       = false;   // guard contro double-boot
let _legaListeners = [];      // refs con .on() attivo — per cleanup in exitLega
let _globalListeners = [];    // listener globali (superadmin + database globale)
let _globalAttached  = false;
let _sceltaTimer     = null;  // interval del countdown scelta stagionale
let sceltaBomberId   = null;  // bomber selezionato nella ricerca (tab Profilo)
let miaSelFx         = null;  // partita selezionata da pronosticare (tab La mia squadra)
let statGiornata     = '';    // filtro giornata nella tab Statistiche ('' = tutte)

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

// Carica l'elenco delle leghe dell'utente (per lo switch rapido dal Profilo)
async function loadMyLeghe() {
  try {
    const [legheSnap, nomiSnap] = await Promise.all([
      db.ref(`pronostici/users/${uid}/leghe`).once('value'),
      db.ref('pronostici/legheNomi').once('value')
    ]);
    const ids = legheSnap.exists() ? Object.keys(legheSnap.val()) : [];
    const nomi = nomiSnap.val() || {};
    S.myLeghe = ids.map(id => ({ id, nome: nomi[id] || id }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
    if (S.tab === 'profilo') renderProfilo();
  } catch(e) { /* silenzioso */ }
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
    // Copia il calendario partite globale (caricato dal superadmin): uguale per tutte le leghe.
    try {
      const gfx = (await db.ref('pronostici/fixtures').once('value')).val();
      if (gfx) setObj.fixtures = gfx;
    } catch(e) { /* nessun calendario globale disponibile */ }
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
  const raw = [];
  snap.forEach(child => {
    if (child.val().toLowerCase().includes(q)) raw.push({ id: child.key, nome: child.val() });
  });

  // Scarta le voci "orfane": nome presente in legheNomi ma lega non più esistente.
  const checked = await Promise.all(raw.map(async m => {
    try { return (await db.ref(`pronostici/leghe/${m.id}/info`).once('value')).exists() ? m : null; }
    catch(e) { return null; }
  }));
  const matches = checked.filter(Boolean);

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
  S.legaInfo = null; S.parti = {}; S.fixtures = {}; S.bomberPoints = {};
  S.isAdmin = false; S.tab = 'schedina';
  // S.database, S.isSuperadmin, S.superadminUid restano: sono globali (non per-lega)
  S.scelteStagionali = {}; S.miaScelta = null;
  draftBox = { fixtureId: null, secco: null, triEsito: null, triGgng: null, triOu: null, esattoH: '', esattoA: '', marcatore: null };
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
    if (S.tab === 'admin')       renderAdmin();
    if (superadminOverlayOpen()) renderSuperadmin();
    if (S.tab === 'profilo')     renderProfilo();
    if (S.tab === 'schedina')    renderMiaSquadra();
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
  loadMyLeghe();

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
    if (S.tab === 'classifica')   renderClassifica();
    if (S.tab === 'statistiche')  renderStatistiche();
    if (S.tab === 'admin')        renderAdmin();
  });

  // ── Fixtures (partite europee) ──
  _on(`pronostici/leghe/${legaId}/fixtures`, snap => {
    S.fixtures = snap.val() || {};
    if (S.tab === 'schedina')     renderMiaSquadra();
    if (S.tab === 'classifica')   renderClassifica();
    if (S.tab === 'statistiche')  renderStatistiche();
    if (S.tab === 'admin')        renderAdmin();
  });

  // ── Punti bomber (importati) ──
  _on(`pronostici/leghe/${legaId}/bomberPoints`, snap => {
    S.bomberPoints = snap.val() || {};
    if (S.tab === 'classifica') renderClassifica();
  });

  // ── Rettifiche punti manuali (admin) ──
  _on(`pronostici/leghe/${legaId}/pointsAdjust`, snap => {
    S.pointsAdjust = snap.val() || {};
    if (S.tab === 'classifica') renderClassifica();
  });

  // ── Database squadre/giocatori: ora è GLOBALE (vedi attachGlobalListeners) ──

  // ── Scelte stagionali ──
  _on(`pronostici/leghe/${legaId}/scelteStagionali`, snap => {
    S.scelteStagionali = snap.val() || {};
    S.miaScelta = S.scelteStagionali[uid] || null;
    if (S.tab === 'schedina')     renderMiaSquadra();
    if (S.tab === 'profilo')      renderProfilo();
    if (S.tab === 'statistiche')  renderStatistiche();
  });

  showTab(S.tab);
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

  if (tab === 'schedina')    renderMiaSquadra();
  if (tab === 'classifica')  renderClassifica();
  if (tab === 'statistiche') renderStatistiche();
  if (tab === 'admin')       renderAdmin();
  if (tab === 'profilo')     renderProfilo();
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

const OU_LABEL = { O25: 'Over 2.5', U25: 'Under 2.5' };

function boxPredLabel(p) {
  if (!p) return '—';
  const out = [];
  if (p.secco) out.push('Secco ' + p.secco);
  if (p.triEsito && p.triGgng && p.triOu)
    out.push(`Tri ${p.triEsito}+${p.triGgng}+${p.triOu === 'O25' ? 'O2.5' : 'U2.5'}`);
  if (p.esattoH != null && p.esattoA != null) out.push(p.esattoH + '-' + p.esattoA);
  if (p.marcatore) out.push('⚽ ' + (S.database.giocatori?.[p.marcatore]?.nome || p.marcatore));
  return out.join(' · ') || '—';
}

// Numero di gol segnati da un giocatore in una partita: conta le occorrenze
// del suo id in scorers (la sync inserisce un elemento per ogni gol → una
// tripletta compare 3 volte). Retro-compatibile coi vecchi dati (1 occorrenza).
function goalsInFixture(f, playerId) {
  if (!playerId) return 0;
  return (f.scorers || []).filter(id => String(id) === String(playerId)).length;
}

// Punti del box "La mia squadra" per una partita finita. Le 4 sezioni sono
// indipendenti e i punti si sommano:
//  secco 1X2 (+2) · tricombo 1X2+GG/NG+O/U2.5 (+5) · risultato esatto (+8) ·
//  marcatore (+3 per OGNI gol del giocatore scelto: tripletta = +9)
function computeFixturePoints(f, p) {
  if (!p || f.status !== 'finished') return 0;
  const res = { homeGoals: f.homeGoals, awayGoals: f.awayGoals };
  let pts = 0;
  if (p.secco && checkPred(p.secco, res)) pts += PTS_BOX_SECCO;
  if (p.triEsito && p.triGgng && p.triOu
      && checkPred(p.triEsito, res) && checkPred(p.triGgng, res) && checkPred(p.triOu, res)) pts += PTS_BOX_TRICOMBO;
  if (p.esattoH != null && p.esattoA != null && Number(p.esattoH) === f.homeGoals && Number(p.esattoA) === f.awayGoals) pts += PTS_BOX_ESATTO;
  if (p.marcatore) pts += PTS_BOX_SCORER * goalsInFixture(f, p.marcatore);
  return pts;
}

// Deadline della singola giornata (n = 1..8), impostata dall'admin.
function giornataDeadlineTs(n) { return S.legaInfo?.giornate?.[n]?.deadline || null; }
// Deadline entro cui pronosticare una partita:
//  1) la deadline "di settimana" cotta nella partita (prima partita della settimana), se presente;
//  2) altrimenti la deadline della sua giornata impostata dall'admin;
//  3) altrimenti la vecchia deadline unica; 4) altrimenti il calcio d'inizio.
function boxDeadline(f) {
  return f?.deadline
    || (f?.giornata != null ? giornataDeadlineTs(f.giornata) : null)
    || S.legaInfo?.giornataDeadline || f?.kickoff || 0;
}
function boxEditable(f) { return !!f && f.status !== 'finished' && Date.now() < boxDeadline(f); }

function renderMiaSquadra() {
  const el = document.getElementById('schedina-content');
  if (!el) return;
  if (!S.miaScelta) {
    el.innerHTML = emptyState('sports_soccer', 'Scegli prima la tua squadra e il bomber dal tab Profilo');
    return;
  }
  const now = Date.now();
  const fx = myFixtures();
  // Partite pronosticabili (deadline non ancora passata): l'utente può compilare
  // anche le giornate successive in anticipo. Le partite passate/finite vanno nello storico.
  const past = fx.filter(f => f.status === 'finished' || (f.kickoff || 0) <= now).sort((a, b) => (b.kickoff || 0) - (a.kickoff || 0));
  const predictable = fx.filter(f => boxEditable(f));   // già ordinate per calcio d'inizio
  if (!predictable.some(f => f.id === miaSelFx)) miaSelFx = predictable[0]?.id || null;
  const selFx = predictable.find(f => f.id === miaSelFx) || null;

  const gd = selFx ? boxDeadline(selFx) : null;
  let html = `<div class="sch-header">
    <div class="sch-meta">
      <span class="badge-round">⚽ ${esc(S.miaScelta.squadraNome)}</span>
      <span class="badge-round">🎯 ${esc(S.miaScelta.giocatoreName)}</span>
      ${selFx?.giornata != null ? `<span class="badge-round">📅 ${selFx.giornata}ª giornata</span>` : ''}
    </div>
    ${gd ? `<p style="font-size:.8rem;color:var(--text3);margin-top:.35rem">⏰ Pronostici modificabili fino a <strong>${fmtDateFull(gd)}</strong></p>` : ''}
  </div>`;

  if (selFx) {
    if (predictable.length > 1) {
      html += `<div class="sch-fx-filter">
        <label>Giornata da pronosticare</label>
        <select class="scelta-select" onchange="selectMiaFx(this.value)">
          ${predictable.map(f => {
            const done = f.preds?.[uid] ? ' ✓' : '';
            const g = f.giornata != null ? `${f.giornata}ª giornata — ` : '';
            return `<option value="${esc(f.id)}" ${f.id === miaSelFx ? 'selected' : ''}>${g}${esc(f.home)} vs ${esc(f.away)}${done}</option>`;
          }).join('')}
        </select>
      </div>`;
    }
    html += buildBoxPrediction(selFx);
  } else {
    html += `<div class="scelta-banner scelta-banner-cta"><span class="material-icons-round">event_busy</span><span>Nessuna partita aperta al pronostico. Le prossime giornate compariranno qui appena disponibili.</span></div>`;
  }

  if (past.length) {
    html += `<div class="classifica-block"><div class="classifica-block-header">
      <span class="material-icons-round">history</span><h3>Le tue partite</h3></div>
      <div class="result-form">${past.map(f => {
        const pts = computeFixturePoints(f, f.preds?.[uid]);
        return `<div class="sch-history-row">
          <span>${esc(f.home)} vs ${esc(f.away)}</span>
          <span>${f.status === 'finished' ? `${f.homeGoals}—${f.awayGoals}` : '—'}</span>
          <span style="flex:1;color:var(--text3);font-size:.8rem">${f.preds?.[uid] ? 'Tuo: ' + esc(boxPredLabel(f.preds[uid])) : 'non pronosticato'}</span>
          ${f.status === 'finished' && f.preds?.[uid] ? `<span class="pts-badge">+${pts} pt</span>` : ''}
        </div>`;
      }).join('')}</div></div>`;
  }
  el.innerHTML = html;
  refreshBoxMarc();   // popola la lista tappabile del marcatore (compatibile iOS)
}

// Cambia la partita selezionata da pronosticare (selettore giornate)
function selectMiaFx(id) { miaSelFx = id; renderMiaSquadra(); }

// Lista tappabile del marcatore (evita i problemi dei <select> su iOS Safari)
function refreshBoxMarc() {
  const box = document.getElementById('box-marc-results');
  if (!box) return;
  const f = S.fixtures[draftBox.fixtureId];
  if (!f) { box.innerHTML = ''; return; }
  const players = [...playersOfSofaTeam(f.homeSofaId), ...playersOfSofaTeam(f.awaySofaId)];
  const q = _normBomber(document.getElementById('box-marc-search')?.value || '').trim();
  const list = players.filter(([, g]) => !q || _normBomber(g.nome).includes(q));

  const chip = document.getElementById('box-marc-selected');
  if (chip) {
    const g = draftBox.marcatore ? players.find(([id]) => id === draftBox.marcatore)?.[1] : null;
    if (g) {
      chip.style.display = '';
      chip.innerHTML = `<span class="material-icons-round">sports_soccer</span>
        <span class="gio-sel-name"><strong>${esc(g.nome)}</strong>
        <span class="gio-meta">${esc(g.squadraNome || '')}${g.ruolo ? ' · ' + esc(g.ruolo) : ''}</span></span>`;
    } else { chip.style.display = 'none'; chip.innerHTML = ''; }
  }

  const noneCls = 'gio-row gio-row-none' + (!draftBox.marcatore ? ' selected' : '');
  const none = `<button type="button" class="${noneCls}" onclick="selectBoxMarc('')">
      <span class="gio-name">— Nessun marcatore —</span></button>`;
  const rows = list.map(([id, g]) => {
    const cls = 'gio-row' + (draftBox.marcatore === id ? ' selected' : '');
    return `<button type="button" class="${cls}" onclick="selectBoxMarc('${esc(id)}')">
        <span class="gio-name">${esc(g.nome)}</span>
        <span class="gio-meta">${esc(g.squadraNome || '')}${g.ruolo ? ' · ' + esc(g.ruolo) : ''}</span>
      </button>`;
  }).join('');
  box.innerHTML = none + (rows || `<div class="gio-empty">Nessun giocatore trovato</div>`);
}

function selectBoxMarc(id) {
  draftBox.marcatore = id || null;
  refreshBoxMarc();
}

// Inizializza il draft locale dai valori salvati della partita corrente (una volta per partita)
function ensureBoxDraft(f) {
  if (draftBox.fixtureId === f.id) return;
  const p = f.preds?.[uid] || {};
  draftBox = {
    fixtureId : f.id,
    secco     : p.secco || null,
    triEsito  : p.triEsito || null,
    triGgng   : p.triGgng || null,
    triOu     : p.triOu || null,
    esattoH   : p.esattoH ?? '',
    esattoA   : p.esattoA ?? '',
    marcatore : p.marcatore || null
  };
}

function buildBoxPrediction(f) {
  ensureBoxDraft(f);
  const editable   = boxEditable(f);
  const allPlayers = [...playersOfSofaTeam(f.homeSofaId), ...playersOfSofaTeam(f.awaySofaId)];
  const saved      = f.preds?.[uid];

  const head = `<h3>${esc(f.home)} vs ${esc(f.away)}</h3>
    <p style="font-size:.85rem;color:var(--text2)">${esc(f.competizione || '')} · ⏰ ${fmtDateFull(f.kickoff)}</p>`;

  // Deadline passata (o partita iniziata): sola lettura del pronostico salvato.
  if (!editable) {
    return `<div class="combo-card">${head}
      <p style="font-size:.9rem">${saved
        ? `🔒 Pronostico (bloccato): <strong>${esc(boxPredLabel(saved))}</strong>`
        : '⏰ Deadline scaduta — nessun pronostico inviato'}</p>
    </div>`;
  }

  const btn = active => `pred-btn ${active ? 'selected' : ''}`;

  return `<div class="combo-card">${head}

    <div class="combo-group box-sec">
      <label>1️⃣ Pronostico secco <span class="pts-tag">+2</span></label>
      <div class="pred-buttons">${['1','X','2'].map(s =>
        `<button class="${btn(draftBox.secco === s)} S" onclick="boxSetSecco('${s}')">${s}</button>`).join('')}</div>
    </div>

    <div class="combo-group box-sec">
      <label>🎯 Tricombo <span class="pts-tag">+5</span> <span style="color:var(--text3);font-weight:400">— esito + GG/NG + Over/Under 2.5 (tutto giusto)</span></label>
      <div class="box-sub">
        <span class="box-sub-label">Esito</span>
        <div class="pred-buttons">${['1','X','2'].map(s =>
          `<button class="${btn(draftBox.triEsito === s)} S" onclick="boxSetTri('esito','${s}')">${s}</button>`).join('')}</div>
      </div>
      <div class="box-sub">
        <span class="box-sub-label">Gol</span>
        <div class="pred-buttons">${['GG','NG'].map(s =>
          `<button class="${btn(draftBox.triGgng === s)} SP" onclick="boxSetTri('ggng','${s}')">${s}</button>`).join('')}</div>
      </div>
      <div class="box-sub">
        <span class="box-sub-label">Linea</span>
        <div class="pred-buttons">${[['O25','Over 2.5'],['U25','Under 2.5']].map(([v,lab]) =>
          `<button class="${btn(draftBox.triOu === v)} SP" onclick="boxSetTri('ou','${v}')">${lab}</button>`).join('')}</div>
      </div>
    </div>

    <div class="combo-group box-sec">
      <label>🎯 Risultato esatto <span class="pts-tag">+8</span></label>
      <div class="combo-score-inputs">
        <input type="number" min="0" max="20" placeholder="0" value="${draftBox.esattoH}" oninput="draftBox.esattoH=this.value">
        <span style="color:var(--text3)">—</span>
        <input type="number" min="0" max="20" placeholder="0" value="${draftBox.esattoA}" oninput="draftBox.esattoA=this.value">
      </div>
    </div>

    ${allPlayers.length ? `<div class="combo-group box-sec">
      <label>⚽ Marcatore <span class="pts-tag">+3 / gol</span></label>
      <input type="text" id="box-marc-search" class="scelta-select" style="margin-bottom:.5rem"
             placeholder="🔎 Cerca un marcatore…" oninput="refreshBoxMarc()"
             autocomplete="off" autocapitalize="off" spellcheck="false">
      <div id="box-marc-selected" class="gio-selected" style="display:none"></div>
      <div id="box-marc-results" class="gio-results"></div>
    </div>` : ''}

    <div style="margin-top:.75rem;display:flex;align-items:center;gap:.6rem;flex-wrap:wrap">
      <button class="btn-primary" onclick="saveBox('${f.id}')"><span class="material-icons-round">save</span> ${saved ? 'Aggiorna pronostico' : 'Salva pronostico'}</button>
      ${saved ? `<span class="ok-text" style="font-size:.8rem">✓ Salvato: ${esc(boxPredLabel(saved))}</span>` : ''}
    </div>
  </div>`;
}

// Il draft è già inizializzato per la partita corrente in buildBoxPrediction.
function boxSetSecco(s) {
  draftBox.secco = (draftBox.secco === s) ? null : s;
  renderMiaSquadra();
}
function boxSetTri(part, v) {
  const key = part === 'esito' ? 'triEsito' : part === 'ggng' ? 'triGgng' : 'triOu';
  draftBox[key] = (draftBox[key] === v) ? null : v;
  renderMiaSquadra();
}

async function saveBox(fixtureId) {
  if (!S.user?.legaId) return;
  const f = S.fixtures[fixtureId];
  if (!f) return;
  if (!boxEditable(f)) return toast('Deadline scaduta — non più modificabile', 'err');

  const hasSecco = !!draftBox.secco;
  const hasTri   = !!(draftBox.triEsito && draftBox.triGgng && draftBox.triOu);
  const triPartial = !hasTri && (draftBox.triEsito || draftBox.triGgng || draftBox.triOu);
  // Risultato esatto: basta compilare UN campo; l'altro lasciato vuoto vale 0.
  const filled = v => v !== '' && v != null;
  const hasEsatto = filled(draftBox.esattoH) || filled(draftBox.esattoA);
  const numOr0 = v => { const n = Number(v); return (v === '' || v == null || isNaN(n)) ? 0 : n; };
  const hasMarc  = !!draftBox.marcatore;
  if (!hasSecco && !hasTri && !hasEsatto && !hasMarc)
    return toast('Compila almeno una sezione', 'err');
  if (triPartial && !confirm('Il tricombo è incompleto (servono esito + GG/NG + Over/Under per fare punti). Salvare comunque?')) return;

  loading(true);
  try {
    const pred = {
      secco     : draftBox.secco || null,
      triEsito  : draftBox.triEsito || null,
      triGgng   : draftBox.triGgng || null,
      triOu     : draftBox.triOu || null,
      esattoH   : hasEsatto ? numOr0(draftBox.esattoH) : null,
      esattoA   : hasEsatto ? numOr0(draftBox.esattoA) : null,
      marcatore : draftBox.marcatore || null,
      updatedAt : Date.now()
    };
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${fixtureId}/preds/${uid}`).set(pred);
    // Riallinea il draft al salvato (resta modificabile fino alla deadline)
    draftBox.fixtureId = null;
    toast('Pronostico salvato!', 'ok');
  } catch(e) {
    toast('Errore salvataggio: ' + e.message, 'err');
  } finally {
    loading(false);
  }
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

  // Le mie leghe — switch rapido
  if (S.myLeghe.length) {
    html += `<div class="scelta-banner">
      <h3>🏆 Le tue leghe</h3>
      <div class="mie-leghe-list">
        ${S.myLeghe.map(l => {
          const cur = l.id === S.user.legaId;
          return `<div class="mie-lega-row ${cur ? 'current' : ''}">
            <span class="mie-lega-nome">${esc(l.nome)}${cur ? ' <span class="you-badge">Attuale</span>' : ''}</span>
            ${cur ? '' : `<button class="btn-sm" onclick="rientraLega('${esc(l.id)}')">Entra</button>`}
          </div>`;
        }).join('')}
      </div>
      <button class="btn-sm" style="margin-top:.6rem" onclick="exitLega()"><span class="material-icons-round" style="font-size:1rem;vertical-align:middle">add</span> Crea o unisciti a un'altra lega</button>
    </div>`;
  }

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

  sceltaBomberId = null;   // reset selezione bomber a ogni render del blocco di scelta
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
        <input type="text" id="scelta-gio-search" class="scelta-select" style="margin-bottom:.5rem"
               placeholder="🔎 Cerca il tuo bomber per nome…" oninput="refreshSceltaGiocatori()"
               autocomplete="off" autocapitalize="off" spellcheck="false">
        <div id="scelta-gio-selected" class="gio-selected" style="display:none"></div>
        <div id="scelta-gio-results" class="gio-results"></div>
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
const _normBomber = s => (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase()
  .replace(/ð/g,'d').replace(/þ/g,'th').replace(/ø/g,'o').replace(/ł/g,'l')
  .replace(/æ/g,'ae').replace(/œ/g,'oe').replace(/ı/g,'i').replace(/ß/g,'ss');

function refreshSceltaGiocatori() {
  const bcomp  = document.getElementById('scelta-bcomp')?.value || '';
  const fsq    = document.getElementById('scelta-fsquadra')?.value || '';
  const fruolo = document.getElementById('scelta-fruolo')?.value || '';
  const box    = document.getElementById('scelta-gio-results');
  if (!box) return;
  const q = _normBomber(document.getElementById('scelta-gio-search')?.value || '').trim();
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
    .filter(([, g]) => !q || _normBomber(g.nome).includes(q))
    .sort((a, b) => {
      // A parità, chi inizia con la query viene prima
      if (q) {
        const as = _normBomber(a[1].nome).startsWith(q), bs = _normBomber(b[1].nome).startsWith(q);
        if (as !== bs) return as ? -1 : 1;
      }
      return a[1].nome.localeCompare(b[1].nome);
    });

  const total = giocatori.length;
  // Senza ricerca né filtro squadra, non riversare migliaia di righe: invita a cercare
  if (!q && !fsq && total > 60) {
    box.innerHTML = `<div class="gio-empty"><span class="material-icons-round">search</span>${total} giocatori — scrivi un nome o filtra per competizione/squadra/ruolo</div>`;
    return;
  }
  if (!total) {
    box.innerHTML = `<div class="gio-empty">Nessun giocatore trovato</div>`;
    return;
  }
  const CAP = 60;
  const shown = giocatori.slice(0, CAP);
  box.innerHTML = shown.map(([id, g]) => {
    const t   = taken.players.has(id);
    const cls = 'gio-row' + (sceltaBomberId === id ? ' selected' : '') + (t ? ' disabled' : '');
    return `<button type="button" class="${cls}" ${t ? 'disabled' : ''} onclick="selectBomber('${esc(id)}')">
        <span class="gio-name">${esc(g.nome)}</span>
        <span class="gio-meta">${esc(g.squadraNome || '')}${g.ruolo ? ' · ' + esc(g.ruolo) : ''}${t ? ' · già scelto' : ''}</span>
      </button>`;
  }).join('');
  if (total > shown.length) {
    box.innerHTML += `<div class="gio-empty">…e altri ${total - shown.length}. Affina la ricerca per trovarlo.</div>`;
  }
}

// Seleziona il bomber dalla lista di ricerca
function selectBomber(id) {
  const g = S.database.giocatori?.[id];
  if (!g) return;
  sceltaBomberId = id;
  const chip = document.getElementById('scelta-gio-selected');
  if (chip) {
    chip.style.display = '';
    chip.innerHTML = `<span class="material-icons-round">check_circle</span>
      <span class="gio-sel-name"><strong>${esc(g.nome)}</strong>
      <span class="gio-meta">${esc(g.squadraNome || '')}${g.ruolo ? ' · ' + esc(g.ruolo) : ''}</span></span>`;
  }
  refreshSceltaGiocatori();   // riflette l'evidenziazione della riga selezionata
}

async function salvaSceltaStagionale() {
  if (!S.user?.legaId) return;
  if (sceltaScaduta()) return toast('Deadline scaduta — la scelta stagionale non è più modificabile', 'err', 5000);
  const squadraId   = document.getElementById('scelta-squadra')?.value;
  const giocatoreId = sceltaBomberId;
  if (!squadraId)   return toast('Seleziona una squadra', 'err');
  if (!giocatoreId) return toast('Cerca e seleziona il tuo bomber', 'err');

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
   PUNTEGGIO UTENTE — fonte unica condivisa
   Classifica e Statistiche usano QUESTA funzione, così non
   possono più divergere. Ritorna il totale + il dettaglio.
═══════════════════════════════════════════════════════ */
function computeUserScore(pid) {
  const sc = S.scelteStagionali?.[pid];
  const bomberId = sc?.giocatoreId || null;
  // Squadra attualmente scelta dall'utente: i punti dei PRONOSTICI contano solo
  // per le SUE partite. Un pronostico su una partita di una squadra poi
  // abbandonata (cambio squadra) non fa piu' punti.
  const teamSofa = sc?.squadraId ? (S.database.squadre?.[sc.squadraId]?.sofaId ?? null) : null;
  const perG = {};              // giornata -> punti (pronostici + bomber)
  const details = [];           // partite che danno punti: { id, f, mp, bp, hasPred }
  let matchPts = 0, bomberPts = 0;
  for (const [id, f] of Object.entries(S.fixtures || {})) {
    if (f.status !== 'finished') continue;
    const isTeamFx = teamSofa != null &&
      (String(f.homeSofaId) === String(teamSofa) || String(f.awaySofaId) === String(teamSofa));
    const p  = f.preds?.[pid];
    const mp = (isTeamFx && p) ? computeFixturePoints(f, p) : 0;   // solo partite della squadra attuale
    // Bomber: +3 per ogni partita in cui il bomber stagionale ha segnato (cap per
    // match), indipendente dalla squadra scelta (il bomber e' un giocatore libero).
    const bp = (bomberId && (f.scorers || []).includes(bomberId)) ? PTS_BOMBER : 0;
    if (mp || bp) details.push({ id, f: { id, ...f }, mp, bp, hasPred: isTeamFx && !!p });
    matchPts += mp; bomberPts += bp;
    if (f.giornata != null) perG[f.giornata] = (perG[f.giornata] || 0) + mp + bp;
  }
  const adjust = Number(S.pointsAdjust?.[pid] || 0);
  return { matchPts, bomberPts, adjust, total: matchPts + bomberPts + adjust, perG, details, bomberId };
}

/* ═══════════════════════════════════════════════════════
   RENDER CLASSIFICA
═══════════════════════════════════════════════════════ */
function renderClassifica() {
  const el = document.getElementById('classifica-content');
  if (!el) return;

  const fixtures = Object.values(S.fixtures || {});
  const giornate = [...new Set(fixtures.map(f => f.giornata).filter(g => g != null))].sort((a, b) => a - b);

  const rows = Object.keys(S.parti).map(pid => {
    const sc = computeUserScore(pid);
    return { uid: pid, nome: S.parti[pid]?.nome || '?', perG: sc.perG, total: sc.total };
  }).sort((a, b) => b.total - a.total);

  const body = rows.length ? rows.map((r, i) => `
    <tr class="${r.uid === uid ? 'my-row' : ''}">
      <td><span class="rank-badge rank-${i+1}">${i+1}</span></td>
      <td class="nome-cell">${esc(r.nome)}${r.uid === uid ? '<span class="you-badge">Tu</span>' : ''}</td>
      <td class="pts-cell">${r.total}</td>
    </tr>`).join('')
    : `<tr><td colspan="3" style="text-align:center;color:var(--text3);padding:1.5rem">Nessun punto ancora</td></tr>`;

  // Matrice punti per giornata (scroll orizzontale)
  const perGiornataBlock = (rows.length && giornate.length) ? `
    <div class="classifica-block" style="margin-top:1rem">
      <div class="classifica-block-header">
        <span class="material-icons-round">calendar_view_week</span>
        <h3>Punti per giornata</h3>
      </div>
      <div class="gp-scroll">
        <table class="rank-table gp-table">
          <thead><tr><th>#</th><th class="gp-name">Nome</th>${giornate.map(g => `<th>${g}ª</th>`).join('')}<th>Tot</th></tr></thead>
          <tbody>${rows.map((r, i) => `
            <tr class="${r.uid === uid ? 'my-row' : ''}">
              <td>${i + 1}</td>
              <td class="gp-name nome-cell">${esc(r.nome)}${r.uid === uid ? '<span class="you-badge">Tu</span>' : ''}</td>
              ${giornate.map(g => `<td class="gp-cell">${r.perG[g] != null ? r.perG[g] : '<span class="gp-dash">·</span>'}</td>`).join('')}
              <td class="pts-cell">${r.total}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="gp-hint">Punti di ogni giornata già conclusa (pronostici + bomber). "·" = nessun punto ancora.</p>
    </div>` : '';

  el.innerHTML = `
    <div class="classifica-block">
      <div class="classifica-block-header">
        <span class="material-icons-round">emoji_events</span>
        <h3>Classifica</h3>
        <span class="classifica-subtitle">Totale punti (pronostici partita + bomber stagionale)</span>
      </div>
      <table class="rank-table">
        <thead><tr><th>#</th><th>Nome</th><th>Punti</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    ${perGiornataBlock}`;
}

/* ═══════════════════════════════════════════════════════
   RENDER STATISTICHE — tutte le scelte degli utenti
═══════════════════════════════════════════════════════ */
// Partite della squadra (per sofaId), ordinate per calcio d'inizio
function fixturesOfSofa(sofa) {
  if (!sofa) return [];
  return Object.entries(S.fixtures || {})
    .map(([id, f]) => ({ id, ...f }))
    .filter(f => String(f.homeSofaId) === String(sofa) || String(f.awaySofaId) === String(sofa))
    .sort((a, b) => (a.kickoff || 0) - (b.kickoff || 0));
}

function renderStatistiche() {
  const el = document.getElementById('statistiche-content');
  if (!el) return;
  const parts = Object.keys(S.parti || {});
  if (!parts.length) { el.innerHTML = emptyState('insights', 'Nessun partecipante nella lega'); return; }

  const nomeOf = pid => S.parti[pid]?.nome || '?';
  parts.sort((a, b) => nomeOf(a).localeCompare(nomeOf(b)));

  const nScelte = parts.filter(pid => S.scelteStagionali?.[pid]?.squadraId).length;

  // ── Sezione 1: scelte stagionali (squadra + bomber) ──
  const scelteRows = parts.map(pid => {
    const sc   = S.scelteStagionali?.[pid];
    const comp = sc?.squadraId ? (S.database.squadre?.[sc.squadraId]?.competizione || '') : '';
    const squad  = sc?.squadraNome
      ? `${esc(sc.squadraNome)}${comp ? `<span class="stat-comp">${esc(comp)}</span>` : ''}`
      : '<span class="stat-empty">— non scelta —</span>';
    const bomber = sc?.giocatoreName ? `🎯 ${esc(sc.giocatoreName)}` : '<span class="stat-empty">—</span>';
    return `<tr class="${pid === uid ? 'my-row' : ''}">
      <td class="nome-cell">${esc(nomeOf(pid))}${pid === uid ? '<span class="you-badge">Tu</span>' : ''}</td>
      <td>${squad}</td>
      <td>${bomber}</td>
    </tr>`;
  }).join('');

  // ── Sezione 2: pronostici partita per utente (con filtro giornata) ──
  const giornate = [...new Set(Object.values(S.fixtures || {}).map(f => f.giornata).filter(g => g != null))]
    .sort((a, b) => a - b);
  if (statGiornata !== '' && !giornate.includes(Number(statGiornata))) statGiornata = '';
  const gFilter = Number(statGiornata);

  const userBlocks = parts.map(pid => {
    const sc   = S.scelteStagionali?.[pid];
    const sofa = sc?.squadraId ? S.database.squadre?.[sc.squadraId]?.sofaId : null;
    const allFx = fixturesOfSofa(sofa);                 // squadra corrente, non filtrata
    let fx     = allFx;
    if (statGiornata !== '') fx = fx.filter(f => Number(f.giornata) === gFilter);
    const isMe = pid === uid;
    const openAttr = (isMe || statGiornata !== '') ? ' open' : '';

    // Punteggio ufficiale (stessa fonte della Classifica) + eventuali punti su
    // partite che NON sono della squadra corrente (quindi non nella lista qui sotto).
    const score    = computeUserScore(pid);
    const teamIds  = new Set(allFx.map(f => f.id));
    const extra    = score.details.filter(d => !teamIds.has(d.id));
    const extraPts = extra.reduce((s, d) => s + d.mp + d.bp, 0);
    const brkHtml = sc?.squadraId ? `
      <div class="stat-breakdown">
        <span class="stat-brk-tot">Totale ${score.total}</span>
        <span class="stat-brk-part">pronostici ${score.matchPts}</span>
        <span class="stat-brk-part">bomber ${score.bomberPts}</span>
        ${score.adjust ? `<span class="stat-brk-part">rettifica ${score.adjust > 0 ? '+' : ''}${score.adjust}</span>` : ''}
      </div>` : '';
    const extraHtml = extra.length ? `
      <div class="stat-extra">
        <div class="stat-extra-head">⚽ Gol del bomber in altre partite: +${extraPts}</div>
        ${extra.map(d => `<div class="stat-fx-row">
          <div class="stat-fx-match">
            <span class="stat-fx-teams">${esc(d.f.home)} <span class="stat-fx-vs">vs</span> ${esc(d.f.away)}</span>
            <span class="stat-fx-meta">${d.f.giornata != null ? d.f.giornata + 'ª · ' : ''}<strong>${d.f.homeGoals}—${d.f.awayGoals}</strong></span>
          </div>
          <div class="stat-fx-pred">${d.hasPred ? `<span class="stat-pred">${esc(boxPredLabel(d.f.preds?.[pid]))}</span>` : ''}${d.bp ? '<span class="stat-pred">⚽ bomber</span>' : ''}<span class="stat-pts">+${d.mp + d.bp}</span></div>
        </div>`).join('')}
      </div>` : '';

    let inner;
    if (!sc?.squadraId) {
      inner = `<div class="stat-fx-empty">Nessuna squadra scelta.</div>`;
    } else if (!fx.length) {
      inner = `<div class="stat-fx-empty">${statGiornata !== '' ? `Nessuna partita in ${gFilter}ª giornata.` : 'Nessuna partita in calendario.'}</div>`;
    } else {
      inner = `<div class="stat-fx-list">` + fx.map(f => {
        const pred = f.preds?.[pid];
        const res  = f.status === 'finished' ? `${f.homeGoals}—${f.awayGoals}` : '';
        const pts  = (f.status === 'finished' && pred) ? computeFixturePoints(f, pred) : null;
        const predHtml = pred
          ? `<span class="stat-pred">${esc(boxPredLabel(pred))}</span>`
          : `<span class="stat-pred none">non pronosticato</span>`;
        return `<div class="stat-fx-row">
          <div class="stat-fx-match">
            <span class="stat-fx-teams">${esc(f.home)} <span class="stat-fx-vs">vs</span> ${esc(f.away)}</span>
            <span class="stat-fx-meta">${f.giornata != null ? f.giornata + 'ª · ' : ''}${res ? '<strong>' + res + '</strong>' : fmtDateFull(f.kickoff)}</span>
          </div>
          <div class="stat-fx-pred">${predHtml}${pts != null ? `<span class="stat-pts">+${pts}</span>` : ''}</div>
        </div>`;
      }).join('') + `</div>`;
    }

    const nPred = fx.filter(f => f.preds?.[pid]).length;
    const countLabel = sc?.squadraId
      ? `${nPred}/${fx.length} pronostic${fx.length === 1 ? 'o' : 'i'}`
      : '';

    return `<details class="stat-user"${openAttr}>
      <summary>
        <span class="stat-user-name">${esc(nomeOf(pid))}${isMe ? '<span class="you-badge">Tu</span>' : ''}</span>
        ${sc?.squadraId ? `<span class="stat-user-total">${score.total} pt</span>` : ''}
        ${countLabel ? `<span class="stat-user-count">${countLabel}</span>` : ''}
      </summary>
      ${brkHtml}
      ${inner}
      ${extraHtml}
    </details>`;
  }).join('');

  el.innerHTML = `
    <div class="classifica-block">
      <div class="classifica-block-header">
        <span class="material-icons-round">groups</span>
        <h3>Scelte stagionali</h3>
        <span class="classifica-subtitle">${nScelte}/${parts.length} hanno scelto squadra e bomber</span>
      </div>
      <table class="rank-table stat-table">
        <thead><tr><th>Utente</th><th>Squadra</th><th>Bomber</th></tr></thead>
        <tbody>${scelteRows}</tbody>
      </table>
    </div>

    <div class="classifica-block" style="margin-top:1rem">
      <div class="classifica-block-header">
        <span class="material-icons-round">fact_check</span>
        <h3>Pronostici per utente</h3>
      </div>
      <div class="stat-filter">
        <label>Filtra per giornata</label>
        <select class="scelta-select" onchange="statSetGiornata(this.value)">
          <option value="">Tutte le giornate</option>
          ${giornate.map(g => `<option value="${g}" ${String(statGiornata) === String(g) ? 'selected' : ''}>${g}ª giornata</option>`).join('')}
        </select>
      </div>
      <div class="stat-users">${userBlocks}</div>
    </div>`;
}

function statSetGiornata(v) { statGiornata = v; renderStatistiche(); }

/* ═══════════════════════════════════════════════════════
   RENDER ADMIN — con accordion
═══════════════════════════════════════════════════════ */
function toggleAdminSection(id) {
  admOpen[id] = !admOpen[id];                 // persiste lo stato tra i re-render
  const body = document.getElementById('adm-body-' + id);
  const icon = document.getElementById('adm-icon-' + id);
  if (body) body.classList.toggle('closed', !admOpen[id]);
  if (icon) icon.classList.toggle('open', !!admOpen[id]);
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
    </div>

    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('gfx')">
        <h3>🗓️ Calendario Globale Partite</h3>
        <span class="admin-toggle-icon open material-icons-round" id="adm-icon-gfx">expand_more</span>
      </div>
      <div class="admin-section-body" id="adm-body-gfx">
        <p class="admin-hint">Carica il JSON del calendario. Viene applicato a <strong>tutte le leghe</strong> (nuove ed esistenti): pronostici e risultati già inseriti sulle partite mantenute vengono preservati, le partite non più in calendario vengono rimosse.</p>
        <div style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin-bottom:.5rem">
          <input type="file" id="gfx-file" accept=".json" style="color:var(--text2);font-size:.85rem">
          <button class="btn-secondary" onclick="uploadGlobalFixtures()"><span class="material-icons-round">upload</span> Carica calendario globale</button>
        </div>
        <p class="admin-hint" id="gfx-count">Verifica calendario…</p>
      </div>
    </div>`;

  db.ref('pronostici/fixtures').once('value').then(s => {
    const n = s.exists() ? Object.keys(s.val()).length : 0;
    const c = document.getElementById('gfx-count');
    if (c) { c.textContent = n ? `✓ ${n} partite nel calendario globale` : 'Nessun calendario globale ancora caricato'; c.className = n ? 'ok-text' : 'admin-hint'; }
  }).catch(() => {});
}

function renderAdmin() {
  const el = document.getElementById('admin-content');
  if (!el) return;
  if (!S.isAdmin) { el.innerHTML = '<p style="color:var(--danger);padding:1rem">Accesso negato</p>'; return; }

  const nParti     = Object.keys(S.parti).length;
  const nSquadre   = Object.keys(S.database.squadre).length;
  const nGiocatori = Object.keys(S.database.giocatori).length;

  // Stato accordion persistito (open/closed) tra i re-render
  const bodyCls = id => admOpen[id] ? '' : 'closed';
  const iconCls = id => admOpen[id] ? 'open' : '';

  // Nel tab Admin di lega il database è in sola lettura: l'upload è nel tab Superadmin.
  const dbSection = `
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('db')">
        <h3>🗃️ Database Giocatori</h3>
        <span class="admin-toggle-icon ${iconCls('db')} material-icons-round" id="adm-icon-db">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('db')}" id="adm-body-db">
        ${nSquadre > 0
          ? `<p class="ok-text">✓ ${nSquadre} squadre, ${nGiocatori} giocatori disponibili</p>`
          : `<p class="admin-hint">Il database globale non è ancora stato caricato dal superadmin.</p>`}
        <p class="admin-hint">Il database giocatori è gestito a livello di sito dal superadmin.</p>
      </div>
    </div>`;

  const fxAll = Object.entries(S.fixtures || {}).map(([id, f]) => ({ id, ...f })).sort((a, b) => (a.kickoff || 0) - (b.kickoff || 0));
  // ── Inserimento risultati (manuale): filtro competizione + giornata → partita ──
  const fxComps = [...new Set(fxAll.map(f => f.competizione).filter(Boolean))].sort();
  const resGiornate = [...new Set(fxAll.filter(f => !admRes.comp || f.competizione === admRes.comp).map(f => f.giornata).filter(g => g != null))].sort((a, b) => a - b);
  const resMatches = fxAll.filter(f => (!admRes.comp || f.competizione === admRes.comp) && (admRes.giornata === '' || admRes.giornata == null || String(f.giornata) === String(admRes.giornata)));
  const resFx = admRes.fx ? { id: admRes.fx, ...S.fixtures[admRes.fx] } : null;
  const resPlayers = resFx ? [...playersOfSofaTeam(resFx.homeSofaId), ...playersOfSofaTeam(resFx.awaySofaId)] : [];

  // ── Precompute: pannello "Gestione partecipanti" (override) e "Reset lega" ──
  const numStyle = 'width:5rem;padding:.4rem;background:var(--bg2);border:1px solid var(--border2);border-radius:6px;color:var(--text)';
  const sortedSq = Object.entries(S.database.squadre)
    .sort((a, b) => (a[1].competizione || '').localeCompare(b[1].competizione || '') || a[1].nome.localeCompare(b[1].nome));
  const sqOptSel = selId => sortedSq
    .map(([id, s]) => `<option value="${esc(id)}" ${id === selId ? 'selected' : ''}>${esc(s.nome)}${s.competizione ? ` (${esc(s.competizione)})` : ''}</option>`).join('');
  const bomberPlayersOpts = (teamId, selId) => Object.entries(S.database.giocatori)
    .filter(([, g]) => g.squadraId === teamId)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome))
    .map(([id, g]) => `<option value="${esc(id)}" ${id === selId ? 'selected' : ''}>${esc(g.nome)}</option>`).join('');
  const partiOpts = Object.entries(S.parti)
    .sort((a, b) => (a[1].nome || '').localeCompare(b[1].nome || ''))
    .map(([id, p]) => `<option value="${esc(id)}" ${id === admSel.user ? 'selected' : ''}>${esc(p.nome)}</option>`).join('');
  const fxOptsSel = selId => fxAll
    .map(f => `<option value="${esc(f.id)}" ${f.id === selId ? 'selected' : ''}>${f.giornata != null ? `G${f.giornata} · ` : ''}${esc(f.home)} vs ${esc(f.away)}</option>`).join('');

  const u   = admSel.user;
  const uSc = u ? (S.scelteStagionali[u] || {}) : {};
  const uBomberTeam = uSc.giocatoreId ? (S.database.giocatori[uSc.giocatoreId]?.squadraId || '') : '';
  const uAdjust = u ? (S.pointsAdjust[u] ?? '') : '';
  const uPred = (u && admSel.fx) ? (S.fixtures[admSel.fx]?.preds?.[u] || {}) : {};
  const marcOptsOvr = (() => {
    const f = admSel.fx ? S.fixtures[admSel.fx] : null;
    if (!f) return '';
    return [...playersOfSofaTeam(f.homeSofaId), ...playersOfSofaTeam(f.awaySofaId)]
      .map(([id, g]) => `<option value="${esc(id)}" ${uPred.marcatore === id ? 'selected' : ''}>${esc(g.nome)} (${esc(g.squadraNome || '')})</option>`).join('');
  })();

  const gestSection = S.isAdmin ? `
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('gest')">
        <h3>🛠️ Gestione partecipanti</h3>
        <span class="admin-toggle-icon ${iconCls('gest')} material-icons-round" id="adm-icon-gest">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('gest')}" id="adm-body-gest">
        <div class="form-group"><label>Partecipante</label>
          <select class="scelta-select" onchange="admSelectUser(this.value)"><option value="">— Scegli partecipante —</option>${partiOpts}</select>
        </div>
        ${u ? `
          <div class="fx-block">
            <div class="fx-block-title">🎯 Assegna squadra + bomber</div>
            <div class="fx-form-grid">
              <label class="fx-field"><span>Squadra europea</span>
                <select id="adm-ovr-squadra" class="scelta-select"><option value="">— Squadra —</option>${sqOptSel(uSc.squadraId)}</select></label>
              <label class="fx-field"><span>Squadra del bomber</span>
                <select id="adm-ovr-bsq" class="scelta-select" onchange="admBomberSqChange()"><option value="">— Squadra —</option>${sqOptSel(uBomberTeam)}</select></label>
              <label class="fx-field"><span>Bomber</span>
                <select id="adm-ovr-bplayer" class="scelta-select"><option value="">— Bomber —</option>${bomberPlayersOpts(uBomberTeam, uSc.giocatoreId)}</select></label>
            </div>
            <div class="admin-actions"><button class="btn-secondary" onclick="admSetScelta()"><span class="material-icons-round">how_to_reg</span> Assegna scelta</button></div>
          </div>

          <div class="fx-block">
            <div class="fx-block-title">➕ Rettifica punti <span class="fx-block-hint">— sommato al totale in classifica (anche negativo)</span></div>
            <div class="fx-inline">
              <input type="number" id="adm-ovr-pts" value="${uAdjust}" placeholder="0" style="${numStyle}">
              <button class="btn-secondary" onclick="admSetPoints()"><span class="material-icons-round">save</span> Salva rettifica</button>
            </div>
          </div>

          <div class="fx-block">
            <div class="fx-block-title">✏️ Sovrascrivi pronostico</div>
            <div class="form-group"><label>Partita</label>
              <select class="scelta-select" onchange="admSelectFx(this.value)"><option value="">— Scegli partita —</option>${fxOptsSel(admSel.fx)}</select>
            </div>
            ${admSel.fx ? `
              <div class="fx-form-grid">
                <label class="fx-field"><span>Secco</span><select id="adm-ovr-secco" class="scelta-select"><option value="">—</option>${['1','X','2'].map(x => `<option ${uPred.secco === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
                <label class="fx-field"><span>Tri esito</span><select id="adm-ovr-te" class="scelta-select"><option value="">—</option>${['1','X','2'].map(x => `<option ${uPred.triEsito === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
                <label class="fx-field"><span>Tri gol</span><select id="adm-ovr-tg" class="scelta-select"><option value="">—</option>${['GG','NG'].map(x => `<option ${uPred.triGgng === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
                <label class="fx-field"><span>Tri O/U 2.5</span><select id="adm-ovr-to" class="scelta-select"><option value="">—</option>${[['O25','Over'],['U25','Under']].map(([v,l]) => `<option value="${v}" ${uPred.triOu === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
                <label class="fx-field"><span>Esatto casa</span><input type="number" id="adm-ovr-eh" min="0" value="${uPred.esattoH ?? ''}" style="${numStyle}"></label>
                <label class="fx-field"><span>Esatto ospite</span><input type="number" id="adm-ovr-ea" min="0" value="${uPred.esattoA ?? ''}" style="${numStyle}"></label>
                <label class="fx-field"><span>Marcatore</span><select id="adm-ovr-marc" class="scelta-select"><option value="">— Nessuno —</option>${marcOptsOvr}</select></label>
              </div>
              <div class="admin-actions"><button class="btn-secondary" onclick="admSavePred()"><span class="material-icons-round">save</span> Salva pronostico</button></div>
            ` : ''}
          </div>
        ` : '<p class="admin-hint">Seleziona un partecipante per assegnargli scelta, punti o pronostici.</p>'}
      </div>
    </div>` : '';

  const resetSection = S.isAdmin ? `
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('reset')">
        <h3>⚠️ Reset lega</h3>
        <span class="admin-toggle-icon ${iconCls('reset')} material-icons-round" id="adm-icon-reset">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('reset')}" id="adm-body-reset">
        <p class="admin-hint">Azioni distruttive con conferma. Il calendario partite e le deadline restano.</p>
        <div class="admin-actions" style="flex-wrap:wrap;gap:.5rem">
          <button class="btn-danger" onclick="admResetScelte()"><span class="material-icons-round">group_off</span> Reset scelte</button>
          <button class="btn-danger" onclick="admResetPreds()"><span class="material-icons-round">backspace</span> Reset pronostici</button>
          <button class="btn-danger" onclick="admResetResults()"><span class="material-icons-round">restart_alt</span> Reset risultati</button>
          <button class="btn-danger" onclick="admResetPunti()"><span class="material-icons-round">exposure_zero</span> Reset punti</button>
          <button class="btn-danger" onclick="admResetAll()"><span class="material-icons-round">delete_forever</span> Reset completo</button>
        </div>
      </div>
    </div>` : '';

  const leagueSections = S.isAdmin ? `

    <!-- Partite europee (fixtures) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('fx')">
        <h3>🗓️ Partite</h3>
        <span class="admin-toggle-icon ${iconCls('fx')} material-icons-round" id="adm-icon-fx">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('fx')}" id="adm-body-fx">

        <!-- Calendario ufficiale (dal superadmin) -->
        <div class="fx-block">
          <div class="fx-block-title">📅 Carica calendario ufficiale <span class="fx-block-hint">— le partite caricate dal superadmin, uguali per tutte le leghe. Le deadline sono automatiche: inizio della prima gara di ogni competizione in quella giornata.</span></div>
          <div class="admin-actions"><button class="btn-primary" onclick="importGlobalFixtures()"><span class="material-icons-round">cloud_download</span> Carica calendario ufficiale</button></div>
        </div>

        <!-- Inserimento risultati (manuale) -->
        <div class="fx-block">
          <div class="fx-block-title">🏁 Inserisci risultato <span class="fx-block-hint">— competizione → giornata → partita</span></div>
          <div class="fx-form-grid">
            <label class="fx-field"><span>Competizione</span>
              <select class="scelta-select" onchange="admResSet('comp', this.value)">
                <option value="">— Competizione —</option>
                ${fxComps.map(c => `<option value="${esc(c)}" ${admRes.comp === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              </select></label>
            <label class="fx-field"><span>Giornata</span>
              <select class="scelta-select" onchange="admResSet('giornata', this.value)">
                <option value="">— Giornata —</option>
                ${resGiornate.map(g => `<option value="${g}" ${String(admRes.giornata) === String(g) ? 'selected' : ''}>Giornata ${g}</option>`).join('')}
              </select></label>
          </div>
          <div class="form-group" style="margin-top:.4rem"><label>Partita</label>
            <select class="scelta-select" onchange="admResSet('fx', this.value)">
              <option value="">— Partita —</option>
              ${resMatches.map(f => `<option value="${esc(f.id)}" ${admRes.fx === f.id ? 'selected' : ''}>${esc(f.home)} vs ${esc(f.away)}${f.status === 'finished' ? ` (${f.homeGoals}-${f.awayGoals})` : ''}</option>`).join('')}
            </select>
          </div>
          ${resFx ? `
            <div class="fx-inline" style="margin-top:.5rem">
              <span>Risultato:</span>
              <input type="number" id="adm-res-h" min="0" value="${resFx.homeGoals ?? ''}" style="${numStyle}">
              <span style="color:var(--text3)">-</span>
              <input type="number" id="adm-res-a" min="0" value="${resFx.awayGoals ?? ''}" style="${numStyle}">
              <span style="font-size:.8rem;color:var(--text3)">${esc(resFx.home)} - ${esc(resFx.away)}</span>
            </div>
            <div class="form-group" style="margin-top:.5rem">
              <label>⚽ Marcatori — chi ha segnato e quanti gol</label>
              ${resPlayers.length ? `
              <select class="scelta-select" onchange="admAddScorer(this.value); this.value=''">
                <option value="">+ Aggiungi marcatore…</option>
                ${resPlayers.filter(([id]) => !admRes.scorerGoals[id]).map(([id, g]) => `<option value="${esc(id)}">${esc(g.nome)} — ${esc(g.squadraNome || '')}</option>`).join('')}
              </select>
              <div class="adm-scorers-list">
                ${Object.keys(admRes.scorerGoals).length ? Object.entries(admRes.scorerGoals).map(([id, n]) => {
                  const g = S.database.giocatori?.[id];
                  return `<div class="adm-scorer-row">
                    <span class="adm-scorer-name">${esc(g?.nome || id)}${g?.squadraNome ? ` <span style="color:var(--text3)">— ${esc(g.squadraNome)}</span>` : ''}</span>
                    <label class="adm-scorer-goals">gol <input type="number" min="1" max="9" value="${n}" oninput="admSetScorerGoals('${esc(id)}', this.value)" style="${numStyle}"></label>
                    <button class="btn-sm btn-danger" onclick="admRemoveScorer('${esc(id)}')" title="Rimuovi marcatore"><span class="material-icons-round">close</span></button>
                  </div>`;
                }).join('') : '<p class="admin-hint" style="margin:.3rem 0">Nessun marcatore inserito.</p>'}
              </div>
              <p class="admin-hint">Aggiungi ogni marcatore e indica i gol segnati in questa partita. Marcatore del pronostico: <strong>+3 per ogni gol</strong> (tripletta = +9). Bomber stagionale: +3 a partita anche con doppietta/tripletta.</p>`
                : '<p class="admin-hint">Rose non disponibili per questa partita (DB competizione non caricato).</p>'}
            </div>
            <div class="admin-actions"><button class="btn-primary" onclick="admSaveResult()"><span class="material-icons-round">save</span> Salva risultato e marcatori</button></div>
          ` : '<p class="admin-hint">Seleziona una partita per inserire risultato e marcatori.</p>'}
        </div>
      </div>
    </div>

    <!-- Partecipanti (chiusa di default) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('parti')">
        <h3>👥 Partecipanti (${nParti})</h3>
        <span class="admin-toggle-icon ${iconCls('parti')} material-icons-round" id="adm-icon-parti">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('parti')}" id="adm-body-parti">
        <p class="admin-info">${Object.values(S.parti).map(p=>esc(p.nome)).join(', ') || '—'}</p>
        <p class="admin-hint">
          ID Lega: <code class="lega-id-code" onclick="copyLegaId()" title="Clicca per copiare">${S.user.legaId}</code>
          <span style="font-size:.75rem;color:var(--text3);margin-left:.3rem">(clicca per copiare)</span>
        </p>
        <div class="admin-actions">
          <button class="btn-whatsapp" onclick="admShareWhatsApp()"><span class="material-icons-round">share</span> Invita su WhatsApp${S.legaInfo?.isPrivate ? ' (con password)' : ''}</button>
        </div>
      </div>
    </div>

    <!-- Deadline scelte stagionali (chiusa di default) -->
    <div class="admin-section">
      <div class="admin-section-header" onclick="toggleAdminSection('scelta')">
        <h3>🏟️ Deadline scelte stagionali</h3>
        <span class="admin-toggle-icon ${iconCls('scelta')} material-icons-round" id="adm-icon-scelta">expand_more</span>
      </div>
      <div class="admin-section-body ${bodyCls('scelta')}" id="adm-body-scelta">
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

    ${gestSection}
    ${resetSection}
  ` : '';

  el.innerHTML = dbSection + leagueSections;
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

// ── Fixtures: parser condiviso (usato da import lega e upload globale superadmin) ──
// Restituisce una mappa { key: fixtureObj } con key = eventId/matchid (stabile).
function fixturesFromJson(data) {
  const out = {};
  for (const f of data) {
    if (!f.homeSofaId || !f.awaySofaId) continue;
    const homeSofaId = String(f.homeSofaId), awaySofaId = String(f.awaySofaId);
    const kickoff = typeof f.kickoff === 'number' ? f.kickoff : new Date(f.kickoff).getTime();
    const key = String(f.eventId != null ? f.eventId : (f.matchid != null ? f.matchid : `${homeSofaId}-${awaySofaId}-${kickoff}`));
    out[key] = {
      home: f.home || '', away: f.away || '',
      homeSofaId, awaySofaId,
      competizione: f.competizione || '',
      giornata: f.giornata != null ? Number(f.giornata) : null,
      kickoff,
      deadline: null,   // calcolata sotto, per competizione+giornata
      status: 'scheduled'
    };
  }
  // Deadline "per competizione": per ogni (competizione, giornata) la deadline è il
  // calcio d'inizio della PRIMA partita di quella coppa in quella giornata. Così ogni
  // utente è bloccato all'inizio della prima gara della SUA competizione, non della
  // Champions (es. giornata 1: la Champions gioca prima, l'Europa la settimana dopo).
  const firstKick = {};   // "competizione||giornata" -> min kickoff
  for (const f of Object.values(out)) {
    if (f.giornata == null || !f.kickoff) continue;
    const k = `${f.competizione}||${f.giornata}`;
    if (firstKick[k] == null || f.kickoff < firstKick[k]) firstKick[k] = f.kickoff;
  }
  for (const f of Object.values(out)) {
    const k = `${f.competizione}||${f.giornata}`;
    f.deadline = (f.giornata != null && firstKick[k] != null) ? firstKick[k] : (f.kickoff || null);
  }
  return out;
}

// ── Admin lega: carica il calendario ufficiale (globale) nella lega ──
async function importGlobalFixtures() {
  if (!S.isAdmin) return;
  loading(true);
  try {
    const gfx = (await db.ref('pronostici/fixtures').once('value')).val() || {};
    const keys = Object.keys(gfx);
    if (!keys.length) { loading(false); return toast('Nessun calendario globale caricato dal superadmin', 'err', 5000); }
    // Aggiorna solo i campi del calendario, preservando eventuali risultati/pronostici già presenti.
    const updates = {};
    for (const [id, f] of Object.entries(gfx)) {
      for (const k of ['home','away','homeSofaId','awaySofaId','competizione','giornata','kickoff','deadline']) updates[`${id}/${k}`] = f[k];
    }
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`).update(updates);
    toast(`✅ Calendario ufficiale caricato (${keys.length} partite)`, 'ok', 5000);
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

// ── Superadmin: carica il calendario GLOBALE e lo applica a TUTTE le leghe ──
async function uploadGlobalFixtures() {
  if (!S.isSuperadmin) return toast('Solo il superadmin', 'err');
  const input = document.getElementById('gfx-file');
  if (!input?.files?.length) return toast('Seleziona il file JSON del calendario', 'err');
  let data;
  try { data = JSON.parse(await input.files[0].text()); } catch(e) { return toast('JSON non valido', 'err'); }
  if (!Array.isArray(data)) return toast('Il JSON deve essere un array di partite', 'err');
  const map = fixturesFromJson(data);
  const n = Object.keys(map).length;
  if (!n) return toast('Nessuna partita valida nel JSON', 'err');
  const applyAll = confirm(`Carico ${n} partite come calendario globale e le applico a TUTTE le leghe esistenti.\n\n• I pronostici e i risultati già inseriti sulle partite mantenute vengono PRESERVATI.\n• Le partite non più in calendario (es. Conference) vengono RIMOSSE dalle leghe.\n\nProcedere?`);
  loading(true);
  try {
    await db.ref('pronostici/fixtures').set(map);
    let nLeghe = 0;
    if (applyAll) {
      const nomi = (await db.ref('pronostici/legheNomi').once('value')).val() || {};
      for (const legaId of Object.keys(nomi)) {
        const info = await db.ref(`pronostici/leghe/${legaId}/info`).once('value');
        if (!info.exists()) continue;   // salta le voci orfane
        const existing = (await db.ref(`pronostici/leghe/${legaId}/fixtures`).once('value')).val() || {};
        // update con una chiave per partita: le regole consentono la scrittura a
        // livello di fixtures/$fxId (superadmin), non del nodo padre.
        const upd = {};
        for (const [id, f] of Object.entries(map)) {
          const fx = { ...f };
          const ex = existing[id];
          if (ex) {
            if (ex.preds) fx.preds = ex.preds;                  // preserva i pronostici
            if (ex.status === 'finished') {                     // preserva il risultato inserito
              fx.status    = 'finished';
              fx.homeGoals = ex.homeGoals ?? null;
              fx.awayGoals = ex.awayGoals ?? null;
              fx.scorers   = ex.scorers || [];
            }
          }
          upd[id] = fx;
        }
        // rimuovi le partite non più in calendario (es. Conference)
        for (const id of Object.keys(existing)) if (!map[id]) upd[id] = null;
        await db.ref(`pronostici/leghe/${legaId}/fixtures`).update(upd);
        nLeghe++;
      }
    }
    toast(`✅ Calendario globale: ${n} partite${applyAll ? ` · applicato a ${nLeghe} leghe` : ''}`, 'ok', 6000);
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function removeFixture(id) {
  if (!S.isAdmin) return;
  if (!confirm('Rimuovere questa partita? (elimina anche i pronostici associati)')) return;
  loading(true);
  try { await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${id}`).remove(); toast('Partita rimossa', 'ok'); }
  catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

// Inserimento manuale risultati: selezione competizione → giornata → partita
function admResSet(field, val) {
  if (field === 'comp')          { admRes.comp = val; admRes.giornata = ''; admRes.fx = null; admRes.scorerGoals = {}; }
  else if (field === 'giornata') { admRes.giornata = val; admRes.fx = null; admRes.scorerGoals = {}; }
  else if (field === 'fx')       { admRes.fx = val || null; admRes.scorerGoals = scorerGoalsFromFixture(admRes.fx); }
  renderAdmin();
}

// Ricava la mappa { idGiocatore: numeroGol } dai marcatori salvati di una partita
// (l'array scorers contiene un elemento per ogni gol).
function scorerGoalsFromFixture(fxId) {
  const out = {};
  const scorers = fxId ? (S.fixtures[fxId]?.scorers || []) : [];
  for (const id of scorers) {
    if (S.database.giocatori?.[id]) out[id] = (out[id] || 0) + 1;
  }
  return out;
}

function admAddScorer(id) {
  if (!id) return;
  if (!admRes.scorerGoals[id]) admRes.scorerGoals[id] = 1;
  renderAdmin();
}
function admRemoveScorer(id) {
  delete admRes.scorerGoals[id];
  renderAdmin();
}
function admSetScorerGoals(id, val) {
  admRes.scorerGoals[id] = Math.max(1, Math.floor(Number(val) || 1));
}

// Salva risultato + marcatori di una partita (imposta status='finished').
// I punti bomber si derivano dai marcatori in classifica.
async function admSaveResult() {
  if (!S.isAdmin || !admRes.fx) return toast('Seleziona una partita', 'err');
  const h = document.getElementById('adm-res-h')?.value;
  const a = document.getElementById('adm-res-a')?.value;
  // Basta compilare un campo: l'altro vuoto vale 0.
  if ((h === '' || h == null) && (a === '' || a == null)) return toast('Inserisci il risultato', 'err');
  const numOr0 = v => { const n = Number(v); return (v === '' || v == null || isNaN(n)) ? 0 : n; };
  // scorers: un elemento per ogni gol (doppietta/tripletta → id ripetuto),
  // così il marcatore del pronostico vale +3 per ogni gol.
  const scorers = [];
  for (const [id, n] of Object.entries(admRes.scorerGoals || {})) {
    if (!S.database.giocatori[id]) continue;
    const c = Math.max(1, Math.floor(Number(n) || 1));
    for (let i = 0; i < c; i++) scorers.push(id);
  }
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${admRes.fx}`).update({
      homeGoals: numOr0(h), awayGoals: numOr0(a), scorers, status: 'finished'
    });
    toast('Risultato salvato', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

/* ═══════════════════════════════════════════════════════
   ADMIN — Gestione partecipanti (override) e Reset lega
═══════════════════════════════════════════════════════ */
function admSelectUser(u) { admSel.user = u || null; admSel.fx = null; renderAdmin(); }
function admSelectFx(fx)  { admSel.fx = fx || null; renderAdmin(); }

// Ripopola il select del bomber in base alla squadra scelta (senza re-render)
function admBomberSqChange() {
  const sq  = document.getElementById('adm-ovr-bsq')?.value || '';
  const sel = document.getElementById('adm-ovr-bplayer');
  if (!sel) return;
  const players = Object.entries(S.database.giocatori)
    .filter(([, g]) => g.squadraId === sq)
    .sort((a, b) => a[1].nome.localeCompare(b[1].nome));
  sel.innerHTML = '<option value="">— Bomber —</option>' +
    players.map(([id, g]) => `<option value="${esc(id)}">${esc(g.nome)}</option>`).join('');
}

// Assegna (override) squadra + bomber a un partecipante
async function admSetScelta() {
  if (!S.isAdmin || !admSel.user) return toast('Seleziona un partecipante', 'err');
  const squadraId   = document.getElementById('adm-ovr-squadra')?.value;
  const giocatoreId = document.getElementById('adm-ovr-bplayer')?.value;
  if (!squadraId || !giocatoreId) return toast('Scegli squadra e bomber', 'err');
  const squadra = S.database.squadre[squadraId], giocatore = S.database.giocatori[giocatoreId];
  if (!squadra || !giocatore) return toast('Dati non validi', 'err');
  const target = admSel.user;
  const old = S.scelteStagionali?.[target] || {};
  const updates = {
    [`scelteStagionali/${target}`]: {
      squadraId, squadraNome: squadra.nome, competizione: squadra.competizione,
      giocatoreId, giocatoreName: giocatore.nome, setAt: Date.now(), byAdmin: true
    }
  };
  if (old.squadraId   && old.squadraId   !== squadraId)   updates[`scelteLocks/squadre/${old.squadraId}`]     = null;
  if (old.giocatoreId && old.giocatoreId !== giocatoreId) updates[`scelteLocks/giocatori/${old.giocatoreId}`] = null;
  updates[`scelteLocks/squadre/${squadraId}`]     = target;
  updates[`scelteLocks/giocatori/${giocatoreId}`] = target;
  loading(true);
  try { await db.ref(`pronostici/leghe/${S.user.legaId}`).update(updates); toast('Scelta assegnata', 'ok'); }
  catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

// Rettifica punti manuale (anche negativa) per un partecipante
async function admSetPoints() {
  if (!S.isAdmin || !admSel.user) return;
  const raw = document.getElementById('adm-ovr-pts')?.value;
  const val = Number(raw);
  if (raw === '' || isNaN(val)) return toast('Inserisci un numero', 'err');
  loading(true);
  try { await db.ref(`pronostici/leghe/${S.user.legaId}/pointsAdjust/${admSel.user}`).set(val); toast('Rettifica salvata', 'ok'); }
  catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

// Sovrascrive il pronostico di un partecipante su una partita
async function admSavePred() {
  if (!S.isAdmin || !admSel.user || !admSel.fx) return toast('Seleziona partecipante e partita', 'err');
  const g = id => document.getElementById(id)?.value || '';
  const eh = g('adm-ovr-eh'), ea = g('adm-ovr-ea');
  const hasEsatto = eh !== '' || ea !== '';   // basta un campo, l'altro vale 0
  const numOr0 = v => { const n = Number(v); return (v === '' || isNaN(n)) ? 0 : n; };
  const pred = {
    secco    : g('adm-ovr-secco') || null,
    triEsito : g('adm-ovr-te') || null,
    triGgng  : g('adm-ovr-tg') || null,
    triOu    : g('adm-ovr-to') || null,
    esattoH  : hasEsatto ? numOr0(eh) : null,
    esattoA  : hasEsatto ? numOr0(ea) : null,
    marcatore: g('adm-ovr-marc') || null,
    updatedAt: Date.now(), byAdmin: true
  };
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures/${admSel.fx}/preds/${admSel.user}`).set(pred);
    toast('Pronostico sovrascritto', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

// ── Reset lega ───────────────────────────────────────────────────────────────
async function admResetScelte() {
  if (!S.isAdmin) return;
  if (!confirm('Azzerare TUTTE le scelte (squadra + bomber) di tutti i partecipanti?')) return;
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}`).update({ scelteStagionali: null, scelteLocks: null });
    toast('Scelte azzerate', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function admResetPreds() {
  if (!S.isAdmin) return;
  if (!confirm('Azzerare TUTTI i pronostici partita di tutti i partecipanti?')) return;
  const updates = {};
  for (const id of Object.keys(S.fixtures || {})) updates[`${id}/preds`] = null;
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`).update(updates);
    toast('Pronostici azzerati', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function admResetResults() {
  if (!S.isAdmin) return;
  if (!confirm('Azzerare i risultati di tutte le partite (tornano "in programma")?')) return;
  const updates = {};
  for (const id of Object.keys(S.fixtures || {})) {
    updates[`${id}/homeGoals`] = null;
    updates[`${id}/awayGoals`] = null;
    updates[`${id}/scorers`]   = null;
    updates[`${id}/status`]    = 'scheduled';
  }
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`).update(updates);
    toast('Risultati azzerati', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function admResetPunti() {
  if (!S.isAdmin) return;
  if (!confirm('Azzerare i punti bomber e le rettifiche manuali?')) return;
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}`).update({ bomberPoints: null, pointsAdjust: null });
    toast('Punti azzerati', 'ok');
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function admResetAll() {
  if (!S.isAdmin) return;
  if (!confirm('RESET COMPLETO: azzera scelte, pronostici, risultati e punti di tutta la lega. Il calendario partite e le deadline restano. Procedere?')) return;
  const fxUpd = {};
  for (const id of Object.keys(S.fixtures || {})) {
    fxUpd[`${id}/preds`]     = null;
    fxUpd[`${id}/homeGoals`] = null;
    fxUpd[`${id}/awayGoals`] = null;
    fxUpd[`${id}/scorers`]   = null;
    fxUpd[`${id}/status`]    = 'scheduled';
  }
  loading(true);
  try {
    await db.ref(`pronostici/leghe/${S.user.legaId}`).update({
      scelteStagionali: null, scelteLocks: null, bomberPoints: null, pointsAdjust: null
    });
    if (Object.keys(fxUpd).length) await db.ref(`pronostici/leghe/${S.user.legaId}/fixtures`).update(fxUpd);
    toast('Reset completo eseguito', 'ok', 4000);
  } catch(e) { toast('Errore: ' + e.message, 'err'); } finally { loading(false); }
}

async function copyLegaId() {
  try {
    await navigator.clipboard.writeText(S.user.legaId);
    toast('ID copiato!', 'ok', 2000);
  } catch {
    toast('Copia manuale: ' + S.user.legaId, 'info', 6000);
  }
}

// Condivide l'invito alla lega via WhatsApp (la password, se privata, la inserisce l'admin
// al momento: non è memorizzata in chiaro nel database).
function admShareWhatsApp() {
  if (!S.isAdmin) return;
  const nome = S.legaInfo?.nome || 'la mia lega';
  const url  = location.origin;
  let pwdLine = '';
  if (S.legaInfo?.isPrivate) {
    const pwd = prompt('La lega è privata. Inserisci la password da includere nel messaggio (lascia vuoto per non includerla):', '');
    if (pwd) pwdLine = `\n🔑 Password: ${pwd}`;
  }
  const msg = `⚽ Unisciti alla mia lega di pronostici "${nome}"!\n\n`
    + `1) Vai su ${url}\n`
    + `2) Registrati o accedi\n`
    + `3) Cerca la lega "${nome}" e unisciti${pwdLine}\n\n`
    + `(ID lega: ${S.user.legaId})`;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
}

/* ═══════════════════════════════════════════════════════
   UTILITIES
═══════════════════════════════════════════════════════ */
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
