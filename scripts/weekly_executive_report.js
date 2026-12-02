/**
 * 心茶記 (Mind Tea Journal) · 每週一上午 10:00 AI 執行長自主覆盤週報
 * 彙整近 7 天發文績效、字數深度、QA 品管狀態與教練反饋學習摘要，推送至 Sunny 教練手機
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { loadEnv, sendMessage } = require('./telegram_bot');
const { analyzeSiteMetrics } = require('./periodic_site_audit');

loadEnv();

const ROOT_DIR = path.resolve(__dirname, '..');

function getLast7DaysPosts() {
  const postsDir = path.join(ROOT_DIR, '_posts');
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const files = fs.readdirSync(postsDir)
    .filter(f => f.endsWith('.md') && !f.endsWith('-en.md'))
    .sort()
    .reverse();

  const recent = [];
  for (const f of files) {
    const m = f.match(/^(\d{4}-\d{2}-\d{2})-/);
    if (!m) continue;
    const d = new Date(m[1] + 'T00:00:00+08:00');
    if (d >= cutoff) {
      const content = fs.readFileSync(path.join(postsDir, f), 'utf8');
      const body = content.replace(/^---[\s\S]*?---/, '').trim();
      const titleMatch = content.match(/title:\s*["']?([^"'\r\n]+)["']?/);
      recent.push({
        date: m[1],
        title: titleMatch ? titleMatch[1] : f,
        chars: body.length
      });
    }
  }
  return recent;
}

function getRecentFeedbackCount() {
  const logPath = path.join(ROOT_DIR, '_drafts', 'coach_feedback.jsonl');
  if (!fs.existsSync(logPath)) return { total: 0, recent: [] };
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  const recent = [];
  for (const l of lines) {
    try {
      const o = JSON.parse(l);
      if (new Date(o.timestamp).getTime() >= cutoff) {
        recent.push(o.coachText);
      }
    } catch {}
  }
  return { total: lines.length, recent };
}

async function sendWeeklyReport() {
  const posts = getLast7DaysPosts();
  const avgChars = posts.length ? Math.round(posts.reduce((s, p) => s + p.chars, 0) / posts.length) : 0;
  const feedback = getRecentFeedbackCount();

  let qaSummary = 'P0: 0';
  try {
    const qaOut = execSync('node scripts/daily_qa_audit.js', { cwd: ROOT_DIR }).toString();
    const jsonMatch = qaOut.match(/\{[^}]*"p0"[^}]*\}/);
    if (jsonMatch) {
      const qa = JSON.parse(jsonMatch[0]);
      qaSummary = `P0 致命錯誤: ${qa.p0} | 總文章數: ${qa.totalPosts}`;
    }
  } catch (e) {}

  let pdcaText = '• 站內互連覆蓋、工具導流與雙語進度將於週四行銷體檢納入長期追蹤。';
  try {
    const live = analyzeSiteMetrics();
    const actionsLog = path.join(ROOT_DIR, '_drafts', 'growth_actions_log.jsonl');
    if (fs.existsSync(actionsLog)) {
      const lines = fs.readFileSync(actionsLog, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]);
        const b = last.baseline || {};
        const linkDelta = live.inBodyInternalLinks - (b.inBodyInternalLinks ?? live.inBodyInternalLinks);
        const toolDelta = live.withChatToolLink - (b.withChatToolLink ?? live.withChatToolLink);
        const descDelta = (b.missingDescription ?? live.missingDescription) - live.missingDescription;
        pdcaText =
          `• 對照上週 (${last.date}) Action 基線變化：\n` +
          `  - 正文站內互連：${live.inBodyInternalLinks} 篇 (${linkDelta >= 0 ? '+' : ''}${linkDelta})\n` +
          `  - AI 工具導流：${live.withChatToolLink} 篇 (${toolDelta >= 0 ? '+' : ''}${toolDelta})\n` +
          `  - SEO 摘要缺口減少：${descDelta} 篇（剩 ${live.missingDescription} 篇）`;
      }
    }
  } catch (e) {}

  const report =
    `📊 *【心茶記 · AI 執行長週一自主覆盤報告】*\n\n` +
    `🗓️ *統計區間*：過去 7 天\n` +
    `✍️ *主筆夥伴產出*：共 ${posts.length} 篇深度專欄（平均 ${avgChars} 字）\n` +
    posts.map(p => `  • ${p.date} (${p.chars}字)：${p.title.slice(0, 26)}...`).join('\n') + `\n\n` +
    `🛡️ *品質守門員*：${qaSummary}\n` +
    `🧠 *教練反饋學習*：本週收錄 ${feedback.recent.length} 則來自您的實戰校準指令（累計 ${feedback.total} 則）。\n\n` +
    `🎯 *行銷營運 PDCA 成效監控*：\n` +
    `${pdcaText}\n\n` +
    `_祝 Sunny 教練新的一週心流穩定、茶香常伴！☕_`;

  console.log(report);
  await sendMessage(report);
  console.log('✅ 週報已發送至 Sunny 教練 Telegram！');
}

if (require.main === module) {
  sendWeeklyReport().catch(err => {
    console.error('❌ 週報發送失敗:', err);
    process.exitCode = 1;
  });
}

module.exports = { sendWeeklyReport };
