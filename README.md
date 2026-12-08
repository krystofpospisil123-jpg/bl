# Blansko: Open World (pracovní název)

Prohlížečová open-world hra odehrávající se ve skutečném Blansku. Svět se generuje
z veřejných dat (OpenStreetMap + ČÚZK), nic se nemodeluje ručně.

Stack: TypeScript, Vite, three.js, Rapier (`@dimforge/rapier3d-compat`). Bez backendu, výstup je statický web.

## Rychlý start

Potřebuješ Node.js 22 nebo novější.

```bash
npm install
npm run data      # stáhne OSM, ZABAGED, DMR 5G, ortofoto a vygeneruje dlaždice do public/data (~10 min)
npm run dev       # http://localhost:5173  (2D mapa dat: http://localhost:5173/#mapa)
```

### Ovládání

Hra startuje pěšky vedle auta na náměstí Republiky.

| Klávesa | Pěšky | V autě | Volná kamera |
| --- | --- | --- | --- |
| W A S D | chůze podle směru kamery | plyn, brzda/couvání, zatáčení | pohyb |
| Shift | sprint | | rychleji |
| Mezerník | skok | ruční brzda | nahoru (Q dolů) |
| F | nastoupit (u auta) | vystoupit (do 15 km/h) | |
| R | | postavit auto na kola | |
| P | volná kamera | volná kamera | vrátit se pod kameru (i s autem) |
| myš | rozhlížení (klik zamkne myš, Esc uvolní) | rozhlížení | rozhlížení |
| 1–4 | | | náměstí, zámek, nádraží, výhled |
| T | provoz a chodci zap/vyp | | |
| G | kvalita grafiky (nízká / střední / vysoká) | | |
| N | skutečné / obecné názvy obchodů | | |
| O / M / H | stíny, 2D mapa, nápověda | | |

`public/data/` je v repozitáři, takže `npm run data` stačí pustit jen při aktualizaci dat.

| Příkaz | Co dělá |
| --- | --- |
| `npm run data:osm` | Stáhne OSM přes Overpass API do `data/raw/osm.json` (jen čtverec Blanska) |
| `npm run data:zabaged` | Stáhne okolí z ČÚZK ZABAGED + RÚIAN (budovy s počtem podlaží, silnice, ulice s názvy, vodstvo, lesy, pole, obce) do `data/raw/zabaged.json` |
| `npm run data:ortho` | Stáhne ortofoto ČÚZK (0,5 m) pro barvy střech a podklad terénu |
| `npm run data:dem` | Stáhne DMR 5G z ČÚZK ImageServeru po dlaždicích (`data/raw/dem_*.tif`) a převzorkuje do lokální mřížky |
| `npm run data:build` | Rozřeže vše na dlaždice do `public/data/` |
| `npm run build` | Typecheck + produkční build do `dist/` |
| `npm run build:single` | Jeden samostatný HTML soubor s daty uvnitř (`dist-single/blansko.html`, asi 12 MB): jde otevřít i bez serveru nebo offline |

### Když API nefunguje (ruční stažení)

- **OSM:** `npm run data:osm -- --print-query` vypíše dotaz. Vlož ho na <https://overpass-turbo.eu>,
  spusť a dej Export, „raw OSM data“ (JSON). Ulož ho jako `data/raw/osm.json`.
- **DMR 5G:** stáhni GeoTIFF v S-JTSK (EPSG:5514) pro oblast Blanska z <https://ags.cuzk.gov.cz>
  (služba `dmr5g/ImageServer`, Export Image) nebo z Geoportálu ČÚZK a ulož ho jako `data/raw/dem.tif`.
  Pak spusť `npm run data:dem -- --skip-download`.

## Struktura

```
scripts/            zpracování dat (Node.js + tsx)
  lib/config.ts     výřez, střed, projekce (lokální TM <-> WGS84 <-> S-JTSK), velikost dlaždic
  lib/geom.ts       ořez polygonů, skládání multipolygonů, point-in-polygon
  fetch-osm.ts      stažení OSM
  fetch-dem.ts      stažení a převzorkování DMR 5G
  build-chunks.ts   klasifikace prvků, odhad výšek budov, generování stromů, dlaždice
data/raw/           surová stažená data (není v gitu)
public/data/        vygenerovaný svět (manifest + dlaždice)
src/
  world/format.ts   formát dat sdílený skripty i hrou
  world/WorldData.ts načítání manifestu a dlaždic
  world/HeightField.ts  dotazy na výšku terénu napříč dlaždicemi
  world/ChunkManager.ts streaming dlaždic a LOD podle vzdálenosti
  world/builders/   terén, textura povrchu, budovy, stromy, voda a mosty
  render/           PBR materiály, atlas fasád, obloha, post-processing a kvalita, vzdálený terén
  world/landmarks.ts  korekce známých budov (zámek, kostely, vodárna) a styly podle účelu
  config.ts         nastavení hráče (kvalita, názvy obchodů), uložené v prohlížeči
  controls/         vstup, létající kamera, kamera za autem
  physics/          svět Rapier: kolize terénu, budov a mostů streamované kolem hráče
  vehicle/          fyzika auta (raycast vehicle), procedurální model auta
  traffic/          graf silnic, AI auta (provoz) a chodci
  character/        postava: kinematický character controller, model s animací chůze
  game/Game.ts      herní smyčka
  preview/          2D inspektor dat (#mapa)
  ui/               HUD, atribuce
```

## Formát světa

- **Souřadnice:** metry, X = východ, Y = nahoru, Z = jih. Počátek je na 49.3628 N, 16.6448 E
  (u zámku, náměstí je asi 200 m jižně a nádraží 1,1 km jižně). Hratelná oblast je obdélník 11 × 12,25 km
  (x od −1500 do 9500 m, z od −9000 do 3250 m; `bounds` v manifestu): Blansko, na východě **Jedovnice**
  (~8 km), na severu **Kuničky** (~8 km) a mezi nimi Moravský kras (Vilémovice, Ostrov u Macochy, Sloup,
  Šošůvka, Rudice, Petrovice, Žďár, Ráječko…).
- **Dva zdroje dat:** původní čtverec 3 × 3 km kolem centra Blanska je z OpenStreetMap, zbytek z ČÚZK
  ZABAGED (budovy, silnice II./III. třídy, ulice s názvy, místní a lesní cesty, potoky, rybníky, lesy, pole,
  louky, zahrady) a RÚIAN (počet podlaží a druh budovy: rodinný/bytový dům, garáž). Silnice, které
  hranici čtverce přecházejí, se na ní napojí (ZABAGED se přichytí k nejbližšímu OSM přechodu), takže
  silniční síť je jeden celek a GPS naviguje z Blanska do Jedovnic i Kuniček.
- **Dlaždice:** 44 × 49 dlaždic po 250 m (2156). Každá má `chunks/c_X_Z.json` (budovy, silnice, koleje,
  vodní toky a plochy, landuse, stromy, POI) a `chunks/c_X_Z.png` s výškami: 126 × 126
  vzorků po 2 m se sdílenými okraji, bezeztrátové PNG s 16bitovou hodnotou v kanálech R (vyšší bajt)
  a G (nižší bajt), výška = `heightBase + v * 0.01`.
- **`overview.png`:** hrubá výšková mapa celé oblasti (20 m), pro vzdálený terén a LOD.
- **Výšky budov:** `height` nebo `building:levels` z OSM (`tagged: true`). Jinak odhad podle typu
  a půdorysné plochy. Základ budovy leží na nejnižším bodě terénu pod půdorysem.
- **Silnice a vodní toky** jsou v každé dlaždici, které se dotýkají, takže se na okrajích neusekávají.
  Mosty mají výšku mostovky (`elev`) interpolovanou mezi konci mostu; nad tratí se zvednou na 10 m
  a nad řekou na 5 m (rampy nejvýš 10 %). Na koncích mostovka plynule navazuje na silnici bez schodu. Body mostovky jsou po 5 m, aby profil mohl stoupat.
- **Stromy:** jednotlivé stromy z OSM a procedurálně rozmístěné stromy v lesích, parcích a sadech
  (deterministicky, mimo silnice, budovy a vodu).

## Data a licence

| Zdroj | Licence | Použití |
| --- | --- | --- |
| © přispěvatelé OpenStreetMap | ODbL 1.0 | budovy, silnice, voda, plochy, koleje, POI |
| ČÚZK – DMR 5G | CC BY 4.0 | výškový model terénu |
| Mapillary (autoři wegavision, jakuje, pivnik, tkk, stensoft) | CC BY-SA 4.0 | jen vizuální předloha (snímky ve hře nejsou) |
| ČÚZK – Ortofoto | CC BY 4.0 | barvy střech, rozmazaný podklad terénu (2,5 m) |

Atribuce se zobrazuje ve hře vpravo dole. Vygenerovaná data v `public/data/` jsou odvozená
databáze z OSM, a proto také spadají pod ODbL.

Fasády budov jsou z AI vygenerovaných předloh (Higgsfield, model Z-Image, popsané slovně podle
stylů v Blansku; žádné fotky ze Street View se nenahrávaly) rozřezaných na dlaždice skriptem
`scripts/textures/build_facades.py` → `public/data/textures/facades-photo*.{jpg,png}`: rodinný dům,
panelák, dům z 50. let, starý městský dům, úřad/zámek, cihlová továrna, prosklená budova
a obchodní hala. Světlá omítka se barví barvou budovy (maska v modrém kanálu), sklo je lesklé.
Další cizí modely, textury ani zvuky se nepoužívají. Auta a postavy jsou vlastní modely
postavené skriptem v Blenderu (`scripts/blender/vehicles.py`, hostovaný Blender v Higgsfield
3D Jutsu, export `public/data/models/vehicles.glb`). Ostatní je procedurální.

## Auta a postavy z Blenderu

- Šest typů aut volně inspirovaných běžnými auty v Česku (ne kopie, bez značek a log):
  hatchback (jako Fabia), liftback (jako Octavia), kombi (jako Octavia Combi), velký liftback
  (jako Superb), SUV (jako Kodiaq) a malé městské auto.
- Karoserie je potažená přes profily: podběhy kol, okna a sloupky, světla obtočená kolem rohů,
  maska se svislými lamelami, mlhovky, SPZ, zrcátka, kliky, spáry dveří, střešní ližiny, kola
  s paprsky. Každý typ má podrobnou (asi 4,5 tis. trojúhelníků) a zjednodušenou verzi (asi 1,6 tis.).
- Provoz používá podrobné modely, zaparkovaná auta zjednodušené. Jeden typ = jedno instancované
  vykreslení; barva karoserie se nastavuje za běhu jen na lak (maska v atributu `paintMask`),
  sklo, světla a pneumatiky si drží svou barvu i drsnost (atribut `rough`).
- Hráčovo auto je liftback s otáčivými koly a samostatnými brzdovými světly. Barvy aut odpovídají
  běžné ulici: hodně bílé, stříbrné, šedé a černé.
- Chodci a hráč: zaoblené tělo, hlava s vlasy, očima, nosem a ušima, ruce s dlaněmi, nohy s botami.
  Díly jsou oddělené, aby chůze a barvy oblečení fungovaly jako dřív.
- Když se modely nenačtou, hra použije původní jednoduché tvary.

## Policie

- Policejní auto je kombi z Blenderu v bílé barvě s modrým pruhem, reflexním žlutozeleným
  šachovnicovým pruhem, nápisem POLICIE na dveřích i vzadu a modrým majákem na střeše
  (levá a pravá polovina se střídavě rozsvěcí).
- **Hledanost (1–5 hvězd vpravo nahoře):** sražený chodec +1, náraz do policejního auta +1,
  náraz do jiného auta +¼, jízda nad 100 km/h kolem hlídky +1.
- Bez hledanosti jezdí po městě jedna hlídka. S hledaností vyjedou 1–3 auta (1 hvězda = 1 auto,
  5 hvězd = 3 auta, nová přijíždějí po 6 s); hledají cestu po silniční síti (A*) a zblízka
  zastaví vedle hráče. Jezdí 54–94 km/h podle hvězd.
- Když tě policie neuvidí 9 s (s každou hvězdou o 3 s déle), hvězda ubude.
- Když u tebe policejní auto stojí a ty skoro stojíš 4 s, jsi **zatčen**: hledanost se zruší
  a začínáš znovu pěšky na náměstí Republiky.

## Zbraně, krádeže aut, minimapa

- **Pistole:** Q vytáhne/schová (pěšky), střílí se levým tlačítkem myši (po zachycení myši
  kliknutím) nebo E, na mobilu tlačítka Zbraň a Střílet. Míří se středem obrazovky (zaměřovač),
  postava drží pistoli před sebou. Zásah chodce ho shodí na zem (bez krve, po chvíli vstane),
  ostatní v okolí utíkají. Zasažené auto v provozu zastaví. Střelba na policii nebo poblíž ní
  a zasažený chodec zvyšují hledanost.
- **Krádež auta:** u auta v provozu, které stojí nebo jede pomalu, stiskni F (na mobilu Ukrást
  auto). Hráčovo auto dostane jeho model i barvu a staré auto zůstane zaparkované na místě
  (nejvýš 4 odstavená auta, pak mizí nejstarší). Krádež poblíž policie = +1 hvězda.
- **Minimapa** vlevo dole (na mobilu vpravo nahoře): silnice a chodníky, otáčí se podle kamery,
  žlutá šipka = hráč, bílý čtverec = tvoje auto, žlutý čtverec se „Z“ = obchod, do kterého se dá vejít (vzdálené na okraji), modré tečky = policie (při honičce blikají
  červeně a modře, vzdálená auta se drží na okraji), S = sever.

## Peníze, obchody se zbraněmi, ničení aut, poškození

- **Peníze** (vpravo nahoře, začínáš s 500 Kč): zabitý chodec upustí balíček bankovek (20–200 Kč),
  sebereš ho, když přes něj přejdeš nebo přejedeš. Popelnice (u náměstí a podél ulic) jde
  prohledat klávesou F: někdy peníze, někdy náboje, každá jednou za 2 minuty.
  Zatčení stojí pokutu 20 % peněz.
- **Obchody se zbraněmi** jsou tři: Kaufland, Lidl a Penny. Vchod poznáš podle svítících
  skleněných dveří pod nápisem obchodu a modrého kruhu na chodníku; F (na mobilu Vstoupit) tě
  pustí dovnitř. Uvnitř je prodejna (regály, lednice, pokladny) a vzadu vpravo pult se zbraněmi:
  stoupni si k němu a otevře se nabídka. Ven se jde modrým kruhem u dveří. Prodejna je jedna
  společná a stojí vysoko nad městem (`src/game/Interior.ts`). Venku se mezitím vše zastaví.
  | Zbraň | Cena | Náboje |
  | --- | --- | --- |
  | Pistole | 800 Kč (na začátku ji máš) | 24 ks za 60 Kč |
  | Samopal (rychlá palba) | 3 500 Kč | 90 ks za 150 Kč |
  | Brokovnice (8 broků) | 2 400 Kč | 16 ks za 120 Kč |
  Q přepíná vlastněné zbraně (a nakonec zbraň schová), náboje se ukazují vpravo dole.
- **Ničení aut:** auta v provozu i policejní auta mají odolnost; po dost zásazích vybuchnou
  (výbuch, záblesk, oheň a pak dlouho kouř) a zůstane z nich ohořelý vrak. Zničené policejní auto
  = +1 hvězda, policie pošle náhradu.
- **Poškození auta:** při nárazu (prudká změna rychlosti) se karoserie v místě nárazu promáčkne:
  body v okruhu kolem nárazu se posunou dovnitř s pozvolným okrajem a lehkým zvlněním plechu
  a promáčklé plochy dostanou ostré stínování. Čím silnější náraz, tím hlubší promáčklina.
  Silně poškozené auto kouří zpod kapoty. Opraví se po zatčení nebo krádeží jiného auta.

## Tuning, mapa, menu

- **Tuningové garáže** jsou dvě (autoservisy z OSM: „Tuning Blansko“ u Autoservisu severně od
  Penny a „Tuning Poříčí“). Na mapě oranžové G, před vraty oranžový kruh: zajeď do něj autem
  a zastav, otevře se nabídka.
  | Úprava | Cena |
  | --- | --- |
  | Lak (10 barev, zároveň opraví promáčkliny) | 400 Kč |
  | Disky (stříbrné, černé, zlaté, chromové, červené) | 600 Kč |
  | Snížený podvozek | 800 Kč |
  | Zadní křídlo (v barvě auta) | 900 Kč |
  | Neon pod autem (4 barvy) | 700 Kč |
  | Motor Stage 1 / 2 / 3 (+15 / +30 / +50 % výkonu a vyšší max. rychlost) | 2 000 / 4 500 / 8 000 Kč |
  | Výfuk sportovní / závodní (hlasitější, hlubší; závodní při ubrání plynu střílí plameny) | 1 500 / 3 000 Kč |
  Úpravy patří autu: ukradené auto je sériové.
- **Velká mapa:** M nebo klik / klepnutí na minimapu; je natočená na sever, šipka ukazuje směr,
  vidí se 650 m kolem. Z = obchod se zbraněmi, G = garáž, modré tečky = policie.
  2D mapa dat je teď na Shift+M.
- **Načítací obrazovka a menu:** při startu logo, ukazatel průběhu s popisem, co se právě načítá,
  a tipy. Po načtení menu: Hrát, Nastavení (grafika, zvuk, názvy obchodů), Ovládání, O hře.
  Esc ve hře otevře pauzu (svět se zastaví) s tlačítkem Pokračovat.

## Cheaty

F2 nebo klávesa ; / ` (vlevo od 1) otevře cheat menu (na mobilu Menu → Pauza a cheaty, nebo
v pauze tlačítko Cheaty). Napiš kód a stiskni Enter:

| Kód | Co udělá |
| --- | --- |
| `penize 50000` | přidá peníze (libovolné číslo, bez čísla 10 000 Kč) |
| `zbrane` | všechny zbraně a 500 nábojů do každé |
| `hvezdy 0`–`hvezdy 5` | nastaví hledanost (0 = policie odjede) |
| `tuning` | plný tuning auta |
| `oprava` | opraví promáčkliny |

## Vymyšlené značky obchodů

Kaufland, Lidl a Penny mají na cedulích nad vchodem, na cedulových věžích a uvnitř nad pultem
vymyšlená loga v podobných barvách, ale s jiným názvem a symbolem (`src/world/builders/brands.ts`):
**Nakupland** (červený čtverec s košíkem), **Levno** (modrá s žlutým sluncem) a **Halíř**
(červená se žlutým kurzívním písmem). Kreslí se vektorově na canvas, takže jsou ostrá i zblízka.
Skutečná loga ve hře nejsou. Klávesa N dál přepíná na obecné názvy.

## Dopravní značky

Ve městě stojí 503 českých dopravních značek (`scripts/lib/signs.ts` je počítá z dat, vykreslují
se v `src/world/builders/trafficSigns.ts`, dvě vykreslení na dlaždici). Stojí vpravo od vozovky
a otáčí se k řidiči, který k nim jede, spodní hrana je 2,2 m nad chodníkem:

| Značka | Kde |
| --- | --- |
| P2 hlavní pozemní komunikace (žlutý kosočtverec) | na průjezdní silnici před křižovatkou s nižší třídou |
| P4 dej přednost v jízdě / P6 stůj | na vedlejších ulicích; stop při rozdílu dvou tříd a hlavní silnici nad 60 km/h |
| C1 kruhový objezd + P4 | na každém vjezdu do kruháče |
| B20a omezení rychlosti | kde se omezení mění (30, 40, 60, 70, 80) a „50“ na konci omezeného úseku |
| IP6 přechod pro chodce | po obou stranách každého označeného přechodu (jen zebry z OSM) |
| IP4a jednosměrný provoz / B2 zákaz vjezdu | na vjezdu a na konci jednosměrky |
| IP11a parkoviště | u vjezdu na parkoviště nad 500 m² |

Stejné označené přechody jsou teď jediné, na které se maluje zebra. Konkrétní značky stop a dej
přednost z OpenStreetMap se nepodařilo stáhnout (server Overpass z prostředí nepřijímá spojení),
takže přednost se odvozuje z třídy silnic podle českých pravidel; skript `scripts/fetch-signs.ts`
je připravený na stažení skutečných značek.

## Zvuky

Všechny zvuky se syntetizují přímo v prohlížeči (Web Audio), žádné nahrávky se nepoužívají:
motor s řazením rychlostí, pískání pneumatik ve smyku, nárazy, klakson (K), policejní sirény
(hlasitost podle vzdálenosti, stereo podle směru), kroky a tichý ruch města.
Zvuk se zapne po prvním stisku klávesy nebo dotyku (pravidlo prohlížečů), vypíná se klávesou U
nebo v menu na mobilu.

## Plán

1. ✅ Setup a data
2. ✅ Svět: 3D terén, budovy, silnice, voda, stromy, streaming dlaždic, létající kamera
3. ✅ Auto: Rapier raycast vehicle, kamera za autem, kolize s budovami
4. ✅ Postava: chůze, sprint, skok, nástup a výstup z auta
5. ✅ Provoz a chodci: AI auta na grafu silnic z OSM, chodci na chodnících
   ✅ Grafika a známá místa: PBR, obloha s mraky, atlas fasád, střechy z OSM, cedule obchodů
6. Den a noc, minimapa, mise, policie

## Jak funguje 3D svět

- **Terén:** síť z výškové mapy v rozlišení 2 m (do 260 m od kamery), dál 10 m. Švy mezi
  úrovněmi detailu zakrývají svislé „sukně“ na okrajích dlaždic. Mimo načtené dlaždice je vidět
  hrubý terén celé oblasti (20 m).
- **Povrch:** silnice (včetně čar), chodníky, koleje, voda a využití území se kreslí do textury
  každé dlaždice (1024 px nablízku, 256 a 128 px dál). Silnice proto vždy přesně leží na terénu.
- **Budovy:** extrudované půdorysy sloučené do jedné geometrie na dlaždici. Malé obdélníkové domy
  mají sedlovou střechu, okna dělá procedurální textura fasády.
- **Stromy:** instancované low-poly modely, 2 úrovně detailu.
- **Výkon:** asi 300 draw calls a 0,4–0,9 M trojúhelníků. Stavění dlaždic má rozpočet 6 ms na snímek.

## Fyzika a auto

- **Kolize:** v okruhu 260 m kolem hráče jsou výškové mapy dlaždic (heightfield, 2 m) a
  trojúhelníkové sítě budov a mostů. Po mostech se dá jezdit. Okraj oblasti hlídají neviditelné zdi.
  Stromy zatím kolizi nemají.
- **Auto:** `DynamicRayCastVehicleController` z Rapieru, pohon zadních kol, 1250 kg, těžiště nízko.
  Arkádové úpravy: řízení se s rychlostí zmenšuje, přítlak roste s rychlostí, brzdy jsou
  posunuté dopředu kvůli stabilitě. Max. asi 150 km/h, 0–100 km/h asi za 7 s.
- **Fyzika** běží s pevným krokem 1/60 s.
- **Ladění:** `npx tsx scripts/dev/car-sim.ts` simuluje jízdu po rovině (zrychlení, zatáčky,
  brzdění, náraz do zdi) bez prohlížeče.

## Postava

- **Fyzika:** kinematický character controller z Rapieru s kapslí 1,7 m. Vyjde na obrubník do
  45 cm a svah do 50°, drží se země a na strmějších svazích klouže. Auto odstrčí jen lehce.
- **Pohyb:** běh 4,6 m/s, sprint 7,2 m/s, skok. Postava se natáčí do směru pohybu, kamera se
  ovládá myší.
- **Auto:** nastupuje se do 3,6 m od auta. Vystupuje se levými dveřmi, když je tam zeď, tak vpravo,
  jinak na střechu.
- **Test:** `npx tsx scripts/dev/char-sim.ts` (chůze, obrubník, skok, odstrčení auta).

## Provoz a chodci

- **Graf silnic:** generuje se z OSM (`public/data/roads.json`), rozdělený v křižovatkách. Silnice
  pro auta mají asi 68 km a respektují jednosměrky, cesty pro chodce asi 103 km. Malé izolované
  kousky sítě se zahazují.
- **Auta:** až 26 aut v okruhu asi 350 m. Jezdí vpravo podle limitů z OSM a před zatáčkou zpomalí.
  Drží odstup od aut, chodců i hráče a v křižovatce si ji „zarezervují“, takže nevjedou do
  sebe. Když stojí za překážkou 8 s, otočí se. Ve fyzice jsou kinematické kvádry, takže do nich
  hráč může narazit. Na obrazovce jsou to 2 instancované meshe.
- **Chodci:** až 60 chodců chodí po chodnících vedle ulic a po pěšinách. Před rychlým autem uskočí,
  a když je auto srazí, upadnou a po chvíli vstanou. Vykreslují se 6 instancovanými meshi.

## Grafika a známá místa

- **Osvětlení:** fyzikální materiály (PBR), atmosférická obloha s mraky (Preetham, doplněk three.js)
  a z ní spočítaná environment mapa, takže okna, auta a voda odrážejí nebe.
- **Post-processing:**
  - vysoká kvalita: ambient occlusion (GTAO), bloom, SMAA, stínová mapa 4096
  - střední: bloom, SMAA, stíny 2048
  - nízká: bez efektů a stínů
  - Volba se mění klávesou G a pamatuje se v prohlížeči. Když hra po načtení běží pod 32 fps,
    kvalita se sama sníží o stupeň.
- **Fasády:** procedurální atlas s 8 styly (omítka, panelák, staré město, průmysl, sklo,
  supermarket, kostel/zámek, garáž) a zvláštním přízemím (výlohy u obchodů a restaurací). Styl se
  volí podle typu budovy, počtu podlaží, polohy (staré město kolem náměstí) a účelu z OSM.
- **Střechy:** podle `roof:shape` z OSM. Sedlové, valbové a jehlanové se dělají přesně, složité
  půdorysy dostanou přibližnou mansardu. Barvy se berou z `building:colour` a `roof:colour`.
- **Známá místa** (`src/world/landmarks.ts`):
  - zámek: výška, okrová fasáda, valbová střecha
  - kostel sv. Martina a dřevěný kostel sv. Paraskivy: věž
  - stará vodárenská věž
  - radnice, soud, nádraží a supermarkety: styl podle účelu
  - Výšky a věže jsou přibližné, protože OSM je nemá.
- **Cedule:** obchody, restaurace, banky, lékárny, pumpy a památky mají cedulku s názvem z OSM na
  stěně směrem k ulici. Je to jen neutrální text, bez log a firemních barev. Klávesa N přepne na
  obecné názvy („Supermarket“, „Lékárna“…). Pro případné vydání hry doporučuji obecné názvy,
  protože názvy obchodů jsou ochranné známky.
- **Detaily:** jemná textura terénu zblízka, koruny stromů z více shluků s pohybem ve větru,
  animovaná vodní hladina a pouliční lampy podél ulic (instancované).

## Plynulost

- **Textury povrchu** se kreslí ve Web Workeru (OffscreenCanvas) a na GPU se nahrává nejvýš
  jedna za snímek.
- **Shadery** se před startem předkompilují pro všechny druhy objektů („Připravuji grafiku…“),
  takže se hra nezasekne, když poprvé uvidíš vodu, cedule nebo provoz.
- **Změna kvality** překompiluje materiály jen při zapnutí nebo vypnutí stínů.
- **Kolize** se stavějí nejvýš pro 2 dlaždice za snímek.

## Mobil a tablet

- **Ovládání:** na dotykových zařízeních se zobrazí joystick vlevo (objeví se tam, kam položíš
  palec). Rozhlížíš se tažením prstu kdekoli jinde na obrazovce, obojí jde současně.
- **Tlačítka vpravo** se mění podle situace:
  - pěšky: Skok, Sprint, Nastoupit
  - v autě: Ruční brzda, Vystoupit, Na kola
  - ve volné kameře: Nahoru, Dolů, Sem
- **Menu** vpravo nahoře: kvalita grafiky, volná kamera, provoz, názvy obchodů, 2D mapa.
- **Výkon:** telefony začínají na nízké kvalitě. Dohled je 1 km, textury povrchu jsou menší
  a ve městě je nejvýš 12 aut a 24 chodců.

## Realističtější vzhled a stabilita (z listopadu 2026)

- **Střechy** mají barvu změřenou na ortofotu ČÚZK. Bere se střední jas uvnitř půdorysu
  a přiřadí se nejbližší skutečná krytina (pálená taška, břidlice, beton, plech…), takže stíny
  a opar barvu nezkreslí.
- **Terén** má pod povrchem rozmazané ortofoto (2,5 m/px), takže louky, pole a lesy mají skutečné
  barvy. Silnice, chodníky a voda se kreslí přes něj.
- **Fasády:** atlas 256 px na pole a tři řady:
  - patro, přízemí a přízemí se vchodem
  - hloubka oken, parapety, sokl, balkony paneláků
  - každé okno má jiný odstín (záclony, tma, odlesk) a stěna je u země zašpiněná
- **Stabilita:**
  - Graf silnic se už nezasekne na konci jednosměrky. Dřív to po chvíli vyhodilo chybu
    a hra zamrzla.
  - Chyba v provozu ani v chodcích už nezastaví celou hru.
  - Zastaralé úlohy kreslení textur se ruší. Dřív držely v paměti staré dlaždice, takže
    paměť rostla zhruba o 0,6 MB/s.
  - Neúspěšné načtení dlaždice se zkouší znovu po 5 s.

## Náměstí Republiky a městské detaily

- **Náměstí Republiky** (u startu) je postavené podle fotografií z ulice dodaných hráčem (sloužily
  jen jako vzor). Je to dlouhá dlážděná plocha mezi dvěma pruhy parkovišť, která vede od ulice se zebrou
  a sloupky (jihozápad) rovně ke žluté budově s pilastry (budova Komerční banky, OSM 253861544).
  Osa je asi o 28° natočená vůči mřížce mapy a byla odvozená z hráčova screenshotu se šipkami. Na ploše jsou dvě pole fontán
  ze země, dvě řady kvetoucích pyramid, lavičky a stromořadí. Ortofoto i OSM jsou starší než
  přestavba náměstí, proto jsou tam pořád parkoviště a auta se na ploše náměstí negenerují.
  Sousední park se čtyřmi kruhovými záhony a stromy zůstal (`src/world/scenes.ts`).
- **Zámek Blansko** podle fotografií:
  - bílá fasáda s okrovými šambránami a červená střecha
  - hodinová věž s ciferníky
  - renesanční štít
  - okrouhlá kamenná bašta
  - kamenný portál brány
  - Prvky jsou umístěné podle obrysu z OSM (`src/world/builders/landmarkExtras.ts`).
- **Wanklovo náměstí** (pěší ulice od náměstí Republiky na jihozápad): dlažba, dvě řady malých
  kulatých stromů uprostřed, lavičky a koše (podle Street View a 3D mapy).
- **Kaufland a Lidl (Na Řadech / Poříčí)** podle fotografií z parkoviště:
  - tmavě šedá hala s markýzou a vysokou čtvercovou cedulí (pylonem) u vchodu
  - dlouhá bílá hala s modrou částí na východní straně parkoviště
  - naproti řada obchodů s oranžovým a tmavým obkladem, průběžnou markýzou a pylonem se jmény nájemců
  - šipky a přerušované čáry v uličkách, vysoké šedé lampy se dvěma rameny, mladé stromky
  - Cedule mají jen obyčejný text bez log a firemních barev (N přepne na obecné názvy).
- **Most z Fügnerovy přes Svitavu a trať**: bílý ocelový obloukový most se dvěma žebry, ztužením
  nahoře a křížícími se závěsy. Okolí: Penny (bílá patrová budova s červeným vchodem a pylonem),
  hala JYSK s červenou sedlovou střechou a vysoký žlutý panelový dům.
- **Parkoviště** mají namalované bílé čáry stání a auta stojí v nich; uličky zmapované jako
  obslužné cesty zůstávají volné.
- **Rámy oken, parapety a dveře** zůstávají bílé a nepřebírají barvu fasády (maska obarvení
  v modrém kanálu atlasu drsnosti).
- **Po celém městě:**
  - plná parkoviště zaparkovaných aut s kolizemi
  - lavičky a koše u pěších ploch a keře u bytových domů
  - červené lampy se zahnutým ramenem
  - dlažba v shaderu na chodnících, náměstích a parkovištích
  - stromy rozpoznané na ortofotu tam, kde je OSM nemá
- **Fasáda „sorela“** (bytové domy z 50. let): žluté, okrové a béžové omítky, bílá okna, balkony
  nad sebou ve stejných osách a tmavý sokl.
- **Vzdálenost:** drobnosti se kreslí jen nablízku (do 260 m, na mobilu 200 m), lampy a cedule
  do střední vzdálenosti.
- **Data z OSM:** dotaz už obsahuje lavičky, fontány, sloupky a lampy. Projeví se při příštím
  stažení dat, až bude Overpass dostupný.
- **Ladění:** `npx tsx scripts/dev/ortho-crop.ts x0 z0 x1 z1 out.jpg` vyřízne ortofoto
  s mřížkou pro umisťování scén.

## Podle snímků z Mapillary

Zhruba 45 snímků z ulic Blanska (2021–2023, Mapillary, CC BY-SA 4.0) posloužilo jen jako
vizuální předloha. Do hry ani do repozitáře se nedostaly. Podle nich vzniklo:

- **Zebry** všude, kde pěší cesta z OSM kříží ulici.
- **Opotřebený asfalt:** záplaty a praskliny v shaderu terénu.
- **Stromořadí** podél hlavních a obytných ulic (`STREET_TREE_ROADS` v build-chunks).
- **Lampy:** červené se zahnutým ramenem v centru, moderní šedé LED na okrajích a v průmyslu.
- **Mosty** s modrým ocelovým zábradlím.
- **Kočičí hlavy a dlažba** u silnic se `surface=sett/cobblestone/paving_stones`.
- **Barvy domů:** pastelové barvy opravených domů (mátová, růžová, oranžová).

Token k Mapillary API je uložený jen v nastavení prostředí (síťové tajemství), ne v kódu.

## Telefon, taser, služebna

- **Tab** (nebo tlačítko *Telefon*) otevře chytrý telefon s plochou (hodiny, počasí, zůstatek) a aplikacemi:
  - *Telefon*: kontakty *Moje auto* (přijede na nejbližší silnici), *Odtahovka* (opraví a přiveze auto, 600 Kč), *Záchranka* (doplní zdraví, 400 Kč), *Advokát* (smaže hledanost, 1 500 Kč za hvězdu), *Mamka* a *Petr* (rady). Hovor se vytáčí, spojí a ukončí; záložky *Nedávné* a *Klávesnice* (fungují 155, 112, 158, 150, 156). Klávesy 1–4 jsou rychlá volba.
  - *Zprávy*: SMS, které hra posílá při událostech (začátek hry, hledanost, zatčení, nemocnice), s rychlými odpověďmi. Když je telefon zavřený, ukáže se upozornění v rohu.
  - *Banka*: zůstatek a výpis všech pohybů peněz (platby za hovory, nákupy, nalezené peníze).
  - *Mapa*: mapa severem nahoru se zoomem a seznam nejbližších obchodů se zbraněmi a garáží se vzdáleností a směrem.
  - *Fotoaparát* a *Galerie*: snímky hry s datem, uložení do počítače.
  - *Počasí* a *Nastavení* (zvuk, provoz, stíny, kvalita, názvy obchodů, tapeta). Baterie se v autě nabíjí.
  - Backspace = zpět, Enter = vyfotit / vytočit číslo.
- Policisté pěšky nosí taser (dosah asi 9 m) a nikdy nestřílí na auto. Zásah tě na pár sekund složí na zem a policista ti nasadí pouta.
- Po zatčení tě odvezou na služebnu PČR Na Řadech (pokuta 20 %, auto stojí venku). Při nule zdraví se probudíš z nemocnice na náměstí Republiky.
- Částice ohně a kouře mají omezenou velikost na obrazovce a u kamery mizí (dřív ji zahltily a hra se při výbuchu sekala).

## Offline / multiplayer, ukládání a garáž

V hlavním menu se vybírá **Offline** (hraješ sám) nebo **Multiplayer** (s ostatními). Přepnout jde
i během hry v pauze (Esc). Žádné přihlašování: přezdívku si nastavíš v menu (*změnit*).

- **Uložení hry** je v prohlížeči (localStorage): peníze, zbraně, náboje, zdraví, poloha a auto,
  kterým jezdíš. Ukládá se samo každých 20 s, po nákupu nebo tuningu a při zavření karty.
- **Vlastní garáž** (5 míst, taky v prohlížeči): zelený kroužek kousek západně od náměstí (**D** na
  mapě). Zastav v něm autem a můžeš auto zaparkovat (i ukradené, uloží se s tuningem) nebo vyjet
  s jiným. V telefonu aplikace *Garáž* přistaví kterékoli auto z garáže.
- **Multiplayer** (Supabase Realtime, kanál `blansko-world`): hráči se vidí navzájem (postava nebo
  auto s tuningem, jmenovka se zdravím, zelené tečky na mapě, aplikace *Hráči*). Můžou se střílet
  a srazit autem; zabití jiného hráče dá 250 Kč. Provoz, chodci a policie jsou u každého vlastní.
  Hra běží celá v prohlížeči, takže stav hráče není ověřovaný serverem.

## Velvet Club, postavy a značky

- **Velvet Club** (K na mapě, kousek od domácí garáže): neonový vchod na fasádě, uvnitř sál s hlavním
  kruhovým pódiem, molem a tyčemi, LED okraji, zrcadlovou koulí a reflektory, bar s barmanem,
  pohovky, stolky s hosty, DJ a vyhazovač. Tanečnice (v klubových kostýmech) tančí různé sestavy.
  U baru F otevře nápojový lístek (pivo, prosecco, gin s tonikem, mojito, cuba libre, slivovice,
  limonáda): postava se napije (animace se sklenicí), alkohol přidá opilost – kamera se houpe,
  obraz se rozmaže, chůze i řízení ujíždí; za pár minut vyprchá. U pódia F = spropitné (100 Kč).
  Tanečnice mají ženskou postavu a prádlo (podprsenka a kalhotky). V klubu hraje syntetizovaná
  hudba. Kód: `src/game/Club.ts`, vchod v `src/world/builders/signs.ts`.
- **Postavy** (`src/character/HumanRig.ts`): procedurální model s lokty, koleny, dlaněmi, obličejem
  (oči, obočí, nos, ústa, uši) a účesy (krátké, dlouhé, drdol, culík, kšiltovka, holá hlava),
  trička/dlouhé rukávy, kraťasy, štíhlá/mohutná postava a výška. Animace: chůze, běh, postávání
  (dýchání, rozhlížení), skok, míření, tanec, sezení, ležení. Chodci se kreslí instancovaně
  (jeden instancovaný mesh na část těla pro všechny).
- **Značky** nemají kolizi: auto je při přejetí povalí (animace pádu) a za 45 s se zase postaví.

## Bowling Blansko

Skutečná budova bowlingu (Dvorská 2388/4, OSM budova 253809813, B na mapě) má na fasádě oranžovou
ceduli a vchod. Hala uvnitř je podle fotek: 8 drah, malba moře se západem slunce nad kuželkami,
vracečky s barevnými koulemi, monitory se skóre, červený běhoun, šedý koberec s oranžovými stolky
a dřevěnými židlemi, bar a hosté. Dráha 6 je hratelná (F u dráhy, 120 Kč): A/D posun, Q/E míření,
podržet mezerník = síla, pustit = hod. Koule a kuželky jsou fyzikální tělesa (Rapier), skóre podle
pravidel (10 kol, strike, spare, bonusy v 10. kole). Kód: `src/game/Bowling.ts`.

## Mapa a navigace

Minimapa vlevo dole je ve stylu GTA: tmavá mapa s budovami, vodou, parky a lesy (dokreslují se,
jak se načítá město), šedé silnice, ikony míst, tvoje auto, policie, ostatní hráči a pruh zdraví.
Velká mapa (M nebo klik na minimapu) se dá posouvat a přibližovat; klik do ní nastaví cíl
(znovu klik na cíl ho zruší). Navigace najde nejkratší cestu po silnicích (v autě dodržuje
jednosměrky), ukáže ji fialově, hlásí další odbočku a vzdálenost a v cíli stojí fialový světelný
sloup. Cíl jde nastavit i v telefonu (Mapa: klepnutím, nebo tlačítkem ➤ u místa v okolí).

## Vzhled budov

- **Fasády** (`src/render/facades.ts`): okna jsou opticky zapuštěná (parallax – sklo se kreslí
  ~16 cm za rovinou zdi, pod úhlem je vidět ostění), omítka má jemnou plastičnost (bump), stěny
  mají stékající špínu a skvrny, u země jsou tmavší. Zateplené paneláky dostávají barevné pruhy,
  pásy nebo šachovnici (barva podle budovy).
- **3D detaily** (`src/world/builders/buildingDetails.ts`, jen zblízka): sokl, římsy, atiky
  s oplechováním, kordonové římsy u starých domů, okapy a čela pod šikmými střechami, svody na
  rozích, balkony na panelácích a sorele (přesně na balkonových osách fasády), komíny, střešní
  okna, vikýře u rodinných domů, vzduchotechnika a strojovny výtahů na plochých střechách
  a pruhované markýzy nad obchody. Stěny sdílené se sousední budovou detaily nedostávají.
- **Rozmanitost**: šířka okenních os a výška pater podle typu budovy (paneláky nižší patra,
  staré město vyšší, průmysl širší) s náhodnou odchylkou pro každý dům.

## Sportovní auta (Blender)

`scripts/blender/sportscars.py` staví v Blenderu tři sportovní auta (vlastní návrhy bez log
a značek) a exportuje `public/data/models/sportscars.glb`:

- **Rosso** – supersport s motorem uprostřed: nízká dlouhá příď, kabina posunutá dopředu,
  široké zadní blatníky, boční sání, žaluzie na víku motoru, kulatá zadní světla, 4 výfuky.
- **Stoccarda GT** – kupé s motorem vzadu: kulatá světla na zvednutých předních blatnících,
  splývavá záď, široké zadní boky, ducktail spoiler, světelný pás přes celou záď.
- **Liftback RS** – rychlý rodinný liftback (inspirovaný Octavií 3 RS, ale bez značky): hranaté
  světlomety, černá maska s rámečkem, velká spodní sání s mlhovkami, světla ve tvaru C,
  černý spoiler na víku, difuzor, dva výfuky a červené třmeny.

Karoserie je lisovaná z příčných řezů a vyhlazená subdivision surface, detaily (světla, sání,
mřížky, linie dveří) se promítají na hotový povrch; kola mají paprsky, kotouče a třmeny.
Spuštění bez otevírání Blenderu: `pip install bpy` a `python scripts/blender/sportscars.py`
(`PREVIEW_DIR=složka` vyrenderuje náhledy). Ve hře jezdí vzácně v provozu a stojí na
parkovištích; cheaty `rosso`, `gt` a `rs` je dají hned. Sportovní auta mají silnější motor
(výkon ×2,1 Rosso, ×1,8 GT, ×1,4 RS) a tuning motoru se k tomu ještě násobí.

## Privát ve Velvet Clubu

Vzadu vlevo v klubu je za rudým závěsem s neonem „Privát“ pult madam Simony. U ní (F) si vybereš
dívku – Nikol (1 500 Kč), Vanessa (2 500 Kč) nebo Lara (4 000 Kč). Dívka tě odvede do pokoje
nahoře: velká postel s čalouněným čelem a saténovým povlečením, okvětní lístky růží, lampičky,
šampaňské, neonové srdce. Posadíš se na postel, ona ti zatančí soukromý tanec, přisedne si, světla
se ztlumí a obraz zčerná („O hodinu později…“) – víc hra neukazuje. Pak máš zdraví na 100, dívka ti
z postele zamává a zeleným kruhem u dveří se vrátíš do klubu. F scénu přeskočí. Kód:
`src/game/Privat.ts`.

## Autosalon

Ve skutečné budově Top Autosalon Blansko na Svitavské (OSM budova 253974415, A na mapě) je
prosklený showroom s tmavou tabulí „TOP AUTOSALON“ a pylonem u předního dvora. Uvnitř se na
třech svítících točnách otáčejí Liftback RS (35 000 Kč), Stoccarda GT (80 000 Kč) a Rosso
(120 000 Kč), u každého stojí cenovka; u recepce prodavač, u aut zákazníci. Když dojdeš k autu,
otevře se nabídka: parametry, výběr barvy (auto na točně se hned přebarví), **Koupit** (auto se
uloží do tvé garáže a čeká před salonem, sedíš rovnou za volantem) nebo **Zkušební jízda
zdarma** (auto se do garáže neuloží). Auto se postaví na volné místo (fyzikální test, aby
nestálo na zaparkovaném autě). Kód: `src/game/Dealer.ts`.

## Den a noc, počasí

Hodiny běží (1 herní hodina = 1 minuta, vpravo nahoře): slunce vychází v 5:00 a zapadá ve 21:00.
V noci svítí okna domů, pouliční lampy (nejbližší skutečně osvětlují ulici), světla aut a hvězdy.
Počasí se střídá (jasno, oblačno, déšť, bouřka s blesky, mlha); v dešti je silnice mokrá a lesklá.
Cheaty `cas 22` a `pocasi dest`. Kód: `src/render/DayNight.ts`, `NightLights.ts`. Na loukách a
trávnících u hráče roste 3D tráva, která se vlní ve větru (`src/world/builders/grass.ts`); za autem
na polních cestách se práší.

## Aktivity jako v GTA (klávesa J)

- **Práce:** taxi, rozvoz pizzy (na čas), kurýr, odtahovka (porouchané auto táhneš za sebou). Žlutý
  kruh = vyzvednutí, pak GPS do cíle, výplata podle vzdálenosti a rychlosti. Práce jdou za sebou,
  dokud je neukončíš.
- **Pouliční závody** (R na mapě): Blansko → Jedovnice, okruh Blanskem, Kuničky sprint, Krasové
  serpentiny. Zastav ve fialovém kruhu, odpočet, tři soupeři, checkpointy; výhra 3 000 / 1 500 / 500 Kč
  a rekordní časy.
- **Rádio v autě (B):** Blansko FM, Rádio Kras, Noční Jazz – vlastní syntetizovaná hudba.
- **Palivo a benzínky (P na mapě):** plná nádrž vydrží asi 30 km; zastav v oranžovém kruhu a natankuj,
  myčka opraví plechy.
- **Bankomaty** u bank a benzínek (F): peníze na účtu ti po smrti ani zatčení nikdo nevezme.
- **Přepadení obchodu:** se zbraní v ruce u pultu obchodu se zbraněmi F – kasa, ale 3 hvězdy.
- **Zatčení** zabaví zbraně, **smrt** stojí 10 % hotovosti (nemocnice).
- **40 sošek krasu** schovaných po mapě (500 Kč, za všechny bonus 20 000 Kč), **skokánky** na
  venkovských silnicích a odměna za každý velký skok (se zpomaleným záběrem).
- **Filmová kamera (C):** záběry od silnice, z boku, z kapoty a z vrtulníku; zpomalení při tvrdé nehodě.
Kód: `src/game/Activities.ts`, `src/audio/Radio.ts`.
