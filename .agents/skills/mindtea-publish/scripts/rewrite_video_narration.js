/**
 * 心茶記 · 短影音口白 AI 電台口語改寫器
 * 將長文轉化為 35～45 秒、有畫面、有對話反差的真人說書口白（繁體中文），
 * 供 08_短視頻腳本.txt 與 Gemini TTS 使用。
 */
const fs = require('fs');
const path = require('path');
const { s2tw } = require('../../cross-strait-localization/scripts/convert_text.js');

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

async function rewriteNarration(title, body) {
  loadEnv();
  const prompt = `你是《心茶記》的男聲教練說書人 Sunny。請根據以下文章，寫一段「35～45 秒短影音口白」（繁體中文，約 150～190 字），風格像深夜電台主持人陪聽眾聊天。

嚴格要求：
1. 第一句必須直接用「具體生活畫面或真實對話」抓人（前 3 秒留人），嚴禁使用「職場裏最消耗人的瞬間：」「你有沒有過…」或直接念文章標題開場！
2. 中段用口語點出底層心理盲區，並自然帶入一個「以前怎麼說 vs 換個問法怎麼說」的具體微調（若有 ❌/✅ 對話對比請優先採用），禁止堆砌抽象學術名詞。
3. 結尾用文章金句溫潤收尾，最後固定接一句：搜尋「心茶記 教練」，閱讀完整解析。
4. 只輸出純旁白文字（一段或四句連貫，不要標題、不要標號、不要括號舞台指示、不要 emoji）。

文章標題：${title}
文章內容摘錄：
${body.slice(0, 2600)}`;

  // 1. Try DeepSeek first (fast, natural Chinese prose)
  if (process.env.DEEPSEEK_API_KEY) {
    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.7,
          max_tokens: 400
        })
      });
      const d = await res.json();
      const text = d.choices?.[0]?.message?.content?.trim();
      if (res.ok && text && text.length >= 90) {
        return s2tw(text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()).replace(/纔/g, '才');
      }
    } catch (e) {}
  }

  // 2. Fallback to Gemini
  if (process.env.GEMINI_API_KEY) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      }
    );
    const d = await res.json();
    const text = d.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (res.ok && text && text.length >= 90) {
      return s2tw(text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()).replace(/纔/g, '才');
    }
  }

  throw new Error('無可用 AI 模型改寫口白');
}

if (require.main === module) {
  const inputPath = process.argv[2];
  if (!inputPath || !fs.existsSync(inputPath)) {
    console.error('Usage: node rewrite_video_narration.js <jsonInputFile>');
    process.exit(1);
  }
  const { title, body } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  rewriteNarration(title, body)
    .then(out => process.stdout.write(out))
    .catch(err => {
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = { rewriteNarration };
