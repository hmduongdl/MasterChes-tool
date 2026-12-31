// ==UserScript==
// @name         Hồ Đào Chess
// @namespace    hutao-chessonlybot
// @version      12.1.0
// @match        https://www.chess.com/play/computer
// @match        https://www.chess.com/*
// @match        https://www.chess.com/play/computer?*
// @match        https://chess.com/play/computer*
// @match        https://www.chess.com/puzzles*
// @match        https://chess.com/puzzles*
// @match        https://lichess.org/*
// @run-at       document-idle
// @sandbox      JavaScript
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_openInTab
// @grant        GM_info
// @updateURL    https://raw.githubusercontent.com/nguyenlongco102-design/hu-tao-chess/main/ho-dao-chess.user.js
// @downloadURL  https://raw.githubusercontent.com/nguyenlongco102-design/hu-tao-chess/main/ho-dao-chess.user.js
// @connect      cdnjs.cloudflare.com
// @connect      cdn.jsdelivr.net
// @connect      *
// ==/UserScript==

// 12.1 (userscript): Antiban tích hợp + tăng tốc tư duy.
//  - Nhịp người: nghĩ theo phân phối, mỏi dần, nghỉ giữa ván, sàn phản ứng, ms "bẩn".
//  - Chuột người: Bezier, vượt đích, hover, giữ chuột.
//  - Nước như người: thỉnh thoảng kém hơn tốt nhất theo Elo, phá chuỗi hoàn hảo.
//  - Nhanh hơn: dừng sớm khi PV ổn định, hâm nóng engine khi địch nghĩ, quét 250ms, bớt setoption.
//  - Hồ sơ nhanh trong mục Antiban: An toàn tối đa / Cân bằng / Nhanh.

// Tính năng đổi IP (chrome.proxy) chỉ có trong tiện ích Chrome, không chạy được trên Tampermonkey.
// Đoạn giả lập dưới đây làm các lệnh đó trả về "không khả dụng" thay vì gây lỗi.
var chrome = { runtime: { lastError: null, sendMessage: function (m, cb) { if (typeof cb === "function") setTimeout(function () { cb({ ok: false }); }, 0); } } };


// ===== smart-play.js (Chơi thông minh kiểu Allie) =====
// Chơi thông minh kiểu Allie: phần tính toán thuần (không đụng DOM), content.js gọi qua window.HTS_SMART.
// Rút từ cách Allie (CMU) chơi giống người: bốc trước thời gian nghĩ, tìm vừa trong thời gian đó,
// chọn nước bằng xác suất nghiêng về nước tốt (độ nghiêng theo Elo và độ khó), đầu hàng / đề nghị hoà như người.
// Hằng số độ nghiêng (RULES) lấy nguyên từ calibration.py của Allie 2.1. Các phần còn lại là bản xấp xỉ
// vì tiện ích không có mô hình Allie (đầu thời gian / giá trị): xem ghi chú từng hàm.
(function (root) {
  "use strict";

  // BETA0, GAMMA, DELTA, ETA, FLOOR theo loại ván: bullet, blitz, rapid, classical (calibration.RULES)
  var RULES = [
    [0.1, 2.0, 1.0, 0.5, 0.1],
    [0.196, 2.5, 1.0, 0.5, 0.2],
    [0.125, 3.0, 0.5, 0.25, 0.1],
    [0.196, 3.0, 0.5, 0.0, 0.0]
  ];
  var MARGIN = 0.3;      // giây: tìm kiếm kết thúc sớm hơn thời gian nghĩ (calibration.MARGIN)
  var LAG = 0.15;        // giây: độ trễ bấm quân trừ khỏi thời gian bốc (Allie trừ 0,3 s độ trễ mạng của Lichess)
  var RESERVE = 5;       // giây dự phòng đồng hồ khi chờ
  // Trung vị và phân vị 90 thời gian nghĩ của người theo loại ván (README bot Allie, bảng think time)
  var MEDIAN = [1, 2, 5, 9];
  var SIGMA = 0.8;       // độ rộng log-chuẩn của thời gian nghĩ tại một thế cụ thể (xấp xỉ, không phải đầu thời gian của Allie)

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // Loại ván theo thời gian gốc (giây): <180 bullet, <480 blitz, <1500 rapid, còn lại classical
  function fmtOf(baseSec) {
    if (!(baseSec > 0)) return 2;
    return baseSec < 180 ? 0 : baseSec < 480 ? 1 : baseSec < 1500 ? 2 : 3;
  }

  // Độ nghiêng β: nguyên công thức calibration.beta, t = thời gian nghĩ kỳ vọng (giây)
  function beta(rating, t, fmt) {
    var r = RULES[clamp(fmt | 0, 0, 3)], x = (rating - 1700) / 1000;
    return r[0] * Math.exp(r[1] * x) * Math.pow(Math.max(t, 0.05) / 10, r[2] + r[3] * x) + r[4];
  }

  // Hệ số độ khó của thế theo đặc điểm rẻ, biết TRƯỚC khi tìm kiếm (0.2..2.8). Xấp xỉ cho đầu thời gian của Allie.
  function contextFactor(o) {
    var f = 1, full = o.full || 1;
    if (full <= 4) f *= 0.35; else if (full <= 8) f *= 0.5; else if (full <= 12) f *= 0.7;
    if (o.recap) f *= 0.5;                       // vừa bị ăn quân: ăn lại thường nhanh
    if (o.threat) f *= 1.5;                      // đang bị đe doạ: nghĩ lâu hơn
    if (o.pcs && o.pcs <= 10) f *= 1.2;          // tàn cuộc
    var S = o.clock;
    if (S !== null && S !== undefined) {
      var rt = S / Math.max(o.clock0 || S, 1);
      if (S < 10) f *= 0.3; else if (S < 20) f *= 0.45; else if (S < 40) f *= 0.65;
      else if (S < 90 && rt < 0.5) f *= 0.85;
      else if (S > 240 && rt > 0.6) f *= 1.25; else if (S > 120 && rt > 0.6) f *= 1.1;
    }
    return clamp(f, 0.2, 2.8);
  }

  // Trần thời gian chờ theo đồng hồ (giây): không quá nửa đồng hồ trên mức dự phòng 5 s
  // (một phần tư khi dưới 1 phút, nội suy giữa 1 và 2 phút), cộng số giây cộng thêm, không quá đồng hồ trên mức dự phòng.
  function clockCap(clock, inc) {
    if (clock === null || clock === undefined) return Infinity;
    var avail = Math.max(clock - RESERVE, 0);
    var frac = clock < 60 ? 0.25 : clock >= 120 ? 0.5 : 0.25 + 0.25 * (clock - 60) / 60;
    return Math.min(avail * frac + (inc || 0), avail);
  }

  // Bốc thời gian nghĩ (giây). Nước đầu mỗi bên: 0,5 đến 2 s. Còn lại: log-chuẩn quanh trung vị của loại ván x độ khó x nhịp.
  // rnd1, rnd2: hai số ngẫu nhiên (0,1) (tiêm vào để kiểm thử).
  function draw(o, rnd1, rnd2) {
    var u1 = rnd1 === undefined ? Math.random() : rnd1, u2 = rnd2 === undefined ? Math.random() : rnd2;
    var pace = o.pace > 0 ? o.pace : 1, t, mean;
    var cap = clockCap(o.clock, o.inc);
    if (o.first) {
      t = (0.5 + 1.5 * u1) * pace; mean = 1.25 * pace;
    } else {
      var med = MEDIAN[clamp(o.fmt | 0, 0, 3)] * (o.factor || 1) * pace;
      var z = Math.sqrt(-2 * Math.log(Math.max(u1, 1e-12))) * Math.cos(2 * Math.PI * u2);   // Box-Muller
      t = med * Math.exp(SIGMA * z);
      mean = med * Math.exp(SIGMA * SIGMA / 2);
    }
    var capped = t > cap;
    t = Math.min(t, cap);
    t = Math.max(t - LAG, 0.1);
    return { t: t, mean: mean, capped: capped };
  }

  // Thời gian tìm kiếm (ms): vừa trong thời gian nghĩ bớt MARGIN, không quá một phần mười đồng hồ trên mức dự phòng 1 s, không quá capMs.
  function searchMs(t, clock, capMs) {
    var ms = (t - MARGIN) * 1000;
    if (clock !== null && clock !== undefined) ms = Math.min(ms, Math.max(clock - 1, 0) / 10 * 1000);
    return Math.round(clamp(ms, 100, capMs || 6000));
  }

  // Độ mềm của phân phối tiên nghiệm cho Stockfish (cp). Elo thấp mềm hơn: nước kém hơn vẫn có cơ hội được chọn.
  function tau(rating) { return clamp(40 + (3000 - rating) * 0.12, 40, 300); }

  // Giá trị log-odds của một điểm cp (góc nhìn người đi): v = arctanh(0.98 (W - L)), W - L xấp xỉ 2p - 1
  function logOdds(cp) {
    var c = clamp(cp, -1500, 1500), p = 1 / (1 + Math.pow(10, -c / 400));
    return 0.5 * Math.log((1 + 0.98 * (2 * p - 1)) / (1 - 0.98 * (2 * p - 1)));
  }

  // Chọn nước: pi ~ prior * exp(beta * v).
  //  cands: [{uci, s (cp, góc nhìn bot), mate}] sắp giảm dần theo s.
  //  Stockfish: prior = softmax(s / tau) (không có chính sách người, nên điểm vừa là tiên nghiệm vừa là giá trị).
  //  Maia: điểm các nước phụ = điểm nước đầu - 30 x chênh logit, nên prior = exp((s - s0) / 30) chính là chính sách của Maia.
  // rnd: số ngẫu nhiên (0,1).
  function pick(cands, o, rnd) {
    if (!cands || cands.length < 2) return null;
    var top = cands[0], pool = [], i, c;
    var topLoses = top.mate !== null && top.mate !== undefined && top.mate < 0;
    for (i = 0; i < cands.length; i++) {
      c = cands[i];
      if (!o.maia) {
        if (!topLoses && c.mate !== null && c.mate !== undefined && c.mate < 0) continue;   // không chọn nước bị chiếu hết
        if (top.s > -300 && top.s - c.s > 600) continue;                                    // không tự sát khi không bắt buộc
      }
      pool.push(c);
    }
    if (pool.length < 2) return null;
    var T = o.maia ? 30 : tau(o.R), b = o.beta, z = [], mx = -Infinity;
    for (i = 0; i < pool.length; i++) {
      z.push((pool[i].s - top.s) / T + b * logOdds(pool[i].s));
      if (z[i] > mx) mx = z[i];
    }
    var w = [], sum = 0;
    for (i = 0; i < pool.length; i++) { w.push(Math.exp(z[i] - mx)); sum += w[i]; }
    var r = (rnd === undefined ? Math.random() : rnd) * sum, k = pool.length - 1;
    for (i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) { k = i; break; } }
    var probs = w.map(function (x) { return x / sum; });
    return { uci: pool[k].uci, index: k, p: probs[k], probs: probs, pool: pool };
  }

  // Xác suất thua theo điểm cp của bot (xấp xỉ: Allie dùng đầu thắng/hoà/thua của mô hình)
  function pLoss(cp) { return 1 / (1 + Math.exp((cp + 150) / 150)); }

  // Xác suất đầu hàng ở lượt này. Theo Allie: không trước nước thứ 20 (ply), không khi P(thua) dưới 0,57.
  // Mức hazard là xấp xỉ: tăng theo P(thua), tối đa 0,2 mỗi lượt.
  function resignHazard(pl, ply) {
    if (ply < 20 || pl < 0.57) return 0;
    return 0.2 * Math.pow((pl - 0.57) / 0.43, 2);
  }

  // Có đề nghị hoà lượt này không: từ ply 20, thế gần cân, tàn cuộc hoặc ván dài, cách lần trước >= 12 ply, tối đa 2 lần.
  function drawOffer(o, rnd) {
    if (o.ply < 20 || o.n >= 2 || o.ply - o.last < 12) return false;
    if (Math.abs(o.cp) > 40) return false;
    if (!(o.pcs <= 14 || o.ply >= 60)) return false;
    return (rnd === undefined ? Math.random() : rnd) < 0.05;
  }

  var api = {
    RULES: RULES, MARGIN: MARGIN, LAG: LAG,
    fmtOf: fmtOf, beta: beta, contextFactor: contextFactor, clockCap: clockCap, draw: draw, searchMs: searchMs,
    tau: tau, logOdds: logOdds, pick: pick, pLoss: pLoss, resignHazard: resignHazard, drawOffer: drawOffer
  };
  root.HTS_SMART = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

// ===== antiban.js (Antiban Engine v2.0) =====
// antiban.js - HTS Antiban Engine v2.0
// Lớp chống phát hiện + mô phỏng hành vi người. Thuần tính toán, không đụng DOM, không đụng engine.
// content.js gọi qua window.HTS_AB.
//
// Gồm bốn trụ:
//  1) NHỊP: mỗi ván một "nhịp thở" riêng; thời gian nghĩ log-chuẩn quanh mốc Allie/độ trễ,
//     mỏi dần theo số nước, thỉnh thoảng bốc nhanh hoặc nghĩ lâu bất thường, nghỉ giữa ván,
//     sàn phản ứng (không trả lời nhanh hơn mắt người đọc bàn cờ), làm tròn "bẩn" để không lộ ms tròn.
//  2) CHUỘT: đường Bezier bậc 3 có giật tay, vượt đích rồi chỉnh lại, thời gian giữ chuột,
//     khoảng hover trước khi nhấn.
//  3) CHẤT LƯỢNG NƯỚC: thỉnh thoảng chọn nước kém hơn nước tốt nhất một chút theo Elo,
//     ép phá chuỗi "nước hoàn hảo" quá dài; không bao giờ tự sát hay bỏ chiếu hết đã thấy.
//  4) BÁO CÁO: report() cho giao diện hiển thị nhịp nghĩ trung bình, độ lệch, số nước hơi kém.
(function (root) {
  "use strict";

  // ---------- RNG: xorshift128, hạt giống từ crypto nếu có ----------
  var s0 = 0x9e3779b9, s1 = 0x243f6a88, s2 = 0xb7e15162, s3 = 0xdeadbeef;
  (function seed() {
    try {
      var c = root.crypto || (typeof crypto !== "undefined" ? crypto : null);
      if (c && c.getRandomValues) {
        var a = new Uint32Array(4); c.getRandomValues(a);
        s0 = a[0] || s0; s1 = a[1] || s1; s2 = a[2] || s2; s3 = a[3] || s3;
      }
    } catch (e) {}
    var t = Date.now() ^ Math.floor(Math.random() * 0x100000000);
    s0 ^= t; s1 ^= t >>> 7; s2 ^= t >>> 13; s3 ^= t >>> 21;
  })();
  function rnd() {
    var t = s1 << 9;
    t ^= s0; s0 = ((s0 & 0xfffffffe) << 12) ^ (s2 >>> 11);
    s1 = ((s1 & 0xfffffff8) << 4) ^ (t >>> 21);
    s2 = ((s2 & 0xfffffff0) << 7) ^ (s3 >>> 17);
    s3 = (s3 >>> 9) ^ (t >>> 7);
    return ((s3 >>> 0) % 1000000) / 1000000;
  }
  function ri(a, b) { return a + Math.floor(rnd() * (b - a + 1)); }
  function rf(a, b) { return a + rnd() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function gauss() {   // Box-Muller
    var u = Math.max(rnd(), 1e-12), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function lognormal(med, sigma) { return med * Math.exp(sigma * gauss()); }
  // Làm tròn "bẩn": tránh ms tròn 10/50/100 - dấu vết của máy
  function deround(ms) {
    var n = Math.max(1, Math.round(ms));
    n = Math.floor(n / 10) * 10 + ri(1, 9);
    if (n % 100 === 0) n += ri(3, 17);
    return n;
  }

  // ---------- Đường di chuột ----------
  // Trả về { pts: [{x,y,t}], dur } từ (x0,y0) tới (x1,y1).
  // Bezier bậc 3, hai điểm điều khiển lệch vuông góc, nhiễu tay 0,6..1,8 px;
  // 35% vượt đích 3..9 px rồi quay lại.
  function glide(x0, y0, x1, y1, opt) {
    opt = opt || {};
    var dx = x1 - x0, dy = y1 - y0, d = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / d, uy = dy / d, px = -uy, py = ux;
    var bend1 = rf(0.06, 0.22) * d * (rnd() < 0.5 ? -1 : 1);
    var bend2 = rf(0.04, 0.16) * d * (rnd() < 0.5 ? -1 : 1);
    var ax = x0 + dx * rf(0.18, 0.38), ay = y0 + dy * rf(0.18, 0.38);
    var bx = x0 + dx * rf(0.62, 0.84), by = y0 + dy * rf(0.62, 0.84);
    var c1 = { x: ax + px * bend1, y: ay + py * bend1 };
    var c2 = { x: bx + px * bend2, y: by + py * bend2 };
    var n = clamp(Math.round(d / 26) + ri(3, 6), 7, 28);
    var dur = clamp(d * rf(0.42, 0.72) + ri(55, 135), 95, 560);
    if (opt.slow) dur *= rf(1.2, 1.6);
    var pts = [], i, t, mt, x, y, wob;
    for (i = 1; i <= n; i++) {
      t = i / n;
      mt = 1 - t;
      x = mt * mt * mt * x0 + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * x1;
      y = mt * mt * mt * y0 + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * y1;
      wob = rf(-1.8, 1.8) * (i === n ? 0.25 : 1);
      x += wob; y += rf(-1.4, 1.4) * (i === n ? 0.25 : 1);
      pts.push({ x: x, y: y, t: Math.round(dur * ease(t)) });
    }
    // vượt đích rồi chỉnh: 2 điểm, tổng 70..190 ms
    if (d > 40 && rnd() < 0.35) {
      var over = rf(3, 9), back = Math.round(dur + rf(70, 140));
      pts.push({ x: x1 + ux * over + rf(-1.2, 1.2), y: y1 + uy * over + rf(-1.2, 1.2), t: Math.round(dur * 0.82 + (back - dur) * 0.45) });
      pts.push({ x: x1 + rf(-0.8, 0.8), y: y1 + rf(-0.8, 0.8), t: back });
      dur = back;
    }
    return { pts: pts, dur: dur };
  }
  function ease(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  // Hover trước khi nhấn + thời gian giữ chuột
  function clickTiming() { return { hover: ri(38, 130), press: ri(55, 132) }; }

  // ---------- Phiên chơi ----------
  // Mỗi ván một phiên: giữ nhịp thở riêng, mức mỏi riêng, chuỗi hoàn hảo riêng.
  function Session(o) {
    o = o || {};
    this.id = Date.now().toString(36) + "-" + ri(1000, 9999);
    this.t0 = Date.now();
    this.moves = 0;
    this.think = [];            // log giây
    this.lastMs = 0;
    this.perfect = 0;
    this.imperfect = 0;
    this.fatigue = 0;
    this.breakAt = ri(9, 16);   // nghỉ ngắn sau ~n nước
    this.breaks = 0;
    this.style = rnd() < 0.5 ? "steady" : "streaky";
    this.elo = clamp(+o.elo || 1600, 250, 3500);
    this.wake = rf(0.9, 1.12);  // nhịp gốc của ván này
    this.fatigueRate = rf(0.004, 0.011);
    this.turnMove = 0;
  }
  Session.prototype.setElo = function (e) { if (isFinite(+e) && +e > 0) this.elo = clamp(+e, 250, 3500); };

  // Kế hoạch thời gian nghĩ từ mốc cơ sở (giây) do Allie/độ trễ đưa vào.
  // o: { first, clock, minReact, fatigue, breaks }
  Session.prototype.planThink = function (baseSec, o) {
    o = o || {};
    var useFatigue = o.fatigue !== false, useBreaks = o.breaks !== false;
    var base = Math.max(0.15, +baseSec || 1);
    var f = this.wake * (1 + (useFatigue ? this.fatigue * 0.22 : 0));
    // người có lúc bốc nhanh, lúc lâu bất thường
    var r = rnd(), burst = 1;
    if (this.moves > 2) {
      if (r < 0.11) burst = rf(0.5, 0.68);
      else if (r < 0.17) burst = rf(1.45, 1.9);
    }
    var t = lognormal(base * f * burst, 0.13);
    // nước đầu: đọc bàn cờ rồi mới đi
    if (o.first) t = clamp(t, (o.minReact || 300) / 1000, 2.6);
    // nghỉ giữa ván: như nhìn ra ngoài / uống nước
    var added = 0;
    if (useBreaks && this.moves >= this.breakAt) {
      added = rf(0.35, 1.0);
      this.breaks++;
      this.breakAt = this.moves + ri(10, 20);
    }
    t += added;
    // trần theo đồng hồ
    var clk = o.clock;
    if (clk !== null && clk !== undefined && clk > 0) t = Math.min(t, Math.max(0.35, clk * (clk < 30 ? 0.10 : 0.22)));
    // sàn phản ứng
    t = Math.max(t, ((o.minReact || 300) + ri(40, 160)) / 1000);
    // chống lặp đúng một con số
    var ms = deround(t * 1000);
    if (Math.abs(ms - this.lastMs) < 55) ms += (rnd() < 0.5 ? -1 : 1) * ri(60, 160);
    ms = Math.max(180, ms);
    this.record(ms);
    return ms / 1000;
  };
  // Với đường không phải Allie: chỉ thêm nhiễu + sàn, không nhân hệ số lớn
  Session.prototype.planWait = function (ms, o) {
    o = o || {};
    var v = Math.max(0, +ms || 0);
    if (v <= 0) return 0;
    v *= rf(0.9, 1.12);
    v = Math.max(v, (o.minReact || 300) + ri(20, 120));
    var out = deround(v);
    if (Math.abs(out - this.lastMs) < 45) out += (rnd() < 0.5 ? -1 : 1) * ri(50, 130);
    return Math.max(150, out);
  };
  // Đảm bảo tổng thời gian từ lúc tới lượt >= sàn phản ứng
  Session.prototype.reactFloor = function (sinceTurnMs, minReact) {
    var need = (minReact || 300) + ri(10, 90);
    var left = need - Math.max(0, sinceTurnMs || 0);
    return left > 0 ? Math.round(left) : 0;
  };
  Session.prototype.record = function (ms) {
    this.moves++;
    this.lastMs = ms;
    this.think.push(ms / 1000);
    if (this.think.length > 120) this.think.shift();
    this.fatigue = Math.min(1, this.fatigue + this.fatigueRate);
  };
  // Cổng chất lượng: thỉnh thoảng chọn nước kém hơn nước tốt nhất một chút,
  // đúng kiểu người; ép sau chuỗi "hoàn hảo" quá dài. Không bao giờ chọn nước thua ngay.
  // Trả về chỉ số trong cands (>=1) hoặc -1 = giữ nước tốt nhất.
  Session.prototype.qualityPick = function (cands, elo, o) {
    if (!cands || cands.length < 2) return -1;
    o = o || {};
    var e = clamp(+elo || this.elo, 250, 3500);
    var top = cands[0];
    var pImp = e >= 2600 ? 0.02 : e >= 2200 ? 0.045 : e >= 1800 ? 0.08 : e >= 1400 ? 0.14 : e >= 1000 ? 0.21 : 0.28;
    var limit = e >= 2400 ? 8 : e >= 2000 ? 6 : e >= 1600 ? 4 : 3;
    var force = this.perfect >= limit && e < 2400;
    if (!force && rnd() >= pImp) { this.perfect++; return -1; }
    var pool = [], i, c, drop, want = rf(35, e >= 1800 ? 110 : 170);
    for (i = 1; i < cands.length; i++) {
      c = cands[i];
      if (c.mate !== null && c.mate !== undefined) continue;          // bỏ nước chiếu hết / bị chiếu hết
      drop = top.s - c.s;
      if (drop < 22 || drop > (e >= 1800 ? 150 : 220)) continue;
      if (c.s <= -150) continue;                                       // không tự đẩy vào thế thua
      if (top.s < -250 && drop > 90) continue;                         // đang thua thì đừng tự bóp
      if (o.protectWin && top.s >= 500 && drop > 60) continue;         // đang thắng lớn: đừng phá
      pool.push({ i: i, d: Math.abs(drop - want), drop: drop });
    }
    if (!pool.length) { this.perfect++; return -1; }
    pool.sort(function (a, b) { return a.d - b.d; });
    var pick = pool[rnd() < 0.7 ? 0 : ri(0, pool.length - 1)];
    this.perfect = 0; this.imperfect++;
    return pick.i;
  };
  Session.prototype.report = function () {
    var n = this.think.length, sum = 0, i, mean, sd = 0;
    for (i = 0; i < n; i++) sum += this.think[i];
    mean = n ? sum / n : 0;
    for (i = 0; i < n; i++) sd += Math.pow(this.think[i] - mean, 2);
    sd = n ? Math.sqrt(sd / n) : 0;
    return {
      id: this.id, moves: this.moves, mean: mean, sd: sd,
      imperfect: this.imperfect, breaks: this.breaks,
      style: this.style, fatigue: this.fatigue,
      text: "Antiban: " + this.moves + " nước · nghĩ TB " + mean.toFixed(1) + "s · lệch " + sd.toFixed(1) +
            "s · nước hơi kém " + this.imperfect + (this.breaks ? " · nghỉ " + this.breaks : "")
    };
  };

  // ---------- Hồ sơ nhanh: áp giá trị cho các công tắc trong content.js ----------
  // safe  = tối đa giống người, chấp nhận chậm hơn
  // balanced = mặc định
  // fast  = ưu tiên tốc độ, vẫn giữ lớp chống phát hiện cơ bản
  var PRESETS = {
    safe:     { abMinReact: 420, abFatigue: true,  abBreaks: true,  abMouse: true, abQuality: true,  alPace: 115, earlyStop: false, ponder: true,  alMaxMs: 5200 },
    balanced: { abMinReact: 300, abFatigue: true,  abBreaks: true,  abMouse: true, abQuality: true,  alPace: 100, earlyStop: true,  ponder: true,  alMaxMs: 4500 },
    fast:     { abMinReact: 190, abFatigue: false, abBreaks: false, abMouse: true, abQuality: false, alPace: 85,  earlyStop: true,  ponder: true,  alMaxMs: 3600 }
  };

  // ---------- API ----------
  var api = {
    Session: Session,
    newSession: function (o) { return new Session(o); },
    glide: glide,
    clickTiming: clickTiming,
    deround: deround,
    rnd: rnd,
    ri: ri,
    rf: rf,
    PRESETS: PRESETS,
    describe: function (key) {
      return key === "safe" ? "An toàn tối đa" : key === "fast" ? "Nhanh" : "Cân bằng";
    }
  };
  root.HTS_AB = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);


(function () {
  "use strict";

  var SF10 = "https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js";
  var SF16_JS = "https://cdn.jsdelivr.net/npm/stockfish@16.0.0/src/stockfish-nnue-16-single.js";
  var SF16_WASM = "https://cdn.jsdelivr.net/npm/stockfish@16.0.0/src/stockfish-nnue-16-single.wasm";
  var SF19_JS = "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.js";
  var SF19_WASM = "https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/stockfish-19-lite-single.wasm";
  var ENG = {
    sf10: { label: "Stockfish 10 (nhẹ / ổn định)", short: "SF10", js: SF10, wasm: null, fb: null, eloMin: 800, eloMax: 2800 },
    sf16: { label: "Stockfish 16 NNUE (mạnh)", short: "SF16 NNUE", js: SF16_JS, wasm: SF16_WASM, fb: "sf10", eloMin: 1320, eloMax: 3190 },
    sf19: { label: "Stockfish 19 (lite, mới nhất)", short: "SF19", js: SF19_JS, wasm: SF19_WASM, fb: "sf16", eloMin: 1320, eloMax: 3190 }
  };
  // "Cực hạn": bản Stockfish mới nhất (bản đầy đủ) tải về và lưu trong IndexedDB của trình duyệt
  ENG.max = { label: "Cực hạn (chưa tải)", short: "Cực hạn", js: null, wasm: null, fb: "sf19", eloMin: 1320, eloMax: 3190 };
  ENG.maia5  = { label: "Maia-3 5M (giống người lite)", short: "Maia-3 5M",  js: null, wasm: null, fb: "sf16", eloMin: 600, eloMax: 2600, maia: true };
  ENG.maia23 = { label: "Maia-3 23M (giống người)",     short: "Maia-3 23M", js: null, wasm: null, fb: "sf16", eloMin: 600, eloMax: 2600, maia: true };
  ENG.hybrid = { label: "Kết hợp (Maia + Stockfish)",   short: "Maia+SF",    js: null, wasm: null, fb: "sf16", eloMin: 600, eloMax: 2600, maia: true, hybrid: true };
  var maxMeta = null;
  try { maxMeta = JSON.parse(localStorage.getItem("hts_max_meta")); } catch (e) { maxMeta = null; }
  if (maxMeta && maxMeta.ver) { ENG.max.label = "Stockfish " + maxMeta.ver; ENG.max.short = "Stockfish " + maxMeta.ver; }
  else maxMeta = null;
  var humMeta = {};
  try { humMeta = JSON.parse(localStorage.getItem("hts_hum_meta")) || {}; } catch (e) { humMeta = {}; }
  var ENG_ORDER = ["sf10", "sf16", "sf19"];
  function engOrder() {
    var o = ENG_ORDER.slice();
    if (maxMeta) o.push("max");
    if (humMeta.maia5) o.push("maia5");
    if (humMeta.maia23) o.push("maia23");
    if (humMeta.maia5 || humMeta.maia23) o.push("hybrid");
    return o;
  }
  function idbOpen(cb) {
    try {
      var r = indexedDB.open("hts_engine", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("f"); };
      r.onsuccess = function () { cb(null, r.result); };
      r.onerror = function () { cb(r.error || new Error("IndexedDB lỗi")); };
    } catch (e) { cb(e); }
  }
  function idbGet(key, cb) {
    idbOpen(function (err, db) {
      if (err) return cb(err);
      var q = db.transaction("f", "readonly").objectStore("f").get(key);
      q.onsuccess = function () { cb(null, q.result); };
      q.onerror = function () { cb(q.error || new Error("đọc lỗi")); };
    });
  }
  function idbPut(key, val, cb) {
    idbOpen(function (err, db) {
      if (err) return cb(err);
      try {
        var tx = db.transaction("f", "readwrite");
        tx.objectStore("f").put(val, key);
        tx.oncomplete = function () { cb(null); };
        tx.onerror = tx.onabort = function () { cb(tx.error || new Error("không lưu được (hết dung lượng?)")); };
      } catch (e) { cb(e); }
    });
  }
  var START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  var ELO_FLOOR = 250;   // Elo thấp nhất kéo được; dưới mức engine hỗ trợ thì bot tự đi yếu thêm (xem weakFrac)
  var THREAT_MIN = 120; // đe doạ chỉ hiện khi địch lợi >= 1.2 điểm, có chiếu hết, hoặc ăn quân lớn

  // ---------- Cài đặt ----------
  var KEY = "hts_cfg_v5";
  var DEF = {
    paused: false, mode: "auto", engine: "sf16",
    smart: false, smartOffset: 0, elo: 1600, revMs: 300, gMax: 10,
    think: 3000, depth: 0, threatMs: 500,
    delayMin: 0, delayMax: 0, humanClick: false, delayOn: false,
    mistakeMax: 0, streakOn: false, streakMinOn: false, streakMin: 2, streakMaxOn: false, streakMax: 5, streakGoal: 0, winStreak: 0, sabo: "", oppCache: {}, smartPerPawn: 150, paceMode: "all", saboLate: 28,
    showBest: true, showThreat: true, showThink: true, showEval: true,
    bgUrl: "", dim: 55, skipOn: true, skipMs: 5000,
    px: null, py: null, pw: null, ph: null,
    fx: null, fy: null, sx: null, sy: null, sw: null, sh: null,
    autoProbe: true, clickOn: true, clickList: [], clickMin: 500, clickMax: 1500, clickMinU: "ms", clickMaxU: "ms",
    anim: true, animSpeed: 100, sound: false, hotkeys: true, autoQueen: true,
    mfxOn: true, mfxDur: "med",
    secOpen: {},
    autoUpd: true, lastUpdChk: 0,
    thinkSim: false,
    rageOn: false, rageSec: 80, rageMoves: 50, rageWeakN: 3, rageSecAnd: true, rageMovesAnd: true, rageWeakAnd: true, rageLead: 4,
    accelOn: false, accelSec: 90, streakBase: 0, streakAdj: 0,
    balMode: "all",
    alOn: false, alPace: 100, alResign: false, alDraw: false,
    bookOn: true, bookDepth: 8, bookLearn: true, bookAdapt: true,
    tc: "custom", maxSec: 0, autoUnit: "s", autoMinMoves: 0, hybSf: "sf16", hybMaia: "maia5", hybCandidates: 5, hybDepth: 8,
    // ---------- 12.1: Antiban + tăng tốc tư duy ----------
    abOn: true, abMouse: true, abQuality: true, abMinReact: 300, abFatigue: true, abBreaks: true,
    abPreset: "balanced", fastPoll: true, earlyStop: true, ponder: true, threatMode: "quick", alMaxMs: 4500
  };
  var TC_LIST = ["2", "3", "10", "smart", "max", "custom"];
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { saved = {}; }
  if (saved && saved.mode === "hint") saved.mode = "study";
  var cfg = {};
  Object.keys(DEF).forEach(function (k) { cfg[k] = (k in saved) ? saved[k] : DEF[k]; });
  // bản cũ chưa có công tắc độ trễ: đang có độ trễ thì coi như đã bật
  if (!("delayOn" in saved)) cfg.delayOn = (+cfg.delayMax > 0);
  // bản cũ chỉ có công tắc bật/tắt nhịp suy nghĩ: tắt thì giữ tắt, bật thì coi như "tất cả"
  if (!("paceMode" in saved)) cfg.paceMode = (saved.paceOn === false) ? "off" : "all";
  if (["off", "lose", "win", "all"].indexOf(cfg.paceMode) < 0) cfg.paceMode = "all";
  if (["off", "lose", "win", "all"].indexOf(cfg.balMode) < 0) cfg.balMode = "all";
  if (!cfg.oppCache || typeof cfg.oppCache !== "object") cfg.oppCache = {};
  if (TC_LIST.indexOf(cfg.tc) < 0) cfg.tc = "custom";
  cfg.maxSec = isFinite(+cfg.maxSec) ? Math.max(0, Math.min(3600, +cfg.maxSec)) : 0;
  if (cfg.autoUnit !== "m") cfg.autoUnit = "s";
  cfg.autoMinMoves = isFinite(+cfg.autoMinMoves) ? Math.max(0, Math.min(300, Math.round(+cfg.autoMinMoves))) : 0;
  if (["sf10", "sf16", "sf19", "max"].indexOf(cfg.hybSf) < 0) cfg.hybSf = "sf16";
  if (cfg.hybMaia !== "maia23") cfg.hybMaia = "maia5";
  cfg.hybCandidates = isFinite(+cfg.hybCandidates) ? Math.max(2, Math.min(10, Math.round(+cfg.hybCandidates))) : 5;
  cfg.hybDepth = isFinite(+cfg.hybDepth) ? Math.max(4, Math.min(16, Math.round(+cfg.hybDepth))) : 8;
  // 12.1: chuẩn hoá cài đặt antiban / tốc độ
  if (["off", "quick", "full"].indexOf(cfg.threatMode) < 0) cfg.threatMode = "quick";
  cfg.abMinReact = isFinite(+cfg.abMinReact) ? Math.max(80, Math.min(1500, Math.round(+cfg.abMinReact))) : 300;
  cfg.alMaxMs = isFinite(+cfg.alMaxMs) ? Math.max(1200, Math.min(8000, Math.round(+cfg.alMaxMs))) : 4500;
  if (["safe", "balanced", "fast"].indexOf(cfg.abPreset) < 0) cfg.abPreset = "balanced";
  function isHumanEng() { return !!(ENG[cfg.engine] && ENG[cfg.engine].maia); }
  function isComputerPage() { return /^\/play\/computer(?:\/|$)/.test(location.pathname) || /^\/game\/computer(?:\/|$)/.test(location.pathname); }
  function isAutoMode() { return isHumanEng() || cfg.tc === "max"; }
  function autoTotalSec() {
    var v = +cfg.maxSec || 0;
    if (!(v > 0)) return 0;
    return cfg.autoUnit === "m" ? v * 60 : v;
  }
  function autoMoveBudgetMs(c) {
    var total = autoTotalSec();
    if (!(total > 0)) return 0;
    var myClk = null;
    try { myClk = readMyClock(); } catch (e) {}
    var S = (myClk !== null && myClk > 0) ? Math.min(total, myClk) : total;
    var mMin = +cfg.autoMinMoves || 0;
    var remMoves = mMin > 0 ? Math.max(8, mMin - ((c && c.full) ? c.full - 1 : 0)) : 50;
    var B = (S * 0.92 - 1) / remMoves;
    if (!(B > 0.15)) B = 0.15;
    return Math.round(clampN(B * 1000, 150, 30000));
  }
  // bản cũ: "Phá chuỗi thắng sau N ván" -> chuyển thành chuỗi thắng tối đa = N
  if (saved && +saved.streakBreak > 0 && !("streakMaxOn" in saved)) { cfg.streakMaxOn = true; cfg.streakMax = +saved.streakBreak; }
  // bản cũ chưa có công tắc tổng: đang bật thanh nào thì coi như đã bật kiểm soát
  if (!("streakOn" in saved)) cfg.streakOn = !!(cfg.streakMinOn || cfg.streakMaxOn);
  ["mistakeMax"].forEach(function (k) {
    var v = Math.round(+cfg[k]); cfg[k] = isFinite(v) ? Math.max(0, Math.min(10, v)) : 0;
  });
  [["streakMin", 2], ["streakMax", 5]].forEach(function (a) {
    var v = Math.round(+cfg[a[0]]); cfg[a[0]] = isFinite(v) ? Math.max(1, Math.min(20, v)) : a[1];
  });
  function fixClickDelay() {
    ["clickMin", "clickMax"].forEach(function (k, i) {
      var v = Math.round(+cfg[k]); cfg[k] = isFinite(v) ? Math.max(0, Math.min(3600000, v)) : (i ? 1500 : 500);
    });
    if (cfg.clickMinU !== "s") cfg.clickMinU = "ms";
    if (cfg.clickMaxU !== "s") cfg.clickMaxU = "ms";
    if (cfg.clickMin > cfg.clickMax) cfg.clickMax = cfg.clickMin;
  }
  fixClickDelay();
  cfg.streakGoal = Math.max(0, Math.round(+cfg.streakGoal) || 0);
  cfg.winStreak = Math.max(0, Math.round(+cfg.winStreak) || 0);
  cfg.smartPerPawn = isFinite(+cfg.smartPerPawn) ? Math.max(0, Math.min(500, +cfg.smartPerPawn)) : 150;
  cfg.saboLate = isFinite(+cfg.saboLate) ? Math.max(10, Math.min(60, Math.round(+cfg.saboLate))) : 28;
  if (cfg.sabo !== "lose" && cfg.sabo !== "draw") cfg.sabo = "";
  [["rageSec", 80, 0, 300], ["rageMoves", 50, 0, 150], ["rageWeakN", 3, 0, 20], ["bookDepth", 8, 1, 12], ["rageLead", 4, 1, 10], ["accelSec", 90, 30, 300]].forEach(function (a) {
    var v = +cfg[a[0]]; cfg[a[0]] = isFinite(v) ? Math.max(a[2], Math.min(a[3], v)) : a[1];
  });
  cfg.streakBase = Math.max(0, +cfg.streakBase || 0);
  cfg.streakAdj = Math.max(0, Math.round(+cfg.streakAdj) || 0);
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} }

  // ---------- CSS ----------
  var CSS = [
    ".hts-root{position:fixed;right:12px;bottom:90px;z-index:2147483000;}",
    ".hts-fab{position:relative;width:54px;height:54px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#7a1d28,#2a070c 70%);border:2px solid #d9a441;box-shadow:0 0 0 3px #3a0b10,0 4px 14px #000b;touch-action:none;user-select:none;-webkit-tap-highlight-color:transparent;display:flex;align-items:center;justify-content:center;filter:grayscale(0) brightness(1);transition:filter .6s ease,border-color .5s ease,opacity .35s ease,scale .32s cubic-bezier(.34,1.56,.64,1)}",
    ".hts-fab:hover{scale:1.05}",
    ".hts-fab.lift{scale:1.12}",
    ".hts-fab.press{scale:.9;transition:filter .6s ease,border-color .5s ease,scale .12s ease-out}",
    ".hts-fab.st-clean{opacity:.58;border-color:#78c8ff}",
    ".hts-icon{width:34px;height:34px;pointer-events:none;will-change:transform}",
    ".hts-glow{position:absolute;left:-5px;top:-5px;right:-5px;bottom:-5px;border-radius:50%;pointer-events:none;opacity:0;transition:opacity .6s ease}",
    ".hts-glow::after{content:\"\";position:absolute;left:0;top:0;right:0;bottom:0;border-radius:50%}",
    ".g-idle::after{box-shadow:0 0 20px 3px #ff5a2a;animation:htsbreath 3.2s ease-in-out infinite}",
    ".g-think::after{box-shadow:0 0 24px 5px #ffb02e;animation:htsflick .6s ease-in-out infinite}",
    ".g-go::after{box-shadow:0 0 20px 4px #ffd36b;animation:htsbreath 1.5s ease-in-out infinite}",
    ".g-err::after{box-shadow:0 0 22px 5px #ff3b30;animation:htsflick .8s ease-in-out infinite}",
    ".st-idle .g-idle,.st-think .g-think,.st-go .g-go,.st-err .g-err{opacity:1}",
    ".hts-ring{position:absolute;left:-7px;top:-7px;right:-7px;bottom:-7px;border-radius:50%;pointer-events:none;opacity:0;transition:opacity .5s ease}",
    ".r-load{border:3px dashed #ff8a3d}",
    ".r-think{border:0;background:conic-gradient(from 0deg,rgba(255,90,42,0) 0%,rgba(255,90,42,.55) 45%,#ffd36b 98%,rgba(255,211,107,0) 100%);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 2.4px));mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 2.4px))}",
    ".r-go{border:3px solid #ffd36b;animation:htspulse 1.3s ease-in-out infinite}",
    ".r-go::after{content:\"\";position:absolute;left:-3px;top:-3px;right:-3px;bottom:-3px;border-radius:50%;border:2px solid #ffd36b;animation:htsripple 1.3s ease-out infinite}",
    ".st-load .r-load,.st-think .r-think,.st-go .r-go{opacity:1}",
    ".hts-wave{position:absolute;left:-5px;top:-5px;right:-5px;bottom:-5px;border-radius:50%;border:2px solid #ff7043;box-shadow:0 0 10px #ff704388;opacity:0;pointer-events:none}",
    ".hts-badge{position:absolute;top:-6px;right:-6px;width:22px;height:22px;box-sizing:border-box;border-radius:50%;display:flex;align-items:center;justify-content:center;pointer-events:none;background:radial-gradient(circle at 35% 28%,#ffe08a,#ff9a1f 58%,#e0561c);border:2px solid #fff1d6;box-shadow:0 0 0 2px #3a0b10,0 2px 8px #000a,0 0 12px #ff9a2e88;opacity:0;visibility:hidden;transform:scale(0) rotate(-60deg);transition:transform .28s cubic-bezier(.6,0,.8,.3),opacity .22s ease .04s,visibility 0s linear .3s}",
    ".warn .hts-badge,.st-err .hts-badge{opacity:1;visibility:visible;transform:scale(1) rotate(0deg);transition:transform .62s cubic-bezier(.34,1.75,.5,1),opacity .12s ease,visibility 0s}",
    ".hts-badge::before{content:\"\";position:absolute;left:0;top:0;right:0;bottom:0;border-radius:50%;background:radial-gradient(circle at 35% 28%,#ff9d92,#f0433a 58%,#b3201a);opacity:0;transition:opacity .4s ease}",
    ".st-err .hts-badge::before{opacity:1}",
    ".hts-bang{position:relative;z-index:1;width:13px;height:13px;overflow:visible;filter:drop-shadow(0 .6px .4px rgba(110,25,0,.55))}",
    ".hts-bar,.hts-dot{fill:#fff;transform-box:fill-box}",
    ".hts-bar{transform-origin:50% 0}",
    ".hts-dot{transform-origin:50% 50%}",
    ".hts-bring{position:absolute;left:-2px;top:-2px;right:-2px;bottom:-2px;border-radius:50%;border:2px solid #ffb02e;opacity:0;pointer-events:none}",
    ".st-err .hts-bring{border-color:#ff5a4f}",
    ".warn .hts-bang,.st-err .hts-bang{animation:htsbang 1.9s cubic-bezier(.36,0,.2,1) .55s infinite}",
    ".warn .hts-bar,.st-err .hts-bar{animation:htsbar 1.9s ease-in-out .55s infinite}",
    ".warn .hts-dot,.st-err .hts-dot{animation:htsdot 1.9s ease-in-out .58s infinite}",
    ".warn .hts-bring,.st-err .hts-bring{animation:htsbring 1.9s cubic-bezier(.2,.6,.3,1) .55s infinite}",
    ".st-pause{filter:grayscale(1) brightness(.65)}",
    ".st-err{border-color:#ff3b30}",
    "@keyframes htsbreath{0%,100%{opacity:.35;transform:scale(.97)}50%{opacity:1;transform:scale(1.03)}}",
    "@keyframes htsflick{0%,100%{opacity:.55;transform:scale(.98)}50%{opacity:1;transform:scale(1.05)}}",
    "@keyframes htspulse{0%,100%{transform:scale(.96)}50%{transform:scale(1.07)}}",
    "@keyframes htsripple{0%{transform:scale(1);opacity:.6}100%{transform:scale(1.4);opacity:0}}",
    "@keyframes htsbang{0%,32%,100%{transform:rotate(0) scale(1)}5%{transform:rotate(-16deg) scale(1.22)}11%{transform:rotate(14deg) scale(1.22)}17%{transform:rotate(-9deg) scale(1.14)}23%{transform:rotate(5deg) scale(1.06)}28%{transform:rotate(-2deg) scale(1.02)}}",
    "@keyframes htsbar{0%,32%,100%{transform:scaleY(1)}6%{transform:scaleY(1.14)}13%{transform:scaleY(.94)}20%{transform:scaleY(1.06)}27%{transform:scaleY(1)}}",
    "@keyframes htsdot{0%,32%,100%{transform:translateY(0) scale(1)}5%{transform:translateY(-1.5px) scale(1.15)}11%{transform:translateY(0) scale(.9)}16%{transform:translateY(-.8px) scale(1.08)}21%{transform:translateY(0) scale(1)}}",
    "@keyframes htsbring{0%{transform:scale(1);opacity:.85}40%,100%{transform:scale(2.2);opacity:0}}",
    ".hts-panel{position:fixed;right:10px;bottom:160px;z-index:2147483000;width:min(310px,calc(100vw - 20px));max-height:64vh;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;padding:12px;border-radius:14px;color:#f6e7d0;font:13px sans-serif;background:linear-gradient(160deg,#2e0a10,#120607);border:1.5px solid #d9a441;box-shadow:0 0 0 3px #4a1017,0 8px 28px #000a,0 0 18px #ff5a2a44}",
    ".hts-title{font:700 17px serif;color:#ffd36b;letter-spacing:1px}",
    ".hts-sub{font-size:11px;color:#f4a6c0;margin-bottom:2px}",
    ".hts-quote{font-size:11px;color:#c9a99a;font-style:italic;margin:2px 0 4px}",
    ".hts-div{height:1px;background:linear-gradient(90deg,transparent,#d9a441,transparent);margin:7px 0}",
    ".hts-status{color:#7dff9b;font:12px/16px monospace;flex:0 0 auto;min-height:16px;max-height:34px;white-space:normal;word-break:break-word;overflow:hidden}",
    ".hts-eval{color:#ffb86b;font:12px/16px monospace;flex:0 0 auto;min-height:16px;max-height:34px;white-space:normal;word-break:break-word;overflow:hidden;margin:2px 0}",
    ".hts-btn{display:block;width:100%;margin:3px 0;padding:8px 10px;border-radius:8px;border:1px solid #d9a44188;background:linear-gradient(#5a1620,#3a0d14);color:#ffe9c7;font:13px sans-serif;cursor:pointer}",
    ".hts-btn.on{background:linear-gradient(#e0b04c,#a8741c);color:#2a0a0e;font-weight:600}",
    ".hts-go{background:linear-gradient(#ff7a3d,#c0391b);color:#fff;font-weight:600}",
    ".hts-row{display:flex;gap:4px}",
    ".hts-row .hts-btn{margin:3px 0;padding:8px 3px;font-size:11.5px;line-height:1.2}",
    ".hts-sec summary{cursor:pointer;padding:7px 2px;color:#ffd36b;font-weight:600}",
    ".hts-panel input[type=range]{width:100%;accent-color:#d9a441}",
    ".hts-lab{font-size:12px;margin-top:6px}",
    ".hts-input{width:100%;box-sizing:border-box;background:#1b0a0d;border:1px solid #d9a44166;color:#fff;border-radius:6px;padding:7px;font-size:12px}",
    ".hts-probe{white-space:pre-wrap;font:11px monospace;color:#ffb199;max-height:90px;overflow:auto;margin:4px 0}",
    ".hts-legend{font-size:11px;line-height:1.5;color:#e9d3bd}",
    ".hts-streakbox{margin:3px 0 6px;padding:6px 8px;border-radius:10px;border:1px solid #d9a44166;background:#2a0a0e88}",
    ".hts-dly{display:flex;gap:6px;align-items:center;margin:3px 0 6px}",
    ".hts-lab{transition:color .45s ease,text-shadow .45s ease}.hts-lab.hts-flash{color:#ffd37a;text-shadow:0 0 8px #ffb347aa}",
    ".hts-dlyin{flex:1;min-width:0;box-sizing:border-box;font:inherit;font-size:14px;color:#ffe9c7;background:#2a0a0e;border:1px solid #d9a44188;border-radius:8px;padding:8px}",
    ".hts-dlyun{flex:none;width:68px;font:inherit;font-size:14px;color:#ffe9c7;background:#3a0d14;border:1px solid #d9a44188;border-radius:8px;padding:8px 4px}",
    ".hts-fold{margin:3px 0 6px}",
    ".hts-dbgpre{margin:4px 0;padding:6px 8px;max-height:130px;overflow:auto;white-space:pre-wrap;word-break:break-all;font:11px/1.4 monospace;color:#f6e7d0;background:#2a0a0e;border:1px solid #d9a44166;border-radius:8px;user-select:text}",
    ".hts-vxrow{display:flex;align-items:flex-end;gap:6px}",
    ".hts-vxrow>div:first-child{flex:1;min-width:0}",
    ".hts-vx{font-size:18px}",
    ".hts-vx.on{color:#8fe08f;border-color:#6fbf6f99}",
    ".hts-vx.off{color:#ff8a8a;border-color:#d9626299}",
    ".hts-head{flex:0 0 auto;display:flex;align-items:flex-start;gap:8px;cursor:move;touch-action:none;user-select:none;margin-bottom:2px}",
    ".hts-btnlist{max-height:190px;overflow-y:auto;margin:4px 0}",
    ".hts-btnlist .hts-btn{text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;padding:6px 8px}",
    ".hts-x{flex:none;width:36px;height:36px;border-radius:50%;border:1px solid #d9a441;background:#5a1620;color:#ffe9c7;font:700 17px/1 sans-serif;padding:0;cursor:pointer}",
    ".hts-body{overflow-y:auto;min-height:0;flex:1}",
    ".hts-step{display:flex;align-items:center;gap:6px}",
    ".hts-step input{flex:1;min-width:0}",
    ".hts-pm{flex:none;width:38px;height:34px;border-radius:8px;border:1px solid #d9a44188;background:linear-gradient(#5a1620,#3a0d14);color:#ffe9c7;font:700 19px/1 sans-serif;padding:0;cursor:pointer}",
    ".hts-panel{overscroll-behavior:contain;touch-action:none}",
    ".hts-body{overscroll-behavior:contain;touch-action:pan-y}",
    ".hts-btnlist{overscroll-behavior:contain}",
    ".hts-rs{position:absolute;z-index:6;touch-action:none}",
    ".hts-rs-n{left:18px;right:18px;top:0;height:12px;cursor:ns-resize}",
    ".hts-rs-s{left:18px;right:18px;bottom:0;height:12px;cursor:ns-resize}",
    ".hts-rs-e{top:18px;bottom:18px;right:0;width:12px;cursor:ew-resize}",
    ".hts-rs-w{top:18px;bottom:18px;left:0;width:12px;cursor:ew-resize}",
    ".hts-rs-nw,.hts-rs-ne,.hts-rs-sw,.hts-rs-se{width:18px;height:18px}",
    ".hts-rs-nw{left:0;top:0;cursor:nwse-resize}",
    ".hts-rs-se{right:0;bottom:0;cursor:nwse-resize}",
    ".hts-rs-ne{right:0;top:0;cursor:nesw-resize}",
    ".hts-rs-sw{left:0;bottom:0;cursor:nesw-resize}",
    ".hts-rs-nw::after,.hts-rs-ne::after,.hts-rs-sw::after,.hts-rs-se::after{content:'';position:absolute;width:8px;height:8px;border:0 solid #d9a441aa;pointer-events:none}",
    ".hts-rs-nw::after{left:6px;top:6px;border-left-width:2px;border-top-width:2px;border-top-left-radius:5px}",
    ".hts-rs-ne::after{right:6px;top:6px;border-right-width:2px;border-top-width:2px;border-top-right-radius:5px}",
    ".hts-rs-sw::after{left:6px;bottom:6px;border-left-width:2px;border-bottom-width:2px;border-bottom-left-radius:5px}",
    ".hts-rs-se::after{right:6px;bottom:6px;border-right-width:2px;border-bottom-width:2px;border-bottom-right-radius:5px}",
    ".hts-btn,.hts-pm{position:relative;overflow:hidden;z-index:0;-webkit-tap-highlight-color:transparent;transition:transform .16s cubic-bezier(.34,1.56,.64,1),filter .2s ease,color .3s ease}",
    ".hts-btn::before{content:\"\";position:absolute;left:0;top:0;right:0;bottom:0;background:linear-gradient(#e0b04c,#a8741c);opacity:0;transition:opacity .35s ease;z-index:-1;pointer-events:none}",
    ".hts-btn.on{background:linear-gradient(#5a1620,#3a0d14)}",
    ".hts-btn.on::before{opacity:1}",
    ".hts-btn:hover,.hts-pm:hover{filter:brightness(1.12)}",
    ".hts-btn:active{transform:scale(.97)}",
    ".hts-pm:active{transform:scale(.9)}",
    ".hts-sec summary{display:flex;align-items:center;gap:6px;list-style:none;user-select:none;transition:color .25s ease,transform .18s ease}",
    ".hts-sec summary::-webkit-details-marker{display:none}",
    ".hts-sec summary::before{content:\"\";flex:none;width:6px;height:6px;margin:0 3px 0 2px;border-right:2px solid #ffd36b;border-bottom:2px solid #ffd36b;transform:rotate(-45deg);transition:transform .34s cubic-bezier(.34,1.56,.64,1)}",
    ".hts-sec.is-open summary::before{transform:rotate(45deg)}",
    ".hts-sec summary:hover{color:#ffe9a8}",
    ".hts-sec summary:active{transform:translateX(2px)}",
    ".hts-ver{margin-top:10px;padding:8px 10px;border:1px solid #d9a44166;border-radius:8px;background:#2a070c88}",
    ".hts-ver-r{display:flex;align-items:center;gap:8px}",
    ".hts-ver-t{flex:1;color:#ffd36b;font-weight:600}",
    ".hts-ver .hts-ver-b{flex:none;width:34px;height:34px;padding:0;font-size:18px;line-height:1;display:flex;align-items:center;justify-content:center}",
    ".hts-ver-ic{display:inline-block;line-height:1;pointer-events:none}",
    ".hts-ver-b.spin .hts-ver-ic{animation:htsverspin .8s linear infinite}",
    "@keyframes htsverspin{to{transform:rotate(360deg)}}",
    ".hts-ver-m{margin-top:6px;font-size:12px;color:#e9d9b4}",
    ".hts-upd-ov{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483645;background:#000a;display:flex;align-items:center;justify-content:center;padding:16px;animation:htsupdin .2s ease-out}",
    ".hts-upd-card{max-width:320px;width:100%;background:#2a070c;border:2px solid #d9a441;border-radius:12px;padding:14px;color:#f3e6c8;font:14px/1.45 -apple-system,'Segoe UI',Roboto,sans-serif;box-shadow:0 8px 28px #000a;animation:htsupdpop .26s cubic-bezier(.34,1.4,.64,1)}",
    ".hts-upd-t{font-weight:700;font-size:16px;color:#ffd36b;margin-bottom:6px}",
    ".hts-upd-b{display:flex;gap:8px;margin-top:12px}.hts-upd-b .hts-btn{flex:1}",
    "@keyframes htsupdin{from{opacity:0}to{opacity:1}}",
    "@keyframes htsupdpop{from{opacity:0;transform:scale(.9) translateY(10px)}to{opacity:1;transform:none}}",
    ".hts-ver>.hts-btn{margin-top:6px;width:100%}",
    ".hts-x{transition:transform .38s cubic-bezier(.34,1.56,.64,1),background-color .2s ease}",
    ".hts-x:hover{transform:rotate(90deg);background-color:#7a1d28}",
    ".hts-x:active{transform:rotate(90deg) scale(.86)}",
    ".hts-xcol{flex:none;display:flex;flex-direction:column;align-items:center;gap:6px}",
    ".hts-input{transition:border-color .25s ease,box-shadow .25s ease}",
    ".hts-input:focus{outline:none;border-color:#ffd36b;box-shadow:0 0 0 3px #d9a44133}",
    ".hts-body,.hts-btnlist{scroll-behavior:smooth}",
    ".hts-morph{contain:layout paint}",
    ".hts-study{position:fixed;z-index:2147483002;box-sizing:border-box;width:min(390px,calc(100vw - 24px));height:clamp(110px,18vh,190px);min-width:210px;min-height:110px;max-width:calc(100vw - 8px);max-height:70vh;overflow:hidden;padding:9px 11px 12px;border:1.5px solid #d9a441;border-radius:14px;color:#f6e7d0;background:linear-gradient(155deg,#2e0a10f5,#120607f5);box-shadow:0 5px 24px #000b,0 0 16px #ff5a2a33;font:13px/1.5 sans-serif;overscroll-behavior:contain;display:flex;flex-direction:column}",
    ".hts-study-head{display:flex;align-items:center;min-height:28px;margin-bottom:5px;padding-left:44px;cursor:move;touch-action:none;user-select:none}",
    ".hts-study-title{font:700 15px serif;color:#ffd36b;flex:1;min-width:0}",
    ".hts-study-text{white-space:pre-wrap;color:#f6e7d0;overflow:auto;min-height:0;flex:1;overscroll-behavior:contain;touch-action:pan-y}",
    ".hts-study-rs{position:absolute;z-index:3;touch-action:none}",
    ".hts-study-rs-n,.hts-study-rs-s{left:14px;right:14px;height:10px;cursor:ns-resize}",
    ".hts-study-rs-n{top:0}.hts-study-rs-s{bottom:0}",
    ".hts-study-rs-e,.hts-study-rs-w{top:14px;bottom:14px;width:10px;cursor:ew-resize}",
    ".hts-study-rs-e{right:0}.hts-study-rs-w{left:0}",
    ".hts-study-rs-nw,.hts-study-rs-ne,.hts-study-rs-sw,.hts-study-rs-se{width:16px;height:16px}",
    ".hts-study-rs-nw{left:0;top:0;cursor:nwse-resize}.hts-study-rs-ne{right:0;top:0;cursor:nesw-resize}",
    ".hts-study-rs-sw{left:0;bottom:0;cursor:nesw-resize}.hts-study-rs-se{right:0;bottom:0;cursor:nwse-resize}",
    ".hts-study{transform-origin:50% 42%;isolation:isolate;will-change:transform,opacity}",
    ".hts-study::before{content:\"\";position:absolute;left:-20%;top:-30%;right:-20%;bottom:-30%;background:radial-gradient(circle at 28% 18%,#ffd36b26,transparent 52%),radial-gradient(circle at 84% 88%,#ff5a2a1f,transparent 56%);pointer-events:none;z-index:0}",
    ".hts-study-head,.hts-study-text{position:relative;z-index:1}",
    ".hts-line{display:block;will-change:transform,opacity;transform-origin:0 50%}",
    ".hts-sweep{position:absolute;top:-25%;bottom:-25%;left:-70%;width:52%;pointer-events:none;z-index:4;background:linear-gradient(100deg,transparent 0%,#ffd36b00 22%,#ffd36b4d 48%,#fff3c48c 54%,#ffd36b00 80%,transparent 100%);filter:blur(1.5px);transform:skewX(-16deg)}",
    ".hts-spark{position:fixed;pointer-events:none;z-index:2147483060;opacity:0;border-radius:60% 40% 58% 42%;will-change:transform,opacity;box-shadow:0 0 7px #ffd36b66}",
    ".hts-morph-sheen{position:absolute;top:-30%;bottom:-30%;left:-70%;width:58%;pointer-events:none;background:linear-gradient(100deg,transparent 0%,#ffd36b00 20%,#ffd36b4d 48%,#fff3c47a 53%,#ffd36b00 82%,transparent 100%);filter:blur(1.2px);transform:skewX(-18deg);opacity:0}",
    ".hts-btn:hover,.hts-pm:hover{transform:translateY(-1px) scale(1.015)}",
    ".hts-btn:active{transform:translateY(0) scale(.955)}",
    ".hts-pm:active{transform:translateY(0) scale(.9)}"
  ].join("\n");

  // Menu + nút nằm trong Shadow DOM: CSS/JS của trang không chạm tới được, và các lệnh
  // tìm/bấm phần tử của script (document.querySelectorAll...) cũng không thấy menu.
  var host = document.createElement("div");
  host.id = "hts-host";
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;";
  var uiRoot = host;
  try { if (host.attachShadow) uiRoot = host.attachShadow({ mode: "open" }); } catch (e) { uiRoot = host; }
  var st = document.createElement("style");
  st.textContent = CSS;
  uiRoot.appendChild(st);
  var st2 = document.createElement("style");
  st2.textContent = [
    ".hts-rng{flex:1;min-width:0;position:relative;padding:11px 0;touch-action:pan-y;cursor:pointer}",
    ".hts-rng input[type=range]{pointer-events:none;touch-action:pan-y;margin:0;display:block}",
    ".hts-choice{position:fixed;z-index:2147482600;box-sizing:border-box;display:none;padding:10px;border-radius:12px;border:1.5px solid #d9a441;background:linear-gradient(#3a0d14,#1e070b);color:#f6e7d0;font:13px/1.4 sans-serif;box-shadow:0 0 0 3px #4a1017,0 8px 26px #000b;overscroll-behavior:contain;max-height:60vh;overflow-y:auto;touch-action:pan-y}",
    ".hts-choice-t{font-weight:700;color:#ffd36b;margin-bottom:2px}",
    ".hts-choice-s{font-size:11.5px;color:#e9d3bd;margin-bottom:4px}",
    ".hts-choice .hts-btn{text-align:left;white-space:normal}",
    ".hts-choice .hts-btn.a{border-color:#22e578}",
    ".hts-choice .hts-btn.b{border-color:#3ea6ff}",
    ".hts-pbar{display:none;height:9px;border-radius:6px;background:#2a0a0e;border:1px solid #d9a44166;overflow:hidden;margin:5px 0}",
    ".hts-pbar.on{display:block}",
    ".hts-pfill{height:100%;width:0;background:linear-gradient(90deg,#a8741c,#ffe08a,#a8741c);background-size:200% 100%;animation:htspshim 1.1s linear infinite;transition:width .25s ease;box-shadow:0 0 8px #ffd36b99}",
    ".hts-pbar.ind .hts-pfill{width:38%}",
    ".hts-pbar.ind .hts-pfill{animation:htspshim 1.1s linear infinite,htspslide 1.2s ease-in-out infinite}",
    "@keyframes htspshim{0%{background-position:200% 0}100%{background-position:-200% 0}}",
    "@keyframes htspslide{0%{margin-left:-38%}100%{margin-left:100%}}",
    ".hts-cells{display:flex;gap:4px;margin:3px 0}",
    ".hts-cell{flex:1;box-sizing:border-box;margin:0;padding:7px 4px;border-radius:8px;border:1px solid #d9a44188;font:12px/1.3 inherit;text-align:center;color:#f6e7d0;background:linear-gradient(#3a0d14,#1e070b)}",
    ".hts-cell b{display:block;font-size:16px;color:#ffd36b}",
    "button.hts-cell{cursor:pointer;background:linear-gradient(#5a1620,#3a0d14);transition:transform .16s ease,filter .2s ease}",
    "button.hts-cell:active{transform:scale(.95);filter:brightness(1.25)}",
    ".hts-trash{flex:none;min-width:46px;margin:3px 0;padding:0 8px;border-radius:8px;border:1px solid #d9a44188;background:linear-gradient(#5a1620,#3a0d14);color:#f6e7d0;font-size:16px;cursor:pointer}",
    ".hts-trash:active{transform:scale(.94)}",
    // Màn cảm ứng: sau khi chạm, :hover bị "dính" làm nút phóng to 1.5% và tràn viền -> chỉ phóng to khi có chuột thật
    "@media (hover:none){.hts-btn:hover,.hts-pm:hover{transform:none;filter:none}.hts-btn:active{transform:scale(.97)}.hts-pm:active{transform:scale(.92)}}"
  ].join("\n");
  uiRoot.appendChild(st2);
  (document.documentElement || document.body).appendChild(host);

  // ---------- Trạng thái ----------
  var sf = null, ready = false, job = null, jobAt = 0, cancelAt = 0, cur = null;
  var engineGen = 0, engineTimer = 0, engineActive = "", blobUrls = [];
  var hasUciElo = false, uciEloMin = 1350, uciEloMax = 2850, eloLoaded = false;
  var inSearch = false, skipBest = 0, engineWarm = false, engSrc = null;
  // 12.1: chỉ gửi setoption khi giá trị đổi (bớt tin nhắn mỗi nước, không phá hash vô ích)
  var sfOpt = {};
  function sfSet(name, val) {
    if (!sf) return;
    if (sfOpt[name] === val) return;
    sfOpt[name] = val;
    sf.postMessage("setoption name " + name + " value " + val);
  }   // inSearch: engine còn đang tìm nước; skipBest: số bestmove cũ cần bỏ; engineWarm: đã tìm xong ít nhất 1 lần
  var best = null, bestKey = "", threat = null, thinkMove = null;
  var studyPv = [], studyEnemyTurn = false, studyBox = null, studyTitle = null, studyText = null;
  var studyThreat = null, studySuppressed = false, studyDetached = false, studyClosing = false, studyEpoch = 0;
  var lastKey = "", lastTime = 0, oneShot = false, lastNext = 0, playTimer = 0;
  var forceTurn = 0, choiceDismissKey = "", choice = null, choiceOpt = null, choiceBox = null;
  var promoPending = null, promoLastClick = 0;
  var errUntil = 0, engineFail = false, waitMe = false, turnAt = 0, cleanView = false;
  var ovEl = null, ovSig = "";
  var mistakesMade = 0, overRecorded = false;
  var rageLatched = "", rageLeadN = 0;   // "bố đếch nhịn nữa": lý do đã kích hoạt (giữ đến hết ván) và số nước liên tiếp bot hơn thế rõ rệt
  var simSel = "", simSelPlace = "", simPend = "", simPendAt = 0, simNeed = 0, simLastClick = 0, simClicks = 0, simKey = "";   // giả lập tư duy
  var saboEval = 0, saboRerunKey = "";   // ván buộc thua: điểm thế cờ gần nhất (góc nhìn bot, cp) và thế đã tính lại Elo
  var T = {
    castle: { K: 1, Q: 1, k: 1, q: 1 },
    prev: null, prevG: null, count: 0, pawns: "",
    half: 0, full: 1, hist: {}, moves: [], moveTimes: [], turnStartedAt: 0, rep: 1
  };

  function getBoard() { return document.querySelector("wc-chess-board, chess-board"); }
  function sq(e) { var m = String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).match(/square-(\d\d)/); return m ? m[1] : undefined; }
  function txt(x) { return (x.textContent || "").trim().replace(/\s+/g, " "); }
  function pieceCode(p) { var m = String(p.className).match(/(?:^|\s)([wb][pnbrqk])(?:\s|$)/); return m ? m[1] : ""; }
  function cloneGrid(g) { return g.map(function (r) { return r.slice(); }); }

  // ---------- Âm thanh thông báo (Web Audio API) ----------
  var audioCtx = null;
  function tone(freq, dur, delay, type, vol) {
    if (!cfg.sound) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      var t0 = audioCtx.currentTime + (delay || 0);
      var osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.type = type || "sine";
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol || 0.06, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.02);
    } catch (e) {}
  }
  function soundBest() { tone(660, 0.11, 0, "triangle", 0.05); tone(880, 0.14, 0.08, "triangle", 0.05); }
  function soundThreat() { tone(440, 0.12, 0, "sawtooth", 0.04); tone(330, 0.18, 0.1, "sawtooth", 0.04); }

  // ---------- Giao diện ----------
  // Gán HTML an toàn: trang bật Trusted Types / CSP thì innerHTML ném lỗi làm script chết giữa chừng (menu không hiện)
  var ttPolicy = null;
  try { if (window.trustedTypes && window.trustedTypes.createPolicy) ttPolicy = window.trustedTypes.createPolicy("hts-ui-" + Math.random().toString(36).slice(2, 8), { createHTML: function (x) { return x; } }); } catch (e) { ttPolicy = null; }
  function setHTML(node, html) {
    html = String(html == null ? "" : html);
    if (!html) { while (node.firstChild) node.removeChild(node.firstChild); return; }
    try { node.innerHTML = ttPolicy ? ttPolicy.createHTML(html) : html; if (node.firstChild) return; } catch (e) {}
    try {
      var d = new DOMParser().parseFromString("<!doctype html><body>" + html, "text/html");
      while (node.firstChild) node.removeChild(node.firstChild);
      while (d.body.firstChild) node.appendChild(document.importNode(d.body.firstChild, true));
    } catch (e2) { try { node.textContent = html.replace(/<[^>]*>/g, " "); } catch (e3) {} }
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function mkBtn(text, fn, cls) {
    var b = el("button", "hts-btn" + (cls ? " " + cls : ""), text);
    b.onclick = function () { try { fn(); } catch (e) { showErr(e); } };
    return b;
  }

  var root = el("div", "hts-root");
  var fab = el("div", "hts-fab st-load");
  setHTML(fab, '<div class="hts-glow g-idle"></div><div class="hts-glow g-think"></div>' +
    '<div class="hts-glow g-go"></div><div class="hts-glow g-err"></div>' +
    '<div class="hts-ring r-load"></div><div class="hts-ring r-think"></div><div class="hts-ring r-go"></div>' +
    '<svg class="hts-icon" viewBox="0 0 48 48">' +
    '<g fill="#f7c6d6" stroke="#b4234a" stroke-width="1.3">' +
    '<circle cx="24" cy="15" r="7.5"/><circle cx="32.6" cy="21.2" r="7.5"/>' +
    '<circle cx="29.3" cy="31.3" r="7.5"/><circle cx="18.7" cy="31.3" r="7.5"/>' +
    '<circle cx="15.4" cy="21.2" r="7.5"/></g>' +
    '<circle cx="24" cy="24" r="4.2" fill="#ffd36b" stroke="#b4234a" stroke-width="1"/></svg>' +
    '<div class="hts-wave"></div>' +
    '<span class="hts-badge"><i class="hts-bring"></i>' +
    '<svg class="hts-bang" viewBox="0 0 16 16" aria-hidden="true">' +
    '<path class="hts-bar" d="M8 2.4c-1.05 0-1.85.85-1.78 1.9l.3 4.15c.05.65.6 1.1 1.48 1.1s1.43-.45 1.48-1.1l.3-4.15C9.85 3.25 9.05 2.4 8 2.4z"/>' +
    '<circle class="hts-dot" cx="8" cy="12.2" r="1.45"/></svg></span>');
  root.appendChild(fab);

  // ---------- Bộ xoay có quán tính ----------
  var iconEl = fab.querySelector(".hts-icon"), ringLoadEl = fab.querySelector(".r-load"), ringThinkEl = fab.querySelector(".r-think");
  var badgeEl = fab.querySelector(".hts-badge"), waveEl = fab.querySelector(".hts-wave");
  var SP_K = 42, SP_C = 8.4, SP_TAU = 0.42;
  var spinners = [], spinRaf = 0, spinT = 0;
  function Spinner(el, snap) {
    this.el = el; this.snap = snap || 0;
    this.a = 0; this.v = 0; this.want = 0; this.settle = false; this.rest = 0;
    spinners.push(this);
  }
  Spinner.prototype.softStop = function () {
    if (!this.snap) { this.settle = false; return; }
    this.settle = true;
    this.rest = Math.ceil((this.a + Math.max(this.v, 0) * 0.28) / this.snap - 1e-6) * this.snap;
  };
  Spinner.prototype.target = function (w) {
    if (w === this.want) return;
    this.want = w;
    if (w === 0) this.softStop(); else this.settle = false;
    spinWake();
  };
  Spinner.prototype.kick = function (imp) {
    this.v += imp;
    if (this.want === 0) this.softStop();
    spinWake();
  };
  Spinner.prototype.step = function (dt) {
    if (this.settle) {
      var acc = SP_K * (this.rest - this.a) - SP_C * this.v;
      this.v += acc * dt;
      this.a += this.v * dt;
      if (Math.abs(this.v) < 0.08 && Math.abs(this.rest - this.a) < 0.03) {
        this.a = this.rest % 360; this.v = 0; this.settle = false;
      }
    } else {
      this.v += (this.want - this.v) * (1 - Math.exp(-dt / SP_TAU));
      if (this.want === 0 && Math.abs(this.v) < 0.3) this.v = 0;
      this.a += this.v * dt;
    }
    if (this.a > 7200) { this.a -= 7200; this.rest -= 7200; }
    this.el.style.transform = "rotate(" + this.a.toFixed(2) + "deg)";
    return this.settle || this.v !== 0 || this.want !== 0;
  };
  function spinFrame(t) {
    spinRaf = 0;
    var dt = spinT ? Math.min(0.05, (t - spinT) / 1000) : 0.016, live = false, i;
    spinT = t;
    for (i = 0; i < spinners.length; i++) if (spinners[i].step(dt)) live = true;
    if (live) spinRaf = requestAnimationFrame(spinFrame); else spinT = 0;
  }
  function spinWake() { if (!spinRaf) { spinT = 0; spinRaf = requestAnimationFrame(spinFrame); } }
  var iconSpin = new Spinner(iconEl, 72), ringLoadSpin = new Spinner(ringLoadEl, 0), ringThinkSpin = new Spinner(ringThinkEl, 0);

  var panel = el("div", "hts-panel");
  panel.style.display = "none";
  var statusBox = el("div", "hts-status", "...");
  var evalBox = el("div", "hts-eval");
  studyBox = el("div", "hts-study");
  studyBox.style.display = "none";
  var studyHead = el("div", "hts-study-head");
  studyTitle = el("div", "hts-study-title", "📖 Chế độ học");
  studyText = el("div", "hts-study-text", "Đang chờ phân tích thế cờ...");
  studyHead.appendChild(studyTitle);
  studyBox.appendChild(studyHead); studyBox.appendChild(studyText);
  uiRoot.appendChild(studyBox);

  // Gắn nút lên trang NGAY, trước mọi thứ khác
  function mount() {
    if (!document.body) return;
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (!root.isConnected) uiRoot.appendChild(root);
    if (!panel.isConnected) uiRoot.appendChild(panel);
    attachBoardObserver();
  }
  mount();

  var lastStatus = "";
  function status(t) {
    t = t || "...";
    if (t === lastStatus) return;
    lastStatus = t;
    statusBox.textContent = t;
  }
  function setText(n, t) {
    var f = n.firstChild;
    if (f && f.nodeType === 3) { if (f.nodeValue !== t) f.nodeValue = t; }
    else n.insertBefore(document.createTextNode(t), n.firstChild);
  }
  // ---------- Nhật ký gỡ lỗi (giữ tối đa 100 dòng gần nhất, lưu cả khi tải lại trang) ----------
  var DBG_KEY = KEY + "_dbg", dbgLogs = [], dbgOnChange = null;
  try { var _dl = JSON.parse(localStorage.getItem(DBG_KEY)); if (Array.isArray(_dl)) dbgLogs = _dl.slice(-100); } catch (e) {}
  function dbgStamp(d) {
    function z(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()) + " " + z(d.getHours()) + ":" + z(d.getMinutes()) + ":" + z(d.getSeconds());
  }
  function dbgAdd(kind, msg) {
    try {
      msg = String(msg == null ? "" : msg).slice(0, 600);
      var last = dbgLogs[dbgLogs.length - 1];
      if (last && last.k === kind && last.m === msg && Date.now() - last.t < 5000) { last.n = (last.n || 1) + 1; last.t = Date.now(); }
      else dbgLogs.push({ t: Date.now(), k: kind, m: msg, n: 1 });
      if (dbgLogs.length > 100) dbgLogs = dbgLogs.slice(-100);
      try { localStorage.setItem(DBG_KEY, JSON.stringify(dbgLogs)); } catch (e) {}
      if (dbgOnChange) dbgOnChange();
    } catch (e) {}
  }
  function showErr(e) {
    errUntil = Date.now() + 6000;
    var m = e && e.message ? e.message : e;
    status("LỖI: " + m);
    dbgAdd("LỖI", m + (e && e.stack ? "\n" + String(e.stack).split("\n").slice(0, 4).join("\n") : ""));
    try { console.error("[Hồ Đào]", e); } catch (x) {}
  }
  function fail(msg) { errUntil = Date.now() + 4000; status(msg); dbgAdd("cảnh báo", msg); }
  // lỗi của chính script (chạy trong Tampermonkey) nhưng không nằm trong khối try/catch
  window.addEventListener("error", function (ev) {
    try {
      var f = String(ev && ev.filename || ""), st = ev && ev.error && ev.error.stack ? String(ev.error.stack) : "";
      if (/userscript|tampermonkey|violentmonkey|greasemonkey|hu-tao|ho-dao|hutao/i.test(f + " " + st)) dbgAdd("LỖI", (ev.message || "") + (st ? "\n" + st.split("\n").slice(0, 3).join("\n") : ""));
    } catch (e) {}
  });
  window.addEventListener("unhandledrejection", function (ev) {
    try {
      var r = ev && ev.reason, st = r && r.stack ? String(r.stack) : "";
      if (/userscript|tampermonkey|violentmonkey|greasemonkey|hu-tao|ho-dao|hutao/i.test(st)) dbgAdd("LỖI", "promise: " + (r && r.message ? r.message : r) + "\n" + st.split("\n").slice(0, 3).join("\n"));
    } catch (e) {}
  });
  function safe(f) { return function () { try { return f.apply(this, arguments); } catch (e) { showErr(e); } }; }

  var syncs = [], tcAnimGo = false;
  function slider(label, min, max, step, key, onChange) {
    var wrap = el("div"), lab = el("div", "hts-lab"), row = el("div", "hts-step"), inp = el("input");
    var minus = el("button", "hts-pm", "\u2212"), plus = el("button", "hts-pm", "+");
    inp.type = "range"; inp.min = min; inp.max = max; inp.step = step;
    var twRaf = 0, twShown = null, flashT = 0;
    function paint(v) { inp.value = v; lab.textContent = label + ": " + v; }
    function show() {
      var target = +cfg[key];
      if (twRaf) { cancelAnimationFrame(twRaf); twRaf = 0; }
      // chế độ thời gian tự chỉnh giá trị: thanh trượt chạy mượt từ giá trị cũ sang mới + nhãn sáng lên
      if (tcAnimGo && twShown !== null && twShown !== target && isFinite(target) && animOn() && panel.style.display !== "none") {
        var from = twShown, t0 = performance.now(), dur = 560 * speed(), dec = step < 1 ? 2 : 0;
        lab.classList.add("hts-flash");
        if (flashT) clearTimeout(flashT);
        flashT = setTimeout(function () { lab.classList.remove("hts-flash"); }, dur + 500);
        (function stepAnim(now) {
          var p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
          if (p >= 1) { twRaf = 0; paint(cfg[key]); return; }
          var v = from + (target - from) * e;
          paint(+v.toFixed(dec));
          twRaf = requestAnimationFrame(stepAnim);
        })(t0);
        twShown = target;
        return;
      }
      paint(cfg[key]); twShown = target;
    }
    function set(v) {
      var lo = +inp.min, hi = +inp.max;
      v = Math.min(hi, Math.max(lo, v));
      v = lo + Math.round((v - lo) / step) * step;
      cfg[key] = +v.toFixed(4); show(); save();
      if (onChange) onChange();
    }
    inp.oninput = function () { set(+inp.value); };
    minus.onclick = function () { set(cfg[key] - step); };
    plus.onclick = function () { set(cfg[key] + step); };
    syncs.push(show); show();
    // Thanh kéo: vuốt DỌC chỉ cuộn menu; chỉ vuốt NGANG mới đổi giá trị (chuột: bấm/kéo như thường)
    var rng = el("div", "hts-rng"), sd = null;
    rng.appendChild(inp);
    function sliderSpan() { return Math.max(40, inp.getBoundingClientRect().width - 16); }
    function absSet(x) {
      var r = inp.getBoundingClientRect(), t = (x - r.left - 8) / sliderSpan();
      set(+inp.min + Math.min(1, Math.max(0, t)) * (+inp.max - +inp.min));
    }
    rng.addEventListener("pointerdown", function (e) {
      sd = { id: e.pointerId, x: e.clientX, y: e.clientY, v0: +cfg[key], on: false, x0: 0, mouse: e.pointerType === "mouse" };
      if (sd.mouse) { sd.on = true; try { rng.setPointerCapture(e.pointerId); } catch (x) {} absSet(e.clientX); }
    });
    rng.addEventListener("pointermove", function (e) {
      if (!sd || e.pointerId !== sd.id) return;
      if (sd.mouse) { if (e.buttons) absSet(e.clientX); return; }
      var dx = e.clientX - sd.x, dy = e.clientY - sd.y;
      if (!sd.on) {
        if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { sd = null; return; }   // vuốt dọc: để menu cuộn
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.6) {
          sd.on = true; sd.x0 = e.clientX;
          try { rng.setPointerCapture(e.pointerId); } catch (x) {}
        } else return;
      }
      set(sd.v0 + (e.clientX - sd.x0) / sliderSpan() * (+inp.max - +inp.min));
    });
    function endSd() { sd = null; }
    rng.addEventListener("pointerup", endSd);
    rng.addEventListener("pointercancel", endSd);
    row.appendChild(minus); row.appendChild(rng); row.appendChild(plus);
    wrap.appendChild(lab); wrap.appendChild(row);
    return wrap;
  }
  function toggle(label, key, after) {
    var b = el("button", "hts-btn");
    b.onclick = function () { cfg[key] = !cfg[key]; save(); refresh(); if (after) after(); };
    syncs.push(function () { setText(b, label + ": " + (cfg[key] ? "BẬT" : "TẮT")); b.classList.toggle("on", !!cfg[key]); });
    return b;
  }
  function section(title, open, kids) {
    var sk = String(title);
    if (!cfg.secOpen || typeof cfg.secOpen !== "object") cfg.secOpen = {};
    if (Object.prototype.hasOwnProperty.call(cfg.secOpen, sk)) open = !!cfg.secOpen[sk];
    var d = el("details", "hts-sec" + (open ? " is-open" : "")), sum = el("summary", "", title), wrap = el("div", "hts-sec-in");
    var want = !!open, anim = null;
    d.open = !!open;
    kids.forEach(function (k) { wrap.appendChild(k); });
    d.appendChild(sum); d.appendChild(wrap);
    sum.addEventListener("click", function (e) {
      if (!animOn()) return;
      e.preventDefault();
      want = !want;
      d.classList.toggle("is-open", want);
      var from = wrap.getBoundingClientRect().height;
      if (anim) { anim.onfinish = anim.oncancel = null; anim.cancel(); anim = null; }
      if (want) d.open = true;
      var full = wrap.scrollHeight, to = want ? full : 0;
      wrap.style.overflow = "hidden";
      var mine = wrap.animate([
        { height: from + "px", opacity: full ? Math.min(1, from / full) : 0 },
        { height: to + "px", opacity: want ? 1 : 0 }
      ], { duration: (want ? 340 : 260) * speed(), easing: "cubic-bezier(.22,1,.36,1)", fill: "forwards" });
      anim = mine;
      mine.onfinish = function () {
        if (anim !== mine) return;
        anim = null; wrap.style.overflow = ""; d.open = want;
        try { mine.cancel(); } catch (x) {}
      };
    });
    d.addEventListener("toggle", function () {
      var st = anim ? want : d.open;
      d.classList.toggle("is-open", st);
      if (!cfg.secOpen || typeof cfg.secOpen !== "object") cfg.secOpen = {};
      if (cfg.secOpen[sk] !== st) { cfg.secOpen[sk] = st; save(); }
    });
    return d;
  }
  function divider() { return el("div", "hts-div"); }

  var MODES = ["auto", "manual", "study", "puzzle"];
  var MODE_NAME = { auto: "Tự đi", manual: "Bấm mới đi", study: "Gợi ý & Học", puzzle: "🧩 Câu đố" };
  function setPaused(p) {
    cfg.paused = !!p;
    if (cfg.paused) clearAll();
    save(); refresh();
  }
  function cycleMode() {
    cfg.mode = MODES[(MODES.indexOf(cfg.mode) + 1) % MODES.length];
    try { pz.pend = null; pz.rerunKey = ""; } catch (e) {}
    save(); lastKey = ""; clearAll(); refresh();
    if (cfg.mode === "puzzle") status("chế độ câu đố: tự giải, ghi nhớ nước đúng/sai (mở trang chess.com/puzzles)");
    if (cfg.mode === "study" && !cleanView) {
      studySuppressed = false; studyDetached = false;
      showStudyBox("📖 Gợi ý & Học", "Đang chờ phân tích thế cờ. Xanh lá: nước tốt nhất; xanh dương: kế hoạch tiếp diễn; đỏ: nước mạnh / đe doạ của đối thủ.");
    } else if (studyBox.style.display !== "none") hideStudyBox(false);
    else if (cfg.mode !== "study") restoreFlowerPosition();
  }
  function toggleCleanView() {
    cleanView = !cleanView;
    draw();
    if (cfg.mode === "study") {
      if (cleanView) {
        if (studyBox && studyBox.style.display !== "none") hideStudyBox(false);
      } else if (panel.style.display === "none") {
        studySuppressed = false;
        showStudyBox();
      } else {
        restoreFlowerPosition();
      }
    } else {
      restoreFlowerPosition();
    }
    updateFab();
    status(cleanView ? "đã ẩn gợi ý (nhấn H hoặc giữ hoa để hiện lại)" : "đã hiện lại gợi ý");
    refresh();
  }

  var pauseBtn = mkBtn("", function () { setPaused(!cfg.paused); });
  var modeBtn = mkBtn("", cycleMode);
  var moveBtn = mkBtn("Đi 1 nước ngay", function () { oneShot = true; lastKey = ""; tickSoon(); }, "hts-go");
  var recalcBtn = mkBtn("🔔 Đến lượt mình – đi ngay", function () {
    // Nhắc bot: "đến lượt tôi" -> bỏ qua việc nhận diện lượt, tính ngay nước tốt nhất (không dò đe doạ, không chờ) rồi đánh luôn
    forceTurn = Date.now() + 8000; choiceDismissKey = "";
    closeChoice(); clearAll(); cancelPlayTimer();
    oneShot = true; lastKey = "";
    status("nhắc lượt: đang tính nước tốt nhất...");
    tickSoon();
  }, "hts-go");
  var cleanBtn = mkBtn("", toggleCleanView);
  syncs.push(function () {
    setText(cleanBtn, cleanView ? "👁 Hiện lại mũi tên (H)" : "🙈 Ẩn nhanh gợi ý (H)");
    cleanBtn.classList.toggle("on", cleanView);
  });

  var engineBtn = mkBtn("", function () {
    var ord = engOrder();
    cfg.engine = ord[(ord.indexOf(cfg.engine) + 1) % ord.length];
    save(); refresh();
    clearAll(); lastKey = "";
    loadEngine(cfg.engine, false);
  });
  syncs.push(function () {
    var E = ENG[cfg.engine] || ENG.sf16;
    setText(engineBtn, "Engine: " + E.label + (cfg.engine === "max" ? "" : " · Elo " + ELO_FLOOR + "–" + E.eloMax));
    engineBtn.classList.toggle("on", cfg.engine !== "sf10");
  });

  var extremeBusy = false, maxMem = null, confirmYes = null, confirmNo = null;
  var extremeInfo = el("div", "hts-legend", "");
  var pbar = el("div", "hts-pbar"), pfill = el("div", "hts-pfill");
  pbar.appendChild(pfill);
  function pbarSet(pct) {
    pbar.classList.add("on");
    if (pct < 0) { pbar.classList.add("ind"); pfill.style.width = ""; }
    else { pbar.classList.remove("ind"); pfill.style.width = pct.toFixed(1) + "%"; }
  }
  function pbarOff() { pbar.classList.remove("on"); pbar.classList.remove("ind"); pfill.style.width = "0"; }
  // đo tốc độ tải: trả về % và chuỗi "đã tải/tổng MB · tốc độ · còn ~giây"
  function mkSpeed(totalHint) {
    var lt = Date.now(), ll = 0, sp = 0;
    return function (pg) {
      var now = Date.now(), loaded = (pg && pg.loaded) || 0, total = (pg && pg.total > 0) ? pg.total : (totalHint || 0);
      if (now - lt >= 400) {
        var inst = (loaded - ll) / (now - lt) * 1000;
        sp = sp ? sp * 0.6 + inst * 0.4 : inst; lt = now; ll = loaded;
      }
      var eta = (sp > 0 && total > loaded) ? Math.round((total - loaded) / sp) : -1;
      return {
        pct: total ? Math.min(100, loaded / total * 100) : -1,
        text: (loaded / 1048576).toFixed(1) + (total ? "/" + (total / 1048576).toFixed(1) : "") + " MB" +
              (sp ? " · " + (sp / 1048576).toFixed(2) + " MB/s" : "") + (eta >= 0 ? " · còn ~" + eta + "s" : "")
      };
    };
  }
  var confirmRow = el("div", "hts-row");
  confirmRow.style.display = "none";
  confirmRow.appendChild(mkBtn("✔ Đồng ý tải", function () { if (confirmYes) confirmYes(); }));
  confirmRow.appendChild(mkBtn("✖ Từ chối", function () { if (confirmNo) confirmNo(); }));

  var extremeBtn = mkBtn("⚡ Cực hạn: tải Stockfish mới nhất về làm engine chính", function () {
    if (extremeBusy) return;
    extremeBusy = true;
    confirmRow.style.display = "none";
    function say(msg) { setText(extremeInfo, msg); }
    function stop(msg) { extremeBusy = false; pbarOff(); confirmRow.style.display = "none"; setText(extremeInfo, "✖ " + msg); fail(msg); }
    function g(f) { return function () { try { return f.apply(this, arguments); } catch (e) { stop("lỗi ở bước này: " + (e && e.message || e)); } }; }
    function http(url, type, onprog, ok) {
      var d = {
        method: "GET", url: url, responseType: type || "text", timeout: 900000,
        onload: g(function (r) {
          if (r.status >= 400 || r.status === 0 && !(type === "arraybuffer" ? r.response : r.responseText)) stop("tải lỗi (mã " + r.status + "): " + url);
          else if (type === "arraybuffer" ? !r.response : !r.responseText) stop("tải về rỗng: " + url);
          else ok(r);
        }),
        onerror: function (r) { stop("không kết nối được: " + url + (r && r.error ? " (" + r.error + ")" : "")); },
        ontimeout: function () { stop("hết thời gian tải: " + url); }
      };
      if (onprog) d.onprogress = g(onprog);
      try { GM_xmlhttpRequest(d); } catch (e) { stop("không gửi được yêu cầu: " + (e.message || e)); }
    }
    function activate(note) {
      extremeBusy = false;
      cfg.engine = "max"; save(); refresh(); clearAll(); lastKey = "";
      loadEngine("max", false);
      if (note) setText(extremeInfo, note);
    }
    say("đang tìm phiên bản Stockfish mới nhất..."); pbarSet(-1);
    http("https://api.github.com/repos/nmrugg/stockfish.js/releases/latest", "text", null, function (r) {
      var ver = "", assets = [], url = {}, size = {}, i;
      try { var j = JSON.parse(r.responseText); ver = String(j.tag_name || "").replace(/^v/, ""); assets = j.assets || []; } catch (e) {}
      if (!/^\d+(\.\d+)*$/.test(ver)) return stop("không đọc được số phiên bản mới nhất từ GitHub");
      for (i = 0; i < assets.length; i++) { url[assets[i].name] = assets[i].browser_download_url; size[assets[i].name] = assets[i].size || 0; }
      var singles = Object.keys(url).filter(function (n) { return /-single\.js$/.test(n) && url[n.replace(/\.js$/, ".wasm")]; });
      var pick = singles.filter(function (n) { return n.indexOf("lite") < 0; })[0] || singles[0];
      if (!pick) return stop("không thấy bản chạy được trên trình duyệt trong bản " + ver);
      var wasmName = pick.replace(/\.js$/, ".wasm");
      var jsUrl = url[pick], wasmUrl = url[wasmName];
      var total = (size[pick] || 0) + (size[wasmName] || 0);
      if (maxMeta && maxMeta.ver === ver && !maxMem) {
        pbarOff(); activate("đã có sẵn bản mới nhất (" + ver + ")");
        return;
      }
      pbarOff();
      say("Phiên bản mới nhất: Stockfish " + ver + " (" + pick.replace(/\.js$/, "") + "). Dung lượng tải: " +
          (total ? "khoảng " + (total / 1048576).toFixed(1) + " MB" : "chưa rõ") + ". Bạn có muốn tải?");
      confirmRow.style.display = "flex";
      confirmNo = function () { confirmRow.style.display = "none"; extremeBusy = false; say("đã từ chối tải Stockfish " + ver + "."); };
      confirmYes = function () {
        confirmRow.style.display = "none";
        var spd = mkSpeed(size[wasmName]);
        pbarSet(0); say("đang bắt đầu tải Stockfish " + ver + "...");
        http(wasmUrl, "arraybuffer", function (pg) {
          var sp = spd(pg); pbarSet(sp.pct); say("Đang tải Stockfish " + ver + ": " + sp.text);
        }, function (wr) {
          pbarSet(-1); say("đã tải xong phần nặng, đang tải mã chạy engine...");
          http(jsUrl, "text", null, function (jr) {
            var rec = { ver: ver, js: jr.responseText, wasm: wr.response };
            maxMem = rec;                                   // dùng được ngay trong phiên này dù lưu lỗi
            maxMeta = { ver: ver };
            ENG.max.label = "Stockfish " + ver; ENG.max.short = "Stockfish " + ver;
            say("đang lưu vào trình duyệt..."); pbarSet(-1);
            var saved = false;
            try {
              idbPut("max", rec, function (err) {
                if (saved) return; saved = true;
                if (err) return activate("⚠ chạy được nhưng không lưu được (" + (err.message || err) + "): đóng trang là phải tải lại");
                try { localStorage.setItem("hts_max_meta", JSON.stringify({ ver: ver })); } catch (e) {}
                activate("✔ đã lưu Stockfish " + ver + " làm engine chính");
              });
            } catch (e) {
              saved = true;
              activate("⚠ chạy được nhưng không lưu được (" + (e.message || e) + "): đóng trang là phải tải lại");
            }
          });
        });
      };
    });
  });

  var engineRow = el("div", "hts-row");
  engineBtn.style.flex = "1";
  var trashBtn = el("button", "hts-trash", "🗑");
  var trashArm = 0, trashTimer = 0;
  function trashReset() { trashArm = 0; if (trashTimer) { clearTimeout(trashTimer); trashTimer = 0; } setText(trashBtn, "🗑"); }
  function deleteMax() {
    maxMem = null; maxMeta = null;
    try { localStorage.removeItem("hts_max_meta"); } catch (e) {}
    idbOpen(function (err, db) {
      if (err) return;
      try { db.transaction("f", "readwrite").objectStore("f")["delete"]("max"); } catch (e) {}
    });
    ENG.max.label = "Cực hạn (chưa tải)"; ENG.max.short = "Cực hạn";
    cfg.engine = "sf16"; save(); refresh(); clearAll(); lastKey = "";
    loadEngine("sf16", false);
    setText(extremeInfo, "đã xóa engine vừa tải, quay lại engine cài sẵn (Stockfish 16)");
  }
  trashBtn.onclick = function () {
    try {
      if (!trashArm) { trashArm = 1; setText(trashBtn, "Xóa?"); trashTimer = setTimeout(trashReset, 3000); return; }
      trashReset(); deleteMax();
    } catch (e) { showErr(e); }
  };
  syncs.push(function () { trashBtn.style.display = cfg.engine === "max" ? "block" : "none"; });
  engineRow.appendChild(engineBtn); engineRow.appendChild(trashBtn);

  // ---------- Engine giống người: MAIA lite / MAIA (bấm -> kiểm tra phiên bản -> hỏi -> tải, lưu IndexedDB, có 🗑 xoá) ----------
  var MAIA_VER = "Maia-3";   // tạm thời bản mới nhất là Maia-3
  var HUM = {
    maia5:  { icon: "🧑", name: "MAIA giống người lite", model: MAIA_VER + " 5M",  repo: "bqrio/maia3-onnx", file: "maia3-5m.fp32.onnx",  size: 21000000 },
    maia23: { icon: "🧑", name: "MAIA giống người",      model: MAIA_VER + " 23M", repo: "bqrio/maia3-onnx", file: "maia3-23m.fp32.onnx", size: 91000000 }
  };
  function humSaveMeta() { try { localStorage.setItem("hts_hum_meta", JSON.stringify(humMeta)); } catch (e) {} }
  function humHttp(url, type, onprog, ok, bad) {
    var done = false;
    function once(f) { return function () { if (done) return; done = true; try { f.apply(null, arguments); } catch (e) { bad("lỗi ở bước này: " + (e && e.message || e)); } }; }
    var d = {
      method: "GET", url: url, responseType: type || "text", timeout: 1800000,
      onload: once(function (r) {
        if (r.status >= 400 || !(type === "arraybuffer" ? r.response : r.responseText)) bad("tải lỗi (mã " + r.status + "): " + url);
        else ok(r);
      }),
      onerror: once(function (r) { bad("không kết nối được: " + url + (r && r.error ? " (" + r.error + ")" : "")); }),
      ontimeout: once(function () { bad("hết thời gian tải: " + url); })
    };
    if (onprog) d.onprogress = function (pg) { try { onprog(pg); } catch (e) {} };
    try { GM_xmlhttpRequest(d); } catch (e) { bad("không gửi được yêu cầu: " + (e.message || e)); }
  }
  function humBegin() {
    if (extremeBusy) return false;
    extremeBusy = true; confirmRow.style.display = "none";
    return true;
  }
  function humEnd(msg, isErr) {
    extremeBusy = false; pbarOff(); confirmRow.style.display = "none";
    setText(extremeInfo, (isErr ? "✖ " : "") + msg);
    syncs.forEach(function (f) { f(); });
  }
  function humAsk(msg, onYes, onNo) {
    pbarOff(); setText(extremeInfo, msg);
    confirmRow.style.display = "flex";
    confirmYes = function () { confirmRow.style.display = "none"; onYes(); };
    confirmNo = function () { humEnd(onNo); };
  }
  function mbs(n) { return n >= 1073741824 ? (n / 1073741824).toFixed(1) + " GB" : (n / 1048576).toFixed(0) + " MB"; }

  function humClick(id) {
    var H = HUM[id];
    if (!humBegin()) return;
    setText(extremeInfo, "đang kiểm tra dữ liệu và phiên bản mới nhất của " + H.name + "..."); pbarSet(-1);
    function bad(m) { humEnd(m, true); }
    function proceed(size) {
      if (humMeta[id]) {
        if (cfg.engine === id) return humEnd("đang dùng " + H.name + " (" + humMeta[id].model + "). Bấm 🗑 để xoá.");
        cfg.engine = id; save(); refresh(); clearAll(); lastKey = "";
        loadEngine(id, false);
        return humEnd("đang chuyển sang " + H.name + " (" + humMeta[id].model + ")...");
      }
      humAsk("Phiên bản mới nhất: " + H.model + " — " + H.name + ". Dung lượng tải: khoảng " + mbs(size) + " (nguồn Hugging Face, giấy phép AGPL-3.0). Bạn có muốn tải?",
        function () {
          var spd = mkSpeed(size);
          pbarSet(0); setText(extremeInfo, "đang bắt đầu tải " + H.model + "...");
          humHttp("https://huggingface.co/" + H.repo + "/resolve/main/" + H.file, "arraybuffer", function (pg) {
            var sp = spd(pg); pbarSet(sp.pct); setText(extremeInfo, "Đang tải " + H.model + ": " + sp.text);
          }, function (r) {
            pbarSet(-1); setText(extremeInfo, "đang lưu vào trình duyệt...");
            var rec = { id: id, model: H.model, file: H.file, buf: r.response };
            idbPut("hum_" + id, rec, function (err) {
              if (err) return bad("tải xong nhưng không lưu được (" + (err.message || err) + ")");
              humMeta[id] = { model: H.model, size: r.response.byteLength, file: H.file }; humSaveMeta();
              cfg.engine = id; save(); refresh(); clearAll(); lastKey = "";
              humEnd("✔ đã tải " + H.name + " (" + H.model + ", " + mbs(r.response.byteLength) + "), đang khởi chạy...");
              loadEngine(id, false);
            });
          }, bad);
        }, "đã từ chối tải " + H.model + ".");
    }
    // hỏi Hugging Face dung lượng thật của file; lỗi thì dùng dung lượng đã biết
    humHttp("https://huggingface.co/api/models/" + H.repo + "/tree/main", "text", null, function (r) {
      var size = H.size;
      try {
        var arr = JSON.parse(r.responseText);
        for (var i = 0; i < arr.length; i++) if (arr[i].path === H.file) { size = (arr[i].lfs && arr[i].lfs.size) || arr[i].size || size; break; }
      } catch (e) {}
      proceed(size);
    }, function () { proceed(H.size); });
  }

  function humDelete(id) {
    delete humMeta[id]; humSaveMeta();
    idbOpen(function (err, db) {
      if (err) return;
      try { db.transaction("f", "readwrite").objectStore("f")["delete"]("hum_" + id); } catch (e) {}
    });
    if (cfg.engine === id) {
      cfg.engine = "sf16"; save(); refresh(); clearAll(); lastKey = "";
      loadEngine("sf16", false);
    }
    humEnd("đã xoá " + HUM[id].name + " khỏi trình duyệt.");
  }

  function humRow(id) {
    var H = HUM[id], row = el("div", "hts-row");
    var b = mkBtn("", function () { humClick(id); });
    b.style.flex = "1";
    var t = el("button", "hts-trash", "🗑"), arm = 0, tm = 0;
    function reset() { arm = 0; if (tm) { clearTimeout(tm); tm = 0; } setText(t, "🗑"); }
    t.onclick = function () {
      try {
        if (!arm) { arm = 1; setText(t, "Xóa?"); tm = setTimeout(reset, 3000); return; }
        reset(); humDelete(id);
      } catch (e) { showErr(e); }
    };
    syncs.push(function () {
      var m = humMeta[id], on = cfg.engine === id;
      setText(b, H.icon + " " + H.name + (on ? " · ✔ đang dùng (" + m.model + ")" : m ? " · ✔ đã tải (bấm để dùng)" : " · bấm để tải " + H.model));
      b.classList.toggle("on", !!on);
      t.style.display = m ? "block" : "none";
    });
    row.appendChild(b); row.appendChild(t);
    return row;
  }

  var humBox = el("div", "hts-box");
  humBox.appendChild(humRow("maia5")); humBox.appendChild(humRow("maia23"));
  // ---- Kết hợp Engine (Stockfish + Maia) ----
  // Tự mở phần tùy chỉnh khi engine kết hợp đang được chọn, để người dùng thấy ngay 2 thanh cài đặt.
  var hybOpen = cfg.engine === "hybrid";
  var hybridBtn = mkBtn("", function () { hybOpen = !hybOpen; hybridPanel.style.display = hybOpen ? "" : "none"; });
  var hybridPanel = el("div", "hts-streakbox");
  hybridPanel.style.display = "none";
  function hybSfList() { return maxMeta ? ["sf10", "sf16", "sf19", "max"] : ["sf10", "sf16", "sf19"]; }
  var hybSfBtn = mkBtn("", function () {
    var ord = hybSfList();
    cfg.hybSf = ord[(ord.indexOf(cfg.hybSf) + 1) % ord.length];
    save(); refresh();
    if (cfg.engine === "hybrid") loadEngine("hybrid", false);
  });
  function hybPickMaia(id) {
    if (!humMeta[id]) { setText(extremeInfo, "Cần tải " + HUM[id].name + " ở trên trước khi kết hợp."); return; }
    cfg.hybMaia = id; cfg.engine = "hybrid"; hybOpen = true; hybridPanel.style.display = ""; save(); refresh(); clearAll(); lastKey = "";
    loadEngine("hybrid", false);
  }
  var hybM5Btn = mkBtn("", function () { hybPickMaia("maia5"); });
  var hybM23Btn = mkBtn("", function () { hybPickMaia("maia23"); });
  hybridPanel.appendChild(hybSfBtn); hybridPanel.appendChild(hybM5Btn); hybridPanel.appendChild(hybM23Btn);
  hybridPanel.appendChild(slider("Số nước Maia đề xuất", 2, 10, 1, "hybCandidates"));
  hybridPanel.appendChild(slider("Độ sâu Stockfish lọc nước", 4, 16, 1, "hybDepth"));
  syncs.push(function () {
    var on = cfg.engine === "hybrid";
    var sfE = ENG[cfg.hybSf] || ENG.sf16, mH = HUM[cfg.hybMaia] || HUM.maia5;
    setText(hybridBtn, "\uD83E\uDD1D Kết hợp Engine" + (on ? " · ✔ đang dùng (" + sfE.short + " + " + mH.model + ")" : " · bấm để chọn Stockfish + Maia"));
    hybridBtn.classList.toggle("on", on);
    setText(hybSfBtn, "1. Stockfish: " + sfE.label + " (bấm để đổi)");
    hybSfBtn.classList.add("on");
    setText(hybM5Btn, "2. " + HUM.maia5.icon + " " + HUM.maia5.name + (humMeta.maia5 ? (cfg.hybMaia === "maia5" ? " · ✔ đã chọn" : " · bấm để chọn") : " · (chưa tải)"));
    hybM5Btn.classList.toggle("on", !!humMeta.maia5 && cfg.hybMaia === "maia5");
    setText(hybM23Btn, "3. " + HUM.maia23.icon + " " + HUM.maia23.name + (humMeta.maia23 ? (cfg.hybMaia === "maia23" ? " · ✔ đã chọn" : " · bấm để chọn") : " · (chưa tải)"));
    hybM23Btn.classList.toggle("on", !!humMeta.maia23 && cfg.hybMaia === "maia23");
  });
  humBox.appendChild(hybridBtn); humBox.appendChild(hybridPanel);

  // ---------- Chế độ thời gian: 2' / 3' / 10' / Thông minh / Cực hạn / Tùy chỉnh ----------
  // Cả 3 chế độ cờ có đồng hồ và "Thông minh" dùng chung một công thức chia thời gian để đánh được >= TC_MOVES nước:
  //   mỗi nước được B giây = (thời gian còn lại * 0.92 - 1s) / số nước còn lại - 0.15s (độ trễ máy)
  //   tính engine 50% B, dò đe doạ 12% B, độ trễ tự nhiên trung bình ~23% B, phần còn lại để dự phòng.
  var TC_MOVES = 75;
  var tcS0 = 0, tcNote = "", tcPh = null, tcPhKey = "", tcLiveEl = null;
  function tcTimed() { return cfg.tc === "2" || cfg.tc === "3" || cfg.tc === "10" || cfg.tc === "smart"; }
  function tcSecTxt(ms) { return (ms / 1000).toFixed(1) + "s"; }
  function tcLiveShow() {
    if (!tcLiveEl) return;
    var t = "";
    if (tcTimed() && tcPh) {
      t = "⏱ Nước " + tcPh.n + ": dò " + tcSecTxt(tcPh.threat) + " · tính " + tcSecTxt(tcPh.think) + (tcPh.why ? " (dừng sớm: " + tcPh.why + ")" : "") + " · chờ " + tcSecTxt(tcPh.wait) +
          (tcPh.B ? " · ngân sách " + tcPh.B.toFixed(1) + "s" : "");
    }
    tcLiveEl.style.display = t ? "" : "none";
    if (tcLiveEl.textContent !== t) tcLiveEl.textContent = t;
  }
  function tcTurnStart(c) {
    if (!c || c.action !== "play") return;
    if (tcPhKey !== c.key) { tcPhKey = c.key; tcPh = { n: c.full, threat: 0, think: 0, why: "", wait: 0, B: 0 }; }
    tcAuto(c);
    tcLiveShow();
  }
  function tcPhaseDone(j) {
    if (!tcPh || !j || (j.kind !== "threat" && j.kind !== "best")) return;
    var d = Date.now() - jobAt;
    if (j.kind === "threat") tcPh.threat = d; else { tcPh.think = d; tcPh.why = j.early || ""; }
    tcLiveShow();
  }
  // Dừng engine sớm khi nước đi đã hiển nhiên: chỉ 1 nước hợp lệ / thấy chiếu hết / nước đầu hơn hẳn nước nhì / ăn lại quân.
  // Thời gian tiết kiệm được tự dồn vào các nước khó vì chế độ Thông minh tính lại ngân sách từ đồng hồ mỗi nước.
  function tcEarly(j) {
    if (!tcTimed() || !j || j.early || j.kind !== "best" || !j.ctx || j.ctx.action !== "play" || !(j.weak === 0) || !j.mpv || !j.mpv[1] || !(j.mpvN >= 2)) return;
    var el = Date.now() - jobAt, a = j.mpv[1], b2 = j.mpv[2], why = "";
    if (el < 100) return;
    var minMs = clampN(Math.round(cfg.think * 0.2), 120, 700);
    if (!b2 && a.depth >= 4) why = "chỉ có 1 nước hợp lệ";
    else if (!j.losing && !j.wantMist && el >= minMs && a.depth >= 6) {
      if (a.mate !== null && a.mate > 0) why = "thấy chiếu hết";
      else if (b2 && b2.depth >= a.depth - 1 && a.depth >= 8) {
        var gap = mpvScore(a) - mpvScore(b2);
        if (gap >= 300) why = "nước hiển nhiên, hơn nước nhì " + (gap / 100).toFixed(1);
        else if (gap >= 120 && T.lastCap && a.pv && a.pv[0] && a.pv[0].slice(2, 4) === T.lastCap) why = "ăn lại quân";
      }
    }
    if (why) { j.early = why; if (sf) sf.postMessage("stop"); }
  }
  function tcCompute(S, M, S0) {
    var B = (S * 0.92 - 1) / Math.max(1, M) - 0.15;
    if (!(B > 0.05)) B = 0.05;
    var ms = B * 1000, o = {};
    function r100(v) { return Math.round(v / 100) * 100; }
    o.B = B;
    o.depth = 0;
    o.think = clampN(r100(ms * 0.5), 200, 15000);
    o.threatMs = clampN(r100(ms * 0.12), 200, 2000);
    o.skipOn = true;
    o.skipMs = clampN(r100(Math.max(o.threatMs + 300, ms * 0.7)), 500, 15000);
    o.delayOn = B >= 1.0;                                   // thiếu giờ thì bỏ hẳn độ trễ
    o.delayMin = o.delayOn ? clampN(r100(ms * 0.08), 0, 5000) : 0;
    o.delayMax = o.delayOn ? clampN(r100(ms * 0.38), o.delayMin, 8000) : 0;
    o.rageSec = clampN(Math.round((S0 || S) * 0.15 / 5) * 5, 5, 180);   // "Bố đếch nhịn nữa": phần thời gian
    o.accelOn = true;
    o.accelSec = clampN(Math.round((S0 || S) * 0.2 / 5) * 5, 30, 300);
    return o;
  }
  function tcAssign(o) {
    ["depth", "think", "threatMs", "skipOn", "skipMs", "delayOn", "delayMin", "delayMax", "rageSec", "accelOn", "accelSec"].forEach(function (k) { cfg[k] = o[k]; });
  }
  function tcFmt(sec) { sec = Math.round(sec); return sec >= 60 ? Math.floor(sec / 60) + "'" + ("0" + (sec % 60)).slice(-2) + '"' : sec + "s"; }
  // Chế độ Thông minh: gọi ở đầu mỗi lượt của bot. Sau nước đầu tiên đọc đồng hồ rồi chỉnh, các nước sau chỉnh lại theo giờ còn lại.
  function tcAuto(c) {
    if (cfg.tc !== "smart" || !c || c.full <= 1) return;
    var S = readMyClock(), est = false;
    if (S === null) { S = Math.max(3, TC_ASSUME - tcSpent / 1000); est = true; }
    if (!tcS0 || S > tcS0) tcS0 = S;
    var M = Math.max(20, TC_MOVES - c.full + 1);
    var o = tcCompute(S, M, tcS0);
    tcAssign(o);
    cfg.elo = uciEloMax;
    if (tcPh) tcPh.B = o.B;
    var tail = "nhắm đánh nốt " + M + " nước · khoảng " + o.B.toFixed(1) + "s mỗi nước (tính " + (o.think / 1000).toFixed(1) + "s, dò " + (o.threatMs / 1000).toFixed(1) + "s" + (o.delayOn ? ", trễ " + (o.delayMin / 1000).toFixed(1) + "–" + (o.delayMax / 1000).toFixed(1) + "s" : ", không trễ") + ").";
    tcNote = (est ? "⚠ Không đọc được đồng hồ nên tạm ước tính còn " + tcFmt(S) + " (giả định ván 1', trừ thời gian bot đã dùng) · " : "Đã đọc đồng hồ: còn " + tcFmt(S) + " · ") + tail;
    save();
    tcAnimGo = true;
    try { syncs.forEach(function (f) { f(); }); } catch (e) {}
    tcAnimGo = false;
  }
  function tcSet(id) {
    cfg.tc = id;
    if (id === "2" || id === "3" || id === "10") {
      var S = id === "2" ? 120 : id === "3" ? 180 : 600;
      tcS0 = S;
      tcAssign(tcCompute(S, TC_MOVES, S));
      cfg.elo = uciEloMax;
      tcNote = "";
    } else if (id === "smart") {
      tcS0 = 0; cfg.depth = 0; cfg.elo = uciEloMax;
      tcNote = "";
    } else if (id === "max") {
      cfg.depth = 0; tcNote = "";
    }
    save();
    tcAnimGo = true;
    try { refresh(); } finally { tcAnimGo = false; }
  }
  // Người dùng tự chỉnh một thông số thời gian -> chuyển sang "Tùy chỉnh" (giữ nguyên giá trị đang có)
  function tcTouch() { if (cfg.tc !== "custom") { cfg.tc = "custom"; tcNote = ""; save(); refresh(); } }

  function tcBtn(name, id) {
    var b = mkBtn(name, function () { if (id === "custom") { if (cfg.tc !== "custom") { cfg.tc = "custom"; save(); refresh(); } } else tcSet(id); });
    syncs.push(function () { b.classList.toggle("on", cfg.tc === id); });
    return b;
  }
  var tcRow1 = el("div", "hts-row"), tcRow2 = el("div", "hts-row");
  tcRow1.appendChild(tcBtn("Cờ 2'", "2")); tcRow1.appendChild(tcBtn("Cờ 3'", "3")); tcRow1.appendChild(tcBtn("Cờ 10'", "10"));
  tcRow2.appendChild(tcBtn("Thông minh", "smart")); tcRow2.appendChild(tcBtn("Auto Chess", "max")); tcRow2.appendChild(tcBtn("Tùy chỉnh", "custom"));
  // Auto Chess: thời gian ván đấu (giây/phút, 0 = không giới hạn) & số nước tối thiểu (0 = tùy duyên phận)
  var maxWrap = el("div", "hts-streakbox"), maxLab = el("div", "hts-lab", "Thời gian ván đấu (0 = không giới hạn)");
  var maxRow = el("div", "hts-dly"), maxIn = el("input", "hts-dlyin"), maxUnit = el("select", "hts-dlyun");
  maxIn.type = "number"; maxIn.min = "0"; maxIn.step = "any"; maxIn.inputMode = "decimal";
  [["s", "giây"], ["m", "phút"]].forEach(function (u) { var o = el("option", "", u[1]); o.value = u[0]; maxUnit.appendChild(o); });
  maxIn.oninput = function () {
    var v = parseFloat(String(maxIn.value).replace(",", "."));
    if (!isFinite(v) || v < 0) return;
    cfg.maxSec = Math.min(3600, v); save();
  };
  maxIn.onblur = function () { maxIn.value = String(cfg.maxSec); };
  maxUnit.onchange = function () { cfg.autoUnit = maxUnit.value === "m" ? "m" : "s"; save(); refresh(); };
  maxRow.appendChild(maxIn); maxRow.appendChild(maxUnit);
  var minMvLab = el("div", "hts-lab", "Số nước tối thiểu của ván đấu (0 = tùy duyên phận)");
  var minMvRow = el("div", "hts-dly"), minMvIn = el("input", "hts-dlyin");
  minMvIn.type = "number"; minMvIn.min = "0"; minMvIn.step = "1"; minMvIn.inputMode = "numeric";
  minMvIn.oninput = function () {
    var v = parseInt(minMvIn.value, 10);
    if (!isFinite(v) || v < 0) return;
    cfg.autoMinMoves = Math.min(300, v); save();
  };
  minMvIn.onblur = function () { minMvIn.value = String(cfg.autoMinMoves); };
  minMvRow.appendChild(minMvIn);
  maxWrap.appendChild(maxLab); maxWrap.appendChild(maxRow);
  maxWrap.appendChild(minMvLab); maxWrap.appendChild(minMvRow);
  var tcInfo = el("div", "hts-legend", "");
  tcLiveEl = el("div", "hts-legend", ""); tcLiveEl.style.display = "none";
  syncs.push(function () {
    var hum = isHumanEng(), auto = isAutoMode();
    tcRow1.style.display = hum ? "none" : "";
    tcRow2.style.display = hum ? "none" : "";
    maxWrap.style.display = auto ? "" : "none";
    if (uiRoot.activeElement !== maxIn) { var t = String(cfg.maxSec); if (maxIn.value !== t) maxIn.value = t; }
    if (maxUnit.value !== cfg.autoUnit) maxUnit.value = cfg.autoUnit;
    if (uiRoot.activeElement !== minMvIn) { var mv = String(cfg.autoMinMoves); if (minMvIn.value !== mv) minMvIn.value = mv; }
    var m = "";
    if (auto) {
      var uTxt = cfg.autoUnit === "m" ? "phút" : "giây";
      var mvTxt = +cfg.autoMinMoves > 0 ? ("tối thiểu " + cfg.autoMinMoves + " nước") : "tùy duyên phận";
      m = (hum ? "Thời gian chơi (" + (ENG[cfg.engine] || {}).short + "): " : "Auto Chess: ") +
          (+cfg.maxSec > 0 ? ("ván " + cfg.maxSec + " " + uTxt + ", " + mvTxt + ".") : ("không giới hạn thời gian, " + mvTxt + "."));
    } else if (cfg.tc === "2" || cfg.tc === "3" || cfg.tc === "10") m = "Đã chỉnh sẵn cho ván " + cfg.tc + " phút để đánh được ít nhất " + TC_MOVES + " nước (Elo tối đa, tự chia thời gian tính / dò đe doạ / độ trễ / bỏ dò / «Bố đếch nhịn nữa» / gia tốc). Chỉnh tay bất kỳ thông số thời gian nào thì chuyển sang Tùy chỉnh.";
    else if (cfg.tc === "smart") m = tcNote || ("Sau khi đi xong nước đầu tiên, bot đọc đồng hồ của bạn rồi tự chỉnh thời gian tính, dò đe doạ, bỏ dò, độ trễ, «Bố đếch nhịn nữa», gia tốc để đánh được ít nhất " + TC_MOVES + " nước; các nước sau tiếp tục chỉnh lại theo giờ còn lại.");
    else m = "Tùy chỉnh: giữ nguyên các cài đặt bạn tự chỉnh, không tự thay đổi gì.";
    if (tcInfo.textContent !== m) tcInfo.textContent = m;
  });
  var presetBox = el("div");
  [tcRow1, tcRow2, maxWrap, tcInfo, tcLiveEl].forEach(function (k) { presetBox.appendChild(k); });

  // Thanh Elo của bot: giới hạn đổi theo engine đang chạy (engine báo UCI_Elo min/max; Stockfish 10 quy đổi 800-2800)
  var eloSlider = slider("Elo của bot", ELO_FLOOR, 3190, 50, "elo", function () {
    if (cfg.elo > uciEloMax - 25 && cfg.elo !== uciEloMax) { cfg.elo = uciEloMax; save(); syncs.forEach(function (f) { f(); }); }
  });
  var eloInput = eloSlider.querySelector("input");
  // Chơi thông minh: 2 ô trên một hàng. Trái = Elo đối thủ (bấm: giảm Elo bot), phải = Elo bot (bấm: tăng Elo bot)
  var oppCell = el("button", "hts-cell");
  var botCell = el("button", "hts-cell");
  var oppVal = el("b"), botVal = el("b");
  oppCell.appendChild(document.createTextNode("Elo đối thủ")); oppCell.appendChild(oppVal);
  botCell.appendChild(document.createTextNode("Elo bot")); botCell.appendChild(botVal);
  var smartRow = el("div", "hts-cells");
  var smartNote = el("div", "hts-legend",
    "Elo bot khởi điểm = Elo đối thủ + mức cộng bạn nhập; mỗi 1 điểm thế cờ đối thủ đang hơn sẽ tăng Elo theo thanh bên dưới. Chỉ ghi nhận mức tăng CAO NHẤT, không giảm lại đến hết ván. " +
    "Ván buộc thua (ngắt chuỗi): khởi điểm = Elo đối thủ − 100; mỗi 1 điểm chênh thì Elo bot giảm theo thanh bên dưới, ghi nhận mức THẤP NHẤT và không tăng lại đến hết ván. " +
    "Bấm Elo đối thủ để giảm Elo bot 50, bấm Elo bot để tăng Elo bot 50.");
  smartRow.appendChild(oppCell); smartRow.appendChild(botCell);
  // Thanh quy đổi: đối thủ hơn thế 1 điểm (1 con Tốt) thì Elo bot tăng bao nhiêu
  var perPawnSlider = slider("Mỗi điểm đánh giá địch hơn sẽ tăng số Elo là:", 0, 500, 10, "smartPerPawn");
  var tensionInfo = el("div", "hts-legend");
  var smartScanBtn = mkBtn("🔎 Quét Elo của địch", function () {
    if (!isComputerPage()) { status("Elo thông minh chỉ dùng trong chế độ chơi với bot"); return; }
    smartOppName = readOppName(); oppEloSeen = readOppElo(); oppPhase = 0; smartWasStart = true;
    showSmart(); status(oppEloSeen ? ("Đã nhận diện Elo đối thủ: " + oppEloSeen) : "Không tìm thấy Elo trong khung xám của đối thủ; không lấy số từ tên người chơi.");
  });
  var smartOffsetField = el("div", "hts-field");
  var smartOffsetLabel = el("div", "hts-lab", "Elo của bạn bằng Elo của địch cộng với");
  var smartOffsetInput = el("input", "hts-input");
  smartOffsetInput.type = "number"; smartOffsetInput.min = "0"; smartOffsetInput.max = "3190"; smartOffsetInput.step = "10"; smartOffsetInput.inputMode = "numeric";
  smartOffsetInput.addEventListener("change", function () { cfg.smartOffset = clampN(Math.round((+smartOffsetInput.value || 0) / 10) * 10, 0, uciEloMax); smartOffsetInput.value = cfg.smartOffset; save(); showSmart(); });
  smartOffsetField.appendChild(smartOffsetLabel); smartOffsetField.appendChild(smartOffsetInput);

  // đổi Elo bot theo giá trị đang hiệu lực (đã kẹp trong giới hạn) nên bấm ở đầu mút không bị cộng dồn ngầm
  function smartNudge(d) {
    smartSync();
    var base = smartTargetRaw();
    var now = clampN(base + smartManual, ELO_FLOOR, uciEloMax);
    smartManual = clampN(clampN(now + d, ELO_FLOOR, uciEloMax) - base, -SMART_CAP, SMART_CAP);
    smartElo = smartTarget(); showSmart();
  }
  oppCell.onclick = function () { try { smartNudge(-50); } catch (e) { showErr(e); } };
  botCell.onclick = function () { try { smartNudge(50); } catch (e) { showErr(e); } };

  var delayMinSlider = slider("Độ trễ tự đi tối thiểu (ms)", 0, 5000, 100, "delayMin", function () {
    if (cfg.delayMax < cfg.delayMin) { cfg.delayMax = cfg.delayMin; save(); refresh(); }
    tcTouch();
  });
  var delayMaxSlider = slider("Độ trễ tự đi tối đa (ms)", 0, 8000, 100, "delayMax", function () {
    if (cfg.delayMin > cfg.delayMax) { cfg.delayMin = cfg.delayMax; save(); refresh(); }
    tcTouch();
  });

  // ---- Thời gian chờ trước khi tự bấm: ô số + chọn đơn vị (ms / s), giá trị lưu bằng ms ----
  function delayField(label, msKey, unitKey, isMin) {
    var wrap = el("div"), lab = el("div", "hts-lab", label), row = el("div", "hts-dly");
    var inp = el("input", "hts-dlyin"), sel = el("select", "hts-dlyun");
    inp.type = "number"; inp.min = "0"; inp.step = "any"; inp.inputMode = "decimal";
    [["ms", "ms"], ["s", "s"]].forEach(function (u) { var o = el("option", "", u[1]); o.value = u[0]; sel.appendChild(o); });
    function factor() { return cfg[unitKey] === "s" ? 1000 : 1; }
    function show() {
      if (uiRoot.activeElement !== inp) { var t = String(+(cfg[msKey] / factor()).toFixed(3)); if (inp.value !== t) inp.value = t; }
      if (sel.value !== cfg[unitKey]) sel.value = cfg[unitKey];
    }
    inp.oninput = function () {
      var v = parseFloat(String(inp.value).replace(",", "."));
      if (!isFinite(v) || v < 0) return;
      cfg[msKey] = Math.min(3600000, Math.round(v * factor()));
      if (isMin && cfg.clickMin > cfg.clickMax) cfg.clickMax = cfg.clickMin;
      if (!isMin && cfg.clickMax < cfg.clickMin) cfg.clickMin = cfg.clickMax;
      save();
      syncs.forEach(function (f) { if (f !== show) f(); });
    };
    inp.onblur = function () { inp.value = String(+(cfg[msKey] / factor()).toFixed(3)); };
    sel.onchange = function () { cfg[unitKey] = sel.value === "s" ? "s" : "ms"; save(); inp.value = String(+(cfg[msKey] / factor()).toFixed(3)); };
    row.appendChild(inp); row.appendChild(sel);
    wrap.appendChild(lab); wrap.appendChild(row);
    syncs.push(show); show();
    return wrap;
  }
  var clickMinField = delayField("Thời gian chờ tối thiểu trước khi bấm", "clickMin", "clickMinU", true);
  var clickMaxField = delayField("Thời gian chờ tối đa trước khi bấm", "clickMax", "clickMaxU", false);
  var clickDelayNote = el("div", "hts-legend", "Sau khi phát hiện nút đã chọn, bot chờ ngẫu nhiên trong khoảng tối thiểu – tối đa rồi mới bấm.");
  // ---- Mục "Antiban" ----
  var mistakeSlider = slider("Cố ý đi sai: tối đa mỗi ván (0 = tắt)", 0, 10, 1, "mistakeMax");
  var mistakeNote = el("div", "hts-legend",
    "Khi bạn đang thắng thế (hơn >= 3 điểm), bot thi thoảng đi một nước kém hơn nước tốt nhất 0–2 điểm " +
    "sao cho đối thủ vẫn chưa vào thế thắng. Tối đa số lần đã chọn trong mỗi ván.");
  // ---- Kiểm soát chuỗi thắng: bấm tiêu đề để mở 2 thanh (tối thiểu / tối đa), mỗi thanh có ô ✓/✕ để bật tắt ----
  function vxToggle(key) {
    var b = el("button", "hts-pm hts-vx");
    b.onclick = function () { cfg[key] = !cfg[key]; cfg.streakGoal = 0; save(); refresh(); };
    syncs.push(function () { var on = !!cfg[key]; setText(b, on ? "\u2713" : "\u2715"); b.classList.toggle("on", on); b.classList.toggle("off", !on); });
    return b;
  }
  function streakRow(label, onKey, valKey) {
    var row = el("div", "hts-vxrow");
    var sl = slider(label, 1, 20, 1, valKey, function () { cfg.streakGoal = 0; save(); });
    row.appendChild(sl); row.appendChild(vxToggle(onKey));
    syncs.push(function () { sl.style.opacity = cfg[onKey] ? "" : "0.5"; });
    return row;
  }
  var streakInfo = el("div", "hts-legend");
  var streakNote = el("div", "hts-legend",
    "\u2713 = bật, \u2715 = tắt. Chỉ bật tối đa: thắng đủ số ván đó liên tiếp thì ván kế tiếp bot cố ý thua hoặc hoà. " +
    "Bật cả hai: mỗi chuỗi bị ngắt ngẫu nhiên ở một mức nằm giữa tối thiểu và tối đa. Chỉ bật tối thiểu: ngắt đúng ở mức đó.");
  // Khung bấm: một nút, bấm vào mở/đóng khung chứa 2 thanh
  var streakBox = el("div", "hts-streakbox");
  [streakInfo, streakRow("Chuỗi thắng tối thiểu", "streakMinOn", "streakMin"), streakRow("Chuỗi thắng tối đa", "streakMaxOn", "streakMax"), streakNote]
    .forEach(function (k) { streakBox.appendChild(k); });
  // Công tắc BẬT/TẮT (không phải thư mục): BẬT thì hiện 2 thanh, TẮT thì ẩn và không ngắt chuỗi
  var streakBtn = el("button", "hts-btn");
  streakBtn.onclick = function () { cfg.streakOn = !cfg.streakOn; cfg.streakGoal = 0; save(); refresh(); };
  var streakSec = el("div");
  var streakTop = el("div", "hts-row");
  var streakTrash = el("button", "hts-trash", "🗑");
  var stArm = 0, stTimer = 0;
  function stReset() { stArm = 0; if (stTimer) { clearTimeout(stTimer); stTimer = 0; } setText(streakTrash, "🗑"); }
  streakTrash.onclick = function () {
    try {
      if (!stArm) { stArm = 1; setText(streakTrash, "Xóa?"); stTimer = setTimeout(stReset, 3000); return; }
      stReset();
      // xoá chuỗi thắng: tính lại từ đầu (ván đã kết thúc trước lúc này không còn được tính vào chuỗi)
      cfg.streakBase = Date.now(); cfg.winStreak = 0; cfg.streakAdj = 0; cfg.streakGoal = 0; cfg.sabo = "";
      save(); refresh(); showTension();
      status("đã xoá chuỗi thắng, tính lại từ 0");
    } catch (e) { showErr(e); }
  };
  var streakUp = el("button", "hts-trash", "\u2B06");
  streakUp.style.background = "linear-gradient(#2f5a1a,#1d390d)";
  streakUp.onclick = function () {
    try {
      var cur = +cfg.winStreak || 0;
      try { if (gamesLoad().some(function (g) { return g.res; })) cur = streakFromHistory(); } catch (e) {}
      if (cur >= 99) return;
      cfg.streakAdj = (+cfg.streakAdj || 0) + 1; cfg.winStreak = cur + 1;
      save(); refresh();
      status("chuỗi thắng +1 → " + cfg.winStreak);
    } catch (e) { showErr(e); }
  };
  streakBtn.style.flex = "1";
  streakTop.appendChild(streakBtn); streakTop.appendChild(streakTrash); streakTop.appendChild(streakUp);
  streakSec.appendChild(streakTop); streakSec.appendChild(streakBox);
  syncs.push(function () {
    var cur = +cfg.winStreak || 0;
    try { var hasRes = gamesLoad().some(function (g) { return g.res; }); if (hasRes) cur = streakFromHistory(); } catch (e) {}
    var t = "Chuỗi thắng hiện tại: " + cur;
    if (cfg.streakOn && (cfg.streakMinOn || cfg.streakMaxOn) && cfg.streakGoal > 0) t += " \u00b7 sẽ ngắt ở: " + cfg.streakGoal;
    if (cfg.sabo) t += " \u00b7 ván này: cố ý " + (cfg.sabo === "draw" ? "hoà" : "thua");
    if (streakInfo.textContent !== t) streakInfo.textContent = t;
    setText(streakBtn, "\uD83D\uDD25 Kiểm soát chuỗi thắng\u00b7 hiện tại: " + cur);
    streakBtn.classList.toggle("on", !!cfg.streakOn);
    streakBox.style.display = cfg.streakOn ? "" : "none";
    
  });
  // ---- "Bố đếch nhịn nữa": nằm ngay dưới thanh sai lầm lớn; bấm để mở 3 thanh, mỗi thanh có ô "và" / "hoặc" ----
  var rageBox = el("div", "hts-streakbox");
  var rageInfo = el("div", "hts-legend");
  function rageRow(label, min, max, step, valKey, andKey) {
    var row = el("div", "hts-vxrow");
    var sl = slider(label, min, max, step, valKey, valKey === "rageSec" ? tcTouch : null);
    var b = el("button", "hts-pm");
    b.style.width = "auto"; b.style.minWidth = "46px"; b.style.padding = "0 6px"; b.style.fontSize = "12.5px";
    b.onclick = function () { cfg[andKey] = !cfg[andKey]; save(); refresh(); };
    syncs.push(function () { setText(b, cfg[andKey] ? "và" : "hoặc"); sl.style.opacity = +cfg[valKey] > 0 ? "" : "0.5"; });
    row.appendChild(sl); row.appendChild(b);
    return row;
  }
  [rageRow("Thời gian: còn dưới (giây) (0 = tắt)", 0, 180, 5, "rageSec", "rageSecAnd"),
   rageRow("Nước đi: từ nước thứ (0 = tắt)", 0, 100, 1, "rageMoves", "rageMovesAnd"),
   rageRow("Độ ngu của địch: ta/địch dẫn trước (nước) mà chưa kết thúc ván (0 = tắt)", 0, 20, 1, "rageWeakN", "rageWeakAnd"),
   el("div", "hts-legend", "Bấm ô bên phải mỗi thanh: «và» = các thanh đang để «và» phải đủ điều kiện cùng lúc mới kích hoạt; «hoặc» = riêng thanh đó đủ điều kiện là kích hoạt. Thanh = 0 là tắt. «Dẫn trước» = một bên (ta hoặc địch) hơn từ 4 điểm mà ván vẫn chưa kết thúc, đủ số nước liên tiếp. Kích hoạt xong: Elo tối đa, bỏ cố ý thua/đi sai, đi nhanh hơn (x0,4) đến hết ván. Thanh thời gian chỉ chạy khi ván có đồng hồ."),
   rageInfo].forEach(function (k) { rageBox.appendChild(k); });
  function showRage() {
    rageBox.style.display = cfg.rageOn ? "" : "none";
    var t = (cfg.rageOn && rageLatched) ? "😡 Đang không nhịn nữa: " + rageLatched : "";
    rageInfo.style.display = t ? "" : "none";
    if (rageInfo.textContent !== t) rageInfo.textContent = t;
  }
  syncs.push(showRage);
  var rageSec = el("div");
  rageSec.appendChild(toggle("😡 Bố đếch nhịn nữa", "rageOn")); rageSec.appendChild(rageBox);
  // ---- Giả lập tư duy (dưới Click tự nhiên) ----
  var simNote = el("div", "hts-legend", "Khi bot đang nghĩ sẽ bấm chọn quân nó đang tính đi (đổi ý thì trễ rồi mới bấm quân khác), chốt xong chỉ bấm ô đến. Kết hợp Click tự nhiên thì bấm lệch nhẹ nhưng vẫn trong ô của quân đó.");
  // ---- Gia tốc tư duy (mục Tự động) ----
  var accelSlider = slider("Bắt đầu tăng tốc khi còn (giây)", 30, 300, 5, "accelSec", tcTouch);
  var accelNote = el("div", "hts-legend", "Đồng hồ của bạn còn dưới mức này thì thời gian tính + độ trễ giữa các nước giảm dần (thấp nhất x0,3). Chỉ tạm thời, không đổi cài đặt; hết ván là trở lại bình thường.");
  syncs.push(function () { accelSlider.style.display = cfg.accelOn ? "" : "none"; accelNote.style.display = cfg.accelOn ? "" : "none"; });
  function modeBox(title, key, note) {
    var bx = el("div", "hts-streakbox"), row = el("div", "hts-row");
    var lab = el("div", "hts-legend", title);
    lab.style.flex = "1"; lab.style.alignSelf = "center";
    var names = { off: "Tắt", lose: "Chỉ ván thua", win: "Chỉ ván thắng", all: "Tất cả" }, order = ["off", "lose", "win", "all"];
    var btn = el("button", "hts-btn");
    btn.style.flex = "none"; btn.style.width = "auto"; btn.style.minWidth = "112px"; btn.style.padding = "8px 10px";
    btn.onclick = function () { cfg[key] = order[(order.indexOf(cfg[key]) + 1) % order.length]; save(); refresh(); };
    syncs.push(function () { setText(btn, names[cfg[key]] || "Tất cả"); btn.classList.toggle("on", cfg[key] !== "off"); });
    row.appendChild(lab); row.appendChild(btn); bx.appendChild(row);
    bx.appendChild(el("div", "hts-legend", note));
    return bx;
  }
  function bookBox() {
    var bx = el("div", "hts-streakbox");
    bx.appendChild(toggle("\uD83D\uDCD6 Sách khai cuộc", "bookOn"));
    bx.appendChild(slider("Theo sách tối đa (nước)", 1, 12, 1, "bookDepth"));
    bx.appendChild(toggle("Học từ ván thắng của bạn", "bookLearn"));
    bx.appendChild(toggle("Nhìn khai cuộc đối thủ để biến tấu", "bookAdapt"));
    bx.appendChild(el("div", "hts-legend", "Bot đi theo sách khoảng 40 dòng khai cuộc phổ biến (Tây Ban Nha, Ý, Sicilia, Pháp, Caro-Kann, Hậu, Ấn, Anh...) khi đối thủ đi đúng dòng; nước theo sách tính rất nhanh. Ra khỏi sách thì engine tự đi. Chỉ chạy khi ván được theo dõi từ nước đầu. «Học»: các ván bạn đã thắng trong Lịch sử được thêm vào sách và ưu tiên lặp lại. «Biến tấu»: xem các ván cũ với đúng đối thủ này (theo tên) — nước từng thắng thì chuộng hơn, từng thua thì tránh, tránh lặp y hệt các ván gần đây, và ưu tiên nước mà sách còn đi tiếp được theo cách đối thủ hay đáp."));
    return bx;
  }
  var delayWrap = el("div");
  delayWrap.appendChild(delayMinSlider); delayWrap.appendChild(delayMaxSlider);
  var delayToggle = toggle("Độ trễ tự đi tự nhiên", "delayOn", tcTouch);
  var bookSettingsBox = bookBox();
  var delayShown = null, delayAnim = [];
  function applyDelayBox(animate) {
    var on = !!cfg.delayOn;
    delayAnim.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    delayAnim = [];
    delayWrap.style.overflow = "";
    if (!animate || !animOn()) { delayWrap.style.display = on ? "" : "none"; return; }
    var kids = [delayMinSlider, delayMaxSlider], ease = "cubic-bezier(.22,1,.36,1)", dur = 340 * speed();
    delayWrap.style.display = "";
    var full = delayWrap.scrollHeight;
    if (!full) { delayWrap.style.display = on ? "" : "none"; return; }
    delayWrap.style.overflow = "hidden";
    var box = delayWrap.animate(on ? [{ height: "0px", opacity: 0 }, { height: full + "px", opacity: 1 }]
                                   : [{ height: full + "px", opacity: 1 }, { height: "0px", opacity: 0 }],
                                { duration: dur, easing: ease, fill: "both" });
    delayAnim.push(box);
    if (on) {
      kids.forEach(function (k, i) {
        delayAnim.push(k.animate([{ opacity: 0, transform: "translateY(-10px) scale(.97)" }, { opacity: 1, transform: "none" }],
                                 { duration: dur * 1.1, delay: 70 * i * speed(), easing: ease, fill: "backwards" }));
      });
    }
    box.onfinish = function () {
      delayWrap.style.overflow = "";
      delayWrap.style.display = on ? "" : "none";
      delayAnim.forEach(function (a) { try { a.cancel(); } catch (e) {} });
      delayAnim = [];
    };
  }
  syncs.push(function () {
    var on = !!cfg.delayOn;
    if (delayShown === on) return;
    var first = delayShown === null;
    delayShown = on;
    applyDelayBox(!first);
  });

  var legend = el("div", "hts-legend");
  setHTML(legend, "🟩 nước tốt nhất<br>🟦 lợi ích / biến tiếp diễn<br>🟥 nước mạnh / đe doạ của đối thủ<br>🟪 nước đi dự tính");

  var bgInput = el("input", "hts-input");
  bgInput.placeholder = "Dán link ảnh nền (jpg/png/webp)";
  bgInput.value = cfg.bgUrl;
  var bgRow = el("div", "hts-row");
  bgRow.appendChild(mkBtn("Áp dụng", function () { cfg.bgUrl = bgInput.value.trim(); save(); applyBg(); }));
  bgRow.appendChild(mkBtn("Xóa ảnh", function () { cfg.bgUrl = ""; bgInput.value = ""; save(); applyBg(); }));

  var probeBox = el("div", "hts-btnlist");
  var probeHint = el("div", "hts-legend", "Chạm vào một nút trong danh sách để bật/tắt TỰ BẤM khi nút đó xuất hiện.");
  var clickLast = {}, probeSig = "";
  function btnLabel(x) {
    return (txt(x) || x.getAttribute("aria-label") || x.getAttribute("title") || "").slice(0, 40);
  }
  function visibleButtons() {
    return [].slice.call(document.querySelectorAll("button,a,[role='button']"))
      .filter(function (x) {
        return x.getClientRects().length && btnLabel(x) &&
          !host.contains(x) && !root.contains(x) && !panel.contains(x) && (!studyBox || !studyBox.contains(x));
      });
  }
  var probeToTop = false;
  function renderProbe(force) {
    var all = visibleButtons().map(btnLabel).concat(cfg.clickList)
      .filter(function (v, i, a) { return a.indexOf(v) === i; });
    // nút đã chọn luôn nằm trên cùng (giữ nguyên thứ tự tương đối)
    var sel = all.filter(function (l) { return cfg.clickList.indexOf(l) >= 0; });
    var rest = all.filter(function (l) { return cfg.clickList.indexOf(l) < 0; });
    all = sel.concat(rest).slice(0, 50);
    var sig = all.join("|") + "#" + cfg.clickList.join("|");
    if (!force && sig === probeSig) return;
    probeSig = sig;
    var keepTop = probeBox.scrollTop;
    // FLIP: nhớ vị trí cũ của từng nút để trượt mượt tới chỗ mới
    var prev = {};
    [].slice.call(probeBox.children).forEach(function (c) { if (c.dataset && c.dataset.l !== undefined) prev[c.dataset.l] = c.getBoundingClientRect().top; });
    setHTML(probeBox, "");
    if (!all.length) { probeBox.textContent = "(không thấy nút nào)"; return; }
    var made = [];
    all.forEach(function (l) {
      var on = cfg.clickList.indexOf(l) >= 0;
      var b = el("button", "hts-btn" + (on ? " on" : ""), (on ? "\u2714 Tự bấm: " : "") + l);
      b.dataset.l = l;
      b.onclick = function () {
        var k = cfg.clickList.indexOf(l);
        if (k >= 0) cfg.clickList.splice(k, 1); else cfg.clickList.push(l);
        probeToTop = true;
        save(); renderProbe(true);
      };
      probeBox.appendChild(b); made.push(b);
    });
    var goTop = probeToTop; probeToTop = false;
    probeBox.scrollTop = goTop ? 0 : keepTop;
    if (animOn() && canAnim) {
      var sp = speed();
      made.forEach(function (b) {
        var o = prev[b.dataset.l];
        if (o === undefined) return;
        var dy = o - b.getBoundingClientRect().top;
        if (Math.abs(dy) < 2) return;
        try {
          b.style.zIndex = "1";
          var an = b.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0)" }], { duration: 420 * sp, easing: "cubic-bezier(.2,1,.3,1)" });
          an.onfinish = an.oncancel = function () { b.style.zIndex = ""; };
        } catch (e) {}
      });
    }
  }
  var probeBtn = mkBtn("Dò nút ngay", function () { renderProbe(true); });
  var resetBtn = mkBtn("Đặt lại theo dõi ván", function () {
    resetGameTrack();
    clearAll(); lastKey = "";
    if (sf) sf.postMessage("ucinewgame");
    status("đã đặt lại theo dõi ván");
  });

  var resetUiBtn = mkBtn("Khôi phục cỡ & vị trí UI", function () {
    cfg.px = null; cfg.py = null; cfg.pw = null; cfg.ph = null;
    cfg.fx = null; cfg.fy = null; cfg.sx = null; cfg.sy = null; cfg.sw = null; cfg.sh = null;
    save();
    panel.style.left = ""; panel.style.top = ""; panel.style.right = ""; panel.style.bottom = "";
    panel.style.width = ""; panel.style.height = ""; panel.style.maxHeight = "";
    if (studyBox) {
      delete studyBox.dataset.userPlaced;
      studyBox.style.left = ""; studyBox.style.top = ""; studyBox.style.width = ""; studyBox.style.height = "";
      positionStudyBox();
    }
    if (cfg.mode !== "study" || !studyBox || studyBox.style.display === "none") restoreFlowerPosition();
    status("đã khôi phục vị trí mặc định");
  });

  // Công cụ FEN / PGN / Sao lưu JSON
  function copyText(text, label) {
    if (!text) { fail("không có dữ liệu " + label); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        status("đã sao chép " + label);
      }, function () {
        fallbackCopy(text, label);
      });
    } else fallbackCopy(text, label);
  }
  function fallbackCopy(text, label) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      ta.remove();
      if (ok) status("đã sao chép " + label);
      else fail("không tự sao chép được " + label);
    } catch (e) { fail("không tự sao chép được " + label); }
  }
  function currentFen() {
    var board = getBoard();
    if (!board) return "";
    var b = readBoard(board);
    var white = isWhite(board), userTurn = myTurn(board, b, white);
    var stm = userTurn ? white : !white;
    var cs = castleStr(), ep = epSquare(board, b, stm);
    return b.place + " " + (stm ? "w" : "b") + " " + cs + " " + ep + " " + T.half + " " + T.full;
  }
  function readDomTokens() {
    var list = document.querySelector("wc-simple-move-list, .move-list");
    if (!list) return [];
    var nodes = [].slice.call(list.querySelectorAll(".node, [data-ply], .move-text-component"));
    return nodes.map(function (n) {
      var fig = n.querySelector("[data-figurine]");
      var pre = fig ? (fig.getAttribute("data-figurine") || "") : "";
      var t = txt(n).replace(/\s+/g, "");
      if (!t && !pre) return "";
      return (pre && t.indexOf(pre) !== 0) ? (pre + t) : t;
    }).filter(Boolean);
  }
  function readDomMoves() {
    var tokens = readDomTokens();
    if (!tokens.length) return "";
    var out = [], i;
    for (i = 0; i < tokens.length; i += 2) {
      out.push((Math.floor(i / 2) + 1) + ". " + tokens[i] + (tokens[i + 1] ? " " + tokens[i + 1] : ""));
    }
    return out.join(" ");
  }
  var cfgJsonInput = el("textarea", "hts-input hts-tools-ta");
  cfgJsonInput.rows = 4;
  cfgJsonInput.placeholder = "Dán JSON vào đây rồi bấm Nhập (tự nhận ra là lịch sử đấu, cài đặt hay câu đố). Xuất xong dữ liệu cũng hiện ở đây.";
  var copyFenBtn = mkBtn("Sao chép FEN", function () { copyText(currentFen(), "FEN"); });
  var copyMovesBtn = mkBtn("Sao chép nước đi", function () {
    var domM = readDomMoves();
    var m = domM || (T.moves.length ? T.moves.join(" ") : "");
    copyText(m, domM ? "nước đi (SAN)" : "nước đi (UCI)");
  });
  // ---------- Gỡ lỗi & Góp ý (công cụ) ----------
  // gập/mở có animation: chiều cao + mờ dần, các mục bên trong hiện lần lượt
  function fold(box, open) {
    if (box._an) { try { box._an.cancel(); } catch (e) {} box._an = null; }
    if (!animOn()) { box.style.display = open ? "" : "none"; box.style.overflow = ""; return; }
    var sp = speed(), an;
    box.style.overflow = "hidden";
    if (open) {
      box.style.display = "";
      var h = box.scrollHeight;
      try {
        an = box.animate([{ height: "0px", opacity: 0 }, { height: h + "px", opacity: 1 }], { duration: 380 * sp, easing: "cubic-bezier(.2,1,.3,1)" });
        box._an = an; an.onfinish = an.oncancel = function () { if (box._an === an) box._an = null; box.style.overflow = ""; };
        [].slice.call(box.children).forEach(function (c, i) {
          try { c.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 360 * sp, delay: (60 + i * 70) * sp, easing: "cubic-bezier(.2,1.1,.3,1)", fill: "backwards" }); } catch (e) {}
        });
      } catch (e) { box.style.overflow = ""; }
    } else {
      var h2 = box.getBoundingClientRect().height;
      try {
        an = box.animate([{ height: h2 + "px", opacity: 1 }, { height: "0px", opacity: 0 }], { duration: 260 * sp, easing: "ease-in", fill: "forwards" });
        box._an = an;
        an.onfinish = function () { if (box._an === an) { box._an = null; box.style.display = "none"; box.style.overflow = ""; try { an.cancel(); } catch (e) {} } };
      } catch (e) { box.style.display = "none"; box.style.overflow = ""; }
    }
  }
  function foldBtn(label, box, onOpen) {
    var open = false, b = el("button", "hts-btn");
    box.style.display = "none";
    b.onclick = function () {
      open = !open; fold(box, open);
      if (open && onOpen) onOpen();
      setText(b, label + (open ? " \u25B2" : " \u25BC")); b.classList.toggle("on", open);
    };
    setText(b, label + " \u25BC");
    return b;
  }
  function openLink(url) {
    try { if (typeof GM_openInTab === "function") { GM_openInTab(url, { active: true }); return; } } catch (e) {}
    window.open(url, "_blank", "noopener");
  }

  // Gỡ lỗi: xem nhật ký, sao chép, tải file .txt, xoá
  function dbgReport() {
    var L = [], i, c = cfg;
    L.push("Hồ Đào Chess v" + APP_VER + " - báo cáo gỡ lỗi");
    L.push("Thời gian: " + dbgStamp(new Date()));
    L.push("Trang: " + location.pathname + " | Màn hình: " + window.innerWidth + "x" + window.innerHeight + " | DPR " + (window.devicePixelRatio || 1));
    L.push("Trình duyệt: " + navigator.userAgent);
    L.push("Tampermonkey: " + (typeof GM_info !== "undefined" && GM_info.scriptHandler ? GM_info.scriptHandler + " " + (GM_info.version || "") : "không rõ"));
    L.push("Engine: " + c.engine + " | sẵn sàng: " + (ready ? "có" : "chưa") + " | lỗi engine: " + (engineFail ? "có" : "không"));
    L.push("Chế độ: " + c.mode + " | tạm dừng: " + (c.paused ? "có" : "không") + " | chơi thông minh: " + (c.smart ? "bật" : "tắt"));
    L.push("Chơi thông minh kiểu Allie: " + (c.alOn ? "bật" : "tắt") + " | nhịp nghĩ " + c.alPace + "% | đầu hàng " + (c.alResign ? "bật" : "tắt") + " | đề nghị hoà " + (c.alDraw ? "bật" : "tắt") + " | smart-play.js: " + (window.HTS_SMART ? "đã nạp" : "KHÔNG nạp"));
    L.push("Chế độ thời gian: " + c.tc + (c.tc === "max" ? " (tối đa " + c.maxSec + "s, 0 = vô hạn)" : "") + " | tính " + c.think + "ms | dò " + c.threatMs + "ms | bỏ dò " + (c.skipOn ? c.skipMs + "ms" : "tắt") + " | trễ " + (c.delayOn ? c.delayMin + "-" + c.delayMax + "ms" : "tắt") + " | rage còn dưới " + c.rageSec + "s");
    L.push("Kiểm soát chuỗi thắng: " + (c.streakOn ? "bật" : "tắt") + " (tối thiểu " + (c.streakMinOn ? c.streakMin : "tắt") + ", tối đa " + (c.streakMaxOn ? c.streakMax : "tắt") + ") | chuỗi hiện tại: " + (c.winStreak || 0));
    L.push("Tự bấm: " + (c.clickOn ? "bật" : "tắt") + " | số nút đã chọn: " + (c.clickList ? c.clickList.length : 0) + " | chờ " + c.clickMin + "-" + c.clickMax + " ms");
    L.push("Menu đang mở: " + (panel.style.display !== "none" ? "có" : "không") + " | nút hoa gắn trên trang: " + (host.isConnected ? "có" : "không"));
    L.push("Số ván trong lịch sử: " + gamesLoad().length);
    L.push("");
    L.push("----- Nhật ký (" + dbgLogs.length + " dòng, cũ -> mới) -----");
    if (!dbgLogs.length) L.push("(chưa có lỗi nào được ghi)");
    for (i = 0; i < dbgLogs.length; i++) {
      var g = dbgLogs[i];
      L.push("[" + dbgStamp(new Date(g.t)) + "] " + g.k + (g.n > 1 ? " (x" + g.n + ")" : "") + ": " + g.m);
    }
    return L.join("\n");
  }
  var dbgPre = el("pre", "hts-dbgpre");
  function dbgRender() {
    var t = dbgLogs.length ? dbgLogs.slice(-8).map(function (g) { return dbgStamp(new Date(g.t)).slice(11) + " " + g.k + ": " + String(g.m).split("\n")[0].slice(0, 90); }).join("\n") : "(chưa có lỗi nào được ghi)";
    if (dbgPre.textContent !== t) dbgPre.textContent = t;
  }
  dbgOnChange = dbgRender; dbgRender();
  function dbgDownload() {
    var txt = dbgReport();
    try {
      var blob = new Blob(["\uFEFF" + txt], { type: "text/plain;charset=utf-8" });
      var url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = "ho-dao-chess-nhat-ky-" + dbgStamp(new Date()).replace(/[: ]/g, "-").replace(/--/g, "-") + ".txt";
      a.style.display = "none";
      document.body.appendChild(a); a.click();
      setTimeout(function () { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 1500);
      status("đã tải file nhật ký .txt");
    } catch (e) { fail("không tải được file: " + (e && e.message || e)); }
  }
  var dbgRow = el("div", "hts-row");
  dbgRow.appendChild(mkBtn("Sao chép", function () { copyText(dbgReport(), "nhật ký gỡ lỗi"); }));
  dbgRow.appendChild(mkBtn("Tải file .txt", dbgDownload));
  dbgRow.appendChild(mkBtn("Xóa", function () { dbgLogs = []; try { localStorage.removeItem(DBG_KEY); } catch (e) {} dbgRender(); status("đã xóa nhật ký"); }));
  var dbgBox = el("div", "hts-fold");
  dbgBox.appendChild(el("div", "hts-legend", "Ghi lại các lỗi script gặp phải. Bấm Sao chép hoặc Tải file .txt rồi gửi cho người sửa lỗi."));
  dbgBox.appendChild(dbgPre); dbgBox.appendChild(dbgRow);
  var dbgBtn = foldBtn("\uD83D\uDC1E Gỡ lỗi", dbgBox, dbgRender);

  // Góp ý: mở ra 2 lựa chọn
  var fbBox = el("div", "hts-fold");
  fbBox.appendChild(el("div", "hts-legend", "Chọn nơi bạn muốn gửi góp ý:"));
  fbBox.appendChild(mkBtn("\uD83D\uDCD8 Facebook", function () { openLink("https://www.facebook.com/share/1Qgtbj24Mf/"); }));
  fbBox.appendChild(mkBtn("\uD83C\uDFB5 TikTok", function () { openLink("https://www.tiktok.com/@nguyenlongco102?_r=1&_t=ZS-9BybAPj2JTY"); }));
  var fbBtn = foldBtn("\uD83D\uDCAC Góp ý", fbBox);
  var copyRow = el("div", "hts-row");
  copyRow.appendChild(copyFenBtn); copyRow.appendChild(copyMovesBtn);

  var exportCfgBtn = mkBtn("Xuất JSON", function () {
    var j = JSON.stringify(cfg);
    cfgJsonInput.value = j;
    copyText(j, "cấu hình JSON");
  });
  var importCfgBtn = mkBtn("📥 Nhập (tự nhận loại dữ liệu)", function () {
    var raw = cfgJsonInput.value.trim();
    if (!raw) { fail("chưa dán JSON cấu hình"); return; }
    try {
      var data = JSON.parse(raw);
      if (!data || typeof data !== "object") throw new Error("JSON không hợp lệ");
      if (data.type === "hts-games") { importGames(data); refresh(); return; }
      if (data.type === "hts-puzzles") { importPuz(data); refresh(); return; }
      if (data.type === "hts-cfg" && data.cfg && typeof data.cfg === "object") data = data.cfg;
      var oldBg = cfg.bgUrl, oldEng = cfg.engine;
      Object.keys(DEF).forEach(function (k) {
        if (!(k in data)) return;
        if (k === "clickList") cfg[k] = Array.isArray(data[k]) ? data[k].slice(0, 100) : [];
        else if (k === "oppCache" || k === "secOpen") cfg[k] = (data[k] && typeof data[k] === "object") ? data[k] : {};
        else if (k === "sabo") cfg[k] = (data[k] === "lose" || data[k] === "draw") ? data[k] : "";
        else if (typeof DEF[k] === "boolean") cfg[k] = !!data[k];
        else if (typeof DEF[k] === "number") cfg[k] = isFinite(+data[k]) ? +data[k] : DEF[k];
        else if (DEF[k] === null) cfg[k] = (data[k] === null || isFinite(+data[k])) ? (data[k] === null ? null : +data[k]) : null;
        else cfg[k] = String(data[k]);
      });
      fixClickDelay();
      if (TC_LIST.indexOf(cfg.tc) < 0) cfg.tc = "custom";
      cfg.maxSec = isFinite(+cfg.maxSec) ? Math.max(0, Math.min(3600, +cfg.maxSec)) : 0;
      if (MODES.indexOf(cfg.mode) < 0) cfg.mode = "auto";
      if (!ENG[cfg.engine]) cfg.engine = "sf16";
      save(); bgInput.value = cfg.bgUrl; restorePanel(); restoreFlowerPosition(); refresh();
      if (cfg.bgUrl !== oldBg) applyBg(); else paintBg();
      if (cfg.engine !== oldEng) { clearAll(); lastKey = ""; loadEngine(cfg.engine, false); }
      renderProbe(true);
      status("đã nhập cấu hình thành công");
    } catch (e) { fail("JSON lỗi: " + e.message); }
  });
  var cfgRow = el("div", "hts-row");
  cfgRow.appendChild(importCfgBtn);

  var hotkeyLegend = el("div", "hts-legend",
    "Phím tắt: Space (đi 1 nước) · P (tạm dừng) · M (đổi chế độ) · H (ẩn/hiện gợi ý) · X (đóng menu). Giữ bông hoa 0.5s để ẩn/hiện nhanh.");

  var head = el("div");
  setHTML(head, '<div class="hts-title">胡桃 · Hồ Đào ❀</div><div class="hts-sub">Vãng Sinh Đường · Đường chủ đời thứ 77</div><div class="hts-quote">Ván này để Đường chủ lo~ ♪</div>');

  head.style.flex = "1";
  var closeBtn = el("button", "hts-x", "\u2715");
  closeBtn.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
  closeBtn.onclick = function () { setPanel(false); };
  var bar = el("div", "hts-head");
  // Nút cập nhật cài đặt (dưới nút X): nạp lại cấu hình đã lưu rồi áp dụng ngay lên menu, nền, bông hoa và engine
  var refBtn = el("button", "hts-x", "\u2699");
  refBtn.title = "Cập nhật cài đặt";
  refBtn.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
  refBtn.onclick = function () {
    try {
      var sv = JSON.parse(localStorage.getItem(KEY)) || {};
      var oldBg = cfg.bgUrl, oldEng = cfg.engine;
      Object.keys(DEF).forEach(function (k) { if (k in sv) cfg[k] = sv[k]; });
      fixClickDelay();
      if (MODES.indexOf(cfg.mode) < 0) cfg.mode = "auto";
      if (!ENG[cfg.engine]) cfg.engine = "sf16";
      save(); bgInput.value = cfg.bgUrl; restorePanel(); restoreFlowerPosition(); refresh();
      if (cfg.bgUrl !== oldBg) applyBg(); else paintBg();
      if (cfg.engine !== oldEng) { clearAll(); lastKey = ""; loadEngine(cfg.engine, false); }
      renderProbe(true);
      try { petalBurst(4); } catch (e) {}
      status("đã cập nhật cài đặt ❀");
    } catch (e) { fail("không cập nhật được cài đặt: " + (e.message || e)); }
  };
  var xCol = el("div", "hts-xcol");
  xCol.appendChild(closeBtn); xCol.appendChild(refBtn);
  bar.appendChild(head); bar.appendChild(xCol);
  panel.appendChild(bar);
  panel.appendChild(statusBox);
  panel.appendChild(evalBox);
  panel.appendChild(divider());

  var disclaimerText = el("div", "hts-legend",
    "Sản phẩm này được tạo ra và chia sẻ hoàn toàn vì mục đích học tập, nghiên cứu và giải trí cá nhân. " +
    "Tác giả không khuyến khích, không ủng hộ và không chịu bất kỳ trách nhiệm pháp lý hay thiệt hại nào phát sinh từ việc người dùng sử dụng bản mod này cho các mục đích vi phạm pháp luật, gian lận, phá hoại hoặc vi phạm điều khoản dịch vụ của bên thứ ba. " +
    "Mọi hành vi tải xuống và sử dụng đều do người dùng tự nguyện thực hiện và tự chịu hoàn toàn trách nhiệm.");
  var disclaimerSec = section("TUYÊN BỐ MIỄN TRỪ TRÁCH NHIỆM", false, [disclaimerText]);
  disclaimerSec.firstChild.style.fontWeight = "700";
  var creditBox = el("div", "hts-legend");
  creditBox.style.cssText = "margin-top:8px;text-align:center;user-select:text;";
  setHTML(creditBox, "tiktok: @nguyenlongco102<br>pls donate: zalopay 0393671885");

  // ===================== LỊCH SỬ VÁN ĐẤU & XEM LẠI =====================
  // Tự lưu ván (số ván tối đa tuỳ chỉnh, ván ghim không bị xoá và không tính vào giới hạn). Ván được dựng lại đầy đủ
  // từ bàn cờ + danh sách nước đi của trang nên không rơi nước dù bot/đối thủ đi nhanh hay vào giữa ván.
  // Xem lại bằng bàn cờ riêng, phân tích bằng engine riêng nên không làm gián đoạn bot đang chơi.
  var GKEY = "hts_games_v1";
  var CLS = {
    brilliant: { n: "Xuất sắc nhất", ic: "!!", col: "#1baca6" },
    great: { n: "Tuyệt vời", ic: "!", col: "#5c8bb0" },
    best: { n: "Tốt nhất", ic: "★", col: "#81b64c" },
    excellent: { n: "Rất tốt", ic: "✓", col: "#96bc4b" },
    good: { n: "Tốt", ic: "✓", col: "#a5b88a" },
    inaccuracy: { n: "Thiếu chính xác", ic: "?!", col: "#f7c631" },
    mistake: { n: "Sai lầm", ic: "?", col: "#e58f2a" },
    miss: { n: "Bỏ lỡ", ic: "✕", col: "#ff7769" },
    blunder: { n: "Sai nghiêm trọng", ic: "??", col: "#ca3431" }
  };
  var CLS_ORDER = ["brilliant", "great", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder"];
  var rvFxDelay = 0, rvKeyPly = "", rvKeyBadge = "", rvPrevWp = null, rvPrevCx = null, rvPrevPf = null, rvLastView = "", rvPinFx = null, rvFlipFx = false, rvClosing = false;
  var rvOv = null, rvR = null, rvPly = 0, rvFlip = false, rvView = "list", rvBusy = null, rvMsg = "", rvDel = 0;
  var rvWorker = null, rvBlobs = [], rvRun = 0;

  function gMax() { var v = Math.round(+cfg.gMax); return isFinite(v) ? Math.max(1, Math.min(500, v)) : 10; }
  function gamesLoad() { try { var a = JSON.parse(localStorage.getItem(GKEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function gamesSorted(a) { return a.slice().sort(function (x, y) { return (y.t || 0) - (x.t || 0); }); }
  // giữ mọi ván ghim + gMax() ván mới nhất chưa ghim
  function gamesTrim(a) {
    var max = gMax(), n = 0;
    return gamesSorted(a).filter(function (g) { if (g.pin) return true; n++; return n <= max; });
  }
  // hết dung lượng localStorage: bỏ phần phân tích của ván cũ nhất (ưu tiên ván chưa ghim) thay vì mất cả ván
  function gamesSave(a, keepId) {
    var list = gamesSorted(a), i, v;
    for (;;) {
      try { localStorage.setItem(GKEY, JSON.stringify(list)); return true; } catch (e) {}
      v = null;
      for (i = list.length - 1; i >= 0 && !v; i--) if (list[i].rv && !list[i].pin && list[i].id !== keepId) v = list[i];
      for (i = list.length - 1; i >= 0 && !v; i--) if (list[i].rv && list[i].id !== keepId) v = list[i];
      if (!v) return false;
      delete v.rv;
    }
  }
  // chuỗi thắng hiện tại tính từ lịch sử: đếm các ván mới nhất có kết quả "win" liên tiếp (ván chưa có kết quả bị bỏ qua)
  function streakFromHistory() {
    var a = gamesSorted(gamesLoad()), n = 0, i, base = +cfg.streakBase || 0;
    for (i = 0; i < a.length; i++) {
      if (!a[i].res) continue;
      if (base && (a[i].rt || a[i].t || 0) <= base) break;   // ván kết thúc trước lần bấm thùng rác thì không tính
      if (a[i].res === "win") n++; else break;
    }
    return n + (+cfg.streakAdj || 0);   // + phần cộng tay (mũi tên lên)
  }
  // ghi kết quả (win/draw/lose) vào ván đang chơi trong lịch sử
  function markGameResult(r, reason) {
    try {
      if (!T.gid) return;
      var a = gamesLoad(), i;
      for (i = 0; i < a.length; i++) if (a[i].id === T.gid) { a[i].res = r; a[i].reason = reason || a[i].reason || ""; a[i].rt = Date.now(); gamesSave(a, a[i].id); return; }
    } catch (e) {}
  }
  function recordGame() {
    try {
      if (!T.fromStart || !T.gid) return;
      var a = gamesLoad(), i, rec = null, mv = T.moves.join(" ");
      for (i = 0; i < a.length; i++) if (a[i].id === T.gid) { rec = a[i]; break; }
      if (rec) {
        // bổ sung tên/Elo đối thủ cho ván đã lưu mà còn thiếu (không đụng tới nước đi)
        var fillOpp = false, nm0 = readOppName(), el0 = readOppElo();
        if (!rec.oppName && nm0) { rec.oppName = nm0; fillOpp = true; }
        if (!rec.opp && el0) { rec.opp = el0; fillOpp = true; }
        if (rec.mv.indexOf(mv) === 0) {
          if (fillOpp) gamesSave(gamesTrim(a), rec.id);
          if (rec.mv === mv && T.moveTimes && T.moveTimes.length) { rec.times = T.moveTimes.slice(0, T.moves.length); gamesSave(gamesTrim(a), rec.id); }
          return;
        }   // không có gì mới (hoặc ngắn hơn): tuyệt đối không ghi đè ván đã lưu
        rec.mv = mv; rec.times = (T.moveTimes || []).slice(0, T.moves.length); delete rec.rv; delete rec.acc;
      } else {
        var bd = getBoard();
        rec = { id: T.gid, t: T.gid, mv: mv, times: (T.moveTimes || []).slice(0, T.moves.length), white: bd ? isWhite(bd) : true, opp: readOppElo() || null, oppName: readOppName() || null, eng: engineActive };
        a.push(rec);
      }
      gamesSave(gamesTrim(a), rec.id);
    } catch (e) {}
  }
  // TRACK-BEGIN
  // ---------- Theo dõi ván đầy đủ: không bao giờ rơi nước ----------
  function gridSame(x, y) {
    var r, c;
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) if ((x[r][c] || "") !== (y[r][c] || "")) return false;
    return true;
  }
  // tìm chuỗi 1–3 nước hợp lệ đưa thế `st` tới đúng bàn cờ `target` (khi giữa 2 lần đọc có nhiều nước đi)
  function rvBridge(st, target, depth, want) {
    var L = rvLegal(st), i, n, sub;
    for (i = 0; i < L.length; i++) { n = rvMake(st, L[i]); if (gridSame(n.g, target) && (want === undefined || n.wtm === want)) return [rvUci(L[i])]; }
    if (depth > 1) for (i = 0; i < L.length; i++) {
      n = rvMake(st, L[i]); sub = rvBridge(n, target, depth - 1, want);
      if (sub) return [rvUci(L[i])].concat(sub);
    }
    return null;
  }
  function rvStateAfter(list) {
    var st = rvStart0(), k, m;
    for (k = 0; k < list.length; k++) { m = rvFind(st, list[k]); if (!m) return null; st = rvMake(st, m); }
    return st;
  }
  function rvNormSan(s) { return String(s).replace(/[+#!?]/g, "").replace(/=/g, "").replace(/0/g, "O").replace(/x/g, "").replace(/[\u2013\u2014]/g, "-"); }
  function rvSanFind(st, tok) {
    var legal = rvLegal(st), t = rvNormSan(tok), i;
    for (i = 0; i < legal.length; i++) if (rvNormSan(rvSan(st, legal[i], legal)) === t) return legal[i];
    return null;
  }
  // dựng cả ván từ danh sách nước (SAN) trên trang
  function domUci() {
    var toks = readDomTokens(), st = rvStart0(), out = [], k, m;
    if (!toks.length) return null;
    for (k = 0; k < toks.length; k++) {
      if (/^(1-0|0-1|1\/2-1\/2|\u00bd-\u00bd|\*)$/.test(toks[k])) break;
      m = rvSanFind(st, toks[k]);
      if (!m) return null;
      out.push(rvUci(m)); st = rvMake(st, m);
    }
    return { uci: out, st: st };
  }
  // vào giữa ván / tải lại trang / lỡ nước: lấy lại toàn bộ ván từ danh sách nước, chỉ nhận khi khớp bàn cờ hiện tại
  function adoptDom(g) {
    var r = domUci();
    if (!r || !r.uci.length || !gridSame(r.st.g, g)) return false;
    T.moves = r.uci; T.st = r.st; T.broken = false;
    if (!T.fromStart || !T.gid) {
      T.fromStart = true;
      var a = gamesLoad(), last = null, i, mv = T.moves.join(" ");
      for (i = 0; i < a.length; i++) if (!last || (a[i].t || 0) > (last.t || 0)) last = a[i];
      // tải lại trang giữa ván: nối tiếp ván đã lưu thay vì tạo bản trùng
      if (last && Date.now() - (last.t || 0) < 864e5 && (mv === last.mv || mv.indexOf(last.mv + " ") === 0)) T.gid = last.id;
      else T.gid = Date.now();
    }
    return true;
  }
  function trackMoves(g, dm, stmW) {
    var st = T.st, m, n, br, k;
    if (!st && T.fromStart) { st = rvStateAfter(T.moves); T.st = st; }
    if (st) {
      if (gridSame(st.g, g)) { T.broken = false; return; }                 // quay về đúng thế đã ghi (vd. xem lại nước cũ rồi thoát)
      if (dm) {
        m = rvFind(st, dm.uci);
        if (m) { n = rvMake(st, m); if (gridSame(n.g, g)) { T.moves.push(dm.uci); T.st = n; T.broken = false; return; } }
      }
      if (adoptDom(g)) return;                       // lỡ nhiều nước: danh sách nước của trang cho thứ tự chính xác
      br = rvBridge(st, g, 3, typeof stmW === "boolean" ? stmW : undefined);                       // không đọc được danh sách: dò chuỗi nước hợp lệ ngắn nhất
      if (br) {
        for (k = 0; k < br.length; k++) { st = rvMake(st, rvFind(st, br[k])); T.moves.push(br[k]); }
        T.st = st; T.broken = false; return;
      }
    }
    if (adoptDom(g)) return;
    if (st) T.broken = true;   // đang xem thế cũ / chưa khớp: giữ nguyên ván đã ghi, không ghi rác
  }
  // TRACK-END
  // RV-CORE-BEGIN
  // ---------- Lõi cờ nhỏ cho phần xem lại ván (nước hợp lệ, SAN, chiếu hết) ----------
  function rvStart0() {
    var g = [], rows = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR".split("/");
    rows.forEach(function (rw) {
      var a = [], k;
      for (k = 0; k < rw.length; k++) { var ch = rw.charAt(k); if (/\d/.test(ch)) { var z = +ch; while (z--) a.push(""); } else a.push(ch); }
      g.push(a);
    });
    return { g: g, wtm: true, cast: { K: 1, Q: 1, k: 1, q: 1 }, ep: null };
  }
  function rvPseudo(st) {
    var g = st.g, w = st.wtm, out = [], r, c, p, lp, i, rr, cc, x, d;
    function add(fr, fc, tr, tc, pr, fl) { out.push({ fr: fr, fc: fc, tr: tr, tc: tc, pr: pr || "", fl: fl || "" }); }
    function addP(fr, fc, tr, tc, fl) {
      if (tr === 0 || tr === 7) { "qrbn".split("").forEach(function (q) { add(fr, fc, tr, tc, q, fl); }); }
      else add(fr, fc, tr, tc, "", fl);
    }
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) {
      p = g[r][c];
      if (!p || !isOwnPiece(p, w)) continue;
      lp = p.toLowerCase();
      if (lp === "p") {
        d = w ? -1 : 1; rr = r + d;
        if (rr >= 0 && rr < 8) {
          if (!g[rr][c]) {
            addP(r, c, rr, c, "");
            if (r === (w ? 6 : 1) && !g[r + 2 * d][c]) add(r, c, r + 2 * d, c, "", "dp");
          }
          for (i = -1; i <= 1; i += 2) {
            cc = c + i; if (cc < 0 || cc > 7) continue;
            x = g[rr][cc];
            if (x && !isOwnPiece(x, w)) addP(r, c, rr, cc, "");
            else if (!x && st.ep && st.ep.r === rr && st.ep.c === cc) add(r, c, rr, cc, "", "ep");
          }
        }
      } else if (lp === "n") {
        for (i = 0; i < 8; i++) {
          rr = r + STUDY_KNIGHT[i][0]; cc = c + STUDY_KNIGHT[i][1];
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          x = g[rr][cc]; if (!x || !isOwnPiece(x, w)) add(r, c, rr, cc);
        }
      } else {
        var from = lp === "b" ? 4 : 0, to = lp === "r" ? 4 : 8;
        for (i = from; i < to; i++) {
          rr = r + STUDY_DIRS[i][0]; cc = c + STUDY_DIRS[i][1];
          while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
            x = g[rr][cc];
            if (x) { if (!isOwnPiece(x, w)) add(r, c, rr, cc); break; }
            add(r, c, rr, cc);
            if (lp === "k") break;
            rr += STUDY_DIRS[i][0]; cc += STUDY_DIRS[i][1];
          }
        }
        if (lp === "k" && r === (w ? 7 : 0) && c === 4 && !inCheck(g, w)) {
          var rk = w ? "R" : "r";
          if ((w ? st.cast.K : st.cast.k) && !g[r][5] && !g[r][6] && g[r][7] === rk &&
              !attackersOf(g, r, 5, !w).length && !attackersOf(g, r, 6, !w).length) add(r, 4, r, 6, "", "oo");
          if ((w ? st.cast.Q : st.cast.q) && !g[r][3] && !g[r][2] && !g[r][1] && g[r][0] === rk &&
              !attackersOf(g, r, 3, !w).length && !attackersOf(g, r, 2, !w).length) add(r, 4, r, 2, "", "ooo");
        }
      }
    }
    return out;
  }
  function rvMake(st, m) {
    var g = cloneGrid(st.g), w = st.wtm, p = g[m.fr][m.fc];
    g[m.fr][m.fc] = "";
    if (m.fl === "ep") g[m.fr][m.tc] = "";
    g[m.tr][m.tc] = m.pr ? (w ? m.pr.toUpperCase() : m.pr) : p;
    if (m.fl === "oo") { g[m.fr][5] = g[m.fr][7]; g[m.fr][7] = ""; }
    if (m.fl === "ooo") { g[m.fr][3] = g[m.fr][0]; g[m.fr][0] = ""; }
    var cs = { K: st.cast.K, Q: st.cast.Q, k: st.cast.k, q: st.cast.q };
    if (p === "K") { cs.K = 0; cs.Q = 0; }
    if (p === "k") { cs.k = 0; cs.q = 0; }
    if ((m.fr === 7 && m.fc === 7) || (m.tr === 7 && m.tc === 7)) cs.K = 0;
    if ((m.fr === 7 && m.fc === 0) || (m.tr === 7 && m.tc === 0)) cs.Q = 0;
    if ((m.fr === 0 && m.fc === 7) || (m.tr === 0 && m.tc === 7)) cs.k = 0;
    if ((m.fr === 0 && m.fc === 0) || (m.tr === 0 && m.tc === 0)) cs.q = 0;
    return { g: g, wtm: !w, cast: cs, ep: m.fl === "dp" ? { r: (m.fr + m.tr) / 2, c: m.fc } : null };
  }
  function rvLegal(st) {
    return rvPseudo(st).filter(function (m) { return !inCheck(rvMake(st, m).g, st.wtm); });
  }
  function rvUci(m) { return sqName(m.fr, m.fc) + sqName(m.tr, m.tc) + m.pr; }
  function rvFind(st, uci, legal) {
    var L = legal || rvLegal(st), i;
    for (i = 0; i < L.length; i++) if (rvUci(L[i]) === uci) return L[i];
    return null;
  }
  function rvSan(st, m, legal) {
    var p = st.g[m.fr][m.fc], lp = p.toLowerCase(), s;
    if (m.fl === "oo") s = "O-O";
    else if (m.fl === "ooo") s = "O-O-O";
    else {
      var capt = !!st.g[m.tr][m.tc] || m.fl === "ep";
      if (lp === "p") {
        s = capt ? String.fromCharCode(97 + m.fc) + "x" : "";
        s += sqName(m.tr, m.tc);
        if (m.pr) s += "=" + m.pr.toUpperCase();
      } else {
        s = lp.toUpperCase();
        var others = legal.filter(function (o) { return o !== m && st.g[o.fr][o.fc] === p && o.tr === m.tr && o.tc === m.tc; });
        if (others.length) {
          var sameF = others.some(function (o) { return o.fc === m.fc; }), sameR = others.some(function (o) { return o.fr === m.fr; });
          if (!sameF) s += String.fromCharCode(97 + m.fc);
          else if (!sameR) s += (8 - m.fr);
          else s += String.fromCharCode(97 + m.fc) + (8 - m.fr);
        }
        s += (capt ? "x" : "") + sqName(m.tr, m.tc);
      }
    }
    var n = rvMake(st, m);
    if (inCheck(n.g, n.wtm)) s += rvLegal(n).length ? "+" : "#";
    return s;
  }
  function rvPrepare(game) {
    var toks = String(game.mv || "").split(" ").filter(Boolean), st = rvStart0(), k;
    var R = { st: [st], mv: [], san: [], uci: [], g: game, n: 0, term: "", e: null };
    for (k = 0; k < toks.length; k++) {
      var legal = rvLegal(st), m = rvFind(st, toks[k], legal);
      if (!m) break;
      R.san.push(rvSan(st, m, legal)); R.mv.push(m); R.uci.push(toks[k]);
      st = rvMake(st, m); R.st.push(st);
    }
    R.n = R.mv.length;
    if (!rvLegal(R.st[R.n]).length) R.term = inCheck(R.st[R.n].g, R.st[R.n].wtm) ? "mate" : "stalemate";
    return R;
  }
  // RV-CORE-END

  // ---------- Phân tích bằng engine riêng ----------
  function rvKill() {
    rvRun++;
    if (rvWorker) { try { rvWorker.terminate(); } catch (e) {} rvWorker = null; }
    while (rvBlobs.length) { try { URL.revokeObjectURL(rvBlobs.pop()); } catch (e) {} }
  }
  // Mỗi vị trí lưu: [điểm cp (góc nhìn Trắng), chiếu hết (Trắng), nước tốt nhất, biến chính, cp nước nhì, chiếu hết nước nhì, nước nhì]
  function rvAnalyze(R, ms, onProg, onDone, onFail, opts) {
    opts = opts || {};
    var esrc = opts.src || engSrc;
    if (!esrc) { onFail("engine chưa tải xong, thử lại sau ít giây"); return; }
    rvKill();
    var run = rvRun, n = R.n, i = 0, out = [], lines = {}, w, timer = 0, started = false;
    try {
      var jsUrl = URL.createObjectURL(new Blob([esrc.js], { type: "application/javascript" }));
      rvBlobs.push(jsUrl);
      var wu = jsUrl;
      if (esrc.wasm) {
        var wurl = URL.createObjectURL(new Blob([esrc.wasm], { type: "application/wasm" }));
        rvBlobs.push(wurl); wu = jsUrl + "#" + encodeURIComponent(wurl);
      }
      w = new Worker(wu); rvWorker = w;
    } catch (e) { onFail("không tạo được engine phân tích: " + e.message); return; }
    function fail(m) { if (run !== rvRun) return; clearTimeout(timer); rvKill(); onFail(m); }
    function arm() { clearTimeout(timer); timer = setTimeout(function () { fail("engine phân tích không phản hồi"); }, ms + 20000 + (started ? 0 : (opts.init || 40000))); }
    function next() {
      if (run !== rvRun) return;
      if (i > n) { clearTimeout(timer); rvKill(); onDone(out); return; }
      onProg(i, n);
      if (i === n && R.term) {
        out.push([R.term === "mate" ? (R.st[n].wtm ? -10000 : 10000) : 0, null, "", "", null, null, ""]);
        i++; next(); return;
      }
      lines = {};
      w.postMessage("position startpos" + (i ? " moves " + R.uci.slice(0, i).join(" ") : ""));
      w.postMessage("go movetime " + ms);
      arm();
    }
    w.onerror = function (e) { fail("engine phân tích lỗi: " + (e && e.message ? e.message : "bị chặn")); };
    w.onmessage = function (ev) {
      if (run !== rvRun) return;
      var line = String(ev.data);
      if (line === "uciok") {
        w.postMessage("setoption name MultiPV value " + (opts.mpv || 2));
        w.postMessage("setoption name Skill Level value 20");
        w.postMessage("isready"); return;
      }
      if (line === "readyok") { if (!started) { started = true; w.postMessage("ucinewgame"); next(); } return; }
      if (line.indexOf("info") === 0) {
        if (/ (lowerbound|upperbound)/.test(line)) return;
        var sm = line.match(/ score (cp|mate) (-?\d+)/), pm = line.match(/ pv ((?:[a-h][1-8][a-h][1-8][qrbn]?\s*)+)/), mp = line.match(/ multipv (\d+)/), dp = line.match(/ depth (\d+)/);
        if (sm && pm) lines[mp ? +mp[1] : 1] = { cp: sm[1] === "cp" ? +sm[2] : null, mate: sm[1] === "mate" ? +sm[2] : null, pv: pm[1].trim().split(/\s+/), d: dp ? +dp[1] : 0 };
        return;
      }
      if (line.indexOf("bestmove") === 0) {
        var l1 = lines[1], l2 = lines[2], sg = (i % 2 === 0) ? 1 : -1;
        var bm = (line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/) || [])[1] || "";
        if (!l1) out.push([0, null, bm, bm, null, null, ""]);
        else out.push([
          l1.mate === null ? sg * l1.cp : null, l1.mate !== null ? sg * l1.mate : null, l1.pv[0] || bm, l1.pv.slice(0, 6).join(" "),
          l2 && l2.mate === null ? sg * l2.cp : null, l2 && l2.mate !== null ? sg * l2.mate : null, l2 ? l2.pv[0] : "", l1.d || 0
        ]);
        i++; next();
      }
    };
    w.postMessage("uci");
    arm();
  }

  // ---------- Chấm điểm nước đi ----------
  function wpWhite(c, m) { if (m !== null && m !== undefined) return m > 0 ? 100 : 0; return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1); }
  function rvIsSac(R, i) {
    var st = R.st[i], mv = R.mv[i], w = st.wtm, p = st.g[mv.fr][mv.fc], lp = p.toLowerCase();
    if (lp === "p" || lp === "k") return false;
    var cap = st.g[mv.tr][mv.tc], cv = cap ? STUDY_VAL[cap.toLowerCase()] : 0;
    if (cv >= STUDY_VAL[lp]) return false;
    if (!isThreatened(R.st[i + 1].g, mv.tr, mv.tc, w)) return false;
    if (isThreatened(st.g, mv.fr, mv.fc, w)) return false;
    return true;
  }
  function rvClassify(R, E) {
    var n = R.n, i;
    R.e = E; R.cls = []; R.loss = []; R.wpb = [];
    for (i = 0; i <= n; i++) R.wpb[i] = wpWhite(E[i][0], E[i][1]);
    var sumW = 0, nW = 0, sumB = 0, nB = 0;
    R.cnt = { w: {}, b: {} };
    for (i = 0; i < n; i++) {
      var white = R.st[i].wtm, e0 = E[i];
      var b0 = white ? R.wpb[i] : 100 - R.wpb[i], a1 = white ? R.wpb[i + 1] : 100 - R.wpb[i + 1];
      var isBest = R.uci[i] === e0[2];
      var loss = isBest ? 0 : Math.max(0, b0 - a1), cls, prevLoss = i > 0 ? R.loss[i - 1] : 0;
      if (isBest) cls = "best";
      else if (loss <= 2) cls = "excellent";
      else if (loss <= 5) cls = "good";
      else if (loss <= 10) cls = "inaccuracy";
      else if (loss <= 20) cls = "mistake";
      else cls = "blunder";
      if ((cls === "inaccuracy" || cls === "mistake") && prevLoss >= 15 && loss >= 8) cls = "miss";
      if (isBest && (e0[4] !== null || e0[5] !== null)) {
        var w2 = wpWhite(e0[4], e0[5]); w2 = white ? w2 : 100 - w2;
        if (b0 - w2 >= 15 && b0 < 98) cls = "great";
      }
      if ((isBest || loss <= 2) && b0 <= 90 && a1 >= 45 && rvIsSac(R, i)) cls = "brilliant";
      R.cls[i] = cls; R.loss[i] = loss;
      var acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
      if (white) { sumW += acc; nW++; } else { sumB += acc; nB++; }
      var side = white ? R.cnt.w : R.cnt.b;
      side[cls] = (side[cls] || 0) + 1;
    }
    R.acc = { w: nW ? Math.round(sumW / nW * 10) / 10 : null, b: nB ? Math.round(sumB / nB * 10) / 10 : null };
  }

  // ---------- Giải thích ----------
  function rvEvTxt(e) {
    if (e[1] !== null) return (e[1] > 0 ? "Trắng" : "Đen") + " chiếu hết sau " + Math.abs(e[1]);
    if (Math.abs(e[0]) >= 9000) return e[0] > 0 ? "Trắng chiếu hết" : "Đen chiếu hết";
    var v = e[0] / 100; return (v > 0 ? "+" : "") + v.toFixed(2);
  }
  function rvEvShort(e) {
    if (e[1] !== null) return "#" + Math.abs(e[1]);
    if (Math.abs(e[0]) >= 9000) return "#";
    var v = e[0] / 100; return (v > 0 ? "+" : "") + v.toFixed(1);
  }
  function rvCap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function rvPvSan(st, pvStr, maxN, ply) {
    var toks = String(pvStr || "").split(" ").filter(Boolean), cur = st, out = [], k;
    var num = Math.floor(ply / 2) + 1;
    for (k = 0; k < toks.length && k < (maxN || 4); k++) {
      var legal = rvLegal(cur), m = rvFind(cur, toks[k], legal);
      if (!m) break;
      var s = rvSan(cur, m, legal);
      if (cur.wtm) out.push((num) + ". " + s); else { out.push((k === 0 ? num + "... " : "") + s); num++; }
      cur = rvMake(cur, m);
    }
    return out.join(" ");
  }
  function rvExplain(R, i) {
    var st = R.st[i], white = st.wtm, who = white ? "Trắng" : "Đen", lines = [], uciPlayed = R.uci[i];
    var mine = (!!R.g.white === white) ? "Bạn" : "Đối thủ";
    var step = applyStudyMove(st.g, uciPlayed, white), wasChk = inCheck(st.g, white);
    var intent = step ? describeFollowMove(st.g, step, white, wasChk) : R.san[i];
    if (!R.e) return { title: R.san[i], col: "#e8e6e3", lines: [
      "1. Mục đích trực tiếp: " + intent + ".",
      "2. Ý đồ chiến thuật / chiến lược: " + (step && step.cap ? "đổi quân và thay đổi tương quan lực lượng." : "cải thiện vị trí, phát triển quân và tạo sức ép."),
      "3. Phản hồi dự kiến của đối thủ: chưa có phân tích engine; bấm “Phân tích ván cờ” để xem nước đáp tốt nhất.",
      "4. Đánh giá rủi ro: " + (step && isThreatened(step.g, step.u.tr, step.u.tc, white) ? "quân vừa đi có thể bị tấn công." : "chưa thấy quân vừa đi bị đe doạ ngay.")
    ] };
    var cls = R.cls[i], C = CLS[cls], loss = R.loss[i], e0 = R.e[i], e1 = R.e[i + 1];
    var b0 = white ? R.wpb[i] : 100 - R.wpb[i], a1 = white ? R.wpb[i + 1] : 100 - R.wpb[i + 1];
    var bm = e0[2] ? rvFind(st, e0[2]) : null, bestSan = bm ? rvSan(st, bm, rvLegal(st)) : (e0[2] || "?");
    var direct = intent, strategy = "cải thiện vị trí quân và phối hợp thế trận";
    if (step) {
      if (step.cap) strategy = "ăn quân để thay đổi tương quan lực lượng";
      else if (step.castle) strategy = "nhập thành, đưa Vua tới nơi an toàn và kết nối Xe";
      else if (inCheck(step.g, !white)) strategy = "chiếu Vua, buộc đối thủ phải xử lý mối đe doạ";
      else if (/[nb]/i.test(step.moved) && (step.u.fr === (white ? 7 : 0))) strategy = "phát triển quân nhẹ và tăng kiểm soát trung tâm";
    }
    var response = "chưa xác định nước đáp tốt nhất";
    if (e1 && e1[2] && i + 1 < R.st.length) {
      var repMove = rvFind(R.st[i + 1], e1[2]);
      if (repMove) response = rvSan(R.st[i + 1], repMove, rvLegal(R.st[i + 1])) + " — engine chọn để duy trì thế tốt hoặc phản công";
    }
    var risk = step && isThreatened(step.g, step.u.tr, step.u.tc, white) ? "quân vừa đi đang bị tấn công; kiểm tra xem có đủ bảo vệ không" : "chưa thấy quân vừa đi bị tấn công ngay";
    lines.push("1. Mục đích trực tiếp: " + direct + ".");
    lines.push("2. Ý đồ chiến thuật / chiến lược: " + strategy + ".");
    lines.push("3. Phản hồi dự kiến của đối thủ: " + response + ".");
    lines.push("4. Đánh giá rủi ro: " + risk + ".");
    var bad = cls === "inaccuracy" || cls === "mistake" || cls === "miss" || cls === "blunder";
    if (cls === "brilliant") lines.push("Vì sao: thí quân nhưng engine vẫn thấy thế cờ tốt cho " + who + " — nước đi sâu, khó nhìn ra.");
    else if (cls === "great") {
      var w2 = wpWhite(e0[4], e0[5]); w2 = white ? w2 : 100 - w2;
      lines.push("Vì sao: gần như là nước duy nhất giữ được thế; nước tốt thứ hai kém hơn khoảng " + Math.round(b0 - w2) + "% cơ hội thắng.");
    }
    else if (cls === "best") lines.push("Vì sao: trùng với nước engine chọn.");
    else if (cls === "excellent" || cls === "good") lines.push(loss < 0.5 ? "Vì sao: điểm số gần như ngang nước engine chọn (" + bestSan + "), chỉ khác cách triển khai." : "Vì sao: gần bằng nước tốt nhất (chỉ kém " + loss.toFixed(1) + "%), engine hơi ưu tiên " + bestSan + ".");
    else {
      lines.push("Vì sao bị đánh giá “" + C.n + "”: mất khoảng " + Math.round(loss) + "% cơ hội thắng.");
      var rs = [];
      if (cls === "miss") rs.push("đối thủ vừa đi sai nhưng nước này không tận dụng được");
      if (e1[1] !== null && (white ? e1[1] < 0 : e1[1] > 0)) rs.push("cho phép đối thủ chiếu hết sau " + Math.abs(e1[1]) + " nước");
      if (step && !(step.cap && STUDY_VAL[step.cap.toLowerCase()] >= STUDY_VAL[step.landed.toLowerCase()]) && isThreatened(step.g, step.u.tr, step.u.tc, white)) {
        var hasDef = attackersOf(step.g, step.u.tr, step.u.tc, white).length > 0;
        rs.push(STUDY_NAME[step.landed.toLowerCase()] + " vừa đi tới " + step.u.toSq + " bị đe doạ" + (hasDef ? " và không đủ bảo vệ" : " mà không có quân bảo vệ"));
      }
      var rp = e1[2];
      if (rp && i + 1 < R.st.length) {
        var st1 = R.st[i + 1], rstep = applyStudyMove(st1.g, rp, !white);
        if (rstep) {
          var rm = rvFind(st1, rp), rsan = rm ? rvSan(st1, rm, rvLegal(st1)) : rp;
          if (rstep.cap) rs.push("đối thủ có thể đáp " + rsan + ", ăn " + STUDY_NAME[rstep.cap.toLowerCase()] + " tại " + rstep.u.toSq);
          else if (inCheck(rstep.g, white)) rs.push("đối thủ có thể đáp " + rsan + ", chiếu Vua");
        }
      }
      var bstep = bm ? applyStudyMove(st.g, e0[2], white) : null;
      if (e0[1] !== null && (white ? e0[1] > 0 : e0[1] < 0)) rs.push("bỏ lỡ đường chiếu hết sau " + Math.abs(e0[1]) + " nước bằng " + bestSan);
      else if (bstep && bstep.cap && STUDY_VAL[bstep.cap.toLowerCase()] >= 3) rs.push("bỏ lỡ cơ hội ăn " + STUDY_NAME[bstep.cap.toLowerCase()] + " bằng " + bestSan);
      if (!rs.length || (rs.length === 1 && cls === "miss")) rs.push("thế cờ xấu đi: nước này nhường quyền chủ động hoặc vị trí quân kém hơn nước engine chọn");
      rs.forEach(function (r) { lines.push("• " + rvCap(r)); });
    }
    if (cls !== "best" && cls !== "brilliant" && cls !== "great" && e0[2]) {
      lines.push("👉 Lẽ ra nên đi: " + bestSan + (e0[3] ? "  (biến chính: " + rvPvSan(st, e0[3], 4, i) + ")" : ""));
      var mm = e0[2].match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)/);
      if (mm && bad) {
        var keep = studyThreat; studyThreat = null;
        try {
          var sc = e0[1] === null ? (white ? e0[0] : -e0[0]) : null, mt = e0[1] !== null ? (white ? e0[1] : -e0[1]) : null;
          var ex = buildStudyExplanation(st.g, white, mine === "Đối thủ", mm, e0[3] ? e0[3].split(" ") : [], sc, mt);
          ex.text.split("\n").slice(0, 4).forEach(function (l) { if (l) lines.push(l); });
        } catch (x) {} finally { studyThreat = keep; }
      }
    }
    return { title: R.san[i] + " — " + C.n, col: C.col, ic: C.ic, lines: lines };
  }

  // ---------- Vẽ bàn cờ / biểu đồ ----------
  var RV_GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  function rvBoardSvg(R, ply, flip) {
    var st = R.st[ply], s = '<svg viewBox="0 0 80 80" class="hts-rv-svg">', r, c;
    function X(cc) { return (flip ? 7 - cc : cc) * 10; }
    function Y(rr) { return (flip ? 7 - rr : rr) * 10; }
    var last = ply > 0 ? R.mv[ply - 1] : null;
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) {
      s += '<rect x="' + X(c) + '" y="' + Y(r) + '" width="10" height="10" fill="' + ((r + c) % 2 ? "#769656" : "#eeeed2") + '"/>';
      if (last && ((r === last.fr && c === last.fc) || (r === last.tr && c === last.tc)))
        s += '<rect x="' + X(c) + '" y="' + Y(r) + '" width="10" height="10" class="hts-rv-hl" fill="#f5f682" fill-opacity=".62"/>';
    }
    var colI = flip ? 7 : 0, rowI = flip ? 0 : 7;
    for (r = 0; r < 8; r++) s += '<text x="' + (X(colI) + 0.8) + '" y="' + (Y(r) + 2.9) + '" font-size="2.6" font-weight="700" fill="' + ((r + colI) % 2 ? "#eeeed2" : "#769656") + '">' + (8 - r) + '</text>';
    for (c = 0; c < 8; c++) s += '<text x="' + (X(c) + 9.3) + '" y="' + (Y(rowI) + 9.3) + '" font-size="2.6" font-weight="700" text-anchor="end" fill="' + ((rowI + c) % 2 ? "#eeeed2" : "#769656") + '">' + String.fromCharCode(97 + c) + '</text>';
    if (last && R.e) {
      var cl = R.cls[ply - 1];
      if (cl === "inaccuracy" || cl === "mistake" || cl === "miss" || cl === "blunder") {
        var bu = parseUciMove(R.e[ply - 1][2]);
        if (bu) {
          var x1 = X(bu.fc) + 5, y1 = Y(bu.fr) + 5, x2 = X(bu.tc) + 5, y2 = Y(bu.tr) + 5;
          var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L;
          var tx = x2 - ux * 1.2, ty = y2 - uy * 1.2, bx = tx - ux * 3.4, by = ty - uy * 3.4;
          s += '<g class="hts-rv-ar" fill="#81b64c" stroke="#81b64c" opacity=".88"><line class="hts-rv-al" data-len="' + Math.sqrt((bx - x1) * (bx - x1) + (by - y1) * (by - y1)).toFixed(2) + '" x1="' + x1 + '" y1="' + y1 + '" x2="' + bx + '" y2="' + by + '" stroke-width="2.1" stroke-linecap="round"/>' +
               '<polygon class="hts-rv-ah" stroke="none" points="' + tx + ',' + ty + ' ' + (bx - uy * 2.3) + ',' + (by + ux * 2.3) + ' ' + (bx + uy * 2.3) + ',' + (by - ux * 2.3) + '"/></g>';
        }
      }
    }
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) {
      var ch = st.g[r][c]; if (!ch) continue;
      var isW = ch === ch.toUpperCase();
      s += '<text data-pc="' + r + ',' + c + '" x="' + (X(c) + 5) + '" y="' + (Y(r) + 7.8) + '" font-size="8.6" text-anchor="middle" font-family="\'Segoe UI Symbol\',\'Noto Sans Symbols 2\',\'DejaVu Sans\',serif" fill="' + (isW ? "#fff" : "#1d1d1d") + '" stroke="' + (isW ? "#222" : "#cfcfcf") + '" stroke-width="' + (isW ? ".5" : ".22") + '" paint-order="stroke">' + RV_GLYPH[ch.toLowerCase()] + '\uFE0E</text>';
    }
    if (last && R.cls) {
      var C = CLS[R.cls[ply - 1]];
      s += '<g class="hts-rv-bdg"><circle cx="' + (X(last.tc) + 8.3) + '" cy="' + (Y(last.tr) + 1.7) + '" r="3.3" fill="' + C.col + '" stroke="#fff" stroke-width=".35"/>' +
           '<text x="' + (X(last.tc) + 8.3) + '" y="' + (Y(last.tr) + 2.95) + '" font-size="3.4" font-weight="800" text-anchor="middle" fill="#fff">' + C.ic + '</text></g>';
    }
    return s + '</svg>';
  }
  function rvGraphSvg(R, ply) {
    var n = R.n, W = 300, H = 56, i, pts = "M0," + H;
    for (i = 0; i <= n; i++) pts += " L" + (n ? i / n * W : 0).toFixed(1) + "," + (H * (1 - R.wpb[i] / 100)).toFixed(1);
    pts += " L" + W + "," + H + " Z";
    var cx = n ? ply / n * W : 0;
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" class="hts-rv-gr"><rect width="' + W + '" height="' + H + '" fill="#403d39"/><path d="' + pts + '" fill="#e8e6e3"/>' +
           '<line x1="0" y1="' + H / 2 + '" x2="' + W + '" y2="' + H / 2 + '" stroke="#81b64c" stroke-width=".8" stroke-dasharray="3 3"/>' +
           '<line x1="' + cx + '" y1="0" x2="' + cx + '" y2="' + H + '" stroke="#f7c631" stroke-width="1.6" class="hts-rv-cur"/></svg>';
  }

  // ---------- Giao diện ----------
  function rvOpen() {
    if (rvOv && rvClosing) rvCloseNow();
    if (rvOv) return;
    rvOv = el("div", "hts-rv");
    rvLastView = ""; rvKeyPly = ""; rvKeyBadge = ""; rvPrevWp = null; rvPrevCx = null; rvPrevPf = null;
    uiRoot.appendChild(rvOv);
    rvOv.addEventListener("click", rvClick);
    rvOv.addEventListener("change", function (e) {
      var t = e.target; if (t && t.getAttribute && t.getAttribute("data-a") === "gmin") rvSetMax(t.value);
    });
    window.addEventListener("keydown", rvKey, true);
    rvView = "list"; rvR = null; rvMsg = "";
    rvRender();
    rvAnim(rvOv, [{ opacity: 0, transform: "translateY(28px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 260 });
  }
  function rvClose() {
    if (!rvOv || rvClosing) return;
    if (rvFxOn()) {
      var done = false, fin = function () { if (done) return; done = true; rvCloseNow(); };
      rvClosing = true; rvOv.style.pointerEvents = "none";
      var an = rvAnim(rvOv, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(28px) scale(.98)" }], { duration: 210, easing: "cubic-bezier(0.4,0,1,1)", fill: "forwards" });
      if (an) { an.onfinish = fin; setTimeout(fin, 320); return; }
    }
    rvCloseNow();
  }
  function rvCloseNow() {
    rvClosing = false;
    rvKill(); rvBusy = null;
    window.removeEventListener("keydown", rvKey, true);
    if (rvOv) { rvOv.remove(); rvOv = null; }
    rvR = null; rvView = "list";
    syncs.forEach(function (f) { try { f(); } catch (e) {} });
  }
  function rvKey(e) {
    if (!rvOv || rvClosing) return;
    var k = e.key;
    if (k === "Escape") { rvClose(); e.preventDefault(); e.stopPropagation(); return; }
    if (rvView === "game" && rvR) {
      if (k === "ArrowLeft") rvGo(rvPly - 1);
      else if (k === "ArrowRight") rvGo(rvPly + 1);
      else if (k === "ArrowUp" || k === "Home") rvGo(0);
      else if (k === "ArrowDown" || k === "End") rvGo(rvR.n);
      else return;
      e.preventDefault(); e.stopPropagation();
    }
  }
  function rvGo(p) {
    if (!rvR) return;
    var prev = rvPly;
    rvPly = Math.max(0, Math.min(rvR.n, p));
    rvFxDelay = Math.abs(rvPly - prev) === 1 ? rvDurMs() : 0;
    rvRender();
    if (rvPly !== prev) { try { rvMoveFx(prev, rvPly); } catch (e) {} }
  }
  // Hiệu ứng trượt quân khi xem lại (chỉ khi đi/lùi đúng 1 nước): đường thẳng tâm→tâm,
  // easing cubic-bezier(0.2,0.8,0.2,1), quân đang đi nằm lớp trên cùng, không mờ/vệt/phóng to.
  // Nhập thành: Vua + Xe cùng bắt đầu, cùng thời lượng, cùng easing.
  function rvMoveFx(prev, ply) {
    if (!rvOv || !rvR || rvView !== "game" || Math.abs(ply - prev) !== 1) return;
    var d = rvDurMs(); if (d <= 0) return;
    var svg = rvOv.querySelector(".hts-rv-svg"); if (!svg) return;
    var fwd = ply > prev, m = rvR.mv[fwd ? prev : ply];
    if (!m) return;
    function X(c) { return (rvFlip ? 7 - c : c) * 10; }
    function Y(r) { return (rvFlip ? 7 - r : r) * 10; }
    var pend = [];
    // (rr,cc) = ô đích cuối cùng đang hiển thị; (sr,sc) = ô xuất phát của hiệu ứng
    function slide(rr, cc, sr, sc, pawn) {
      var real = svg.querySelector('text[data-pc="' + rr + "," + cc + '"]');
      if (!real) return;
      var ghost = real.cloneNode(true);
      ghost.removeAttribute("data-pc");
      if (pawn) ghost.textContent = RV_GLYPH.p + "\uFE0E";
      ghost.style.pointerEvents = "none";
      pend.push({ real: real, ghost: ghost, dx: X(sc) - X(cc), dy: Y(sr) - Y(rr) });
    }
    if (fwd) slide(m.tr, m.tc, m.fr, m.fc, !!m.pr);
    else slide(m.fr, m.fc, m.tr, m.tc, false);
    if (m.fl === "oo") { if (fwd) slide(m.fr, 5, m.fr, 7, false); else slide(m.fr, 7, m.fr, 5, false); }
    if (m.fl === "ooo") { if (fwd) slide(m.fr, 3, m.fr, 0, false); else slide(m.fr, 0, m.fr, 3, false); }
    // thêm ghost vào cuối SVG (= lớp trên cùng) và chạy cùng lúc
    pend.forEach(function (o) {
      o.real.style.opacity = "0";
      svg.appendChild(o.ghost);
    });
    pend.forEach(function (o) {
      function done() { if (o.ghost.parentNode) o.ghost.remove(); o.real.style.opacity = ""; }
      try {
        var an = o.ghost.animate(
          [{ transform: "translate(" + o.dx + "px," + o.dy + "px)" }, { transform: "translate(0px,0px)" }],
          { duration: d, easing: MF_EASE, fill: "forwards" });
        an.onfinish = done; an.oncancel = done;
      } catch (e) { done(); }
    });
  }
  function rvFmtDate(t) {
    var d = new Date(t), p = function (x) { return (x < 10 ? "0" : "") + x; };
    return p(d.getDate()) + "/" + p(d.getMonth() + 1) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function rvEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function rvResTxt(res) {
    return res === "win" ? '<b style="color:#81b64c">Thắng</b>' : res === "lose" ? '<b style="color:#ff7769">Thua</b>' :
           res === "draw" ? '<b style="color:#f7c631">Hòa</b>' : '<span style="color:#9a9794">chưa rõ kết quả</span>';
  }
  function rvOppTxt(g) {
    var nm = g.oppName ? rvEsc(g.oppName) : "", el = g.opp ? "(" + g.opp + " Elo)" : "";
    return (nm + (nm && el ? " " : "") + el) || "?";
  }
  function rvOpenGame(id) {
    var a = gamesLoad(), g = null, i;
    for (i = 0; i < a.length; i++) if (a[i].id === id) g = a[i];
    if (!g) return;
    var R = rvPrepare(g);
    if (g.rv && g.rv.e && g.rv.e.length === R.n + 1) { try { rvClassify(R, g.rv.e); R.rvi = g.rv; } catch (e) { R.e = null; } }
    rvR = R; rvPly = 0; rvFlip = !g.white; rvView = "game"; rvBusy = null; rvMsg = "";
    rvRender();
  }
  // ---------- Engine cho chế độ Chuyên gia (Stockfish mới nhất) ----------
  var rvExpSrc = null;
  function rvGm(url, type, onprog, ok, err) {
    try {
      GM_xmlhttpRequest({
        method: "GET", url: url, responseType: type, onprogress: onprog || undefined,
        onload: function (r) { if (r.status >= 400 || (type === "arraybuffer" ? !r.response : !r.responseText)) err("HTTP " + r.status); else ok(r); },
        onerror: function () { err("lỗi mạng"); }, ontimeout: function () { err("quá thời gian"); }
      });
    } catch (e) { err(e.message || String(e)); }
  }
  // ưu tiên: bản Cực hạn đã tải -> bản mới nhất (lite) lấy từ GitHub, lưu IndexedDB -> SF19 lite dự phòng
  function rvExpertSource(say, cb, fail, alive) {
    function use(s) { if (alive()) cb(s); }
    function bad(m) { if (alive()) fail(m); }
    function dl(ver, jsU, wU, canSave) {
      var t0 = Date.now(), last = 0;
      say("đang tải Stockfish " + ver + "...");
      rvGm(wU, "arraybuffer", function (pg) {
        if (!alive() || !pg || !pg.total) return;
        var now = Date.now(); if (now - last < 400) return; last = now;
        say("đang tải Stockfish " + ver + ": " + Math.round(pg.loaded / pg.total * 100) + "%");
      }, function (wr) {
        if (!alive()) return;
        say("đang tải mã engine...");
        rvGm(jsU, "text", null, function (jr) {
          var rec = { ver: ver, js: jr.responseText, wasm: wr.response };
          rvExpSrc = { js: rec.js, wasm: rec.wasm, label: "Stockfish " + ver + " (lite)", ver: ver };
          if (canSave) idbPut("exp", rec, function () {});
          use(rvExpSrc);
        }, function (m) { bad("không tải được mã engine (" + m + ")"); });
      }, function (m) { bad("không tải được Stockfish " + ver + " (" + m + ")"); });
    }
    function fallback() {
      if (!alive()) return;
      if (rvExpSrc) return use(rvExpSrc);
      idbGet("exp", function (err, rec) {
        if (!alive()) return;
        if (!err && rec && rec.js && rec.wasm) { rvExpSrc = { js: rec.js, wasm: rec.wasm, label: "Stockfish " + rec.ver + " (lite)", ver: rec.ver }; return use(rvExpSrc); }
        dl("19.0.1", SF19_JS, SF19_WASM, true);
      });
    }
    function viaGithub() {
      say("đang kiểm tra Stockfish mới nhất...");
      rvGm("https://api.github.com/repos/nmrugg/stockfish.js/releases/latest", "text", null, function (r) {
        if (!alive()) return;
        var ver = "", jsU = "", wU = "";
        try {
          var j = JSON.parse(r.responseText); ver = String(j.tag_name || "").replace(/^v/, "");
          (j.assets || []).forEach(function (x) {
            if (/lite-single\.js$/.test(x.name)) jsU = x.browser_download_url;
            if (/lite-single\.wasm$/.test(x.name)) wU = x.browser_download_url;
          });
        } catch (e) {}
        if (!(/^\d+(\.\d+)*$/.test(ver) && jsU && wU)) return fallback();
        if (rvExpSrc && rvExpSrc.ver === ver) return use(rvExpSrc);
        idbGet("exp", function (err, rec) {
          if (!alive()) return;
          if (!err && rec && rec.ver === ver && rec.js && rec.wasm) { rvExpSrc = { js: rec.js, wasm: rec.wasm, label: "Stockfish " + ver + " (lite)", ver: ver }; return use(rvExpSrc); }
          dl(ver, jsU, wU, true);
        });
      }, fallback);
    }
    if (maxMem) return use({ js: maxMem.js, wasm: maxMem.wasm, label: ENG.max.short + " (bản đầy đủ)" });
    if (maxMeta) {
      idbGet("max", function (err, rec) {
        if (!alive()) return;
        if (!err && rec && rec.js && rec.wasm) use({ js: rec.js, wasm: rec.wasm, label: ENG.max.short + " (bản đầy đủ)" });
        else viaGithub();
      });
    } else viaGithub();
  }
  // ---------- Engine mặc định cho phân tích lịch sử: Stockfish 19 lite (tải 1 lần, lưu IndexedDB) ----------
  var rvSf19Src = null;
  function rvSf19Source(say, cb, fail, alive) {
    function use(x) { if (alive()) cb(x); }
    function bad(m) { if (alive()) fail(m); }
    if (rvSf19Src) return use(rvSf19Src);
    idbGet("sf19", function (err, rec) {
      if (!alive()) return;
      if (!err && rec && rec.js && rec.wasm) { rvSf19Src = { js: rec.js, wasm: rec.wasm, label: "SF19" }; return use(rvSf19Src); }
      var last = 0;
      say("đang tải Stockfish 19 lite...");
      rvGm(SF19_WASM, "arraybuffer", function (pg) {
        if (!alive() || !pg || !pg.total) return;
        var t = Date.now(); if (t - last < 400) return; last = t;
        say("đang tải Stockfish 19 lite: " + Math.round(pg.loaded / pg.total * 100) + "%");
      }, function (wr) {
        if (!alive()) return;
        say("đang tải mã engine...");
        rvGm(SF19_JS, "text", null, function (jr) {
          var r2 = { js: jr.responseText, wasm: wr.response };
          rvSf19Src = { js: r2.js, wasm: r2.wasm, label: "SF19" };
          idbPut("sf19", r2, function () {});
          use(rvSf19Src);
        }, function (m) { bad("không tải được mã engine (" + m + ")"); });
      }, function (m) { bad("không tải được Stockfish 19 lite (" + m + ")"); });
    });
  }
  function rvDoAnalyze() {
    var R = rvR; if (!R || rvBusy || !R.n) return;
    var ms = cfg.revMs || 300, lv = rvLvOf(ms), mpv = 2;
    rvKill();
    var my = rvRun;
    rvBusy = { i: 0, n: R.n, pre: "Đang chuẩn bị engine..." }; rvMsg = "";
    function alive() { return rvRun === my && rvR === R && !!rvBusy; }
    function setPre(t) {
      if (!alive()) return;
      rvBusy.pre = t;
      var pt = rvOv && rvOv.querySelector(".hts-rv-pt"); if (pt) pt.textContent = t;
    }
    function failed(m) { if (rvR !== R || rvRun !== my) return; rvBusy = null; rvMsg = m; rvRender(); }
    function run(src, label) {
      if (!alive()) return;
      rvBusy.pre = "";
      rvAnalyze(R, ms, function (i, n) {
        if (rvR !== R || !rvBusy) return;
        rvBusy.i = i;
        var pf = rvOv && rvOv.querySelector(".hts-rv-pf"), pt = rvOv && rvOv.querySelector(".hts-rv-pt");
        if (pf) pf.style.width = Math.round(i / (n + 1) * 100) + "%";
        if (pt) pt.textContent = (lv.x ? "Chuyên gia · " : "") + "Đang phân tích " + i + "/" + n + "...";
      }, function (E) {
        if (rvR !== R) return;
        rvBusy = null;
        try {
          rvClassify(R, E);
          var ds = 0, dn = 0, q;
          for (q = 0; q < E.length; q++) if (E[q][7]) { ds += E[q][7]; dn++; }
          var rec = { ms: ms, e: E, eng: label || "" };
          if (dn) rec.d = Math.round(ds / dn);
          R.rvi = rec;
          var a = gamesLoad(), k;
          for (k = 0; k < a.length; k++) if (a[k].id === R.g.id) { a[k].rv = rec; a[k].acc = R.acc; }
          gamesSave(a, R.g.id);
        } catch (e) { rvMsg = "lỗi chấm điểm: " + (e && e.message || e); R.e = null; }
        rvRender();
      }, function (m) { if (rvR !== R) return; rvBusy = null; rvMsg = m; rvRender(); }, { src: src, mpv: mpv, init: lv.x ? 120000 : 40000, deep: !!lv.x });
    }
    if (lv.x) {
      rvExpertSource(setPre, run, failed, alive);
    } else {
      rvSf19Source(setPre, function (src) { run(src, "SF19"); }, function (m) {
        // không tải được SF19: dùng tạm engine đang chạy nếu có
        if (engSrc && alive()) { run(engSrc, ENG[engineActive] ? ENG[engineActive].short : ""); return; }
        failed(m);
      }, alive);
    }
    rvRender();
  }
  function rvClick(e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-a]") : null;
    if (!t) return;
    var a = t.getAttribute("data-a"), v = t.getAttribute("data-v");
    try {
      if (a === "close") rvClose();
      else if (a === "back") { rvKill(); rvBusy = null; rvView = "list"; rvR = null; rvRender(); }
      else if (a === "open") rvOpenGame(+v);
      else if (a === "del") {
        if (rvDel !== +v) { rvDel = +v; rvRender(); setTimeout(function () { if (rvDel === +v) { rvDel = 0; if (rvOv && rvView === "list") rvRender(); } }, 3000); }
        else {
          var did = +v, card = t.closest ? t.closest(".hts-rv-card") : null, fin0 = false;
          var fin = function () { if (fin0) return; fin0 = true; var arr = gamesLoad().filter(function (g) { return g.id !== did; }); gamesSave(arr); rvDel = 0; rvRender(); };
          var an = null;
          if (card && rvFxOn()) {
            var h0 = card.offsetHeight;
            card.style.pointerEvents = "none"; card.style.overflow = "hidden";
            an = rvAnim(card, [
              { opacity: 1, transform: "translateX(0px)", height: h0 + "px" },
              { opacity: 0, transform: "translateX(-64px)", height: h0 + "px", offset: .5 },
              { opacity: 0, transform: "translateX(-64px)", height: "0px", paddingTop: "0px", paddingBottom: "0px", marginTop: "0px", marginBottom: "0px" }
            ], { duration: 400, fill: "forwards" });
          }
          if (an) { an.onfinish = fin; setTimeout(fin, 560); } else fin();
        }
      }
      else if (a === "ply") rvGo(+v);
      else if (a === "first") rvGo(0);
      else if (a === "prev") rvGo(rvPly - 1);
      else if (a === "next") rvGo(rvPly + 1);
      else if (a === "last") rvGo(rvR ? rvR.n : 0);
      else if (a === "flip") { rvFlip = !rvFlip; rvFlipFx = true; rvRender(); }
      else if (a === "analyze") rvDoAnalyze();
      else if (a === "stop") { rvKill(); rvBusy = null; rvMsg = "đã dừng phân tích"; rvRender(); }
      else if (a === "lv") { cfg.revMs = +v || 300; save(); rvMsg = ""; rvRender(); }
      else if (a === "pin") {
        var pa = gamesLoad(), pk, on = false;
        for (pk = 0; pk < pa.length; pk++) if (pa[pk].id === +v) { if (pa[pk].pin) delete pa[pk].pin; else pa[pk].pin = Date.now(); on = !!pa[pk].pin; }
        gamesSave(pa);
        if (rvR && rvR.g && rvR.g.id === +v) { if (on) rvR.g.pin = Date.now(); else delete rvR.g.pin; }
        rvPinFx = { id: +v, on: on };
        rvRender();
      }
      else if (a === "gm-") rvSetMax(gMax() - (gMax() > 20 ? 5 : 1));
      else if (a === "gm+") rvSetMax(gMax() + (gMax() >= 20 ? 5 : 1));
      else if (a === "graph" && rvR && rvR.e) {
        var r = t.getBoundingClientRect();
        rvGo(Math.round((e.clientX - r.left) / Math.max(1, r.width) * rvR.n));
      }
    } catch (x) { showErr(x); }
  }
  // ---------- Hiệu ứng giao diện lịch sử ----------
  var RV_EASE = "cubic-bezier(0.2,0.8,0.2,1)";
  function rvFxOn() { return !!(cfg.mfxOn && cfg.mfxDur !== "none"); }
  // quân đi trong màn xem lại chậm hơn bàn cờ chính khoảng 1.6 lần
  function rvDurMs() { var d = mfxDurMs(); return d > 0 ? Math.round(d * 1.6) : 0; }
  function rvAnim(node, kf, opt) {
    if (!node || !node.animate || !rvFxOn()) return null;
    try { opt = opt || {}; if (!opt.easing) opt.easing = RV_EASE; return node.animate(kf, opt); } catch (e) { return null; }
  }
  function rvCapCards() {
    if (!rvOv || rvView !== "list" || rvLastView !== "list") return null;
    var o = {};
    [].forEach.call(rvOv.querySelectorAll(".hts-rv-card"), function (c) { o[c.getAttribute("data-id")] = c.getBoundingClientRect().top; });
    return o;
  }
  function rvFxRun(oldPos) {
    if (!rvOv) return;
    var on = rvFxOn(), view = rvView, game = view === "game" && rvR, delay = rvFxDelay, prevView = rvLastView;
    var pin = rvPinFx, flipFx = rvFlipFx, entering = prevView !== view;
    rvFxDelay = 0; rvPinFx = null; rvFlipFx = false; rvLastView = view;
    rvOv.classList.toggle("nofx", !on);
    var svg = rvOv.querySelector(".hts-rv-svg");
    var key = game ? rvR.g.id + "|" + rvPly : "", plyChanged = key !== rvKeyPly;
    var bkey = game ? key + "|" + (rvR.cls && rvPly > 0 ? rvR.cls[rvPly - 1] : "") : "", bChanged = bkey !== rvKeyBadge;
    var wp = game && rvR.e ? rvR.wpb[rvPly] : 50;
    var cx = game && rvR.n ? rvPly / rvR.n * 300 : 0;
    var pf = rvOv.querySelector(".hts-rv-pf"), pfw = pf ? parseFloat(pf.style.width) || 0 : null;
    var prevWp = rvPrevWp, prevCx = rvPrevCx, prevPf = rvPrevPf;
    rvKeyPly = key; rvKeyBadge = bkey;
    rvPrevWp = game ? wp : null; rvPrevCx = game && rvOv.querySelector(".hts-rv-cur") ? cx : null; rvPrevPf = pfw;
    if (!on) return;
    var inn = rvOv.querySelector(".hts-rv-in"), i;
    // chuyển màn hình danh sách <-> ván đấu
    if (entering && prevView) rvAnim(inn, [{ opacity: 0, transform: "translateX(" + (view === "game" ? 30 : -30) + "px)" }, { opacity: 1, transform: "none" }], { duration: 250 });
    if (view === "list") {
      var cards = rvOv.querySelectorAll(".hts-rv-card");
      if (entering) {
        for (i = 0; i < cards.length; i++) rvAnim(cards[i], [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 280, delay: Math.min(i, 10) * 38, fill: "backwards" });
      } else if (oldPos) {
        // FLIP: thẻ trượt mượt tới vị trí mới (ghim / bỏ ghim / xóa)
        for (i = 0; i < cards.length; i++) {
          var id = cards[i].getAttribute("data-id"), r0 = oldPos[id];
          if (r0 === undefined) continue;
          var dy = r0 - cards[i].getBoundingClientRect().top;
          if (Math.abs(dy) > 1) rvAnim(cards[i], [{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0px)" }], { duration: 320 });
        }
      }
      if (rvDel) {
        var db = rvOv.querySelector('button.dg');
        rvAnim(db, [{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" }, { transform: "translateX(-3px)" }, { transform: "translateX(0)" }], { duration: 300, easing: "ease-out" });
      }
      if (pin) {
        var card = rvOv.querySelector('.hts-rv-card[data-id="' + pin.id + '"]');
        if (card) {
          if (pin.on) {
            rvAnim(card, [{ background: "#6e5c1c", transform: "scale(1.03)" }, { background: "#312e2b", transform: "scale(1)" }], { duration: 750, delay: 140 });
            rvAnim(card.querySelector(".pinic"), [{ transform: "translateY(-18px) rotate(-50deg) scale(2)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 480, delay: 140, easing: "cubic-bezier(.34,1.56,.64,1)", fill: "backwards" });
          } else rvAnim(card, [{ opacity: .5, transform: "scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 320, delay: 140 });
        }
      }
      return;
    }
    if (!game || !svg) return;
    // nút ghim trong màn xem lại
    if (pin) {
      var pb = rvOv.querySelector('.hts-rv-h [data-a="pin"]');
      rvAnim(pb, pin.on ? [{ transform: "scale(1)" }, { transform: "scale(1.3) rotate(-8deg)" }, { transform: "scale(1)" }] : [{ transform: "scale(1)" }, { transform: "scale(.88)" }, { transform: "scale(1)" }], { duration: 440, easing: "cubic-bezier(.34,1.56,.64,1)" });
    }
    // lật bàn cờ
    if (flipFx) rvAnim(svg, [{ transform: "rotate(180deg)", opacity: .25 }, { transform: "rotate(0deg)", opacity: 1 }], { duration: 400 });
    // thanh đánh giá, con trỏ biểu đồ, thanh tiến độ phân tích
    if (prevWp !== null && prevWp !== wp) rvAnim(rvOv.querySelector(".hts-rv-ef"), [{ height: prevWp + "%" }, { height: wp + "%" }], { duration: 320 });
    var cur = rvOv.querySelector(".hts-rv-cur");
    if (cur && prevCx !== null && prevCx !== cx) rvAnim(cur, [{ transform: "translateX(" + (prevCx - cx) + "px)" }, { transform: "translateX(0px)" }], { duration: 320 });
    if (pf && prevPf !== null && prevPf < pfw) rvAnim(pf, [{ width: prevPf + "%" }, { width: pfw + "%" }], { duration: 240, easing: "linear" });
    if (plyChanged) {
      var hls = svg.querySelectorAll(".hts-rv-hl");
      for (i = 0; i < hls.length; i++) rvAnim(hls[i], [{ opacity: 0 }, { opacity: 1 }], { duration: 220, fill: "backwards" });
      rvAnim(rvOv.querySelector(".hts-rv-ex"), [{ opacity: 0, transform: "translateY(7px)" }, { opacity: 1, transform: "none" }], { duration: 240, delay: delay * 0.5, fill: "backwards" });
    }
    if (!bChanged) return;
    var dl = plyChanged ? delay : 0;
    // nhãn đánh giá nước đi: bật ra + sóng lan
    var bd = svg.querySelector(".hts-rv-bdg");
    if (bd) {
      bd.style.transformBox = "fill-box"; bd.style.transformOrigin = "center";
      rvAnim(bd, [{ opacity: 0, transform: "scale(.2)" }, { opacity: 1, transform: "scale(1.3)", offset: .6 }, { opacity: 1, transform: "scale(1)" }], { duration: 650, delay: dl, easing: "cubic-bezier(0.25,0.9,0.3,1)", fill: "backwards" });
      var c0 = bd.querySelector("circle");
      if (c0) {
        var ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        ring.setAttribute("cx", c0.getAttribute("cx")); ring.setAttribute("cy", c0.getAttribute("cy")); ring.setAttribute("r", c0.getAttribute("r"));
        ring.setAttribute("fill", "none"); ring.setAttribute("stroke", c0.getAttribute("fill")); ring.setAttribute("stroke-width", ".55");
        ring.style.pointerEvents = "none"; ring.style.transformBox = "fill-box"; ring.style.transformOrigin = "center";
        svg.appendChild(ring);
        var ra = rvAnim(ring, [{ opacity: 0, transform: "scale(1)" }, { opacity: .95, transform: "scale(1.25)", offset: .15 }, { opacity: 0, transform: "scale(2.8)" }], { duration: 850, delay: dl + 320, fill: "backwards" });
        if (ra) ra.onfinish = function () { if (ring.parentNode) ring.remove(); }; else ring.remove();
      }
    }
    // mũi tên xanh lá (nước nên đi): vẽ dần từ quân tới ô đích rồi hiện đầu mũi tên
    var al = svg.querySelector(".hts-rv-al"), ah = svg.querySelector(".hts-rv-ah");
    if (al) {
      var len = parseFloat(al.getAttribute("data-len")) || 10, da = len + " " + len, d2 = dl + 380;
      rvAnim(al, [{ strokeDasharray: da, strokeDashoffset: len, opacity: 0 }, { strokeDasharray: da, strokeDashoffset: len, opacity: 1, offset: .1 }, { strokeDasharray: da, strokeDashoffset: 0, opacity: 1 }], { duration: 600, delay: d2, fill: "backwards" });
      if (ah) {
        ah.style.transformBox = "fill-box"; ah.style.transformOrigin = "center";
        rvAnim(ah, [{ opacity: 0, transform: "scale(.3)" }, { opacity: 1, transform: "scale(1)" }], { duration: 320, delay: d2 + 480, fill: "backwards" });
      }
    }
  }
  function rvRender() {
    if (!rvOv) return;
    var fxOld = null; try { fxOld = rvCapCards(); } catch (e) {}
    var top = rvOv.scrollTop, ml = rvOv.querySelector(".hts-rv-ml"), mlTop = ml ? ml.scrollTop : -1;
    setHTML(rvOv, rvView === "game" && rvR ? rvGameHtml() : rvListHtml());
    rvOv.scrollTop = top;
    try { rvFxRun(fxOld); } catch (e) {}
    if (rvView === "game") {
      var ml2 = rvOv.querySelector(".hts-rv-ml"), on = rvOv.querySelector(".mb.on");
      if (ml2) {
        if (mlTop >= 0) ml2.scrollTop = mlTop;
        if (on) { var o = on.offsetTop - ml2.offsetTop; if (o < ml2.scrollTop || o > ml2.scrollTop + ml2.clientHeight - 30) ml2.scrollTop = Math.max(0, o - 60); }
      }
    }
  }
  function rvListHtml() {
    var a = gamesSorted(gamesLoad());
    var pins = a.filter(function (g) { return g.pin; }).sort(function (x, y) { return y.pin - x.pin; });
    var list = pins.concat(a.filter(function (g) { return !g.pin; }));
    var h = '<div class="hts-rv-in"><div class="hts-rv-h"><b>📜 Lịch sử ván đấu (' + a.length + (pins.length ? ' · 📌 ' + pins.length : '') + ')</b><button data-a="close">✕</button></div>';
    h += '<div class="hts-rv-cfg"><span>Số ván lưu tối đa<br><small>không tính ván đã ghim</small></span><button data-a="gm-">−</button>' +
         '<input type="number" inputmode="numeric" min="1" max="500" value="' + gMax() + '" data-a="gmin"><button data-a="gm+">+</button></div>';
    if (!a.length) h += '<div class="hts-rv-note">Chưa có ván nào. Ván được tự lưu sau 2 nước đầu (kể cả khi bạn vào giữa ván hoặc tải lại trang). Chỉ giữ ' + gMax() + ' ván gần nhất chưa ghim, ván cũ nhất tự bị xóa; ván ghim thì giữ mãi.</div>';
    list.forEach(function (g) {
      var nm = g.mv ? g.mv.split(" ").length : 0;
      h += '<div class="hts-rv-card' + (g.pin ? ' pin' : '') + '" data-id="' + g.id + '"><div class="hts-rv-ci">' + (g.pin ? '<span class="pinic">📌</span> ' : '') + '<b>' + rvFmtDate(g.t) + '</b> · ' + nm + ' nước · ' + rvResTxt(g.res) + (g.reason ? ' · <i>' + rvEsc(g.reason) + '</i>' : '') + '<br>' +
        'Bạn cầm ' + (g.white ? "Trắng" : "Đen") + ' · Đối thủ ' + rvOppTxt(g) +
        (g.acc ? '<br>Chính xác: Ta ' + (function (v) { return v === null || v === undefined ? "–" : v; })(g.white ? g.acc.w : g.acc.b) + '% · Đối thủ ' + (function (v) { return v === null || v === undefined ? "–" : v; })(g.white ? g.acc.b : g.acc.w) + '%' + (g.rv ? ' · ' + rvLvOf(g.rv.ms).n : '') : '<br><i>chưa phân tích</i>') +
        '</div><div class="hts-rv-cb"><button class="pri" data-a="open" data-v="' + g.id + '">Xem lại</button>' +
        '<button data-a="pin" data-v="' + g.id + '">' + (g.pin ? "Bỏ ghim" : "📌 Ghim") + '</button>' +
        '<button' + (rvDel === g.id ? ' class="dg"' : '') + ' data-a="del" data-v="' + g.id + '">' + (rvDel === g.id ? "Xóa?" : "Xóa") + '</button></div></div>';
    });
    return h + '</div>';
  }
  // ---------- Mức phân tích ----------
  var RV_LV = [{ n: "Nhanh", ms: 150 }, { n: "Chuẩn", ms: 300 }, { n: "Kỹ", ms: 800 }, { n: "Chuyên gia", ms: 6000, x: 1 }];
  function rvLvOf(ms) { ms = +ms || 300; return ms >= 5000 ? RV_LV[3] : ms >= 800 ? RV_LV[2] : ms >= 300 ? RV_LV[1] : RV_LV[0]; }
  function rvDur(s) { return s >= 90 ? "khoảng " + Math.round(s / 60) + " phút" : "khoảng " + Math.max(5, Math.round(s)) + " giây"; }
  function rvInfoHtml(i) {
    return '<div class="hts-rv-note">Đã phân tích: <b>' + rvLvOf(i.ms).n + '</b>' + (i.eng ? ' · ' + String(i.eng).replace(/&/g, "&amp;").replace(/</g, "&lt;") : '') + (i.d ? ' · độ sâu trung bình ' + i.d : '') + '</div>';
  }
  function rvSetMax(v) {
    v = Math.round(+v);
    if (!isFinite(v)) { rvRender(); return; }
    v = Math.max(1, Math.min(500, v));
    var a = gamesLoad(), un = a.filter(function (g) { return !g.pin; }).length;
    if (v < un && !window.confirm("Giảm xuống " + v + " ván sẽ xóa " + (un - v) + " ván cũ nhất chưa ghim. Tiếp tục?")) { rvRender(); return; }
    cfg.gMax = v; save();
    gamesSave(gamesTrim(a));
    rvRender();
  }
  function rvGameHtml() {
    var R = rvR, g = R.g, n = R.n, ply = rvPly, userW = !!g.white, i;
    var h = '<div class="hts-rv-in"><div class="hts-rv-h"><button data-a="back">←</button><b>Xem lại · ' + rvFmtDate(g.t) + '</b><button data-a="pin" data-v="' + g.id + '">' + (g.pin ? "📌 Đã ghim" : "📌 Ghim") + '</button><button data-a="close">✕</button></div>';
    function pl(sideW) {
      var me = sideW === userW, acc = R.acc ? R.acc[sideW ? "w" : "b"] : null;
      return '<div class="hts-rv-pl"><span>' + (me ? "Ta" : "Đối thủ" + (rvOppTxt(g) !== "?" ? " " + rvOppTxt(g) : "")) + (sideW ? " ⬜" : " ⬛") + '</span>' +
             (acc !== null && acc !== undefined ? '<b>' + acc + '%</b>' : '') + '</div>';
    }
    var resG = g.res || (R.term === "mate" ? (((n % 2 === 1) === userW) ? "win" : "lose") : (R.term ? "draw" : ""));
    h += '<div class="hts-rv-note">Kết quả: ' + rvResTxt(resG) + (g.reason ? ' · Lý do: ' + rvEsc(g.reason) : '') + ' · Đối thủ: ' + rvOppTxt(g) + ' · Bạn cầm ' + (userW ? "Trắng" : "Đen") + '</div>';
    h += pl(rvFlip ? true : false);
    var wp = R.e ? R.wpb[ply] : 50, label = R.e ? rvEvShort(R.e[ply]) : "–";
    var fill = rvFlip ? "top:0;height:" + wp + "%" : "bottom:0;height:" + wp + "%";
    h += '<div class="hts-rv-bw"><div class="hts-rv-eb"><div class="hts-rv-ef" style="' + fill + '"></div><span class="hts-rv-ev" style="' + (rvFlip ? "top:2px;color:#222" : "bottom:2px;color:#222") + '">' + label + '</span></div>' +
         '<div class="hts-rv-bd">' + rvBoardSvg(R, ply, rvFlip) + '</div></div>';
    h += pl(rvFlip ? false : true);
    h += '<div class="hts-rv-nav"><button data-a="first">⏮</button><button data-a="prev">◀</button><button data-a="next">▶</button><button data-a="last">⏭</button><button data-a="flip">⇅</button></div>';
    // giải thích
    if (!n) h += '<div class="hts-rv-ex">Ván này chưa có nước đi hợp lệ để xem lại.</div>';
    else if (ply === 0) h += '<div class="hts-rv-ex"><div class="t">Thế cờ ban đầu</div><div>Bấm ▶ hoặc chọn một nước ở danh sách bên dưới. ' + (R.e ? "Mỗi nước sẽ có đánh giá, lý do và nước nên đi." : "Bấm “Phân tích ván cờ” để có đánh giá từng nước.") + '</div></div>';
    else {
      var ex; try { ex = rvExplain(R, ply - 1); } catch (x) { ex = { title: R.san[ply - 1], col: "#e8e6e3", lines: ["(không giải thích được nước này: " + (x && x.message || x) + ")"] }; }
      h += '<div class="hts-rv-ex"><div class="t" style="color:' + ex.col + '">' + (ex.ic ? '<i style="background:' + ex.col + '">' + ex.ic + '</i>' : '') + ex.title + '</div>';
      ex.lines.forEach(function (l) { h += '<div>' + l.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</div>'; });
      h += '</div>';
    }
    // điều khiển phân tích
    if (rvBusy) h += '<div class="hts-rv-an"><div class="hts-rv-pb"><div class="hts-rv-pf" style="width:' + Math.round(rvBusy.i / (rvBusy.n + 1) * 100) + '%"></div></div><div class="hts-rv-pt">' + (rvBusy.pre || ("Đang phân tích " + rvBusy.i + "/" + rvBusy.n + "...")) + '</div><button data-a="stop">Dừng</button></div>';
    else if (n) {
      var ms = cfg.revMs || 300, lv = rvLvOf(ms);
      h += '<div class="hts-rv-note" style="margin-bottom:2px">Độ kỹ phân tích</div><div class="hts-rv-lv">';
      RV_LV.forEach(function (L) { h += '<button data-a="lv" data-v="' + L.ms + '"' + (L === lv ? ' class="on' + (L.x ? ' xp' : '') + '"' : '') + '>' + (L.x ? "🎓 " : "") + L.n + '</button>'; });
      h += '</div><div class="hts-rv-an"><button class="pri" data-a="analyze">' + (R.e ? "🔄 Phân tích lại" : "🔍 Phân tích ván cờ") + '</button></div>';
      if (rvMsg) h += '<div class="hts-rv-note">⚠ ' + rvMsg + '</div>';
      if (R.e && R.rvi) h += rvInfoHtml(R.rvi);
      if (lv.x) h += '<div class="hts-rv-note">🎓 Chuyên gia: dùng Stockfish mới nhất (bản “Cực hạn” nếu bạn đã tải, nếu chưa thì tự lấy bản mới nhất rút gọn), mỗi nước tính ' + (ms / 1000) + ' giây, phân tích sâu · ' + rvDur(n * ms / 1000) + ' cho ván này. Lần đầu có thể phải tải engine.</div>';
      else if (!R.e) h += '<div class="hts-rv-note">Phân tích chạy bằng engine riêng (' + rvDur(n * ms / 1000) + ') nên không làm bot đang chơi bị đứng.</div>';
    }
    if (R.e) {
      h += '<div class="hts-rv-gw" data-a="graph">' + rvGraphSvg(R, ply) + '</div>';
      var rows = "";
      CLS_ORDER.forEach(function (k) {
        var cw = R.cnt.w[k] || 0, cb = R.cnt.b[k] || 0;
        if (cw || cb) rows += '<div class="sr"><span><i style="background:' + CLS[k].col + '">' + CLS[k].ic + '</i>' + CLS[k].n + '</span><b>' + cw + '</b><b>' + cb + '</b></div>';
      });
      var nmW = userW ? "Ta" : "Đối thủ", nmB = userW ? "Đối thủ" : "Ta";
      function ap(v) { return (v === null || v === undefined) ? "–" : v + "%"; }
      h += '<div class="hts-rv-sm"><div class="sr hd"><span>Tổng kết</span><b>' + nmW + '</b><b>' + nmB + '</b></div>' +
           '<div class="sr"><span>Độ chính xác</span><b>' + ap(R.acc ? R.acc.w : null) + '</b><b>' + ap(R.acc ? R.acc.b : null) + '</b></div>' + rows + '</div>';
    }
    // danh sách nước đi
    var ml = "";
    function rvFmtMoveTime(ms) { if (ms === null || ms === undefined || !isFinite(+ms) || +ms < 0) return ""; var sec = +ms / 1000; return sec >= 60 ? Math.floor(sec / 60) + ":" + String(Math.floor(sec % 60)).padStart(2, "0") : sec.toFixed(1) + "s"; }
    function mb(k) {
      var c = R.cls ? CLS[R.cls[k]] : null, tm = g.times && g.times[k] !== undefined ? rvFmtMoveTime(g.times[k]) : "";
      return '<button class="mb' + (ply === k + 1 ? " on" : "") + '" data-a="ply" data-v="' + (k + 1) + '">' + (c ? '<i style="background:' + c.col + '">' + c.ic + '</i>' : '') + R.san[k] + (tm ? ' <small>' + tm + '</small>' : '') + '</button>';
    }
    for (i = 0; i < n; i += 2) ml += '<div class="mr"><span class="num">' + (i / 2 + 1) + '.</span>' + mb(i) + (i + 1 < n ? mb(i + 1) : '<span class="mb"></span>') + '</div>';
    var hdL = userW ? "Ta" : "Đối thủ", hdR = userW ? "Đối thủ" : "Ta";
    var hdRow = '<div class="mr hd"><span class="num"></span><span class="hc' + (userW ? ' me' : '') + '">' + hdL + '</span><span class="hc' + (userW ? '' : ' me') + '">' + hdR + '</span></div>';
    if (n) h += '<div class="hts-rv-ml">' + hdRow + ml + '</div>';
    if (R.term) h += '<div class="hts-rv-note">' + (R.term === "mate" ? "Ván kết thúc bằng chiếu hết." : "Ván kết thúc hòa do hết nước đi (pat).") + '</div>';
    if (R.e) h += '<div class="hts-rv-note">Phân loại dựa trên mức giảm cơ hội thắng so với nước tốt nhất của engine. “Xuất sắc nhất” và “Tuyệt vời” là ước lượng gần đúng; chưa có nhãn “Khai cuộc”.</div>';
    return h + '</div>';
  }
  var stRv = document.createElement("style");
  stRv.textContent = [
    ".hts-rv{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483640;background:#262421;color:#e8e6e3;font:14px/1.45 -apple-system,'Segoe UI',Roboto,sans-serif;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}",
    ".hts-rv *{box-sizing:border-box}",
    ".hts-rv-in{max-width:560px;margin:0 auto;padding:10px 10px 40px}",
    ".hts-rv-h{display:flex;align-items:center;gap:8px;margin-bottom:8px}",
    ".hts-rv-h b{flex:1;font-size:16px}",
    ".hts-rv button{font:inherit;color:#e8e6e3;background:#3d3a37;border:0;border-radius:6px;padding:8px 12px;cursor:pointer;touch-action:manipulation}",
    ".hts-rv button:active{filter:brightness(1.35)}",
    ".hts-rv button.pri{background:#81b64c;color:#fff;font-weight:700}",
    ".hts-rv-note{background:#312e2b;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:12.5px;color:#b8b5b2}",
    ".hts-rv-card{background:#312e2b;border-radius:8px;padding:10px;margin:6px 0;display:flex;align-items:center;gap:8px}",
    ".hts-rv-ci{flex:1;font-size:13px}",
    ".hts-rv-cb{display:flex;flex-direction:column;gap:6px}",
    ".hts-rv-pl{display:flex;justify-content:space-between;padding:4px 2px;font-size:13px;color:#cfcdca}",
    ".hts-rv-pl b{color:#fff;background:#3d3a37;border-radius:4px;padding:0 6px}",
    ".hts-rv-bw{display:flex;gap:6px;align-items:stretch}",
    ".hts-rv-eb{position:relative;width:16px;flex:none;background:#403d39;border-radius:3px;overflow:hidden}",
    ".hts-rv-ef{position:absolute;left:0;right:0;background:#f2f2f2;transition:height .25s ease}",
    ".hts-rv-ev{position:absolute;left:0;right:0;text-align:center;font-size:8.5px;font-weight:700;line-height:1}",
    ".hts-rv-bd{flex:1;min-width:0}",
    ".hts-rv-svg{display:block;width:100%;height:auto;border-radius:3px;touch-action:manipulation}",
    ".hts-rv-nav{display:flex;gap:6px;margin:8px 0}",
    ".hts-rv-nav button{flex:1;font-size:18px;padding:9px 0}",
    ".hts-rv-ex{background:#312e2b;border-radius:8px;padding:10px;margin:6px 0;font-size:13.5px}",
    ".hts-rv-ex div{margin:3px 0}",
    ".hts-rv-ex .t{font-weight:700;font-size:15px;display:flex;align-items:center;gap:6px}",
    ".hts-rv i{display:inline-block;min-width:17px;height:17px;line-height:17px;border-radius:9px;text-align:center;font-style:normal;font-size:10px;font-weight:800;color:#fff;padding:0 3px;margin-right:4px}",
    ".hts-rv-an{display:flex;gap:6px;align-items:center;margin:8px 0;flex-wrap:wrap}",
    ".hts-rv-an button{flex:1}",
    ".hts-rv-pb{flex:1 1 100%;height:8px;background:#403d39;border-radius:5px;overflow:hidden}",
    ".hts-rv-pf{height:100%;background:#81b64c;transition:width .2s}",
    ".hts-rv-pt{flex:1;font-size:12.5px;color:#b8b5b2}",
    ".hts-rv-gw{margin:8px 0;border-radius:6px;overflow:hidden;cursor:pointer}",
    ".hts-rv-gr{display:block;width:100%;height:56px}",
    ".hts-rv-sm{background:#312e2b;border-radius:8px;padding:6px 10px;margin:6px 0}",
    ".hts-rv-sm .sr{display:flex;align-items:center;padding:3px 0;font-size:13px}",
    ".hts-rv-sm .sr span{flex:1}",
    ".hts-rv-sm .sr b{width:52px;text-align:center}",
    ".hts-rv-sm .hd{color:#9a9794;font-size:12px}",
    ".hts-rv-ml{background:#312e2b;border-radius:8px;padding:4px;margin:6px 0;max-height:190px;overflow-y:auto;overscroll-behavior:contain}",
    ".hts-rv-ml .mr{display:flex;align-items:center}",
    ".hts-rv-ml .num{width:30px;text-align:right;padding-right:6px;color:#8b8987;font-size:12.5px}",
    ".hts-rv-ml .mb{flex:1;text-align:left;background:transparent;padding:5px 6px;border-radius:4px;font-size:13.5px}",
    ".hts-rv-ml .mb.on{background:#5d5955;font-weight:700}",
    ".hts-rv-ml .mb small{display:inline-block;margin-left:5px;color:#aaa;font-size:10px;font-weight:400}",
    ".hts-rv-ml .mr.hd{position:sticky;top:-6px;padding-top:6px;z-index:1;background:#312e2b;border-bottom:1px solid #4a4744}",
    ".hts-rv-ml .hc{flex:1;padding:4px 6px;font-size:12px;font-weight:700;color:#9a9794;text-align:left}",
    ".hts-rv-ml .hc.me{color:#81b64c}",
    ".hts-rv-card.pin{border-left:4px solid #f7c631}",
    ".hts-rv button{transition:filter .15s ease,transform .12s ease,background-color .2s ease}",
    ".hts-rv button:active{transform:scale(.93)}",
    ".hts-rv-card{transition:background-color .2s ease,border-color .2s ease}",
    ".hts-rv-card .pinic{display:inline-block}",
    ".hts-rv button.dg{background:#9b2f2f;color:#fff;font-weight:700}",
    ".hts-rv-ml .mb.on{animation:htsrvon .24s ease-out}",
    "@keyframes htsrvon{from{background-color:#81b64c}to{background-color:#5d5955}}",
    ".hts-rv.nofx,.hts-rv.nofx *{animation:none!important;transition:none!important}",
    ".hts-rv-cfg{display:flex;align-items:center;gap:6px;background:#312e2b;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:13px}",
    ".hts-rv-cfg span{flex:1}.hts-rv-cfg small{color:#9a9794;font-size:11.5px}",
    ".hts-rv-cfg input{width:64px;text-align:center;font:inherit;color:#e8e6e3;background:#262421;border:1px solid #5d5955;border-radius:6px;padding:7px 4px}",
    ".hts-rv-lv{display:flex;gap:4px;margin:4px 0}",
    ".hts-rv-lv button{flex:1;padding:8px 2px;font-size:12.5px}",
    ".hts-rv-lv button.on{background:#81b64c;color:#fff;font-weight:700}",
    ".hts-rv-lv button.on.xp{background:#c8941f}"
  ].join("\n");
  uiRoot.appendChild(stRv);
  var historyBtn = mkBtn("📜 Lịch sử ván đấu", function () { rvOpen(); });
  syncs.push(function () { setText(historyBtn, "📜 Lịch sử ván đấu & xem lại (" + gamesLoad().length + " ván · tối đa " + gMax() + " + ghim)"); });

  // ===================== CHẾ ĐỘ CÂU ĐỐ =====================
  // Tự giải câu đố (chess.com/puzzles). Mỗi nước bot đi được ghi lại là ĐÚNG hay SAI:
  //  - SAI  : trang trả quân về chỗ cũ (hoặc báo sai) sau nước đó.
  //  - ĐÚNG : đối thủ đáp lại, hoặc trang báo đã giải xong.
  // Lần sau gặp lại đúng thế đó: đi nước đúng đã lưu, né nước sai đã lưu.
  // Kho lưu RIÊNG (hts_puzzles_v1), không dính tới lịch sử ván đấu. Câu đố trùng (cùng thế xuất phát) luôn gộp thành 1 bản.
  var PKEY = "hts_puzzles_v1";
  var PZ_UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
  var PZ_KEY = /^[1-8pnbrqkPNBRQK\/]+[wb]$/;
  var pz = { id: "", white: true, path: "", lastG: null, pend: null, only: "", cur: "", rerunKey: "" };
  var pzCnt = { raw: null, n: 0, kb: "0 B" };
  function isPuz() { return cfg.mode === "puzzle"; }
  function pzLoad() { try { var a = JSON.parse(localStorage.getItem(PKEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function pzInfo() {
    var raw = ""; try { raw = localStorage.getItem(PKEY) || ""; } catch (e) {}
    if (raw !== pzCnt.raw) {
      var n = 0; try { var a = JSON.parse(raw || "[]"); n = Array.isArray(a) ? a.length : 0; } catch (e) {}
      pzCnt = { raw: raw, n: n, kb: raw.length < 1024 ? raw.length + " B" : (raw.length / 1024).toFixed(1) + " KB" };
    }
    return pzCnt;
  }
  function pzStepOf(r, k, create) {
    var i; if (!r.mv) r.mv = [];
    for (i = 0; i < r.mv.length; i++) if (r.mv[i].k === k) return r.mv[i];
    if (!create) return null;
    var d = { k: k, ok: "", bad: [], opp: "" }; r.mv.push(d); return d;
  }
  function pzMergeInto(a, b) {
    a.t = Math.min(a.t || b.t || Date.now(), b.t || a.t || Date.now());
    a.u = Math.max(a.u || 0, b.u || 0);
    a.plays = (a.plays || 0) + (b.plays || 0);
    if (b.solved) a.solved = true;
    (b.mv || []).forEach(function (s) {
      var d = pzStepOf(a, s.k, true);
      if (s.ok && !d.ok) d.ok = s.ok;
      if (s.opp && !d.opp) d.opp = s.opp;
      (s.bad || []).forEach(function (x) { if (d.bad.indexOf(x) < 0) d.bad.push(x); });
    });
    a.mv.forEach(function (d) { if (d.ok) d.bad = d.bad.filter(function (x) { return x !== d.ok; }); });
  }
  // gộp mọi câu đố trùng (cùng id = cùng thế xuất phát + bên đi) thành 1 bản
  function pzDedupe(list) {
    var map = {}, out = [], dups = 0;
    list.forEach(function (r) {
      if (!r || !r.id) return;
      if (map[r.id]) { pzMergeInto(map[r.id], r); dups++; } else { map[r.id] = r; out.push(r); }
    });
    return { list: out, dups: dups };
  }
  function pzSave(list) {
    var d = pzDedupe(list);
    try { localStorage.setItem(PKEY, JSON.stringify(d.list)); return d; }
    catch (e) { fail("không lưu được câu đố (hết bộ nhớ?) – hãy xoá bớt"); return null; }
  }
  function pzUpdate(id, fn) {
    var list = pzLoad(), i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) { fn(list[i]); list[i].u = Date.now(); pzSave(list); return; }
  }
  function pzClean(r) {
    if (!r || typeof r !== "object" || typeof r.id !== "string" || !PZ_KEY.test(r.id)) return null;
    var o = { id: r.id, t: +r.t || Date.now(), u: +r.u || +r.t || Date.now(), fen: typeof r.fen === "string" ? r.fen.slice(0, 120) : "",
              white: !!r.white, solved: !!r.solved, plays: Math.max(0, Math.round(+r.plays || 0)), mv: [] };
    (Array.isArray(r.mv) ? r.mv : []).slice(0, 60).forEach(function (s) {
      if (!s || typeof s.k !== "string" || !PZ_KEY.test(s.k)) return;
      var d = { k: s.k, ok: PZ_UCI.test(s.ok) ? s.ok : "", opp: PZ_UCI.test(s.opp) ? s.opp : "", bad: [] };
      (Array.isArray(s.bad) ? s.bad : []).slice(0, 40).forEach(function (x) { if (PZ_UCI.test(x) && d.bad.indexOf(x) < 0 && x !== d.ok) d.bad.push(x); });
      o.mv.push(d);
    });
    return o;
  }
  function pzKeyOf(c) { return c.place + (c.white ? "w" : "b"); }
  function pzState(g, wtm, cs, ep) {
    var c = { K: 0, Q: 0, k: 0, q: 0 };
    String(cs || "").split("").forEach(function (ch) { if (c.hasOwnProperty(ch)) c[ch] = 1; });
    var e = null; if (ep && ep !== "-") e = { r: 8 - +ep[1], c: ep.charCodeAt(0) - 97 };
    return { g: cloneGrid(g), wtm: wtm, cast: c, ep: e };
  }
  function pzDiff(x, y) {
    var n = 0, r, c;
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) if ((x[r][c] || "") !== (y[r][c] || "")) n++;
    return n;
  }
  function pzRecNow() {
    if (!pz.id) return null;
    var list = pzLoad(), i;
    for (i = 0; i < list.length; i++) if (list[i].id === pz.id) return list[i];
    return null;
  }
  function pzFast(c) {
    try { var r = pzRecNow(), s = r && pzStepOf(r, pzKeyOf(c), false); return !!(s && s.ok); } catch (e) { return false; }
  }
  function pzSM(s) { return s + (pz.cur ? " searchmoves " + pz.cur : ""); }

  // chữ phản hồi của trang (để phát hiện báo sai / đã giải xong)
  function pzFbText() {
    var out = "", nodes = document.querySelectorAll('[class*="feedback"],[class*="incorrect"],[class*="solved"],[class*="puzzle-complete"]'), i, n, t;
    for (i = 0; i < nodes.length && i < 30; i++) {
      n = nodes[i];
      if (host.contains(n) || !n.getClientRects().length) continue;
      t = (n.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (t && t.length < 160) out += t + "|";
    }
    return out;
  }
  function pzFbKind(t) {
    if (!t) return "";
    if (/incorrect|not the move|wrong|try again|không phải|thử lại|chưa đúng|sai rồi|nước sai/.test(t)) return "bad";
    if (/solved|correct|best move|great|nice|excellent|brilliant|hoàn thành|đã giải|chính xác|nước đúng|tuyệt/.test(t)) return "ok";
    return "";
  }

  // bắt đầu / nhận ra câu đố mới (gọi ở lượt của mình)
  function pzSync(b, white, cs, ep) {
    var key = b.place + (white ? "w" : "b");
    var fresh = !pz.id || white !== pz.white || location.pathname !== pz.path || (pz.lastG && pzDiff(pz.lastG, b.g) > 8);
    pz.lastG = b.g;
    if (!fresh) return;
    pz.id = key; pz.white = white; pz.path = location.pathname; pz.pend = null; pz.rerunKey = "";
    var list = pzLoad(), r = null, i;
    for (i = 0; i < list.length; i++) if (list[i].id === key) r = list[i];
    var isNew = !r;
    if (!r) { r = { id: key, t: Date.now(), u: Date.now(), fen: b.place + " " + (white ? "w" : "b") + " " + (cs || "-") + " " + (ep || "-") + " 0 1", white: white, mv: [], solved: false, plays: 0 }; list.push(r); }
    r.plays = (r.plays || 0) + 1; r.u = Date.now();
    pzSave(list);
    var bad = 0; r.mv.forEach(function (s) { bad += s.bad.length; });
    status(isNew ? "câu đố mới: bắt đầu ghi nhớ nước đúng/sai" : "câu đố đã gặp: nhớ " + r.mv.filter(function (s) { return s.ok; }).length + " nước đúng, " + bad + " nước sai");
  }
  // gọi từ play(): ghi lại nước bot sắp đi
  function pzOnPlay(from, to, promo) {
    if (!isPuz() || !pz.id) return;
    var board = getBoard(); if (!board) return;
    var b = readBoard(board), c = (cur && cur.place === b.place) ? cur : null, white = c ? c.white : isWhite(board);
    var uci = from + to + (promo || ""), st = null;
    try {
      var s0 = pzState(b.g, white, c ? c.cs : castleStr(), c ? c.ep : "-"), m = rvFind(s0, uci);
      if (m) st = rvMake(s0, m);
    } catch (e) {}
    pz.pend = { uci: uci, k: b.place + (white ? "w" : "b"), before: b.place, st: st, at: Date.now(), mine: null, mineG: null, mineAt: 0, fb0: pzFbText() };
  }
  // gọi mỗi tick: xem trang phản hồi thế nào với nước vừa đi
  function pzWatch(b) {
    var p = pz.pend; if (!p) return;
    var now = Date.now();
    if (b.place === p.before) {
      if (p.mine) pzMark("bad");                       // quân bị trả về chỗ cũ = nước sai
      else if (now - p.at > 8000) pz.pend = null;      // bấm không ăn: bỏ qua, không ghi bậy
      return;
    }
    if (!p.mine) { p.mine = b.place; p.mineG = cloneGrid(b.g); p.mineAt = now; }
    if (b.place === p.mine) {
      var t = pzFbText(), kind = (t !== p.fb0) ? pzFbKind(t) : "", dt = now - p.mineAt;
      if (kind === "bad" && dt > 1200) pzMark("bad");
      else if (kind === "ok" && dt > 1800) pzMark("ok", null, true);   // báo ok mà không còn nước đáp = đã giải xong
      return;
    }
    var d = pzDiff(p.mineG, b.g);
    if (d >= 1 && d <= 4) pzMark("ok", b, false);       // đối thủ đáp lại = nước đúng
    else pzMark("ok", null, true);                       // nhảy sang câu đố khác sau nước đó = vừa giải xong
  }
  function pzMark(kind, bAfter, solved) {
    var p = pz.pend; if (!p) return;
    pz.pend = null;
    var id = pz.id; if (!id) return;
    var reply = "";
    if (kind === "ok" && bAfter && p.st) { try { var br = rvBridge(p.st, bAfter.g, 1); if (br && br[0]) reply = br[0]; } catch (e) {} }
    pzUpdate(id, function (r) {
      var d = pzStepOf(r, p.k, true);
      if (kind === "bad") {
        if (d.ok === p.uci) d.ok = "";
        if (d.bad.indexOf(p.uci) < 0) d.bad.push(p.uci);
      } else {
        d.ok = p.uci; d.bad = d.bad.filter(function (x) { return x !== p.uci; });
        if (reply) d.opp = reply;
        if (solved) r.solved = true;
      }
    });
    if (kind === "bad") { lastKey = ""; lastTime = 0; status("câu đố: nước " + p.uci + " SAI – đã ghi nhớ để né"); tickSoon(); }
    else status(solved ? "câu đố: đã giải xong – đã lưu nước đúng" : "câu đố: nước " + p.uci + " ĐÚNG – đã ghi nhớ");
  }
  // lúc engine trả nước: dùng nước đúng đã lưu / né nước sai đã lưu. Trả về: null (giữ nguyên) | "rerun" | mảng nước mới
  function pzDecide(c, now, m) {
    var rec = pzRecNow(); if (!rec) return null;
    var s = pzStepOf(rec, pzKeyOf(c), false); if (!s) return null;
    var uci = m[1] + m[2] + (m[3] || ""), mm;
    if (s.ok) {
      if (s.ok === uci) return null;
      mm = s.ok.match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)/);
      if (mm) { status("câu đố: dùng nước đúng đã lưu " + s.ok); return mm; }
      return null;
    }
    if (s.bad.indexOf(uci) < 0) return null;
    var L = rvLegal(pzState(now.g, c.white, c.cs, c.ep)).map(rvUci).filter(function (u) { return s.bad.indexOf(u) < 0; });
    if (!L.length) return null;
    if (pz.rerunKey === c.key) { mm = L[0].match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)/); return mm; }
    pz.rerunKey = c.key; pz.only = L.join(" ");
    status("câu đố: né nước sai đã lưu, tính lại");
    return "rerun";
  }

  // ---------- Giao diện: lịch sử câu đố ----------
  var pzOv = null, pzView = "list", pzSelId = "", pzStepI = 0, pzFlip = false, pzDel = "", pzDelAll = false, pzMsg = "";
  var PZ_GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  function pzGridOfKey(k) {
    var rows = k.slice(0, -1).split("/"), g = [], r, i;
    for (r = 0; r < 8; r++) {
      var a = [], rw = rows[r] || "";
      for (i = 0; i < rw.length; i++) { var ch = rw.charAt(i); if (/\d/.test(ch)) { var z = +ch; while (z--) a.push(""); } else a.push(ch); }
      while (a.length < 8) a.push("");
      g.push(a.slice(0, 8));
    }
    return g;
  }
  function pzSanOf(k, uci, wtm) {
    try {
      var g = pzGridOfKey(k), st = { g: g, wtm: wtm, cast: { K: 1, Q: 1, k: 1, q: 1 }, ep: null }, legal = rvLegal(st), m = rvFind(st, uci, legal);
      if (m) return rvSan(st, m, legal);
    } catch (e) {}
    return uci;
  }
  function pzBoardSvg(g, flip, arrows) {
    var s = '<svg viewBox="0 0 80 80" class="hts-rv-svg">', r, c;
    function X(cc) { return (flip ? 7 - cc : cc) * 10; }
    function Y(rr) { return (flip ? 7 - rr : rr) * 10; }
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) s += '<rect x="' + X(c) + '" y="' + Y(r) + '" width="10" height="10" fill="' + ((r + c) % 2 ? "#769656" : "#eeeed2") + '"/>';
    var colI = flip ? 7 : 0, rowI = flip ? 0 : 7;
    for (r = 0; r < 8; r++) s += '<text x="' + (X(colI) + 0.8) + '" y="' + (Y(r) + 2.9) + '" font-size="2.6" font-weight="700" fill="' + ((r + colI) % 2 ? "#eeeed2" : "#769656") + '">' + (8 - r) + '</text>';
    for (c = 0; c < 8; c++) s += '<text x="' + (X(c) + 9.3) + '" y="' + (Y(rowI) + 9.3) + '" font-size="2.6" font-weight="700" text-anchor="end" fill="' + ((rowI + c) % 2 ? "#eeeed2" : "#769656") + '">' + String.fromCharCode(97 + c) + '</text>';
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) {
      var ch = g[r][c]; if (!ch) continue;
      var isW = ch === ch.toUpperCase();
      s += '<text x="' + (X(c) + 5) + '" y="' + (Y(r) + 7.8) + '" font-size="8.6" text-anchor="middle" font-family="\'Segoe UI Symbol\',\'Noto Sans Symbols 2\',\'DejaVu Sans\',serif" fill="' + (isW ? "#fff" : "#1d1d1d") + '" stroke="' + (isW ? "#444" : "#ddd") + '" stroke-width=".25">' + PZ_GLYPH[ch.toLowerCase()] + '</text>';
    }
    (arrows || []).forEach(function (a) {
      var m = String(a.u).match(/^([a-h])([1-8])([a-h])([1-8])/); if (!m) return;
      var x1 = X(m[1].charCodeAt(0) - 97) + 5, y1 = Y(8 - +m[2]) + 5, x2 = X(m[3].charCodeAt(0) - 97) + 5, y2 = Y(8 - +m[4]) + 5;
      var dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / L, uy = dy / L;
      var tx = x2 - ux * 1.2, ty = y2 - uy * 1.2, bx = tx - ux * 3.4, by = ty - uy * 3.4;
      s += '<g fill="' + a.col + '" stroke="' + a.col + '" opacity=".85"><line x1="' + x1 + '" y1="' + y1 + '" x2="' + bx + '" y2="' + by + '" stroke-width="1.7" stroke-linecap="round"/>' +
           '<polygon stroke="none" points="' + tx + ',' + ty + ' ' + (bx - uy * 2.3) + ',' + (by + ux * 2.3) + ' ' + (bx + uy * 2.3) + ',' + (by - ux * 2.3) + '"/></g>';
    });
    return s + '</svg>';
  }
  function pzFind(id) { var l = pzLoad(), i; for (i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
  function pzOpen() {
    if (pzOv) return;
    try { var d = pzDedupe(pzLoad()); if (d.dups) pzSave(d.list); } catch (e) {}
    pzOv = el("div", "hts-rv");
    uiRoot.appendChild(pzOv);
    pzOv.addEventListener("click", pzClick);
    window.addEventListener("keydown", pzKey, true);
    pzView = "list"; pzSelId = ""; pzDel = ""; pzDelAll = false; pzMsg = "";
    pzRender();
  }
  function pzClose() {
    window.removeEventListener("keydown", pzKey, true);
    if (pzOv) { pzOv.remove(); pzOv = null; }
    syncs.forEach(function (f) { try { f(); } catch (e) {} });
  }
  function pzKey(e) {
    if (!pzOv) return;
    if (e.key === "Escape") { if (pzView === "detail") { pzView = "list"; pzRender(); } else pzClose(); e.preventDefault(); e.stopPropagation(); }
  }
  function pzRender() {
    if (!pzOv) return;
    var top = pzOv.scrollTop;
    setHTML(pzOv, pzView === "detail" ? pzDetailHtml() : pzListHtml());
    pzOv.scrollTop = top;
  }
  function pzListHtml() {
    var a = pzLoad().sort(function (x, y) { return (y.u || 0) - (x.u || 0); }), inf = pzInfo();
    var h = '<div class="hts-rv-in"><div class="hts-rv-h"><b>🧩 Lịch sử câu đố (' + a.length + ')</b><button data-a="close">✕</button></div>';
    h += '<div class="hts-rv-note">Kho riêng, <b>không</b> lẫn với lịch sử ván đấu. Dung lượng đang dùng: <b>' + inf.kb + '</b>. Câu đố trùng (cùng thế xuất phát) tự gộp thành 1 bản.</div>';
    h += '<div class="hts-rv-an"><button data-a="dedupe">🧹 Gộp / xoá trùng</button><button' + (pzDelAll ? ' class="dg"' : '') + ' data-a="delall">' + (pzDelAll ? "Chắc chắn xoá hết?" : "🗑 Xoá tất cả") + '</button></div>';
    if (pzMsg) h += '<div class="hts-rv-note">' + rvEsc(pzMsg) + '</div>';
    if (!a.length) h += '<div class="hts-rv-note">Chưa có câu đố nào. Vào trang câu đố (chess.com/puzzles), chuyển sang chế độ “Câu đố” rồi để bot tự giải: mỗi nước đúng/sai sẽ được lưu ở đây.</div>';
    a.forEach(function (r) {
      var okN = 0, badN = 0; (r.mv || []).forEach(function (s) { if (s.ok) okN++; badN += s.bad.length; });
      h += '<div class="hts-rv-card" data-id="' + rvEsc(r.id) + '"><div class="hts-rv-ci"><b>' + rvFmtDate(r.u || r.t) + '</b> · ' + (r.solved ? "✅ đã giải" : "⏳ chưa giải xong") + '<br>' +
           'Bạn cầm ' + (r.white ? "Trắng" : "Đen") + ' · ' + okN + ' nước đúng · ' + badN + ' nước sai đã ghi · gặp ' + (r.plays || 1) + ' lần</div>' +
           '<div class="hts-rv-cb"><button class="pri" data-a="open" data-v="' + rvEsc(r.id) + '">Xem thế</button>' +
           '<button' + (pzDel === r.id ? ' class="dg"' : '') + ' data-a="del" data-v="' + rvEsc(r.id) + '">' + (pzDel === r.id ? "Xóa?" : "Xóa") + '</button></div></div>';
    });
    return h + '</div>';
  }
  function pzDetailHtml() {
    var r = pzFind(pzSelId);
    if (!r) { pzView = "list"; return pzListHtml(); }
    var mv = r.mv || [], n = mv.length, i = Math.max(0, Math.min(Math.max(0, n - 1), pzStepI)), s = n ? mv[i] : null;
    var key = s ? s.k : r.id, g = pzGridOfKey(key), wtm = key.slice(-1) === "w", flip = pzFlip ? !r.white : !!(r.white === false);
    var arrows = [];
    if (s) { s.bad.forEach(function (u) { arrows.push({ u: u, col: "#ca3431" }); }); if (s.ok) arrows.push({ u: s.ok, col: "#81b64c" }); }
    var h = '<div class="hts-rv-in"><div class="hts-rv-h"><button data-a="back">←</button><b>Câu đố · ' + rvFmtDate(r.u || r.t) + '</b><button data-a="close">✕</button></div>';
    h += '<div class="hts-rv-note">Bạn cầm ' + (r.white ? "Trắng" : "Đen") + ' · ' + (r.solved ? "✅ đã giải xong" : "⏳ chưa giải xong") + ' · gặp ' + (r.plays || 1) + ' lần</div>';
    h += '<div class="hts-rv-bw"><div class="hts-rv-bd">' + pzBoardSvg(g, flip, arrows) + '</div></div>';
    h += '<div class="hts-rv-nav"><button data-a="pprev">◀</button><button data-a="pnext">▶</button><button data-a="pflip">⇅</button></div>';
    if (!s) h += '<div class="hts-rv-ex">Câu đố này chưa ghi được nước nào (mới bắt đầu). Thế xuất phát đang hiển thị.</div>';
    else {
      h += '<div class="hts-rv-ex"><div class="t">Bước ' + (i + 1) + '/' + n + ' · ' + (wtm ? "Trắng" : "Đen") + ' đi</div>';
      h += '<div>' + (s.ok ? '✅ Nước đúng: <b style="color:#81b64c">' + rvEsc(pzSanOf(s.k, s.ok, wtm)) + '</b> (' + s.ok + ')' : '❔ Chưa biết nước đúng ở thế này') + '</div>';
      if (s.bad.length) h += '<div>❌ Nước sai đã gặp: <b style="color:#ff7769">' + s.bad.map(function (u) { return rvEsc(pzSanOf(s.k, u, wtm)); }).join(", ") + '</b></div>';
      if (s.opp) h += '<div>↩ Đối thủ đáp: ' + s.opp + '</div>';
      h += '</div>';
    }
    h += '<div class="hts-rv-note">Mũi tên xanh = nước đúng · đỏ = nước sai đã ghi nhớ (bot sẽ né).</div>';
    if (n) {
      h += '<div class="hts-rv-ml">';
      mv.forEach(function (st, k) { h += '<div class="mr"><span class="num">' + (k + 1) + '.</span><button class="mb' + (k === i ? " on" : "") + '" data-a="pstep" data-v="' + k + '">' + (st.ok ? "✅ " + rvEsc(pzSanOf(st.k, st.ok, st.k.slice(-1) === "w")) : "❔ chưa rõ") + (st.bad.length ? " · ❌" + st.bad.length : "") + '</button></div>'; });
      h += '</div>';
    }
    h += '<div class="hts-rv-an"><button' + (pzDel === r.id ? ' class="dg"' : '') + ' data-a="del" data-v="' + rvEsc(r.id) + '">' + (pzDel === r.id ? "Xóa câu đố này?" : "🗑 Xóa câu đố này") + '</button></div>';
    return h + '</div>';
  }
  function pzClick(e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-a]") : null; if (!t) return;
    var a = t.getAttribute("data-a"), v = t.getAttribute("data-v"), r, l, d;
    pzMsg = "";
    if (a === "close") return pzClose();
    if (a === "back") { pzView = "list"; pzDel = ""; return pzRender(); }
    if (a === "open") { pzSelId = v; pzStepI = 0; pzView = "detail"; pzFlip = false; pzDel = ""; return pzRender(); }
    if (a === "pprev") { pzStepI = Math.max(0, pzStepI - 1); return pzRender(); }
    if (a === "pnext") { r = pzFind(pzSelId); pzStepI = Math.min(Math.max(0, ((r && r.mv) || []).length - 1), pzStepI + 1); return pzRender(); }
    if (a === "pstep") { pzStepI = +v || 0; return pzRender(); }
    if (a === "pflip") { pzFlip = !pzFlip; return pzRender(); }
    if (a === "del") {
      if (pzDel !== v) { pzDel = v; return pzRender(); }
      l = pzLoad().filter(function (x) { return x.id !== v; }); pzSave(l); pzDel = "";
      if (pz.id === v) { pz.id = ""; pz.pend = null; }
      pzView = "list"; pzMsg = "Đã xoá 1 câu đố, bộ nhớ được giải phóng."; return pzRender();
    }
    if (a === "delall") {
      if (!pzDelAll) { pzDelAll = true; return pzRender(); }
      try { localStorage.removeItem(PKEY); } catch (x) {}
      pzDelAll = false; pz.id = ""; pz.pend = null; pzMsg = "Đã xoá toàn bộ câu đố."; return pzRender();
    }
    if (a === "dedupe") {
      d = pzDedupe(pzLoad()); pzSave(d.list);
      pzMsg = d.dups ? "Đã gộp " + d.dups + " câu đố trùng, mỗi câu chỉ còn 1 bản." : "Không có câu đố trùng.";
      return pzRender();
    }
  }
  var puzzleBtn = mkBtn("🧩 Lịch sử câu đố", function () { pzOpen(); });
  syncs.push(function () { var i = pzInfo(); setText(puzzleBtn, "🧩 Lịch sử câu đố (" + i.n + " câu · " + i.kb + ")"); });

  // ---------- Xuất / Nhập: lịch sử đấu, cài đặt, câu đố ----------
  var pxOv = null, pxKind = "", pxSel = {}, pxFile = false, pxRv = false;
  function pxItems() {
    if (pxKind === "games") return gamesSorted(gamesLoad()).map(function (g) {
      var nm = g.mv ? g.mv.split(" ").length : 0;
      return { id: String(g.id), title: rvFmtDate(g.t) + " · " + nm + " nước · " + rvResTxt(g.res), sub: "Bạn cầm " + (g.white ? "Trắng" : "Đen") + " · Đối thủ " + rvOppTxt(g) + (g.pin ? " · 📌" : "") };
    });
    return pzLoad().sort(function (x, y) { return (y.u || 0) - (x.u || 0); }).map(function (r) {
      var okN = 0, badN = 0; (r.mv || []).forEach(function (s) { if (s.ok) okN++; badN += s.bad.length; });
      return { id: r.id, title: rvFmtDate(r.u || r.t) + " · " + (r.solved ? "✅ đã giải" : "⏳ chưa xong"), sub: "Bạn cầm " + (r.white ? "Trắng" : "Đen") + " · " + okN + " đúng · " + badN + " sai" };
    });
  }
  function pxOpen(kind) {
    if (pxOv) pxCloseNow();
    pxKind = kind; pxSel = {};
    pxOv = el("div", "hts-rv");
    uiRoot.appendChild(pxOv);
    pxOv.addEventListener("click", pxClick);
    pxRender();
  }
  function pxCloseNow() { if (pxOv) { pxOv.remove(); pxOv = null; } }
  function pxRender() {
    if (!pxOv) return;
    var top = pxOv.scrollTop, items = pxItems(), n = 0, k;
    for (k in pxSel) if (pxSel[k]) n++;
    var isG = pxKind === "games";
    var h = '<div class="hts-rv-in"><div class="hts-rv-h"><b>' + (isG ? "📜 Xuất lịch sử đấu" : "🧩 Xuất câu đố") + ' (' + items.length + ')</b><button data-a="x">✕</button></div>';
    h += '<div class="hts-rv-note">Chạm vào từng mục để chọn / bỏ chọn. Chọn 1, nhiều hoặc tất cả rồi bấm xuất.</div>';
    h += '<div class="hts-rv-lv"><button data-a="all">☑ Chọn tất cả</button><button data-a="none">☐ Bỏ chọn</button></div>';
    h += '<div class="hts-rv-lv"><button data-a="mode" data-v="0"' + (!pxFile ? ' class="on"' : '') + '>📋 Chép</button><button data-a="mode" data-v="1"' + (pxFile ? ' class="on"' : '') + '>💾 Tải file .json</button></div>';
    if (isG) h += '<div class="hts-rv-lv"><button data-a="rv"' + (pxRv ? ' class="on"' : '') + '>' + (pxRv ? "☑" : "☐") + ' Kèm dữ liệu phân tích (nặng hơn)</button></div>';
    if (!items.length) h += '<div class="hts-rv-note">Chưa có dữ liệu để xuất.</div>';
    items.forEach(function (it) {
      h += '<div class="hts-rv-card hts-px' + (pxSel[it.id] ? ' sel' : '') + '" data-a="tog" data-v="' + rvEsc(it.id) + '"><div class="hts-rv-ci"><span class="px-ck">' + (pxSel[it.id] ? "☑" : "☐") + '</span> <b>' + rvEsc(it.title) + '</b><br>' + rvEsc(it.sub) + '</div></div>';
    });
    h += '<div class="hts-rv-bar"><button class="pri"' + (n ? '' : ' disabled') + ' data-a="exsel">Xuất đã chọn (' + n + ')</button><button class="pri" data-a="exall">Xuất tất cả (' + items.length + ')</button></div>';
    setHTML(pxOv, h + '</div>');
    pxOv.scrollTop = top;
  }
  function pxClick(e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-a]") : null; if (!t) return;
    var a = t.getAttribute("data-a"), v = t.getAttribute("data-v"), ids = [], k;
    if (a === "x") return pxCloseNow();
    if (a === "tog") { pxSel[v] = !pxSel[v]; return pxRender(); }
    if (a === "all") { pxItems().forEach(function (it) { pxSel[it.id] = true; }); return pxRender(); }
    if (a === "none") { pxSel = {}; return pxRender(); }
    if (a === "mode") { pxFile = v === "1"; return pxRender(); }
    if (a === "rv") { pxRv = !pxRv; return pxRender(); }
    if (a === "exsel" || a === "exall") {
      if (a === "exsel") { for (k in pxSel) if (pxSel[k]) ids.push(k); if (!ids.length) return; }
      var json = pxKind === "games" ? exportGames(a === "exall" ? null : ids, pxRv) : exportPuz(a === "exall" ? null : ids);
      pxDeliver(json, pxKind === "games" ? "lịch sử đấu" : "câu đố", pxKind === "games" ? "ho-dao-lich-su" : "ho-dao-cau-do");
      pxCloseNow();
    }
  }
  function exportGames(ids, withRv) {
    var all = gamesLoad(), set = {};
    if (ids) ids.forEach(function (i) { set[i] = 1; });
    var pick = all.filter(function (g) { return !ids || set[String(g.id)]; }).map(function (g) {
      var c = JSON.parse(JSON.stringify(g));
      if (!withRv) { delete c.rv; delete c.acc; }
      return c;
    });
    return JSON.stringify({ type: "hts-games", v: 1, t: Date.now(), games: pick });
  }
  function exportPuz(ids) {
    var set = {}; if (ids) ids.forEach(function (i) { set[i] = 1; });
    return JSON.stringify({ type: "hts-puzzles", v: 1, t: Date.now(), puzzles: pzLoad().filter(function (r) { return !ids || set[r.id]; }) });
  }
  function exportCfgJson() { return JSON.stringify({ type: "hts-cfg", v: 1, t: Date.now(), cfg: cfg }); }
  function pxDownload(json, base) {
    try {
      var a = document.createElement("a"), u = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      a.href = u; a.download = base + "-" + new Date().toISOString().slice(0, 10) + ".json";
      (document.body || document.documentElement).appendChild(a); a.click();
      setTimeout(function () { try { a.remove(); URL.revokeObjectURL(u); } catch (e) {} }, 3000);
    } catch (e) { fail("không tải được file: " + (e && e.message || e)); }
  }
  function pxDeliver(json, label, base) {
    cfgJsonInput.value = json;
    if (pxFile) { pxDownload(json, base); status("đã xuất " + label + " thành file .json (và đặt vào ô bên dưới)"); }
    else copyText(json, label + " (JSON)");
  }
  function importGames(data) {
    var inc = Array.isArray(data.games) ? data.games : [];
    var a = gamesLoad(), ids = {}, mvs = {}, add = 0, skip = 0;
    a.forEach(function (g) { ids[String(g.id)] = 1; if (g.mv) mvs[g.mv] = 1; });
    inc.forEach(function (g) {
      if (!g || typeof g !== "object" || typeof g.mv !== "string" || !isFinite(+g.id)) { skip++; return; }
      if (ids[String(g.id)] || mvs[g.mv]) { skip++; return; }
      ids[String(g.id)] = 1; mvs[g.mv] = 1; a.push(g); add++;
    });
    if (add) gamesSave(gamesTrim(a));
    status("đã nhập " + add + " ván" + (skip ? " (bỏ qua " + skip + " ván trùng/lỗi)" : ""));
  }
  function importPuz(data) {
    var inc = Array.isArray(data.puzzles) ? data.puzzles : [], list = pzLoad(), add = 0;
    inc.forEach(function (r) { var c = pzClean(r); if (c) { list.push(c); add++; } });
    var d = pzSave(list);
    if (d) status("đã nhập " + add + " câu đố" + (d.dups ? ", gộp " + d.dups + " câu trùng" : ""));
  }
  var xTiles = el("div", "hts-tiles");
  function mkTile(ic, label, fn) {
    var b = mkBtn("", fn, "hts-tile");
    setHTML(b, '<span class="ti">' + ic + '</span><span>' + label + '</span>');
    return b;
  }
  xTiles.appendChild(mkTile("📜", "Xuất lịch sử đấu", function () { pxOpen("games"); }));
  xTiles.appendChild(mkTile("⚙", "Xuất cài đặt", function () { var j = exportCfgJson(); cfgJsonInput.value = j; copyText(j, "cài đặt (JSON)"); }));
  xTiles.appendChild(mkTile("🧩", "Xuất câu đố", function () { pxOpen("puz"); }));
  var stPz = document.createElement("style");
  stPz.textContent = [
    ".hts-tiles{display:flex;gap:6px;margin:4px 0}",
    ".hts-tiles .hts-btn{flex:1;margin:0;padding:10px 3px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:11.5px;line-height:1.2;text-align:center;white-space:normal;min-height:62px}",
    ".hts-tiles .ti{font-size:20px;line-height:1}",
    ".hts-tools-ta{min-height:84px;resize:vertical;font:11.5px/1.35 monospace}",
    ".hts-rv-card.hts-px{cursor:pointer}.hts-rv-card.hts-px.sel{outline:2px solid #81b64c;background:#38412f}",
    ".hts-rv-bar{position:sticky;bottom:0;display:flex;gap:8px;padding:8px 0;margin-top:8px;background:#262421;z-index:2}.hts-rv-bar button{flex:1}",
    ".hts-rv button[disabled]{opacity:.4;pointer-events:none}",
    ".hts-rv-lv button{white-space:normal}",
    ".hts-rv-sm .sr b{width:72px}"
  ].join("\n");
  uiRoot.appendChild(stPz);

  // ---------- Phiên bản & kiểm tra cập nhật (GitHub) ----------
  var APP_VER = (function () { try { if (typeof GM_info !== "undefined" && GM_info.script && GM_info.script.version) return String(GM_info.script.version); } catch (e) {} return "9.8"; })();
  var UPD_REPO = "nguyenlongco102-design/hu-tao-chess";
  function verCmp(a, b) {
    var x = String(a).split("."), y = String(b).split("."), i, n = Math.max(x.length, y.length), p, q;
    for (i = 0; i < n; i++) { p = parseInt(x[i], 10) || 0; q = parseInt(y[i], 10) || 0; if (p !== q) return p > q ? 1 : -1; }
    return 0;
  }
  function updGet(url, ok, err) {
    try {
      GM_xmlhttpRequest({ method: "GET", url: url, timeout: 15000, headers: { "Accept": "application/vnd.github+json" },
        onload: ok, onerror: function () { err("lỗi mạng"); }, ontimeout: function () { err("quá thời gian"); } });
    } catch (e) { err(e && e.message || String(e)); }
  }
  var verBox = el("div", "hts-ver"), verRow = el("div", "hts-ver-r"), verTxt = el("div", "hts-ver-t", "Phiên bản hiện tại: v" + APP_VER);
  var verBtn = el("button", "hts-btn hts-ver-b"), verMsg = el("div", "hts-ver-m", ""), verUp = el("button", "hts-btn", "\u2B06 Cập nhật");
  verBtn.appendChild(el("span", "hts-ver-ic", "\u27F3"));   // chỉ biểu tượng bên trong xoay, khung nút đứng yên
  verBtn.title = "Kiểm tra bản cập nhật mới"; verUp.style.display = "none"; verMsg.style.display = "none";
  verRow.appendChild(verTxt); verRow.appendChild(verBtn);
  verBox.appendChild(verRow); verBox.appendChild(toggle("Tự kiểm tra cập nhật", "autoUpd")); verBox.appendChild(verMsg); verBox.appendChild(verUp);

  var updChecking = false, updUrl = "", UPD_EVERY = 24 * 3600 * 1000;
  function updDone(msg, quiet) {
    updChecking = false; verBtn.classList.remove("spin");
    if (quiet && msg !== true) return;
    if (typeof msg === "string") { verMsg.textContent = msg; verMsg.style.display = ""; }
  }
  // hộp hỏi khi có bản mới: Cập nhật / Để sau
  var updDlg = null;
  function updAsk(ver) {
    if (updDlg) return;
    updDlg = el("div", "hts-upd-ov");
    var card = el("div", "hts-upd-card"), t = el("div", "hts-upd-t", "\u2B06 Có bản cập nhật mới"),
        m = el("div", "hts-upd-m", "Hồ Đào Chess v" + ver + " đã có (bạn đang dùng v" + APP_VER + "). Bạn có muốn cập nhật không?"),
        r = el("div", "hts-upd-b"), yes = el("button", "hts-btn on", "Có, cập nhật"), later = el("button", "hts-btn", "Để sau");
    function close() { if (updDlg) { updDlg.remove(); updDlg = null; } }
    yes.onclick = function () { close(); verUp.onclick(); };
    later.onclick = close;
    r.appendChild(yes); r.appendChild(later); card.appendChild(t); card.appendChild(m); card.appendChild(r); updDlg.appendChild(card);
    uiRoot.appendChild(updDlg);
  }
  // quiet = true: kiểm tra ngầm; chỉ lên tiếng khi có bản mới
  function updCheck(quiet) {
    if (updChecking) return;
    updChecking = true; cfg.lastUpdChk = Date.now(); save();
    if (!quiet) { verBtn.classList.add("spin"); verUp.style.display = "none"; verMsg.textContent = "Đang kiểm tra..."; verMsg.style.display = ""; }
    updGet("https://api.github.com/repos/" + UPD_REPO + "/contents/?t=" + Date.now(), function (r) {
      if (r.status === 404) return updDone("Chưa có file nào trên GitHub (repo trống hoặc chưa để Public).", quiet);
      if (r.status >= 400) return updDone("GitHub trả lỗi " + r.status + (r.status === 403 ? " (có thể bị giới hạn lượt, thử lại sau)" : "") + ".", quiet);
      var list, f = null, i;
      try { list = JSON.parse(r.responseText); } catch (e) { return updDone("Không đọc được dữ liệu từ GitHub.", quiet); }
      if (!Array.isArray(list)) return updDone("Chưa có file nào trên GitHub.", quiet);
      for (i = 0; i < list.length; i++) if (list[i].type === "file" && /\.user\.js$/i.test(list[i].name)) { f = list[i]; break; }
      if (!f) for (i = 0; i < list.length; i++) if (list[i].type === "file" && /\.js$/i.test(list[i].name)) { f = list[i]; break; }
      if (!f || !f.download_url) return updDone("Repo chưa có file script (.user.js).", quiet);
      updGet(f.download_url + "?t=" + Date.now(), function (r2) {
        if (r2.status >= 400) return updDone("Không tải được file trên GitHub (lỗi " + r2.status + ").", quiet);
        var m = String(r2.responseText || "").match(/@version\s+([0-9][0-9.]*)/);
        if (!m) return updDone("File trên GitHub không có dòng @version.", quiet);
        var c = verCmp(m[1], APP_VER);
        if (c > 0) {
          updUrl = f.download_url; verUp.textContent = "\u2B06 Cập nhật lên v" + m[1]; verUp.style.display = "";
          updDone("Có bản mới: v" + m[1] + " (đang dùng v" + APP_VER + ").", false);
          if (quiet) updAsk(m[1]);
        }
        else if (c === 0) updDone("Đang dùng bản mới nhất \u2714", quiet);
        else updDone("Bản trên GitHub (v" + m[1] + ") cũ hơn bản đang dùng.", quiet);
      }, function (m2) { updDone("Không kiểm tra được: " + m2, quiet); });
    }, function (m) { updDone("Không kiểm tra được: " + m, quiet); });
  }
  // tự kiểm tra mỗi 24 giờ (khi mở trang, và định kỳ nếu để trang mở lâu)
  function updAuto() { return; // bản tiện ích: không tự kiểm tra cập nhật qua GitHub
    if (!cfg.autoUpd || updChecking || updDlg) return;
    if (Date.now() - (+cfg.lastUpdChk || 0) < UPD_EVERY) return;
    updCheck(true);
  }
  setTimeout(function () { try { updAuto(); } catch (e) {} }, 5000);
  setInterval(function () { try { updAuto(); } catch (e) {} }, 30 * 60 * 1000);
  verBtn.onclick = function () { try { updCheck(false); } catch (e) { updDone("Lỗi: " + (e && e.message || e), false); } };
  verUp.onclick = function () {
    if (!updUrl) return;
    try { if (typeof GM_openInTab === "function") { GM_openInTab(updUrl, { active: true }); return; } } catch (e) {}
    window.open(updUrl, "_blank");
  };

  var body = el("div", "hts-body");
  var sfTimeWrap = el("div");
  [slider("Thời gian tính (ms)", 200, 15000, 100, "think", tcTouch),
   slider("Độ sâu (0 = theo thời gian)", 0, 30, 1, "depth", tcTouch),
   slider("Thời gian dò đe doạ (ms)", 200, 2000, 100, "threatMs", tcTouch),
   divider(),
   toggle("Bỏ dò đe doạ khi nghĩ lâu", "skipOn", tcTouch),
   slider("Nghĩ quá bao lâu thì bỏ dò (ms)", 500, 15000, 100, "skipMs", tcTouch)].forEach(function (k) { sfTimeWrap.appendChild(k); });
  var smartWrap = el("div");
  var smartToggle = toggle("Chơi thông minh (Elo bot tự chỉnh theo đối thủ)", "smart");
  [smartToggle, smartRow, smartNote, smartScanBtn, smartOffsetField, perPawnSlider, divider()].forEach(function (k) { smartWrap.appendChild(k); });
  var mistakeWrap = el("div");
  [mistakeSlider, mistakeNote, divider()].forEach(function (k) { mistakeWrap.appendChild(k); });
  var paceWrap = (function () {
    var bx = el("div", "hts-streakbox");
    var prow = el("div", "hts-row");
    var plab = el("div", "hts-legend", "\u23F1 Nhịp suy nghĩ theo thế cờ");
    plab.style.flex = "1"; plab.style.alignSelf = "center";
    var pnames = { off: "Tắt", lose: "Chỉ ván thua", win: "Chỉ ván thắng", all: "Tất cả" }, porder = ["off", "lose", "win", "all"];
    var pbtn = el("button", "hts-btn");
    pbtn.style.flex = "none"; pbtn.style.width = "auto"; pbtn.style.minWidth = "112px"; pbtn.style.padding = "8px 10px";
    pbtn.onclick = function () { cfg.paceMode = porder[(porder.indexOf(cfg.paceMode) + 1) % porder.length]; save(); refresh(); };
    syncs.push(function () { setText(pbtn, pnames[cfg.paceMode] || "Tất cả"); pbtn.classList.toggle("on", cfg.paceMode !== "off"); });
    prow.appendChild(plab); prow.appendChild(pbtn); bx.appendChild(prow);
    bx.appendChild(el("div", "hts-legend", "Bấm ô bên phải để đổi: Tắt / Chỉ ván thua / Chỉ ván thắng / Tất cả. «Ván thua» là ván đang phá chuỗi (cố ý thua/hoà), các ván còn lại là ván thắng. Nước hiển nhiên và khai cuộc đi nhanh, thế phức tạp hoặc bị đe doạ nghĩ lâu hơn; ván thua sắp sai lầm lớn cũng nghĩ lâu. Thời gian nằm trong khoảng Độ trễ tự đi nên cần bật Độ trễ tự đi ở trên."));
    return bx;
  })();
  var balWrap = modeBox("\u2696 Giữ thế trận cân bằng", "balMode", "Bấm ô bên phải để đổi chế độ. Khi bot hơn thế quá 1,5 điểm, bot chọn nước kém nhẹ để kéo thế cờ về gần cân bằng (không đi nước hại, không bỏ chiếu hết đã thấy); bị ép thì đi như thường. Ván thua: bỏ giai đoạn hơn thế để giữ sát nút. Bật «Bố đếch nhịn nữa» thì tính năng này tự tắt để bot kết thúc ván.");
  // ---- Chơi thông minh kiểu Allie (smart-play.js) ----
  alInfoEl = el("div", "hts-legend", "");
  var alWrap = el("div", "hts-streakbox");
  [toggle("🧠 Chơi thông minh: kiểu người (Allie)", "alOn"),
   el("div", "hts-legend",
     "Với engine Maia: Allie dùng trực tiếp Elo bot trên thanh Elo làm mức duy nhất để điều chỉnh cách chọn nước, không lấy Elo từ tự cân chỉnh, phá chuỗi hay ván buộc thua. " +
     "Thời gian nghĩ và xác suất chọn nước do Allie đảm nhiệm; khi bật trên Maia, sách khai cuộc, độ trễ tự nhiên và nhịp suy nghĩ riêng bị vô hiệu hoá để tránh chồng lệnh. Engine khác giữ cơ chế Allie cũ."),
   slider("Nhịp nghĩ (%): 100 = như người", 40, 200, 10, "alPace"),
   toggle("Đầu hàng như người (thế rất xấu, từ nước 20)", "alResign"),
   toggle("Đề nghị hoà như người (thử nghiệm)", "alDraw"),
   alInfoEl].forEach(function (k) { alWrap.appendChild(k); });
  var humanAntibanBox = el("div", "hts-streakbox");
  var humanAntibanTxt = el("div", "hts-legend", "");
  humanAntibanBox.appendChild(humanAntibanTxt);

  // ---- 12.1: Bảng Antiban tích hợp ----
  abInfoEl = el("div", "hts-legend", "");
  var abWrap = el("div", "hts-streakbox");
  var abPresetBtn = el("button", "hts-btn");
  abPresetBtn.onclick = abCyclePreset;
  syncs.push(function () {
    setText(abPresetBtn, "Hồ sơ: " + (window.HTS_AB ? window.HTS_AB.describe(cfg.abPreset) : "?") + " · chạm để đổi");
    abPresetBtn.classList.toggle("on", cfg.abOn);
  });
  [
    toggle("🛡️ Antiban (nhịp người, chuột người, nước như người)", "abOn", function () { abShow(); }),
    abPresetBtn,
    el("div", "hts-legend", "Một lớp duy nhất bọc toàn bộ cách bot chơi với máy: thời gian nghĩ theo phân phối người, sàn phản ứng, mỏi dần và nghỉ giữa ván, chuột di theo đường cong, thỉnh thoảng chọn nước hơi kém. Hồ sơ đổi nhanh mức giống người và tốc độ."),
    toggle("Mỏi dần theo số nước", "abFatigue"),
    toggle("Nghỉ giữa ván (như nhìn ra ngoài)", "abBreaks"),
    toggle("Chuột người (đường cong, vượt đích, hover)", "abMouse"),
    toggle("Nước hơi kém như người (phá chuỗi hoàn hảo)", "abQuality"),
    slider("Sàn phản ứng (ms): không trả lời nhanh hơn", 80, 1200, 10, "abMinReact"),
    divider(),
    toggle("⏩ Dừng sớm khi nước đã ổn định (nhanh hơn)", "earlyStop"),
    toggle("🔥 Đoán trước & hâm nóng engine khi địch nghĩ", "ponder"),
    toggle("⚡ Quét bàn cờ nhanh (250 ms)", "fastPoll"),
    slider("Trần thời gian tìm của Allie (ms)", 1200, 8000, 100, "alMaxMs"),
    abInfoEl].forEach(function (k) { abWrap.appendChild(k); });

  syncs.push(function () {
    var hum = isHumanEng(), auto = isAutoMode();
    var allieMaia = hum && !!cfg.alOn;
    sfTimeWrap.style.display = auto ? "none" : "";
    delayToggle.style.display = allieMaia ? "none" : "";
    delayWrap.style.display = (allieMaia || !cfg.delayOn) ? "none" : "";
    paceWrap.style.display = allieMaia ? "none" : "";
    bookSettingsBox.style.display = allieMaia ? "none" : "";
    smartWrap.style.display = (hum && cfg.alOn) ? "none" : "";
    mistakeWrap.style.display = (hum || cfg.alOn) ? "none" : "";
    balWrap.style.display = (hum || cfg.alOn) ? "none" : "";
    alInfoEl.style.display = (cfg.alOn && alInfoEl.textContent) ? "" : "none";
    humanAntibanBox.style.display = hum ? "" : "none";
    if (hum) {
      var E = ENG[cfg.engine] || {};
      var msg = "Bạn đang sử dụng engine " + (E.label || cfg.engine) + ". Maia có thể bật Allie để dùng Elo bot làm mức điều chỉnh duy nhất; khi bật Allie, sách khai cuộc, độ trễ tự nhiên và nhịp suy nghĩ riêng sẽ được ẩn và bỏ qua.";
      if (humanAntibanTxt.textContent !== msg) humanAntibanTxt.textContent = msg;
    }
  });
  panel.appendChild(body);
  [pauseBtn, modeBtn, moveBtn, recalcBtn, cleanBtn, historyBtn, puzzleBtn,
    section("\u2694 Engine", false, [engineRow, extremeBtn, humBox, confirmRow, extremeInfo, pbar, presetBox,
      eloSlider, sfTimeWrap]),
    section("\uD83D\uDEE1\uFE0F Antiban", false, [
      abWrap,
      humanAntibanBox,
      alWrap,
      smartWrap,
      mistakeWrap,
      streakSec,
      slider("Ván thua: sai lầm lớn từ nước (căng thẳng)", 10, 60, 1, "saboLate"),
      rageSec,
      tensionInfo,
      el("div", "hts-legend", "Ván buộc thua: bot giữ thế cờ sát nút, không tự sát, rồi mắc một sai lầm lớn ở giai đoạn cuối (mỗi ván một kiểu). Đối thủ yếu không tận dụng thì sai lầm lớn dần."),
      divider(),
      toggle("Click tự nhiên (lệch nhẹ & trễ ngẫu nhiên)", "humanClick"),
      toggle("Giả lập tư duy (bấm quân khi đang nghĩ)", "thinkSim"), simNote,
      delayToggle,
      delayWrap,
      divider(),
      paceWrap,
      balWrap,
      bookSettingsBox]),
    section("\uD83C\uDFA8 Hiển thị & Âm thanh", false, [
      toggle("Mũi tên nước tốt nhất", "showBest"),
      toggle("Mũi tên đe doạ của địch", "showThreat", function () { if (!cfg.showThreat) { threat = null; studyThreat = null; } draw(); }),
      toggle("Hiện nước bot đang nghĩ", "showThink"),
      toggle("Đánh giá thế cờ", "showEval"),
      toggle("Âm thanh thông báo", "sound"),
      legend, divider(), bgInput, bgRow,
      slider("Độ đậm nền (0 = rõ ảnh, 100 = tối)", 0, 100, 5, "dim", function () { paintBg(); })]),
    section("\u2728 Menu, Phím tắt & hiệu ứng", false, [
      toggle("Hiệu ứng chuyển động giao diện", "anim", function () { root.style.visibility = (shown && animOn()) ? "hidden" : ""; }),
      toggle("Hiệu ứng di chuyển quân (bàn cờ + xem lại lịch sử)", "mfxOn"),
      (function () { var b = el("button", "hts-btn"); b.onclick = function () { var a = ["none", "fast", "med", "slow"], i = a.indexOf(cfg.mfxDur); cfg.mfxDur = a[(i + 1 + a.length) % a.length]; save(); refresh(); }; syncs.push(function () { var n = { none: "Tắt (0ms)", fast: "Nhanh (90ms)", med: "Trung bình (165ms)", slow: "Chậm (275ms)" }; setText(b, "Tốc độ di chuyển quân: " + (n[cfg.mfxDur] || n.med) + " · chạm để đổi"); }); return b; })(),
      slider("Độ dài hiệu ứng giao diện (%): 100 = chuẩn", 30, 300, 10, "animSpeed"),
      toggle("Phím tắt nhanh", "hotkeys"),
      hotkeyLegend,
      divider(), resetUiBtn]),
    section("\uD83D\uDD01 Tự động", false, [
      toggle("Tự động phong Hậu", "autoQueen"),
      divider(),
      toggle("Gia tốc tư duy (sắp hết giờ thì đi nhanh dần)", "accelOn", tcTouch), accelSlider, accelNote,
      divider(),
      toggle("Tự bấm các nút đã chọn", "clickOn"),
      clickMinField, clickMaxField, clickDelayNote,
      toggle("Tự dò nút", "autoProbe", function () { renderProbe(true); }),
      probeBtn, probeHint, probeBox, divider(), resetBtn]),
    section("\uD83D\uDCCB Công cụ & Sao lưu", false, [
      copyRow, divider(), xTiles, cfgJsonInput, cfgRow, divider(), dbgBtn, dbgBox, fbBtn, fbBox]),
    disclaimerSec, creditBox, verBox
  ].forEach(function (k) { body.appendChild(k); });

  // Mở/đóng + kéo menu
  function movePanel(x, y) {
    var w = panel.offsetWidth || 300;
    x = Math.max(0, Math.min(window.innerWidth - w, x));
    y = Math.max(0, Math.min(window.innerHeight - 70, y));
    panel.style.left = x + "px"; panel.style.top = y + "px";
    panel.style.right = "auto"; panel.style.bottom = "auto";
    panel.style.maxHeight = Math.max(160, window.innerHeight - y - 10) + "px";
    return { x: x, y: y };
  }
  var FAB_SH = "0 0 0 3px #3a0b10, 0 4px 14px #000b, 0 0 18px #ff5a2a00";
  var PAN_SH = "0 0 0 3px #4a1017, 0 8px 28px #000a, 0 0 18px #ff5a2a44";
  var EASE_IO = "cubic-bezier(.65,0,.2,1)";
  var shown = false, fx = null, blockUntil = 0;
  var canAnim = typeof Element !== "undefined" && typeof Element.prototype.animate === "function";

  function animOn() { return canAnim && cfg.anim !== false; }
  function speed() { var v = +cfg.animSpeed; return Math.min(3, Math.max(0.3, (isFinite(v) && v > 0 ? v : 100) / 100)); }
  function rectOf(e) { var r = e.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; }
  function boxKf(r, rad, sh, bw, op, off, ease) {
    return { left: r.l + "px", top: r.t + "px", width: r.w + "px", height: r.h + "px",
             borderRadius: rad + "px", borderWidth: bw + "px", boxShadow: sh, opacity: op, offset: off, easing: ease || "linear" };
  }
  function restorePanel() {
    if (cfg.pw && cfg.ph) {
      panel.style.width = Math.min(cfg.pw, window.innerWidth - 8) + "px";
      panel.style.height = Math.min(cfg.ph, window.innerHeight - 16) + "px";
    }
    if (cfg.px !== null && cfg.py !== null) movePanel(cfg.px, cfg.py);
  }
  function applyState(open) {
    panel.style.display = open ? "flex" : "none";
    if (open) restorePanel();
    root.style.visibility = (open && animOn()) ? "hidden" : "";
    if (!open && cfg.mode === "study" && !cleanView && studyBox && studyBox.style.display === "none") {
      studySuppressed = false; studyDetached = false;
      showStudyBox();
    }
  }
  function makeMorph(z, wf) {
    var cs = getComputedStyle(panel);
    var box = el("div", "hts-morph");
    box.style.cssText = "position:fixed;box-sizing:border-box;overflow:hidden;pointer-events:none;margin:0;border:2px solid #d9a441;z-index:" + z + ";";
    box.style.backgroundImage = cs.backgroundImage;
    box.style.backgroundSize = cs.backgroundSize;
    box.style.backgroundPosition = cs.backgroundPosition;
    var lay = el("div");
    lay.style.cssText = "position:absolute;left:0;top:0;right:0;bottom:0;background:radial-gradient(circle at 35% 30%,#7a1d28,#2a070c 70%)";
    var fl = fab.querySelector(".hts-icon").cloneNode(true);
    fl.setAttribute("class", "");
    fl.style.cssText = "position:absolute;left:50%;top:50%;width:" + wf + "px;height:" + wf + "px;margin:" + (-wf / 2) + "px 0 0 " + (-wf / 2) + "px;transform-origin:50% 50%;will-change:transform,opacity";
    var sheen = el("div", "hts-morph-sheen");
    box.appendChild(lay); box.appendChild(fl); box.appendChild(sheen);
    uiRoot.appendChild(box);
    return { box: box, lay: lay, fl: fl, sheen: sheen };
  }
  function endFx() {
    if (!fx) return;
    var f = fx; fx = null;
    f.anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    if (f.box && f.box.parentNode) f.box.parentNode.removeChild(f.box);
    panel.style.pointerEvents = "";
    applyState(shown);
  }
  function popFab() {
    try {
      root.animate([
        { transform: "scale(.82) rotate(-6deg)", offset: 0 }, { transform: "scale(1.2) rotate(3deg)", offset: 0.3 },
        { transform: "scale(.94) rotate(-1deg)", offset: 0.62 }, { transform: "scale(1.03) rotate(.5deg)", offset: 0.82 }, { transform: "scale(1) rotate(0)", offset: 1 }
      ], { duration: 560 * speed(), easing: "cubic-bezier(.3,.7,.4,1)" });
    } catch (e) {}
    iconSpin.kick(300);
    petalBurst(5);
  }
  function animOpen() {
    var sp = speed();
    var F = rectOf(root);
    panel.style.display = "flex";
    restorePanel();
    var P = rectOf(panel);
    var Pb = { l: P.l - 6, t: P.t - 6, w: P.w + 12, h: P.h + 12 };
    var wf = Math.round(Math.min(P.w, P.h) * 1.35), s0 = 34 / wf;
    var D = 920 * sp, k = 620 / 920, A0 = iconSpin.a;
    var m = makeMorph(2147483001, wf);
    root.style.visibility = "hidden";
    var f = { box: m.box, anims: [] };
    // Menu còn trong suốt (chưa hiện) thì chưa nhận chạm, tránh bấm nhầm vào nút vô hình
    panel.style.pointerEvents = "none";
    setTimeout(function () { if (fx === f) panel.style.pointerEvents = ""; }, 560 * sp);
    f.anims.push(m.box.animate([
      boxKf(F, 29, FAB_SH, 2, 1, 0, EASE_IO),
      boxKf(P, 14, PAN_SH, 1.5, 1, k, "ease-in-out"),
      boxKf(Pb, 14, "0 0 0 3px #4a1017, 0 10px 34px #000c, 0 0 34px #ff7a3d88", 1.5, 1, 0.86, "ease-out"),
      boxKf(P, 14, PAN_SH, 1.5, 0, 1)
    ], { duration: D, fill: "both" }));
    f.anims.push(m.lay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 460 * sp, easing: "ease-in-out", fill: "both" }));
    f.anims.push(m.fl.animate([
      { transform: "rotate(" + A0 + "deg) scale(" + s0 + ")", opacity: 1, offset: 0, easing: "cubic-bezier(.45,0,.2,1)" },
      { transform: "rotate(" + (A0 + 540) + "deg) scale(1)", opacity: 1, offset: k, easing: "ease-out" },
      { transform: "rotate(" + (A0 + 620) + "deg) scale(1.14)", opacity: 1, offset: 0.86, easing: "ease-in" },
      { transform: "rotate(" + (A0 + 650) + "deg) scale(1.05)", opacity: 0, offset: 1 }
    ], { duration: D, fill: "both" }));
    if (m.sheen) f.anims.push(m.sheen.animate([
      { left: "-70%", opacity: 0, offset: 0 },
      { left: "-20%", opacity: 1, offset: 0.34 },
      { left: "120%", opacity: 0, offset: 1 }
    ], { duration: 780 * sp, delay: 250 * sp, easing: "cubic-bezier(.3,.7,.4,1)", fill: "both" }));
    f.anims.push(panel.animate([
      { opacity: 0, transform: "scale(.94) translateY(6px)", filter: "blur(3px)" },
      { opacity: 1, transform: "scale(1.012) translateY(0)", filter: "blur(0)", offset: 0.72 },
      { opacity: 1, transform: "scale(1) translateY(0)", filter: "blur(0)" }
    ], { duration: 380 * sp, delay: 540 * sp, easing: "cubic-bezier(.2,1.1,.3,1)", fill: "both" }));
    try {
      var items = [bar, statusBox, evalBox].concat([].slice.call(body.children)).filter(function (n) { return n.style.display !== "none"; });
      items.slice(0, 18).forEach(function (n, i) {
        f.anims.push(n.animate([
          { opacity: 0, transform: "translateY(14px) scale(.965)", filter: "blur(2px)" },
          { opacity: 1, transform: "translateY(0) scale(1)", filter: "blur(0)" }
        ], { duration: 400 * sp, delay: (500 + i * 28) * sp, easing: "cubic-bezier(.2,1.15,.3,1)", fill: "backwards" }));
      });
    } catch (e) {}
    petalBurst(6);
    var lastA = f.anims.reduce(function (p, q) { return q.effect.getComputedTiming().endTime > p.effect.getComputedTiming().endTime ? q : p; });
    lastA.onfinish = function () { if (fx === f) endFx(); };
    return f;
  }
  function animClose() {
    var sp = speed();
    var P = rectOf(panel), F = rectOf(root);
    var wf = Math.round(Math.min(P.w, P.h) * 1.35), s0 = 34 / wf;
    var D = 900 * sp, t1 = 260 / 900, A1 = iconSpin.a + iconSpin.v * (D / 1000);
    var m = makeMorph(2147482999, wf);
    panel.style.pointerEvents = "none";
    var f = { box: m.box, anims: [] };
    f.anims.push(m.box.animate([
      boxKf(P, 14, PAN_SH, 1.5, 1, 0, "linear"),
      boxKf(P, 14, PAN_SH, 1.5, 1, t1, "cubic-bezier(.6,0,.15,1)"),
      boxKf(F, 29, FAB_SH, 2, 1, 1)
    ], { duration: D, fill: "both" }));
    f.anims.push(m.lay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 * sp, delay: 570 * sp, easing: "ease-in", fill: "both" }));
    f.anims.push(m.fl.animate([
      { transform: "rotate(" + (A1 + 360) + "deg) scale(1.08)", opacity: 0, offset: 0, easing: "ease-out" },
      { transform: "rotate(" + (A1 + 360) + "deg) scale(1)", opacity: 1, offset: t1, easing: "cubic-bezier(.6,0,.15,1)" },
      { transform: "rotate(" + A1 + "deg) scale(" + s0 + ")", opacity: 1, offset: 1 }
    ], { duration: D, fill: "both" }));
    if (m.sheen) f.anims.push(m.sheen.animate([
      { left: "120%", opacity: 0, offset: 0 },
      { left: "40%", opacity: 1, offset: 0.3 },
      { left: "-70%", opacity: 0, offset: 1 }
    ], { duration: 680 * sp, easing: "cubic-bezier(.4,0,.2,1)", fill: "both" }));
    f.anims.push(panel.animate([
      { opacity: 1, transform: "scale(1) translateY(0)", filter: "blur(0)" },
      { opacity: 0, transform: "scale(.93) translateY(5px)", filter: "blur(3px)" }
    ], { duration: 300 * sp, easing: "cubic-bezier(.55,0,.8,.4)", fill: "forwards" }));
    f.anims[0].onfinish = function () { if (fx === f) { endFx(); popFab(); } };
    return f;
  }
  function setPanel(open) {
    if (open && studyBox && studyBox.style.display !== "none") {
      studyBox.style.display = "none";
      restoreFlowerPosition();
    }
    endFx();
    blockUntil = Date.now() + 350;
    if (!animOn() || !document.body || open === shown) { shown = open; applyState(open); return; }
    shown = open;
    try {
      fx = open ? animOpen() : animClose();
      // chống kẹt: hiệu ứng không báo xong (tab bị làm chậm...) thì tự kết thúc để menu/nút hoa không bị ẩn mãi
      var fxMine = fx; setTimeout(function () { if (fx && fx === fxMine) endFx(); }, 3000 * speed() + 1500);
    }
    catch (e) {
      fx = null;
      Array.prototype.slice.call(uiRoot.querySelectorAll(".hts-morph")).forEach(function (n) { n.remove(); });
      panel.style.pointerEvents = "";
      applyState(open);
    }
  }

  // ---------- Cô lập menu khỏi trang ----------
  ["pointerdown", "pointerup", "pointermove", "pointercancel", "mousedown", "mouseup", "click", "dblclick",
   "contextmenu", "touchstart", "touchmove", "touchend", "touchcancel", "wheel", "keydown", "keyup", "keypress"
  ].forEach(function (t) { host.addEventListener(t, function (e) { e.stopPropagation(); }, false); });
  ["mousedown", "mouseup", "click", "dblclick"].forEach(function (t) {
    window.addEventListener(t, function (e) {
      if (!e.isTrusted || Date.now() > blockUntil || e.target === host) return;
      e.stopImmediatePropagation(); e.preventDefault();
    }, true);
  });
  // Chặn "click ma" rơi vào menu: sau khi chạm nút hoa, trình duyệt còn sinh thêm một cú click
  // xuống đúng chỗ ngón tay (lúc đó là nút của menu). Chỉ nhận click khi lần chạm BẮT ĐẦU trên chính phần tử đó.
  var padDown = { el: null };
  uiRoot.addEventListener("pointerdown", function (e) { padDown.el = e.target; }, true);
  uiRoot.addEventListener("click", function (e) {
    if (!e.isTrusted || e.detail === 0) return;   // phím Enter/Space (detail = 0) hoặc click do script: cho qua
    var d = padDown.el, t = e.target;
    if (d && t && (t === d || (t.contains && t.contains(d)) || (d.contains && d.contains(t)))) return;
    e.stopImmediatePropagation(); e.preventDefault();
  }, true);

  // Phím tắt toàn cục (bỏ qua khi đang gõ trong ô nhập)
  document.addEventListener("keydown", function (e) {
    if (rvOv) return;   // đang xem lại ván: không kích hoạt phím tắt của bot
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = (e.composedPath && e.composedPath()[0]) || e.target;
    var tn = t && t.tagName ? String(t.tagName).toLowerCase() : "";
    if (tn === "input" || tn === "textarea" || tn === "select" || (t && t.isContentEditable)) return;
    var k = e.key ? e.key.toLowerCase() : "";
    if (shown && k === "x") { setPanel(false); return; }
    if (!cfg.hotkeys) return;
    if (k === " " || e.code === "Space") {
      if (cfg.mode === "manual") { e.preventDefault(); oneShot = true; lastKey = ""; tickSoon(); }
    } else if (k === "p") {
      setPaused(!cfg.paused);
    } else if (k === "m") {
      cycleMode();
    } else if (k === "h") {
      toggleCleanView();
    }
  }, true);

  panel.addEventListener("pointerdown", function (e) {
    if (!animOn() || e.button > 0) return;
    var b = e.target && e.target.closest ? e.target.closest(".hts-btn,.hts-pm") : null;
    if (!b) return;
    var r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2, sp = document.createElement("span");
    sp.style.cssText = "position:absolute;z-index:0;pointer-events:none;border-radius:50%;background:radial-gradient(circle,#ffe9c766,#ffe9c700 70%);width:" + d + "px;height:" + d + "px;left:" + (e.clientX - r.left - d / 2) + "px;top:" + (e.clientY - r.top - d / 2) + "px";
    b.appendChild(sp);
    try {
      var an = sp.animate([{ transform: "scale(0)", opacity: 1 }, { transform: "scale(1)", opacity: 0 }], { duration: 560 * speed(), easing: "cubic-bezier(.22,1,.36,1)" });
      an.onfinish = function () { sp.remove(); };
    } catch (x) { sp.remove(); }
  }, true);

  var pd = null;
  bar.addEventListener("pointerdown", function (e) {
    var r = panel.getBoundingClientRect();
    pd = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    try { bar.setPointerCapture(e.pointerId); } catch (x) {}
  });
  bar.addEventListener("pointermove", function (e) {
    if (!pd) return;
    var p = movePanel(e.clientX - pd.dx, e.clientY - pd.dy);
    cfg.px = p.x; cfg.py = p.y;
  });
  function endDrag() { if (pd) { pd = null; save(); } }
  bar.addEventListener("pointerup", endDrag);
  bar.addEventListener("pointercancel", endDrag);

  var rs = null, MIN_W = 230, MIN_H = 170;
  function clampN(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function endRs() { if (rs) { rs = null; save(); } }
  ["n", "s", "e", "w", "nw", "ne", "sw", "se"].forEach(function (d) {
    var hd = el("div", "hts-rs hts-rs-" + d);
    hd.addEventListener("pointerdown", function (e) {
      if (fx) return;
      var r = panel.getBoundingClientRect();
      rs = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, w: r.width, h: r.height };
      try { hd.setPointerCapture(e.pointerId); } catch (x) {}
      e.preventDefault(); e.stopPropagation();
    });
    hd.addEventListener("pointermove", function (e) {
      if (!rs) return;
      var dx = e.clientX - rs.x, dy = e.clientY - rs.y, VW = window.innerWidth, VH = window.innerHeight;
      var l = rs.l, t = rs.t, w = rs.w, h = rs.h;
      if (d.indexOf("e") >= 0) w = clampN(rs.w + dx, MIN_W, VW - rs.l - 4);
      if (d.indexOf("s") >= 0) h = clampN(rs.h + dy, MIN_H, VH - rs.t - 10);
      if (d.indexOf("w") >= 0) { l = clampN(rs.l + dx, 0, rs.l + rs.w - MIN_W); w = rs.l + rs.w - l; }
      if (d.indexOf("n") >= 0) { t = clampN(rs.t + dy, 0, rs.t + rs.h - MIN_H); h = rs.t + rs.h - t; }
      panel.style.left = l + "px"; panel.style.top = t + "px";
      panel.style.right = "auto"; panel.style.bottom = "auto";
      panel.style.width = w + "px"; panel.style.height = h + "px"; panel.style.maxHeight = "none";
      cfg.px = l; cfg.py = t; cfg.pw = w; cfg.ph = h;
    });
    hd.addEventListener("pointerup", endRs);
    hd.addEventListener("pointercancel", endRs);
    panel.appendChild(hd);
  });

  function positionStudyBox() {
    if (!studyBox || studyBox.style.display === "none") return;
    if (cfg.sw && cfg.sh) {
      studyBox.style.width = clampN(cfg.sw, 210, window.innerWidth - 8) + "px";
      studyBox.style.height = clampN(cfg.sh, 110, window.innerHeight - 16) + "px";
    }
    if (cfg.sx !== null && cfg.sy !== null) {
      var sw = studyBox.offsetWidth || cfg.sw || 300, sh = studyBox.offsetHeight || cfg.sh || 150;
      studyBox.style.left = clampN(cfg.sx, 0, Math.max(0, window.innerWidth - sw)) + "px";
      studyBox.style.top = clampN(cfg.sy, 0, Math.max(0, window.innerHeight - sh)) + "px";
      dockFlowerToStudyBox();
      return;
    }
    var board = getBoard();
    if (!board) return;
    if (studyBox.dataset.userPlaced === "1") return;
    var r = board.getBoundingClientRect(), h = studyBox.offsetHeight || 150;
    var w = studyBox.offsetWidth || Math.min(390, window.innerWidth - 24);
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
    studyBox.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
    studyBox.style.top = top + "px";
    dockFlowerToStudyBox();
  }
  function dockFlowerToStudyBox() {
    if (!studyBox || studyBox.style.display === "none" || studyDetached) return;
    var r = studyBox.getBoundingClientRect();
    var flowerW = fab.offsetWidth || 58;
    root.style.transition = (studyDrag || studyResize) ? "none" : "left .34s cubic-bezier(.22,1,.36,1), top .34s cubic-bezier(.22,1,.36,1)";
    root.style.left = Math.max(0, Math.min(window.innerWidth - flowerW, r.right - flowerW + 16)) + "px";
    root.style.top = Math.max(0, r.top - 16) + "px";
    root.style.right = "auto"; root.style.bottom = "auto";
    root.style.zIndex = "2147483005";
  }
  function restoreFlowerPosition() {
    root.style.transition = "left .34s cubic-bezier(.22,1,.36,1), top .34s cubic-bezier(.22,1,.36,1)";
    if (cfg.fx !== null && cfg.fy !== null) {
      var fw = fab.offsetWidth || 58, fh = fab.offsetHeight || 58;
      root.style.left = clampN(cfg.fx, 0, Math.max(0, window.innerWidth - fw)) + "px";
      root.style.top = clampN(cfg.fy, 0, Math.max(0, window.innerHeight - fh)) + "px";
      root.style.right = "auto"; root.style.bottom = "auto";
    } else {
      root.style.left = ""; root.style.top = ""; root.style.right = ""; root.style.bottom = "";
    }
    root.style.zIndex = "";
  }
  restoreFlowerPosition();

  function renderStudyText(message) {
    var lines = String(message == null ? "Đang phân tích..." : message).split("\n");
    studyText.textContent = "";
    lines.forEach(function (line) {
      studyText.appendChild(el("span", "hts-line", line || " "));
    });
  }
  function studyLineNodes() { return [].slice.call(studyText.querySelectorAll(".hts-line")); }
  function staggerStudyText(enter, delay) {
    if (!animOn()) return;
    var sp = speed();
    studyLineNodes().slice(0, 20).forEach(function (n, i) {
      try {
        n.animate(enter
          ? [{ opacity: 0, transform: "translateY(10px) scale(.985)", filter: "blur(2px)" },
             { opacity: 1, transform: "translateY(0) scale(1)", filter: "blur(0)" }]
          : [{ opacity: 1, transform: "translateY(0)" },
             { opacity: 0, transform: "translateY(-5px)" }],
          { duration: (enter ? 380 : 180) * sp, delay: (delay + i * 42) * sp, easing: "cubic-bezier(.2,1.1,.3,1)", fill: "backwards" });
      } catch (e) {}
    });
  }
  function sweepStudyBox() {
    try {
      var sw = el("div", "hts-sweep");
      studyBox.appendChild(sw);
      var a = sw.animate([{ left: "-70%", opacity: 0 }, { left: "-15%", opacity: 1, offset: .35 }, { left: "120%", opacity: 0 }],
        { duration: 760 * speed(), easing: "cubic-bezier(.3,.7,.4,1)" });
      a.onfinish = function () { sw.remove(); };
      setTimeout(function () { sw.remove(); }, 1400 * speed());
    } catch (e) {}
  }
  var livePetals = [];
  function killPetal(p) {
    if (!p) return;
    var i = livePetals.indexOf(p);
    if (i >= 0) livePetals.splice(i, 1);
    try { p.style.display = "none"; } catch (e) {}
    if (p.parentNode) p.parentNode.removeChild(p);
  }
  function spawnPetal(i, n, cx, cy, sp) {
    var p = el("span", "hts-spark");
    var size = 6 + Math.random() * 7;
    p.style.width = size + "px"; p.style.height = size + "px";
    p.style.left = (cx - size / 2) + "px"; p.style.top = (cy - size / 2) + "px";
    p.style.background = i % 3 === 0
      ? "radial-gradient(circle at 35% 30%,#fff6cf,#ffd36b 55%,#ff7a3d00 74%)"
      : "radial-gradient(circle at 35% 30%,#ffd9e7,#f26d9f 58%,#c0395b00 76%)";
    uiRoot.appendChild(p);
    livePetals.push(p);
    while (livePetals.length > 64) killPetal(livePetals[0]);
    var ang = Math.PI * 2 * i / n + Math.random() * 0.7;
    var dist = 30 + Math.random() * 62;
    var dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist - 10;
    var dur = (600 + Math.random() * 300) * sp;
    var dead = false;
    var kill = function () {
      if (dead) return;
      dead = true;
      killPetal(p);
    };
    try {
      var a = p.animate([
        { transform: "translate(0,0) scale(.35) rotate(0deg)", opacity: 0, offset: 0 },
        { transform: "translate(" + (dx * .62) + "px," + (dy * .62) + "px) scale(1.05) rotate(90deg)", opacity: 1, offset: .35 },
        { transform: "translate(" + dx + "px," + dy + "px) scale(.16) rotate(210deg)", opacity: 0, offset: 1 }
      ], { duration: dur, easing: "cubic-bezier(.16,.8,.3,1)" });
      a.onfinish = kill;
      a.oncancel = kill;
    } catch (e) { kill(); }
    setTimeout(kill, dur + 180);
  }
  function petalBurst(n, origin) {
    if (!animOn()) return;
    var r = origin || root.getBoundingClientRect();
    var cx = r.left + (r.width || 0) / 2, cy = r.top + (r.height || 0) / 2;
    var sp = speed();
    for (var i = 0; i < n; i++) spawnPetal(i, n, cx, cy, sp);
  }
  function bloomStudyBox() {
    if (!animOn()) return;
    var sp = speed();
    var br = studyBox.getBoundingClientRect(), fr = root.getBoundingClientRect();
    var dx = fr.left + fr.width / 2 - (br.left + br.width / 2);
    var dy = fr.top + fr.height / 2 - (br.top + br.height / 2);
    try {
      var a = studyBox.animate([
        { opacity: 0, transform: "translate(" + dx + "px," + dy + "px) scale(.12) rotate(-5deg)", filter: "blur(5px)", borderRadius: "46px", clipPath: "inset(0 48% 88% 48% round 44px)", offset: 0 },
        { opacity: .92, transform: "translate(" + (dx * .52) + "px," + (dy * .52) + "px) scale(.8) rotate(2deg)", filter: "blur(0)", borderRadius: "22px", clipPath: "inset(0 0 0 0 round 22px)", offset: .44 },
        { opacity: 1, transform: "translate(" + (dx * .08) + "px," + (dy * .08) + "px) scale(1.045) rotate(-.8deg)", borderRadius: "14px", clipPath: "inset(0 0 0 0 round 14px)", offset: .76 },
        { opacity: 1, transform: "translate(0,0) scale(1) rotate(0)", borderRadius: "14px", clipPath: "inset(0 0 0 0 round 14px)", offset: 1 }
      ], { duration: 720 * sp, easing: "cubic-bezier(.18,.9,.22,1)", fill: "backwards" });
      a.onfinish = function () { try { a.cancel(); } catch (e) {} };
      studyBox.animate([
        { boxShadow: "0 5px 24px #000b, 0 0 0 0 #ffd36b00" },
        { boxShadow: "0 6px 30px #000c, 0 0 0 7px #ffd36b1f, 0 0 38px #ff7a3d77", offset: .5 },
        { boxShadow: "0 5px 24px #000b, 0 0 0 0 #ffd36b00" }
      ], { duration: 980 * sp, easing: "ease-out" });
      studyTitle.animate([
        { opacity: 0, transform: "translateX(-12px) scale(.94)" },
        { opacity: 1, transform: "translateX(0) scale(1)" }
      ], { duration: 420 * sp, delay: 160 * sp, easing: "cubic-bezier(.2,1.2,.3,1)", fill: "backwards" });
    } catch (e) {}
    sweepStudyBox();
    staggerStudyText(true, 150);
    petalBurst(7);
  }
  function refreshStudyBox() {
    if (!animOn()) return;
    try {
      studyBox.animate([{ filter: "brightness(1)" }, { filter: "brightness(1.3)" }, { filter: "brightness(1)" }],
        { duration: 460 * speed(), easing: "ease-in-out" });
    } catch (e) {}
    staggerStudyText(true, 0);
  }
  function showStudyBox(title, message) {
    if (!studyBox) return;
    if (title !== undefined && title !== null) studyTitle.textContent = title;
    if (message !== undefined && message !== null) renderStudyText(message);
    else if (!studyLineNodes().length) renderStudyText("Đang chờ phân tích thế cờ...");
    var hidden = studyBox.style.display === "none";
    if (hidden && studySuppressed && !studyClosing) return;
    if (cleanView || (panel && panel.style.display !== "none")) {
      if (!hidden) hideStudyBox(false);
      return;
    }
    if (studyClosing) {
      studyEpoch++;
      studyClosing = false;
      try {
        studyBox.getAnimations().forEach(function (a) {
          a.onfinish = null; a.oncancel = null; a.cancel();
        });
      } catch (e) {}
      studyBox.style.display = "flex";
      hidden = true;
    }
    if (hidden) {
      studyEpoch++;
      studyBox.style.display = "flex";
      studyDetached = false;
      studySuppressed = false;
      positionStudyBox();
      dockFlowerToStudyBox();
      bloomStudyBox();
    } else {
      positionStudyBox();
      refreshStudyBox();
    }
  }
  function hideStudyBox(openMenu, keepFlower) {
    if (!studyBox || studyBox.style.display === "none") {
      if (openMenu) setPanel(true);
      else if (!keepFlower) restoreFlowerPosition();
      return;
    }
    if (studyClosing && !openMenu && !keepFlower) return;
    var done = false, epoch = ++studyEpoch;
    studyDetached = !!keepFlower;
    if (keepFlower) studySuppressed = true;
    studyClosing = true;
    var br = studyBox.getBoundingClientRect(), fr = root.getBoundingClientRect();
    var dx = fr.left + fr.width / 2 - (br.left + br.width / 2);
    var dy = fr.top + fr.height / 2 - (br.top + br.height / 2);
    var finish = function () {
      if (done) return;
      done = true;
      if (epoch !== studyEpoch) return;
      studyClosing = false;
      try { studyBox.getAnimations().forEach(function (a) { a.cancel(); }); } catch (e) {}
      studyBox.style.display = "none";
      if (openMenu) setPanel(true);
      else if (!keepFlower) {
        studyDetached = false;
        root.style.zIndex = "";
        restoreFlowerPosition();
        petalBurst(4);
      } else {
        root.style.zIndex = "";
        petalBurst(3);
      }
    };
    if (animOn()) {
      try {
        staggerStudyText(false, 0);
        var a = studyBox.animate([
          { opacity: 1, transform: "translate(0,0) scale(1) rotate(0)", filter: "blur(0)", borderRadius: "14px", clipPath: "inset(0 0 0 0 round 14px)", offset: 0 },
          { opacity: 1, transform: "translate(" + (dx * .16) + "px," + (dy * .16) + "px) scale(.94) rotate(-1.2deg)", clipPath: "inset(0 0 0 0 round 14px)", offset: .2 },
          { opacity: .62, transform: "translate(" + (dx * .7) + "px," + (dy * .7) + "px) scale(.28) rotate(5deg)", filter: "blur(2px)", borderRadius: "38px", clipPath: "inset(0 38% 82% 38% round 38px)", offset: .76 },
          { opacity: 0, transform: "translate(" + dx + "px," + dy + "px) scale(.045) rotate(614deg)", filter: "blur(4px)", borderRadius: "58px", clipPath: "inset(0 49% 96% 49% round 58px)", offset: 1 }
        ], { duration: 540 * speed(), easing: "cubic-bezier(.55,0,.2,1)", fill: "forwards" });
        a.onfinish = finish;
        a.oncancel = finish;
        return;
      } catch (e) {}
    }
    finish();
  }

  var studyDrag = null, studyResize = null;
  studyHead.addEventListener("pointerdown", function (e) {
    if (e.button > 0) return;
    var r = studyBox.getBoundingClientRect();
    studyDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    studyBox.dataset.userPlaced = "1";
    try { studyHead.setPointerCapture(e.pointerId); } catch (x) {}
    e.preventDefault();
  });
  studyHead.addEventListener("pointermove", function (e) {
    if (!studyDrag) return;
    var r = studyBox.getBoundingClientRect();
    var l = Math.max(0, Math.min(window.innerWidth - r.width, e.clientX - studyDrag.dx));
    var t = Math.max(0, Math.min(window.innerHeight - r.height, e.clientY - studyDrag.dy));
    studyBox.style.left = l + "px"; studyBox.style.top = t + "px";
    cfg.sx = l; cfg.sy = t;
    dockFlowerToStudyBox();
  });
  function endStudyDrag() { if (studyDrag) { studyDrag = null; save(); } }
  studyHead.addEventListener("pointerup", endStudyDrag);
  studyHead.addEventListener("pointercancel", endStudyDrag);
  ["n", "s", "e", "w", "nw", "ne", "sw", "se"].forEach(function (d) {
    var h = el("div", "hts-study-rs hts-study-rs-" + d);
    h.addEventListener("pointerdown", function (e) {
      if (e.button > 0) return;
      var r = studyBox.getBoundingClientRect();
      studyResize = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, w: r.width, h: r.height };
      studyBox.dataset.userPlaced = "1";
      try { h.setPointerCapture(e.pointerId); } catch (x) {}
      e.preventDefault(); e.stopPropagation();
    });
    h.addEventListener("pointermove", function (e) {
      if (!studyResize) return;
      var q = studyResize, dx = e.clientX - q.x, dy = e.clientY - q.y;
      var l = q.l, t = q.t, w = q.w, hh = q.h;
      if (d.indexOf("e") >= 0) w = Math.max(210, Math.min(window.innerWidth - q.l, q.w + dx));
      if (d.indexOf("s") >= 0) hh = Math.max(110, Math.min(window.innerHeight - q.t, q.h + dy));
      if (d.indexOf("w") >= 0) { l = Math.max(0, Math.min(q.l + q.w - 210, q.l + dx)); w = q.l + q.w - l; }
      if (d.indexOf("n") >= 0) { t = Math.max(0, Math.min(q.t + q.h - 110, q.t + dy)); hh = q.t + q.h - t; }
      studyBox.style.left = l + "px"; studyBox.style.top = t + "px";
      studyBox.style.width = w + "px"; studyBox.style.height = hh + "px";
      cfg.sx = l; cfg.sy = t; cfg.sw = w; cfg.sh = hh;
      dockFlowerToStudyBox();
    });
    function end() { if (studyResize) { studyResize = null; save(); } }
    h.addEventListener("pointerup", end); h.addEventListener("pointercancel", end);
    studyBox.appendChild(h);
  });
  window.addEventListener("resize", function () {
    positionStudyBox();
    if (cfg.mode !== "study" || !studyBox || studyBox.style.display === "none") restoreFlowerPosition();
  });
  window.addEventListener("scroll", positionStudyBox, true);

  function refresh() {
    setText(pauseBtn, cfg.paused ? "▶ Chạy tiếp" : "⏸ Tạm dừng");
    setText(modeBtn, "Chế độ: " + MODE_NAME[cfg.mode]);
    if (cfg.mode !== "study" && studyBox && studyBox.style.display !== "none") studyBox.style.display = "none";
    var showMove = cfg.mode === "manual", wasMove = moveBtn.style.display === "block";
    moveBtn.style.display = showMove ? "block" : "none";
    if (showMove && !wasMove && canAnim && panel.style.display !== "none") {
      try { moveBtn.animate([{ opacity: 0, transform: "translateY(-8px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 300 * speed(), easing: "cubic-bezier(.22,1,.36,1)" }); } catch (e) {}
    }
    evalBox.style.display = cfg.showEval ? "block" : "none";
    syncs.forEach(function (f) { f(); });
  }
  refresh();

  // Ảnh nền menu
  var bgData = "";
  function paintBg() {
    if (!bgData) { panel.style.backgroundImage = ""; return; }
    var a = Math.min(1, Math.max(0, cfg.dim / 100));
    panel.style.backgroundImage = 'linear-gradient(rgba(25,6,8,' + a + '),rgba(12,4,6,' + Math.min(1, a + 0.1) + ')),url("' + bgData + '")';
    panel.style.backgroundSize = "cover"; panel.style.backgroundPosition = "center";
  }
  function applyBg() {
    if (!cfg.bgUrl) { bgData = ""; paintBg(); return; }
    GM_xmlhttpRequest({
      method: "GET", url: cfg.bgUrl, responseType: "blob",
      onload: function (r) {
        var fr = new FileReader();
        fr.onload = function () { bgData = fr.result; paintBg(); };
        fr.readAsDataURL(r.response);
      },
      onerror: function () { fail("không tải được ảnh nền"); }
    });
  }
  try { applyBg(); } catch (e) { showErr(e); }

  // Kéo nút để dời (lưu vị trí), giữ 0.48s để ẩn/hiện nhanh gợi ý, chạm nhẹ để mở/đóng menu
  var drag = null, holdTimer = 0;
  function clearHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; } }
  fab.addEventListener("pointerdown", function (e) {
    var r = root.getBoundingClientRect();
    root.style.transition = "none";
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY, moved: false, held: false };
    fab.classList.add("press");
    try { fab.setPointerCapture(e.pointerId); } catch (x) {}
    clearHold();
    holdTimer = setTimeout(safe(function () {
      holdTimer = 0;
      if (!drag || drag.moved) return;
      drag.held = true;
      fab.classList.remove("press");
      popFab();
      toggleCleanView();
    }), 480);
  });
  fab.addEventListener("pointermove", function (e) {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 8) {
      drag.moved = true; clearHold(); fab.classList.remove("press"); fab.classList.add("lift");
      root.style.transition = "none";
      if (cfg.mode === "study" && studyBox && studyBox.style.display !== "none") {
        studyDetached = true;
        studySuppressed = true;
        hideStudyBox(false, true);
        petalBurst(4);
      }
    }
    if (drag.moved) {
      var fw = fab.offsetWidth || 58, fh = fab.offsetHeight || 58;
      var lx = clampN(e.clientX - drag.dx, 0, Math.max(0, window.innerWidth - fw));
      var ty = clampN(e.clientY - drag.dy, 0, Math.max(0, window.innerHeight - fh));
      root.style.left = lx + "px"; root.style.top = ty + "px";
      root.style.right = "auto"; root.style.bottom = "auto";
      cfg.fx = lx; cfg.fy = ty;
    }
  });
  fab.addEventListener("pointerup", function () {
    clearHold();
    var tap = drag && !drag.moved && !drag.held;
    var wasMoved = drag && drag.moved;
    drag = null;
    fab.classList.remove("press", "lift");
    if (wasMoved) save();
    if (tap) {
      if (cfg.mode === "study" && studyBox && panel.style.display === "none") {
        if (studyBox.style.display !== "none") {
          hideStudyBox(true);
        } else {
          studySuppressed = false;
          studyDetached = false;
          if (cleanView) { cleanView = false; updateFab(); draw(); }
          showStudyBox();
        }
      } else setPanel(panel.style.display === "none");
    }
  });
  fab.addEventListener("pointercancel", function () { clearHold(); drag = null; fab.classList.remove("press", "lift"); });
  // Chạm xong thì không cho trình duyệt sinh thêm click xuống phần tử nằm dưới ngón tay
  fab.addEventListener("touchend", function (e) { if (e.cancelable) e.preventDefault(); }, { passive: false });

  // Hiệu ứng nút theo trạng thái
  var curSt = "load", lastTs = "";
  function alertPing(changed) {
    if (!animOn()) return;
    var sp = speed();
    try {
      waveEl.animate([{ transform: "scale(.82)", opacity: 0.95 }, { transform: "scale(1.85)", opacity: 0 }],
        { duration: 820 * sp, easing: "cubic-bezier(.16,.9,.3,1)" });
      fab.animate([
        { transform: "translateX(0) rotate(0deg)", offset: 0 }, { transform: "translateX(-2.5px) rotate(-4deg)", offset: 0.2 },
        { transform: "translateX(2.5px) rotate(4deg)", offset: 0.4 }, { transform: "translateX(-1.5px) rotate(-2deg)", offset: 0.6 },
        { transform: "translateX(1px) rotate(1deg)", offset: 0.8 }, { transform: "translateX(0) rotate(0deg)", offset: 1 }
      ], { duration: 460 * sp, easing: "ease-out" });
      if (changed) badgeEl.animate([{ scale: 1 }, { scale: 1.45 }, { scale: 0.9 }, { scale: 1 }], { duration: 520 * sp, easing: "ease-out" });
    } catch (e) {}
  }
  function updateFab() {
    var s = "idle";
    if (engineFail || Date.now() < errUntil) s = "err";
    else if (cfg.paused) s = "pause";
    else if (!ready) s = "load";
    else if (job && !job.cancel) s = "think";
    else if (waitMe) s = "go";
    if (s !== curSt) {
      fab.classList.remove("st-" + curSt); fab.classList.add("st-" + s);
      if (s === "err" && animOn()) {
        try {
          fab.animate([
            { transform: "translateX(0)" }, { transform: "translateX(-4px)" }, { transform: "translateX(4px)" },
            { transform: "translateX(-3px)" }, { transform: "translateX(3px)" }, { transform: "translateX(-1.5px)" },
            { transform: "translateX(1.5px)" }, { transform: "translateX(0)" }
          ], { duration: 520 * speed(), easing: "ease-out" });
        } catch (e) {}
      }
      curSt = s;
    }
    fab.classList.toggle("st-clean", cleanView);
    var warn = !!(cfg.showThreat && threat && !cleanView);
    fab.classList.toggle("warn", warn);
    var ts = warn ? threat.from + threat.to : "";
    if (ts !== lastTs) { var was = lastTs; lastTs = ts; if (ts) { alertPing(!!was); soundThreat(); } }
    iconSpin.target(s === "think" ? 150 : s === "load" ? 50 : 0);
    ringLoadSpin.target(s === "load" ? 300 : 0);
    ringThinkSpin.target(s === "think" ? 520 : 0);
  }
  function introPop() {
    if (!animOn()) return;
    try {
      root.animate([
        { transform: "scale(.2) rotate(-160deg)", opacity: 0, offset: 0 },
        { transform: "scale(1.14) rotate(12deg)", opacity: 1, offset: 0.6 },
        { transform: "scale(.96) rotate(-3deg)", opacity: 1, offset: 0.82 },
        { transform: "scale(1) rotate(0deg)", opacity: 1, offset: 1 }
      ], { duration: 860 * speed(), easing: "cubic-bezier(.2,1.1,.3,1)", fill: "backwards" });
    } catch (e) {}
    petalBurst(8);
  }

  // ---------- Engine (SF19 lite / SF16 NNUE / SF10) ----------
  function cleanupEngine() {
    if (engineTimer) { clearTimeout(engineTimer); engineTimer = 0; }
    if (sf) { try { sf.terminate(); } catch (e) {} sf = null; }
    while (blobUrls.length) { try { URL.revokeObjectURL(blobUrls.pop()); } catch (e) {} }
    ready = false; job = null; hasUciElo = false; sfOpt = {};
    inSearch = false; skipBest = 0; engineWarm = false;
  }
  // lỗi tải/khởi tạo: có engine dự phòng thì chuyển (SF19 -> SF16 -> SF10), hết thì báo lỗi
  function engineDown(which, msg) {
    var fb = ENG[which] && ENG[which].fb;
    if (fb) { status(msg + ", chuyển sang " + ENG[fb].short + "..."); loadEngine(fb, true); }
    else { engineFail = true; pbarOff(); status(msg); dbgAdd("LỖI engine", msg); }
  }
  function spawnWorker(gen, jsText, wasmBlob, isFallback) {
    if (gen !== engineGen) return;
    engSrc = { js: jsText, wasm: wasmBlob };   // giữ lại để mở engine riêng cho phần xem lại ván
    try {
      var jsUrl = URL.createObjectURL(new Blob([jsText], { type: "application/javascript" }));
      blobUrls.push(jsUrl);
      var workerUrl = jsUrl;
      if (wasmBlob) {
        var wasmUrl = URL.createObjectURL(new Blob([wasmBlob], { type: "application/wasm" }));
        blobUrls.push(wasmUrl);
        workerUrl = jsUrl + "#" + encodeURIComponent(wasmUrl);
      }
      sf = new Worker(workerUrl);
      sf.onerror = function (e) {
        if (gen !== engineGen) return;
        engineDown(engineActive, "worker lỗi: " + (e.message || "bị chặn"));
      };
      sf.onmessage = safe(function (ev) { if (gen === engineGen) onEngine(ev); });
      sf.postMessage("uci");
    } catch (e) {
      engineDown(engineActive, "không khởi tạo được worker: " + e.message);
    }
  }
  var ORT_VER = "1.20.1";
  var ORT_BASE = "https://cdn.jsdelivr.net/npm/onnxruntime-web@" + ORT_VER + "/dist/";
  var ORT_IDB_KEY = "ort_wasm_1_20_1";
  var ortMem = null;
  function getOrtRuntime(gen, cb, fail) {
    if (ortMem) return cb(ortMem);
    idbGet(ORT_IDB_KEY, function (err, rec) {
      if (gen !== engineGen) return;
      if (!err && rec && rec.js && rec.mjs && rec.wasm) { ortMem = rec; return cb(rec); }
      var spd = mkSpeed(11300000);
      function fetchOne(url, type, onprog, ok) {
        GM_xmlhttpRequest({
          method: "GET", url: url, responseType: type,
          onprogress: onprog || undefined,
          onload: function (r) {
            if (gen !== engineGen) return;
            if (r.status >= 400 || !(type === "arraybuffer" ? r.response : r.responseText)) return fail();
            ok(type === "arraybuffer" ? r.response : r.responseText);
          },
          onerror: function () { if (gen === engineGen) fail(); }
        });
      }
      setText(extremeInfo, "Đang tải bộ chạy ONNX (lần đầu ~11 MB)...");
      fetchOne(ORT_BASE + "ort.wasm.min.js", "text", null, function (jsTxt) {
        fetchOne(ORT_BASE + "ort-wasm-simd-threaded.mjs", "text", null, function (mjsTxt) {
          fetchOne(ORT_BASE + "ort-wasm-simd-threaded.wasm", "arraybuffer", function (pg) {
            if (gen !== engineGen) return;
            var sp = spd(pg); pbarSet(sp.pct); setText(extremeInfo, "Đang tải bộ chạy ONNX: " + sp.text);
          }, function (wasmBuf) {
            var pack = { js: jsTxt, mjs: mjsTxt, wasm: wasmBuf };
            ortMem = pack;
            idbPut(ORT_IDB_KEY, pack, function () {});
            cb(pack);
          });
        });
      });
    });
  }
  function maiaWorkerBody() {
    return [
      "(function(){",
      "var FILES='abcdefgh', ALL_MOVES=[], MOVE_IDX=Object.create(null);",
      "(function(){var r1,f1,r2,f2,sq1,sq2,p,pr=['q','r','b','n'];",
      "for(r1=0;r1<8;r1++)for(f1=0;f1<8;f1++){sq1=FILES[f1]+(r1+1);for(r2=0;r2<8;r2++)for(f2=0;f2<8;f2++){sq2=FILES[f2]+(r2+1);MOVE_IDX[sq1+sq2]=ALL_MOVES.length;ALL_MOVES.push(sq1+sq2);}}",
      "for(f1=0;f1<8;f1++)for(f2=0;f2<8;f2++)for(p=0;p<4;p++){var pm=FILES[f1]+'7'+FILES[f2]+'8'+pr[p];MOVE_IDX[pm]=ALL_MOVES.length;ALL_MOVES.push(pm);}",
      "})();",
      "function mirrorMove(u){return u[0]+(9-(+u[1]))+u[2]+(9-(+u[3]))+u.slice(4);}",
      "var PM={p:0,n:1,b:2,r:3,q:4,k:5};",
      "function tokenizeFen(fen){",
      "  var parts=fen.split(/\\s+/), rows=parts[0].split('/'), bTurn=(parts[1]==='b');",
      "  var t=new Float32Array(768), r, i, ch, c, lp, isB, sq, chIdx;",
      "  for(r=0;r<8;r++){c=0;for(i=0;i<rows[r].length;i++){ch=rows[r][i];if(ch>='1'&&ch<='8'){c+=+ch;}else{lp=ch.toLowerCase();isB=(ch===lp);sq=(bTurn?r:(7-r))*8+c;chIdx=PM[lp]+((bTurn?!isB:isB)?6:0);t[sq*12+chIdx]=1;c++;}}}",
      "  return t;",
      "}",
      "function parseGrid(fen){",
      "  var p=fen.split(/\\s+/), rows=p[0].split('/'), g=[], r, c, i, ch, z;",
      "  for(r=0;r<8;r++){var row=[];for(i=0;i<rows[r].length;i++){ch=rows[r][i];if(ch>='1'&&ch<='8'){z=+ch;while(z--)row.push('');}else row.push(ch);}g.push(row);}",
      "  var cs=p[2]||'-', ep=(p[3]&&p[3]!=='-')?{r:8-(+p[3][1]),c:FILES.indexOf(p[3][0])}:null;",
      "  return {g:g, wtm:p[1]!=='b', cast:{K:cs.indexOf('K')>=0,Q:cs.indexOf('Q')>=0,k:cs.indexOf('k')>=0,q:cs.indexOf('q')>=0}, ep:ep};",
      "}",
      "function own(p,w){return p?(w?(p===p.toUpperCase()):(p===p.toLowerCase())):false;}",
      "var KN=[[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];",
      "var DR=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];",
      "function att(g,r,c,byW){",
      "  var pr=byW?1:-1, p=byW?'P':'p', n=byW?'N':'n', b=byW?'B':'b', rk=byW?'R':'r', q=byW?'Q':'q', k=byW?'K':'k', i, rr, cc, x;",
      "  if(r+pr>=0&&r+pr<8){if(c>0&&g[r+pr][c-1]===p)return true;if(c<7&&g[r+pr][c+1]===p)return true;}",
      "  for(i=0;i<8;i++){rr=r+KN[i][0];cc=c+KN[i][1];if(rr>=0&&rr<8&&cc>=0&&cc<8&&g[rr][cc]===n)return true;}",
      "  for(i=0;i<8;i++){rr=r+DR[i][0];cc=c+DR[i][1];var d=1;while(rr>=0&&rr<8&&cc>=0&&cc<8){x=g[rr][cc];if(x){if(i<4?(x===rk||x===q):(x===b||x===q))return true;if(d===1&&x===k)return true;break;}rr+=DR[i][0];cc+=DR[i][1];d++;}}",
      "  return false;",
      "}",
      "function inChk(g,w){var k=w?'K':'k',r,c;for(r=0;r<8;r++)for(c=0;c<8;c++)if(g[r][c]===k)return att(g,r,c,!w);return false;}",
      "function cloneG(g){var o=[],r;for(r=0;r<8;r++)o.push(g[r].slice());return o;}",
      "function mk(g,w,m){",
      "  var ng=cloneG(g), p=ng[m.fr][m.fc]; ng[m.fr][m.fc]='';",
      "  if(m.fl==='ep')ng[m.fr][m.tc]='';",
      "  ng[m.tr][m.tc]=m.pr?(w?m.pr.toUpperCase():m.pr):p;",
      "  if(m.fl==='oo'){ng[m.fr][5]=ng[m.fr][7];ng[m.fr][7]='';}",
      "  if(m.fl==='ooo'){ng[m.fr][3]=ng[m.fr][0];ng[m.fr][0]='';}",
      "  return ng;",
      "}",
      "function legalMovesForFen(fen){",
      "  var st=parseGrid(fen), g=st.g, w=st.wtm, out=[], r, c, p, lp, i, rr, cc, x, d;",
      "  function add(fr,fc,tr,tc,pr,fl){var m={fr:fr,fc:fc,tr:tr,tc:tc,pr:pr||'',fl:fl||''};if(!inChk(mk(g,w,m),w))out.push(FILES[fc]+(8-fr)+FILES[tc]+(8-tr)+m.pr);}",
      "  function addP(fr,fc,tr,tc,fl){if(tr===0||tr===7){var a=['q','r','b','n'],j;for(j=0;j<4;j++)add(fr,fc,tr,tc,a[j],fl);}else add(fr,fc,tr,tc,'',fl);}",
      "  for(r=0;r<8;r++)for(c=0;c<8;c++){p=g[r][c];if(!p||!own(p,w))continue;lp=p.toLowerCase();",
      "    if(lp==='p'){d=w?-1:1;rr=r+d;if(rr>=0&&rr<8){if(!g[rr][c]){addP(r,c,rr,c,'');if(r===(w?6:1)&&!g[r+2*d][c])add(r,c,r+2*d,c,'','dp');}for(i=-1;i<=1;i+=2){cc=c+i;if(cc<0||cc>7)continue;x=g[rr][cc];if(x&&!own(x,w))addP(r,c,rr,cc,'');else if(!x&&st.ep&&st.ep.r===rr&&st.ep.c===cc)add(r,c,rr,cc,'','ep');}}}",
      "    else if(lp==='n'){for(i=0;i<8;i++){rr=r+KN[i][0];cc=c+KN[i][1];if(rr<0||rr>7||cc<0||cc>7)continue;x=g[rr][cc];if(!x||!own(x,w))add(r,c,rr,cc);}}",
      "    else{var fm=lp==='b'?4:0,to=lp==='r'?4:8;for(i=fm;i<to;i++){rr=r+DR[i][0];cc=c+DR[i][1];while(rr>=0&&rr<8&&cc>=0&&cc<8){x=g[rr][cc];if(x){if(!own(x,w))add(r,c,rr,cc);break;}add(r,c,rr,cc);if(lp==='k')break;rr+=DR[i][0];cc+=DR[i][1];}}",
      "      if(lp==='k'&&r===(w?7:0)&&c===4&&!inChk(g,w)){var rk=w?'R':'r';if((w?st.cast.K:st.cast.k)&&!g[r][5]&&!g[r][6]&&g[r][7]===rk&&!att(g,r,5,!w)&&!att(g,r,6,!w))add(r,4,r,6,'','oo');if((w?st.cast.Q:st.cast.q)&&!g[r][3]&&!g[r][2]&&!g[r][1]&&g[r][0]===rk&&!att(g,r,3,!w)&&!att(g,r,2,!w))add(r,4,r,2,'','ooo');}",
      "    }",
      "  }",
      "  return out;",
      "}",
      "var sessionP=null, modelName='Maia-3', uciElo=1500, limitStr=false, multiPV=1, curFen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';",
      "var chain=Promise.resolve();",
      "function handle(msg){",
      "  if(msg&&typeof msg==='object'&&msg.type==='init'){",
      "    modelName=msg.name||'Maia-3';",
      "    ort.env.wasm.numThreads=(self.crossOriginIsolated?Math.min(2,self.navigator.hardwareConcurrency||2):1); ort.env.wasm.proxy=false;",
      "    ort.env.wasm.wasmPaths={mjs:msg.mjsUrl,wasm:msg.wasmUrl};",
      "    sessionP=ort.InferenceSession.create(new Uint8Array(msg.modelBuf),{graphOptimizationLevel:'basic',executionProviders:['wasm']});",
      "    return sessionP.then(function(){},function(e){postMessage('info string Maia init error: '+(e&&e.message||e));throw e;});",
      "  }",
      "  var line=String(msg||'').trim();",
      "  if(line==='uci'){",
      "    postMessage('id name '+modelName);",
      "    postMessage('option name UCI_Elo type spin default 1500 min 600 max 2600');",
      "    postMessage('option name UCI_LimitStrength type check default false');",
      "    postMessage('option name MultiPV type spin default 1 min 1 max 20');",
      "    postMessage('uciok');return;",
      "  }",
      "  if(line==='isready'){return (sessionP||Promise.reject('no session')).then(function(){postMessage('readyok');});}",
      "  if(line.indexOf('setoption name ')===0){",
      "    var m=line.match(/^setoption name (.+?) value (.+)$/);if(!m)return;",
      "    if(m[1]==='UCI_Elo')uciElo=Math.max(600,Math.min(2600,+m[2]||1500));",
      "    else if(m[1]==='UCI_LimitStrength')limitStr=(m[2]==='true');",
      "    else if(m[1]==='MultiPV')multiPV=Math.max(1,Math.min(20,+m[2]||1));",
      "    return;",
      "  }",
      "  if(line.indexOf('position fen ')===0){curFen=line.slice(13).trim();return;}",
      "  if(line==='quit'){self.close();return;}",
      "  if(line.indexOf('go ')===0||line==='go'){",
      "    return (sessionP||Promise.reject('no session')).then(function(sess){",
      "      var legal=legalMovesForFen(curFen);",
      "      var smIdx=line.indexOf(' searchmoves ');",
      "      if(smIdx>=0){var smSet=Object.create(null);line.slice(smIdx+13).trim().split(/\\s+/).forEach(function(u){smSet[u]=1;});var flt=legal.filter(function(u){return !!smSet[u];});if(flt.length)legal=flt;}",
      "      if(!legal.length){postMessage('bestmove (none)');return;}",
      "      var elo=limitStr?uciElo:2600, tokens=tokenizeFen(curFen), turnB=(curFen.split(/\\s+/)[1]==='b');",
      "      var feeds={tokens:new ort.Tensor('float32',tokens,[1,64,12]),elo_self:new ort.Tensor('float32',new Float32Array([elo]),[1]),elo_oppo:new ort.Tensor('float32',new Float32Array([elo]),[1])};",
      "      return sess.run(feeds).then(function(out){",
      "        var lv=out.logits_value.data, mxv=Math.max(lv[0],lv[1],lv[2]);",
      "        var e0=Math.exp(lv[0]-mxv), e1=Math.exp(lv[1]-mxv), e2=Math.exp(lv[2]-mxv);",
      "        var wp=(e2+0.5*e1)/(e0+e1+e2);",
      "        var cp=Math.round(400*Math.log10(Math.max(1e-4,wp)/Math.max(1e-4,1-wp)));",
      "        var lm=out.logits_move.data, scored=[], i;",
      "        for(i=0;i<legal.length;i++){var u=legal[i], k=turnB?mirrorMove(u):u, idx=MOVE_IDX[k];scored.push({uci:u,logit:idx!==undefined?lm[idx]:-1e9});}",
      "        scored.sort(function(a,b){return b.logit-a.logit;});",
      "        var topL=scored[0].logit, nPv=Math.min(multiPV,scored.length), k;",
      "        for(k=0;k<nPv;k++){var mvCp=k===0?cp:cp-Math.round(Math.max(0,topL-scored[k].logit)*30);postMessage('info depth 1 seldepth 1 multipv '+(k+1)+' score cp '+mvCp+' pv '+scored[k].uci);}",
      "        postMessage('bestmove '+scored[0].uci);",
      "      });",
      "    });",
      "  }",
      "}",
      "self.onmessage=function(e){chain=chain.then(function(){return handle(e.data);}).catch(function(err){postMessage('info string Maia error: '+(err&&err.message||err));});};",
      "})();"
    ].join("\n");
  }
  function spawnMaiaWorker(gen, which, modelBuf, ortFiles) {
    if (gen !== engineGen) return;
    try {
      var mjsUrl = URL.createObjectURL(new Blob([ortFiles.mjs], { type: "application/javascript" }));
      var wasmUrl = URL.createObjectURL(new Blob([ortFiles.wasm], { type: "application/wasm" }));
      var wUrl = URL.createObjectURL(new Blob([ortFiles.js + "\n;\n" + maiaWorkerBody()], { type: "application/javascript" }));
      blobUrls.push(mjsUrl, wasmUrl, wUrl);
      sf = new Worker(wUrl);
      sf.onerror = function (e) {
        if (gen !== engineGen) return;
        engineDown(engineActive, "Maia worker lỗi: " + (e.message || "bị chặn"));
      };
      if (engineTimer) clearTimeout(engineTimer);
      engineTimer = setTimeout(function () {
        if (gen !== engineGen || ready) return;
        engineDown(engineActive, "Maia khởi tạo quá lâu");
      }, 30000);
      sf.onmessage = safe(function (ev) { if (gen === engineGen) onEngine(ev); });
      sf.postMessage({ type: "init", modelBuf: modelBuf, mjsUrl: mjsUrl, wasmUrl: wasmUrl, name: ENG[which].short }, [modelBuf]);
      sf.postMessage("uci");
    } catch (e) {
      engineDown(engineActive, "không khởi tạo được Maia worker: " + e.message);
    }
  }
  function loadStockfishPack(gen, sfId, cb, fail) {
    var SE = ENG[sfId] || ENG.sf16;
    if (sfId === "max") {
      if (maxMem) return cb({ js: maxMem.js, wasm: maxMem.wasm });
      idbGet("max", function (err, rec) {
        if (gen !== engineGen) return;
        if (err || !rec || !rec.js || !rec.wasm) return fail();
        cb({ js: rec.js, wasm: rec.wasm });
      });
      return;
    }
    if (SE.wasm) {
      GM_xmlhttpRequest({
        method: "GET", url: SE.wasm, responseType: "arraybuffer",
        onload: function (wr) {
          if (gen !== engineGen) return;
          if (!wr.response || wr.status >= 400) return fail();
          GM_xmlhttpRequest({
            method: "GET", url: SE.js,
            onload: function (jr) {
              if (gen !== engineGen) return;
              if (!jr.responseText || jr.status >= 400) return fail();
              cb({ js: jr.responseText, wasm: wr.response });
            },
            onerror: fail
          });
        },
        onerror: fail
      });
    } else {
      GM_xmlhttpRequest({
        method: "GET", url: SE.js,
        onload: function (r) {
          if (gen !== engineGen) return;
          if (!r.responseText || r.status >= 400) return fail();
          cb({ js: r.responseText, wasm: null });
        },
        onerror: fail
      });
    }
  }
  function spawnHybridEngine(gen, mId, sId, modelBuf, ortFiles, sfJs, sfWasm) {
    if (gen !== engineGen) return;
    engSrc = { js: sfJs, wasm: sfWasm };
    try {
      var mjsUrl = URL.createObjectURL(new Blob([ortFiles.mjs], { type: "application/javascript" }));
      var wasmUrl = URL.createObjectURL(new Blob([ortFiles.wasm], { type: "application/wasm" }));
      var mUrl = URL.createObjectURL(new Blob([ortFiles.js + "\n;\n" + maiaWorkerBody()], { type: "application/javascript" }));
      var sUrl = URL.createObjectURL(new Blob([sfJs], { type: "application/javascript" }));
      var sWorkerUrl = sUrl;
      blobUrls.push(mjsUrl, wasmUrl, mUrl, sUrl);
      if (sfWasm) {
        var swUrl = URL.createObjectURL(new Blob([sfWasm], { type: "application/wasm" }));
        blobUrls.push(swUrl);
        sWorkerUrl = sUrl + "#" + encodeURIComponent(swUrl);
      }
      var maiaW = new Worker(mUrl), sfW = new Worker(sWorkerUrl);
      var mUci = false, sUci = false, mReady = false, sReady = false;
      var phase = "idle", curPos = "", curElo = 1500, curLimit = false, curSm = "";
      var maiaCands = [], maiaPrefs = {}, candScores = {}, sfBest = "", sfBestLine = "";
      var hybridN = Math.max(2, Math.min(10, Math.round(+cfg.hybCandidates) || 5));
      var hybridDepth = Math.max(4, Math.min(16, Math.round(+cfg.hybDepth) || 8));
      var wd = 0;
      function clearWd() { if (wd) { clearTimeout(wd); wd = 0; } }
      function armWd(ms, fn) { clearWd(); wd = setTimeout(function () { wd = 0; if (gen !== engineGen) return; try { fn(); } catch (e) {} }, ms); }
      function sfSlow() {
        if (phase !== "sf_cands") return;
        dbgAdd("LỖI engine", "Stockfish (kết hợp) phản hồi chậm, dùng nước Maia ưu tiên nhất còn hợp lệ");
        finishHybrid(maiaCands[0] || "(none)", "");
      }
      function scoreVal(sc, mt) { return mt !== null ? (mt > 0 ? 30000 - mt * 100 : -30000 - mt * 100) : (sc || 0); }
      function parseInfo(line) {
        var ms = line.match(/ score (cp|mate) (-?\d+)/), mpp = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?)/);
        if (!ms || !mpp) return null;
        return { uci: mpp[1], sc: ms[1] === "cp" ? +ms[2] : null, mt: ms[1] === "mate" ? +ms[2] : null, line: line };
      }
      function finishHybrid(uci, infoLine) {
        clearWd();
        phase = "idle";
        if (infoLine) onEngine({ data: infoLine });
        onEngine({ data: "bestmove " + uci });
      }
      function pickHybrid() {
        var best = null, bestVal = -Infinity, i, u, cs, val, survivors = [];
        for (i = 0; i < maiaCands.length; i++) {
          u = maiaCands[i]; cs = candScores[u];
          if (!cs) continue;
          val = scoreVal(cs.sc, cs.mt);
          if (cs.mt !== null && cs.mt < 0) continue;
          if (val > bestVal) { bestVal = val; best = cs; }
        }
        if (!best) return { uci: maiaCands[0] || "(none)", line: "" };
        for (i = 0; i < maiaCands.length; i++) {
          u = maiaCands[i]; cs = candScores[u];
          if (!cs || (cs.mt !== null && cs.mt < 0)) continue;
          if (bestVal - scoreVal(cs.sc, cs.mt) <= 180) survivors.push(u);
        }
        // Maia's own logits (reported as cp-like values by the worker) determine the final preference.
        survivors.sort(function (a, b) { return (maiaPrefs[b] || 0) - (maiaPrefs[a] || 0); });
        u = survivors[0] || maiaCands[0];
        cs = candScores[u];
        return { uci: u, line: cs ? cs.line : "" };
      }
      maiaW.onerror = sfW.onerror = function (e) {
        if (gen !== engineGen) return;
        engineDown(engineActive, "Kết hợp worker lỗi: " + (e.message || "bị chặn"));
      };
      maiaW.onmessage = safe(function (ev) {
        if (gen !== engineGen) return;
        var line = String(ev.data || "");
        if (/^info string Maia (init )?error/.test(line)) {
          dbgAdd("LỖI engine", line);
          if (!mReady) { clearWd(); if (engineTimer) { clearTimeout(engineTimer); engineTimer = 0; } engineDown(engineActive, "Maia (kết hợp) khởi tạo lỗi"); return; }
          if (phase === "maia") {
            if (maiaCands.length) finishHybrid(maiaCands[0], "");
            else { clearWd(); engineDown(engineActive, "Maia (kết hợp) gặp lỗi và không có nước dự phòng"); }
          }
          return;
        }
        if (line.indexOf("option name UCI_Elo") === 0) { onEngine(ev); return; }
        if (line === "uciok") { mUci = true; if (sUci) onEngine({ data: "uciok" }); return; }
        if (line === "readyok") { mReady = true; if (sReady) onEngine({ data: "readyok" }); return; }
        if (phase !== "maia") return;
        if (line.indexOf("info") === 0) {
          var m = line.match(/ score (cp|mate) (-?\d+)/), mp = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?)/);
          if (mp) {
            if (maiaCands.indexOf(mp[1]) < 0 && maiaCands.length < hybridN) maiaCands.push(mp[1]);
            if (m) maiaPrefs[mp[1]] = m[1] === "cp" ? +m[2] : (+m[2] > 0 ? 30000 : -30000);
          }
        } else if (line.indexOf("bestmove") === 0) {
          if (!maiaCands.length) { var bm = line.split(/\s+/)[1]; if (bm && bm !== "(none)") maiaCands.push(bm); }
          if (!maiaCands.length) { finishHybrid("(none)", ""); return; }
          phase = "sf_cands"; candScores = {};
          sfW.postMessage("setoption name UCI_LimitStrength value false");
          sfW.postMessage("setoption name Skill Level value 20");
          sfW.postMessage("setoption name MultiPV value " + maiaCands.length);
          sfW.postMessage(curPos);
          sfW.postMessage("go depth " + hybridDepth + " searchmoves " + maiaCands.join(" "));
          armWd(15000, sfSlow);
        }
      });
      sfW.onmessage = safe(function (ev) {
        if (gen !== engineGen) return;
        var line = String(ev.data || "");
        if (line === "uciok") { sUci = true; if (mUci) onEngine({ data: "uciok" }); return; }
        if (line === "readyok") { sReady = true; if (mReady) onEngine({ data: "readyok" }); return; }
        if (phase === "sf_direct") { onEngine(ev); if (line.indexOf("bestmove") === 0) phase = "idle"; return; }
        if (phase === "sf_cands") {
          if (line.indexOf("info") === 0 && !/ (lowerbound|upperbound)/.test(line)) {
            var pc = parseInfo(line);
            if (pc && maiaCands.indexOf(pc.uci) >= 0) {
              var dep = +(line.match(/ depth (\d+)/) || [0, 0])[1], old = candScores[pc.uci];
              if (!old || dep >= old.depth)
                candScores[pc.uci] = { sc: pc.sc, mt: pc.mt, depth: dep, line: line.replace(/ multipv \d+/, " multipv 1") };
            }
          } else if (line.indexOf("bestmove") === 0) {
            var picked = pickHybrid();
            finishHybrid(picked.uci, picked.line);
          }
        }
      });
      sf = {
        postMessage: function (cmd) {
          var c = String(cmd || "").trim();
          if (c === "uci") { maiaW.postMessage("uci"); sfW.postMessage("uci"); return; }
          if (c === "isready") { maiaW.postMessage("isready"); sfW.postMessage("isready"); return; }
          if (c === "ucinewgame") { maiaW.postMessage("ucinewgame"); sfW.postMessage("ucinewgame"); return; }
          if (c.indexOf("position ") === 0) { curPos = c; return; }
          if (c.indexOf("setoption name ") === 0) {
            var m = c.match(/^setoption name (.+?) value (.+)$/);
            if (m) {
              if (m[1] === "UCI_Elo") curElo = +m[2] || 1500;
              else if (m[1] === "UCI_LimitStrength") curLimit = (m[2] === "true");
            }
            return;
          }
          if (c === "stop") {
            if (phase === "sf_direct") sfW.postMessage("stop");
            else if (phase === "sf_cands") sfW.postMessage("stop");
            else if (phase === "maia") { finishHybrid(maiaCands[0] || "(none)", ""); }
            return;
          }
          if (c.indexOf("go ") === 0 || c === "go") {
            // Đọc lại cấu hình ở mỗi lượt để thay đổi số nước Maia / độ sâu Stockfish
            // có hiệu lực ngay mà không cần nạp lại engine.
            hybridN = Math.max(2, Math.min(10, Math.round(+cfg.hybCandidates) || 5));
            hybridDepth = Math.max(4, Math.min(16, Math.round(+cfg.hybDepth) || 8));
            if (job && (job.kind === "threat" || job.kind === "opp")) {
              phase = "sf_direct";
              sfW.postMessage("setoption name UCI_LimitStrength value false");
              sfW.postMessage("setoption name Skill Level value 20");
              sfW.postMessage("setoption name MultiPV value 1");
              sfW.postMessage(curPos);
              sfW.postMessage(c);
            } else {
              phase = "maia"; maiaCands = []; maiaPrefs = {}; candScores = {};
              var smi = c.indexOf(" searchmoves ");
              curSm = smi >= 0 ? c.slice(smi) : "";
              maiaW.postMessage("setoption name UCI_LimitStrength value " + (curLimit ? "true" : "false"));
              maiaW.postMessage("setoption name UCI_Elo value " + curElo);
              maiaW.postMessage("setoption name MultiPV value " + hybridN);
              maiaW.postMessage(curPos);
              maiaW.postMessage("go movetime 650" + curSm);
              armWd(8000, function () {
                if (phase !== "maia") return;
                if (maiaCands.length) { finishHybrid(maiaCands[0], ""); return; }
                dbgAdd("LỖI engine", "Maia không trả nước đi");
                engineDown(engineActive, "Maia (kết hợp) không phản hồi");
              });
            }
          }
        },
        terminate: function () {
          try { maiaW.terminate(); } catch (e) {}
          try { sfW.terminate(); } catch (e) {}
        }
      };
      if (engineTimer) clearTimeout(engineTimer);
      engineTimer = setTimeout(function () {
        if (gen !== engineGen || ready) return;
        engineDown(engineActive, "Kết hợp Engine khởi tạo quá lâu");
      }, 30000);
      maiaW.postMessage({ type: "init", modelBuf: modelBuf, mjsUrl: mjsUrl, wasmUrl: wasmUrl, name: ENG[mId].short }, [modelBuf]);
      sf.postMessage("uci");
    } catch (e) {
      engineDown(engineActive, "không khởi tạo được Kết hợp Engine: " + e.message);
    }
  }
  function loadEngine(which, isFallback) {
    cleanupEngine();
    if (!ENG[which]) which = "sf16";
    var E = ENG[which];
    var gen = ++engineGen;
    engineActive = which;
    engineFail = false;
    // giới hạn Elo đổi theo phiên bản (engine báo lại số chính xác ngay sau khi nạp xong)
    var wasMaxElo = eloLoaded && cfg.elo >= uciEloMax;   // đang để Elo tối đa thì sang engine khác vẫn tối đa
    eloLoaded = true;
    uciEloMin = E.eloMin; uciEloMax = E.eloMax;
    if (eloInput) { eloInput.min = ELO_FLOOR; eloInput.max = uciEloMax; }
    cfg.elo = wasMaxElo ? uciEloMax : clampN(cfg.elo, ELO_FLOOR, uciEloMax);
    save();
    syncs.forEach(function (f) { f(); });
    status("đang tải " + E.label + "...");
    pbarSet(-1);

    engineTimer = setTimeout(function () {
      if (gen !== engineGen || ready) return;
      engineDown(which, E.short + " phản hồi chậm");
    }, (which === "max" || E.maia) ? 120000 : 12000);

    function onLoadFail() {
      if (gen !== engineGen) return;
      engineDown(which, "không tải được " + E.short);
    }

    try {
      if (E.hybrid) {
        if (typeof WebAssembly !== "object") { onLoadFail(); return; }
        var mId = humMeta[cfg.hybMaia] ? cfg.hybMaia : (humMeta.maia5 ? "maia5" : (humMeta.maia23 ? "maia23" : ""));
        if (!mId) { onLoadFail(); return; }
        var sId = ENG[cfg.hybSf] ? cfg.hybSf : "sf16";
        idbGet("hum_" + mId, function (err, rec) {
          if (gen !== engineGen) return;
          if (err || !rec || !rec.buf) { onLoadFail(); return; }
          getOrtRuntime(gen, function (ortFiles) {
            loadStockfishPack(gen, sId, function (sfPack) {
              spawnHybridEngine(gen, mId, sId, rec.buf, ortFiles, sfPack.js, sfPack.wasm);
            }, onLoadFail);
          }, onLoadFail);
        });
        return;
      }
      if (E.maia) {
        if (typeof WebAssembly !== "object") { onLoadFail(); return; }
        idbGet("hum_" + which, function (err, rec) {
          if (gen !== engineGen) return;
          if (err || !rec || !rec.buf) { onLoadFail(); return; }
          getOrtRuntime(gen, function (ortFiles) {
            spawnMaiaWorker(gen, which, rec.buf, ortFiles);
          }, onLoadFail);
        });
        return;
      }
      if (which === "max") {
        if (typeof WebAssembly !== "object") { onLoadFail(); return; }
        if (maxMem) { spawnWorker(gen, maxMem.js, maxMem.wasm, isFallback); return; }
        idbGet("max", function (err, rec) {
          if (gen !== engineGen) return;
          if (err || !rec || !rec.js || !rec.wasm) { onLoadFail(); return; }
          spawnWorker(gen, rec.js, rec.wasm, isFallback);
        });
        return;
      }
      if (E.wasm) {
        if (typeof WebAssembly !== "object") { onLoadFail(); return; }
        var spd = mkSpeed(0);
        GM_xmlhttpRequest({
          method: "GET", url: E.wasm, responseType: "arraybuffer",
          onprogress: function (pg) { if (gen !== engineGen) return; var sp = spd(pg); pbarSet(sp.pct); setText(extremeInfo, "Đang tải " + E.short + ": " + sp.text); },
          onload: function (wr) {
            if (gen !== engineGen) return;
            if (!wr.response || wr.status >= 400) { onLoadFail(); return; }
            GM_xmlhttpRequest({
              method: "GET", url: E.js,
              onload: function (jr) {
                if (gen !== engineGen) return;
                if (!jr.responseText || jr.status >= 400) { onLoadFail(); return; }
                spawnWorker(gen, jr.responseText, wr.response, isFallback);
              },
              onerror: onLoadFail
            });
          },
          onerror: onLoadFail
        });
      } else {
        GM_xmlhttpRequest({
          method: "GET", url: E.js,
          onload: function (r) {
            if (gen !== engineGen) return;
            if (!r.responseText || r.status >= 400) { onLoadFail(); return; }
            spawnWorker(gen, r.responseText, null, isFallback);
          },
          onerror: onLoadFail
        });
      }
    } catch (e) { onLoadFail(); }
  }
  loadEngine(ENG[cfg.engine] ? cfg.engine : "sf16", false);

  function onEngine(e) {
    var line = String(e.data);
    var eloOpt = line.match(/option name UCI_Elo type spin .* min (\d+) max (\d+)/);
    if (eloOpt) {
      hasUciElo = true;
      uciEloMin = +eloOpt[1]; uciEloMax = +eloOpt[2];
      if (ENG[engineActive]) { ENG[engineActive].eloMin = uciEloMin; ENG[engineActive].eloMax = uciEloMax; }
      if (eloInput) { eloInput.min = ELO_FLOOR; eloInput.max = uciEloMax; }
      cfg.elo = clampN(cfg.elo, ELO_FLOOR, uciEloMax);
      save();
      syncs.forEach(function (f) { f(); });
      return;
    }
    if (!ready && /^info string Maia (init )?error/.test(line)) {
      dbgAdd("LỖI engine", line);
      if (engineTimer) { clearTimeout(engineTimer); engineTimer = 0; }
      engineDown(engineActive, "Maia khởi tạo lỗi");
      return;
    }
    if (line === "uciok") {
      sf.postMessage("isready"); return;
    }
    if (line === "readyok") {
      if (engineTimer) { clearTimeout(engineTimer); engineTimer = 0; }
      ready = true;
      pbarOff();
      if (!extremeBusy) setText(extremeInfo, "✔ " + (ENG[engineActive] || ENG.sf16).short + " sẵn sàng");
      status(((ENG[engineActive] || ENG.sf16).short) + " sẵn sàng");
      tickSoon();
      return;
    }
    if (line.indexOf("info") === 0 && job && !job.cancel) {
      var mpm = line.match(/ multipv (\d+)/), mpIdx = mpm ? +mpm[1] : 1;
      if (job.kind === "best" && !/ (lowerbound|upperbound)/.test(line)) {
        var ms = line.match(/ score (cp|mate) (-?\d+)/), md = line.match(/ depth (\d+)/);
        var mpp = line.match(/ pv ((?:[a-h][1-8][a-h][1-8][qrbn]?\s*)+)/);
        if (ms && mpp) {
          job.mpv = job.mpv || {};
          job.mpv[mpIdx] = { score: ms[1] === "cp" ? +ms[2] : null, mate: ms[1] === "mate" ? +ms[2] : null,
                             depth: md ? +md[1] : 0, pv: mpp[1].trim().split(/\s+/) };
          try { tcEarly(job); } catch (e) {}
        }
      }
      if (mpIdx !== 1) return;
      var s = line.match(/ score (cp|mate) (-?\d+)/), d = line.match(/ depth (\d+)/);
      if (s) {
        var v = +s[2];
        job.score = s[1] === "cp" ? v : null;
        job.mate = s[1] === "mate" ? v : null;
        if (job.kind === "best") {
          var t = s[1] === "mate" ? "chiếu hết sau " + Math.abs(v) + (v < 0 ? " (bất lợi)" : "")
                                  : (v > 0 ? "+" : "") + (v / 100).toFixed(2);
          var repTxt = T.rep >= 2 ? "  ⚠ lặp " + T.rep + "/3" : "";
          evalBox.textContent = "Đánh giá: " + t + (d ? "  (sâu " + d[1] + ")" : "") + repTxt;
        }
      }
      if (job.kind === "best") {
        var pvMatch = line.match(/ pv ((?:[a-h][1-8]){2,}(?:[qrbn])?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/);
        if (pvMatch) {
          job.pv = pvMatch[1].trim().split(/\s+/);
          var m = job.pv[0].match(/^([a-h][1-8])([a-h][1-8])/);
          if (m) thinkMove = { from: m[1], to: m[2] };
          try { abEarlyCheck(job); } catch (e) {}
        }
      }
      return;
    }
    if (line.indexOf("bestmove") === 0) {
      inSearch = false;
      if (skipBest > 0) { skipBest--; return; }   // bestmove của lần tìm đã bị dừng, không tính cho việc mới
      engineWarm = true;
      onBest(line);
    }
  }

  // ---------- Chơi thông minh kiểu Allie (tính toán ở smart-play.js) ----------
  // Mỗi lượt: bốc trước thời gian nghĩ kiểu người, tìm vừa trong thời gian đó, chọn nước bằng xác suất nghiêng về nước tốt,
  // chờ đủ thời gian đã bốc (tính cả thời gian tìm), và tuỳ chọn đầu hàng / đề nghị hoà như người.
  // Chỉ chạy ở chess.com/play/computer (ván với máy), không chạy ở câu đố hay ván với người.
  // ---------- Antiban (antiban.js) ----------
  var AB = window.HTS_AB || null;
  var abSess = null, abInfoEl, abLastText = "";   // abInfoEl được gán lúc dựng menu (không khởi tạo lại ở đây)
  function abReset() {
    abSess = AB ? AB.newSession({ elo: clampN(cfg.elo, ELO_FLOOR, 3500) }) : null;
    abLastText = "";
    try { abEsReset(); } catch (e) {}
    abShow();
  }
  function abSession() { if (!abSess && AB) abReset(); return abSess; }
  function abShow() {
    if (!abInfoEl) return;
    var t;
    if (!AB) t = "antiban.js không nạp";
    else if (!cfg.abOn) t = "Antiban đang tắt";
    else if (!abSess) t = "Antiban: sẵn sàng (bắt đầu khi vào ván)";
    else t = abSess.report().text;
    if (t !== abLastText) { abLastText = t; setText(abInfoEl, t); }
    abInfoEl.style.display = "";
  }
  function abApplyPreset(key) {
    var Pz = (AB && AB.PRESETS && AB.PRESETS[key]) || null;
    if (!Pz) return;
    cfg.abPreset = key;
    Object.keys(Pz).forEach(function (k) { cfg[k] = Pz[k]; });
    save(); refresh(); abShow();
  }
  function abCyclePreset() {
    var a = ["safe", "balanced", "fast"], i = a.indexOf(cfg.abPreset);
    abApplyPreset(a[(i + 1) % a.length]);
  }
  // 12.1: hâm nóng engine khi địch nghĩ (TT warm-up trên thế dự đoán)
  function abGridPlace(g) {
    return g.map(function (row) {
      var o = "", n = 0;
      row.forEach(function (x) { if (x) { o += (n || "") + x; n = 0; } else n++; });
      return o + (n || "");
    }).join("/");
  }
  function abWarm(now, j, line) {
    if (!cfg.abOn || !cfg.ponder || !sf || !ready || inSearch) return;
    var m = line.match(/^bestmove ([a-h][1-8])([a-h][1-8])([qrbn]?)/);
    if (!m) return;
    var c = j.ctx;
    var mv = applyStudyMove(now.g, m[1] + m[2] + (m[3] || ""), c.white);
    if (!mv) return;
    var stm = !c.white;   // sau nước của địch là lượt ta
    var fen = abGridPlace(mv.g) + " " + (stm ? "w" : "b") + " " + c.cs + " - 0 " + (c.full + 1);
    sf.postMessage("position fen " + fen);
    sf.postMessage("go movetime 350");
    inSearch = true;
  }
  // 12.1: dừng sớm khi nước đã ổn định qua nhiều độ sâu
  var abEs = { key: "", pv: "", n: 0, depth: 0 };
  function abEsReset() { abEs = { key: "", pv: "", n: 0, depth: 0 }; }
  function abEarlyCheck(j) {
    if (!cfg.abOn || !cfg.earlyStop || !sf || !inSearch || j !== job || j.cancel) return;
    if (j.kind !== "best" || j.soft || j.early || j.earlyDone) return;
    if (j.al || j.book || j.weak > 0 || j.wantMist || j.bal || j.losing || isPuz()) return;
    var pv0 = (j.pv && j.pv[0]) || "";
    if (!pv0) return;
    var depth = (j.mpv && j.mpv[1] && j.mpv[1].depth) || 0;
    if (j.ctx.key !== abEs.key) { abEs = { key: j.ctx.key, pv: pv0, n: 0, depth: depth }; return; }
    if (pv0 === abEs.pv && depth > abEs.depth) abEs.n++;
    else if (pv0 !== abEs.pv) abEs.n = 0;
    abEs.pv = pv0; abEs.depth = depth;
    var budget = (j.al && j.al.searchMs) || (isAutoMode() ? autoMoveBudgetMs(j.ctx) : 0) || (+cfg.think || 3000);
    var need = Math.max(900, Math.round(budget * 0.35));
    if (abEs.n < 2 || depth < 12 || Date.now() - jobAt < need) return;
    j.earlyDone = 1;
    status("nước đã ổn định (sâu " + depth + "), dừng sớm để đi");
    try { sf.postMessage("stop"); } catch (e) {}
  }
  var AL = window.HTS_SMART || null;
  var alKey = "", alT0 = 0, alPlanCache = null, alCountKey = "", alLoseN = 0, alResigned = false, alDrawAt = -99, alDrawN = 0, alInfoEl, alPreSel = false;   // alInfoEl được gán ở phần dựng menu (không khởi tạo lại ở đây)
  function alReset() { alKey = ""; alPlanCache = null; alCountKey = ""; alLoseN = 0; alResigned = false; alDrawAt = -99; alDrawN = 0; }
  function alOnComputer() { return /^\/(play\/computer|game\/computer)/.test(location.pathname); }
  function alEligible(isPlay, rage, losing, book) {
    if (!AL || !cfg.alOn || !isPlay || isPuz()) return false;
    // Maia/Hybrid: mọi chế độ ván đấu, chỉ dùng Elo gốc; bỏ qua các tác nhân và khóa URL.
    if (isHumanEng()) return true;
    // Engine khác: giữ nguyên điều kiện Allie cũ để không đổi hành vi ngoài yêu cầu.
    return !!(!rage && !losing && !book && alOnComputer());
  }
  // Kế hoạch lượt này: thời gian nghĩ đã bốc, thời gian tìm, độ nghiêng β. Bốc một lần mỗi thế (tính lại Elo thì chỉ đổi β).
  function alPlan(c, R) {
    var S = null; try { S = paceClock(); } catch (e) {}
    var fmt = (S === null || S === undefined) ? 2 : AL.fmtOf(paceClk0);
    var pc = alPlanCache;
    if (!pc || pc.key !== c.key) {
      var bd = getBoard(), pcs = 32;
      try { if (bd) pcs = readBoard(bd).count; } catch (e) {}
      var f = AL.contextFactor({ full: c.full, threat: !!threat, recap: !!T.lastCap, pcs: pcs, clock: S, clock0: paceClk0 });
      var d = AL.draw({ fmt: fmt, factor: f, pace: (+cfg.alPace || 100) / 100, clock: S, inc: 0, first: c.full <= 1 });
      var t = d.t, mean = d.mean;
      if (cfg.abOn && AB) {
        var ses = abSession();
        try { ses.setElo(R); } catch (e) {}
        t = ses.planThink(d.t, { first: c.full <= 1, clock: S, minReact: cfg.abMinReact,
          fatigue: !!cfg.abFatigue, breaks: !!cfg.abBreaks });
        mean = (mean + t) / 2;
      }
      var capMs = +cfg.alMaxMs || 4500;
      pc = alPlanCache = { key: c.key, fmt: fmt, t: t, mean: mean, capped: d.capped, searchMs: AL.searchMs(t, S, capMs) };
    }
    return { fmt: pc.fmt, R: R, t: pc.t, mean: pc.mean, capped: pc.capped, searchMs: pc.searchMs, clock: S, beta: AL.beta(R, pc.mean, pc.fmt) };
  }
  // Thời gian chờ = thời gian đã phân bổ trừ toàn bộ thời gian đã tiêu hao
  // (bao gồm Maia, Stockfish và các bước xử lý trước khi chốt nước).
  // Chỉ cộng độ trễ ngẫu nhiên khi vẫn còn ngân sách; quá giờ thì đi ngay.
  function alWaitMs(j) {
    if (!j || !j.al || !(j.al.t > 0) || !alT0) return 0;
    var remain = Math.round(j.al.t * 1000 - (Date.now() - alT0));
    if (remain <= 0) return 0;
    var extra = 0, dMin = Math.max(0, +cfg.delayMin || 0), dMax = Math.max(dMin, +cfg.delayMax || 0);
    if (cfg.delayOn && dMax > 0 && j.ctx && j.ctx.full > 1 && !j.ctx.forced)
      extra = Math.round(dMin + Math.random() * (dMax - dMin));
    return remain + extra;
  }
  // Bấm chọn quân nguồn ngay sau khi engine chốt nước; đích sẽ được bấm khi thời gian Allie kết thúc.
  function alPreselectSource(from, place) {
    var board = getBoard();
    if (!board || !from || !place) return false;
    try {
      var state = readBoard(board), white = isWhite(board), r = board.getBoundingClientRect(), sqSize = r.width / 8;
      if (state.place !== place || !(sqSize > 0)) return false;
      var f = from.charCodeAt(0) - 97, rank = +from[1] - 1;
      var pt = { x: r.left + (white ? f : 7 - f) * sqSize + sqSize / 2,
                 y: r.top + (white ? 7 - rank : rank) * sqSize + sqSize / 2 };
      if (cfg.abOn && cfg.abMouse && AB) {
        var gate = { key: from + "@" + place, done: false };
        abPreGate = gate;
        abClickAt(board, pt.x, pt.y, function () {
          if (readBoard(board).place !== place) return;
          simSel = from; simSelPlace = place; alPreSel = true; gate.done = true;
        });
        return true;
      }
      fireClickAt(pt);
      simSel = from; simSelPlace = place; alPreSel = true;
      return true;
    } catch (e) { alPreSel = false; return false; }
  }
  var AL_FMT = ["bullet", "blitz", "rapid", "classical"];
  function alPick(j, cands) {
    var a = j.al, r = AL.pick(cands, { R: a.R, beta: a.beta, maia: isHumanEng() }, Math.random());
    if (!r) return null;
    var info = AL_FMT[a.fmt] + " · Elo " + a.R + " · β " + a.beta.toFixed(2) + " · nghĩ " + a.t.toFixed(1) + "s" + (a.capped ? " (cắt theo đồng hồ)" : "") +
               " · chọn nước #" + (r.index + 1) + "/" + r.pool.length + " (xác suất " + Math.round(r.p * 100) + "%)";
    if (alInfoEl) setText(alInfoEl, "Lượt vừa rồi: " + info);
    return { uci: r.uci, note: "chơi thông minh: " + info };
  }
  // Tìm nút theo nhãn (aria-label, title, data-cy hoặc chữ ngắn) ngoài menu của tiện ích
  function alFindBtn(re) {
    var list = document.querySelectorAll('button, [role="button"], a, [data-cy], [data-test-element], [aria-label], [title]'), i, n, s;
    for (i = 0; i < list.length; i++) {
      n = list[i];
      if (host.contains(n) || !n.getClientRects().length) continue;
      s = (n.getAttribute("aria-label") || "") + " " + (n.getAttribute("title") || "") + " " + (n.getAttribute("data-cy") || "") + " " + (n.getAttribute("data-test-element") || "");
      var t = txt(n); if (t.length <= 24) s += " " + t;
      if (re.test(s)) return n;
    }
    return null;
  }
  // Bấm nút xác nhận trong hộp thoại (nếu chess.com hỏi lại)
  function alConfirm(re) {
    var tries = 0;
    (function look() {
      var ds = document.querySelectorAll(DLG), i, b, k, bs;
      for (i = 0; i < ds.length; i++) {
        if (host.contains(ds[i]) || !ds[i].getClientRects().length) continue;
        bs = ds[i].querySelectorAll("button, [role=\"button\"], a");
        for (k = 0; k < bs.length; k++) if (re.test(txt(bs[k]))) { bs[k].click(); return; }
      }
      if (++tries < 8) setTimeout(safe(look), 250);
    })();
  }
  function alClickResign() {
    var b = alFindBtn(/resign|đầu hàng|xin thua|bỏ cuộc/i);
    if (!b) { dbgAdd("chơi thông minh", "không tìm thấy nút đầu hàng trên trang"); alResigned = false; return; }
    b.click();
    setTimeout(safe(function () { alConfirm(/^(yes|resign|có|đồng ý|xác nhận|đầu hàng|xin thua|ok)$/i); }), 300);
  }
  function alClickDraw() {
    var b = alFindBtn(/\boffer draw\b|\bdraw\b|đề nghị hòa|đề nghị hoà|^hòa$|^hoà$|½/i);
    if (!b) { dbgAdd("chơi thông minh", "không tìm thấy nút đề nghị hoà trên trang"); return; }
    b.click();
    setTimeout(safe(function () { alConfirm(/^(yes|offer|offer draw|draw|có|đồng ý|xác nhận|đề nghị|ok)$/i); }), 300);
  }
  // Đầu hàng / đề nghị hoà như người. true = đã lên lịch đầu hàng (không đi nước nữa).
  function alMaybeEnd(j, c) {
    var e = scoreOf(j);
    if (e === null || e === undefined || alResigned) return false;
    var ply = (c.full - 1) * 2 + (c.white ? 0 : 1), pl = AL.pLoss(e), pcs = 32;
    try { var bd = getBoard(); if (bd) pcs = readBoard(bd).count; } catch (x) {}
    if (alCountKey !== c.key) { alCountKey = c.key; alLoseN = pl >= 0.57 ? alLoseN + 1 : 0; }   // số lượt liên tiếp thế đã rất xấu (mỗi thế đếm một lần)
    if (cfg.alResign && alLoseN >= 2 && Math.random() < AL.resignHazard(pl, ply)) {
      alResigned = true;
      status("đầu hàng như người (xác suất thua ≈ " + pl.toFixed(2) + ")");
      cancelPlayTimer();
      playTimer = setTimeout(safe(function () {
        playTimer = 0;
        var bd = getBoard();
        if (!bd || readBoard(bd).place !== c.place) { alResigned = false; return; }
        alClickResign();
      }), alWaitMs(j));
      return true;
    }
    if (cfg.alDraw && AL.drawOffer({ ply: ply, cp: e, pcs: pcs, last: alDrawAt, n: alDrawN })) {
      alDrawAt = ply; alDrawN++;
      setTimeout(safe(alClickDraw), alWaitMs(j) + 500 + Math.round(Math.random() * 500));   // đề nghị ngay sau nước đi
    }
    return false;
  }

  // ---------- Chơi thông minh ----------
  // Bật: Elo bot = Elo đối thủ + 100 + mức bù tự tăng + phần chỉnh tay (không đọc được Elo đối thủ thì lấy thanh Elo).
  // Mức bù tăng khi (1) đối thủ đi hay hơn mức Elo hiện tại của bot (đo bằng điểm họ mất mỗi nước, sau >= 3 nước),
  // (2) bot đang thua; giảm khi bot đã hơn rõ. Bấm ô phải để tăng tay.
  var smartBoost = 0, smartManual = 0, smartKey = "", smartElo = 0, oppEloSeen = null;
  var smartOppEval = null, smartOppFor = "", smartAcpl = null, smartN = 0, smartWasStart = false;
  // Quét Elo đối thủ: 0 = trước nước đầu (đọc 1 lần rồi giữ), 1 = vừa đi nước đầu (đọc lại 1 lần), 2 = đã khoá cả ván
  var oppPhase = 0, oppPhaseAt = 0;
  // Bù Elo TỨC THÌ khi đối thủ đang hơn thế (tính lại theo từng lần đo, không cộng dồn); smartRerunKey: mỗi thế chỉ tính lại 1 lần
  var smartDeficit = 0, smartRerunKey = "";
  var smartPeak = 0, saboDropMax = 0;   // mức tăng cao nhất (ván thắng) / mức giảm lớn nhất (ván thua) đã ghi nhận: chỉ tiến, không lùi đến hết ván
  function readOppElo() {
    var top = document.querySelector(".board-layout-top");
    if (!top) return null;
    // Chỉ đọc nhãn rating riêng của đối thủ; không bao giờ quét toàn bộ dòng tên.
    var cands = top.querySelectorAll(".user-tagline-rating, [data-cy='rating'], [class*='rating']");
    var i, m, raw, v;
    for (i = 0; i < cands.length; i++) {
      raw = (cands[i].textContent || "").trim();
      if (!raw || raw.length > 24) continue;
      m = /^\s*\(?\s*([0-9,]+)\s*\)?\s*$/.exec(raw);
      if (!m) continue;
      v = +m[1].replace(/,/g, "");
      if (v >= 100 && v <= 3500) return v;
    }
    return null;
  }
  function readOppName() {
    var top = document.querySelector(".board-layout-top");
    if (!top) return "";
    var n = top.querySelector("[class*='username'], [data-test-element*='username']");
    var t = n ? txt(n) : txt(top).replace(/[\d()\[\]:.]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 24);
    return t.slice(0, 40);
  }
  function winOffset() { return 100; }   // Ván phá chuỗi giữ nguyên mức Elo đối thủ − 100
  var SMART_CAP = 500;                   // bot không được vượt Elo đối thủ + 100 quá 500 (kể cả mức bù tự tăng và chỉnh tay)
  var smartOppName = "";
  // Đồng bộ Elo đối thủ MỖI LẦN gọi: đọc lại từ trang, đổi đối thủ (đổi tên) thì xoá sạch số liệu cũ,
  // không đọc được thì lấy Elo đã nhớ theo tên bot, không có nữa thì để trống (không dùng số của đối thủ cũ).
  function smartSync() {
    if (oppPhase === 2 && oppEloSeen) return;   // đã quét lại sau nước đầu: khoá Elo đối thủ đến hết ván
    var name = readOppName(), elo = (oppPhase === 0 && oppEloSeen) ? null : readOppElo();   // trước nước đầu: đã có Elo thì giữ, không đọc lại mỗi nhịp
    if (name && name !== smartOppName) {
      var fresh = smartOppName !== "";
      smartOppName = name;
      oppEloSeen = null;
      if (fresh) { smartBoost = 0; smartManual = 0; smartKey = ""; smartElo = 0; smartOppEval = null; smartOppFor = ""; smartAcpl = null; smartN = 0; smartDeficit = 0; smartPeak = 0; smartRerunKey = ""; }
    }
    if (elo) {
      oppEloSeen = elo;
      if (name && cfg.oppCache[name] !== elo) { cfg.oppCache[name] = elo; save(); }
    } else if (!oppEloSeen && name && cfg.oppCache[name]) {
      oppEloSeen = cfg.oppCache[name];
    }
    // Sau nước đi đầu tiên: quét Elo đối thủ thêm đúng một lần rồi khoá (không đọc được trong 3s thì khoá luôn)
    if (oppPhase === 1 && (elo || Date.now() - oppPhaseAt > 3000)) oppPhase = 2;
  }
  // Elo gốc để tính cho bot: Elo đối thủ + 100; chưa biết đối thủ thì lấy thanh Elo nhưng không quá 1500 (tránh bot quá mạnh)
  // Ván này đang được chuỗi thắng sắp xếp để thua/hoà: Elo bot đảo chiều, thấp hơn Elo đối thủ
  function smartLosing() { return !!(cfg.streakOn && cfg.sabo && (cfg.streakMinOn || cfg.streakMaxOn)); }
  function smartBase() {
    var unk = clampN(cfg.elo, ELO_FLOOR, 1500);
    if (smartLosing()) return (oppEloSeen || unk) - winOffset();   // ván phá chuỗi giữ nguyên: đối thủ − 100
    return oppEloSeen ? oppEloSeen + clampN(+cfg.smartOffset || 0, 0, uciEloMax) : unk;
  }
  // Elo bot (chưa làm tròn, chưa cộng chỉnh tay):
  //  - ván thắng: Elo đối thủ + 100 + mức đối thủ hơn thế CAO NHẤT đã ghi nhận (không giảm lại đến hết ván)
  //  - ván buộc thua: Elo đối thủ - 100 - mức giảm LỚN NHẤT đã ghi nhận (không tăng lại đến hết ván)
  function smartTargetRaw() {
    var base = smartBase();
    if (smartLosing()) return base - saboDrop();
    return base + smartBoost + smartPeak;
  }
  function smartTarget() {
    smartSync();
    return clampN(Math.round((smartTargetRaw() + smartManual) / 10) * 10, ELO_FLOOR, uciEloMax);   // trần = giới hạn của engine đang chạy
  }
  function smartReset() {
    smartBoost = 0; smartManual = 0; smartKey = ""; smartElo = 0; smartOppEval = null; smartOppFor = ""; smartAcpl = null; smartN = 0; smartDeficit = 0; smartPeak = 0; saboDropMax = 0; smartRerunKey = "";
    oppEloSeen = null; smartOppName = ""; oppPhase = 0; oppPhaseAt = 0;   // ván mới: bỏ Elo đối thủ cũ, đọc lại từ trang
  }
  function scoreOf(j) { return j.mate ? (j.mate > 0 ? 3000 : -3000) : j.score; }
  // e = điểm (centipawn) theo góc nhìn của bot; âm = đối thủ đang hơn. Hơn 1 điểm (100 cp) thì tăng cfg.smartPerPawn Elo,
  // tuyến tính theo mức hơn; chỉ tính từ khi hơn >= 0,3 điểm (bỏ nhiễu nhỏ). Trần cuối cùng là Elo tối đa của engine (xem smartTarget).
  function deficitBoost(e) {
    if (-e < 30) return 0;
    return Math.round(-e * (+cfg.smartPerPawn || 0) / 100 / 10) * 10;
  }
  function smartObserve(j) {
    var e = scoreOf(j);
    if (e === null || e === undefined) return;
    smartDeficit = deficitBoost(e);               // mức tăng theo thế cờ hiện tại
    if (smartDeficit > smartPeak) smartPeak = smartDeficit;   // ghi nhận mức cao nhất, không giảm lại đến hết ván
    if (smartKey === j.ctx.key) return;           // cùng một thế, không tính hai lần
    smartKey = j.ctx.key;
    // điểm đối thủ vừa mất: (đánh giá của họ trước nước đi) + (đánh giá của mình sau nước đi) = mất bao nhiêu so với nước tốt nhất
    if (smartOppEval !== null) {
      var cpl = clampN(smartOppEval + e, 0, 500);
      smartOppEval = null;
      smartAcpl = smartAcpl === null ? cpl : smartAcpl * 0.65 + cpl * 0.35;
      smartN++;
      // (không còn tự cộng Elo theo độ chính xác của đối thủ: Elo bot chỉ đổi theo quy tắc ghi nhận đỉnh/đáy)
    }
  }
  function showSmart() {
    var eloSmartUi = !!(cfg.smart && isComputerPage() && !(isHumanEng() && cfg.alOn));
    smartToggle.style.display = isComputerPage() ? "" : "none";
    smartRow.style.display = eloSmartUi ? "flex" : "none";
    smartNote.style.display = eloSmartUi ? "block" : "none";
    smartScanBtn.style.display = eloSmartUi ? "" : "none";
    smartOffsetField.style.display = eloSmartUi ? "" : "none";
    // một thanh dùng chung: ván thường = Elo bot tăng khi đối thủ hơn; ván buộc thua = Elo bot giảm khi bot hơn
    perPawnSlider.style.display = (eloSmartUi || (cfg.streakOn && (cfg.streakMinOn || cfg.streakMaxOn))) ? "" : "none";
    if (!eloSmartUi) return;
    var tgt = smartElo || smartTarget();
    if (smartOffsetInput && document.activeElement !== smartOffsetInput) smartOffsetInput.value = String(clampN(+cfg.smartOffset || 0, 0, uciEloMax));
    smartOffsetInput.max = String(uciEloMax);
    var o = String(oppEloSeen || "?"), b = String(tgt);
    if (oppVal.textContent !== o) oppVal.textContent = o;
    if (botVal.textContent !== b) botVal.textContent = b;
  }
  syncs.push(showSmart);
  showSmart();   // ẩn/hiện ô Elo ngay từ đầu theo công tắc

  function runJob(kind) {
    var c = cur;
    if (c && alKey !== c.key) { alKey = c.key; alT0 = Date.now(); alPlanCache = null; }   // mốc bắt đầu lượt này (tính cả dò đe doạ) cho thời gian chờ
    pz.cur = pz.only; pz.only = "";
    if (inSearch) { sf.postMessage("stop"); skipBest++; inSearch = false; }
    job = { kind: kind, ctx: c, cancel: false, score: null, mate: null };
    jobAt = Date.now();
    if (kind === "opp") {
      // đo nước tốt nhất của đối thủ ở thế họ sắp đi (full sức, ngắn) để biết họ đi hay đến mức nào
      if (hasUciElo) sfSet("UCI_LimitStrength", "false");
      sfSet("Skill Level", 20);
      sfSet("MultiPV", 1);
      sf.postMessage("position fen " + c.place + " " + (c.white ? "w" : "b") + " " + c.cs + " " + c.ep + " " + c.half + " " + c.full);
      sf.postMessage("go movetime 300"); inSearch = true;
    } else if (kind === "threat") {
      if (hasUciElo) sfSet("UCI_LimitStrength", "false");
      sfSet("Skill Level", 20);
      sfSet("MultiPV", 1);
      sf.postMessage("position fen " + c.place + " " + (c.white ? "b" : "w") + " " + c.cs + " - 0 " + c.full);
      sf.postMessage("go movetime " + Math.max(1, cfg.threatMode === "quick" ? Math.min(220, +cfg.threatMs || 220) : cfg.threatMode === "off" ? 1 : (+cfg.threatMs || 500))); inSearch = true;
    } else {
      thinkMove = null;
      if (!evalBox.textContent) evalBox.textContent = "Đánh giá: ...";
      if (cfg.mode === "study") studyPv = [];
      var isPlay = c.action === "play";
      if (isPlay) { try { tcAuto(c); } catch (e) {} }   // chế độ Thông minh: đọc lại đồng hồ ngay trước khi tính
      var isHum = !!(ENG[engineActive] && ENG[engineActive].maia);
      var allieMaia = !!(isHum && cfg.alOn && isPlay && !isPuz());
      // Khi Allie chạy trên Maia, Elo chỉ lấy từ thanh Elo của bot; bỏ qua mọi bộ điều chỉnh Elo khác.
      var rage = (isPlay && !allieMaia) ? (isPuz() ? "puzzle" : rageActive()) : "";
      var losing = (isPlay && !rage && !allieMaia) ? saboActive() : "";
      var useElo;
      if (isHum) {
        useElo = (cfg.smart && isPlay && isComputerPage() && !allieMaia) ? (smartElo = smartTarget()) : clampN(cfg.elo, ELO_FLOOR, uciEloMax);
      } else if (rage) { useElo = uciEloMax; if (cfg.smart) smartElo = useElo; }
      else if (losing) { useElo = saboTargetElo(); if (cfg.smart) smartElo = useElo; }
      else if (cfg.smart && isPlay && isComputerPage()) { smartElo = smartTarget(); useElo = smartElo; }
      else useElo = clampN(cfg.elo, ELO_FLOOR, uciEloMax);
      job.useElo = useElo; job.losing = losing;
      var sabo = "";
      // Allie đang bật trên Maia thì bỏ qua hoàn toàn sách khai cuộc.
      var book = (isPlay && !rage && !allieMaia) ? bookMove(c) : "";
      var al = alEligible(isPlay, rage, losing, book) ? alPlan(c, useElo) : null;
      var weak = (isPlay && !sabo && !al) ? weakFrac(useElo) : 0;
      var wantMist = isPlay && !isHum && !sabo && !losing && !rage && !al && weak === 0 && mistakeWanted();
      var bal = isPlay && !isHum && !rage && !al && !wantMist && balFor(losing) && T.full >= 4;   // giữ thế trận cân bằng (bố đếch nhịn nữa thì tắt để kết thúc ván)
      job.sabo = sabo; job.weak = weak; job.wantMist = wantMist; job.bal = bal; job.book = book; job.al = al;
      if (al && !isHum) {
        // Chơi thông minh: Stockfish chạy hết sức, độ yếu đến từ việc chọn nước bằng xác suất (Maia giữ Elo vì chính sách của nó phụ thuộc Elo)
        if (hasUciElo) sfSet("UCI_LimitStrength", "false");
        sfSet("Skill Level", 20);
      } else if (weak > 0) {
        // Elo thấp hơn mức engine hỗ trợ: engine ở mức yếu nhất, bot tự thêm tỉ lệ đi nước kém
        if (hasUciElo) {
          sfSet("UCI_LimitStrength", "true");
          sfSet("UCI_Elo", uciEloMin);
        } else sfSet("Skill Level", 0);
      } else if (hasUciElo && useElo < uciEloMax) {
        sfSet("UCI_LimitStrength", "true");
        sfSet("UCI_Elo", clampN(useElo, uciEloMin, uciEloMax));
      } else {
        // Elo tối đa = sức mạnh đầy đủ; Stockfish 10 không có UCI_Elo nên quy đổi Elo sang Skill Level
        if (hasUciElo) sfSet("UCI_LimitStrength", "false");
        sfSet("Skill Level", (hasUciElo ? 20 : clampN(Math.round((useElo - 800) / 100), 0, 20)));
      }
      if (cfg.smart && isPlay && isComputerPage() && !allieMaia) showSmart();
      var mpvN = al ? 8 : weak > 0 || losing ? 8 : (wantMist || bal) ? 6 : ((cfg.abOn && cfg.abQuality && isPlay && !isPuz() && !weak && !losing && !bal && !wantMist) ? 5 : ((wantMulti(c) || (isPlay && (paceFor(losing) || tcTimed()))) ? 2 : 1));
      job.mpvN = mpvN;
      sfSet("MultiPV", mpvN);
      sf.postMessage("position fen " + c.place + " " + (c.white ? "w" : "b") + " " + c.cs + " " + c.ep + " " + c.half + " " + c.full);
      if (isPuz() && isPlay) sf.postMessage(pzSM(pzFast(c) ? "go depth 1" : "go movetime " + Math.max(1500, Math.round(+cfg.think || 3000))));
      else if (job.al) sf.postMessage("go movetime " + job.al.searchMs);
      else if (isHum) sf.postMessage("go movetime " + (autoTotalSec() > 0 ? autoMoveBudgetMs(c) : 1000));   // Chơi thông minh: tìm vừa trong thời gian nghĩ đã bốc
      else if (job.weak > 0) sf.postMessage("go depth " + (job.weak > 0.6 ? 1 : 2));
      else if (isPlay && c.full <= 1) sf.postMessage("go movetime " + Math.round(1000 + Math.random() * 200));   // nước đầu: vẫn tính nhưng nhanh (~1-1,2s)
      else if (isPlay && book) sf.postMessage("go movetime " + Math.round(350 + Math.random() * 250));   // đang theo sách: tính nhanh
      else if (cfg.depth > 0) sf.postMessage("go depth " + cfg.depth);
      else if (isPlay && cfg.tc === "max") { var ab = autoMoveBudgetMs(c); sf.postMessage(ab > 0 ? "go movetime " + ab : "go infinite"); }   // Auto Chess: theo thời gian ván đấu, 0 = không giới hạn
      else sf.postMessage("go movetime " + (isPlay ? Math.max(250, Math.round(cfg.think * speedMul())) : cfg.think));
      inSearch = true;
    }
  }
  // ---------- Antiban: đi yếu dưới Elo engine / cố ý sai / phá chuỗi thắng ----------
  var MIST_WIN_CP = 300, MIST_MIN_DROP = 25, MIST_MAX_DROP = 200;
  function mpvScore(l) {
    if (l.mate !== null && l.mate !== undefined) return l.mate > 0 ? 3000 : -3000;
    return (l.score === null || l.score === undefined) ? 0 : l.score;
  }
  // Elo bot thấp hơn mức thấp nhất của engine -> 0..1 (1 = Elo sàn)
  function weakFrac(elo) {
    var lo = uciEloMin;
    if (!(lo > ELO_FLOOR) || elo >= lo) return 0;
    return clampN((lo - elo) / (lo - ELO_FLOOR), 0, 1);
  }
  function mistakeWanted() {
    var n = Math.round(+cfg.mistakeMax) || 0;
    return n > 0 && mistakesMade < n && T.full >= 6;
  }
  // "" | "lose" | "draw": ván này có đang phá chuỗi thắng không (vài nước đầu vẫn đi bình thường cho tự nhiên)
  function saboActive() {
    if (!cfg.streakOn || !(cfg.streakMinOn || cfg.streakMaxOn) || !cfg.sabo) return "";
    if (cfg.sabo === "draw" && T.full >= 40) return "lose";   // hoà không ép được: kéo dài quá thì chuyển sang thua
    return cfg.sabo;
  }
  // ---------- Nhịp suy nghĩ theo thế cờ (cả ván thắng lẫn thua) ----------
  // Hệ số 0.35..2.2: nước hiển nhiên / khai cuộc đi nhanh; thế phức tạp, bị đe doạ, tàn cuộc nghĩ lâu; ván thua sắp sai lầm nghĩ lâu hơn.
  // Thời gian chờ nằm trong khoảng Độ trễ tự đi (tối thiểu - tối đa) mà bạn đã đặt.
  // Nhịp suy nghĩ có áp dụng cho ván này không: tắt / chỉ ván thua (đang phá chuỗi) / chỉ ván thắng (còn lại) / tất cả
  function balFor(losing) {
    var m = cfg.balMode;
    return m === "all" || (m === "lose" && !!losing) || (m === "win" && !losing);
  }
  function paceFor(losing) {
    var m = cfg.paceMode;
    return m === "all" || (m === "lose" && !!losing) || (m === "win" && !losing);
  }
  // Nhịp suy nghĩ theo thế cờ + theo đồng hồ (dùng cho mọi engine, kể cả Maia):
  //  - Nhanh: ăn lại quân, nước duy nhất/hơn hẳn, khai cuộc, thế thắng/thua đã rõ, sắp hết giờ.
  //  - Chậm: nhiều nước ngang nhau, thế cần tính (chỉ 1 nước giữ thế), bị đe doạ, tàn cuộc, còn nhiều giờ.
  //  - Thời gian chờ nằm trong khoảng Độ trễ tự đi (tối thiểu - tối đa) và không vượt một phần đồng hồ còn lại.
  var paceClk0 = 0;
  function paceClock() {
    var s = null; try { s = readMyClock(); } catch (e) {}
    if (s === null || s === undefined) return null;
    if (T.full <= 2 || s > paceClk0) paceClk0 = s;
    return s;
  }
  function paceFactor(j, c, now, m) {
    var f = 1, L = j && j.mpv, arr = [], k, pcs = 0, r, i, near = 0;
    if (L) for (k in L) if (L[k] && L[k].pv && L[k].pv[0]) arr.push(mpvScore(L[k]));
    arr.sort(function (a, b) { return b - a; });
    var e = arr.length ? arr[0] : scoreOf(j);
    var gap = arr.length > 1 ? arr[0] - arr[1] : null;
    for (k = 0; k < arr.length; k++) if (arr[0] - arr[k] <= 40) near++;
    var to = m ? m[2] : "";
    var tp = to ? now.g[8 - +to[1]][to.charCodeAt(0) - 97] : "";
    var recap = !!(tp && T.lastCap && T.lastCap === to);
    var hard = false, inOpen = T.full <= 10;                                       // inOpen: còn trong khai cuộc
    if (recap && (gap === null || gap >= 80)) f *= 0.4;                            // ăn lại quân: hiển nhiên
    else if (gap !== null && gap >= 300) f *= 0.5;                                 // một nước hơn hẳn: đi nhanh
    else if (gap !== null && gap >= 120 && e !== null && e !== undefined && Math.abs(e) < 300) { f *= inOpen ? 1.3 : 2.0; hard = true; }   // chỉ 1 nước giữ thế (thế bí): nghĩ lâu
    else if (gap !== null && gap < 40 && !inOpen) f *= near >= 3 ? 1.5 : 1.3;      // nhiều nước ngang nhau: cân nhắc (khai cuộc thì bỏ qua)
    if (e !== null && e !== undefined) {
      if (Math.abs(e) >= 700 && !hard) f *= 0.7;                                   // thế đã rõ thắng/thua: đi gọn
      else if (Math.abs(e) < 60 && !inOpen) f *= 1.15;                             // thế cân bằng
      if (!inOpen && !hard && gap !== null && gap >= 60 && e <= -120 && e > -500) { f *= 1.4; hard = true; }   // đang kém, ít nước tốt: thế bí, nghĩ chậm lại
    }
    if (T.full <= 4) f *= 0.35; else if (T.full <= 8) f *= 0.5; else if (T.full <= 12) f *= 0.7;   // khai cuộc: đẩy nhanh
    if (threat) f *= 1.5;                                                          // đang bị đe doạ
    for (r = 0; r < 8; r++) for (i = 0; i < 8; i++) if (now.g[r][i]) pcs++;
    if (pcs <= 10) f *= 1.2;                                                       // tàn cuộc
    if (j.thinkLong) f *= 1.7;                                                     // ván thua: sắp mắc sai lầm lớn thì nghĩ lâu
    var S = paceClock();
    if (S !== null) {
      var rt = S / Math.max(paceClk0, 1);
      if (S < 10) f *= 0.3; else if (S < 20) f *= 0.45; else if (S < 40) f *= 0.65;
      else if (S < 90 && rt < 0.5) f *= 0.85;
      else if (S > 240 && rt > 0.6) f *= 1.25; else if (S > 120 && rt > 0.6) f *= 1.1;   // còn nhiều giờ: được phép nghĩ lâu
    }
    f *= 0.88 + Math.random() * 0.24;
    return clampN(f, 0.2, 2.8);
  }
  function paceWait(j, c, now, dMin, dMax, m) {
    try {
      var f = paceFactor(j, c, now, m), t = clampN((f - 0.2) / (2.8 - 0.2), 0, 1);
      var lo = f < 0.45 ? dMin * 0.25 : f < 0.6 ? dMin * 0.4 : dMin;
      var w = lo + Math.pow(t, 1.15) * (dMax - lo);
      var S = null; try { S = readMyClock(); } catch (x) {}
      if (S !== null && S !== undefined) w = Math.min(w, Math.max(120, S * 1000 * (S < 20 ? 0.06 : S < 60 ? 0.09 : 0.12)));   // không dùng quá một phần đồng hồ còn lại
      return Math.round(w);
    } catch (e) { return Math.round(dMin + Math.random() * (dMax - dMin)); }
  }

  // Ván buộc thua/hoà: chơi như người bình thường nhưng Elo thấp hơn đối thủ.
  // Elo = Elo đối thủ - 100, rồi giảm thêm theo thế cờ: đối thủ thấp hơn 1 điểm (bot đang hơn 1 điểm) thì giảm
  // cfg.smartPerPawn Elo (cùng thanh với ván thường), tuyến tính. Bot không hơn thì không giảm thêm (và không tự tăng Elo để gỡ lại).
  function saboDrop() {
    var lead = clampN(saboEval, 0, 1000);
    var d = Math.round(lead * (+cfg.smartPerPawn || 0) / 100 / 10) * 10;
    if (d > saboDropMax) saboDropMax = d;   // ghi nhận mức giảm lớn nhất: Elo bot không bao giờ tăng lại trong ván buộc thua
    return saboDropMax;
  }
  function saboTargetElo() {
    smartSync();
    var opp = oppEloSeen || clampN(cfg.elo, ELO_FLOOR, 1500);
    return clampN(Math.round((opp - winOffset() - saboDrop() + smartManual) / 10) * 10, ELO_FLOOR, uciEloMax);
  }
  function saboTrack(j) {
    var e = scoreOf(j);
    if (e === null || e === undefined) return;
    saboEval = e;
  }
  // ---------- Sách khai cuộc (có học từ ván thắng của bạn) ----------
  // Mỗi dòng là một chuỗi nước UCI từ đầu ván. Bot đi theo sách khi đối thủ đi đúng dòng; ra khỏi sách thì engine tự đi.
  var BOOK_LINES = [
    "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8",
    "e2e4 e7e5 g1f3 b8c6 f1b5 g8f6 e1g1 f6e4 d2d4 e4d6 b5c6 d7c6 d4e5 d6f5 d1d8 e8d8",
    "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d3 d7d6 e1g1 e8g8 f1e1 a7a6 c4b3 c5a7",
    "e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 d2d3 f8c5 c2c3 d7d6 e1g1 a7a6 c4b3 e8g8 b1d2 c5a7",
    "e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f3d4 g8f6 d4c6 b7c6 e4e5 d8e7 d1e2 f6d5 c2c4 c8a6",
    "e2e4 e7e5 g1f3 b8c6 b1c3 g8f6 f1b5 f8b4 e1g1 e8g8 d2d3 d7d6 c1g5 b4c3 b2c3 d8e7",
    "e2e4 e7e5 g1f3 g8f6 f3e5 d7d6 e5f3 f6e4 d2d4 d6d5 f1d3 f8e7 e1g1 b8c6 f1e1 c8g4",
    "e2e4 e7e5 g1f3 g8f6 d2d4 f6e4 f1d3 d7d5 f3e5 b8d7 e5d7 c8d7 e1g1 f8d6 c2c4 c7c6",
    "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6 c1e3 e7e5 d4b3 c8e6 f2f3 f8e7",
    "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 g7g6 c1e3 f8g7 f2f3 e8g8 d1d2 b8c6",
    "e2e4 c7c5 g1f3 b8c6 d2d4 c5d4 f3d4 g7g6 b1c3 f8g7 c1e3 g8f6 f1c4 e8g8 c4b3 c6a5",
    "e2e4 c7c5 g1f3 e7e6 d2d4 c5d4 f3d4 b8c6 b1c3 d8c7 c1e3 a7a6 f1e2 g8f6 e1g1 f8b4",
    "e2e4 c7c5 g1f3 e7e6 d2d4 c5d4 f3d4 a7a6 f1d3 f8c5 d4b3 c5a7 d1e2 b8c6 b1c3 g8e7",
    "e2e4 c7c5 b1c3 b8c6 g2g3 g7g6 f1g2 f8g7 d2d3 d7d6 c1e3 e7e6 d1d2 g8e7 g1e2 e8g8",
    "e2e4 e7e6 d2d4 d7d5 b1c3 g8f6 c1g5 f8e7 e4e5 f6d7 g5e7 d8e7 f2f4 e8g8 g1f3 c7c5",
    "e2e4 e7e6 d2d4 d7d5 b1d2 g8f6 e4e5 f6d7 f1d3 c7c5 c2c3 b8c6 g1e2 c5d4 c3d4 f7f6",
    "e2e4 e7e6 d2d4 d7d5 b1c3 f8b4 e4e5 c7c5 a2a3 b4c3 b2c3 g8e7 d1g4 d8c7 g4g7 h8g8",
    "e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 c8f5 e4g3 f5g6 h2h4 h7h6 g1f3 b8d7 h4h5 g6h7 f1d3 h7d3 d1d3 e7e6",
    "e2e4 c7c6 d2d4 d7d5 e4e5 c8f5 g1f3 e7e6 f1e2 c6c5 c1e3 b8d7 e1g1 g8e7 c2c3 e7c6",
    "e2e4 d7d5 e4d5 d8d5 b1c3 d5a5 d2d4 g8f6 g1f3 c7c6 f1c4 c8f5 c1d2 e7e6 d1e2 f8b4",
    "e2e4 d7d6 d2d4 g8f6 b1c3 g7g6 f2f4 f8g7 g1f3 e8g8 f1d3 b8a6 e1g1 c7c5 d4d5 c8g4",
    "e2e4 g7g6 d2d4 f8g7 b1c3 d7d6 f2f4 g8f6 g1f3 e8g8 f1d3 b8a6 e1g1 c7c5 d4d5 c8g4",
    "e2e4 g8f6 e4e5 f6d5 d2d4 d7d6 g1f3 c8g4 f1e2 e7e6 e1g1 f8e7 h2h3 g4h5 c2c4 d5b6",
    "d2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c1g5 f8e7 e2e3 e8g8 g1f3 h7h6 g5h4 b7b6 c4d5 f6d5",
    "d2d4 d7d5 c2c4 e7e6 b1c3 c7c6 g1f3 g8f6 e2e3 b8d7 f1d3 d5c4 d3c4 b7b5 c4d3 a7a6",
    "d2d4 d7d5 c2c4 c7c6 g1f3 g8f6 b1c3 d5c4 a2a4 c8f5 e2e3 e7e6 f1c4 f8b4 e1g1 b8d7",
    "d2d4 d7d5 c2c4 d5c4 g1f3 g8f6 e2e3 e7e6 f1c4 c7c5 e1g1 a7a6 d1e2 b7b5 c4b3 c8b7",
    "d2d4 d7d5 g1f3 g8f6 c1f4 e7e6 e2e3 c7c5 c2c3 b8c6 b1d2 f8d6 f4g3 e8g8 f1d3 b7b6",
    "d2d4 g8f6 c2c4 e7e6 b1c3 f8b4 e2e3 e8g8 f1d3 d7d5 g1f3 c7c5 e1g1 b8c6 a2a3 b4c3 b2c3 d5c4 d3c4 d8c7",
    "d2d4 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6 g1f3 e8g8 f1e2 e7e5 e1g1 b8c6 d4d5 c6e7",
    "d2d4 g8f6 c2c4 g7g6 b1c3 d7d5 c4d5 f6d5 e2e4 d5c3 b2c3 f8g7 g1f3 c7c5 c1e3 d8a5",
    "d2d4 g8f6 c2c4 e7e6 g1f3 b7b6 g2g3 c8b7 f1g2 f8e7 e1g1 e8g8 b1c3 f6e4 d1c2 e4c3",
    "d2d4 g8f6 g1f3 e7e6 c1f4 c7c5 e2e3 b8c6 b1d2 c5d4 e3d4 f8d6 f4g3 e8g8 c2c3 b7b6",
    "d2d4 g8f6 g1f3 g7g6 c1f4 f8g7 e2e3 d7d6 h2h3 e8g8 f1e2 b8d7 e1g1 f6h5 f4h2 e7e5",
    "c2c4 e7e5 b1c3 g8f6 g1f3 b8c6 g2g3 d7d5 c4d5 f6d5 f1g2 d5b6 e1g1 f8e7 a2a3 e8g8",
    "c2c4 c7c5 g1f3 g8f6 b1c3 b8c6 g2g3 g7g6 f1g2 f8g7 e1g1 e8g8 d2d3 d7d6 a2a3 a8b8",
    "c2c4 g8f6 b1c3 e7e6 e2e4 d7d5 e4e5 d5d4 e5f6 d4c3 b2c3 d8f6 d2d4 b8c6 g1f3 f8e7",
    "g1f3 d7d5 g2g3 g8f6 f1g2 e7e6 e1g1 f8e7 d2d3 e8g8 b1d2 c7c5 e2e4 b8c6 f1e1 b7b5",
    "g1f3 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6 d2d4 e8g8 f1e2 e7e5 e1g1 b8c6 d4d5 c6e7",
    "g1f3 g8f6 g2g3 g7g6 f1g2 f8g7 e1g1 e8g8 d2d3 d7d6 e2e4 c7c5 b1d2 b8c6 f1e1 a8b8"
  ];
  function bookDepthPlies() { return Math.max(1, Math.min(12, Math.round(+cfg.bookDepth) || 8)) * 2; }
  function bookTrie() {
    var t = {}, depth = bookDepthPlies();
    function add(line, w) {
      var mv = String(line).split(" "), i, key = "";
      for (i = 0; i < mv.length && i < depth; i++) {
        if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(mv[i])) break;
        if (!t[key]) t[key] = {};
        t[key][mv[i]] = (t[key][mv[i]] || 0) + w;
        key = key ? key + " " + mv[i] : mv[i];
      }
    }
    BOOK_LINES.forEach(function (l) { add(l, 1); });
    if (cfg.bookLearn) { try { gamesLoad().forEach(function (g) { if (g && g.res === "win" && g.mv) add(g.mv, 3); }); } catch (e) {} }   // học: ván đã thắng được ưu tiên lặp lại
    return t;
  }
  // Các ván cũ với đúng đối thủ này (theo tên; không đọc được tên thì dùng mọi ván), mới nhất trước
  function bookProfile() {
    var nm = ""; try { nm = readOppName() || ""; } catch (e) {}
    try { return gamesSorted(gamesLoad()).filter(function (g) { return g && g.mv && g.res && (!nm || g.oppName === nm); }).slice(0, 40); } catch (e) { return []; }
  }
  // Biến tấu theo cách đối thủ này hay khai cuộc: w = trọng số gốc của nước `seq` (chuỗi nước tính cả nước của mình)
  function bookAdaptWeight(w, seq, prof, trie) {
    var seen = 0, win = 0, lose = 0, recent = 0, nx = {}, nxTot = 0, top = "", k;
    prof.forEach(function (g, gi) {
      var mv = g.mv;
      if (mv.indexOf(seq) !== 0 || (mv.length > seq.length && mv.charAt(seq.length) !== " ")) return;
      seen++; if (g.res === "win") win++; else if (g.res === "lose") lose++;
      if (gi < 3) recent++;
      var nxt = mv.slice(seq.length + 1).split(" ")[0];
      if (nxt) { nx[nxt] = (nx[nxt] || 0) + 1; nxTot++; }
    });
    if (!seen) return w;
    w *= clampN(1 + 0.5 * win - 0.4 * lose, 0.3, 2.5);   // nước từng thắng thì chuộng, từng thua thì tránh
    if (recent) w *= Math.pow(0.65, recent);              // biến tấu: không lặp y hệt các ván gần đây
    if (nxTot) {
      for (k in nx) if (!top || nx[k] > nx[top]) top = k;
      w *= (trie[seq] && trie[seq][top]) ? 1.5 : 0.75;    // đối thủ hay đáp thế này: ưu tiên nước mà sách còn đi tiếp được
    }
    return w;
  }
  function bookMove(c) {
    if (!cfg.bookOn || !T.fromStart || T.broken) return "";
    if (T.moves.length >= bookDepthPlies() || (T.moves.length % 2 === 0) !== !!c.white) return "";
    var trie = bookTrie(), key = T.moves.join(" "), node = trie[key];
    if (!node) return "";
    var prof = cfg.bookAdapt ? bookProfile() : [], ws = {}, k, tot = 0, r;
    for (k in node) { ws[k] = prof.length ? bookAdaptWeight(node[k], key ? key + " " + k : k, prof, trie) : node[k]; tot += ws[k]; }
    r = Math.random() * tot;
    for (k in ws) { r -= ws[k]; if (r <= 0) return k; }
    return "";
  }
  // ---------- Giữ thế trận cân bằng ----------
  // Bot hơn quá BAL_HI thì chọn nước kém nhẹ (không hại, không bỏ chiếu hết đã thấy) để kéo thế cờ về quanh cân bằng; bị ép thì đi như thường.
  var BAL_HI = 150, BAL_LO = -80, BAL_TARGET = 50, BAL_MAX_DROP = 300;
  function balancePick(cands, top, engUci) {
    if (top.mate !== null && top.mate > 0) return null;
    var eng = null, i;
    for (i = 0; i < cands.length; i++) if (cands[i].uci === engUci) eng = cands[i];
    var cur = eng || top;
    if (cur.s <= BAL_HI) return null;               // đã cân bằng (hoặc đang bị ép): đi như thường
    if (Math.random() > 0.8) return null;           // không chỉnh mọi nước cho tự nhiên
    var pool = cands.filter(function (x) { return x.mate === null && x.s >= BAL_LO && x.s >= top.s - BAL_MAX_DROP && x.s < cur.s; });
    if (!pool.length) return null;
    var pick = pool[0];
    for (i = 1; i < pool.length; i++) if (Math.abs(pool[i].s - BAL_TARGET) < Math.abs(pick.s - BAL_TARGET)) pick = pool[i];
    return { uci: pick.uci, note: "giữ thế cân bằng: nhường " + ((cur.s - pick.s) / 100).toFixed(1) + " điểm (còn " + (pick.s / 100).toFixed(1) + ")" };
  }
  function specialPick(j, c, now, engUci) {
    if (j && j.book) return { uci: j.book, note: "khai cuộc theo sách: " + j.book };
    var L = j && j.mpv;
    if (!L) return null;
    var mine = c.white ? /[PNBRQK]/ : /[pnbrqk]/, cands = [], seen = {}, k, maxD = 0;
    for (k in L) if (L[k] && L[k].depth > maxD) maxD = L[k].depth;
    for (k in L) {
      var l = L[k];
      if (!l || !l.pv || !l.pv[0] || l.depth < maxD - 2) continue;
      var u = l.pv[0];
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u) || seen[u]) continue;
      var pcs = now.g[8 - +u[1]][u.charCodeAt(0) - 97];
      if (!pcs || !mine.test(pcs)) continue;
      seen[u] = 1;
      cands.push({ uci: u, s: mpvScore(l), mate: (l.mate === undefined ? null : l.mate) });
    }
    if (cands.length < 2) return null;
    cands.sort(function (a, b) { return b.s - a.s; });
    var top = cands[0], pool, pick = null, i;
    if (j.al) { var alp = alPick(j, cands); if (alp) return alp; }   // Chơi thông minh kiểu Allie: chọn nước bằng xác suất

    // Antiban: thỉnh thoảng chọn nước hơi kém như người, phá chuỗi nước hoàn hảo.
    if (cfg.abOn && cfg.abQuality && AB && !j.al && !j.weak && !j.sabo && !j.book && !j.losing && !j.wantMist && !j.bal && !isPuz()) {
      var qi = abSession().qualityPick(cands, j.useElo || cfg.elo, { protectWin: true });
      if (qi > 0) {
        return { uci: cands[qi].uci, note: "antiban: nước hơi kém như người (-" + ((top.s - cands[qi].s) / 100).toFixed(1) + " điểm)" };
      }
    }

    if (j.wantMist) {
      if (top.mate !== null || top.s < MIST_WIN_CP) return null;   // chỉ khi đang thắng thế và không có chiếu hết cưỡng bức
      if (Math.random() > 0.35) return null;                       // rải đều các lần sai trong ván
      var want = MIST_MIN_DROP + Math.random() * (MIST_MAX_DROP - MIST_MIN_DROP);
      pool = cands.filter(function (x) {
        var d = top.s - x.s;
        return x.mate === null && d >= MIST_MIN_DROP && d <= MIST_MAX_DROP && x.s > -MIST_WIN_CP + 150;   // đối thủ không vào thế thắng
      });
      if (!pool.length) return null;
      pick = pool[0];
      for (i = 1; i < pool.length; i++) if (Math.abs((top.s - pool[i].s) - want) < Math.abs((top.s - pick.s) - want)) pick = pool[i];
      mistakesMade++;
      return { uci: pick.uci, note: "cố ý đi sai (" + mistakesMade + "/" + (Math.round(+cfg.mistakeMax) || 0) + "): kém nước tốt nhất " + ((top.s - pick.s) / 100).toFixed(1) + " điểm" };
    }

    if (j.bal && !j.losing) {
      var bp = balancePick(cands, top, engUci);
      if (bp) return bp;
    }
    var weakUci = null;
    if (j.weak > 0 && Math.random() < Math.min(0.92, Math.pow(j.weak, 0.75))) {
      // chỉ chọn nước kém "vừa phải" như người chơi yếu (không hy sinh bừa, không để bị chiếu hết ngay)
      var cap = 150 + 450 * j.weak;
      pool = cands.filter(function (x) {
        return x.uci !== engUci && top.s - x.s <= cap && !(x.mate !== null && x.mate < 0);
      });
      if (pool.length) {
        var tw = 0, ws = pool.map(function (x) { var w = 1 / (1 + (top.s - x.s) / 100); tw += w; return w; }), r = Math.random() * tw;
        pick = pool[pool.length - 1];
        for (i = 0; i < pool.length; i++) { r -= ws[i]; if (r <= 0) { pick = pool[i]; break; } }
        weakUci = pick.uci;
      }
    }
    if (j.losing) return saboGuard(cands, top, weakUci || engUci, engUci, j, c, now);
    if (weakUci) return { uci: weakUci, note: "Elo thấp: đi nước kém" };
    return null;
  }

  // ---------- Ván thua căng thẳng ----------
  // Ván buộc thua không còn "yếu dần rồi sụp": bot giữ thế cờ sát nút, không tự sát, rồi mắc sai lầm lớn ở giai đoạn cuối.
  // Mỗi ván một kiểu (bền bỉ / gỡ gạc / tàn cuộc). Đối thủ yếu không tận dụng thì sai lầm lớn dần theo thời gian.
  var saboPlan = null, saboState = "";
  function saboNewPlan() {
    var L = Math.max(10, Math.min(60, Math.round(+cfg.saboLate) || 28)), r = Math.random(), p;
    if (r < 0.4) p = { style: "bền bỉ", late: L - 3 + Math.floor(Math.random() * 10), w0: 0, w1: 0, end: false };
    else if (r < 0.75) p = { style: "gỡ gạc", late: L - 4 + Math.floor(Math.random() * 5), w0: 12, w1: 20, end: false };   // bot hơn thế một lúc rồi bị lật
    else p = { style: "tàn cuộc", late: L + 8 + Math.floor(Math.random() * 7), w0: 0, w1: 0, end: true };
    p.late = Math.max(8, p.late);
    return p;
  }
  function showTension() {
    var t = "";
    if (cfg.sabo && saboPlan) t = "Độ căng ván thua: " + (saboState || "đang giữ thế") + " · kiểu: " + saboPlan.style + " · sai lầm lớn từ nước ~" + saboPlan.late;
    else if (cfg.sabo) t = "Ván này buộc thua: đang chờ nước đầu";
    tensionInfo.style.display = t ? "" : "none";
    if (tensionInfo.textContent !== t) tensionInfo.textContent = t;
  }
  syncs.push(showTension);
  showTension();
  function saboGuard(cands, top, baseUci, engUci, j, c, now) {
    var plan = saboPlan || (saboPlan = saboNewPlan()), mv = T.full, e = top.s, i, r, pcs = 0;
    for (r = 0; r < 8; r++) for (i = 0; i < 8; i++) if (now.g[r][i]) pcs++;
    var base = top;
    for (i = 0; i < cands.length; i++) if (cands[i].uci === baseUci) base = cands[i];
    var noMateAgainst = function (x) { return x.mate === null || x.mate > 0; };
    var lowest = function (a) { var b = a[0], k; for (k = 1; k < a.length; k++) if (a[k].s < b.s) b = a[k]; return b; };
    var highest = function (a) { var b = a[0], k; for (k = 1; k < a.length; k++) if (a[k].s > b.s) b = a[k]; return b; };
    var closest = function (a, v, f) { var b = a[0], k; for (k = 1; k < a.length; k++) if (Math.abs(f(a[k]) - v) < Math.abs(f(b) - v)) b = a[k]; return b; };
    var pick = base, pool, state = "cân bằng";
    if (j.losing === "draw") {
      // hướng hoà: giữ thế cờ quanh 0
      pool = cands.filter(function (x) { return Math.abs(x.s) <= 120 && noMateAgainst(x); });
      if (!pool.some(function (x) { return x.uci === base.uci; })) {
        if (!pool.length) pool = cands.filter(function (x) { return x.s >= top.s - 250 && noMateAgainst(x); });
        pick = pool.length ? closest(pool, 0, function (x) { return x.s; }) : top;
      }
      state = "giữ thế hoà";
    } else {
      var late = mv >= plan.late || (plan.end && pcs <= 10 && mv >= (Math.round(+cfg.saboLate) || 28) - 5);
      if (!late) {
        // trước giai đoạn quyết định: không tự sát (mỗi nước kém tối đa 1,5 điểm), không để thua sớm (sàn -2,5 điểm)
        var allowed = cands.filter(function (x) { return noMateAgainst(x) && x.s >= top.s - 150 && x.s >= -250; });
        if (!allowed.length) allowed = cands.filter(function (x) { return noMateAgainst(x) && x.s >= top.s - 40; });
        if (!allowed.length) allowed = [top];
        var inWin = !j.bal && plan.w1 > 0 && mv >= plan.w0 && mv <= plan.w1, upper = inWin ? 450 : (j.bal ? BAL_HI : 200);   // giữ cân bằng: không để bot hơn quá 1,5 điểm
        var ok = allowed.some(function (x) { return x.uci === base.uci; });
        if (inWin) { pick = highest(allowed); state = "đang hơn thế (sắp bị lật)"; }          // gỡ gạc: để bot hơn một lúc
        else if (base.s > upper) { pick = lowest(allowed); state = "đang hơn quá, nhường lại"; }  // sát nút: hơn quá thì nhường
        else if (!ok) pick = closest(allowed, base.s, function (x) { return x.s; });
        else if (base.s < -150 && top.s > -150) { pick = highest(allowed); state = "đang bị ép, giữ thế"; }
        else pick = base;
        if (state === "cân bằng" && e < -100) state = "đang bị ép";
      } else {
        // giai đoạn quyết định: một sai lầm lớn, lớn dần nếu đối thủ chưa tận dụng
        var k = mv - plan.late;
        if (e > -300) {
          var cap2 = Math.min(1600, 250 + 150 * Math.floor(Math.max(0, k) / 6)), want = cap2 * (0.6 + 0.4 * Math.random());
          pool = cands.filter(function (x) { return x.s <= top.s - 200 && x.s >= top.s - cap2 && (noMateAgainst(x) || cap2 >= 1200); });
          if (pool.length && (k >= 3 || Math.random() < 0.7)) {
            pick = closest(pool, want, function (x) { return top.s - x.s; });
            j.thinkLong = true; state = "sai lầm lớn";
          } else { pick = base; state = "chuẩn bị sai lầm lớn"; j.thinkLong = true; }
        } else { pick = base; state = "đang thua thế"; }
      }
    }
    saboState = state;
    showTension();
    if (!pick || pick.uci === engUci) return null;
    return { uci: pick.uci, note: "ván thua: " + state };
  }

  // ---------- Bố đếch nhịn nữa / Gia tốc tư duy ----------
  // Đồng hồ của bạn (phía dưới bàn cờ), tính bằng giây; ván không có đồng hồ thì trả về null
  var clockEl = null;
  function parseClock(t) {
    var m = /(\d+):(\d{2})(?::(\d{2}))?/.exec(String(t || "").replace(/\s+/g, ""));
    if (!m) return null;
    return m[3] !== undefined ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
  }
  function readMyClock() {
    var c = document.querySelector(".clock-bottom") || document.querySelector("[class*='clock-bottom']") || document.querySelector("[data-cy*='clock-bottom']");
    if (!c) { var bl = document.querySelector(".board-layout-bottom"); if (bl) c = bl.querySelector("[class*='clock']"); }
    var v = c ? parseClock(c.textContent) : null;
    if (v !== null) { clockEl = c; return v; }
    // dự phòng: quét mọi phần tử giống đồng hồ (chỉ chứa mm:ss), lấy cái nằm thấp nhất = đồng hồ của bạn
    if (clockEl && clockEl.isConnected && clockEl.getClientRects().length) { v = parseClock(clockEl.textContent); if (v !== null) return v; }
    var best = null, bb = -1;
    [].slice.call(document.querySelectorAll("[class*='clock'], [class*='timer'], [data-cy*='clock']")).forEach(function (x) {
      if (host.contains(x) || !x.getClientRects().length) return;
      var t = String(x.textContent || "").replace(/\s+/g, "");
      if (!/^\d{1,2}:\d{2}(:\d{2})?(\.\d)?$/.test(t)) return;
      var r = x.getBoundingClientRect();
      if (r.bottom > bb) { bb = r.bottom; best = x; }
    });
    if (best) { clockEl = best; return parseClock(best.textContent); }
    return null;
  }
  // Không đọc được đồng hồ (chế độ Thông minh): tạm giả định ván 1 phút rồi trừ thời gian bot đã dùng để chọn nước
  var TC_ASSUME = 60, tcSpent = 0, tcSpentTurn = 0;
  function clockForTc() {
    var s = readMyClock();
    if (s !== null) return s;
    if (cfg.tc === "smart" && T.full > 1) return Math.max(3, TC_ASSUME - tcSpent / 1000);
    return null;
  }
  function rageObserve(j) {
    if (!cfg.rageOn || rageLatched) return;
    var e = scoreOf(j);
    if (e === null || e === undefined) return;
    var need = Math.max(1, +cfg.rageLead || 4) * 100;
    if (Math.abs(e) >= need) rageLeadN++; else if (Math.abs(e) < need / 2) rageLeadN = 0;   // một bên (ta hoặc địch) hơn rõ mà ván vẫn chưa kết thúc
  }
  function rageActive() {
    if (!cfg.rageOn) return "";
    if (saboActive()) return "";   // ván buộc thua: không bao giờ nâng Elo tối đa
    if (rageLatched) return rageLatched;
    var s = null, cs = [];
    if (+cfg.rageSec > 0) { s = clockForTc(); cs.push({ and: !!cfg.rageSecAnd, ok: s !== null && s <= +cfg.rageSec,
      why: "sắp hết giờ (còn " + (s === null ? "?" : Math.floor(s / 60) + ":" + ("0" + Math.floor(s % 60)).slice(-2)) + ")" }); }
    if (+cfg.rageMoves > 0) cs.push({ and: !!cfg.rageMovesAnd, ok: T.full >= +cfg.rageMoves, why: "đã tới nước " + T.full });
    if (+cfg.rageWeakN > 0) cs.push({ and: !!cfg.rageWeakAnd, ok: rageLeadN >= +cfg.rageWeakN || (smartN >= 4 && smartAcpl !== null && smartAcpl >= 140), why: "dẫn trước mà chưa kết thúc được ván" });
    var ands = cs.filter(function (x) { return x.and; }), ors = cs.filter(function (x) { return !x.and; }), why = "";
    if (ands.length && ands.every(function (x) { return x.ok; })) why = ands.map(function (x) { return x.why; }).join(" và ");   // "và": đủ hết cùng lúc
    if (!why) { var hit = ors.filter(function (x) { return x.ok; }); if (hit.length) why = hit.map(function (x) { return x.why; }).join(" hoặc "); }   // "hoặc": một trong các điều kiện
    if (why) { rageLatched = why; showRage(); status("😡 bố đếch nhịn nữa: " + why + " → Elo tối đa, đi nhanh hơn"); }
    return rageLatched;
  }
  function rageReset() { rageLatched = ""; rageLeadN = 0; showRage(); }
  // Hệ số tốc độ (<= 1) nhân vào thời gian tính và độ trễ: nổi điên = 0,4; gia tốc = giảm dần theo đồng hồ còn lại (>= 0,3)
  function speedMul() {
    var m = 1;
    try {
      if (rageActive()) m = 0.4;
      if (cfg.accelOn) {
        var t = clockForTc(), A = +cfg.accelSec || 90;
        if (t !== null && t < A) { var lo = A * 0.17; m = Math.min(m, 0.3 + 0.7 * clampN((t - lo) / (A - lo), 0, 1)); }
      }
    } catch (e) {}
    return m;
  }

  // ---------- Giả lập tư duy ----------
  function simReset() { simSel = ""; simSelPlace = ""; simPend = ""; simClicks = 0; alPreSel = false; }
  function simFire(board, t, p) {
    var o = { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
    var stack = document.elementsFromPoint ? document.elementsFromPoint(p.x, p.y) : [document.elementFromPoint(p.x, p.y)];
    var target = null, i;
    for (i = 0; i < stack.length; i++) { var n = stack[i]; if (n && n !== host && n !== ovEl && !host.contains(n)) { target = n; break; } }
    if (!target) target = board;
    target.dispatchEvent(new PointerEvent(t.replace("mouse", "pointer"), o));
    target.dispatchEvent(new MouseEvent(t, o));
  }
  // ---------- 12.1: chuột người (antiban.js) ----------
  var abCursor = null, abMoveRaf = 0, abPreGate = null;
  function simMove(board, x, y) {
    var o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
    var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
    var target = null, i;
    for (i = 0; i < stack.length; i++) { var n = stack[i]; if (n && n !== host && n !== ovEl && !host.contains(n)) { target = n; break; } }
    if (!target) target = board;
    try { target.dispatchEvent(new PointerEvent("pointermove", o)); } catch (e) {}
    try { target.dispatchEvent(new MouseEvent("mousemove", o)); } catch (e) {}
    abCursor = { x: x, y: y };
  }
  function abGlideTo(board, x, y, done) {
    done = done || function () {};
    if (!(cfg.abOn && cfg.abMouse && AB && AB.glide && board)) { abCursor = { x: x, y: y }; done(); return; }
    var r = board.getBoundingClientRect();
    var from = abCursor || { x: r.left + r.width * (0.2 + Math.random() * 0.6), y: r.top + r.height * (0.75 + Math.random() * 0.2) };
    var g = AB.glide(from.x, from.y, x, y, { slow: Math.random() < 0.18 });
    var t0 = performance.now(), i = 0, stop = false;
    function step() {
      abMoveRaf = 0;
      if (stop) return;
      if (!board.isConnected) { stop = true; done(); return; }
      var el = performance.now() - t0;
      while (i < g.pts.length && g.pts[i].t <= el) { var p = g.pts[i++]; simMove(board, p.x, p.y); }
      if (i < g.pts.length) abMoveRaf = requestAnimationFrame(step);
      else { abCursor = { x: x, y: y }; done(); }
    }
    if (abMoveRaf) { cancelAnimationFrame(abMoveRaf); abMoveRaf = 0; }
    abMoveRaf = requestAnimationFrame(step);
  }
  function abClickAt(board, x, y, done) {
    done = done || function () {};
    abGlideTo(board, x, y, function () {
      var t = (AB && AB.clickTiming) ? AB.clickTiming() : { hover: 60, press: 80 };
      setTimeout(safe(function () {
        if (!board.isConnected) return done();
        simFire(board, "mousedown", { x: x, y: y });
        setTimeout(safe(function () { simFire(board, "mouseup", { x: x, y: y }); done(); }), t.press);
      }), t.hover);
    });
  }
  function simThink() {
    // 12.1: khi lớp chuột người bật, nó tự lo chọn quân + di chuyển; tắt mô phỏng cũ để không bấm trùng.
    if (cfg.abOn && cfg.abMouse) { simPend = ""; return; }
    if (!cfg.thinkSim || cfg.paused || cfg.mode === "study" || !cur || cur.action !== "play") { simPend = ""; return; }
    var tgt = null;
    if (playTimer && best && bestKey === cur.key) tgt = best.from;                                  // đã chốt, đang chờ độ trễ
    else if (job && !job.cancel && job.kind === "best" && thinkMove) tgt = thinkMove.from;          // đang nghĩ
    if (!tgt) { simPend = ""; return; }
    var board = getBoard(); if (!board) return;
    var now = Date.now();
    if (simKey !== cur.key) { simKey = cur.key; simReset(); }
    if (tgt === simSel) { simPend = ""; return; }
    if (simPend !== tgt) { simPend = tgt; simPendAt = now; simNeed = simSel ? 500 + Math.random() * 700 : 250 + Math.random() * 450; return; }   // đổi ý liên tục: phải giữ ý đủ lâu, đổi quân thì trễ hơn
    if (now - simPendAt < simNeed || (simSel && now - simLastClick < 700) || simClicks >= 4) return;
    var b = readBoard(board);
    if (b.place !== cur.place) return;
    var pc = b.g[8 - +tgt[1]][tgt.charCodeAt(0) - 97];
    if (!pc || !(cur.white ? /[PNBRQK]/ : /[pnbrqk]/).test(pc)) return;
    var white = isWhite(board), r = board.getBoundingClientRect(), s = r.width / 8;
    var f = tgt.charCodeAt(0) - 97, k = +tgt[1] - 1, jit = cfg.humanClick ? s * 0.18 : 0;   // lệch tối đa 0,18 ô: luôn nằm trong ô của quân đó
    var p = { x: r.left + (white ? f : 7 - f) * s + s / 2 + (Math.random() * 2 - 1) * jit, y: r.top + (white ? 7 - k : k) * s + s / 2 + (Math.random() * 2 - 1) * jit };
    simFire(board, "mousedown", p); simFire(board, "mouseup", p);
    simSel = tgt; simSelPlace = cur.place; simLastClick = now; simClicks++; simPend = "";
  }

  function cancelPlayTimer() {
    if (playTimer) { clearTimeout(playTimer); playTimer = 0; }
  }
  function stopJob() {
    cancelPlayTimer();
    if (job && !job.cancel) { job.cancel = true; cancelAt = Date.now(); if (sf) sf.postMessage("stop"); }
  }
  function clearAll() { stopJob(); best = null; threat = null; thinkMove = null; studyThreat = null; if (choice) closeChoice(); draw(); }

  // ---------- Giải thích nước đi cho Chế độ học ----------
  var STUDY_NAME = { p: "Tốt", n: "Mã", b: "Tượng", r: "Xe", q: "Hậu", k: "Vua" };
  var STUDY_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
  var STUDY_KNIGHT = [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
  var STUDY_DIRS = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];

  function isOwnPiece(ch, white) {
    return !!ch && (white ? ch === ch.toUpperCase() : ch === ch.toLowerCase());
  }
  function parseUciMove(uci) {
    var m = String(uci || "").match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)/);
    if (!m) return null;
    return {
      fromSq: m[1], toSq: m[2], promo: m[3] || "",
      fr: 8 - +m[1][1], fc: m[1].charCodeAt(0) - 97,
      tr: 8 - +m[2][1], tc: m[2].charCodeAt(0) - 97
    };
  }
  function applyStudyMove(g, uci, white) {
    var u = parseUciMove(uci);
    if (!u) return null;
    var moved = g[u.fr][u.fc];
    if (!moved || !isOwnPiece(moved, white)) return null;
    var ng = cloneGrid(g), cap = ng[u.tr][u.tc], isEp = false, castle = "";
    if (moved.toLowerCase() === "p" && u.fc !== u.tc && !cap) {
      var epCap = ng[u.fr][u.tc];
      if (epCap && epCap.toLowerCase() === "p" && !isOwnPiece(epCap, white)) {
        isEp = true; cap = epCap; ng[u.fr][u.tc] = "";
      }
    }
    if (moved.toLowerCase() === "k" && Math.abs(u.tc - u.fc) === 2) {
      castle = u.tc > u.fc ? "K" : "Q";
      var rFrom = u.tc > u.fc ? 7 : 0, rTo = u.tc > u.fc ? 5 : 3;
      if (ng[u.fr][rFrom] && ng[u.fr][rFrom].toLowerCase() === "r") {
        ng[u.fr][rTo] = ng[u.fr][rFrom]; ng[u.fr][rFrom] = "";
      }
    }
    ng[u.fr][u.fc] = "";
    ng[u.tr][u.tc] = u.promo ? (white ? u.promo.toUpperCase() : u.promo.toLowerCase()) : moved;
    return { g: ng, u: u, moved: moved, landed: ng[u.tr][u.tc], cap: cap, isEp: isEp, castle: castle, promo: u.promo };
  }
  function attackersOf(g, tr, tc, byWhite) {
    var out = [], i, r, c, x, lx;
    var pr = byWhite ? tr + 1 : tr - 1;
    if (pr >= 0 && pr < 8) {
      for (i = -1; i <= 1; i += 2) {
        c = tc + i;
        if (c >= 0 && c < 8 && g[pr][c] === (byWhite ? "P" : "p"))
          out.push({ r: pr, c: c, sq: sqName(pr, c), p: g[pr][c], low: "p", val: 1 });
      }
    }
    for (i = 0; i < STUDY_KNIGHT.length; i++) {
      r = tr + STUDY_KNIGHT[i][0]; c = tc + STUDY_KNIGHT[i][1];
      if (r >= 0 && r < 8 && c >= 0 && c < 8 && g[r][c] === (byWhite ? "N" : "n"))
        out.push({ r: r, c: c, sq: sqName(r, c), p: g[r][c], low: "n", val: 3 });
    }
    for (i = 0; i < STUDY_DIRS.length; i++) {
      var dr = STUDY_DIRS[i][0], dc = STUDY_DIRS[i][1], diag = dr !== 0 && dc !== 0;
      r = tr + dr; c = tc + dc;
      if (r >= 0 && r < 8 && c >= 0 && c < 8 && g[r][c] === (byWhite ? "K" : "k"))
        out.push({ r: r, c: c, sq: sqName(r, c), p: g[r][c], low: "k", val: 100 });
      while (r >= 0 && r < 8 && c >= 0 && c < 8) {
        x = g[r][c];
        if (x) {
          lx = x.toLowerCase();
          if (isOwnPiece(x, byWhite) && (lx === "q" || (diag ? lx === "b" : lx === "r")))
            out.push({ r: r, c: c, sq: sqName(r, c), p: x, low: lx, val: STUDY_VAL[lx] });
          break;
        }
        r += dr; c += dc;
      }
    }
    return out;
  }
  function minAttVal(list) {
    var m = Infinity, i;
    for (i = 0; i < list.length; i++) if (list[i].val < m) m = list[i].val;
    return m;
  }
  function isThreatened(g, r, c, ownerWhite) {
    var p = g[r][c];
    if (!p) return false;
    var att = attackersOf(g, r, c, !ownerWhite);
    if (!att.length) return false;
    var def = attackersOf(g, r, c, ownerWhite);
    var myV = STUDY_VAL[p.toLowerCase()] || 0;
    return def.length === 0 || minAttVal(att) < myV;
  }
  function directTargetsOf(g, r, c, piece, white) {
    var out = [], low = piece.toLowerCase(), i, rr, cc, x, xl, def;
    function pushIfEnemy(er, ec) {
      x = g[er][ec];
      if (!x || isOwnPiece(x, white)) return;
      xl = x.toLowerCase();
      def = attackersOf(g, er, ec, !white);
      out.push({ r: er, c: ec, sq: sqName(er, ec), p: x, low: xl, val: STUDY_VAL[xl], def: def });
    }
    if (low === "p") {
      rr = r + (white ? -1 : 1);
      if (rr >= 0 && rr < 8) {
        if (c > 0) pushIfEnemy(rr, c - 1);
        if (c < 7) pushIfEnemy(rr, c + 1);
      }
    } else if (low === "n") {
      for (i = 0; i < STUDY_KNIGHT.length; i++) {
        rr = r + STUDY_KNIGHT[i][0]; cc = c + STUDY_KNIGHT[i][1];
        if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) pushIfEnemy(rr, cc);
      }
    } else if (low === "k") {
      for (i = 0; i < STUDY_DIRS.length; i++) {
        rr = r + STUDY_DIRS[i][0]; cc = c + STUDY_DIRS[i][1];
        if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) pushIfEnemy(rr, cc);
      }
    } else {
      for (i = 0; i < STUDY_DIRS.length; i++) {
        var dr = STUDY_DIRS[i][0], dc = STUDY_DIRS[i][1], diag = dr !== 0 && dc !== 0;
        if ((low === "b" && !diag) || (low === "r" && diag)) continue;
        rr = r + dr; cc = c + dc;
        while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
          if (g[rr][cc]) { pushIfEnemy(rr, cc); break; }
          rr += dr; cc += dc;
        }
      }
    }
    return out;
  }
  function findPinsSkewers(g, tr, tc, landed, white) {
    var pins = [], skewers = [], low = landed.toLowerCase(), i;
    if (low !== "b" && low !== "r" && low !== "q") return { pins: pins, skewers: skewers };
    for (i = 0; i < STUDY_DIRS.length; i++) {
      var dr = STUDY_DIRS[i][0], dc = STUDY_DIRS[i][1], diag = dr !== 0 && dc !== 0;
      if ((low === "b" && !diag) || (low === "r" && diag)) continue;
      var rr = tr + dr, cc = tc + dc, first = null, second = null;
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        if (g[rr][cc]) {
          if (!first) first = { r: rr, c: cc, p: g[rr][cc], low: g[rr][cc].toLowerCase() };
          else { second = { r: rr, c: cc, p: g[rr][cc], low: g[rr][cc].toLowerCase() }; break; }
        }
        rr += dr; cc += dc;
      }
      if (!first || !second || isOwnPiece(first.p, white) || isOwnPiece(second.p, white)) continue;
      var v1 = STUDY_VAL[first.low], v2 = STUDY_VAL[second.low];
      if (second.low === "k") {
        pins.push("ghim " + STUDY_NAME[first.low] + " (" + sqName(first.r, first.c) + ") vào Vua");
      } else if (v1 < v2 && v2 >= 5) {
        pins.push("ghim " + STUDY_NAME[first.low] + " (" + sqName(first.r, first.c) + ") trước " + STUDY_NAME[second.low] + " (" + sqName(second.r, second.c) + ")");
      } else if ((first.low === "k" || (v1 > v2 && v1 >= 5)) && (v2 >= 3 || attackersOf(g, second.r, second.c, !white).length === 0)) {
        skewers.push("tạo đòn xiên " + STUDY_NAME[first.low] + " (" + sqName(first.r, first.c) + ") qua " + STUDY_NAME[second.low] + " (" + sqName(second.r, second.c) + ")");
      }
    }
    return { pins: pins, skewers: skewers };
  }
  function findDiscovered(g0, g1, fr, fc, white) {
    var disc = [], opened = [], i;
    for (i = 0; i < STUDY_DIRS.length; i++) {
      var dr = STUDY_DIRS[i][0], dc = STUDY_DIRS[i][1], diag = dr !== 0 && dc !== 0;
      var br = fr - dr, bc = fc - dc, slider = null;
      while (br >= 0 && br < 8 && bc >= 0 && bc < 8) {
        if (g0[br][bc]) {
          var sp = g0[br][bc], sl = sp.toLowerCase();
          if (isOwnPiece(sp, white) && (sl === "q" || (diag ? sl === "b" : sl === "r")))
            slider = { r: br, c: bc, low: sl, val: STUDY_VAL[sl] };
          break;
        }
        br -= dr; bc -= dc;
      }
      if (!slider) continue;
      var xr = slider.r + dr, xc = slider.c + dc, hit = null;
      while (xr >= 0 && xr < 8 && xc >= 0 && xc < 8) {
        if (g1[xr][xc]) { hit = { r: xr, c: xc, p: g1[xr][xc], low: g1[xr][xc].toLowerCase() }; break; }
        xr += dr; xc += dc;
      }
      if (hit && isOwnPiece(hit.p, white)) continue;
      if (hit && hit.low !== "k") {
        var defH = attackersOf(g1, hit.r, hit.c, !white);
        if (defH.length === 0 || STUDY_VAL[hit.low] >= slider.val || STUDY_VAL[hit.low] >= 3) {
          disc.push("mở đường cho " + STUDY_NAME[slider.low] + " (" + sqName(slider.r, slider.c) + ") uy hiếp " + STUDY_NAME[hit.low] + " tại " + sqName(hit.r, hit.c));
          continue;
        }
      }
      if (!hit || hit.low !== "k") opened.push(STUDY_NAME[slider.low] + " (" + sqName(slider.r, slider.c) + ") trên " + (diag ? "đường chéo" : "cột/hàng"));
    }
    return { disc: disc, opened: opened };
  }
  function isEndgameGrid(g) {
    var mat = 0, r, c, l;
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) if (g[r][c]) {
      l = g[r][c].toLowerCase();
      if (l !== "p" && l !== "k") mat += STUDY_VAL[l];
    }
    return mat <= 26;
  }
  function isPassedPawn(g, r, c, white) {
    var step = white ? -1 : 1, rr = r + step, enemyP = white ? "p" : "P", cc;
    while (rr >= 0 && rr < 8) {
      for (cc = Math.max(0, c - 1); cc <= Math.min(7, c + 1); cc++) if (g[rr][cc] === enemyP) return false;
      rr += step;
    }
    return true;
  }
  function isOutpostKnight(g, r, c, white) {
    if (white ? r > 3 : r < 4) return false;
    var step = white ? -1 : 1, rr = r + step, enemyP = white ? "p" : "P";
    while (rr >= 0 && rr < 8) {
      if ((c > 0 && g[rr][c - 1] === enemyP) || (c < 7 && g[rr][c + 1] === enemyP)) return false;
      rr += step;
    }
    return true;
  }
  function fileStatus(g, c, white) {
    var ownP = 0, enemyP = 0, r, ownCh = white ? "P" : "p", enCh = white ? "p" : "P";
    for (r = 0; r < 8; r++) {
      if (g[r][c] === ownCh) ownP++;
      else if (g[r][c] === enCh) enemyP++;
    }
    if (!ownP && !enemyP) return "open";
    if (!ownP && enemyP) return "semi";
    return "closed";
  }
  function describeFollowMove(prevG, step, white, wasInCheck) {
    var mName = STUDY_NAME[step.moved.toLowerCase()] || "Quân";
    var tags = [];
    if (step.castle) tags.push(step.castle === "K" ? "nhập thành ngắn" : "nhập thành dài");
    else if (step.cap) tags.push("ăn " + (step.isEp ? "tốt qua đường" : (STUDY_NAME[step.cap.toLowerCase()] || "quân")) + " tại " + step.u.toSq);
    if (step.promo) tags.push("phong " + STUDY_NAME[step.promo]);
    if (inCheck(step.g, !white)) tags.push("chiếu Vua");
    else if (wasInCheck) tags.push(step.moved.toLowerCase() === "k" ? "thoát chiếu" : "giải chiếu");
    if (!step.cap && !step.castle) {
      if (!(wasInCheck && step.moved.toLowerCase() === "k") && isThreatened(prevG, step.u.fr, step.u.fc, white) && !isThreatened(step.g, step.u.tr, step.u.tc, white)) {
        tags.push("rút quân né đòn");
      } else {
        var tgts = directTargetsOf(step.g, step.u.tr, step.u.tc, step.landed, white)
          .filter(function (t) { return t.low !== "k" && (t.def.length === 0 || t.val > STUDY_VAL[step.landed.toLowerCase()] || t.val >= 3); })
          .sort(function (a, b) { return b.val - a.val; });
        if (tgts.length) tags.push("uy hiếp " + STUDY_NAME[tgts[0].low] + " tại " + tgts[0].sq);
        else if (step.moved.toLowerCase() === "p") tags.push("đẩy tốt giành không gian");
        else if (/[nb]/i.test(step.moved) && step.u.fr === (white ? 7 : 0)) tags.push("phát triển quân");
      }
    }
    return mName + " " + step.u.fromSq + " → " + step.u.toSq + (tags.length ? " (" + tags.join(", ") + ")" : "");
  }
  function buildStudyExplanation(g0, white, enemyTurn, moveMatch, pv, score, mate) {
    var uci0 = moveMatch[1] + moveMatch[2] + (moveMatch[3] || "");
    var pvList = (pv && pv.length && pv[0].slice(0, 4) === moveMatch[1] + moveMatch[2]) ? pv : [uci0];
    var step0 = applyStudyMove(g0, uci0, white);
    var side0 = enemyTurn ? "Đối thủ" : "Bạn", side1 = enemyTurn ? "Bạn" : "Đối thủ";
    if (!step0) {
      return {
        title: (enemyTurn ? "🔴 Đối thủ: " : "🟢 Nước tốt nhất: ") + moveMatch[1] + " → " + moveMatch[2],
        text: side0 + " đi " + moveMatch[1] + " → " + moveMatch[2] + "."
      };
    }
    var g1 = step0.g, movedLow = step0.moved.toLowerCase(), landLow = step0.landed.toLowerCase();
    var mName = STUDY_NAME[movedLow] || "Quân", reasons = [];
    var wasInCheck = inCheck(g0, white), givesCheck = inCheck(g1, !white);

    // 1. Chiếu hết / Chiếu / Giải chiếu
    if (mate && mate > 0) {
      reasons.push(mate === 1 ? "chiếu hết ngay lập tức!" : "mở ra đòn chiếu hết bắt buộc trong " + mate + " nước");
    } else if (givesCheck) {
      var ekr = -1, ekc = -1, ekCh = white ? "k" : "K", r, c;
      for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) if (g1[r][c] === ekCh) { ekr = r; ekc = c; }
      var kAtt = ekr >= 0 ? attackersOf(g1, ekr, ekc, white) : [];
      if (kAtt.length >= 2) reasons.push("chiếu đôi (double check) buộc Vua đối thủ phải di chuyển");
      else if (kAtt.length === 1 && (kAtt[0].r !== step0.u.tr || kAtt[0].c !== step0.u.tc))
        reasons.push("chiếu mở từ " + STUDY_NAME[kAtt[0].low] + " (" + kAtt[0].sq + ")");
      else reasons.push("chiếu Vua đối thủ");
    }
    if (wasInCheck) {
      if (movedLow === "k") reasons.push("di chuyển Vua thoát khỏi đòn chiếu");
      else if (step0.cap) reasons.push("ăn quân đang chiếu để hóa giải nguy hiểm");
      else reasons.push("che chắn đường chiếu bảo vệ Vua");
    }

    // 2. Ăn quân / Thí quân / Phong cấp / Nhập thành
    var myV = STUDY_VAL[landLow] || 0;
    var attAfter = attackersOf(g1, step0.u.tr, step0.u.tc, !white);
    var defAfter = attackersOf(g1, step0.u.tr, step0.u.tc, white);
    if (step0.castle) {
      reasons.push(step0.castle === "K"
        ? "nhập thành ngắn (0-0), đưa Vua vào góc an toàn và kết nối Xe"
        : "nhập thành dài (0-0-0), bảo vệ Vua và đưa Xe vào cột trung tâm");
    } else if (step0.cap) {
      var capName = STUDY_NAME[step0.cap.toLowerCase()] || "quân", vCap = STUDY_VAL[step0.cap.toLowerCase()] || 0;
      if (step0.isEp) reasons.push("ăn tốt qua đường tại " + step0.u.toSq);
      else if (attAfter.length === 0) reasons.push("ăn không " + capName + " tại " + step0.u.toSq + " (không người bảo vệ)");
      else if (vCap > STUDY_VAL[movedLow]) reasons.push("ăn lời chất: dùng " + mName + " ăn " + capName + " tại " + step0.u.toSq);
      else if (vCap === STUDY_VAL[movedLow]) reasons.push("đổi " + mName + " lấy " + capName + " tại " + step0.u.toSq);
      else reasons.push("thí/đổi " + mName + " lấy " + capName + " tại " + step0.u.toSq + " để giành thế chủ động");
    }
    if (step0.promo) reasons.push("phong cấp thành " + STUDY_NAME[step0.promo] + " tại " + step0.u.toSq);

    // 3. Đòn chiến thuật: Chĩa, Ghim, Xiên, Tấn công mở
    var rawTgts = directTargetsOf(g1, step0.u.tr, step0.u.tc, step0.landed, white);
    var realTgts = rawTgts.filter(function (t) {
      if (t.low === "k") return false;
      return t.def.length === 0 || t.val > myV || (t.val >= 3 && minAttVal(t.def) >= myV);
    }).sort(function (a, b) { return b.val - a.val; });

    if (givesCheck && realTgts.length >= 1) {
      reasons.push("tạo đòn chĩa: vừa chiếu Vua vừa uy hiếp " + STUDY_NAME[realTgts[0].low] + " tại " + realTgts[0].sq);
    } else if (realTgts.length >= 2) {
      reasons.push("tạo đòn tấn công đôi vào " + STUDY_NAME[realTgts[0].low] + " (" + realTgts[0].sq + ") và " + STUDY_NAME[realTgts[1].low] + " (" + realTgts[1].sq + ")");
    } else if (realTgts.length === 1 && (!step0.cap || realTgts[0].val >= 3 || realTgts[0].def.length === 0)) {
      reasons.push("tấn công trực tiếp " + STUDY_NAME[realTgts[0].low] + " tại " + realTgts[0].sq + (realTgts[0].def.length === 0 ? " (chưa được bảo vệ)" : ""));
    }

    var ps = findPinsSkewers(g1, step0.u.tr, step0.u.tc, step0.landed, white);
    if (ps.pins.length) reasons.push(ps.pins[0]);
    if (ps.skewers.length) reasons.push(ps.skewers[0]);

    var disc = findDiscovered(g0, g1, step0.u.fr, step0.u.fc, white);
    if (disc.disc.length) reasons.push(disc.disc[0]);

    // 4. Phòng thủ: chạy quân bị đe dọa hoặc cứu đồng đội
    if (!wasInCheck && !step0.cap && isThreatened(g0, step0.u.fr, step0.u.fc, white) && !isThreatened(g1, step0.u.tr, step0.u.tc, white)) {
      reasons.push("đưa " + mName + " thoát khỏi ô " + step0.u.fromSq + " đang bị uy hiếp sang ô an toàn");
    }
    var rescued = null;
    if (!step0.castle) {
      for (var ar = 0; ar < 8; ar++) {
        for (var ac = 0; ac < 8; ac++) {
          if (ar === step0.u.fr && ac === step0.u.fc) continue;
          var ap = g0[ar][ac];
          if (!ap || !isOwnPiece(ap, white) || ap.toLowerCase() === "k") continue;
          if (isThreatened(g0, ar, ac, white) && g1[ar][ac] === ap && !isThreatened(g1, ar, ac, white)) {
            var av = STUDY_VAL[ap.toLowerCase()];
            if (!rescued || av > rescued.val) rescued = { name: STUDY_NAME[ap.toLowerCase()], sq: sqName(ar, ac), val: av, r: ar, c: ac };
          }
        }
      }
    }
    if (rescued) {
      var defendedDirectly = attackersOf(g1, rescued.r, rescued.c, white).some(function (a) { return a.r === step0.u.tr && a.c === step0.u.tc; });
      reasons.push((defendedDirectly ? "bảo vệ " : "che chắn giải nguy cho ") + rescued.name + " tại " + rescued.sq);
    }

    // 5. Thí quân chiến thuật (nếu không phải ăn quân nhưng đặt quân vào ô nguy hiểm)
    if (!step0.cap && !givesCheck && attAfter.length > 0 && (defAfter.length === 0 || minAttVal(attAfter) < myV) && ((score !== null && score >= -50) || (mate && mate > 0))) {
      reasons.push("chủ động thí " + mName + " để mở đường tấn công hoặc giành lợi thế chiến thuật");
    }

    // 6. Thế trận & tàn cuộc (bổ sung khi chưa quá dài)
    if (reasons.length < 2) {
      var central = step0.u.tc >= 2 && step0.u.tc <= 5 && step0.u.tr >= 2 && step0.u.tr <= 5;
      var minor = movedLow === "n" || movedLow === "b";
      var backRank = white ? step0.u.fr === 7 : step0.u.fr === 0;
      if (minor && backRank) reasons.push("phát triển " + mName + " khỏi hàng xuất phát, tăng quân tham chiến");
      if (movedLow === "n" && isOutpostKnight(g1, step0.u.tr, step0.u.tc, white)) {
        reasons.push("chiếm tiền đồn vững chắc cho Mã tại " + step0.u.toSq + " (không bị tốt địch đuổi)");
      } else if (central && !(minor && backRank)) {
        reasons.push(movedLow === "p" ? "đẩy Tốt chiếm không gian trung tâm (" + step0.u.toSq + ")" : "đưa " + mName + " kiểm soát trung tâm");
      }
      if (movedLow === "p" && !step0.promo) {
        if (isPassedPawn(g1, step0.u.tr, step0.u.tc, white) && (white ? step0.u.tr <= 3 : step0.u.tr >= 4)) {
          reasons.push("đẩy tốt thông tiến sát hàng phong cấp");
        } else if (white ? step0.u.tr === 1 : step0.u.tr === 6) {
          reasons.push("đưa Tốt áp sát ô phong cấp");
        }
      }
      if (movedLow === "r") {
        var fStat = fileStatus(g1, step0.u.tc, white);
        if (white ? step0.u.tr === 1 : step0.u.tr === 6) reasons.push("đưa Xe thâm nhập hàng " + (8 - step0.u.tr) + " gây sức ép mạnh");
        else if (fStat === "open") reasons.push("đưa Xe chiếm cột mở " + step0.u.toSq[0]);
        else if (fStat === "semi") reasons.push("đưa Xe vào cột nửa mở " + step0.u.toSq[0] + " gây áp lực lên tốt địch");
      }
      if (movedLow === "k" && !step0.castle && isEndgameGrid(g1)) {
        reasons.push("tích cực đưa Vua tham gia tàn cuộc");
      }
      if (disc.opened.length && reasons.length < 2) {
        reasons.push("mở đường hoạt động cho " + disc.opened[0]);
      }
    }
    if (!reasons.length) {
      reasons.push("cải thiện vị trí " + mName + " để tăng sự phối hợp giữa các quân");
    }

    var lines = [];
    lines.push(side0 + " đi " + mName + " " + step0.u.fromSq + " → " + step0.u.toSq + (step0.promo ? " (phong " + STUDY_NAME[step0.promo] + ")" : "") + ".");
    lines.push("• Lý do: " + reasons.slice(0, 3).join("; ") + ".");

    // Phản ứng pv[1] & Kế hoạch tiếp diễn pv[2] trên bàn cờ đã cập nhật
    var step1 = pvList[1] ? applyStudyMove(g1, pvList[1], !white) : null;
    if (step1) {
      var replyLabel = enemyTurn ? "• Bạn có thể đáp: " : "• Đối thủ có thể đáp: ";
      lines.push(replyLabel + describeFollowMove(g1, step1, !white, givesCheck) + ".");
      var step2 = pvList[2] ? applyStudyMove(step1.g, pvList[2], white) : null;
      if (step2) {
        var contLabel = enemyTurn ? "• Tiếp diễn của đối thủ (xanh dương): " : "• Kế hoạch tiếp diễn (xanh dương): ";
        lines.push(contLabel + describeFollowMove(step1.g, step2, white, inCheck(step1.g, white)) + ".");
      }
    }
    if (pvList.length > 3) {
      lines.push("• Biến chính: " + pvList.slice(0, 6).map(function (u) { return u.slice(0, 2) + "→" + u.slice(2, 4); }).join(" · ") + ".");
    }

    // Đánh giá theo góc nhìn của Bạn
    var userMate = mate ? (enemyTurn ? -mate : mate) : 0;
    var userScore = (score !== null && score !== undefined) ? (enemyTurn ? -score : score) : null;
    if (userMate > 0) {
      lines.push("• Đánh giá: Chiếu hết cưỡng bức cho Bạn trong " + userMate + " nước.");
    } else if (userMate < 0) {
      lines.push("• Cảnh báo: Đối thủ có đòn chiếu hết trong " + Math.abs(userMate) + " nước nếu đi đúng biến.");
    } else if (userScore !== null) {
      var absS = Math.abs(userScore), qual = "thế cờ cân bằng";
      if (absS >= 300) qual = userScore > 0 ? "Bạn ưu thế áp đảo" : "Bạn đang bất lợi lớn";
      else if (absS >= 120) qual = userScore > 0 ? "Bạn ưu thế rõ rệt" : "Bạn đang bất lợi rõ";
      else if (absS >= 35) qual = userScore > 0 ? "Bạn ưu thế nhẹ" : "Bạn hơi bất lợi";
      lines.push("• Đánh giá (góc nhìn của Bạn): " + (userScore > 0 ? "+" : "") + (userScore / 100).toFixed(2) + " (" + qual + ").");
    }

    // Cảnh báo chiến thuật cụ thể nếu có
    if (enemyTurn && !userMate) {
      var newThreat = null;
      for (var tr = 0; tr < 8; tr++) {
        for (var tc = 0; tc < 8; tc++) {
          var tp = g1[tr][tc];
          if (!tp || !isOwnPiece(tp, !white) || tp.toLowerCase() === "k") continue;
          if (!isThreatened(g0, tr, tc, !white) && isThreatened(g1, tr, tc, !white)) {
            var tv = STUDY_VAL[tp.toLowerCase()];
            if (!newThreat || tv > newThreat.val) newThreat = { name: STUDY_NAME[tp.toLowerCase()], sq: sqName(tr, tc), val: tv };
          }
        }
      }
      if (newThreat) lines.push("• Lưu ý phòng thủ: Nước này tạo đe dọa trực tiếp lên " + newThreat.name + " tại " + newThreat.sq + ".");
    } else if (!enemyTurn && !userMate) {
      var hangingOwn = null;
      for (var hr = 0; hr < 8; hr++) {
        for (var hc = 0; hc < 8; hc++) {
          if (hr === step0.u.tr && hc === step0.u.tc) continue;
          var hp = g1[hr][hc];
          if (!hp || !isOwnPiece(hp, white) || hp.toLowerCase() === "k") continue;
          var hv = STUDY_VAL[hp.toLowerCase()];
          if (hv >= 3 && attackersOf(g1, hr, hc, !white).length > 0 && attackersOf(g1, hr, hc, white).length === 0) {
            if (!hangingOwn || hv > hangingOwn.val) hangingOwn = { name: STUDY_NAME[hp.toLowerCase()], sq: sqName(hr, hc), val: hv };
          }
        }
      }
      if (hangingOwn) lines.push("• Lưu ý: Để ý " + hangingOwn.name + " tại " + hangingOwn.sq + " đang không có quân bảo vệ.");
    }

    if (!enemyTurn && studyThreat && studyThreat.from) {
      var tuci = studyThreat.from + studyThreat.to + (studyThreat.promo || "");
      var tstep = applyStudyMove(g0, tuci, !white);
      if (tstep) {
        var tName = STUDY_NAME[tstep.moved.toLowerCase()] || "quân";
        var tNote = "đi " + tName + " " + tstep.u.fromSq + " → " + tstep.u.toSq;
        if (tstep.cap) tNote += ", ăn " + (STUDY_NAME[tstep.cap.toLowerCase()] || "quân");
        if (inCheck(tstep.g, white)) tNote += ", chiếu Vua";
        var tHits = directTargetsOf(tstep.g, tstep.u.tr, tstep.u.tc, tstep.landed, !white)
          .filter(function (t) { return t.low !== "k" && (t.def.length === 0 || t.val >= 3); })
          .sort(function (a, b) { return b.val - a.val; });
        if (tHits.length) tNote += ", đe doạ " + STUDY_NAME[tHits[0].low] + " tại " + tHits[0].sq;
        lines.push("• Mũi tên đỏ: đối thủ có thể " + tNote + ".");
      } else {
        lines.push("• Mũi tên đỏ: " + studyThreat.from + " → " + studyThreat.to + " là nước đe doạ đáng chú ý của đối thủ.");
      }
    }

    return {
      title: (enemyTurn ? "🔴 Đối thủ: " : "🟢 Nước tốt nhất: ") + step0.u.fromSq + " → " + step0.u.toSq,
      text: lines.join("\n")
    };
  }

  function onBest(line) {
    var j = job; job = null; thinkMove = null;
    if (!j || j.cancel) return;
    try { tcPhaseDone(j); } catch (e) {}
    var c = j.ctx, board = getBoard();
    studyPv = j.pv || [];
    if (!board) return;
    var now = readBoard(board);
    if (now.place !== c.place) { status("thế cờ đã đổi, sẽ tính lại"); lastKey = ""; return; }
    if (j.kind === "opp") { smartOppEval = scoreOf(j); try { abWarm(now, j, line); } catch (e) {} return; }
    var m = line.match(/^bestmove ([a-h][1-8])([a-h][1-8])([qrbn]?)/);
    function at(q) { return now.g[8 - +q[1]][q.charCodeAt(0) - 97]; }

    if (j.kind === "threat") {
      threat = null; studyThreat = null;
      if (m) {
        var p = at(m[1]), opp = c.white ? /[pnbrqk]/ : /[PNBRQK]/;
        var tgt = at(m[2]), mineBig = !!tgt && (c.white ? /[NBRQ]/ : /[nbrq]/).test(tgt);
        var strong = (j.score !== null && j.score >= (cfg.mode === "study" ? 45 : THREAT_MIN)) || (j.mate && j.mate > 0) || mineBig;
        if (!strong && cfg.mode === "study" && p && opp.test(p)) {
          var ost = applyStudyMove(now.g, m[1] + m[2] + (m[3] || ""), !c.white);
          if (ost) strong = !!tgt || inCheck(ost.g, c.white);
        }
        if (p && opp.test(p) && strong) {
          threat = { from: m[1], to: m[2] };
          if (cfg.mode === "study" && !studyEnemyTurn)
            studyThreat = { from: m[1], to: m[2], promo: m[3] || "" };
        }
      }
      draw(); runJob("best"); return;
    }

    if (c.action === "play" && !isPuz()) rageObserve(j);
    if (c.action === "play" && j.losing) {
      saboTrack(j);
      // bot đang hơn thế -> Elo giảm ngay: nếu Elo mới thấp hơn Elo vừa dùng >= 100 thì tính lại đúng nước này (mỗi thế một lần)
      if (j.useElo && saboRerunKey !== c.key && j.useElo - saboTargetElo() >= 100) {
        saboRerunKey = c.key;
        status("đang hơn thế: hạ Elo bot rồi tính lại nước này");
        runJob("best");
        return;
      }
    }
    if (cfg.smart && isComputerPage() && !isPuz() && !(isHumanEng() && cfg.alOn)) {
      smartObserve(j);
      // Đối thủ đang hơn thế -> Elo bot tăng ngay: nếu Elo mới cao hơn Elo vừa dùng >= 100 thì tính lại đúng nước này (mỗi thế một lần)
      if (c.action === "play" && j.useElo && !j.losing && smartRerunKey !== c.key && smartTarget() - j.useElo >= 100) {
        smartRerunKey = c.key;
        status("đối thủ đang hơn thế: tăng Elo bot rồi tính lại nước này");
        runJob("best");
        return;
      }
    }
    if (!m) { status("không có nước đi (hết cờ?)"); return; }
    if (c.action === "play" && j.al && !c.forced) { try { if (alMaybeEnd(j, c)) return; } catch (e) { showErr(e); } }   // đầu hàng / đề nghị hoà như người
    var pc = at(m[1]), mine = c.white ? /[PNBRQK]/ : /[pnbrqk]/;
    if (!pc || !mine.test(pc)) { fail("nước engine không khớp, tính lại"); lastKey = ""; return; }
    if (c.action === "play" && isPuz()) {
      var pr = null;
      try { pr = pzDecide(c, now, m); } catch (e) { pr = null; }
      if (pr === "rerun") { runJob("best"); return; }
      if (pr) { m = pr; pc = at(m[1]); }
    }
    var special = null;
    if (c.action === "play" && !isPuz()) {
      try { special = specialPick(j, c, now, m[1] + m[2] + (m[3] || "")); } catch (e) { special = null; }
      if (special) {
        var sm = special.uci.match(/^([a-h][1-8])([a-h][1-8])([qrbn]?)/), sp = sm ? at(sm[1]) : "";
        if (sm && sp && mine.test(sp)) { m = sm; pc = sp; status(special.note); }
        else special = null;
      }
    }
    best = { from: m[1], to: m[2], promo: m[3] }; bestKey = c.key; draw();
    if (c.action !== "play") soundBest();
    if (c.action === "play") {
      var tie = (special || isPuz()) ? null : pickTie(j, m[1] + m[2] + (m[3] || ""), now.g, c.white);
      if (tie) {
        if (cfg.autoQueen) {
          // Bật "Tự động phong Hậu": không hỏi nữa. Có nước phong Hậu thì đi nước đó, không thì đi nước tốt nhất của engine.
          var qo = tie.a.promo === "q" ? tie.a : (tie.b.promo === "q" ? tie.b : null);
          if (qo) {
            m[1] = qo.from; m[2] = qo.to; m[3] = qo.promo;
            best = { from: qo.from, to: qo.to, promo: qo.promo };
          }
        } else { openChoice(c, tie); return; }   // hai nước ngang nhau (có phong cấp): để bạn chọn
      }
    }

    if (cfg.mode === "study" && c.action !== "play") {
      var exp = buildStudyExplanation(now.g, c.white, studyEnemyTurn, m, studyPv, j.score, j.mate);
      showStudyBox(exp.title, exp.text);
      if (studyEnemyTurn) status("đang phân tích nước tốt nhất của đối thủ");
      else status("đang phân tích nước tốt nhất của bạn");
    } else if (c.action === "play") {
      if (j.al && !c.forced) alPreselectSource(m[1], c.place);
      var dMin = Math.max(0, cfg.delayMin || 0), dMax = Math.max(dMin, cfg.delayMax || 0);
      var waitMs = (c.full > 1 && cfg.delayOn && dMax > 0 && !c.forced) ? (paceFor(j.losing) ? paceWait(j, c, now, dMin, dMax, m) : Math.round(dMin + Math.random() * (dMax - dMin))) : 0;   // nước đầu: không chờ thêm
      waitMs = (j.al && !c.forced) ? alWaitMs(j) : Math.round(waitMs * speedMul());   // Chơi thông minh: chờ đủ thời gian đã bốc
      if (cfg.abOn && AB && !c.forced) {
        // Antiban: sàn phản ứng + nhiễu nhẹ quanh độ trễ, không bao giờ trả lời tức thì
        var ses = abSession(), since = turnAt ? Math.max(0, Date.now() - turnAt) : 0;
        if (j.al) {
          waitMs = Math.max(waitMs, ses.reactFloor(since, cfg.abMinReact));
          if (waitMs > 0) waitMs = AB.deround(waitMs);
        } else if (waitMs > 0) {
          waitMs = ses.planWait(waitMs, { minReact: cfg.abMinReact });
          ses.record(waitMs);
        } else {
          waitMs = ses.reactFloor(since, cfg.abMinReact);
          if (waitMs > 0) waitMs = AB.deround(waitMs);
          ses.record(Math.max(waitMs, since));
        }
      }
      if (tcPh) { tcPh.wait = waitMs; try { tcLiveShow(); } catch (e) {} }
      try { abShow(); } catch (e) {}
      if (waitMs > 30) {
        cancelPlayTimer();
        status("đợi " + (waitMs / 1000).toFixed(1) + "s rồi đi " + m[1] + " → " + m[2]);
        playTimer = setTimeout(safe(function () {
          playTimer = 0;
          if ((cfg.paused || cfg.mode === "study") && !c.forced) return;
          var bd = getBoard();
          if (!bd || readBoard(bd).place !== c.place) return;
          play(m[1], m[2], m[3]);
        }), waitMs);
      } else {
        play(m[1], m[2], m[3]);
      }
    } else {
      status("gợi ý: " + m[1] + " → " + m[2] + (m[3] ? " (phong " + m[3] + ")" : ""));
    }
  }

  // ---------- Đọc bàn cờ & Lịch sử ----------
  function readBoard(board) {
    var g = [], i;
    for (i = 0; i < 8; i++) { g.push(["", "", "", "", "", "", "", ""]); }
    var count = 0;
    [].slice.call(board.querySelectorAll(".piece")).forEach(function (p) {
      var t = pieceCode(p), s = sq(p);
      if (!t || !s) return;
      g[8 - +s[1]][+s[0] - 1] = t[0] === "w" ? t[1].toUpperCase() : t[1];
      count++;
    });
    var place = g.map(function (row) {
      var o = "", n = 0;
      row.forEach(function (x) { if (x) { o += (n || "") + x; n = 0; } else n++; });
      return o + (n || "");
    }).join("/");
    var pawns = g.map(function (r) { return r.map(function (x) { return (x === "P" || x === "p") ? x : "."; }).join(""); }).join("");
    return { g: g, place: place, count: count, pawns: pawns };
  }

  function isWhite(board) {
    var a = null, ps = board.querySelectorAll(".piece"), i;
    for (i = 0; i < ps.length; i++) {
      var s = sq(ps[i]); if (!s) continue;
      var pr = ps[i].getBoundingClientRect(); if (!pr.width) continue;
      var f = +s[0], x = pr.left + pr.width / 2;
      if (!a) { a = { f: f, x: x }; continue; }
      if (f !== a.f) return (f - a.f) * (x - a.x) > 0;
    }
    return !board.classList.contains("flipped");
  }

  function sqName(r, c) { return String.fromCharCode(97 + c) + (8 - r); }
  function diffMove(prevG, nextG) {
    if (!prevG) return null;
    var vanished = [], appeared = [], changed = [], r, c;
    for (r = 0; r < 8; r++) {
      for (c = 0; c < 8; c++) {
        var a = prevG[r][c], b = nextG[r][c];
        if (a === b) continue;
        if (a && !b) vanished.push({ r: r, c: c, p: a });
        else if (!a && b) appeared.push({ r: r, c: c, p: b });
        else if (a && b) changed.push({ r: r, c: c, from: a, to: b });
      }
    }
    var mover = null, uci = "";
    // Nhập thành: 2 quân biến mất (Vua + Xe cùng màu) & 2 quân xuất hiện
    if (vanished.length === 2 && appeared.length === 2) {
      var kingV = vanished.filter(function (v) { return v.p === "K" || v.p === "k"; })[0];
      var kingA = appeared.filter(function (a) { return a.p === "K" || a.p === "k"; })[0];
      if (kingV && kingA) {
        mover = kingV.p;
        uci = sqName(kingV.r, kingV.c) + sqName(kingA.r, kingA.c);
        return { uci: uci, whiteMoved: mover === mover.toUpperCase() };
      }
    }
    // Ăn qua đường: 2 quân biến mất (1 trắng, 1 đen) & 1 quân xuất hiện
    if (vanished.length === 2 && appeared.length === 1) {
      var app = appeared[0];
      var src = vanished.filter(function (v) { return v.p === app.p; })[0];
      if (src) {
        uci = sqName(src.r, src.c) + sqName(app.r, app.c);
        return { uci: uci, whiteMoved: src.p === src.p.toUpperCase() };
      }
    }
    // Nước đi thường hoặc phong cấp hoặc ăn quân
    if (vanished.length === 1) {
      var s = vanished[0], dst = appeared[0] || changed[0];
      if (dst) {
        var pMoved = s.p, pDest = dst.p || dst.to, promo = "";
        if (pMoved.toLowerCase() === "p" && pDest.toLowerCase() !== "p") promo = pDest.toLowerCase();
        uci = sqName(s.r, s.c) + sqName(dst.r, dst.c) + promo;
        return { uci: uci, whiteMoved: pMoved === pMoved.toUpperCase() };
      }
    }
    return null;
  }

  function resetGameTrack() {
    T.castle = { K: 1, Q: 1, k: 1, q: 1 };
    T.prev = null; T.prevG = null; T.half = 0; T.full = 1;
    T.lastCap = ""; T.hist = {}; T.moves = []; T.moveTimes = []; T.turnStartedAt = Date.now(); T.rep = 1; T.fromStart = false; T.gid = 0; T.st = null; T.broken = false;
  }

  function observe(b, stmWhite) {
    if (b.place === START) {
      if (T.prev && T.prev !== START) {
        stopJob(); best = null; threat = null; lastKey = "";
        if (sf) sf.postMessage("ucinewgame");
      }
      if (T.prev !== START) {
        resetGameTrack();
        T.fromStart = true; T.gid = Date.now(); T.st = rvStart0(); T.moveTimes = []; T.turnStartedAt = Date.now();
        onNewGame();
        T.prev = b.place; T.prevG = cloneGrid(b.g); T.count = b.count; T.pawns = b.pawns;
        T.hist[b.place + "w"] = 1;
      }
      return;
    }
    var g = b.g, c = T.castle;
    if (g[7][4] !== "K") { c.K = 0; c.Q = 0; }
    if (g[7][7] !== "R") c.K = 0;
    if (g[7][0] !== "R") c.Q = 0;
    if (g[0][4] !== "k") { c.k = 0; c.q = 0; }
    if (g[0][7] !== "r") c.k = 0;
    if (g[0][0] !== "r") c.q = 0;

    if (T.prev && T.prev !== b.place) {
      cancelPlayTimer();
      var dm = diffMove(T.prevG, g);
      if (dm && dm.uci && Date.now() > mfxSuppressUntil) { try { mfxUserFly(dm.uci, dm.whiteMoved); } catch (e) {} }
      var oldPlyCount = T.moves.length, moveAt = Date.now();
      trackMoves(g, dm, stmWhite);
      if (T.moves.length > oldPlyCount) {
        var addedPly = T.moves.length - oldPlyCount, elapsed = T.turnStartedAt ? Math.max(0, moveAt - T.turnStartedAt) : null;
        while (T.moveTimes.length < oldPlyCount) T.moveTimes.push(null);
        for (var ti = 0; ti < addedPly; ti++) T.moveTimes.push(ti === addedPly - 1 ? elapsed : null);
      }
      T.turnStartedAt = moveAt;
      recordGame();
      T.lastCap = (dm && dm.uci && b.count < T.count) ? dm.uci.slice(2, 4) : "";
      if (dm) {
        if (!dm.whiteMoved) T.full++;
      } else if (stmWhite) {
        T.full++;
      }
      if (b.count !== T.count || b.pawns !== T.pawns) T.half = 0; else T.half++;
      var hk = b.place + (stmWhite ? "w" : "b");
      T.hist[hk] = (T.hist[hk] || 0) + 1;
      T.rep = T.hist[hk];
    } else if (!T.prev) {
      adoptDom(g); recordGame();
      var domTokens = readDomTokens();
      if (domTokens.length) T.full = Math.floor(domTokens.length / 2) + 1;
      var initKey = b.place + (stmWhite ? "w" : "b");
      T.hist[initKey] = 1;
      T.rep = 1;
    }
    T.prev = b.place; T.prevG = cloneGrid(g); T.count = b.count; T.pawns = b.pawns;
  }
  function castleStr() {
    var c = T.castle;
    return ((c.K ? "K" : "") + (c.Q ? "Q" : "") + (c.k ? "k" : "") + (c.q ? "q" : "")) || "-";
  }
  function highlights(board) {
    return [].slice.call(board.querySelectorAll(".highlight")).map(sq).filter(Boolean);
  }

  function myTurn(board, b, white) {
    var hl = highlights(board), ps = board.querySelectorAll(".piece"), i;
    for (i = 0; i < ps.length; i++) {
      if (hl.indexOf(sq(ps[i])) >= 0) {
        var code = pieceCode(ps[i]);
        return (code.charAt(0) === "w") !== white;
      }
    }
    return b.place === START && white;
  }

  function epSquare(board, b, white) {
    var hl = highlights(board);
    if (hl.length < 2) return "-";
    var to = null, from = null, k;
    for (k = 0; k < hl.length; k++) {
      var s = hl[k];
      if (b.g[8 - +s[1]][+s[0] - 1]) to = s; else from = s;
    }
    if (!to || !from) return "-";
    var row = 8 - +to[1], tf = +to[0] - 1;
    if (String(b.g[row][tf]).toLowerCase() !== "p") return "-";
    if (from[0] !== to[0] || Math.abs(+to[1] - +from[1]) !== 2) return "-";
    var mid = (Number(to[1]) + Number(from[1])) / 2;
    var my = white ? "P" : "p";
    var adj = [tf - 1, tf + 1].some(function (f) { return f >= 0 && f < 8 && b.g[row][f] === my; });
    return adj ? String.fromCharCode(97 + tf) + mid : "-";
  }

  function inCheck(g, white) {
    var kr = -1, kc = -1, K = white ? "K" : "k", r, c;
    for (r = 0; r < 8; r++) for (c = 0; c < 8; c++) if (g[r][c] === K) { kr = r; kc = c; }
    if (kr < 0) return false;
    function en(rr, cc, t) { return rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && g[rr][cc] === (white ? t : t.toUpperCase()); }
    var pr = white ? kr - 1 : kr + 1;
    if (en(pr, kc - 1, "p") || en(pr, kc + 1, "p")) return true;
    var kn = [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]], i;
    for (i = 0; i < kn.length; i++) if (en(kr + kn[i][0], kc + kn[i][1], "n")) return true;
    var dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
    for (i = 0; i < dirs.length; i++) {
      var dr = dirs[i][0], dc = dirs[i][1];
      if (en(kr + dr, kc + dc, "k")) return true;
      var diag = dr !== 0 && dc !== 0;
      r = kr + dr; c = kc + dc;
      while (r >= 0 && r < 8 && c >= 0 && c < 8) {
        var x = g[r][c];
        if (x) {
          var lx = x.toLowerCase(), enemy = white ? x === lx : x !== lx;
          if (enemy && (lx === "q" || (diag ? lx === "b" : lx === "r"))) return true;
          break;
        }
        r += dr; c += dc;
      }
    }
    return false;
  }

  // ---------- Vẽ mũi tên ----------
  var OV_NS = "http://www.w3.org/2000/svg";
  var arrows = { threat: null, best: null, think: null, benefit: null }, ovLayers = {}, ovGeom = "", ovPos = "";
  var ARROW_ORDER = ["think", "benefit", "threat", "best"];
  var ARROW = {
    threat: { col: "#ff4d4a", rim: "rgba(35,6,6,.55)", op: 0.78, w: 0.135, dash: false, pulse: 0, effect: "neon" },
    best:   { col: "#22e578", rim: "rgba(6,28,14,.55)", op: 0.82, w: 0.135, dash: false, pulse: 0, effect: "pulse" },
    think:  { col: "#cfa8ff", rim: "rgba(18,10,32,.45)", op: 0.7, w: 0.08, dash: true, pulse: 0 },
    benefit:{ col: "#3ea6ff", rim: "rgba(6,20,38,.5)", op: 0.78, w: 0.105, dash: false, pulse: 0, effect: "trail" }
  };
  function svgEl(tag, attrs) {
    var e = document.createElementNS(OV_NS, tag), k;
    for (k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function buildArrow(a, b, s, spec) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.hypot(dx, dy) || 1;
    var ux = dx / len, uy = dy / len;
    var px = -uy, py = ux, sw = s * spec.w;
    var r0 = s * 0.21;
    var head = Math.max(s * 0.34, sw * 2.55);
    var tipX = b.x - ux * s * 0.05, tipY = b.y - uy * s * 0.05;
    var baseX = tipX - ux * head, baseY = tipY - uy * head;
    var notchX = tipX - ux * head * 0.76, notchY = tipY - uy * head * 0.76;
    var x1 = a.x + ux * r0, y1 = a.y + uy * r0;
    var bx = notchX + ux * sw * 0.25, by = notchY + uy * sw * 0.25;
    if (Math.hypot(bx - a.x, by - a.y) < r0 + 2) { x1 = a.x; y1 = a.y; }

    var g = svgEl("g", {}), inner = svgEl("g", { opacity: spec.op });
    inner.style.filter = "drop-shadow(0 1.5px 3px rgba(0,0,0,.48))";

    // Vòng nhỏ ở ô xuất phát + vòng nhấn nhẹ ở ô đích
    var ring = svgEl("circle", {
      cx: a.x, cy: a.y, r: r0,
      fill: spec.col, "fill-opacity": "0.14",
      stroke: spec.col, "stroke-width": Math.max(1.5, sw * 0.32)
    });
    var dstRing = svgEl("circle", {
      cx: b.x, cy: b.y, r: s * 0.36,
      fill: "none", stroke: spec.col,
      "stroke-width": Math.max(1.2, sw * 0.2), "stroke-opacity": "0.35"
    });
    var ping = svgEl("circle", {
      cx: b.x, cy: b.y, r: s * 0.3,
      fill: "none", stroke: spec.col,
      "stroke-width": Math.max(1.4, sw * 0.22), "stroke-opacity": "1"
    });
    ping.style.opacity = "0";

    // Viền tối mảnh phía sau giúp mũi tên nổi bật trên mọi màu bàn cờ
    var rim = svgEl("line", {
      x1: x1, y1: y1, x2: bx, y2: by,
      stroke: spec.rim || "rgba(0,0,0,.45)", "stroke-width": sw + Math.max(2, s * 0.032),
      "stroke-linecap": "round"
    });
    var line = svgEl("line", {
      x1: x1, y1: y1, x2: bx, y2: by,
      stroke: spec.col, "stroke-width": sw,
      "stroke-linecap": spec.dash ? "round" : "butt"
    });
    var glint = svgEl("line", {
      x1: x1, y1: y1, x2: bx, y2: by,
      stroke: "#fff", "stroke-width": Math.max(1.2, sw * 0.4),
      "stroke-linecap": "round", "stroke-opacity": "1"
    });
    glint.style.opacity = "0";
    var shaft = Math.max(1, Math.hypot(bx - x1, by - y1)), period = s * 0.24;
    if (spec.dash) {
      var dashA = (s * 0.13).toFixed(2) + " " + (s * 0.11).toFixed(2);
      rim.setAttribute("stroke-dasharray", dashA);
      line.setAttribute("stroke-dasharray", dashA);
    } else {
      rim.setAttribute("stroke-dasharray", shaft + " " + shaft);
      line.setAttribute("stroke-dasharray", shaft + " " + shaft);
    }
    var glintLen = Math.max(8, s * 0.2);
    glint.setAttribute("stroke-dasharray", glintLen + " " + (shaft + glintLen));
    glint.setAttribute("stroke-dashoffset", shaft + glintLen);

    var halfW = head * 0.56;
    var tri = svgEl("polygon", {
      points: tipX + "," + tipY + " " +
        (baseX + px * halfW) + "," + (baseY + py * halfW) + " " +
        notchX + "," + notchY + " " +
        (baseX - px * halfW) + "," + (baseY - py * halfW),
      fill: spec.col,
      stroke: spec.rim || "rgba(0,0,0,.45)",
      "stroke-width": Math.max(1, s * 0.016),
      "stroke-linejoin": "round"
    });

    inner.appendChild(ping); inner.appendChild(dstRing); inner.appendChild(ring);
    inner.appendChild(rim); inner.appendChild(line); inner.appendChild(glint); inner.appendChild(tri);
    g.appendChild(inner);
    return { g: g, inner: inner, ring: ring, dstRing: dstRing, ping: ping, rim: rim, line: line, glint: glint, tri: tri, len: shaft, period: period, glintLen: glintLen, sig: "" };
  }
  function arrowIn(A, spec, enter) {
    if (!animOn()) return;
    var sp = speed(), E = "cubic-bezier(.22,1,.36,1)", ES = "cubic-bezier(.2,1.4,.3,1)";
    try {
      A.ping.style.transformBox = "fill-box"; A.ping.style.transformOrigin = "center";
      A.ring.style.transformBox = "fill-box"; A.ring.style.transformOrigin = "center";
      A.dstRing.style.transformBox = "fill-box"; A.dstRing.style.transformOrigin = "center";
      A.tri.style.transformBox = "fill-box"; A.tri.style.transformOrigin = "center";
      if (enter) {
        if (spec.dash) {
          A.inner.animate([{ opacity: 0 }, { opacity: spec.op }], { duration: 200 * sp, easing: "ease-out", fill: "backwards" });
        } else {
          A.ring.animate([
            { transform: "scale(.18)", opacity: 0, offset: 0 },
            { transform: "scale(1.16)", opacity: 1, offset: .7 },
            { transform: "scale(1)", opacity: 1, offset: 1 }
          ], { duration: 380 * sp, easing: ES, fill: "backwards" });
          A.rim.animate([{ strokeDashoffset: A.len }, { strokeDashoffset: 0 }], { duration: 400 * sp, delay: 50 * sp, easing: E, fill: "backwards" });
          A.line.animate([{ strokeDashoffset: A.len }, { strokeDashoffset: 0 }], { duration: 400 * sp, delay: 50 * sp, easing: E, fill: "backwards" });
          A.tri.animate([
            { transform: "scale(0) rotate(-25deg)", opacity: 0, offset: 0 },
            { transform: "scale(1.45) rotate(5deg)", opacity: 1, offset: .58 },
            { transform: "scale(.9) rotate(-2deg)", opacity: 1, offset: .8 },
            { transform: "scale(1) rotate(0deg)", opacity: 1, offset: 1 }
          ], { duration: 480 * sp, delay: 210 * sp, easing: "cubic-bezier(.2,1.3,.3,1)", fill: "backwards" });
          A.dstRing.animate([
            { transform: "scale(.45)", opacity: 0, offset: 0 },
            { transform: "scale(1.14)", opacity: 1, offset: .68 },
            { transform: "scale(1)", opacity: .55, offset: 1 }
          ], { duration: 460 * sp, delay: 210 * sp, easing: ES, fill: "backwards" });
          A.ping.animate([
            { transform: "scale(.45)", opacity: .9, offset: 0 },
            { transform: "scale(2.5)", opacity: 0, offset: 1 }
          ], { duration: 900 * sp, delay: 260 * sp, iterations: 2, easing: "cubic-bezier(.15,.7,.3,1)" });
          if (spec.effect !== "neon") A.glint.animate([
            { strokeDashoffset: A.len + A.glintLen, opacity: 0, offset: 0 },
            { opacity: .95, offset: .18 },
            { strokeDashoffset: -A.glintLen, opacity: 0, offset: 1 }
          ], { duration: 760 * sp, delay: 160 * sp, iterations: 2, easing: "ease-in-out" });
        }
      }
      if (spec.dash) {
        A.line.animate([{ strokeDashoffset: 0 }, { strokeDashoffset: -A.period }], { duration: 650, iterations: Infinity });
        A.rim.animate([{ strokeDashoffset: 0 }, { strokeDashoffset: -A.period }], { duration: 650, iterations: Infinity });
      } else if (spec.pulse) {
        A.inner.animate([{ opacity: spec.op }, { opacity: spec.op * 0.74 }, { opacity: spec.op }],
          { duration: spec.pulse, delay: enter ? 600 * sp : 0, iterations: Infinity, easing: "ease-in-out" });
      } else if (spec.effect === "pulse") {
        A.inner.animate([{ opacity: spec.op }, { opacity: Math.min(1, spec.op + 0.16) }, { opacity: spec.op * 0.74 }, { opacity: spec.op }],
          { duration: 1450 * sp, delay: enter ? 360 * sp : 0, iterations: Infinity, easing: "ease-in-out" });
        A.ping.animate([
          { transform: "scale(.4)", opacity: .55, offset: 0 },
          { transform: "scale(2.2)", opacity: 0, offset: 1 }
        ], { duration: 1900 * sp, delay: enter ? 1000 * sp : 0, iterations: Infinity, easing: "ease-out" });
      } else if (spec.effect === "neon") {
        A.inner.animate([
          { opacity: spec.op, filter: "drop-shadow(0 1.5px 3px rgba(0,0,0,.48))" },
          { opacity: Math.min(1, spec.op + 0.16), filter: "drop-shadow(0 0 8px " + spec.col + ")" },
          { opacity: spec.op, filter: "drop-shadow(0 1.5px 3px rgba(0,0,0,.48))" }
        ], { duration: 950 * sp, delay: enter ? 320 * sp : 0, iterations: Infinity, easing: "ease-in-out" });
        A.ping.animate([
          { transform: "scale(.4)", opacity: .75, offset: 0 },
          { transform: "scale(2.35)", opacity: 0, offset: 1 }
        ], { duration: 1600 * sp, delay: enter ? 1100 * sp : 0, iterations: Infinity, easing: "ease-out" });
        A.glint.animate([
          { strokeDashoffset: A.len + A.glintLen, opacity: 0, offset: 0 },
          { opacity: .85, offset: .2 },
          { strokeDashoffset: -A.glintLen, opacity: 0, offset: 1 }
        ], { duration: 1500 * sp, delay: enter ? 900 * sp : 0, iterations: Infinity, easing: "ease-in-out" });
      } else if (spec.effect === "trail") {
        var startTrail = function () {
          if (!A.g.isConnected) return;
          var dash = Math.max(10, A.len * 0.34), gap = Math.max(12, A.len * 0.66), period = dash + gap;
          A.line.setAttribute("stroke-dasharray", dash + " " + gap);
          A.line.animate([{ strokeDashoffset: period }, { strokeDashoffset: 0 }],
            { duration: 950 * sp, iterations: Infinity, easing: "linear" });
        };
        if (enter) {
          var enterLine = A.line.getAnimations ? A.line.getAnimations()[0] : null;
          if (enterLine) enterLine.onfinish = startTrail;
          else setTimeout(startTrail, 360 * sp);
        } else startTrail();
      }
    } catch (e) {}
  }
  function arrowOut(A, fast) {
    var n = A.g;
    if (!n.parentNode) return;
    if (!animOn()) { n.remove(); return; }
    try {
      n.style.transformBox = "fill-box"; n.style.transformOrigin = "center";
      var an = fast
        ? n.animate([{ transform: "scale(1) rotate(0)", opacity: 1, filter: "blur(0)", offset: 0 }, { transform: "scale(.66) rotate(-3deg)", opacity: 1, filter: "blur(.5px)", offset: .72 }, { transform: "scale(0) rotate(-9deg)", opacity: 0, filter: "blur(2px)", offset: 1 }], { duration: 190 * speed(), easing: "cubic-bezier(.55,0,.8,.35)", fill: "forwards" })
        : n.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: .25, transform: "scale(.9)", filter: "blur(1px)", offset: .72 }, { opacity: 0, transform: "scale(.8)", filter: "blur(2px)" }], { duration: 280 * speed(), easing: "ease-in", fill: "forwards" });
      an.onfinish = function () { n.remove(); };
    } catch (e) { n.remove(); }
    setTimeout(function () { n.remove(); }, 900);
  }
  function ensureOvLayers() {
    if (!ovEl) {
      ovEl = document.createElementNS(OV_NS, "svg");
      ovEl.style.cssText = "position:fixed;z-index:2147482000;pointer-events:none;overflow:visible;";
      document.body.appendChild(ovEl);
      ovLayers = {}; ovGeom = ""; ovPos = "";
      ARROW_ORDER.forEach(function (k) {
        var g = svgEl("g", { "data-layer": k });
        ovLayers[k] = g;
        ovEl.appendChild(g);
      });
    }
  }
  function draw() {
    var board = getBoard(), keys = ARROW_ORDER;
    if (ovEl && !ovEl.isConnected) { ovEl = null; ovLayers = {}; arrows = { threat: null, best: null, think: null, benefit: null }; ovGeom = ""; ovPos = ""; }
    var hideArrows = cleanView;
    var want = {
      threat: (!hideArrows && board && cfg.showThreat && threat && !(cfg.mode === "study" && studyEnemyTurn)) ? threat : null,
      best: (!hideArrows && board && (cfg.showBest || cfg.mode === "study" || choice) && best) ? best : null,
      think: (!hideArrows && board && cfg.showThink && thinkMove && job && job.kind === "best" && !job.cancel) ? thinkMove : null,
      benefit: (!hideArrows && board && cfg.mode === "study" && studyPv.length > 2) ? { from: studyPv[2].slice(0, 2), to: studyPv[2].slice(2, 4) } : ((!hideArrows && board && choiceOpt) ? choiceOpt : null)
    };
    if (!want.threat && !want.best && !want.think && !want.benefit) {
      positionStudyBox();
      keys.forEach(function (k) { if (arrows[k]) { arrowOut(arrows[k], k === "think"); arrows[k] = null; } });
      var hasChild = ovEl && keys.some(function (k) { return ovLayers[k] && ovLayers[k].firstChild; });
      if (ovEl && !hasChild) { ovEl.remove(); ovEl = null; ovLayers = {}; ovGeom = ""; ovPos = ""; }
      return;
    }
    var white = isWhite(board), r = board.getBoundingClientRect(), s = r.width / 8;
    ensureOvLayers();
    var pos = [r.left, r.top, r.width, r.height].join("|");
    if (pos !== ovPos) {
      ovPos = pos;
      ovEl.setAttribute("width", r.width); ovEl.setAttribute("height", r.height);
      ovEl.style.left = r.left + "px"; ovEl.style.top = r.top + "px";
    }
    function c(q) {
      var f = q.charCodeAt(0) - 97, k = +q[1] - 1;
      return { x: (white ? f : 7 - f) * s + s / 2, y: (white ? 7 - k : k) * s + s / 2 };
    }
    var geom = s.toFixed(2) + "|" + white, noAnim = false;
    if (geom !== ovGeom) {
      keys.forEach(function (k) { if (arrows[k]) { arrows[k].g.remove(); arrows[k] = null; noAnim = true; } });
      ovGeom = geom;
    }
    keys.forEach(function (k) {
      var m = want[k], spec = ARROW[k];
      if (k === "best" && cfg.mode === "study" && studyEnemyTurn) spec = { col: "#ff4d4a", rim: "rgba(35,6,6,.55)", op: 0.82, w: 0.135, dash: false, pulse: 0, effect: "neon" };
      var sig = m ? (m.from + m.to + "|" + spec.col) : "", curA = arrows[k];
      if (curA && curA.sig === sig) return;
      if (curA) { arrowOut(curA, k === "think"); arrows[k] = null; }
      if (!m) return;
      var A = buildArrow(c(m.from), c(m.to), s, spec);
      A.sig = sig; ovLayers[k].appendChild(A.g); arrows[k] = A;
      arrowIn(A, spec, !noAnim);
    });
    positionStudyBox();
  }
  var drawRaf = 0;
  function drawSoon() {
    if (drawRaf) return;
    drawRaf = requestAnimationFrame(function () { drawRaf = 0; safe(draw)(); });
  }
  window.addEventListener("scroll", drawSoon, true);
  window.addEventListener("resize", drawSoon);

  // ---------- Theo dõi thay đổi bàn cờ tức thì (MutationObserver) ----------
  var observedBoard = null, boardObserver = null, boardResizeObserver = null, tickTimer = 0;
  function tickSoon() {
    if (tickTimer) return;
    tickTimer = setTimeout(function () { tickTimer = 0; safe(tick)(); }, 25);
  }
  function attachBoardObserver() {
    var board = getBoard();
    if (board === observedBoard) return;
    if (boardObserver) { try { boardObserver.disconnect(); } catch (e) {} boardObserver = null; }
    if (boardResizeObserver) { try { boardResizeObserver.disconnect(); } catch (e) {} boardResizeObserver = null; }
    observedBoard = board;
    if (!board) return;
    if (typeof MutationObserver !== "undefined") {
      boardObserver = new MutationObserver(function () { drawSoon(); tickSoon(); });
      boardObserver.observe(board, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }
    if (typeof ResizeObserver !== "undefined") {
      boardResizeObserver = new ResizeObserver(function () { drawSoon(); });
      boardResizeObserver.observe(board);
    }
    try {
      board.addEventListener("pointerdown", function (e) { mfxDown(e, board); }, true);
      board.addEventListener("pointermove", function (e) { mfxMove(e, board); }, true);
      board.addEventListener("pointerup", function (e) { mfxUp(); }, true);
      board.addEventListener("pointercancel", function (e) { mfxUp(); }, true);
    } catch (e) {}
    tickSoon();
  }

  // ---------- Vòng lặp chính ----------
  function tick() {
    var board = getBoard();
    if (!board) { best = null; threat = null; thinkMove = null; waitMe = false; cancelPlayTimer(); return status("không thấy bàn cờ"); }
    attachBoardObserver();
    var b = readBoard(board);
    if (b.count < 2) return;
    if (b.place === START) { if (!smartWasStart) smartReset(); smartWasStart = true; }
    else { smartWasStart = false; if (oppPhase === 0) { oppPhase = 1; oppPhaseAt = Date.now(); } }
    // Phong cấp: có hộp chọn quân thì xử lý xong đã, tuyệt đối không tính hay đi nước khác chen vào
    if (resolvePromotion()) return status("đang chờ chọn quân phong cấp...");
    if (lastRankPawn(b.g)) return status("đang phong cấp...");
    var white = isWhite(board);
    var forced = forceTurn > Date.now();
    var userTurn = forced ? true : myTurn(board, b, white);
    var stmWhite = cfg.mode === "study" ? (userTurn ? white : !white) : white;
    if (isPuz()) { try { pzWatch(b); if (userTurn) pzSync(b, white, castleStr(), epSquare(board, b, white)); } catch (e) {} }
    observe(b, userTurn ? white : !white);
    if (cfg.smart && isComputerPage() && !(isHumanEng() && cfg.alOn)) { smartSync(); showSmart(); }
    if (cfg.paused && !forced) return status("đang tạm dừng");
    if (!sf || !ready) return status(engineFail ? "engine lỗi, tải lại trang" : "engine đang tải...");

    if (playTimer) {
      if (cur && cur.place !== b.place) { cancelPlayTimer(); }
      else return;
    }

    if (choice) {
      if (forced || cfg.paused || cfg.mode === "study" || choice.place !== b.place) closeChoice();
      else return status("bạn chọn 1 trong 2 nước ngang nhau");
    }
    if (job) {
      if (job.cancel) {
        if (Date.now() - cancelAt > 3000) job = null;
        return status("đang dừng...");
      }
      if (job.ctx.place !== b.place) { stopJob(); return; }
      if (job.kind === "threat" && cfg.skipOn && turnAt && Date.now() - turnAt > cfg.skipMs) { stopJob(); lastKey = ""; return status("nghĩ lâu, bỏ dò đe doạ"); }
      // Engine nặng (Cực hạn) và lần tìm đầu tiên cần thêm thời gian khởi động; hết giờ thì chỉ bảo engine chốt nước
      // (vẫn dùng nước nó trả về), chỉ khi nó im lặng hẳn mới nạp lại engine.
      var maxPlay = isAutoMode() && job.kind === "best" && cur && cur.action === "play" && !(cfg.depth > 0);
      var autoBud = maxPlay ? autoMoveBudgetMs(cur) : 0;
      var lim = (maxPlay ? (autoBud > 0 ? autoBud : (isHumanEng() ? 15000 : Infinity)) : (cfg.depth > 0 ? 60000 : cfg.think)) + ((tcTimed() && engineWarm) ? 1500 : (engineActive === "max" ? 15000 : 8000)) + (engineWarm ? 0 : 20000);
      if (job.soft) {
        if (Date.now() - job.soft > 6000) {
          status("engine không phản hồi, đang nạp lại...");
          lastKey = ""; loadEngine(engineActive, true);
          return;
        }
        return status("đang chốt nước đi...");
      }
      if (maxPlay && autoBud === 0 && !isHumanEng() && !job.soft) {   // không giới hạn: chỉ chốt nước khi sắp hết giờ
        var mc = readMyClock();
        if (mc !== null && mc <= 4) { job.soft = Date.now(); if (sf) sf.postMessage("stop"); return status("sắp hết giờ, chốt nước tốt nhất đang có..."); }
      }
      if (Date.now() - jobAt > lim) {
        job.soft = Date.now();
        if (sf) sf.postMessage("stop");
        return status("hết giờ nghĩ, đang chốt nước đi...");
      }
      return status(job.kind === "threat" ? "đang dò đe doạ..." : "đang tính...");
    }

    if (cfg.mode !== "study" && !userTurn) {
      best = null; threat = null; waitMe = false; turnAt = 0;
      if ((cfg.smart || (cfg.abOn && cfg.ponder)) && !isPuz() && smartOppFor !== b.place) {
        smartOppFor = b.place;
        var oppW = !white, ocs = castleStr(), oep = epSquare(board, b, oppW);
        cur = { place: b.place, cs: ocs, ep: oep, half: T.half, full: T.full, white: oppW,
                key: b.place + (oppW ? "w" : "b") + ocs + oep, action: "opp", forced: false };
        runJob("opp");
        return status("chờ đối thủ (đang đo độ chính xác của họ)");
      }
      return status("chờ đối thủ");
    }
    if (cfg.mode === "study") studyEnemyTurn = !userTurn;
    if (cfg.mode === "manual" && !oneShot) { waitMe = true; return status("tới lượt bạn: bấm 'Đi 1 nước ngay'"); }
    waitMe = false;
    if (!turnAt) turnAt = Date.now();
    var skipNow = cfg.skipOn && Date.now() - turnAt > cfg.skipMs;

    var cs = castleStr(), ep = epSquare(board, b, stmWhite);
    var key = b.place + (stmWhite ? "w" : "b") + cs + ep;
    if (choiceDismissKey === key && !forced) return status("đã bỏ qua 2 nước ngang nhau – bấm 🔔 để bot tính lại");
    if ((cfg.mode === "hint" || cfg.mode === "study") && best && bestKey === key) return;
    if (key === lastKey && Date.now() - lastTime < 2500) return status("chờ bàn cờ cập nhật");
    lastKey = key; lastTime = Date.now(); oneShot = false;
    if (forced) forceTurn = 0;

    cur = {
      place: b.place, cs: cs, ep: ep, half: T.half, full: T.full,
      white: stmWhite, key: key,
      action: (!forced && (cfg.mode === "hint" || cfg.mode === "study")) ? "hint" : "play",
      forced: forced
    };
    best = null; threat = null; studyThreat = null;
    try { tcTurnStart(cur); } catch (e) {}
    if (forced) runJob("best");
    else if (cfg.mode === "study") {
      if (!cleanView) showStudyBox("📖 Chế độ học", "Đang phân tích thế cờ...");
      if (cfg.showThreat && !studyEnemyTurn && !skipNow && !inCheck(b.g, white)) runJob("threat");
      else runJob("best");
    }
    else if (cfg.showThreat && !skipNow && !isPuz() && !inCheck(b.g, white) && !(cfg.alOn && alOnComputer())) runJob("threat"); else runJob("best");
  }

  // ---------- Phong cấp & hai nước ngang nhau ----------
  // Lỗi cũ: bot bấm nước phong cấp, hộp chọn quân hiện ra chậm hơn 0.3s nên không được chọn -> bàn cờ đang ở
  // trạng thái "tốt nằm hàng cuối" -> bot tính ra một nước khác và bấm đè lên hộp -> huỷ phong cấp -> lặp mãi.
  // Giờ: còn hộp chọn quân hoặc còn tốt ở hàng cuối thì bot chỉ lo phong cấp, không tính/đi nước khác.
  function promoWindow() {
    var w = document.querySelectorAll(".promotion-window"), i;
    for (i = 0; i < w.length; i++) if (w[i].getClientRects().length && !host.contains(w[i])) return w[i];
    return null;
  }
  function lastRankPawn(g) { return g[0].indexOf("P") >= 0 || g[7].indexOf("p") >= 0; }
  function fireClickAt(p) {
    ["mousedown", "mouseup"].forEach(function (t) {
      var o = { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
      var stack = document.elementsFromPoint ? document.elementsFromPoint(p.x, p.y) : [document.elementFromPoint(p.x, p.y)];
      var target = null, i;
      for (i = 0; i < stack.length; i++) {
        var n = stack[i];
        if (n && n !== host && n !== ovEl && !host.contains(n)) { target = n; break; }
      }
      if (!target) return;
      target.dispatchEvent(new PointerEvent(t.replace("mouse", "pointer"), o));
      target.dispatchEvent(new MouseEvent(t, o));
    });
  }
  function clickPromoPiece(win, want) {
    var opts = [].slice.call(win.querySelectorAll(".promotion-piece"));
    if (!opts.length) return false;
    var re = new RegExp("(^|\\s)[wb]" + want + "(\\s|$)");
    var pick = opts.filter(function (o) { return re.test(o.className); })[0] || (want === "q" ? opts[0] : null);
    if (!pick) return false;
    var pr = pick.getBoundingClientRect();
    if (!pr.width) return false;
    fireClickAt({ x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 });
    pick.click();
    return true;
  }
  // true = đang có hộp chọn quân (bot đứng yên, chỉ lo chọn quân)
  function resolvePromotion() {
    var win = promoWindow(), now = Date.now();
    if (!win) {
      if (promoPending && (promoPending.clicked || now - promoPending.at > 5000)) promoPending = null;
      return false;
    }
    var want = (promoPending && now - promoPending.at < 15000) ? promoPending.piece : (cfg.autoQueen ? "q" : "");
    if (!want) return true;                              // bạn tự chọn quân: bot không chen vào
    if (cfg.paused && !promoPending) return true;
    if (now - promoLastClick < 450) return true;
    promoLastClick = now;
    if (clickPromoPiece(win, want)) {
      if (promoPending) promoPending.clicked = true;
      status("phong " + (STUDY_NAME[want] || want));
    }
    return true;
  }
  function watchPromotion() {
    var t0 = Date.now(), seen = false;
    (function loop() {
      if (Date.now() - t0 > 4000) return;
      var open = resolvePromotion();
      if (open) seen = true; else if (seen) return;
      setTimeout(safe(loop), 120);
    })();
  }

  // Chỉ dò 2 nước tốt nhất (MultiPV 2) khi mình có tốt sắp phong cấp (tốt ở hàng 7 với Trắng / hàng 2 với Đen)
  function wantMulti(c) {
    if (!c || c.action !== "play") return false;
    var rows = String(c.place).split("/"), row = c.white ? rows[1] : rows[6];
    return !!row && row.indexOf(c.white ? "P" : "p") >= 0;
  }
  var PROMO_TIE_CP = 15;   // chênh lệch điểm tối đa để coi là "ngang nhau"
  function isPromoUci(u) { return /^[a-h][1-8][a-h][1-8][qrbn]$/.test(u || ""); }
  function evLabel(l) {
    if (l.mate !== null) return l.mate > 0 ? "chiếu hết sau " + l.mate : "bất lợi: bị chiếu hết sau " + Math.abs(l.mate);
    return (l.score > 0 ? "+" : "") + (l.score / 100).toFixed(2);
  }
  function describeMove(g, uci) {
    var mv = parseUciMove(uci);
    if (!mv) return uci;
    var p = g[mv.fr][mv.fc], tgt = g[mv.tr][mv.tc];
    var s = (STUDY_NAME[String(p).toLowerCase()] || "Quân") + " " + mv.fromSq + " → " + mv.toSq;
    if (tgt) s += " (ăn " + (STUDY_NAME[tgt.toLowerCase()] || "quân") + ")";
    if (mv.promo) s += " · phong " + STUDY_NAME[mv.promo];
    return s;
  }
  // Hai nước tốt nhất ngang điểm và có ít nhất 1 nước là phong cấp -> trả về 2 lựa chọn, ngược lại null
  function pickTie(j, bestUci, g, white) {
    var L = j && j.mpv;
    if (!L || !L[1] || !L[2]) return null;
    var a = L[1], b = L[2];
    if (!a.pv || !b.pv || a.depth !== b.depth) return null;
    var ua = a.pv[0], ub = b.pv[0];
    if (!ua || !ub || ua.slice(0, 4) === ub.slice(0, 4)) return null;   // cùng một nước (chỉ khác quân phong) thì không hỏi
    if (!isPromoUci(ua) && !isPromoUci(ub)) return null;
    if (bestUci !== ua && bestUci !== ub) return null;
    var tie;
    if (a.mate !== null || b.mate !== null) tie = a.mate !== null && b.mate !== null && a.mate === b.mate;
    else tie = Math.abs(a.score - b.score) <= PROMO_TIE_CP;
    if (!tie) return null;
    var mine = white ? /[PNBRQK]/ : /[pnbrqk]/;
    function opt(u, l) {
      var mv = parseUciMove(u);
      if (!mv || !mine.test(g[mv.fr][mv.fc] || "")) return null;
      return { uci: u, from: mv.fromSq, to: mv.toSq, promo: mv.promo, text: describeMove(g, u), ev: evLabel(l) };
    }
    var oa = opt(ua, a), ob = opt(ub, b);
    if (!oa || !ob) return null;
    return bestUci === ub ? { a: ob, b: oa } : { a: oa, b: ob };
  }
  function openChoice(c, tie) {
    if (!choiceBox) { choiceBox = el("div", "hts-choice"); uiRoot.appendChild(choiceBox); }
    setHTML(choiceBox, "");
    choiceBox.appendChild(el("div", "hts-choice-t", "⚖ Hai nước ngang nhau – chọn 1 nước"));
    choiceBox.appendChild(el("div", "hts-choice-s", "🟩 nước 1 · 🟦 nước 2 (mũi tên trên bàn cờ). Bot sẽ đi nước bạn chọn."));
    choiceBox.appendChild(mkBtn("🟩 " + tie.a.text + "   [" + tie.a.ev + "]", function () { chooseMove(tie.a, c); }, "a"));
    choiceBox.appendChild(mkBtn("🟦 " + tie.b.text + "   [" + tie.b.ev + "]", function () { chooseMove(tie.b, c); }, "b"));
    choiceBox.appendChild(mkBtn("Bỏ qua (bấm 🔔 để bot tính lại sau)", function () {
      choiceDismissKey = c.key; closeChoice(); status("đã bỏ qua 2 nước ngang nhau");
    }));
    choice = { place: c.place, key: c.key };
    best = { from: tie.a.from, to: tie.a.to, promo: tie.a.promo };
    choiceOpt = { from: tie.b.from, to: tie.b.to };
    choiceBox.style.display = "block";
    placeChoice();
    soundBest();
    status("2 nước ngang nhau: chọn 1 nước");
    draw();
  }
  function closeChoice() {
    var had = !!choice;
    choice = null; choiceOpt = null;
    if (choiceBox) choiceBox.style.display = "none";
    if (had) best = null;
    draw();
  }
  function chooseMove(o, c) {
    var bd = getBoard();
    closeChoice();
    if (!bd || readBoard(bd).place !== c.place) { lastKey = ""; tickSoon(); return; }
    best = { from: o.from, to: o.to, promo: o.promo };
    lastKey = c.key; lastTime = Date.now();
    play(o.from, o.to, o.promo);
  }
  function placeChoice() {
    if (!choice || !choiceBox) return;
    var board = getBoard();
    if (!board) return;
    var r = board.getBoundingClientRect();
    var w = Math.min(Math.max(240, r.width - 12), window.innerWidth - 12);
    choiceBox.style.width = w + "px";
    choiceBox.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + (r.width - w) / 2)) + "px";
    var h = choiceBox.offsetHeight || 150, top = r.bottom + 6;
    if (top + h > window.innerHeight - 6) top = Math.max(6, window.innerHeight - h - 6);
    choiceBox.style.top = top + "px";
  }
  window.addEventListener("resize", placeChoice);
  window.addEventListener("scroll", placeChoice, true);

  // ---------- Hiệu ứng di chuyển quân (theo đặc tả chess.com style) ----------
  var mfxSuppressUntil = 0;
  var MF_EASE = "cubic-bezier(0.2,0.8,0.2,1)";
  function mfxDurMs() { if (!cfg.mfxOn) return 0; var T = { none: 0, fast: 90, med: 165, slow: 275 }; var d = T[cfg.mfxDur] || T.med; return d; }
  function mfxPos(board, q, white) {
    var rr = board.getBoundingClientRect(), s = rr.width / 8;
    var f = q.charCodeAt(0) - 97, k = +q[1] - 1;
    return { x: rr.left + (white ? f : 7 - f) * s + s / 2, y: rr.top + (white ? 7 - k : k) * s + s / 2 };
  }
  function mfxPieceAt(board, q, white) {
    var ps = board.querySelectorAll(".piece"), i, p, pc;
    for (i = 0; i < ps.length; i++) {
      p = ps[i]; if (sq(p) !== q) continue;
      pc = pieceCode(p); if (!pc || pc.charAt(0) !== (white ? "w" : "b")) continue;
      if (p.getBoundingClientRect().width) return p;
    }
    return null;
  }
  function mfxFly(piece, from, to, white, durMs) {
    var board = getBoard();
    if (!board || !piece || !cfg.mfxOn) return;
    var d = (typeof durMs === "number") ? durMs : mfxDurMs();
    if (d <= 0) return;
    var a = mfxPos(board, from, white), b = mfxPos(board, to, white), r = piece.getBoundingClientRect();
    var sx = a.x - r.width / 2, sy = a.y - r.height / 2;
    var ghost = piece.cloneNode(true);
    ghost.style.cssText += ";position:fixed!important;left:" + sx + "px!important;top:" + sy + "px!important;width:" + r.width + "px!important;height:" + r.height + "px!important;margin:0!important;z-index:2147482999!important;pointer-events:none!important;transform:none!important;transition:none!important;opacity:1!important;";
    document.body.appendChild(ghost);
    var dx = b.x - a.x, dy = b.y - a.y;
    try {
      var an = ghost.animate([{ transform: "translate(0px,0px)" }, { transform: "translate(" + dx + "px," + dy + "px)" }], { duration: d, easing: MF_EASE, fill: "forwards" });
      an.onfinish = function () { if (ghost.parentNode) ghost.remove(); };
      an.oncancel = function () { if (ghost.parentNode) ghost.remove(); };
      return an;
    } catch (e) { ghost.remove(); }
  }
  function mfxCastle(from, to, white, durMs) {
    if (Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) !== 2) return;
    if (to.charAt(1) !== from.charAt(1)) return;
    var diff = to.charCodeAt(0) - from.charCodeAt(0);
    var rk = String.fromCharCode(to.charCodeAt(0) + (diff > 0 ? 1 : -2)) + to[1];
    var rt = String.fromCharCode(to.charCodeAt(0) - (diff > 0 ? 1 : -2)) + to[1];
    var board = getBoard();
    if (!board) return;
    var re = mfxPieceAt(board, rk, white);
    if (re) mfxFly(re, rk, rt, white, durMs);
  }
  function mfxUserFly(uci, whiteMoved) {
    var board = getBoard();
    if (!board) return;
    var f = String(uci || ""), from = f.charAt(0) + f.charAt(1), to = f.charAt(2) + f.charAt(3);
    var white = !!whiteMoved;
    var el = mfxPieceAt(board, from, white);
    if (!el) return;
    mfxFly(el, from, to, white, mfxDurMs());
    if (Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2 && to.charAt(1) === from.charAt(1)) mfxCastle(from, to, white, mfxDurMs());
  }
  // kéo bằng chuột / cảm ứng: quân bám con trỏ, scale(1.08), nằm trên cùng
  var mfxDragEl = null, mfxDragBoard = null, mfxDragFrom = null, mfxDragMoved = false;
  function mfxUnder(e, board) {
    var ps = board.querySelectorAll(".piece"), i, p, rr;
    for (i = 0; i < ps.length; i++) {
      p = ps[i]; rr = p.getBoundingClientRect();
      if (e.clientX >= rr.left - 2 && e.clientX <= rr.right + 2 && e.clientY >= rr.top - 2 && e.clientY <= rr.bottom + 2) return p;
    }
    return null;
  }
  function mfxDown(e, board) { if (e.button > 0) return; var el = mfxUnder(e, board); if (!el) return; mfxDragEl = el; mfxDragBoard = board; mfxDragFrom = sq(el); mfxDragMoved = false; }
  function mfxMove(e, board) {
    if (!mfxDragEl || !mfxDragBoard || !cfg.mfxOn) return;
    // Let Chess.com keep control of the dragged piece position; scale is separate from its square transform.
    mfxDragEl.style.scale = "1.08";
    mfxDragEl.style.zIndex = "100";
    mfxDragMoved = true;
  }
  function mfxUp() {
    if (mfxDragEl) { mfxDragEl.style.scale = ""; mfxDragEl.style.zIndex = ""; }
    mfxDragEl = null; mfxDragBoard = null; mfxDragFrom = null; mfxDragMoved = false;
  }
  // ---------- Click nước đi ----------
  function play(from, to, promo) {
    var board = getBoard();
    if (!board) return;
    try { pzOnPlay(from, to, promo); } catch (e) {}
    try { if (turnAt && tcSpentTurn !== turnAt) { tcSpentTurn = turnAt; tcSpent += Date.now() - turnAt; } } catch (e) {}
    var white = isWhite(board);
    var r = board.getBoundingClientRect(), s = r.width / 8;
    function pos(q) {
      var f = q.charCodeAt(0) - 97, k = +q[1] - 1;
      var ox = cfg.humanClick ? (Math.random() - 0.5) * s * 0.36 : 0;
      var oy = cfg.humanClick ? (Math.random() - 0.5) * s * 0.36 : 0;
      return { x: r.left + (white ? f : 7 - f) * s + s / 2 + ox, y: r.top + (white ? 7 - k : k) * s + s / 2 + oy };
    }
    function fire(t, p) {
      var o = { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y,
                button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
      var stack = document.elementsFromPoint ? document.elementsFromPoint(p.x, p.y) : [document.elementFromPoint(p.x, p.y)];
      var target = null, i;
      for (i = 0; i < stack.length; i++) {
        var n = stack[i];
        if (n && n !== host && n !== ovEl && !host.contains(n)) { target = n; break; }
      }
      if (!target) target = board;
      target.dispatchEvent(new PointerEvent(t.replace("mouse", "pointer"), o));
      target.dispatchEvent(new MouseEvent(t, o));
    }
    var a = pos(from), b = pos(to);
    // giả lập tư duy / Allie: quân đã được chọn sẵn lúc đang nghĩ -> chỉ cần bấm ô đến
    var preSel = false;
    try { preSel = !!((cfg.thinkSim || alPreSel) && simSel === from && simSelPlace && readBoard(board).place === simSelPlace); } catch (e) { preSel = false; }
    if (!preSel && abPreGate && !abPreGate.done && cur && abPreGate.key === from + "@" + cur.place) preSel = true;   // chuột đang trượt tới quân
    simReset(); alPreSel = false;
    status("đi " + from + " → " + to);
    var mfxSrc = mfxPieceAt(board, from, white);
    mfxSuppressUntil = Date.now() + 4000;
    function afterTarget() {
      lastTime = Date.now();
      if (mfxSrc) mfxFly(mfxSrc, from, to, white, mfxDurMs());
      if (Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2 && to.charAt(1) === from.charAt(1)) mfxCastle(from, to, white, mfxDurMs());
      if (promo) {
        promoPending = { piece: promo.toLowerCase(), at: Date.now(), clicked: false };
        setTimeout(safe(watchPromotion), 120);
      }
    }
    if (cfg.abOn && cfg.abMouse && AB) {
      // Chuột người: tới quân → nhấn → tới ô đích → nhấn. Không nhảy tức thì.
      var clicked = false;
      function toTarget() {
        if (clicked || !board.isConnected) return;
        clicked = true;
        abClickAt(board, b.x, b.y, afterTarget);
      }
      if (preSel) {
        var waited = 0;
        (function waitSel() {
          if (!board.isConnected) return;
          if (simSel === from || (abPreGate && abPreGate.done)) { toTarget(); return; }
          if (waited > 900) {
            // Chưa chọn được quân kịp: làm đủ hai bước thay vì bấm ô đích vô ích
            if (simSel === from) { toTarget(); return; }   // vừa chọn xong trong lúc chờ
            abClickAt(board, a.x, a.y, function () {
              if (!board.isConnected) return;
              simSel = from; simSelPlace = cur ? cur.place : ""; simLastClick = Date.now();
              setTimeout(safe(toTarget), Math.round(110 + Math.random() * 140));
            });
            return;
          }
          waited += 30; setTimeout(safe(waitSel), 30);
        })();
      } else {
        if (simSel === from && simSelPlace) { setTimeout(safe(toTarget), Math.round(80 + Math.random() * 120)); return; }   // đã chọn sẵn trong lúc chờ
        abClickAt(board, a.x, a.y, function () {
          if (!board.isConnected) return;
          simSel = from; simSelPlace = cur ? cur.place : ""; simLastClick = Date.now();
          setTimeout(safe(toTarget), Math.round(110 + Math.random() * 140));
        });
      }
      return;
    }
    var betweenMs = cfg.humanClick ? Math.round(130 + Math.random() * 140) : 200;
    if (preSel) betweenMs = 0;
    else { fire("mousedown", a); fire("mouseup", a); }
    setTimeout(safe(function () {
      fire("mousedown", b); fire("mouseup", b);
      afterTarget();
    }), betweenMs);
  }

  // ---------- Tự chơi lại (CHỈ với bot, trang /play/computer) ----------
  var DLG = '[role="dialog"],[class*="modal"],[class*="game-over"],[class*="gameover"]';

  // ---------- Ván mới / kết quả ván (cho phá chuỗi thắng, cố ý sai, chơi thông minh) ----------
  // Mức ngắt chuỗi thắng: bật cả hai -> ngẫu nhiên trong [tối thiểu, tối đa]; bật một -> đúng mức đó; tắt hết -> 0
  function pickStreakGoal() {
    var mn = Math.max(1, Math.round(+cfg.streakMin) || 1), mx = Math.max(1, Math.round(+cfg.streakMax) || 1);
    if (cfg.streakMinOn && cfg.streakMaxOn) { if (mn > mx) mn = mx; return mn + Math.floor(Math.random() * (mx - mn + 1)); }
    if (cfg.streakMaxOn) return mx;
    if (cfg.streakMinOn) return mn;
    return 0;
  }
  function onNewGame() {
    rageReset(); simReset(); simKey = ""; tcS0 = 0; tcSpent = 0; tcSpentTurn = 0; tcPh = null;
    mistakesMade = 0; overRecorded = false; saboEval = 0; saboDropMax = 0; saboRerunKey = ""; saboPlan = null; saboState = "";
    smartReset();
    alReset();
    abReset();
    var en = !!(cfg.streakOn && (cfg.streakMinOn || cfg.streakMaxOn));
    if (!en) cfg.streakGoal = 0;
    else if (!(cfg.streakGoal > 0)) cfg.streakGoal = pickStreakGoal();   // mỗi chuỗi thắng chọn một mức ngắt, giữ nguyên đến khi chuỗi đứt
    var next = (en && cfg.streakGoal > 0 && (+cfg.winStreak || 0) >= cfg.streakGoal) ? (Math.random() < 0.65 ? "lose" : "draw") : "";
    if (cfg.sabo !== next) { cfg.sabo = next; }
    if (next) saboPlan = saboNewPlan();
    save();
    showTension();
    if (next) status("ván này phá chuỗi: bot chơi Elo thấp hơn đối thủ, thua/hoà tự nhiên (" + (next === "draw" ? "hướng hoà" : "hướng thua") + ")");
  }
  var RE_OVER_WIN = /bạn đã (đánh bại|thắng)|bạn thắng|you (have )?(won|beat)|you win|opponent (has )?resigned|opponent resigns|đối thủ (đã )?(đầu hàng|bỏ cuộc|xin thua)/i;
  var RE_OVER_DRAW = /hòa|hoà|\bdraw\b|stalemate|bế tắc/i;
  var RE_OVER_LOSE = /đánh bại bạn|thắng bạn|bạn (đã )?thua|you (lost|lose)|beat you|thua cuộc|defeat/i;
  var RE_OVER_BTN = /xem lại ván|game review|rematch|tái đấu|chơi lại|play again|bot mới|new bot/i;
  function readGameOver() {
    var dl = [].slice.call(document.querySelectorAll(DLG)).filter(function (x) {
      return x.getClientRects().length && !host.contains(x) && !panel.contains(x) && !root.contains(x);
    }), i, t;
    for (i = 0; i < dl.length; i++) {
      t = txt(dl[i]);
      if (!t) continue;
      if (RE_OVER_WIN.test(t)) return "win";
      if (RE_OVER_BTN.test(t)) {
        if (RE_OVER_DRAW.test(t) && !RE_OVER_LOSE.test(t)) return "draw";
        return "lose";   // có hộp kết thúc ván mà không phải thắng: thua hoặc hoà đều làm đứt chuỗi thắng
      }
      if (RE_OVER_LOSE.test(t)) return "lose";
    }
    return "";
  }
  function readGameOverReason() {
    var ds = [].slice.call(document.querySelectorAll(DLG)), i, t;
    for (i = 0; i < ds.length; i++) {
      if (!ds[i].getClientRects().length || host.contains(ds[i]) || panel.contains(ds[i]) || root.contains(ds[i])) continue;
      t = txt(ds[i]);
      if (/opponent (has )?resigned|opponent resigns|đối thủ (đã )?(đầu hàng|bỏ cuộc|xin thua)/i.test(t)) return "Đối thủ đầu hàng";
      if (/won on time|hết giờ|time out|timeout/i.test(t)) return "Đối thủ hết giờ";
    }
    return "";
  }
  function checkGameOver() {
    var r = readGameOver();
    if (!r) { overRecorded = false; return; }
    if (overRecorded) return;
    overRecorded = true;
    var prevStreak = +cfg.winStreak || 0;
    recordGame();
    var endReason = readGameOverReason();
    markGameResult(r, endReason);
    if (r !== "win") cfg.streakAdj = 0;   // chuỗi đứt: bỏ phần cộng tay
    var hs = streakFromHistory();
    // lịch sử có ván đã ghi kết quả -> lấy theo lịch sử; không ghi được ván này (vd. ván quá ngắn) -> cộng dồn như cũ
    var saved_ = false; try { var ga = gamesLoad(), q; for (q = 0; q < ga.length; q++) if (ga[q].id === T.gid && ga[q].res) saved_ = true; } catch (e) {}
    cfg.winStreak = saved_ ? hs : (r === "win" ? prevStreak + 1 : 0);
    if (r !== "win") cfg.streakGoal = 0;   // chuỗi đã đứt: ván sau chọn mức ngắt mới cho chuỗi mới
    var wasSabo = cfg.sabo;
    cfg.sabo = "";
    save();
    syncs.forEach(function (f) { f(); });
    status("hết ván (" + (r === "win" ? "thắng" : r === "draw" ? "hoà" : "thua") + (endReason ? " · " + endReason : "") + "), chuỗi thắng: " + cfg.winStreak + (wasSabo && r === "win" ? " (phá chuỗi chưa thành, ván sau thử lại)" : ""));
  }

  setTimeout(safe(introPop), 60);
  setInterval(safe(mount), 1500);
  setInterval(safe(updateFab), 200);
  setInterval(safe(draw), 250);
  setInterval(safe(tick), 600);
  // 12.1: quét nhanh hơn khi bật (phản ứng với nước địch sớm hơn ~350 ms)
  setInterval(safe(function () { if (cfg.fastPoll && !cfg.paused) tick(); }), 250);
  setInterval(safe(checkGameOver), 700);
  setInterval(safe(placeChoice), 300);
  setInterval(safe(simThink), 150);
  // 12.1: cập nhật bảng Antiban
  setInterval(safe(abShow), 1500);

  // Tự bấm các nút đã chọn (bản tối ưu)
  // - Mỗi nút chỉ bấm 1 lần cho mỗi lần xuất hiện; bấm xong mà nút còn đó thì thử lại tối đa 2 lần (sau 2.5s rồi 6s) rồi thôi.
  // - Chỉ bấm khi nút thật sự bấm được: hiện rõ, không bị che, không bị vô hiệu, đã đứng yên >= 0.4s.
  // - Không bấm khi: menu đang mở, tab đang ẩn, bạn vừa chạm/gõ phím trong 1.2s, hoặc vừa tự bấm nút khác dưới 1.5s.
  // - Chống kẹt: một nhãn bị bấm quá 5 lần trong 60s thì nghỉ 60s.
  var acState = new WeakMap(), acTracked = [], acHist = {}, acMute = {}, acLastAny = 0, acUser = 0;
  ["pointerdown", "keydown", "wheel", "touchstart"].forEach(function (t) {
    window.addEventListener(t, function (e) { if (e.isTrusted) acUser = Date.now(); }, true);
  });
  function acReady(x) {
    if (x.disabled || x.hasAttribute("hidden") || x.getAttribute("aria-disabled") === "true") return false;
    var r = x.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) return false;
    var cs = getComputedStyle(x);
    if (cs.visibility === "hidden" || cs.display === "none" || cs.pointerEvents === "none" || +cs.opacity < 0.1) return false;
    var cx = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2));
    var cy = Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height / 2));
    var top = document.elementFromPoint(cx, cy);
    if (!top) return false;
    // lớp con/cha/cùng nút đều tính là không bị che (chess.com hay lồng span, icon trong nút)
    return top === x || x.contains(top) || (top.closest && top.closest("button,a,[role='button']") === x);
  }
  // bấm như người thật: chuỗi pointer/mouse rồi click (một số nút của trang không nhận click() trần)
  function realClick(x) {
    var r = x.getBoundingClientRect(), o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    try {
      ["pointerover", "pointerenter", "mouseover", "pointerdown", "mousedown"].forEach(function (t) {
        x.dispatchEvent(t.indexOf("pointer") === 0 && typeof PointerEvent === "function" ? new PointerEvent(t, o) : new MouseEvent(t.replace("pointer", "mouse"), o));
      });
      if (x.focus) x.focus({ preventScroll: true });
      ["pointerup", "mouseup"].forEach(function (t) {
        x.dispatchEvent(t.indexOf("pointer") === 0 && typeof PointerEvent === "function" ? new PointerEvent(t, o) : new MouseEvent(t.replace("pointer", "mouse"), o));
      });
    } catch (e) {}
    x.click();
  }
  // thời gian chờ ngẫu nhiên (ms) trong [tối thiểu, tối đa] sau khi phát hiện nút
  function acWait() {
    var a = Math.max(0, +cfg.clickMin || 0), b = Math.max(a, +cfg.clickMax || 0);
    return a + Math.random() * (b - a);
  }
  function autoClick() {
    if (!cfg.clickOn || cfg.paused || document.hidden || !cfg.clickList.length) return;
    if (panel.style.display !== "none" || fx) return;   // đang mở menu: không tự bấm
    var now = Date.now();
    if (now - acUser < 700 || now - acLastAny < 1200) return;
    var list = cfg.clickList;
    var ready = visibleButtons().filter(function (x) { return list.indexOf(btnLabel(x)) >= 0 && acReady(x); });
    // Nút biến mất > 1s thì lần sau hiện lại được tính là lần xuất hiện mới
    acTracked = acTracked.filter(function (x) {
      var st = acState.get(x);
      if (!st) return false;
      if (ready.indexOf(x) >= 0) { st.goneAt = 0; return true; }
      if (!st.goneAt) st.goneAt = now;
      if (now - st.goneAt > 1000) { acState.delete(x); return false; }
      return true;
    });
    for (var i = 0; i < ready.length; i++) {
      var x = ready[i], l = btnLabel(x), st = acState.get(x);
      if (acMute[l] && now < acMute[l]) continue;
      var r = x.getBoundingClientRect();
      var sig = Math.round(r.left) + "," + Math.round(r.top) + "," + Math.round(r.width) + "," + Math.round(r.height);
      if (!st) { st = { sig: sig, since: now, clicks: 0, next: 0, goneAt: 0, born: now, wait: acWait() }; acState.set(x, st); acTracked.push(x); }
      if (st.sig !== sig) { st.sig = sig; st.since = now; }   // nút còn đang chuyển động
      if (st.clicks >= 3 && now - (st.last || 0) > 20000) { st.clicks = 0; st.born = now; st.wait = acWait(); }   // nút vẫn còn đó sau 20s thì cho thử lại
      if (now - st.since < 250 || now - st.born < st.wait || now < st.next || st.clicks >= 3) continue;   // chờ đủ thời gian ngẫu nhiên sau khi phát hiện nút
      var h = acHist[l] = (acHist[l] || []).filter(function (t) { return now - t < 60000; });
      if (h.length >= 5) {
        acMute[l] = now + 60000;
        status("tự bấm: nút '" + l.slice(0, 20) + "' bị bấm lặp nhiều lần, nghỉ 60s");
        continue;
      }
      st.clicks++; st.last = now;
      st.next = now + (st.clicks === 1 ? 2500 : 6000);
      h.push(now); acLastAny = now;
      status("tự bấm: " + l);
      realClick(x);
      return;
    }
  }
  setInterval(safe(autoClick), 1000);
  setInterval(safe(function () {
    if (cfg.autoProbe && panel.style.display !== "none") renderProbe(false);
  }), 150);
})();
