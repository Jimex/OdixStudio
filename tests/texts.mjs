// Looks through the translations: node tests/texts.mjs
// The type checker already refuses a text that has none.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const {TEXTS} = await import('../ui/src/messages.ts');
const {BACKEND} = await import('../ui/src/backend.ts');
const files = (dir, ending) => fs.readdirSync(dir, {recursive: true}).filter(f => f.endsWith(ending)).map(f => path.join(dir, f));
const read = list => list.map(f => fs.readFileSync(f, 'utf8')).join('\n');
const problems = [];

/** The places in a text, each once. Words that depend on a number are only in English. */
const places = text => [...new Set([...text.matchAll(/\{(\w+)(\|[^}]*)?\}/g)].filter(m => !m[2]).map(m => m[1]))].sort().join();
/** A number that only decides about words needn't be shown. */
const all = text => [...new Set([...text.matchAll(/\{(\w+)(?:\|[^}]*)?\}/g)].map(m => m[1]))];
const TRADITIONAL = /[這個們來說對時會經過開關後從還進遠選連邊動務區問題點無與並將應處業關閉門間聽觀視覺計設許該詞語請讀變讓貝財負責貨費資賓質跡較載輯輸轉農運達違適鄰鐘鍵鏈鎖錯錄長際險隨隱雙雜離難電靜頁項順須預領頭顯風飛養館馬驗體點齊]/;

const code = read(files(path.join(root, 'ui/src'), '.tsx').concat(['words', 'keep', 'i18n'].map(f => path.join(root, `ui/src/${f}.ts`))));
for (const [text, both] of Object.entries(TEXTS)) {
  if (!code.includes(`'${text.replaceAll('\n', '\\n')}'`)) problems.push(`nothing uses ${JSON.stringify(text)}`);
  for (const other of both) {
    if (/\{\w+\|/.test(other)) problems.push(`words for a number in ${JSON.stringify(other)}`);
    for (const p of places(text).split(',').filter(Boolean)) if (!all(other).includes(p)) problems.push(`{${p}} is missing in ${JSON.stringify(other)}`);
    for (const p of all(other)) if (!all(text).includes(p)) problems.push(`{${p}} is too much in ${JSON.stringify(other)}`);
  }
}
// Characters of the other script are a slip.
const looks = [...Object.entries(TEXTS), ...BACKEND.map(([text, ...both]) => [text, both])];
for (const [text, [hans]] of looks) if (TRADITIONAL.test(hans)) problems.push(`traditional characters in ${JSON.stringify(hans)} of ${JSON.stringify(text)}`);

// The backend's texts are in Studio's own sources and in those of the ODIX crates it is built with.
const {packages} = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked'], {cwd: root, maxBuffer: 1 << 28}));
const sources = packages.filter(p => /^(odix|studio|mdx)/.test(p.name)).flatMap(p => files(path.join(path.dirname(p.manifest_path), 'src'), '.rs'));
const rust = read(sources).replaceAll('\\u{2019}', '’').replaceAll('\\u{201c}', '“').replaceAll('\\u{201d}', '”').replaceAll('\\"', '"').replaceAll('\\\\', '\\').toLowerCase();
/** Texts of other crates, and those that are put together from pieces. */
const ELSEWHERE = ['unclosed group', 'unopened group', 'unclosed character class', 'unrecognized escape sequence', 'incomplete escape sequence', 'repetition operator', '{0} (in {1}:{2})', 'invalid operation'];
const PIECES = /^(1 entry|\{0\} is another|Status of|Delete \{0\}|Delete 1|Replace in|Rename \{0\}|Rename 1|the name \{0\} |the (title|name|headword|redirect \w+) (is empty|\{0\} contains)|\{0\} not found)/;
for (const [text, ...both] of BACKEND) {
  for (const other of both) if (all(text).sort().join() !== all(other).sort().join() && !/^the name \{0\} is empty/.test(text)) problems.push(`other parts in ${JSON.stringify(other)}`);
  if (ELSEWHERE.some(e => text.startsWith(e)) || PIECES.test(text)) continue;
  for (const piece of text.toLowerCase().split(/\{\d\}|: /).map(p => p.trim()).filter(p => p.length > 3)) {
    if (!rust.includes(piece)) problems.push(`the backend doesn’t say ${JSON.stringify(piece)}`);
  }
}
assert.deepEqual(problems, []);
console.log(`ok   ${Object.keys(TEXTS).length} texts and ${BACKEND.length} of the backend, in two languages`);
