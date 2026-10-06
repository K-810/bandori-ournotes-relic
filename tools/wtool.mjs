#!/usr/bin/env node
// wtool.mjs —— bandori-ournotes-relic 的取数工具（零依赖，只用 Node 内置模块）
//
// 用法：
//   node tools/wtool.mjs --pack <语料目录|对我们的TSV|JSONL> <子命令> [参数]
//   也可用环境变量 OURNOTES_PACK 指定语料位置。
//
// 子命令：
//   beat   <asset>              按行号列出该话次全部台词（说话人 + 日文）
//   pair   <idA> <idB> [--all]  列出两人同场的话次（默认取台词量前 5 段）
//   who    <写法> [--exact]     某个写法由谁说、各说多少次
//   line   <asset#idx> …        逐字打印指定话次（用于核对引文）
//   quote  <id> <正则>          在某个角色的台词里检索
//   check  <文件> [--quotes]     核验文件里所有 asset#idx：是否存在；--quotes 再加逐字核对引文
//
// 通用开关：
//   --keep-excluded   不做取材范围过滤（默认按下方 EXCLUDED 过滤，并在末尾报告过滤量）
//   --json            以 JSON 输出（便于二次处理）
//
// 语料格式（任一即可）：
//   TSV：advId | series | asset | title | idx | speaker | key | canonical | name | voiced | jp | zh
//   JSONL：每行 {asset, idx, speaker, jp} 或 {id, i, w, jp}
//
// 本文件不含任何剧情原文；原文一律由使用者自备的语料包提供。

import fs from 'node:fs';
import path from 'node:path';

// ---------- 取材范围（可见、可改、可复核）----------
// 与角色卡一致：以下资产不作为本档案的依据。改这里就等于改全套卡的取材面。
const EXCLUDED = [
  /^adv_script_mujica_002_/,            // Ave Mujica 主线
  /^adv_script_home_/,                  // 首页剧情
  /^adv_script_anotherstory_1043[4-9]$/,// 王莽线 another story
  /^adv_script_anotherstory_1044[0-3]$/,
  /^adv_script_mutsumi_nyamu_linkstory_[23]$/,
  /^adv_script_mutsumi_umiri_linkstory_[123]$/,
  /^adv_script_nyamu_sakiko_linkstory_[12]$/,
  /^adv_script_umiri_sakiko_linkstory_2$/,
];
const isExcluded = (asset) => EXCLUDED.some((re) => re.test(asset));

// ---------- 人名 ----------
const NAME = {
  tomori: '高松灯', anon: '千早爱音', rana: '要乐奈', soyo: '长崎素世', taki: '椎名立希',
  sakiko: '丰川祥子', uika: '三角初华', mutsumi: '若叶睦', umiri: '八幡海铃', nyamu: '祐天寺若麦',
  arale: '仲町阿拉蕾', nonoka: '宫永野乃花', ritsu: '峰月律', miyako: '藤都子', yuno: '千石由乃',
  hotaru: '汐见萤', natsume: '伊泽枣', nagi: '琴平凪', mahoro: '滨崎茉幌', houka: '和泉朋花',
  raika: '须贺蕾叶', miku: '马桥心玖', yomogi: '矢仓蓬咲', chieri: '梅里千樱梨', shizuku: '四宫宁月',
  kanata: '沢海奏多',
};
// 台上代号与本人同一个人：查询时按同一个 id 处理
const ALIAS = {
  oblivionis: 'sakiko', doloris: 'uika', mortis: 'mutsumi', timoris: 'umiri', amoris: 'nyamu',
};
const resolveId = (s) => {
  const k = String(s || '').trim();
  const low = k.toLowerCase();
  if (ALIAS[low]) return ALIAS[low];
  if (NAME[low]) return low;
  if (k) {                                   // 中文名（可用其中一段，唯一时才算）
    const hit = Object.keys(NAME).filter((id) => NAME[id].includes(k));
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) { console.error('「' + k + '」对应多个角色：' + hit.map((id) => NAME[id]).join('、')); process.exit(1); }
    console.error('（提示：没有叫「' + k + '」的角色，按原名处理）');
  }
  return low;
};
const label = (id) => (NAME[id] ? NAME[id] + '(' + id + ')' : id);

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const cmd = positional[0];
const args = positional.slice(1);

const PACK = opt('--pack', process.env.OURNOTES_PACK || '');
const KEEP = flag('--keep-excluded');
const ASJSON = flag('--json');

if (!cmd || flag('--help') || flag('-h')) {
  const src = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
  const end = src.findIndex((l, i) => i > 1 && l && !l.startsWith('//'));
  console.log(src.slice(2, end < 0 ? undefined : end).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd ? 0 : 1);
}
if (!PACK) { console.error('缺少语料位置：--pack <目录|TSV|JSONL> 或环境变量 OURNOTES_PACK'); process.exit(1); }

// ---------- 载入 ----------
function pickCorpusFile(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return p;
  const cands = [];
  (function walk(d, depth) {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const q = path.join(d, e.name);
      if (e.isDirectory()) walk(q, depth + 1);
      else if (/\.(tsv|jsonl)$/i.test(e.name)) cands.push(q);
    }
  })(p, 0);
  if (!cands.length) { console.error('目录里找不到 .tsv 或 .jsonl：' + p); process.exit(1); }
  cands.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  return cands[0];
}

function loadRows(p) {
  const file = pickCorpusFile(p);
  const text = fs.readFileSync(file, 'utf8');
  const rows = [];
  if (/\.jsonl$/i.test(file)) {
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let o; try { o = JSON.parse(l); } catch { continue; }
      const asset = o.asset || o.id; if (!asset || o.idx === undefined) continue;
      rows.push({ asset, idx: String(o.idx ?? o.i), speaker: o.speaker || o.w || '', jp: o.jp || '' });
    }
  } else {
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      const c = l.split('\t');
      if (c.length < 12 || c[0] === 'advId') continue;
      rows.push({ asset: c[2], idx: c[4], speaker: c[5], jp: c[10] || '' });
    }
  }
  return { file, rows };
}

const { file: CORPUS, rows: ALL } = loadRows(PACK);
const IN = KEEP ? ALL : ALL.filter((r) => !isExcluded(r.asset));
const FILTERED = ALL.length - IN.length;
const note = () => { if (!KEEP && FILTERED) console.error(`（已按取材范围过滤 ${FILTERED} 行；--keep-excluded 可关闭）`); };
const key = (r) => r.asset + '#' + r.idx;
const sortIdx = (a, b) => Number(a.idx) - Number(b.idx);
const out = (x) => { if (ASJSON) console.log(JSON.stringify(x, null, 2)); };

// ---------- 子命令 ----------
if (cmd === 'beat') {
  const a = args[0];
  if (!a) { console.error('用法：beat <asset>'); process.exit(1); }
  const hit = IN.filter((r) => r.asset === a || r.asset === 'adv_script_' + a);
  if (!hit.length) { console.error('没有这个话次（或它在取材范围外）'); note(); process.exit(1); }
  hit.sort(sortIdx);
  if (ASJSON) out(hit);
  else { console.log('## ' + hit[0].asset + '　' + hit.length + ' 行'); for (const r of hit) console.log('  #' + r.idx.padStart(4) + '  ' + String(r.speaker).padEnd(10) + '  ' + r.jp.replace(/\\n/g, ' / ')); note(); }
}
else if (cmd === 'pair') {
  const A = resolveId(args[0]), B = resolveId(args[1]);
  if (!A || !B) { console.error('用法：pair <idA> <idB> [--all]'); process.exit(1); }
  const by = new Map();
  for (const r of IN) { if (!by.has(r.asset)) by.set(r.asset, new Set()); by.get(r.asset).add(r.speaker); }
  const both = [...by].filter(([, s]) => s.has(A) && s.has(B)).map(([a]) => a);
  const stat = both.map((a) => {
    const ls = IN.filter((r) => r.asset === a);
    return { asset: a, [A]: ls.filter((r) => r.speaker === A).length, [B]: ls.filter((r) => r.speaker === B).length, total: ls.length };
  }).sort((x, y) => (y[A] + y[B]) - (x[A] + x[B]));
  const show = flag('--all') ? stat : stat.slice(0, 5);
  out(show);
  if (!ASJSON) {
    console.log(`\n${label(A)} × ${label(B)}　同场 ${stat.length} 个话次；合计 ${label(A)} ${stat.reduce((s, x) => s + x[A], 0)} 句 / ${label(B)} ${stat.reduce((s, x) => s + x[B], 0)} 句`);
    console.log('想看某一段的全文：beat <asset>');
    note();
  }
}
else if (cmd === 'who') {
  const form = args[0];
  if (!form) { console.error('用法：who <写法> [--exact]'); process.exit(1); }
  const exact = flag('--exact');
  const count = new Map();
  for (const r of IN) {
    const jp = r.jp || '';
    let n = 0;
    if (exact) { if (jp.split(form).length - 1) n = jp.split(form).length - 1; }
    else { try { n = (jp.match(new RegExp(form, 'g')) || []).length; } catch { n = jp.split(form).length - 1; } }
    if (n) count.set(r.speaker, (count.get(r.speaker) || 0) + n);
  }
  const list = [...count].sort((a, b) => b[1] - a[1]);
  out(list);
  if (!ASJSON) { console.log(`\n写法「${form}」在可用素材里的分布（共 ${list.reduce((s, x) => s + x[1], 0)} 次）：`); for (const [s, n] of list) console.log('  ' + String(n).padStart(5) + '  ' + label(s)); note(); }
}
else if (cmd === 'line') {
  const want = new Set(args.map((a) => (a.startsWith('adv_script_') ? a : 'adv_script_' + a)));
  const hit = ALL.filter((r) => want.has(key(r)));   // 逐字核对不受取材范围限制
  if (!hit.length) { console.error('找不到：' + args.join(' ')); process.exit(1); }
  for (const r of hit) console.log(`${key(r)}\t${label(r.speaker)}\t${r.jp}`);
  if (hit.length !== args.length) console.error(`（命中 ${hit.length} / 请求 ${args.length}）`);
}
else if (cmd === 'quote') {
  const id = resolveId(args[0]); const re = args[1];
  if (!id || !re) { console.error('用法：quote <id> <正则>'); process.exit(1); }
  let rx; try { rx = new RegExp(re); } catch { rx = new RegExp(re.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); }
  const hit = IN.filter((r) => r.speaker === id && rx.test(r.jp || ''));
  out(hit);
  if (!ASJSON) { console.log(`${label(id)}　命中 ${hit.length} 行`); for (const r of hit) console.log('  ' + key(r) + '  ' + r.jp.replace(/\\n/g, ' / ')); note(); }
}
else if (cmd === 'check') {
  const f = args[0];
  if (!f || !fs.existsSync(f)) { console.error('用法：check <文件.md>'); process.exit(1); }
  const text = fs.readFileSync(f, 'utf8');
  const idx = new Map(ALL.map((r) => [key(r), r]));
  const WANTQ = flag('--quotes');
  const CITE = /(adv_script_[a-z0-9_]+)#(\d+)/g;
  const QUOTE = /`([^`\n]{1,})`/g;   // 下限 1：`私` 这类单字反引号若被跳过，后面的反引号会配对错位
  const KANA = /[\u3040-\u30ff]/;            // 只把含假名的反引号段当引文（表格里的中文短语不算）
  const norm = (t) => t.replace(/\\n/g, '');
  const hit = (r, q) => {                    // 〜／～ 是「接在某处」的占位，按通配处理
    if (r.jp.includes(q) || norm(r.jp) === norm(q)) return true;
    if (!/[〜～]/.test(q)) return false;
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, (m) => '\\' + m);
    const parts = q.split(/[〜～]/).filter(Boolean).map(esc);
    return parts.length ? new RegExp(parts.join('[\\s\\S]{0,20}')).test(r.jp) : false;
  };
  // 引文优先归给它右边最近的话次（卡片写法是「引文＋（话次）」），只有右边没有话次时才归左边
  const near = (q, c) => (q.e <= c.s ? c.s - q.e : q.s >= c.e ? q.s - c.e + 10000 : 0);
  const bi = (t) => new Set(t.replace(/\s/g, '').match(/../g) || []);
  const ovl = (q, jp) => { const A = bi(q), B = bi(jp); let n = 0; for (const x of A) if (B.has(x)) n++; return A.size ? n / A.size : 0; };
  let refs = 0, missing = 0, unpaired = 0, weak = 0;
  for (const line of text.split('\n')) {
    const cites = [...line.matchAll(CITE)].map((m) => ({ k: m[1] + '#' + m[2], s: m.index, e: m.index + m[0].length }));
    if (!cites.length) continue;
    refs += cites.length;
    for (const c of cites) if (!idx.get(c.k)) { console.log('  不存在    ' + c.k); missing++; }
    if (!WANTQ) continue;
    // 话次按「括号组」聚簇：分隔符只有 `、` 之类短符号的算同一组（`（A#1、A#2）`）
    const quotes = [...line.matchAll(QUOTE)].map((m) => ({ q: m[1], s: m.index, e: m.index + m[0].length }));
    const grp = [];
    for (let i = 0; i < cites.length; i++) {
      if (i && cites[i].s - cites[i - 1].e <= 4) grp[grp.length - 1].push(i);
      else grp.push([i]);
    }
    const byCite = new Map(), used = new Set();
    for (let g = 0; g < grp.length; g++) {
      // 该组前面、上一组之后的那几条引文算这组的候选
      const gs = cites[grp[g][0]].s, ge = cites[grp[g][grp[g].length - 1]].e;
      const prevEnd = g ? cites[grp[g - 1][grp[g - 1].length - 1]].e : 0;
      // 该组前面、上一组之后的那几条引文算这组的候选；组后头的引文归下一组，不参与本组
      const pool = quotes.filter((x) => !used.has(x) && x.s >= prevEnd && x.e <= gs);
      pairInto(pool, grp[g], gs, ge, byCite, used);
    }
    function pairInto(pool, group, gs, ge, byCite, used) {
      if (pool.length === group.length) { pool.forEach((q, n) => { byCite.set(group[n], q); used.add(q); }); return; }
      const ps = [];
      for (const q of pool) for (const i of group) ps.push({ q, i, d: near(q, cites[i]) });
      ps.sort((x, y) => x.d - y.d);
      for (const p of ps) { if (used.has(p.q) || byCite.has(p.i)) continue; used.add(p.q); byCite.set(p.i, p.q); }
    }
    for (let i = 0; i < cites.length; i++) {
      const c = cites[i], r = idx.get(c.k);
      if (!r || !r.jp) continue;
      const q = byCite.get(i);
      if (!q || !KANA.test(q.q)) { unpaired++; continue; }   // 不含假名的反引号段（中文说明、`20秒`）不当引文核对
      if (hit(r, q.q)) continue;
      const ov = ovl(q.q, r.jp);
      console.log((ov < 0.5 ? '  引文对不上  ' : '  引文存疑    ') + c.k + '  重合 ' + ov.toFixed(2) + '  ' + q.q.slice(0, 30));
      weak++;
    }
  }
  const parts = [f, '引用 ' + refs, '不存在 ' + missing];
  if (WANTQ) parts.push('引文对不上 ' + weak, '未配引文 ' + unpaired);
  console.log('\n' + parts.join('　'));
  if (!WANTQ) console.error('（加 --quotes 逐字核对引文）');
  if (!KEEP && FILTERED) console.error(`（取材范围外 ${FILTERED} 行的引用仍按原文核对，未计入异常）`);
}
else console.error('未知子命令：' + cmd);
