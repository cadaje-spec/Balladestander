# BalLadestander.dk

Kort over danske ladestationer med skiltet ladeeffekt – og brugerrapporterede **reelle** ladeeffekter, så man kan se, om man faktisk får den effekt, standeren skilter med.

## Teknologi

- Statisk site (HTML/CSS/vanilla JS) – kan hostes hvor som helst, fx GitHub Pages
- [Leaflet](https://leafletjs.com/) + OpenStreetMap til kortet
- [Open Charge Map](https://openchargemap.org) til ladestationsdata (effekt, stiktyper, operatør)
- [Supabase](https://supabase.com) til delte brugerrapporter om reel ladeeffekt

## Opsætning

### 1. Open Charge Map API-nøgle

1. Opret en gratis konto på <https://www.openchargemap.org/develop/apps> og lav en app for at få en API-nøgle.
2. Indsæt nøglen i `js/config.js` under `OPEN_CHARGE_MAP_API_KEY`.

### 2. Supabase (delte effekt-rapporter)

1. Opret et projekt på <https://supabase.com>.
2. Kør `supabase/schema.sql` i SQL-editoren (opretter tabellen `power_reports` med RLS, så alle kan læse og indsætte, men ikke redigere).
3. Kopiér **Project URL** og **anon public key** fra *Project Settings → API* og indsæt dem i `js/config.js` under `SUPABASE_URL` og `SUPABASE_ANON_KEY`.

Anon-nøglen er beregnet til at ligge i klienten – RLS-politikkerne i `schema.sql` er det, der beskytter dataene.

### 3. Hosting og domæne

Sitet er 100 % statisk. Med GitHub Pages:

1. Skub repoet til GitHub og aktivér *Settings → Pages* (deploy fra `main`).
2. Tilføj domænet under *Pages → Custom domain*: `www.balladestander.dk`.
3. Hos din DNS-udbyder sættes en CNAME for `www` til `<bruger>.github.io` (og evt. en A/ALIAS-post for roddomænet).
4. Tjek *Enforce HTTPS* når certifikatet er udstedt.

## Videreudvikling

- Godkendelse (Supabase Auth) hvis man vil begrænse spam af rapporter
- Rate limiting / moderering af rapporter
- Automatisk synkronisering af ladestationsdata (fx via GitHub Action, der henter fra OCM dagligt)
- Filtrering på operatør og stiktype
