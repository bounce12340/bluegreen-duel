// 公平性檢測（比 sim.mjs 更完整）：靜態對稱檢查＋多種情境的大量模擬，每個勝率都附 95% 信賴區間。
// 用法：node tools/fairness.mjs [規模倍數，預設 1] [今天日期，預設今天] > 報告.md
// 規模 1 約跑 5 萬局，需要幾分鐘。
import { createGame, availableUlts, useUlt, canBurst, endTurn, respond } from '../site/js/engine.js';
import { aiStep, aiRespond, newProfile, aiChoosePolicy, observeEvents } from '../site/js/ai.js';
import { CARDS, ULTS, POLICIES, VENUES } from '../site/js/cards.js';

const K = +(process.argv[2] || 1);
const TODAY = process.argv[3] || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const n = (x) => Math.round(x * K);
const out = [];
const log = (s = '') => { out.push(s); };
const pct = (w, t) => (t ? (100 * w / t).toFixed(1) + '%' : '-');
const ci = (w, t) => { if (!t) return '-'; const p = w / t; const h = 1.96 * Math.sqrt(p * (1 - p) / t); return `${(100 * p).toFixed(1)}%（±${(100 * h).toFixed(1)}）`; };
const within = (w, t, lo, hi) => { const p = w / t; const h = 1.96 * Math.sqrt(p * (1 - p) / t); return p + h >= lo && p - h <= hi; };
const verdicts = [];
const verdict = (ok, label) => { verdicts.push([ok, label]); return ok ? '✅' : '⚠️'; };
const other = (s) => (s === 'blue' ? 'green' : 'blue');

// ── 一局模擬：每一方可以有不同的「玩家設定」 ──
// cfg = { ease: 0~3, ult: 'ai'|'first'|'random'|ultId, policy: 'best'|'random'|policyId }
function playGame(seed, cfg = {}, { today = TODAY, firstSide, onRound } = {}) {
  const s = createGame({ seed, today, firstSide });
  const prof = { blue: newProfile(), green: newProfile() };
  for (const side of ['blue', 'green']) {
    const c = cfg[side] || {};
    if (c.policy && c.policy !== 'best' && c.policy !== 'random') {
      s.offers[side] = [c.policy]; // 指定策略：可選清單只放這一張
      aiChoosePolicy(s, side, { mode: 'best' });
    } else aiChoosePolicy(s, side, { mode: c.policy || 'best' });
  }
  let lastRound = 0;
  while (!s.over) {
    s.events = [];
    const side = s.current, c = cfg[side] || {}, oc = cfg[other(side)] || {};
    if (onRound && s.round !== lastRound) { onRound(s, lastRound); lastRound = s.round; }
    // 大絕招：玩家設定不是 ai 時，先照設定發動
    if (c.ult && c.ult !== 'ai' && !s.pending && canBurst(s, side)) {
      const av = availableUlts(s, side);
      let u = null;
      if (c.ult === 'first') u = av[0];
      else if (c.ult === 'random') u = av[Math.floor(Math.random() * av.length)];
      else u = av.find((x) => x.id === c.ult);
      if (u) useUlt(s, side, u.id);
    }
    for (let guard = 0; guard < 14 && !s.over && s.current === side; guard++) {
      const a = aiStep(s, side, prof[side], { ease: c.ease || 0 });
      if (!a) break;
      if (s.pending) {
        const before = s.events.length;
        respond(s, other(side), aiRespond(s, other(side), { profile: prof[other(side)], ease: oc.ease || 0 }));
        const evs = s.events.slice(before);
        observeEvents(prof[side], evs, other(side)); observeEvents(prof[other(side)], evs, side);
      }
    }
    if (!s.over && s.current === side) endTurn(s);
  }
  return s;
}

function batch(N, seed0, cfg, opts) {
  const r = { blue: 0, green: 0, draw: 0, N };
  for (let i = 0; i < N; i++) r[playGame(seed0 + i, cfg, opts).winner]++;
  return r;
}

const t0 = Date.now();
log(`# 藍綠攻防戰 公平性檢測報告`);
log();
log(`- 產生時間：${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}（台北）`);
log(`- 卡池日期：${TODAY}（時事卡依這天是否在上架期間決定）；另有一組「含全部時事卡」`);
log(`- 勝率後面括號是 95% 信賴區間。平手另計，不算任何一方勝。`);
log();

// ── 1. 靜態對稱檢查 ──
log(`## 1. 卡牌與大絕招的對稱檢查（不用模擬，直接比對資料）`);
log();
const side = (sd) => CARDS.filter((c) => c.side === sd);
const B = side('blue'), G = side('green');
const strip = (c) => JSON.stringify({ type: c.type, cost: c.cost, rarity: c.rarity, combo: c.combo || null, fx: c.fx });
let pairOk = B.length === G.length;
const pairRows = [];
for (let i = 0; i < Math.max(B.length, G.length); i++) {
  const b = B[i], g = G[i];
  const same = b && g && strip({ ...b, fx: { ...b.fx, summon: b.fx.summon && { ...b.fx.summon, name: '' } } }) === strip({ ...g, fx: { ...g.fx, summon: g.fx.summon && { ...g.fx.summon, name: '' } } });
  if (!same) pairOk = false;
  pairRows.push(`| ${b ? b.name : '（缺）'} | ${g ? g.name : '（缺）'} | ${b ? `${b.type}・${b.cost} 點・${b.rarity}` : ''} | ${same ? '✅ 相同' : '❌ 不同'} |`);
}
log(`藍方 ${B.length} 張、綠方 ${G.length} 張、共用 ${side('shared').length} 張（雙方都從共用卡池抽）。依順序配對，比對類型、費用、稀有度、連擊系列與效果數值：${(pairOk ? '✅ 全部相同' : '有效果不同的卡，見下方鏡像實驗')}`);
log();
log(`| 藍方 | 綠方 | 類型・費用・稀有度 | 效果 |`);
log(`|---|---|---|---|`);
pairRows.forEach((r) => log(r));
log();
log(`大絕招（每方 3 招，依序配對）：`);
log();
log(`| 藍方 | 綠方 | 效果是否相同 |`);
log(`|---|---|---|`);
for (let i = 0; i < 3; i++) {
  const b = ULTS.blue[i], g = ULTS.green[i];
  const same = (b.id === 'u_team' && g.id === 'u_birds');
  log(`| ${b.name}（${b.text}） | ${g.name}（${g.text}） | ${same ? '相同（只有名字不同）' : '刻意不同，靠下面第 5 節的模擬確認強度相近'} |`);
}
log();

// ── 1b. 效果不同的那一對卡：把它改成兩邊一樣，看整體勝率會不會變 ──
{
  const diff = [];
  for (let i = 0; i < Math.min(B.length, G.length); i++) if (strip(B[i]) !== strip(G[i]) && !(B[i].fx.summon && G[i].fx.summon)) diff.push([B[i], G[i]]);
  if (diff.length) {
    log(`### 效果不同的卡：鏡像實驗`);
    log();
    log(`上表有 ${diff.length} 對卡費用、稀有度相同但效果不同。實驗方法：把藍方那張的效果暫時改成跟綠方一樣（雙方完全對稱），再跟原本的規則比較藍方勝率。如果差不多，代表這對卡的差異不影響公平。`);
    log();
    const N = n(8000);
    const base = batch(N, 7000000, {}, {});
    log(`| 藍方卡 | 綠方卡 | 原規則藍方勝率 | 改成對稱後藍方勝率 | 差距 | 判定（≤ 2.5 點） |`);
    log(`|---|---|---|---|---|---|`);
    for (const [b, g] of diff) {
      const keep = b.fx, keepText = b.text;
      b.fx = { ...g.fx };
      const mir = batch(N, 7000000, {}, {});
      b.fx = keep; b.text = keepText;
      const d = Math.abs(base.blue - mir.blue) / N * 100;
      log(`| ${b.name}（${b.short || b.text}） | ${g.name}（${g.short || g.text}） | ${ci(base.blue, N)} | ${ci(mir.blue, N)} | ${d.toFixed(1)} 點 | ${verdict(d <= 2.5, `卡牌差異 ${b.name} vs ${g.name}`)} |`);
    }
    log();
  }
}

// ── 2. 整體勝率 ──
log(`## 2. 電腦對電腦：整體勝率`);
log();
{
  const N = n(10000);
  const a = batch(N, 100000, {}, {});
  const b = batch(n(5000), 200000, {}, { today: 'all' });
  log(`| 卡池 | 局數 | 藍方勝 | 綠方勝 | 平手 | 判定（45–55% 內） |`);
  log(`|---|---|---|---|---|---|`);
  log(`| 目前上線（${TODAY}） | ${N} | ${ci(a.blue, N)} | ${ci(a.green, N)} | ${pct(a.draw, N)} | ${verdict(within(a.blue, N, 0.45, 0.55), '整體勝率（目前卡池）')} |`);
  log(`| 含全部時事卡 | ${b.N} | ${ci(b.blue, b.N)} | ${ci(b.green, b.N)} | ${pct(b.draw, b.N)} | ${verdict(within(b.blue, b.N, 0.45, 0.55), '整體勝率（含時事卡）')} |`);
  log();
}

// ── 3. 先後手 × 陣營 ──
log(`## 3. 先手、後手分開看`);
log();
{
  const N = n(4000);
  const bf = batch(N, 300000, {}, { firstSide: 'blue' });
  const gf = batch(N, 400000, {}, { firstSide: 'green' });
  log(`| 情境 | 局數 | 藍方勝 | 綠方勝 |`);
  log(`|---|---|---|---|`);
  log(`| 藍方先手 | ${N} | ${ci(bf.blue, N)} | ${ci(bf.green, N)} |`);
  log(`| 綠方先手 | ${N} | ${ci(gf.blue, N)} | ${ci(gf.green, N)} |`);
  const firstWin = bf.blue + gf.green, total = 2 * N;
  log();
  log(`先手方勝率 ${ci(firstWin, total)}：${verdict(within(firstWin, total, 0.45, 0.55), '先手優勢')}（45–55% 內算公平）`);
  log();
}

// ── 4. 隨機種子分段穩定度 ──
log(`## 4. 換一批亂數再跑（10 段，每段 ${n(1000)} 局）`);
log();
{
  const rates = [];
  for (let k = 0; k < 10; k++) { const r = batch(n(1000), 1000000 + k * 100000, {}, {}); rates.push(r.blue / r.N); }
  const mn = Math.min(...rates), mx = Math.max(...rates);
  log(`藍方勝率每段：${rates.map((x) => (100 * x).toFixed(1) + '%').join('、')}`);
  log();
  log(`最低 ${(100 * mn).toFixed(1)}%、最高 ${(100 * mx).toFixed(1)}%：${verdict(mn >= 0.44 && mx <= 0.56, '分段穩定')}（每段都在 44–56% 內算穩定；每段只有 ${n(1000)} 局，±3% 的跳動是正常的）`);
  log();
}

// ── 5. 大絕招逐招比較 ──
log(`## 5. 大絕招：指定某一方每次都用同一招（對手是正常電腦）`);
log();
log(`同一列的兩招是同一個位置的對應招；兩邊勝率差距小，代表那一對招式強度相近。`);
log();
{
  const N = n(3000);
  log(`| 藍方固定用 | 藍方勝率 | 綠方固定用 | 綠方勝率 | 差距 | 判定（差距 ≤ 6 點） |`);
  log(`|---|---|---|---|---|---|`);
  for (let i = 0; i < 3; i++) {
    const bu = ULTS.blue[i], gu = ULTS.green[i];
    const rb = batch(N, 2000000 + i * 10000, { blue: { ult: bu.id } }, {});
    const rg = batch(N, 2000000 + i * 10000, { green: { ult: gu.id } }, {});
    const pb = rb.blue / N, pg = rg.green / N, d = Math.abs(pb - pg) * 100;
    log(`| ${bu.name} | ${ci(rb.blue, N)} | ${gu.name} | ${ci(rg.green, N)} | ${d.toFixed(1)} 點 | ${verdict(d <= 6, `大絕招 ${bu.name} vs ${gu.name}`)} |`);
  }
  log();
}

// ── 6. 模擬真人玩家 vs 電腦（兩邊各選一次） ──
log(`## 6. 模擬「真人玩家」對電腦，選藍或選綠有沒有差`);
log();
log(`真人玩家用電腦的邏輯出牌，但刻意設成比較弱的版本（放水等級、或大絕招總是點清單第一個、或隨便點），對手是正常電腦。同一種玩家選藍、選綠的勝率應該接近。`);
log();
{
  const N = n(3000);
  const styles = [
    ['跟電腦一樣強', { ease: 0, ult: 'ai' }],
    ['大絕招總是點第一個', { ease: 0, ult: 'first' }],
    ['大絕招隨便點', { ease: 0, ult: 'random' }],
    ['普通玩家（放水 1）', { ease: 1, ult: 'random' }],
    ['新手（放水 3）', { ease: 3, ult: 'first' }],
  ];
  log(`| 玩家類型 | 選藍方勝率 | 選綠方勝率 | 差距 | 判定（差距 ≤ 6 點） |`);
  log(`|---|---|---|---|---|`);
  styles.forEach(([name, c], k) => {
    const rb = batch(N, 3000000 + k * 10000, { blue: c }, {});
    const rg = batch(N, 3000000 + k * 10000, { green: c }, {});
    const d = Math.abs(rb.blue - rg.green) / N * 100;
    log(`| ${name} | ${ci(rb.blue, N)} | ${ci(rg.green, N)} | ${d.toFixed(1)} 點 | ${verdict(d <= 6, `真人模擬：${name}`)} |`);
  });
  log();
}

// ── 7. 競選策略 × 陣營 ──
log(`## 7. 競選策略：同一張策略給藍方用、給綠方用`);
log();
{
  const N = n(1500);
  log(`| 策略 | 藍方拿 | 綠方拿 | 差距 | 判定（差距 ≤ 8 點） |`);
  log(`|---|---|---|---|---|`);
  POLICIES.forEach((p, k) => {
    const rb = batch(N, 4000000 + k * 10000, { blue: { policy: p.id } }, {});
    const rg = batch(N, 4000000 + k * 10000, { green: { policy: p.id } }, {});
    const d = Math.abs(rb.blue - rg.green) / N * 100;
    log(`| ${p.icon}${p.name} | ${ci(rb.blue, N)} | ${ci(rg.green, N)} | ${d.toFixed(1)} 點 | ${verdict(d <= 8, `策略 ${p.name}`)} |`);
  });
  log();
  log(`（對手用自己最佳的策略；這裡看的是「同一張策略在兩個陣營手上效果是否一樣」，不是策略之間誰強。每格 ${N} 局，±2.5 點以內的差距屬於亂數誤差。）`);
  log();
}

// ── 8. 場地事件 × 陣營 ──
log(`## 8. 場地事件出現時，藍方勝率`);
log();
{
  const N = n(8000);
  const st = {};
  for (let i = 0; i < N; i++) {
    const seen = new Set();
    const s = playGame(5000000 + i, {}, { onRound: (g) => { if (g.venue) seen.add(g.venue.id); } });
    for (const v of seen) { st[v] = st[v] || { n: 0, b: 0 }; st[v].n++; if (s.winner === 'blue') st[v].b++; }
  }
  log(`| 場地事件 | 出現局數 | 藍方勝率 | 判定（44–56% 內） |`);
  log(`|---|---|---|---|`);
  for (const v of VENUES) { const x = st[v.id] || { n: 0, b: 0 }; log(`| ${v.icon}${v.name} | ${x.n} | ${ci(x.b, x.n)} | ${x.n ? verdict(within(x.b, x.n, 0.44, 0.56), `場地 ${v.name}`) : '-'} |`); }
  log();
}

// ── 9. 落後翻盤 ──
log(`## 9. 落後能不能翻盤（第 6 回合開始時落後 10 人以上）`);
log();
{
  const N = n(8000);
  const st = { blue: { n: 0, w: 0 }, green: { n: 0, w: 0 } };
  for (let i = 0; i < N; i++) {
    let behind = null;
    const s = playGame(6000000 + i, {}, { onRound: (g) => { if (g.round === 6 && !behind) { const d = g.players.blue.supporters - g.players.green.supporters; if (d <= -10) behind = 'blue'; else if (d >= 10) behind = 'green'; } } });
    if (behind) { st[behind].n++; if (s.winner === behind) st[behind].w++; }
  }
  log(`| 落後方 | 局數 | 翻盤勝率 |`);
  log(`|---|---|---|`);
  log(`| 藍方 | ${st.blue.n} | ${ci(st.blue.w, st.blue.n)} |`);
  log(`| 綠方 | ${st.green.n} | ${ci(st.green.w, st.green.n)} |`);
  const d = Math.abs(st.blue.w / st.blue.n - st.green.w / st.green.n) * 100;
  log();
  log(`兩邊翻盤機率差 ${d.toFixed(1)} 點：${verdict(d <= 8, '翻盤機率對稱')}（≤ 8 點算對稱）`);
  log();
}

// ── 總結 ──
const bad = verdicts.filter(([ok]) => !ok);
const head = [`## 總結`, ``, `共 ${verdicts.length} 項檢查，${verdicts.length - bad.length} 項通過${bad.length ? `，${bad.length} 項需要注意：${bad.map(([, l]) => l).join('、')}` : '，全部通過'}。`, ``, `總計模擬約 ${Math.round((n(10000) + n(5000) + 2 * n(8000) * 1 + 2 * n(4000) + 10 * n(1000) + 6 * n(3000) + 10 * n(3000) + 16 * n(1500) + 2 * n(8000)) / 1000)} 千局，耗時 ${Math.round((Date.now() - t0) / 1000)} 秒。`, ``];
out.splice(6, 0, ...head);
console.log(out.join('\n'));
process.exit(0);
