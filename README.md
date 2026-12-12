# BalLadestander.dk

Kort over danske ladestationer med skiltet ladeeffekt – og brugerrapporterede **reelle** ladeeffekter, så man kan se, om man faktisk får den effekt, standeren skilter med.

## Teknologi

- Statisk site (HTML/CSS/vanilla JS) – hostes på GitHub Pages
- [Leaflet](https://leafletjs.com/) + OpenStreetMap til kortet
- [Ladekort for Danmark](https://ditladekort.dk) (Drivkraft Danmark) som datakilde – det nationale AFIR-register med alle offentlige ladepunkter i Danmark, opdateret to gange dagligt
- GitHub Action henter datasættet dagligt og committer det som statisk fil (`data/alle_ladepunkter.json`)
- [Supabase](https://supabase.com) til delte brugerrapporter om reel ladeeffekt

## Opsætning

### 1. Ladestationsdata (automatisk)

GitHub Action'en `.github/workflows/update-ladepunkter.yml` henter datasættet fra ditladekort.dk hver nat og ved push til `main`, og committer det til `data/alle_ladepunkter.json`. Intet at konfigurere.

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
- Filtrering på stiktype
