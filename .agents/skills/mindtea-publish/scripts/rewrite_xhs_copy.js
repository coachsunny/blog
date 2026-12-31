/**
 * 小紅書原生爆款文案 AI 改寫器（100% 簡體中文）
 * 依循 2025-2026 小紅書 CES 算法：
 * 1) <=18 字痛點衝突標題（禁文藝散文風、禁百億大泛詞）
 * 2) 前 3 行具體生活痛點暴擊（非官網散文抄貼）
 * 3) 3 條可截圖收藏的破局乾貨 / 話術對比
 * 4) 評論區 A/B 二選一高互動提問（撬動 CES 4 分評論權重）
 * 5) 0 外鏈、0 站外導流詞（禁「瀏覽器搜索」）、0 風控詞、3+2 精準高搜長尾標籤
 */
const fs = require('fs');
const path = require('path');
const { tw2s } = require('../../cross-strait-localization/scripts/convert_text.js');

function loadEnv() {
  let cur = __dirname;
  while (cur && path.dirname(cur) !== cur) {
    const envPath = path.join(cur, '.env');
    if (fs.existsSync(envPath)) {
      for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
        if (m && !process.env[m[1]]) {
          process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
      }
      return;
    }
    cur = path.dirname(cur);
  }
}

function sanitizeXhsText(text) {
  let out = tw2s(String(text || ''));
  // Strip any markdown links [label](url) -> label
  out = out.replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]+\)/g, '$1');
  // Strip bare URLs
  out = out.replace(/https?:\/\/\S+/g, '');
  // Strip redirect phrases that trigger XHS traffic throttling
  out = out.replace(/.*(浏览器搜索|阅读全篇|百度搜索).*\r?\n?/g, '');
  return out.trim();
}

async function rewriteXhsCopy(titleSc, bodySc, tagsSc = []) {
  loadEnv();
  const cleanBody = sanitizeXhsText(bodySc).slice(0, 2800);
  const prompt = `你是小红书心理学与个人成长赛道爆款运营专家，也是《心茶记》主理人 Coach Sunny。请把下面这篇长文改写成一篇【小红书原生图文笔记文案】（必须 100% 简体中文）：

严格规则：
1. 第一行（标题）：10～18 个字以内！必须直击「具体职场/人际痛点或反常识冲突」（例如：「努力一年没成果，其实你在暗中扎根」「天天对谁说好，其实你快碎了」）。禁止文艺散文标题，禁止加「｜心茶记」。
2. 空一行后，前 2 段用「小红书口语 + 具体生活场景」写出扎心共鸣（不要照抄原文文艺描写，要像真人在茶桌对面吐槽或醒悟）。
3. 中段提炼 3 条让人想【截图保存】的干货或思维对比（用 1️⃣ 2️⃣ 3️⃣ 开头，每条不超过 35 字）。关键铁律：这 3 条必须「直接回应并解决前 2 段提出的同一个痛点」，保持单线连贯叙事；即使原文是多主题合集，也严禁把不相关的零散金句硬拼在一起！
4. 结尾设计一个【A/B 二选一】的评论区互动提问（用 👇 开头，例如：「👇 你最近更常卡在哪一种？A. ... B. ... 评论区留下 A 或 B」），提高评论互动。
5. 署名行固定写：☕ 这里是《心茶记》｜Coach Sunny 每日自我觉察笔记
6. 最后一行写 5 个精准高搜标签（3 个具体情境词如 #精神内耗 #职场边界 #情绪管理 #高敏感 #人际沟通 + 固定 2 个品牌领域词 #心理学 #心茶记）。
7. 绝对禁止出现任何网址、任何 Markdown 链接、任何「浏览器搜索 / 阅读全篇」等站外导流词，也禁止出现「断食、暴食、节食、催吐、自残」等风控词。

原文标题：${titleSc}
原文内容：
${cleanBody}`;

  let result = '';
  if (process.env.DEEPSEEK_API_KEY) {
    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
        body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: prompt }], temperature: 0.7, max_tokens: 900 }),
        signal: AbortSignal.timeout(25000)
      });
      if (res.ok) {
        const d = await res.json();
        result = d?.choices?.[0]?.message?.content || '';
      }
    } catch {}
  }
  if (!result && process.env.GEMINI_API_KEY) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 900 } }),
        signal: AbortSignal.timeout(25000)
      });
      if (res.ok) {
        const d = await res.json();
        result = d?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    } catch {}
  }
  return result ? sanitizeXhsText(result) : '';
}

module.exports = { rewriteXhsCopy, sanitizeXhsText };

if (require.main === module) {
  const inputPath = process.argv[2];
  if (!inputPath || !fs.existsSync(inputPath)) process.exit(1);
  const { title, body, tags } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  rewriteXhsCopy(title, body, tags).then(out => {
    if (out) process.stdout.write(out);
  }).catch(() => process.exit(1));
}
