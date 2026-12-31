# Progress / poznámky pro pokračování

Tenhle soubor je pro mě (Claude) i pro tebe, kdybys pokračoval v jiném
nástroji (Antigravity apod.) a nová session nebude mít kontext z chatu.
Aktualizuju ho průběžně, ne jen na konci.

Poslední update: **2026-12-31**, verze appky **3.1.7** (Branch `main`, LiDAR kreslí zelenou drátěnou mřížku a výška stolu se odhaduje z mesh bodů).

### Novinka (2026-12-31) — 3.1.7: viditelná LiDAR mřížka + výška stolu bez závislosti na ARPlaneAnchor
- **Tečky se nevykreslily:** `SCNGeometryElement` s `.point` a `data: nil` se v ARSCNView vůbec nezobrazil (a `SCNMaterial.pointSize` neexistuje). Nahrazeno **zeleným drátěným modelem** z `ARMeshAnchor`: `SCNGeometry(meshGeometry:)` staví zdroj z `vertices.buffer` a indexy z `faces.buffer`, materiál `fillMode = .lines`, `lightingModel = .constant`, `readsFromDepthBuffer = false`, `writesToDepthBuffer = false`. Uzel se přidá do rootNode, `simdTransform = anchor.transform`, při `didUpdate` se přepíše a při `didRemove` smaže. Kreslí se tedy všechno, co LiDAR zachytí (stůl, předmět, okolí).
- **Proč „nerozpoznává depth“:** výpočet objemu byl závislý na `ARPlaneAnchor` (`detectedTableHeight`), takže když se rovina nestihla detekovat (nebo chytila podlahu), body se zahodily a objem se neaktualizoval. Teď se výška stolu bere z **nejhustší 2cm vrstvy y-souřadnic mesh bodů do 2 m od kamery** (stůl = největší vodorovná plocha v záběru). Funguje bez detekce roviny.
- **Objem se počítá ze všech `ARMeshAnchor` v aktuálním frame** (dřív zvlášť po kotvách, takže poslední kotva přepsala ostatní). Pásmo 1–45 cm nad odhadnutým stolem, koeficient 100, clamp 50–1500 ml. Po prvním výpočtu se stavový text přepne na „Skenuji předmět – zelená mřížka ukazuje, co LiDAR zachytil.“
- **Ověřeno:** build 38e9e3c (3.1.6) prošel na `macos-26-intel` za 3 m 51 s; 3.1.6 release existuje. 3.1.7 navazuje.

### Novinka (2026-12-31) — 3.1.6: LiDAR vizualizace (tečky na skenovaném předmětu)
- **Zelené tečky v AR scéně** (`LidarScannerViewController.swift`): pro každý `ARMeshAnchor` se staví `SCNGeometry` s `.point` primitivem (`SCNMaterial.pointSize = 6`) ze **stejných bodů, které vstupují do výpočtu objemu** (1–45 cm nad stolem, do 1,2 m od kamery). Uzel se při `didUpdate` přepisuje a při `didRemove` maže; před detekcí stolu se nic nekreslí.
- **Sjednocený výběr bodů** do `objectPoints(from:camera:)` — stejnou sadu používají tečky i `computeVolume`, takže uživatel vidí přesně to, co se měří. Do výpočtu objemu navíc přibyl filtr vzdálenosti 1,2 m od kamery (vzdálené stěny ve výšce stolu dřív mohly objem nafouknout).
- **Texty ve skeneru:** „Skenuji předmět – zelené tečky ukazují, co LiDAR snímá.“, popis pro Depříka „Skenovaný předmět (LiDAR 3D mesh: N bodů)“. Verze 3.1.6 / v89.
- **Pozn.:** build v3.1.5 byl zrušen ještě ve frontě (macOS runner), aby se nemusel stavět dvakrát; 3.1.5 a 3.1.6 jsou v jednom commitu.
- **CI runner:** `.github/workflows/build-ios.yml` jede na `macos-26-intel` (stejný Xcode 26.6). `macos-latest` je od prosince 2026 arm64 a job se 15 min nedočká runneru („not acquired by Runner“, pak cancelled); Intel startuje hned. Velikost teček se nastavuje `SCNGeometryElement.pointSize` (ne `SCNMaterial.pointSize` — to SceneKit nemá).

### Novinka (2026-12-31) — 3.1.5: LiDAR + fotka (voda už není 900 kcal) a upravitelný objem
- **Proč to bylo mimo:** LiDAR posílal Depříkovi jen číslo objemu a popis „Talíř s jídlem“, takže z 800 ml uhodil 900 kcal i na lahev vody. Skener teď při dokončení udělá `sceneView.snapshot()` (fotku AR scény bez UI), pošle ji v `imageBase64` do JS a `callGeminiAPI` dostane **fotku + objem**. Depřík podle fotky pozná vodu/čaj (0 kcal) nebo jídlo; vrací `image_choices`, JS vezme první variantu, uloží `flsChoices` (jde se vrátit na výběr) a `flsPhotoBase64` (funguje refine i thumbnail).
- **Objem lze přepsat:** v LiDAR skeneru je pod odhadem číselné pole s aktuálním objemem (number pad + „Hotovo“ nad klávesnicí). Když uživatel zná skutečný objem (např. 1,5 l lahev), přepíše ho; hodnota se clampuje na 50–3000 ml a posílá se dál místo odhadu. Live odhad se do pole přepisuje, jen dokud ho uživatel nezačal editovat.
- **Vyšší strop skenu:** body nad stolem se počítají do **45 cm** místo 15 cm (vysoké lahve/sklenice se dřív odřezávaly). Pojistka: pokud by odhad u vysokých věcí přestřeloval, uživatel má pole na korekci.
- **Stále heuristika:** koeficient `100` v `computeVolume` je jen rozumný start; kalibrace na skutečných jídlech ještě není. Verze 3.1.5 / v88.

### Novinka (2026-12-31) — 3.1.4: LiDAR plugin byl mimo Xcode target (proč „LiDAR nic nedělá“)
- **Příčina:** `NativeLidarPlugin.swift`, `NativeLidarPlugin.m` a `LidarScannerViewController.swift` ležely jen na disku a **nebyly v `ios/App/App.xcodeproj/project.pbxproj`**, takže se do IPY vůbec nezkompilovaly. `register-native-plugins.js` je podle `.m` přidal do `packageClassList`, ale binárka `App` třídu `NativeLidarPlugin` neobsahovala (ověřeno rozborem IPY z release v3.1.3). JS plugin nenašel → tlačítko LiDAR zůstalo skryté a foťák dělal jen běžnou 2D analýzu.
- **Fix:** všechny tři soubory doplněny do `PBXFileReference`, skupiny `App`, `PBXBuildFile` i `Sources` phase v `project.pbxproj`. `register-native-plugins.js` teď navíc ověřuje, že **každý `.swift`/`.m` v `ios/App/App/` je v `project.pbxproj` mezi Sources** — jinak CI build spadne.
- **Oprava odhadu objemu** (`LidarScannerViewController.swift`): původní koeficient `12000` dal už při 50 bodech přes 6 litrů, takže výsledek byl vždy strop **1500 ml**; teď `100`. Vrcholy mesh se navíc čtou jako 3 po sobě jdoucí floaty (SIMD3<Float> má 16B zarovnání, ARKit striduje 12 B) a respektuje se `vertices.offset`.
- **Chyby v LiDAR flow** (`app.js`): zrušený/nezdařený sken a selhání Depříka jsou oddělené; u selhání AI se ukáže skutečná hláška místo „LiDAR sken zrušen nebo nedostupný“.
- **Přejmenované zbylé uživatelské texty** „Gemini“ → „AI / Depřík“ (tlačítko analyzovat, hlášky, meta popis, manifest), ať chyba nepůsobí jako Google chyba.
- **Ověřeno:** `register-native-plugins.js` prošel, `check-version-sync` (3.1.4 / v87), `node --check app.js`. Ověření nové IPY (binárka obsahuje `NativeLidarPlugin`) a test na iPhonu viz release v3.1.4.

### Novinka (2026-12-31) — Dokončený přechod na Depříka (DeepSeek) + oprava Vercelu
- **Sdílený DeepSeek adaptér** (`api/_lib/deepseek.js`): `deepseek-chat` (non-thinking alias Flashu), překlad Gemini tool schémat do OpenAI JSON Schema, obrázky (`inlineData` → `image_url`), JSON mód a mapování chyb. `DEEPSEEK_MODEL` jde přebít.
- **AI Kouč** (`api/chat.js`): celý tool loop (101 nástrojů včetně search_web, mini apps, session, stats, food ops) přepsaný z Gemini function calling na OpenAI-compatible `tool_calls` + `role:"tool"` zprávy. Ověřeno reálně: text, obrázek, `log_food`, `set_targets` i týdenní summary.
- **AI přehled a Telegram** (`api/overview.js`, `api/telegram.js`, `api/telegram-cron.js`): přepnuto na DeepSeek. Telegram hlasovky na Depříkovi nejdou (DeepSeek neumí audio) → bot to řekne; fotky jídla jdou dál.
- **Volitelný Gemini fallback**: `GEMINI_API_KEY` se používá už jen pro `search_web` (Google Search grounding) a úpravu fotek v meal-checku (`__model: gemini-2.5-flash-image`). Bez něj appka funguje, jen search_web vrátí „nepovedlo se“ a úprava fotky řekne, že potřebuje Gemini.
- **LiDAR fix** (`app.js`): po úspěšném skenu se volalo neexistující `renderFlsDetected()`; teď `renderDetectedStage()` + `attachBaseValues`, takže výsledek se zobrazí a jde upravit/uložit.
- **Vercel build fix** (`vercel.json`): od commitu 074999b (přidán `package.json` `build` skript pro Capacitor) Vercel automaticky pouštěl `npm run build` a hledal výstup `public/`, takže **všechny deploye od 31. 8. 2026 padaly** a produkce zůstala na 2.39.1. Teď Vercel build přeskočí (`echo skip-vercel-build`), nainstaluje jen produkční závislosti a servíruje root jako statický web.

### Novinka (2026-12-31) — Nativní iOS LiDAR Volume Scanner Plugin
- **NativeLidarPlugin & LidarScannerViewController** (`ios/App/App/NativeLidarPlugin.swift`, `NativeLidarPlugin.m`, `LidarScannerViewController.swift`):
  - Capacitor plugin bridging JS (`NativeLidar.scanVolume()`) to native ARKit scene reconstruction mesh & plane detection.
  - Detects table planes (`ARPlaneAnchor`) and 3D mesh points above the table surface (`ARMeshAnchor`) to estimate meal volume in milliliters (`volumeMl`) and point cloud summary (`foodDescription`).
  - Graceful simulator fallback (returns simulated scan data when running in simulator without physical LiDAR hardware).
- **Wiring & DeepSeek integration** (`index.html`, `app.js`, `scripts/register-native-plugins.js`):
  - Added `#fls-btn-lidar` button to food logging bottom sheet (`#fls-sheet`).
  - Invokes `NativeLidarPlugin.scanVolume()`, sending the resulting volume and food description to DeepSeek (Depřík via `callGeminiAPI`) for precise macro breakdown (`volumeMl` + macros).
  - Added assertion check for `NativeLidarPlugin` in `scripts/register-native-plugins.js`.

### Novinka (2026-12-31) — Audit 6 subagenty + implementační opravy
- **Workout**: ✕ už není past (sheet Zůstat/Na pozadí/Ukončit místo `confirm`, kde Cancel ukončoval trénink); pauza zmrazí/posune `restEndsAt`; PR korunka jen z historie před dneškem; rename/smazání uklízí dnešní historii; Enter zapisuje sérii.
- **Focení jídla**: generační token `flsRunId` proti zastaralým AI odpovědím, tlačítko Zrušit v analyzing (zrušený picker už nezasekne appku), nová stage pro prázdnou AI odpověď, timeout 30 s v `callGeminiAPI`, refine po výběru posílá i fotku.
- **Coach + Nastavení**: zpět tlačítko v hlavičce Kouče; mrtvá volba velikosti písma odstraněna (appka je v px), opraveny „prázdné chody" (`is-empty`) a scope bluru; settings taby mají ARIA; ringy konečně monochromatické; `--text-3` 0.38→0.55, povolený zoom, `:focus-visible`, cíle 44 px.
- **Nativní iOS/Motion**: `PassthroughView` propouští doteky mimo kapsli/`+` (při skryté liště vše), haptika s `prepare()`, retry init pluginu, observer bez `style`; odstraněny storyboard klíče z `Info.plist` (jediná instance bridge — ověřit CI buildem); assert `NativeTabBarPlugin` v registraci.
- **Data/bezpečnost**: Telegram webhook ověřuje `TELEGRAM_WEBHOOK_SECRET` (fail-closed — **nutné nastavit env ve Vercelu a znovu zaregistrovat webhook, jinak bot neběží**), cron fail-closed + timing-safe, `/api/sync` validace+whitelist+2 MB strop, `loadState` záloha `fitai_state_backup` před resetem, perzistentní `syncPending` (flush před pull), validovaný import JSON + escapování. Odloženo vědomě: tombstones pro mazání, rate limiting, auth pro search/barcode.
- **Výkon/PWA**: `html5-qrcode` s `defer`, SW `allSettled` + 2,5s timeout + runtime cache pro GitHub obrázky (max 200), negativní cache a sdílený inflight v exercise canvasu, předpočítaný exact-match index.

### Novinka (2026-12-03) — Monochrome Glass L01 + Nativní iOS 26 UnionTabView + b3ll/Motion Springs + Auto Exercise GIFs
- **#04 Monochrome Glass (L01 Classic Centered Hero)**: kompletní redesign UI v `theme.css` — čisté tmavé plátno `#050507` bez barevných orbů, bezbarvé matné sklo (`backdrop-filter: blur(22px)`) s ostrou 1px světelnou hranou nahoře. Mega minimalistická tlačítka bez gradientů a odlesků (bílé pilulky pro primární akce, matné sklo pro sekundární).
- **Nativní iOS 26 `UnionTabView` tab bar** (`ios/App/App/NativeTabBarController.swift`, `NativeTabBarPlugin.swift`, `NativeTabBarPlugin.m`, `SceneDelegate.swift`):
  - Capacitor WebView běží pod nativním SwiftUI overlayem s plovoucí skleněnou lištou (`Přehled`, `Plán`, `Kouč`, `Více`) a kruhovým tlačítkem `+`.
  - Na iOS 26+ pravý nativní `.glassEffect(.regular.interactive())`, na starším iOS čistý `.ultraThinMaterial` fallback.
  - Tažení prstem s plynulým přesouváním indikátoru a haptikou (`UISelectionFeedbackGenerator`).
  - Automatické skrývání na loginu, při focení jídla a v živém tréninku (na Kouči zůstává viditelný — je to plná stránka).
- **Pružinový engine b3ll/Motion** (`motion-spring.js`):
  - 60/120Hz fyzikální pružiny (stiffness 520, damping 28, zachování rychlosti a přerušitelnost) na všech tlačítkách, kartách jídel i sériích tréninku.
- **Automatické párování animovaných GIFů cviků** (`exercise-media-index.js` + `app.js`):
  - Zkomprimovaný index všech 1 324 cviků z `hasaneyldrm/exercises-dataset` (80 KB) + český fitness slovník + fuzzy matcher + asynchronní Gemini AI fallback s ukládáním do cache.
  - Real-time vyklíčování bílého pozadí do 100% alfa průhlednosti na `<canvas>` (`FitAIExerciseMedia.renderKeyedCanvas`), takže za cvičencem prosvítá přímo skleněná karta bez černého obdélníku.
- **W01 Exact Sketch Glass Workout Screen** (`app.js`, `theme.css`, `motion-spring.js`):
  - Opraven horní `safe-area-inset-top` (tlačítka `+`, čas `15:09` a `✕` už neleží přes systémové hodiny ani baterii) a skrytí nativního `UnionTabView` při aktivním `#session-overlay`.
  - Dvě skleněná pole nahoře (`[Průhledný cvik ve skle]` + `[Název cviku & 👑 Best PR]`) a pod nimi přetahovatelný akordeon cviků s `≡` (drag & reorder) a rozbalenými pilulkami sérií (`1.`, `2.`, `3.`).
- **Oprava tab baru a Kouče + Velké tabované Nastavení** (`index.html`, `app.js`, `theme.css`, `motion-spring.js`, `NativeTabBarController.swift`):
  - Opraveno otevírání/zavírání AI Kouče z `UnionTabView` (`window.openCoach` / `window.closeCoach` byly lokální uvnitř `DOMContentLoaded` a `#coach-modal` používá třídu `.active`, ne `.open`). AI Kouč je teď plná stránka (`#screen-coach`) s persistentním tab barem — nativní UnionTabView na něm zůstává viditelný a aktivní je záložka Kouč.
  - Nastavení (`#screen-settings`) přepracováno do 5 skleněných tabů (`Vzhled`, `Cíle & Jídlo`, `Trénink`, `AI Kouč`, `Účet & Data`) s více než 25 nastaveními včetně intenzity bluru, velikosti písma, předvoleb maker, výchozí pauzy, kroku váhy, stylu kouče a JSON exportu/importu zálohy.

### Novinka (2026-10-26) — FitAI Coach MCP Server (Model Context Protocol)
- Do repozitáře přidán plnohodnotný standardní **MCP Server** (mcp/server.js, mcp/client.js, mcp/tools.js, mcp/README.md) pro externí AI kouče (Claude Desktop, Cursor, IronGains i jakéhokoliv MCP klienta).
- Poskytuje **48 trenérských nástrojů** s plným přístupem ke všem funkcím FitAI:
  1. **Dělání workoutů & tréninkové plány**: get_workout_plan, get_today_workout, set_workout_plan, update_workout_day, add_exercise_to_plan, remove_exercise_from_plan, substitute_exercise, reorder_plan_exercises, set_rest_day, copy_workout_day, swap_workout_days, progress_exercise, suggest_warmup_sets, deload_week, extend_or_shorten_workout, set_exercise_tempo_and_notes.
  2. **Historie vah, série & osobní rekordy**: get_exercise_history, list_all_known_exercises, log_set, log_workout_session, get_session_history.
  3. **Kalorie & výživa**: get_food_log, log_food_item, delete_food_item, get_targets, set_targets, set_calorie_mode, clear_calorie_mode.
  4. **Tělo, biometrika & regenerace (WHOOP ready)**: get_weight_history, log_weight, log_body_measurement, log_water, log_cardio, log_sleep, log_injury, resolve_injury.
  5. **Koučovací analytika**: estimate_1rm (Epley + Brzycki + zóny %1RM), get_volume_stats (tonáž v kg), get_progress_summary, detect_stagnation.
  6. **Paměť kouče & profil**: get_user_profile, update_user_profile, list_coach_memories, add_coach_memory, forget_coach_memory.
  7. **Spojení & cloud sync**: fitai_login, fitai_sync, fitai_status.
- **Architektura**:
  - Běží přes čistý stdio (JSON-RPC 2.0 protocol) s nulovými externími závislostmi.
  - Plně napojen na stávající doménovou logiku v api/_lib/ (validace cviků, přepočty, bezpečnost).
  - Podporuje jak cloud sync (/api/sync a /api/login), tak lokální/offline režim s persistencí do cache.
  - Přidán npm script "mcp" a "mcp:test" v package.json.
  - Kompletní automatizovaná testovací sada v mcp/test.js (všech 12 integračních testů ověřeno).


### Novinka ve 3.1.2 — iOS Widget & Live Activity: Rest Timer, Cvik & Kolik naložit
- Rozšířen ActivityKit Live Activity widget na zamykací obrazovce i v Dynamic Islandu (`FitAIWidgets`):
  1. **Rest timer (pauza mezi sériemi)**: Obří, čistý systémový odpočet (`Text(timerInterval:countsDown:)`, 38pt, design `.rounded`, weight `.black`, fitness neonově zelená barva), progress bar a tlačítko „Přeskočit“.
  2. **Jaký cvik**: Název aktuálně prováděného cviku velkým písmem spolu s počítadlem sérií (`2/4 sérií`).
  3. **Kolik naložit / zvednout**: Nová výrazná kartička s ikonou terče ukazující přesnou váhu a opakování pro nadcházející sérii (např. `🎯 Naložit: 85 kg × 6-8` nebo `Další série: 100 kg × 5 op.`), odvozenou z poslední odjeté série nebo z předchozího tréninku, s poznámkou `Minule: 80 kg × 8`.
  4. **Dynamic Island**: Expanded regiony zobrazují název cviku, `🎯 85 kg × 6-8`, sérii `2/4` a velký odpočet pauzy; v kompaktním režimu se zobrazuje odpočet nebo naložená váha.
- Změny v souborech: `ios/App/App/WorkoutActivityAttributes.swift`, `ios/App/App/LiveActivityPlugin.swift`, `ios/App/LiveActivity/WorkoutLiveActivity.swift`, `ios/App/LiveActivity/WorkoutDynamicIsland.swift`, `app.js`.

### Novinka ve 3.1.0 / 3.1.1 — Katalog všech workoutů a kompletní historie vah (`#workouts-modal`) + QA opravy
- Přidáno tlačítko **„🏋️ Workouty“** přímo do živého tréninku (`#session-view`), do obrazovky `Plán → Trénink` (`#plan-workout-view`) a nová karta **„🏋️ Moje workouty a váhy“** do `Moje historie → Váha a progres` (`#history-progress-view`).
- Nový modál `#workouts-modal` (s `z-index: 3600`, takže se otevírá i přímo nad běžícím tréninkem) zobrazuje:
  1. **Všechny workouty / cviky**, které uživatel kdy odjel nebo má v plánu (`getAllKnownExercises()`), s vyhledáváním, osobním rekordem (PR), poslední zvednutou váhou, počtem odjetých tréninků a rozbalitelnou kompletní historií všech sérií a vah (`kg × opakování`) od začátku používání appky.
  2. **Odjeté tréninky** (`getAllPastWorkouts()`) — chronologický seznam všech celých tréninků (ze `sessionHistory` i zrekonstruovaných dnů z `exerciseLogs`) s objemem a všemi sériemi.
- Přímo z katalogu Workouty lze jedním klepnutím **přidat jakýkoliv dříve odjetý cvik do právě běžícího tréninku** (nebo na něj v tréninku rovneu přepnout) a také ho přidat do tréninkového plánu.
- AI Kouč (v běžném chatu, v živém tréninku i v `extend_workout`) dostává rozšířený přehled všech uživatelových workoutů včetně osobáků a při přidávání či obměně cviků z něj předmostně vybírá.
- Cloud sync (`api/sync.js`):
  1. Odjedé série a váhy v `exerciseLogs` a `reconstructedSessions` se netrunkujoí na 45 dní, ale zmergují se s cloudem přes plný `COACH_HISTORY_DAYS` ( = 90 dní), aby modál Workouty měl kompletní data.
  2. Opravena chyba, kdy se při syncu potrthaly starsií série cviků vymazánímāv add-only klienského stavu.
- Dopklņněno 18 nových automatických testů v `exercise-logs-merge.test.js` (vsethny proszly).
- QA oprava eventu `žízeni plánu (`plan-day-order`) a zvyseni z-indexu
celého modálu aby nepřekryval live trénink.

### Novinka ve 2.39.5 — Rebranding na FitAI
- Nadale *FitAI* (předlístři pouze Calorie Tracker).
- Zyskano nové Porche Crest-style fitness logo (chest + dumbbell +
gear) a nové assety pro Capacitor (app file a icony).
- Starý FitAI na telefonu se přejmenuje a vymění ikonu při
novém sideloadu.

## Co je hotovo (shrnuté z chatu)

- [x] FitAI Coach MCP Server (vytvořeno, otestovéno, 48 trenérských tools, stdio, cloud sync)
- [x] Workouty modál (#workouts-modal)
- [x] Kihniva cviků s historií vah (kg × op. dohada)
- [x] Zpostranna analyza PR a poslední zvednuté váhy
- [x] Seznam všech celých odjetých tréninků
- [x] Rychlá obměna cviku v tréninku natvrtu to cool
- [x] Alternativa cviků pro modÁl a AI kouče
- [x] Auto-update logika pro SideStore / GitHub Releases
- [x] Build aktualizací precessu v GitHub Actions (build-ios.yml)
- [x] Kientská check-version-sync logika
- [x] Synchronizace dn úplných historií podly 90 dní v api/sync.js
- [x] Oprava Jerrys AI klejna vercel api gemini klíče

## Znamé zpñsoby polímání a guardy

- Package ios generatory jsou cuvkové a každý symlink máže
  způsobit páis CI.

- Release buildy badejuje na macOS runneru, odepisuje se
  pomocí gh cli.

## Pagěmování a data

Appka je plně logovana do Redisu (Upstash) a Vercel Blobu.
