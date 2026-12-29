# FlyTally — import letů z online zdrojů

Stav k 29. 12. 2026. Vstup do aplikace je **Add flight → Import ADS-B flights** na adrese `/flights/inbox`. V **My fleet** vyberte uložené letadlo nebo přepněte na **Other aircraft** a napište registraci. Bez uloženého letadla se otevře rovnou druhá možnost. Datum se zadává v UTC. U každého letu porovnejte čas prvního a posledního bodu, náčrt trasy se severem nahoře a výškový profil ve stopách. Pohyb po grafu zvýrazní odpovídající polohu. Náhled označuje blízká letiště do 2,5 km, mezery nad minutu nepřemosťuje. Pro nový stroj se po **Review** nabídne založení profilu s předvyplněnou registrací. Vyhledáním se letadlo do knihovny nepřidá.

Přepínač **Check this aircraft daily** zapíná automatické vyhledávání. Jednorázový dotaz dříve zapnuté sledování nevypíná. **Disconnect** odstraní vazbu i její dočasné stopy. Uložené lety zůstanou v deníku.

## Doporučení pro spuštění

1. **První provoz bez placeného API.** Na serveru FlyTally stačí stávající PostgreSQL, funkční přihlášení a `CRON_SECRET` pro plánovač. Pro adsb.lol a základní vyhledání ICAO24 není potřeba klíč. Nové tabulky vytvoří `ensureInbox()` pod databázovým zámkem při prvním použití. Pro ruční import není nutné čekat na cron. Po nasazení je ruční import dostupný přihlášeným uživatelům.
2. **Po přistání** zvolit letadlo, datum a **Find flights**. Pokud se adresa nezjistí, vyplnit šest hexadecimálních číslic z odpovídače. Nejde o typ jako C172 ani čtyřmístný squawk. U pronájmů a aeroklubových letadel ověřit konkrétní časový úsek. Do schránky mohou přijít i lety jiných pilotů stejného letadla.
3. **Automaticky** spustí `vercel.json` v 00.07 UTC chráněný GET `/api/cron/flights`. Zpracovává předchozí den UTC, uklidí expirovaná data a založí požadavky na archiv pro sledovaná letadla. Odpověď ukáže `checked`, `failed` a `remaining`. Kód 207 znamená neúplný běh. Testovat s platným Bearer tokenem, chybějící token musí dát 401. Skutečná přesnost času závisí na [plánovači](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs).
4. **Archiv a živé zdroje** jsou samostatné procesy Node 24. Spouštět z kořene repozitáře s přístupem k téže databázi, proměnné prostředí předat procesům přes správce tajných údajů. Nespouštět trvalý TCP sběr v HTTP funkci. Jednoduchý začátek je stroj, který už provozujete. Žádné automatické pořízení serveru, předplatného nebo API klíčů se neprovádí.
5. **Ověření pilotem.** Ve schránce otevřít **Review**, potvrdit účast, zkontrolovat mapu, letiště, přistání a časy. **Dismiss** skryje návrh, **Restore** ho vrátí. Návrh nezakládá pilotovi žádné hodiny. Zápis i případná certifikace vyžadují výslovné rozhodnutí pilota přes existující formulář.

## Zdroje

| Zdroj | Rozhraní a aktivace | Co se skutečně získá |
| --- | --- | --- |
| [adsb.lol](https://api.adsb.lol/api/openapi.json) | Výchozí, volitelně `ADSB_LOL_API_KEY` | `/1/trace/full/{icao_hex}` vrací dostupnou stopu, bez volby historického data. Vybere se požadovaný den UTC. `/v2/reg` slouží jako záloha při hledání adresy. |
| [tar1090-db](https://github.com/wiedehopf/tar1090-db) | Po neúspěšném hledání v adsbdb | Komprimovaný číselník registrací a adres načtený na serveru na 24 hodin. Zápisy s pomlčkou i bez ní se porovnávají stejně. Při více adresách se ověří ještě aktivní provoz. |
| [adsbdb](https://www.adsbdb.com/) | Automaticky při chybějící adrese | Převod registrace na ICAO24. Současné přiřazení nemusí platit pro historický let. |
| [ADS-B Exchange](https://www.adsbexchange.com/api/aircraft/v2/docs/openapi.json) | `ADSBX_API_KEY` | readsb `traces` pro dnešek a `traces-hist` pro dřívější datum. |
| [Flightradar24](https://fr24api.flightradar24.com/docs/endpoints/flight-summary) | `FR24_API_TOKEN` | Flight Summary Light podle registrace a dne, pak [Flight Tracks](https://github.com/Flightradar24/fr24api-sdk-python/blob/main/src/fr24sdk/resources/flight_tracks.py) podle `fr24_id`. |
| [OpenSky](https://openskynetwork.github.io/opensky-api/rest.html) | `OPENSKY_CLIENT_ID` a `OPENSKY_CLIENT_SECRET` | OAuth2, přehled letů a experimentální `tracks/all`. Body mohou být řídké. |
| [FlightAware AeroAPI](https://www.flightaware.com/aeroapi/portal/documentation) | `FLIGHTAWARE_API_KEY` | Vyhledání podle registrace a poloha podle `fa_flight_id`. Starší data používají větev history. |
| [Archiv adsb.lol](https://www.adsb.lol/docs/open-data/historical) | `node tooling/online-archive.mjs --pending` | Jeden nejnovější nevyřízený den na každé spuštění. Pro cílenou dávku například `node tooling/online-archive.mjs 2026-12-28`. |

Klíče patří jen na server. Vyplnění proměnných zapíná poskytovatele pro ruční i plánované hledání a podle tarifu může spotřebovávat kredity. U FR24, FlightAware a OpenSky je zpracování omezené na nejvýše 12 historických letů na dotaz a první stránku výsledků. Technická dostupnost se liší podle konkrétního účtu. Při chybě jednoho poskytovatele zůstanou výsledky ostatních dostupné.

### Živý sběr

`node tooling/online-live.mjs` běží průběžně. Pro kontrolu HTTP zdrojů lze přidat `--once`. Výchozí interval je 30 sekund, minimum 15 sekund, nastavuje ho `ONLINE_POLL_SECONDS`. Delší seznam letadel může cyklus prodloužit. Proces sleduje pouze přihlášená letadla. Živé zdroje doplní polohy od okamžiku zapnutí, starší výpadky samy nedoplní.

| Zdroj | Konfigurace |
| --- | --- |
| Vlastní přijímač [readsb](https://github.com/wiedehopf/readsb/blob/dev/README-json.md) | `READSB_URL` ukazuje na vlastní `aircraft.json`. Největší přínos má přijímač na domovském letišti v dosahu pojíždějících letadel. |
| [ADSBHub](https://www.adsbhub.org/howtogetdata.php) | `ADSBHUB_ENABLED=1`, TCP na `data.adsbhub.org:5002` z povolené IP napojené stanice. Zpracovává polohy SBS MSG 2 a 3 s UTC časem. |
| [OGN](https://wiki.glidernet.org/wiki:ogn-flavoured-aprs) | `OGN_USER` a `OGN_REGION` ve tvaru `50/14/150` pro zeměpisnou šířku, délku a poloměr v km. APRS. Přímá shoda ICAO nebo explicitní `OGN_FLARM_MAP` ve tvaru JSON s malými písmeny, například `{"aabbcc":"abcdef"}`. Ignoruje stealth a no-track. |
| [adsb.fi](https://github.com/adsbfi/opendata) | `ADSBFI_ENABLED=1`, aktuální poloha podle ICAO24. |
| [Airplanes.live](https://airplanes.live/api-docs/) | `AIRPLANES_API_KEY`, v2 hex. |
| [SafeSky](https://docs.safesky.app/books/safesky-public-api-for-traffic/page/6-beacon-api) | `SAFESKY_API_KEY`, pouze ADS-B a Mode S se shodným ID. Plochy ADVISORY se nikdy nepovažují za polohu. |
| TheAirTraffic | Volitelný vstup přes `THEAIRTRAFFIC_URL` a `THEAIRTRAFFIC_KEY`. Předpokládá přidělený HTTPS endpoint nebo vlastní převodník s `x-api-key`, formátem readsb a případným zástupným textem `{hex}`. Nativní rozhraní nebylo ověřeno. |

## Jak vznikne jedna stopa

- `lib/online/providers.ts` a `live.ts` převádějí měření na čas UTC v ms, WGS84, výšku v metrech a značky původu. readsb používá čas základny a relativní sekundy. Výška „ground“ má vlastní příznak, při vstupu do existujícího GPS detektoru používá jeho značku 0. Tlaková a geometrická výška nemají stejnou referenci. Příznak geometrické výšky se u známých měření zachovává, korekce podle QNH se neprovádí.
- `lib/online/track.ts` slučuje měření po časových shlucích kratších než sekunda. Preferuje čerstvou přímou ADS-B polohu, kontroluje rychlost a návaznost. Nevytváří fiktivní polohy v mezerách. Zdroj každého vybraného bodu jde s ním do `flight_tracks.coordinates_json`. Mezera delší než minuta se ukáže ve schránce. Mapa může spojit krajní skutečné body úsečkou.
- `suggestedSplits()` a `hasAirborneMovement()` oddělí pravděpodobné lety. Nejde o důkaz, že pilot letěl. Při přechodu přes půlnoc UTC jsou dny samostatné a pilot musí zkontrolovat části. Pro souvislý záznam přes půlnoc lze použít palubní GPS.
- `lib/online/store.ts` drží u účtu vazbu na vlastní aktivní letadlo a pro každý den jednu dočasnou řadu. Načítá se jen vybraný úsek. Při změně verze během kontroly je potřeba návrh znovu otevřít. Server sestaví vstup pro stávající GPS validaci z vlastní kopie. Označení úseku za uložený a zápis letu i trasy probíhají v jedné transakci. Pozdější synchronizace nepřepisuje uložené lety.
- Výchozí doba pro dočasné body a historii rozhodnutí je 14 dní od založení řady. Po expiraci se přestanou zobrazovat, fyzické mazání provádí cron. Odpojení odstraní dočasné řady ihned. Trvalý deník se řídí stávajícím životním cyklem aplikace.

## Kolik dat a jak škálovat

Dne 29. 12. 2026 jsem naměřil podle [přehledu vydání](https://github.com/adsblol/globe_history_2026/blob/main/RELEASES.md) u jedné kopie prod-0 za 29. 11. až 28. 12. celkem 96 918 MiB, tedy 94,65 GiB. V červenci 113,15 GiB. V seznamu dokonce chybělo prod-0 pro 6. 5. Celosvětové trasy bych do Neonu neukládal. Při modelových 100 aktivních letadlech, 2 hodinách pohybu denně, intervalu 8 sekund a 180 bajtech na bod vychází čtrnáctidenní zásoba asi na 216 MiB před režiemi PostgreSQL a záloh. Skutečnost závisí na hustotě bodů a délce pozemní stopy.

Pracovní proces stahuje části jednoho doporučeného denního TARu postupně do paměti. Ponechá jen vyžádané stopy. Archiv je velký i pro jediný dotaz, proto zapínat dávkově, například po 05.00 UTC. Osm kontrolovaných vydání prod-0 za 21.–28. 12. vyšlo mezi 03.25 a 03.31 UTC následující den. Čas není garantovaný. Při opakovaném zájmu o stejné datum se vyplatí index offsetů v TARu. V [ověřeném vydání](https://github.com/adsblol/globe_history_2026/releases/tag/v2026.12.28-planes-readsb-staging-0) odpověděl HTTP Range kódem 206 a jediný gzip záznam měl 24 825 bajtů. Samostatný test indexu je v `docs/research/adsb-archive.py`. Provozní proces zatím dělá sekvenční průchod.

[Limity adsb.lol](https://www.adsb.lol/docs/open-data/api) při měření činily 500 dotazů denně bez klíče, 1 000 pro adhoc a 7 200 s limitem 2 GB pro feeder. V krátké sérii se objevilo 429 i při volné denní kvótě. Aplikace odděluje dotazy a ukládá pauzu po 429. Jeden běh cronu stihne přibližně 30 kontrol při rychlé odezvě. Pro větší flotilu zpracovat frontu přes archivní proces a sledovat `remaining`. Přenosy a databáze mohou stát peníze i při nulové ceně API.

## Měření a ověření

V oddělené lokální databázi jsem 29. 12. 2026 zpracoval jeden celý archiv z 11. 9. 2026. Průchod třemi částmi trval asi 16 minut a 47 sekund. Proces nalezl požadovanou adresu a po opětovném spuštění přeskočil vyřízenou úlohu. Šlo o technickou zkoušku s testovací adresou. I adresa z testovacích dat se v reálné síti může objevit. Když v záznamu schází registrace, vyhledání spoléhá na adresu a ověření pilotem. Test nedokládá správné přiřazení osoby ani konkrétního letadla.

`node docs/research/adsb-sample.mjs` vybral z viditelných malých typů do 60 NM, pod 10 000 ft a nad 25 kt nejvýše osm letadel na oblast. Zahrnuje pouze stroje, které už síť viděla. Čísla nevyjadřují pokrytí všech skutečně provedených letů.

| Oblast | Stopy / dotazy na stopu | Obsahovaly MLAT | Obsahovaly ground | Alespoň jedna mezera nad 60 s |
| --- | ---: | ---: | ---: | ---: |
| Střední Čechy | 8/8 | 6 | 2 | 7 |
| Alpy | 3/3 | 2 | 0 | 0 |
| Florida | 8/8 | 0 | 3 | 8 |

Mezera může zahrnovat i přestávku mezi několika lety. Pro ověření přesnosti porovnat s dobrovolně poskytnutými palubními GPS záznamy a známými časy, včetně letů bez jediného nalezeného bodu. Měřit podíl nalezených letů, úplnost prvních a posledních dvou minut, chyby letišť a časů, falešná přistání a slučování různých letů. Porovnat každý zdroj samostatně se sloučenou stopou na stejných letech. Automatické rozpoznání krátkých okruhů, nízkých průletů a letů bez odpovídače zůstává omezené.

Pro regresi slouží `npm test` a `tests/integration/postgres-gps-import-actions.test.ts` na jednorázovém lokálním PostgreSQL. Reálný průchod využil adsbdb, adsb.lol a oddělenou testovací databázi. Ostatní zdroje mají testy formátů nebo simulovaných odpovědí. Dostupnost skutečných placených účtů a přijímačů je třeba ověřit s přidělenými přístupy.
