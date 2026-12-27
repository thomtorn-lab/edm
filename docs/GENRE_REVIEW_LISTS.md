# Genre review lists R1–R4 (forberedt, ingen dataændringer)

Snapshot: read-only Production-udtræk 2026-10-24 (inspect-source run 40095581932). Der er ikke foretaget nye Production-kørsler. Listerne kan være forældede for events oprettet eller rettet efter snapshottet. Brug admin-editoren som sandhedskilde.

**Regler for gennemgangen**
- Alle rettelser laves manuelt af en admin i den eksisterende event-editor. Intet ændres automatisk, og admin-låste valg bevares, indtil en admin selv vælger noget andet.
- Editoren tillader kun gyldige kombinationer (højst 2 forskellige tags, Electronic / Other kun alene). En eksisterende ugyldig kombination vises med en advarsel og blokerer ikke andre redigeringer.
- "Tekstforslag" er den nye tekstklassifikation kørt på titel + kontekstuddrag. Det er kun et forslag, ikke en beslutning, og det bygger på et kort uddrag.
- Kommende events gennemgås først.

## R1 – Industrial (9 publicerede, 7 kommende)
Pr. event vælges: behold **Industrial** (industrial/EBM-linjen) eller skift til **Industrial Techno** (techno-undergenre). Industrial indgår ikke længere i Techno-filtret. Kommende events bør gennemgås, før ændringen går live.

| Dato | Event | Slug | Tags nu | Admin-låst | Kilde | Kontekst (beskrivelse) | Tekstforslag |
|---|---|---|---|---|---|---|---|
| 2026-09-19 | Safety Trance VE + Heva Vaupel | `safety-trance-ve-e-fcc9fa5d` | industrial | nej | src-alice |  | trance |
| 2026-09-26 | Fetish Fashion Party 2026 | `fetish-fashion-party-2026-e-b3f70386` | industrial | nej | src-poolen | industrial | industrial |
| 2026-10-30 | NEW GAME+ // JOE SANE (NL) / KAITEN (IT) / Kardinal Bertram  | `new-game-joe-sane-nl-kaiten-it-kardinal-bertram-uber-knast-m-tro-e-4d8ff4bd` | techno + industrial | ja | src-hvaderpaa | Industrial | industrial |
| 2026-11-07 | Cassie Raptor, Kardinal Bertram, LMN | `cassie-raptor-e-be8b06b3` | industrial | nej | src-hangaren |  | – |
| 2026-11-07 | SORT + support: | `sort-support-e-d3e6a2ca` | industrial + electronic-other | ja | manuel |  | – |
| 2026-11-11 | Moor Mother (US) | `moor-mother-us-e-8b106ce7` | industrial + ambient-experimental | ja | manuel | breaks | – |
| 2026-11-27 | Black Box: STEAMBOI, KARDINAL BERTRAM, LMN · Red Box: QWENTY | `black-box-steamboi-kardinal-bertram-lmn-red-box-qwenty-ooops-avon-sandy-p-maditation-valentina-silk-e-a2b5cf47` | industrial + trance | ja | src-culture-box | Industrial | industrial |
| 2026-12-09 | Kontravoid (US) + Spike Hellis (US) | `kontravoid-us-spike-hellis-us-e-c12db530` | electro + industrial | ja | src-kultunaut | EBM | – |
| 2027-01-23 | Electro Shock Therapy @ Basement | `electro-shock-therapy-basement-e-4ce6964b` | electro + industrial | ja | src-kultunaut | EBM | electro |

### R1 – anbefalinger for de 7 kommende events (revideret 2026-10-30, kun anbefalinger)

Anbefalingerne bygger på officielle/offentlige eventlistings og kunstnerprofiler (kilder nedenfor). **Intet er ændret i Production.** En admin beslutter og retter i editoren.

| Dato | Event | Venue | Tags nu | Anbefalet | Sikkerhed | Begrundelse |
|---|---|---|---|---|---|---|
| 2026-10-30 | NEW GAME+ // Joe Sane / Kaiten / Kardinal Bertram / Uber Knast / Mëtro | MODULE | techno + industrial | **Industrial Techno + Hard Techno** | Høj | Kardinal Bertrams klubnat for hypnotic, industrial techno, schranz og hard techno. Kardinal Bertram er schranz/industrial techno, og Joe Sane er hard/industrial techno. Kaiten er ikke verificeret |
| 2026-11-07 | Cassie Raptor, Kardinal Bertram, LMN | Hangaren | industrial | **Industrial Techno + Hard Techno** | Høj | Bekræftet af Hangaren og RA. Cassie Raptor: industrial/hard techno med metal- og dark techno-rødder. LMN har ingen offentlig profil |
| 2026-11-27 | Black Box: STEAMBOI, Kardinal Bertram, LMN · Red Box: Qwenty, avoN, Sandy P, Maditation, Valentina Silk | Culture Box | industrial + trance | **Industrial Techno + Trance** | **Middel** | Lineup fra Culture Box' egen side. Black Box er industrial techno. STEAMBOI (electronica/techno/trance) understøtter Trance. Red Box-kunstnerne er ikke undersøgt |
| 2026-11-11 | Moor Mother (US) | **ikke bekræftet** | industrial + ambient-experimental (legacy) | **Industrial + Experimental** | Høj (genre) / **lav (eventdata)** | Eksperimentelt projekt: industrial noise, power electronics, spoken word, abstrakt hiphop. Ikke techno. **Jeg fandt ingen offentlig listing af en koncert i København 11/11**, kun ICA London 8/11. Eventet er oprettet manuelt og bør efterprøves |
| 2026-12-09 | Kontravoid (US) + Spike Hellis (US) | **ikke bekræftet** | electro + industrial | **Behold: Electro + Industrial** | Høj (genre) / **middel (eventdata)** | Kontravoid: EBM/synth-pop mellem EBM, electro og goth. Spike Hellis: industrial, EBM og synthpop. EBM er industrial-linjen. Turnéen spiller Hamburg 8/12 og Berlin 10/12, men jeg fandt ingen offentlig listing af København 9/12 |
| 2027-01-23 | Electro Shock Therapy | Basement | electro + industrial | **Industrial (Electro bør overvejes fjernet)** | **Middel** | Lineup: Neotek (dansk EBM/industrial synth-band siden 1995), Monospore (dansk "very hard music"-duo) og Bionic Bitch (ikke verificeret). Det er EBM/industrial, ikke electro i Detroit-/Kraftwerk-forstand. Electro-tagget skyldes sandsynligvis ordet "Electro" i eventnavnet |
| 2026-11-07 | SORT + support: Mikkel Wonsbek | Rust | industrial + electronic-other | **Uafklaret. Fjern i hvert fald Electronic / Other** | **Lav** | Ticketmaster bekræfter koncerten på Rust med Mikkel Wonsbek (København-DJ, fast på Culture Box' Black Box) som support. Jeg fandt ingen kilde om SORT's musik, så det er uklart, om Industrial er korrekt. Bør afklares hos arrangør/admin. Electronic / Other må under alle omstændigheder ikke kombineres med en anden genre |

**Konsekvens for Techno-filtret:** med anbefalingerne vises de tre Kardinal Bertram-nætter igen under Techno (via Industrial Techno). De øvrige fire vises ikke under Techno, og det er tilsigtet. NEW GAME+ finder sted 2026-10-30, altså før en eventuel deploy.

**Kilder:**
- [Hangaren events](https://www.hangaren.dk/events)
- [Culture Box](https://culture-box.com/)
- [KultuNaut: Basement](https://www.kultunaut.dk/perl/sted/type-nynaut/UK/version-kulturfritid/nr-2198382)
- [Ticketmaster: SORT](https://www.ticketmaster.dk/artist/sort-billetter/1442104)
- [RA: MODULE](https://ra.co/clubs/206628)
- [RA: Kardinal Bertram](https://de.ra.co/dj/kardinalbertram)
- [SoundCloud: Kardinal Bertram](https://soundcloud.com/kardinalbertram)
- [Trifec: Joe Sane](https://trifec.one/joe-sane/)
- [Trifec: Cassie Raptor](https://trifec.one/cassie-raptor/)
- [Kaltblut: Cassie Raptor](https://www.kaltblut-magazine.com/cassie-raptor/)
- [SoundCloud: steamboi](https://soundcloud.com/steamboi)
- [Treble: Moor Mother](https://www.treblezine.com/reviews/moor-mother-analog-fluids-of-sonic-black-holes-review-album-of-the-week/)
- [Songkick: Moor Mother ICA 8/11](https://www.songkick.com/concerts/43257754-moor-mother-at-institute-of-contemporary-arts)
- [post-punk.com: Spike Hellis](https://post-punk.com/ebm-duo-spike-hellis-packs-a-punch-with-cutting-edge-track-slices/)
- [Regioactive: Kontravoid/Spike Hellis Hamburg 8/12](https://www.regioactive.de/konzert/kontravoid-spike-hellis-hamburg-ms-stubnitz-2026-12-08-jskpwRq58l)
- [Shotgun: Berlin 10/12](https://shotgun.live/en/events/kontravoid-spike-hellis-nation-unrest-cassiopeia)
- [Dark Italia: Neotek](https://darkitalia.com/style/bands/neotek)
- [RA: Mikkel Wonsbek-event](https://ra.co/events/2419348)

### R1 – foreløbige beslutninger (ejer, 2026-10-30)

Beslutningerne er foreløbige. **Ingen Production-data ændres uden særskilt godkendelse.**

| Event | Beslutning | Forudsætning før ændring |
|---|---|---|
| NEW GAME+ | Industrial Techno + Hard Techno | – |
| Cassie Raptor, Kardinal Bertram, LMN | Industrial Techno + Hard Techno | – |
| Culture Box (Black Box/Red Box) | Industrial Techno + Trance | Den samlede lineup skal verificeres |
| Moor Mother | Industrial + Experimental | Eventets eksistens og venue skal verificeres |
| Kontravoid + Spike Hellis | Behold Electro + Industrial | Eventets eksistens og venue skal verificeres |
| Electro Shock Therapy | Behold Electro + Industrial foreløbig | Electro skal undersøges yderligere |
| SORT + support | Afvent | Den primære genre skal verificeres. Electronic / Other må ikke kombineres med andre genrer ved fremtidige ændringer (håndhæves af admin-valideringen) |

## R2 – Ambient / Experimental (legacy) (17 publicerede + 1 upublicerede, 6 kommende)
Pr. event vælges: **Ambient**, **Experimental**, begge (2 tags) eller en anden genre. Den gamle værdi fungerer og vises fortsat, indtil eventet er rettet.

| Dato | Event | Slug | Tags nu | Admin-låst | Kilde | Kontekst (beskrivelse) | Tekstforslag |
|---|---|---|---|---|---|---|---|
| 2026-09-02 | ALICE TUNES IN: Danske Kvalmer DK + Terence Dougherty NO + O | `alice-tunes-in-danske-kvalmer-dk-terence-dougherty-no-orestis-marantos-gr-sofia-cardich-ar-e-98a80a59` | ambient-experimental | nej | src-alice | experimental | – |
| 2026-09-18 | 12 Years of Janushoved | `12-years-of-janushoved-e-fc11cffe` | ambient-experimental | ja | manuel |  | – |
| 2026-09-23 | Glayden (FI) | `glayden-fi-e-8424d7c7` | ambient-experimental | nej | src-kultunaut | experimental | – |
| 2026-09-24 | Active Listening: | `active-listening-e-65293161` | ambient-experimental | ja | manuel |  | – |
| 2026-09-25 | Ca7riel y Paco Amoroso | `ca7riel-y-paco-amoroso-e-2a630663` | ambient-experimental | nej | src-poolen |  | – |
| 2026-09-27 | TRANS METRO EXPRESS 2026: SUNRISE JOURNEY | `trans-metro-express-2026-sunrise-journey-e-84327f60` | ambient-experimental | ja | manuel | ambient | ambient |
| 2026-09-30 | Laryssa Kim IT/CG + Amirtha Kidambi & Angel Deradoorian US | `laryssa-kim-it-cg-e-3343bcf9` | ambient-experimental | nej | src-alice | ambient | ambient |
| 2026-10-01 | Calum Builder AU/DK + Erik Klinga SE | `calum-builder-au-dk-erik-klinga-se-e-f3e4ea9a` | ambient-experimental | nej | src-alice | experimental | – |
| 2026-10-09 | STRØM | `da-niente-a-massive-sound-and-light-installation-in-b-w-hallerne-e-329bf754` | ambient-experimental | ja | manuel |  | – |
| 2026-10-09 | UNEARTH X STRØM | `unearth-x-str-m-e-712615ee` | ambient-experimental | ja | manuel | experimental | – |
| 2026-10-22 | weed420 VE + Goat Arc | `weed420-ve-e-228ea69a` | ambient-experimental | nej | src-alice | ambient | ambient |
| 2026-10-23 | Calm Roots LIVE | `calm-roots-live-e-96334213` | ambient-experimental | ja | manuel |  | – |
| 2026-10-31 | Perfect Slip | `perfect-slip-e-6db3b532` | ambient-experimental | ja | manuel |  | – |
| 2026-11-11 | Moor Mother (US) | `moor-mother-us-e-8b106ce7` | industrial + ambient-experimental | ja | manuel | breaks | – |
| 2026-11-20 | S/H x ALICE: REZMORAH (BR/PT/US) | `s-h-x-alice-rezmorah-br-pt-us-e-75a069c3` | ambient-experimental | ja | manuel | hypnotic | – |
| 2026-11-21 | 360° Evening | `360-evening-e-9fc26be8` | ambient-experimental | ja | manuel |  | – |
| 2026-11-26 | Woesum (SE) + Europa (DE) | `woesum-se-europa-de-e-37f24800` | ambient-experimental | ja | src-kultunaut | experimental | – |
| 2026-12-17 | Night Journeys presents: Eurohead + Buildupbreakdown + Scand | `night-journeys-presents-eurohead-buildupbreakdown-scandinavian-star-e-cc7001c6` | ambient-experimental | ja | src-pumpehuset | experimental | – |

## R3 – Hovedgenre + egen undergenre (1) – udgået
**Udgået 2026-12-27:** Kombinationen er nu tilladt, og eventet skal ikke rettes. Editoren viser ikke længere en advarsel. Teksten nedenfor er historisk.

Snapshottet talte 1 publiceret event med tags **House + Deep House**, men udtrækket indeholdt ikke titlen, fordi R3 lå uden for de udtrukne tags. Admin-listen har ingen genrefilter, så eventet findes ved at gennemgå listen. Når det åbnes i editoren, viser den advarslen "Deep House already belongs to House" på eventet. Admin vælger fx Deep House alene eller Deep House + en genre fra en anden familie. Titlen kan også findes med én read-only forespørgsel, når den dedikerede read-only rolle er på plads. Der er ikke foretaget en ny Production-kørsel.

## R4 – Electronic / Other-kvalitet (100 publicerede, 79 admin-låste; 37 kommende, 31 låste)
Særskilt kvalitetsgennemgang i batches, kommende først. Målet er, at Electronic / Other kun bruges alene, når intet mere præcist kan dokumenteres. Electronic / Other må ikke kombineres med en anden genre. De 5 events med Electronic / Other i et par skal derfor have én af de to fjernet.

| Dato | Event | Slug | Tags nu | Admin-låst | Kilde | Kontekst (beskrivelse) | Tekstforslag |
|---|---|---|---|---|---|---|---|
| 2026-08-21 | Byhaven: CRINGE x MY LITTLE PARTY | `byhaven-cringe-x-my-little-party-e-4690e215` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-08-27 | Kaj - Din ven i solen | `kaj-din-ven-i-solen-e-e39d0ba9` | electronic-other | nej | manuel |  | – |
| 2026-08-27 | KARRUSEL AFTERPARTY: SKALA, Aja Gulris, Anders HP | `karrusel-afterparty-skala-aja-gulris-anders-hp-e-2a601312` | electronic-other | ja | src-hangaren |  | – |
| 2026-08-28 | KARRUSEL AFTERPARTY: Kyle Starkey, B From E, ENNA | `karrusel-afterparty-kyle-starkey-b-from-e-enna-e-b118e399` | electronic-other | ja | src-hangaren |  | – |
| 2026-09-01 | Byhaven: Sonicfest | `byhaven-sonicfest-e-0804f606` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-09-04 | Âme (Live), Nandu, Radeckt | `me-live-nandu-radeckt-e-73c8f2de` | electronic-other | ja | src-hangaren |  | – |
| 2026-09-04 | Aïta Mon Amour MA + 3Phaz EG | `a-ta-mon-amour-ma-3phaz-eg-e-928f658f` | electronic-other | nej | src-alice |  | – |
| 2026-09-05 | Endurance | `endurance-e-33b3d36f` | electronic-other | ja | src-hangaren |  | – |
| 2026-09-10 | Mike Sheridan DK | `mike-sheridan-dk-e-117f9595` | electronic-other | nej | src-alice | experimental | – |
| 2026-09-11 | La Malafamera | `la-malafamera-e-b1f8c4f1` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-09-11 | NYX UK | `nyx-uk-e-1582bbe9` | electronic-other | nej | src-alice | experimental | – |
| 2026-09-11 | Sunset Social: DJ set | `sunset-social-copenhill-e-31cb6748` | electronic-other | ja | src-billetto |  | – |
| 2026-09-12 | Tenebris Oculum X MODULE: vp allowed (DE) / Ebony Willis (AU | `tenebris-oculum-x-module-vp-allowed-de-ebony-willis-aus-e-c1aef60d` | electronic-other | ja | src-hvaderpaa | hypnotic | – |
| 2026-09-12 | Seaworld | `seaworld-e-850ceec2` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-12 | Ikigai presents Elnur + lowfek | `ikigai-presents-elnur-lowfek-e-70dada0c` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-12 | Parashoot, Dirty Plates, samgood Starostka | `parashoot-dirty-plates-samgood-starostkaaa-e-1b6df2db` | electronic-other | ja | src-hangaren |  | – |
| 2026-09-12 | Healing Potions presents: 'Orbit EP' release party | `healing-potions-presents-orbit-ep-release-party-e-84d41259` | electronic-other | ja | src-hvaderpaa | hypnotic | – |
| 2026-09-12 | LATE SUMMER: DJ set | `late-summer-dj-set-e-8b900828` | electronic-other | nej | manuel |  | – |
| 2026-09-12 | Byhaven: Afro Sundown Fest | `byhaven-afro-sundown-fest-e-12747f5d` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-09-12 | Bølgen - 12.09.26 | `b-lgen-12-09-26-e-257efe3a` | electronic-other | nej | manuel |  | – |
| 2026-09-13 | WITCHZ | `witchz-e-be97d5cf` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-09-13 | Summer Isn't Over Yet - Outdoor Daytime Party @ Pylonen - La | `summer-isn-t-over-yet-outdoor-daytime-party-pylonen-langebro-e-29fa6c25` | electronic-other | ja | manuel |  | – |
| 2026-09-13 | SUNRAVE SESSIONS /// 4.0 | `sunrave-sessions-4-0-e-4da27701` | electronic-other | nej | src-billetto | hypnotic | – |
| 2026-09-16 | KALEIDOSCOPE præsenterer | `kaleidoscope-pr-senterer-e-4f5d7514` | electronic-other | ja | src-billetto | industrial | industrial |
| 2026-09-18 | ABSOLUTE BOUNCE 2000: NSLZ (DE) | `absolute-bounce-2000-nslz-de-e-15dc7ef1` | electronic-other | ja | src-hvaderpaa | hypnotic | – |
| 2026-09-18 | BAGGEN BASS CLUB | `baggen-bass-club-e-c6e9d6ec` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-18 | Sounds Good on Copenhill with Kasper Marott | `sounds-good-on-copenhill-with-kasper-marott-e-8f41c566` | electronic-other | ja | manuel |  | – |
| 2026-09-19 | Jolene Invites | `jolene-invites-e-b914f7aa` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-19 | MYRK: 12 Hours | `myrk-12-hours-e-2b99ac6c` | electronic-other | ja | src-pylonen |  | – |
| 2026-09-19 | WHAT HAPPENS - 4 DECADES OF TIM ANDRESEN | `black-box-what-happens-4-decades-of-tim-andresen-red-box-what-happens-e-61b3554e` | electronic-other | ja | src-culture-box |  | – |
| 2026-09-24 | Rollene pt. III | `rollene-pt-iii-e-084bd918` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-25 | NEW GAME+ // DRAKK (US) / ARANEA (SE) B2B Kardinal Bertram / | `new-game-drakk-us-aranea-se-b2b-kardinal-bertram-karnik-babysquid-asta-mari-e-aee2c533` | electronic-other | ja | src-hvaderpaa | Industrial | industrial |
| 2026-09-25 | Whipped #6 with Alarico | `whipped-6-with-alarico-e-6d34828d` | electronic-other | ja | src-hvaderpaa | hypnotic | – |
| 2026-09-25 | 30 Years of Mira | `30-years-of-mira-e-9109683e` | electronic-other | ja | src-hangaren |  | – |
| 2026-09-25 | MT>M invites Slagwerk | `mt-m-invites-slagwerk-e-b1074610` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-25 | SVÆRM x ELIVATE | `sv-rm-x-elivate-e-255a1252` | electronic-other | ja | manuel | ambient | ambient |
| 2026-09-25 | KLUB Rört | `klub-r-rt-e-1ffcaa02` | electronic-other | ja | src-billetto |  | – |
| 2026-09-25 | Pylonen Opening Celebration | `pylonen-opening-celebration-e-1e9a71bb` | electronic-other | ja | src-pylonen |  | – |
| 2026-09-26 | Order Of Magnitude: Quake | `order-of-magnitude-quake-e-964de158` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-09-26 | Rewild x TAXI CLUB X Simian | `rewild-x-taxi-club-x-simian-e-e1f41b1e` | electronic-other | ja | manuel |  | – |
| 2026-09-27 | Trans Metro Express 2026: Sunset Trip | `trans-metro-express-2026-sunset-trip-e-9c25fb0d` | electronic-other | ja | manuel | jungle | – |
| 2026-10-01 | Club 1210 | `club-1210-e-5f8be977` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-02 | MODULE X INNUENDO | `module-x-innuendo-e-0a0d42ef` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-02 | ESCAPISM presents: MALUGI 3h set & More | `escapism-presents-malugi-3h-set-more-e-ced7a97a` | electronic-other | ja | src-hvaderpaa | Jungle | – |
| 2026-10-02 | Cinderella | `cinderella-e-f6aecd32` | electronic-other | ja | manuel |  | – |
| 2026-10-02 | Black Box: MOLLONO.BASS, NILU, MOUSAN CORR · Red Box: JAKOB  | `red-box-jakob-de-wittig-pab-disco-e-321bb636` | electronic-other | ja | src-culture-box |  | disco |
| 2026-10-02 | Shutdown (CPH): Back 2 Basics | `shutdown-cph-back-2-basics-e-cdc671de` | electronic-other | ja | manuel |  | – |
| 2026-10-02 | Leila Bordreuil FR/US + Mimosa Baker x nrl:ndr SE | `leila-bordreuil-fr-us-e-ec8becba` | electronic-other | nej | src-alice |  | – |
| 2026-10-02 | torso electronics presents | `torso-electronics-presents-e-0e9eb2f8` | electronic-other | ja | manuel |  | – |
| 2026-10-03 | CORRIDOR: Scheibenwischer (AU) / D3TRMNT / Solvaer / Emma Pr | `corridor-scheibenwischer-au-d3trmnt-solvaer-emma-priis-kr-et-mir-e-ef52298a` | electronic-other | ja | src-hvaderpaa | hypnotic | – |
| 2026-10-03 | FULL CIRCLE | `full-circle-at-klub-werkstatt-e-db3752c0` | electronic-other | ja | manuel |  | – |
| 2026-10-03 | Gravity Opera: CAMELPHAT | `gravity-opera-camelphat-e-0cdc8509` | electronic-other | nej | src-gravity | hypnotic | – |
| 2026-10-07 | Halina Rice | `halina-rice-e-1e5c6802` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-10-09 | AUGMENTED HUMANITY X MODULE | `augmented-humanity-x-module-e-cd28b123` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-09 | La Dolce Vita | `la-dolce-vita-e-65adf63a` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-09 | Frizone Fredag på Flappen | `frizone-fredag-p-flappen-e-1d840046` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-10 | GROUP THERAPY 8 YEARS | `group-therapy-8-years-e-f14e2fb1` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-10 | nachtschade presents | `nachtschade-presents-e-b4b585c9` | electronic-other | ja | src-hvaderpaa |  | – |
| 2026-10-15 | PINK MONKEY TRANSMISSION 001 | `pink-monkey-transmission-001-e-49e94e6e` | electronic-other | ja | manuel | hypnotic | – |
| 2026-10-17 | Pylonen Payday | `pylonen-payday-e-edc0cfd4` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-22 | Fluidity Festival, day 1 | `fluidity-festival-day-1-e-91ca7e04` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-23 | Fluidity Festival, day 2 | `fluidity-festival-day-2-e-f2cefd0c` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-23 | vgtbl.pl | `vgtbl-pl-e-fb500efc` | electronic-other | ja | manuel | gabber | hardcore |
| 2026-10-24 | Olof Dreijer (SE) | `olof-dreijer-se-e-1de23b19` | electronic-other + trance | ja | manuel |  | – |
| 2026-10-24 | Fluidity Festival, day 3 | `fluidity-festival-day-3-e-09ca7087` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-24 | Sami Galbi CH/MA | `sami-galbi-ch-ma-e-ec2d68d1` | electronic-other | ja | src-alice |  | – |
| 2026-10-24 | HYP3R POP UP | `hyp3r-pop-up-e-fb632050` | electronic-other | ja | manuel |  | – |
| 2026-10-29 | Ely Oaks | `ely-oaks-e-b9509577` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-10-29 | DJ KRUSH (JP) | `dj-krush-jp-e-b70ba2fe` | electronic-other | ja | manuel |  | – |
| 2026-10-30 | GLØD 4 år - 3XB + Signal + dj | `gl-d-4-r-3xb-signal-dj-e-d3b868aa` | electronic-other | ja | src-billetto |  | – |
| 2026-10-30 | Baile Techno & Ritmica.CPH - Halloween 2026 Edition! | `baile-techno-ritmica-cph-halloween-2026-edition-e-deef8aa1` | electronic-other | ja | src-kultunaut |  | techno |
| 2026-10-30 | Hygge Boogie | `hygge-boogie-e-751a6344` | electronic-other | ja | src-pylonen |  | – |
| 2026-10-31 | Bailehouse x Halloween | `bailehouse-x-halloween-e-78675cfd` | electronic-other | ja | manuel | Jungle | – |
| 2026-10-31 | Hyperbot.exe | `hyperbot-exe-e-ba305864` | electronic-other | ja | manuel | Jungle | – |
| 2026-10-31 | Open Decks - Unleash your sound | `open-decks-unleash-your-sound-e-7ea07d08` | electronic-other | ja | src-kultunaut | jungle | – |
| 2026-11-01 | Summer isn't over yet | `summer-isn-t-over-yet-e-6da31b53` | electronic-other | ja | src-pylonen |  | – |
| 2026-11-04 | STVW pres. Punk Rave | `stvw-pres-punk-rave-e-689a26ca` | trance + electronic-other | ja | manuel |  | – |
| 2026-11-05 | Headline Flip | `headline-flip-e-49329e9f` | electronic-other | ja | manuel |  | – |
| 2026-11-07 | PAYDAR (IR/DK) | `paydar-ir-dk-heyvan-ep-release-naghib-shanbehzadeh-live-ir-fr-alice-e-74bb2574` | afro-house + electronic-other | ja | manuel | experimental | – |
| 2026-11-07 | Maribou State DJ | `maribou-state-dj-e-c2c2fb43` | electronic-other + house | ja | manuel | ambient | ambient |
| 2026-11-07 | Mix cph closing Party | `mix-cph-closing-party-e-d0672c9a` | electronic-other | ja | src-kultunaut | breaks | – |
| 2026-11-07 | Eros for you (DK) | `eros-for-you-dk-e-f380f598` | electronic-other | ja | src-kultunaut |  | – |
| 2026-11-07 | SORT + support: | `sort-support-e-d3e6a2ca` | industrial + electronic-other | ja | manuel |  | – |
| 2026-11-13 | Zoumer + Ela Lung | `zoumer-e-4c727907` | electronic-other | ja | src-billetto | experimental | – |
| 2026-11-13 | Næb | `n-b-e-273cacee` | electronic-other | ja | src-kultunaut |  | – |
| 2026-11-13 | Le Motel & Magugu | `le-motel-magugu-e-17bba5c9` | electronic-other | ja | manuel | experimental | – |
| 2026-11-14 | NNHMN + support (TBA) | `det-berlinske-darkwave-f-nomen-nnhmn-har-sin-debut-i-k-benhavn-e-a6046b09` | electronic-other | ja | src-billetto | hypnotic | – |
| 2026-11-17 | The Prodigy | `the-prodigy-e-8793413f` | electronic-other | ja | src-kultunaut |  | – |
| 2026-11-21 | Trinix | `trinix-e-b9a79a9c` | electronic-other | nej | src-pumpehuset |  | – |
| 2026-11-28 | raster. 30 years anniversary | `raster-30-years-anniversary-e-00c0c71d` | electronic-other | ja | src-alice | experimental | – |
| 2026-12-11 | Boiler Room | `boiler-room-e-69c5330f` | electronic-other | nej | src-poolen |  | – |
| 2026-12-12 | Boiler Room | `boiler-room-e-20a84647` | electronic-other | ja | src-poolen |  | – |
| 2026-12-19 | Faustix | `faustix-e-c32021ea` | electronic-other | nej | src-poolen |  | – |
| 2026-12-27 | Kind mod Kind | `kind-mod-kind-e-5d7c71b9` | electronic-other | nej | src-poolen |  | – |
| 2027-01-29 | Electro Werkz | `electro-werkz-e-5f5fc141` | electronic-other | ja | src-kultunaut |  | electro |
| 2027-02-20 | tonser | `tonser-e-3517e218` | electronic-other | ja | src-pumpehuset | breakbeat | breakbeat |
| 2027-02-27 | Dengue Dengue Dengue PE – NEW DATE | `dengue-dengue-dengue-pe-e-1ed97e1a` | electronic-other | ja | src-alice |  | – |
| 2027-03-28 | Club Awards 2027 | `club-awards-2027-e-7c9b2e74` | electronic-other | ja | manuel |  | – |
| 2027-04-26 | Morcheeba | `morcheeba-e-763c66c0` | electronic-other | nej | src-pumpehuset |  | – |
| 2027-06-02 | Copenhagen Distortion | `copenhagen-distortion-e-8c0b79d0` | electronic-other | ja | manuel |  | – |
