# Recupero automatico risultati da SofaScore

La Netlify Function `netlify/functions/results-sync.mjs` gira **ogni giorno alle 00:00 UTC**
(= 01:00 CET / 02:00 CEST) e recepisce le partite già concluse.

Le "date di gioco" **non sono più hardcodate**: la function guarda i **calci d'inizio reali**
delle partite nel calendario (DB) e lavora solo se c'è almeno una partita **non ancora chiusa**
iniziata da ≥ `RESULT_DELAY_H` ore e non più vecchia di `RESULT_LOOKBACK_H` ore (default 7 giorni,
per coprire eventuali run saltati). Nei giorni senza partite da chiudere esce subito: solo
letture del DB, **zero** chiamate a SofaScore. Per forzare l'esecuzione ignorando anche la
finestra temporale (test / recuperi vecchi) imposta l'env `SYNC_FORCE=1`.

Per ogni lega recepisce da SofaScore i **risultati + marcatori** delle partite già
iniziate (da ≥ 3 ore) e non ancora chiuse → scrive `homeGoals/awayGoals/scorers/status='finished'`.

I **punti** sono derivati **lato app** dai marcatori salvati: la function **non ricalcola
nulla** e non fa chiamate extra a SofaScore per il bomber. I punti del bomber (+3 per ogni
partita europea in cui ha segnato, doppietta/tripletta = +3) sono calcolati dal client dai
`scorers` già presenti sulle partite del calendario. Questo tiene le chiamate RapidAPI al minimo.

È **idempotente**: nei giorni senza partite da chiudere non fa nessuna chiamata a SofaScore.
L'import manuale via JSON nell'admin resta disponibile come fallback.

## 1. Chiave RapidAPI (SofaScore)

Su [RapidAPI → SofaScore](https://rapidapi.com/) copia la tua **X-RapidAPI-Key**
(host `sofascore.p.rapidapi.com`).

## 2. Service account Firebase (metodo moderno, no dipendenze)

La function scrive sul Realtime Database via REST autenticandosi con un **service
account** (token OAuth2 firmato con il `crypto` nativo di Node — nessuna dipendenza npm,
niente Database secret deprecato):

1. Firebase Console → ⚙️ **Impostazioni progetto** → **Account di servizio** →
   **Genera nuova chiave privata** → scarica il JSON.
2. (Consigliato) codificalo in base64 su una riga, così è comodo da incollare:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("serviceAccount.json"))   # Windows PowerShell
   ```
   ```bash
   base64 -w0 serviceAccount.json      # Linux/Mac
   ```
   Puoi anche incollare il JSON grezzo: la function accetta entrambi.

> Il service account concede accesso admin: tienilo **solo** nelle env di Netlify,
> mai nel codice o nel repo.

## 3. Variabili d'ambiente su Netlify

Netlify → **Site settings → Environment variables**:

| Nome | Valore |
|---|---|
| `RAPIDAPI_KEY` | la tua chiave RapidAPI |
| `FIREBASE_SERVICE_ACCOUNT` | il JSON del service account (base64 o grezzo) |
| `FIREBASE_DB_URL` | *(opzionale)* URL del Realtime Database — default già impostato |
| `RESULT_DELAY_H` | *(opzionale)* ore dopo il kickoff prima di leggere il risultato, default `3` |
| `RESULT_LOOKBACK_H` | *(opzionale)* finestra max all'indietro per recepire una partita non chiusa, default `168` (7 giorni) |
| `SYNC_FORCE` | *(opzionale)* `1` per eseguire ignorando la guardia e la finestra temporale (test/recuperi) |

## 4. Deploy e schedulazione

La function non ha dipendenze npm. Al deploy Netlify registra la Scheduled Function
(lo schedule `0 0 * * *` — ogni giorno — è dichiarato nel file). Verifica in Netlify →
**Functions** che `results-sync` compaia con il badge *Scheduled*.

> **Date di gioco.** Non serve più mantenerle a mano: la function le deduce dai calci
> d'inizio reali del calendario caricato. Se una partita non venisse chiusa entro
> `RESULT_LOOKBACK_H` ore (default 7 giorni), lanciala con `SYNC_FORCE=1` per il recupero.

## 5. Test manuale (consigliato prima di fidarsi del cron)

Imposta temporaneamente `SYNC_FORCE=1` (così ignora guardia e finestra temporale), poi con la
[Netlify CLI](https://docs.netlify.com/cli/get-started/):

```bash
netlify functions:invoke results-sync
```

Oppure dal pannello Netlify → Functions → `results-sync` → **Run**.
Controlla i log: `results-sync ok: N partite chiuse …`
(oppure `nessuna partita da chiudere nella finestra — skip` se la guardia è attiva e non è forzata).

## Note

- I marcatori vengono filtrati sugli **ID giocatore presenti nel database** caricato
  dal superadmin (chiavi = ID SofaScore), quindi il matching è per ID (robusto).
- Gli autogol non contano come marcatore.
- Se una competizione ha un `uniqueTournament.id` diverso, aggiorna `EURO_TOURNAMENTS`.
