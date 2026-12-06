/**
 * 心茶記 · 輕量語義知識庫索引器 (Semantic Memory / Local RAG)
 * 將 _posts/ 已發布中文專欄結構化索引至 _knowledge_base/kb_index.json，
 * 供寫作引擎在動筆前檢索「最相關前文」與「主題避重」，取代盲目截斷。
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const KB_DIR = path.join(ROOT_DIR, '_knowledge_base');
const KB_PATH = path.join(KB_DIR, 'kb_index.json');

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
  }
  return { meta, body: match[2] };
}

function parseListField(val) {
  if (!val) return [];
  return String(val)
    .replace(/[\[\]"']/g, '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function extractBigrams(text) {
  const clean = (text || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
  const grams = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    grams.add(clean.slice(i, i + 2));
  }
  return grams;
}

function buildKnowledgeBase() {
  const postsDir = path.join(ROOT_DIR, '_posts');
  if (!fs.existsSync(postsDir)) return { count: 0, entries: [] };

  const files = fs.readdirSync(postsDir)
    .filter(f => f.endsWith('.md') && !f.endsWith('-en.md'))
    .sort()
    .reverse();

  const entries = files.map(file => {
    const fullPath = path.join(postsDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const slug = file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
    const date = file.slice(0, 10);

    const headings = Array.from(body.matchAll(/^#{2,3}\s+([^\r\n]+)/gm))
      .map(m => m[1].replace(/[*_`]/g, '').trim())
      .filter(h => !h.includes('微步实验'));

    const goldMatch = body.match(/>\s*☕\s*\*{0,2}心茶金句[：:]\*{0,2}\s*\r?\n>\s*([^\r\n]+)/);
    const goldQuote = goldMatch ? goldMatch[1].replace(/[*_`]/g, '').trim() : '';

    return {
      file,
      slug,
      date,
      permalink: `/post/${slug}/`,
      title: meta.title || slug,
      description: meta.description || '',
      categories: parseListField(meta.categories),
      tags: parseListField(meta.tags),
      headings: headings.slice(0, 5),
      goldQuote
    };
  });

  if (!fs.existsSync(KB_DIR)) fs.mkdirSync(KB_DIR, { recursive: true });
  const payload = {
    updatedAt: new Date().toISOString(),
    totalPosts: entries.length,
    entries
  };
  fs.writeFileSync(KB_PATH, JSON.stringify(payload, null, 2), 'utf8');
  return { count: entries.length, entries };
}

function queryKnowledgeBase(queryText, topK = 5) {
  let entries = [];
  if (fs.existsSync(KB_PATH)) {
    try {
      entries = JSON.parse(fs.readFileSync(KB_PATH, 'utf8')).entries || [];
    } catch {}
  }
  if (entries.length === 0) {
    entries = buildKnowledgeBase().entries;
  }
  if (!queryText || !queryText.trim()) {
    return entries.slice(0, topK);
  }

  const qGrams = extractBigrams(queryText);
  const scored = entries.map(entry => {
    const haystack = [
      entry.title,
      entry.description,
      entry.tags.join(' '),
      entry.categories.join(' '),
      entry.headings.join(' ')
    ].join(' ');
    const hGrams = extractBigrams(haystack);
    let overlap = 0;
    for (const g of qGrams) {
      if (hGrams.has(g)) overlap++;
    }
    const score = qGrams.size > 0 ? overlap / Math.sqrt(qGrams.size * Math.max(hGrams.size, 1)) : 0;
    return { entry, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map(s => s.entry);
}

if (require.main === module) {
  const { count } = buildKnowledgeBase();
  console.log(`✅ 知識庫索引建立完成：共收錄 ${count} 篇中文專欄 -> _knowledge_base/kb_index.json`);
}

module.exports = {
  buildKnowledgeBase,
  queryKnowledgeBase
};
