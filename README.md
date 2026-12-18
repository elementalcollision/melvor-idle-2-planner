# Melvor Idle 2 Planner

A local-first planner for Melvor Idle 2 with skill calculators, an inventory-aware Resource Planner, and read-only save imports.

## Use it in a browser (Mac, Windows, Linux)

The planner runs entirely in the browser. Saves and game data are read from your own computer and never uploaded.

```bash
npm ci
npm run dev
```

Open the address it prints. When the planner runs on the same computer as the game, it loads your latest save by itself (see below), in any browser.

### Your latest save, automatically

While `npm run dev` or `npm run preview` is running, the planner's own server reads the game's save folder on this computer. The planner then:

- loads the newest save when it opens, so there is nothing to import or paste;
- checks every 15 seconds, and whenever you switch back to the planner, and loads the save again only when the game has written a newer one (a LIVE tag in the top bar shows it is following);
- follows whichever character the game saved last, or one save you choose in **Settings → Latest local save**.

Loading another save or a profile pauses this until you click the refresh button in the top bar. Only requests from this computer are answered; only `save_*.sav` files are read, and the folder holding the account token is skipped. If the game keeps its saves somewhere other than the default, start the planner with `MELVOR_SAVE_DIR=/path/to/folder npm run dev`.

### Load a save by hand

When the planner is hosted elsewhere, click the folder button in the top bar. Chrome, Edge, Brave and Arc can remember the save folder and refresh it automatically; Safari and Firefox can import a `.sav` file or a pasted save string. To use the folder, choose **Save folder**:

- **Mac:** `~/Library/Application Support/Games By Malcs/Melvor Idle 2`. Finder dialogs hide this folder; press ⌘⇧G in the picker and paste the path, or drag the folder from Finder onto the dialog.
- The planner searches that folder for `save_*.sav` files, including Steam saves, and skips the folder that holds your account token.
- Turn on **Settings → Automatically refresh selected save** to follow your progress while you play. Unchanged files are not decoded again.

New save versions are read part by part. If a game update changes one part of the save, only that part is skipped and reported; skills, bank and everything else still load.

### Load the current game data

Each game update can add items, recipes and requirements. Import the data from your installed game so the planner follows the game the same day:

- **Command line (finds the Steam install):** `npm run ingest`, then reload the page. It also prints what changed since the last build. The files go to `public/game-data/`, which is git-ignored.
- **In the browser:** **Settings → Game data**, then choose or drop `Melvor2.pck`. On a Mac it is at `~/Library/Application Support/Steam/steamapps/common/Melvor Idle 2/Melvor2.app/Contents/Resources/Melvor2.pck`.

Every imported build is kept, so you can switch back if an update causes problems. The game data belongs to the game's developer: it is read from your own copy and must not be committed or redistributed.

Both ways also read the game's pictures for items, monsters and Hunting species from the same pack: about 2,000 small WebP files, 25 MB in all. The planner shows them beside names in Item sources, the gear ladders, the combat simulator, the Hunting journal and the search. Like the game data they are the developer's art, so they stay on your computer: `npm run ingest` writes them to `public/game-data/icons/` (git-ignored), and an import in the browser keeps them in the browser's own storage. `npm run ingest -- --no-icons` leaves them out, and **Settings → Show the game's icons** turns them off. `npm run build`, and so the desktop app, never includes `public/game-data/`: the desktop app reads the game data and pictures from the pack you import in **Settings**.

With game data loaded, the skill calculators, action comparison, resource planner and game database use the game's own recipes: XP, levels, times and ingredients come from the game, and recipes added by an update appear marked NEW. **Settings → Game data** lists what differs from the bundled tables. Mechanics the game data does not spell out (woodcutting hit timing, rock health, brewing time) still come from the bundled tables.

**Unlocks** shows, for each skill, what you can do, what is still locked even though your level is high enough (shop purchases, toolbelt items, earlier potions, and so on), and what comes next. Requirements the save does not expose yet, such as quest progress, are marked as unknown rather than guessed.

### Check a new save version

Real saves are personal and are not committed. To check the decoder against your own saves:

```bash
MELVOR_PLANNER_TEST_SAVES="/path/to/save_a.sav:/path/to/save_b.sav" npx vitest run src/save
```

## Install on Windows

Download the **Windows x64 installer** from the latest release. Run the setup file, then open **Melvor Idle 2 Planner** from the Start menu. [Download the latest release](https://github.com/newb74820/melvor-idle-2-planner/releases/latest)

## Run the Windows app from source

### 1. Install the prerequisites

- **Git for Windows** to download the source. [Git for Windows](https://git-scm.com/install/windows)
- **Node.js 24 LTS**, which includes npm. [Node.js downloads](https://nodejs.org/en/download)
- **Rust 1.90 or newer** with the stable Windows MSVC toolchain. Use the MSVC default when installing with rustup. [Install Rust](https://rust-lang.org/tools/install/)
- **Microsoft C++ Build Tools** with the **Desktop development with C++** workload. The app also requires the **Microsoft Edge WebView2 Runtime**, which you can install separately if it is missing. [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows)

Open a new PowerShell window after installing the tools.

### 2. Download and start the app

Run these commands from the folder where you want to keep the project.

```powershell
git clone https://github.com/newb74820/melvor-idle-2-planner.git
cd melvor-idle-2-planner
npm.cmd ci
npm.cmd run desktop:dev
```

The first launch can take a few minutes while Rust builds the desktop app. Leave PowerShell running while you use the planner. Press **Ctrl+C** in PowerShell to stop it. To start it again, run `npm.cmd run desktop:dev` from the project folder.

### 3. Import a save

On the Dashboard, click **Import character**. Choose your Melvor Idle 2 save folder and select a `save_*.sav` file, or use **Choose .sav** or **Paste string**. The planner reads the save locally. You can then click a skill card to open its calculator with your imported progress.

## Preview in a browser

With the dependencies installed, run `npm.cmd run dev` and open the local URL printed in PowerShell. Save import, folder refresh and game-data import all work in the browser; see [Use it in a browser](#use-it-in-a-browser-mac-windows-linux).

To run the frontend tests, use `npm.cmd test`.

## Current source features

- The Dashboard shows skill levels and XP from the selected character. Open an implemented skill from its card or the calculator dropdown.
- Fishing covers 24 spots with cast timing and expected fish, junk, and known special catches. Mining covers 28 rocks with expected break timing and per-hit geode drops. Both use imported XP and bank counts with manual XP and doubling bonuses.
- Firemaking covers 27 recipes with burn time, whole-batch material requirements, bank shortages, expected drops, and Prayer Points.
- Cooking covers 77 recipes with level-based success rates, expected cook time, ingredient shortages, and whole-batch yields.
- Smithing covers 208 recipes with per-step timing, whole-batch material costs and yields, bank shortages, and manual step-skipping estimates.
- Fletching covers 66 recipes using the same per-step timing, batch costs, and inventory estimates as Smithing.
- Crafting covers 173 recipes for materials, leather, jewellery, hunting traps, and quest objectives.
- Runecrafting covers 123 recipes, including standard runes, mastery-gated rune packs, magic gear, and quest recipes.
- Herblore covers 155 recipes with per-bottling ingredient costs and yields, brew setup time, and potion tier requirements.
- Thieving covers 44 targets with expected attempts, stuns, loot, damage, and a food budget based on healing and bank stock.
- Hunting covers 44 targets and 28 trap options, with trapless hunting where supported, optional bait, and bank-aware supply estimates.
- Farming models 43 harvestable crops and compost recipes across concurrent plots. Plan a target level or time budget with orchard regrowth, base harvest yields, and bank-aware planting supplies.
- Ranching models 20 animals in concurrent enclosures, with hourly production, maturity, lifespans, optional replacements, and bank-aware feed budgets.
- Beastcrafting covers 145 recipes with imported station bonuses, bank-aware ingredient costs, and Resource Planner support.
- Agility covers 57 selectable paths with imported technique progress, per-obstacle success, bank-aware food and arena ticket budgets, and projected technique levels.
- Astrology covers all 12 constellations with XP and Knowledge targets, imported node progress, and telescope bonuses.
- The shared Combat calculator covers nine stances and all eight combat skills. Pick an enemy, enter custom stats, or select a dungeon to plan whole clears. Set goals for compatible skills to see their shared kills or clears and Hitpoints XP. Dungeon plans show the ordered fights and base completion items.
- 22 Woodcutting actions referenced against the public Melvor2.com calculator for Early Access build `26724394`.
- Deterministic action count, XP/hour, elapsed action time, and XP overshoot calculations.
- Build-specific primary Woodcutting yields, zero input costs, and projected inventory totals using imported or manually entered quantities.
- Hypothetical flat and percentage XP modifiers.
- Read-only `.sav` and Base64 save-string decoding for the tested version-32 sample layout.
- Choose a save directory, select a `save_*.sav`, and reread that same file with the refresh control.
- Optional auto-refresh rereads the selected save immediately when enabled and then at the interval set in Settings. The default is 300 seconds (5 minutes).
- The directory/file preference is stored locally. Decoded character data stays session-only unless explicitly saved as a profile.
- The Character profiles menu lists locally saved characters and lets you save or update the active character, switch profiles, import another save, or delete a saved profile. Loading a stored profile pauses automatic save rereads until you refresh the selected file or import a save.
- Release version-32 saves supply supported Woodcutting toolbelt, shop, Deedree, and Mastery Guild modifiers.
- Expected secondary drops include nests, sticks, and seeds. Temporary effects still need verification.
- The Resource Planner builds an inventory-aware recipe tree and checklist. It accounts for whole batches, shared stock, surplus, external inputs, shop currency costs, and optional random-yield estimates. Smelting goals include bank-aware mining time for missing ores and Coal, including plans such as Dawnsteel Bars.
- The Game Database searches bundled items and actions, shows known sources and uses, and links to calculators and supported Resource Planner targets. It also includes the skill catalog and XP table.
- Action Comparison compares two Smithing, Crafting, Fletching, or Runecrafting recipes for the same level goal. It breaks down banked and missing materials, gathering and ingredient prep, crafting time, and XP earned during preparation. Woodcutting and Mining comparisons show expected hits, XP per hour, yields, and time to target.
- Progression Plans covers Woodcutting, Fishing, and Mining. It recommends actions as you level and compares the modeled benefit of supported shop upgrades, equipment, and Astrology detours. Mining can also time Mastery detours from manually entered points and rock counters.

See [docs/implementation-checklist.md](docs/implementation-checklist.md) for what is implemented and what remains.
