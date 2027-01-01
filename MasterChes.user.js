// ==UserScript==
// @name         Master Ches
// @namespace    master-ches
// @version      3.4
// @description  Chess study and tactical analysis with Stockfish NNUE, Maia-3 ONNX, hybrid Stockfish/Maia analysis, MultiPV, Oak Wood Study UI, Coach Card, and configurable engine settings.
// @author       Master Ches
// @match        https://www.chess.com/play/computer
// @match        https://www.chess.com/*
// @match        https://www.chess.com/play/computer?*
// @match        https://chess.com/play/computer*
// @match        https://www.chess.com/puzzles*
// @match        https://chess.com/puzzles*
// @match        https://lichess.org/*
// @updateURL    https://raw.githubusercontent.com/hmduongdl/MasterChes-tool/main/MasterChes.user.js
// @downloadURL  https://raw.githubusercontent.com/hmduongdl/MasterChes-tool/main/MasterChes.user.js
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @connect      cdnjs.cloudflare.com
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// @connect      github.com
// @connect      api.github.com
// @connect      raw.githubusercontent.com
// @connect      release-assets.githubusercontent.com
// @connect      objects.githubusercontent.com
// @connect      huggingface.co
// @connect      hf.co
// @connect      us.aws.cdn.hf.co
// @connect      cdn-lfs.huggingface.co
// @connect      cas-bridge.xethub.hf.co
// ==/UserScript==

(function () {
  "use strict";

  function isChessAnalysisPage() {
    return /(^|\.)chess\.com$/i.test(location.hostname) &&
      /^\/analysis(?:\/|$)/i.test(location.pathname);
  }

  const SCRIPT_VERSION = typeof GM_info === "object" && GM_info && GM_info.script && GM_info.script.version
    ? GM_info.script.version
    : "3.4";
  const UPDATE_URL = "https://raw.githubusercontent.com/hmduongdl/MasterChes-tool/main/MasterChes.user.js";
  // Use the GitHub API for checks because the raw-content CDN can briefly serve a cached version after a push.
  const UPDATE_CHECK_URL = "https://api.github.com/repos/hmduongdl/MasterChes-tool/contents/MasterChes.user.js?ref=main";
  const ENGINES = {
    sf19: {
      label: "Stockfish 19 NNUE Lite",
      js: "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.js",
      wasm: "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.wasm",
      nnue: true,
      fallback: "sf18"
    },
    sf18: {
      label: "Stockfish 18 NNUE Lite",
      js: "https://github.com/nmrugg/stockfish.js/releases/download/v18.0.0/stockfish-18-lite-single.js",
      wasm: "https://github.com/nmrugg/stockfish.js/releases/download/v18.0.0/stockfish-18-lite-single.wasm",
      nnue: true,
      fallback: "sf10"
    },
    sf10: {
      label: "Stockfish 10.0.2 WASM",
      js: "https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.wasm.js",
      wasm: "https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.wasm",
      nnue: false,
      fallback: null
    },
    maia5: {
      label: "MAIA giống người lite - Maia-3 5M",
      kind: "maia",
      model: "maia3-5m.fp32.onnx",
      modelUrl: "https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-5m.fp32.onnx",
      size: 21000000,
      fallback: "sf19"
    },
    maia23: {
      label: "MAIA giống người - Maia-3 23M",
      kind: "maia",
      model: "maia3-23m.fp32.onnx",
      modelUrl: "https://huggingface.co/bqrio/maia3-onnx/resolve/main/maia3-23m.fp32.onnx",
      size: 91000000,
      fallback: "sf19"
    },
    hybrid: {
      label: "Kết hợp Engine - Stockfish + Maia",
      kind: "hybrid",
      fallback: "sf19"
    }
  };
  const ENGINE_ORDER = ["sf19", "sf18", "sf10", "maia5", "maia23", "hybrid"];
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  const THREAT_MIN = 135;

  function isBotPage() {
    const path = (location.pathname || "").toLowerCase().replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/, "");
    if (/lichess\.org$/i.test(location.hostname)) {
      return path.includes("/practice") || path.includes("/training") || path.includes("/analysis") ||
        path.includes("/ai") || path.startsWith("/game/");
    }
    return path === "/play/computer" || path.startsWith("/play/computer/");
  }

  const uid = () => "_" + Math.random().toString(36).substring(2, 9);
  const CLS = {
    root: uid(), fab: uid(), panel: uid(), head: uid(), x: uid(),
    statusBox: uid(), updateStatus: uid(),
    balWrap: uid(), balLabels: uid(), balTrack: uid(), balWhite: uid(),
    divider: uid(), sec: uid(), secHead: uid(), secTitle: uid(), secBody: uid(), chev: uid(), collapsed: uid(),
    scrollBody: uid(),
    grid2: uid(), grid3: uid(), grid5: uid(),
    toggle: uid(), track: uid(), knob: uid(),
    inset: uid(), slider: uid(), chip: uid(), badge: uid(),
    footer3: uid(), actBtn: uid(),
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
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq": {
      posName: { vi: "Thế cờ xuất phát", en: "Starting Position" },
      moves: [
        { from: "e2", to: "e4", promo: "", rawCp: 35, winPct: 53, pvLine: ["e2e4", "c7c5", "g1f3"], nameVi: "Tốt Vua (1.e4)", nameEn: "King's Pawn (1.e4)" },
        { from: "d2", to: "d4", promo: "", rawCp: 32, winPct: 53, pvLine: ["d2d4", "g8f6", "c2c4"], nameVi: "Tốt Hậu (1.d4)", nameEn: "Queen's Pawn (1.d4)" },
        { from: "g1", to: "f3", promo: "", rawCp: 25, winPct: 52, pvLine: ["g1f3", "d7d5", "d2d4"], nameVi: "Khai cuộc Réti", nameEn: "Réti Opening" },
        { from: "c2", to: "c4", promo: "", rawCp: 24, winPct: 52, pvLine: ["c2c4", "e7e5", "b1c3"], nameVi: "Khai cuộc Anh", nameEn: "English Opening" }
      ]
    },
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq": {
      posName: { vi: "Khai cuộc Tốt Vua (1.e4)", en: "King's Pawn Game (1.e4)" },
      moves: [
        { from: "c7", to: "c5", promo: "", rawCp: -25, winPct: 48, pvLine: ["c7c5", "g1f3", "d7d6"], nameVi: "Phòng thủ Sicilia", nameEn: "Sicilian Defense" },
        { from: "e7", to: "e5", promo: "", rawCp: -28, winPct: 47, pvLine: ["e7e5", "g1f3", "b8c6"], nameVi: "Ván cờ mở (1...e5)", nameEn: "Open Game (1...e5)" },
        { from: "c7", to: "c6", promo: "", rawCp: -32, winPct: 47, pvLine: ["c7c6", "d2d4", "d7d5"], nameVi: "Phòng thủ Caro-Kann", nameEn: "Caro-Kann Defense" },
        { from: "e7", to: "e6", promo: "", rawCp: -33, winPct: 47, pvLine: ["e7e6", "d2d4", "d7d5"], nameVi: "Phòng thủ Pháp", nameEn: "French Defense" }
      ]
    },
    "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq": {
      posName: { vi: "Khai cuộc Tốt Hậu (1.d4)", en: "Queen's Pawn Game (1.d4)" },
      moves: [
        { from: "g8", to: "f6", promo: "", rawCp: -22, winPct: 48, pvLine: ["g8f6", "c2c4", "e7e6"], nameVi: "Phòng thủ Ấn Độ", nameEn: "Indian Defense" },
        { from: "d7", to: "d5", promo: "", rawCp: -26, winPct: 48, pvLine: ["d7d5", "c2c4", "e7e6"], nameVi: "Ván cờ kín (1...d5)", nameEn: "Closed Game (1...d5)" },
        { from: "e7", to: "e6", promo: "", rawCp: -30, winPct: 47, pvLine: ["e7e6", "c2c4", "g8f6"], nameVi: "Phòng thủ Horwitz", nameEn: "Horwitz Defense" }
      ]
    },
    "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq": {
      posName: { vi: "Khai cuộc Anh (1.c4)", en: "English Opening (1.c4)" },
      moves: [
        { from: "e7", to: "e5", promo: "", rawCp: -24, winPct: 48, pvLine: ["e7e5", "b1c3", "g8f6"], nameVi: "Anh Đối Xứng Đảo", nameEn: "Reversed Sicilian" },
        { from: "g8", to: "f6", promo: "", rawCp: -24, winPct: 48, pvLine: ["g8f6", "b1c3", "e7e6"], nameVi: "Anh - Ấn Độ", nameEn: "Anglo-Indian" },
        { from: "c7", to: "c5", promo: "", rawCp: -26, winPct: 48, pvLine: ["c7c5", "g1f3", "g8f6"], nameVi: "Anh Đối Xứng", nameEn: "Symmetrical English" }
      ]
    },
    "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq": {
      posName: { vi: "Khai cuộc Réti (1.Nf3)", en: "Réti Opening (1.Nf3)" },
      moves: [
        { from: "d7", to: "d5", promo: "", rawCp: -24, winPct: 48, pvLine: ["d7d5", "c2c4", "c7c6"], nameVi: "Réti Cổ Điển", nameEn: "Classical Réti" },
        { from: "g8", to: "f6", promo: "", rawCp: -24, winPct: 48, pvLine: ["g8f6", "c2c4", "g7g6"], nameVi: "Réti - Ấn Độ", nameEn: "Réti Indian" }
      ]
    },
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Ván cờ mở (1.e4 e5)", en: "Open Game (1.e4 e5)" },
      moves: [
        { from: "g1", to: "f3", promo: "", rawCp: 36, winPct: 53, pvLine: ["g1f3", "b8c6", "f1b5"], nameVi: "Mã Vua (2.Nf3)", nameEn: "King's Knight (2.Nf3)" },
        { from: "f1", to: "c4", promo: "", rawCp: 28, winPct: 53, pvLine: ["f1c4", "g8f6", "d2d3"], nameVi: "Khai cuộc Tượng", nameEn: "Bishop's Opening" },
        { from: "b1", to: "c3", promo: "", rawCp: 22, winPct: 52, pvLine: ["b1c3", "g8f6", "f2f4"], nameVi: "Khai cuộc Viên", nameEn: "Vienna Game" },
        { from: "f2", to: "f4", promo: "", rawCp: 10, winPct: 51, pvLine: ["f2f4", "e5f4", "g1f3"], nameVi: "Gambit Vua", nameEn: "King's Gambit" }
      ]
    },
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq": {
      posName: { vi: "Khai cuộc Mã Vua (2.Nf3)", en: "King's Knight Opening (2.Nf3)" },
      moves: [
        { from: "b8", to: "c6", promo: "", rawCp: -26, winPct: 48, pvLine: ["b8c6", "f1b5", "a7a6"], nameVi: "Phòng thủ Mã Hậu", nameEn: "Queen's Knight Defense" },
        { from: "g8", to: "f6", promo: "", rawCp: -30, winPct: 47, pvLine: ["g8f6", "f3e5", "d7d6"], nameVi: "Phòng thủ Nga (Petrov)", nameEn: "Petrov's Defense" },
        { from: "d7", to: "d6", promo: "", rawCp: -42, winPct: 46, pvLine: ["d7d6", "d2d4", "e5d4"], nameVi: "Phòng thủ Philidor", nameEn: "Philidor Defense" }
      ]
    },
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq": {
      posName: { vi: "Mã Vua: 2...Nc6", en: "King's Knight: 2...Nc6" },
      moves: [
        { from: "f1", to: "b5", promo: "", rawCp: 38, winPct: 54, pvLine: ["f1b5", "a7a6", "b5a4"], nameVi: "Tây Ban Nha (Ruy Lopez)", nameEn: "Ruy Lopez" },
        { from: "f1", to: "c4", promo: "", rawCp: 34, winPct: 53, pvLine: ["f1c4", "f8c5", "c2c3"], nameVi: "Khai cuộc Ý (Italian)", nameEn: "Italian Game" },
        { from: "d2", to: "d4", promo: "", rawCp: 30, winPct: 53, pvLine: ["d2d4", "e5d4", "f3d4"], nameVi: "Khai cuộc Scotland", nameEn: "Scotch Game" },
        { from: "b1", to: "c3", promo: "", rawCp: 24, winPct: 52, pvLine: ["b1c3", "g8f6", "f1b5"], nameVi: "Khai cuộc Ba Mã", nameEn: "Three Knights Game" }
      ]
    },
    "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq": {
      posName: { vi: "Khai cuộc Tây Ban Nha (Ruy Lopez)", en: "Ruy Lopez" },
      moves: [
        { from: "a7", to: "a6", promo: "", rawCp: -32, winPct: 47, pvLine: ["a7a6", "b5a4", "g8f6"], nameVi: "Phòng thủ Morphy (3...a6)", nameEn: "Morphy Defense (3...a6)" },
        { from: "g8", to: "f6", promo: "", rawCp: -34, winPct: 47, pvLine: ["g8f6", "e1g1", "f6e4"], nameVi: "Phòng thủ Berlin", nameEn: "Berlin Defense" },
        { from: "f8", to: "c5", promo: "", rawCp: -40, winPct: 46, pvLine: ["f8c5", "c2c3", "g8f6"], nameVi: "Phòng thủ Cổ Điển", nameEn: "Classical Defense" }
      ]
    },
    "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq": {
      posName: { vi: "Khai cuộc Ý (Italian Game)", en: "Italian Game" },
      moves: [
        { from: "f8", to: "c5", promo: "", rawCp: -28, winPct: 47, pvLine: ["f8c5", "c2c3", "g8f6"], nameVi: "Giuoco Piano (3...Bc5)", nameEn: "Giuoco Piano (3...Bc5)" },
        { from: "g8", to: "f6", promo: "", rawCp: -30, winPct: 47, pvLine: ["g8f6", "d2d3", "f8c5"], nameVi: "Phòng thủ Hai Mã", nameEn: "Two Knights Defense" }
      ]
    },
    "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq": {
      posName: { vi: "Giuoco Piano", en: "Giuoco Piano" },
      moves: [
        { from: "c2", to: "c3", promo: "", rawCp: 32, winPct: 53, pvLine: ["c2c3", "g8f6", "d2d3"], nameVi: "Giuoco Piano Chính (c3)", nameEn: "Main Line (c3)" },
        { from: "d2", to: "d3", promo: "", rawCp: 28, winPct: 53, pvLine: ["d2d3", "g8f6", "e1g1"], nameVi: "Giuoco Pianissimo", nameEn: "Giuoco Pianissimo" },
        { from: "b2", to: "b4", promo: "", rawCp: 12, winPct: 51, pvLine: ["b2b4", "c5b4", "c2c3"], nameVi: "Gambit Evans", nameEn: "Evans Gambit" }
      ]
    },
    "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Phòng thủ Sicilia (1...c5)", en: "Sicilian Defense (1...c5)" },
      moves: [
        { from: "g1", to: "f3", promo: "", rawCp: 35, winPct: 53, pvLine: ["g1f3", "d7d6", "d2d4"], nameVi: "Sicilia Mở (2.Nf3)", nameEn: "Open Sicilian (2.Nf3)" },
        { from: "c2", to: "c3", promo: "", rawCp: 26, winPct: 52, pvLine: ["c2c3", "g8f6", "e4e5"], nameVi: "Biến Alapin (2.c3)", nameEn: "Alapin Variation (2.c3)" },
        { from: "b1", to: "c3", promo: "", rawCp: 24, winPct: 52, pvLine: ["b1c3", "b8c6", "g1f3"], nameVi: "Sicilia Kín (2.Nc3)", nameEn: "Closed Sicilian (2.Nc3)" },
        { from: "d2", to: "d4", promo: "", rawCp: 16, winPct: 51, pvLine: ["d2d4", "c5d4", "c2c3"], nameVi: "Gambit Smith-Morra", nameEn: "Smith-Morra Gambit" }
      ]
    },
    "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq": {
      posName: { vi: "Sicilia Mở (2.Nf3)", en: "Open Sicilian (2.Nf3)" },
      moves: [
        { from: "d7", to: "d6", promo: "", rawCp: -25, winPct: 48, pvLine: ["d7d6", "d2d4", "c5d4"], nameVi: "Sicilia Najdorf / Rồng", nameEn: "Sicilian Najdorf / Dragon" },
        { from: "b8", to: "c6", promo: "", rawCp: -27, winPct: 48, pvLine: ["b8c6", "d2d4", "c5d4"], nameVi: "Sicilia Cổ Điển (2...Nc6)", nameEn: "Classical Sicilian (2...Nc6)" },
        { from: "e7", to: "e6", promo: "", rawCp: -28, winPct: 47, pvLine: ["e7e6", "d2d4", "c5d4"], nameVi: "Sicilia Pháp (2...e6)", nameEn: "French Sicilian (2...e6)" }
      ]
    },
    "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Phòng thủ Caro-Kann (1...c6)", en: "Caro-Kann Defense (1...c6)" },
      moves: [
        { from: "d2", to: "d4", promo: "", rawCp: 38, winPct: 54, pvLine: ["d2d4", "d7d5", "b1c3"], nameVi: "Caro-Kann Chính (2.d4)", nameEn: "Caro-Kann Main (2.d4)" },
        { from: "b1", to: "c3", promo: "", rawCp: 30, winPct: 53, pvLine: ["b1c3", "d7d5", "g1f3"], nameVi: "Biến Hai Mã", nameEn: "Two Knights Attack" },
        { from: "g1", to: "f3", promo: "", rawCp: 28, winPct: 53, pvLine: ["g1f3", "d7d5", "b1c3"], nameVi: "Biến Phát Triển Mã", nameEn: "Knight Variation" }
      ]
    },
    "rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Caro-Kann: 2.d4 d5", en: "Caro-Kann: 2.d4 d5" },
      moves: [
        { from: "b1", to: "c3", promo: "", rawCp: 36, winPct: 53, pvLine: ["b1c3", "d5e4", "c3e4"], nameVi: "Biến Cổ Điển (3.Nc3)", nameEn: "Classical Variation (3.Nc3)" },
        { from: "e4", to: "e5", promo: "", rawCp: 34, winPct: 53, pvLine: ["e4e5", "c8f5", "g1f3"], nameVi: "Biến Đẩy Tốt (3.e5)", nameEn: "Advance Variation (3.e5)" },
        { from: "e4", to: "d5", promo: "", rawCp: 24, winPct: 52, pvLine: ["e4d5", "c6d5", "f1d3"], nameVi: "Biến Đổi Tốt (3.exd5)", nameEn: "Exchange Variation (3.exd5)" }
      ]
    },
    "rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Phòng thủ Pháp (1...e6)", en: "French Defense (1...e6)" },
      moves: [
        { from: "d2", to: "d4", promo: "", rawCp: 38, winPct: 54, pvLine: ["d2d4", "d7d5", "b1c3"], nameVi: "Pháp Chính (2.d4)", nameEn: "French Main (2.d4)" },
        { from: "d2", to: "d3", promo: "", rawCp: 24, winPct: 52, pvLine: ["d2d3", "d7d5", "b1d2"], nameVi: "Tấn Công Ấn Độ Vua", nameEn: "King's Indian Attack" }
      ]
    },
    "rnbqkbnr/ppp2ppp/4p3/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq": {
      posName: { vi: "Phòng thủ Pháp: 2.d4 d5", en: "French Defense: 2.d4 d5" },
      moves: [
        { from: "b1", to: "c3", promo: "", rawCp: 36, winPct: 53, pvLine: ["b1c3", "g8f6", "c1g5"], nameVi: "Biến Paulsen / Cổ Điển", nameEn: "Paulsen / Classical (3.Nc3)" },
        { from: "b1", to: "d2", promo: "", rawCp: 34, winPct: 53, pvLine: ["b1d2", "g8f6", "e4e5"], nameVi: "Biến Tarrasch (3.Nd2)", nameEn: "Tarrasch Variation (3.Nd2)" },
        { from: "e4", to: "e5", promo: "", rawCp: 30, winPct: 53, pvLine: ["e4e5", "c7c5", "c2c3"], nameVi: "Biến Đẩy Tốt (3.e5)", nameEn: "Advance Variation (3.e5)" }
      ]
    },
    "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq": {
      posName: { vi: "Ván cờ kín (1.d4 d5)", en: "Closed Game (1.d4 d5)" },
      moves: [
        { from: "c2", to: "c4", promo: "", rawCp: 36, winPct: 53, pvLine: ["c2c4", "e7e6", "b1c3"], nameVi: "Gambit Hậu (2.c4)", nameEn: "Queen's Gambit (2.c4)" },
        { from: "c1", to: "f4", promo: "", rawCp: 26, winPct: 52, pvLine: ["c1f4", "g8f6", "e2e3"], nameVi: "Hệ thống London", nameEn: "London System" },
        { from: "g1", to: "f3", promo: "", rawCp: 28, winPct: 53, pvLine: ["g1f3", "g8f6", "c2c4"], nameVi: "Khai cuộc Zukertort", nameEn: "Zukertort Opening" }
      ]
    },
    "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq": {
      posName: { vi: "Gambit Hậu (2.c4)", en: "Queen's Gambit (2.c4)" },
      moves: [
        { from: "e7", to: "e6", promo: "", rawCp: -28, winPct: 47, pvLine: ["e7e6", "b1c3", "g8f6"], nameVi: "Gambit Hậu Từ Chối (QGD)", nameEn: "Queen's Gambit Declined" },
        { from: "c7", to: "c6", promo: "", rawCp: -30, winPct: 47, pvLine: ["c7c6", "g1f3", "g8f6"], nameVi: "Phòng thủ Slav", nameEn: "Slav Defense" },
        { from: "d5", to: "c4", promo: "", rawCp: -36, winPct: 46, pvLine: ["d5c4", "g1f3", "g8f6"], nameVi: "Gambit Hậu Chấp Nhận (QGA)", nameEn: "Queen's Gambit Accepted" }
      ]
    },
    "rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq": {
      posName: { vi: "Phòng thủ Ấn Độ (1.d4 Nf6)", en: "Indian Defense (1.d4 Nf6)" },
      moves: [
        { from: "c2", to: "c4", promo: "", rawCp: 36, winPct: 53, pvLine: ["c2c4", "e7e6", "b1c3"], nameVi: "Ấn Độ Chính (2.c4)", nameEn: "Indian Game (2.c4)" },
        { from: "c1", to: "f4", promo: "", rawCp: 26, winPct: 52, pvLine: ["c1f4", "g7g6", "e2e3"], nameVi: "Hệ thống London", nameEn: "London System" },
        { from: "g1", to: "f3", promo: "", rawCp: 28, winPct: 53, pvLine: ["g1f3", "e7e6", "c2c4"], nameVi: "Hệ thống Torre / Colle", nameEn: "Torre / Colle System" }
      ]
    },
    "rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b KQkq": {
      posName: { vi: "Phòng thủ Ấn Độ: 2.c4", en: "Indian Defense: 2.c4" },
      moves: [
        { from: "e7", to: "e6", promo: "", rawCp: -24, winPct: 48, pvLine: ["e7e6", "b1c3", "f8b4"], nameVi: "Nimzo-Ấn Độ / Hậu Ấn Độ", nameEn: "Nimzo / Queen's Indian" },
        { from: "g7", to: "g6", promo: "", rawCp: -28, winPct: 47, pvLine: ["g7g6", "b1c3", "f8g7"], nameVi: "Phòng thủ Ấn Độ Vua (KID)", nameEn: "King's Indian Defense" },
        { from: "c7", to: "c5", promo: "", rawCp: -34, winPct: 47, pvLine: ["c7c5", "d4d5", "e7e6"], nameVi: "Phòng thủ Benoni", nameEn: "Benoni Defense" }
      ]
    },
    "rnbqkb1r/pppppp1p/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR b KQkq": {
      posName: { vi: "Ấn Độ Vua / Grünfeld", en: "King's Indian / Grünfeld" },
      moves: [
        { from: "f8", to: "g7", promo: "", rawCp: -28, winPct: 47, pvLine: ["f8g7", "e2e4", "d7d6"], nameVi: "Phòng thủ Ấn Độ Vua", nameEn: "King's Indian Defense" },
        { from: "d7", to: "d5", promo: "", rawCp: -30, winPct: 47, pvLine: ["d7d5", "c4d5", "f6d5"], nameVi: "Phòng thủ Grünfeld", nameEn: "Grünfeld Defense" }
      ]
    }
  };

  function getOpeningLabel(mv) {
    if (!mv) return "";
    return (cfg.lang === "en" ? mv.nameEn : mv.nameVi) || mv.openingName || "";
  }

  function getOpeningPhaseLabel(label, plyCount = openingBookActive ? openingBookPlyCount : boardState.moveHistory.length) {
    const name = String(label || "").replace(/\s+/g, " ").trim();
    if (!name) return "";
    const separator = name.indexOf(":");
    if (separator < 0) return name;
    const opening = name.slice(0, separator).trim();
    const variation = name.slice(separator + 1).trim();
    return plyCount >= 6 && variation ? variation : (opening || variation);
  }

  function getCompactOpeningLabel(move, plyCount = openingBookActive ? openingBookPlyCount : boardState.moveHistory.length) {
    const raw = getOpeningLabel(move) || move?.openingName || "";
    let label = getOpeningPhaseLabel(raw, plyCount);
    label = label.replace(/^(?:Khai cuộc|Phòng thủ|Opening|Defense)\s+/i, "");
    label = label.replace(/\s*\([^)]{10,}\)\s*$/, "").replace(/\s+/g, " ").trim();
    if (label.length > 23) label = label.slice(0, 21).trimEnd() + "…";
    return label;
  }

  function getOpeningPhaseNames(moves, plyCount = openingBookActive ? openingBookPlyCount : boardState.moveHistory.length) {
    return [...new Set(moves.map((move) => getOpeningPhaseLabel(getOpeningLabel(move), plyCount)).filter(Boolean))].slice(0, 3);
  }

  const OPENING_BOOK_FILES = ["a.tsv", "b.tsv", "c.tsv", "d.tsv", "e.tsv"];
  const OPENING_BOOK_CACHE_PREFIX = "masterches_opening_book_v1_";
  let openingBookTree = null;
  let openingBookState = "loading";
  let openingBookHistoryValid = false;
  let openingBookActive = false;
  let openingBookPlyCount = 0;
  let openingBookLabels = [];
  let balanceBarReady = true;

  function setOpeningBookActive(active, plyCount = 0) {
    if (active && Number.isFinite(plyCount)) openingBookPlyCount = plyCount;
    else if (!active) {
      openingBookPlyCount = 0;
      openingBookLabels = [];
    }
    if (openingBookActive === active) return;
    openingBookActive = active;
    balanceBarReady = false;
    balWrap.style.display = "none";
  }

  function createOpeningPosition() {
    return {
      board: [
        ["r", "n", "b", "q", "k", "b", "n", "r"],
        ["p", "p", "p", "p", "p", "p", "p", "p"],
        ["", "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", ""],
        ["P", "P", "P", "P", "P", "P", "P", "P"],
        ["R", "N", "B", "Q", "K", "B", "N", "R"]
      ],
      white: true,
      castle: "KQkq",
      ep: "-"
    };
  }

  function openingPositionKey(position) {
    const placement = position.board.map((rank) => {
      let empty = 0, text = "";
      rank.forEach((piece) => {
        if (!piece) empty++;
        else {
          if (empty) text += empty;
          text += piece;
          empty = 0;
        }
      });
      if (empty) text += empty;
      return text;
    }).join("/");
    let ep = position.ep || "-";
    if (ep !== "-") {
      const targetCol = ep.charCodeAt(0) - 97;
      const targetRow = 8 - Number(ep[1]);
      const pawnRow = targetRow + (position.white ? 1 : -1);
      const pawn = position.white ? "P" : "p";
      const canCapture = [targetCol - 1, targetCol + 1].some((col) =>
        col >= 0 && col < 8 && position.board[pawnRow] && position.board[pawnRow][col] === pawn
      );
      if (!canCapture) ep = "-";
    }
    return `${placement} ${position.white ? "w" : "b"} ${position.castle || "-"} ${ep}`;
  }

  function openingSquareAttacked(board, row, col, byWhite) {
    const knightSteps = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    const kingSteps = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
    const raySteps = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
    const isSide = (piece) => !!piece && (piece === piece.toUpperCase()) === byWhite;
    const hasPiece = (r, c, types) => r >= 0 && r < 8 && c >= 0 && c < 8 &&
      isSide(board[r][c]) && types.includes(board[r][c].toLowerCase());

    const pawnRow = row + (byWhite ? 1 : -1);
    if (hasPiece(pawnRow, col - 1, "p") || hasPiece(pawnRow, col + 1, "p")) return true;
    if (knightSteps.some(([dr, dc]) => hasPiece(row + dr, col + dc, "n"))) return true;
    if (kingSteps.some(([dr, dc]) => hasPiece(row + dr, col + dc, "k"))) return true;
    for (let i = 0; i < raySteps.length; i++) {
      const [dr, dc] = raySteps[i];
      let r = row + dr, c = col + dc, distance = 1;
      while (r >= 0 && r < 8 && c >= 0 && c < 8) {
        const piece = board[r][c];
        if (piece) {
          if (isSide(piece)) {
            const type = piece.toLowerCase();
            if (type === "q" || (i < 4 && type === "r") || (i >= 4 && type === "b") ||
                (distance === 1 && type === "k")) return true;
          }
          break;
        }
        r += dr; c += dc; distance++;
      }
    }
    return false;
  }

  function applyOpeningSan(position, rawSan) {
    const san = String(rawSan || "").replace(/0/g, "O").replace(/[!?]+/g, "").replace(/[+#]+$/, "").replace(/\$\d+$/, "");
    if (san === "O-O" || san === "O-O-O") {
      const row = position.white ? 7 : 0;
      const kingFrom = row * 8 + 4;
      const kingTo = row * 8 + (san === "O-O" ? 6 : 2);
      const rookFrom = row * 8 + (san === "O-O" ? 7 : 0);
      const rookTo = row * 8 + (san === "O-O" ? 5 : 3);
      const right = position.white ? (san === "O-O" ? "K" : "Q") : (san === "O-O" ? "k" : "q");
      const board = position.board.map((rank) => rank.slice());
      const pathCols = san === "O-O" ? [5, 6] : [3, 2];
      const clearCols = san === "O-O" ? pathCols : [1, 2, 3];
      if (!position.castle.includes(right) || board[row][4] !== (position.white ? "K" : "k") ||
          board[row][san === "O-O" ? 7 : 0] !== (position.white ? "R" : "r") ||
          clearCols.some((col) => board[row][col]) ||
          openingSquareAttacked(board, row, 4, !position.white) ||
          pathCols.some((col) => openingSquareAttacked(board, row, col, !position.white))) return null;
      board[row][4] = "";
      board[row][kingTo % 8] = position.white ? "K" : "k";
      board[row][rookFrom % 8] = "";
      board[row][rookTo % 8] = position.white ? "R" : "r";
      let castle = position.castle;
      castle = castle.replace(position.white ? /[KQ]/g : /[kq]/g, "");
      return {
        uci: `${String.fromCharCode(97 + kingFrom % 8)}${8 - row}${String.fromCharCode(97 + kingTo % 8)}${8 - row}`,
        position: { board, white: !position.white, castle: castle || "-", ep: "-" }
      };
    }

    const match = san.match(/^(?:([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=([QRBN]))?)$/);
    if (!match) return null;
    const type = (match[1] || "P").toLowerCase();
    const fromFile = match[2] ? match[2].charCodeAt(0) - 97 : null;
    const fromRank = match[3] ? 8 - Number(match[3]) : null;
    const captures = !!match[4];
    const target = match[5];
    const toCol = target.charCodeAt(0) - 97, toRow = 8 - Number(target[1]);
    const promotion = match[6] ? match[6].toLowerCase() : "";
    const candidates = [];
    const board = position.board;
    const fromPiece = position.white ? /[PNBRQK]/ : /[pnbrqk]/;

    for (let fromRow = 0; fromRow < 8; fromRow++) {
      for (let fromCol = 0; fromCol < 8; fromCol++) {
        const piece = board[fromRow][fromCol];
        if (!piece || !fromPiece.test(piece) || piece.toLowerCase() !== type ||
            (fromFile !== null && fromFile !== fromCol) || (fromRank !== null && fromRank !== fromRow)) continue;
        const dr = toRow - fromRow, dc = toCol - fromCol;
        const targetPiece = board[toRow][toCol];
        const targetIsEnemy = !!targetPiece && (targetPiece === targetPiece.toUpperCase()) !== position.white;
        const enPassant = type === "p" && target === position.ep && Math.abs(dc) === 1 && !targetPiece;
        let valid = false;
        if (type === "p") {
          const direction = position.white ? -1 : 1;
          if (captures) valid = dr === direction && Math.abs(dc) === 1 && (targetIsEnemy || enPassant);
          else if (!targetPiece && dc === 0 && dr === direction) valid = true;
          else if (!targetPiece && dc === 0 && dr === 2 * direction &&
              fromRow === (position.white ? 6 : 1) && !board[fromRow + direction][fromCol]) valid = true;
          if ((toRow === 0 || toRow === 7) !== !!promotion) valid = false;
        } else {
          if (captures !== targetIsEnemy) continue;
          if (!captures && targetPiece) continue;
          if (type === "n") valid = (Math.abs(dr) === 2 && Math.abs(dc) === 1) || (Math.abs(dr) === 1 && Math.abs(dc) === 2);
          else if (type === "k") valid = Math.max(Math.abs(dr), Math.abs(dc)) === 1;
          else {
            const diagonal = Math.abs(dr) === Math.abs(dc);
            const straight = dr === 0 || dc === 0;
            valid = (type === "q" && (diagonal || straight)) ||
              (type === "r" && straight) || (type === "b" && diagonal);
            if (valid) {
              const stepRow = Math.sign(dr), stepCol = Math.sign(dc);
              for (let r = fromRow + stepRow, c = fromCol + stepCol; r !== toRow || c !== toCol; r += stepRow, c += stepCol) {
                if (board[r][c]) { valid = false; break; }
              }
            }
          }
        }
        if (!valid) continue;

        const nextBoard = board.map((rank) => rank.slice());
        nextBoard[fromRow][fromCol] = "";
        if (enPassant) nextBoard[toRow + (position.white ? 1 : -1)][toCol] = "";
        nextBoard[toRow][toCol] = promotion ? (position.white ? promotion.toUpperCase() : promotion) : piece;
        const king = position.white ? "K" : "k";
        let kingRow = -1, kingCol = -1;
        for (let r = 0; r < 8; r++) {
          const c = nextBoard[r].indexOf(king);
          if (c >= 0) { kingRow = r; kingCol = c; break; }
        }
        if (kingRow < 0 || openingSquareAttacked(nextBoard, kingRow, kingCol, !position.white)) continue;

        let castle = position.castle;
        if (type === "k") castle = castle.replace(position.white ? /[KQ]/g : /[kq]/g, "");
        const fromSquare = `${String.fromCharCode(97 + fromCol)}${8 - fromRow}`;
        const toSquare = target;
        const rookRights = { a1: "Q", h1: "K", a8: "q", h8: "k" };
        if (type === "r" && rookRights[fromSquare]) castle = castle.replace(rookRights[fromSquare], "");
        if (rookRights[toSquare] && targetPiece && targetPiece.toLowerCase() === "r") {
          castle = castle.replace(rookRights[toSquare], "");
        }
        const ep = type === "p" && Math.abs(dr) === 2
          ? `${String.fromCharCode(97 + fromCol)}${8 - (fromRow + dr / 2)}`
          : "-";
        candidates.push({
          uci: `${fromSquare}${toSquare}${promotion}`,
          position: { board: nextBoard, white: !position.white, castle: castle || "-", ep }
        });
      }
    }
    return candidates.length === 1 ? candidates[0] : null;
  }

  function parseOpeningPgn(pgn) {
    const clean = String(pgn || "").replace(/\{[^}]*\}|;[^\r\n]*/g, " ").replace(/\$\d+/g, " ");
    const tokens = clean.replace(/\d+\.(?:\.\.)?/g, " ").split(/\s+/).filter(Boolean);
    const position = createOpeningPosition();
    const moves = [];
    const positions = [openingPositionKey(position)];
    for (const token of tokens) {
      if (/^(?:1-0|0-1|1\/2-1\/2|\*)$/.test(token)) break;
      const move = applyOpeningSan(position, token);
      if (!move) return null;
      moves.push(move.uci);
      position.board = move.position.board;
      position.white = move.position.white;
      position.castle = move.position.castle;
      position.ep = move.position.ep;
      positions.push(openingPositionKey(position));
    }
    return moves.length ? { moves, positions } : null;
  }

  function addOpeningPgn(tree, eco, name, pgn) {
    const parsed = parseOpeningPgn(pgn);
    if (!parsed) return false;
    let node = tree;
    for (let i = 0; i < parsed.moves.length; i++) {
      const uci = parsed.moves[i];
      node.plyCount = i;
      const positionNode = tree.byPosition[parsed.positions[i]] ||
        (tree.byPosition[parsed.positions[i]] = {
          moves: Object.create(null), children: Object.create(null), names: Object.create(null), white: i % 2 === 0, plyCount: i
        });
      positionNode.plyCount = Math.max(positionNode.plyCount, i);
      [node, positionNode].forEach((current) => {
        if (!current.moves[uci]) current.moves[uci] = { count: 0, labels: Object.create(null), eco };
        const choice = current.moves[uci];
        choice.count++;
        choice.labels[name] = (choice.labels[name] || 0) + 1;
        current.names[name] = (current.names[name] || 0) + 1;
      });
      node = node.children[uci] || (node.children[uci] = {
        moves: Object.create(null), children: Object.create(null), names: Object.create(null), white: !node.white, plyCount: i + 1
      });
    }
    return true;
  }

  function buildOpeningBook(texts) {
    const tree = { moves: Object.create(null), children: Object.create(null), names: Object.create(null), white: true, plyCount: 0, byPosition: Object.create(null) };
    let parsedRows = 0, invalidRows = 0;
    for (const text of texts) {
      const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
      for (let i = 1; i < lines.length; i++) {
        if (!lines[i]) continue;
        const columns = lines[i].split("\t");
        if (columns.length < 3) { invalidRows++; continue; }
        if (addOpeningPgn(tree, columns[0].trim(), columns[1].trim(), columns.slice(2).join("\t").trim())) parsedRows++;
        else invalidRows++;
      }
    }
    if (!parsedRows) throw new Error("Không đọc được biến thể hợp lệ nào từ các TSV khai cuộc");
    if (invalidRows) console.warn(`[opening-book] Bỏ qua ${invalidRows} dòng TSV không hợp lệ.`);
    return tree;
  }

  function requestOpeningBookFile(file) {
    const url = `https://raw.githubusercontent.com/hmduongdl/MasterChes-tool/main/${file}`;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, text) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve(text);
      };
      const fetchFile = () => {
        if (typeof fetch !== "function") {
          finish(new Error(`Không thể tải ${file}`));
          return;
        }
        fetch(url, { mode: "cors", cache: "force-cache" })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status} khi tải ${file}`);
            return response.text();
          })
          .then((text) => finish(null, text))
          .catch((error) => finish(error));
      };
      if (typeof GM_xmlhttpRequest === "function") {
        try {
          GM_xmlhttpRequest({
            method: "GET", url, timeout: 15000,
            onload: (response) => {
              if (response.status >= 200 && response.status < 300) finish(null, response.responseText);
              else fetchFile();
            },
            onerror: fetchFile,
            ontimeout: fetchFile,
            onabort: fetchFile
          });
        } catch (error) {
          fetchFile();
        }
      } else fetchFile();
    });
  }

  function loadOpeningBook() {
    const files = OPENING_BOOK_FILES.map((file) => {
      const key = OPENING_BOOK_CACHE_PREFIX + file;
      try {
        const cached = localStorage.getItem(key);
        if (cached) return Promise.resolve(cached);
      } catch (error) {
        console.warn("[opening-book] Không thể đọc cache TSV.", error);
      }
      return requestOpeningBookFile(file).then((text) => {
        try { localStorage.setItem(key, text); }
        catch (error) { console.warn(`[opening-book] Không thể lưu cache ${file}.`, error); }
        return text;
      });
    });
    Promise.all(files).then((texts) => {
      openingBookTree = buildOpeningBook(texts);
      openingBookState = "ready";
      lastKey = "";
      scheduleTick(0, true);
    }).catch((error) => {
      openingBookState = "error";
      console.error("[opening-book] Không tải được thư viện TSV; tiếp tục bằng engine.", error);
    });
  }

  function findOpeningBookEntry(moveHistory, sideToMoveWhite, positionKey) {
    if (openingBookState !== "ready" || !openingBookTree) return null;
    let node;
    if (openingBookHistoryValid) {
      node = openingBookTree;
      for (const move of moveHistory) {
        const uci = `${move.from}${move.to}${move.promo || ""}`;
        node = node.children[uci];
        if (!node) return null;
      }
    } else {
      node = openingBookTree.byPosition[positionKey];
    }
    if (!node || node.white !== sideToMoveWhite) return null;
    const moves = Object.entries(node.moves).map(([uci, choice]) => {
      const label = Object.entries(choice.labels).sort((a, b) => b[1] - a[1])[0];
      return {
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promo: uci.slice(4),
        rawCp: 0,
        winPct: 50,
        pvLine: [uci],
        eco: choice.eco,
        nameVi: label ? label[0] : "",
        nameEn: label ? label[0] : "",
        bookCount: choice.count
      };
    }).sort((a, b) => b.bookCount - a.bookCount);
    if (!moves.length) return null;
    const label = Object.entries(node.names).sort((a, b) => b[1] - a[1])[0];
    const posName = label ? { vi: label[0], en: label[0] } : null;
    return { moves, posName, plyCount: node.plyCount };
  }

  loadOpeningBook();

  const KEY = "hmd_chess_cfg_v2_0";
  const DEVICE_LIMITS = (() => {
    const cores = Math.max(1, Number(navigator.hardwareConcurrency) || 1);
    const reportedMemory = Number(navigator.deviceMemory);
    const memoryGb = Number.isFinite(reportedMemory) && reportedMemory > 0
      ? reportedMemory
      : (cores <= 2 ? 2 : 4);
    return {
      hashMb: memoryGb <= 2 ? 64 : (memoryGb <= 4 ? 128 : 256),
      threads: Math.max(1, Math.min(4, cores, memoryGb <= 2 ? 1 : (memoryGb <= 4 ? 2 : 4)))
    };
  })();
  const DEF = {
    enabled: true,
    lang: "vi",
    speedProfile: "blitz",
    engineId: "sf19",
    searchMode: "time",
    uciOptions: {},
    think: 1500,
    maxDepth: 15,
    multiPV: 2,
    maxMoves: 5,
    hashMb: 128,
    threads: 1,
    useBook: true,
    earlyStop: true,
    alwaysAnalyze: false,
    threatMs: 180,
    coachMode: true,
    targetHighlight: true,
    limitEngineElo: false,
    targetElo: 1500,
    hybridMaia: "maia5",
    hybridStockfish: "sf19",
    hybridCandidates: 5,
    hybridDepth: 8,
    showBest: true,
    showScoreTag: true,
    showThreat: true,
    showBalance: true,
    arrowFadeHover: false,
    collapsed: { tempo: false, coach: false, strength: true, analysis: true, display: true },
    fx: null, fy: null,
    px: null, py: null,
    cx: null, cy: null
  };

  let cfg = Object.assign({}, DEF);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || JSON.parse(localStorage.getItem("hmd_chess_cfg_v9_7")) || JSON.parse(localStorage.getItem("hmd_chess_cfg_v9_6")) || JSON.parse(localStorage.getItem("masterches_cfg_v9_5")) || JSON.parse(localStorage.getItem("masterches_cfg_v9_3"));
    if (saved) Object.assign(cfg, saved);
  } catch (e) {}
  cfg.targetElo = Math.max(600, Math.min(2800, Number(cfg.targetElo) || 1500));
  cfg.engineId = ENGINES[cfg.engineId] ? cfg.engineId : "sf19";
  cfg.searchMode = cfg.searchMode === "depth" ? "depth" : "time";
  cfg.maxDepth = Math.max(1, Math.min(40, Number(cfg.maxDepth) || 15));
  cfg.think = Math.max(150, Math.min(30000, Number(cfg.think) || 1500));
  cfg.multiPV = Math.max(1, Math.min(10, Number(cfg.multiPV) || 2));
  cfg.maxMoves = Math.max(1, Math.min(10, Number(cfg.maxMoves) || 5));
  cfg.hashMb = Math.max(16, Math.min(DEVICE_LIMITS.hashMb, Number(cfg.hashMb) || 128));
  cfg.threads = Math.max(1, Math.min(DEVICE_LIMITS.threads, Number(cfg.threads) || 1));
  if (!cfg.uciOptions || typeof cfg.uciOptions !== "object" || Array.isArray(cfg.uciOptions)) cfg.uciOptions = {};
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} };

  let sf = null, sfBlobUrl = null, sfWasmBlobUrl = null, extraEngineBlobUrls = [], ready = false, job = null, jobAt = 0, cur = null;
  let engineOptions = Object.create(null);
  let engineLoadToken = 0, engineLoadTimer = 0;
  let appliedEngineResources = { hashMb: null, threads: null };
  let bestMoves = [], threat = null, lastKey = "", pendingThreatAfterBest = false;
  let moveAnalysis = null, pendingMoveReview = null, lastMoveReview = null, reviewArrow = null;
  let revealTimer = null;
  let aborted = false;
  let boardHovered = false;
  let boardState = { castle: { K: 1, Q: 1, k: 1, q: 1 }, prev: null, count: 0, pawns: "", half: 0 };
  let turnOverride = null;
  let engineBusy = false, queuedRun = null;

  const STRINGS = {
    vi: {
      secTempo: "CHẾ ĐỘ NHỊP ĐỘ",
      presetBullet: "⚡ Siêu chớp",
      presetBlitz: "🔥 Cờ chớp",
      presetRapid: "⏳ Cờ nhanh",
      presetDeep: "♟ Phân tích sâu",
      secCoach: "HUẤN LUYỆN VIÊN (ĐẤU MÁY)",
      togCoachCard: "Thẻ phân tích nổi",
      togRings: "Vòng tròn ô đích",
      togAlways: "Luôn phân tích",
      togThreats: "Cảnh báo đe dọa",
      secStrength: "SỨC MẠNH ENGINE",
      offHelper: "Tắt (Stockfish tối đa)",
      togLimit: "Giới hạn ELO máy",
      targetElo: "ELO mục tiêu",
      secEngineManager: "CÔNG CỤ & MÔ HÌNH NÂNG CAO",
      downloadMaia5: "Tải Maia-3 5M",
      downloadMaia23: "Tải Maia-3 23M",
      maiaDownloaded: (variant) => `Maia-3 ${variant} · Đã tải`,
      maiaDownloadHint: "Lần đầu dùng Maia/Hybrid sẽ hỏi xác nhận trước khi tải mô hình và ONNX Runtime.",
      secAnalysis: "TINH CHỈNH PHÂN TÍCH",
      maxTime: "Thời gian suy nghĩ",
      searchDepth: "Độ sâu tìm kiếm",
      numMoves: "Số nước hiển thị",
      multiPV: "MultiPV (số biến thể)",
      hash: "Bộ nhớ Hash",
      threads: "Số luồng CPU",
      engine: "Engine phân tích",
      maia5Label: "Maia-3 5M (nhẹ, phong cách con người)",
      maia23Label: "Maia-3 23M (phong cách con người)",
      hybridLabel: "Kết hợp - Stockfish + Maia",
      maiaConfirm: (name, modelMb, runtimeMissing) => `Maia-3 ${name} cần tải mô hình khoảng ${modelMb} MB${runtimeMissing ? " và ONNX Runtime khoảng 11 MB" : ""} từ Hugging Face/CDN và lưu trong trình duyệt. Cho phép tải?`,
      maiaDownloadCancelled: "Đã hủy tải mô hình Maia.",
      maiaRuntimeLoading: (name) => `Đang tải/đọc ONNX Runtime cho ${name}...`,
      maiaModelLoading: (name) => `Đang tải/đọc mô hình ${name}...`,
      maiaDownloadReady: (name) => `${name} đã sẵn sàng trong bộ nhớ trình duyệt. Chọn engine ở danh sách để sử dụng.`,
      maiaDownloadFailed: (name, error) => `Không tải được ${name}: ${error}`,
      maiaEngineCancelled: "Đã hủy tải Maia; đang dùng Stockfish 19.",
      movesUnit: "nước",
      togBook: "Sách khai cuộc",
      togEarly: "Dừng sớm khi rõ",
      secDisplay: "HIỂN THỊ BÀN CỜ",
      togArrows: "Mũi tên gợi ý",
      togWinPct: "Nhãn % thắng / Chiếu hết",
      togBalance: "Thanh cân bằng",
      togFade: "Làm mờ khi chạm",
      btnOn: "BẬT",
      btnOff: "TẮT",
      btnReanalyze: "Phân tích lại",
      btnReset: "Reset nhanh",
      btnSwapTurn: "Đảo lượt",
      btnCheckUpdates: "Kiểm tra cập nhật",
      btnInstallUpdate: (version) => `Cài đặt bản ${version}`,
      updateInitial: "Kiểm tra phiên bản mới từ GitHub",
      updateChecking: "Đang kiểm tra phiên bản mới...",
      updateCurrent: (version) => `Bạn đang dùng phiên bản mới nhất (${version}).`,
      updateAvailable: (version) => `Đã có phiên bản mới ${version} (hiện tại: ${SCRIPT_VERSION}).`,
      updateError: "Không thể kiểm tra cập nhật. Vui lòng thử lại.",
      whitePct: (p) => `Trắng ${p}%`,
      blackPct: (p) => `Đen ${p}%`,
      whiteBetter: "Trắng ưu thế",
      blackBetter: "Đen ưu thế",
      balanced: "Thế cờ cân bằng",
      threatTag: "Đe dọa",
      coachWaitTitle: "Đang chờ nước đi của đối thủ...",
      coachWaitBody: "Theo dõi các nước đe dọa (mũi tên đỏ) và các phương án đáp trả dự kiến của đối thủ.",
      coachWarnTitle: "Cảnh báo thất thế",
      coachWarnBody: "Thế cờ hiện tại đang chịu áp lực lớn hoặc bị đe dọa chiếu hết.",
      coachWarnTip: "Ưu tiên chiếu vĩnh viễn hoặc tìm chỗ trú ẩn an toàn cho Vua.",
      coachBestPrefix: "Nước tốt nhất:",
      coachMatePrefix: "Chiếu hết bắt buộc:",
      coachSurvivePrefix: "Chống đỡ tốt nhất:",
      coachTurnPrefix: "Lượt của bạn. Gợi ý:",
      moveGrades: {
        best: "Tốt nhất", great: "Nước hay", excellent: "Xuất sắc",
        good: "Tốt", inaccuracy: "Chưa chính xác", mistake: "Sai lầm", blunder: "Thảm họa"
      },
      moveReviewPending: (move) => `Đang đánh giá nước ${move} bằng engine...`,
      moveReviewUnavailable: (move) => `Chưa đủ dữ liệu engine để chấm điểm nước ${move}.`,
      moveReviewResult: (move, grade, loss, accuracy) => `Nước ${move}: ${grade}; ước tính mất ${loss}% cơ hội thắng, độ chính xác ${accuracy}%.`,
      stInit: "Đang khởi tạo...",
      stResetting: "Đang reset nhanh engine...",
      stReadyBot: "Coach sẵn sàng (/play/computer)",
      stReady: "Engine sẵn sàng",
      stFindBoard: "Đang tìm bàn cờ...",
      stWaitGame: "Đang chờ ván đấu bắt đầu...",
      stOff: "Đã tắt",
      stNoMove: "Không còn nước đi hợp lệ",
      stWaitBot: "Đang chờ Bot đi...",
      stWaitOpp: "Đang chờ đối thủ...",
      stDanger: "Cảnh báo: Thất thế nặng",
      stBook: "Sách khai cuộc:",
      stSug: (ms) => `Gợi ý (${ms} ms):`
    },
    en: {
      secTempo: "GAME TEMPO PRESETS",
      presetBullet: "⚡ Bullet",
      presetBlitz: "🔥 Blitz",
      presetRapid: "⏳ Rapid",
      presetDeep: "♟ Deep Analysis",
      secCoach: "COACH (BOT MODE)",
      togCoachCard: "Floating coach card",
      togRings: "Target square rings",
      togAlways: "Always analyze",
      togThreats: "Threat warnings",
      secStrength: "ENGINE STRENGTH",
      offHelper: "Off (Full Stockfish)",
      togLimit: "Limit engine ELO",
      targetElo: "Target ELO",
      secEngineManager: "ADVANCED ENGINES & MODELS",
      downloadMaia5: "Download Maia-3 5M",
      downloadMaia23: "Download Maia-3 23M",
      maiaDownloaded: (variant) => `Maia-3 ${variant} · Downloaded`,
      maiaDownloadHint: "First use of Maia/Hybrid asks before downloading the model and ONNX Runtime.",
      secAnalysis: "ANALYSIS TUNING",
      maxTime: "Max thinking time",
      searchDepth: "Search depth",
      numMoves: "Visible suggestions",
      multiPV: "MultiPV (lines)",
      hash: "Hash memory",
      threads: "CPU threads",
      engine: "Analysis engine",
      maia5Label: "Human-like MAIA (Lite) - Maia-3 5M",
      maia23Label: "Human-like MAIA - Maia-3 23M",
      hybridLabel: "Hybrid - Stockfish + Maia",
      maiaConfirm: (name, modelMb, runtimeMissing) => `Maia-3 ${name} requires downloading a model of about ${modelMb} MB${runtimeMissing ? " and ONNX Runtime of about 11 MB" : ""} from Hugging Face/CDN and storing it in your browser. Allow download?`,
      maiaDownloadCancelled: "Maia model download cancelled.",
      maiaRuntimeLoading: (name) => `Downloading/loading ONNX Runtime for ${name}...`,
      maiaModelLoading: (name) => `Downloading/loading model ${name}...`,
      maiaDownloadReady: (name) => `${name} is ready in browser storage. Select it from the engine list to use it.`,
      maiaDownloadFailed: (name, error) => `Could not download ${name}: ${error}`,
      maiaEngineCancelled: "Maia download cancelled; using Stockfish 19.",
      movesUnit: "moves",
      togBook: "Opening book",
      togEarly: "Stop early when clear",
      secDisplay: "BOARD DISPLAY",
      togArrows: "Move arrows",
      togWinPct: "Win % / Mate label",
      togBalance: "Balance bar",
      togFade: "Fade on hover",
      btnOn: "ON",
      btnOff: "OFF",
      btnReanalyze: "Re-analyze",
      btnReset: "Fast Reset",
      btnSwapTurn: "Swap Turn",
      btnCheckUpdates: "Check for updates",
      btnInstallUpdate: (version) => `Install version ${version}`,
      updateInitial: "Check for the latest version on GitHub",
      updateChecking: "Checking for updates...",
      updateCurrent: (version) => `You are using the latest version (${version}).`,
      updateAvailable: (version) => `Version ${version} is available (current: ${SCRIPT_VERSION}).`,
      updateError: "Could not check for updates. Please try again.",
      whitePct: (p) => `White ${p}%`,
      blackPct: (p) => `Black ${p}%`,
      whiteBetter: "White is better",
      blackBetter: "Black is better",
      balanced: "Equal position",
      threatTag: "Threat",
      coachWaitTitle: "Waiting for opponent's move...",
      coachWaitBody: "Monitor active threats (red arrows) and predicted opponent replies.",
      coachWarnTitle: "Disadvantage Warning",
      coachWarnBody: "The current position faces heavy pressure or a mating threat.",
      coachWarnTip: "Prioritize perpetual check or immediate King shelter.",
      coachBestPrefix: "Best move:",
      coachMatePrefix: "Forced Mate:",
      coachSurvivePrefix: "Best survival:",
      coachTurnPrefix: "Your turn. Suggested move:",
      moveGrades: {
        best: "Best", great: "Great", excellent: "Excellent",
        good: "Good", inaccuracy: "Inaccuracy", mistake: "Mistake", blunder: "Blunder"
      },
      moveReviewPending: (move) => `Evaluating ${move} with the engine...`,
      moveReviewUnavailable: (move) => `Not enough engine data to grade ${move}.`,
      moveReviewResult: (move, grade, loss, accuracy) => `${move}: ${grade}; estimated ${loss}% win chance lost, ${accuracy}% accuracy.`,
      stInit: "Initializing...",
      stResetting: "Fast resetting engine...",
      stReadyBot: "Coach ready (/play/computer)",
      stReady: "Engine ready",
      stFindBoard: "Scanning for chessboard...",
      stWaitGame: "Waiting for game to start...",
      stOff: "Turned Off",
      stNoMove: "No legal moves",
      stWaitBot: "Waiting for Bot...",
      stWaitOpp: "Waiting for opponent...",
      stDanger: "Warning: Severe disadvantage",
      stBook: "Opening Book:",
      stSug: (ms) => `Suggestions (${ms} ms):`
    }
  };
  const T = () => STRINGS[cfg.lang === "en" ? "en" : "vi"];
  const getEngineLabel = (engineId) => {
    const labels = {
      maia5: T().maia5Label,
      maia23: T().maia23Label,
      hybrid: T().hybridLabel
    };
    return labels[engineId] || ENGINES[engineId].label;
  };

  function getRankLabel(elo) {
    const isVi = cfg.lang !== "en";
    if (elo < 900) return isVi ? "Tập sự" : "Novice";
    if (elo < 1200) return isVi ? "Sơ cấp" : "Beginner";
    if (elo < 1500) return isVi ? "Trung cấp" : "Intermediate";
    if (elo < 1800) return isVi ? "Câu lạc bộ" : "Club Player";
    if (elo < 2100) return isVi ? "Chuyên gia" : "Expert";
    if (elo < 2450) return isVi ? "Kiện tướng" : "Master";
    return isVi ? "Đại kiện tướng" : "Grandmaster";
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
        allowEarlyStop: cfg.earlyStop && cfg.searchMode !== "depth"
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
    const effectiveDepth = cfg.searchMode === "depth"
      ? cfg.maxDepth
      : Math.min(cfg.maxDepth, eloDepthCap);
    const eloThinkCap = Math.round(160 + Math.pow(ratio, 1.2) * (cfg.think - 160));
    const effectiveThink = Math.min(cfg.think, Math.max(150, eloThinkCap));
    return {
      limited: true,
      skill,
      uciElo,
      effectiveDepth,
      effectiveThink,
      allowBook: cfg.useBook && elo >= 1350,
      allowEarlyStop: cfg.earlyStop && cfg.searchMode !== "depth"
    };
  }

  function earlySuggestionDepth(targetDepth) {
    return Math.max(1, Math.ceil(Math.max(1, Number(targetDepth) || 1) * 0.1));
  }

  function hasEngineOption(name) {
    return !!engineOptions[String(name).toLowerCase()];
  }

  const BUILTIN_UCI_OPTIONS = new Set([
    "hash", "threads", "multipv", "skill level", "uci_limitstrength", "uci_elo"
  ]);

  function parseUciOption(line) {
    const match = String(line).match(/^option name (.+?) type (check|spin|combo|string|button)(?:\s+(.*))?$/i);
    if (!match) return null;
    const name = match[1].trim();
    const type = match[2].toLowerCase();
    const tail = match[3] || "";
    const option = { name, type, raw: line, vars: [] };
    if (type === "spin") {
      const d = tail.match(/(?:^|\s)default (-?\d+)/i);
      const mn = tail.match(/(?:^|\s)min (-?\d+)/i);
      const mx = tail.match(/(?:^|\s)max (-?\d+)/i);
      option.default = d ? Number(d[1]) : 0;
      option.min = mn ? Number(mn[1]) : 0;
      option.max = mx ? Number(mx[1]) : 100;
    } else if (type === "check") {
      const d = tail.match(/(?:^|\s)default (true|false)/i);
      option.default = d ? d[1].toLowerCase() === "true" : false;
    } else if (type === "combo") {
      const parts = tail.split(/\s+var\s+/i);
      const first = parts.shift() || "";
      const d = first.match(/(?:^|\s)default (.*)$/i);
      option.default = d ? d[1].trim() : "";
      option.vars = parts.map(v => v.trim()).filter(Boolean);
    } else if (type === "string") {
      const d = tail.match(/(?:^|\s)default (.*)$/i);
      option.default = d ? d[1] : "";
    }
    return option;
  }

  function renderUciOptions() {
    if (!uciOptionsList) return;
    uciOptionsList.replaceChildren();
    const options = Object.values(engineOptions).filter(o => !BUILTIN_UCI_OPTIONS.has(o.name.toLowerCase()));
    if (!options.length) {
      const empty = el("div", null, ready ? "Engine không công bố tùy chọn UCI bổ sung." : "Đang chờ engine công bố UCI options…");
      empty.style.cssText = "font-size:9px;color:#9B8767;";
      uciOptionsList.appendChild(empty);
      return;
    }
    options.forEach(option => {
      const row = el("div");
      row.style.cssText = "display:grid;grid-template-columns:minmax(90px,1fr) minmax(110px,1.2fr);gap:8px;align-items:center;";
      const label = el("label", null, option.name);
      label.style.cssText = "font-size:10px;color:#D9C49A;overflow-wrap:anywhere;";
      let control;
      const saved = Object.prototype.hasOwnProperty.call(cfg.uciOptions, option.name)
        ? cfg.uciOptions[option.name] : option.default;
      if (option.type === "check") {
        control = el("input");
        control.type = "checkbox";
        control.checked = Boolean(saved);
        control.addEventListener("change", () => {
          cfg.uciOptions[option.name] = control.checked;
          save();
          setEngineOption(option.name, control.checked ? "true" : "false");
        });
      } else if (option.type === "spin") {
        control = el("input");
        control.type = "number";
        control.min = String(option.min);
        control.max = String(option.max);
        control.step = "1";
        control.value = String(Number(saved));
        control.addEventListener("change", () => {
          const value = Math.max(option.min, Math.min(option.max, Number(control.value)));
          control.value = String(value);
          cfg.uciOptions[option.name] = value;
          save();
          setEngineOption(option.name, value);
        });
      } else if (option.type === "combo" && option.vars.length) {
        control = el("select");
        option.vars.forEach(value => {
          const opt = document.createElement("option");
          opt.value = value;
          opt.textContent = value;
          control.appendChild(opt);
        });
        control.value = option.vars.includes(String(saved)) ? String(saved) : option.default;
        control.addEventListener("change", () => {
          cfg.uciOptions[option.name] = control.value;
          save();
          setEngineOption(option.name, control.value);
        });
      } else if (option.type === "string") {
        control = el("input");
        control.type = "text";
        control.value = String(saved == null ? "" : saved);
        control.addEventListener("change", () => {
          cfg.uciOptions[option.name] = control.value;
          save();
          setEngineOption(option.name, control.value);
        });
      } else if (option.type === "button") {
        control = el("button", CLS.chip, "Áp dụng");
        control.type = "button";
        control.addEventListener("click", () => setEngineOption(option.name, null));
      } else {
        return;
      }
      if (control.tagName === "INPUT" || control.tagName === "SELECT") {
        control.style.cssText = "width:100%;min-width:0;background:#24170F;color:#F3E6C8;border:1px solid rgba(176,141,74,.45);border-radius:5px;padding:4px;font:10px ui-monospace,monospace;";
      }
      row.appendChild(label);
      row.appendChild(control);
      uciOptionsList.appendChild(row);
    });
  }

  function applySavedUciOptions() {
    Object.entries(cfg.uciOptions || {}).forEach(([name, value]) => {
      if (hasEngineOption(name) && !BUILTIN_UCI_OPTIONS.has(name.toLowerCase())) {
        postSupportedOption(name, value);
      }
    });
  }

  function normalizeEngineConfigToOptions() {
    let changed = false;
    const bounded = [
      ["hash", "hashMb", DEVICE_LIMITS.hashMb],
      ["threads", "threads", DEVICE_LIMITS.threads],
      ["multipv", "multiPV", 10]
    ];
    bounded.forEach(([optionName, configName, deviceLimit]) => {
      const option = engineOptions[optionName];
      if (!option || option.type !== "spin") return;
      const max = Math.max(option.min, Math.min(option.max, deviceLimit));
      const value = Math.max(option.min, Math.min(max, Number(cfg[configName]) || option.default || option.min));
      if (value !== cfg[configName]) {
        cfg[configName] = value;
        changed = true;
      }
    });
    if (cfg.maxMoves < cfg.multiPV) {
      cfg.maxMoves = cfg.multiPV;
      changed = true;
    }
    if (changed) save();
  }

  function postSupportedOption(name, value) {
    if (!sf || !hasEngineOption(name)) return false;
    const option = engineOptions[String(name).toLowerCase()];
    if (option && option.type === "button") {
      sf.postMessage(`setoption name ${name}`);
      return true;
    }
    if (option && option.type === "spin") {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return false;
      value = Math.max(option.min, Math.min(option.max, numeric));
    }
    if (option && option.type === "check") value = value === true || String(value).toLowerCase() === "true" ? "true" : "false";
    sf.postMessage(`setoption name ${name} value ${value}`);
    return true;
  }

  function setEngineOption(name, value) {
    if (!ready) return false;
    const key = String(name).toLowerCase();
    const resourceKey = key === "hash" ? "hashMb" : (key === "threads" ? "threads" : null);
    const numeric = Number(value);
    if (resourceKey && Number.isFinite(numeric) && appliedEngineResources[resourceKey] === numeric) return true;
    const posted = postSupportedOption(name, value);
    if (posted && resourceKey && Number.isFinite(numeric)) {
      const option = engineOptions[key];
      appliedEngineResources[resourceKey] = option && option.type === "spin"
        ? Math.max(option.min, Math.min(option.max, numeric))
        : numeric;
    }
    return posted;
  }

  function applyEngineStrength() {
    if (!sf || !ready) return;
    const p = getEloParams();
    setEngineOption("Skill Level", p.skill);
    if (p.limited) {
      setEngineOption("UCI_LimitStrength", "true");
      setEngineOption("UCI_Elo", p.uciElo);
    } else {
      setEngineOption("UCI_LimitStrength", "false");
    }
    setEngineOption("Hash", Math.min(cfg.hashMb, DEVICE_LIMITS.hashMb));
    setEngineOption("Threads", Math.min(cfg.threads, DEVICE_LIMITS.threads));
    setEngineOption("MultiPV", cfg.multiPV);
  }

  const PIECE_EN = { p: "Pawn", n: "Knight", b: "Bishop", r: "Rook", q: "Queen", k: "King" };
  const PIECE_VI = { p: "Tốt", n: "Mã", b: "Tượng", r: "Xe", q: "Hậu", k: "Vua" };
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

  function getAttackersToSquare(g, targetSq, byWhite) {
    const attackers = [];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = g[r][c];
        if (!piece || (piece === piece.toUpperCase()) !== byWhite) continue;
        if (getAttackedSquares(g, r, c).includes(targetSq)) {
          attackers.push({ piece, square: idxToSq(r, c) });
        }
      }
    }
    return attackers;
  }

  function isKingAttacked(g, kingWhite) {
    const king = kingWhite ? "K" : "k";
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if (g[r][c] === king) {
          return getAttackersToSquare(g, idxToSq(r, c), !kingWhite).length > 0;
        }
      }
    }
    return false;
  }

  function findNewlyHangingPieces(before, after, ownerWhite, movedTo) {
    const hanging = [];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const piece = after[r][c];
        const square = idxToSq(r, c);
        if (!piece || (piece === piece.toUpperCase()) !== ownerWhite ||
            piece.toLowerCase() === "p" || piece.toLowerCase() === "k" || square === movedTo) continue;
        if (!getAttackersToSquare(before, square, !ownerWhite).length &&
            getAttackersToSquare(after, square, !ownerWhite).length &&
            !getAttackersToSquare(after, square, ownerWhite).length) {
          hanging.push({ piece, square });
        }
      }
    }
    return hanging.sort((a, b) =>
      (PIECE_VAL[b.piece.toLowerCase()] || 0) - (PIECE_VAL[a.piece.toLowerCase()] || 0)
    );
  }

  function detectUnblockedAllies(g, fromSq, isWhite) {
    const { r, c } = sqToIdx(fromSq);
    const dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];
    const opened = [];
    dirs.forEach(([dr, dc]) => {
      let nr = r + dr, nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const cell = g[nr][nc];
        if (cell) {
          const cellWhite = cell === cell.toUpperCase();
          const low = cell.toLowerCase();
          const isDiag = dr !== 0 && dc !== 0;
          if (cellWhite === isWhite) {
            const pMap = cfg.lang === "en" ? PIECE_EN : PIECE_VI;
            if (isDiag && (low === "b" || low === "q")) opened.push(pMap[low]);
            if (!isDiag && (low === "r" || low === "q")) opened.push(pMap[low]);
          }
          break;
        }
        nr += dr; nc += dc;
      }
    });
    return Array.from(new Set(opened));
  }

  function buildCoachExplanation(g, move, isWhite) {
    const isVi = cfg.lang !== "en";
    const pMap = isVi ? PIECE_VI : PIECE_EN;
    if (!g || !move || !move.from || !move.to) {
      return {
        headline: isVi ? "Đang phân tích kế hoạch..." : "Analyzing tactical plan...",
        reasons: [isVi ? "Đang chờ trạng thái bàn cờ." : "Waiting for board state."]
      };
    }
    const fromIdx = sqToIdx(move.from);
    const toIdx = sqToIdx(move.to);
    const pc = g[fromIdx.r][fromIdx.c];
    const targetPc = g[toIdx.r][toIdx.c];
    const pType = pc ? pc.toLowerCase() : "";
    const pName = pMap[pType] || (isVi ? "Quân" : "Piece");
    const promoName = move.promo ? (pMap[move.promo.toLowerCase()] || (isVi ? "Hậu" : "Queen")) : "";
    const headline = isVi
      ? `${pName} ${move.from} → ${move.to}${promoName ? " (Phong " + promoName + ")" : ""}`
      : `${pName} ${move.from} → ${move.to}${promoName ? " (Promote to " + promoName + ")" : ""}`;
    const sim = g.map(row => row.slice());
    sim[fromIdx.r][fromIdx.c] = "";
    sim[toIdx.r][toIdx.c] = move.promo ? (isWhite ? move.promo.toUpperCase() : move.promo.toLowerCase()) : pc;
    const isCastling = pType === "k" && Math.abs(toIdx.c - fromIdx.c) === 2;
    if (isCastling) {
      if (isVi) {
        const side = toIdx.c > fromIdx.c ? "cánh Vua (O-O)" : "cánh Hậu (O-O-O)";
        return {
          headline,
          reasons: [
            `Ý đồ chính: Nhập thành ${side} để đưa Vua vào vị trí an toàn sau hàng Tốt.`,
            `Kết nối hai Xe hướng ra trung tâm, sẵn sàng phối hợp cho trung cuộc.`
          ]
        };
      }
      const side = toIdx.c > fromIdx.c ? "kingside (O-O)" : "queenside (O-O-O)";
      return {
        headline,
        reasons: [
          `Main idea: Castle ${side} to tuck your King safely behind pawns away from central files.`,
          `Connects your Rooks toward the center to prepare middlegame coordination.`
        ]
      };
    }
    const intentParts = [];
    const tacticalParts = [];
    if (targetPc) {
      const tType = targetPc.toLowerCase();
      const tName = pMap[tType] || (isVi ? "quân đối phương" : "enemy piece");
      const diff = (PIECE_VAL[tType] || 0) - (PIECE_VAL[pType] || 0);
      if (isVi) {
        intentParts.push(diff >= 1.5
          ? `ăn hơn chất bằng cách tiêu diệt ${tName} tại ${move.to}`
          : `tiêu diệt ${tName} tại ${move.to} để làm suy yếu cấu trúc đối phương`);
      } else {
        intentParts.push(diff >= 1.5
          ? `win material by capturing the ${tName} on ${move.to}`
          : `capture the ${tName} on ${move.to} to weaken opponent's structure`);
      }
    } else if (pType === "p" && fromIdx.c !== toIdx.c) {
      intentParts.push(isVi
        ? `bắt Tốt qua đường tại ${move.to} để phá vỡ chuỗi Tốt đối phương`
        : `capture en passant on ${move.to} to disrupt opponent's pawn chain`);
    }
    if (move.promo) {
      intentParts.push(isVi
        ? `phong cấp Tốt thành ${promoName} tạo ưu thế vật chất quyết định`
        : `promote the pawn into a ${promoName} for decisive material power`);
    }
    const newAttacks = getAttackedSquares(sim, toIdx.r, toIdx.c);
    const enemyKing = isWhite ? "k" : "K";
    let givesCheck = isKingAttacked(sim, !isWhite);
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
        if (low !== "p") threatenedTargets.push(`${pMap[low]} (${sqName})`);
      } else {
        const low = occ.toLowerCase();
        if (low !== "p" && low !== "k") defendedAllies.push(`${pMap[low]} (${sqName})`);
      }
    });
    if (givesCheck) {
      if (isVi) {
        intentParts.push(move.isMateWin && move.mateIn === 1
          ? `chiếu hết ngay lập tức`
          : `chiếu Vua để ép đối phương phòng thủ bị động và giành nhịp`);
      } else {
        intentParts.push(move.isMateWin && move.mateIn === 1
          ? `deliver immediate checkmate`
          : `deliver check to force a defensive response and gain tempo`);
      }
    }
    if (CENTER_SQ.has(move.to)) {
      intentParts.push(isVi
        ? `chiếm lĩnh ô trung tâm ${move.to} để kiểm soát các trục chính`
        : `occupy the central square ${move.to} to control key lanes`);
    } else if (EXT_CENTER_SQ.has(move.to)) {
      intentParts.push(isVi
        ? `kiểm soát trung tâm mở rộng (${move.to}) và mở rộng tầm hoạt động của quân`
        : `control the extended center (${move.to}) and expand piece activity`);
    }
    const unblocked = detectUnblockedAllies(g, move.from, isWhite);
    if (unblocked.length > 0) {
      intentParts.push(isVi
        ? `mở đường hoạt động cho ${unblocked.join(" và ")}`
        : `open lines for your ${unblocked.join(" and ")}`);
    }
    if (intentParts.length === 0) {
      const homeRank = isWhite ? "1" : "8";
      if (move.from[1] === homeRank && (pType === "n" || pType === "b")) {
        intentParts.push(isVi
          ? `phát triển quân nhẹ lên ${move.to} và chuẩn bị nhập thành`
          : `develop a minor piece to ${move.to} and prepare to castle`);
      } else if (pType === "r" && (move.to[0] === "d" || move.to[0] === "e" || move.to[0] === "c")) {
        intentParts.push(isVi
          ? `đưa Xe ra cột mở trung tâm (${move.to}) để tạo áp lực dọc`
          : `place the Rook on a central file (${move.to}) to exert vertical pressure`);
      } else if (pType === "p") {
        intentParts.push(isVi
          ? `đẩy Tốt chiếm không gian tại ${move.to} và mở ô phía sau`
          : `gain space with the pawn on ${move.to} and free squares behind it`);
      } else {
        intentParts.push(isVi
          ? `điều chuyển ${pName} tới ${move.to} để tăng sự phối hợp giữa các quân`
          : `reposition ${pName} to ${move.to} for better piece harmony`);
      }
    }
    if (threatenedTargets.length >= 2) {
      tacticalParts.push(isVi
        ? `Tạo đòn tấn công đôi đe dọa ${threatenedTargets.slice(0, 2).join(" và ")}.`
        : `Creates a double attack threatening ${threatenedTargets.slice(0, 2).join(" and ")}.`);
    } else if (threatenedTargets.length === 1) {
      tacticalParts.push(isVi
        ? `Gây áp lực trực tiếp lên ${threatenedTargets[0]}, buộc đối phương phải chống đỡ.`
        : `Directly pressures ${threatenedTargets[0]}, forcing a defensive reaction.`);
    }
    if (defendedAllies.length > 0) {
      tacticalParts.push(isVi
        ? `Đồng thời bảo vệ vững chắc cho ${defendedAllies.slice(0, 2).join(", ")}.`
        : `Also reinforces ${defendedAllies.slice(0, 2).join(", ")}.`);
    }
    const newlyHanging = findNewlyHangingPieces(g, sim, isWhite, move.to);
    if (newlyHanging.length > 0) {
      const pieces = newlyHanging.slice(0, 2).map(({ piece, square }) => `${pMap[piece.toLowerCase()]} (${square})`);
      tacticalParts.push(isVi
        ? `Lưu ý: ${pieces.join(", ")} vừa trở nên bị tấn công và không được bảo vệ.`
        : `Watch out: ${pieces.join(", ")} became attacked and undefended.`);
    }
    if (move.isMateWin) {
      tacticalParts.push(isVi
        ? (move.mateIn === 1 ? `Chiếu hết trong 1 nước!` : `Ép chiếu hết trong ${move.mateIn} nước.`)
        : (move.mateIn === 1 ? `Checkmate in 1 move!` : `Forces checkmate in ${move.mateIn} moves.`));
    } else if (move.pvLine && move.pvLine.length >= 2) {
      const reply = move.pvLine[1];
      if (reply && reply.length >= 4) {
        tacticalParts.push(isVi
          ? `Nước đáp trả dự kiến của Bot: ${reply.slice(0, 2)} → ${reply.slice(2, 4)}.`
          : `Likely Bot reply: ${reply.slice(0, 2)} → ${reply.slice(2, 4)}.`);
      }
    }
    const reasons = [isVi ? `Ý đồ chính: ${intentParts.join("; ")}.` : `Main idea: ${intentParts.join("; ")}.`];
    if (tacticalParts.length > 0) reasons.push(tacticalParts.join(" "));
    return { headline, reasons };
  }

  const CSS = `
    .${CLS.root}{position:fixed;right:14px;bottom:85px;z-index:2147483000;display:flex;align-items:center;gap:8px;user-select:none;-webkit-user-select:none;touch-action:none;-webkit-tap-highlight-color:transparent;}
    .${CLS.fab}{width:44px;height:44px;border-radius:50%;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.28) 0px,rgba(59,38,22,.28) 2px,transparent 2px,transparent 8px);border:2px solid #D4A94F;box-shadow:0 0 0 2px rgba(212,169,79,.25),0 6px 16px rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none;transition:transform .16s ease,border-color .2s,filter .2s;}
    .${CLS.fab}:hover{transform:scale(1.07);border-color:#E8C979;}
    .${CLS.fab}.dragging{cursor:grabbing;transform:scale(1.06);transition:none;}
    .${CLS.fab}.think{border-color:#E8C979;box-shadow:0 0 12px rgba(232,201,121,.55),0 6px 16px rgba(0,0,0,.65);}
    .${CLS.fab}.off{filter:grayscale(.85) brightness(.75);border-color:#8C6D3F;}

    .${CLS.panel}{position:fixed;right:12px;bottom:136px;z-index:2147483000;width:clamp(264px,74vw,308px);max-width:calc(100vw - 20px);max-height:min(74dvh,540px);display:none;flex-direction:column;gap:6px;padding:10px;border-radius:12px;color:#F3E6C8;font:11.5px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.24) 0px,rgba(59,38,22,.24) 2px,transparent 2px,transparent 9px),linear-gradient(180deg,rgba(232,201,121,.05) 0%,rgba(0,0,0,.22) 100%);border:1px solid rgba(176,141,74,.65);box-shadow:0 14px 34px rgba(0,0,0,.85);overflow:hidden;box-sizing:border-box;user-select:none;-webkit-user-select:none;}
    .${CLS.scrollBody}{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:6px;scrollbar-width:none;-ms-overflow-style:none;}
    .${CLS.scrollBody}::-webkit-scrollbar{display:none;width:0;height:0;}

    .${CLS.head}{display:flex;justify-content:space-between;align-items:center;cursor:move;touch-action:none;gap:8px;flex-shrink:0;}
    .${CLS.badge}{padding:2px 6px;border-radius:5px;background:#D4A94F;color:#1F130B;font:600 10px ui-monospace,SFMono-Regular,Menlo,monospace;}
    .${CLS.x}{width:22px;height:22px;border-radius:6px;border:1px solid rgba(176,141,74,.5);background:#3B2616;color:#B9A27A;cursor:pointer;font-size:11px;line-height:1;display:flex;align-items:center;justify-content:center;}
    .${CLS.x}:hover{color:#F3E6C8;border-color:#D4A94F;}

    .${CLS.statusBox}{padding:5px 8px;border-radius:7px;background:#1F130B;border:1px solid rgba(176,141,74,.4);font:500 10.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#E8C979;white-space:normal;overflow-wrap:anywhere;flex-shrink:0;max-height:4.2em;overflow:auto;}

    .${CLS.balWrap}{display:flex;flex-direction:column;gap:3px;flex-shrink:0;}
    .${CLS.balLabels}{display:flex;justify-content:space-between;align-items:center;font-size:10.5px;}
    .${CLS.balTrack}{width:100%;height:7px;border-radius:999px;background:#1F130B;border:1px solid rgba(176,141,74,.5);overflow:hidden;display:flex;}
    .${CLS.balWhite}{height:100%;width:50%;background:#F3E6C8;transition:width .25s ease;}

    .${CLS.divider}{height:1px;background:rgba(176,141,74,.32);margin:1px 0;flex-shrink:0;}
    .${CLS.sec}{display:flex;flex-direction:column;gap:5px;}
    .${CLS.secHead}{display:flex;justify-content:space-between;align-items:center;cursor:pointer;padding:3px 4px;border-radius:6px;transition:background .15s;}
    .${CLS.secHead}:hover{background:rgba(232,201,121,.08);}
    .${CLS.secHead}:active{background:rgba(232,201,121,.14);}
    .${CLS.secTitle}{font:700 10.5px Georgia,"Times New Roman",serif;letter-spacing:.1em;text-transform:uppercase;color:#E8C979;margin:0;}
    .${CLS.chev}{font-size:9px;color:#E8C979;transition:transform .18s ease;display:inline-block;}
    .${CLS.sec}.${CLS.collapsed} .${CLS.chev}{transform:rotate(-90deg);}
    .${CLS.sec}.${CLS.collapsed} .${CLS.secBody}{display:none;}
    .${CLS.secBody}{display:flex;flex-direction:column;gap:5px;}

    .${CLS.grid2}{display:grid;grid-template-columns:1fr 1fr;gap:6px;}
    .${CLS.grid3}{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;}
    .${CLS.grid5}{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;margin-top:2px;}

    .${CLS.toggle}{display:flex;align-items:center;justify-content:space-between;gap:5px;padding:5px 7px;border-radius:7px;background:#1F130B;border:1px solid rgba(176,141,74,.38);color:#B9A27A;font-size:11px;cursor:pointer;text-align:left;transition:border-color .15s,color .15s;}
    .${CLS.toggle}:hover{border-color:rgba(212,169,79,.7);}
    .${CLS.toggle}.on{color:#F3E6C8;border-color:rgba(176,141,74,.55);}
    .${CLS.track}{width:25px;height:14px;border-radius:999px;background:#3B2616;border:1px solid rgba(176,141,74,.5);padding:2px;display:flex;align-items:center;justify-content:flex-start;flex-shrink:0;box-sizing:border-box;transition:all .18s;}
    .${CLS.toggle}.on .${CLS.track}{background:#D4A94F;border-color:#E8C979;justify-content:flex-end;}
    .${CLS.knob}{width:8px;height:8px;border-radius:50%;background:#B9A27A;transition:background .18s;}
    .${CLS.toggle}.on .${CLS.knob}{background:#1F130B;}

    .${CLS.inset}{padding:7px 9px;border-radius:8px;background:#1F130B;border:1px solid rgba(176,141,74,.38);display:flex;flex-direction:column;gap:6px;transition:opacity .2s;}
    .${CLS.inset}.dim{opacity:.52;}
    .${CLS.slider}{-webkit-appearance:none;appearance:none;width:100%;height:5px;border-radius:999px;background:#2A1A10;border:1px solid rgba(176,141,74,.45);outline:none;cursor:pointer;margin:2px 0;}
    .${CLS.slider}::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:#D4A94F;border:2px solid #1F130B;box-shadow:0 1px 4px rgba(0,0,0,.6);cursor:pointer;transition:transform .12s,background .15s;}
    .${CLS.slider}::-webkit-slider-thumb:hover{background:#E8C979;transform:scale(1.12);}

    .${CLS.chip}{padding:5px 4px;border-radius:6px;background:#3B2616;border:1px solid rgba(176,141,74,.4);color:#B9A27A;font:500 11px ui-monospace,monospace;cursor:pointer;text-align:center;transition:all .15s;}
    .${CLS.chip}:hover{color:#F3E6C8;border-color:#D4A94F;}
    .${CLS.chip}.on{background:#D4A94F;border-color:#E8C979;color:#1F130B;font-weight:700;}

    .${CLS.footer3}{display:grid;grid-template-columns:0.85fr 1.1fr 0.95fr 1fr;gap:5px;padding-top:2px;flex-shrink:0;}
    .${CLS.updateStatus}{font-size:9.5px;color:#B9A27A;text-align:center;overflow-wrap:anywhere;}
    .${CLS.actBtn}{display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:6px 5px;border-radius:7px;font:600 10.5px system-ui,sans-serif;cursor:pointer;transition:all .15s;white-space:nowrap;}
    .${CLS.actBtn}.powerOn{background:#3F8F5A;border:1px solid #5BB97A;color:#F3E6C8;}
    .${CLS.actBtn}.powerOn:hover{filter:brightness(1.08);}
    .${CLS.actBtn}.powerOff{background:#A63A3A;border:1px solid #D96B6B;color:#F3E6C8;}
    .${CLS.actBtn}.powerOff:hover{filter:brightness(1.08);}
    .${CLS.actBtn}.brass{background:#D4A94F;border:1px solid #E8C979;color:#1F130B;}
    .${CLS.actBtn}.brass:hover{background:#E8C979;}
    .${CLS.actBtn}.woodReset{background:#3B2616;border:1px solid rgba(212,169,79,.65);color:#E8C979;}
    .${CLS.actBtn}.woodReset:hover{background:#4C321E;border-color:#E8C979;color:#F3E6C8;}

    .${CLS.coachFloat}{position:fixed;right:12px;top:64px;z-index:2147482900;width:clamp(250px,72vw,300px);max-width:calc(100vw - 20px);display:none;flex-direction:column;padding:11px 13px;border-radius:12px;color:#F3E6C8;font:12px/1.45 system-ui,-apple-system,sans-serif;background-color:#2A1A10;background-image:repeating-linear-gradient(92deg,rgba(59,38,22,.24) 0px,rgba(59,38,22,.24) 2px,transparent 2px,transparent 9px);border:1px solid rgba(212,169,79,.65);box-shadow:0 12px 28px rgba(0,0,0,.82);user-select:none;-webkit-user-select:none;}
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
  host.id = "hc_" + uid();
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  const styleEl = document.createElement("style");
  styleEl.textContent = CSS;
  shadow.appendChild(styleEl);
  (document.documentElement || document.body).appendChild(host);

  const ovHost = document.createElement("div");
  ovHost.id = "hc_ov_" + uid();
  ovHost.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147482000;";
  const ovShadow = ovHost.attachShadow({ mode: "closed" });
  (document.documentElement || document.body).appendChild(ovHost);

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };

  // Cô lập sự kiện thao tác trên HUD và kéo thả biểu tượng (không gọi stopImmediatePropagation cho chính listener nội bộ của HUD)
  const isolateEvent = (e) => {
    try { e.stopPropagation(); } catch (_) {}
  };
  ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "mousedown", "mouseup", "touchstart", "touchmove", "touchend", "wheel", "contextmenu", "dragstart"].forEach((evName) => {
    host.addEventListener(evName, isolateEvent, { capture: false });
  });

  const coachFloat = el("div", CLS.coachFloat);
  const coachHead = el("div", CLS.coachHead);
  const coachDot = el("span", CLS.coachDot);
  const coachTitle = el("span", CLS.coachTitle, T().coachWaitTitle);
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

  const coachBody = el("div", CLS.coachBody, T().coachWaitBody);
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

  const fab = el("button", CLS.fab);
  fab.type = "button";
  fab.setAttribute("aria-label", "Toggle Master Ches HUD");
  fab.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#E8C979" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="pointer-events:none;"><path d="M3 18h18"/><path d="M4 15l2-9 6 4 6-4 2 9H4z" fill="rgba(232,201,121,0.22)"/></svg>`;
  root.appendChild(fab);

  const panel = el("div", CLS.panel);

  const head = el("div", CLS.head);
  const titleWrap = el("div");
  titleWrap.style.cssText = "display:flex;align-items:center;gap:7px;";
  titleWrap.innerHTML = `<span style="font:700 16px Georgia,'Times New Roman',serif;color:#F3E6C8;letter-spacing:.3px;">Master Ches</span>`;
  titleWrap.appendChild(el("span", CLS.badge, `v${SCRIPT_VERSION}`));

  const headBtns = el("div");
  headBtns.style.cssText = "display:flex;align-items:center;gap:5px;";

  const langBtn = el("button", CLS.x, cfg.lang === "en" ? "EN" : "VI");
  langBtn.style.cssText = "width:auto;padding:0 6px;font:700 10px ui-monospace,monospace;color:#E8C979;";
  langBtn.onclick = (e) => {
    e.stopPropagation();
    cfg.lang = cfg.lang === "en" ? "vi" : "en";
    save();
    syncUI();
    draw();
  };

  const closeBtn = el("button", CLS.x, "✕");
  headBtns.appendChild(langBtn);
  headBtns.appendChild(closeBtn);
  head.appendChild(titleWrap);
  head.appendChild(headBtns);

  const statusBox = el("div", CLS.statusBox, T().stInit);

  const balWrap = el("div", CLS.balWrap);
  const balLabels = el("div", CLS.balLabels);
  const balWhiteTxt = el("span", null, T().whitePct(50));
  balWhiteTxt.style.cssText = "font-family:ui-monospace,monospace;color:#F3E6C8;";
  const balSideTxt = el("span", null, T().balanced);
  balSideTxt.style.cssText = "font-weight:600;color:#5BB97A;";
  const balBlackTxt = el("span", null, T().blackPct(50));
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

  const scrollBody = el("div", CLS.scrollBody);
  panel.appendChild(scrollBody);

  if (!cfg.collapsed || typeof cfg.collapsed !== "object") {
    cfg.collapsed = { tempo: false, coach: false, strength: true, analysis: true, display: true };
  }

  const syncFns = [];
  const getTxt = (v) => (typeof v === "function" ? v() : v);
  const mkToggle = (labelText, key, cb) => {
    const b = el("button", CLS.toggle);
    b.type = "button";
    const lbl = el("span", null, getTxt(labelText));
    lbl.style.cssText = "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    const track = el("span", CLS.track);
    track.appendChild(el("span", CLS.knob));
    b.appendChild(lbl);
    b.appendChild(track);
    b.onclick = () => { cfg[key] = !cfg[key]; save(); syncUI(); if (cb) cb(); };
    syncFns.push(() => {
      lbl.textContent = getTxt(labelText);
      b.classList.toggle("on", !!cfg[key]);
    });
    return b;
  };

  const mkSection = (secKey, titleText, extraRightEl = null) => {
    scrollBody.appendChild(el("div", CLS.divider));
    const sec = el("div", CLS.sec);
    const sHead = el("div", CLS.secHead);
    const titleEl = el("h3", CLS.secTitle, getTxt(titleText));
    sHead.appendChild(titleEl);
    syncFns.push(() => { titleEl.textContent = getTxt(titleText); });

    const rightWrap = el("div");
    rightWrap.style.cssText = "display:flex;align-items:center;gap:6px;";
    if (extraRightEl) rightWrap.appendChild(extraRightEl);
    const chev = el("span", CLS.chev, "▼");
    rightWrap.appendChild(chev);
    sHead.appendChild(rightWrap);

    const sBody = el("div", CLS.secBody);
    sec.appendChild(sHead);
    sec.appendChild(sBody);

    const applyFold = () => {
      sec.classList.toggle(CLS.collapsed, !!cfg.collapsed[secKey]);
    };
    sHead.onclick = () => {
      cfg.collapsed[secKey] = !cfg.collapsed[secKey];
      save();
      applyFold();
    };
    applyFold();
    scrollBody.appendChild(sec);
    return sBody;
  };

  const secTempoBody = mkSection("tempo", () => T().secTempo);
  const tempoGrid = el("div", CLS.grid3);
  tempoGrid.style.gridTemplateColumns = "repeat(4,minmax(0,1fr))";
  const tempoPresets = [
    { id: "bullet", label: () => T().presetBullet, think: 650, depth: 14, threat: 150, pv: 1, hash: 64 },
    { id: "blitz",  label: () => T().presetBlitz,  think: 1800, depth: 22, threat: 250, pv: 2, hash: 128 },
    { id: "rapid",  label: () => T().presetRapid,  think: 5000, depth: 30, threat: 400, pv: 3, hash: 256 },
    { id: "deep",   label: () => T().presetDeep,   think: 20000, depth: 40, threat: 600, pv: 5, hash: 512 }
  ];
  tempoPresets.forEach(p => {
    const b = el("button", CLS.chip, getTxt(p.label));
    b.type = "button";
    b.style.padding = "5px 4px";
    b.onclick = () => {
      cfg.speedProfile = p.id;
      cfg.searchMode = p.id === "deep" ? "depth" : "time";
      cfg.think = p.think;
      cfg.maxDepth = p.depth;
      cfg.threatMs = p.threat;
      cfg.multiPV = p.pv;
      cfg.maxMoves = p.pv;
      cfg.hashMb = Math.min(p.hash, DEVICE_LIMITS.hashMb);
      save();
      lastKey = "";
      syncUI();
      tick(true);
    };
    syncFns.push(() => { b.textContent = getTxt(p.label); b.classList.toggle("on", cfg.speedProfile === p.id); });
    tempoGrid.appendChild(b);
  });
  secTempoBody.appendChild(tempoGrid);

  const secCoachBody = mkSection("coach", () => T().secCoach);
  const coachGrid = el("div", CLS.grid2);
  coachGrid.appendChild(mkToggle(() => T().togCoachCard, "coachMode", draw));
  coachGrid.appendChild(mkToggle(() => T().togRings, "targetHighlight", draw));
  coachGrid.appendChild(mkToggle(() => T().togAlways, "alwaysAnalyze", () => { lastKey = ""; tick(true); }));
  coachGrid.appendChild(mkToggle(() => T().togThreats, "showThreat", () => { if (!cfg.showThreat) threat = null; draw(); }));
  secCoachBody.appendChild(coachGrid);

  const offHelper = el("span", null, T().offHelper);
  offHelper.style.cssText = "font-size:10px;color:#B9A27A;";
  const secStrengthBody = mkSection("strength", () => T().secStrength, offHelper);

  const limitEloBtn = mkToggle(() => T().togLimit, "limitEngineElo", () => {
    applyEngineStrength();
    lastKey = "";
    tick(true);
  });

  const eloInset = el("div", CLS.inset);
  const eloTop = el("div");
  eloTop.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
  const targetEloLbl = el("span", null, T().targetElo);
  eloTop.appendChild(targetEloLbl);
  syncFns.push(() => { targetEloLbl.textContent = T().targetElo; });
  const eloValBadge = el("span", null, `${cfg.targetElo} (${getRankLabel(cfg.targetElo)})`);
  eloValBadge.style.cssText = "padding:2px 6px;border-radius:5px;background:#3B2616;border:1px solid rgba(176,141,74,.55);font:600 10.5px ui-monospace,monospace;color:#E8C979;";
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
    tick(true);
  });

  const rankRow = el("div", CLS.grid5);
  [900, 1250, 1600, 2000, 2500].forEach(elo => {
    const b = el("button", CLS.chip, String(elo));
    b.type = "button";
    b.onclick = () => {
      cfg.targetElo = elo;
      cfg.limitEngineElo = true;
      eloInp.value = String(elo);
      applyEngineStrength();
      save();
      lastKey = "";
      syncUI();
      tick(true);
    };
    syncFns.push(() => b.classList.toggle("on", cfg.limitEngineElo && cfg.targetElo === elo));
    rankRow.appendChild(b);
  });

  eloInset.appendChild(eloTop);
  eloInset.appendChild(eloInp);
  eloInset.appendChild(rankRow);
  secStrengthBody.appendChild(limitEloBtn);
  secStrengthBody.appendChild(eloInset);

  const secAnalysisBody = mkSection("analysis", () => T().secAnalysis);
  const analysisInset = el("div", CLS.inset);
  const engineManager = el("div", CLS.inset);
  const engineManagerTitle = el("div", null, T().secEngineManager);
  engineManagerTitle.style.cssText = "font-size:10px;font-weight:700;letter-spacing:.08em;color:#E8C979;";
  engineManager.appendChild(engineManagerTitle);

  const engineBox = el("div");
  const engineLbl = el("div", null, T().engine);
  engineLbl.style.cssText = "font-size:10.5px;margin-bottom:4px;color:#D9C49A;";
  syncFns.push(() => { engineLbl.textContent = T().engine; });
  const engineSelect = el("select");
  engineSelect.style.cssText = "width:100%;background:#24170F;color:#F3E6C8;border:1px solid rgba(176,141,74,.55);border-radius:6px;padding:6px;font:11px ui-monospace,monospace;";
  ENGINE_ORDER.forEach(id => {
    const opt = document.createElement("option");
    opt.value = id; opt.textContent = getEngineLabel(id);
    engineSelect.appendChild(opt);
    syncFns.push(() => { opt.textContent = getEngineLabel(id); });
  });
  engineSelect.value = cfg.engineId;
  engineSelect.addEventListener("change", () => {
    cfg.engineId = ENGINES[engineSelect.value] ? engineSelect.value : "sf19";
    save();
    fastResetEngine();
  });
  engineBox.appendChild(engineLbl);
  engineBox.appendChild(engineSelect);
  engineManager.appendChild(engineBox);

  const maiaRow = el("div");
  maiaRow.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:4px 0;";
  const maia5DownloadBtn = el("button", `${CLS.actBtn} woodReset`, T().downloadMaia5);
  const maia23DownloadBtn = el("button", `${CLS.actBtn} woodReset`, T().downloadMaia23);
  const maiaModelInstalled = { maia5: false, maia23: false };
  [maia5DownloadBtn, maia23DownloadBtn].forEach(button => {
    button.type = "button";
    button.style.cssText = "font-size:9px;white-space:normal;min-height:30px;";
  });
  maia5DownloadBtn.addEventListener("click", () => downloadMaiaEngine("maia5"));
  maia23DownloadBtn.addEventListener("click", () => downloadMaiaEngine("maia23"));
  maiaRow.appendChild(maia5DownloadBtn);
  maiaRow.appendChild(maia23DownloadBtn);
  engineManager.appendChild(maiaRow);

  const hybridMaiaSelect = el("select");
  const hybridSfSelect = el("select");
  [hybridMaiaSelect, hybridSfSelect].forEach((select) => {
    select.style.cssText = "width:100%;background:#24170F;color:#F3E6C8;border:1px solid rgba(176,141,74,.55);border-radius:6px;padding:5px;font:10px ui-monospace,monospace;";
  });
  ["maia5", "maia23"].forEach((id) => {
    const opt = document.createElement("option");
    opt.value = id; opt.textContent = getEngineLabel(id);
    hybridMaiaSelect.appendChild(opt);
    syncFns.push(() => { opt.textContent = getEngineLabel(id); });
  });
  ["sf19", "sf18", "sf10"].forEach((id) => {
    const opt = document.createElement("option");
    opt.value = id; opt.textContent = ENGINES[id].label;
    hybridSfSelect.appendChild(opt);
  });
  hybridMaiaSelect.value = cfg.hybridMaia;
  hybridSfSelect.value = cfg.hybridStockfish;
  hybridMaiaSelect.addEventListener("change", () => {
    cfg.hybridMaia = hybridMaiaSelect.value;
    save();
    if (cfg.engineId === "hybrid") fastResetEngine();
  });
  hybridSfSelect.addEventListener("change", () => {
    cfg.hybridStockfish = hybridSfSelect.value;
    save();
    if (cfg.engineId === "hybrid") fastResetEngine();
  });
  const hybridBox = el("div");
  hybridBox.style.display = "none";
  hybridBox.style.cssText += ";gap:6px;margin:6px 0;";
  hybridBox.appendChild(hybridMaiaSelect);
  hybridBox.appendChild(hybridSfSelect);
  engineManager.appendChild(hybridBox);
  const engineManagerHint = el("div", null, T().maiaDownloadHint);
  engineManagerHint.style.cssText = "font-size:9px;line-height:1.35;color:#B9A27A;";
  engineManager.appendChild(engineManagerHint);
  scrollBody.insertBefore(engineManager, scrollBody.firstChild);

  const searchModeRow = el("div");
  searchModeRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:10.5px;margin:2px 0 6px;";
  const searchModeLabel = el("span", null, "Giới hạn tìm kiếm");
  const searchModeSelect = el("select");
  searchModeSelect.style.cssText = "background:#24170F;color:#F3E6C8;border:1px solid rgba(176,141,74,.55);border-radius:5px;padding:4px;font:10px ui-monospace,monospace;";
  [["time", "Thời gian"], ["depth", "Depth"]].forEach(([value, label]) => {
    const option = document.createElement("option");
    option.value = value; option.textContent = label;
    searchModeSelect.appendChild(option);
  });
  searchModeSelect.value = cfg.searchMode;
  searchModeSelect.addEventListener("change", () => {
    cfg.searchMode = searchModeSelect.value === "depth" ? "depth" : "time";
    cfg.speedProfile = "custom";
    save(); syncUI(); lastKey = ""; tick(true);
  });
  searchModeRow.appendChild(searchModeLabel);
  searchModeRow.appendChild(searchModeSelect);

  const timeRow = el("div");
  timeRow.style.cssText = "display:flex;justify-content:space-between;font-size:11px;";
  const maxTimeLbl = el("span", null, T().maxTime);
  timeRow.appendChild(maxTimeLbl);
  syncFns.push(() => { maxTimeLbl.textContent = T().maxTime; });
  const timeVal = el("span", null, `${cfg.think} ms`);
  timeVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  timeRow.appendChild(timeVal);

  const thinkInp = el("input", CLS.slider);
  thinkInp.type = "range"; thinkInp.min = "150"; thinkInp.max = "30000"; thinkInp.step = "50";
  thinkInp.value = String(cfg.think);
  thinkInp.addEventListener("input", () => {
    cfg.think = Math.max(150, Math.min(30000, Number(thinkInp.value)));
    cfg.speedProfile = "custom";
    save(); syncUI();
  });
  thinkInp.addEventListener("change", () => { lastKey = ""; tick(true); });

  const subGrid = el("div", CLS.grid2);
  subGrid.style.gap = "8px";

  const depthBox = el("div");
  const depthTop = el("div");
  depthTop.style.cssText = "display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:2px;";
  const searchDepthLbl = el("span", null, T().searchDepth);
  depthTop.appendChild(searchDepthLbl);
  syncFns.push(() => { searchDepthLbl.textContent = T().searchDepth; });
  const depthVal = el("span", null, String(cfg.maxDepth));
  depthVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  depthTop.appendChild(depthVal);
  const depthInp = el("input", CLS.slider);
  depthInp.type = "range"; depthInp.min = "1"; depthInp.max = "40"; depthInp.step = "1";
  depthInp.value = String(cfg.maxDepth);
  depthInp.addEventListener("input", () => {
    cfg.maxDepth = Math.max(1, Math.min(40, Number(depthInp.value)));
    cfg.speedProfile = "custom";
    save(); syncUI();
  });
  depthInp.addEventListener("change", () => { lastKey = ""; tick(true); });
  depthBox.appendChild(depthTop);
  depthBox.appendChild(depthInp);

  const movesBox = el("div");
  const movesTop = el("div");
  movesTop.style.cssText = "display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:2px;";
  const numMovesLbl = el("span", null, T().numMoves);
  movesTop.appendChild(numMovesLbl);
  syncFns.push(() => { numMovesLbl.textContent = T().numMoves; });
  const movesVal = el("span", null, `${cfg.maxMoves} ${T().movesUnit}`);
  movesVal.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
  movesTop.appendChild(movesVal);
  const movesInp = el("input", CLS.slider);
  movesInp.type = "range"; movesInp.min = "1"; movesInp.max = "10"; movesInp.step = "1";
  movesInp.value = String(cfg.maxMoves);
  movesInp.addEventListener("input", () => {
    cfg.maxMoves = Math.max(1, Math.min(10, Number(movesInp.value)));
    if (cfg.multiPV < cfg.maxMoves) cfg.multiPV = cfg.maxMoves;
    cfg.speedProfile = "custom";
    save(); syncUI();
  });
  movesInp.addEventListener("change", () => {
    setEngineOption("MultiPV", cfg.multiPV);
    lastKey = ""; tick(true);
  });
  movesBox.appendChild(movesTop);
  movesBox.appendChild(movesInp);

  subGrid.appendChild(depthBox);
  subGrid.appendChild(movesBox);

  function makeNumericControl(labelKey, cfgKey, min, max, step, suffix, optionName) {
    const wrap = el("div");
    const top = el("div");
    top.style.cssText = "display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:2px;";
    const label = el("span", null, T()[labelKey]);
    const value = el("span", null, `${cfg[cfgKey]}${suffix || ""}`);
    value.style.cssText = "font-family:ui-monospace,monospace;color:#E8C979;";
    top.appendChild(label); top.appendChild(value);
    syncFns.push(() => { label.textContent = T()[labelKey]; value.textContent = `${cfg[cfgKey]}${suffix || ""}`; });
    const input = el("input", CLS.slider);
    input.type = "range"; input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(cfg[cfgKey]);
    input.addEventListener("input", () => {
      cfg[cfgKey] = Math.max(min, Math.min(max, Number(input.value)));
      if (cfgKey === "multiPV" && cfg.maxMoves < cfg.multiPV) {
        cfg.maxMoves = cfg.multiPV;
      }
      cfg.speedProfile = "custom";
      save(); syncUI();
    });
    input.addEventListener("change", () => {
      if (optionName) setEngineOption(optionName, cfg[cfgKey]);
      lastKey = ""; tick(true);
    });
    wrap.appendChild(top); wrap.appendChild(input);
    return { wrap, input, value };
  }

  const mpvControl = makeNumericControl("multiPV", "multiPV", 1, 10, 1, "", "MultiPV");
  const hashControl = makeNumericControl("hash", "hashMb", 16, 2048, 16, " MB", "Hash");
  const threadControl = makeNumericControl("threads", "threads", 1, 16, 1, "", "Threads");
  hashControl.input.max = String(DEVICE_LIMITS.hashMb);
  threadControl.input.max = String(DEVICE_LIMITS.threads);
  const engineTuningGrid = el("div", CLS.grid2);
  engineTuningGrid.appendChild(mpvControl.wrap);
  engineTuningGrid.appendChild(hashControl.wrap);
  engineTuningGrid.appendChild(threadControl.wrap);

  analysisInset.appendChild(searchModeRow);
  analysisInset.appendChild(timeRow);
  analysisInset.appendChild(thinkInp);
  analysisInset.appendChild(subGrid);
  analysisInset.appendChild(engineTuningGrid);

  const uciOptionsBox = el("div", CLS.inset);
  uciOptionsBox.style.marginTop = "8px";
  const uciOptionsTitle = el("div", null, "TÙY CHỌN UCI NÂNG CAO");
  uciOptionsTitle.style.cssText = "font-size:10px;font-weight:800;letter-spacing:.5px;color:#E8C979;margin-bottom:5px;";
  const uciOptionsHint = el("div", null, "Các tùy chọn được đọc trực tiếp từ engine hiện tại.");
  uciOptionsHint.style.cssText = "font-size:9px;color:#B9A27A;margin-bottom:6px;";
  syncFns.push(() => {
    uciOptionsTitle.textContent = cfg.lang === "en" ? "ADVANCED UCI OPTIONS" : "TÙY CHỌN UCI NÂNG CAO";
    uciOptionsHint.textContent = cfg.lang === "en"
      ? "Options are detected from the currently selected engine."
      : "Các tùy chọn được đọc trực tiếp từ engine hiện tại.";
    searchModeLabel.textContent = cfg.lang === "en" ? "Search limit" : "Giới hạn tìm kiếm";
    searchModeSelect.options[0].textContent = cfg.lang === "en" ? "Time" : "Thời gian";
    searchModeSelect.options[1].textContent = "Depth";
  });
  const uciOptionsList = el("div");
  uciOptionsList.style.cssText = "display:grid;grid-template-columns:1fr;gap:6px;";
  uciOptionsBox.appendChild(uciOptionsTitle);
  uciOptionsBox.appendChild(uciOptionsHint);
  uciOptionsBox.appendChild(uciOptionsList);
  analysisInset.appendChild(uciOptionsBox);

  const bookEarlyGrid = el("div", CLS.grid2);
  bookEarlyGrid.appendChild(mkToggle(() => T().togBook, "useBook", () => { lastKey = ""; tick(true); }));
  bookEarlyGrid.appendChild(mkToggle(() => T().togEarly, "earlyStop", () => { lastKey = ""; tick(true); }));
  secAnalysisBody.appendChild(analysisInset);
  secAnalysisBody.appendChild(bookEarlyGrid);

  const secDisplayBody = mkSection("display", () => T().secDisplay);
  const visGrid = el("div", CLS.grid2);
  visGrid.appendChild(mkToggle(() => T().togArrows, "showBest", draw));
  visGrid.appendChild(mkToggle(() => T().togWinPct, "showScoreTag", draw));
  visGrid.appendChild(mkToggle(() => T().togBalance, "showBalance"));
  visGrid.appendChild(mkToggle(() => T().togFade, "arrowFadeHover", draw));
  secDisplayBody.appendChild(visGrid);

  const footer = el("div", CLS.footer3);
  const powerBtn = el("button", CLS.actBtn);
  powerBtn.type = "button";
  powerBtn.onclick = () => {
    cfg.enabled = !cfg.enabled;
    if (!cfg.enabled) {
      clearArrows();
      coachFloat.style.display = "none";
    } else {
      aborted = false;
      lastKey = "";
    }
    save();
    syncUI();
    setStatus(cfg.enabled ? "Đã bật phân tích." : "Đã tắt phân tích.");
    if (cfg.enabled) tick(true);
  };

  const recalcBtn = el("button", `${CLS.actBtn} brass`, `↻ ${T().btnReanalyze}`);
  recalcBtn.type = "button";
  recalcBtn.onclick = () => {
    if (!cfg.enabled) {
      cfg.enabled = true;
      save();
    }
    if (!cfg.showBest) {
      cfg.showBest = true;
      save();
    }
    aborted = false;
    clearArrows();
    lastKey = "";
    syncUI();
    tick(true);
  };

  const swapTurnBtn = el("button", `${CLS.actBtn}`, `⇄ ${T().btnSwapTurn}`);
  swapTurnBtn.type = "button";
  swapTurnBtn.onclick = () => {
    const bNow = getBoard();
    if (!bNow) return;
    const snap = readBoard(bNow);
    const pw = isWhite(bNow);
    const curTurn = getTurnState(bNow, snap, pw);
    turnOverride = { white: !curTurn.turnWhite, place: snap.place };
    lastKey = "";
    stopJob();
    syncUI();
    tick(true);
  };

  const resetBtn = el("button", `${CLS.actBtn} woodReset`, `⚡ ${T().btnReset}`);
  resetBtn.type = "button";
  resetBtn.onclick = () => {
    turnOverride = null;
    fastResetEngine();
  };

  footer.appendChild(powerBtn);
  footer.appendChild(recalcBtn);
  footer.appendChild(swapTurnBtn);
  footer.appendChild(resetBtn);
  panel.appendChild(footer);

  let updateCheckInProgress = false;
  let updateCheckComplete = false;
  let updateCheckFailed = false;
  let updateAvailableVersion = null;
  const updateStatus = el("div", CLS.updateStatus, T().updateInitial);
  const updateBtn = el("button", `${CLS.actBtn} woodReset`, `↻ ${T().btnCheckUpdates}`);
  updateBtn.type = "button";
  updateBtn.style.width = "100%";
  updateBtn.onclick = () => {
    if (updateAvailableVersion) {
      window.open(UPDATE_URL, "_blank", "noopener");
      return;
    }
    checkForUpdates();
  };
  const updateBox = el("div");
  updateBox.style.cssText = "display:flex;flex-direction:column;gap:4px;padding-top:2px;flex-shrink:0;";
  updateBox.appendChild(updateStatus);
  updateBox.appendChild(updateBtn);
  panel.appendChild(updateBox);

  shadow.appendChild(root);
  shadow.appendChild(panel);

  function applyFabPosition(x, y) {
    const w = fab.offsetWidth || 44;
    const h = fab.offsetHeight || 44;
    const cx = Math.max(6, Math.min(window.innerWidth - w - 6, x));
    const cy = Math.max(6, Math.min(window.innerHeight - h - 6, y));
    root.style.left = cx + "px";
    root.style.top = cy + "px";
    root.style.right = "auto";
    root.style.bottom = "auto";
    return { x: cx, y: cy };
  }

  function applyPanelPosition(x, y) {
    const pw = panel.offsetWidth || 290;
    const ph = Math.min(panel.offsetHeight || 420, window.innerHeight - 20);
    const cx = Math.max(8, Math.min(window.innerWidth - pw - 8, x));
    const cy = Math.max(8, Math.min(window.innerHeight - ph - 8, y));
    panel.style.left = cx + "px";
    panel.style.top = cy + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    return { x: cx, y: cy };
  }

  if (cfg.fx !== null && cfg.fy !== null) {
    applyFabPosition(Number(cfg.fx), Number(cfg.fy));
  }

  let panelMovedManually = (cfg.px !== null && cfg.py !== null);
  if (panelMovedManually) {
    applyPanelPosition(Number(cfg.px), Number(cfg.py));
  }

  let shown = false;
  const togglePanel = (force) => {
    shown = typeof force === "boolean" ? force : !shown;
    panel.style.display = shown ? "flex" : "none";
    if (shown) {
      if (panelMovedManually && cfg.px !== null && cfg.py !== null) {
        applyPanelPosition(Number(cfg.px), Number(cfg.py));
      } else {
        const fr = fab.getBoundingClientRect();
        const pw = panel.offsetWidth || 290;
        const ph = Math.min(panel.offsetHeight || 420, window.innerHeight - 20);
        const targetX = fr.left + pw + 12 <= window.innerWidth ? fr.left : fr.right - pw;
        const targetY = fr.top - ph - 10 >= 8 ? fr.top - ph - 10 : fr.bottom + 10;
        applyPanelPosition(targetX, targetY);
      }
    }
  };

  // Kéo thả biểu tượng và bấm mở HUD (dùng pointer + window fallback để không bao giờ kẹt pointer capture)
  let fDrag = null;
  let ignoreClickUntil = 0;

  const onWindowPointerMove = (e) => {
    if (!fDrag) return;
    const dist = Math.hypot(e.clientX - fDrag.startX, e.clientY - fDrag.startY);
    if (dist > 5) {
      fDrag.moved = true;
      fab.classList.add("dragging");
      const pos = applyFabPosition(e.clientX - fDrag.dx, e.clientY - fDrag.dy);
      cfg.fx = pos.x;
      cfg.fy = pos.y;
    }
  };

  const onWindowPointerUp = () => {
    if (!fDrag) return;
    const wasMoved = fDrag.moved;
    window.removeEventListener("pointermove", onWindowPointerMove, true);
    window.removeEventListener("pointerup", onWindowPointerUp, true);
    window.removeEventListener("pointercancel", onWindowPointerUp, true);
    fab.classList.remove("dragging");
    fDrag = null;
    ignoreClickUntil = Date.now() + 260;
    if (wasMoved) {
      save();
    } else {
      togglePanel();
    }
  };

  fab.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    const r = fab.getBoundingClientRect();
    fDrag = {
      startX: e.clientX,
      startY: e.clientY,
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      moved: false
    };
    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onWindowPointerUp, true);
  });

  fab.addEventListener("click", (e) => {
    e.stopPropagation();
    if (Date.now() < ignoreClickUntil) return;
    togglePanel();
  });

  closeBtn.onclick = (e) => { e.stopPropagation(); togglePanel(false); };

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
    const pos = applyPanelPosition(e.clientX - drag.dx, e.clientY - drag.dy);
    cfg.px = pos.x; cfg.py = pos.y;
    panelMovedManually = true;
  };
  head.onpointerup = () => { if (drag) { drag = null; save(); } };

  function syncUI() {
    langBtn.textContent = cfg.lang === "en" ? "EN" : "VI";
    offHelper.textContent = T().offHelper;
    offHelper.style.display = cfg.limitEngineElo ? "none" : "inline";
    eloInset.classList.toggle("dim", !cfg.limitEngineElo);
    eloValBadge.textContent = `${cfg.targetElo} (${getRankLabel(cfg.targetElo)})`;
    if (document.activeElement !== eloInp) eloInp.value = String(cfg.targetElo);

    timeVal.textContent = `${cfg.think} ms`;
    if (document.activeElement !== searchModeSelect) searchModeSelect.value = cfg.searchMode;
    if (document.activeElement !== thinkInp) thinkInp.value = String(cfg.think);

    depthVal.textContent = String(cfg.maxDepth);
    if (document.activeElement !== depthInp) depthInp.value = String(cfg.maxDepth);

    movesVal.textContent = `${cfg.maxMoves} ${T().movesUnit}`;
    if (document.activeElement !== movesInp) movesInp.value = String(cfg.maxMoves);
    if (document.activeElement !== engineSelect) engineSelect.value = cfg.engineId;
    engineManagerTitle.textContent = T().secEngineManager;
    engineManagerHint.textContent = T().maiaDownloadHint;
    maia5DownloadBtn.textContent = maiaModelInstalled.maia5 ? T().maiaDownloaded("5M") : T().downloadMaia5;
    maia23DownloadBtn.textContent = maiaModelInstalled.maia23 ? T().maiaDownloaded("23M") : T().downloadMaia23;
    hybridBox.style.display = cfg.engineId === "hybrid" ? "grid" : "none";
    hybridBox.style.gridTemplateColumns = "1fr 1fr";
    const mpvOption = engineOptions["multipv"];
    const hashOption = engineOptions["hash"];
    const threadsOption = engineOptions["threads"];
    mpvControl.input.disabled = !mpvOption || mpvOption.type !== "spin";
    if (mpvOption && mpvOption.type === "spin") {
      mpvControl.input.min = String(Math.max(1, mpvOption.min));
      mpvControl.input.max = String(Math.min(10, mpvOption.max));
    }
    mpvControl.input.title = mpvOption ? "Số PV engine thực sự phân tích" : "Engine không công bố UCI MultiPV";
    if (hashOption && hashOption.type === "spin") {
      hashControl.input.min = String(Math.max(16, hashOption.min));
      hashControl.input.max = String(Math.max(
        Math.max(16, hashOption.min),
        Math.min(DEVICE_LIMITS.hashMb, hashOption.max, 2048)
      ));
    }
    if (threadsOption && threadsOption.type === "spin") {
      threadControl.input.min = String(Math.max(1, threadsOption.min));
      threadControl.input.max = String(Math.max(
        Math.max(1, threadsOption.min),
        Math.min(DEVICE_LIMITS.threads, threadsOption.max, 16)
      ));
    }
    threadControl.input.disabled = !threadsOption || threadsOption.type !== "spin" ||
      threadsOption.max <= 1 || DEVICE_LIMITS.threads <= 1;
    threadControl.input.title = threadControl.input.disabled
      ? "Engine hoặc thiết bị chỉ hỗ trợ một luồng"
      : `Giới hạn theo thiết bị: ${Math.min(DEVICE_LIMITS.threads, threadsOption.max, 16)} Threads`;
    if (document.activeElement !== mpvControl.input) mpvControl.input.value = String(cfg.multiPV);
    if (document.activeElement !== hashControl.input) hashControl.input.value = String(cfg.hashMb);
    if (document.activeElement !== threadControl.input) threadControl.input.value = String(cfg.threads);

    powerBtn.className = `${CLS.actBtn} ${cfg.enabled ? "powerOn" : "powerOff"}`;
    powerBtn.setAttribute("aria-pressed", cfg.enabled ? "true" : "false");
    powerBtn.textContent = cfg.enabled
      ? (cfg.lang === "en" ? "● ON" : "● ĐANG BẬT")
      : (cfg.lang === "en" ? "○ OFF" : "○ ĐANG TẮT");
    recalcBtn.textContent = `↻ ${T().btnReanalyze}`;
    swapTurnBtn.textContent = `⇄ ${T().btnSwapTurn}`;
    resetBtn.textContent = `⚡ ${T().btnReset}`;
    updateBtn.disabled = updateCheckInProgress;
    updateBtn.textContent = updateAvailableVersion
      ? `↓ ${T().btnInstallUpdate(updateAvailableVersion)}`
      : `↻ ${updateCheckInProgress ? T().updateChecking : T().btnCheckUpdates}`;
    updateStatus.textContent = updateAvailableVersion
      ? T().updateAvailable(updateAvailableVersion)
      : updateCheckInProgress ? T().updateChecking
        : updateCheckFailed ? T().updateError
          : updateCheckComplete ? T().updateCurrent(SCRIPT_VERSION)
            : T().updateInitial;
    fab.classList.toggle("off", !cfg.enabled);

    balWrap.style.display = cfg.showBalance && balanceBarReady && !openingBookActive ? "flex" : "none";
    const activeCoach = cfg.coachMode && cfg.enabled;
    coachFloat.style.display = activeCoach ? "flex" : "none";

    syncFns.forEach(fn => fn());
  }
  syncUI();

  function checkForUpdates() {
    if (updateCheckInProgress) return;
    if (typeof GM_xmlhttpRequest !== "function") {
      updateCheckFailed = true;
      syncUI();
      return;
    }
    updateCheckInProgress = true;
    updateCheckFailed = false;
    updateCheckComplete = false;
    updateAvailableVersion = null;
    syncUI();

    const finishCheck = (version) => {
      updateCheckInProgress = false;
      updateCheckComplete = version !== null;
      updateCheckFailed = version === null;
      if (version && compareVersions(version, SCRIPT_VERSION) > 0) {
        updateAvailableVersion = version;
      }
      syncUI();
    };
    try {
      GM_xmlhttpRequest({
        method: "GET",
        url: `${UPDATE_CHECK_URL}&_=${Date.now()}`,
        headers: {
          "Accept": "application/vnd.github.raw+json",
          "Cache-Control": "no-cache",
          "Pragma": "no-cache"
        },
        timeout: 15000,
        onload: (response) => {
          if (response.status < 200 || response.status >= 300) {
            finishCheck(null);
            return;
          }
          const match = String(response.responseText || "").match(/^\s*\/\/\s*@version\s+([0-9]+(?:\.[0-9]+)*)\s*$/m);
          finishCheck(match ? match[1] : null);
        },
        onerror: () => finishCheck(null),
        ontimeout: () => finishCheck(null),
        onabort: () => finishCheck(null)
      });
    } catch (_) {
      finishCheck(null);
    }
  }

  function compareVersions(left, right) {
    const leftParts = left.split(".");
    const rightParts = right.split(".");
    const length = Math.max(leftParts.length, rightParts.length);
    for (let i = 0; i < length; i++) {
      const leftPart = (leftParts[i] || "0").replace(/^0+(?=\d)/, "");
      const rightPart = (rightParts[i] || "0").replace(/^0+(?=\d)/, "");
      if (leftPart.length !== rightPart.length) return leftPart.length > rightPart.length ? 1 : -1;
      if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
    }
    return 0;
  }

  let lastTurnTag = "";
  function setStatus(text) { const t = text + (lastTurnTag ? ` · ${lastTurnTag}` : ""); if (statusBox.textContent !== t) statusBox.textContent = t; }

  function updateBalanceBar(myWinPct, isWhiteSide) {
    if (openingBookActive) {
      balWrap.style.display = "none";
      return;
    }
    const whitePct = isWhiteSide ? myWinPct : (100 - myWinPct);
    const blackPct = 100 - whitePct;
    balanceBarReady = true;
    balWrap.style.display = cfg.showBalance ? "flex" : "none";
    balWhiteBar.style.width = `${whitePct}%`;
    balWhiteTxt.textContent = T().whitePct(whitePct);
    balBlackTxt.textContent = T().blackPct(blackPct);
    if (whitePct >= 56) {
      balSideTxt.textContent = T().whiteBetter;
      balSideTxt.style.color = "#5BB97A";
    } else if (blackPct >= 56) {
      balSideTxt.textContent = T().blackBetter;
      balSideTxt.style.color = "#E8C979";
    } else {
      balSideTxt.textContent = T().balanced;
      balSideTxt.style.color = "#B9A27A";
    }
  }

  function updateCoachCard(boardGrid, move, isWhiteSide, isWaitingTurn, oppPredictions = null, bookMoves = null) {
    if (!cfg.coachMode || !cfg.enabled) {
      coachFloat.style.display = "none";
      return;
    }
    coachFloat.style.display = "flex";
    if (isWaitingTurn) {
      const isVi = cfg.lang !== "en";
      const lastMv = (Array.isArray(boardState.moveHistory) && boardState.moveHistory.length > 0)
        ? boardState.moveHistory[boardState.moveHistory.length - 1]
        : null;
      const lastStr = lastMv
        ? (isVi ? `Nước vừa đi: ${lastMv.from} → ${lastMv.to}` : `Last move: ${lastMv.from} → ${lastMv.to}`)
        : T().coachWaitTitle;
      coachDot.style.background = "#D98E2B";
      coachDot.style.boxShadow = "0 0 6px #D98E2B";
      coachTitle.textContent = lastStr;
      if (Array.isArray(oppPredictions) && oppPredictions.length > 0) {
        const openingNames = openingBookActive ? getOpeningPhaseNames(oppPredictions) : [];
        coachBody.textContent = openingBookActive
        ? (openingBookPlyCount >= 6
            ? (isVi ? "Các biến khai cuộc:" : "Opening variations:")
            : `${isVi ? "Khai cuộc:" : "Opening:"} ${openingNames[0] || ""}`)
          : isVi ? "Dự đoán các nước đáp trả tiếp theo của đối thủ:"
            : "Predicted next moves for opponent:";
        if (openingBookActive) {
          coachList.replaceChildren(...openingNames.slice(0, 3).map((name) => {
            const item = document.createElement("li");
            item.textContent = name;
            return item;
          }));
          return;
        }
        const reviewText = getMoveReviewText(lastMoveReview);
        const reviewItem = reviewText ? `<li>${reviewText}</li>` : "";
        coachList.innerHTML = reviewItem + oppPredictions.slice(0, 3).map((pm, idx) => {
          const replyHint = (pm.pvLine && pm.pvLine.length >= 2)
            ? (isVi ? ` → Bạn đáp trả: ${pm.pvLine[1].slice(0, 2)}→${pm.pvLine[1].slice(2, 4)}` : ` → Your reply: ${pm.pvLine[1].slice(0, 2)}→${pm.pvLine[1].slice(2, 4)}`)
            : "";
          return `<li><b>#${idx + 1} ${pm.from} → ${pm.to}</b> (${pm.scoreText})${replyHint}</li>`;
        }).join("");
      } else {
        coachBody.textContent = T().coachWaitBody;
        const reviewText = getMoveReviewText(lastMoveReview);
        coachList.innerHTML = reviewText ? `<li>${reviewText}</li>` : "";
      }
      return;
    }
    if (!move) {
      coachDot.style.background = "#A63A3A";
      coachDot.style.boxShadow = "0 0 6px #A63A3A";
      coachTitle.textContent = T().coachWarnTitle;
      coachBody.textContent = T().coachWarnBody;
      coachList.innerHTML = `<li>${T().coachWarnTip}</li>`;
      return;
    }
    if (move.isDesperate) {
      coachDot.style.background = "#D98E2B";
      coachDot.style.boxShadow = "0 0 6px #D98E2B";
    } else {
      coachDot.style.background = "#3F8F5A";
      coachDot.style.boxShadow = "0 0 6px #5BB97A";
    }
    const isVi = cfg.lang !== "en";
    const openingName = openingBookActive
      ? getOpeningPhaseLabel(move.openingName)
      : move.openingName;
    const prefix = openingName
      ? (openingBookActive && openingBookPlyCount >= 6
        ? (isVi ? "Biến:" : "Variation:")
        : (isVi ? "Khai cuộc:" : "Opening:"))
      : (move.isMateWin ? T().coachMatePrefix : (move.isDesperate ? T().coachSurvivePrefix : T().coachBestPrefix));
    coachTitle.textContent = openingName
      ? `${prefix} ${openingName} (${move.from} → ${move.to})`
      : `${prefix} ${move.from} → ${move.to} (${move.scoreText})`;
    if (openingBookActive && Array.isArray(bookMoves)) {
      coachBody.textContent = openingBookPlyCount >= 6
        ? (isVi ? "Các biến thể trong sách khai cuộc:" : "Book opening variations:")
        : (isVi ? "Các khai cuộc trong sách:" : "Book openings:");
      coachList.replaceChildren(...getOpeningPhaseNames(bookMoves).map((name) => {
        const item = document.createElement("li");
        item.textContent = name;
        return item;
      }));
      return;
    }
    const info = buildCoachExplanation(boardGrid, move, isWhiteSide);
    const posOpeningName = openingBookActive
      ? getOpeningPhaseLabel(move.posOpeningName)
      : move.posOpeningName;
    const posBadge = posOpeningName ? (isVi ? ` [Thế cờ: ${posOpeningName}]` : ` [Position: ${posOpeningName}]`) : "";
    coachBody.textContent = `${T().coachTurnPrefix} ${info.headline}.${posBadge}`;
    const reasons = move.isDesperate ? info.reasons.concat([T().coachWarnTip]) : info.reasons;
    const reviewText = getMoveReviewText(lastMoveReview);
    coachList.innerHTML = (reviewText ? `<li>${reviewText}</li>` : "") + reasons.map(r => `<li>${r}</li>`).join("");
  }

  function getMoveReviewText(review) {
    if (!review) return "";
    const move = `${review.move.from}→${review.move.to}`;
    if (review.status === "pending") return T().moveReviewPending(move);
    if (review.status === "check") return cfg.lang !== "en" ? `Nước ${move}: CHIẾU VUA.` : `${move}: CHECK.`;
    if (review.status === "checkmate") return cfg.lang !== "en" ? `Nước ${move}: CHIẾU HẾT!` : `${move}: CHECKMATE!`;
    if (review.status !== "rated") return T().moveReviewUnavailable(move);
    return T().moveReviewResult(move, T().moveGrades[review.grade], review.lossPct, review.accuracy);
  }

  function classifyMoveReview(expectedWinPct, actualWinPct, isBestMove, secondBestWinPct) {
    const loss = Math.max(0, expectedWinPct - actualWinPct);
    let grade;
    if (isBestMove && secondBestWinPct !== null && expectedWinPct < 98 && expectedWinPct - secondBestWinPct >= 15) {
      grade = "great";
    } else if (isBestMove) {
      grade = "best";
    } else if (loss <= 2) {
      grade = "excellent";
    } else if (loss <= 5) {
      grade = "good";
    } else if (expectedWinPct >= 65 && actualWinPct <= 45) {
      grade = "blunder";
    } else if (loss <= 8) {
      grade = "inaccuracy";
    } else if (loss <= 16) {
      grade = "mistake";
    } else {
      grade = "blunder";
    }
    const accuracy = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
    return { grade, lossPct: Math.round(loss), accuracy: Math.round(accuracy) };
  }

  function finishMoveReview(place, playerWhite, sideWhite, scoredMoves) {
    const review = pendingMoveReview;
    if (!review || review.afterPlace !== place || review.playerWhite !== playerWhite ||
        sideWhite === playerWhite) return;
    if (scoredMoves.length === 0 && review.isCheck) {
      lastMoveReview = { status: "checkmate", move: review.move, playerWhite: review.playerWhite };
      reviewArrow = { from: review.move.from, to: review.move.to, grade: "checkmate" };
      pendingMoveReview = null;
      return;
    }
    if (scoredMoves.length > 0) {
      const actualWinPct = 100 - scoredMoves[0].winPct;
      const isBestMove = review.move.from === review.bestMove.from &&
        review.move.to === review.bestMove.to &&
        (review.move.promo || "") === (review.bestMove.promo || "");
      const rating = classifyMoveReview(review.bestWinPct, actualWinPct, isBestMove, review.secondBestWinPct);
      lastMoveReview = {
        status: "rated",
        move: review.move,
        playerWhite: review.playerWhite,
        ...rating
      };
      // Mark the actual played move when it caused a meaningful evaluation drop.
      reviewArrow = ["inaccuracy", "mistake", "blunder"].includes(rating.grade)
        ? { from: review.move.from, to: review.move.to, grade: rating.grade }
        : (review.isCheck ? { from: review.move.from, to: review.move.to, grade: "check" } : null);
    } else {
      lastMoveReview = {
        status: "unavailable",
        move: review.move,
        playerWhite: review.playerWhite
      };
      reviewArrow = review.isCheck
        ? { from: review.move.from, to: review.move.to, grade: "check" }
        : null;
    }
    pendingMoveReview = null;
  }

  function revokeEngineBlobs() {
    if (sfBlobUrl) { try { URL.revokeObjectURL(sfBlobUrl); } catch (e) {} sfBlobUrl = null; }
    if (sfWasmBlobUrl) { try { URL.revokeObjectURL(sfWasmBlobUrl); } catch (e) {} sfWasmBlobUrl = null; }
    extraEngineBlobUrls.forEach(url => { try { URL.revokeObjectURL(url); } catch (e) {} });
    extraEngineBlobUrls = [];
  }

  function stopEngineLoadTimer() {
    if (engineLoadTimer) { clearTimeout(engineLoadTimer); engineLoadTimer = 0; }
  }

  function stopEngineWorker() {
    if (sf) { try { if (typeof sf.terminate === "function") sf.terminate(); } catch (e) {} sf = null; }
  }

  function fallbackEngine(token, failedId, reason) {
    if (token !== engineLoadToken) return;
    stopEngineLoadTimer();
    stopEngineWorker();
    revokeEngineBlobs();
    ready = false;
    engineBusy = false;
    job = null;
    queuedRun = null;
    bestMoves = [];
    threat = null;
    lastKey = "";
    engineOptions = Object.create(null);
    renderUciOptions();
    draw();
    const nextId = ENGINES[failedId] && ENGINES[failedId].fallback;
    if (nextId && ENGINES[nextId]) {
      cfg.engineId = nextId;
      save();
      syncUI();
      setStatus(`${ENGINES[failedId].label} lỗi (${reason}), đang chuyển sang ${ENGINES[nextId].label}...`);
      loadEngine(token, nextId);
    } else {
      setStatus(`Không khởi động được ${ENGINES[failedId].label}: ${reason}`);
    }
  }

  function spawnEngineWorker(token, engineId, jsText, wasmData) {
    if (token !== engineLoadToken) return;
    try {
      revokeEngineBlobs();
      sfBlobUrl = URL.createObjectURL(new Blob([jsText], { type: "application/javascript" }));
      let workerUrl = sfBlobUrl;
      if (wasmData) {
        sfWasmBlobUrl = URL.createObjectURL(new Blob([wasmData], { type: "application/wasm" }));
        workerUrl = sfBlobUrl + "#" + encodeURIComponent(sfWasmBlobUrl);
      }
      sf = new Worker(workerUrl);
      sf.onmessage = onEngine;
      sf.onerror = (e) => {
        if (token !== engineLoadToken) return;
        const detail = e && e.message ? e.message : "Worker bị chặn hoặc không khởi động được";
        fallbackEngine(token, engineId, detail);
      };
      sf.onmessageerror = () => {
        if (token !== engineLoadToken) return;
        fallbackEngine(token, engineId, "Worker không giải mã được dữ liệu phản hồi");
      };
      setStatus(`${ENGINES[engineId].label} · Worker đã chạy, đang chờ UCI handshake...`);
      sf.postMessage("uci");
    } catch (e) {
      fallbackEngine(token, engineId, e && e.message ? e.message : "không tạo được Worker");
    }
  }

  const ENGINE_DB_NAME = "hmd_chess_engine_db_v1";
  const ENGINE_STORE = "assets";
  const engineCache = Object.create(null);
  const engineInflight = Object.create(null);

  function openEngineDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("No IndexedDB"));
      const req = indexedDB.open(ENGINE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ENGINE_STORE)) {
          db.createObjectStore(ENGINE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open error"));
    });
  }

  async function readEngineFromDB(engineId) {
    try {
      const db = await openEngineDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(ENGINE_STORE, "readonly");
        const store = tx.objectStore(ENGINE_STORE);
        const getReq = store.get(engineId);
        getReq.onsuccess = () => {
          const val = getReq.result;
          if (val && typeof val.jsText === "string" && val.jsText.length >= 10000) resolve(val);
          else resolve(null);
        };
        getReq.onerror = () => resolve(null);
      });
    } catch (e) {
      return null;
    }
  }

  async function writeEngineToDB(engineId, data) {
    try {
      const db = await openEngineDB();
      const tx = db.transaction(ENGINE_STORE, "readwrite");
      tx.objectStore(ENGINE_STORE).put(data, engineId);
    } catch (e) {}
  }

  async function readCustomAssetDB(key) {
    try {
      const db = await openEngineDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(ENGINE_STORE, "readonly");
        const req = tx.objectStore(ENGINE_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (e) { return null; }
  }

  async function writeCustomAssetDB(key, value) {
    const db = await openEngineDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(ENGINE_STORE, "readwrite");
      tx.objectStore(ENGINE_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Không lưu được engine vào IndexedDB"));
    });
  }

  async function refreshMaiaDownloadButtons() {
    const [maia5, maia23] = await Promise.all([
      readCustomAssetDB("maia:maia5:model"),
      readCustomAssetDB("maia:maia23:model")
    ]);
    maiaModelInstalled.maia5 = !!(maia5 && maia5.modelBuffer);
    maiaModelInstalled.maia23 = !!(maia23 && maia23.modelBuffer);
    maia5DownloadBtn.textContent = maiaModelInstalled.maia5 ? T().maiaDownloaded("5M") : T().downloadMaia5;
    maia23DownloadBtn.textContent = maiaModelInstalled.maia23 ? T().maiaDownloaded("23M") : T().downloadMaia23;
  }

  function fetchEngineAssetWithFallback(url, responseType, onSuccess, onFailure) {
    let settled = false;
    const doneOk = (res) => { if (!settled) { settled = true; onSuccess(res); } };
    const doneErr = (err) => { if (!settled) { settled = true; onFailure(err); } };
    const watchdog = setTimeout(() => doneErr(new Error("Quá thời gian tải file")), 22000);
    const tryFetch = () => {
      if (typeof fetch !== "function") {
        clearTimeout(watchdog);
        doneErr(new Error("Không thể tải tài nguyên engine"));
        return;
      }
      fetch(url, { mode: "cors", cache: "force-cache" })
        .then(async (resp) => {
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          if (responseType === "arraybuffer") return { response: await resp.arrayBuffer() };
          return { responseText: await resp.text() };
        })
        .then((data) => { clearTimeout(watchdog); doneOk(data); })
        .catch((err) => { clearTimeout(watchdog); doneErr(err || new Error("Fetch error")); });
    };
    try {
      if (typeof GM_xmlhttpRequest === "function") {
        GM_xmlhttpRequest({
          method: "GET", url, responseType, timeout: 18000,
          onload: (r) => {
            if (r.status >= 200 && r.status < 300) { clearTimeout(watchdog); doneOk(r); }
            else tryFetch();
          },
          onerror: () => tryFetch(),
          ontimeout: () => tryFetch()
        });
      } else {
        tryFetch();
      }
    } catch (e) {
      tryFetch();
    }
  }

  function getCachedEngineAssets(engineId, engine, onSuccess, onFailure) {
    if (engineCache[engineId]) { onSuccess(engineCache[engineId], "ram"); return; }
    if (engineInflight[engineId]) { engineInflight[engineId].push({ onSuccess, onFailure }); return; }
    engineInflight[engineId] = [{ onSuccess, onFailure }];
    const finishOk = (assets, source = "net") => {
      if (engineId === cfg.engineId) engineCache[engineId] = assets;
      if (source === "net") writeEngineToDB(engineId, assets);
      const waiters = engineInflight[engineId] || [];
      delete engineInflight[engineId];
      waiters.forEach(w => w.onSuccess(assets, source));
    };
    const finishErr = (err) => {
      const waiters = engineInflight[engineId] || [];
      delete engineInflight[engineId];
      waiters.forEach(w => w.onFailure(err));
    };
    readEngineFromDB(engineId).then((dbAssets) => {
      if (dbAssets && (!engine.wasm || (dbAssets.wasmData && dbAssets.wasmData.byteLength >= 100000))) {
        finishOk(dbAssets, "db");
        return;
      }
      if (!engine.wasm) {
        if (engineId === cfg.engineId) setStatus(`${engine.label} · chưa có cache, đang tải JavaScript...`);
        fetchEngineAssetWithFallback(engine.js, "text", (r) => {
          const jsText = r.responseText || "";
          if (jsText.length < 10000 || /<!doctype html/i.test(jsText.slice(0, 500))) { finishErr(new Error("file JavaScript không hợp lệ")); return; }
          finishOk({ jsText, wasmData: null }, "net");
        }, finishErr);
        return;
      }
      if (typeof WebAssembly !== "object") { finishErr(new Error("trình duyệt không hỗ trợ WebAssembly")); return; }
      if (engineId === cfg.engineId) setStatus(`${engine.label} · chưa có cache, đang tải WebAssembly...`);
      fetchEngineAssetWithFallback(engine.wasm, "arraybuffer", (wr) => {
        const wasmData = wr.response;
        if (!wasmData || !wasmData.byteLength || wasmData.byteLength < 100000) { finishErr(new Error("file WASM không hợp lệ")); return; }
        if (engineId === cfg.engineId) setStatus(`${engine.label} · WebAssembly đã tải, đang tải JavaScript...`);
        fetchEngineAssetWithFallback(engine.js, "text", (jr) => {
          const jsText = jr.responseText || "";
          if (jsText.length < 10000 || /<!doctype html/i.test(jsText.slice(0, 500))) { finishErr(new Error("file JavaScript không hợp lệ")); return; }
          finishOk({ jsText, wasmData }, "net");
        }, finishErr);
      }, finishErr);
    });
  }

  const ORT_VERSION = "1.20.1";
  const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
  let ortRuntimeCache = null;

  async function loadOrtRuntime(onSuccess, onFailure) {
    if (ortRuntimeCache) { onSuccess(ortRuntimeCache); return; }
    const cached = await readCustomAssetDB("maia:ort-runtime");
    if (cached && cached.jsText && cached.mjsText && cached.wasmData) {
      ortRuntimeCache = cached;
      onSuccess(cached);
      return;
    }
    fetchEngineAssetWithFallback(ORT_BASE + "ort.wasm.min.js", "text", (jsResult) => {
      fetchEngineAssetWithFallback(ORT_BASE + "ort-wasm-simd-threaded.mjs", "text", (mjsResult) => {
        fetchEngineAssetWithFallback(ORT_BASE + "ort-wasm-simd-threaded.wasm", "arraybuffer", (wasmResult) => {
          const assets = {
            jsText: jsResult.responseText || "",
            mjsText: mjsResult.responseText || "",
            wasmData: wasmResult.response
          };
          if (!assets.jsText || !assets.mjsText || !assets.wasmData) { onFailure(new Error("Bộ chạy ONNX không hợp lệ")); return; }
          writeCustomAssetDB("maia:ort-runtime", assets).then(() => {
            ortRuntimeCache = assets;
            onSuccess(assets);
          }, onFailure);
        }, onFailure);
      }, onFailure);
    }, onFailure);
  }

  async function loadMaiaModel(engineId, onSuccess, onFailure) {
    const engine = ENGINES[engineId];
    if (!engine || engine.kind !== "maia") { onFailure(new Error("Maia không hợp lệ")); return; }
    const cached = await readCustomAssetDB(`maia:${engineId}:model`);
    if (cached && cached.modelBuffer) { onSuccess(cached.modelBuffer); return; }
    fetchEngineAssetWithFallback(engine.modelUrl, "arraybuffer", (result) => {
      const modelBuffer = result.response;
      if (!modelBuffer || modelBuffer.byteLength < 1000000) { onFailure(new Error("Mô hình Maia tải về không hợp lệ")); return; }
      writeCustomAssetDB(`maia:${engineId}:model`, { modelBuffer }).then(() => onSuccess(modelBuffer), onFailure);
    }, onFailure);
  }

  async function confirmMaiaDownload(engineId) {
    const modelCache = await readCustomAssetDB(`maia:${engineId}:model`);
    const runtimeCache = await readCustomAssetDB("maia:ort-runtime");
    if (modelCache && modelCache.modelBuffer && runtimeCache && runtimeCache.jsText && runtimeCache.mjsText && runtimeCache.wasmData) return true;
    const model = ENGINES[engineId];
    const modelMb = model ? Math.round(model.size / 1048576) : 0;
    const runtimeMissing = !(runtimeCache && runtimeCache.jsText && runtimeCache.mjsText && runtimeCache.wasmData);
    return window.confirm(
      T().maiaConfirm(engineId === "maia23" ? "23M" : "5M", modelMb, runtimeMissing)
    );
  }

  function prepareMaiaEngine(token, engineId, hybrid = false) {
    confirmMaiaDownload(engineId).then((allowed) => {
      if (token !== engineLoadToken) return;
      if (!allowed) {
        cfg.engineId = "sf19";
        save();
        syncUI();
        setStatus(T().maiaEngineCancelled);
        loadEngine(token, "sf19");
        return;
      }
      setStatus(T().maiaRuntimeLoading(getEngineLabel(engineId)));
      loadOrtRuntime((runtime) => {
        if (token !== engineLoadToken) return;
        setStatus(T().maiaModelLoading(getEngineLabel(engineId)));
        loadMaiaModel(engineId, (modelBuffer) => {
          if (token !== engineLoadToken) return;
          refreshMaiaDownloadButtons();
          if (!hybrid) {
            spawnMaiaWorker(token, engineId, modelBuffer, runtime);
            return;
          }
          const stockfishId = ENGINES[cfg.hybridStockfish] && ENGINES[cfg.hybridStockfish].wasm
            ? cfg.hybridStockfish : "sf19";
          setStatus(`Đang tải/đọc ${ENGINES[stockfishId].label} cho chế độ kết hợp...`);
          getCachedEngineAssets(stockfishId, ENGINES[stockfishId], (assets) => {
            if (token !== engineLoadToken) return;
            spawnHybridWorker(token, engineId, modelBuffer, runtime, stockfishId, assets);
          }, (error) => fallbackEngine(token, "hybrid", error && error.message ? error.message : "không tải được Stockfish cho Hybrid"));
        }, (error) => fallbackEngine(token, hybrid ? "hybrid" : engineId, error && error.message ? error.message : "không tải được model Maia"));
      }, (error) => fallbackEngine(token, hybrid ? "hybrid" : engineId, error && error.message ? error.message : "không tải được ONNX Runtime"));
    }).catch((error) => fallbackEngine(token, hybrid ? "hybrid" : engineId, error && error.message ? error.message : "không kiểm tra được quyền tải Maia"));
  }

  async function downloadMaiaEngine(engineId) {
    const button = engineId === "maia23" ? maia23DownloadBtn : maia5DownloadBtn;
    button.disabled = true;
    try {
      const allowed = await confirmMaiaDownload(engineId);
      if (!allowed) {
        setStatus(T().maiaDownloadCancelled);
        return;
      }
      const label = engineId === "maia23" ? "Maia-3 23M" : "Maia-3 5M";
      setStatus(T().maiaRuntimeLoading(label));
      await new Promise((resolve, reject) => loadOrtRuntime(resolve, reject));
      setStatus(T().maiaModelLoading(label));
      await new Promise((resolve, reject) => loadMaiaModel(engineId, resolve, reject));
      setStatus(T().maiaDownloadReady(label));
    } catch (error) {
      setStatus(T().maiaDownloadFailed(
        engineId === "maia23" ? "Maia-3 23M" : "Maia-3 5M",
        error && error.message ? error.message : error
      ));
    } finally {
      button.disabled = false;
      refreshMaiaDownloadButtons();
    }
  }

  function maiaWorkerBody() {
    return [
      "(function(){",
      "var files='abcdefgh', moves=[], moveIndex=Object.create(null);",
      "(function(){for(var r1=0;r1<8;r1++)for(var f1=0;f1<8;f1++){var a=files[f1]+(r1+1);for(var r2=0;r2<8;r2++)for(var f2=0;f2<8;f2++){var b=files[f2]+(r2+1),u=a+b;moveIndex[u]=moves.length;moves.push(u);}}",
      "for(var f1=0;f1<8;f1++)for(var f2=0;f2<8;f2++)for(var p=0;p<4;p++){var pr=['q','r','b','n'],u=files[f1]+'7'+files[f2]+'8'+pr[p];moveIndex[u]=moves.length;moves.push(u);}})();",
      "function own(p,w){return p?(w?(p===p.toUpperCase()):(p===p.toLowerCase())):false;}",
      "var dr=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]], kn=[[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];",
      "function mirrorMove(u){return u[0]+(9-(+u[1]))+u[2]+(9-(+u[3]))+u.slice(4)}",
      "function parse(fen){var p=fen.split(/\s+/),rows=p[0].split('/'),g=[],r,c,i,ch,z;for(r=0;r<8;r++){var row=[];for(i=0;i<rows[r].length;i++){ch=rows[r][i];if(ch>='1'&&ch<='8'){z=+ch;while(z--)row.push('')}else row.push(ch)}g.push(row)}var cs=p[2]||'-',ep=p[3]&&p[3]!=='-'?{r:8-(+p[3][1]),c:files.indexOf(p[3][0])}:null;return{g:g,wtm:p[1]!=='b',cast:{K:cs.indexOf('K')>=0,Q:cs.indexOf('Q')>=0,k:cs.indexOf('k')>=0,q:cs.indexOf('q')>=0},ep:ep}}",
      "function clone(g){return g.map(function(row){return row.slice()})}",
      "function att(g,r,c,byW){var pr=byW?1:-1,p=byW?'P':'p',n=byW?'N':'n',b=byW?'B':'b',rk=byW?'R':'r',q=byW?'Q':'q',k=byW?'K':'k',i,rr,cc,x;if(r+pr>=0&&r+pr<8){if(c>0&&g[r+pr][c-1]===p)return true;if(c<7&&g[r+pr][c+1]===p)return true}for(i=0;i<8;i++){rr=r+kn[i][0];cc=c+kn[i][1];if(rr>=0&&rr<8&&cc>=0&&cc<8&&g[rr][cc]===n)return true}for(i=0;i<8;i++){rr=r+dr[i][0];cc=c+dr[i][1];while(rr>=0&&rr<8&&cc>=0&&cc<8){x=g[rr][cc];if(x){if(i<4?(x===rk||x===q):(x===b||x===q))return true;if(x===k)return true;break}rr+=dr[i][0];cc+=dr[i][1]}}return false}",
      "function inCheck(g,w){for(var r=0;r<8;r++)for(var c=0;c<8;c++)if(g[r][c]===(w?'K':'k'))return att(g,r,c,!w);return false}",
      "function legal(fen){",
      "  var st=parse(fen),g=st.g,w=st.wtm,out=[],r,c,p,lp,i,rr,cc,x,d;",
      "  function add(fr,fc,tr,tc,pr,fl){var ng=clone(g),piece=ng[fr][fc];ng[fr][fc]='';if(fl==='ep')ng[fr][tc]='';ng[tr][tc]=pr?(w?pr.toUpperCase():pr):piece;if(fl==='oo'){ng[fr][5]=ng[fr][7];ng[fr][7]=''}if(fl==='ooo'){ng[fr][3]=ng[fr][0];ng[fr][0]=''}if(!inCheck(ng,w))out.push(files[fc]+(8-fr)+files[tc]+(8-tr)+(pr||''))}",
      "  function addP(fr,fc,tr,tc,fl){if(tr===0||tr===7){var a=['q','r','b','n'];for(var j=0;j<4;j++)add(fr,fc,tr,tc,a[j],fl)}else add(fr,fc,tr,tc,'',fl)}",
      "  for(r=0;r<8;r++)for(c=0;c<8;c++){p=g[r][c];if(!p||!own(p,w))continue;lp=p.toLowerCase();",
      "    if(lp==='p'){d=w?-1:1;rr=r+d;if(rr>=0&&rr<8){if(!g[rr][c]){addP(r,c,rr,c,'');if(r===(w?6:1)&&!g[r+2*d][c])add(r,c,r+2*d,c,'','dp')}for(i=-1;i<=1;i+=2){cc=c+i;if(cc<0||cc>7)continue;x=g[rr][cc];if(x&&!own(x,w))addP(r,c,rr,cc,'');else if(!x&&st.ep&&st.ep.r===rr&&st.ep.c===cc)add(r,c,rr,cc,'','ep')}}}",
      "    else if(lp==='n'){for(i=0;i<8;i++){rr=r+kn[i][0];cc=c+kn[i][1];if(rr<0||rr>7||cc<0||cc>7)continue;x=g[rr][cc];if(!x||!own(x,w))add(r,c,rr,cc)}}",
      "    else{var fm=lp==='b'?4:0,to=lp==='r'?4:8;for(i=fm;i<to;i++){rr=r+dr[i][0];cc=c+dr[i][1];while(rr>=0&&rr<8&&cc>=0&&cc<8){x=g[rr][cc];if(x){if(!own(x,w))add(r,c,rr,cc);break}add(r,c,rr,cc);if(lp==='k')break;rr+=dr[i][0];cc+=dr[i][1]}}",
      "      if(lp==='k'&&r===(w?7:0)&&c===4&&!inCheck(g,w)){var rk=w?'R':'r';if((w?st.cast.K:st.cast.k)&&!g[r][5]&&!g[r][6]&&g[r][7]===rk&&!att(g,r,5,!w)&&!att(g,r,6,!w))add(r,4,r,6,'','oo');if((w?st.cast.Q:st.cast.q)&&!g[r][3]&&!g[r][2]&&!g[r][1]&&g[r][0]===rk&&!att(g,r,3,!w)&&!att(g,r,2,!w))add(r,4,r,2,'','ooo')}",
      "    }",
      "  }",
      "  return out;",
      "}",
      "function tokenize(fen){var p=fen.split(/\s+/),rows=p[0].split('/'),b=p[1]==='b',t=new Float32Array(768),pm={p:0,n:1,b:2,r:3,q:4,k:5},r,c,i,ch,row,lp,isB,sq,idx;for(r=0;r<8;r++){c=0;row=rows[r];for(i=0;i<row.length;i++){ch=row[i];if(ch>='1'&&ch<='8'){c+=+ch}else{lp=ch.toLowerCase();isB=(ch===lp);sq=(b?r:(7-r))*8+c;idx=pm[lp]+((b?!isB:isB)?6:0);t[sq*12+idx]=1;c++}}}return t}",
      "var sessionP=null,fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',modelName='Maia-3',uciElo=1500,limit=false,multiPV=1,chain=Promise.resolve();",
      "function handle(line){if(line&&typeof line==='object'&&line.type==='init'){modelName=line.name||'Maia-3';ort.env.wasm.numThreads=(self.crossOriginIsolated?Math.min(2,self.navigator.hardwareConcurrency||2):1);ort.env.wasm.wasmPaths={mjs:line.mjsUrl,wasm:line.wasmUrl};sessionP=ort.InferenceSession.create(new Uint8Array(line.modelBuf),{graphOptimizationLevel:'basic',executionProviders:['wasm']});return sessionP.then(function(){},function(e){throw e});}line=String(line||'').trim();if(line==='uci'){postMessage('id name '+modelName);postMessage('option name UCI_Elo type spin default 1500 min 600 max 2600');postMessage('option name UCI_LimitStrength type check default false');postMessage('option name MultiPV type spin default 1 min 1 max 20');postMessage('uciok');return}if(line==='isready'){return(sessionP||Promise.reject('no session')).then(function(){postMessage('readyok')})}var m=line.match(/^setoption name (.+?) value (.+)$/);if(m){if(m[1]==='UCI_Elo')uciElo=Math.max(600,Math.min(2600,+m[2]||1500));else if(m[1]==='UCI_LimitStrength')limit=m[2]==='true';else if(m[1]==='MultiPV')multiPV=Math.max(1,Math.min(20,+m[2]||1));return}if(line.indexOf('position fen ')===0){fen=line.slice(13).trim();return}if(line.indexOf('go ')===0||line==='go'){return(sessionP||Promise.reject('no session')).then(function(sess){var lm=legal(fen);if(!lm.length){postMessage('bestmove (none)');return}var turnB=fen.split(/\s+/)[1]==='b',elo=limit?uciElo:2600,feeds={tokens:new ort.Tensor('float32',tokenize(fen),[1,64,12]),elo_self:new ort.Tensor('float32',new Float32Array([elo]),[1]),elo_oppo:new ort.Tensor('float32',new Float32Array([elo]),[1])};return sess.run(feeds).then(function(out){var lv=out.logits_value.data,mx=Math.max(lv[0],lv[1],lv[2]),a=Math.exp(lv[0]-mx),b=Math.exp(lv[1]-mx),c=Math.exp(lv[2]-mx),wp=(c+.5*b)/(a+b+c),cp=Math.round(400*Math.log10(Math.max(.0001,wp)/Math.max(.0001,1-wp))),lmv=out.logits_move.data,scored=[];for(var i=0;i<lm.length;i++){var u=lm[i],k=turnB?mirrorMove(u):u,idx=moveIndex[k];scored.push({uci:u,logit:idx!==undefined?lmv[idx]:-1e9})}scored.sort(function(x,y){return y.logit-x.logit});var top=scored[0].logit,n=Math.min(multiPV,scored.length);for(i=0;i<n;i++){var mvCp=i===0?cp:cp-Math.round(Math.max(0,top-scored[i].logit)*30);postMessage('info depth 1 multipv '+(i+1)+' score cp '+mvCp+' pv '+scored[i].uci)}postMessage('bestmove '+scored[0].uci)})})}}",
      "self.onmessage=function(e){chain=chain.then(function(){return handle(e.data)}).catch(function(err){postMessage('info string Maia error: '+(err&&err.message||err))})};",
      "})();"
    ].join("\n");
  }

  function spawnMaiaWorker(token, engineId, modelBuffer, runtime) {
    if (token !== engineLoadToken) return;
    try {
      revokeEngineBlobs();
      const mjsUrl = URL.createObjectURL(new Blob([runtime.mjsText], { type: "application/javascript" }));
      const wasmUrl = URL.createObjectURL(new Blob([runtime.wasmData], { type: "application/wasm" }));
      extraEngineBlobUrls.push(mjsUrl, wasmUrl);
      sfBlobUrl = URL.createObjectURL(new Blob([runtime.jsText + "\n;\n" + maiaWorkerBody()], { type: "application/javascript" }));
      sf = new Worker(sfBlobUrl);
      sf.onmessage = onEngine;
      sf.onerror = (e) => {
        if (token !== engineLoadToken) return;
        fallbackEngine(token, engineId, e && e.message ? e.message : "Maia worker bị chặn");
      };
      sf.onmessageerror = () => {
        if (token !== engineLoadToken) return;
        fallbackEngine(token, engineId, "Maia Worker không giải mã được dữ liệu phản hồi");
      };
      setStatus(`${ENGINES[engineId].label} · model đã tải, đang khởi động ONNX Worker...`);
      sf.postMessage({ type: "init", modelBuf: modelBuffer, mjsUrl, wasmUrl, name: ENGINES[engineId].label }, [modelBuffer]);
      sf.postMessage("uci");
    } catch (e) {
      fallbackEngine(token, engineId, e && e.message ? e.message : "không tạo được Maia worker");
    }
  }

  function spawnHybridWorker(token, maiaId, modelBuffer, runtime, stockfishId, stockfishAssets) {
    if (token !== engineLoadToken) return;
    try {
      const mjsUrl = URL.createObjectURL(new Blob([runtime.mjsText], { type: "application/javascript" }));
      const wasmUrl = URL.createObjectURL(new Blob([runtime.wasmData], { type: "application/wasm" }));
      const maiaUrl = URL.createObjectURL(new Blob([runtime.jsText + "\n;\n" + maiaWorkerBody()], { type: "application/javascript" }));
      const stockfishUrl = URL.createObjectURL(new Blob([stockfishAssets.jsText], { type: "application/javascript" }));
      extraEngineBlobUrls.push(mjsUrl, wasmUrl, maiaUrl, stockfishUrl);
      let stockfishWorkerUrl = stockfishUrl;
      if (stockfishAssets.wasmData) {
        const stockfishWasmUrl = URL.createObjectURL(new Blob([stockfishAssets.wasmData], { type: "application/wasm" }));
        extraEngineBlobUrls.push(stockfishWasmUrl);
        stockfishWorkerUrl = stockfishUrl + "#" + encodeURIComponent(stockfishWasmUrl);
      }
      const maiaWorker = new Worker(maiaUrl);
      const stockfishWorker = new Worker(stockfishWorkerUrl);
      let maiaUci = false, stockfishUci = false, maiaReady = false, stockfishReady = false;
      let phase = "idle", position = "", candidates = [], maiaPreference = Object.create(null);
      const stockfishScores = Object.create(null);
      const emit = (line) => onEngine({ data: line });
      const maiaElo = () => {
        const params = getEloParams();
        return params.limited ? params.uciElo : 2600;
      };
      const finishHybrid = (uci, infoLine = "") => {
        phase = "idle";
        if (infoLine) emit(infoLine.replace(/\s+multipv\s+\d+/, " multipv 1"));
        emit(`bestmove ${uci || "(none)"}`);
      };
      const startStockfishFilter = () => {
        if (!candidates.length) { finishHybrid("(none)"); return; }
        phase = "filter";
        Object.keys(stockfishScores).forEach(key => delete stockfishScores[key]);
        stockfishWorker.postMessage(`setoption name MultiPV value ${candidates.length}`);
        stockfishWorker.postMessage(position);
        stockfishWorker.postMessage(`go depth ${Math.max(4, Math.min(16, Number(cfg.hybridDepth) || 8))} searchmoves ${candidates.join(" ")}`);
      };
      const selectHybridMove = (fallbackMove) => {
        const scored = candidates.map(uci => ({ uci, score: stockfishScores[uci] }))
          .filter(item => item.score && Number.isFinite(item.score.value));
        if (!scored.length) return finishHybrid(fallbackMove);
        const bestScore = Math.max(...scored.map(item => item.score.value));
        const finalists = scored.filter(item => bestScore - item.score.value <= 180);
        finalists.sort((a, b) => (maiaPreference[b.uci] || 0) - (maiaPreference[a.uci] || 0));
        const selected = finalists[0] || scored[0];
        finishHybrid(selected.uci, selected.score.line);
      };
      maiaWorker.onerror = stockfishWorker.onerror = (error) => {
        if (token !== engineLoadToken) return;
        fallbackEngine(token, "hybrid", error && error.message ? error.message : "Hybrid Worker bị lỗi");
      };
      maiaWorker.onmessage = (event) => {
        if (token !== engineLoadToken) return;
        const line = String(event.data || "");
        if (/^info string Maia error/.test(line)) {
          fallbackEngine(token, "hybrid", line);
          return;
        }
        if (line.startsWith("option name ")) emit(line);
        else if (line === "uciok") {
          maiaUci = true;
          if (stockfishUci) emit("uciok");
        } else if (line === "readyok") {
          maiaReady = true;
          if (stockfishReady) emit("readyok");
        } else if (phase === "maia" && line.startsWith("info")) {
          const score = line.match(/ score cp (-?\d+)/);
          const move = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?)/);
          if (move) {
            if (!candidates.includes(move[1]) && candidates.length < Math.max(2, Math.min(10, Number(cfg.hybridCandidates) || 5))) {
              candidates.push(move[1]);
            }
            if (score) maiaPreference[move[1]] = Number(score[1]);
          }
        } else if (phase === "maia" && line.startsWith("bestmove")) {
          const bestMove = (line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/) || [])[1] || "";
          if (bestMove && !candidates.includes(bestMove)) candidates.unshift(bestMove);
          if (job && (job.kind === "threat" || job.kind === "opp_predict")) {
            finishHybrid(bestMove);
          } else {
            startStockfishFilter();
          }
        }
      };
      stockfishWorker.onmessage = (event) => {
        if (token !== engineLoadToken) return;
        const line = String(event.data || "");
        if (line.startsWith("option name ")) emit(line);
        else if (line === "uciok") {
          stockfishUci = true;
          if (maiaUci) emit("uciok");
        } else if (line === "readyok") {
          stockfishReady = true;
          if (maiaReady) emit("readyok");
        } else if (phase === "direct") {
          emit(line);
          if (line.startsWith("bestmove")) phase = "idle";
        } else if (phase === "filter" && line.startsWith("info") && !/ (lowerbound|upperbound)/.test(line)) {
          const score = line.match(/ score (cp|mate) (-?\d+)/);
          const move = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?)/);
          if (score && move) {
            const raw = Number(score[2]);
            const value = score[1] === "mate" ? (raw > 0 ? 30000 - raw : -30000 - raw) : raw;
            const depth = Number((line.match(/ depth (\d+)/) || [0, 0])[1]);
            const previous = stockfishScores[move[1]];
            if (!previous || depth >= previous.depth) stockfishScores[move[1]] = { value, depth, line };
          }
        } else if (phase === "filter" && line.startsWith("bestmove")) {
          const fallbackMove = candidates[0] || (line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/) || [])[1] || "";
          selectHybridMove(fallbackMove);
        }
      };
      sf = {
        postMessage(command) {
          const text = String(command || "").trim();
          if (text === "uci") { maiaWorker.postMessage("uci"); stockfishWorker.postMessage("uci"); return; }
          if (text === "isready") { maiaWorker.postMessage("isready"); stockfishWorker.postMessage("isready"); return; }
          if (text === "ucinewgame") { maiaWorker.postMessage("ucinewgame"); stockfishWorker.postMessage("ucinewgame"); return; }
          if (text.startsWith("setoption name ")) {
            maiaWorker.postMessage(text);
            stockfishWorker.postMessage(text);
            return;
          }
          if (text.startsWith("position ")) {
            position = text;
            maiaWorker.postMessage(text);
            stockfishWorker.postMessage(text);
            return;
          }
          if (text === "stop") {
            if (phase === "maia") {
              if (candidates[0]) { finishHybrid(candidates[0]); return; }
              maiaWorker.postMessage("stop");
            } else if (phase === "filter" || phase === "direct") stockfishWorker.postMessage("stop");
            return;
          }
          if (text.startsWith("go")) {
            const isDirect = !!(job && (job.kind === "threat" || job.kind === "opp_predict"));
            if (isDirect) {
              phase = "direct";
              stockfishWorker.postMessage("setoption name MultiPV value 1");
              stockfishWorker.postMessage(position);
              stockfishWorker.postMessage(text);
              return;
            }
            phase = "maia";
            candidates = [];
            maiaPreference = Object.create(null);
            const elo = maiaElo();
            maiaWorker.postMessage(`setoption name UCI_LimitStrength value true`);
            maiaWorker.postMessage(`setoption name UCI_Elo value ${elo}`);
            maiaWorker.postMessage(`setoption name MultiPV value ${Math.max(2, Math.min(10, Number(cfg.hybridCandidates) || 5))}`);
            maiaWorker.postMessage(position);
            maiaWorker.postMessage(`go movetime ${Math.max(300, Math.min(1200, Number(cfg.think) || 800))}`);
          }
        },
        terminate() { maiaWorker.terminate(); stockfishWorker.terminate(); }
      };
      maiaWorker.postMessage({
        type: "init", modelBuf: modelBuffer, mjsUrl, wasmUrl, name: ENGINES[maiaId].label
      }, [modelBuffer]);
      sf.postMessage("uci");
      setStatus(`Đang khởi động Hybrid: ${ENGINES[maiaId].label} + ${ENGINES[stockfishId].label}...`);
    } catch (error) {
      fallbackEngine(token, "hybrid", error && error.message ? error.message : "không khởi tạo được Hybrid");
    }
  }

  function loadEngine(token = ++engineLoadToken, engineId = cfg.engineId) {
    if (token !== engineLoadToken) return;
    const engine = ENGINES[engineId] || ENGINES.sf19;
    appliedEngineResources = { hashMb: null, threads: null };
    Object.keys(engineCache).forEach(id => {
      if (id !== engineId) delete engineCache[id];
    });
    if (engineId !== "maia5" && engineId !== "maia23") ortRuntimeCache = null;
    stopEngineLoadTimer();
    stopEngineWorker();
    revokeEngineBlobs();
    ready = false;
    engineOptions = Object.create(null);
    if (engine.kind === "maia" || engine.kind === "hybrid") {
      const maiaId = engine.kind === "hybrid"
        ? (ENGINES[cfg.hybridMaia] && ENGINES[cfg.hybridMaia].kind === "maia" ? cfg.hybridMaia : "maia5")
        : engineId;
      setStatus(`Đang kiểm tra model và bộ nhớ cục bộ cho ${engine.label}...`);
      engineLoadTimer = setTimeout(() => {
        if (token !== engineLoadToken || ready) return;
        fallbackEngine(token, engineId, "quá 180 giây khởi tạo engine nâng cao; kiểm tra quyền tải và WebAssembly");
      }, 180000);
      prepareMaiaEngine(token, maiaId, engine.kind === "hybrid");
      return;
    }
    const isCached = !!engineCache[engineId];
    setStatus(`${engine.label} · đang kiểm tra IndexedDB/cache...`);
    engineLoadTimer = setTimeout(() => {
      if (token !== engineLoadToken || ready) return;
      fallbackEngine(token, engineId, "quá 60 giây chờ UCI handshake; kiểm tra quyền tải, WebAssembly hoặc Worker");
    }, 60000);
    getCachedEngineAssets(
      engineId, engine,
      ({ jsText, wasmData }, source) => {
        if (token !== engineLoadToken) return;
        if (source === "db") setStatus(`${engine.label} · đã đọc từ IndexedDB, đang khởi động Worker...`);
        spawnEngineWorker(token, engineId, jsText, wasmData);
      },
      (err) => {
        if (token !== engineLoadToken) return;
        fallbackEngine(token, engineId, err && err.message ? err.message : "lỗi tải file");
      }
    );
  }

  function fastResetEngine() {
    const token = ++engineLoadToken;
    stopEngineLoadTimer();
    setStatus(T().stResetting);
    clearArrows();
    job = null; engineBusy = false; queuedRun = null; ready = false; engineOptions = Object.create(null);
    bestMoves = []; threat = null; cur = null; pendingThreatAfterBest = false;
    renderUciOptions();
    lastKey = ""; lastBoardRef = null; obsTarget = null;
    if (obs) { try { obs.disconnect(); } catch (e) {} obs = null; }
    turnOverride = null;
    setOpeningBookActive(false);
    openingBookHistoryValid = false;
    boardState = { castle: { K: 1, Q: 1, k: 1, q: 1 }, prev: null, prevGrid: null, moveHistory: [], lastMove: null, count: 0, pawns: "", half: 0 };
    aborted = false; save(); syncUI();
    loadEngine(token, cfg.engineId);
  }
  refreshMaiaDownloadButtons();
  loadEngine();

  function getBoard() {
    const selectors = [
      "cg-board",
      ".cg-wrap cg-board",
      ".cg-wrap",
      "chessground",
      "wc-chess-board", "chess-board", "[id^='board-']",
      "[class*='board-layout-chessboard'] [class*='board']", ".board"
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
    const lichessBoard = e.closest && (e.closest("cg-board") || e.closest(".cg-wrap"));
    if (lichessBoard) {
      const br = lichessBoard.getBoundingClientRect();
      const er = e.getBoundingClientRect();
      if (br.width > 10 && br.height > 10 && er.width > 0 && er.height > 0) {
        const gx = Math.floor((er.left + er.width / 2 - br.left) / (br.width / 8));
        const gy = Math.floor((er.top + er.height / 2 - br.top) / (br.height / 8));
        if (gx >= 0 && gx < 8 && gy >= 0 && gy < 8) {
          const host = lichessBoard.closest ? lichessBoard.closest(".cg-wrap") : null;
          const orientationRoot = host || lichessBoard;
          const cn = String(orientationRoot.className || "");
          const white = /\borientation-white\b/.test(cn) || !/\borientation-black\b/.test(cn);
          const col = white ? gx : 7 - gx;
          const row = white ? gy : 7 - gy;
          return `${col + 1}${8 - row}`;
        }
      }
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
    const lichessColor = /\b(white|black)\b/.exec(cn);
    const lichessType = /\b(pawn|knight|bishop|rook|queen|king)\b/.exec(cn);
    if (lichessColor && lichessType) {
      const color = lichessColor[1] === "white" ? "w" : "b";
      const type = lichessType[1][0];
      return `${color}${type === "k" ? "k" : type === "q" ? "q" : type === "r" ? "r" : type === "b" ? "b" : type === "n" ? "n" : "p"}`;
    }
    const m = cn.match(/(?:^|\s|-)([wb][pnbrqk])(?:\s|$|-)/);
    if (m) return m[1];
    const href = (p.getAttribute && (p.getAttribute("href") || p.getAttribute("xlink:href"))) || "";
    const mh = href.match(/([wb][pnbrqk])/i);
    if (mh) return mh[1].toLowerCase();
    return "";
  }

  function parseFenPlacement(placement) {
    const g = Array.from({ length: 8 }, () => Array(8).fill(""));
    const rows = String(placement || "").split("/");
    if (rows.length !== 8) return null;
    let count = 0;
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of rows[r]) {
        if (/[1-8]/.test(ch)) c += Number(ch);
        else if (/[pnbrqkPNBRQK]/.test(ch) && c < 8) { g[r][c++] = ch; count++; }
        else return null;
      }
      if (c !== 8) return null;
    }
    const pawns = g.map(r => r.map(x => (x === "P" || x === "p") ? x : ".").join("")).join("");
    return { g, place: placement, count, pawns };
  }

  function getBridgeFenParts(board) {
    if (!board) return null;
    const fen = board.getAttribute("data-mc-fen");
    if (!fen) return null;
    const parts = fen.trim().split(/\s+/);
    if (!parts[0] || parts[0].split("/").length !== 8) return null;
    return {
      raw: fen,
      place: parts[0],
      turn: parts[1] === "w" ? true : (parts[1] === "b" ? false : null),
      castle: parts[2] && parts[2] !== "-" ? parts[2] : "-",
      ep: parts[3] && /^[a-h][36]$/.test(parts[3]) ? parts[3] : "-",
      half: Number.isFinite(+parts[4]) ? +parts[4] : null
    };
  }

  function sanitizeMoves(rawList, isWhiteSide, preserveEngineLines = false) {
    const allDedup = [];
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
      const winPct = m.isMateWin ? 100 : (m.isMateLoss ? 1 : (typeof m.winPct === "number" ? m.winPct : cpToWinPct(m.rawCp)));
      const effectiveCp = m.isMateWin
        ? (100000 - (m.mateIn || 1) * 100)
        : (m.isMateLoss ? (-100000 + (m.mateIn || 1) * 100) : m.rawCp);
      const opLabel = getOpeningLabel(m);
      allDedup.push({
        ...m,
        openingName: opLabel,
        rawCp: effectiveCp,
        winPct,
        scoreText: opLabel ? opLabel : (m.isMateWin ? `M${m.mateIn || 1}` : (m.isMateLoss ? `-M${m.mateIn || 1}` : `${winPct}%`))
      });
    }

    if (allDedup.length === 0) return [];
    allDedup.sort((a, b) => {
      if (a.isMateWin && b.isMateWin) return (a.mateIn || 99) - (b.mateIn || 99);
      if (a.isMateWin !== b.isMateWin) return a.isMateWin ? -1 : 1;
      if (a.isMateLoss !== b.isMateLoss) return a.isMateLoss ? 1 : -1;
      if (a.isMateLoss && b.isMateLoss) return (b.mateIn || 1) - (a.mateIn || 1);
      return b.rawCp - a.rawCp;
    });
    if (allDedup.length > 1 && allDedup[0].winPct - allDedup[1].winPct > 20) {
      allDedup[0].isGameChanging = true;
    }

    const isCustomMode = cfg.speedProfile === "custom";
    const valid = (preserveEngineLines || isCustomMode)
      ? allDedup
      : allDedup.filter(m => !m.isMateLoss && m.rawCp > -650 && m.winPct > 12);

    if (valid.length === 0) {
      const fallback = allDedup.slice(0, cfg.maxMoves).map(mv => ({ ...mv, isDesperate: true }));
      updateBalanceBar(fallback[0].winPct, isWhiteSide);
      return fallback;
    }

    if (preserveEngineLines || isCustomMode) {
      const customMoves = valid.slice(0, cfg.maxMoves).map((mv, idx) => ({
        ...mv,
        isDesperate: idx === 0 && (mv.isMateLoss || mv.rawCp <= -650)
      }));
      updateBalanceBar(customMoves[0].winPct, isWhiteSide);
      return customMoves;
    }

    const mateMoves = valid.filter(mv => mv.isMateWin);
    if (mateMoves.length > 0) {
      const slicedMate = mateMoves.slice(0, cfg.maxMoves);
      updateBalanceBar(slicedMate[0].winPct, isWhiteSide);
      return slicedMate;
    }

    const topCp = valid[0].rawCp;
    const topWin = valid[0].winPct;
    const maxDropCp = allowBroader ? 210 : 130;
    const maxDropWin = allowBroader ? 18 : 11;
    const qualityFiltered = valid.filter((mv, idx) => {
      if (idx === 0) return true;
      if (mv.rawCp < minCp || mv.winPct < minWinPct) return false;
      if ((topCp - mv.rawCp) > maxDropCp || (topWin - mv.winPct) > maxDropWin) return false;
      return true;
    });
    const finalMoves = qualityFiltered.slice(0, cfg.maxMoves);
    updateBalanceBar(finalMoves[0].winPct, isWhiteSide);
    return finalMoves;
  }

  function revealResults(boardGrid, moves, isWhiteSide, statusText, bookMoves = null) {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    if (!cfg.enabled || aborted) return;
    bestMoves = moves;
    updateCoachCard(boardGrid, bestMoves[0] || null, isWhiteSide, false, null, bookMoves);
    draw();
    if (statusText) setStatus(statusText);
  }

  function onEngine(e) {
    const line = String(e.data);
    if (/^info string Maia (?:init )?error/i.test(line)) {
      fallbackEngine(engineLoadToken, cfg.engineId, line);
      return;
    }
    if (line.startsWith("option name ")) {
      const parsed = parseUciOption(line);
      if (parsed) engineOptions[parsed.name.toLowerCase()] = parsed;
      return;
    }
    if (line === "uciok") {
      normalizeEngineConfigToOptions();
      postSupportedOption("MultiPV", cfg.multiPV);
      applySavedUciOptions();
      renderUciOptions();
      sf.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      stopEngineLoadTimer();
      ready = true;
      applyEngineStrength();
      renderUciOptions();
      syncUI();
      setStatus(isBotPage() ? T().stReadyBot : T().stReady);
      scheduleTick(30, true);
      return;
    }
    if (line.startsWith("info") && job && !job.cancel && !job.pending) {
      const s = line.match(/ score (cp|mate) (-?\d+)/);
      const d = line.match(/ depth (\d+)/);
      const pvIdxM = line.match(/ multipv (\d+)/);
      const pvFullM = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/);
      const depthNum = d ? +d[1] : 0;
      if (/\b(?:lowerbound|upperbound)\b/.test(line)) return;
      if (s && job.kind === "threat") {
        job.score = s[1] === "cp" ? +s[2] : null;
        job.mate = s[1] === "mate" ? +s[2] : null;
      }
      if ((job.kind === "best" || job.kind === "opp_predict") && pvFullM) {
        if (depthNum < job.iterationDepth) return;
        if (depthNum > job.iterationDepth) {
          job.iterationDepth = depthNum;
          job.iterationPvs = [];
        }
        const pvTokens = pvFullM[1].trim().split(/\s+/);
        const moveParts = pvTokens[0].match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)$/);
        if (!moveParts) return;
        const idx = pvIdxM ? (+pvIdxM[1] - 1) : 0;
        if (idx < 0 || idx >= 10 || !s) return;
        const previousPv = job.iterationPvs[idx];
        if (previousPv && previousPv.depth > depthNum) return;
        let rawCp = 0, isMateWin = false, isMateLoss = false, mateIn = 0;
        const val = +s[2];
        if (s[1] === "mate") {
          mateIn = Math.max(1, Math.abs(val));
          if (val > 0) { isMateWin = true; rawCp = 100000 - mateIn * 100; }
          else { isMateLoss = true; rawCp = -100000 + mateIn * 100; }
        } else {
          rawCp = val;
        }
        const winPct = isMateWin ? 100 : (isMateLoss ? 0 : cpToWinPct(rawCp));
        job.iterationPvs[idx] = {
          from: moveParts[1], to: moveParts[2], promo: moveParts[3] || "",
          pvLine: pvTokens, rawCp, winPct, isMateWin, isMateLoss, mateIn,
          scoreText: isMateWin ? `M${mateIn}` : (isMateLoss ? `-M${mateIn}` : `${winPct}%`),
          depth: depthNum
        };
        const readyCount = job.iterationPvs.filter(Boolean).length;
        // Keep partial MultiPV results: some engines do not emit every requested PV.
        job.pvs = job.iterationPvs.filter(Boolean);
        if (readyCount < job.requiredPvs) return;
        job.pvs = job.iterationPvs.slice();
        const canPublish = job.searchMode !== "depth" || depthNum >= job.suggestionDepth;
        if (canPublish && (job.searchMode === "depth" || depthNum >= 2)) {
          if (job.kind === "best") {
            bestMoves = sanitizeMoves(job.pvs, job.ctx.white, true);
            draw();
            if (bestMoves[0]) updateCoachCard(job.ctx.g, bestMoves[0], job.ctx.white, false);
          } else if (job.kind === "opp_predict") {
            const oppSideWhite = !job.ctx.playerWhite;
            const oppPreds = sanitizeMoves(job.pvs, oppSideWhite, true);
            if (oppPreds[0] && cfg.showThreat) threat = { from: oppPreds[0].from, to: oppPreds[0].to, scoreText: oppPreds[0].scoreText };
            bestMoves = [];
            draw();
            updateCoachCard(job.ctx.g, null, job.ctx.playerWhite, true, oppPreds);
          }
        }
        const eloP = getEloParams();
        if (job.allowEarlyStop && !job.stopping) {
          const elapsed = Date.now() - jobAt;
          const anyMateFound = job.pvs.some(p => p && p.isMateWin && p.mateIn <= 3);
          const rootMove = job.pvs[0];
          if (rootMove && job.lastStabilityDepth !== depthNum) {
            const rootKey = `${rootMove.from}${rootMove.to}${rootMove.promo || ""}`;
            job.stableDepthCount = job.lastStableMove === rootKey ? job.stableDepthCount + 1 : 1;
            job.lastStableMove = rootKey;
            job.lastStabilityDepth = depthNum;
          }
          const stable = depthNum >= job.minStableDepth &&
            elapsed >= job.minStableTime &&
            job.stableDepthCount >= job.stableDepthsRequired;
          const dominant = (
            cfg.multiPV >= 2 &&
            depthNum >= Math.min(18, eloP.effectiveDepth) &&
            elapsed >= Math.max(900, Math.round(eloP.effectiveThink * 0.7)) &&
            job.pvs[0] && job.pvs[1] &&
            (job.pvs[0].rawCp - job.pvs[1].rawCp >= 350)
          );
          if (anyMateFound || stable || dominant) {
            job.stopping = true;
            sf.postMessage("stop");
          }
        }
      }
      return;
    }
    if (line.startsWith("bestmove")) {
      engineBusy = false;
      if (queuedRun) {
        const q = queuedRun;
        queuedRun = null;
        job = null;
        startJob(q.kind, q.isForce, q.c);
        return;
      }
      onBest(line);
    }
  }

  function runJob(kind, isForce = false) {
    const c = cur;
    if (engineBusy) {
      queuedRun = { kind, isForce, c };
      job = { kind, ctx: c, isForce, cancel: false, stopping: false, pending: true, score: null, mate: null, pvs: [] };
      fab.classList.add("think");
      try { sf.postMessage("stop"); } catch (e) {}
      return;
    }
    startJob(kind, isForce, c);
  }

  function startJob(kind, isForce, c) {
    const eloP = getEloParams();
    setEngineOption("Hash", Math.min(cfg.hashMb, DEVICE_LIMITS.hashMb));
    setEngineOption("Threads", Math.min(cfg.threads, DEVICE_LIMITS.threads));
    const predPv = Math.max(2, Math.min(4, cfg.multiPV));
    const defensiveCheck = kind === "best" && isKingAttacked(c.g, c.white);
    // In check, request as many candidate evasions as the UI is configured to
    // show. Do not reduce MultiPV to 1: that hides every alternative defense.
    const defensivePv = Math.max(1, Math.min(10, Math.max(Number(cfg.multiPV) || 1, Number(cfg.maxMoves) || 1)));
    const requestedPvs = defensiveCheck ? defensivePv : (kind === "opp_predict" ? predPv : cfg.multiPV);
    const depthSearch = kind !== "threat" && cfg.searchMode === "depth";
    const profilePolicy = {
      bullet: { minDepth: 4, stableDepths: 2, minThinkRatio: 0.15 },
      blitz: { minDepth: 6, stableDepths: 2, minThinkRatio: 0.2 },
      rapid: { minDepth: 6, stableDepths: 2, minThinkRatio: 0.15 },
      default: { minDepth: 5, stableDepths: 2, minThinkRatio: 0.25 }
    };
    const policy = profilePolicy[cfg.speedProfile] || profilePolicy.default;
    // Stockfish may return fewer PVs than requested when there are fewer legal
    // evasions. Publish as soon as the first legal PV arrives, then refresh the
    // list as additional MultiPV lines arrive instead of waiting forever.
    const requiredPvs = (kind === "threat" || defensiveCheck) ? 1 : requestedPvs;
    job = {
      kind, ctx: c, isForce, cancel: false, stopping: false, score: null, mate: null, pvs: [],
      iterationPvs: [], iterationDepth: 0, requiredPvs,
      searchMode: depthSearch ? "depth" : "time",
      targetDepth: depthSearch ? eloP.effectiveDepth : 0,
      suggestionDepth: depthSearch
        ? ((cfg.engineId === "maia5" || cfg.engineId === "maia23") ? 1 : earlySuggestionDepth(eloP.effectiveDepth))
        : 0,
      allowEarlyStop: kind !== "threat" && !depthSearch && eloP.allowEarlyStop && cfg.earlyStop,
      minStableDepth: policy.minDepth,
      stableDepthsRequired: policy.stableDepths,
      minStableTime: Math.max(100, Math.round(eloP.effectiveThink * policy.minThinkRatio)),
      stableDepthCount: 0, lastStableMove: "", lastStabilityDepth: 0
    };
    jobAt = Date.now();
    engineBusy = true;
    fab.classList.add("think");
    if (kind === "threat") {
      setEngineOption("MultiPV", 1);
      sf.postMessage(`position fen ${c.place} ${c.white ? "b" : "w"} ${c.cs} - 0 1`);
      sf.postMessage(`go movetime ${cfg.threatMs}`);
    } else if (kind === "opp_predict") {
      setEngineOption("MultiPV", predPv);
      sf.postMessage(`position fen ${c.place} ${c.white ? "w" : "b"} ${c.cs} ${c.ep} ${c.half} 1`);
      if (depthSearch) sf.postMessage(`go depth ${eloP.effectiveDepth}`);
      else {
        const predTime = Math.max(220, Math.min(900, Math.round(eloP.effectiveThink * 0.45)));
        sf.postMessage(`go movetime ${predTime}`);
      }
    } else {
      setEngineOption("MultiPV", requestedPvs);
      sf.postMessage(`position fen ${c.place} ${c.white ? "w" : "b"} ${c.cs} ${c.ep} ${c.half} 1`);
      if (cfg.searchMode === "depth") sf.postMessage(`go depth ${eloP.effectiveDepth}`);
      else sf.postMessage(`go movetime ${eloP.effectiveThink}`);
    }
  }

  function stopJob() {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    if (job && job.pending) queuedRun = null;
    if (job && !job.cancel) {
      job.cancel = true;
      if (sf) sf.postMessage("stop");
    }
    fab.classList.remove("think");
  }

  function clearArrows() {
    stopJob();
    pendingThreatAfterBest = false;
    bestMoves = [];
    threat = null;
    draw();
  }

  function onBest(line) {
    const j = job;
    job = null;
    fab.classList.remove("think");
    if (!j || j.cancel) return;
    if (j.searchMode !== "depth" && Array.isArray(j.iterationPvs) && j.iterationPvs.some(Boolean)) {
      j.pvs = j.iterationPvs.filter(Boolean);
    }
    if (j.searchMode === "depth") {
      const targetPvs = j.iterationPvs.filter(item => item && item.depth >= j.targetDepth);
      const suggestionPvs = j.iterationPvs.filter(item =>
        item && item.depth >= (j.suggestionDepth || 1)
      );
      j.pvs = targetPvs.length > 0 ? targetPvs : suggestionPvs;
    }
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
      if (!bestMoves.length) runJob("best", j.isForce);
      return;
    }
    if (j.kind === "opp_predict") {
      bestMoves = [];
      threat = null;
      const oppSideWhite = !j.ctx.playerWhite;
      const oppMask = oppSideWhite ? /[PNBRQK]/ : /[pnbrqk]/;
      const oppCandidates = [];
      for (let i = 0; i < j.pvs.length; i++) {
        const item = j.pvs[i];
        if (!item) continue;
        const pc = at(item.from);
        if (pc && oppMask.test(pc)) oppCandidates.push(item);
      }
      if (m) {
        const pcMain = at(m[1]);
        const hasMain = oppCandidates.some(x => x.from === m[1] && x.to === m[2] && (x.promo || "") === (m[3] || ""));
        if (!hasMain && pcMain && oppMask.test(pcMain)) {
          oppCandidates.unshift({
            from: m[1], to: m[2], promo: m[3] || "",
            pvLine: [m[1] + m[2] + (m[3] || "")],
            rawCp: oppCandidates[0] ? oppCandidates[0].rawCp : 0,
            winPct: oppCandidates[0] ? oppCandidates[0].winPct : 50
          });
        }
      }
      const hasEvaluatedReply = oppCandidates.some(item => Number.isFinite(item.depth) && item.depth > 0);
      const oppPreds = sanitizeMoves(oppCandidates, oppSideWhite, true);
      if (!m && oppPreds.length === 0 && isKingAttacked(now.g, oppSideWhite) && pendingMoveReview && pendingMoveReview.afterPlace === j.ctx.place) {
        pendingMoveReview.isCheck = true;
        finishMoveReview(j.ctx.place, j.ctx.playerWhite, j.ctx.white, []);
      }
      if (oppPreds[0]) {
        updateBalanceBar(100 - oppPreds[0].winPct, j.ctx.playerWhite);
        if (cfg.showThreat) threat = { from: oppPreds[0].from, to: oppPreds[0].to, scoreText: oppPreds[0].scoreText };
      }
      finishMoveReview(
        j.ctx.place,
        j.ctx.playerWhite,
        j.ctx.white,
        hasEvaluatedReply ? oppPreds : []
      );
      draw();
      updateCoachCard(now.g, null, j.ctx.playerWhite, true, oppPreds);
      const isVi = cfg.lang !== "en";
      const lastMv = (Array.isArray(boardState.moveHistory) && boardState.moveHistory.length > 0)
        ? boardState.moveHistory[boardState.moveHistory.length - 1]
        : null;
      const lastTxt = lastMv ? (isVi ? `Đã đi ${lastMv.from}→${lastMv.to} | ` : `Played ${lastMv.from}→${lastMv.to} | `) : "";
      const predTxt = oppPreds.length > 0
        ? (isVi ? "Dự đoán đối thủ: " : "Opp next: ") + oppPreds.slice(0, 3).map((mv, idx) => `#${idx + 1} ${mv.from}→${mv.to}`).join(", ")
        : (isBotPage() ? T().stWaitBot : T().stWaitOpp);
      setStatus(lastTxt + predTxt);
      return;
    }
    if (!m) {
      if (isKingAttacked(now.g, j.ctx.white)) {
        bestMoves = [];
        threat = null;
        draw();
        const mateText = cfg.lang === "en" ? "CHECKMATE — no legal evasions." : "CHIẾU HẾT — không còn nước đỡ hợp lệ.";
        setStatus(mateText);
        coachFloat.style.display = cfg.coachMode ? "flex" : "none";
        if (cfg.coachMode) {
          coachTitle.textContent = cfg.lang === "en" ? "CHECKMATE" : "CHIẾU HẾT";
          coachBody.textContent = mateText;
          coachList.replaceChildren();
        }
        return;
      }
      if (j.ctx.ep !== "-" || j.ctx.cs !== "-") {
        cur = { ...j.ctx, ep: "-", cs: "-" };
        lastKey = "";
        runJob("best", j.isForce);
        return;
      }
      setStatus(T().stNoMove);
      if (pendingThreatAfterBest && cfg.showThreat) { pendingThreatAfterBest = false; runJob("threat", j.isForce); }
      return;
    }
    const mine = j.ctx.white ? /[PNBRQK]/ : /[pnbrqk]/;
    const legalCandidates = [];
    for (let i = 0; i < j.pvs.length; i++) {
      const item = j.pvs[i];
      if (!item) continue;
      const pc = at(item.from);
      if (pc && mine.test(pc)) legalCandidates.push(item);
    }
    const pcMain = at(m[1]);
    const hasMain = legalCandidates.some(x => x.from === m[1] && x.to === m[2] && (x.promo || "") === (m[3] || ""));
    if (!hasMain && (pcMain ? mine.test(pcMain) : legalCandidates.length === 0)) {
      legalCandidates.unshift({
        from: m[1], to: m[2], promo: m[3] || "",
        pvLine: [m[1] + m[2] + (m[3] || "")],
        rawCp: legalCandidates[0] ? legalCandidates[0].rawCp : -150,
        winPct: legalCandidates[0] ? legalCandidates[0].winPct : 30
      });
    }
    const evaluatedMoves = sanitizeMoves(
      legalCandidates.filter(candidate => Number.isFinite(candidate.depth) && candidate.depth > 0),
      j.ctx.white,
      true
    );
    if (j.ctx.white === j.ctx.playerWhite) {
      if (evaluatedMoves.length > 0) {
        moveAnalysis = {
          place: j.ctx.place,
          playerWhite: j.ctx.playerWhite,
          sideWhite: j.ctx.white,
          bestMove: evaluatedMoves[0],
          bestWinPct: evaluatedMoves[0].winPct,
          secondBestWinPct: evaluatedMoves[1] ? evaluatedMoves[1].winPct : null
        };
      } else {
        moveAnalysis = null;
      }
    } else {
      finishMoveReview(j.ctx.place, j.ctx.playerWhite, j.ctx.white, evaluatedMoves);
    }
    let computedMoves = sanitizeMoves(legalCandidates, j.ctx.white);
    if (computedMoves.length === 0 && m) {
      const pv0 = j.pvs.find(Boolean);
      const fallbackCp = pv0 ? pv0.rawCp : 0;
      const fallbackWin = pv0 ? pv0.winPct : 50;
      const fallbackMv = {
        from: m[1], to: m[2], promo: m[3] || "",
        pvLine: pv0 && pv0.pvLine ? pv0.pvLine : [m[1] + m[2] + (m[3] || "")],
        rawCp: fallbackCp, winPct: fallbackWin,
        scoreText: pv0 && pv0.scoreText ? pv0.scoreText : `${fallbackWin}%`,
        isDesperate: !!(pv0 && (pv0.isMateLoss || pv0.rawCp <= -650))
      };
      computedMoves = [fallbackMv];
      updateBalanceBar(fallbackMv.winPct, j.ctx.white);
    }
    const ms = Date.now() - jobAt;
    const prefix = computedMoves[0].isDesperate ? `${T().stDanger} — ` : `${T().stSug(ms)} `;
    const statusText = prefix + computedMoves.map((mv, idx) => `#${idx + 1} ${mv.from}→${mv.to} (${mv.scoreText})`).join(" | ");
    revealResults(now.g, computedMoves, j.ctx.white, statusText);
    if (pendingThreatAfterBest && cfg.showThreat && cfg.speedProfile !== "bullet") {
      pendingThreatAfterBest = false;
      runJob("threat", j.isForce);
    }
  }

  function getPieceNodes(board) {
    const rootNode = board.shadowRoot || board;
    const nodes = [].slice.call(rootNode.querySelectorAll("piece, cg-piece, .piece, [class*='piece-'], [data-piece], use"));
    const br = board.getBoundingClientRect();
    return nodes.filter(n => {
      if (n.closest && n.closest(".promotion-window, [class*='captured']")) return false;
      const r = n.getBoundingClientRect();
      return r.width > 5 && r.right > br.left && r.left < br.right && r.bottom > br.top && r.top < br.bottom;
    });
  }

  function isWhite(board) {
    const lichessRoot = board.closest && (board.closest(".cg-wrap") || board.closest("[class*='cg-']"));
    if (lichessRoot) {
      const cn = String(lichessRoot.className || "");
      if (/\borientation-white\b/.test(cn)) return true;
      if (/\borientation-black\b/.test(cn)) return false;
    }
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
      if (s) { colIdx = +s[0] - 1; rowIdx = 8 - +s[1]; }
      else if (cellW > 10) {
        const pr = p.getBoundingClientRect();
        const gx = Math.floor((pr.left + pr.width / 2 - br.left) / cellW);
        const gy = Math.floor((pr.top + pr.height / 2 - br.top) / cellH);
        if (gx >= 0 && gx < 8 && gy >= 0 && gy < 8) { colIdx = white ? gx : (7 - gx); rowIdx = white ? gy : (7 - gy); }
      }
      if (colIdx >= 0 && colIdx < 8 && rowIdx >= 0 && rowIdx < 8 && !g[rowIdx][colIdx]) {
        g[rowIdx][colIdx] = t[0] === "w" ? t[1].toUpperCase() : t[1];
        count++;
      }
    });
    if (count < 2) {
      const bridgeFen = getBridgeFenParts(board);
      if (bridgeFen) {
        const parsed = parseFenPlacement(bridgeFen.place);
        if (parsed && parsed.count >= 2) return parsed;
      }
    }
    const place = g.map(row => {
      let o = "", n = 0;
      row.forEach(x => { if (x) { o += (n || "") + x; n = 0; } else n++; });
      return o + (n || "");
    }).join("/");
    const pawns = g.map(r => r.map(x => (x === "P" || x === "p") ? x : ".").join("")).join("");
    return { g, place, count, pawns };
  }

  function inferMoveBetweenGrids(prevGrid, currGrid) {
    if (!prevGrid || !currGrid) return null;
    const disappeared = [];
    const appeared = [];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = prevGrid[r][c] || "";
        const n = currGrid[r][c] || "";
        if (p === n) continue;
        const sqAlg = String.fromCharCode(97 + c) + (8 - r);
        if (p && !n) disappeared.push({ sqAlg, piece: p, r, c });
        else if (n && (!p || (p === p.toUpperCase()) !== (n === n.toUpperCase()))) appeared.push({ sqAlg, piece: n, r, c });
      }
    }
    if (!disappeared.length || !appeared.length) return null;
    const movedWhite = appeared[0].piece === appeared[0].piece.toUpperCase();
    const sideDis = disappeared.filter(x => (x.piece === x.piece.toUpperCase()) === movedWhite);
    const sideApp = appeared.filter(x => (x.piece === x.piece.toUpperCase()) === movedWhite);
    if (!sideDis.length || !sideApp.length) return null;
    const kingDis = sideDis.find(x => x.piece.toLowerCase() === "k");
    const kingApp = sideApp.find(x => x.piece.toLowerCase() === "k");
    if (kingDis && kingApp && Math.abs(kingApp.c - kingDis.c) === 2) {
      return { from: kingDis.sqAlg, to: kingApp.sqAlg, piece: kingDis.piece, isWhite: movedWhite };
    }
    for (let i = 0; i < sideApp.length; i++) {
      const a = sideApp[i];
      const match = sideDis.find(d => d.piece.toLowerCase() === a.piece.toLowerCase() || d.piece.toLowerCase() === "p");
      if (match) return { from: match.sqAlg, to: a.sqAlg, piece: match.piece, isWhite: movedWhite };
    }
    return { from: sideDis[0].sqAlg, to: sideApp[0].sqAlg, piece: sideDis[0].piece, isWhite: movedWhite };
  }

  function observe(b, playerWhite) {
    if (!Array.isArray(boardState.moveHistory)) boardState.moveHistory = [];
    if (turnOverride && turnOverride.place && turnOverride.place !== b.place) turnOverride = null;
    if (b.place === START_FEN) {
      if (boardState.prev && boardState.prev !== START_FEN) {
        clearArrows();
        lastKey = "";
        updateBalanceBar(52, true);
        if (sf) sf.postMessage("ucinewgame");
      }
      boardState.castle = { K: 1, Q: 1, k: 1, q: 1 };
      boardState.half = 0;
      boardState.moveHistory = [];
      openingBookHistoryValid = true;
      boardState.lastMove = null;
      moveAnalysis = null;
      pendingMoveReview = null;
      lastMoveReview = null;
      reviewArrow = null;
      boardState.prevGrid = b.g.map(row => row.slice());
      boardState.prev = b.place; boardState.count = b.count; boardState.pawns = b.pawns;
      return;
    }
    if (!boardState.prev) openingBookHistoryValid = false;
    if (boardState.prev && boardState.prev !== b.place && boardState.prevGrid) {
      const previousPlace = boardState.prev;
      const previousAnalysis = moveAnalysis;
      if (pendingMoveReview && pendingMoveReview.afterPlace !== previousPlace) pendingMoveReview = null;
      const stepMove = inferMoveBetweenGrids(boardState.prevGrid, b.g);
      if (stepMove) {
        moveAnalysis = null;
        const destination = sqToIdx(stepMove.to);
        const landedPiece = b.g[destination.r][destination.c];
        stepMove.promo = stepMove.piece.toLowerCase() === "p" && landedPiece && landedPiece.toLowerCase() !== "p"
          ? landedPiece.toLowerCase()
          : "";
        boardState.moveHistory.push(stepMove);
        boardState.lastMove = { ...stepMove, place: b.place };
        if (boardState.moveHistory.length > 120) {
          boardState.moveHistory.shift();
          openingBookHistoryValid = false;
        }
        if (stepMove.isWhite === playerWhite) {
          reviewArrow = null;
          if (previousAnalysis && previousAnalysis.place === previousPlace &&
              previousAnalysis.playerWhite === playerWhite && previousAnalysis.sideWhite === stepMove.isWhite) {
            const givesCheck = isKingAttacked(b.g, !playerWhite);
            pendingMoveReview = {
              afterPlace: b.place,
              move: { from: stepMove.from, to: stepMove.to, promo: stepMove.promo },
              playerWhite,
              isCheck: givesCheck,
              bestMove: previousAnalysis.bestMove,
              bestWinPct: previousAnalysis.bestWinPct,
              secondBestWinPct: previousAnalysis.secondBestWinPct
            };
            lastMoveReview = givesCheck
              ? { status: "check", move: pendingMoveReview.move, playerWhite }
              : { status: "pending", move: pendingMoveReview.move, playerWhite };
            if (givesCheck) reviewArrow = { from: stepMove.from, to: stepMove.to, grade: "check" };
          } else {
            pendingMoveReview = null;
            lastMoveReview = {
              status: "unavailable",
              move: { from: stepMove.from, to: stepMove.to },
              playerWhite
            };
          }
        } else if (pendingMoveReview && pendingMoveReview.afterPlace === previousPlace) {
          lastMoveReview = {
            status: "unavailable",
            move: pendingMoveReview.move,
            playerWhite: pendingMoveReview.playerWhite
          };
          pendingMoveReview = null;
        }
      } else if (b.count < boardState.count) {
        openingBookHistoryValid = false;
        return;
      } else {
        openingBookHistoryValid = false;
        moveAnalysis = null;
      }
    }
    const g = b.g, c = boardState.castle;
    if (g[7][4] !== "K") { c.K = 0; c.Q = 0; }
    if (g[7][7] !== "R") c.K = 0;
    if (g[7][0] !== "R") c.Q = 0;
    if (g[0][4] !== "k") { c.k = 0; c.q = 0; }
    if (g[0][7] !== "r") c.k = 0;
    if (g[0][0] !== "r") c.q = 0;
    if (boardState.prev && boardState.prev !== b.place) {
      boardState.half = (b.count !== boardState.count || b.pawns !== boardState.pawns) ? 0 : boardState.half + 1;
    }
    boardState.prevGrid = b.g.map(row => row.slice());
    boardState.prev = b.place; boardState.count = b.count; boardState.pawns = b.pawns;
  }

  function getHighlights(board) {
    const rootNode = board.shadowRoot || board;
    const br = board.getBoundingClientRect();
    const cellW = br.width / 8;
    const white = isWhite(board);
    const out = [];
    rootNode.querySelectorAll(".highlight, square.last-move, .last-move").forEach(h => {
      const cls = String(h.className && h.className.baseVal !== undefined ? h.className.baseVal : h.className);
      if (/check|danger|threat|hint|premove|select|legal/i.test(cls)) return;
      const bg = window.getComputedStyle(h).backgroundColor || "";
      if (/rgba?\(\s*(?:2[0-5]\d|1[89]\d)\s*,\s*[0-6]?\d\s*,\s*[0-6]?\d/.test(bg)) return;
      let s = sq(h);
      if (!s && h.parentElement) s = sq(h.parentElement);
      if (!s && cellW > 10) {
        const hr = h.getBoundingClientRect();
        if (hr.width > 5) {
          const gx = Math.floor((hr.left + hr.width / 2 - br.left) / cellW);
          const gy = Math.floor((hr.top + hr.height / 2 - br.top) / cellW);
          if (gx >= 0 && gx < 8 && gy >= 0 && gy < 8) s = `${(white ? gx : 7 - gx) + 1}${8 - (white ? gy : 7 - gy)}`;
        }
      }
      if (s && !out.includes(s)) out.push(s);
    });
    return out;
  }

  function installTurnBridge() {
    const code = `(() => {
      if (window.__mcBridge) return; window.__mcBridge = true;
      const pub = () => {
        const el = document.querySelector('wc-chess-board, chess-board');
        if (!el) return;
        try {
          const g = el.game;
          const t = g && g.getTurn && g.getTurn();
          const fen = g && g.getFEN && g.getFEN();
          if (t !== undefined && t !== null) el.setAttribute('data-mc-turn', String(t));
          if (fen) el.setAttribute('data-mc-fen', fen);
        } catch (e) {}
      };
      pub();
      setInterval(pub, 150);
    })();`;
    try {
      const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
      const s = document.createElement("script");
      s.src = url;
      s.onload = () => URL.revokeObjectURL(url);
      (document.head || document.documentElement).appendChild(s);
    } catch (e) { console.warn("[turn] bridge failed", e); }
  }

  function apiTurn(board, b) {
    const bridgeFen = getBridgeFenParts(board);
    if (!bridgeFen || bridgeFen.place !== b.place) return null;
    if (bridgeFen.turn !== null) return bridgeFen.turn;
    const raw = board.getAttribute("data-mc-turn");
    return raw === "1" || raw === "w" ? true : (raw === "2" || raw === "0" || raw === "-1" || raw === "b" ? false : null);
  }

  function lastMoverFromHighlight(board, b) {
    const hl = getHighlights(board).filter(s => b.g[8 - +s[1]][+s[0] - 1]);
    if (hl.length !== 1) return null;
    const p = b.g[8 - +hl[0][1]][+hl[0][0] - 1];
    return p === p.toUpperCase() ? "w" : "b";
  }

  function moveListTurn() {
    if (/lichess\.org$/i.test(location.hostname)) {
      const lichessMoves = [...document.querySelectorAll(
        "move[ply], .moves move[ply], .tview2 move[ply], l4x move[ply], [data-ply]"
      )].filter(n => n.getBoundingClientRect().width > 0 || n.textContent);
      if (lichessMoves.length) {
        let latest = lichessMoves[0];
        lichessMoves.forEach(n => {
          const ply = +(n.getAttribute("ply") || n.getAttribute("data-ply") || 0);
          const latestPly = +(latest.getAttribute("ply") || latest.getAttribute("data-ply") || 0);
          if (ply > latestPly) latest = n;
        });
        const ply = +(latest.getAttribute("ply") || latest.getAttribute("data-ply") || 0);
        if (ply > 0) return ply % 2 === 0;
      }
    }
    const els = [...document.querySelectorAll("wc-simple-move-list, wc-move-list, wc-horizontal-move-list, wc-vertical-move-list, [class*='move-list']")];
    const el = els.find(e => e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const root = el.shadowRoot || el;
    const clsOf = (n) => String(n.className && n.className.baseVal !== undefined ? n.className.baseVal : n.className);
    let whiteMoved = null;
    const pn = [...root.querySelectorAll("[data-ply]")].filter(n => Number.isFinite(+n.getAttribute("data-ply")));
    if (pn.length) {
      let best = pn[0];
      pn.forEach(n => { if (+n.getAttribute("data-ply") > +best.getAttribute("data-ply")) best = n; });
      const c = clsOf(best);
      if (/black/i.test(c)) whiteMoved = false;
      else if (/white/i.test(c)) whiteMoved = true;
      else whiteMoved = (+best.getAttribute("data-ply")) % 2 === 1;
    } else {
      const cn = [...root.querySelectorAll("[class*='white-move'], [class*='black-move']")];
      if (cn.length) whiteMoved = !/black/i.test(clsOf(cn[cn.length - 1]));
    }
    return whiteMoved === null ? null : !whiteMoved;
  }

  let lastConflictSig = "";
  function getTurnState(board, b, playerWhite) {
    const mk = (turnWhite, source) => ({ isMyTurn: turnWhite === playerWhite, turnWhite, source });
    const apiT = apiTurn(board, b);
    if (apiT !== null) return mk(apiT, "api");
    const lm = boardState.lastMove;
    const deltaTurn = (lm && lm.place === b.place) ? !lm.isWhite : null;
    const mover = lastMoverFromHighlight(board, b);
    const hlTurn = mover ? (mover === "b") : null;
    const plyTurn = moveListTurn();
    const votes = [];
    if (deltaTurn !== null) votes.push(["delta", deltaTurn]);
    if (hlTurn !== null) votes.push(["highlight", hlTurn]);
    if (apiT !== null) votes.push(["api", apiT]);
    if (plyTurn !== null) votes.push(["ply", plyTurn]);
    if (new Set(votes.map(v => v[1])).size > 1) {
      const cSig = `${b.place}|${JSON.stringify(votes)}`;
      if (cSig !== lastConflictSig) {
        lastConflictSig = cSig;
        console.warn("[turn] conflict", { delta: deltaTurn, highlight: hlTurn, api: apiT, plyTurn });
      }
    }
    if (turnOverride && (!turnOverride.place || turnOverride.place === b.place)) return mk(turnOverride.white, "manual");
    if (votes.length) {
      const nW = votes.filter(v => v[1]).length, nB = votes.length - nW;
      const win = nW === nB ? votes[0][1] : nW > nB;
      const src = votes.filter(v => v[1] === win).map(v => v[0]).join("+");
      return mk(win, src);
    }
    if (b.place === START_FEN) return mk(true, "start");
    return { isMyTurn: true, turnWhite: playerWhite, source: "unknown" };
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
  // Width, opacity, and head size are board-square proportions for responsive rendering.
  const MOVE_STYLES = [
    { col: "#22C55E", op: 0.94, w: 0.17, head: 0.40 },
    { col: "#3B82F6", op: 0.85, w: 0.135, head: 0.34 },
    { col: "#F59E0B", op: 0.80, w: 0.115, head: 0.30 },
    { col: "#14B8A6", op: 0.74, w: 0.10, head: 0.27 },
    { col: "#A855F7", op: 0.70, w: 0.09, head: 0.25 },
    { col: "#F97316", op: 0.66, w: 0.085, head: 0.24 },
    { col: "#06B6D4", op: 0.62, w: 0.08, head: 0.23 },
    { col: "#EAB308", op: 0.60, w: 0.078, head: 0.22 },
    { col: "#6366F1", op: 0.58, w: 0.075, head: 0.21 },
    { col: "#94A3B8", op: 0.55, w: 0.072, head: 0.20 }
  ];
  // Dashed lines distinguish threats and combo continuations; review uses a solid warning red.
  const THREAT_STYLE = { col: "#F43F5E", op: 0.88, w: 0.085, head: 0.30, dashed: true };
  const REVIEW_STYLE = { col: "#EF4444", op: 0.98, w: 0.155, head: 0.38 };
  const COMBO_STYLE = { col: "#67E8F9", op: 0.92, w: 0.085, head: 0.30, dashed: true };

  // Creates SVG nodes consistently and converts numeric attribute values to strings.
  function appendSvgElement(parent, tag, attributes) {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) {
      element.setAttribute(name, String(value));
    }
    parent.appendChild(element);
    return element;
  }

  // Detects overlapping rays so their arrows can be shifted into separate lanes.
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

  // Builds the render list while preserving the current ordering and label sources.
  function getArrowItems(board) {
    const showBest = board && cfg.enabled && cfg.showBest && bestMoves.length > 0;
    const items = [];

    if (showBest) {
      for (let idx = bestMoves.length - 1; idx >= 0; idx--) {
        items.push({
          m: bestMoves[idx],
          st: MOVE_STYLES[idx] || MOVE_STYLES[MOVE_STYLES.length - 1],
          lbl: openingBookActive
            ? getCompactOpeningLabel(bestMoves[idx])
            : `#${idx + 1} ${bestMoves[idx].scoreText}`,
          idx
        });
      }
    }

    const comboPv = showBest && bestMoves[0].isGameChanging && Array.isArray(bestMoves[0].pvLine)
      ? bestMoves[0].pvLine[2]
      : "";
    const comboMove = typeof comboPv === "string"
      ? comboPv.match(/^([a-h][1-8])([a-h][1-8])[qrbn]?$/)
      : null;

    if (comboMove) {
      items.push({
        m: { from: comboMove[1], to: comboMove[2] },
        st: COMBO_STYLE,
        lbl: "",
        idx: 9
      });
    }

    if (board && cfg.enabled && (cfg.showThreat || openingBookActive) && threat) {
      const label = threat.openingName
        ? (openingBookActive ? getCompactOpeningLabel({ openingName: threat.openingName }) : threat.openingName)
        : (threat.scoreText ? `${T().threatTag} (${threat.scoreText})` : T().threatTag);
      items.push({ m: threat, st: THREAT_STYLE, lbl: label, idx: 9 });
    }

    if (board && cfg.enabled && reviewArrow) {
      const gradeLabel = reviewArrow.grade === "checkmate" ? (cfg.lang !== "en" ? "CHIẾU HẾT" : "MATE")
        : reviewArrow.grade === "check" ? (cfg.lang !== "en" ? "CHIẾU" : "CHECK")
          : reviewArrow.grade === "blunder" ? "BLUNDER" : (reviewArrow.grade === "mistake" ? "MISTAKE" : "INACCURACY");
      items.push({
        m: reviewArrow,
        st: REVIEW_STYLE,
        lbl: cfg.showScoreTag ? `! ${gradeLabel}` : "",
        idx: 10
      });
    }

    return { showBest, items };
  }

  // Maps a chess square to its pixel center, accounting for board orientation.
  function getSquareCenter(square, whiteAtBottom, squareSize) {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    return {
      x: (whiteAtBottom ? file : 7 - file) * squareSize + squareSize / 2,
      y: (whiteAtBottom ? 7 - rank : rank) * squareSize + squareSize / 2
    };
  }

  // Adds subtle source/destination marks for the first engine recommendation.
  function drawBestMoveMarks(overlay, bestMove, getCenter, squareSize) {
    const markSquare = (square, fillOpacity) => {
      const center = getCenter(square);
      const size = squareSize * 0.90;
      appendSvgElement(overlay, "rect", {
        x: center.x - size / 2,
        y: center.y - size / 2,
        width: size,
        height: size,
        rx: squareSize * 0.16,
        fill: MOVE_STYLES[0].col,
        "fill-opacity": fillOpacity,
        stroke: MOVE_STYLES[0].col,
        "stroke-width": Math.max(2, squareSize * 0.035)
      });
    };

    markSquare(bestMove.from, 0.08);
    // The destination uses a stronger fill so the suggested landing square is clearer.
    markSquare(bestMove.to, 0.24);
  }

  // Separates nearly identical moves; index 9 is reserved for threat/combo arrows.
  function assignArrowLanes(items, getCenter, squareSize) {
    const arrows = items.map(item => ({
      ...item,
      a: getCenter(item.m.from),
      b: getCenter(item.m.to),
      laneOffset: 0
    }));

    for (let i = 0; i < arrows.length; i++) {
      let groupIndex = 0;
      for (let j = 0; j < arrows.length; j++) {
        if (i === j) continue;
        if (!areCollinearRays(arrows[i].a, arrows[i].b, arrows[j].a, arrows[j].b)) continue;

        if (arrows[i].idx === 9) groupIndex = 1.4;
        else if (arrows[i].idx > 0) {
          groupIndex = (arrows[i].idx % 2 === 1 ? -1 : 1) * Math.ceil(arrows[i].idx / 2) * 0.85;
        }
      }
      arrows[i].laneOffset = groupIndex * squareSize * 0.16;
    }

    return arrows;
  }

  // Calculates the arrow axis, lane shift, and tip coordinates once per move.
  function getArrowGeometry(a, b, laneOffset, squareSize, style) {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const px = -uy, py = ux;
    const ax = a.x + px * laneOffset, ay = a.y + py * laneOffset;
    const bxEnd = b.x + px * laneOffset, byEnd = b.y + py * laneOffset;
    const head = squareSize * style.head;

    return {
      ux, uy, px, py, bxEnd, byEnd, head,
      bx: bxEnd - ux * head * 0.78,
      by: byEnd - uy * head * 0.78,
      sx: ax + ux * squareSize * 0.22,
      sy: ay + uy * squareSize * 0.22
    };
  }

  // Draws either the solid recommendation silhouette or outlined dashed arrows.
  function drawArrowBody(group, geometry, style, squareSize) {
    const { ux, uy, px, py, bxEnd, byEnd, head, bx, by, sx, sy } = geometry;
    const strokeWidth = squareSize * style.w;
    const edge = "rgba(8,12,20,0.55)";
    const edgeWidth = Math.max(1.5, squareSize * 0.028);
    // Express a point by its distance back from the tip and its lateral offset.
    const point = (back, side) =>
      `${bxEnd - ux * back + px * side},${byEnd - uy * back + py * side}`;

    if (style.dashed) {
      // A dark under-stroke keeps threat and combo arrows visible on light squares.
      const line = {
        x1: sx,
        y1: sy,
        x2: bx,
        y2: by,
        "stroke-linecap": "round",
        "stroke-dasharray": `${squareSize * 0.11} ${squareSize * 0.13}`
      };
      appendSvgElement(group, "line", { ...line, stroke: edge, "stroke-width": strokeWidth + edgeWidth });
      appendSvgElement(group, "line", { ...line, stroke: style.col, "stroke-width": strokeWidth });
      appendSvgElement(group, "path", {
        d: `M${point(0, 0)} L${point(head, head * 0.52)} L${point(head * 0.72, 0)} L${point(head, -head * 0.52)} Z`,
        fill: style.col,
        stroke: edge,
        "stroke-width": edgeWidth,
        "stroke-linejoin": "round",
        "paint-order": "stroke"
      });
      return;
    }

    // A single tapered path makes solid recommendations read as one continuous arrow.
    const tail = strokeWidth * 0.22, neck = strokeWidth * 0.5, wing = head * 0.54;
    appendSvgElement(group, "path", {
      d: `M${sx + px * tail},${sy + py * tail}` +
        ` L${point(head * 0.80, neck)} L${point(head, wing)} L${point(0, 0)}` +
        ` L${point(head, -wing)} L${point(head * 0.80, -neck)}` +
        ` L${sx - px * tail},${sy - py * tail}` +
        ` Q${sx - ux * tail * 2},${sy - uy * tail * 2} ${sx + px * tail},${sy + py * tail} Z`,
      fill: style.col,
      stroke: edge,
      "stroke-width": edgeWidth,
      "stroke-linejoin": "round",
      "paint-order": "stroke"
    });
  }

  // Estimates a compact badge size while retaining the existing truncation rules.
  function getArrowLabelMetrics(label, isOpeningTag, squareSize) {
    const fontSize = isOpeningTag ? Math.max(8, Math.min(11, squareSize * 0.105)) : squareSize * 0.13;
    const maxWidth = isOpeningTag ? squareSize * 2.15 : squareSize * 1.75;
    const displayLabel = String(label).length > (isOpeningTag ? 23 : 16)
      ? String(label).slice(0, isOpeningTag ? 21 : 14) + "…"
      : String(label);
    const dotWidth = fontSize * 1.1;
    const textWidth = displayLabel.length * fontSize * 0.57;
    const width = Math.min(maxWidth, Math.max(squareSize * 0.52, textWidth + dotWidth + 12));
    const height = isOpeningTag ? Math.max(17, fontSize * 1.75) : squareSize * 0.23;

    return { fontSize, displayLabel, dotWidth, textWidth, width, height };
  }

  // Creates the padded rectangle used to prevent neighboring labels from colliding.
  function getTagBox(x, y, width, height) {
    return { x: x - width / 2 - 3, y: y - height / 2 - 3, w: width + 6, h: height + 6 };
  }

  // Uses padded boxes rather than visible badge bounds to leave a small visual gap.
  function overlapsTagBox(box, placedBoxes) {
    return placedBoxes.some(other =>
      box.x < other.x + other.w && box.x + box.w > other.x &&
      box.y < other.y + other.h && box.y + box.h > other.y
    );
  }

  // Finds an in-bounds label position, preferring nearby gaps before a board-grid fallback.
  function findArrowLabelPosition(baseX, baseY, metrics, geometry, boardRect, squareSize, placedBoxes) {
    const { width, height } = metrics;
    const { ux, uy, px, py } = geometry;
    const candidates = [
      [px * squareSize * 0.42, py * squareSize * 0.42],
      [-px * squareSize * 0.42, -py * squareSize * 0.42],
      [-ux * squareSize * 0.58, -uy * squareSize * 0.58],
      [ux * squareSize * 0.48, uy * squareSize * 0.48],
      [px * squareSize * 0.78 - ux * squareSize * 0.30, py * squareSize * 0.78 - uy * squareSize * 0.30],
      [-px * squareSize * 0.78 - ux * squareSize * 0.30, -py * squareSize * 0.78 - uy * squareSize * 0.30],
      [0, -squareSize * 0.72],
      [0, squareSize * 0.72]
    ];

    // Test nearby positions first to keep each badge visually associated with its arrow.
    for (const [offsetX, offsetY] of candidates) {
      const x = Math.max(width / 2 + 3, Math.min(boardRect.width - width / 2 - 3, baseX + offsetX));
      const y = Math.max(height / 2 + 3, Math.min(boardRect.height - height / 2 - 3, baseY + offsetY));
      const box = getTagBox(x, y, width, height);
      if (!overlapsTagBox(box, placedBoxes)) return { x, y, box };
    }

    // Try a coarse board grid when labels cluster around the same destination square.
    const stepX = width + 10, stepY = height + 10;
    for (let y = height / 2 + 5; y <= boardRect.height - height / 2 - 5; y += stepY) {
      for (let x = width / 2 + 5; x <= boardRect.width - width / 2 - 5; x += stepX) {
        const box = getTagBox(x, y, width, height);
        if (!overlapsTagBox(box, placedBoxes)) return { x, y, box };
      }
    }

    // If the board is too crowded, keep the label in bounds even if it must overlap.
    const x = Math.max(width / 2 + 3, Math.min(boardRect.width - width / 2 - 3, baseX));
    const y = Math.max(height / 2 + 3, Math.min(boardRect.height - height / 2 - 3, baseY));
    return { x, y, box: getTagBox(x, y, width, height) };
  }

  // Draws the label badge and its color key without changing the label's source text.
  function drawArrowLabel(group, label, style, geometry, squareSize, boardRect, placedBoxes) {
    const isOpeningTag = openingBookActive;
    const metrics = getArrowLabelMetrics(label, isOpeningTag, squareSize);
    const { fontSize, displayLabel, dotWidth, textWidth, width, height } = metrics;
    const baseX = geometry.bxEnd - geometry.ux * (squareSize * 0.12);
    const baseY = geometry.byEnd - geometry.uy * (squareSize * 0.12);
    const position = findArrowLabelPosition(
      baseX, baseY, metrics, geometry, boardRect, squareSize, placedBoxes
    );
    placedBoxes.push(position.box);

    appendSvgElement(group, "rect", {
      x: position.x - width / 2,
      y: position.y - height / 2,
      width,
      height,
      rx: height * 0.34,
      fill: "rgba(15,20,30,0.92)",
      stroke: style.col,
      "stroke-opacity": 0.65,
      "stroke-width": 1
    });
    // The dot ties the badge to its arrow color while the text remains unchanged.
    appendSvgElement(group, "circle", {
      cx: position.x - width / 2 + dotWidth * 0.75,
      cy: position.y,
      r: fontSize * 0.26,
      fill: style.col
    });
    const text = appendSvgElement(group, "text", {
      x: position.x + dotWidth / 2,
      y: position.y,
      fill: "#F8FAFC",
      "font-size": fontSize + "px",
      "font-family": "Inter,system-ui,-apple-system,'Segoe UI',sans-serif",
      "font-weight": 600,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      textLength: Math.max(12, Math.min(textWidth, width - dotWidth - 10)),
      lengthAdjust: "spacingAndGlyphs"
    });
    text.style.fontVariantNumeric = "tabular-nums";
    text.textContent = displayLabel;
  }

  // Draws one complete move group and keeps each badge with its arrow.
  function drawArrowItem(overlay, arrow, squareSize, boardRect, placedBoxes) {
    const { a, b, st: style, lbl, laneOffset } = arrow;
    const geometry = getArrowGeometry(a, b, laneOffset, squareSize, style);
    const group = document.createElementNS(SVG_NS, "g");
    group.setAttribute("opacity", style.op);

    drawArrowBody(group, geometry, style, squareSize);
    if ((cfg.showScoreTag || openingBookActive) && lbl) {
      drawArrowLabel(group, lbl, style, geometry, squareSize, boardRect, placedBoxes);
    }
    overlay.appendChild(group);
  }

  // Removes the cached overlay and signature so the next draw can rebuild it.
  function removeArrowOverlay() {
    if (!svgEl) return;
    svgEl.remove();
    svgEl = null;
    lastSig = "";
  }

  // Orchestrates data collection, layout, and SVG rendering for the current board.
  function draw() {
    if (isChessAnalysisPage()) {
      removeArrowOverlay();
      return;
    }

    const board = getBoard();
    const { showBest, items } = getArrowItems(board);
    if (!items.length) {
      removeArrowOverlay();
      return;
    }

    const whiteAtBottom = isWhite(board);
    const boardRect = board.getBoundingClientRect();
    const squareSize = boardRect.width / 8;
    const fadeFactor = cfg.arrowFadeHover && boardHovered ? 0.40 : 1.0;
    const showTargetMarks = !!cfg.targetHighlight;
    // Include every display input so state changes trigger a redraw, but static frames are cheap.
    const signature = `${boardRect.left}|${boardRect.top}|${boardRect.width}|${whiteAtBottom}|${cfg.showScoreTag}|${openingBookActive}|${openingBookLabels.join("|")}|${showTargetMarks}|${fadeFactor}|` +
      items.map(item => `${item.m.from}${item.m.to}${item.lbl}${item.st.col}`).join(",");

    // Avoid rebuilding SVG nodes when the board and all visible arrow data are unchanged.
    if (signature === lastSig && svgEl) return;
    lastSig = signature;

    if (!svgEl) {
      svgEl = document.createElementNS(SVG_NS, "svg");
      svgEl.style.cssText = "position:fixed;pointer-events:none;overflow:visible;transition:opacity 0.18s ease;";
      ovShadow.appendChild(svgEl);
    }

    svgEl.style.opacity = String(fadeFactor);
    svgEl.setAttribute("width", boardRect.width);
    svgEl.setAttribute("height", boardRect.height);
    svgEl.setAttribute("viewBox", `0 0 ${boardRect.width} ${boardRect.height}`);
    svgEl.style.left = boardRect.left + "px";
    svgEl.style.top = boardRect.top + "px";
    // Rebuild children only after the signature indicates a visible change.
    svgEl.innerHTML = "";

    const getCenter = square => getSquareCenter(square, whiteAtBottom, squareSize);
    if (showBest && showTargetMarks && bestMoves[0]) {
      drawBestMoveMarks(svgEl, bestMoves[0], getCenter, squareSize);
    }

    const arrows = assignArrowLanes(items, getCenter, squareSize);
    const placedBoxes = [];
    arrows.forEach(arrow => drawArrowItem(svgEl, arrow, squareSize, boardRect, placedBoxes));
  }

  let tickTimer = null;
  let lastBoardRef = null;
  let lastPath = location.pathname;

  function scheduleTick(ms = 90, force = false) {
    if (tickTimer) {
      if (!force) return;
      clearTimeout(tickTimer);
      tickTimer = null;
    }
    tickTimer = setTimeout(() => { tickTimer = null; tick(force); }, ms);
  }

  function tick(force = false) {
    if (isChessAnalysisPage()) {
      clearArrows();
      lastBoardRef = null;
      return;
    }
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      syncUI();
      draw();
    }
    const board = getBoard();
    if (!board) {
      setOpeningBookActive(false);
      lastBoardRef = null;
      clearArrows();
      coachFloat.style.display = "none";
      return setStatus(T().stFindBoard);
    }
    if (board !== lastBoardRef) {
      setOpeningBookActive(false);
      lastBoardRef = board;
      lastKey = "";
      bestMoves = [];
      threat = null;
      moveAnalysis = null;
      pendingMoveReview = null;
      lastMoveReview = null;
      turnOverride = null;
      openingBookHistoryValid = false;
      boardState = { castle: { K: 1, Q: 1, k: 1, q: 1 }, prev: null, prevGrid: null, moveHistory: [], lastMove: null, count: 0, pawns: "", half: 0 };
      if (sf && ready) sf.postMessage("ucinewgame");
      attachObserver(board);
    }
    const b = readBoard(board);
    if (b.count < 2) {
      setOpeningBookActive(false);
      return setStatus(T().stWaitGame);
    }
    const playerWhite = isWhite(board);
    observe(b, playerWhite);
    if (!cfg.enabled) {
      setOpeningBookActive(false);
      coachFloat.style.display = "none";
      return setStatus(T().stOff);
    }
    if (!sf || !ready) return;
    if (job) {
      if (force || job.ctx.place !== b.place) stopJob();
      else return;
    }
    const turn = getTurnState(board, b, playerWhite);
    // A checked player must always receive legal evasions, even if Chess.com's
    // turn indicators/API temporarily report the opponent's turn.
    const playerInCheck = isKingAttacked(b.g, playerWhite);
    lastTurnTag = `${turn.turnWhite ? "Trắng" : "Đen"} đi [${turn.source}]${playerInCheck ? " | ĐANG BỊ CHIẾU" : ""}`;
    const analyzeMySideOnly = turn.isMyTurn || force || playerInCheck;
    const analyzeBothSides = !!cfg.alwaysAnalyze && !turn.isMyTurn && !force && !playerInCheck;
    const useOpeningBook = cfg.useBook;
    const sideToMoveWhite = playerInCheck ? playerWhite : (analyzeMySideOnly ? playerWhite : turn.turnWhite);
    const bridgeFen = getBridgeFenParts(board);
    const bridgeMatch = bridgeFen && bridgeFen.place === b.place && bridgeFen.turn === sideToMoveWhite;
    const c = boardState.castle;
    const cs = bridgeMatch ? bridgeFen.castle : (((c.K ? "K" : "") + (c.Q ? "Q" : "") + (c.k ? "k" : "") + (c.q ? "q" : "")) || "-");
    const ep = bridgeMatch ? bridgeFen.ep : epSquare(board, b, sideToMoveWhite);
    const openingPositionKeyNow = `${b.place} ${sideToMoveWhite ? "w" : "b"} ${cs} ${ep}`;
    const halfMoves = (bridgeMatch && bridgeFen.half !== null) ? bridgeFen.half : boardState.half;
    const modeTag = analyzeMySideOnly ? "mine" : (analyzeBothSides ? "both" : "opp_pred");
    const key = `${b.place}|${modeTag}|${sideToMoveWhite ? "w" : "b"}|${cs}|${ep}|m${cfg.maxMoves}|pv${cfg.multiPV}|d${cfg.maxDepth}|t${cfg.think}|h${cfg.hashMb}|th${cfg.threads}|eng${cfg.engineId}|elo${cfg.limitEngineElo ? cfg.targetElo : "max"}`;
    if (!force && key === lastKey) return;
    lastKey = key;

    if (useOpeningBook && playerWhite && b.place === START_FEN && boardState.moveHistory.length === 0 && turn.turnWhite) {
      setOpeningBookActive(true);
      bestMoves = [];
      threat = null;
      draw();
      if (cfg.coachMode && cfg.enabled) {
        coachFloat.style.display = "flex";
        coachDot.style.background = "#D98E2B";
        coachDot.style.boxShadow = "0 0 6px #D98E2B";
        coachTitle.textContent = cfg.lang === "en" ? "Opening starts with White" : "Khai cuộc bắt đầu với Trắng";
        coachBody.textContent = cfg.lang === "en"
          ? "Play White's first move to start opening-book suggestions."
          : "Hãy đi nước đầu tiên của Trắng để bắt đầu gợi ý từ sách khai cuộc.";
        coachList.replaceChildren();
      }
      setStatus(cfg.lang === "en"
        ? "Opening book starts after White's first move."
        : "Sách khai cuộc bắt đầu sau nước đầu tiên của Trắng.");
      return;
    }

    if (!analyzeMySideOnly && !analyzeBothSides) {
      const oppBookEntry = findOpeningBookEntry(boardState.moveHistory, sideToMoveWhite, openingPositionKeyNow);
      if (useOpeningBook && oppBookEntry && !(pendingMoveReview && pendingMoveReview.afterPlace === b.place)) {
        setOpeningBookActive(true, oppBookEntry.plyCount);
        const rawOppList = Array.isArray(oppBookEntry) ? oppBookEntry : (oppBookEntry.moves || []);
        const oppPreds = sanitizeMoves(rawOppList, sideToMoveWhite);
        if (pendingMoveReview && pendingMoveReview.afterPlace === b.place) {
          lastMoveReview = {
            status: "unavailable",
            move: pendingMoveReview.move,
            playerWhite: pendingMoveReview.playerWhite
          };
          pendingMoveReview = null;
        }
        bestMoves = [];
        threat = oppPreds[0]
          ? { from: oppPreds[0].from, to: oppPreds[0].to, scoreText: oppPreds[0].scoreText, openingName: oppPreds[0].openingName }
          : null;
        const isVi = cfg.lang !== "en";
        const isVariation = openingBookPlyCount >= 6;
        const openingNames = [...new Set(oppPreds.map((move) => getCompactOpeningLabel(move)).filter(Boolean))].slice(0, 3);
        openingBookLabels = openingNames;
        draw();
        updateCoachCard(b.g, null, playerWhite, true, oppPreds);
        const predTxt = `${isVi
          ? (isVariation ? "Biến khai cuộc đối thủ: " : "Khai cuộc đối thủ: ")
          : (isVariation ? "Opponent variation: " : "Opponent opening: ")}${openingNames.join(", ")}`;
        setStatus(predTxt);
        return;
      }
      setOpeningBookActive(false);
      bestMoves = [];
      threat = null;
      draw();
      updateCoachCard(b.g, null, playerWhite, true, null);
      cur = { place: b.place, g: b.g, cs, ep, half: halfMoves, white: sideToMoveWhite, playerWhite, isMyTurn: false, key };
      pendingThreatAfterBest = false;
      runJob("opp_predict", false);
      return;
    }

    const bookEntry = findOpeningBookEntry(boardState.moveHistory, sideToMoveWhite, openingPositionKeyNow);
    if (useOpeningBook && bookEntry) {
      setOpeningBookActive(true, bookEntry.plyCount);
      const rawBookList = Array.isArray(bookEntry) ? bookEntry : (bookEntry.moves || []);
      const posOpName = bookEntry.posName ? (cfg.lang === "en" ? bookEntry.posName.en : bookEntry.posName.vi) : "";
      const enrichedList = rawBookList.map(item => ({ ...item, posOpeningName: posOpName }));
      const bookMoves = sanitizeMoves(enrichedList, sideToMoveWhite);
      const isVi = cfg.lang !== "en";
      const isVariation = openingBookPlyCount >= 6;
      const openingNames = [...new Set(bookMoves.map((move) => getCompactOpeningLabel(move)).filter(Boolean))].slice(0, 3);
      openingBookLabels = openingNames;
      const bookStatus = `${isVi
        ? (isVariation ? "Biến khai cuộc: " : "Khai cuộc: ")
        : (isVariation ? "Opening variation: " : "Opening: ")}${openingNames.join(" | ")}`;
      threat = null;
      revealResults(b.g, bookMoves, sideToMoveWhite, bookStatus, bookMoves);
      return;
    }

    setOpeningBookActive(false);
    cur = { place: b.place, g: b.g, cs, ep, half: halfMoves, white: sideToMoveWhite, playerWhite, isMyTurn: turn.isMyTurn, key };
    bestMoves = []; threat = null;
    draw();

    if (force) {
      pendingThreatAfterBest = cfg.showThreat && cfg.speedProfile !== "bullet";
      runJob("best", true);
    } else if (cfg.showThreat && cfg.speedProfile !== "bullet") {
      pendingThreatAfterBest = false;
      runJob("threat", false);
    } else {
      pendingThreatAfterBest = false;
      runJob("best", false);
    }
  }

  let obs = null, obsTarget = null, bodyObs = null, moveListObs = null, moveListTarget = null;
  function attachMoveListObserver() {
    const ml = [...document.querySelectorAll("wc-simple-move-list, wc-move-list, wc-horizontal-move-list, wc-vertical-move-list, [class*='move-list']")]
      .find(e => e.getBoundingClientRect().width > 0) || document.querySelector("wc-simple-move-list, wc-move-list, wc-horizontal-move-list");
    const rootMl = ml ? (ml.shadowRoot || ml) : null;
    if (rootMl === moveListTarget) return;
    if (moveListObs) { moveListObs.disconnect(); moveListObs = null; }
    moveListTarget = rootMl;
    if (!rootMl) return;
    moveListObs = new MutationObserver(() => scheduleTick(60));
    moveListObs.observe(rootMl, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-ply", "class"] });
  }

  function attachObserver(board) {
    if (board === obsTarget) return;
    if (obs) obs.disconnect();
    obsTarget = board;
    const targetNode = board.shadowRoot || board;
    obs = new MutationObserver(() => scheduleTick(90));
    obs.observe(targetNode, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "transform"] });
    if (board.shadowRoot) {
      obs.observe(board, { attributes: true, attributeFilter: ["data-mc-fen", "data-mc-turn", "class", "style"] });
    }
    attachMoveListObserver();
    board.addEventListener("pointerenter", () => { boardHovered = true; draw(); });
    board.addEventListener("pointerleave", () => { boardHovered = false; draw(); });
    board.addEventListener("touchstart", () => { boardHovered = true; draw(); }, { passive: true });
    board.addEventListener("touchend", () => { setTimeout(() => { boardHovered = false; draw(); }, 400); }, { passive: true });
  }

  bodyObs = new MutationObserver(() => {
    const b = getBoard();
    if (b && b !== lastBoardRef) scheduleTick(80);
    attachMoveListObserver();
  });
  if (document.body) {
    bodyObs.observe(document.body, { childList: true, subtree: true });
  }

  installTurnBridge();
  attachMoveListObserver();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleTick(120, false);
  });

  window.addEventListener("resize", () => {
    if (cfg.fx !== null && cfg.fy !== null) {
      const pos = applyFabPosition(Number(cfg.fx), Number(cfg.fy));
      cfg.fx = pos.x; cfg.fy = pos.y;
    }
    if (shown && panelMovedManually && cfg.px !== null && cfg.py !== null) {
      const pos = applyPanelPosition(Number(cfg.px), Number(cfg.py));
      cfg.px = pos.x; cfg.py = pos.y;
    }
    requestAnimationFrame(draw);
  });
  window.addEventListener("scroll", () => requestAnimationFrame(draw), true);
  setInterval(() => tick(false), 850);
})();
