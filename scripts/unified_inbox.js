/**
 * 心茶記 (Mind Tea Journal) · 跨通道統一收件匣與四層記憶路由 (Unified Inbox)
 *
 * 目的：
 *   讓 Telegram (@mindtea_sunny_bot) 與 Antigravity 總部共用同一份對話與決策狀態，
 *   並將處理後的訊息精準路由沉澱至四層記憶架構（L1 規範 / L2 知識庫 / L3 狀態）。
 *
 * CLI：
 *   node scripts/unified_inbox.js --sync      # 拉取未讀 Telegram 訊息並列出待辦與近 24h 跨端決策
 *   node scripts/unified_inbox.js --pending   # 僅列出尚待處理的 pending 訊息
 */

const fs = require('fs');
const path = require('path');
const tg = require('./telegram_bot');

const ROOT_DIR = path.resolve(__dirname, '..');
const INBOX_PATH = path.join(ROOT_DIR, '_drafts', 'unified_inbox.jsonl');
const OFFSET_PATH = path.join(ROOT_DIR, '_drafts', 'telegram_offset.json');

function readAllEvents() {
  if (!fs.existsSync(INBOX_PATH)) return [];
  return fs.readFileSync(INBOX_PATH, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

function writeAllEvents(events) {
  const dir = path.dirname(INBOX_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
  // 保留所有 pending 事項 + 最近 14 天內已結案紀錄，避免檔案無限膨脹
  const pruned = events.filter(e =>
    e.status === 'pending' || new Date(e.timestamp || 0).getTime() >= cutoffMs
  );
  fs.writeFileSync(INBOX_PATH, pruned.map(e => JSON.stringify(e)).join('\n') + (pruned.length ? '\n' : ''), 'utf8');
}

function recordEvent({ id, channel = 'antigravity', direction = 'decision', text, routedLayer = 'L3_OPS', status = 'handled', resolution = '' }) {
  const cleanText = (text || '').trim();
  if (!cleanText) return null;
  const events = readAllEvents();
  const eventId = id || `${channel}_${Date.now()}`;
  const idx = events.findIndex(e => e.id === eventId);
  const entry = {
    id: eventId,
    channel,
    direction,
    timestamp: new Date().toISOString(),
    text: cleanText,
    routedLayer,
    status,
    resolution
  };
  if (idx >= 0) events[idx] = { ...events[idx], ...entry };
  else events.push(entry);
  writeAllEvents(events);
  return entry;
}

function getPendingItems() {
  return readAllEvents().filter(e => e.status === 'pending');
}

function getRecentCrossChannelDecisions(hours = 24) {
  const cutoff = Date.now() - hours * 3600 * 1000;
  return readAllEvents().filter(e => new Date(e.timestamp || 0).getTime() >= cutoff);
}

function resolveItem(id, routedLayer = 'L3_OPS', resolution = 'handled') {
  const events = readAllEvents();
  const item = events.find(e => e.id === id);
  if (!item) return null;
  item.status = 'handled';
  item.routedLayer = routedLayer;
  item.resolution = resolution;
  item.resolvedAt = new Date().toISOString();
  writeAllEvents(events);
  return item;
}

async function pullTelegramUpdatesOnce() {
  tg.loadEnv();
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedChatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token) return { pulled: 0, reason: 'missing_token' };

  let offset = 0;
  if (fs.existsSync(OFFSET_PATH)) {
    try { offset = JSON.parse(fs.readFileSync(OFFSET_PATH, 'utf8')).offset || 0; } catch {}
  }

  const resp = await fetch(`https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&timeout=0`);
  const data = await resp.json();
  if (!data || !data.ok) return { pulled: 0, reason: 'api_error' };

  let pulled = 0;
  for (const update of (data.result || [])) {
    offset = update.update_id + 1;
    const msg = update.message;
    if (!msg || !msg.text) continue;
    if (allowedChatId && String(msg.chat.id) !== String(allowedChatId)) continue;

    recordEvent({
      id: `tg_${update.update_id}`,
      channel: 'telegram',
      direction: 'inbound',
      text: msg.text.trim(),
      routedLayer: 'PENDING',
      status: 'pending',
      resolution: ''
    });
    pulled++;
  }

  if (pulled > 0 || (data.result && data.result.length > 0)) {
    const dDir = path.dirname(OFFSET_PATH);
    if (!fs.existsSync(dDir)) fs.mkdirSync(dDir, { recursive: true });
    fs.writeFileSync(OFFSET_PATH, JSON.stringify({ offset }), 'utf8');
  }
  return { pulled };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  (async () => {
    if (argv.includes('--sync')) {
      const res = await pullTelegramUpdatesOnce();
      console.log(`📥 Telegram 未讀拉取: 新增 ${res.pulled} 則`);
    }
    const pending = getPendingItems();
    const recent = getRecentCrossChannelDecisions(24);
    console.log(`📌 待處理 (pending): ${pending.length} 則`);
    pending.forEach(p => console.log(`  - [${p.id}] (${p.channel}) ${p.text.slice(0, 100)}`));
    console.log(`🧠 近 24 小時跨端記憶軌跡: ${recent.length} 則`);
  })().catch(err => {
    console.error('❌ unified_inbox 失敗:', err.message);
    process.exit(1);
  });
}

module.exports = {
  recordEvent,
  getPendingItems,
  getRecentCrossChannelDecisions,
  resolveItem,
  pullTelegramUpdatesOnce
};
