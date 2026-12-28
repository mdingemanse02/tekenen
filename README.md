# Tekenen

Teken- en raadspel zoals skribbl.io, voor een groep in één ruimte. De tekening staat op de tv, iedereen speelt mee op zijn eigen telefoon. Maximaal 25 spelers per lobby.

| Adres | Voor wie |
|---|---|
| `/` | Spelers: QR-code op de tv scannen of de code invullen, daarna raden of tekenen |
| `/admin` | Beheer, met wachtwoord: lobby aanmaken, woorden kiezen of zelf invullen, starten |
| `/tv/CODE` | De tv. Openen via de knop in het adminpaneel, of het adres rechtstreeks in de browser van de tv typen |

## Uitrollen met Portainer

1. Maak in Cloudflare Zero Trust een **nieuwe tunnel** voor deze app (Networks → Tunnels). Gebruik geen tunnel die al in een andere stack draait: dan verdeelt Cloudflare het verkeer over beide.
2. Voeg bij die tunnel een public hostname toe: `tekenen.dinkelmans.nl` met service `http://tekenen:8080`.
3. Portainer → Stacks → Add stack → **Repository**, URL `https://github.com/mdingemanse02/tekenen.git`, reference `refs/heads/main`, compose path `docker-compose.yml`.
4. Zet onder **Environment variables**:
   - `ADMIN_PASSWORD`: een lang wachtwoord voor `/admin`, alleen letters en cijfers (tekens als `$`, `#` en aanhalingstekens kunnen onderweg veranderen)
   - `TUNNEL_TOKEN`: het token van de tunnel uit stap 1

Nieuwe versie live zetten: **Pull and redeploy** bij de stack. Doe dat niet tijdens een spel, want lobby's staan alleen in het geheugen en zijn na een herstart weg. Een lobby waar een week niets gebeurt, wordt opgeruimd.

## Spelregels

- Per ronde tekent iedereen één keer. De tekenaar kiest in 15 seconden uit drie woorden, anders kiest het spel.
- Goed geraden levert 50 tot 500 punten op, hoe sneller hoe meer. De tekenaar krijgt het gemiddelde van alle raders.
- Tijdens de beurt verschijnen er hooguit drie letters als hint. Hoofdletters, accenten, spaties, leestekens en een lidwoord vooraf tellen niet mee.
- Heeft iedereen het geraden, dan stopt de beurt meteen.

## Verbinding kwijt

- De telefoon onthoudt wie je bent en haakt vanzelf weer aan, ook als de browser dicht is geweest.
- Andere browser of privévenster? Vul dezelfde code en naam in, dan krijg je je score terug.
- Is de tekenaar langer dan 5 seconden weg, dan gaat de beurt naar de volgende speler.
- Zijn er minder dan twee spelers verbonden, dan pauzeert het spel tot er weer twee zijn.

## Lokaal draaien en testen

```sh
npm ci
ADMIN_PASSWORD=test npm start   # http://localhost:8080
npm test
```

`server.js` doet http, inloggen en websockets; `game.js` de spellogica; `words.js` de standaardwoorden; `public/paper.js` het tekenen zelf, gedeeld door telefoon en tv.
