import { buffer } from 'node:stream/consumers';
import WordExtractor from 'word-extractor';

try {
  const document = await new WordExtractor().extract(await buffer(process.stdin));
  const body = document.getBody({ filterUnicode: false });
  const paragraphs = body.split(/\r\n?|\n/).map(line => {
    // Word 97 marks the end of a table row with a final tab.
    if (line.endsWith('\t')) return line.slice(0, -1).split('\t').map(cell => cell.trim()).join(' ｜ ').trim();
    return line.trim();
  }).filter(Boolean);
  process.stdout.write(JSON.stringify({ paragraphs }));
} catch {
  process.stdout.write(JSON.stringify({ error: '旧版 Word 文件读取失败，请用 Word 打开并另存为无密码的 .docx 后重试。' }));
}
