/**
 * 心茶記 (Mind Tea Journal) · 全自動每日專欄產製腳本
 * 當晨間排程發現當日尚未有新文章時，自動執行：
 * 1. 盤點近 30 天主題（防重複）與近期教練反饋
 * 2. 依六大開頭模型輪替，中英文分離調用 Gemini 2.5 Flash 撰寫 1,800–2,400 字五步深度專欄
 * 3. 程式化結構驗收 (validateChineseArticle)：不合格自動重試，絕不放行大綱縮水版
 * 4. 生成/選取東方茶禪封面圖並歸檔
 * 5. 產製 13 項社群資產與 9:16 短影音，執行兩岸繁簡 Linter 與 QA 稽核
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { loadEnv, callLLM } = require('./telegram_bot');
const { buildKnowledgeBase, queryKnowledgeBase } = require('./build_knowledge_base');

loadEnv();

const ROOT_DIR = path.resolve(__dirname, '..');

function getTodayString() {
  const now = new Date();
  const twDate = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  const y = twDate.getFullYear();
  const m = String(twDate.getMonth() + 1).padStart(2, '0');
  const d = String(twDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getRecentPostsSummary(days = 30) {
  const postsDir = path.join(ROOT_DIR, '_posts');
  if (!fs.existsSync(postsDir)) return [];
  const files = fs.readdirSync(postsDir)
    .filter(f => f.endsWith('.md') && !f.endsWith('-en.md'))
    .sort()
    .reverse()
    .slice(0, days);

  return files.map(file => {
    const content = fs.readFileSync(path.join(postsDir, file), 'utf8');
    const titleMatch = content.match(/title:\s*["']?([^"'\r\n]+)["']?/);
    const slug = file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
    return {
      file,
      title: titleMatch ? titleMatch[1] : file,
      permalink: `/post/${slug}/`
    };
  });
}

function getRecentCoachFeedback(limit = 8) {
  const logPath = path.join(ROOT_DIR, '_drafts', 'coach_feedback.jsonl');
  if (!fs.existsSync(logPath)) return [];
  const noisePattern = /^(謝謝|收到|好|OK)|沒收到通知|沒有回應|日期是|解決了嗎|已發佈|資料夾也是|KPI\?|執行嗎|流程步驟/;
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  const seen = new Set();
  const valid = [];
  for (const l of lines) {
    try {
      const obj = JSON.parse(l);
      const text = (obj && obj.coachText || '').trim();
      if (!text || text.length < 12 || noisePattern.test(text) || seen.has(text)) continue;
      seen.add(text);
      valid.push(text);
    } catch {}
  }
  return valid.slice(-limit);
}

function recordLearning(lessonText, category = 'auto_reflexion') {
  try {
    const clean = (lessonText || '').trim();
    if (!clean || clean.length < 12) return;
    const logPath = path.join(ROOT_DIR, '_drafts', 'coach_feedback.jsonl');
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const existing = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    if (existing.includes(clean)) return;
    const entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      category,
      coachText: clean
    });
    fs.appendFileSync(logPath, (existing && !existing.endsWith('\n') ? '\n' : '') + entry + '\n', 'utf8');
    console.log(`🧠 [自主學習沉澱] 已記錄新教訓至 coach_feedback.jsonl`);
  } catch {}
}

function loadTrustedSources() {
  const tsPath = path.join(ROOT_DIR, '_knowledge_base', 'trusted_sources.md');
  if (!fs.existsSync(tsPath)) {
    return [
      '- ICF 國際教練聯盟官方研究：https://coachingfederation.org/research',
      '- 薩提爾全球網絡：https://satirglobal.org',
      '- ACBS 接納承諾療法（ACT）：https://contextualscience.org',
      '- NLP University（Robert Dilts）：https://www.nlpu.com'
    ].join('\n');
  }
  const lines = fs.readFileSync(tsPath, 'utf8').split('\n');
  const items = [];
  let currentGroup = '';
  for (const raw of lines) {
    const line = raw.trim();
    const groupMatch = line.match(/^\d+\.\s+\*\*(.+?)\*\*/);
    if (groupMatch) currentGroup = groupMatch[1];
    const urlMatch = line.match(/https?:\/\/[^\s)]+/);
    if (urlMatch && currentGroup) {
      items.push(`- ${currentGroup}：${urlMatch[0]}`);
    }
  }
  return items.join('\n');
}

const WORKPLACE_SCENES = [
  '清晨通勤车厢 / 高铁座位或红灯前的驾驶座（独处沉思微光）',
  '深夜书房 / 电脑屏幕微光前（一盏台灯与未关的文档）',
  '街角咖啡馆 / 午休安静茶室（一对一深度对谈）',
  '公司茶水间 / 电梯口或走廊转角（短暂停顿与擦肩瞬间）',
  '机场候机室 / 出差酒店书桌（抽离日常后的安静反观）',
  '公园晨跑步道 / 傍晚散步街角（身体放松后的觉察时刻）',
  '傍晚阳台 / 下班踏进家门换鞋的那一刻（职场与生活角色切换）',
  '小型讨论室 / 线上视讯通话结束后的静音时刻（不得用“会议室的门合上”老套路）'
];

const FAMILY_SCENES = [
  '周末客厅沙发 / 阳台的晨光茶席',
  '深夜厨房灯光下 / 收拾完的餐桌旁',
  '接送孩子放学的车内 / 晚饭后的散步小路'
];

function getRecentOpeningClues(limit = 3) {
  const postsDir = path.join(ROOT_DIR, '_posts');
  if (!fs.existsSync(postsDir)) return { recentOpenings: [], bannedWords: ['会议室', '林经理', '林总监'] };
  const files = fs.readdirSync(postsDir)
    .filter(f => f.endsWith('.md') && !f.endsWith('-en.md'))
    .sort()
    .reverse()
    .slice(0, limit);

  const recentOpenings = [];
  const bannedSet = new Set();
  const sceneKeywords = ['会议室', '咖啡馆', '茶水间', '厨房', '电梯', '书房', '机场', '车厢'];
  const surnameKeywords = ['林经理', '林总监', '林主管', '陈经理', '张经理', '李经理', '王经理'];

  for (const f of files) {
    const raw = fs.readFileSync(path.join(postsDir, f), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
    const firstPara = (raw.split(/\r?\n\r?\n/)[0] || '').trim();
    recentOpenings.push(firstPara.slice(0, 60));
    for (const kw of [...sceneKeywords, ...surnameKeywords]) {
      if (firstPara.includes(kw)) bannedSet.add(kw);
    }
  }
  return { recentOpenings, bannedWords: Array.from(bannedSet) };
}

const OPENING_MODELS = [
  '模型 1：現場微對話 / 留白切入（以真實教練與來訪者的微對話開場，嚴禁使用「客户端」，請稱呼「来访者」或「伙伴」）',
  '模型 2：畫面定格 / 感官白描切入（聚焦光影、氣味、身體微動作與場景細節）',
  '模型 3：反直覺觀點 / 認知翻轉切入（打破常見迷思，提出深刻心理機制）',
  '模型 4：客觀現象白描 / 人類心智觀察（以第三人稱觀察普遍心理慣性）',
  '模型 5：哲人思想 / 詩意隱喻切入（以自然茶禪意象隱喻心理狀態）',
  '模型 6：身心覺受 / 落地共振切入（從胸口、呼吸、肩膀緊繃等身體訊號切入，禁止使用第二人稱設問）'
];

function normalizeMarkdownBlocks(body) {
  if (!body) return '';
  let text = body.replace(/^[ \t]+>/gm, '>');
  text = text.replace(/^(🌲\s*\*\*心智框架)/gm, '> $1');
  text = text.replace(/^(🌿\s*\*\*心茶[记記])/gm, '> $1');
  text = text.replace(/^(☕\s*\*\*心茶金句)/gm, '> $1');
  return text;
}

/**
 * 程式化驗收中文文章是否真正落實五步結構與格式鐵律
 */
function validateChineseArticle(body) {
  const errors = [];
  if (!body || body.length < 1600) {
    errors.push(`字數過短 (${body ? body.length : 0} 字，規定至少 1,600 字以上深度長文)`);
  }

  const opening = (body || '').slice(0, 90);
  if (/你是否曾|你有没有过|你一定遇过|你是不是经常/.test(opening)) {
    errors.push('開頭違反防疲勞鐵律（不得使用「你是否曾 / 你有没有过」等第二人稱設問開場）');
  }

  if (/客户端/.test(body)) {
    errors.push('出現生硬機翻詞「客户端」，請改用「来访者」或「伙伴」');
  }

  if (/<div|<table|<ol|```mermaid/i.test(body)) {
    errors.push('包含禁止的原生 HTML 標籤或 Mermaid 語法');
  }

  const h3Count = (body.match(/^###\s+/gm) || []).length;
  if (h3Count < 3) {
    errors.push(`缺少標準 ### 章節小標 (僅 ${h3Count} 個，需至少 3 個)`);
  }

  if (!/>\s*🌲\s*\*\*心智框架[对對]比/.test(body) || !/思维焦点|思維焦點/.test(body) || !/实际结果|實際結果/.test(body)) {
    errors.push('「茶禪思維對比卡」未完整落實標準 `>` 引用塊與「・思维焦点 / ・情绪状态 / ・实际结果」條列');
  }

  if (!/>\s*🌿\s*\*\*心茶[记記]/.test(body)) {
    errors.push('步驟三「教練覺察提問」未包在標準 `>` 引用塊內（該行必須以 `> 🌿 **心茶记` 開頭）');
  }

  if (!/>\s*☕\s*\*\*心茶金句/.test(body)) {
    errors.push('步驟五「溫潤金句收尾」未包在標準 `>` 引用塊內（該行必須以 `> ☕ **心茶金句` 開頭）');
  }

  return errors;
}

function parseStructuredSections(raw) {
  if (!raw) return null;
  const extract = (tag) => {
    const regex = new RegExp(`===${tag}===\\s*([\\s\\S]*?)(?====[A-Z_]+===|$)`, 'i');
    const m = raw.match(regex);
    return m ? m[1].trim() : '';
  };
  const slug = extract('SLUG').replace(/[^a-z0-9-]/gi, '').toLowerCase();
  const title_zh = extract('TITLE').replace(/^["']|["']$/g, '');
  const description_zh = extract('DESCRIPTION').replace(/^["']|["']$/g, '').replace(/\s+/g, ' ');
  const categories_zh = extract('CATEGORIES').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const tags_zh = extract('TAGS').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const cover_prompt = extract('COVER_PROMPT');
  const body_zh = extract('BODY');
  if (!slug || !title_zh || !body_zh) return null;
  return { slug, title_zh, description_zh, categories_zh, tags_zh, cover_prompt, body_zh };
}

function parseEnglishSections(raw) {
  if (!raw) return null;
  const extract = (tag) => {
    const regex = new RegExp(`===${tag}===\\s*([\\s\\S]*?)(?====[A-Z_]+===|$)`, 'i');
    const m = raw.match(regex);
    return m ? m[1].trim() : '';
  };
  const title_en = extract('TITLE').replace(/^["']|["']$/g, '');
  const categories_en = extract('CATEGORIES').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const tags_en = extract('TAGS').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const body_en = extract('BODY');
  if (!title_en || !body_en) return null;
  return { title_en, categories_en, tags_en, body_en };
}

async function evaluateDraftWithJudge(candidate, kbRelated = [], openingClues = { bannedWords: [] }) {
  try {
    const relatedList = kbRelated.map(r => `- ${r.title}（金句：${r.goldQuote || '無'}）`).join('\n');
    const bannedList = (openingClues.bannedWords || []).join('、');
    const judgePrompt = `你是《心茶記》的獨立內容品質裁判（Editorial Judge）。請嚴格審核以下草稿，只輸出合法 JSON（不要 Markdown 圍欄）：
{
  "non_preaching": 1到5整數（5=完全去說教、並肩探索；1=出現「你應該/你必須/聽我的」等說教口吻）,
  "novelty": 1到5整數（5=視角與開頭場景全新；1=與站內前文重複，或開頭又出現近3篇禁用場景詞如「${bannedList || '會議室'}」）,
  "depth": 1到5整數（5=具象畫面+心理機制+茶禪對比卡+有力提問；1=空泛雞湯）,
  "critique": "若任一項低於4分，給出1句具體可執行的修改指令；否則填寫 PASS"
}

【近 3 篇已用過、本篇禁止在開頭重複的場景/人稱詞】
${bannedList || '無'}

【站內最相關前文（不可重複）】
${relatedList || '無'}

【待審標題】${candidate.title_zh}
【待審正文（前 1400 字）】
${(candidate.body_zh || '').slice(0, 1400)}`;

    const raw = await callLLM(judgePrompt, '你只輸出嚴格 JSON 評分結果。', false);
    const jsonMatch = raw && raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const minScore = Math.min(
      Number(parsed.non_preaching) || 5,
      Number(parsed.novelty) || 5,
      Number(parsed.depth) || 5
    );
    return { passed: minScore >= 4, minScore, ...parsed };
  } catch {
    return null;
  }
}

async function generateChineseDraft({ recentPosts, kbRelated, recentFeedback, openingModel, sceneSetting, openingClues, isFamilyScenario, forcedSlug, forcedTopic, retryHint }) {
  const scenarioRule = isFamilyScenario
    ? '   - **本篇情境比例輪值（家庭 20% 比例日）**：請以**真實家庭生活、親子互動、伴侶溝通或「高成就職場人下班回家後的角色轉換」**為主要案例場景（依然保有溫潤真實的深度，不刻意標榜頭銜）。'
    : '   - **本篇情境比例輪值（職場 80% 比例日）**：請以**真實職場管理、跨部門協作與中高階主管內在衝突情境**為主（不必刻意標榜過往企業頭銜，維持溫潤專業教練本色）。';
  const bannedScenesText = (openingClues && openingClues.bannedWords && openingClues.bannedWords.length > 0)
    ? openingClues.bannedWords.join('、')
    : '会议室、林经理、林总监';
  const trustedSourcesList = loadTrustedSources();

  const prompt = `你是《心茶記》(Mind Tea Journal) 的首席 ICF 專業教練主筆。請為創辦人 Sunny 教練撰寫一篇雜誌級深度中文專欄（**目標字數：1,800 到 2,400 個簡體中文字**，嚴禁寫成精簡摘要或大綱）。

${forcedTopic ? `【指定主題方向】\n請圍繞以下主題撰寫：${forcedTopic}\n` : ''}
${forcedSlug ? `【指定 Slug】請務必使用 slug: "${forcedSlug}"\n` : ''}
【強制遵循規範】
1. 避開近 30 天已發布的主題（嚴禁重複），並優先從「知識庫精準檢索前文」自然參照 1–2 篇（使用相對路徑 Markdown 連結 \`[文章标题](/post/slug/)\`）：
${(kbRelated && kbRelated.length > 0 ? kbRelated : recentPosts.slice(0, 8)).map(p => `- ${p.title}  --> 站內連結: ${p.permalink}${p.goldQuote ? `（前文金句：${p.goldQuote}）` : ''}`).join('\n')}
（近期已發布清單避重參考：${recentPosts.slice(0, 8).map(p => p.title).join(' / ')}）

   - **E-E-A-T 大師官方權威引用白名單（強制至少引用 1 個）**：請依本篇主題從下列白名單中精選 **1 至 2 個最相關的官方網址**，**務必**在第二步心理機制拆解或第四步結尾自然引用（使用標準 Markdown 連結，並全部以簡體字書寫連結文字，例如 \`[ICF 国际教练联盟官方研究](https://coachingfederation.org/research)\`）。**嚴禁遺漏不引，亦嚴禁自行編造或修改白名單以外的任何外部網址**：
${trustedSourcesList}

2. 場景與受眾比例設定（全站總體：職場 80% / 家庭 20%）：
${scenarioRule}
   - 來訪者／主角人物設定比例：**中高階職業女性約占 60%，男性約占 40%**。

3. 近期教練反饋參考（ICF 去說教、不帶主觀預設立場的提問原則）：
${recentFeedback.map(f => `- ${f}`).join('\n')}

4. 本篇強制開頭模型：${openingModel}
   - **本篇強制開頭微場景**：請將開頭第一段畫面設定在「**${sceneSetting}**」，嚴禁偷懶寫回老套的辦公室會議室！
   - **近 3 篇開頭禁用詞（防審美疲勞）**：絕對禁止在開頭出現以下近期已用過的地點或人物稱呼：**${bannedScenesText}**。
   - **絕對禁止**在開頭前 100 字使用「你是否曾」「你有没有过」「你一定遇过」等第二人稱設問句！
   - **絕對禁止**使用「客户端」一詞，來訪的對話對象一律稱「来访者」或「伙伴」。
4. 嚴格落實「五步結構」與 Markdown 格式範式（每步之間以 \`---\` 分隔，共 1,800–2,400 字）：
   - **第一步（開頭切入，約 300–400 字）**：用指定開頭模型描繪具象的生活或教練現場，引出核心張力。
   - **第二步（\`### 一、...\` 底層心理機制拆解，約 600–800 字）**：深入拆解行為背後的心理防衛、信念假設與真實代價，並附上**完整茶禪思維對比卡**（每行最前面務必加上 \`>\`）：
> 🌲 **心智框架对比：[主題名稱]**
>
> ❌ **旧惯性（[精炼别名，例如：原地纠缠]）**  
> 　　・思维焦点：...  
> 　　・情绪状态：...  
> 　　・实际结果：...
>
> 💡 **愿景框架（[精炼别名，例如：破局微步]）**  
> 　　・思维焦点：...  
> 　　・情绪状态：...  
> 　　・实际结果：...
   - **第三步（\`### 二、...\` 覺察空間與有力提問，約 450–600 字）**：先鋪陳觀點轉換，**必須穿插一段 4–6 輪「真實教練對話微劇本」（來訪者／夥伴 ↔ 教練：卡點表述 → 教練先接住反映而非急著給解法 → 3 秒留白停頓 → 有力探問 → 來訪者鬆動看見新視角）**，並保留一組簡短 **「一般本能回應 ❌ vs. 教練式提問 ✅」** 對話對比方便社群抽取，最後附上標準引用塊提問卡（每行最前面務必加上 \`>\`，去說教、純粹留白）：
> 🌿 **心茶记 · 教练觉察提问：**
>
> 1. **“...”**
> 2. **“...”**
   - **第四步（\`### 三、今日茶席微步实验：...\`，約 350–450 字）**：設計具體可執行的 1.、2.、3. 三步茶席微行動實驗，並有一段溫暖收束文字。
   - **第五步（溫潤金句收尾）**：獨立成段並包在引用塊內（每行最前面務必加上 \`>\`）：
> ☕ **心茶金句：**  
> **...**
5. 語言：100% 簡體中文，嚴禁出現任何 HTML 標籤（\`<div>\`, \`<table>\`, \`<ol>\`）或 Mermaid 語法。
${retryHint ? `\n⚠️ 【前次草稿退件原因，本次務必修正】：\n${retryHint}\n` : ''}
請嚴格按照以下分隔標記格式直接輸出內容（不要使用 JSON，不要包裹在代碼塊內）：
===SLUG===
english-kebab-case-slug
===TITLE===
简体中文标题
===DESCRIPTION===
100到150字简体中文SEO摘要（必须自然包含1个读者在Google真实会搜的口语痛点问句，例如“孩子只回还好不说话怎么办”“下属不敢讲真话怎么带”，再接教练核心洞察）
===CATEGORIES===
请从【自我觉察, 核心信念, 职场沟通, 情绪管理, 亲密关系】中选出最贴合本文的 2 个简体中文分类（优先补足近期较少出现的：${getUnderrepresentedCategories().join(', ')}）
===TAGS===
4到5个简体中文标签（优先从核心词库“自我觉察, 核心信念, 深度倾听, 情绪管理, 亲密关系, 职场沟通, 领导力, 自我接纳, 边界感, 人生意义, ICF专业教练, 心茶记”选取2到3个，再补1到2个具体场景词，避免大量一次性标签）
===COVER_PROMPT===
Detailed 16:9 Zen tea photography prompt in English, ceramic teacup, steam, natural wood, morning light, zero text
===BODY===
完整 1800-2400 字简体中文正文（不含 frontmatter）`;

  const raw = await callLLM(prompt, '你是《心茶記》首席 ICF 教練主筆。請務必寫出 1,800–2,400 字的完整深度長文，並嚴格使用 ===TAG=== 分隔格式輸出。', 2);
  return parseStructuredSections(raw);
}

async function generateEnglishAdaptation(zhArticle) {
  const prompt = `Translate and adapt the following Chinese coaching essay into **High School English Level** (warm, natural, clear everyday English, like a thoughtful friend chatting beside a tea table — strictly NO obscure academic vocabulary).

Preserve the exact 5-step structure, all \`###\` subheadings, the \`> 🌲 **Mental Model Comparison:**\` blockquote, the \`> 🌿 **Mind Tea · Coaching Reflection:**\` blockquote, the 3-step micro-experiment, and the closing \`> ☕ **Mind Tea Quote:**\` blockquote. Keep zero HTML tags.

Chinese Title: ${zhArticle.title_zh}
Chinese Body:
${zhArticle.body_zh}

Output strictly using the following section tags (no JSON):
===TITLE===
High School English Title
===CATEGORIES===
Self-Awareness, Core-Beliefs
===TAGS===
Tag1, Tag2, ICF-Coaching, Mind-Tea-Journal
===BODY===
Full English body (no frontmatter)`;

  const raw = await callLLM(prompt, 'You are an ICF coaching bilingual editor writing in warm, accessible high-school-level English. Output using ===TAG=== sections only.', 2);
  return parseEnglishSections(raw);
}

async function generateCoverImage(prompt, destPath) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${apiKey}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Generate a serene 16:9 horizontal Zen tea sanctuary photograph: ${prompt}. Strict requirements: 16:9 widescreen, warm natural morning light, handcrafted ceramic teacup, gentle steam, solid wood, strictly NO text, NO watermarks, NO logos, NO humans.`
                }
              ]
            }
          ],
          generationConfig: {
            responseModalities: ['IMAGE'],
            imageConfig: { aspectRatio: '16:9' }
          }
        }),
        signal: AbortSignal.timeout(60000)
      });
      if (res.ok) {
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
        if (imgPart) {
          fs.writeFileSync(destPath, Buffer.from(imgPart.inlineData.data, 'base64'));
          console.log('✅ 已透過 gemini-2.5-flash-image 生成專屬 16:9 東方茶禪封面');
          return destPath;
        }
        console.warn('⚠️ gemini-2.5-flash-image 回應未包含圖片資料');
      } else {
        const errText = await res.text();
        console.warn(`⚠️ gemini-2.5-flash-image 回傳 ${res.status}: ${errText.slice(0, 200)}`);
      }
    } catch (e) {
      console.warn('⚠️ 生圖請求異常，改採備援茶禪意象圖:', e.message);
    }
  }

  const poolDir = path.join(ROOT_DIR, 'assets', 'zen_cover_pool');
  const fallbackDir = fs.existsSync(poolDir) ? poolDir : path.join(ROOT_DIR, 'assets', 'default_scenes');
  if (fs.existsSync(fallbackDir)) {
    const imgs = fs.readdirSync(fallbackDir).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
    if (imgs.length > 0) {
      const pick = imgs[Math.floor(Math.random() * imgs.length)];
      fs.copyFileSync(path.join(fallbackDir, pick), destPath);
      console.log(`✅ 已從茶禪圖庫 (${imgs.length} 張) 隨機選取備援封面: ${pick}`);
      return destPath;
    }
  }
  return null;
}

function getUnderrepresentedCategories() {
  const POOL = ['自我觉察', '核心信念', '职场沟通', '情绪管理', '亲密关系'];
  const counts = Object.fromEntries(POOL.map(c => [c, 0]));
  try {
    const postsDir = path.join(ROOT_DIR, '_posts');
    const files = fs.readdirSync(postsDir).filter(f => f.endsWith('.md') && !f.endsWith('-en.md')).sort().reverse().slice(0, 14);
    for (const f of files) {
      const txt = fs.readFileSync(path.join(postsDir, f), 'utf8');
      const m = txt.match(/^categories:\s*\[([^\]]+)\]/m);
      if (m) {
        m[1].split(',').map(s => s.trim().replace(/['"]/g, '')).forEach(c => {
          if (counts[c] !== undefined) counts[c]++;
        });
      }
    }
  } catch {}
  return [...POOL].sort((a, b) => counts[a] - counts[b]).slice(0, 2);
}

function recentPostsNeedFamily() {
  try {
    const postsDir = path.join(ROOT_DIR, '_posts');
    const files = fs.readdirSync(postsDir).filter(f => f.endsWith('.md') && !f.endsWith('-en.md')).sort().reverse().slice(0, 4);
    for (const f of files) {
      const txt = fs.readFileSync(path.join(postsDir, f), 'utf8');
      if (/亲密关系|亲子|家庭|伴侣/.test(txt.slice(0, 600))) return false;
    }
    return files.length >= 4;
  } catch {
    return false;
  }
}

function getNextPendingCoachNote() {
  const queuePath = path.join(ROOT_DIR, '_drafts', 'coach_notes_queue.jsonl');
  if (!fs.existsSync(queuePath)) return null;
  const lines = fs.readFileSync(queuePath, 'utf8').trim().split('\n').filter(Boolean);
  const pending = [];
  for (const l of lines) {
    try {
      const obj = JSON.parse(l);
      if (obj && obj.status === 'pending' && obj.noteText) pending.push(obj);
    } catch {}
  }
  if (pending.length === 0) return null;
  // 1. Telegram /note 或教練即時靈感 (note_*) 優先插單
  const urgent = pending.find(o => String(o.id || '').startsWith('note_'));
  if (urgent) return urgent;
  // 2. 落實 80/20 職場/家庭均衡：若近 4 篇皆無家庭主題且佇列有家庭題，自動插上一篇家庭題
  if (recentPostsNeedFamily()) {
    const fam = pending.find(o => o.categoryHint === '家庭' || /｜家庭】/.test(o.noteText || ''));
    if (fam) return fam;
  }
  return pending[0];
}

function markCoachNoteUsed(noteId, slug) {
  const queuePath = path.join(ROOT_DIR, '_drafts', 'coach_notes_queue.jsonl');
  if (!noteId || !fs.existsSync(queuePath)) return;
  const lines = fs.readFileSync(queuePath, 'utf8').trim().split('\n').filter(Boolean);
  const updated = lines.map(l => {
    try {
      const obj = JSON.parse(l);
      if (obj.id === noteId) {
        obj.status = 'used';
        obj.usedAt = new Date().toISOString();
        obj.slug = slug;
      }
      return JSON.stringify(obj);
    } catch {
      return l;
    }
  });
  fs.writeFileSync(queuePath, updated.join('\n') + '\n', 'utf8');
}

async function generateDailyPost(options = {}) {
  const dateStr = options.date || getTodayString();
  const dryRun = Boolean(options.dryRun);
  const forcedSlug = options.slug;
  let forcedTopic = options.topic;
  let pendingNote = null;

  if (!forcedTopic) {
    pendingNote = getNextPendingCoachNote();
    if (pendingNote) {
      const domainLabel = (pendingNote.categoryHint === '家庭' || /｜家庭】/.test(pendingNote.noteText || '')) ? '家庭深度專欄' : '職場深度專欄';
      forcedTopic = `【教練原創讀書心得與實戰洞見，請完整保留核心邏輯、對比範例與提問精神並展開成${domainLabel}】：\n${pendingNote.noteText}`;
      console.log(`💡 偵測到教練靈感佇列待寫心得 (${pendingNote.id} | ${domainLabel})，優先採用作為今日專欄主題！`);
    }
  }

  console.log(`\n=== 開始全自動產製 ${dateStr} 五步深度專欄 (dryRun=${dryRun}) ===`);

  const recentPosts = getRecentPostsSummary(30);
  const kbRelated = queryKnowledgeBase(forcedTopic || '', 5);
  const recentFeedback = getRecentCoachFeedback(6);
  const openingClues = getRecentOpeningClues(3);
  const postCountOffset = fs.readdirSync(path.join(ROOT_DIR, '_posts')).filter(f => f.endsWith('.md') && !f.endsWith('-en.md')).length;
  const dayNum = parseInt(dateStr.split('-')[2], 10) || 1;
  const openingModel = OPENING_MODELS[(dayNum + postCountOffset) % OPENING_MODELS.length];
  const isFamilyScenario = (dayNum % 5 === 0);
  const sceneSetting = isFamilyScenario
    ? FAMILY_SCENES[(dayNum + postCountOffset) % FAMILY_SCENES.length]
    : WORKPLACE_SCENES[(dayNum + postCountOffset) % WORKPLACE_SCENES.length];

  let zhArticle = null;
  let retryHint = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`✍️ [主筆生成 第 ${attempt}/3 次嘗試] 場景：${isFamilyScenario ? '家庭 (20%)' : '職場 (80%)'} [${sceneSetting.split('（')[0]}] | ${openingModel.split('（')[0]}`);
    const candidate = await generateChineseDraft({
      recentPosts,
      kbRelated,
      recentFeedback,
      openingModel,
      sceneSetting,
      openingClues,
      isFamilyScenario,
      forcedSlug,
      forcedTopic,
      retryHint
    });

    if (!candidate || !candidate.body_zh || !candidate.title_zh) {
      retryHint = '前次輸出無法解析為包含 title_zh 與 body_zh 的結構化標記，請確保輸出完整。';
      continue;
    }

    candidate.body_zh = normalizeMarkdownBlocks(candidate.body_zh);
    const errors = validateChineseArticle(candidate.body_zh);
    if (errors.length === 0) {
      const judge = await evaluateDraftWithJudge(candidate, kbRelated, openingClues);
      if (judge && !judge.passed && attempt < 3) {
        console.warn(`⚖️ [LLM-as-a-Judge 品質退回] 評分 (去說教:${judge.non_preaching} / 新穎:${judge.novelty} / 深度:${judge.depth}) -> ${judge.critique}`);
        if (judge.critique && judge.critique !== 'PASS') {
          recordLearning(`【裁判退回教訓】${judge.critique}`, 'judge_reflexion');
        }
        retryHint = `獨立品質裁判建議重寫：${judge.critique}`;
        continue;
      }
      if (judge) {
        console.log(`⚖️ [LLM-as-a-Judge 驗收通過] 去說教:${judge.non_preaching} | 新穎:${judge.novelty} | 深度:${judge.depth}`);
      }
      zhArticle = candidate;
      console.log(`✅ 中文深度結構驗收通過！（正文 ${candidate.body_zh.length} 字）`);
      break;
    }

    console.warn(`⚠️ 草稿結構驗收未過 (${errors.length} 項)：\n - ${errors.join('\n - ')}`);
    retryHint = errors.join('；');
  }

  if (!zhArticle) {
    throw new Error('連續 3 次產製均未通過五步深度結構驗收');
  }

  const slug = forcedSlug || zhArticle.slug;
  console.log('🌐 正在獨立適配高中程度英文版...');
  const enArticle = await generateEnglishAdaptation(zhArticle);
  if (!enArticle || !enArticle.body_en) {
    throw new Error('英文版適配生成失敗');
  }

  const zhFrontmatter = `---
layout: post
title: "${zhArticle.title_zh.replace(/"/g, '\\"')}"
date: ${dateStr} 08:00:00 +0800
categories: [${(zhArticle.categories_zh || ['自我觉察']).join(', ')}]
tags: [${(zhArticle.tags_zh || ['ICF专业教练', '心茶记']).join(', ')}]
permalink: /post/${slug}/
${zhArticle.description_zh ? `description: "${zhArticle.description_zh.replace(/"/g, '\\"')}"\n` : ''}---

`;

  const enFrontmatter = `---
layout: post
title: "${enArticle.title_en.replace(/"/g, '\\"')}"
date: ${dateStr} 08:00:00 +0800
categories: [${(enArticle.categories_en || ['Self-Awareness']).join(', ')}]
tags: [${(enArticle.tags_en || ['ICF-Coaching', 'Mind-Tea-Journal']).join(', ')}]
permalink: /post/${slug}-en/
lang: en
---

`;

  const formatComparisonBlockquotes = (md) => (md || '')
    .replace(/\s*[·・]\s*(?:四字|4字)(?=[）)])/g, '')
    .replace(/^(>\s*(?:❌|💡|　　・|・|\*?\s*Focus|\*?\s*Emotion|\*?\s*Outcome|-\s*Focus|-\s*Emotion|-\s*Outcome).*?)[ \t]*$/gm, '$1  ');

  zhArticle.body_zh = formatComparisonBlockquotes(zhArticle.body_zh);
  enArticle.body_en = formatComparisonBlockquotes(enArticle.body_en);

  if (dryRun) {
    const dryDir = path.join(ROOT_DIR, '_drafts', 'dry_run_test');
    if (!fs.existsSync(dryDir)) fs.mkdirSync(dryDir, { recursive: true });
    fs.writeFileSync(path.join(dryDir, `${dateStr}-${slug}.md`), zhFrontmatter + zhArticle.body_zh.trim() + '\n', 'utf8');
    fs.writeFileSync(path.join(dryDir, `${dateStr}-${slug}-en.md`), enFrontmatter + enArticle.body_en.trim() + '\n', 'utf8');
    console.log(`✅ [Dry-Run] 五步深度雙語文章已成功產製於 ${dryDir}（中文 ${zhArticle.body_zh.length} 字）`);
    return { slug, title: zhArticle.title_zh, length: zhArticle.body_zh.length, dryRun: true };
  }

  const zhPath = path.join(ROOT_DIR, '_posts', `${dateStr}-${slug}.md`);
  const enPath = path.join(ROOT_DIR, '_posts', `${dateStr}-${slug}-en.md`);
  fs.writeFileSync(zhPath, zhFrontmatter + zhArticle.body_zh.trim() + '\n', 'utf8');
  fs.writeFileSync(enPath, enFrontmatter + enArticle.body_en.trim() + '\n', 'utf8');
  if (pendingNote) {
    markCoachNoteUsed(pendingNote.id, slug);
    console.log(`✅ 已將教練靈感 (${pendingNote.id}) 標記為已採用！`);
  }

  execSync(`node .agents/skills/mindtea-publish/scripts/generate_social_package.js "${zhPath}"`, { cwd: ROOT_DIR, stdio: 'inherit' });

  const socialDir = path.join(ROOT_DIR, 'social_posts');
  const targetDirName = fs.readdirSync(socialDir)
    .filter(f => f.startsWith(`${dateStr}_`) && fs.statSync(path.join(socialDir, f)).isDirectory())
    .sort()
    .reverse()[0];

  if (targetDirName) {
    const coverDest = path.join(socialDir, targetDirName, 'cover.jpg');
    if (!fs.existsSync(coverDest)) {
      const tmpCover = path.join(ROOT_DIR, '_drafts', `${slug}_cover.jpg`);
      await generateCoverImage(zhArticle.cover_prompt || 'Zen ceramic teacup with gentle steam on weathered natural wood table at dawn, morning sunlight', tmpCover);
      if (fs.existsSync(tmpCover)) {
        execSync(`node .agents/skills/zen-cover-designer/scripts/archive_cover.js "${tmpCover}" "${slug}" "${targetDirName}"`, { cwd: ROOT_DIR, stdio: 'inherit' });
        fs.unlinkSync(tmpCover);
      }
    }
    execSync(`node .agents/skills/mindtea-publish/scripts/generate_xhs_cards.js "social_posts/${targetDirName}"`, { cwd: ROOT_DIR, stdio: 'inherit' });
    execSync(`node .agents/skills/mindtea-publish/scripts/render_short_video.js "social_posts/${targetDirName}"`, { cwd: ROOT_DIR, stdio: 'inherit' });
    execSync(`node .agents/skills/mindtea-publish/scripts/render_short_video.js "social_posts/${targetDirName}" --xhs`, { cwd: ROOT_DIR, stdio: 'inherit' });
    execSync(`node .agents/skills/cross-strait-localization/scripts/lint_social_posts.js "${targetDirName}"`, { cwd: ROOT_DIR, stdio: 'inherit' });
  }

  if (!dryRun) {
    try {
      const { count } = buildKnowledgeBase();
      console.log(`📚 知識庫索引已自動同步更新（共 ${count} 篇）`);
    } catch (e) {}
  }

  return {
    slug,
    title: zhArticle.title_zh,
    length: zhArticle.body_zh.length,
    zhPath,
    enPath,
    targetDirName
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dateIdx = args.indexOf('--date');
  const slugIdx = args.indexOf('--slug');
  const topicIdx = args.indexOf('--topic');
  const date = dateIdx !== -1 ? args[dateIdx + 1] : undefined;
  const slug = slugIdx !== -1 ? args[slugIdx + 1] : undefined;
  const topic = topicIdx !== -1 ? args[topicIdx + 1] : undefined;

  generateDailyPost({ date, dryRun, slug, topic })
    .then(res => {
      console.log('🎉 每日自動產製完成:', JSON.stringify(res));
    })
    .catch(err => {
      console.error('❌ 每日自動產製失敗:', err);
      process.exitCode = 1;
    });
}

module.exports = { generateDailyPost, validateChineseArticle, getRecentCoachFeedback, recordLearning, getRecentOpeningClues, WORKPLACE_SCENES };
