/**
 * 心茶記 (Mind Tea Journal) · 定期獨立「網站深度體檢與自主進化分析」腳本
 * 排程：每週四上午 11:00 獨立執行（與每日 07:30 發文、週一 10:00 週報完全分離）
 * 職責：跳脫「每日文章有沒有順利產出」，全面盤查網站 SEO 內鏈、雙語對照完整度、
 *       文章結構深度、標籤分布、視覺圖庫健康度與教練反饋趨勢，提出具體改善提案。
 */

const fs = require('fs');
const path = require('path');
const { loadEnv, callLLM, sendMessage } = require('./telegram_bot');

loadEnv();

const ROOT_DIR = path.resolve(__dirname, '..');

function analyzeSiteMetrics() {
  const postsDir = path.join(ROOT_DIR, '_posts');
  const allFiles = fs.readdirSync(postsDir).filter(f => f.endsWith('.md'));
  const zhFiles = allFiles.filter(f => !f.endsWith('-en.md')).sort();
  const enSet = new Set(allFiles.filter(f => f.endsWith('-en.md')));

  let missingEn = [];
  let withInternalLinks = 0;
  let missingDescription = 0;
  let shortPosts = [];
  let recent14Chars = [];

  const now = Date.now();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;

  for (const f of zhFiles) {
    const enCandidate = f.replace(/\.md$/, '-en.md');
    if (!enSet.has(enCandidate)) missingEn.push(f);

    const content = fs.readFileSync(path.join(postsDir, f), 'utf8');
    const parts = content.split(/^---[\r\n]+/m);
    const fm = parts[1] || '';
    const body = (parts.slice(2).join('---') || '').trim();

    if (!/^description:/m.test(fm)) missingDescription++;
    if (/\/post\/[a-z0-9-]+\/?/i.test(body)) withInternalLinks++;

    const dateMatch = f.match(/^(\d{4}-\d{2}-\d{2})-/);
    if (dateMatch) {
      const postTime = new Date(dateMatch[1] + 'T00:00:00+08:00').getTime();
      if (now - postTime <= fourteenDaysMs) {
        recent14Chars.push({ file: f, chars: body.length });
        if (body.length < 1500) shortPosts.push({ file: f, chars: body.length });
      }
    }
  }

  const layoutHtml = fs.readFileSync(path.join(ROOT_DIR, '_layouts', 'post.html'), 'utf8');
  const hasAutoRelatedCard = layoutHtml.includes('related-reading-card');

  const poolDir = path.join(ROOT_DIR, 'assets', 'zen_cover_pool');
  const poolCount = fs.existsSync(poolDir) ? fs.readdirSync(poolDir).filter(f => /\.(jpg|jpeg|png)$/i.test(f)).length : 0;

  const feedbackPath = path.join(ROOT_DIR, '_drafts', 'coach_feedback.jsonl');
  let recentFeedback = [];
  if (fs.existsSync(feedbackPath)) {
    recentFeedback = fs.readFileSync(feedbackPath, 'utf8').trim().split('\n').filter(Boolean).slice(-10).map(l => {
      try { return JSON.parse(l).coachText; } catch { return null; }
    }).filter(Boolean);
  }

  const avgRecentChars = recent14Chars.length
    ? Math.round(recent14Chars.reduce((s, x) => s + x.chars, 0) / recent14Chars.length)
    : 0;

  return {
    totalZh: zhFiles.length,
    totalEn: enSet.size,
    missingEnCount: missingEn.length,
    missingEnSample: missingEn.slice(-5),
    inBodyInternalLinks: withInternalLinks,
    hasAutoRelatedCard,
    missingDescription,
    avgRecent14Chars: avgRecentChars,
    shortRecentPosts: shortPosts,
    zenPoolCount: poolCount,
    recentFeedback
  };
}

async function runPeriodicSiteAudit(options = {}) {
  const dryRun = Boolean(options.dryRun);
  const metrics = analyzeSiteMetrics();

  const prompt = `你是《心茶記》(Mind Tea Journal) 的 AI 執行長。今天是每週獨立的「網站全面體檢與自主學習時間」（與每日發文無關）。
請根據以下真實掃描數據，深入分析網站還有哪些改善空間，並提出 **3 個具體、可落地執行、按優先級排序的改善提案**（涵蓋 SEO 內鏈、雙語對照、讀者體驗、內容深度或轉換路徑）：

【全站真實數據】
- 中文文章總數：${metrics.totalZh} 篇｜英文文章總數：${metrics.totalEn} 篇（缺英文版：${metrics.missingEnCount} 篇）
- 內文含站內互連文章數：${metrics.inBodyInternalLinks} / ${metrics.totalZh} 篇（版型自動延伸閱讀卡：${metrics.hasAutoRelatedCard ? '已啟用' : '未啟用'}）
- 缺少 description 摘要欄位的文章：${metrics.missingDescription} 篇
- 近 14 天文章平均字數：${metrics.avgRecent14Chars} 字（低於 1,500 字篇數：${metrics.shortRecentPosts.length}）
- 本地茶禪圖庫存量：${metrics.zenPoolCount} 張
- 近期教練反饋重點：${metrics.recentFeedback.join(' | ') || '無'}

請直接輸出適合在 Telegram 閱讀的繁體中文結構化報告（精簡有洞見，不講空話，總長 600 字內）。`;

  const insights = await callLLM(prompt, '你是《心茶記》AI 執行長，負責定期對網站架構與內容策略進行深度體檢與自主進化提案。', 1);

  const auditRecord = {
    timestamp: new Date().toISOString(),
    metrics,
    insights: insights || '(LLM 暫時無法連線)'
  };

  if (!dryRun) {
    const historyPath = path.join(ROOT_DIR, '_drafts', 'site_audit_history.jsonl');
    const draftsDir = path.dirname(historyPath);
    if (!fs.existsSync(draftsDir)) fs.mkdirSync(draftsDir, { recursive: true });
    fs.appendFileSync(historyPath, JSON.stringify(auditRecord) + '\n', 'utf8');
  }

  const header = `🔬 *【心茶記 · 定期網站深度體檢與自主進化報告】*\n\n`;
  const msg = header + (insights || `中文 ${metrics.totalZh} 篇 / 英文 ${metrics.totalEn} 篇，缺 description ${metrics.missingDescription} 篇，站內正文互連 ${metrics.inBodyInternalLinks} 篇。`);

  console.log(msg);
  if (!dryRun) {
    await sendMessage(msg);
    console.log('✅ 網站深度體檢報告已推送至 Sunny 教練 Telegram！');
  } else {
    console.log('✅ [Dry-Run] 網站深度體檢試跑成功（未發送 Telegram）。');
  }
  return auditRecord;
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  runPeriodicSiteAudit({ dryRun }).catch(err => {
    console.error('❌ 網站深度體檢失敗:', err);
    process.exitCode = 1;
  });
}

module.exports = { analyzeSiteMetrics, runPeriodicSiteAudit };
