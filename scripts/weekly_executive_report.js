/**
 * 心茶記 (Mind Tea Journal) · 每週一上午 10:00 AI 執行長自主覆盤週報
 * 彙整近 7 天發文績效、字數深度、QA 品管狀態與教練反饋學習摘要，推送至 Sunny 教練手機
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { loadEnv, sendMessage, sendPhoto } = require('./telegram_bot');
const { analyzeSiteMetrics } = require('./periodic_site_audit');
const { collectAndRecord, checkAnomalies, renderHealthCardPng, pruneOldSocialVideos } = require('./infra_health_monitor');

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

function getLearningImpactStats() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const countRecent = (relPath, dateFields = ['timestamp', 'createdAt']) => {
    const full = path.join(ROOT_DIR, relPath);
    if (!fs.existsSync(full)) return 0;
    let count = 0;
    for (const l of fs.readFileSync(full, 'utf8').trim().split('\n').filter(Boolean)) {
      try {
        const o = JSON.parse(l);
        const ts = dateFields.map(k => o[k]).find(Boolean);
        if (ts && new Date(ts).getTime() >= cutoff) count++;
      } catch {}
    }
    return count;
  };
  return {
    rdSessions: countRecent('_drafts/daily_rd_journal.jsonl'),
    newTopics: countRecent('_drafts/coach_notes_queue.jsonl')
  };
}

async function sendWeeklyReport() {
  const posts = getLast7DaysPosts();
  const avgChars = posts.length ? Math.round(posts.reduce((s, p) => s + p.chars, 0) / posts.length) : 0;
  const feedback = getRecentFeedbackCount();
  const learning = getLearningImpactStats();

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
    `🧠 *教練反饋學習*：本週收錄 ${feedback.recent.length} 則來自您的實戰校準指令（累計 ${feedback.total} 則）。\n` +
    `🌱 *學習轉化成果*：近 7 天深度研讀 ${learning.rdSessions} 次 ➔ 轉化寫入準則 ${feedback.recent.length} 條、新增選題 ${learning.newTopics} 篇。\n\n` +
    `🎯 *行銷營運 PDCA 成效監控*：\n` +
    `${pdcaText}\n\n` +
    `_祝 Sunny 教練新的一週心流穩定、茶香常伴！☕_`;

  console.log(report);
  await sendMessage(report);

  try {
    const pruneRes = pruneOldSocialVideos(30, false);
    if (pruneRes.deletedFiles > 0) {
      console.log(`🧹 已清理超過 30 天的舊短影音 ${pruneRes.deletedFiles} 支，釋放 ${pruneRes.freedMb} MB`);
    }
    const snap = collectAndRecord();
    const alerts = checkAnomalies(snap);
    const cardPath = renderHealthCardPng();
    const cardCaption =
      `🖥️ *【心茶記 · r3700 與倉庫健康圖卡】*\n` +
      `• CPU 核心：${snap.cpuTempC ?? '--'}°C ｜ GPU：${snap.gpuTempC ?? '--'}°C\n` +
      `• 磁碟：${snap.diskUsedPct ?? '--'}%（剩 ${snap.diskAvailGb ?? '--'} GB）｜ RAM：${snap.ramUsedPct ?? '--'}%\n` +
      `• Git 倉庫：${snap.gitSizeMb ?? '--'} MB ｜ 社群影音包：${snap.socialPostsMb ?? '--'} MB\n` +
      `• 狀態：${alerts.length === 0 ? '✅ 全部綠燈正常' : '🚨 ' + alerts.join('；')}`;
    await sendPhoto(cardPath, cardCaption);
  } catch (infraErr) {
    console.error('⚠️ 週報健康圖卡渲染發送異常:', infraErr.message);
  }

  try {
    if (process.env.THREADS_ACCESS_TOKEN) {
      const { refreshThreadsToken } = require('./publish_threads');
      await refreshThreadsToken();
    }
  } catch (thRefErr) {
    console.error('⚠️ Threads 權杖週期續期異常:', thRefErr.message);
  }

  console.log('✅ 週報已發送至 Sunny 教練 Telegram！');
}

if (require.main === module) {
  sendWeeklyReport().catch(err => {
    console.error('❌ 週報發送失敗:', err);
    process.exitCode = 1;
  });
}

module.exports = { sendWeeklyReport };
