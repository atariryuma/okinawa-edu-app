#!/usr/bin/env node
/* ============================================================================
 *  沖縄 教育法規ナビ — 依存ゼロのロジックテスト（`node test.js`）
 * ----------------------------------------------------------------------------
 *  方針：抽出コピーではなく index.html の「実コードそのもの」を軽量DOMスタブ上で
 *  評価し、純粋ロジック関数を検証する（テストと本体がズレない）。ビルド・npm不要。
 *  過去に起きた実バグ（データ破壊・XSS・SRS逆行 等）を回帰テストとして固定する。
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');

// ---- index.html からインラインのアプリJSを取り出す（GSIの外部scriptは除外） ----
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const appJs = (() => {
  const lines = html.split('\n');
  let inScript = false, out = [];
  for (const ln of lines) {
    if (/<script src="https:\/\/accounts/.test(ln)) continue;       // GSI外部script
    if (/<script>/.test(ln)) { inScript = true; continue; }
    if (/<\/script>/.test(ln)) { inScript = false; continue; }
    if (inScript) out.push(ln);
  }
  return out.join('\n');
})();
if (!appJs.trim()) { // 抽出が空＝<script>タグの形が変わった（属性付与・同一行化など）。原因不明のTypeErrorで落ちる前に明示する
  console.error('✗ index.html からアプリJSを抽出できませんでした（<script> 開始タグが属性なし・単独行である前提が崩れています）');
  process.exit(1);
}

// ---- 軽量DOMスタブ：任意のプロパティ/メソッド/呼び出しに耐える deep no-op ----
function deepNoop() {
  const f = function () { return proxy; };
  const proxy = new Proxy(f, {
    get(t, p) {
      if (p === 'style' || p === 'dataset') return {};
      if (p === 'classList') return { add(){}, remove(){}, toggle(){}, contains(){ return false; } };
      if (p === 'length') return 0;
      if (p === 'innerHTML' || p === 'textContent' || p === 'value' || p === 'href' || p === 'className') return '';
      if (p === 'hidden' || p === 'disabled' || p === 'checked') return false;
      if (p === Symbol.iterator) return function* () {};
      if (p in t) return t[p];
      return proxy;                 // それ以外は自分を返す（連鎖呼び出しに耐える）
    },
    set() { return true; },
    apply() { return proxy; },
  });
  return proxy;
}
const docStub = deepNoop();
const memStore = {};
const localStorageStub = {
  getItem: k => (k in memStore ? memStore[k] : null),
  setItem: (k, v) => { memStore[k] = String(v); },
  removeItem: k => { delete memStore[k]; },
};
const windowStub = { addEventListener(){}, removeEventListener(){}, scrollTo(){}, matchMedia: () => ({ matches:false, addEventListener(){}, addListener(){} }) };
const navigatorStub = { platform:'Test', maxTouchPoints:0, userAgent:'node', vibrate(){} };
const locationStub = { href:'http://localhost/', reload(){}, origin:'http://localhost' };
let fetchImpl = () => Promise.resolve({ ok:true, json:()=>Promise.resolve([]), text:()=>Promise.resolve('[]') }); // 同期のテストで差し替える
const fetchStub = (...a) => fetchImpl(...a);

// ---- 実コードを評価し、テスト対象の関数とstoreアクセサを取り出す ----
const EXPORTS = [
  'review','mergeStore','sanitizeImport','sanitizeCard','validQuestion','srcLink','clampIvl','boxFromIvl',
  'stateOf','isDue','isWeak','isMastered','getCard','dueList','bucketShuffle','dailyCount',
  'bmKey','isBM','toggleBM','bmCount','pushRecent','lastAct','ymdNum','esc','shuffle','orderShuffle',
  'examDaysLeft','todayISO','norm','pruneDailyDone','filterNetErr','saveGTok','loadGTok','clearGTok','load',
  'touchStreak','rebuildQuestions','elogMailUrl','markEdit','restoreBackup','cloudSync',
];
const exposeSrc = '\n;return {' +
  EXPORTS.map(n => `${n}:(typeof ${n}!=='undefined'?${n}:undefined)`).join(',') +
  `,__setStore:(s)=>{store=s},__getStore:()=>store,__setQuestions:(q)=>{QUESTIONS=q},__getQuestions:()=>QUESTIONS,__setBase:(q)=>{BASE_QUESTIONS=q},__setCommunity:(q)=>{COMMUNITY_QUESTIONS=q},__setToken:(t)=>{accessToken=t}};`;

let APP;
try {
  const factory = new Function(
    'window','document','localStorage','navigator','location','matchMedia','fetch',
    appJs + exposeSrc
  );
  APP = factory(windowStub, docStub, localStorageStub, navigatorStub, locationStub, windowStub.matchMedia, fetchStub);
} catch (e) {
  console.error('✗ アプリJSの評価に失敗:', e && e.stack || e);
  process.exit(1);
}

// ---- 極小テストランナー ----
let pass = 0, fail = 0; const fails = [];
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function ok(name, cond) { if (cond) { pass++; } else { fail++; fails.push(name); console.log('  ✗ ' + name); } }
function section(t) { console.log('\n— ' + t + ' —'); }
function freshStore(over) {
  const s = { cards:{}, streak:0, lastDate:null, theme:'light', examDate:null, examDateT:0,
    userQuestions:[], totalAnswered:0, totalCorrect:0, dailyDone:{}, session:null,
    bookmarks:[], recent:[], ronbunDrafts:{} };
  Object.assign(s, over||{}); APP.__setStore(s); return s;
}

// =========================== validQuestion ===========================
section('validQuestion: 5形式の受理/拒否');
ok('qa 正常', APP.validQuestion({id:'q1',type:'qa',q:'a',a:'b'}) === true);
ok('mc 正常', APP.validQuestion({id:'q1',type:'mc',q:'a',choices:['x','y'],ans:1}) === true);
ok('mc ans範囲外を拒否', APP.validQuestion({id:'q1',type:'mc',q:'a',choices:['x','y'],ans:5}) === false);
ok('mc 7択を拒否', APP.validQuestion({id:'q1',type:'mc',q:'a',choices:['a','b','c','d','e','f','g'],ans:0}) === false);
ok('cloze 空欄ありを受理', APP.validQuestion({id:'q1',type:'cloze',parts:['x',{b:'y'}]}) === true);
ok('cloze 空欄なしを拒否', APP.validQuestion({id:'q1',type:'cloze',parts:['x','y']}) === false);
ok('cloze null part を拒否（renderCloze クラッシュ防止）', APP.validQuestion({id:'q1',type:'cloze',parts:[null,{b:'y'}]}) === false);
ok('cloze 不正object part を拒否', APP.validQuestion({id:'q1',type:'cloze',parts:[{b:''},{b:'y'}]}) === false);
ok('cloze 配列 part を拒否', APP.validQuestion({id:'q1',type:'cloze',parts:[['x'],{b:'y'}]}) === false);
ok('cloze 数値 part を拒否', APP.validQuestion({id:'q1',type:'cloze',parts:[5,{b:'y'}]}) === false);
ok('order items<2を拒否', APP.validQuestion({id:'q1',type:'order',q:'a',items:['x']}) === false);
ok('match pair形不正を拒否', APP.validQuestion({id:'q1',type:'match',q:'a',pairs:[['x']]}) === false);
ok('id無しを拒否', APP.validQuestion({type:'qa',q:'a',a:'b'}) === false);
ok('id形式違反を拒否', APP.validQuestion({id:'a b!<x>',type:'qa',q:'a',a:'b'}) === false);
ok('未知typeを拒否', APP.validQuestion({id:'q1',type:'evil',q:'a'}) === false);

// =========================== load: 改竄/非配列フィールドの正規化（起動クラッシュ防止） ===========================
section('load: 改竄localStorageでも安全な形に正規化');
if (APP.load) {
  memStore['okinawa_edu_app_v3'] = JSON.stringify({ userQuestions:{}, dailyDone:[1,2], bookmarks:'x', recent:5, cards:[] });
  const s = APP.load();
  ok('userQuestions 非配列→[]（rebuildQuestionsのspread落ち防止）', Array.isArray(s.userQuestions) && s.userQuestions.length===0);
  ok('dailyDone 配列→{}', s.dailyDone && typeof s.dailyDone==='object' && !Array.isArray(s.dailyDone));
  ok('bookmarks 非配列→[]', Array.isArray(s.bookmarks) && s.bookmarks.length===0);
  ok('recent 非配列→[]', Array.isArray(s.recent) && s.recent.length===0);
  ok('cards 配列→{}', s.cards && typeof s.cards==='object' && !Array.isArray(s.cards));
  delete memStore['okinawa_edu_app_v3'];
} else { ok('load 露出（スキップ可）', true); }

// =========================== norm（検索の表記ゆれ吸収）===========================
section('norm: カタ→ひら・全半角NFKC・小文字を同一視');
ok('カタカナ＝ひらがな', APP.norm('イジメ') === APP.norm('いじめ'));
ok('全角英数＝半角', APP.norm('ＧＩＧＡ') === APP.norm('giga'));
ok('大文字＝小文字', APP.norm('SNS') === APP.norm('sns'));
ok('混在も一致', APP.norm('コウチョウ') === APP.norm('こうちょう'));

// =========================== pruneDailyDone ===========================
section('pruneDailyDone: 140件以下はそのまま・超過で古い日を剪定');
{
  const small={'2026-6-1':3,'2026-6-2':5}; ok('小さいデータは不変', APP.pruneDailyDone(small)===small);
  const big={}; for(let i=0;i<200;i++){big['2020-1-'+(i+1)]=1;} big['2026-6-7']=9;
  const pruned=APP.pruneDailyDone(big); ok('超過で剪定される', Object.keys(pruned).length<Object.keys(big).length && pruned['2026-6-7']===9);
  ok('非オブジェクトは空に', JSON.stringify(APP.pruneDailyDone(null))==='{}');
}

// =========================== filterNetErr（通信起因の共有エラーを🐞ログから除外）===========================
section('filterNetErr: 通信失敗の共有エラーは除外・実バグは残す');
{
  const log=[
    {t:1,type:'community',msg:'共有問題の取得に失敗: Failed to fetch'},   // 除外
    {t:2,type:'community',msg:'共有問題の取得に失敗: HTTP 500'},           // 除外
    {t:3,type:'community',msg:'共有問題の応答が不正（HTTP200だがJSON解析失敗）'}, // 残す(実バグ手掛かり)
    {t:4,type:'runtime',msg:'TypeError: x is not a function'},             // 残す(別種)
    {t:5,type:'community',msg:'NetworkError when attempting to fetch'},    // 除外
  ];
  const out=APP.filterNetErr(log);
  ok('Failed to fetch を除外', !out.some(e=>/Failed to fetch/.test(e.msg)));
  ok('HTTP 5xx を除外', !out.some(e=>/HTTP 500/.test(e.msg)));
  ok('NetworkError を除外', !out.some(e=>/NetworkError/.test(e.msg)));
  ok('JSON解析失敗(実バグ)は残す', out.some(e=>/JSON解析失敗/.test(e.msg)));
  ok('community以外は残す', out.some(e=>e.type==='runtime'));
  ok('残ったのは2件', out.length===2);
  ok('非配列は空配列を返す', Array.isArray(APP.filterNetErr(null))&&APP.filterNetErr(null).length===0);
}
{
  // load（questions.json）：一時失敗は誤検知として掃除、キャッシュも無い真の失敗は残す
  const log=[
    {t:1,type:'load',msg:'questions.json 読み込み失敗: HTTP 503'},               // 旧版の一時失敗記録＝除外
    {t:2,type:'load',msg:'questions.json 読み込み失敗: Failed to fetch'},        // 一時失敗＝除外
    {t:3,type:'load',msg:'questions.json 読み込み失敗（キャッシュも無し）: HTTP 503'}, // 真の失敗＝残す
  ];
  const out=APP.filterNetErr(log);
  ok('load一時失敗(HTTP 503)を除外', !out.some(e=>e.t===1));
  ok('load一時失敗(Failed to fetch)を除外', !out.some(e=>e.t===2));
  ok('loadキャッシュも無し(真の失敗)は残す', out.some(e=>e.t===3));
  ok('残ったのは1件', out.length===1);
}

// =========================== アクセストークンの保存・再利用（リロードで再ログインを求めない）===========================
section('gTok: 期限内は再利用・期限切れ/壊れは破棄');
{
  APP.clearGTok();
  ok('未保存は null', APP.loadGTok()===null);
  APP.saveGTok('TOKEN_ABC', 3600);
  const o=APP.loadGTok();
  ok('保存→読み出しでトークン一致', o && o.t==='TOKEN_ABC');
  ok('期限はexpires_in(3600s)に概ね従う', o && o.e>Date.now()+3000000 && o.e<=Date.now()+3600000);
  APP.clearGTok();
  ok('clearGTok で破棄', APP.loadGTok()===null);
  // 期限切れは復帰させない（毎リロードの再ログインを防ぐ要）
  APP.saveGTok('TOKEN_OLD', -100);   // 既に過去
  ok('期限切れトークンは null（復帰しない）', APP.loadGTok()===null);
}

// =========================== srcLink ===========================
section('srcLink: 出典→公式ソース解決（アンカーは付けない）');
{
  const a = APP.srcLink('学校保健安全法第19条');
  ok('法令→e-Gov', a && /laws\.e-gov\.go\.jp\/law\//.test(a.u) && !/#/.test(a.u));
  ok('ラベル=条文を読む', a && a.t.indexOf('条文') >= 0);
  const d = APP.srcLink('生徒指導提要');
  ok('資料→DOC', d && /mext\.go\.jp/.test(d.u));
  ok('未知出典→null(検索フォールバック)', APP.srcLink('俺の自作メモ') === null);
}

// =========================== SRS: review ===========================
section('SRS review: 失敗で全消去しない・成功で間隔拡大・試験日キャップ');
{
  freshStore();
  APP.review('c1', true);  let c = APP.getCard ? APP.getCard('c1') : APP.__getStore().cards.c1;
  c = APP.__getStore().cards.c1;
  ok('初回正解 ivl=1', c.ivl === 1);
  APP.review('c1', true); c = APP.__getStore().cards.c1;
  ok('2回目正解 ivl=3', c.ivl === 3);
  const ivlBefore = c.ivl;
  APP.review('c1', false); c = APP.__getStore().cards.c1;
  ok('失敗でも pli退避（全消去しない）', typeof c.pli === 'number' && c.pli > 0);
  ok('失敗で当日再出題 ivl=0', c.ivl === 0);
  ok('失敗で ef 減点', c.ef < 2.5);
  ok('失敗で box<=2（弱点へ）', c.box <= 2);
  // 試験日キャップ
  freshStore({ examDate: new Date(Date.now()+3*86400000).toISOString().slice(0,10), examDateT: Date.now() });
  for (let i=0;i<8;i++) APP.review('c2', true);
  const due = APP.__getStore().cards.c2.due;
  ok('試験日が近いと間隔が残日数を越えない', (due - Date.now())/86400000 <= 4);
}
section('SRS review: grade=easy(楽勝)は間隔をより伸ばす（後方互換）');
{
  freshStore(); APP.review('g', true); APP.review('g', true);                 // good 2回 → ivl=3
  const ivlGood = APP.__getStore().cards.g.ivl, efGood = APP.__getStore().cards.g.ef;
  freshStore(); APP.review('e', true); APP.review('e', true, 'easy');         // 2回目を easy
  const ivlEasy = APP.__getStore().cards.e.ivl, efEasy = APP.__getStore().cards.e.ef;
  ok('easy は間隔がより長い', ivlEasy > ivlGood);
  ok('easy は ease をより上げる', efEasy > efGood);
  freshStore(); let crashed=false; try{ APP.review('x', true); }catch(e){ crashed=true; } // grade無し＝従来挙動
  ok('grade未指定でも動く（後方互換）', !crashed && APP.__getStore().cards.x.ivl===1);
}
section('SRS review: 回帰=hist欠落カードでも採点が落ちない');
{
  freshStore({ cards: { bad: { box:2, reps:1, due:0 } } });  // hist無し
  let crashed = false; try { APP.review('bad', true); } catch(e){ crashed = true; }
  ok('hist欠落でクラッシュしない', !crashed && Array.isArray(APP.__getStore().cards.bad.hist));
}

// =========================== mergeStore ===========================
section('mergeStore: 同期マージの安全性');
{
  // hist非配列でも例外を出さない
  let crashed=false, r;
  try { r = APP.mergeStore({cards:{q1:{hist:5,reps:1}},bookmarks:[],recent:[]},{cards:{q1:{hist:[{t:1,ok:true}],reps:2}},bookmarks:[],recent:[]}); } catch(e){ crashed=true; }
  ok('hist非配列で落ちない', !crashed && Array.isArray(r.cards.q1.hist));
  // 未来tsに乗っ取られない
  ok('lastAct: 未来tsを無視', APP.lastAct({hist:[{t:Date.now()+1e11,ok:false}]}) === 0);
  // userQuestions は mtime勝者
  const r2 = APP.mergeStore(
    {cards:{},userQuestions:[{id:'u1',type:'qa',q:'新',a:'x',mtime:200}],bookmarks:[],recent:[]},
    {cards:{},userQuestions:[{id:'u1',type:'qa',q:'旧',a:'x',mtime:100}],bookmarks:[],recent:[]});
  ok('自作問題は mtime新しい方が勝つ', r2.userQuestions.length===1 && r2.userQuestions[0].q==='新');
  // bookmarks 和集合 / recent 壊れ要素除外
  const r3 = APP.mergeStore(
    {cards:{},bookmarks:['q:a','q:b'],recent:[null,{t:'ref',id:'r1',ts:2}]},
    {cards:{},bookmarks:['q:b','q:c'],recent:[{t:'ref',id:'r1',ts:5}]});
  ok('bookmarks 和集合', eq([...r3.bookmarks].sort(), ['q:a','q:b','q:c']));
  ok('recent: null除外＋重複排除', r3.recent.length===1 && r3.recent[0].id==='r1');
  // 論文セルフチェックは深いOR、設定はlastDate勝者を採用
  const r4 = APP.mergeStore(
    {cards:{},lastDate:'2026-1-1',ronbunChecks:{t1:{0:true}},dailyGoal:10,bookmarks:[],recent:[]},
    {cards:{},lastDate:'2026-2-1',ronbunChecks:{t1:{1:true},t2:{0:true}},dailyGoal:20,bookmarks:[],recent:[]});
  ok('ronbunChecks 深いOR', r4.ronbunChecks.t1[0]===true && r4.ronbunChecks.t1[1]===true && r4.ronbunChecks.t2[0]===true);
  ok('dailyGoal は新しい端末(lastDate勝者)', r4.dailyGoal===20);
  // 破損したcloudカード(ivl/ef/due/box が NaN/文字列)を採用しても数値は有限に浄化される（NaN dueでの静かな死蔵を防ぐ）
  const rc = APP.mergeStore(
    {cards:{},bookmarks:[],recent:[]},
    {cards:{q9:{box:'evil',reps:'x',due:'NaN',ivl:'bad',ef:NaN,hist:[{t:1,ok:true}]}},bookmarks:[],recent:[]});
  const c9 = rc.cards.q9;
  ok('mergeStore: 破損カードの ivl を有限化(0..180)', Number.isFinite(c9.ivl) && c9.ivl>=0 && c9.ivl<=180);
  ok('mergeStore: 破損カードの ef を有限化', Number.isFinite(c9.ef));
  ok('mergeStore: 破損カードの due を有限化', Number.isFinite(c9.due));
  ok('mergeStore: 破損カードの box を1..5に', c9.box>=1 && c9.box<=5);
  // 両側に存在する場合も採用カードは浄化される
  const rc2 = APP.mergeStore(
    {cards:{q9:{box:2,reps:1,due:0,ivl:1,ef:2.5,hist:[{t:1,ok:true}]}},bookmarks:[],recent:[]},
    {cards:{q9:{box:3,reps:2,due:5,ivl:'x',ef:NaN,hist:[{t:9,ok:true}]}},bookmarks:[],recent:[]});
  ok('mergeStore: 両側ありでも勝者カードを浄化', Number.isFinite(rc2.cards.q9.ivl) && Number.isFinite(rc2.cards.q9.ef));
  // 浄化済みの破損カードを review しても NaN due を生まない（dueListから静かに消えない）
  freshStore({cards:{q9:c9}});
  APP.review('q9', true);
  const c9r = APP.__getStore().cards.q9;
  ok('review後も due が有限（NaN死蔵しない）', Number.isFinite(c9r.due) && c9r.due>0);
  ok('review後も ivl が有限', Number.isFinite(c9r.ivl));
}

// =========================== sanitizeImport ===========================
section('sanitizeImport: 不正/改竄バックアップの浄化');
{
  // examDate XSS を弾く
  ok('examDate XSSを破棄', APP.sanitizeImport({cards:{},examDate:'" onfocus=alert(1) autofocus x="'}).examDate === undefined);
  ok('正常examDateは通す', APP.sanitizeImport({cards:{},examDate:'2026-06-07'}).examDate === '2026-06-07');
  // 累積統計は履歴から再計算（巨大値を信用しない）
  const cl = APP.sanitizeImport({cards:{q1:{hist:[{t:1,ok:true},{t:2,ok:false}]}},totalAnswered:999999,totalCorrect:777});
  ok('totalAnswered は履歴から再計算', cl.totalAnswered===2 && cl.totalCorrect===1);
  // garbageカードの数値を健全化
  const g = APP.sanitizeImport({cards:{q1:{box:'evil',due:'NaN',ivl:-9999,ef:99,hist:[{t:1,ok:true}]}}}).cards.q1;
  ok('garbage card: box 1..5', g.box>=1 && g.box<=5);
  ok('garbage card: due 有限', Number.isFinite(g.due));
  ok('garbage card: ef 範囲内', g.ef<=2.7 && g.ef>=1.3);
  // userQuestions に mtime 補完
  const u = APP.sanitizeImport({cards:{},userQuestions:[{id:'u1',type:'qa',q:'a',a:'b',src:'x'}]});
  ok('import userQuestions に mtime 補完', typeof u.userQuestions[0].mtime === 'number');
  // 未来ts履歴を除去
  const fut = APP.sanitizeImport({cards:{q1:{hist:[{t:Date.now()+1e11,ok:true},{t:1,ok:true}]}}}).cards.q1;
  ok('未来ts履歴を除去', fut.hist.length===1);
}

// =========================== 付箋 / デイリー ===========================
section('付箋: トグルと実在カウント');
{
  freshStore();
  APP.__setQuestions([{id:'q1',type:'qa',q:'a',a:'b'},{id:'q2',type:'qa',q:'a',a:'b'}]);
  ok('isBM 初期false', APP.isBM('q','q1') === false);
  APP.toggleBM('q','q1');
  ok('toggleで付箋ON', APP.isBM('q','q1') === true);
  APP.__getStore().bookmarks.push('q:nonexistent'); // 孤児
  ok('bmCount は実在問題のみ計数', APP.bmCount('q') === 1);
}
section('デイリー: bucketShuffle はバケット間のdue昇順を保つ');
{
  freshStore({ cards: {
    a:{due:0*86400000+10,hist:[],box:2}, b:{due:0*86400000+20,hist:[],box:2}, // 同じ日バケット
    c:{due:5*86400000,hist:[],box:2},                                          // 後の日
  }});
  APP.__setQuestions([{id:'a',type:'qa',q:'',a:''},{id:'b',type:'qa',q:'',a:''},{id:'c',type:'qa',q:'',a:''}]);
  const order = APP.bucketShuffle([{id:'a'},{id:'b'},{id:'c'}].map(x=>({id:x.id})));
  ok('cは必ず最後（後の日バケット）', order[order.length-1].id === 'c');
}

// =========================== 同期: ロストアップデート回帰（_doSync の再マージ前提） ===========================
section('mergeStore: driveSave中に進んだローカルが、古いマージ結果に巻き戻らない');
{
  // cloudSync の流れ：merged=merge(store,cloud) → driveSave(merged)（数秒）→ store=merge(store,merged)。
  // この最後の再マージで「driveSave中の解答」が勝つこと（旧実装 store=merged だと消えていた）。
  const t0=Date.now()-60000, t1=Date.now()-1000;
  const snapshot={cards:{q1:{box:2,reps:1,due:t0+86400000,ivl:1,ef:2.5,hist:[{t:t0,ok:true}]}},bookmarks:[],recent:[],totalAnswered:1,totalCorrect:1,session:null};
  const localNow={cards:{q1:{box:3,reps:2,due:t1+3*86400000,ivl:3,ef:2.53,hist:[{t:t0,ok:true},{t:t1,ok:true}]}},bookmarks:[],recent:[],totalAnswered:2,totalCorrect:2,session:{mode:'daily',ids:['q1'],idx:1}};
  const r=APP.mergeStore(localNow,snapshot);
  ok('driveSave中の解答（新しいhist）が残る', r.cards.q1.hist.length===2 && r.cards.q1.reps===2);
  ok('スケジュールもローカルの進んだ方', r.cards.q1.ivl===3);
  ok('進行中の session が消えない', r.session && r.session.idx===1);
  ok('統計も巻き戻らない', r.totalAnswered===2);
}

// =========================== 同期: クラウド改竄フィールドの型検証（描画XSS回帰防止） ===========================
section('mergeStore: streak/dailyGoal/userQuestions の改竄cloudを通さない');
{
  const a={cards:{},bookmarks:[],recent:[],streak:3,lastDate:'2026-6-9',dailyGoal:10};
  const evil={cards:{},bookmarks:[],recent:[],streak:'<img src=x onerror=alert(1)>',lastDate:'2099-1-1',dailyGoal:'<svg onload=alert(1)>',
    userQuestions:[{id:'bad1',type:'mc',q:'x'},{id:'ok1',type:'qa',q:'a',a:'b',mtime:1}]};
  const r=APP.mergeStore(a,evil);
  ok('streak: 文字列(改竄)は数値0へ（innerHTML到達を遮断）', r.streak===0);
  ok('dailyGoal: 文字列(改竄)は採用しない', r.dailyGoal===10);
  ok('userQuestions: 型不正は除外・正常は採用', r.userQuestions.length===1 && r.userQuestions[0].id==='ok1');
  const r2=APP.mergeStore(a,{cards:{},bookmarks:[],recent:[],streak:99,lastDate:'2099-1-1'});
  ok('streak: 正常な数値は従来どおり採用', r2.streak===99);
}

// =========================== 同期: due の未来キャップ（時計ズレ端末の死蔵防止） ===========================
section('sanitizeCard/mergeStore: 異常に未来の due はキャップされる');
{
  const far=Date.now()+10*365*86400000; // 10年後
  const r=APP.mergeStore({cards:{},bookmarks:[],recent:[]},{cards:{qz:{box:3,reps:2,due:far,ivl:30,ef:2.5,hist:[{t:Date.now()-1000,ok:true}]}},bookmarks:[],recent:[]});
  ok('due は最長間隔+1日以内にキャップ', r.cards.qz.due<=Date.now()+181*86400000);
}

// =========================== undo: 取り消しが同期に負けない（ut/undone） ===========================
section('mergeStore: undo済みの誤答はクラウドから復活しない');
{
  const tA=Date.now()-100000, tBad=Date.now()-50000;
  // ローカル＝undo済み（hist から tBad を除去・undone に記録・ut で勝者化）
  const local={cards:{q1:{box:3,reps:2,due:Date.now()+3*86400000,ivl:3,ef:2.5,hist:[{t:tA,ok:true}],undone:[tBad],ut:Date.now()-1000}},bookmarks:[],recent:[]};
  // クラウド＝undo前に push 済み（誤答 tBad が残っている）
  const cloud={cards:{q1:{box:1,reps:0,due:tBad,ivl:0,ef:2.3,hist:[{t:tA,ok:true},{t:tBad,ok:false}]}},bookmarks:[],recent:[]};
  const r=APP.mergeStore(local,cloud);
  ok('undo済みの誤答histは和集合に復活しない', !r.cards.q1.hist.some(h=>h.t===tBad));
  ok('スケジュールはundo後のローカルが勝つ(ut)', r.cards.q1.ivl===3 && r.cards.q1.reps===2);
  ok('undone がマージ後も保持される（後続マージでも効く）', Array.isArray(r.cards.q1.undone) && r.cards.q1.undone.indexOf(tBad)>=0);
  ok('lastAct: ut を考慮する', APP.lastAct({hist:[{t:tA,ok:true}],ut:tA+5000})===tA+5000);
}

// =========================== リセットのトゥームストーン（他端末からの全復活防止） ===========================
section('mergeStore: resetT より古い学習記録は復活しない');
{
  const old=Date.now()-10*86400000, rT=Date.now()-1000, fresh=Date.now()-500;
  const wiped={cards:{},bookmarks:[],recent:[],streak:0,lastDate:null,totalAnswered:0,totalCorrect:0,dailyDone:{},resetT:rT};
  const other={cards:{q1:{box:4,reps:5,due:old+86400000,ivl:16,ef:2.6,hist:[{t:old,ok:true}]}},bookmarks:[],recent:[],streak:9,lastDate:'2026-6-1',totalAnswered:50,totalCorrect:40,dailyDone:{'2026-6-1':9}};
  const r=APP.mergeStore(wiped,other);
  ok('リセット前のカードは復活しない', !r.cards.q1);
  ok('累積統計も復活しない（生存カードから再計算）', r.totalAnswered===0 && r.totalCorrect===0);
  ok('streak も復活しない', r.streak===0);
  ok('dailyDone も復活しない', Object.keys(r.dailyDone).length===0);
  ok('resetT はマージ後も伝播する', r.resetT===rT);
  // リセット後に解いたカードは生き残る
  const after={cards:{q2:{box:2,reps:1,due:fresh+86400000,ivl:1,ef:2.5,hist:[{t:fresh,ok:true}]}},bookmarks:[],recent:[]};
  const r2=APP.mergeStore(wiped,after);
  ok('リセット後の学習は維持される', !!r2.cards.q2);
  // sanitizeImport も resetT を引き継ぐ（未来tsは拒否）
  ok('sanitizeImport: resetT 引き継ぎ', APP.sanitizeImport({cards:{},resetT:rT}).resetT===rT);
  ok('sanitizeImport: 未来の resetT は拒否（恒久ロック防止）', APP.sanitizeImport({cards:{},resetT:Date.now()+10*86400000}).resetT===undefined);
}
section('mergeStore: resetT は恒久フラグでない（5巡目#中-1/中-2/低-3/低-5 回帰）');
{
  const rT=Date.now()-100000;
  // #中-1: 両端末が同じ resetT を持てば通常マージ（単調増加）に戻る＝hist30件キャップ越しに累積が縮まない
  const big=Array.from({length:40},(_,i)=>({t:rT+1000+i,ok:true}));   // 40件（30キャップ超）
  const A={cards:{c1:{box:3,reps:5,due:Date.now(),ivl:3,ef:2.5,hist:big.slice()}},bookmarks:[],recent:[],totalAnswered:40,totalCorrect:40,resetT:rT};
  const B={cards:{c1:{box:3,reps:5,due:Date.now(),ivl:3,ef:2.5,hist:big.slice()}},bookmarks:[],recent:[],totalAnswered:40,totalCorrect:40,resetT:rT};
  const r=APP.mergeStore(A,B);
  ok('合意後(同resetT)は累積が30件キャップに縮まない', r.totalAnswered===40);
  // #低-3: クラウド由来の未来 resetT はクランプされ、リセット後の学習を消さない
  const futureCloud={cards:{},bookmarks:[],recent:[],resetT:Date.now()+30*86400000};
  const local={cards:{q9:{box:2,reps:1,due:Date.now(),ivl:1,ef:2.5,hist:[{t:Date.now()-500,ok:true}]}},bookmarks:[],recent:[]};
  const rf=APP.mergeStore(local,futureCloud);
  ok('未来resetTでも現在学習中のカードは消えない（恒久ワイプ防止）', !!rf.cards.q9);
  ok('未来resetTは採用されない（無効化）', !rf.resetT);
  // #中-2: 同日リセット（rT=今日の途中）でクラウドの当日 streak/dailyDone が復活しない
  const todayStrLocal=()=>{const d=new Date();return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();};
  const today=todayStrLocal();
  const wiped={cards:{},bookmarks:[],recent:[],streak:0,lastDate:null,dailyDone:{},totalAnswered:0,totalCorrect:0,resetT:Date.now()-1000};
  const cloudSameDay={cards:{cx:{box:3,reps:2,due:Date.now(),ivl:3,ef:2.5,hist:[{t:Date.now()-3600000,ok:true}]}},bookmarks:[],recent:[],streak:7,lastDate:today,dailyDone:{[today]:7}};
  const rs=APP.mergeStore(wiped,cloudSameDay);
  ok('同日リセットで streak が復活しない', rs.streak===0);
  ok('同日リセットで当日 dailyDone が復活しない', !rs.dailyDone[today]);
  ok('同日リセットでリセット前カードも消える', !rs.cards.cx);
  // #低-5: リセット後に再学習したカードに、リセット前の履歴が和集合で混入しない
  const localPost={cards:{cy:{box:2,reps:1,due:Date.now(),ivl:1,ef:2.5,hist:[{t:rT+5000,ok:true}]}},bookmarks:[],recent:[],resetT:rT};
  const cloudOld={cards:{cy:{box:4,reps:9,due:Date.now(),ivl:16,ef:2.6,hist:[{t:rT-99999,ok:true},{t:rT-88888,ok:false},{t:rT+5000,ok:true}]}},bookmarks:[],recent:[]};
  const r5=APP.mergeStore(localPost,cloudOld);
  ok('リセット後カードの履歴はリセット以前を含まない', r5.cards.cy.hist.every(h=>h.t>rT));
}
section('mergeStore: undo初回スタブが未pullクラウドの既習カードを新規化しない（5巡目#低-4 回帰）');
{
  const tOld=Date.now()-100000, tBad=Date.now()-1000;
  // 端末B: 初回回答→undoのスタブ（実効hist空・undoneにtBad・ut最新）
  const stub={cards:{z1:{box:1,reps:0,fails:0,due:0,ivl:0,ef:2.5,hist:[],undone:[tBad],ut:Date.now()}},bookmarks:[],recent:[]};
  // クラウド: 既に box4 まで育った同カード
  const cloud={cards:{z1:{box:4,reps:6,due:Date.now()+10*86400000,ivl:16,ef:2.6,hist:[{t:tOld,ok:true}]}},bookmarks:[],recent:[]};
  const r=APP.mergeStore(stub,cloud);
  ok('スケジュールは既習カード由来（box1に巻き戻らない）', r.cards.z1.box>=4 && r.cards.z1.reps>=6 && r.cards.z1.ivl>=16);
  ok('undo時刻(ut)とundoneは維持される', r.cards.z1.ut>0 && r.cards.z1.undone.indexOf(tBad)>=0);
}

// =========================== 投票/通報済み表示の永続化（communityVoted/Reported） ===========================
section('mergeStore/sanitizeImport: 投票・通報済みidは和集合で同期され型不正は除外');
{
  const r=APP.mergeStore(
    {cards:{},bookmarks:[],recent:[],communityVoted:['a','b'],communityReported:['x']},
    {cards:{},bookmarks:[],recent:[],communityVoted:['b','c',123,null],communityReported:'broken'});
  ok('communityVoted は和集合（重複なし・非文字列除外）', eq([...r.communityVoted].sort(),['a','b','c']));
  ok('communityReported は片側破損でも残る', eq(r.communityReported,['x']));
  const s=APP.sanitizeImport({cards:{},communityVoted:['v1',5,'v2'],communityReported:{evil:1}});
  ok('sanitizeImport: voted 文字列のみ通す', eq(s.communityVoted,['v1','v2']));
  ok('sanitizeImport: reported 非配列は捨てる', s.communityReported===undefined);
  if(APP.load){
    memStore['okinawa_edu_app_v3']=JSON.stringify({communityVoted:'x',communityReported:9});
    const ld=APP.load();
    ok('load: 非配列は[]に正規化（showQのindexOf保護）', Array.isArray(ld.communityVoted)&&Array.isArray(ld.communityReported));
    delete memStore['okinawa_edu_app_v3'];
  } else ok('load 露出（スキップ可）', true);
}

// =========================== elogMailUrl（📮メールで報告） ===========================
section('elogMailUrl: mailto生成・本文の切り詰め・壊れた入力耐性');
{
  const url=APP.elogMailUrl([{t:1717900000000,type:'error',msg:'TypeError: x is null'}]);
  ok('mailto:宛先から始まる', url.indexOf('mailto:ryuma.atari@gmail.com?')===0);
  ok('件名がエンコード済みで入る', url.includes('subject='+encodeURIComponent('【沖縄教育法規ナビ】不具合報告')));
  ok('本文にエラー内容が入る', decodeURIComponent(url.split('&body=')[1]).includes('TypeError: x is null'));
  const huge=Array.from({length:50},(_,i)=>({t:1717900000000,type:'error',msg:'M'.repeat(200)+i}));
  const big=APP.elogMailUrl(huge);
  ok('長大ログは切り詰め（mailto実用上限対策）', decodeURIComponent(big.split('&body=')[1]).length<2000 && decodeURIComponent(big.split('&body=')[1]).includes('省略'));
  ok('空/非配列でも落ちない', APP.elogMailUrl([]).indexOf('mailto:')===0 && APP.elogMailUrl(null).indexOf('mailto:')===0);
  ok('壊れたエントリ(null)でも落ちない', APP.elogMailUrl([null,{msg:'x'}]).indexOf('mailto:')===0);
}

// =========================== esc / validQuestion 予約名id ===========================
section('esc: XSS規約の要を直接検証');
ok('esc: 5種の危険文字を実体化', APP.esc(`<img src="x" onerror='a'>&`)==='&lt;img src=&quot;x&quot; onerror=&#39;a&#39;&gt;&amp;');
ok('esc: null/undefined は空文字', APP.esc(null)==='' && APP.esc(undefined)==='');
ok('esc: 数値も文字列化', APP.esc(42)==='42');
ok('validQuestion: __proto__ id を拒否', APP.validQuestion({id:'__proto__',type:'qa',q:'a',a:'b'})===false);
ok('validQuestion: constructor id を拒否', APP.validQuestion({id:'constructor',type:'qa',q:'a',a:'b'})===false);

// =========================== orderShuffle（恒等順列を出さない） ===========================
section('orderShuffle: 偶然「最初から正順」の出題をしない');
{
  let identity=false;
  for(let i=0;i<60;i++){const sh=APP.orderShuffle(['a','b','c']);if(sh.every((o,pos)=>o.i===pos))identity=true;}
  ok('items=3 を60回シャッフルして正順が一度も出ない', identity===false);
  const sh=APP.orderShuffle(['x','y','z']);
  ok('要素は欠落しない', eq([...sh.map(o=>o.i)].sort(), [0,1,2]) && eq([...sh.map(o=>o.t)].sort(), ['x','y','z']));
  ok('1要素は許容（無限ループしない）', APP.orderShuffle(['solo']).length===1);
}

// =========================== dueList / touchStreak / rebuildQuestions ===========================
section('dueList: 期日到来のみ・due昇順');
{
  freshStore({cards:{a:{due:Date.now()-2000,hist:[],box:2},b:{due:Date.now()-9000,hist:[],box:2},c:{due:Date.now()+86400000,hist:[],box:2}}});
  APP.__setQuestions([{id:'a',type:'qa',q:'',a:''},{id:'b',type:'qa',q:'',a:''},{id:'c',type:'qa',q:'',a:''},{id:'d',type:'qa',q:'',a:''}]);
  const dl=APP.dueList();
  ok('未来dueは含まない', !dl.some(q=>q.id==='c'));
  ok('未学習(new)は due 扱いで含む', dl.some(q=>q.id==='d'));
  ok('既習はdue昇順', dl.filter(q=>q.id==='a'||q.id==='b').map(q=>q.id).join('')==='ba');
}
section('touchStreak: 1日グレース（昨日/一昨日は継続・3日空きはリセット）');
{
  const ymd=ms=>{const d=new Date(ms);return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();};
  freshStore({streak:5,lastDate:ymd(Date.now()-86400000)}); APP.touchStreak();
  ok('昨日学習→継続+1', APP.__getStore().streak===6);
  freshStore({streak:5,lastDate:ymd(Date.now()-2*86400000)}); APP.touchStreak();
  ok('一昨日学習→グレースで継続+1', APP.__getStore().streak===6);
  freshStore({streak:5,lastDate:ymd(Date.now()-3*86400000)}); APP.touchStreak();
  ok('3日空き→1にリセット', APP.__getStore().streak===1);
  freshStore({streak:5,lastDate:null}); APP.touchStreak();
  ok('初学習→1', APP.__getStore().streak===1);
}
section('rebuildQuestions: 公式>共有>自作の優先・不正除外');
{
  freshStore({userQuestions:[{id:'q1',type:'qa',q:'自作の重複',a:'x'},{id:'u1',type:'qa',q:'自作',a:'x'},{id:'bad',type:'mc',q:'x'}]});
  APP.__setBase([{id:'q1',type:'qa',q:'公式',a:'x'}]);
  APP.__setCommunity([{id:'q1',type:'qa',q:'共有の重複',a:'x'},{id:'c1',type:'qa',q:'共有',a:'x'}]);
  APP.rebuildQuestions();
  const qs=APP.__getQuestions();
  ok('同idは公式が勝つ', qs.find(q=>q.id==='q1').q==='公式');
  ok('共有・自作の固有idは入る', !!qs.find(q=>q.id==='c1') && !!qs.find(q=>q.id==='u1'));
  ok('型不正の自作は除外', !qs.find(q=>q.id==='bad'));
  APP.__setBase([]);APP.__setCommunity([]);APP.rebuildQuestions(); // 後続テストへの汚染を防ぐ
}

// =========================== 外した・消したものが同期で戻らない ===========================
section('mergeStore: 外した付箋・消した問題・自己チェック・下書きが復活しない');
{
  const T=Date.now()-100000;
  const st=o=>Object.assign({cards:{},bookmarks:[],recent:[]},o);
  const uq=(id,mtime,q)=>({id,type:'qa',q:q||'問',a:'答',mtime});
  const both=(x,y,f)=>[APP.mergeStore(x,y),APP.mergeStore(y,x)].every(f); // どちらの端末から同期しても同じ結果
  ok('外した付箋は戻らない', both(st({edits:{'bm:q:a':T+1}}),st({bookmarks:['q:a','q:b'],edits:{'bm:q:a':T}}),m=>eq(m.bookmarks,['q:b'])));
  ok('時刻の無い旧データが相手でも、外した付箋は戻らない', both(st({edits:{'bm:q:a':T}}),st({bookmarks:['q:a']}),m=>eq(m.bookmarks,[])));
  ok('外した後に別の端末で付け直した付箋は残る', both(st({edits:{'bm:q:a':T}}),st({bookmarks:['q:a'],edits:{'bm:q:a':T+1}}),m=>eq(m.bookmarks,['q:a'])));
  ok('削除した自作問題は戻らない', both(st({userQuestions:[],edits:{'uq:u1':T}}),st({userQuestions:[uq('u1',T-5),uq('u2',T-5)]}),m=>eq(m.userQuestions.map(q=>q.id),['u2'])));
  ok('削除より後に編集した自作問題は残る', both(st({userQuestions:[],edits:{'uq:u1':T}}),st({userQuestions:[uq('u1',T+5)]}),m=>m.userQuestions.length===1));
  ok('外した自己チェックは戻らない（ほかは残る）', both(st({ronbunChecks:{t:{0:false,1:true}},edits:{'rc:0:t':T+1}}),st({ronbunChecks:{t:{0:true,2:true}},edits:{'rc:0:t':T}}),m=>!m.ronbunChecks.t[0]&&m.ronbunChecks.t[1]&&m.ronbunChecks.t[2]));
  ok('消去した下書きは戻らない', both(st({ronbunDrafts:{},edits:{'rd:t':T}}),st({ronbunDrafts:{t:'古い答案'},edits:{'rd:t':1}}),m=>!('t' in m.ronbunDrafts)));
  ok('消去の後に書いた下書きは残る', both(st({ronbunDrafts:{},edits:{'rd:t':T}}),st({ronbunDrafts:{t:'新しい答案'},edits:{'rd:t':T+1}}),m=>m.ronbunDrafts.t==='新しい答案'));
  ok('時刻の分からない下書きは消さない', both(st({ronbunDrafts:{},edits:{'rd:t':T}}),st({ronbunDrafts:{t:'旧版で書いた答案'}}),m=>m.ronbunDrafts.t==='旧版で書いた答案'));
  ok('未来の時刻（時計ズレ/改竄）は勝者にしない', both(st({edits:{'bm:q:a':Date.now()+30*86400000}}),st({bookmarks:['q:a'],edits:{'bm:q:a':T}}),m=>eq(m.bookmarks,['q:a'])));
  ok('壊れた edits でも落ちない', both(st({edits:'x'}),st({bookmarks:['q:a'],edits:{'bm:q:a':'<img>'}}),m=>eq(m.bookmarks,['q:a'])&&eq(m.edits,{})));
  // 画面の操作
  freshStore({bookmarks:['q:a']});APP.toggleBM('q','a');
  ok('付箋の付け外しで時刻を記録する', APP.__getStore().edits['bm:q:a']>0);
  // 控えからの復元は、後で消したものも戻す。その後の同期でも残る
  const cur=st({ronbunDrafts:{},userQuestions:[],edits:{'bm:q:a':T,'uq:u1':T,'rd:t':T}});
  const back=APP.restoreBackup(cur,APP.sanitizeImport({cards:{},bookmarks:['q:a'],userQuestions:[uq('u1',T-5)],ronbunDrafts:{t:'控えの答案'}}));
  ok('控えから復元すると、消したものも戻り、同期の後も残る', [back,APP.mergeStore(back,cur),APP.mergeStore(cur,back)].every(m=>eq(m.bookmarks,['q:a'])&&m.userQuestions.length===1&&m.ronbunDrafts.t==='控えの答案'));
  // 旧版の下書きに最古の時刻が付く
  memStore['okinawa_edu_app_v3']=JSON.stringify({ronbunDrafts:{t:'答案',u:''}});
  ok('load: 旧版の下書きに最古の時刻を付ける', eq(APP.load().edits,{'rd:t':1}));
  delete memStore['okinawa_edu_app_v3'];
}

(async()=>{
section('cloudSync: 成功/失敗を正しく返す・クラウドの古い付箋に戻されない');
{
  const res=(o,status)=>({ok:!status,status:status||200,json:()=>Promise.resolve(o)});
  let cloud={cards:{},bookmarks:['q:a','q:b'],recent:[]},down=false,saves=0;
  const normalFetch=fetchImpl;
  fetchImpl=(url,opts)=>{
    if(down)return Promise.resolve(res({},503));
    if(/upload/.test(url)){saves++;cloud=JSON.parse(opts.body.split('\r\n\r\n')[2].split('\r\n--')[0]);return Promise.resolve(res({}));}
    return Promise.resolve(res(/alt=media/.test(url)?JSON.parse(JSON.stringify(cloud)):{files:[{id:'f1',name:'progress.json'}]}));
  };
  APP.__setToken(null);
  ok('未ログインは false', await APP.cloudSync(true)===false);
  APP.__setToken('test');freshStore({bookmarks:['q:a','q:b']});
  APP.toggleBM('q','a');
  ok('同期できたら true', await APP.cloudSync(true)===true);
  ok('外した付箋が、手元にもクラウドにも残らない', eq(APP.__getStore().bookmarks,['q:b'])&&eq(cloud.bookmarks,['q:b']));
  saves=0;const p1=APP.cloudSync(true),p2=APP.cloudSync(true);
  ok('重なった同期は後追い1回にまとまり、結果を返す', (await p1)===true&&(await p2)===true&&saves===2);
  saves=0;let late;const p3=APP.cloudSync(true);p3.then(()=>{late=APP.cloudSync(true);}); // 終わった直後に来た要求
  for(let i=0;i<200&&!late;i++){await null;} await p3;await late;
  ok('終わり際に来た同期も取りこぼさない', saves===2);
  down=true;
  ok('通信に失敗したら false', await APP.cloudSync(true)===false);
  down=false;
  ok('失敗の後も、次の同期はできる', await APP.cloudSync(true)===true);
  APP.__setToken(null);fetchImpl=normalFetch;
}

// =========================== 結果 ===========================
console.log('\n========================================');
console.log(`  ${pass} passed, ${fail} failed`);
if (fail) { console.log('  失敗: ' + fails.join(' / ')); process.exit(1); }
console.log('  ✅ all green'); process.exit(0);
})();
