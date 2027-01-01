<p align="center">
  <img src="https://github.com/user-attachments/assets/728285f7-f71c-4720-9bf7-3fdca0d4a988" alt="MasterChes Banner" width="100%" />
</p>

<h1 align="center">♟️ MasterChes</h1>


**MasterChes** is an interactive chess study and tactical analysis userscript built for learners ranging from beginners taking their first steps to advanced players sharpening their positional intuition. Featuring a handcrafted **Oak Wood & Brushed Brass** interface, bilingual **English / Vietnamese** support, and an integrated **Bot-Mode Tactical Coach**, MasterChes turns practice games against computer bots into guided chess lessons.

> **Educational Purpose Only:** MasterChes is designed strictly for **casual learning, self-study, and friendly practice against computer bots**. We strongly discourage using this tool in rated matches, tournaments, or any competitive environment.

---

## ✨ Key Features

- **Engine 2.2:** Stockfish 19/18/10, Maia-3 5M/23M ONNX, and hybrid Stockfish/Maia controls, with suggestions appearing once the search reaches 10% of the configured depth.
- **Advanced engine downloads:** Choose an engine from the always-visible engine panel; Maia downloads ask for confirmation and show whether each model is already cached. Allow the userscript manager's requested connections to Hugging Face and the listed engine/CDN hosts.
- **Background tabs:** Analysis is no longer paused when the tab is hidden. Browser/OS background throttling can still delay timers or suspend a tab.
- **TSV Opening Book:** Reads ECO/PGN lines from `a.tsv`–`e.tsv`, recommends continuations for either side, and falls back to engine analysis as soon as the played move leaves a recorded line. It shows opening names during the first three full moves, then variation names; White's first move is left unguided. Compact book labels appear in a badge at the top edge of the board and in the status/coach panels instead of overlapping arrows. The datasets are cached locally after download.
- **Oak Wood Study Interface:** Warm oak wood textures, recessed walnut controls, brushed brass accents, and an encapsulated Shadow DOM overlay that stays clean and non-intrusive.
- **Interactive Bot-Mode Coach (`/play/computer`):** Explains *why* a move works in plain English or Vietnamese — highlighting central control, piece development, forks/double attacks, open files, king safety, and expected bot replies.
- **Chess.com Analysis Guard:** The script stops analysis and removes arrows on `https://www.chess.com/analysis/` and `https://chess.com/analysis/`.
- **Live Move Review:** Grades your move against the engine's best line and explains the estimated win-chance loss when enough engine analysis is available.
- **Calibrated Engine Strength (600 – 2800 ELO):** Practice against realistic skill levels from *Novice* to *Grandmaster* using nonlinear Stockfish `Skill Level`, `UCI_LimitStrength`, and depth calibration.
- **Tempo Presets & Multi-Line Suggestions:** Switch instantly between **Bullet**, **Blitz**, and **Rapid** presets, and inspect up to **5 candidate moves** with win-probability labels and a live White/Black balance bar.
- **Adaptive Analysis:** Time presets publish complete, same-depth candidate sets and can stop once the top move stays stable; Depth mode bypasses the opening book and withholds suggestions until the selected depth is reached, even when ELO limiting is enabled. Hash memory and worker threads are capped based on browser-reported device memory and CPU cores (with conservative limits when memory data is unavailable); only the active engine's assets stay in memory.
- **Threat Awareness & Visual Rings:** Highlights opponent tactical threats and target squares to help learners spot danger before blundering.
- **GitHub Update Checker:** Check for newer versions from the control panel and open the latest script to install an update.

---

## 🚀 Installation

1. Install a userscript manager in your browser such as **Tampermonkey** or **Violentmonkey**.
2. Create a new script and paste the contents of `MasterChes.user.js`, or open the raw `.user.js` file directly to trigger automatic installation.
3. Navigate to `https://www.chess.com/play/` or `https://lichess.org/` to start a study/training session with the Coach, or press `X` anytime to toggle the control panel.

---

## ⚖️ Fair Play & Disclaimer

- MasterChes is an **independent educational project** and is not affiliated with, endorsed by, or connected to Chess.com, lichess.org, or Stockfish.
- **Never use real-time engine assistance in rated games, arenas, or competitive play.** Always respect platform Fair Play policies and sportsmanship.
- See [POLICY.md](./POLICY.md) for full terms of responsible use and disclaimer of liability.
