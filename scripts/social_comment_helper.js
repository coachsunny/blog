/**
 * 社群貼文「主文零外連 ＋ 第一則留言放連結」共用輔助模組
 * 避免 Facebook / LinkedIn / Threads 因主文含外部連結遭演算法降權。
 */

function splitMainPostAndFirstComment(rawText) {
  const text = (rawText || '').trim();
  const urlMatch = text.match(/https:\/\/blog\.portal-coachsunny\.com\/[^\s)\]]+/i);
  if (!urlMatch) {
    return { mainText: text, commentText: null, articleUrl: null };
  }

  const articleUrl = urlMatch[0];
  const lines = text.split(/\r?\n/);
  const keptLines = [];
  let removedLine = false;

  for (const line of lines) {
    if (!removedLine && line.includes(articleUrl)) {
      removedLine = true;
      continue;
    }
    keptLines.push(line);
  }

  let mainText = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // Insert pointer right before trailing hashtags if present
  const pointer = '👇 完整深度解析與教練練習連結，放在第一則留言區。';
  const tagLineMatch = mainText.match(/\n+(#[^\n]+)$/);
  if (tagLineMatch) {
    mainText = mainText.slice(0, tagLineMatch.index).trimEnd() + `\n\n${pointer}\n\n${tagLineMatch[1]}`;
  } else {
    mainText = `${mainText}\n\n${pointer}`;
  }

  const commentText = `📖 完整深度長文與教練實戰提問收錄於《心茶記》專欄：\n${articleUrl}\n\n🧭 也歡迎花 1 分鐘做個「心茶記 · 自我覺察小測驗」：\nhttps://blog.portal-coachsunny.com/quiz/`;
  return { mainText, commentText, articleUrl };
}

module.exports = { splitMainPostAndFirstComment };
