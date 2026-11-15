// 對戰快捷表情：只能從這幾句選，不能自由打字，所以不用另外審核內容。
// 伺服器只轉送這裡列出的 id（worker 也 import 這個檔），每人每 2.5 秒最多 1 則、每局最多 30 則。
// 內容雙方通用，不針對任何陣營、候選人或族群；部署前跟群眾留言一起送 Jev 檢查（tools/content_check.mjs）。
// 這個檔不能 import 其他瀏覽器模組（worker 也會載入）。
export const EMOTES = [
  { id: 'push', tone: 'push', zh: '推！', en: 'Nice!' },
  { id: 'boo', tone: 'boo', zh: '噓～', en: 'Boo~' },
  { id: 'bluff', tone: 'arrow', zh: '你在吹牛吧？', en: 'You\'re bluffing, right?' },
  { id: 'good', tone: 'push', zh: '好牌！', en: 'Good card!' },
  { id: 'think', tone: 'arrow', zh: '讓我想想…', en: 'Let me think…' },
  { id: 'gg', tone: 'push', zh: 'GG，好對局', en: 'GG, good game' },
];
export const EMOTE_IDS = new Set(EMOTES.map((e) => e.id));
export const EMOTE_COOLDOWN_MS = 2500;
export const EMOTE_MAX_PER_GAME = 30;

// 跟電腦對戰時，電腦偶爾也回一句（純裝飾）
export const AI_EMOTE_REPLY = { push: 'think', boo: 'think', bluff: 'think', good: 'push', think: 'bluff', gg: 'gg' };
