// 吹牛的風險報酬量測：模擬「真人」用不同的蓋牌習慣對全力電腦，量被質疑的機率、每次蓋牌的平均人數變化、整體勝率。
// 電腦對玩家的吹牛紀錄跨局保留（跟正式遊戲一樣存在裝置上）。模擬裡沒有 Jev，電腦只看紀錄。
// 用法：node tools/bluff_ev.mjs [每種打法的局數，預設 3000]
import { createGame, endTurn, respond, declareCard, canDeclare, canDeclareAny, declarableCards, cardCost, canPlay } from '../site/js/engine.js';
import { aiStep, aiRespond, newProfile, aiChoosePolicy, observeEvents } from '../site/js/ai.js';

const N = +(process.argv[2] || 3000);
const other = (s) => (s === 'blue' ? 'green' : 'blue');
const ci = (w, t) => { const p = w / t; return `${(100 * p).toFixed(1)}%（±${(196 * Math.sqrt(p * (1 - p) / t)).toFixed(1)}）`; };

// 回傳 { uid, asId } 或 null
function pickDeclare(s, side, kind) {
  const me = s.players[side];
  const hand = me.hand.filter((c) => c.type !== 'trap');
  if (!hand.length || !canDeclareAny(s, side)) return null;
  const afford = declarableCards(s, side).filter((c) => cardCost(s, side, c) <= me.ap).sort((a, b) => b.cost - a.cost);
  if (!afford.length) return null;
  const junk = hand.reduce((a, b) => (b.cost < a.cost ? b : a));
  if (kind === 'lieBig') { const t = afford.find((c) => c.id !== junk.id); return t && t.cost > junk.cost ? { uid: junk.uid, asId: t.id } : null; }
  if (kind === 'lieSmall') { const t = afford.find((c) => c.cost <= 2 && c.id !== junk.id); return t ? { uid: junk.uid, asId: t.id } : null; }
  if (kind === 'truth') { const mine = hand.filter((c) => canPlay(s, side, c.uid) && c.type !== 'magic').sort((a, b) => b.cost - a.cost)[0]; return mine && canDeclare(s, side, mine.uid, mine.id) ? { uid: mine.uid, asId: mine.id } : null; }
  return null;
}

// lieShare：蓋牌的回合裡有多少比例是吹牛（其餘蓋著說實話）；persist：電腦對玩家的紀錄是否跨局保留
function run(freq, lieShare, lieKind, humanSide, persist) {
  let aiView = newProfile();
  const r = { wins: 0, lies: 0, liesCh: 0, truths: 0, truthsCh: 0 };
  for (let i = 0; i < N; i++) {
    if (!persist) aiView = newProfile();
    const s = createGame({ seed: 8000000 + i, today: '2026-12-05' });
    const prof = { [humanSide]: newProfile(), [other(humanSide)]: aiView };
    aiChoosePolicy(s, 'blue'); aiChoosePolicy(s, 'green');
    while (!s.over) {
      s.events = [];
      const side = s.current;
      if (side === humanSide) {
        let d = null, lie = false;
        if (Math.random() < freq) { lie = Math.random() < lieShare; d = pickDeclare(s, side, lie ? lieKind : 'truth'); }
        if (d) {
          declareCard(s, side, d.uid, d.asId);
          const c = aiRespond(s, other(side), { profile: aiView });
          const n0 = s.events.length;
          respond(s, other(side), c);
          observeEvents(aiView, s.events.slice(n0), side);
          if (lie) { r.lies++; if (c) r.liesCh++; } else { r.truths++; if (c) r.truthsCh++; }
        } else s.declaredThisTurn = true;
      }
      for (let g = 0; g < 14 && !s.over && s.current === side; g++) {
        const a = aiStep(s, side, prof[side], {});
        if (!a) break;
        if (s.pending) { const n0 = s.events.length; respond(s, other(side), aiRespond(s, other(side), { profile: prof[other(side)] })); const ev = s.events.slice(n0); observeEvents(prof[side], ev, other(side)); observeEvents(prof[other(side)], ev, side); }
      }
      if (!s.over && s.current === side) endTurn(s);
    }
    if (s.winner === humanSide) r.wins++;
  }
  return r;
}
const pc = (a, b) => (b ? (100 * a / b).toFixed(0) + '%' : '-');
for (const persist of [false, true]) {
  console.log(`\n### ${persist ? '老玩家：電腦記得你過去所有對局的吹牛紀錄' : '新玩家：每局電腦都不認識你'}（三成回合蓋牌，每列 ${2 * N} 局）\n`);
  console.log('| 蓋牌時吹牛的比例 | 吹成什麼 | 勝率 | 吹牛被抓機率 | 說實話被冤枉機率 |');
  console.log('|---|---|---|---|---|');
  for (const [share, kind, kn] of [[0, 'lieBig', '（全說實話）'], [0.25, 'lieBig', '最貴的牌'], [0.5, 'lieBig', '最貴的牌'], [1, 'lieBig', '最貴的牌'], [0.25, 'lieSmall', '2 點以下的牌'], [0.5, 'lieSmall', '2 點以下的牌'], [1, 'lieSmall', '2 點以下的牌']]) {
    const a = run(0.3, share, kind, 'blue', persist), b = run(0.3, share, kind, 'green', persist);
    console.log(`| ${share * 100}% | ${kn} | ${ci(a.wins + b.wins, 2 * N)} | ${pc(a.liesCh + b.liesCh, a.lies + b.lies)} | ${pc(a.truthsCh + b.truthsCh, a.truths + b.truths)} |`);
  }
}
