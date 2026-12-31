# Changelog

Muoto perustuu [Keep a Changelogiin](https://keepachangelog.com/fi/1.0.0/), ja versiointi noudattaa [Semantic Versioningia](https://semver.org/lang/fi/).

## [Julkaisematon]

### Lisätty

- `SCHEMA_TYPE_UNKNOWN` (virhe): kentän `type` ei ole mikään JSON Scheman seitsemästä tyyppinimestä (esim. `"strng"`, `"int"`, `"float"`, tyhjä lista tai lista, jossa on tuntematon nimi). Tarkistetaan kaikilla tasoilla, myös taulukon alkioissa ja `anyOf`/`oneOf`/`allOf`-haaroissa. Aiemmin kirjoitusvirhe tyypissä meni läpi myös `--strict`-tilassa, koska lintteri tarkisti vain, että jokin tyyppiavain on olemassa. Katselmointi 23.12.2026 (Fable 13), löydös 3.
- `--total-timeout-ms <luku>`: kättelyn, työkalulistauksen ja savuajon yhteinen aikaraja. `--auth`-tarkistus ajetaan ennen niitä eikä kuulu rajaan (sillä on vain `--timeout-ms` pyyntöä kohti). Aiemmin `--timeout-ms` rajasi vain yksittäisen pyynnön, joten palvelin, joka vastaa jokaiseen pyyntöön juuri rajan sisällä, tai monen kutsun savuajo saattoi pitää CI-askelta pitkään. Rajan ylittyessä tulee `TOTAL_TIMEOUT` (virhe); jos aika loppuu kesken työkalulistauksen, raportissa on lisäksi `TOOLS_LIST_FAILED` eikä väärää `TOOLS_EMPTY`-varoitusta. Ohitetut savuajon kutsut näkyvät raportissa epäonnistuneina. Oletus ennallaan (ei kokonaisrajaa). Katselmointi 30.10.2026, löydös 3.
- `docs/fixes.md`: korjausopas löydöksittäin (englanniksi). Opas kattaa kaikki löydöstunnukset, myös `TOTAL_TIMEOUT` ja `AUTH_FORBIDDEN`; testi `test/fixes-kattavuus.test.ts` estää uuden tunnuksen jäämisen dokumentoimatta.

### Muutettu

- `--url`-osoitteen tunnukset eivät enää päädy raporttiin eikä CI-lokiin. Aiemmin osoite muotoa `https://tunnus:salasana@palvelin/mcp` kaatui aina (`fetch` ei hyväksy tunnuksia osoitteessa), ja `CONNECT_FAILED`-viestissä tulostui koko osoite salasanoineen ja kyselyparametreineen, vaikka kohderivi oli siivottu. Nyt tunnukset osoitteessa ovat käyttövirhe (exit 2) ennen yhteyttä, eikä osoitetta toisteta; token annetaan `--bearer-env`-valinnalla. Jäsentymätöntä osoitetta ei toisteta, jos siinä on `@`. Lisäksi kyselyparametrien arvot (vähintään 8 merkkiä, esim. `?api_key=…`) käsitellään tunnettuina salaisuuksina: jos palvelin kaikuttaa ne virheilmoituksessa, ne peitetään (`***`) kuten `--bearer-env`-token.
- Kyselyparametrin arvo peitetään nyt myös koodatussa muodossa. Aiemmin peitettiin vain purettu arvo, joten jos palvelin toisti pyynnön polun sellaisenaan (`?api_key=a%2Bb%3D1` tai `+`-merkit välilyönteinä), arvo näkyi raportissa (havaittu CT115:n faktantarkastuksessa 27.12.2026). Lisäksi jäsentymätön `--url` ilman `@`-merkkiä toistetaan virheilmoituksessa ilman kyselyosaa ja fragmenttia.
- Kyselyarvon peitto kattaa nyt kolme muuta muotoa, jotka CT115:n faktantarkastus (28.12.2026) toisti koepalvelimella: osa ilman `=`-merkkiä (`?avain123…`, jolloin koko osa on arvo), palvelimen tiukka uudelleenkoodaus (`!'()*` koodattuina, esim. `!` → `%21`) ja arvo JSON-merkkijonona (`"` → `\"`, `\` → `\\`). Jäsentymättömästä `--url`-osoitteesta ei myöskään toisteta `&`- tai `;`-merkistä alkavaa loppua (kirjoitusvirhe `…/mcp&api_key=…` ilman `?`-merkkiä). Alle 8 merkin arvoja ei edelleenkään peitetä, jotta tavallinen teksti ei peity.
- Kyselyarvon peitto kattaa nyt myös lomakekoodauksen ja base64-täytteen, jotka CT115:n faktantarkastus (28.12.2026, osa 60) toisti koepalvelimella: palvelin, joka koodaa arvon uudelleen kuten Pythonin `quote_plus` (välilyönti `+`, `!` → `%21`) tai `URLSearchParams` (myös `~` → `%7E`), sekä osa `?avainABC==`, jossa aiemmin arvoksi jäi pelkkä `=` ja koko avain näkyi. Tyhjäarvoisen parametrin nimen peitto (vähintään 8 merkkiä) on ennallaan.
- Kyselyarvon peitto kattaa nyt myös kirjaimellisen `+`-merkin ja täytteettömän toiston, jotka CT115:n faktantarkastus (28.12.2026, osa 61) toisti koepalvelimella: palvelin, joka purkaa raa'an arvon `decodeURIComponent`illa (`+` jää plussaksi) ja koodaa sen uudelleen, toisti avaimen muodossa `…%2B…`, ja nimetty base64-arvo `?api_key=avain==` näkyi, jos palvelin poisti täytteen ennen toistoa. Virheellinen %-koodaus ei kaada peittoa.
- Nimetön avain, jossa on `+` ja jonka lopussa on koodaamaton `=`-täyte (`?avain+ABC==` tai `?avain+ABC=`), peitetään nyt myös `%2B`-muodossa. Aiempi korjaus tutki vain ensimmäisen `=`-merkin jälkeistä osaa, jossa ei ollut plusmerkkiä, joten avain näkyi, jos palvelin purki ja koodasi koko osan uudelleen (CT115:n faktantarkastus 29.12.2026, osa 62).
- Kirjoitusvirheellinen osoite, jossa kysely alkaa ilman `?`-merkkiä (`https://palvelin/mcp&api_key=…` tai `…/mcp;token=…`), ei enää tulosta avainta raportin kohderivillä. Tällainen osoite jäsentyy kelvollisesti, joten avain oli polussa ja näkyi aina otsikossa (`mcp-doctor: …`) ja JSON-raportin `target`-kentässä, eikä peitto koskenut sitä. Nyt kohde katkaistaan ensimmäiseen `&`- tai `;`-merkkiin, loppuosan arvot peitetään kuten kyselyarvot (myös palvelimen kaikussa), ja stderriin tulee varoitus `?`-merkin käytöstä.
- Sama koskee valmiiksi koodattua erotinta: `…/mcp%26api_key=…`, `…/mcp%3Btoken=…` ja `…/mcp%3Fapi_key=…` (myös pienillä heksoilla ja kokonaan koodattuna `…/mcp%3Fa%3D1%26api_key%3D…`). URL-jäsennin jättää nämä merkit polkuun koodattuina, joten edellinen korjaus ei tunnistanut niitä ja avain näkyi kohderivillä (CT115:n faktantarkastus 30.12.2026, osa 64). Muut koodatut merkit (esim. `%2F`, `%20`) eivät katkaise polkua.
- Polun erottimen jälkeinen avain peitetään nyt myös, kun sen perässä on `/`-loppu (`…/mcp%26api_key=avain/`). `--auth`-tarkistus poistaa well-known-osoitteesta loppukauttaviivan, joten `AUTH_RESOURCE_METADATA_MISSING`-viestin kokeiltujen osoitteiden listassa avain näkyi ilman kauttaviivaa eikä peitto täsmännyt (CT115:n faktantarkastus 31.12.2026, osa 65). Loppuosan arvo peitetään nyt myös ilman loppukauttaviivoja ja `/`-osina (alle 8 merkin osia ei peitetä).
- Myös kahdesti tai useammin koodattu polun erotin tunnistetaan: `…/mcp%2526api_key=…`, `…/mcp%253Btoken=…`, `…/mcp%253Fapi_key=…` ja kokonaan uudelleenkoodattu `…/mcp%2526api_key%253Davain`. Tällainen linkki syntyy, kun valmiiksi koodattu osoite koodataan uudelleen (esim. lomakkeen tai uudelleenohjauksen läpi), ja aiemmin avain näkyi kohderivillä, koska `%2526` ei ollut tunnistettu erotin. Loppuosa puretaan nyt enintään neljä kertaa ja arvot peitetään jokaisesta muodosta. Koodattu prosenttimerkki ilman erotinta (`%2525`, `%252F`) ei katkaise polkua.
- `SCHEMA_REQUIRED_UNKNOWN` ei enää anna väärää virhettä, kun pakollinen kenttä voi olla määritelty muualla kuin `properties`-listassa: ei-tyhjä `patternProperties` (esim. `"^label_"` ja pakollinen `label_main`), `additionalProperties`-skeema, `then`/`else`, `dependentSchemas` tai `dependencies`. Aiemmin nämä kelvolliset skeemat kaatoivat CI-ajon virheenä. Kuviota ei ajeta, koska palvelin hallitsee sekä kuviota että nimeä (katastrofaalinen kuvio olisi voinut jumittaa tarkistuksen). `additionalProperties: false` tai `true` ja pelkkä `if` eivät avaa kenttää, joten ne antavat virheen kuten ennen.
- Stdio-komennon tulostuksessa peitetään nyt myös arvot, joiden nimen viimeinen osa on `key` tai `pat`: `OPENAI_KEY=sk-…`, `GITHUB_PAT=ghp_…`, `--key …`, `--openai-key=…` ja otsake `X-Key: …`. Aiemmin salaiseksi tunnistettiin vain `api_key`, `access_key` ja `private_key`, joten nämä tulostuivat raporttiin ja CI-lokiin selväkielisinä. Osa erotetaan merkeillä `-`, `_` tai `.`, joten esimerkiksi `--keyboard`, `MONKEY` ja `--key-file` pysyvät ennallaan. Palvelin käynnistetään edelleen alkuperäisillä argumenteilla.
- `CONNECT_FAILED`: kun palvelin kaatuu käynnistyessään, viestiin liitetään nyt stderrin **loppu** (enintään 300 merkkiä) eikä alkua. Pitkässä jäljityksessä varsinainen virhe on viimeisellä rivillä, ja se jäi aiemmin pois (havaittu mcp-server-sqlite-palvelimella 23.12.2026: viestissä näkyi vain tiedostopolkuja).
- `SCHEMA_PROP_DESC_MISSING` antoi vääriä hälytyksiä oikeilla palvelimilla (ajo 17 julkista palvelinta vastaan 23.12.2026). Kaksi korjausta: (1) kuvaus kentän `anyOf`/`oneOf`/`allOf`-haarassa kelpaa kuvaukseksi (Notionin palvelimella 15 väärää varoitusta 31:stä); (2) jos työkalun kuvaus kuvaa kentän omalla rivillään (`nimi: teksti`, kuten Pythonin docstringin `Args:`), löydös on uusi huomio `SCHEMA_PROP_DESC_IN_TOOL_DESC` eikä varoitus. Poistumiskoodi muuttuu vain `--strict`-tilassa: nämä tapaukset eivät enää kaada ajoa. Koska palvelin hallitsee sekä kentän nimeä että työkalun kuvausta, tyhjää tai pelkistä tyhjämerkeistä koostuvaa nimeä ja yli 128 merkin nimeä ei etsitä kuvauksesta, ja kuvauksesta tutkitaan vain 20 000 ensimmäistä merkkiä. Muuten pitkä välilyöntirivi olisi jumittanut tarkistuksen (neliöllinen regex), ja hyvin pitkä nimi olisi kaatanut sen.
- `README.fi.md` mainitsee nyt samat löydöstunnukset ja valinnat kuin `README.md`: `TOOLS_PAGINATION_LOOP`, `TOOLS_TOKENS_PARTIAL`, `TOTAL_TIMEOUT`, `SMOKE_EXPECTED_PROTOCOL_ERROR` ja `--total-timeout-ms` puuttuivat. Testi tarkistaa, että kumpikin README mainitsee jokaisen lähdekoodin löydöstunnuksen.
- Raportti poistaa palvelimelta tulevasta tekstistä (palvelimen nimi, työkalun nimi, viestit) myös suuntamerkit (U+202A–U+202E, U+2066–U+2069, U+200E–U+200F, U+061C) ja näkymättömät merkit (U+200B–U+200D, U+2060, U+FEFF). Aiemmin esimerkiksi RLO-merkki palvelimen nimessä saattoi kääntää terminaalin tai CI-lokin rivin näkyvän järjestyksen (Trojan Source). Lyhennetty teksti katkaistaan merkkien eikä UTF-16-yksiköiden mukaan, joten emoji ei halkea kahtia.
- Stdio-komennon tulostuksessa peitetään nyt myös lipun tai sijoituksen arvoon upotettu salaisuus: `--url=https://u:p@host/?key=…`, `DATABASE_URL=postgres://u:p@…` ja otsakemuotoiset arvot kuten `--header "Authorization: Bearer …"` tai `-H X-Api-Key:…`. Aiemmin URL peitettiin vain omana argumenttinaan, joten nämä tulostuivat raporttiin ja CI-lokiin selväkielisinä. Palvelin käynnistetään edelleen alkuperäisillä argumenteilla.
- Stdio-komennon tulostuksessa peitetään nyt myös URL:n fragmentti (`https://host/cb#access_token=…` → `#***`) ja JSON-muotoisen argumentin salaiselta kuulostavien avainten arvot (`--config '{"apiKey":"…"}'` → `{"apiKey":"***"}`; myös sisäkkäiset objektit ja taulukot sekä JSON-merkkijonoihin upotetut URL-tunnukset). Aiemmin fragmentti tulostui aina sellaisenaan, ja JSON-asetukset (esim. Smitheryn `--config`) tulostuivat raporttiin ja CI-lokiin selväkielisinä. JSON, jossa ei ole peitettävää, tulostuu alkuperäisessä muodossaan.
- Erittäin syvä JSON-argumentti (tuhansia sisäkkäisiä tasoja) ei enää kaada peittoa `RangeError`-virheeseen: liian syvä osa peitetään kokonaan (`***`), ja jos jäsennys tai peitto kaatuu muuhun kuin syntaksivirheeseen, koko arvo peitetään (fail closed). Aiemmin vertailu `JSON.stringify(parsed)` ylitti pinon jo noin 5 000 tasossa.
- Kun työkalulistaus katkaistaan sivutuksen vuoksi (`TOOLS_PAGINATION_LOOP` tai `TOOLS_PAGINATION_LIMIT`), savuajon `SMOKE_TOOL_NOT_FOUND` ei enää väitä työkalun puuttuvan palvelimelta, vaan kertoo sen voivan olla hakematta jääneellä sivulla. Uusi löydös `TOOLS_TOKENS_PARTIAL` kertoo, että tokenimäärä on laskettu vain haetuista työkaluista (varoitus, jos `--max-tokens` on annettu; muuten huomio). Aiemmin `--max-tokens` saattoi mennä läpi pelkästään siksi, että loput työkalut jäivät lukematta.
- Tunnettujen salaisuuksien peitto: `--env`-muuttujien arvot ja `--bearer-env`-token (vähintään 8 merkkiä) peitetään merkinnällä `***` koko raportista, myös JSON-ulostulosta. Aiemmin palvelin saattoi kaikuttaa arvon takaisin stderr-tekstissä, virheilmoituksessa, työkalun virhetekstissä tai nimessään, ja se päätyi CI-lokiin. Peitto tehdään ennen 300 merkin lyhennystä ja stderr-puskurin katkaisua, joten arvosta ei jää osaa näkyviin.
- `--timeout-ms` hyväksyy enintään arvon 2147483647 (Noden ajastimen yläraja). Suurempi arvo muuttui aiemmin hiljaa yhdeksi millisekunniksi, jolloin terve palvelin raportoitiin rikkinäiseksi (`CONNECT_FAILED`, exit 1). Nyt se on käyttövirhe (exit 2).
- Kun HTTP-palvelin torjuu yhteyden tilalla 401 tai 403, `CONNECT_FAILED`-viesti nimeää tilan ja antaa vihjeen jatkotoimista (`--bearer-env`, `--auth`). Estoa ei yritetä kiertää.
- `--auth` ei enää väitä kirjautumisen olevan tarpeeton, kun palvelin vastaa 403: uusi huomio `AUTH_FORBIDDEN` kertoo eston.
- JSON-ulostulo muuttuu: uusi tunnus `AUTH_FORBIDDEN` korvaa 403-tilassa tunnuksen `AUTH_NOT_REQUIRED`. Jos käsittelet `--auth --json` -ulostuloa koneellisesti, päivitä tunnuksen tarkistus.

### Korjattu

- Lukkotiedosto: `@modelcontextprotocol/sdk`in alariippuvuudet päivitetty haavoittuvuuksien takia (`cross-spawn` 7.0.6 → 7.1.2, kriittinen GHSA-w3gc-668g-rf8f ym.; `hono` 4.13.13 → 4.13.24 ja `@hono/node-server` 2.1.5 → 2.1.11, kohtalaiset). CI:n `npm audit --omit=dev --audit-level=high` kaatoi tämän takia kaikki 4.12. jälkeen avatut PR:t. Julkaistun paketin riippuvuusrajat ennallaan; asentajat saavat korjatut versiot jo nyt.

## [0.5.0] - 2026-11-02

### Lisätty

- Tokenimittari: raportti kertoo, montako tokenia palvelimen työkalumäärittelyt (nimi, kuvaus, syöteskeema) vievät arviolta mallin kontekstista jokaisessa pyynnössä, yhteensä ja kolme suurinta työkalua. JSON-raportissa kenttä `tokens` (`total`, `perTool`, `budget`, `method`). Arvio on merkit / 4, eli suuntaa antava (noin ±25 % mallin tokenisoijasta riippuen).
- `--max-tokens <luku>` ja actionin syöte `max-tokens`: CI-raja työkalumäärittelyjen arvioidulle yhteiskoolle. Ylitys on virhe `TOOLS_TOKEN_BUDGET_EXCEEDED`, ja viestissä ovat suurimmat työkalut.
- `--auth`: HTTP-palvelimen OAuth-tarkistus MCP:n valtuutusmäärittelyn mukaan. Kirjautumaton initialize-pyyntö (odotetaan 401 ja `WWW-Authenticate: Bearer` + `resource_metadata`), suojatun resurssin metatiedot (RFC 9728, `resource` ja `authorization_servers`) sekä valtuutuspalvelimen metatiedot (RFC 8414 tai OpenID Connect): `authorization_endpoint`, `token_endpoint`, PKCE `S256`, `refresh_token`-myöntö, asiakkaan rekisteröinti ja https. Uudet löydökset `AUTH_*`. Tarkistus ei lähetä tunnuksia; se tekee kirjautumattomia GET-pyyntöjä myös palvelimen ilmoittamalle valtuutuspalvelimelle. Peruste: kysynnän kartoitus 2.11.2026, Claude Coden OAuth-ongelmat (esim. vanheneva yhteys ilman refresh_tokenia).
- `TOOL_TOKENS_HIGH` (huomio): yksittäisen työkalun määrittely vie arviolta yli 1 000 tokenia. Huomio ei kaada `--strict`-ajoja.

### Muutettu

- `README.md` on nyt englanniksi (Marketplace-sivu näyttää sen). Aiempi suomenkielinen README siirrettiin sellaisenaan tiedostoon `README.fi.md`, johon lisättiin vain linkki englanninkieliseen versioon.

### Korjattu

- `--auth` ilman tokenia ei enää kaada kunnossa olevia OAuth-palvelimia. Kun palvelin vastaa 401 ja tarkistus ei saa tokenia (`--bearer-env`), kirjautumaton yhteysyritys ei ole vika. Yhteysvirhe `CONNECT_FAILED` muuttuu huomioksi `AUTH_LOGIN_REQUIRED`. Aiemmin 11 palvelinta 12:sta sai väärän virheen. Puuttuva `resource_metadata` (`AUTH_RESOURCE_METADATA_MISSING`) pysyy virheenä, koska MCP-määrittely edellyttää RFC 9728:aa.

## [0.4.1] - 2026-11-02

### Lisätty

- GitHub Marketplace -julkaisu: Action on julkaistu nimellä "MCP Doctor Health Check" (branding, kuvaus alle 125 merkkiä).

### Korjattu

- `action.yml`: `description`-arvon lainaamaton kaksoispiste rikkoi YAML:n ja kaatoi CI:n (#18). Arvo on nyt lainausmerkeissä.
- `action.yml`: nimi on "MCP Doctor Health Check", koska "MCP Doctor" oli Marketplacessa varattu (#19).

### Muutettu

- `test/action.test.ts` lukee `action.yml`:n `yaml`-paketilla rivipohjaisen luvun sijaan, ja uusi testi kaatuu lainaamattomaan `: `-yhdistelmään.
- README, `examples/workflow.yml`, `docs/ci.md` ja `docs/demo.md` viittaavat Actioniin muodossa `@v0.4.1`.

## [0.4.0] - 2026-11-01

### Lisätty

- Syöteskeeman tarkistus laskeutuu sisäkkäisiin objekteihin ja taulukon alkioihin (8 tasoon asti, `$ref`-viittauksia ei seurata). Löydösviestissä on kentän polku, esim. `entities[].name` tai `opts.depth`.
- `SCHEMA_ARRAY_ITEMS_MISSING` (varoitus): taulukkokentältä puuttuu `items`. Osa asiakkaista (esim. Gemini, OpenAI:n strict-tila) hylkää tällaisen skeeman ja samalla koko työkalun.
- `SCHEMA_NESTED_DESC_MISSING` ja `SCHEMA_NESTED_PROP_UNTYPED` (huomio): sisäkkäisen kentän puuttuva kuvaus tai tyyppi. Ne ovat huomioita, joten `--strict`-ajot eivät kaadu niihin.
- Demo-ohje [`docs/demo.md`](docs/demo.md) (suomi + englanti): pieni muistiinpanopalvelin ennen (`examples/demo/ennen.mjs`, viisi tyypillistä vikaa) ja jälkeen korjausten (`examples/demo/jalkeen.mjs`), savuajotiedosto ja skriptit `npm run demo:ennen` / `npm run demo:jalkeen`.
- Testi `test/demo.test.ts` ajaa demon jokaisessa CI-ajossa, joten ohjeen tuloste ei vanhene huomaamatta.
- Syöteskeeman tarkistus laskeutuu myös `anyOf`/`oneOf`/`allOf`-haaroihin ja tuple-muotoisiin taulukoihin (`items`-taulukko tai `prefixItems`). Esim. nullable-taulukko `anyOf: [{"type": "array"}, {"type": "null"}]` ilman `items`-määrittelyä saa nyt `SCHEMA_ARRAY_ITEMS_MISSING`-varoituksen (polku `x.anyOf[0]`). Haaroilta ei vaadita omaa kuvausta, ja haaran `required` saa viitata vanhemman kenttiin (`anyOf: [{"required": ["a"]}, {"required": ["b"]}]`). Katselmointi 31.10.2026, löydös 2.

### Muutettu

- Sisäkkäisen objektin rikkinäinen `required` raportoidaan samoin kuin ylätasolla (`SCHEMA_REQUIRED_INVALID` / `SCHEMA_REQUIRED_UNKNOWN`, virhe). Aiemmin sisäkkäisiä skeemoja ei tarkistettu lainkaan, joten palvelin, joka meni ennen läpi, voi nyt saada virheen tai (`--strict`) items-varoituksen.

### Korjattu

- Turvallisuus: stdio-komennon salaiselta näyttävät argumentit peitetään raportin kohderiviltä (teksti ja JSON). Esim. `--token xyz` -> `--token ***`, `--api-key=xyz`, `GITHUB_TOKEN=xyz` ja URL:n tunnukset ja kyselyparametrit (`https://***@host/x?***`). Palvelin käynnistetään edelleen alkuperäisillä argumenteilla. Aiemmin komentoriville annettu token päätyi CI-lokiin, vaikka HTTP-polussa kyselyparametrit jo jätettiin pois.
- Odottamattoman virheen viesti siivotaan ja lyhennetään kuten muu palvelimelta tuleva teksti, joten se ei voi aloittaa uutta riviä (esim. `::warning::`) eikä lähettää escape-sekvenssejä.
- README: testimäärä päivitetty (128).

## [0.3.0] - 2026-10-19

Korjaukset yöjonon koodikatselmoinnin (19.10.2026) löydöksistä.

### Korjattu

- Turvallisuus: palvelimelta tuleva teksti (palvelimen nimi ja versio, työkalun nimi, löydösviestit) siivotaan ennen tekstitulostetta. Ohjausmerkit ja rivinvaihdot poistetaan, joten haitallinen palvelin ei voi lisätä tulosteeseen GitHub Actionsin työnkulkukomentoja (`::warning::`, `::stop-commands::`) eikä lähettää terminaalille escape-sekvenssejä. JSON-tuloste oli jo turvallinen.
- `expectError: true` hyväksyy nyt myös JSON-RPC-virheen (esim. `-32602 Invalid params`), ei vain `isError`-vastausta. Aikakatkaisu ja katkennut yhteys eivät silti kelpaa odotettuna virheenä. Tilanne näkyy huomiona `SMOKE_EXPECTED_PROTOCOL_ERROR`.
- `required`-tarkistus ei enää huomauta kentistä, jotka voivat tulla `allOf`/`anyOf`/`oneOf`/`$ref`-rakenteen kautta, eikä pidä perittyjä avaimia (kuten `constructor`) kenttinä. Boolean-skeema (`true`/`false`) kentän määrittelynä ei enää anna varoitusta.
- Tyhjä savuajotiedosto (`{"calls": []}`) on käyttövirhe: se raportoisi OK, vaikka mitään ei testattu.
- Jos työkalulistaa ei saatu (kyky puuttuu tai `tools/list` epäonnistui), `SMOKE_TOOL_NOT_FOUND` kertoo sen eikä väitä, ettei työkalua ole.
- Toistuva `nextCursor` tunnistetaan (`TOOLS_PAGINATION_LOOP`) eikä listausta ajeta 50 sivun rajaan asti.
- Action: `env-names`-syöte ei laajene tiedostonimiksi; `command`-syötteen lainausmerkkirajoitus on dokumentoitu.

### Muutettu

- Odottamaton sisäinen virhe palauttaa poistumiskoodin `3` (aiemmin `2`, joka tarkoittaa käyttövirhettä), jotta CI erottaa työkalun oman vian väärästä komennosta.

### Lisätty

- Varoitus, kun `--bearer-env` lähettää tokenin salaamattomalla `http:`-yhteydellä muuhun kuin localhost-osoitteeseen.

## [0.2.0] - 2026-10-16

Ensimmäinen npm-julkaisu: `@tonyweckstrom/mcp-doctor`.

### Lisätty

- Julkaisu npm:ään scopattuna nimellä (nimi `mcp-doctor` oli jo toisen käytössä). `npx @tonyweckstrom/mcp-doctor` toimii ilman asennusta; komento on edelleen `mcp-doctor`.
- `--version`-valinta.
- Julkaisutiedot `package.json`:iin (repository, homepage, bugs, keywords, `publishConfig`), `prepublishOnly`-tarkistus ja CI:n pakettitesti (npm pack, asennus puhtaaseen kansioon, ajo).
- README: npx-käyttö, esimerkkituloste virheellisestä palvelimesta ja osio "Vaihtoehtoja ja miksi tämä" (vertailu muihin MCP-testityökaluihin).

### Korjattu

- Asiakkaan ilmoittama versio luetaan nyt `package.json`:ista (oli kovakoodattu `0.1.0`). Testi varmistaa, että palvelin näkee oikean version.
- Palvelimen oma `--help` tai `--version` `--`-erottimen jälkeen ei enää laukaise mcp-doctorin omaa ohjetta.

## [0.1.0] - 2026-10-16

### Lisätty

- Ensimmäinen versio: initialize-kättely, työkalujen skeematarkistus, savuajo, GitHub Action.
