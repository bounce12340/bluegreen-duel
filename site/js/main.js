import { CONFIG } from './config.js';
import { ULTS, STATUS_INFO, SIDE_NAME, SIDE_FULL, COMBO_INFO, COMBO_BONUS } from './cards.js';
import {
  RULES, createGame, playCard, canPlay, cardCost, endTurn, takeEvents, availableUlts,
  canBurst, enterBurst, useUlt, neutral, hasStatus,
  CARD_BY_ID, canDeclareAny, canDeclare, declareCard, declarableCards, respond,
  choosePolicy, POLICY_BY_ID, VENUE_BY_ID,
} from './engine.js';
import { aiStep, respondDecision, newProfile, observeEvents, EASE_NAMES, EASE_MAX, aiChoosePolicy } from './ai.js';
import { createCrowd } from './crowd.js';
import { initFx, syncBoard, playFx, victory, clearVictory } from './fx.js';
import { initHolo, holoClass } from './holo.js';
import { prefetchFx, versusIntro, resultTransition, withViewTransition } from './fxplus.js';
import * as PG from './progress.js';
import { drawShareCard, shareImage } from './share.js';
import { CARDS, POLICIES, VENUES } from './cards.js';
import { unlock, sfx, isMuted, setMuted, setRemoteVolume, music, isMusicOn, setMusicOn, getMusicVolume, setMusicVolume, isSfxOn, setSfxOn, getSfxVolume, setSfxVolume } from './sound.js';
import { fetchStatus, getPid, wsUrl, getTurnstileToken } from './online.js';
import { checkName, cleanName, NAME_MAX } from './names.js';
import { pickChatter, TONE_TAG } from './chatter.js';
import { EMOTES, EMOTE_IDS, EMOTE_COOLDOWN_MS, EMOTE_MAX_PER_GAME, AI_EMOTE_REPLY } from './emotes.js';
import { t, tr, EN, nameEN, setLang, applyStatic, rulesHTML_EN, privacyHTML_EN } from './i18n.js';

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const other = (side) => (side === 'blue' ? 'green' : 'blue');
const TYPE = {
  attack: ['📣', '攻擊'], summon: ['👥', '召喚'], magic: ['✨', '魔法'],
  trap: ['🪤', '陷阱'], status: ['🌀', '狀態'], field: ['🎪', '場地'],
};
const RAR = { common: '', rare: '★', epic: '★★' };
const RAR_NAME = { common: '普通', rare: '稀有', epic: '史詩' };

let game = null, me = 'blue', opp = 'green', busy = false, timerId = null, timeLeft = 0, gen = 0;
let seenUids = new Set(); // 已經在手牌出現過的牌：新抽到的牌播翻面動畫
// 這局的種類：'normal' 一般｜'daily' 每日挑戰｜'tutorial' 互動教學｜'demo' 電視台展示（電腦對電腦）
let gameKind = 'normal', dailyDate = null, tut = null;
let bestPlay = null, curPlay = null; // 本局我方最佳一手（拉到最多人的那張），分享圖卡用
const curEase = () => (gameKind === 'daily' ? 0 : gameKind === 'tutorial' ? EASE_MAX : ease);
// 出牌演出：卡牌先放大展示，結束後才更新比分與群眾
let fxChain = Promise.resolve(), holdBoard = false, animating = 0, castSkip = null;
// 連線時伺服器送來的卡牌文字是中文；顯示一律以本機卡牌資料為準（英文版載入時已換成英文）
const loc = (c) => { const k = c && CARD_BY_ID[c.id]; return k ? { ...c, name: k.name, text: k.text, short: k.short, hand: k.hand, flavor: k.flavor } : c; };
const paren = (x) => (EN ? ` (${x})` : `（${x}）`);
const listJoin = (a) => a.join(EN ? ', ' : '、');
const GAME_TITLE = EN ? 'Blue–Green Showdown' : '藍綠攻防戰';
const art = (id) => `assets/cards/${CARD_BY_ID[id]?.art || id}.webp`; // 時事卡沒有專屬插圖時用通用圖
// 電腦記住「你」的習慣（被抓過幾次吹牛、多常質疑），存在這台裝置的瀏覽器，跨局累積
let profile = loadProfile();
let humanSkippedLast = false;
function loadProfile() {
  try { return { ...newProfile(), ...JSON.parse(localStorage.getItem('bg_profile') || '{}') }; } catch { return newProfile(); }
}
function saveProfile() { try { localStorage.setItem('bg_profile', JSON.stringify(profile)); } catch { /* 忽略 */ } }
// 電腦強度（0＝標準，越大越放水）與最近幾局戰績，存在這台裝置；依戰績自動調整
let ease = loadJSON('bg_ease', 0);
let mood = loadJSON('bg_mood', { recent: [], games: 0 });
let gameStats = null;   // 這一局：{ skips, timeouts, startedAt }
let easeNotice = '';    // 下一局開始時要顯示的提示
function loadJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 忽略 */ } }
if (!Number.isInteger(ease) || ease < 0 || ease > EASE_MAX) ease = 0;
if (!mood || !Array.isArray(mood.recent)) mood = { recent: [], games: 0 };
// 連線模式狀態
let mode = 'local';          // 'local' 對戰電腦｜'online' 連線
let server = { online: false };
let sock = null, roomCode = null, deadline = 0, clockOffset = 0, leaving = false, resultShown = false;
let names = { blue: null, green: null }, reconnectUntil = 0, lobbySock = null;
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const crowd = createCrowd($('#crowd'));

// ── 安裝到手機桌面（PWA）──────────────────
// 在 iframe（台北安可）裡不註冊也不提示；已經從桌面圖示開啟的也不提示。
let installEvt = null;
function inFrame() { try { return window.self !== window.top; } catch { return true; } }
function setupPWA() {
  if (inFrame()) return;
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 不支援或被擋就算了，照常線上玩 */ });
  }
  const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  const btn = $('#install-link');
  if (standalone || !btn) return;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; btn.classList.remove('hidden'); });
  window.addEventListener('appinstalled', () => { installEvt = null; btn.classList.add('hidden'); toast(t('已安裝！之後從桌面圖示就能開，沒網路也能跟電腦對戰')); });
  if (ios) btn.classList.remove('hidden');
  btn.addEventListener('click', async () => {
    if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch { /* 忽略 */ } installEvt = null; return; }
    openModal(`<h2>${t('📲 安裝到桌面')}</h2>
      <p>${t('iPhone／iPad：用 Safari 開這個網頁，點下方的「分享」按鈕，再選「加入主畫面」。')}</p>
      <p>${t('Android：用 Chrome 開，點右上角「⋮」選單，選「安裝應用程式」或「加到主畫面」。')}</p>
      <p class="small">${t('裝好後從桌面圖示開啟就是全螢幕；沒有網路時也能跟電腦對戰（連線對戰需要網路）。')}</p>
      <div class="btns"><button class="btn primary" id="m-ok">${t('知道了')}</button></div>`);
    $('#m-ok').onclick = closeModal;
  });
}

// ── 啟動與關站判斷 ───────────────────────
function taipeiToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
}
function closedReason() {
  if (CONFIG.MAINTENANCE) return CONFIG.MAINTENANCE_MSG;
  if (CONFIG.CLOSED_DATES.includes(taipeiToday())) return CONFIG.CLOSED_MSG;
  return null;
}
function show(id, { vt = false } = {}) {
  const apply = () => {
    for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== id);
    document.body.classList.toggle('in-battle', id === 'battle');
  };
  // 換畫面淡入淡出只用在「離開對戰回首頁」：View Transitions 的切換是非同步的，進對戰要立刻量版面，不能等
  if (vt) withViewTransition(apply); else apply();
}

async function init() {
  applyStatic();
  const ll = $('#lang-link');
  if (ll) { ll.textContent = EN ? '中文' : 'English'; ll.addEventListener('click', () => setLang(EN ? 'zh' : 'en')); }
  for (const a of document.querySelectorAll('.contact-link')) {
    a.href = `mailto:${CONFIG.CONTACT_EMAIL}`;
    a.textContent = CONFIG.CONTACT_EMAIL;
  }
  if (sponsorUrl()) for (const s of document.querySelectorAll('.sponsor-link')) s.classList.remove('hidden');
  server = await fetchStatus();
  const reason = server.maintenance ? server.msg : closedReason();
  if (reason) { $('#closed-msg').textContent = tr(reason); show('closed'); return; }
  show('title');
  for (const b of document.querySelectorAll('.pick-btn')) b.addEventListener('click', () => openModeMenu(b.dataset.side));
  // 重新整理頁面時，若這個分頁還有進行中的連線對局就接回去
  try {
    const saved = JSON.parse(sessionStorage.getItem('bg_room') || 'null');
    if (saved && server.online && Date.now() - saved.at < 25 * 60_000) connectRoom(saved.code, saved.name);
  } catch { /* 忽略 */ }
  for (const b of document.querySelectorAll('[data-open]')) {
    b.addEventListener('click', () => ({ rules: () => openRules(), privacy: openPrivacy, report: openReport, daily: openDaily, album: openAlbum, tutorial: openTutorial, sponsor: () => openSponsor(), sound: () => openSound() }[b.dataset.open] || openPrivacy)());
  }
  $('#mute').addEventListener('click', toggleMute);
  initEmotes();
  initTaps();
  $('#menu').addEventListener('click', openMenu);
  $('#end-btn').addEventListener('click', () => { if (isMyTurn()) endMyTurn(); });
  $('#ult-btn').addEventListener('click', openUlt);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && !$('#modal').dataset.locked) closeModal(); });
  $('#battle').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-polinfo]');
    const p = chip && POLICY_BY_ID[chip.dataset.polinfo];
    if (p) toast(t('{icon} {name}：{text}', { icon: p.icon, name: p.name, text: p.text }));
  });
  updateMuteIcon();
  initFx();
  initHolo();
  setupPWA();
  if (!PG.getStats().games) { const tl = $('[data-open="tutorial"]'); if (tl) tl.classList.add('hot'); }
  setupAttract();
  setupEncoreRemote();
}

// ── 台北安可電視台（被 iframe 嵌入時）：遙控器音量、彩色鍵、← → 轉台 ────────
// 只接受「嵌入我們的那一層」送來的訊息；彩色鍵只開選單類畫面，不會替玩家出牌
function setupEncoreRemote() {
  if (window.parent === window) return;
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'encore:volume') setRemoteVolume(d.volume, d.muted);
    if (d.type === 'encore:color') {
      const inBattle = !$('#battle').classList.contains('hidden');
      if (d.color === 'red') openRules();
      if (d.color === 'green' && inBattle) openMenu();
      if (d.color === 'yellow') openReport();
      if (d.color === 'blue') { toggleMute(); toast(t(isMuted() ? '已靜音' : '已開啟音效')); }
    }
  });
  window.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return; // 打字時不轉台
    window.parent.postMessage({ type: 'encore:key', key: e.key }, '*');
  });
}

// ── 開局 ─────────────────────────────────
function setupBattle(side) {
  me = side; opp = other(side);
  busy = false;
  seenUids = new Set();
  clearVictory();
  music(true);
  hideCoach();
  const db = $('#demo-banner'); if (db) db.classList.add('hidden');
  resultShown = false;
  closeModal();
  show('battle');
  if (gameKind !== 'tutorial') versusIntro(me, { blue: SIDE_NAME.blue, green: SIDE_NAME.green });
  prefetchFx();
  $('#me-mascot').src = `assets/${me}_back.webp`;
  for (const x of ['hurt', 'happy', 'win', 'lose']) new Image().src = `assets/${me}_back_${x}.webp`; // 先載好，換表情時不閃
  clearTimeout(meFaceTimer);
  $('#me-mascot').alt = `${SIDE_NAME[me]}${t('（我方）')}`;
  setOppFace('idle');
  $('#opp-plat').className = `platform opp-plat ${opp}`;
  $('#me-plat').className = `platform me-plat ${me}`;
  crowd.reset({ me, opp });
  crowd.start();
  resetEmotes();
}

// 第一次玩先看規則；回傳有沒有跳出規則（then：關掉規則後要做的事）
function maybeShowHelp(then) {
  let seen = false;
  try { seen = localStorage.getItem('bg_seen_help') === '1'; } catch { /* 忽略 */ }
  if (!seen) {
    openRules(true, then);
    try { localStorage.setItem('bg_seen_help', '1'); } catch { /* 忽略 */ }
    return true;
  }
  return false;
}

function startGame(side, kind = 'normal') {
  const reason = closedReason();
  if (reason) { $('#closed-msg').textContent = tr(reason); show('closed'); return; }
  unlock();
  stopAttract();
  gen += 1; // 讓上一局還在跑的電腦回合自動中止
  mode = 'local';
  gameKind = kind;
  names = { blue: null, green: null };
  const disabled = [...CONFIG.disabledCards, ...(server.disabledCards || [])];
  dailyDate = kind === 'daily' ? taipeiToday() : null;
  if (kind === 'daily') side = PG.dailySide(dailyDate);
  const seed = kind === 'daily' ? PG.dailySeed(dailyDate) : Math.floor(Math.random() * 2 ** 31);
  game = createGame({ seed, disabledCards: disabled, today: taipeiToday(), firstSide: kind === 'tutorial' ? side : undefined });
  gameStats = { skips: 0, timeouts: 0, startedAt: Date.now() };
  setupBattle(side);
  bestPlay = null; curPlay = null;
  PG.startGame({ side, mode: 'local', daily: kind === 'daily', date: dailyDate });
  if (kind === 'tutorial') setupTutorial();
  aiChoosePolicy(game, opp);
  takeEvents(game); // 開局抽牌的事件不用播
  render();
  const myGen = gen;
  const pick = () => openPolicyPick((id) => {
    if (myGen !== gen || !choosePolicy(game, me, id)) return;
    closeModal();
    if (kind === 'daily') toast(t('每日挑戰 {d}：大家今天打同一副牌', { d: dailyDate.slice(5).replace('-', '/') }), me, true);
    toast(t(game.first === me ? '你是先手！' : '對手先手，你多拿 1 張牌'), me, true);
    if (easeNotice) { const n = easeNotice; easeNotice = ''; setTimeout(() => toast(n, opp, true), 1400); }
    nextPhase();
  });
  if (kind === 'tutorial' || !maybeShowHelp(pick)) pick();
}

// 開局選競選策略。onPick(id)；連線時 deadlineAt 倒數，時間到由伺服器自動選第一張
function openPolicyPick(onPick, deadlineAt = 0) {
  const note = gameKind === 'tutorial' && mode === 'local' ? `<p class="coach-note">${t('教學：每局開始先選一張競選策略，選哪張都可以。')}</p>` : '';
  const offers = (game.offers && game.offers[me]) || [];
  const items = offers.map((id) => {
    const p = POLICY_BY_ID[id];
    return `<button class="policy-item" data-pick="${id}"><span class="ico">${p.icon}</span><b>${esc(p.name)}</b><span>${esc(p.text)}</span></button>`;
  }).join('');
  openModal(`<h2>${t('選擇競選策略')}</h2>
    ${note}<p class="small">${t('整局有效，雙方選好後會公開。')}</p>
    <div class="policy-list">${items}</div>
    ${deadlineAt ? `<div class="count-ring small-ring" id="m-pcount">${RULES.policySeconds}</div>` : ''}`, { locked: true });
  for (const b of document.querySelectorAll('[data-pick]')) b.onclick = () => { sfx.card(); onPick(b.dataset.pick); };
  if (deadlineAt) {
    clearInterval(respondTimer);
    respondTimer = setInterval(() => {
      const el = $('#m-pcount');
      if (!el) { clearInterval(respondTimer); return; }
      const left = Math.max(0, Math.ceil((deadlineAt - (Date.now() + clockOffset)) / 1000));
      el.textContent = left;
      el.style.setProperty('--p', `${(left / RULES.policySeconds) * 100}%`);
    }, 250);
  }
}

function nextPhase() {
  if (game.over) { playEvents(); return; }
  if (game.current === me) startMyTurn();
  else runAI();
}

const isMyTurn = () => game && !game.over && game.phase !== 'policy' && !busy && !animating && !game.pending && game.current === me
  && (mode === 'local' || (sock && sock.readyState === 1));

// ── 畫面 ─────────────────────────────────
function infoHTML(side, mine) {
  const p = game.players[side];
  const pct = Math.min(100, (p.supporters / RULES.winAt) * 100);
  const chips = p.statuses.map((st) => {
    const info = STATUS_INFO[st.id];
    return `<span class="chip ${info.bad ? 'bad' : 'good'}">${info.icon}${info.name}</span>`;
  });
  for (const sm of p.summons) chips.push(`<span class="chip good">👥${esc(nameEN(sm.name))}×${sm.turns}</span>`);
  if (p.traps.length) {
    const shown = mine || (mode === 'local' && !hasStatus(p, 'exposed')) ? [] : p.traps.filter((x) => x && x.name).map((x) => nameEN(x.name));
    chips.push(mine || !shown.length
      ? `<span class="chip">${t('🪤蓋牌×{n}', { n: p.traps.length })}</span>`
      : `<span class="chip bad">🔍${listJoin(shown.map(esc))}</span>`);
  }
  if (!mine) chips.push(`<span class="chip">${t('🂠手牌×{n}', { n: p.hand.length })}</span>`);
  const pol = p.policy && (mine || game.phase !== 'policy') && POLICY_BY_ID[p.policy]; // 雙方選好前不顯示對手的策略
  if (pol) chips.unshift(`<span class="chip pol" data-polinfo="${pol.id}">${pol.icon}${esc(pol.name)}</span>`);
  return `
    ${names[side] ? `<div class="small nick">👤 ${esc(names[side])}${mine ? t('（你）') : ''}</div>` : ''}
    <div class="row"><span class="who">${SIDE_NAME[side]}<span class="small">${paren(SIDE_FULL[side])}</span></span>
      <span class="count" style="color:var(--${side})">${p.supporters}</span></div>
    <div class="bar sup" style="color:var(--${side})"><i style="width:${pct}%"></i></div>
    <div class="row small"><span>${t('支持者（{n} 過半）', { n: RULES.winAt })}</span><span>${t('聲量 {n}', { n: p.voice })}</span></div>
    <div class="bar voice ${p.voice >= 100 ? 'full' : ''}"><i style="width:${p.voice}%"></i></div>
    <div class="statuses">${chips.join('')}</div>`;
}

function render() {
  if (!game) return;
  const mp = game.players[me];
  if (!holdBoard) {
    $('#round').textContent = t('第 {r} / {m} 回合', { r: Math.min(game.round, RULES.maxRounds), m: RULES.maxRounds });
    $('#neutral').textContent = t('中間選民 {n}', { n: neutral(game) });
    const oi = $('#opp-info'); oi.className = `info opp ${opp}`; oi.innerHTML = infoHTML(opp, false);
    const mi = $('#me-info'); mi.className = `info me ${me}`; mi.innerHTML = infoHTML(me, true);
    crowd.setCounts(mp.supporters, game.players[opp].supporters);
  }

  const night = !!(game.field);
  $('#battle').classList.toggle('night', night);
  const fb = $('#field-banner');
  fb.classList.toggle('hidden', !night);
  if (night) fb.textContent = t('🎪 {who}造勢晚會・剩 {n} 回合', { who: t(game.field.owner === me ? '我方' : '對手'), n: game.field.turns });

  const vb = $('#venue-banner');
  const ven = game.venue && VENUE_BY_ID[game.venue.id];
  vb.classList.toggle('hidden', !ven);
  if (ven) vb.textContent = t('{icon} {name}・剩 {n} 回合', { icon: ven.icon, name: ven.name, n: Math.max(1, game.venue.until - game.round) });

  // 行程點
  const myTurn = game.current === me && !game.over && game.phase !== 'policy';
  const apNow = Math.max(mp.ap, 0);
  const dots = Array.from({ length: RULES.apCap }, (_, i) => `<i class="${i < apNow ? '' : 'used'}"></i>`).join('');
  $('#ap').innerHTML = `<span class="ap-label">${t('行程點 {a}/{c}', { a: apNow, c: RULES.apCap })}</span><span class="ap-dots">${dots}</span>`
    + `<span class="small ap-hint">${game.over ? '' : myTurn
      ? (game.magicThisTurn ? t('魔法卡用過了，還可以出 1 張牌') : t('每回合 +{n}，沒用完會存著', { n: RULES.apPerTurn }))
      : t(mode === 'online' ? '對手思考中…' : '對手行動中…')}</span>`;

  // 手牌
  const hand = $('#hand');
  hand.innerHTML = '';
  let fresh = 0;
  for (const raw of mp.hand) {
    const c = loc(raw);
    const el = document.createElement('button');
    const ok = myTurn && !busy && canPlay(game, me, c.uid);
    const cost = cardCost(game, me, c);
    el.className = `card ${c.side === 'shared' ? '' : c.side} t-${c.type} ${c.rarity} ${holoClass(c.rarity)} ${ok ? 'ok' : 'cant'}`;
    if (myTurn && c.combo && game.comboTag === c.combo) el.classList.add('combo-ready');
    if (myTurn && tutorialTarget(c)) el.classList.add('coach-target');
    if (!seenUids.has(c.uid)) {
      seenUids.add(c.uid);
      el.classList.add('drawn');
      el.style.animationDelay = `${fresh++ * 0.12}s`;
    }
    el.innerHTML = `<span class="art-wrap"><img class="art" src="${art(c.id)}" alt="" loading="lazy" draggable="false">
        <span class="cost ${cost > c.cost ? 'up' : cost < c.cost ? 'down' : ''}">${cost}</span><span class="type">${TYPE[c.type][0]}</span>${c.combo ? `<span class="series">${COMBO_INFO[c.combo].icon}</span>` : ''}</span>
      <span class="nm">${c.name}${RAR[c.rarity] ? `<span class="rar">${RAR[c.rarity]}</span>` : ''}</span><span class="tx">${c.hand || c.short || c.text}</span>`;
    bindCardPointer(el, c, ok);
    hand.appendChild(el);
  }
  for (let i = mp.hand.length; i < RULES.handMax; i++) hand.insertAdjacentHTML('beforeend', '<div></div>');

  syncBoard(game, me, opp);
  PG.noteScore(game.players[me].supporters, game.players[opp].supporters);
  $('#end-btn').disabled = !isMyTurn();
  $('#ult-btn').classList.toggle('hidden', !(isMyTurn() && canBurst(game, me)));
}

function setOppFace(expr) {
  $('#opp-mascot').src = `assets/${opp}_${expr}.webp`;
  $('#opp-mascot').alt = `${SIDE_NAME[opp]}${t('（對手）')}`;
}
let faceTimer = null;
function oppReact(expr, ms = 1300) {
  setOppFace(expr);
  clearTimeout(faceTimer);
  faceTimer = setTimeout(() => setOppFace(baseFace()), ms);
}
function baseFace() {
  if (!game) return 'idle';
  const o = game.players[opp], m = game.players[me];
  if (o.statuses.some((st) => ['deflect', 'question'].includes(st.id))) return 'special';
  if (m.supporters - o.supporters >= 12) return 'panic';
  if (o.supporters - m.supporters >= 12) return 'smug';
  return 'idle';
}
// 我方人偶背面的表情：hit→hurt、joy→happy、big→win；一陣子後回到原本的背影
let meFaceTimer = null;
function setMeBack(expr) {
  $('#me-mascot').src = `assets/${me}_back${expr ? `_${expr}` : ''}.webp`;
}
function meReact(cls) {
  const el = $('#me-mascot');
  el.classList.remove('hit', 'joy', 'big');
  void el.offsetWidth; // 重新觸發動畫
  el.classList.add(cls);
  if (game && game.over) return;
  setMeBack({ hit: 'hurt', joy: 'happy', big: 'win' }[cls] || null);
  clearTimeout(meFaceTimer);
  meFaceTimer = setTimeout(() => { if (!(game && game.over)) setMeBack(null); }, cls === 'big' ? 1600 : 1300);
}
function pulse(side, cls) {
  if (side === me) meReact(cls);
  else oppReact(cls === 'hit' ? 'hurt' : cls === 'joy' ? 'happy' : 'happy');
}

const toastMsg = (...a) => toast(...a);
function toast(msg, side, big = false) {
  const el = document.createElement('div');
  el.className = `toast ${side || ''} ${big ? 'big' : ''}`;
  el.textContent = tr(msg);
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 2600);
  const all = $('#toasts').children;
  while (all.length > 3) all[0].remove();
}

// 把引擎事件排進演出佇列：卡牌先放大展示，再播效果、更新比分。回傳演出結束的 Promise。
function playEvents() {
  const events = takeEvents(game);
  if (mode === 'local' && gameKind !== 'demo' && events.length) { observeEvents(profile, events, me); saveProfile(); }
  if (gameKind !== 'demo' && events.length) {
    trackBest(events);
    const got = PG.track(events, me, CARDS.length);
    got.forEach((a, i) => setTimeout(() => achievementToast(a), 1200 + i * 900));
    if (tut) tutorialEvents(events);
  }
  const myGen = gen;
  animating += 1;
  fxChain = fxChain.then(() => (myGen === gen ? animateEvents(events) : null)).catch(() => {}).then(() => {
    animating = Math.max(0, animating - 1);
    holdBoard = false;
    if (myGen === gen && game) render();
  });
  return fxChain;
}

// 哪些事件要先放大展示卡牌
function castFor(ev) {
  const C = CARD_BY_ID;
  if (ev.type === 'play') {
    if (ev.hidden) return { side: ev.side, facedown: true, label: t(ev.side === me ? '你蓋了一張陷阱' : '對手蓋了一張陷阱') };
    return { side: ev.side, card: C[ev.card], label: t(ev.side === me ? '你打出' : '對手打出') };
  }
  if (ev.type === 'pass') return { side: other(ev.side), card: C[ev.asId], label: t('放行，宣告生效') };
  if (ev.type === 'challenge') {
    return ev.caught
      ? { side: other(ev.side), card: C[ev.actualId], label: t('抓到吹牛！宣告「{name}」其實是', { name: nameEN(ev.name) }), bad: true }
      : { side: other(ev.side), card: C[ev.asId], label: t('質疑失敗！是真的') };
  }
  if (ev.type === 'ult') {
    const u = (ULTS[ev.side] || []).find((x) => x.id === ev.ult);
    return { side: ev.side, ult: nameEN(ev.name), ultText: u ? tr(u.text) : '', label: t(ev.side === me ? '你的大絕招' : '對手的大絕招') };
  }
  if (ev.type === 'venue' && VENUE_BY_ID[ev.id]) return { side: opp, venue: VENUE_BY_ID[ev.id], label: t('場地事件') };
  return null;
}

// 回合交換或另一張展示牌出現前，這張牌帶來的事件都算它的「結果」
const GROUP_STOP = new Set(['turnEnd', 'turnStart', 'gameOver', 'venueEnd', 'policies', 'declare']);
async function animateEvents(events) {
  let casted = false;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const c = castFor(ev);
    if (c) {
      const group = [];
      // 場地事件本身沒有立即效果，後面接的是回合開始的自動拉票等，不算它的結果
      if (ev.type !== 'venue') for (let j = i + 1; j < events.length && !castFor(events[j]) && !GROUP_STOP.has(events[j].type); j++) group.push(events[j]);
      c.chips = resultChips(ev, group);
      if (casted) await sleep(700); // 上一張的效果看得到，再展示下一張
      holdBoard = true;
      await showCast(c);
      holdBoard = false;
      render();
      casted = true;
    }
    fxEvent(ev); // 卡牌收起後立刻播效果：浮動數字、震動、表情
  }
  if (casted) await sleep(500);
}

// ── 結果條：展示牌下方直接寫「誰 +幾人、誰 -幾人、誰中了什麼狀態」，一眼看懂這張牌做了什麼 ──
// 已經寫在結果條上的事件會標記 shown，fxEvent 就不再另外跳提示，避免畫面同時出現好幾行字
function resultChips(head, group) {
  const sup = { blue: 0, green: 0 }, voice = { blue: 0, green: 0 };
  const extra = [];   // [文字, 對我方好不好：'good'|'bad'|'']
  const cardFx = (side, id) => {
    const card = CARD_BY_ID[id];
    if (!card || !card.fx) return;
    if (group.some((e) => e.type === 'miss' || e.type === 'reflect')) return;
    if (card.fx.voice) voice[side] += card.fx.voice;
    if (card.fx.draw) extra.push([t('{who}抽 {n} 張', { who: whoShort(side), n: card.fx.draw }), side === me ? 'good' : 'bad']);
    if (card.fx.ap) extra.push([t('{who}行程點 +{n}', { who: whoShort(side), n: card.fx.ap }), side === me ? 'good' : 'bad']);
  };
  if (head.type === 'play' && !head.hidden) cardFx(head.side, head.card);
  if (head.type === 'pass') cardFx(other(head.side), head.asId);
  if (head.type === 'challenge') {
    const liar = other(head.side);
    if (head.caught) { sup[liar] -= head.n || 0; voice[liar] -= RULES.caughtVoice; voice[head.side] += RULES.catchVoice; }
    else { sup[head.side] -= head.n || 0; voice[liar] += RULES.honestVoice; cardFx(liar, head.asId); }
  }
  if (head.type === 'challenge' || head.type === 'ult') head.shown = true; // 展示牌已經寫清楚，不再跳提示
  for (const e of group) {
    const o = other(e.side);
    switch (e.type) {
      case 'pull': sup[e.side] += e.n; e.shown = true; break;
      case 'poach': sup[e.side] += e.n; sup[o] -= e.n; e.shown = true; break;
      case 'encircle': sup[e.side] -= e.n; sup[o] += e.n; e.shown = true; break;
      case 'combo': voice[e.side] += COMBO_BONUS.voice; extra.push([t('{who}連擊！', { who: whoShort(e.side) }), e.side === me ? 'good' : 'bad']); e.shown = true; break;
      case 'status': {
        const si = STATUS_INFO[e.status];
        if (!si) break;
        const good = si.bad ? e.side !== me : e.side === me;
        extra.push([t('{who}：{icon}{name}', { who: whoShort(e.side), icon: si.icon, name: si.name }), good ? 'good' : 'bad']); e.shown = true; break;
      }
      case 'summon': extra.push([t('{who}召喚「{name}」', { who: whoShort(e.side), name: nameEN(e.name) }), e.side === me ? 'good' : 'bad']); e.shown = true; break;
      case 'field': extra.push([t('🎪 造勢晚會開始'), e.side === me ? 'good' : 'bad']); e.shown = true; break;
      case 'miss': extra.push([t('{who}打歪了', { who: whoShort(e.side) }), e.side === me ? 'bad' : 'good']); e.shown = true; break;
      case 'reflect': extra.push([t('攻擊轉向！'), e.side === me ? 'good' : 'bad']); e.shown = true; break;
      case 'trap': extra.push([tr(e.msg), e.side === me ? 'good' : 'bad']); e.shown = true; break;
      case 'setTrap': e.shown = true; break; // 展示牌標題已經寫「蓋了一張陷阱」
      default: break;
    }
  }
  const chips = [];
  for (const side of [me, opp]) {
    if (sup[side]) chips.push({ text: t('{who} {sign}{n} 人', { who: whoShort(side), sign: sup[side] > 0 ? '+' : '−', n: Math.abs(sup[side]) }), kind: (sup[side] > 0) === (side === me) ? 'good' : 'bad', side, big: true });
  }
  for (const side of [me, opp]) {
    if (voice[side]) chips.push({ text: t('{who}聲量 {sign}{n}', { who: whoShort(side), sign: voice[side] > 0 ? '+' : '−', n: Math.abs(voice[side]) }), kind: (voice[side] > 0) === (side === me) ? 'good' : 'bad', side });
  }
  for (const [text, kind] of extra) chips.push({ text, kind });
  return chips;
}
const whoShort = (side) => (EN ? (side === me ? 'You' : 'Opponent') : (side === me ? '你' : '對手'));

// 卡牌放大展示，可點一下跳過
function showCast(c) {
  return new Promise((resolve) => {
    const box = $('#cast');
    const sideCls = c.card && c.card.side !== 'shared' ? c.card.side : c.side;
    let body;
    if (c.facedown) body = `<div class="cast-card facedown ${c.side}"><div class="back">🂠</div><div class="nm">？？？</div></div>`;
    else if (c.venue) body = `<div class="cast-card venue-card"><div class="venue-ico">${c.venue.icon}</div><div class="nm">${esc(c.venue.name)}</div><div class="tx">${esc(c.venue.text)}</div><div class="small">${t('持續 3 回合・雙方都受影響')}</div></div>`;
    else if (c.ult) body = `<div class="cast-card ult ${c.side}"><img class="mascot-art" src="assets/${c.side}_win.webp" alt=""><div class="nm">${c.ult}</div>${c.ultText ? `<div class="tx">${esc(c.ultText)}</div>` : ''}</div>`;
    else body = `<div class="cast-card ${sideCls} t-${c.card.type} ${c.card.rarity} ${holoClass(c.card.rarity)}"><img class="art" src="${art(c.card.id)}" alt="">
      <div class="nm">${c.card.name}</div><div class="tx">${c.card.text}</div>${pttLine(c.card)}</div>`;
    const chips = (c.chips || []).length
      ? `<div class="cast-result">${c.chips.map((x, k) => `<span class="rchip ${x.kind} ${x.big ? 'big' : ''}" style="animation-delay:${0.35 + k * 0.12}s">${esc(x.text)}</span>`).join('')}</div>`
      : '';
    box.innerHTML = `<div class="cast-label ${c.bad ? 'bad' : ''} ${c.side}">${c.label}</div>${body}${chips}`;
    box.className = `cast-${c.side === me ? 'me' : 'opp'}`;
    sfx.card();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      box.classList.add('out');
      setTimeout(() => { box.className = 'hidden'; box.innerHTML = ''; resolve(); }, 260);
    };
    castSkip = finish;
    box.onclick = finish;
    setTimeout(finish, (c.chips || []).length ? 2000 : 1500);  // 有結果條就多停一下，讓人看完
  });
}

// 本局我方「拉到最多人」的一手
function trackBest(events) {
  const close = () => { if (curPlay && (!bestPlay || curPlay.n > bestPlay.n)) bestPlay = curPlay; curPlay = null; };
  for (const ev of events) {
    if (ev.type === 'play' && ev.side === me && !ev.hidden && ev.card) { close(); curPlay = { id: ev.card, n: 0 }; }
    else if (ev.type === 'pass' && ev.side === opp && ev.asId) { close(); curPlay = { id: ev.asId, n: 0 }; }
    else if (ev.type === 'ult' && ev.side === me) { close(); curPlay = { ult: ev.name, n: 0 }; }
    else if ((ev.type === 'pull' || ev.type === 'poach') && ev.side === me && curPlay) curPlay.n += ev.n || 0;
    else if (ev.type === 'turnEnd' || ev.type === 'gameOver') close();
  }
}
function achievementToast(a) {
  if (!a) return;
  sfx.ult();
  const el = document.createElement('div');
  el.className = 'ach-toast';
  el.innerHTML = `<span class="ico">${a.icon}</span><span><b>${esc(t('成就解鎖'))}</b>${esc(a.name)}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// 卡牌台詞：匿名鄉民推文格式
function pttLine(c) {
  if (!c || !c.flavor) return '';
  const tone = c.tone || 'push';
  if (tone === 'threads') return threadsPost(c.flavor);
  return `<div class="ptt"><span class="tag ${tone}">${TONE_TAG[tone]}</span><span class="id">${t('鄉民')}</span>: <span class="msg">${c.flavor}</span></div>`;
}
// 脆文樣式（不使用任何平台標誌）：頭像、帳號、內文、愛心數
const likes = () => (Math.random() < 0.3 ? Math.floor(Math.random() * 900) + 100 : Math.floor(Math.random() * 90) + 3);
function threadsPost(text) {
  return `<div class="threads"><span class="avatar"></span><div class="body"><span class="handle">${t('脆友')}</span><span class="msg">${text}</span>
    <span class="meta">♡ ${likes()}　💬 ${Math.floor(Math.random() * 30)}</span></div></div>`;
}

// ── 快捷表情（對戰中點 💬 選一句；線上會送給對手，對電腦時電腦偶爾回一句）──────
let emoteLast = 0, emoteCount = 0, emoteMuted = false, aiEmoteTimer = 0;
try { emoteMuted = localStorage.getItem('bg_emote_mute') === '1'; } catch { /* 忽略 */ }
const emoteText = (id) => { const e = EMOTES.find((x) => x.id === id); return e ? (EN ? e.en : e.zh) : ''; };
function initEmotes() {
  const btn = $('#emote-btn'), panel = $('#emote-panel');
  const close = () => { panel.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = panel.classList.contains('hidden');
    if (open) renderEmotePanel();
    panel.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
  });
  panel.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.emote) { sendEmote(b.dataset.emote); close(); }
    else if (b.id === 'emote-mute') {
      emoteMuted = !emoteMuted;
      try { localStorage.setItem('bg_emote_mute', emoteMuted ? '1' : '0'); } catch { /* 忽略 */ }
      renderEmotePanel();
    }
  });
  document.addEventListener('click', (e) => { if (!panel.classList.contains('hidden') && !panel.contains(e.target)) close(); });
}
function renderEmotePanel() {
  const left = Math.max(0, EMOTE_COOLDOWN_MS - (Date.now() - emoteLast));
  const used = emoteCount >= EMOTE_MAX_PER_GAME;
  $('#emote-panel').innerHTML = `${EMOTES.map((e) => `<button class="emote-chip ${e.tone}" data-emote="${e.id}" role="menuitem" ${left || used ? 'disabled' : ''}>
      <span class="tag ${e.tone}">${TONE_TAG[e.tone]}</span>${esc(EN ? e.en : e.zh)}</button>`).join('')}
    ${mode === 'online' ? `<button class="emote-mute" id="emote-mute" role="menuitemcheckbox" aria-checked="${emoteMuted}">${t(emoteMuted ? '🔈 顯示對手表情' : '🔇 不看對手表情')}</button>` : ''}`;
  if (left && !used) setTimeout(() => { if (!$('#emote-panel').classList.contains('hidden')) renderEmotePanel(); }, left + 30);
}
function resetEmotes() {
  emoteLast = 0; emoteCount = 0; clearTimeout(aiEmoteTimer);
  $('#emote-btn').classList.toggle('hidden', gameKind === 'tutorial');
  $('#emote-panel').classList.add('hidden');
  for (const b of document.querySelectorAll('.emote-bubble')) b.remove();
}
function sendEmote(id) {
  if (!EMOTE_IDS.has(id) || Date.now() - emoteLast < EMOTE_COOLDOWN_MS || emoteCount >= EMOTE_MAX_PER_GAME) return;
  emoteLast = Date.now(); emoteCount += 1;
  showEmote(me, id);
  if (mode === 'online') send({ t: 'emote', id });
  else if (gameKind !== 'tutorial' && Math.random() < 0.55) {
    // 電腦偶爾回一句（純裝飾）
    clearTimeout(aiEmoteTimer);
    aiEmoteTimer = setTimeout(() => { if (game) showEmote(opp, AI_EMOTE_REPLY[id] || 'think'); }, 900 + Math.random() * 700);
  }
}
function receiveEmote(id) {
  if (emoteMuted) return;
  showEmote(opp, id);
}
// 表情泡泡：出現在說話那一方的人偶頭上，同一方同時只留 1 個
function showEmote(side, id) {
  const text = emoteText(id);
  if (!text) return;
  const e = EMOTES.find((x) => x.id === id);
  const key = side === me ? 'me' : 'opp';
  const battle = $('#battle');
  for (const b of battle.querySelectorAll(`.emote-bubble.${key}`)) b.remove();
  const m = $(`#${key}-mascot`).getBoundingClientRect(), br = battle.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = `emote-bubble ${key} ${side}`;
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="tag ${e.tone}">${TONE_TAG[e.tone]}</span>${esc(text)}`;
  el.style.left = `${Math.max(8, Math.min(br.width - 8, m.left - br.left + m.width / 2))}px`;
  el.style.top = `${Math.max(56, m.top - br.top + (key === 'me' ? m.height * 0.08 : 0))}px`;
  battle.appendChild(el);
  // 泡泡以人偶中心置中；太靠邊就往內推，不要被畫面切掉
  const w = el.offsetWidth, cx = parseFloat(el.style.left);
  el.style.left = `${Math.max(w / 2 + 6, Math.min(br.width - w / 2 - 6, cx))}px`;
  sfx.pop();
  setTimeout(() => el.classList.add('out'), 2200);
  setTimeout(() => el.remove(), 2600);
}

// ── 點畫面的小互動（純裝飾，不影響勝負）──────────────────
// 點自己的人偶：跳一下＋群眾冒一則加油留言；點對手人偶：對手露出得意表情；點群眾：小人跳起來冒「推」
let tapLast = 0;
function initTaps() {
  const ready = () => game && !game.over && Date.now() - tapLast > 900;
  $('#me-mascot').addEventListener('click', () => {
    if (!ready()) return;
    tapLast = Date.now();
    meReact('joy'); sfx.pop(); chatter('tap');
  });
  $('#opp-mascot').addEventListener('click', () => {
    if (!ready()) return;
    tapLast = Date.now();
    oppReact('smug', 1000); sfx.pop();
  });
  $('#battle').addEventListener('click', (e) => {
    // 只處理直接點在背景或群眾上的點擊（按鈕、卡片、資訊框都不算）
    if (!(e.target.id === 'crowd' || e.target.classList.contains('bg') || e.target.id === 'battle' || e.target.id === 'floats')) return;
    if (!game || Date.now() - tapLast < 250) return;
    const r = $('#crowd').getBoundingClientRect();
    const hit = crowd.poke(e.clientX - r.left, e.clientY - r.top);
    if (!hit) return;
    tapLast = Date.now();
    sfx.tick();
    const mark = document.createElement('div');
    mark.className = 'poke-mark';
    mark.textContent = hit.owner === 'n' ? '?' : TONE_TAG.push;
    mark.style.left = `${hit.x}px`; mark.style.top = `${hit.y}px`;
    $('#floats').appendChild(mark);
    setTimeout(() => mark.remove(), 900);
  });
}

// 群眾推文泡泡：從群眾裡冒出來往上飄，同時最多 2 則
const chatterMsg = (k) => chatter(k);
function chatter(kind) {
  const line = pickChatter(kind);
  if (!line) return;
  const box = $('#floats');
  const live = box.querySelectorAll('.bubble');
  if (live.length >= 2) live[0].remove();
  const [tone, text] = line;
  const el = document.createElement('div');
  el.className = `bubble ${tone === 'threads' ? 'threads-bubble' : ''}`;
  el.innerHTML = tone === 'threads'
    ? `<span class="avatar"></span><span><b>${t('脆友')}</b> ${text}</span>`
    : `<span class="tag ${tone}">${TONE_TAG[tone]}</span>${text}`;
  el.style.left = `${8 + Math.random() * 44}%`;
  // 兩條跑道，避免兩則疊在一起
  const lane = box.querySelectorAll('.bubble').length % 2;
  el.style.top = `${42 + lane * 9 + Math.random() * 2}%`;
  box.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

// 浮動數字：+5 綠／藍、-3 紅
function floatNum(side, text, bad = false) {
  const el = document.createElement('div');
  el.className = `float-num ${bad ? 'bad' : side} ${side === me ? 'at-me' : 'at-opp'}`;
  el.textContent = text;
  el.style.left = `${40 + Math.random() * 20}%`;
  $('#floats').appendChild(el);
  setTimeout(() => el.remove(), 1700);
}
// 打擊停頓：畫面先凍結一瞬間再震動，打擊感比較強
function hitStop(ms = 90) {
  const b = $('#battle');
  b.classList.add('hitstop');
  setTimeout(() => { b.classList.remove('hitstop'); shake(); }, ms);
}
// 手機震動（Android；iPhone 網頁不支援就略過）；靜音時不震
function buzz(pattern) {
  try { if (!isMuted() && navigator.vibrate) navigator.vibrate(pattern); } catch { /* 忽略 */ }
}
function shake() {
  const b = $('#battle');
  b.classList.remove('shake');
  void b.offsetWidth;
  b.classList.add('shake');
}

// 單一事件的效果：音效、提示、浮動數字、表情
function fxEvent(ev) {
  {
    const who = t(ev.side === me ? '我方' : '對手');
    // 已寫在展示牌結果條上的事件：只留音效、浮動數字、表情，不再跳文字提示與群眾泡泡
    const toast = ev.shown ? () => {} : toastMsg;
    const chatter = ev.shown ? () => {} : chatterMsg;
    playFx(ev, { me, opp, card: (id) => CARD_BY_ID[id] });
    switch (ev.type) {
      case 'play': break; // 已在展示卡牌時處理
      case 'pull':
        if (ev.n > 0) { sfx.pull(); floatNum(ev.side, `+${ev.n}`); pulse(ev.side, 'joy'); chatter(ev.n >= 9 ? 'bigPull' : 'pull'); if (ev.n >= 9) { hitStop(70); sfx.cheer(); } }
        break;
      case 'poach':
        if (ev.n > 0) {
          sfx.hit(); hitStop(ev.n >= 5 ? 120 : 60);
          if (other(ev.side) === me) buzz([40, 30, 40]);
          floatNum(ev.side, `+${ev.n}`); floatNum(other(ev.side), `-${ev.n}`, true);
          toast(t('{who}挖走 {n} 人', { who, n: ev.n }), ev.side); pulse(other(ev.side), 'hit'); chatter('poach');
        }
        break;
      case 'encircle':
        if (ev.n > 0) {
          sfx.hit(); floatNum(ev.side, `-${ev.n}`, true); floatNum(other(ev.side), `+${ev.n}`);
          toast(sideMsg(ev), other(ev.side)); pulse(ev.side, 'hit');
        }
        break;
      case 'status':
        sfx.status();
        if (ev.status === 'gaffe') sfx.boo();
        toast(t('{who}：{icon}{name}', { who, icon: STATUS_INFO[ev.status].icon, name: STATUS_INFO[ev.status].name }), ev.side);
        if (STATUS_INFO[ev.status].bad) { pulse(ev.side, 'hit'); if (ev.side === me) oppReact('smug'); chatter('status'); }
        break;
      case 'ult':
        sfx.ult(); sfx.cheer(); toast(t('{who}大絕招「{name}」！', { who, name: nameEN(ev.name) }), ev.side, true); chatter('ult');
        if (ev.side === me) meReact('big'); else oppReact('win', 1800);
        break;
      case 'burst':
        sfx.ult(); toast(t('{who}聲量爆表！2 回合拉票 +50%', { who }), ev.side, true);
        if (ev.side === me) meReact('big'); else oppReact('happy');
        break;
      case 'trap': sfx.trap(); sfx.ooh(); toast(ev.msg, ev.side, true); chatter('trap'); break;
      case 'reflect': sfx.trap(); toast(ev.msg, ev.side, true); break;
      case 'miss': toast(sideMsg(ev), ev.side); pulse(ev.side, 'hit'); chatter('miss'); break;
      case 'sympathy': toast(sideMsg(ev), ev.side); break;
      case 'field': toast(sideMsg(ev), ev.side, true); chatter('rally'); break;
      case 'summon': toast(t('{who}召喚「{name}」', { who, name: nameEN(ev.name) }), ev.side); break;
      case 'setTrap': if (ev.side === opp) toast(t('對手蓋了一張牌…'), opp); break;
      case 'discard': if (ev.side === me) toast(t('{name} 因手牌已滿被棄掉', { name: CARD_BY_ID[ev.card]?.name || nameEN(ev.name || '') })); break;
      case 'timeout': toast(sideMsg(ev), ev.side); break;
      case 'declare':
        sfx.card();
        break;
      case 'combo': {
        const info = COMBO_INFO[ev.tag];
        sfx.ult(); sfx.cheer();
        toast(t('{who}連擊！{name}：多拉 {n} 人、聲量 +{v}', { who, name: info ? info.name : '', n: COMBO_BONUS.pull, v: COMBO_BONUS.voice }), ev.side, true);
        chatter('bigPull');
        break;
      }
      case 'policies': {
        const mine = POLICY_BY_ID[ev[me]], theirs = POLICY_BY_ID[ev[opp]];
        if (mine && theirs) toast(t('你的策略：{a}｜對手：{b}', { a: `${mine.icon}${mine.name}`, b: `${theirs.icon}${theirs.name}` }), me, true);
        break;
      }
      case 'venueEnd': if (VENUE_BY_ID[ev.id]) toast(t('場地事件「{name}」結束', { name: VENUE_BY_ID[ev.id].name })); break;
      case 'pass':
        break; // 已用展示卡牌呈現
      case 'challenge': {
        sfx.trap();
        if (ev.n > 0) floatNum(ev.caught ? other(ev.side) : ev.side, `-${ev.n}`, true);
        if (ev.caught) { floatNum(other(ev.side), t('聲量 -{n}', { n: RULES.caughtVoice }), true); hitStop(140); sfx.boo(); if (other(ev.side) === me) buzz([90]); }
        else if (ev.side === me) buzz([60]);
        chatter(ev.caught ? 'caught' : 'wrong');
        const iChallenged = ev.side === me;
        const lost = (n) => (n > 0 ? t('-{n} 人、', { n }) : '');
        if (ev.caught) {
          toast(t(iChallenged ? '抓到吹牛！其實是「{actual}」，對手{lost}聲量 -{v}' : '被抓包！你宣告的其實是「{actual}」，{lost}聲量 -{v}', { actual: nameEN(ev.actual), lost: lost(ev.n), v: RULES.caughtVoice }), ev.side, true);
          pulse(other(ev.side), 'hit');
          if (iChallenged) meReact('big');
        } else {
          const tail = ev.n > 0 ? t('，{who} -{n} 人', { who: iChallenged ? t('你') : (EN ? 'your opponent' : '對手'), n: ev.n }) : '';
          toast(t(iChallenged ? '質疑失敗！「{name}」是真的{tail}' : '對手質疑失敗！「{name}」是真的{tail}', { name: nameEN(ev.name), tail }), other(ev.side), true);
          pulse(ev.side, 'hit');
          if (!iChallenged) meReact('joy'); else oppReact('smug', 1600);
        }
        break;
      }
      case 'expose':
        toast(t(ev.side === me ? '你的陷阱被翻開了：{list}' : '對手的陷阱翻開了：{list}', { list: listJoin(ev.traps.map(nameEN)) }), other(ev.side), true);
        break;
      case 'gameOver':
        if (game && game.winner !== 'draw') {
          victory(game.winner === me ? 'me' : 'opp', game.winner);
          clearTimeout(meFaceTimer); clearTimeout(faceTimer);
          setMeBack(game.winner === me ? 'win' : 'lose');
          setOppFace(game.winner === opp ? 'win' : 'lose');
          buzz(game.winner === me ? [30, 40, 30, 40, 120] : [220]);
        }
        setTimeout(showResult, 2000);
        break;
      default: break;
    }
  }
}

// 引擎與伺服器送來的是中文句子（前面接「我方／對手」）；英文版另組成完整句子
function sideMsg(ev) {
  if (!EN) return `${ev.side === me ? '我方' : '對手'}${ev.msg}`;
  const you = ev.side === me;
  switch (ev.type) {
    case 'encircle': return you ? `You're surrounded and lose ${ev.n} supporters` : `Your opponent is surrounded and loses ${ev.n} supporters`;
    case 'miss': return you ? 'You\'re dizzy. That card missed' : 'Your opponent is dizzy. That card missed';
    case 'sympathy': return `${you ? 'You get' : 'Your opponent gets'} a sympathy vote: the next voter gain is doubled`;
    case 'field': return `${you ? 'Your' : 'Your opponent\'s'} big rally begins!`;
    case 'timeout': return /放行/.test(ev.msg || '')
      ? `${you ? 'You' : 'Your opponent'} didn't respond, so the card was allowed`
      : `${you ? 'Your' : 'Your opponent\'s'} time ran out. Turn ended`;
    default: return tr(ev.msg);
  }
}

// ── 我方回合 ─────────────────────────────
async function startMyTurn() {
  const myGen = gen;
  render();
  await playEvents();
  if (myGen !== gen || !game || game.over) return;
  turnBanner(t('你的回合'), t('第 {r} / {m} 回合', { r: Math.min(game.round, RULES.maxRounds), m: RULES.maxRounds }), me);
  tutorialMyTurn();
  timeLeft = CONFIG.TURN_SECONDS;
  updateTimer();
  clearInterval(timerId);
  timerId = setInterval(() => {
    if (!$('#modal').classList.contains('hidden') && $('#modal').dataset.pause) return; // 看規則時暫停
    timeLeft -= 1;
    if (timeLeft <= 10 && timeLeft > 0) sfx.tick();
    updateTimer();
    if (timeLeft <= 0) { closeModal(); endMyTurn(); }
  }, 1000);
}
function updateTimer() {
  const el = $('#timer');
  el.textContent = String(Math.max(0, timeLeft));
  el.classList.toggle('low', timeLeft <= 10);
  // 最後 5 秒：畫面邊緣紅光閃動
  $('#battle').classList.toggle('urgent', !!(game && !game.over && game.current === me && !game.pending && timeLeft > 0 && timeLeft <= 5));
}

// 回合開場橫幅：從左掃到右；對手回合用小一號
function turnBanner(title, sub, side, small = false) {
  const old = $('#turn-banner');
  if (old) old.remove();
  // 換回合時收掉上一回合還在飄的提示和群眾泡泡，避免跟橫幅疊在一起
  for (const el of [...$('#toasts').children, ...$('#floats').querySelectorAll('.bubble')]) { el.classList.add('fade-out'); setTimeout(() => el.remove(), 220); }
  const b = document.createElement('div');
  b.id = 'turn-banner';
  b.className = `${side} ${small ? 'small' : ''}`;
  b.innerHTML = `<b>${esc(title)}</b><span>${esc(sub)}</span>`;
  $('#battle').appendChild(b);
  setTimeout(() => b.remove(), 1500);
}

async function doPlay(uid) {
  if (!isMyTurn()) return;
  if (mode === 'online') { send({ t: 'play', uid }); closeModal(); return; }
  if (!playCard(game, me, uid)) return;
  humanSkippedLast = false;
  closeModal();
  const myGen = gen;
  render();
  await playEvents();
  if (myGen === gen) afterMyAction();
}

// 主牌打完會自動換人；魔法卡不佔回合，繼續我的回合
function afterMyAction() {
  if (!game || game.over) return;
  if (game.current !== me) { clearInterval(timerId); nextPhase(); }
  else render();
}

async function endMyTurn() {
  if (!game || game.over || game.current !== me) return;
  if (mode === 'online') { send({ t: 'end' }); return; }
  if (game.pending) return;
  clearInterval(timerId);
  const saved = game.players[me].ap;
  humanSkippedLast = true;
  if (gameStats) { if (timeLeft > 0) gameStats.skips += 1; else gameStats.timeouts += 1; }
  endTurn(game);
  toast(timeLeft > 0 ? t('跳過，行程點 {n} 點存著', { n: saved }) : t('時間到，自動跳過'), me);
  chatter('skip');
  const myGen = gen;
  await playEvents();
  if (myGen === gen) nextPhase();
}

// ── 電腦回合：一步一步播放 ───────────────
async function runAI() {
  const myGen = gen;
  busy = true;
  clearInterval(timerId);
  $('#timer').textContent = '…';
  $('#battle').classList.remove('urgent');
  render();
  await playEvents();
  if (myGen === gen && game && !game.over) turnBanner(t('對手回合'), t('第 {r} / {m} 回合', { r: Math.min(game.round, RULES.maxRounds), m: RULES.maxRounds }), opp, true);
  await sleep(1100); // 電腦「想一下」，節奏不要太快
  for (let i = 0; i < 6; i++) {
    if (myGen !== gen || game.over) return;
    if (game.current !== opp) break; // 主牌打完已經換人
    const a = tutorialForceDeclare() ? { kind: 'declare' } : aiStep(game, opp, profile, { ease: curEase() });
    if (!a) break;
    render();
    await playEvents();
    if (myGen !== gen) return;
    if (game.pending) {
      if (tut && tut.step === 'challenge') coach('challenge');
      const challenge = await askChallenge(Date.now() + RULES.respondSeconds * (tut ? 3000 : 1000));
      if (myGen !== gen || game.over) return;
      respond(game, me, challenge);
      render();
      await playEvents();
    }
    await sleep(700);
  }
  if (myGen !== gen || game.over) { busy = false; return; }
  if (game.current === opp) {
    const skipped = game.players[opp].ap;
    endTurn(game);
    toast(t('對手跳過，存了 {n} 點行程點', { n: skipped }), opp);
    chatter('skip');
    await playEvents();
  }
  busy = false;
  if (myGen === gen) nextPhase();
}

// ── 拖曳出牌：把手牌往上拖到場上放開就打出；只點一下照舊打開卡牌說明 ──
let suppressClick = false;
function dragTarget(c) {
  const fx = c.fx || {};
  if (fx.poach || fx.applyStatus) return 'opp';
  return 'me';
}
function bindCardPointer(el, c, ok) {
  let start = null, ghost = null, dragging = false;
  const battle = $('#battle');
  const dockTop = () => $('.dock').getBoundingClientRect().top + 8;
  const cleanup = () => {
    if (ghost) ghost.remove();
    ghost = null; start = null; dragging = false;
    el.classList.remove('lifted');
    battle.classList.remove('dragging', 'drop-ok', 'drag-me', 'drag-opp');
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  el.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dragging) {
      if (dy > -14 && Math.hypot(dx, dy) < 20) return;
      if (!ok || !isMyTurn()) { start = null; return; } // 不能出的牌不給拖，點開可以看原因
      dragging = true;
      try { el.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      const r = el.getBoundingClientRect();
      ghost = el.cloneNode(true);
      ghost.className += ' drag-ghost';
      ghost.style.width = `${r.width}px`;
      ghost.style.height = `${r.height}px`;
      ghost.dataset.ox = String(start.x - r.left);
      ghost.dataset.oy = String(start.y - r.top);
      document.body.appendChild(ghost);
      el.classList.add('lifted');
      battle.classList.add('dragging', `drag-${dragTarget(c)}`);
      sfx.card();
    }
    ghost.style.left = `${e.clientX - Number(ghost.dataset.ox)}px`;
    ghost.style.top = `${e.clientY - Number(ghost.dataset.oy)}px`;
    battle.classList.toggle('drop-ok', e.clientY < dockTop());
  });
  el.addEventListener('pointerup', (e) => {
    if (!dragging) { start = null; return; }
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 50);
    const drop = e.clientY < dockTop();
    cleanup();
    if (drop && isMyTurn() && canPlay(game, me, c.uid)) doPlay(c.uid);
  });
  el.addEventListener('pointercancel', cleanup);
  el.addEventListener('click', () => { if (!suppressClick) openCard(c.uid); });
}

// ── 彈窗 ─────────────────────────────────
function openModal(html, { locked = false, pause = false } = {}) {
  const m = $('#modal');
  $('#modal-box').innerHTML = html;
  m.dataset.locked = locked ? '1' : '';
  m.dataset.pause = pause ? '1' : '';
  m.classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); }

function openCard(uid) {
  const c = loc(game.players[me].hand.find((x) => x.uid === uid));
  if (!c) return;
  const ok = isMyTurn() && canPlay(game, me, uid);
  const cost = cardCost(game, me, c);
  let why = '';
  if (!isMyTurn()) why = t('現在不是你的回合');
  else if (c.type === 'trap' && game.players[me].traps.length >= 2) why = t('最多同時蓋 2 張陷阱');
  else if (!ok) why = t('行程點不足（需要 {n}）', { n: cost });
  // 卡圖與按鈕包成兩欄：桌機版左邊卡、右邊按鈕，不用往下捲就看得到「蓋牌宣告」
  openModal(`<div class="card-modal">
    <div class="big-card ${c.side === 'shared' ? '' : c.side} t-${c.type} ${c.rarity} ${holoClass(c.rarity)}">
      <img class="art" src="${art(c.id)}" alt="">
      <div class="nm">${TYPE[c.type][0]} ${c.name}</div>
      <div class="meta">${t('{type}卡・{rar}・行程點 {cost}', { type: t(TYPE[c.type][1]), rar: t(RAR_NAME[c.rarity]), cost })}${cost > c.cost ? t('（被追問 +1）') : ''}${t(c.type === 'magic' ? '・不佔回合' : '・打出後換對手')}${c.combo ? `・🔗${COMBO_INFO[c.combo].name}` : ''}</div>
      <div class="tx">${c.text}</div>
      ${pttLine(c)}
    </div>
    <div class="card-actions">
    ${why ? `<p class="small center why">${why}</p>` : ''}
    <div class="btns">
      <button class="btn" id="m-cancel">${t('取消')}</button>
      <button class="btn ${me}" id="m-play" ${ok ? '' : 'disabled'}>${t('打出')}</button>
    </div>
    ${c.type !== 'trap' && isMyTurn() ? `<div class="btns"><button class="btn bluff" id="m-declare" ${canDeclareAny(game, me) ? '' : 'disabled'}>${t('🂠 蓋牌宣告…')}</button></div>
      <p class="small center ${canDeclareAny(game, me) ? '' : 'why'}">${declareHint()}</p>` : ''}
    ${c.type === 'trap' && isMyTurn() ? `<p class="small center why">${t('陷阱卡只能正常蓋下，不能蓋牌宣告成別張牌')}</p>` : ''}
    </div></div>`);
  $('#m-cancel').onclick = closeModal;
  $('#m-play').onclick = () => doPlay(uid);
  if ($('#m-declare')) $('#m-declare').onclick = () => openDeclare(uid);
}

function declareHint() {
  const p = game.players[me];
  if (hasStatus(p, 'exposed')) return t('被起底中，這回合不能蓋牌宣告');
  if (game.declaredThisTurn) return t('每回合只能蓋牌宣告 1 次');
  return t('把這張蓋著打出，宣告成任何一張牌。對手可以質疑。');
}

// 選要宣告成哪一張
function openDeclare(uid) {
  const real = loc(game.players[me].hand.find((x) => x.uid === uid));
  if (!real) return;
  const ap = game.players[me].ap;
  // 排序：說實話的那張最前面，接著是付得起的（貴的在前），付不起的排最後並寫出原因
  const costOf = (c) => cardCost(game, me, c);
  const list = declarableCards(game, me).sort((a, b) => {
    if (a.id === real.id || b.id === real.id) return a.id === real.id ? -1 : 1;
    const ua = costOf(a) > ap, ub = costOf(b) > ap;
    if (ua !== ub) return ua ? 1 : -1;
    return ua ? costOf(a) - costOf(b) : costOf(b) - costOf(a);
  });
  // 推薦：付得起的牌裡最貴的那一張（不含說實話），給不知道該吹成哪張的新手
  const top = list.find((c) => c.id !== real.id && costOf(c) <= ap && costOf(c) > costOf(real));
  const items = list.map((c) => {
    const cost = costOf(c);
    const ok = canDeclare(game, me, uid, c.id);
    const tag = c.id === real.id ? `<em>${t('（說實話）')}</em>` : top && c.id === top.id ? `<em class="rec">${t('★ 付得起的最大牌')}</em>` : '';
    const desc = !ok && cost > ap ? `<span class="why">${t('行程點不足（需要 {n}）', { n: cost })}</span>` : `<span>${c.short || c.text}</span>`;
    return `<button class="decl-item ${c.side === 'shared' ? '' : c.side} ${top && c.id === top.id ? 'rec' : ''}" data-as="${c.id}" ${ok ? '' : 'disabled'}>
      <img class="thumb" src="${art(c.id)}" alt="" loading="lazy"><span class="cost">${cost}</span><b>${c.name}${tag}</b>${desc}</button>`;
  }).join('');
  openModal(`<h2>${t('蓋牌宣告')}</h2>
    <p class="small">${t('手上這張是「{name}」。要宣告成哪一張？行程點照宣告的那張付（你有 {ap} 點）。宣告後換對手。', { name: real.name, ap })}</p>
    <div class="decl-list">${items}</div>
    <p class="small">${t('吹牛被抓：你 -{b} 人（聲量爆表時加倍）、聲量 -{v}，效果作廢。對手冤枉你：對手 -{w} 人，效果照常。', { b: RULES.bluffPenalty, v: RULES.caughtVoice, w: RULES.wrongChallenge })}</p>
    <div class="btns"><button class="btn" id="m-back">${t('返回')}</button></div>`, { pause: true });
  $('#m-back').onclick = () => openCard(uid);
  for (const b of document.querySelectorAll('[data-as]')) b.onclick = () => doDeclare(uid, b.dataset.as);
}

async function doDeclare(uid, asId) {
  if (!isMyTurn()) return;
  const realCard = game.players[me].hand.find((x) => x.uid === uid);
  PG.noteBluff(!!realCard && realCard.id !== asId);
  if (mode === 'online') { send({ t: 'declare', uid, as: asId }); closeModal(); return; }
  const apBefore = game.players[me].ap;
  if (!declareCard(game, me, uid, asId)) return;
  const skipped = humanSkippedLast;
  humanSkippedLast = false;
  closeModal();
  const myGen = gen;
  // 電腦一邊播演出，一邊請 Jev 判斷「這次像不像吹牛」
  const jevAsk = askJevBluff({
    asId, round: Math.min(game.round, RULES.maxRounds), apBefore, skippedLastTurn: skipped,
    handSize: game.players[me].hand.length,
    declarerSupporters: game.players[me].supporters, otherSupporters: game.players[opp].supporters,
    history: { bluffs: profile.bluffs, honest: profile.honest },
  });
  render();
  await playEvents();
  if (myGen !== gen || !game || !game.pending) return;
  showWaitingRespond(Date.now() + 1800);
  const [jevBluff] = await Promise.all([jevAsk, sleep(1300 + Math.random() * 900)]); // 電腦想一下
  if (myGen !== gen || !game || !game.pending) return;
  const d = respondDecision(game, opp, { profile, jevBluff, ease: curEase() });
  respond(game, opp, d.challenge);
  toast(t('電腦研判你吹牛的機率：{p}%', { p: Math.round(d.p * 100) }) + (d.wJev ? t('（含 Jev 判斷）') : ''), opp);
  closeModal();
  render();
  await playEvents();
  if (myGen === gen) afterMyAction();
}

// 請伺服器問 Jev。只送遊戲數字；失敗或逾時回傳 null（改用歷史紀錄），不會當成「不是吹牛」
async function askJevBluff(facts) {
  if (!server.jev) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const r = await fetch('/api/ai/read', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(facts), signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    return typeof d.bluff === 'number' ? d.bluff : null;
  } catch (e) {
    console.warn('Jev 判斷失敗，這次改用歷史紀錄：', e.message || e);
    return null;
  } finally {
    clearTimeout(t);
  }
}

// ── 電腦強度自動調整（只在對戰電腦）────────────────
// 每局結束（或中途離開）記一筆戰績，問 Jev「玩家是不是快放棄了」「電腦是不是太好打」，
// 由這裡的規則決定升降一級。Jev 失敗時改用簡單規則，不把失敗當成判斷結果。
function recordGame(result) {
  if (mode !== 'local' || !game || !gameStats || gameKind !== 'normal') return; // 每日挑戰、教學不影響電腦強度
  const st = gameStats;
  gameStats = null; // 一局只記一次
  mood.recent.push({
    r: result,
    margin: game.players[me].supporters - game.players[opp].supporters,
    rounds: Math.min(Math.max(game.round, 1), RULES.maxRounds),
    skips: Math.min(st.skips, 12), timeouts: Math.min(st.timeouts, 12),
    minutes: Math.min(120, Math.round((Date.now() - st.startedAt) / 60000)),
  });
  mood.recent = mood.recent.slice(-8);
  mood.games = Math.min(10000, (mood.games || 0) + 1);
  saveJSON('bg_mood', mood);
  adjustDifficulty();
}

async function adjustDifficulty() {
  const before = ease;
  let next = ease;
  const read = await askJevMood();
  if (read) {
    if (read.frustrated >= 0.6 && read.tooEasy < 0.5) next = ease + 1;
    else if (read.tooEasy >= 0.6 && read.frustrated < 0.5) next = ease - 1;
  } else {
    const last = mood.recent.slice(-3);
    if (last.length === 3 && last.every((g) => g.r === 'loss' || g.r === 'quit')) next = ease + 1;
    else if (mood.recent.slice(-2).length === 2 && mood.recent.slice(-2).every((g) => g.r === 'win')) next = ease - 1;
  }
  ease = Math.max(0, Math.min(EASE_MAX, next));
  saveJSON('bg_ease', ease);
  if (ease > before) easeNotice = t('電腦這局會手下留情一點（強度：{name}）', { name: t(EASE_NAMES[ease]) });
  else if (ease < before) easeNotice = ease === 0 ? t('你變強了！電腦恢復全力') : t('電腦認真一點了（強度：{name}）', { name: t(EASE_NAMES[ease]) });
}

// 只送遊戲數字；失敗或逾時回傳 null
async function askJevMood() {
  if (!server.jev) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch('/api/ai/mood', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctrl.signal,
      body: JSON.stringify({ recent: mood.recent, ease, games: mood.games }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    return typeof d.frustrated === 'number' && typeof d.tooEasy === 'number' ? d : null;
  } catch (e) {
    console.warn('Jev 心情判斷失敗，改用簡單規則：', e.message || e);
    return null;
  } finally {
    clearTimeout(t);
  }
}

// 對手蓋牌宣告：跳出質疑／放行，限時 8 秒，時間到視同放行
let respondTimer = null;
function askChallenge(deadlineAt) {
  return new Promise((resolve) => {
    const pd = game.pending;
    const as = CARD_BY_ID[pd.asId];
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearInterval(respondTimer);
      closeModal();
      resolve(v);
    };
    // 桌機版同樣左右兩欄：左邊宣告的卡、右邊倒數和「放行／質疑」，不用往下捲
    openModal(`<h2>${t('對手蓋牌宣告')}</h2><div class="card-modal">
      <div class="big-card ${as.side === 'shared' ? '' : as.side} facedown">
        <div class="art-box"><img class="art" src="${art(as.id)}" alt=""><span class="stamp">${t('宣告')}</span></div>
        <div class="nm">${as.name}</div>
        <div class="meta">${t('{type}卡・行程點 {cost}', { type: t(TYPE[as.type][1]), cost: as.cost })}</div><div class="tx">${as.text}</div>
      </div>
      <div class="card-actions">
      <div class="count-ring small-ring" id="m-rcount">${RULES.respondSeconds}</div>
      <p class="small center">${t('質疑要付出：你下回合行程點 -1。<br>抓到吹牛 → 對手 -{b} 人、聲量 -{v}、效果作廢；猜錯 → 你 -{w} 人。', { b: RULES.bluffPenalty, v: RULES.caughtVoice, w: RULES.wrongChallenge })}</p>
      <div class="btns">
        <button class="btn" id="m-pass">${t('放行')}</button>
        <button class="btn danger" id="m-challenge">${t('🔍 質疑！')}</button>
      </div></div></div>`, { locked: true });
    $('#m-pass').onclick = () => finish(false);
    $('#m-challenge').onclick = () => finish(true);
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadlineAt - (Date.now() + clockOffset * (mode === 'online' ? 1 : 0))) / 1000));
      const el = $('#m-rcount');
      if (el) { el.textContent = left; el.style.setProperty('--p', `${(left / RULES.respondSeconds) * 100}%`); }
      if (left <= 0) finish(false);
    };
    clearInterval(respondTimer);
    respondTimer = setInterval(tick, 200);
    tick();
  });
}

// 自己蓋牌宣告後，等對手決定
function showWaitingRespond(deadlineAt) {
  const pd = game.pending;
  if (!pd) return;
  const as = CARD_BY_ID[pd.asId];
  openModal(`<h2>${t('等對手決定…')}</h2>
    <p class="center">${t('你蓋牌宣告了「{name}」', { name: as.name })}</p>
    <div class="count-ring small-ring" id="m-wcount">${RULES.respondSeconds}</div>
    <p class="small center">${t('對手正在決定要質疑還是放行')}</p>`, { locked: true });
  clearInterval(respondTimer);
  respondTimer = setInterval(() => {
    const el = $('#m-wcount');
    if (!el || !game || !game.pending) { clearInterval(respondTimer); return; }
    const left = Math.max(0, Math.ceil((deadlineAt - (Date.now() + (mode === 'online' ? clockOffset : 0))) / 1000));
    el.textContent = left;
    el.style.setProperty('--p', `${(left / RULES.respondSeconds) * 100}%`);
  }, 200);
}

function openUlt() {
  if (!isMyTurn() || !canBurst(game, me)) return;
  const avail = availableUlts(game, me).map((u) => u.id);
  const gaffe = hasStatus(game.players[me], 'gaffe');
  const items = ULTS[me].map((u) => {
    const used = game.players[me].usedUlts.includes(u.id);
    let note = '';
    if (used) note = t('（本局已用過）');
    else if (gaffe) note = t('（失言中，不能發動）');
    else if (u.minRound && game.round < u.minRound) note = t('（第 {n} 回合後）', { n: u.minRound });
    return `<button class="ult-item" data-ult="${u.id}" ${avail.includes(u.id) ? '' : 'disabled'}><b>${u.name}${note}</b><span>${u.text}</span></button>`;
  }).join('');
  openModal(`<h2>${t('🔥 聲量爆表！擇一')}</h2>
    <div class="ult-list">${items}
      <button class="ult-item" data-ult="burst"><b>${t('進入爆表狀態')}</b><span>${t('2 回合內拉票 +50%')}</span></button>
    </div>
    <div class="btns"><button class="btn" id="m-cancel">${t('先不要')}</button></div>`);
  for (const b of document.querySelectorAll('[data-ult]')) {
    b.onclick = () => {
      if (mode === 'online') {
        send(b.dataset.ult === 'burst' ? { t: 'burst' } : { t: 'ult', id: b.dataset.ult });
        closeModal();
        return;
      }
      if (b.dataset.ult === 'burst') enterBurst(game, me);
      else useUlt(game, me, b.dataset.ult);
      closeModal();
      playEvents();
      render();
    };
  }
  $('#m-cancel').onclick = closeModal;
}

function openRules(first = false, then = null) {
  const ok = `<div class="btns"><button class="btn primary" id="m-ok">${t(first ? '開始！' : '知道了')}</button></div>`;
  const done = () => { closeModal(); if (then) then(); };
  if (EN) { openModal(rulesHTML_EN(RULES, CONFIG) + ok, { pause: true }); $('#m-ok').onclick = done; return; }
  openModal(`<h2>怎麼玩</h2>
    <ul>
      <li>場上有 100 位灰色<b>中間選民</b>，先拉到 <b>${RULES.winAt} 人（過半）</b>就贏；第 ${RULES.maxRounds} 回合結束時，支持者多的一方獲勝。</li>
      <li><b>一回合出一張牌</b>：點手牌看說明，按「打出」，打完就換對手。不想出可以按「跳過」。每回合限時 ${CONFIG.TURN_SECONDS} 秒。</li>
      <li><b>行程點</b>（金色圓點）每回合 +${RULES.apPerTurn}，沒用完會存著，最多 ${RULES.apCap} 點。存起來就能打大牌。</li>
      <li>✨<b>魔法卡不佔回合</b>：用完還可以再出一張牌（每回合最多 1 張魔法卡）。大絕招也不佔回合。</li>
      <li>每回合抽 1 張牌，手牌最多 5 張。牌庫無限、完全隨機。</li>
      <li><b>聲量條</b>集滿 100 會出現「聲量爆表」：發動大絕招（每招每局一次），或進入爆表狀態 2 回合拉票 +50%。</li>
      <li>越後期，中間選民越難拉。被攻擊 2 次會觸發<b>同情票</b>，下次拉票加倍。</li>
      <li>卡牌：📣攻擊 👥召喚 ✨魔法 🪤陷阱（蓋著等對方觸發）🌀狀態 🎪場地。</li>
      <li><b>蓋牌宣告</b>：點手牌選「蓋牌宣告」，把牌蓋著打出並宣告成任何一張牌（行程點照宣告的付），可以說實話也可以吹牛。算這回合出的牌。</li>
      <li><b>質疑</b>：對手蓋牌宣告時你有 ${RULES.respondSeconds} 秒決定。質疑要付下回合行程點 -1：抓到吹牛，對手 -${RULES.bluffPenalty} 人、聲量 -${RULES.caughtVoice}，效果作廢；猜錯，你 -${RULES.wrongChallenge} 人。</li>
      <li><b>競選策略</b>：開局從 3 張策略選 1 張，整局有效，選好後雙方公開。</li>
      <li><b>場地事件</b>：第 3、6、9 回合開始時翻一張全場事件（例如颱風假、跨年晚會），持續 3 回合，雙方同時受影響。</li>
      <li><b>連擊</b>：卡牌右上角的小圖示是系列（📱網路、👟基層、📑幕僚）。同一回合先打魔法卡、再打同系列的牌，額外拉 ${COMBO_BONUS.pull} 人、聲量 +${COMBO_BONUS.voice}。</li>
    </ul>
    <div class="btns"><button class="btn primary" id="m-ok">${first ? '開始！' : '知道了'}</button></div>`, { pause: true });
  $('#m-ok').onclick = done;
}

// 支持開發者：先說清楚錢給誰、不是政治獻金、遊戲內沒有好處，再開新分頁到外部贊助頁
function sponsorUrl() {
  const u = CONFIG.SPONSOR_URL;
  return typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
}
function openSponsor() {
  const url = sponsorUrl();
  if (!url) return;
  openModal(`<h2>${t('☕ 支持開發者')}</h2>
    <p>${t('這款遊戲由獨立開發者一個人製作，免費遊玩。如果你玩得開心，可以小額贊助，用來支付伺服器與 AI 美術、配音的費用。')}</p>
    <ul class="sponsor-notes">
      <li>${t('款項只給開發者個人，<b>與任何候選人、政黨或競選團隊無關，不是政治獻金</b>，也不會轉交任何陣營。')}</li>
      <li>${t('贊助<b>不會</b>在遊戲裡得到任何好處，對戰對所有人都一樣公平。')}</li>
      <li>${t('付款在外部的贊助平台完成，本站不會經手或保存你的付款資料。')}</li>
    </ul>
    <div class="btns"><a class="btn primary" id="m-go" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${t('前往贊助頁')}</a><button class="btn" id="m-ok">${t('先不用')}</button></div>`, { pause: true });
  $('#m-go').onclick = () => setTimeout(closeModal, 300);
  $('#m-ok').onclick = closeModal;
}

function openPrivacy() {
  if (EN) {
    openModal(`${privacyHTML_EN(CONFIG)}<div class="btns"><button class="btn primary" id="m-ok">Close</button></div>`, { pause: true });
    $('#m-ok').onclick = closeModal;
    return;
  }
  openModal(`<h2>隱私聲明</h2>
    <p>不需註冊，不蒐集姓名、電子郵件或其他聯絡資料。</p>
    <p><b>連線對戰</b>時，伺服器會暫存你輸入的暱稱、隨機產生的玩家識別碼與對局內容，只用來進行這一局；對局結束約 1 分鐘後刪除。暱稱會顯示給對手。</p>
    <p><b>暱稱審核</b>：你輸入的暱稱會送到 TypeSafe 的 Jev 模型，判斷是否冒充真實人物或官方、罵人、歧視或拉票。審核結果（只有暱稱與通過與否）在伺服器保存 7 天，避免重複審核。請不要在暱稱裡放個人資料。</p>
    <p><b>回報問題</b>：你寫的回報內容會送到 TypeSafe 的 Jev 模型自動分類；勾選時另附這局的遊戲數字與瀏覽器種類（例如 Safari、iOS、是否在 LINE 裡開啟），不含 IP 或任何識別資料。回報最多保存 7 天，彙整寄給作者後刪除。</p>
    <p><b>聯絡信箱</b>：寄到聯絡信箱的信，主旨與內文會送到 TypeSafe 的 Jev 模型自動分類（例如下架要求、錯誤回報），寄件人地址不會送出；需要處理的信會轉寄給作者本人。</p>
    <p><b>支持開發者</b>：按「前往贊助頁」會在新分頁開啟外部贊助平台，付款與個人資料由該平台處理，本站不會收到或保存；贊助與否不影響遊戲。</p>
    <p>你的瀏覽器會在你的裝置上記住：是否靜音與音樂、音效的音量、是否看過教學、上次用的暱稱、進行中對局的識別碼（關閉分頁即清除），以及<b>你對戰電腦時的出牌習慣統計</b>（被抓到吹牛幾次、多常質疑），讓電腦學著猜你；另外還有成就、對戰統計、卡牌圖鑑與每日挑戰紀錄。這些都只存在你的裝置上，不會上傳。</p>
    <p><b>對戰電腦時</b>，你蓋牌宣告的當下，伺服器可能把<b>遊戲數字</b>（回合、雙方人數、宣告的卡、上述習慣統計）送到 TypeSafe 的 Jev 模型，請它判斷你像不像在吹牛。送出的資料不含暱稱、IP 或任何個人資料。</p>
    <p><b>電腦強度</b>：每局對戰電腦結束後，伺服器會把<b>最近幾局的遊戲數字</b>（勝負、人數差距、回合數、跳過與逾時次數、局長）送到 TypeSafe 的 Jev 模型，判斷要不要讓電腦放水。不含暱稱、IP 或任何個人資料；戰績統計只存在你的裝置上。</p>
    <p><b>防機器人</b>：線上對戰時，伺服器會記錄你每個動作的反應時間（毫秒），對局結束後把<b>統計數字</b>（平均、最快、變化程度、近一小時場數）送到 TypeSafe 的 Jev 模型，判斷操作像不像腳本。被判定可疑時，會要求做一次真人驗證或暫停線上對戰一段時間。送出的資料不含暱稱、IP 或玩家識別碼。IP 只以每天更換的雜湊值暫存在伺服器記憶體，用來計算近一小時的場數；可疑標記只記在隨機玩家識別碼上，最多保留 24 小時。</p>
    <p>網站與連線伺服器由 Cloudflare 託管。Cloudflare 會為了安全與維運記錄連線資訊（例如 IP 位址），依其隱私權政策處理；若啟用真人驗證（Cloudflare Turnstile），也適用其隱私權政策。本站自行記錄的連線資訊保存不超過 30 天。本站沒有使用廣告或追蹤工具。</p>
    <p>問題或要求：<a href="mailto:${CONFIG.CONTACT_EMAIL}">${CONFIG.CONTACT_EMAIL}</a></p>
    <p class="small">本作為政治諷刺娛樂，非任何候選人、政黨或競選團隊製作，內容不代表當事人言行。角色為原創 Q 版人偶，美術由 AI 生成。</p>
    <div class="btns"><button class="btn primary" id="m-ok">關閉</button></div>`, { pause: true });
  $('#m-ok').onclick = closeModal;
}

function openMenu() {
  openModal(`<h2>${t('選單')}</h2>
    <div class="btns" style="flex-direction:column">
      <button class="btn" id="m-rules">${t('怎麼玩')}</button>
      <button class="btn" id="m-priv">${t('隱私聲明')}</button>
      <button class="btn" id="m-report">${t('回報問題')}</button>
      <button class="btn" id="m-album">${t('🏆 成就與圖鑑')}</button>
      ${soundPanelHTML()}
      <button class="btn" id="m-home">${t(mode === 'online' && game && !game.over ? '離開（30 秒後判負）' : '回首頁（放棄這局）')}</button>
      <button class="btn primary" id="m-ok">${t('繼續')}</button>
    </div>
    <p class="small center">${t('電腦強度：{name}（依你的戰績自動調整）', { name: t(EASE_NAMES[ease]) })}
      ${ease > 0 ? `<button class="link" id="m-ease">${t('改回標準')}</button>` : ''}</p>`, { pause: true });
  if ($('#m-ease')) $('#m-ease').onclick = () => { ease = 0; saveJSON('bg_ease', 0); easeNotice = t('下一局電腦恢復全力'); openMenu(); };
  $('#m-rules').onclick = () => openRules();
  $('#m-priv').onclick = openPrivacy;
  $('#m-report').onclick = openReport;
  $('#m-album').onclick = () => openAlbum(true);
  bindSoundPanel();
  $('#m-home').onclick = goHome;
  $('#m-ok').onclick = closeModal;
}

// ── 聲音設定：音樂、音效各自開關＋音量滑桿，另有「全部靜音」（同右上 🔊）──
function soundPanelHTML() {
  const row = (id, icon, label, on, vol) => `<div class="snd-row" data-snd="${id}">
      <span class="snd-ico" aria-hidden="true">${icon}</span>
      <label class="snd-label" for="snd-${id}">${t(label)}</label>
      <input type="range" id="snd-${id}" min="0" max="100" step="5" value="${Math.round(vol * 100)}" ${on ? '' : 'disabled'} aria-label="${t(label)}">
      <span class="snd-val">${on ? `${Math.round(vol * 100)}%` : ''}</span>
      <button class="snd-toggle ${on ? 'on' : ''}" id="snd-${id}-on" aria-pressed="${on}" aria-label="${t(label)}">${t(on ? '開' : '關')}</button>
    </div>`;
  return `<div class="sound-panel">
    ${row('music', '🎵', '背景音樂', isMusicOn(), getMusicVolume())}
    ${row('sfx', '🔔', '音效', isSfxOn(), getSfxVolume())}
    <label class="snd-all"><input type="checkbox" id="snd-mute" ${isMuted() ? 'checked' : ''}> ${t('全部靜音（同右上 🔊 按鈕）')}</label>
  </div>`;
}
function bindSoundPanel() {
  const panel = document.querySelector('.sound-panel');
  if (!panel) return;
  const chans = {
    music: { isOn: isMusicOn, setOn: setMusicOn, get: getMusicVolume, set: setMusicVolume },
    sfx: { isOn: isSfxOn, setOn: setSfxOn, get: getSfxVolume, set: setSfxVolume },
  };
  const refresh = (id) => {
    const c = chans[id], on = c.isOn() && c.get() > 0;
    const row = panel.querySelector(`[data-snd="${id}"]`);
    const range = row.querySelector('input'), btn = row.querySelector('.snd-toggle');
    range.disabled = !c.isOn();
    row.querySelector('.snd-val').textContent = c.isOn() ? `${Math.round(c.get() * 100)}%` : '';
    btn.textContent = t(on ? '開' : '關');
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  const preview = (id) => { if (id === 'sfx') sfx.pop(); };
  for (const id of Object.keys(chans)) {
    const c = chans[id];
    const range = $(`#snd-${id}`);
    range.addEventListener('input', () => { unlock(); c.set(range.value / 100); refresh(id); });
    range.addEventListener('change', () => preview(id));
    $(`#snd-${id}-on`).onclick = () => {
      unlock();
      const turnOn = !(c.isOn() && c.get() > 0);
      c.setOn(turnOn);
      if (turnOn && c.get() <= 0) { c.set(0.6); range.value = 60; }  // 拉到 0 後再按「開」，給一個聽得到的音量
      refresh(id);
      if (turnOn) preview(id);
    };
  }
  $('#snd-mute').onchange = (e) => { unlock(); setMuted(e.target.checked); updateMuteIcon(); };
}
function openSound() {
  openModal(`<h2>${t('🔊 聲音設定')}</h2>
    ${soundPanelHTML()}
    <p class="small">${t('背景音樂在對戰時播放。設定只存在這台裝置的瀏覽器。')}</p>
    <div class="btns"><button class="btn primary" id="m-ok">${t('關閉')}</button></div>`);
  bindSoundPanel();
  $('#m-ok').onclick = closeModal;
}

// ── 每日挑戰 ───────────────────────────────
function openDaily() {
  const date = taipeiToday();
  const side = PG.dailySide(date);
  const r = PG.dailyRecord(date);
  openModal(`<h2>${t('📅 每日挑戰')}</h2>
    <p>${t('今天（{d}）大家打同一副牌：用{side}對戰全力電腦。可以重來，記錄最佳結果。', { d: date.slice(5).replace('-', '/'), side: SIDE_NAME[side] })}</p>
    <p class="small">${r ? `${r.won ? t('今天已過關') : t('今天還沒過關')}・${t('最佳差距 {n}', { n: r.best > 0 ? `+${r.best}` : r.best })}・${t('已挑戰 {n} 次', { n: r.tries })}` : t('今天還沒挑戰')}・${t('連勝 {n} 天', { n: PG.dailyStreak(date) })}</p>
    <div class="btns"><button class="btn" id="m-cancel">${t('返回')}</button><button class="btn ${side}" id="m-go">${t('開始挑戰')}</button></div>`);
  $('#m-cancel').onclick = closeModal;
  $('#m-go').onclick = () => startGame(side, 'daily');
}

// ── 成就與圖鑑 ─────────────────────────────
function openAlbum(fromMenu = false, tab = 'ach') {
  const st = PG.getStats(), got = PG.unlocked(), seen = PG.seenCards();
  const tabs = [['ach', t('成就')], ['cards', t('卡牌')], ['pol', t('策略')], ['ven', t('場地事件')]];
  let body = '';
  if (tab === 'ach') {
    body = `<p class="small">${t('對戰 {g} 場・勝 {w} 場・抓到吹牛 {c} 次・連擊 {k} 次', { g: st.games || 0, w: st.wins || 0, c: st.catches || 0, k: st.combos || 0 })}</p>
      <div class="ach-list">${PG.ACHIEVEMENTS.map((a) => `<div class="ach ${got[a.id] ? 'got' : ''}"><span class="ico">${got[a.id] ? a.icon : '🔒'}</span><span><b>${esc(a.name)}</b>${esc(a.text)}</span></div>`).join('')}</div>`;
  } else if (tab === 'cards') {
    const list = CARDS.filter((c) => c.side === 'shared' || c.side === 'blue' || c.side === 'green');
    body = `<p class="small">${t('已收集 {n} / {m} 張（抽到過就算）', { n: list.filter((c) => seen.has(c.id)).length, m: list.length })}</p>
      <div class="gallery">${list.map((c) => seen.has(c.id)
        ? `<button class="g-card ${c.side === 'shared' ? '' : c.side} t-${c.type} ${c.rarity} ${holoClass(c.rarity)}" data-gal="${c.id}"><img src="${art(c.id)}" alt="" loading="lazy"><b>${esc(c.name)}</b></button>`
        : '<div class="g-card unknown"><span>？</span></div>').join('')}</div>`;
  } else if (tab === 'pol') {
    const used = new Set(st.policies || []);
    body = `<div class="ach-list">${POLICIES.map((p) => `<div class="ach ${used.has(p.id) ? 'got' : ''}"><span class="ico">${p.icon}</span><span><b>${esc(p.name)}</b>${esc(p.text)}</span></div>`).join('')}</div>`;
  } else {
    const met = new Set(st.venues || []);
    body = `<div class="ach-list">${VENUES.map((v) => `<div class="ach ${met.has(v.id) ? 'got' : ''}"><span class="ico">${met.has(v.id) ? v.icon : '❔'}</span><span><b>${met.has(v.id) ? esc(v.name) : '？？？'}</b>${met.has(v.id) ? esc(v.text) : t('還沒遇過')}</span></div>`).join('')}</div>`;
  }
  openModal(`<h2>${t('🏆 成就與圖鑑')}</h2>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${n}</button>`).join('')}</div>
    ${body}
    <p class="small">${t('紀錄只存在這台裝置的瀏覽器。')}</p>
    <div class="btns"><button class="btn primary" id="m-ok">${t(fromMenu ? '返回' : '關閉')}</button></div>`, { pause: true });
  for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => openAlbum(fromMenu, b.dataset.tab);
  for (const b of document.querySelectorAll('[data-gal]')) b.onclick = () => galleryCard(b.dataset.gal, fromMenu);
  $('#m-ok').onclick = fromMenu ? openMenu : closeModal;
}
function galleryCard(id, fromMenu) {
  const c = CARD_BY_ID[id];
  openModal(`<div class="card-modal"><div class="big-card ${c.side === 'shared' ? '' : c.side} t-${c.type} ${c.rarity} ${holoClass(c.rarity)}">
      <img class="art" src="${art(c.id)}" alt="">
      <div class="nm">${TYPE[c.type][0]} ${esc(c.name)}</div>
      <div class="meta">${t('{type}卡・{rar}・行程點 {cost}', { type: t(TYPE[c.type][1]), rar: t(RAR_NAME[c.rarity]), cost: c.cost })}${c.combo ? `・🔗${COMBO_INFO[c.combo].name}` : ''}</div>
      <div class="tx">${esc(c.text)}</div>${pttLine(c)}</div>
    <div class="card-actions"><div class="btns"><button class="btn primary" id="m-ok">${t('返回')}</button></div></div></div>`, { pause: true });
  $('#m-ok').onclick = () => openAlbum(fromMenu, 'cards');
}

// ── 互動教學 ───────────────────────────────
// 固定手牌，一步一步提示：出牌 → 連擊 → 對手蓋牌時質疑 → 自己蓋牌宣告。電腦用最溫和的強度。
function openTutorial() {
  openModal(`<h2>${t('🎓 新手教學')}</h2><p>${t('跟著提示打一局：出牌、連擊、質疑、蓋牌吹牛，大約 3 分鐘。選一邊開始：')}</p>
    <div class="btns"><button class="btn blue" id="m-tb">${SIDE_NAME.blue}</button><button class="btn green" id="m-tg">${SIDE_NAME.green}</button></div>
    <div class="btns"><button class="btn" id="m-cancel">${t('返回')}</button></div>`);
  $('#m-tb').onclick = () => startGame('blue', 'tutorial');
  $('#m-tg').onclick = () => startGame('green', 'tutorial');
  $('#m-cancel').onclick = closeModal;
}
function setupTutorial() {
  const mk = (id) => ({ ...CARD_BY_ID[id], uid: game.nextUid++ });
  const netAttack = me === 'blue' ? 'b_news' : 'g_flash';
  game.players[me].hand = ['s_street', 's_buzz', netAttack, 's_forum', 's_rain'].map(mk);
  tut = { step: 'play', turns: 0, forceDeclare: false, net: netAttack };
}
const TUT_TEXT = {
  play: '把「{a}」往上拖到場上放開（或點一下再按「打出」）。一回合只能出一張主牌，出完就換對手。',
  wait: '很好！現在換對手出牌，看看他做什麼。',
  combo: '魔法卡不佔回合。卡牌右上角的 📱 是系列：先打「{b}」，再打同系列的「{c}」，就是連擊！',
  comboOk: '連擊成功！多拉 2 人、聲量 +10。接下來注意對手…',
  challenge: '對手把一張牌蓋著宣告了！覺得他在吹牛就按「質疑」，猜錯自己會扣人。',
  declare: '換你吹牛看看：點一張手牌 →「蓋牌宣告」→ 選一張比較強的牌。對手可能會質疑你喔。',
  done: '教學完成！之後電腦會手下留情，把這局打完吧。想再看規則可以按右上角選單。',
};
function coach(key, vars = {}, withOk = false) {
  let el = $('#coach');
  if (!el) { el = document.createElement('div'); el.id = 'coach'; document.body.appendChild(el); }
  el.innerHTML = `<span class="who">🎓</span><span class="msg">${esc(t(TUT_TEXT[key], vars))}</span>${withOk ? `<button class="btn primary" id="coach-ok">${t('知道了')}</button>` : ''}`;
  el.className = '';
  if (withOk) $('#coach-ok').onclick = hideCoach;
}
function hideCoach() { const el = $('#coach'); if (el) el.className = 'hidden'; }
function tutorialTarget(c) {
  if (!tut) return false;
  if (tut.step === 'play') return c.id === 's_street';
  if (tut.step === 'combo') return game.comboTag === 'net' ? c.id === tut.net : c.id === 's_buzz';
  return false;
}
function tutorialMyTurn() {
  if (!tut) return;
  tut.turns += 1;
  const nm = (id) => CARD_BY_ID[id].name;
  if (tut.step === 'play' || tut.turns === 1) { tut.step = 'play'; coach('play', { a: nm('s_street') }); return; }
  if (tut.turns === 2) { tut.step = 'combo'; coach('combo', { b: nm('s_buzz'), c: nm(tut.net) }); render(); return; }
  if (tut.turns >= 4) { tut.step = 'done'; coach('done', {}, true); tut = null; return; }
  if (tut.turns === 3) { tut.step = 'declare'; coach('declare'); render(); }
}
function tutorialEvents(events) {
  for (const ev of events) {
    if (!tut) return;
    if (ev.type === 'play' && ev.side === me && tut.step === 'play') { tut.step = 'wait'; coach('wait'); }
    if (ev.type === 'combo' && ev.side === me) { tut.step = 'comboOk'; tut.forceDeclare = true; coach('comboOk'); }
    if (ev.type === 'turnEnd' && ev.side === me && tut.step === 'combo') { tut.forceDeclare = true; }
    if (ev.type === 'declare' && ev.side === me && tut.step === 'declare') { tut.step = 'done'; setTimeout(() => { coach('done', {}, true); tut = null; }, 2500); }
  }
}
// 教學第二輪：電腦一定會蓋牌宣告一次，讓玩家練習質疑
function tutorialForceDeclare() {
  if (!tut || !tut.forceDeclare || !canDeclareAny(game, opp)) return false;
  const hand = game.players[opp].hand.filter((c) => c.type !== 'trap');
  const as = declarableCards(game, opp).filter((c) => cardCost(game, opp, c) <= game.players[opp].ap).sort((a, b) => b.cost - a.cost)[0];
  if (!hand.length || !as) return false;
  const junk = hand.find((c) => c.id !== as.id) || hand[0];
  tut.forceDeclare = false;
  tut.step = 'challenge';
  return declareCard(game, opp, junk.uid, as.id);
}

// ── 電視台展示模式：首頁閒置一段時間後，自動播電腦對電腦的對局；按任何鍵或點一下就回首頁 ──
let attractTimer = null;
const attractOn = () => window.parent !== window || /[?&](tv|attract)=1/.test(location.search);
function setupAttract() {
  if (!attractOn()) return;
  const wake = () => { if (gameKind === 'demo') stopDemo(); else armAttract(); };
  for (const evn of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(evn, wake, { capture: true, passive: true });
  armAttract();
}
function armAttract() {
  clearTimeout(attractTimer);
  if (!attractOn()) return;
  attractTimer = setTimeout(() => { if (!$('#title').classList.contains('hidden') && $('#modal').classList.contains('hidden')) startDemo(); else armAttract(); }, 25_000);
}
function stopAttract() { clearTimeout(attractTimer); }
function startDemo() {
  // 電視台可能整夜開著：跨日到投票日就不再播展示，直接顯示關閉畫面
  const reason = closedReason();
  if (reason) { gen += 1; game = null; syncBoard(null); crowd.stop(); music(false); $('#closed-msg').textContent = tr(reason); show('closed'); return; }
  gen += 1;
  mode = 'local';
  gameKind = 'demo';
  names = { blue: null, green: null };
  const side = Math.random() < 0.5 ? 'blue' : 'green';
  game = createGame({ seed: Math.floor(Math.random() * 2 ** 31), today: taipeiToday() });
  setupBattle(side);
  aiChoosePolicy(game, 'blue'); aiChoosePolicy(game, 'green');
  takeEvents(game);
  render();
  let b = $('#demo-banner');
  if (!b) { b = document.createElement('div'); b.id = 'demo-banner'; $('#battle').appendChild(b); }
  b.textContent = t('展示中・按任意鍵或點一下開始玩');
  b.classList.remove('hidden');
  demoLoop(gen);
}
async function demoLoop(myGen) {
  while (game && !game.over && myGen === gen) {
    const side = game.current;
    await sleep(900);
    for (let i = 0; i < 6 && myGen === gen && !game.over && game.current === side; i++) {
      const a = aiStep(game, side, null, { ease: 0 });
      if (!a) break;
      render();
      await playEvents();
      if (myGen !== gen) return;
      if (game.pending) {
        await sleep(1200);
        const d = respondDecision(game, other(side), {});
        respond(game, other(side), d.challenge);
        render();
        await playEvents();
      }
      await sleep(600);
    }
    if (myGen !== gen || !game || game.over) break;
    if (game.current === side) { endTurn(game); render(); await playEvents(); }
  }
}
function demoFinished() {
  const myGen = gen;
  setTimeout(() => { if (myGen === gen && gameKind === 'demo') startDemo(); }, 5000);
}
function stopDemo() {
  gen += 1;
  music(false);
  gameKind = 'normal';
  game = null;
  syncBoard(null);
  crowd.stop();
  const b = $('#demo-banner'); if (b) b.classList.add('hidden');
  closeModal();
  show('title', { vt: true });
  armAttract();
}

// ── 回報問題 ───────────────────────────────
// 回報內容會送 TypeSafe 的 Jev 分類；可附上這局的遊戲狀態（數字與瀏覽器種類，不含任何識別資料）
function reportDiag() {
  const ua = navigator.userAgent;
  const inApp = /Line\//i.test(ua) ? 'LINE' : /FBAN|FBAV/i.test(ua) ? 'Facebook' : /Instagram/i.test(ua) ? 'Instagram' : 'no';
  const browser = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'other';
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : 'other';
  const d = { mode, browser, os, inApp, viewport: `${innerWidth}x${innerHeight}`, ease };
  if (game) Object.assign(d, { side: me, round: game.round, blue: game.players.blue.supporters, green: game.players.green.supporters, over: !!game.over, pending: !!game.pending });
  return d;
}

function openReport() {
  openModal(`<h2>${t('回報問題')}</h2>
    <p class="small">${t('遇到錯誤、覺得某張卡不妥，或有任何建議，都可以寫在這裡。請不要寫姓名、電話等個人資料。')}</p>
    <textarea id="m-text" class="input" rows="5" maxlength="1000" placeholder="${t('例如：第 3 回合按了跳過，畫面就卡住不動')}" style="min-height:120px;padding:10px 12px;resize:vertical"></textarea>
    <label class="small" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" id="m-diag" checked>${t('附上這局的遊戲狀態與瀏覽器種類（幫助找錯誤）')}</label>
    <p class="small err" id="m-err"></p>
    <p class="small">${t('回報內容會送到 TypeSafe 的 Jev 模型自動分類，需要處理的會轉給作者。')}</p>
    <div class="btns"><button class="btn" id="m-cancel">${t('取消')}</button><button class="btn primary" id="m-send">${t('送出')}</button></div>`, { pause: true });
  $('#m-cancel').onclick = closeModal;
  $('#m-send').onclick = async () => {
    const text = $('#m-text').value.trim();
    if ([...text].length < 2) { $('#m-err').textContent = t('請寫下遇到的問題'); return; }
    $('#m-send').disabled = true;
    try {
      const r = await fetch('/api/report', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, diag: $('#m-diag').checked ? reportDiag() : {} }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(tr(d.error) || t('送出失敗，請稍後再試'));
      notice(t('收到了，謝謝你的回報！'));
    } catch (e) {
      $('#m-err').textContent = e.message && !/fetch/i.test(e.message) ? e.message : t('送出失敗，也可以寄信到 {mail}', { mail: CONFIG.CONTACT_EMAIL });
      $('#m-send').disabled = false;
    }
  };
}

function goHome() {
  if (mode === 'local' && game && !game.over) recordGame('quit');
  clearTimeout(aiEmoteTimer);
  $('#emote-panel').classList.add('hidden');
  gen += 1;
  tut = null; hideCoach();
  gameKind = 'normal';
  music(false);
  leaveOnline();
  mode = 'local';
  names = { blue: null, green: null };
  clearInterval(timerId);
  busy = false;
  game = null;
  syncBoard(null);
  crowd.stop();
  closeModal();
  show('title', { vt: true });
  armAttract();
}

function showResult() {
  if (resultShown || !game) return;
  if (gameKind === 'demo') { demoFinished(); return; }
  resultShown = true;
  clearInterval(timerId);
  resultTransition(me, game.winner);
  try { sessionStorage.removeItem('bg_room'); } catch { /* 忽略 */ }
  const w = game.winner;
  const b = game.players.blue.supporters, g = game.players.green.supporters;
  const won = w === me;
  if (w === 'draw') sfx.lose(); else if (won) { sfx.win(); sfx.cheer(); } else sfx.lose();
  recordGame(w === 'draw' ? 'draw' : won ? 'win' : 'loss');
  const margin = game.players[me].supporters - game.players[opp].supporters;
  const got = PG.finishGame(w === 'draw' ? 'draw' : won ? 'win' : 'loss', margin);
  got.forEach((a, i) => setTimeout(() => achievementToast(a), 900 + i * 900));
  const dailyLine = gameKind === 'daily' ? (() => {
    const r = PG.dailyRecord(dailyDate);
    return `<p class="center daily-line">${t('每日挑戰 {d}', { d: dailyDate.slice(5).replace('-', '/') })}・${r && r.won ? t('今天已過關') : t('今天還沒過關')}・${t('連勝 {n} 天', { n: PG.dailyStreak(dailyDate) })}</p>`;
  })() : '';
  if (gameKind === 'tutorial') tut = null;
  setOppFace(w === opp ? 'win' : w === me ? 'lose' : 'idle');
  const img = w === 'draw' ? `${me}_idle` : won ? `${me}_win` : `${me}_lose`;
  const title = t(w === 'draw' ? '平手！' : won ? '你贏了！' : '你輸了…');
  openModal(`
    <img class="result-img" src="assets/${img}.webp" alt="">
    <h2 class="center">${title}</h2>
    <div class="score"><span class="b">${t('藍 {b}', { b })}</span> : <span class="g">${t('{g} 綠', { g })}</span></div>
    <p class="center small">${esc(tr(game.reason))}</p>
    ${dailyLine}
    <div class="btns"><button class="btn ${me}" id="m-again">${t('再玩一次')}</button><button class="btn ${opp}" id="m-swap">${t('換陣營')}</button></div>
    <div class="btns"><button class="btn" id="m-card">${t('📸 戰績圖卡')}</button><button class="btn" id="m-share">${t('分享')}</button><button class="btn" id="m-home">${t('回首頁')}</button></div>
    ${sponsorUrl() ? `<p class="center small sponsor-line"><a href="${esc(sponsorUrl())}" target="_blank" rel="noopener noreferrer">${t('☕ 支持開發者')}</a>${t('（款項只給開發者個人，與任何候選人、政黨無關，不是政治獻金；遊戲內沒有任何好處）')}</p>` : ''}
    <div class="ptt center-ptt">${w === 'draw'
      ? `<span class="tag arrow">→</span><span class="id">${t('鄉民')}</span>: <span class="msg">${t('平手？這劇本誰寫的')}</span>`
      : won ? `<span class="tag push">${TONE_TAG.push}</span><span class="id">${t('鄉民')}</span>: <span class="msg">${t('恭喜！好人一生平安')}</span>`
        : `<span class="tag arrow">→</span><span class="id">${t('鄉民')}</span>: <span class="msg">${t('下一局會更好，再來一場')}</span>`}</div>
    <p class="small center">${t('遊戲結果僅供娛樂，與實際選情無關。')}</p>`, { locked: true });
  if (mode === 'online') {
    $('#m-again').textContent = t('再配對一次');
    $('#m-swap').textContent = t('對戰電腦');
    $('#m-again').onclick = () => { const s = me; leaveOnline(); randomMatch(s); };
    $('#m-swap').onclick = () => { const s = me; leaveOnline(); startGame(s); };
  } else if (gameKind === 'daily') {
    $('#m-again').onclick = () => startGame(me, 'daily');
    $('#m-swap').textContent = t('一般對戰');
    $('#m-swap').onclick = () => startGame(me);
  } else {
    $('#m-again').onclick = () => startGame(me);
    $('#m-swap').onclick = () => startGame(opp);
  }
  $('#m-home').onclick = goHome;
  $('#m-card').onclick = async () => {
    $('#m-card').disabled = true;
    try {
      const best = bestPlay && (bestPlay.ult ? nameEN(bestPlay.ult) : CARD_BY_ID[bestPlay.id] && CARD_BY_ID[bestPlay.id].name);
      const pol = POLICY_BY_ID[game.players[me].policy];
      const blob = await drawShareCard({
        side: me, won, draw: w === 'draw', blue: b, green: g, title, reason: tr(game.reason), sideName: SIDE_NAME[me],
        policy: pol ? `${pol.icon}${pol.name}` : '', best: best ? t('{name}（+{n} 人）', { name: best, n: bestPlay.n }) : '',
        daily: gameKind === 'daily' ? t('每日挑戰 {d}', { d: dailyDate.slice(5).replace('-', '/') }) : '',
        url: shareUrl().replace(/^https?:\/\//, '').replace(/\/$/, ''),
        labels: {
          titleParts: EN ? [['Blue', 'blue'], ['–', 'ink'], ['Green', 'green'], [' Showdown', 'ink']] : [['藍', 'blue'], ['綠', 'green'], ['攻防戰', 'ink']],
          blue: t('藍'), green: t('綠'), played: t('我的陣營與策略'), best: t('本局最佳一手'),
          disclaimer: t('政治諷刺娛樂，非任何候選人、政黨或競選團隊製作；結果與實際選情無關'),
        },
      });
      const text = t('我在《藍綠攻防戰》用{side}打到 藍 {b} : {g} 綠，{title} 來挑戰：{url}', { side: SIDE_NAME[me], b, g, title, url: shareUrl() });
      const r = await shareImage(blob, 'bluegreen-showdown.png', text);
      if (r === 'downloaded') toast(t('圖卡已下載'));
    } catch (e) { console.warn(e); toast(t('圖卡產生失敗')); }
    $('#m-card').disabled = false;
  };
  $('#m-share').onclick = async () => {
    const text = t('我在《藍綠攻防戰》用{side}打到 藍 {b} : {g} 綠，{title} 來挑戰：{url}', { side: SIDE_NAME[me], b, g, title, url: shareUrl() });
    try {
      if (navigator.share) await navigator.share({ title: GAME_TITLE, text });
      else { await navigator.clipboard.writeText(text); toast(t('已複製分享文字')); }
    } catch { /* 使用者取消 */ }
  };
}

// 分享連結：英文版帶上 ?lang=en，朋友點開直接是英文
const shareUrl = () => `${location.origin}/${EN ? '?lang=en' : ''}`;

function toggleMute() { setMuted(!isMuted()); updateMuteIcon(); }
function updateMuteIcon() { $('#mute').textContent = isMuted() ? '🔇' : '🔊'; }

// ── 連線對戰 ─────────────────────────────
let pingTimer = null, battleRoom = null, lastTurnKey = '', roomName = '';

function notice(msg) {
  openModal(`<h2>${esc(tr(msg))}</h2><div class="btns"><button class="btn primary" id="m-ok">${t('知道了')}</button></div>`);
  $('#m-ok').onclick = closeModal;
}
function savedName() { try { return localStorage.getItem('bg_name') || ''; } catch { return ''; } }

function openModeMenu(side) {
  const online = server.online;
  openModal(`<h2>${t('{side}・選擇模式', { side: SIDE_NAME[side] })}</h2>
    <div class="btns"><button class="btn ${side}" id="m-ai">${t('🤖 對戰電腦')}</button></div>
    ${online ? `
    <hr>
    <label class="small" for="m-name">${t('連線暱稱（最多 {n} 字，會顯示給對手）', { n: NAME_MAX })}</label>
    <input id="m-name" class="input" maxlength="${NAME_MAX * 2}" value="${esc(savedName())}" placeholder="${t('例如：路過的市民')}" autocomplete="nickname">
    <p class="small err" id="m-err"></p>
    <div class="btns col">
      <button class="btn primary" id="m-rand">${t('⚡ 線上隨機配對')}</button>
      <button class="btn" id="m-host">${t('🏠 開房間給朋友')}</button>
    </div>
    <div class="row-join">
      <input id="m-code" class="input" maxlength="5" placeholder="${t('朋友的 5 碼房號')}" autocapitalize="characters" autocomplete="off">
      <button class="btn" id="m-join">${t('加入')}</button>
    </div>
    <p class="small">${t('加入朋友的房間時，你會拿到房主沒選的那一邊。')}</p>`
    : `<p class="small center">${t('連線對戰暫時無法使用，先跟電腦玩吧！')}</p>`}
    <div class="btns"><button class="btn" id="m-cancel">${t('返回')}</button></div>`);
  $('#m-ai').onclick = () => startGame(side);
  $('#m-cancel').onclick = closeModal;
  if (!online) return;
  const getName = () => {
    const n = cleanName($('#m-name').value);
    const e = checkName(n);
    if (e) { $('#m-err').textContent = tr(e); return null; }
    try { localStorage.setItem('bg_name', n); } catch { /* 忽略 */ }
    return n;
  };
  $('#m-rand').onclick = () => { const n = getName(); if (n) randomMatch(side, n); };
  $('#m-host').onclick = () => { const n = getName(); if (n) hostRoom(side, n); };
  $('#m-join').onclick = () => {
    const n = getName();
    if (!n) return;
    const code = $('#m-code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(code)) { $('#m-err').textContent = t('房號是 5 碼英文或數字'); return; }
    unlock();
    connectRoom(code, n);
  };
}

// 只有伺服器判定「操作像腳本」時才會要求真人驗證（code: 'verify'），一般玩家不會看到
async function verifyHuman() {
  if (!server.turnstileSiteKey) throw new Error('turnstile not configured');
  openModal(`<h2>${t('真人驗證')}</h2><p class="small">${t('確認你不是機器人，通常點一下就好。')}</p><div id="ts-box"></div>
    <div class="btns"><button class="btn" id="m-cancel">${t('取消')}</button></div>`, { locked: true });
  let cancelled = false;
  $('#m-cancel').onclick = () => { cancelled = true; closeModal(); };
  const token = await getTurnstileToken(server.turnstileSiteKey, $('#ts-box'));
  if (cancelled) throw new Error('cancelled');
  return token;
}

// 伺服器要求驗證時：做完驗證再用 retry(token) 重試一次
async function verifyThen(retry) {
  let token;
  try { token = await verifyHuman(); } catch { notice(t('真人驗證沒有完成，請再試一次')); return; }
  retry(token);
}

async function randomMatch(side, name = savedName(), token = null) {
  if (checkName(name)) { openModeMenu(side); return; }
  unlock();
  const total = CONFIG.MATCH_SECONDS;
  openModal(`<h2>${t('配對中…')}</h2>
    <div class="count-ring" id="m-count">${total}</div>
    <p id="m-wait" class="center">${t('正在找另一個陣營的對手…')}</p>
    <p class="small center">${t('{n} 秒內沒配到，會自動改成跟電腦對戰。', { n: total })}</p>
    <div class="btns"><button class="btn ${side}" id="m-ai">${t('直接跟電腦玩')}</button><button class="btn" id="m-cancel">${t('取消')}</button></div>`, { locked: true });
  const ws = new WebSocket(wsUrl('/lobby'));
  lobbySock = ws;
  const started = Date.now();
  let full = false;
  const stop = () => {
    clearInterval(countTimer);
    if (lobbySock === ws) lobbySock = null;
    try { ws.close(); } catch { /* 忽略 */ }
  };
  const toAI = (auto) => {
    stop();
    startGame(side);
    if (auto) toast(t('沒有配到對手，改跟電腦對戰'), side, true);
  };
  const countTimer = setInterval(() => {
    if (lobbySock !== ws) { clearInterval(countTimer); return; }
    const left = Math.max(0, total - Math.floor((Date.now() - started) / 1000));
    const el = $('#m-count');
    if (el) {
      el.textContent = left;
      el.style.setProperty('--p', `${(left / total) * 100}%`);
    }
    if (!full && $('#m-wait') && Date.now() - started > 12_000) $('#m-wait').textContent = t('改找任何陣營的對手…');
    if (left <= 0) toAI(true);
  }, 250);
  $('#m-ai').onclick = () => toAI(false);
  $('#m-cancel').onclick = () => { stop(); closeModal(); };
  ws.onopen = () => ws.send(JSON.stringify({ t: 'join', pid: getPid(), name, side, turnstile: token }));
  ws.onmessage = (e) => {
    if (lobbySock !== ws) return; // 已改跟電腦玩或已取消，忽略晚到的配對結果
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'queue' && $('#m-wait')) { full = true; $('#m-wait').textContent = tr(m.msg); }
    else if (m.t === 'error' && m.code === 'verify' && !token) { stop(); verifyThen((t) => randomMatch(side, name, t)); }
    else if (m.t === 'error') { stop(); notice(m.msg); }
    else if (m.t === 'matched') { stop(); connectRoom(m.code, name); }
  };
  ws.onclose = () => { if (lobbySock === ws) { stop(); notice(t('配對連線中斷，請再試一次')); } };
}

async function hostRoom(side, name, token = null) {
  unlock();
  try {
    const r = await fetch('/api/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pid: getPid(), name, side, turnstile: token }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok && d.code === 'verify' && !token) { verifyThen((t) => hostRoom(side, name, t)); return; }
    if (!r.ok) { notice(d.error || d.msg || t('開房失敗，請稍後再試')); return; }
    connectRoom(d.code, name);
  } catch { notice(t('開房失敗，請檢查網路')); }
}

function showWaitingRoom(code) {
  if ($('#m-roomcode')) return;
  openModal(`<h2>${t('房間開好了')}</h2><p class="center">${t('把房號傳給朋友：')}</p>
    <div class="code" id="m-roomcode">${esc(code)}</div>
    <p class="small center">${t('朋友在首頁點任一角色 →「加入」輸入房號。10 分鐘內沒人加入會自動關閉。')}</p>
    <div class="btns"><button class="btn primary" id="m-share">${t('分享房號')}</button><button class="btn" id="m-cancel">${t('取消')}</button></div>`, { locked: true });
  $('#m-share').onclick = async () => {
    const text = t('來《藍綠攻防戰》跟我對戰！房號 {code}：{url}', { code, url: shareUrl() });
    try {
      if (navigator.share) await navigator.share({ title: GAME_TITLE, text });
      else { await navigator.clipboard.writeText(text); $('#m-share').textContent = t('已複製'); }
    } catch { /* 使用者取消 */ }
  };
  $('#m-cancel').onclick = () => { leaveOnline(); closeModal(); };
}

function send(msg) {
  if (sock && sock.readyState === 1) sock.send(JSON.stringify(msg));
  else toast(t('連線中，請稍候再試'));
}

function connectRoom(code, name, token = null) {
  gen += 1;
  mode = 'online';
  roomCode = code;
  leaving = false;
  try { sessionStorage.setItem('bg_room', JSON.stringify({ code, name, at: Date.now() })); } catch { /* 忽略 */ }
  const ws = new WebSocket(wsUrl(`/room/${code}?pid=${encodeURIComponent(getPid())}&name=${encodeURIComponent(name || '')}${token ? `&ts=${encodeURIComponent(token)}` : ''}`));
  roomName = name;
  sock = ws;
  ws.onmessage = (e) => { if (sock === ws) onRoomMessage(e.data); };
  ws.onopen = () => { reconnectUntil = 0; if (game) render(); };
  ws.onclose = (e) => {
    if (sock !== ws || leaving || e.code === 4003 || e.code === 4001) return;
    if (game && game.over) return;
    if (!reconnectUntil) reconnectUntil = Date.now() + 28_000;
    if (Date.now() < reconnectUntil) {
      if (game) toast(t('連線中斷，重新連線中…'));
      setTimeout(() => { if (sock === ws && !leaving) connectRoom(code, name); }, 2000);
    } else {
      goHome();
      notice(t('連線中斷太久，這局已結束'));
    }
  };
  clearInterval(pingTimer);
  // 伺服器會自動回 pong，不會喚醒房間，也不會產生費用
  pingTimer = setInterval(() => { if (sock && sock.readyState === 1) sock.send('ping'); }, 25_000);
}

function leaveOnline() {
  leaving = true;
  clearInterval(pingTimer);
  if (sock) { try { sock.close(1000, 'leave'); } catch { /* 忽略 */ } }
  if (lobbySock) { try { lobbySock.close(); } catch { /* 忽略 */ } }
  sock = null; lobbySock = null; roomCode = null; battleRoom = null; reconnectUntil = 0;
  pendingUI = null; policyUI = null; clearInterval(respondTimer);
  try { sessionStorage.removeItem('bg_room'); } catch { /* 忽略 */ }
}

function onRoomMessage(data) {
  if (data === 'pong') return;
  let m; try { m = JSON.parse(data); } catch { return; }
  if (m.t === 'error') {
    if (m.fatal && m.code === 'verify' && roomCode) {
      const code = roomCode, name = roomName;
      goHome();
      verifyThen((t) => connectRoom(code, name, t));
    } else if (m.fatal) { goHome(); notice(m.msg); } else if (game) toast(m.msg);
    return;
  }
  if (m.t === 'emote') { if (mode === 'online' && EMOTE_IDS.has(m.id)) receiveEmote(m.id); return; }
  if (m.t === 'opp') {
    if (m.status === 'left') toast(t('對手斷線了，30 秒內沒回來你就獲勝'), me, true);
    else toast(t('對手回來了'), me);
    return;
  }
  if (m.t !== 'view') return;
  const v = m.view;
  clockOffset = v.serverNow - Date.now();
  names = v.names || names;
  if (v.status === 'waiting' || !v.state) { showWaitingRoom(v.code); return; }

  if (battleRoom !== v.code) {
    battleRoom = v.code;
    gameKind = 'normal'; tut = null;
    setupBattle(v.you);
    bestPlay = null; curPlay = null;
    PG.startGame({ side: v.you, mode: 'online' });
    game = v.state;
    game.events = [];
    render();
    toast(t(game.first === me ? '你是先手！' : '對手先手，你多拿 1 張牌'), me, true);
    if (game.phase !== 'policy') maybeShowHelp();
  }
  game = v.state;
  game.events = m.events || [];
  deadline = v.deadline;
  playEvents();
  render();
  const key = `${game.round}-${game.current}`;
  if (key !== lastTurnKey) {
    lastTurnKey = key;
    if (!game.over) turnBanner(t(game.current === me ? '你的回合' : '對手回合'), t('第 {r} / {m} 回合', { r: Math.min(game.round, RULES.maxRounds), m: RULES.maxRounds }), game.current, game.current !== me);
  }
  startOnlineTimer();
  syncPolicyUI(v.policyDeadline);
  syncPendingUI(v.respondDeadline);
  if (game.over && !resultShown) setTimeout(showResult, 2300);
}

// 連線：選策略階段的彈窗（自己還沒選＝選擇畫面；選好了＝等對手）
let policyUI = null;
function syncPolicyUI(policyDeadline) {
  const want = !game || game.over || game.phase !== 'policy' ? null : game.players[me].policy ? 'wait' : 'pick';
  if (want === policyUI) return;
  if (policyUI) { clearInterval(respondTimer); closeModal(); }
  policyUI = want;
  if (want === 'pick') openPolicyPick((id) => send({ t: 'policy', id }), policyDeadline);
  if (want === 'wait') openModal(`<h2>${t('等對手選策略…')}</h2><p class="small center">${t('雙方都選好就開始。')}</p>`, { locked: true });
}

// 依伺服器狀態開關質疑相關的彈窗
let pendingUI = null; // 'ask' 我要決定｜'wait' 等對手｜null
function syncPendingUI(respondDeadline) {
  const pd = game && !game.over ? game.pending : null;
  const want = !pd ? null : pd.side === me ? 'wait' : 'ask';
  if (want === pendingUI) return;
  if (pendingUI) { clearInterval(respondTimer); closeModal(); }
  pendingUI = want;
  if (want === 'wait') showWaitingRespond(respondDeadline);
  if (want === 'ask') {
    askChallenge(respondDeadline).then((challenge) => {
      if (pendingUI === 'ask' && game && game.pending) send({ t: 'respond', challenge });
    });
  }
}

function startOnlineTimer() {
  clearInterval(timerId);
  const tick = () => {
    if (!game || game.over || mode !== 'online') { clearInterval(timerId); return; }
    if (game.pending) { $('#timer').textContent = t('暫停'); return; }
    const prev = timeLeft;
    timeLeft = Math.max(0, Math.ceil((deadline - (Date.now() + clockOffset)) / 1000));
    if (game.current === me && timeLeft <= 10 && timeLeft > 0 && timeLeft !== prev) sfx.tick();
    updateTimer();
  };
  tick();
  timerId = setInterval(tick, 250);
}

init();
