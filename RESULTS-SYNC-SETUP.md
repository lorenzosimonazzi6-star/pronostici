# Recupero automatico risultati da SofaScore

La Netlify Function `netlify/functions/results-sync.mjs` gira **ogni giorno alle 03:00 UTC**
e, per ogni lega:

1. recepisce da SofaScore i **risultati + marcatori** delle partite già iniziate
   (da ≥ 3 ore) e non ancora chiuse → scrive `homeGoals/awayGoals/scorers/status='finished'`;
2. se in quella lega si è chiusa almeno una partita, **ricalcola i punti bomber**
   (+3 per ogni partita europea in cui il bomber ha segnato, doppietta/tripletta = +3).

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
| `EURO_TOURNAMENTS` | *(opzionale)* id competizioni, default `7,679,17015` (Champions, Europa, Conference) |
| `RESULT_DELAY_H` | *(opzionale)* ore dopo il kickoff prima di leggere il risultato, default `3` |

## 4. Deploy e schedulazione

La function non ha dipendenze npm. Al deploy Netlify registra la Scheduled Function
(lo schedule `0 3 * * *` è dichiarato nel file). Verifica in Netlify → **Functions**
che `results-sync` compaia con il badge *Scheduled*.

## 5. Test manuale (consigliato prima di fidarsi del cron)

Con la [Netlify CLI](https://docs.netlify.com/cli/get-started/):

```bash
netlify functions:invoke results-sync
```

Oppure dal pannello Netlify → Functions → `results-sync` → **Run**.
Controlla i log: `results-sync ok: N partite chiuse, M bomber aggiornati`.

## Note

- I marcatori vengono filtrati sugli **ID giocatore presenti nel database** caricato
  dal superadmin (chiavi = ID SofaScore), quindi il matching è per ID (robusto).
- Gli autogol non contano come marcatore.
- Se una competizione ha un `uniqueTournament.id` diverso, aggiorna `EURO_TOURNAMENTS`.
