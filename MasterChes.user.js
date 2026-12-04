// ==UserScript==
// @name         MasterChes (Oak Wood Study Edition)
// @namespace    masterches
// @version      9.0
// @description  Trợ lý phân tích cờ vua chuyên sâu giao diện Oak Wood Study: Thẻ giải thích Coach nổi độc lập (tại chess.com/play/computer), Preset Bullet/Blitz/Rapid, giới hạn ELO chuẩn xác, lọc tối đa 1-5 nước gợi ý và song ngữ EN/VI.
// @author       MasterChes
// @match        https://www.chess.com/*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @connect      cdnjs.cloudflare.com
// @connect      cdn.jsdelivr.net
// ==/UserScript==

(function () {
  "use strict";

  const SF_URLS = [
    "https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js",
    "https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js"
  ];
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  const THREAT_MIN = 135;

  function isBotPage() {
    const path = (location.pathname || "").toLowerCase();
    return path === "/play/computer" || path.startsWith("/play/computer/");
  }

  const uid = () => "_" + Math.random().toString(36).substring(2, 9);
  const CLS = {
    root: uid(), fab: uid(), panel: uid(), head: uid(), x: uid(),
    langBox: uid(), langBtn: uid(), statusBox: uid(),
    balWrap: uid(), balLabels: uid(), balTrack: uid(), balWhite: uid(),
    divider: uid(), sec: uid(), secHead: uid(), secTitle: uid(),
    grid2: uid(), grid3: uid(), grid5: uid(),
    toggle: uid(), track: uid(), knob: uid(),
    inset: uid(), slider: uid(), chip: uid(), badge: uid(),
    footer: uid(), actBtn: uid(),
    coachFloat: uid(), coachHead: uid(), coachDot: uid(), coachTitle: uid(), coachBody: uid(), coachList: uid(), coachClose: uid()
  };

  function cpToWinPct(rawCp) {
    if (rawCp >= 9000) return 100;
    if (rawCp <= -9000) return 0;
    const clamped = Math.max(-1200, Math.min(1200, rawCp));
    const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
    return Math.max(1, Math.min(99, Math.round(win)));
  }

  const OPENING_BOOK = {
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq": [
      { from: "e2", to: "e4", promo: "", rawCp: 35, winPct: 53, pvLine: ["e2e4", "c7c5", "g1f3"] },
      { from: "d2", to: "d4", promo: "", rawCp: 32, winPct: 53, pvLine: ["d2d4", "g8f6", "c2c4"] },
      { from: "g1", to: "f3", promo: "", rawCp: 25, winPct: 52, pvLine: ["g1f3", "d7d5", "d2d4"] }
    ],
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq": [
      { from: "c7", to: "c5", promo: "", rawCp: -25, winPct: 48, pvLine: ["c7c5", "g1f3", "d7d6"] },
      { from: "e7", to: "e5", promo: "", rawCp: -28, winPct: 47, pvLine: ["e7e5", "g1f3", "b8c6"] },
      { from: "c7", to: "c6", promo: "", rawCp: -32, winPct: 47, pvLine: ["c7c6", "d2d4", "d7d5"] }
    ],
    "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq": [
      { from: "g8", to: "f6", promo: "", rawCp: -22, winPct: 48, pvLine: ["g8f6", "c2c4", "e7e6"] },
      { from: "d7", to: "d5", promo: "", rawCp: -26, winPct: 48, pvLine: ["d7d5", "c2c4", "e7e6"] },
      { from: "e7", to: "e6", promo: "", rawCp: -30, winPct: 47, pvLine: ["e7e6", "c2c4", "g8f6"] }
    ],
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": [
      { from: "g1", to: "f3", promo: "", rawCp: 36, winPct: 53, pvLine: ["g1f3", "b8c6", "f1b5"] },
      { from: "f1", to: "c4", promo: "", rawCp: 28, winPct: 53, pvLine: ["f1c4", "g8f6", "d2d3"] },
      { from: "b1", to: "c3", promo: "", rawCp: 22, winPct: 52, pvLine: ["b1c3", "g8f6", "f2f4"] }
    ],
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq": [
      { from: "b8", to: "c6", promo: "", rawCp: -26, winPct: 48, pvLine: ["b8c6", "f1b5", "a7a6"] },
      { from: "g8", to: "f6", promo: "", rawCp: -30, winPct: 47, pvLine: ["g8f6", "f3e5", "d7d6"] },
      { from: "d7", to: "d6", promo: "", rawCp: -42, winPct: 46, pvLine: ["d7d6", "d2d4", "e5d4"] }
    ],
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq": [
      { from: "f1", to: "b5", promo: "", rawCp: 38, winPct: 54, pvLine: ["f1b5", "a7a6", "b5a4"] },
      { from: "f1", to: "c4", promo: "", rawCp: 34, winPct: 53, pvLine: ["f1c4", "f8c5", "c2c3"] },
      { from: "d2", to: "d4", promo: "", rawCp: 30, winPct: 53, pvLine: ["d2d4", "e5d4", "f3d4"] }
    ],
    "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": [
      { from: "g1", to: "f3", promo: "", rawCp: 35, winPct: 53, pvLine: ["g1f3", "d7d6", "d2d4"] },
      { from: "c2", to: "c3", promo: "", rawCp: 26, winPct: 52, pvLine: ["c2c3", "g8f6", "e4e5"] },
      { from: "b1", to: "c3", promo: "", rawCp: 24, winPct: 52, pvLine: ["b1c3", "b8c6", "g1f3"] }
    ],
    "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq": [
      { from: "d7", to: "d6", promo: "", rawCp: -25, winPct: 48, pvLine: ["d7d6", "d2d4", "c5d4"] },
      { from: "b8", to: "c6", promo: "", rawCp: -27, winPct: 48, pvLine: ["b8c6", "d2d4", "c5d4"] },
      { from: "e7", to: "e6", promo: "", rawCp: -28, winPct: 47, pvLine: ["e7e6", "d2d4", "c5d4"] }
    ],
    "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": [
      { from: "d2", to: "d4", promo: "", rawCp: 38, winPct: 54, pvLine: ["d2d4", "d7d5", "b1c3"] },
      { from: "b1", to: "c3", promo: "", rawCp: 30, winPct: 53, pvLine: ["b1c3", "d7d5", "g1f3"] },
      { from: "g1", to: "f3", promo: "", rawCp: 28, winPct: 53, pvLine: ["g1f3", "d7d5", "b1c3"] }
    ],
    "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq": [
      { from: "c2", to: "c4", promo: "", rawCp: 36, winPct: 53, pvLine: ["c2c4", "e7e6", "b1c3"] },
      { from: "c1", to: "f4", promo: "", rawCp: 26, winPct: 52, pvLine: ["c1f4", "g8f6", "e2e3"] },
      { from: "g1", to: "f3", promo: "", rawCp: 28, winPct: 53, pvLine: ["g1f3", "g8f6", "c2c4"] }
    ]
  };

  const KEY = "masterches_cfg_v9_0";
  const DEF = {
    lang: "vi",
    enabled: true,
    speedProfile: "blitz",
    think: 700,
    maxDepth: 14,
    maxMoves: 3,
    hashMb: 64,
    useBook: true,
    earlyStop: true,
    alwaysAnalyze: true,
    threatMs: 180,
    coachMode: true,
    targetHighlight: true,
    limitEngineElo: false,
    targetElo: 1500,
    showBest: true,
    showScoreTag: true,
    showThreat: true,
    showBalance: true,
    arrowFadeHover: false,
    px: null, py: null,
    cx: null, cy: null
  };

  let cfg = Object.assign({}, DEF);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved) Object.assign(cfg, saved);
  } catch (e) {}
  cfg.targetElo = Math.max(600, Math.min(2800, Number(cfg.targetElo) || 1500));
  cfg.maxDepth = Math.max(1, Math.min(24, Number(cfg.maxDepth) || 14));
  cfg.think = Math.max(150, Math.min(4000, Number(cfg.think) || 700));
  cfg.maxMoves = Math.max(1, Math.min(5, Number(cfg.maxMoves) || 3));
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} };

  const I18N = {
    vi: {
      secTempo: "NHỊP ĐỘ TRẬN ĐẤU",
      presetBullet: "⚡ Bullet",
      presetBlitz: "🔥 Blitz",
      presetRapid: "⏳ Rapid",
      secCoach: "HUẤN LUYỆN VIÊN (BOT)",
      togCoachCard: "Thẻ Coach nổi",
      togRings: "Vòng tròn ô đích",
      togAlways: "Luôn phân tích",
      togThreats: "Cảnh báo đe dọa",
      secStrength: "SỨC MẠNH ENGINE",
      offHelper: "Tắt (Max Stockfish)",
      togLimit: "Giới hạn ELO Engine",
      targetElo: "ELO mục tiêu",
      secAnalysis: "THÔNG SỐ PHÂN TÍCH",
      maxTime: "Thời gian nghĩ tối đa",
      searchDepth: "Độ sâu tìm kiếm",
      numMoves: "Gợi ý tối đa",
      movesUnit: "nước",
      togBook: "Sách khai cuộc",
      togEarly: "Dừng sớm khi rõ",
      secDisplay: "HIỂN THỊ BÀN CỜ",
      togArrows: "Mũi tên nước đi",
      togWinPct: "Nhãn % thắng",
      togBalance: "Thanh cân bằng",
      togFade: "Mờ khi rê chuột",
      btnOn: "TURN ON",
      btnOff: "TURN OFF",
      btnReanalyze: "Phân tích lại",
      whitePct: (p) => `Trắng ${p}%`,
      blackPct: (p) => `Đen ${p}%`,
      whiteBetter: "Trắng ưu thế",
      blackBetter: "Đen ưu thế",
      balanced: "Cân bằng",
      threatTag: "Đe dọa",
      coachWaitTitle: "Đang chờ Bot đi nước tiếp theo...",
      coachWaitBody: "Quan sát nước đi của Bot để Coach phân tích chiến thuật ứng phó.",
      coachWarnTitle: "Cảnh báo thế cờ bất lợi",
      coachWarnBody: "Thế trận hiện tại đang chịu sức ép chiếu hết hoặc thất thế nặng.",
      coachWarnTip: "Ưu tiên tìm nước chiếu cầu hòa hoặc che chắn Vua ngay lập tức.",
      coachBestPrefix: "Nước tốt nhất:",
      coachTurnPrefix: "Tới lượt bạn. Nước đề xuất:",
      stInit: "Đang khởi tạo...",
      stLoading: (i, n) => `Đang nạp Engine (${i}/${n})...`,
      stLoadErr: "Lỗi: Không tải được Stockfish",
      stReadyBot: "Coach sẵn sàng (/play/computer)",
      stReady: "Engine sẵn sàng",
      stFindBoard: "Đang tìm bàn cờ...",
      stWaitGame: "Chờ ván đấu bắt đầu...",
      stOff: "Đã tắt (TURN OFF)",
      stWaitBot: "Đang chờ Bot đi...",
      stWaitOpp: "Đang chờ đối thủ đi...",
      stNoMove: "Hết nước đi",
      stNoSafe: "Không có nước đi an toàn",
      stDanger: "Cảnh báo: Thế cờ đang thất thế nặng",
      stBook: "Sách khai cuộc:",
      stSug: (ms) => `Gợi ý (${ms} ms):`
    },
    en: {
      secTempo: "GAME TEMPO PRESETS",
      presetBullet: "⚡ Bullet",
      presetBlitz: "🔥 Blitz",
      presetRapid: "⏳ Rapid",
      secCoach: "COACH (BOT MODE)",
      togCoachCard: "Floating coach card",
      togRings: "Target square rings",
      togAlways: "Always analyze",
      togThreats: "Threat warnings",
      secStrength: "ENGINE STRENGTH",
      offHelper: "Off (Full Stockfish)",
      togLimit: "Limit engine ELO",
      targetElo: "Target ELO",
      secAnalysis: "ANALYSIS TUNING",
      maxTime: "Max thinking time",
      searchDepth: "Search depth",
      numMoves: "Max suggestions",
      movesUnit: "moves",
      togBook: "Opening book",
      togEarly: "Stop early when clear",
      secDisplay: "BOARD DISPLAY",
      togArrows: "Move arrows",
      togWinPct: "Win % label",
      togBalance: "Balance bar",
      togFade: "Fade on hover",
      btnOn: "TURN ON",
      btnOff: "TURN OFF",
      btnReanalyze: "Re-analyze",
      whitePct: (p) => `White ${p}%`,
      blackPct: (p) => `Black ${p}%`,
      whiteBetter: "White is better",
      blackBetter: "Black is better",
      balanced: "Equal position",
      threatTag: "Threat",
      coachWaitTitle: "Waiting for Bot's move...",
      coachWaitBody: "Watch the Bot's move to receive a tactical response plan.",
      coachWarnTitle: "Disadvantage Warning",
      coachWarnBody: "The current position faces heavy pressure or a mating threat.",
      coachWarnTip: "Prioritize perpetual check or immediate King shelter.",
      coachBestPrefix: "Best move:",
      coachTurnPrefix: "Your turn. Suggested move:",
      stInit: "Initializing...",
      stLoading: (i, n) => `Loading Engine (${i}/${n})...`,
      stLoadErr: "Error: Failed to load Stockfish",
      stReadyBot: "Coach ready (/play/computer)",
      stReady: "Engine ready",
      stFindBoard: "Scanning for chessboard...",
      stWaitGame: "Waiting for game to start...",
      stOff: "Turned Off (TURN OFF)",
      stWaitBot: "Waiting for Bot...",
      stWaitOpp: "Waiting for opponent...",
      stNoMove: "No legal moves",
      stNoSafe: "No safe moves found",
      stDanger: "Warning: Severe disadvantage",
      stBook: "Opening Book:",
      stSug: (ms) => `Suggestions (${ms} ms):`
    }
  };
  const tr = () => I18N[cfg.lang] || I18N.vi;

  function getRankLabel(elo) {
    if (cfg.lang === "en") {
      if (elo < 900) return "Novice";
      if (elo < 1200) return "Beginner";
      if (elo < 1500) return "Intermediate";
      if (elo < 1800) return "Club Player";
      if (elo < 2100) return "Expert";
      if (elo < 2450) return "Master";
      return "Grandmaster";
    }
    if (elo < 900) return "Tập sự";
    if (elo < 1200) return "Sơ cấp";
    if (elo < 1500) return "Trung bình";
    if (elo < 1800) return "Khá";
    if (elo < 2100) return "Cao thủ";
    if (elo < 2450) return "Kiện tướng";
    return "Đại Kiện Tướng";
  }

  function getEloParams() {
    const elo = Math.max(600, Math.min(2800, cfg.targetElo));
    if (!cfg.limitEngineElo) {
      return {
        limited: false,
        skill: 20,
        uciElo: 2800,
        effectiveDepth: cfg.maxDepth,
        effectiveThink: cfg.think,
        allowBook: cfg.useBook,
        allowEarlyStop: cfg.earlyStop
      };
    }

    const ratio = (elo - 600) / (2800 - 600);
    const skill = Math.max(0, Math.min(20, Math.round(Math.pow(ratio, 1.15) * 20)));
    const uciElo = Math.max(1350, Math.min(2800, elo));

    let eloDepthCap = 24;
    if (elo <= 800) eloDepthCap = 2;
    else if (elo <= 1000) eloDepthCap = 3;
    else if (elo <= 1200) eloDepthCap = 4;
    else if (elo <= 1400) eloDepthCap = 6;
    else if (elo <= 1600) eloDepthCap = 8;
    else if (elo <= 1850) eloDepthCap = 11;
    else if (elo <= 2100) eloDepthCap = 14;
    else if (elo <= 2400) eloDepthCap = 18;

    const effectiveDepth = Math.min(cfg.maxDepth, eloDepthCap);
    const eloThinkCap = Math.round(160 + Math.pow(ratio, 1.2) * (cfg.think - 160));
    const effectiveThink = Math.min(cfg.think, Math.max(150, eloThinkCap));

    return {
      limited: true,
      skill,
      uciElo,
      effectiveDepth,
      effectiveThink,
      allowBook: cfg.useBook && elo >= 1350,
      allowEarlyStop: false
    };
  }

  function applyEngineStrength() {
    if (!sf || !ready) return;
    const p = getEloParams();
    sf.postMessage(`setoption name Skill Level value ${p.skill}`);
    if (p.limited) {
      sf.postMessage("setoption name UCI_LimitStrength value true");
      sf.postMessage(`setoption name UCI_Elo value ${p.uciElo}`);
    } else {
      sf.postMessage("setoption name UCI_LimitStrength value false");
    }
  }

  const PIECE_VN = { p: "Tốt", n: "Mã", b: "Tượng", r: "Xe", q: "Hậu", k: "Vua" };
  const PIECE_EN = { p: "Pawn", n: "Knight", b: "Bishop", r: "Rook", q: "Queen", k: "King" };
  const PIECE_VAL = { p: 1, n: 3, b: 3.1, r: 5, q: 9, k: 100 };
  const CENTER_SQ = new Set(["d4", "e4", "d5", "e5"]);
  const EXT_CENTER_SQ = new Set(["c3", "d3", "e3", "f3", "c4", "f4", "c5", "f5", "c6", "d6", "e6", "f6"]);

  function sqToIdx(q) { return { r: 8 - +q[1], c: q.charCodeAt(0) - 97 }; }
  function idxToSq(r, c) {
    if (r < 0 || r > 7 || c < 0 || c > 7) return null;
    return String.fromCharCode(97 + c) + (8 - r);
  }

  function getAttackedSquares(g, r, c) {
    const pc = g[r][c];
    if (!pc) return [];
    const t = pc.toLowerCase();
    const isW = pc === pc.toUpperCase();
    const out = [];
    const add = (nr, nc) => { const s = idxToSq(nr, nc); if (s) out.push(s); };

    if (t === "p") {
      const dir = isW ? -1 : 1;
      add(r + dir, c - 1); add(r + dir, c + 1);
    } else if (t === "n") {
      [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]].forEach(([dr, dc]) => add(r + dr, c + dc));
    } else if (t === "k") {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (dr || dc) add(r + dr, c + dc);
    } else {
      const dirs = [];
      if (t === "r" || t === "q") dirs.push([-1,0],[1,0],[0,-1],[0,1]);
      if (t === "b" || t === "q") dirs.push([-1,-1],[-1,1],[1,-1],[1,1]);
      dirs.forEach(([dr, dc]) => {
        let nr = r + dr, nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          add(nr, nc);
          if (g[nr][nc]) break;
          nr += dr; nc += dc;
        }
      });
    }
    return out;
  }

  function detectUnblockedAllies(g, fromSq, isWhite) {
    const { r, c } = sqToIdx(fromSq);
    const dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];
    const opened = [];
    const names = cfg.lang === "en" ? PIECE_EN : PIECE_VN;
    dirs.forEach(([dr, dc]) => {
      let nr = r + dr, nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const cell = g[nr][nc];
        if (cell) {
          const cellWhite = cell === cell.toUpperCase();
          const low = cell.toLowerCase();
          const isDiag = dr !== 0 && dc !== 0;
          if (cellWhite === isWhite) {
            if (isDiag && (low === "b" || low === "q")) opened.push(names[low]);
            if (!isDiag && (low === "r" || low === "q")) opened.push(names[low]);
          }
          break;
        }
        nr += dr; nc += dc;
      }
    });
    return Array.from(new Set(opened));
  }

  function buildCoachExplanation(g, move, isWhite) {
    const isEn = cfg.lang === "en";
    const names = isEn ? PIECE_EN : PIECE_VN;
    if (!g || !move || !move.from || !move.to) {
      return {
        headline: isEn ? "Analyzing tactical plan..." : "Đang phân tích ý đồ chiến thuật...",
        reasons: [isEn ? "Waiting for board state." : "Chờ dữ liệu bàn cờ để phân tích nước đi tối ưu."]
      };
    }

    const fromIdx = sqToIdx(move.from);
    const toIdx = sqToIdx(move.to);
    const pc = g[fromIdx.r][fromIdx.c];
    const targetPc = g[toIdx.r][toIdx.c];
    const pType = pc ? pc.toLowerCase() : "";
    const pName = names[pType] || (isEn ? "Piece" : "Quân");
    const promoName = move.promo ? (names[move.promo.toLowerCase()] || (isEn ? "Queen" : "Hậu")) : "";

    const headline = isEn
      ? `${pName} ${move.from} → ${move.to}${promoName ? " (Promote to " + promoName + ")" : ""}`
      : `${pName} ${move.from} → ${move.to}${promoName ? " (Phong " + promoName + ")" : ""}`;

    const sim = g.map(row => row.slice());
    sim[fromIdx.r][fromIdx.c] = "";
    sim[toIdx.r][toIdx.c] = move.promo ? (isWhite ? move.promo.toUpperCase() : move.promo.toLowerCase()) : pc;

    const isCastling = pType === "k" && Math.abs(toIdx.c - fromIdx.c) === 2;
    if (isCastling) {
      if (isEn) {
        const side = toIdx.c > fromIdx.c ? "kingside (O-O)" : "queenside (O-O-O)";
        return {
          headline,
          reasons: [
            `Main idea: Castle ${side} to tuck your King safely behind pawns away from central files.`,
            `Connects your Rooks toward the center to prepare middlegame coordination.`
          ]
        };
      }
      const side = toIdx.c > fromIdx.c ? "cánh Vua (O-O)" : "cánh Hậu (O-O-O)";
      return {
        headline,
        reasons: [
          `Ý đồ chính: Nhập thành ${side} để đưa Vua vào vị trí an toàn sau hàng Tốt, tránh bị chiếu ở trung lộ.`,
          `Đồng thời kết nối hai Xe ra trung tâm, sẵn sàng kiểm soát cột mở cho trung cuộc.`
        ]
      };
    }

    const intentParts = [];
    const tacticalParts = [];

    if (targetPc) {
      const tType = targetPc.toLowerCase();
      const tName = names[tType] || (isEn ? "enemy piece" : "quân đối phương");
      const diff = (PIECE_VAL[tType] || 0) - (PIECE_VAL[pType] || 0);
      if (isEn) {
        intentParts.push(diff >= 1.5
          ? `win material by capturing the ${tName} on ${move.to}`
          : `capture the ${tName} on ${move.to} to weaken opponent's structure`);
      } else {
        intentParts.push(diff >= 1.5
          ? `ăn hơn chất trực tiếp (${tName} tại ${move.to}), tạo ưu thế vật chất rõ rệt`
          : `tiêu diệt ${tName} tại ${move.to} để phá vỡ thế liên kết phòng thủ của địch`);
      }
    } else if (pType === "p" && fromIdx.c !== toIdx.c) {
      intentParts.push(isEn
        ? `capture en passant on ${move.to} to disrupt opponent's pawn chain`
        : `bắt Tốt qua đường tại ${move.to}, phá vỡ cấu trúc Tốt cánh của đối phương`);
    }

    if (move.promo) {
      intentParts.push(isEn
        ? `promote the pawn into a ${promoName} for decisive material power`
        : `đưa Tốt chạm hàng cuối và phong cấp thành ${promoName}, tạo sức mạnh áp đảo`);
    }

    const newAttacks = getAttackedSquares(sim, toIdx.r, toIdx.c);
    const enemyKing = isWhite ? "k" : "K";
    let givesCheck = false;
    const threatenedTargets = [];
    const defendedAllies = [];

    newAttacks.forEach(sqName => {
      const { r, c } = sqToIdx(sqName);
      const occ = sim[r][c];
      if (!occ) return;
      const occWhite = occ === occ.toUpperCase();
      if (occ === enemyKing) {
        givesCheck = true;
      } else if (occWhite !== isWhite) {
        const low = occ.toLowerCase();
        if (low !== "p") threatenedTargets.push(`${names[low]} (${sqName})`);
      } else {
        const low = occ.toLowerCase();
        if (low !== "p" && low !== "k") defendedAllies.push(`${names[low]} (${sqName})`);
      }
    });

    if (givesCheck) {
      intentParts.push(isEn
        ? `deliver check to force a defensive response and gain tempo`
        : `chiếu Vua trực tiếp, buộc đối phương phải chống đỡ và giành nhịp chủ động`);
    }

    if (CENTER_SQ.has(move.to)) {
      intentParts.push(isEn
        ? `occupy the central square ${move.to} to control key lanes`
        : `chiếm lĩnh ô trung tâm ${move.to} để kiểm soát các tuyến chiến lược`);
    } else if (EXT_CENTER_SQ.has(move.to)) {
      intentParts.push(isEn
        ? `control the extended center (${move.to}) and expand piece activity`
        : `khống chế khu vực cận trung tâm (${move.to}), mở rộng tầm hoạt động của quân`);
    }

    const unblocked = detectUnblockedAllies(g, move.from, isWhite);
    if (unblocked.length > 0) {
      intentParts.push(isEn
        ? `open lines for your ${unblocked.join(" and ")}`
        : `mở đường hoạt động thông thoáng cho ${unblocked.join(" và ")}`);
    }

    if (intentParts.length === 0) {
      const homeRank = isWhite ? "1" : "8";
      if (move.from[1] === homeRank && (pType === "n" || pType === "b")) {
        intentParts.push(isEn
          ? `develop a minor piece to ${move.to} and prepare to castle`
          : `phát triển quân nhẹ ra ô chiến lược ${move.to}, chuẩn bị nhập thành`);
      } else if (pType === "r" && (move.to[0] === "d" || move.to[0] === "e" || move.to[0] === "c")) {
        intentParts.push(isEn
          ? `place the Rook on a central file (${move.to}) to exert vertical pressure`
          : `đưa Xe chiếm cột trung tâm (${move.to}) để gây sức ép dọc tuyến`);
      } else if (pType === "p") {
        intentParts.push(isEn
          ? `gain space with the pawn on ${move.to} and free squares behind it`
          : `đẩy Tốt mở rộng không gian tại ${move.to}, tạo khoảng trống cho quân chủ lực`);
      } else {
        intentParts.push(isEn
          ? `reposition ${pName} to ${move.to} for better piece harmony`
          : `điều chuyển ${pName} sang ô ${move.to} nhằm tăng sự phối hợp giữa các quân`);
      }
    }

    if (threatenedTargets.length >= 2) {
      tacticalParts.push(isEn
        ? `Creates a double attack threatening ${threatenedTargets.slice(0, 2).join(" and ")}.`
        : `Tạo đòn tấn công đôi đe dọa đồng thời ${threatenedTargets.slice(0, 2).join(" và ")}.`);
    } else if (threatenedTargets.length === 1) {
      tacticalParts.push(isEn
        ? `Directly pressures ${threatenedTargets[0]}, forcing a defensive reaction.`
        : `Gây sức ép trực tiếp lên ${threatenedTargets[0]}, buộc đối phương phải phòng thủ.`);
    }

    if (defendedAllies.length > 0) {
      tacticalParts.push(isEn
        ? `Also reinforces ${defendedAllies.slice(0, 2).join(", ")}.`
        : `Đồng thời bảo vệ vững chắc cho ${defendedAllies.slice(0, 2).join(", ")}.`);
    }

    if (move.isMateWin) {
      tacticalParts.push(isEn
        ? `Forces checkmate in ${move.mateIn} moves.`
        : `Mở ra chuỗi ép chiếu hết bắt buộc trong ${move.mateIn} nước.`);
    } else if (move.pvLine && move.pvLine.length >= 2) {
      const reply = move.pvLine[1];
      if (reply && reply.length >= 4) {
        tacticalParts.push(isEn
          ? `Likely Bot reply: ${reply.slice(0, 2)} → ${reply.slice(2, 4)}.`
          : `Dự đoán Bot sẽ đáp trả bằng ${reply.slice(0, 2)} → ${reply.slice(2, 4)}.`);
      }
    }

    const reasons = [
      isEn ? `Main idea: ${intentParts.join("; ")}.` : `Ý đồ chính: ${intentParts.join("; ")}.`
    ];
    if (tacticalParts.length > 0) reasons.push(tacticalParts.join(" "));

    return { headline, reasons };
  }

  const CSS = `
    .${CLS.root}{position:fixed;right:14px;bottom:85px;z-index:2147483000;user-select:none;touch-action:manipulation;}
    .${CLS.fab}{width:44px;height:44px;border-radius:50%;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.28) 0px,rgba(59,38,22,.28) 2px,transparent 2px,transparent 8px);border:2px solid #D4A94F;box-shadow:0 0 0 2px rgba(212,169,79,.25),0 6px 16px rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .16s ease,border-color .2s,filter .2s;}
    .${CLS.fab}:hover{transform:scale(1.07);border-color:#E8C979;}
    .${CLS.fab}.think{border-color:#E8C979;box-shadow:0 0 12px rgba(232,201,121,.55),0 6px 16px rgba(0,0,0,.65);}
    .${CLS.fab}.off{filter:grayscale(.85) brightness(.75);border-color:#8C6D3F;}

    .${CLS.panel}{position:fixed;right:14px;bottom:138px;z-index:2147483000;width:356px;max-width:calc(100vw - 24px);max-height:86vh;display:none;flex-direction:column;gap:8px;padding:12px;border-radius:12px;color:#F3E6C8;font:12px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.24) 0px,rgba(59,38,22,.24) 2px,transparent 2px,transparent 9px),linear-gradient(180deg,rgba(232,201,121,.05) 0%,rgba(0,0,0,.22) 100%);border:1px solid rgba(176,141,74,.65);box-shadow:0 14px 34px rgba(0,0,0,.85);overflow-y:auto;box-sizing:border-box;}
    .${CLS.panel}::-webkit-scrollbar{width:5px;}
    .${CLS.panel}::-webkit-scrollbar-track{background:#1F130B;border-radius:4px;}
    .${CLS.panel}::-webkit-scrollbar-thumb{background:#B08D4A;border-radius:4px;}

    .${CLS.head}{display:flex;justify-content:space-between;align-items:center;cursor:move;touch-action:none;gap:8px;}
    .${CLS.badge}{padding:2px 6px;border-radius:5px;background:#D4A94F;color:#1F130B;font:600 10.5px ui-monospace,SFMono-Regular,Menlo,monospace;}
    .${CLS.langBox}{display:inline-flex;background:#1F130B;border:1px solid rgba(176,141,74,.5);border-radius:6px;padding:2px;gap:2px;}
    .${CLS.langBtn}{border:none;border-radius:4px;padding:2px 6px;font:600 10.5px ui-monospace,monospace;cursor:pointer;background:transparent;color:#B9A27A;transition:all .15s;}
    .${CLS.langBtn}.on{background:#D4A94F;color:#1F130B;}
    .${CLS.x}{width:24px;height:24px;border-radius:6px;border:1px solid rgba(176,141,74,.5);background:#3B2616;color:#B9A27A;cursor:pointer;font-size:12px;line-height:1;display:flex;align-items:center;justify-content:center;}
    .${CLS.x}:hover{color:#F3E6C8;border-color:#D4A94F;}

    .${CLS.statusBox}{padding:6px 9px;border-radius:8px;background:#1F130B;border:1px solid rgba(176,141,74,.4);font:500 11px ui-monospace,SFMono-Regular,Menlo,monospace;color:#E8C979;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}

    .${CLS.balWrap}{display:flex;flex-direction:column;gap:4px;}
    .${CLS.balLabels}{display:flex;justify-content:space-between;align-items:center;font-size:11px;}
    .${CLS.balTrack}{width:100%;height:9px;border-radius:999px;background:#1F130B;border:1px solid rgba(176,141,74,.5);overflow:hidden;display:flex;}
    .${CLS.balWhite}{height:100%;width:50%;background:#F3E6C8;transition:width .25s ease;}

    .${CLS.divider}{height:1px;background:rgba(176,141,74,.32);margin:1px 0;}
    .${CLS.sec}{display:flex;flex-direction:column;gap:6px;}
    .${CLS.secHead}{display:flex;justify-content:space-between;align-items:center;}
    .${CLS.secTitle}{font:700 11px Georgia,"Times New Roman",serif;letter-spacing:.12em;text-transform:uppercase;color:#E8C979;margin:0;}

    .${CLS.grid2}{display:grid;grid-template-columns:1fr 1fr;gap:6px;}
    .${CLS.grid3}{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;}
    .${CLS.grid5}{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;margin-top:2px;}

    .${CLS.toggle}{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:8px;background:#1F130B;border:1px solid rgba(176,141,74,.38);color:#B9A27A;font-size:11.5px;cursor:pointer;text-align:left;transition:border-color .15s,color .15s;}
    .${CLS.toggle}:hover{border-color:rgba(212,169,79,.7);}
    .${CLS.toggle}.on{color:#F3E6C8;border-color:rgba(176,141,74,.55);}
    .${CLS.track}{width:28px;height:16px;border-radius:999px;background:#3B2616;border:1px solid rgba(176,141,74,.5);padding:2px;display:flex;align-items:center;justify-content:flex-start;flex-shrink:0;box-sizing:border-box;transition:all .18s;}
    .${CLS.toggle}.on .${CLS.track}{background:#D4A94F;border-color:#E8C979;justify-content:flex-end;}
    .${CLS.knob}{width:10px;height:10px;border-radius:50%;background:#B9A27A;transition:background .18s;}
    .${CLS.toggle}.on .${CLS.knob}{background:#1F130B;}

    .${CLS.inset}{padding:7px 9px;border-radius:8px;background:#1F130B;border:1px solid rgba(176,141,74,.38);display:flex;flex-direction:column;gap:6px;transition:opacity .2s;}
    .${CLS.inset}.dim{opacity:.52;}
    .${CLS.slider}{-webkit-appearance:none;appearance:none;width:100%;height:5px;border-radius:999px;background:#2A1A10;border:1px solid rgba(176,141,74,.45);outline:none;cursor:pointer;margin:2px 0;}
    .${CLS.slider}::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:#D4A94F;border:2px solid #1F130B;box-shadow:0 1px 4px rgba(0,0,0,.6);cursor:pointer;transition:transform .12s,background .15s;}
    .${CLS.slider}::-webkit-slider-thumb:hover{background:#E8C979;transform:scale(1.12);}

    .${CLS.chip}{padding:5px 4px;border-radius:6px;background:#3B2616;border:1px solid rgba(176,141,74,.4);color:#B9A27A;font:500 11px ui-monospace,monospace;cursor:pointer;text-align:center;transition:all .15s;}
    .${CLS.chip}:hover{color:#F3E6C8;border-color:#D4A94F;}
    .${CLS.chip}.on{background:#D4A94F;border-color:#E8C979;color:#1F130B;font-weight:700;}

    .${CLS.footer}{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding-top:2px;}
    .${CLS.actBtn}{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 10px;border-radius:8px;font:600 11.5px system-ui,sans-serif;cursor:pointer;transition:all .15s;}
    .${CLS.actBtn}.powerOn{background:#3F8F5A;border:1px solid #5BB97A;color:#F3E6C8;}
    .${CLS.actBtn}.powerOn:hover{filter:brightness(1.08);}
    .${CLS.actBtn}.powerOff{background:#A63A3A;border:1px solid #D96B6B;color:#F3E6C8;}
    .${CLS.actBtn}.powerOff:hover{filter:brightness(1.08);}
    .${CLS.actBtn}.brass{background:#D4A94F;border:1px solid #E8C979;color:#1F130B;}
    .${CLS.actBtn}.brass:hover{background:#E8C979;}

    .${CLS.coachFloat}{position:fixed;right:16px;top:76px;z-index:2147482900;width:352px;max-width:calc(100vw - 24px);display:none;flex-direction:column;padding:11px 13px;border-radius:12px;color:#F3E6C8;font:12px/1.45 system-ui,-apple-system,sans-serif;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.24) 0px,rgba(59,38,22,.24) 2px,transparent 2px,transparent 9px);border:1px solid rgba(212,169,79,.65);box-shadow:0 12px 28px rgba(0,0,0,.82);user-select:none;}
    .${CLS.coachHead}{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:7px;margin-bottom:7px;border-bottom:1px solid rgba(176,141,74,.38);cursor:move;touch-action:none;}
    .${CLS.coachDot}{width:9px;height:9px;border-radius:50%;background:#3F8F5A;box-shadow:0 0 6px #5BB97A;flex-shrink:0;}
    .${CLS.coachTitle}{font:700 13.5px Georgia,"Times New Roman",serif;color:#F3E6C8;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .${CLS.coachClose}{width:22px;height:22px;border-radius:6px;border:1px solid rgba(176,141,74,.45);background:#3B2616;color:#B9A27A;cursor:pointer;font-size:11px;line-height:1;}
    .${CLS.coachClose}:hover{color:#F3E6C8;border-color:#D4A94F;}
    .${CLS.coachBody}{font-size:12px;font-weight:500;color:#E8C979;margin-bottom:6px;}
    .${CLS.coachList}{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;font-size:11.5px;color:#F3E6C8;}
    .${CLS.coachList} li{position:relative;padding-left:14px;}
    .${CLS.coachList} li::before{content:"";position:absolute;left:2px;top:6px;width:6px;height:6px;background:#D4A94F;transform:rotate(45deg);}
  `;

  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  const styleEl = document.createElement("style");
  styleEl.textContent = CSS;
  shadow.appendChild(styleEl);
  (document.documentElement || document.body).appendChild(host);

  const ovHost = document.createElement("div");
  ovHost.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147482000;";
  const ovShadow = ovHost.attachShadow({ mode: "closed" });
  (document.documentElement || document.body).appendChild(ovHost);

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };

  const coachFloat = el("div", CLS.coachFloat);
  const coachHead = el("div", CLS.coachHead);
  const coachDot = el("span", CLS.coachDot);
  const coachTitle = el("span", CLS.coachTitle, tr().coachWaitTitle);
  const coachClose = el("button", CLS.coachClose, "✕");
  coachClose.onclick = (e) => {
    e.stopPropagation();
    cfg.coachMode = false;
    save();
    syncUI();
    draw();
  };
  coachHead.appendChild(coachDot);
  coachHead.appendChild(coachTitle);
  coachHead.appendChild(coachClose);

  const coachBody = el("div", CLS.coachBody, tr().coachWaitBody);
  const coachList = el("ul", CLS.coachList);
  coachFloat.appendChild(coachHead);
  coachFloat.appendChild(coachBody);
  coachFloat.appendChild(coachList);
  shadow.appendChild(coachFloat);

  if (cfg.cx !== null && cfg.cy !== null) {
    coachFloat.style.left = cfg.cx + "px";
    coachFloat.style.top = cfg.cy + "px";
    coachFloat.style.right = "auto";
  }

  let cDrag = null;
  coachHead.onpointerdown = (e) => {
    if (e.target === coachClose) return;
    const r = coachFloat.getBoundingClientRect();
    cDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    coachHead.setPointerCapture(e.pointerId);
  };
  coachHead.onpointermove = (e) => {
    if (!cDrag) return;
    const x = Math.max(0, Math.min(window.innerWidth - coachFloat.offsetWidth, e.clientX - cDrag.dx));
    const y = Math.max(0, Math.min(window.innerHeight - 50, e.clientY - cDrag.dy));
    coachFloat.style.left = x + "px";
    coachFloat.style.top = y + "px";
    coachFloat.style.right = "auto";
    cfg.cx = x;
    cfg.cy = y;
  };
  coachHead.onpointerup = () => { if (cDrag) { cDrag = null; save(); } };

  const root = el("div", CLS.root);
  const fab = el("div", CLS.fab);
  fab.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#E8C979" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h18"/><path d="M4 15l2-9 6 4 6-4 2 9H4z" fill="rgba(232,201,121,0.22)"/></svg>`;
  root.appendChild(fab);

  const panel = el("div", CLS.panel);

  const head = el("div", CLS.head);
  const titleWrap = el("div");
  titleWrap.style.cssText = "display:flex;align-items:center;gap:7px;";
  titleWrap.innerHTML = `<span style="font:700 16px Georgia,'Times New Roman',serif;color:#F3E6C8;letter-spacing:.3px;">MasterChes</span>`;
  titleWrap.appendChild(el("span", CLS.badge, "v9.0"));

  const rightHead = el("div");
  rightHead.style.cssText = "display:flex;align-items:center;gap:6px;";
  const langBox = el("div", CLS.langBox);
  const btnVi = el("button", CLS.langBtn, "VI");
  const btnEn = el("button", CLS.langBtn, "EN");
  btnVi.onclick = (e) => { e.stopPropagation(); cfg.lang = "vi"; save(); syncUI(); draw(); };
  btnEn.onclick = (e) => { e.stopPropagation(); cfg.lang = "en"; save(); syncUI(); draw(); };
  langBox.appendChild(btnVi);
  langBox.appendChild(btnEn);

  const closeBtn = el("button", CLS.x, "✕");
  rightHead.appendChild(langBox);
  rightHead.appendChild(closeBtn);
  head.appendChild(titleWrap);
  head.appendChild(rightHead);

  const statusBox = el("div", CLS.statusBox, tr().stInit);

  const balWrap = el("div", CLS.balWrap);
  const balLabels = el("div", CLS.balLabels);
  const balWhiteTxt = el("span", null, tr().whitePct(50));
  balWhiteTxt.style.cssText = "font-family:ui-monospace,monospace;color:#F3E6C8;";
  const balSideTxt = el("span", null, tr().balanced);
  balSideTxt.style.cssText = "font-weight:600;color:#5BB97A;";
  const balBlackTxt = el("span", null, tr().blackPct(50));
  balBlackTxt.style.cssText = "font-family:ui-monospace,monospace;color:#B9A27A;";
  balLabels.appendChild(balWhiteTxt);
  balLabels.appendChild(balSideTxt);
  balLabels.appendChild(balBlackTxt);

  const balTrack = el("div", CLS.balTrack);
  const balWhiteBar = el("div", CLS.balWhite);
  balTrack.appendChild(balWhiteBar);
  balWrap.appendChild(balLabels);
  balWrap.appendChild(balTrack);

  panel.appendChild(head);
  panel.appendChild(statusBox);
  panel.appendChild(balWrap);

  const syncFns = [];
  const mkToggle = (getLabelFn, key, cb) => {
    const b = el("button", CLS.toggle);
    const lbl = el("span", null, getLabelFn());
    const track = el("span", CLS.track);
    track.appendChild(el("span", CLS.knob));
    b.appendChild(lbl);
    b.appendChild(track);
    b.onclick = () => { cfg[key] = !cfg[key]; save(); syncUI(); if (cb) cb(); };
    syncFns.push(() => {
      lbl.textContent = getLabelFn();
      b.classList.toggle("on", !!cfg[key]);
    });
    return b;
  };

  panel.appendChild(el("div", CLS.divider));
  const secTempo = el("div", CLS.sec);
  const titleTempo = el("h3", CLS.secTitle, tr().secTempo);
  const tempoGrid = el("div", CLS.grid3);
  const tempoPresets = [
    { id: "bullet", getLabel: () => tr().presetBullet, think: 350, depth: 10, threat: 120, pv: 2 },
    { id: "blitz",  getLabel: () => tr().presetBlitz,  think: 700, depth: 14, threat: 180, pv: 3 },
    { id: "rapid",  getLabel: () => tr().presetRapid,  think: 1600, depth: 18, threat: 260, pv: 3 }
  ];
  tempoPresets.forEach(p => {
    const b = el("button", CLS.chip, p.getLabel());
    b.style.padding = "6px 4px";
    b.onclick = () => {
      cfg.speedProfile = p.id;
      cfg.think = p.think;
      cfg.maxDepth = p.depth;
      cfg.threatMs = p.threat;
      cfg.maxMoves = p.pv;
      save();
      lastKey = "";
      syncUI();
      tick();
    };
    syncFns.push(() => {
      b.textContent = p.getLabel();
      b.classList.toggle("on", cfg.speedProfile === p.id);
    });
    tempoGrid.appendChild(b);
  });
  secTempo.appendChild(titleTempo);
  secTempo.appendChild(tempoGrid);
  panel.appendChild(secTempo);

  panel.appendChild(el("div", CLS.divider));
  const secCoach = el("div", CLS.sec);
  const titleCoach = el("h3", CLS.secTitle, tr().secCoach);
  const coachGrid = el("div", CLS.grid2);
  coachGrid.appendChild(mkToggle(() => tr().togCoachCard, "coachMode", draw));
  coachGrid.appendChild(mkToggle(() => tr().togRings, "targetHighlight", draw));
  coachGrid.appendChild(mkToggle(() => tr().togAlways, "alwaysAnalyze", () => { lastKey = ""; tick(); }));
  coachGrid.appendChild(mkToggle(() => tr().togThreats, "showThreat", () => { if (!cfg.showThreat) threat = null; draw(); }));
  secCoach.appendChild(titleCoach);
  secCoach.appendChild(coachGrid);
  panel.appendChild(secCoach);

  panel.appendChild(el("div", CLS.divider));
  const secStrength = el("div", CLS.sec);
  const strengthHead = el("div", CLS.secHead);
  const titleStrength = el("h3", CLS.secTitle, tr().secStrength);
  const offHelper = el("span", null, tr().offHelper);
  offHelper.style.cssText = "font-size:10.5px;color:#B9A27A;";
  strengthHead.appendChild(titleStrength);
  strengthHead.appendChild(offHelper);

  const limitEloBtn = mkToggle(() => tr().togLimit, "limitEngineElo", () => {
    applyEngineStrength();
    lastKey = "";
    tick();
  });

  const eloInset = el("div", CLS.inset);
  const eloTop = el("div");
  eloTop.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
  const eloLbl = el("span", null, tr().targetElo);
  const eloValBadge = el("span", null, `${cfg.targetElo} (${getRankLabel(cfg.targetElo)})`);
  eloValBadge.style.cssText = "padding:2px 6px;border-radius:5px;background:#3B2616;border:1px solid rgba(176,141,74,.55);font:600 11px ui-monospace,monospace;color:#E8C979;";
  eloTop.appendChild(eloLbl);
  eloTop.appendChild(eloValBadge);

  const eloInp = el("input", CLS.slider);
  eloInp.type = "range";
  eloInp.min = "600";
  eloInp.max = "2800";
  eloInp.step = "50";
  eloInp.value = String(cfg.targetElo);
  eloInp.addEventListener("input", () => {
    cfg.targetElo = Math.max(600, Math.min(2800, Number(eloInp.value)));
    if (!cfg.limitEngineElo) cfg.limitEngineElo = true;
    save();
    syncUI();
  });
  eloInp.addEventListener("change", () => {
    applyEngineStrength();
    lastKey = "";
    tick();
  });

  const rankRow = el("div", CLS.grid5);
  [900, 1250, 1600, 2000, 2500].forEach(elo => {
    const b = el("button", CLS.chip, String(elo));
    b.onclick = () => {
      cfg.targetElo = elo;
      cfg.limitEngineElo = true;
      eloInp.value = String(elo);
      applyEngineStrength();
      save();
      lastKey = "";
      syncUI();
      tick();
    };
    syncFns.push(() => b.classList.toggle("on", cfg.limitEngineElo && cfg.targetElo === elo));
    rankRow.appendChild(b);
  });

  eloInset.appendChild(eloTop);
  eloInset.appendChild(eloInp);
  eloInset.appendChild(rankRow);
  secStrength.appendChild(strengthHead);
  secStrength.appendChild(limitEloBtn);
  secStrength.appendChild(eloInset);
  panel.appendChild(secStrength);

  panel.appendChild(el("div", CLS.divider));
  const secAnalysis = el("div", CLS.sec);
  const titleAnalysis = el("h3", CLS.secTitle, tr().secAnalysis);
  const analysisInset = el("div", CLS.inset);

  const timeRow = el("div");
  timeRow.style.cssText = "display:flex;justify-content:space-between;font-size:11.5px;";
  const timeLbl = el("span", null, tr().maxTime);
  const timeVal = el("span", null, `${cfg.think} ms`);
  timeVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  timeRow.appendChild(timeLbl);
  timeRow.appendChild(timeVal);

  const thinkInp = el("input", CLS.slider);
  thinkInp.type = "range"; thinkInp.min = "150"; thinkInp.max = "4000"; thinkInp.step = "50";
  thinkInp.value = String(cfg.think);
  thinkInp.addEventListener("input", () => {
    cfg.think = Math.max(150, Math.min(4000, Number(thinkInp.value)));
    cfg.speedProfile = "custom";
    save(); syncUI();
  });
  thinkInp.addEventListener("change", () => { lastKey = ""; tick(); });

  const subGrid = el("div", CLS.grid2);
  subGrid.style.gap = "10px";

  const depthBox = el("div");
  const depthTop = el("div");
  depthTop.style.cssText = "display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;";
  const depthLbl = el("span", null, tr().searchDepth);
  const depthVal = el("span", null, String(cfg.maxDepth));
  depthVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  depthTop.appendChild(depthLbl);
  depthTop.appendChild(depthVal);
  const depthInp = el("input", CLS.slider);
  depthInp.type = "range"; depthInp.min = "1"; depthInp.max = "24"; depthInp.step = "1";
  depthInp.value = String(cfg.maxDepth);
  depthInp.addEventListener("input", () => {
    cfg.maxDepth = Math.max(1, Math.min(24, Number(depthInp.value)));
    cfg.speedProfile = "custom";
    save(); syncUI();
  });
  depthInp.addEventListener("change", () => { lastKey = ""; tick(); });
  depthBox.appendChild(depthTop);
  depthBox.appendChild(depthInp);

  const movesBox = el("div");
  const movesTop = el("div");
  movesTop.style.cssText = "display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;";
  const movesLbl = el("span", null, tr().numMoves);
  const movesVal = el("span", null, `${cfg.maxMoves} ${tr().movesUnit}`);
  movesVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  movesTop.appendChild(movesLbl);
  movesTop.appendChild(movesVal);
  const movesInp = el("input", CLS.slider);
  movesInp.type = "range"; movesInp.min = "1"; movesInp.max = "5"; movesInp.step = "1";
  movesInp.value = String(cfg.maxMoves);
  movesInp.addEventListener("input", () => {
    cfg.maxMoves = Math.max(1, Math.min(5, Number(movesInp.value)));
    save(); syncUI();
  });
  movesInp.addEventListener("change", () => { lastKey = ""; tick(); });
  movesBox.appendChild(movesTop);
  movesBox.appendChild(movesInp);

  subGrid.appendChild(depthBox);
  subGrid.appendChild(movesBox);

  analysisInset.appendChild(timeRow);
  analysisInset.appendChild(thinkInp);
  analysisInset.appendChild(subGrid);

  const bookEarlyGrid = el("div", CLS.grid2);
  bookEarlyGrid.appendChild(mkToggle(() => tr().togBook, "useBook"));
  bookEarlyGrid.appendChild(mkToggle(() => tr().togEarly, "earlyStop"));

  secAnalysis.appendChild(titleAnalysis);
  secAnalysis.appendChild(analysisInset);
  secAnalysis.appendChild(bookEarlyGrid);
  panel.appendChild(secAnalysis);

  panel.appendChild(el("div", CLS.divider));
  const secDisplay = el("div", CLS.sec);
  const titleDisplay = el("h3", CLS.secTitle, tr().secDisplay);
  const visGrid = el("div", CLS.grid2);
  visGrid.appendChild(mkToggle(() => tr().togArrows, "showBest", draw));
  visGrid.appendChild(mkToggle(() => tr().togWinPct, "showScoreTag", draw));
  visGrid.appendChild(mkToggle(() => tr().togBalance, "showBalance"));
  visGrid.appendChild(mkToggle(() => tr().togFade, "arrowFadeHover", draw));
  secDisplay.appendChild(titleDisplay);
  secDisplay.appendChild(visGrid);
  panel.appendChild(secDisplay);

  const footer = el("div", CLS.footer);
  const powerBtn = el("button", CLS.actBtn);
  powerBtn.onclick = () => {
    cfg.enabled = !cfg.enabled;
    if (!cfg.enabled) {
      clearArrows();
      coachFloat.style.display = "none";
    } else {
      lastKey = "";
      tick();
    }
    save();
    syncUI();
  };

  const recalcBtn = el("button", `${CLS.actBtn} brass`, tr().btnReanalyze);
  recalcBtn.onclick = () => {
    if (!cfg.enabled) {
      cfg.enabled = true;
      save();
    }
    clearArrows();
    lastKey = "";
    syncUI();
    tick();
  };

  footer.appendChild(powerBtn);
  footer.appendChild(recalcBtn);
  panel.appendChild(footer);

  shadow.appendChild(root);
  shadow.appendChild(panel);

  if (cfg.px !== null && cfg.py !== null) {
    panel.style.left = cfg.px + "px";
    panel.style.top = cfg.py + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  }

  let shown = false;
  const togglePanel = (force) => {
    shown = typeof force === "boolean" ? force : !shown;
    panel.style.display = shown ? "flex" : "none";
  };
  fab.onclick = () => togglePanel();
  closeBtn.onclick = () => togglePanel(false);

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "x" || e.key === "X") {
      const tag = (e.target && e.target.tagName || "").toLowerCase();
      if (tag !== "input" && tag !== "textarea" && !e.target.isContentEditable) {
        togglePanel();
      }
    }
  });

  let drag = null;
  head.onpointerdown = (e) => {
    if (e.target.closest("button")) return;
    const r = panel.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
  };
  head.onpointermove = (e) => {
    if (!drag) return;
    const x = Math.max(0, Math.min(window.innerWidth - panel.offsetWidth, e.clientX - drag.dx));
    const y = Math.max(0, Math.min(window.innerHeight - 50, e.clientY - drag.dy));
    panel.style.left = x + "px"; panel.style.top = y + "px";
    panel.style.right = "auto"; panel.style.bottom = "auto";
    cfg.px = x; cfg.py = y;
  };
  head.onpointerup = () => { if (drag) { drag = null; save(); } };

  function syncUI() {
    const t = tr();
    btnVi.classList.toggle("on", cfg.lang === "vi");
    btnEn.classList.toggle("on", cfg.lang === "en");

    titleTempo.textContent = t.secTempo;
    titleCoach.textContent = t.secCoach;
    titleStrength.textContent = t.secStrength;
    titleAnalysis.textContent = t.secAnalysis;
    titleDisplay.textContent = t.secDisplay;

    offHelper.textContent = t.offHelper;
    offHelper.style.display = cfg.limitEngineElo ? "none" : "inline";
    eloInset.classList.toggle("dim", !cfg.limitEngineElo);
    eloLbl.textContent = t.targetElo;
    eloValBadge.textContent = `${cfg.targetElo} (${getRankLabel(cfg.targetElo)})`;
    if (document.activeElement !== eloInp) eloInp.value = String(cfg.targetElo);

    timeLbl.textContent = t.maxTime;
    timeVal.textContent = `${cfg.think} ms`;
    if (document.activeElement !== thinkInp) thinkInp.value = String(cfg.think);

    depthLbl.textContent = t.searchDepth;
    depthVal.textContent = String(cfg.maxDepth);
    if (document.activeElement !== depthInp) depthInp.value = String(cfg.maxDepth);

    movesLbl.textContent = t.numMoves;
    movesVal.textContent = `${cfg.maxMoves} ${t.movesUnit}`;
    if (document.activeElement !== movesInp) movesInp.value = String(cfg.maxMoves);

    powerBtn.className = `${CLS.actBtn} ${cfg.enabled ? "powerOn" : "powerOff"}`;
    powerBtn.textContent = cfg.enabled ? `● ${t.btnOn}` : `○ ${t.btnOff}`;
    recalcBtn.textContent = `↻ ${t.btnReanalyze}`;
    fab.classList.toggle("off", !cfg.enabled);

    balWrap.style.display = cfg.showBalance ? "flex" : "none";
    const activeCoach = isBotPage() && cfg.coachMode && cfg.enabled;
    coachFloat.style.display = activeCoach ? "flex" : "none";

    syncFns.forEach(fn => fn());
  }
  syncUI();

  let sf = null, ready = false, job = null, jobAt = 0, cur = null;
  let bestMoves = [], threat = null, lastKey = "";
  let boardHovered = false;
  let T = { castle: { K: 1, Q: 1, k: 1, q: 1 }, prev: null, count: 0, pawns: "", half: 0 };

  function setStatus(text) { if (statusBox.textContent !== text) statusBox.textContent = text; }

  function updateBalanceBar(myWinPct, isWhiteSide) {
    const t = tr();
    const whitePct = isWhiteSide ? myWinPct : (100 - myWinPct);
    const blackPct = 100 - whitePct;
    balWhiteBar.style.width = `${whitePct}%`;
    balWhiteTxt.textContent = t.whitePct(whitePct);
    balBlackTxt.textContent = t.blackPct(blackPct);

    if (whitePct >= 56) {
      balSideTxt.textContent = t.whiteBetter;
      balSideTxt.style.color = "#5BB97A";
    } else if (blackPct >= 56) {
      balSideTxt.textContent = t.blackBetter;
      balSideTxt.style.color = "#E8C979";
    } else {
      balSideTxt.textContent = t.balanced;
      balSideTxt.style.color = "#B9A27A";
    }
  }

  function updateCoachCard(boardGrid, move, isWhiteSide, isWaitingTurn) {
    const t = tr();
    if (!isBotPage() || !cfg.coachMode || !cfg.enabled) {
      coachFloat.style.display = "none";
      return;
    }
    coachFloat.style.display = "flex";

    if (isWaitingTurn) {
      coachDot.style.background = "#B9A27A";
      coachDot.style.boxShadow = "none";
      coachTitle.textContent = t.coachWaitTitle;
      coachBody.textContent = t.coachWaitBody;
      coachList.innerHTML = "";
      return;
    }
    if (!move) {
      coachDot.style.background = "#A63A3A";
      coachDot.style.boxShadow = "0 0 6px #A63A3A";
      coachTitle.textContent = t.coachWarnTitle;
      coachBody.textContent = t.coachWarnBody;
      coachList.innerHTML = `<li>${t.coachWarnTip}</li>`;
      return;
    }

    coachDot.style.background = "#3F8F5A";
    coachDot.style.boxShadow = "0 0 6px #5BB97A";
    coachTitle.textContent = `${t.coachBestPrefix} ${move.from} → ${move.to} (${move.scoreText})`;
    const info = buildCoachExplanation(boardGrid, move, isWhiteSide);
    coachBody.textContent = `${t.coachTurnPrefix} ${info.headline}.`;
    coachList.innerHTML = info.reasons.map(r => `<li>${r}</li>`).join("");
  }

  function loadEngine(idx = 0) {
    if (idx >= SF_URLS.length) {
      setStatus(tr().stLoadErr);
      return;
    }
    setStatus(tr().stLoading(idx + 1, SF_URLS.length));
    GM_xmlhttpRequest({
      method: "GET",
      url: SF_URLS[idx],
      timeout: 10000,
      onload: (r) => {
        if (r.status !== 200 || !r.responseText || r.responseText.length < 10000) {
          return loadEngine(idx + 1);
        }
        try {
          const blob = new Blob([r.responseText], { type: "application/javascript" });
          sf = new Worker(URL.createObjectURL(blob));
          sf.onmessage = onEngine;
          sf.onerror = () => loadEngine(idx + 1);
          sf.postMessage("uci");
        } catch (e) {
          loadEngine(idx + 1);
        }
      },
      onerror: () => loadEngine(idx + 1),
      ontimeout: () => loadEngine(idx + 1)
    });
  }
  loadEngine(0);

  function getBoard() {
    const selectors = [
      "wc-chess-board",
      "chess-board",
      "[id^='board-']",
      "[class*='board-layout-chessboard'] [class*='board']",
      ".board"
    ];
    for (let s = 0; s < selectors.length; s++) {
      const list = document.querySelectorAll(selectors[s]);
      for (let i = 0; i < list.length; i++) {
        const r = list[i].getBoundingClientRect();
        if (r.width > 120 && r.height > 120) return list[i];
      }
    }
    const all = document.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      if (all[i].shadowRoot) {
        const sb = all[i].shadowRoot.querySelector("wc-chess-board, chess-board, .board");
        if (sb && sb.getBoundingClientRect().width > 120) return sb;
      }
    }
    return null;
  }

  function sq(e) {
    if (!e) return undefined;
    const ds = e.getAttribute && (e.getAttribute("data-square") || e.getAttribute("square"));
    if (ds) {
      if (/^[1-8]{2}$/.test(ds)) return ds;
      if (/^[a-h][1-8]$/i.test(ds)) return `${ds.toLowerCase().charCodeAt(0) - 96}${ds[1]}`;
    }
    const cn = String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className);
    const m = cn.match(/square-(\d\d)/);
    if (m) return m[1];
    const mAlg = cn.match(/(?:^|\s|-)square-([a-h][1-8])(?:\s|$|-)/i);
    if (mAlg) return `${mAlg[1].toLowerCase().charCodeAt(0) - 96}${mAlg[1][1]}`;
    return undefined;
  }

  function pieceCode(p) {
    if (!p) return "";
    const dp = p.getAttribute && (p.getAttribute("data-piece") || p.getAttribute("piece"));
    if (dp && /^[wb][pnbrqk]$/i.test(dp)) return dp.toLowerCase();

    const cn = String(p.className && p.className.baseVal !== undefined ? p.className.baseVal : p.className);
    const m = cn.match(/(?:^|\s|-)([wb][pnbrqk])(?:\s|$|-)/);
    if (m) return m[1];

    const href = (p.getAttribute && (p.getAttribute("href") || p.getAttribute("xlink:href"))) || "";
    const mh = href.match(/([wb][pnbrqk])/i);
    if (mh) return mh[1].toLowerCase();

    return "";
  }

  function sanitizeMoves(rawList, isWhiteSide) {
    const valid = [];
    const seen = new Set();
    const allowBroader = cfg.maxMoves >= 4;
    const minWinPct = allowBroader ? 20 : 26;
    const minCp = allowBroader ? -380 : -260;

    for (let i = 0; i < rawList.length; i++) {
      const m = rawList[i];
      if (!m || !m.from || !m.to) continue;
      const moveKey = `${m.from}-${m.to}-${m.promo || ""}`;
      if (seen.has(moveKey)) continue;
      seen.add(moveKey);

      const winPct = typeof m.winPct === "number" ? m.winPct : cpToWinPct(m.rawCp);
      if (m.isMateLoss || m.rawCp <= -650 || winPct <= 12) continue;

      valid.push({
        ...m,
        winPct,
        scoreText: m.isMateWin ? "100%" : `${winPct}%`
      });
    }

    valid.sort((a, b) => b.rawCp - a.rawCp);
    if (valid.length === 0) return [];

    updateBalanceBar(valid[0].winPct, isWhiteSide);

    const topCp = valid[0].rawCp;
    const topWin = valid[0].winPct;
    const maxDropCp = allowBroader ? 210 : 130;
    const maxDropWin = allowBroader ? 18 : 11;

    const qualityFiltered = valid.filter((mv, idx) => {
      if (idx === 0) return true;
      if (mv.isMateWin) return true;
      if (mv.rawCp < minCp || mv.winPct < minWinPct) return false;
      if ((topCp - mv.rawCp) > maxDropCp || (topWin - mv.winPct) > maxDropWin) return false;
      return true;
    });

    return qualityFiltered.slice(0, cfg.maxMoves);
  }

  function onEngine(e) {
    const line = String(e.data);
    if (line === "uciok") {
      sf.postMessage(`setoption name Hash value ${cfg.hashMb}`);
      sf.postMessage("setoption name Contempt value 20");
      sf.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      ready = true;
      applyEngineStrength();
      setStatus(isBotPage() ? tr().stReadyBot : tr().stReady);
      scheduleTick(40);
      return;
    }
    if (line.startsWith("info") && job && !job.cancel) {
      const s = line.match(/ score (cp|mate) (-?\d+)/);
      const d = line.match(/ depth (\d+)/);
      const pvIdxM = line.match(/ multipv (\d+)/);
      const pvFullM = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/);
      const depthNum = d ? +d[1] : 0;

      if (s && job.kind === "threat") {
        job.score = s[1] === "cp" ? +s[2] : null;
        job.mate = s[1] === "mate" ? +s[2] : null;
      }

      if (job.kind === "best" && pvFullM) {
        const pvTokens = pvFullM[1].trim().split(/\s+/);
        const moveParts = pvTokens[0].match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)$/);
        if (!moveParts) return;

        const idx = pvIdxM ? (+pvIdxM[1] - 1) : 0;
        let rawCp = 0, isMateWin = false, isMateLoss = false, mateIn = 0;

        if (s) {
          const val = +s[2];
          if (s[1] === "mate") {
            mateIn = Math.abs(val);
            if (val > 0) { isMateWin = true; rawCp = 10000 - val; }
            else { isMateLoss = true; rawCp = -10000 - val; }
          } else {
            rawCp = val;
          }
        }

        const winPct = cpToWinPct(rawCp);
        job.pvs[idx] = {
          from: moveParts[1],
          to: moveParts[2],
          promo: moveParts[3] || "",
          pvLine: pvTokens,
          rawCp,
          winPct,
          isMateWin,
          isMateLoss,
          mateIn,
          scoreText: `${winPct}%`
        };

        const readyCount = job.pvs.filter(Boolean).length;
        if (depthNum >= 2 && readyCount >= 1) {
          bestMoves = sanitizeMoves(job.pvs, job.ctx.white);
          draw();
          if (bestMoves[0]) {
            updateCoachCard(job.ctx.g, bestMoves[0], job.ctx.white, false);
          }
        }

        const eloP = getEloParams();
        if (eloP.allowEarlyStop && !job.stopping && readyCount >= Math.min(2, cfg.maxMoves)) {
          const elapsed = Date.now() - jobAt;
          const mateFound = (idx === 0 && isMateWin && mateIn <= 6);
          const dominant = (depthNum >= 10 && elapsed >= 180 && job.pvs[0] && job.pvs[1] && (job.pvs[0].rawCp - job.pvs[1].rawCp >= 220));
          const deepEnough = (depthNum >= Math.min(14, eloP.effectiveDepth) && elapsed >= 260);
          if (mateFound || dominant || deepEnough) {
            job.stopping = true;
            sf.postMessage("stop");
          }
        }
      }
      return;
    }
    if (line.startsWith("bestmove")) onBest(line);
  }

  function runJob(kind) {
    const c = cur;
    const eloP = getEloParams();
    job = { kind, ctx: c, cancel: false, stopping: false, score: null, mate: null, pvs: [] };
    jobAt = Date.now();
    fab.classList.add("think");

    if (kind === "threat") {
      sf.postMessage("setoption name MultiPV value 1");
      sf.postMessage(`position fen ${c.place} ${c.white ? "b" : "w"} ${c.cs} - 0 1`);
      sf.postMessage(`go movetime ${cfg.threatMs}`);
    } else {
      sf.postMessage(`setoption name MultiPV value ${cfg.maxMoves}`);
      sf.postMessage(`position fen ${c.place} ${c.white ? "w" : "b"} ${c.cs} ${c.ep} ${c.half} 1`);
      sf.postMessage(`go depth ${eloP.effectiveDepth} movetime ${eloP.effectiveThink}`);
    }
  }

  function stopJob() {
    if (job && !job.cancel) {
      job.cancel = true;
      if (sf) sf.postMessage("stop");
    }
    fab.classList.remove("think");
  }

  function clearArrows() {
    stopJob();
    bestMoves = [];
    threat = null;
    draw();
  }

  function onBest(line) {
    const j = job;
    job = null;
    fab.classList.remove("think");
    if (!j || j.cancel) return;

    const board = getBoard();
    if (!board) return;
    const now = readBoard(board);
    if (now.place !== j.ctx.place) { lastKey = ""; return; }

    const m = line.match(/^bestmove ([a-h][1-8])([a-h][1-8])([qrbn]?)/);
    const at = (q) => now.g[8 - +q[1]][q.charCodeAt(0) - 97];

    if (j.kind === "threat") {
      threat = null;
      if (m) {
        const p = at(m[1]), opp = j.ctx.white ? /[pnbrqk]/ : /[PNBRQK]/;
        const tgt = at(m[2]), mineBig = !!tgt && (j.ctx.white ? /[NBRQ]/ : /[nbrq]/).test(tgt);
        if (p && opp.test(p) && ((j.score !== null && j.score >= THREAT_MIN) || (j.mate && j.mate > 0) || mineBig)) {
          threat = { from: m[1], to: m[2] };
        }
      }
      draw();
      runJob("best");
      return;
    }

    if (!m) { setStatus(tr().stNoMove); return; }
    const mine = j.ctx.white ? /[PNBRQK]/ : /[pnbrqk]/;

    const legalCandidates = [];
    for (let i = 0; i < j.pvs.length; i++) {
      const item = j.pvs[i];
      if (!item) continue;
      const pc = at(item.from);
      if (pc && mine.test(pc)) legalCandidates.push(item);
    }

    const pcMain = at(m[1]);
    if (pcMain && mine.test(pcMain)) {
      const hasMain = legalCandidates.some(x => x.from === m[1] && x.to === m[2] && (x.promo || "") === (m[3] || ""));
      if (!hasMain) {
        legalCandidates.unshift({
          from: m[1],
          to: m[2],
          promo: m[3] || "",
          pvLine: [m[1] + m[2] + (m[3] || "")],
          rawCp: legalCandidates[0] ? legalCandidates[0].rawCp : 0,
          winPct: legalCandidates[0] ? legalCandidates[0].winPct : 50
        });
      }
    }

    if (legalCandidates.length > 0 && legalCandidates.every(x => x.isMateLoss || x.rawCp <= -650 || x.winPct <= 12)) {
      const worstPct = Math.max(0, Math.min(12, legalCandidates[0].winPct || 5));
      updateBalanceBar(worstPct, j.ctx.white);
      bestMoves = [];
      draw();
      updateCoachCard(now.g, null, j.ctx.white, false);
      setStatus(tr().stDanger);
      return;
    }

    bestMoves = sanitizeMoves(legalCandidates, j.ctx.white);
    const ms = Date.now() - jobAt;
    updateCoachCard(now.g, bestMoves[0] || null, j.ctx.white, false);

    if (bestMoves.length > 0) {
      setStatus(`${tr().stSug(ms)} ` + bestMoves.map((mv, idx) => `#${idx + 1} ${mv.from}→${mv.to} (${mv.scoreText})`).join(" | "));
    } else {
      setStatus(tr().stNoSafe);
    }
    draw();
  }

  function getPieceNodes(board) {
    const rootNode = board.shadowRoot || board;
    const nodes = [].slice.call(rootNode.querySelectorAll(".piece, [class*='piece-'], [data-piece], use"));
    const br = board.getBoundingClientRect();
    return nodes.filter(n => {
      if (n.closest && n.closest(".promotion-window, [class*='captured']")) return false;
      const r = n.getBoundingClientRect();
      return r.width > 5 && r.right > br.left && r.left < br.right && r.bottom > br.top && r.top < br.bottom;
    });
  }

  function isWhite(board) {
    const ps = getPieceNodes(board);
    let a = null;
    for (let i = 0; i < ps.length; i++) {
      let s = sq(ps[i]);
      if (!s && ps[i].parentElement) s = sq(ps[i].parentElement);
      if (!s) continue;
      const pr = ps[i].getBoundingClientRect();
      if (!pr.width) continue;
      const f = +s[0], x = pr.left + pr.width / 2;
      if (!a) { a = { f, x }; continue; }
      if (f !== a.f) return (f - a.f) * (x - a.x) > 0;
    }
    const coord1 = (board.shadowRoot || board).querySelector(".coordinate-light, .coordinate-dark, text");
    if (coord1 && coord1.textContent.trim() === "1") {
      const br = board.getBoundingClientRect();
      const cr = coord1.getBoundingClientRect();
      return cr.top < br.top + br.height / 2;
    }
    return !board.classList.contains("flipped");
  }

  function readBoard(board) {
    const g = Array.from({ length: 8 }, () => Array(8).fill(""));
    let count = 0;
    const br = board.getBoundingClientRect();
    const cellW = br.width / 8;
    const cellH = br.height / 8;
    const white = isWhite(board);

    getPieceNodes(board).forEach(p => {
      const t = pieceCode(p);
      if (!t) return;
      let s = sq(p);
      if (!s && p.parentElement) s = sq(p.parentElement);

      let colIdx = -1, rowIdx = -1;
      if (s) {
        colIdx = +s[0] - 1;
        rowIdx = 8 - +s[1];
      } else if (cellW > 10) {
        const pr = p.getBoundingClientRect();
        const gx = Math.floor((pr.left + pr.width / 2 - br.left) / cellW);
        const gy = Math.floor((pr.top + pr.height / 2 - br.top) / cellH);
        if (gx >= 0 && gx < 8 && gy >= 0 && gy < 8) {
          colIdx = white ? gx : (7 - gx);
          rowIdx = white ? gy : (7 - gy);
        }
      }

      if (colIdx >= 0 && colIdx < 8 && rowIdx >= 0 && rowIdx < 8 && !g[rowIdx][colIdx]) {
        g[rowIdx][colIdx] = t[0] === "w" ? t[1].toUpperCase() : t[1];
        count++;
      }
    });

    const place = g.map(row => {
      let o = "", n = 0;
      row.forEach(x => { if (x) { o += (n || "") + x; n = 0; } else n++; });
      return o + (n || "");
    }).join("/");
    const pawns = g.map(r => r.map(x => (x === "P" || x === "p") ? x : ".").join("")).join("");
    return { g, place, count, pawns };
  }

  function observe(b) {
    if (b.place === START_FEN) {
      if (T.prev && T.prev !== START_FEN) {
        clearArrows();
        lastKey = "";
        updateBalanceBar(52, true);
        if (sf) sf.postMessage("ucinewgame");
      }
      T.castle = { K: 1, Q: 1, k: 1, q: 1 }; T.half = 0;
      T.prev = b.place; T.count = b.count; T.pawns = b.pawns;
      return;
    }
    const g = b.g, c = T.castle;
    if (g[7][4] !== "K") { c.K = 0; c.Q = 0; }
    if (g[7][7] !== "R") c.K = 0;
    if (g[7][0] !== "R") c.Q = 0;
    if (g[0][4] !== "k") { c.k = 0; c.q = 0; }
    if (g[0][7] !== "r") c.k = 0;
    if (g[0][0] !== "r") c.q = 0;
    if (T.prev && T.prev !== b.place) {
      T.half = (b.count !== T.count || b.pawns !== T.pawns) ? 0 : T.half + 1;
    }
    T.prev = b.place; T.count = b.count; T.pawns = b.pawns;
  }

  function getHighlights(board) {
    const rootNode = board.shadowRoot || board;
    const br = board.getBoundingClientRect();
    const cellW = br.width / 8;
    const white = isWhite(board);
    const out = [];

    rootNode.querySelectorAll(".highlight, [class*='highlight']").forEach(h => {
      const cls = String(h.className && h.className.baseVal !== undefined ? h.className.baseVal : h.className);
      if (/check|danger|threat/i.test(cls)) return;
      const bg = window.getComputedStyle(h).backgroundColor || "";
      if (/rgba?\(\s*(?:2[0-5]\d|1[89]\d)\s*,\s*[0-6]?\d\s*,\s*[0-6]?\d/.test(bg)) return;

      let s = sq(h);
      if (!s && h.parentElement) s = sq(h.parentElement);
      if (!s && cellW > 10) {
        const hr = h.getBoundingClientRect();
        if (hr.width > 5) {
          const gx = Math.floor((hr.left + hr.width / 2 - br.left) / cellW);
          const gy = Math.floor((hr.top + hr.height / 2 - br.top) / cellW);
          if (gx >= 0 && gx < 8 && gy >= 0 && gy < 8) {
            s = `${(white ? gx : 7 - gx) + 1}${8 - (white ? gy : 7 - gy)}`;
          }
        }
      }
      if (s && !out.includes(s)) out.push(s);
    });
    return out;
  }

  function myTurn(board, b, white) {
    const hl = getHighlights(board).slice(-2);
    for (let i = 0; i < hl.length; i++) {
      const s = hl[i];
      const pc = b.g[8 - +s[1]][+s[0] - 1];
      if (pc) {
        if (pc === (white ? "K" : "k")) continue;
        return (pc === pc.toUpperCase()) !== white;
      }
    }
    const moveNodes = document.querySelectorAll("[class*='node'][class*='selected'], [data-whole-move-number] [class*='selected']");
    if (moveNodes.length > 0) {
      const lastMoveNode = moveNodes[moveNodes.length - 1];
      const isBlackMove = lastMoveNode.classList.contains("black") ||
        (lastMoveNode.parentElement && lastMoveNode.parentElement.querySelectorAll("[class*='node']").length >= 2 &&
         lastMoveNode === lastMoveNode.parentElement.querySelectorAll("[class*='node']")[1]);
      return white ? isBlackMove : !isBlackMove;
    }
    if (b.place === START_FEN) return white;
    return !!cfg.alwaysAnalyze;
  }

  function epSquare(board, b, white) {
    const hl = getHighlights(board).slice(-2);
    if (hl.length < 2) return "-";
    let to = null, from = null;
    hl.forEach(s => { if (b.g[8 - +s[1]][+s[0] - 1]) to = s; else from = s; });
    if (!to || !from) return "-";
    const row = 8 - +to[1], tf = +to[0] - 1;
    if (String(b.g[row][tf]).toLowerCase() !== "p") return "-";
    if (from[0] !== to[0] || Math.abs(+to[1] - +from[1]) !== 2) return "-";
    const mid = (Number(to[1]) + Number(from[1])) / 2;
    const my = white ? "P" : "p";
    const adj = [tf - 1, tf + 1].some(f => f >= 0 && f < 8 && b.g[row][f] === my);
    return adj ? String.fromCharCode(97 + tf) + mid : "-";
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  let svgEl = null, lastSig = "";
  const MOVE_STYLES = [
    { col: "#3F8F5A", op: 0.94, w: 0.16, head: 0.40 },
    { col: "#4F7CAC", op: 0.82, w: 0.12, head: 0.33 },
    { col: "#D98E2B", op: 0.76, w: 0.10, head: 0.29 },
    { col: "#2A9D8F", op: 0.68, w: 0.085, head: 0.26 },
    { col: "#9B6B9E", op: 0.62, w: 0.075, head: 0.24 }
  ];
  const THREAT_STYLE = { col: "#A63A3A", op: 0.85, w: 0.11, head: 0.32, dashed: true };

  function areCollinearRays(a1, b1, a2, b2) {
    const dx1 = b1.x - a1.x, dy1 = b1.y - a1.y;
    const dx2 = b2.x - a2.x, dy2 = b2.y - a2.y;
    const len1 = Math.hypot(dx1, dy1) || 1;
    const len2 = Math.hypot(dx2, dy2) || 1;
    const dot = (dx1 / len1) * (dx2 / len2) + (dy1 / len1) * (dy2 / len2);
    if (dot < 0.995) return false;
    const cross = Math.abs((a2.x - a1.x) * (dy1 / len1) - (a2.y - a1.y) * (dx1 / len1));
    return cross < 4;
  }

  function draw() {
    const board = getBoard();
    const showB = board && cfg.enabled && cfg.showBest && bestMoves.length > 0;
    const items = [];

    if (showB) {
      for (let idx = bestMoves.length - 1; idx >= 0; idx--) {
        items.push({
          m: bestMoves[idx],
          st: MOVE_STYLES[idx] || MOVE_STYLES[MOVE_STYLES.length - 1],
          lbl: `#${idx + 1} ${bestMoves[idx].scoreText}`,
          idx
        });
      }
    }
    if (board && cfg.enabled && cfg.showThreat && threat) {
      items.push({ m: threat, st: THREAT_STYLE, lbl: tr().threatTag, idx: 9 });
    }

    if (!items.length) {
      if (svgEl) { svgEl.remove(); svgEl = null; lastSig = ""; }
      return;
    }

    const white = isWhite(board), r = board.getBoundingClientRect(), s = r.width / 8;
    const fadeFactor = (cfg.arrowFadeHover && boardHovered) ? 0.40 : 1.0;
    const allowRings = isBotPage() && cfg.coachMode && cfg.targetHighlight;
    const sig = `${r.left}|${r.top}|${r.width}|${white}|${cfg.showScoreTag}|${allowRings}|${fadeFactor}|` + items.map(x => `${x.m.from}${x.m.to}${x.lbl}`).join(",");
    if (sig === lastSig && svgEl) return;
    lastSig = sig;

    if (!svgEl) {
      svgEl = document.createElementNS(SVG_NS, "svg");
      svgEl.style.cssText = "position:fixed;pointer-events:none;overflow:visible;transition:opacity 0.18s ease;";
      ovShadow.appendChild(svgEl);
    }
    svgEl.style.opacity = String(fadeFactor);
    svgEl.setAttribute("width", r.width);
    svgEl.setAttribute("height", r.height);
    svgEl.style.left = r.left + "px";
    svgEl.style.top = r.top + "px";
    svgEl.innerHTML = "";

    const center = (q) => {
      const f = q.charCodeAt(0) - 97, k = +q[1] - 1;
      return { x: (white ? f : 7 - f) * s + s / 2, y: (white ? 7 - k : k) * s + s / 2 };
    };

    if (showB && allowRings && bestMoves[0]) {
      const cFrom = center(bestMoves[0].from);
      const cTo = center(bestMoves[0].to);

      const ringFrom = document.createElementNS(SVG_NS, "circle");
      ringFrom.setAttribute("cx", cFrom.x); ringFrom.setAttribute("cy", cFrom.y);
      ringFrom.setAttribute("r", s * 0.40);
      ringFrom.setAttribute("fill", "none");
      ringFrom.setAttribute("stroke", "#D4A94F");
      ringFrom.setAttribute("stroke-width", Math.max(2, s * 0.04));
      svgEl.appendChild(ringFrom);

      const ringTo = document.createElementNS(SVG_NS, "circle");
      ringTo.setAttribute("cx", cTo.x); ringTo.setAttribute("cy", cTo.y);
      ringTo.setAttribute("r", s * 0.41);
      ringTo.setAttribute("fill", "rgba(212,169,79,0.16)");
      ringTo.setAttribute("stroke", "#E8C979");
      ringTo.setAttribute("stroke-width", Math.max(2.2, s * 0.048));
      svgEl.appendChild(ringTo);
    }

    const computed = items.map(it => ({
      ...it,
      a: center(it.m.from),
      b: center(it.m.to),
      laneOffset: 0
    }));

    for (let i = 0; i < computed.length; i++) {
      let groupIndex = 0;
      for (let j = 0; j < computed.length; j++) {
        if (i === j) continue;
        if (areCollinearRays(computed[i].a, computed[i].b, computed[j].a, computed[j].b)) {
          if (computed[i].idx === 9) groupIndex = 1.4;
          else if (computed[i].idx > 0) groupIndex = (computed[i].idx % 2 === 1 ? -1 : 1) * Math.ceil(computed[i].idx / 2) * 0.85;
        }
      }
      computed[i].laneOffset = groupIndex * s * 0.16;
    }

    computed.forEach(({ a, b, st, lbl, laneOffset }) => {
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      const px = -uy, py = ux;

      const ax = a.x + px * laneOffset;
      const ay = a.y + py * laneOffset;
      const bxEnd = b.x + px * laneOffset;
      const byEnd = b.y + py * laneOffset;

      const head = s * st.head;
      const bx = bxEnd - ux * head * 0.78, by = byEnd - uy * head * 0.78;
      const sw = s * st.w;

      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("opacity", st.op);

      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", ax + ux * s * 0.22); line.setAttribute("y1", ay + uy * s * 0.22);
      line.setAttribute("x2", bx); line.setAttribute("y2", by);
      line.setAttribute("stroke", st.col); line.setAttribute("stroke-width", sw);
      line.setAttribute("stroke-linecap", "round");
      if (st.dashed) line.setAttribute("stroke-dasharray", `${s * 0.12} ${s * 0.10}`);

      const tri = document.createElementNS(SVG_NS, "polygon");
      tri.setAttribute("points", `${bxEnd},${byEnd} ${bx + px * head * 0.55},${by + py * head * 0.55} ${bx - px * head * 0.55},${by - py * head * 0.55}`);
      tri.setAttribute("fill", st.col);

      g.appendChild(line);
      g.appendChild(tri);

      if (cfg.showScoreTag && lbl) {
        const sideSign = laneOffset < 0 ? -1 : 1;
        const tx = bxEnd + px * (s * 0.22 * sideSign) - ux * (s * 0.14);
        const ty = byEnd + py * (s * 0.22 * sideSign) - uy * (s * 0.14);
        const bw = Math.max(s * 0.40, lbl.length * s * 0.105 + s * 0.12);
        const bh = s * 0.21;

        const rect = document.createElementNS(SVG_NS, "rect");
        rect.setAttribute("x", tx - bw / 2); rect.setAttribute("y", ty - bh / 2);
        rect.setAttribute("width", bw); rect.setAttribute("height", bh); rect.setAttribute("rx", bh / 2);
        rect.setAttribute("fill", "#2A1A10");
        rect.setAttribute("stroke", st.dashed ? "#A63A3A" : "#B08D4A");
        rect.setAttribute("stroke-width", "1.4");

        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", tx); text.setAttribute("y", ty + bh * 0.15);
        text.setAttribute("fill", "#F3E6C8");
        text.setAttribute("font-size", (s * 0.13) + "px");
        text.setAttribute("font-family", "ui-monospace,monospace");
        text.setAttribute("font-weight", "600");
        text.setAttribute("text-anchor", "middle");
        text.textContent = lbl;

        g.appendChild(rect);
        g.appendChild(text);
      }
      svgEl.appendChild(g);
    });
  }

  let tickTimer = null;
  let lastBoardRef = null;
  let lastPath = location.pathname;

  function scheduleTick(ms = 80) {
    if (tickTimer) return;
    tickTimer = setTimeout(() => { tickTimer = null; tick(); }, ms);
  }

  function tick() {
    const t = tr();
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      syncUI();
      draw();
    }

    const board = getBoard();
    if (!board) {
      lastBoardRef = null;
      clearArrows();
      coachFloat.style.display = "none";
      return setStatus(t.stFindBoard);
    }

    if (board !== lastBoardRef) {
      lastBoardRef = board;
      lastKey = "";
      bestMoves = [];
      threat = null;
      if (sf && ready) sf.postMessage("ucinewgame");
      attachObserver(board);
    }

    const b = readBoard(board);
    if (b.count < 2) return setStatus(t.stWaitGame);
    observe(b);

    if (!cfg.enabled) {
      coachFloat.style.display = "none";
      return setStatus(t.stOff);
    }
    if (!sf || !ready) return;

    if (job) {
      if (job.ctx.place !== b.place) stopJob();
      return;
    }

    const white = isWhite(board);
    if (!myTurn(board, b, white)) {
      if (bestMoves.length || threat) { bestMoves = []; threat = null; draw(); }
      updateCoachCard(b.g, null, white, true);
      return setStatus(isBotPage() ? t.stWaitBot : t.stWaitOpp);
    }

    const c = T.castle;
    const cs = ((c.K ? "K" : "") + (c.Q ? "Q" : "") + (c.k ? "k" : "") + (c.q ? "q" : "")) || "-";
    const ep = epSquare(board, b, white);
    const key = `${b.place}|${white ? "w" : "b"}|${cs}|${ep}|m${cfg.maxMoves}|d${cfg.maxDepth}|t${cfg.think}|elo${cfg.limitEngineElo ? cfg.targetElo : "max"}`;

    if (key === lastKey) return;
    lastKey = key;

    const eloP = getEloParams();
    const bookKey = `${b.place} ${white ? "w" : "b"} ${cs}`;
    if (eloP.allowBook && OPENING_BOOK[bookKey]) {
      bestMoves = sanitizeMoves(OPENING_BOOK[bookKey], white);
      threat = null;
      updateCoachCard(b.g, bestMoves[0] || null, white, false);
      setStatus(`${t.stBook} ` + bestMoves.map((mv, i) => `#${i + 1} ${mv.from}→${mv.to} (${mv.scoreText})`).join(" | "));
      draw();
      return;
    }

    cur = { place: b.place, g: b.g, cs, ep, half: T.half, white, key };
    bestMoves = []; threat = null;
    if (cfg.showThreat && cfg.speedProfile !== "bullet") runJob("threat");
    else runJob("best");
  }

  let obs = null, obsTarget = null, bodyObs = null;
  function attachObserver(board) {
    if (board === obsTarget) return;
    if (obs) obs.disconnect();
    obsTarget = board;
    const targetNode = board.shadowRoot || board;
    obs = new MutationObserver(() => scheduleTick(70));
    obs.observe(targetNode, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "transform"] });

    board.addEventListener("pointerenter", () => { boardHovered = true; draw(); });
    board.addEventListener("pointerleave", () => { boardHovered = false; draw(); });
    board.addEventListener("touchstart", () => { boardHovered = true; draw(); }, { passive: true });
    board.addEventListener("touchend", () => { setTimeout(() => { boardHovered = false; draw(); }, 400); }, { passive: true });
  }

  bodyObs = new MutationObserver(() => {
    const b = getBoard();
    if (b && b !== lastBoardRef) scheduleTick(50);
  });
  if (document.body) {
    bodyObs.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener("resize", () => requestAnimationFrame(draw));
  window.addEventListener("scroll", () => requestAnimationFrame(draw), true);
  setInterval(tick, 750);
})();
