/**
 * 心茶記 (Mind Tea Journal) · 定期獨立「行銷營運體檢 × PDCA 成效覆盤」腳本
 * 排程：每週四上午 11:00 獨立執行（與每日 07:30 發文、週一 10:00 週報分離）
 * 角色：行銷營運長 (CMO) × 成效監控官 (Outcome Auditor)
 * 檢視模型：HPA、E-E-A-T、SEO/AIO/GEO、AARRR、Hero/Hub/Help、Topic Cluster、JTBD
 */

const fs = require('fs');
const path = require('path');
const { loadEnv, callLLM, sendMessage } = require('./telegram_bot');

loadEnv();

const ROOT_DIR = path.resolve(__dirname, '..');
const ACTIONS_LOG_PATH = path.join(ROOT_DIR, '_drafts', 'growth_actions_log.jsonl');

function analyzeSiteMetrics() {
  const postsDir = path.join(ROOT_DIR, '_posts');
  const allFiles = fs.readdirSync(postsDir).filter(f => f.endsWith('.md'));
  const zhFiles = allFiles.filter(f => !f.endsWith('-en.md')).sort();
  const enSet = new Set(allFiles.filter(f => f.endsWith('-en.md')));

  let missingEn = [];
  let withInternalLinks = 0;
  let missingDescription = 0;
  let withChatToolLink = 0;
  let shortPosts = [];
  let recent14Chars = [];
  const tagCounts = {};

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
    if (/chat\.portal-coachsunny\.com/i.test(body)) withChatToolLink++;

    const tagMatch = fm.match(/^tags:\s*\[([^\]]+)\]/m);
    if (tagMatch) {
      tagMatch[1].split(',').map(t => t.trim()).filter(Boolean).forEach(t => {
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      });
    }

    const dateMatch = f.match(/^(\d{4}-\d{2}-\d{2})-/);
    if (dateMatch) {
      const postTime = new Date(dateMatch[1] + 'T00:00:00+08:00').getTime();
      if (now - postTime <= fourteenDaysMs) {
        recent14Chars.push({ file: f, chars: body.length });
        if (body.length < 1500) shortPosts.push({ file: f, chars: body.length });
      }
    }
  }

  const topClusters = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tag, count]) => `${tag}(${count})`);

  const layoutHtml = fs.readFileSync(path.join(ROOT_DIR, '_layouts', 'post.html'), 'utf8');
  const hasAutoRelatedCard = layoutHtml.includes('related-reading-card');

  const poolDir = path.join(ROOT_DIR, 'assets', 'zen_cover_pool');
  const poolCount = fs.existsSync(poolDir) ? fs.readdirSync(poolDir).filter(f => /\.(jpg|jpeg|png)$/i.test(f)).length : 0;

  const feedbackPath = path.join(ROOT_DIR, '_drafts', 'coach_feedback.jsonl');
  let recentFeedback = [];
  if (fs.existsSync(feedbackPath)) {
    recentFeedback = fs.readFileSync(feedbackPath, 'utf8').trim().split('\n').filter(Boolean).slice(-8).map(l => {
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
    inBodyInternalLinks: withInternalLinks,
    withChatToolLink,
    hasAutoRelatedCard,
    missingDescription,
    avgRecent14Chars: avgRecentChars,
    shortRecentPosts: shortPosts,
    topClusters,
    zenPoolCount: poolCount,
    recentFeedback
  };
}

function getPreviousActions(limit = 5) {
  if (!fs.existsSync(ACTIONS_LOG_PATH)) return [];
  const lines = fs.readFileSync(ACTIONS_LOG_PATH, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).map(l => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

async function runPeriodicSiteAudit(options = {}) {
  const dryRun = Boolean(options.dryRun);
  const metrics = analyzeSiteMetrics();
  const prevActions = getPreviousActions(4);

  const prevSummary = prevActions.length > 0
    ? prevActions.map(a => `- [${a.date}] ${a.summary}（當時基線：內鏈 ${a.baseline?.inBodyInternalLinks ?? '?'} 篇 / 工具導流 ${a.baseline?.withChatToolLink ?? '?'} 篇 / 缺摘要 ${a.baseline?.missingDescription ?? '?'} 篇）`).join('\n')
    : '（本週為首次啟動 PDCA 追蹤，尚無上週 Action 紀錄）';

  const prompt = `你是《心茶記》(Mind Tea Journal) 的「行銷營運長 (CMO) 兼 成效監控官」。
注意：我們的核心品牌是 **ICF 專業教練與職場心理成長專欄**（主力客群：中高階職業女性 60% / 男性 40%，非字面茶葉知識網站）。

請你運用以下 **行銷營運模型** 進行本週獨立體檢與 PDCA 覆盤：
- **HPA**（高潛力受眾 × 職場痛點 × 轉化行動）
- **E-E-A-T**（經驗、專業、權威、信任度實體信號）
- **SEO / AIO / GEO**（搜尋意圖、AI 摘要擷取、生成式引擎引用）
- **AARRR 漏斗**（獲客 $\rightarrow$ 體驗激活如 \`chat.portal-coachsunny.com\` $\rightarrow$ 留存與私域沉澱）
- **Hero / Hub / Help & Topic Cluster**（主題叢集與支柱頁結構）
- **JTBD**（忙綠主管進會議室前能否帶走可執行動作）

【全站真實監測數據】
- 中文文章：${metrics.totalZh} 篇｜英文版：${metrics.totalEn} 篇（缺英文：${metrics.missingEnCount} 篇）
- 正文含站內互連：${metrics.inBodyInternalLinks} / ${metrics.totalZh} 篇（版型自動延伸閱讀卡：${metrics.hasAutoRelatedCard ? '已啟用' : '未啟用'}）
- 正文含 NVC AI 練習工具導流 (\`chat.portal-coachsunny.com\`)：${metrics.withChatToolLink} / ${metrics.totalZh} 篇
- 缺少 \`description\` SEO 摘要：${metrics.missingDescription} 篇
- 高頻主題叢集 (Top Tags)：${metrics.topClusters.join('、')}
- 近 14 天文章平均字數：${metrics.avgRecent14Chars} 字（低於 1,500 字：${metrics.shortRecentPosts.length} 篇）
- 近期教練反饋重點：${metrics.recentFeedback.slice(-4).join(' | ') || '無'}

【前期 Action 執行追蹤（用於成效監控與回饋是否適當）】
${prevSummary}

請輸出適合 Telegram 閱讀的繁體中文結構化報告（650 字內），必須包含兩大區塊：
1. **📊 成效監控官覆盤（檢視前期 Action 是否適當與數據變化）**
2. **🎯 行銷營運長本週 3 個高槓桿 Action**（標註對應模型如 [AARRR] / [Topic Cluster] / [E-E-A-T]、具體做法、與可量化的驗收指標）`;

  const insights = await callLLM(prompt, '你是《心茶記》行銷營運長兼成效監控官，嚴格基於真實數據提出具備商業轉化與品牌品味的 PDCA 改善行動。', 1);

  const auditRecord = {
    date: new Date().toISOString().slice(0, 10),
    timestamp: new Date().toISOString(),
    baseline: {
      totalZh: metrics.totalZh,
      inBodyInternalLinks: metrics.inBodyInternalLinks,
      withChatToolLink: metrics.withChatToolLink,
      missingDescription: metrics.missingDescription,
      missingEnCount: metrics.missingEnCount
    },
    summary: insights ? insights.split('\n').find(l => l.includes('Action') || l.includes('P1') || l.includes('1.')) || '行銷營運體檢提案' : '行銷營運體檢提案',
    insights: insights || '(LLM 暫時無法連線)'
  };

  if (!dryRun) {
    const draftsDir = path.dirname(ACTIONS_LOG_PATH);
    if (!fs.existsSync(draftsDir)) fs.mkdirSync(draftsDir, { recursive: true });
    fs.appendFileSync(ACTIONS_LOG_PATH, JSON.stringify(auditRecord) + '\n', 'utf8');
  }

  const header = `📈 *【心茶記 · 行銷營運體檢與 PDCA 成效覆盤】*\n\n`;
  const msg = header + (insights || `中文 ${metrics.totalZh} 篇，內鏈 ${metrics.inBodyInternalLinks} 篇，工具導流 ${metrics.withChatToolLink} 篇，缺摘要 ${metrics.missingDescription} 篇。`);

  console.log(msg);
  if (!dryRun) {
    await sendMessage(msg);
    console.log('✅ 行銷營運體檢與成效覆盤已推送至 Sunny 教練 Telegram！');
  } else {
    console.log('✅ [Dry-Run] 行銷營運體檢試跑成功（未寫入紀錄及未發送 Telegram）。');
  }
  return auditRecord;
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  runPeriodicSiteAudit({ dryRun }).catch(err => {
    console.error('❌ 行銷營運體檢失敗:', err);
    process.exitCode = 1;
  });
}

module.exports = { analyzeSiteMetrics, runPeriodicSiteAudit };
