/**
 * マーケット記録 — Polymarket・マクロ・Hyperliquid・お金の流れ の記録と通知
 * ------------------------------------------------------------------
 * ・Polymarket の確率を1時間ごとに記録し、決着を毎日取り込む
 * ・急変の通知 (10分おき) と毎朝8時のまとめをメールで送る
 * ・マクロ指標・Hyperliquid・DefiLlama の数字を記録する
 * ・記録は Google ドライブの「ポリマーケット記録」フォルダに置く
 *
 * ■ セットアップ / 更新手順
 *  ・GitHub の main に gas/ の変更が入ると自動で反映される (docs/deploy.md)
 *  ・トリガーを登録し直す時だけ、関数「setup」を選び ▶ 実行
 *
 * ※ 以前の予定管理 (案件・Telegram・毎朝のメール・クエスト) は取り除いた。
 *    ドライブの「予定管理データ」フォルダの中身は消さずに残してあり、
 *    アプリの「旧データ (予定) をエクスポート」から読み出せる (読み出し専用)。
 */

/** このスクリプトの版数 (アプリ側で古いかどうか判定するのに使う) */
const GAS_VERSION = '2026.12.22';

// =====================================================================
//  合言葉 (API_SECRET) — URLを知っているだけではデータを読み書きできないようにする
//  ・未設定の間は誰でも使える
//  ・設定後は、GET の key / POST の JSON の key が一致した時だけ中身を返す
//  ・トリガーは doGet/doPost を通らないので影響しない
// =====================================================================

const SECRET_MIN = 12;

function apiSecret_() {
  return PropertiesService.getScriptProperties().getProperty('API_SECRET') || '';
}

/** 合言葉が一致するか (未設定なら常に true)。比べる時間で中身が推測されないよう全文字を比べる */
function authOk_(key) {
  const secret = apiSecret_();
  if (!secret) return true;
  const k = String(key == null ? '' : key);
  let diff = k.length ^ secret.length;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ (k.charCodeAt(i) || 0);
  return diff === 0;
}

/** 合言葉が違う時の応答。中身は返さない (自動公開の確認用に版数だけ返す) */
function authError_() {
  return json({
    ok: false, needKey: true, version: GAS_VERSION,
    error: '合言葉が違います。アプリの設定「☁️ サーバー」に合言葉を入れてください',
  });
}

// =====================================================================
//  ドライブの共通処理 / 旧データ (予定) の読み出し
//  旧データは「予定管理データ」フォルダの ALL.json / DELETED.json。読むだけで、書き換えない。
//  (ドライブへ移す前のまま止まっている場合に備えて、Script Properties の分割保存も読める)
// =====================================================================

/** ドライブの操作は一時的に失敗することがあるので、少し待って3回まで試す */
function driveRetry_(fn) {
  let err;
  for (let i = 0; i < 3; i++) {
    try { return fn(); } catch (e) { err = e; Utilities.sleep(500 * (i + 1)); }
  }
  throw err;
}

/** フォルダを1つ用意する (IDは Script Properties に控える。消されていたら作り直す) */
function driveFolder_(propKey, name) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(propKey);
  if (id) {
    try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {}
  }
  const f = DriveApp.createFolder(name);
  props.setProperty(propKey, f.getId());
  return f;
}

function legacyBlob_(key) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('STORE') === 'drive') {
    const id = props.getProperty('FILE_' + key);
    if (!id) return '';
    return driveRetry_(function () {
      const f = DriveApp.getFileById(id);
      return f.isTrashed() ? '' : f.getBlob().getDataAsString('UTF-8');
    });
  }
  const n = Number(props.getProperty(key + '_N') || 0);
  let out = '';
  for (let i = 0; i < n; i++) out += (props.getProperty(key + '_' + i) || '');
  return out;
}

/** 旧データ (予定) — アプリのエクスポート用。読めない時は例外 (空とみなさない) */
function legacyData_() {
  let projects = [], deleted = {};
  try { projects = JSON.parse(legacyBlob_('ALL') || '[]') || []; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  try { deleted = JSON.parse(legacyBlob_('DELETED') || '{}') || {}; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  return { projects: projects, deleted: deleted };
}

// =====================================================================
//  アプリとの通信
// =====================================================================

function doPost(e) {
  try {
    const raw = (e && e.parameter && e.parameter.payload)
      ? e.parameter.payload
      : (e && e.postData ? e.postData.contents : '{}');
    const data = JSON.parse(raw) || {};

    // --- 合言葉の確認 (未設定なら素通り) ---
    if (!authOk_(data.key != null ? data.key : (e && e.parameter && e.parameter.key))) return authError_();

    // --- Polymarket などの操作 (和訳・設定・ウォッチ) ---
    if (typeof data.action === 'string' && /^pm[A-Z]/.test(data.action)) return json(pmDoPost_(data));

    // --- 合言葉を設定・変更する (未設定の時は誰でも / 設定済みなら今の合言葉が必要: 上で確認済み) ---
    if (data.action === 'setSecret') {
      const nk = String(data.newKey || '').trim();
      if (nk.length < SECRET_MIN || nk.length > 200) {
        return json({ ok: false, error: '合言葉は' + SECRET_MIN + '〜200文字にしてください' });
      }
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try { PropertiesService.getScriptProperties().setProperty('API_SECRET', nk); }
      finally { try { lock.releaseLock(); } catch (x) {} }
      return json({ ok: true, secretSet: true });
    }

    // 予定の保存など、以前の操作は受け付けない (古い画面が開いたままの端末から届くことがある)
    return json({ ok: false, version: GAS_VERSION, error: '予定管理の機能は終了しました。アプリを開き直してください' });
  } catch (err) {
    return json({ ok: false, version: GAS_VERSION, error: String(err) });
  }
}

function doGet(e) {
  if (!authOk_(e && e.parameter ? e.parameter.key : '')) return authError_();
  try { return doGetInner_(e); }
  catch (err) { return json({ ok: false, version: GAS_VERSION, error: String(err) }); }   // ドライブが読めない時など
}

function doGetInner_(e) {
  const action = e && e.parameter ? e.parameter.action : '';
  if (action === 'report') {
    return json(Object.assign({ version: GAS_VERSION }, pmReport_({ days: e.parameter.days, parts: String(e.parameter.parts || '').split(',').filter(Boolean) })));
  }
  if (action === 'llamaFees') {
    return json(Object.assign({ version: GAS_VERSION }, llamaFeesHist_(e.parameter.slug)));
  }
  if (action === 'llama') {
    const d = llamaData_(e.parameter.force === '1');
    return json({ ok: !!(d && d.chains), version: GAS_VERSION, llama: d });
  }
  if (action === 'hl') {
    let snap = null, err = null;
    try { snap = hlSnapshot_(); } catch (x) { err = String(x); }
    return json({ ok: !!snap, version: GAS_VERSION, error: err, snap: snap, series: hlSeries_(Number(e.parameter.hours) || 192), watch: hlWatch_(), fixed: HL_COINS });
  }
  if (action === 'opt') {
    const od = optData_(e.parameter.force === '1');
    return json({ ok: true, version: GAS_VERSION, opt: od, hist: optHist_(120) });
  }
  if (action === 'llama2') {
    const more = llamaMore_(e.parameter.force === '1');
    const ok = llama2Has_(more);
    return json({ ok: ok, version: GAS_VERSION, error: ok ? null : 'DefiLlama から取得できませんでした (' + (more.errors || []).join('・') + ')', more: more, hist: llama2Hist_(120) });
  }
  if (action === 'us') {
    return json({ ok: true, version: GAS_VERSION, us: usData_(e.parameter.force === '1') });
  }
  if (action === 'hl2') {
    return json(hl2Get_(e.parameter.force === '1'));
  }
  if (action === 'weekly') return json(pmWeeklyGet_(e.parameter.date));
  if (action === 'cg') {
    let d = null, err = null;
    try { d = cgData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || CG_LAST_ERR, cg: d, hist: cgHist_(120) });
  }
  if (action === 'okx') {
    let d = null, err = null;
    try { d = okxData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || OKX_LAST_ERR, okx: d, hist: okxHist_(120), coins: OKX_COINS.map(function (c) { return c.c; }) });
  }
  if (action === 'cot') {
    let d = null, err = null;
    try { d = cotData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || COT_LAST_ERR, cot: d, contracts: COT_CONTRACTS.map(function (c) { return { code: c.code, g: c.g, size: c.size, n: c.n }; }) });
  }
  if (action === 'btcnet') {
    let d = null, err = null;
    try { d = btcnetData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    const off = bnSrvOff_(Date.now());
    return json({ ok: !!d, version: GAS_VERSION, error: err || BN_LAST_ERR, btcnet: d, hist: btcnetHist_(120), feeHi: ntf_().feeHi,
      srvOff: off ? { since: off, next: off + BN_PAUSE } : null, note: off ? BN_NOTE : null });
  }
  if (action === 'cm') {
    let d = null, err = null;
    try { d = cmData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || CM_LAST_ERR, cm: d });
  }
  if (action === 'l2') {
    let d = null, err = null;
    try { d = l2Data_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || L2_LAST_ERR, l2: d });
  }
  if (action === 'agent') {
    let d = null, err = null;
    try { d = agentData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || AG_LAST_ERR, agent: d, hist: agHist_(120) });
  }
  if (action === 'x402eco') {
    let d = null, err = null;
    try { d = x402EcoData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || X4_LAST_ERR, x402eco: d, hist: x4Hist_(120) });
  }
  if (action === 'snap') {
    let d = null, err = null;
    try { d = snapData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || SNAP_LAST_ERR, snap: d, spaces: snapSpaces_() });
  }
  if (action === 'sec') {
    let d = null, err = null;
    try { d = secData_(e.parameter.force === '1'); } catch (x) { err = String(x && x.message || x); }
    return json({ ok: !!d, version: GAS_VERSION, error: err || SEC_LAST_ERR, sec: d, ciks: secCiks_(), note: d ? d.note || null : null });
  }
  if (action === 'news') {
    const days = Math.max(1, Math.min(NEWS_LATEST_DAYS, Number(e.parameter.days) || 3));
    let d = null;
    try { d = JSON.parse(pmRead_('news-latest.json') || 'null'); } catch (x) {}
    return json({ ok: true, version: GAS_VERSION, ai: !!PropertiesService.getScriptProperties().getProperty('GEMINI_KEY'),
      news: { at: d ? d.at : null, items: newsList_(days * 24), errors: d && d.errors ? d.errors : [] },
      feeds: NEWS_FEEDS.map(function (f) { return { k: f.k, n: f.n, off: f.off }; }) });
  }
  if (action === 'fund') {
    const fdays = Math.max(1, Math.min(180, Number(e.parameter.days) || 60)), cut = Date.now() - fdays * FUND_DAY;
    const all = fundList_(Math.max(fdays, 30));
    return json({ ok: true, version: GAS_VERSION, ai: !!PropertiesService.getScriptProperties().getProperty('GEMINI_KEY'),
      fund: { at: Date.now(), list: all.filter(function (x) { return x.t >= cut; }).slice(0, 200), read: fundRead_(all) } });
  }
  if (action === 'health') {
    return json({ ok: true, version: GAS_VERSION, health: pmHealth_() });
  }
  if (action === 'compare') {
    const cmp = fedCompareLatest_(), c2 = cmp2Cache_();
    cmp.topics = c2 && c2.topics ? c2.topics : [];   // FOMC 以外の話題 (定期の取得 cmp2 が作ったものを読むだけ。ここでは取りに行かない)
    cmp.topicsAt = c2 ? c2.at : null;
    return json(Object.assign({ version: GAS_VERSION }, cmp));
  }
  if (action === 'macro') {
    const mac = macroData_(e.parameter.force === '1');
    try { mac.hl = hlSeries_(192); } catch (err) { mac.hl = null; }
    return json({ ok: true, version: GAS_VERSION, macro: mac });
  }
  if (action === 'load') {
    // 旧データ (予定) のエクスポート用
    const old = legacyData_();
    return json({ ok: true, version: GAS_VERSION, count: old.projects.length, projects: old.projects, deleted: old.deleted });
  }
  const base = { ok: true, version: GAS_VERSION };
  base.locked = !!apiSecret_();   // 合言葉を設定済みか (合言葉そのものは返さない)
  base.pm = pmStatus_();          // Polymarket の記録の状況
  base.pm.ai = pmAiStatus_();
  try { base.pm.health = pmHealth_(); } catch (x) { base.pm.health = null; }
  try { base.pm.mail = pmMailStatus_(); } catch (x) { base.pm.mail = null; }
  return json(base);
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// =====================================================================
//  初期設定 — トリガーを登録し直す時に実行する
// =====================================================================

/** 以前の予定管理で使っていたトリガー (残っていたら setup で止める) */
const OLD_TRIGGERS = ['sendDailyMail', 'pollTelegram', 'checkDeadlines', 'weeklyBackup'];

function setup() {
  const ours = OLD_TRIGGERS.concat(HEALTH_TRIGGERS);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (ours.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pmRecord').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('pmResolve')
    .timeBased().atHour(PM_RESOLVE_HOUR).everyDays(1).inTimezone('Asia/Tokyo').create();
  ScriptApp.newTrigger('pmAlert').timeBased().everyMinutes(PM_ALERT_MINUTES).create();
  ScriptApp.newTrigger('pmDigest').timeBased().atHour(PM_DIGEST_HOUR).everyDays(1).inTimezone('Asia/Tokyo').create();
  // 1回目の記録をすぐに行う
  pmRecord();
  const st = pmStatus_();
  Logger.log('Polymarket の記録 (1時間ごと)・決着の取り込み (毎日' + PM_RESOLVE_HOUR + '時)・急変の通知 (' + PM_ALERT_MINUTES + '分おき)・毎朝' + PM_DIGEST_HOUR + '時のまとめ を登録しました。'
    + (pmMailTo_() ? '通知メールの送り先: ' + pmMailTo_() + '。' : '⚠ 通知メールの送り先が未設定です (アプリの設定で入れてください)。'));
  Logger.log(st.error ? '⚠ 1回目の記録に失敗しました: ' + st.error
    : '1回目の記録: ' + st.lastCount + '件 (Googleドライブ「' + PM_FOLDER_NAME + '」)');
}

// =====================================================================
//  共通の小さな関数
// =====================================================================

function todayJst_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'); }

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// =====================================================================
//  Polymarket の記録 — 確率と出来高を1時間ごとに保存し、決着した結果を1日1回取り込む
//  (あとで「答え合わせ」「急変のその後」を分析するための土台。売買は一切しない)
//  保存先: Googleドライブ「ポリマーケット記録」
//    catalog.json        … 市場の台帳 { v, m: { id: {q,s,e,et,o,end,f,l,r,ra} } }
//    snap-YYYY-MM-DD.json … その日の記録 { d, cols:[id,p,v24,liq], rows:[{t, m:[[...],...]}] }
// =====================================================================

const PM_TOP = 400;                 // 1時間ごとに記録する市場の数 (24時間出来高の多い順)
const PM_PAGE = 100;                // Gamma API の1回あたりの件数
const PM_FOLDER_NAME = 'ポリマーケット記録';
const PM_RESOLVE_HOUR = 5;          // 決着の取り込み (毎日5時)
const PM_RESOLVE_BATCH = 20;        // 決着の確認で1回に問い合わせる市場の数
const PM_RESOLVE_MAX = 800;         // 1回の実行で確認する市場の上限
const PM_TIME_BUDGET = 4.5 * 60000; // 1回の実行で使う時間の上限 (Apps Script は6分で止まるため)
const GAMMA_URL = 'https://gamma-api.polymarket.com';

/** Gamma API を呼ぶ (失敗したら少し待って3回まで) */
function pmFetch_(path) {
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const res = UrlFetchApp.fetch(GAMMA_URL + path, { muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code === 200) return JSON.parse(res.getContentText());
      err = new Error('Gamma API ' + code + ': ' + path);
    } catch (e) { err = e; }
    Utilities.sleep(1000 * (i + 1));
  }
  throw err;
}

function pmJsonArr_(s) {
  if (Array.isArray(s)) return s;
  try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
const pmRound_ = (x, n) => { const k = Math.pow(10, n); return Math.round(Number(x || 0) * k) / k; };

/** Gamma の市場1件を、記録に使う形にする (使えない市場は null) */
function pmParse_(m) {
  if (!m || m.id == null) return null;
  const prices = pmJsonArr_(m.outcomePrices).map(Number);
  if (!prices.length || prices.some(isNaN)) return null;
  const ev = (m.events && m.events[0]) || {};
  return {
    id: String(m.id),
    p: pmRound_(prices[0], 4),
    prices: prices,
    v24: Math.round(Number(m.volume24hr || 0)),
    liq: Math.round(Number(m.liquidityNum != null ? m.liquidityNum : m.liquidity || 0)),
    closed: !!m.closed,
    closedTime: m.closedTime || null,
    meta: {
      q: String(m.question || ''),
      s: String(m.slug || ''),
      e: String(ev.slug || ''),
      et: String(ev.title || ''),
      g: String(m.groupItemTitle || ''),
      o: pmJsonArr_(m.outcomes).map(String),
      end: m.endDate || null,
    },
  };
}

/** 決着した結果 (まだなら null)。勝った選択肢の名前、引き分け扱いは "50-50" */
function pmResult_(parsed) {
  if (!parsed || !parsed.closed) return null;
  const pr = parsed.prices;
  const win = pr.findIndex(function (x) { return x >= 0.99; });
  if (win >= 0) return parsed.meta.o[win] || String(win);
  if (pr.length === 2 && Math.abs(pr[0] - 0.5) < 0.01 && Math.abs(pr[1] - 0.5) < 0.01) return '50-50';
  return null;
}

/* ---- ドライブ (フォルダ「ポリマーケット記録」の中のファイルを名前で読み書き) ---- */
function pmFolder_() { return driveFolder_('PM_FOLDER_ID', PM_FOLDER_NAME); }
function pmRead_(name) {
  return driveRetry_(function () {
    const it = pmFolder_().getFilesByName(name);
    return it.hasNext() ? it.next().getBlob().getDataAsString('UTF-8') : '';
  });
}
function pmWrite_(name, str) {
  driveRetry_(function () {
    const folder = pmFolder_();
    const it = folder.getFilesByName(name);
    if (it.hasNext()) it.next().setContent(str);
    else folder.createFile(name, str, MimeType.PLAIN_TEXT);
  });
}
function pmLoadCatalog_() {
  const s = pmRead_('catalog.json');
  if (!s) return { v: 1, m: {} };
  const c = JSON.parse(s);   // 壊れていたら例外にする (空の台帳で上書きしないため)
  if (!c || typeof c.m !== 'object') throw new Error('catalog.json の形が正しくありません');
  return c;
}
function pmWatchIds_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('PM_WATCH') || '[]').map(String); }
  catch (e) { return []; }
}
/** id をまとめて取得 (Gamma は id を複数指定できる) */
function pmFetchByIds_(ids) {
  if (!ids.length) return [];
  return pmFetch_('/markets?' + ids.map(function (id) { return 'id=' + encodeURIComponent(id); }).join('&')) || [];
}

/** 台帳に市場の情報を入れる (初めて見た時刻・最後に見た時刻も) */
function pmTouch_(cat, x, nowIso) {
  const old = cat.m[x.id] || { f: nowIso };
  const n = Object.assign({}, old, x.meta, { l: nowIso });
  if (!n.f) n.f = nowIso;
  cat.m[x.id] = n;
}

/** 1時間ごと: 出来高上位とウォッチ中の市場の確率・出来高を記録する */
function pmRecord() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  const props = PropertiesService.getScriptProperties();
  try {
    const now = new Date(), nowIso = now.toISOString();
    const seen = {}, rows = [];
    const add = function (m) {
      const x = pmParse_(m);
      if (!x || x.closed || seen[x.id]) return null;
      seen[x.id] = x; rows.push(x);
      return x;
    };
    for (let off = 0; off < PM_TOP; off += PM_PAGE) {
      const page = pmFetch_('/markets?closed=false&active=true&order=volume24hr&ascending=false&limit=' + PM_PAGE + '&offset=' + off);
      (page || []).forEach(add);
      if (!page || page.length < PM_PAGE) break;
    }
    const watch = pmWatchIds_().filter(function (id) { return !seen[id]; });
    for (let i = 0; i < watch.length; i += PM_RESOLVE_BATCH) pmFetchByIds_(watch.slice(i, i + PM_RESOLVE_BATCH)).forEach(add);
    if (!rows.length) throw new Error('市場を1件も取得できませんでした');

    // その日のファイルに1行足す
    const day = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
    const name = 'snap-' + day + '.json';
    const s = pmRead_(name);
    const snap = s ? JSON.parse(s) : { d: day, cols: ['id', 'p', 'v24', 'liq'], rows: [] };
    snap.rows.push({ t: nowIso, m: rows.map(function (x) { return [x.id, x.p, x.v24, x.liq]; }) });
    pmWrite_(name, JSON.stringify(snap));

    // 台帳
    const cat = pmLoadCatalog_();
    rows.forEach(function (x) { pmTouch_(cat, x, nowIso); });
    pmWrite_('catalog.json', JSON.stringify(cat));

    const ids = Object.keys(cat.m);
    props.setProperty('PM_LAST_RUN', nowIso);
    hbOk_('record');
    props.setProperty('PM_LAST_COUNT', String(rows.length));
    props.setProperty('PM_CAT_N', String(ids.length));
    props.setProperty('PM_RES_N', String(ids.filter(function (id) { return cat.m[id].r != null; }).length));
    if (!props.getProperty('PM_FIRST_DAY')) props.setProperty('PM_FIRST_DAY', day);
    props.deleteProperty('PM_LAST_ERROR');
  } catch (e) {
    props.setProperty('PM_LAST_ERROR', new Date().toISOString() + ' ' + String(e));
    hbErr_('record', e);
    Logger.log('ポリマーケットの記録に失敗: ' + e);
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
  hbRun_('macro', function () { macroData_(false); });   // マクロの指標も1時間ごとに取り直しておく (アプリを開いた時にすぐ出るように)
  hbRun_('fed', fedCompareRecord_);
  hbRun_('hl', hlRecord_);
  // オプション・ニュース・米国のお金の流れ・DefiLlama その2・Hyperliquid その2 は pmAlert (10分おき) の最後に1つずつ (SIDE_JOBS・pmSideJobs_)。6分の制限に近づかないように
  try { pmHealthMail_(); } catch (e) { Logger.log('記録の見張りに失敗: ' + e); }
}

/** 決着を確認する市場: 結果が未記録で、締切を過ぎたか・上位から外れて6時間以上たったもの (締切の古い順) */
function pmResolveTargets_(cat, nowMs) {
  return Object.keys(cat.m).filter(function (id) {
    const x = cat.m[id];
    if (x.r != null) return false;
    const ended = x.end && Date.parse(x.end) <= nowMs;
    const gone = x.l && nowMs - Date.parse(x.l) >= 6 * 3600000;
    return ended || gone;
  }).sort(function (a, b) {
    return (Date.parse(cat.m[a].end) || 0) - (Date.parse(cat.m[b].end) || 0);
  });
}

/** 1日1回: 決着した市場の結果を台帳に記録する */
function pmResolve() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  const props = PropertiesService.getScriptProperties();
  const t0 = Date.now();
  try {
    const cat = pmLoadCatalog_();
    const nowIso = new Date().toISOString();
    const targets = pmResolveTargets_(cat, Date.now()).slice(0, PM_RESOLVE_MAX);
    let done = 0;
    for (let i = 0; i < targets.length; i += PM_RESOLVE_BATCH) {
      if (Date.now() - t0 > PM_TIME_BUDGET) break;
      pmFetchByIds_(targets.slice(i, i + PM_RESOLVE_BATCH)).forEach(function (m) {
        const x = pmParse_(m);
        const r = pmResult_(x);
        if (!x || r == null || !cat.m[x.id]) return;
        cat.m[x.id].r = r;
        cat.m[x.id].ra = x.closedTime || nowIso;
        cat.m[x.id].rp = x.prices.map(function (v) { return pmRound_(v, 4); });
        done++;
      });
    }
    if (done) pmWrite_('catalog.json', JSON.stringify(cat));
    const ids = Object.keys(cat.m);
    props.setProperty('PM_RES_N', String(ids.filter(function (id) { return cat.m[id].r != null; }).length));
    props.setProperty('PM_RESOLVE_LAST', nowIso + ' ' + done + '件');
    hbOk_('resolve');
    Logger.log('決着を記録しました: ' + done + '件 (確認 ' + targets.length + '件)');
  } catch (e) {
    props.setProperty('PM_LAST_ERROR', new Date().toISOString() + ' 決着の確認: ' + String(e));
    hbErr_('resolve', e);
    Logger.log('決着の確認に失敗: ' + e);
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
  pmDailyJobs_();   // 日ごとの要約・マクロの日誌 (AI に渡す記録)
}

/** 記録の状況 (アプリの「状況を確認」用。台帳は読まずに控えの数字だけ返す) */
function pmStatus_() {
  const props = PropertiesService.getScriptProperties();
  return {
    lastRun: props.getProperty('PM_LAST_RUN') || null,
    lastCount: Number(props.getProperty('PM_LAST_COUNT') || 0),
    markets: Number(props.getProperty('PM_CAT_N') || 0),
    resolved: Number(props.getProperty('PM_RES_N') || 0),
    since: props.getProperty('PM_FIRST_DAY') || null,
    resolveLast: props.getProperty('PM_RESOLVE_LAST') || null,
    error: props.getProperty('PM_LAST_ERROR') || null,
    watch: pmWatchIds_().length,
  };
}

// =====================================================================
//  Polymarket — 和訳・あなた向けの判定・ルールの要約 (Gemini)。結果はドライブに保存して使い回す
//    tr.json    … { 原文: 訳 }
//    score.json … { イベントid: { s: 0〜3 (興味との関係), c: 分野, h: 興味プロフィールの控え } }
//    rule.json  … { 市場id: { ja: 要約, h: 原文の控え } }
// =====================================================================

/** 使う Gemini のモデル (上から順に試す。使えなかったら次へ。使えたものを PM_MODEL に覚える) */
const PM_AI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];
const PM_TR_BATCH = 40;          // 1回の Gemini で訳す数
const PM_SC_BATCH = 30;          // 1回の Gemini で判定するイベント数
const PM_AI_BUDGET = 25000;      // アプリからの1回の問い合わせで Gemini に使う時間の上限 (ms)
const PM_AI_DAY_MAX = 400;       // 1日に Gemini を呼ぶ回数の上限 (無料枠を超えないため)
const PM_CATS = ['暗号資産', '経済・金融', '政治', '選挙', '国際情勢', 'テクノロジー', 'スポーツ', 'eスポーツ', 'エンタメ', 'その他'];
const PM_DEFAULT_PROFILE = 'ビットコイン・HYPE など暗号資産の価格、FRBの金利と米国経済、暗号資産の規制・ETF、エアドロップやトークンの発行に関わるもの';

/** 訳語をそろえるための用語集 (足す時はここに1行) */
const PM_GLOSSARY = [
  ['Fed / Federal Reserve', 'FRB'], ['rate cut', '利下げ'], ['rate hike', '利上げ'], ['bps', 'bp'],
  ['interest rates', '政策金利'], ['FOMC', 'FOMC'], ['CPI', 'CPI (消費者物価指数)'], ['recession', '景気後退'],
  ['government shutdown', '政府機関の閉鎖'], ['tariff', '関税'], ['Bitcoin / BTC', 'ビットコイン'],
  ['Ethereum / ETH', 'イーサリアム'], ['Solana / SOL', 'ソラナ'], ['Hyperliquid / HYPE', 'Hyperliquid (HYPE)'],
  ['ETF', 'ETF'], ['airdrop', 'エアドロップ'], ['token launch / TGE', 'トークン発行 (TGE)'], ['FDV', 'FDV (完全希薄化時価総額)'],
  ['market cap', '時価総額'], ['all time high / ATH', '過去最高値'], ['Up or Down', '上がるか下がるか'],
  ['Yes', 'はい'], ['No', 'いいえ'], ['Other', 'その他'], ['Draw / Tie', '引き分け'], ['Over / Under', 'オーバー / アンダー'],
  ['election', '選挙'], ['presidential', '大統領'], ['Senate', '上院'], ['House', '下院'], ['Prime Minister', '首相'],
  ['nominee', '候補'], ['ceasefire', '停戦'], ['Trump', 'トランプ'], ['Winner', '勝者'], ['Champion', '優勝'],
  ['Game 1 Winner', '第1ゲームの勝者'], ['Map 1 Winner', '第1マップの勝者'], ['BO5 / BO3', 'BO5 / BO3'],
];

/** 今日の Gemini の残り回数 (数えるだけで、増やさない) */
function pmAiDayLeft_() {
  let c = {};
  try { c = JSON.parse(PropertiesService.getScriptProperties().getProperty('PM_AI_DAY') || '{}') || {}; } catch (e) {}
  return c.d === todayJst_() ? Math.max(0, PM_AI_DAY_MAX - (Number(c.n) || 0)) : PM_AI_DAY_MAX;
}
function pmAiDayOk_() {
  const props = PropertiesService.getScriptProperties();
  const day = todayJst_();
  let c = {};
  try { c = JSON.parse(props.getProperty('PM_AI_DAY') || '{}'); } catch (e) {}
  if (c.d !== day) c = { d: day, n: 0 };
  if (c.n >= PM_AI_DAY_MAX) return false;
  c.n++;
  props.setProperty('PM_AI_DAY', JSON.stringify(c));
  return true;
}

/** Gemini に JSON で答えさせる (配列/オブジェクトを返す。失敗したら例外) */
function pmGemini_(sys, input, maxTokens) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('GEMINI_KEY');
  if (!key) throw new Error('GEMINI_KEY がありません');
  if (!pmAiDayOk_()) throw new Error('今日の Gemini の上限 (' + PM_AI_DAY_MAX + '回) に達しました');
  const saved = props.getProperty('PM_MODEL');
  const models = (saved ? [saved] : []).concat(PM_AI_MODELS.filter(function (m) { return m !== saved; }));
  const payload = JSON.stringify({
    system_instruction: { parts: [{ text: sys }] },
    contents: [{ role: 'user', parts: [{ text: typeof input === 'string' ? input : JSON.stringify(input) }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: maxTokens || 8192, responseMimeType: 'application/json' },
  });
  let res = null, lastErr = '';
  for (let i = 0; i < models.length; i++) {
    res = UrlFetchApp.fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent?key=' + encodeURIComponent(key),
      { method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: payload });
    const code = res.getResponseCode();
    if (code === 200) { if (models[i] !== saved) props.setProperty('PM_MODEL', models[i]); break; }
    lastErr = 'Gemini ' + code + ' (' + models[i] + '): ' + String(res.getContentText()).slice(0, 160);
    // モデルが無い・使えない (404 / 400 の一部) 時だけ次のモデルを試す。キーの誤りや上限は止める
    if (!(code === 404 || (code === 400 && /model/i.test(res.getContentText())))) throw new Error(lastErr);
    res = null;
  }
  if (!res) throw new Error(lastErr || 'Gemini のモデルが見つかりません');
  const d = JSON.parse(res.getContentText());
  const out = d && d.candidates && d.candidates[0] && d.candidates[0].content
    && d.candidates[0].content.parts.map(function (p) { return p.text; }).join('');
  if (!out) throw new Error('Gemini の応答が空でした');
  try { return JSON.parse(out); }
  catch (e) { const m = out.match(/[\[{][\s\S]*[\]}]/); if (m) return JSON.parse(m[0]); throw e; }
}

function pmTrPrompt_() {
  return 'あなたは Polymarket (予測市場) の英語を日本語に訳す翻訳者です。\n'
    + '入力は JSON 配列 [{"i":番号,"t":"原文"}]。出力は JSON 配列 [{"i":番号,"ja":"訳"}] だけにしてください。\n'
    + 'ルール:\n'
    + '・文の形の質問は、自然な日本語の問いかけにする (例: "Will the Fed cut rates in December?" → 「FRBは12月に利下げするか？」)\n'
    + '・短い語句 (選択肢・人名・チーム名・項目名・イベント名) は問いかけにせず、名詞のまま訳す\n'
    + '・人名・団体名・チーム名は一般的なカタカナ表記。定着した英字表記 (NBA, ETF, OpenAI など) は英字のまま\n'
    + '・数字・金額・%・時刻は変えない。日付は「12月31日」の形にする。ET などの時間帯の表記は残す\n'
    + '・説明や補足は足さない。訳せない固有名詞は原文のまま\n'
    + '・用語集 (原文 → 訳):\n' + PM_GLOSSARY.map(function (g) { return '  ' + g[0] + ' → ' + g[1]; }).join('\n');
}

function pmProfile_() {
  return PropertiesService.getScriptProperties().getProperty('PM_PROFILE') || PM_DEFAULT_PROFILE;
}
function pmHash_(s) {
  let h = 0; s = String(s || '');
  for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
  return (h >>> 0).toString(36);
}
function pmScPrompt_(likes, dislikes) {
  return 'あなたは、利用者の興味に合う予測市場 (Polymarket) を選ぶ係です。\n'
    + '利用者の興味: ' + pmProfile_() + '\n'
    + (likes.length ? '利用者がウォッチに入れた例: ' + likes.join(' / ') + '\n' : '')
    + (dislikes.length ? '利用者が「興味なし」にした例: ' + dislikes.join(' / ') + '\n' : '')
    + '入力は JSON 配列 [{"i":番号,"t":"イベント名","m":"代表的な質問"}]。\n'
    + '出力は JSON 配列 [{"i":番号,"s":点数,"c":"分野"}] だけにしてください。\n'
    + '・s: 3=興味の中心そのもの / 2=関係が深い / 1=少し関係 / 0=関係なし\n'
    + '・c: 次から1つ: ' + PM_CATS.join(', ');
}
function pmRulePrompt_() {
  return 'Polymarket (予測市場) の決着ルールを、日本語で3〜5行の箇条書きに要約してください。\n'
    + '必ず含める: 何が起きたら「はい」か / 締切 (日付・時間帯) / 判定に使う情報源。\n'
    + '出力は JSON {"ja":"・…\\n・…"} だけ。用語集: ' + PM_GLOSSARY.map(function (g) { return g[0] + '→' + g[1]; }).join(', ');
}

function pmLoadJson_(name) { const s = pmRead_(name); return s ? JSON.parse(s) : {}; }
/** キャッシュに書き足す (読み直してから合わせて書く。ほかの実行の書き込みを消さないため) */
function pmMergeJson_(name, add) {
  if (!Object.keys(add).length) return;
  const lock = LockService.getScriptLock();
  const got = lock.tryLock(8000);
  try {
    const cur = pmLoadJson_(name);
    Object.keys(add).forEach(function (k) { cur[k] = add[k]; });
    pmWrite_(name, JSON.stringify(cur));
  } finally { if (got) try { lock.releaseLock(); } catch (e) {} }
}

/**
 * アプリから: 訳と「あなた向け」の点数をまとめて返す。
 * data.texts: 原文の配列 / data.events: [{id, t, m}] / data.likes, data.dislikes: 例 (イベント名)
 * 保存済みのものはすぐ返し、無いものは時間の許す範囲で Gemini に聞く
 */
function pmAi_(data) {
  const t0 = Date.now();
  const props = PropertiesService.getScriptProperties();
  const hasKey = !!props.getProperty('GEMINI_KEY');
  const texts = (Array.isArray(data.texts) ? data.texts : []).map(String).filter(function (s) { return s && s.length <= 600; }).slice(0, 400);
  const events = (Array.isArray(data.events) ? data.events : []).filter(function (e) { return e && e.id != null; }).slice(0, 200);
  const trAll = pmLoadJson_('tr.json'), scAll = pmLoadJson_('score.json');
  const h = pmHash_(pmProfile_());
  const tr = {}, sc = {}, trNew = {}, scNew = {};
  const needT = [], needE = [];
  texts.forEach(function (s) { if (trAll[s] != null) tr[s] = trAll[s]; else if (needT.indexOf(s) < 0) needT.push(s); });
  events.forEach(function (e) {
    const x = scAll[String(e.id)];
    if (x && x.h === h) sc[e.id] = { s: x.s, c: x.c }; else needE.push(e);
  });
  let error = null;
  if (hasKey) {
    try {
      for (let i = 0; i < needT.length && Date.now() - t0 < PM_AI_BUDGET; i += PM_TR_BATCH) {
        const chunk = needT.slice(i, i + PM_TR_BATCH);
        const out = pmGemini_(pmTrPrompt_(), chunk.map(function (t, j) { return { i: j, t: t }; }));
        (Array.isArray(out) ? out : []).forEach(function (o) {
          const src = chunk[Number(o && o.i)];
          if (src != null && o.ja) { tr[src] = String(o.ja); trNew[src] = String(o.ja); }
        });
      }
      const likes = (data.likes || []).map(String).slice(0, 15), dislikes = (data.dislikes || []).map(String).slice(0, 15);
      for (let i = 0; i < needE.length && Date.now() - t0 < PM_AI_BUDGET; i += PM_SC_BATCH) {
        const chunk = needE.slice(i, i + PM_SC_BATCH);
        const out = pmGemini_(pmScPrompt_(likes, dislikes), chunk.map(function (e, j) { return { i: j, t: String(e.t || ''), m: String(e.m || '') }; }), 4096);
        (Array.isArray(out) ? out : []).forEach(function (o) {
          const e = chunk[Number(o && o.i)];
          if (!e) return;
          const s = Math.max(0, Math.min(3, Math.round(Number(o.s) || 0)));
          const c = PM_CATS.indexOf(o.c) >= 0 ? o.c : 'その他';
          sc[e.id] = { s: s, c: c }; scNew[String(e.id)] = { s: s, c: c, h: h };
        });
      }
    } catch (e) { error = String(e); }
    pmMergeJson_('tr.json', trNew);
    pmMergeJson_('score.json', scNew);
  }
  const left = needT.filter(function (s) { return tr[s] == null; }).length + needE.filter(function (e) { return !sc[e.id]; }).length;
  return { ok: true, tr: tr, sc: sc, left: left, noKey: !hasKey, error: error };
}

/** アプリから: 決着ルールの日本語の要約 (市場ごとに保存) */
function pmRule_(data) {
  const id = String(data.id || ''), text = String(data.text || '').slice(0, 6000);
  if (!id || !text) return { ok: false, error: '市場の情報がありません' };
  const all = pmLoadJson_('rule.json');
  const h = pmHash_(text);
  if (all[id] && all[id].h === h) return { ok: true, ja: all[id].ja };
  if (!PropertiesService.getScriptProperties().getProperty('GEMINI_KEY')) return { ok: true, ja: null, noKey: true };
  try {
    const out = pmGemini_(pmRulePrompt_(), text, 2048);
    const ja = String(out && out.ja || '').trim();
    if (!ja) throw new Error('要約が空でした');
    const add = {}; add[id] = { ja: ja, h: h };
    pmMergeJson_('rule.json', add);
    return { ok: true, ja: ja };
  } catch (e) { return { ok: false, error: String(e) }; }
}

/** アプリから: 和訳・あなた向けの設定 (空の値は変更しない) */
function pmConfig_(data) {
  const props = PropertiesService.getScriptProperties();
  if (data.geminiKey) props.setProperty('GEMINI_KEY', String(data.geminiKey).trim());
  if (data.cgKeyClear) props.deleteProperty('CG_KEY');
  else if (data.cgKey) {
    const k = String(data.cgKey).trim();
    if (!/^[A-Za-z0-9_\-]{8,100}$/.test(k)) return { ok: false, error: 'CoinGecko のキーの形が正しくありません (英数字だけです)' };
    props.setProperty('CG_KEY', k);
  }
  if (data.secContact != null) {
    const c = String(data.secContact).trim();
    if (c && !/^[^\s@<>()]{1,64}@[^\s@<>()]{1,190}\.[a-z]{2,}$/i.test(c)) return { ok: false, error: 'メールアドレスの形にしてください' };
    if (c) props.setProperty('SEC_UA', 'market-notes/1.0 (personal research) ' + c);
    else props.deleteProperty('SEC_UA');
    secDueNow_();
  }
  if (data.profile != null && String(data.profile).trim()) props.setProperty('PM_PROFILE', String(data.profile).trim().slice(0, 2000));
  if (data.model) props.setProperty('PM_MODEL', String(data.model));
  if (data.mailTo != null) {
    const to = String(data.mailTo).trim();
    if (to && !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(to)) return { ok: false, error: 'メールアドレスの形が正しくありません' };
    if (to) props.setProperty('MAIL_TO', to);
  }
  if (data.alertOn != null) props.setProperty('PM_ALERT_ON', data.alertOn ? '1' : '0');
  if (data.digestOn != null) props.setProperty('PM_DIGEST_ON', data.digestOn ? '1' : '0');
  if (data.weeklyOn != null) props.setProperty('PM_WEEKLY_ON', data.weeklyOn ? '1' : '0');
  if (data.notify === 'reset') props.deleteProperty('PM_NOTIFY');
  else if (data.notify && typeof data.notify === 'object') ntfSave_(data.notify);
  return { ok: true, ai: pmAiStatus_(), mail: pmMailStatus_() };
}

/** アプリから: ウォッチ中の市場 (1時間ごとの記録に必ず入れる) */
function pmWatch_(data) {
  const ids = (Array.isArray(data.ids) ? data.ids : []).map(String).filter(function (x) { return /^\d+$/.test(x); }).slice(0, 200);
  PropertiesService.getScriptProperties().setProperty('PM_WATCH', JSON.stringify(ids));
  return { ok: true, watch: ids.length };
}

function pmMailStatus_() {
  const props = PropertiesService.getScriptProperties();
  return { to: props.getProperty('MAIL_TO') || '', alert: pmMailOn_('PM_ALERT_ON'), digest: pmMailOn_('PM_DIGEST_ON'), weekly: pmMailOn_('PM_WEEKLY_ON'), weeklyLast: props.getProperty('PM_WEEKLY_LAST') || null,
    alertLast: props.getProperty('PM_ALERT_LAST') || null, digestLast: props.getProperty('PM_DIGEST_LAST') || null,
    scheduled: ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'pmAlert'; }),
    notify: ntf_(), notifyDef: ntfDefaults_() };
}
/** SEC の名乗りを変えたら、次の10分おきの実行で sec を取り直す (SIDE_LAST から外し、控えの時刻も古くする) */
function secDueNow_() {
  const p = PropertiesService.getScriptProperties();
  try {
    const last = JSON.parse(p.getProperty('SIDE_LAST') || '{}') || {};
    if (last.sec) { delete last.sec; p.setProperty('SIDE_LAST', JSON.stringify(last)); }
  } catch (e) {}
  try { const c = secCache_(); if (c && c.at) { c.at = 0; pmWrite_('sec-latest.json', JSON.stringify(c)); } } catch (e) {}
}
function pmAiStatus_() {
  const props = PropertiesService.getScriptProperties();
  let day = {};
  try { day = JSON.parse(props.getProperty('PM_AI_DAY') || '{}'); } catch (e) {}
  return { key: !!props.getProperty('GEMINI_KEY'), cgKey: !!props.getProperty('CG_KEY'), secUa: !!props.getProperty('SEC_UA'), profile: pmProfile_(), today: day.d === todayJst_() ? day.n : 0, max: PM_AI_DAY_MAX };
}

/** doPost の入口から呼ぶ */
function pmDoPost_(data) {
  if (data.action === 'pmAi') return pmAi_(data);
  if (data.action === 'pmRule') return pmRule_(data);
  if (data.action === 'pmConfig') return pmConfig_(data);
  if (data.action === 'pmWatch') return pmWatch_(data);
  if (data.action === 'pmMailTest') return pmMailTest_();
  if (data.action === 'pmWeeklyNow') return pmWeeklyNow_();
  if (data.action === 'pmHlWatch') {
    const coins = (Array.isArray(data.coins) ? data.coins : []).map(String).filter(function (c) { return /^[A-Za-z0-9:_\-]{1,20}$/.test(c); }).slice(0, 30);
    PropertiesService.getScriptProperties().setProperty('HL_WATCH', JSON.stringify(coins));
    return { ok: true, watch: coins };
  }
  if (data.action === 'pmHlWallets') return hl2SaveWallets_(data);
  if (data.action === 'pmSnapSpaces') return snapSaveSpaces_(data);
  if (data.action === 'pmSecCiks') return secSaveCiks_(data);
  if (data.action === 'pmSecCos') return secSaveCos_(data);
  if (data.action === 'pmBtcnet') return btcnetSaveApp_(data);
  if (data.action === 'pmX402Gh') return x4SaveGh_(data);
  return { ok: false, error: '不明な操作です' };
}

// =====================================================================
//  Polymarket — 通知メール (MUSE が読む Gmail へ)
//    pmAlert  … 10分おき。あなた向け (点数2以上) とウォッチの市場が大きく動いたら1通にまとめて送る
//    pmDigest … 毎朝8時。前日の大きな動き・ウォッチの今・新しく出てきたあなた向けの市場
//  送り先は Script Properties の MAIL_TO。PM_ALERT_ON / PM_DIGEST_ON が '0' なら送らない
// =====================================================================

const PM_ALERT_MINUTES = 10;
const PM_DIGEST_HOUR = 8;
const PM_ALERT_H1 = 0.10;           // 1時間で10pt以上
const PM_ALERT_D1 = 0.15;           // 24時間で15pt以上
const PM_ALERT_WATCH_H1 = 0.05;     // ウォッチ中は1時間で5pt以上
const PM_ALERT_VOL_X = 3;           // 24時間出来高が普段 (1週間の平均) の3倍以上
const PM_ALERT_MIN_VOL = 10000;     // 出来高1万ドル以上の市場に限る
const PM_ALERT_COOLDOWN = 6 * 3600000;   // 同じ市場は6時間に1回まで
const PM_ALERT_PAGES = 3;           // 確認する市場 (出来高上位300件) + ウォッチ

function pmMailOn_(key) { return PropertiesService.getScriptProperties().getProperty(key) !== '0'; }
function pmMailTo_() { return PropertiesService.getScriptProperties().getProperty('MAIL_TO') || ''; }

/** 市場の一覧を取る (出来高上位 + ウォッチ)。Gamma の生のデータ */
function pmFetchTopRaw_(pages) {
  const out = [], seen = {};
  for (let i = 0; i < pages; i++) {
    const page = pmFetch_('/markets?closed=false&active=true&order=volume24hr&ascending=false&limit=' + PM_PAGE + '&offset=' + (i * PM_PAGE)) || [];
    page.forEach(function (m) { if (m && !seen[m.id]) { seen[m.id] = 1; out.push(m); } });
    if (page.length < PM_PAGE) break;
  }
  const watch = pmWatchIds_().filter(function (id) { return !seen[id]; });
  for (let i = 0; i < watch.length; i += PM_RESOLVE_BATCH) {
    pmFetchByIds_(watch.slice(i, i + PM_RESOLVE_BATCH)).forEach(function (m) { if (m && !seen[m.id]) { seen[m.id] = 1; out.push(m); } });
  }
  return out;
}

/** 通知に使う形 */
function pmAlertRow_(m) {
  const x = pmParse_(m);
  if (!x || x.closed) return null;
  const ev = (m.events && m.events[0]) || {};
  return {
    id: x.id, ev: String(ev.id != null ? ev.id : 'm' + x.id), et: String(ev.title || m.question || ''), es: String(ev.slug || m.slug || ''),
    q: String(m.question || ''), g: String(m.groupItemTitle || ''), o: x.meta.o, p: x.p,
    h1: m.oneHourPriceChange != null ? Number(m.oneHourPriceChange) : null,
    d1: m.oneDayPriceChange != null ? Number(m.oneDayPriceChange) : null,
    v24: Number(m.volume24hr) || 0, w1: Number(m.volume1wk) || 0, end: m.endDate || null,
  };
}

/** 原文 → 日本語 (保存済みの訳。無ければ Gemini で訳して保存。だめなら原文) */
function pmJaMap_(texts) {
  const all = pmLoadJson_('tr.json'), out = {}, need = [];
  texts.forEach(function (t) { if (!t) return; if (all[t]) out[t] = all[t]; else if (need.indexOf(t) < 0) need.push(t); });
  if (need.length && PropertiesService.getScriptProperties().getProperty('GEMINI_KEY')) {
    try {
      const add = {};
      for (let i = 0; i < need.length && i < 120; i += PM_TR_BATCH) {
        const chunk = need.slice(i, i + PM_TR_BATCH);
        const r = pmGemini_(pmTrPrompt_(), chunk.map(function (t, j) { return { i: j, t: t }; }));
        (Array.isArray(r) ? r : []).forEach(function (o) { const src = chunk[Number(o && o.i)]; if (src != null && o.ja) { out[src] = String(o.ja); add[src] = String(o.ja); } });
      }
      pmMergeJson_('tr.json', add);
    } catch (e) { Logger.log('メール用の和訳に失敗: ' + e); }
  }
  texts.forEach(function (t) { if (t && !out[t]) out[t] = t; });
  return out;
}

/** あなた向けの点数 (保存済み。無いイベントは Gemini で判定して保存) */
function pmScoresFor_(rows) {
  const all = pmLoadJson_('score.json'), h = pmHash_(pmProfile_()), out = {}, need = [];
  rows.forEach(function (r) {
    const x = all[r.ev];
    if (x && x.h === h) out[r.ev] = x.s;
    else if (!need.some(function (n) { return n.id === r.ev; })) need.push({ id: r.ev, t: r.et, m: r.g || r.q });
  });
  if (need.length && PropertiesService.getScriptProperties().getProperty('GEMINI_KEY')) {
    try {
      const add = {};
      for (let i = 0; i < need.length && i < 60; i += PM_SC_BATCH) {
        const chunk = need.slice(i, i + PM_SC_BATCH);
        const r = pmGemini_(pmScPrompt_([], []), chunk.map(function (e, j) { return { i: j, t: e.t, m: e.m }; }), 4096);
        (Array.isArray(r) ? r : []).forEach(function (o) {
          const e = chunk[Number(o && o.i)]; if (!e) return;
          const s = Math.max(0, Math.min(3, Math.round(Number(o.s) || 0)));
          out[e.id] = s; add[e.id] = { s: s, c: PM_CATS.indexOf(o.c) >= 0 ? o.c : 'その他', h: h };
        });
      }
      pmMergeJson_('score.json', add);
    } catch (e) { Logger.log('メール用の判定に失敗: ' + e); }
  }
  return out;
}

/** 通知する理由 (無ければ null) */
function pmAlertReason_(r, watched) {
  const N = ntf_();
  if (r.v24 < N.minvol && !watched) return null;
  const pt = function (d) { return (d > 0 ? '▲' : '▼') + Math.abs(Math.round(d * 1000) / 10) + 'pt'; };
  if (r.h1 != null && Math.abs(r.h1) >= (watched ? N.wh1 : N.h1) / 100 - 1e-9) return { k: 'h1', d: r.h1, txt: '1時間で' + pt(r.h1) };
  if (r.d1 != null && Math.abs(r.d1) >= N.d1 / 100 - 1e-9) return { k: 'd1', d: r.d1, txt: '24時間で' + pt(r.d1) };
  const avg = r.w1 / 7;
  if (avg > 0 && r.v24 >= N.minvol && r.v24 >= avg * N.volx) return { k: 'vol', d: 0, txt: '出来高が普段の' + Math.round(r.v24 / avg * 10) / 10 + '倍' };
  return null;
}

function pmMoneyJa_(v) {
  v = Number(v) || 0;
  if (v >= 1e8) return (Math.round(v / 1e7) / 10) + '億ドル';
  if (v >= 1e4) return Math.round(v / 1e4).toLocaleString() + '万ドル';
  return Math.round(v) + 'ドル';
}
function pmPctJa_(p) { const x = p * 100; return x > 0 && x < 1 ? '1%未満' : x > 99 && x < 100 ? '99%超' : Math.round(x) + '%'; }
function pmLabelJa_(r, ja) {
  const ev = ja[r.et] || r.et;
  if (r.g) return ev + ' ― ' + (ja[r.g] || r.g);
  return ja[r.q] || r.q;
}
function pmYesJa_(r, ja) { const o = r.o[0] || 'Yes'; return o === 'Yes' ? 'はい' : (ja[o] || o); }

/** 10分おき: 大きな動きがあればメール。そのあと、時間になった定期の取得 (SIDE_JOBS) を1つだけ動かす */
function pmAlert() {
  PM_RUN_T0 = Date.now();   // DefiLlama その2 の重い取得の目安 (この回の始まり)
  try { pmAlertInner_(); }
  finally {
    try {
      // 1つ目が早く終わったら (60秒未満)、予定より10分以上遅れているものをもう1つだけ (7つの取得を1時間に回しきるため)
      if (pmSideJobs_() && Date.now() - PM_RUN_T0 < SIDE_SECOND_MS) pmSideJobs_(true);
    } catch (e) { Logger.log('定期の取得に失敗: ' + e); }
    PM_RUN_T0 = 0;
  }
}
function pmAlertInner_() {
  const props = PropertiesService.getScriptProperties();
  const to = pmMailTo_();
  if (!to || !pmMailOn_('PM_ALERT_ON')) return;
  try {
    const watchIds = pmWatchIds_();
    const rows = pmFetchTopRaw_(PM_ALERT_PAGES).map(pmAlertRow_).filter(Boolean);
    hbOk_('alert');
    const NT = ntf_(), cool = NT.cool * 3600000;
    if (!NT.pm) return;
    let sent = {};
    try { sent = JSON.parse(props.getProperty('PM_ALERT_SENT') || '{}'); } catch (e) {}
    const now = Date.now();
    let hits = rows.map(function (r) {
      const watched = watchIds.indexOf(r.id) >= 0;
      const why = pmAlertReason_(r, watched);
      return why && !(sent[r.id] && now - sent[r.id] < cool) ? { r: r, why: why, watched: watched } : null;
    }).filter(Boolean);
    if (!hits.length) return;
    // あなた向け (点数2以上) とウォッチだけ
    const sc = pmScoresFor_(hits.filter(function (h) { return !h.watched; }).map(function (h) { return h.r; }));
    hits = hits.filter(function (h) { return h.watched || (sc[h.r.ev] || 0) >= 2; });
    // 同じイベントは一番大きく動いたもの1つに
    const best = {};
    hits.forEach(function (h) { const b = best[h.r.ev]; if (!b || Math.abs(h.why.d) > Math.abs(b.why.d)) best[h.r.ev] = h; });
    hits = Object.keys(best).map(function (k) { return best[k]; })
      .sort(function (a, b) { return (b.watched - a.watched) || (Math.abs(b.why.d) - Math.abs(a.why.d)); }).slice(0, 10);
    if (!hits.length) return;
    const ja = pmJaMap_([].concat.apply([], hits.map(function (h) { return [h.r.et, h.r.g, h.r.q].concat(h.r.o); })));
    const lines = hits.map(function (h) {
      const r = h.r, prev = h.why.k === 'h1' ? r.p - r.h1 : h.why.k === 'd1' ? r.p - r.d1 : null;
      return {
        title: pmLabelJa_(r, ja), en: r.g ? r.et + ' ― ' + r.g : r.q,
        now: pmYesJa_(r, ja) + ' ' + pmPctJa_(r.p), prev: prev != null ? pmPctJa_(Math.max(0, Math.min(1, prev))) : null,
        why: h.why.txt, vol: pmMoneyJa_(r.v24), watched: h.watched, url: 'https://polymarket.com/event/' + encodeURIComponent(r.es),
      };
    });
    let nb = null;
    try { nb = newsAlertBlock_(); } catch (e) { Logger.log('急変のメールにニュースを足せません: ' + e); }
    const subject = '【ポリマーケット】急変 ' + lines.length + '件: ' + lines[0].title.slice(0, 40);
    const text = 'Polymarket で大きな動きがありました (' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d HH:mm') + ' 日本時間)\n\n'
      + lines.map(function (l, i) {
        return (i + 1) + '. ' + (l.watched ? '⭐ ' : '') + l.title + '\n'
          + '   ' + (l.prev ? l.prev + ' → ' : '') + l.now + ' (' + l.why + ') 24時間の出来高 ' + l.vol + '\n'
          + '   原文: ' + l.en + '\n   ' + l.url;
      }).join('\n\n')
      + (nb ? nb.text : '')
      + '\n\n※ ポリマーケット記録アプリが10分おきに確認しています。対象は「あなた向け」とウォッチ中の市場です。売買はしていません。';
    MailApp.sendEmail({ to: to, subject: subject, body: text, htmlBody: pmMailHtml_('⚡ 急変のお知らせ', lines.map(function (l) {
      return '<tr><td style="padding:10px 0;border-bottom:1px solid #e5e7eb">'
        + '<div style="font-weight:700;font-size:15px">' + (l.watched ? '⭐ ' : '') + esc(l.title) + '</div>'
        + '<div style="font-size:14px;margin-top:3px">' + (l.prev ? esc(l.prev) + ' → ' : '') + '<b>' + esc(l.now) + '</b> <span style="color:#b45309">(' + esc(l.why) + ')</span> ・ 出来高 ' + esc(l.vol) + '</div>'
        + '<div style="font-size:12px;color:#6b7280;margin-top:2px">' + esc(l.en) + ' ・ <a href="' + esc(l.url) + '">Polymarket</a></div></td></tr>';
    }).join('') + (nb ? nb.html : '')) });
    hits.forEach(function (h) { sent[h.r.id] = now; });
    try { pmLogAlerts_(hits); } catch (e) { Logger.log('急変の記録に失敗: ' + e); }
    Object.keys(sent).forEach(function (k) { if (now - sent[k] > 2 * 86400000) delete sent[k]; });
    props.setProperty('PM_ALERT_SENT', JSON.stringify(sent));
    props.setProperty('PM_ALERT_LAST', new Date().toISOString() + ' ' + lines.length + '件');
  } catch (e) {
    props.setProperty('PM_LAST_ERROR', new Date().toISOString() + ' 急変の確認: ' + String(e));
    hbErr_('alert', e);
    Logger.log('急変の確認に失敗: ' + e);
  }
}

function pmMailHtml_(head, rowsHtml) {
  return '<div style="font-family:-apple-system,Segoe UI,Hiragino Sans,Meiryo,sans-serif;max-width:640px;color:#111827">'
    + '<h2 style="font-size:17px;margin:0 0 6px">' + head + '</h2>'
    + '<table style="width:100%;border-collapse:collapse">' + rowsHtml + '</table>'
    + '<p style="font-size:11px;color:#9ca3af;margin-top:14px">ポリマーケット記録アプリから自動で送っています。売買はしていません。</p></div>';
}

/** 毎朝8時: まとめ */
// ---- 毎朝のまとめに足す欄: マクロ指標の一覧 / お金の流れ ----
const pmSigned_ = function (x, unit) { return x == null || isNaN(x) ? '' : (x >= 0 ? '+' : '−') + Math.abs(Math.round(x * 10) / 10) + (unit || '%'); };
const pmMailHead_ = function (t) { return '<tr><td style="padding:16px 0 4px;font-weight:700;font-size:15px">' + t + '</td></tr>'; };
const pmMailSub_ = function (t) { return '<tr><td style="padding:10px 0 2px;font-weight:700;font-size:13px;color:#374151">' + esc(t) + '</td></tr>'; };
const pmMailRow_ = function (main, sub) {
  return '<tr><td style="padding:5px 0;border-bottom:1px solid #f1f5f9;font-size:14px">' + main + (sub ? '<div style="color:#6b7280;font-size:12.5px">' + esc(sub) + '</div>' : '') + '</td></tr>';
};

/** マクロ指標の一覧 (テーマごとに全部)。res = 指標ごとの計算結果 (pmMacroSection_ が返す) */
function pmMacroList_(res) {
  let text = '■■ マクロ指標の一覧 (🟢 追い風 / 🟡 中立 / 🔴 向かい風)\n', html = pmMailHead_('📋 マクロ指標の一覧'), n = 0;
  MC_THEMES.forEach(function (th) {
    const rows = MC_DEFS.filter(function (d) { return d.th === th[0] && res[d.id] && res[d.id].v != null; });
    if (!rows.length) return;
    text += '\n■ ' + th[1] + '\n';
    html += pmMailSub_(th[1]);
    rows.forEach(function (d) {
      const r = res[d.id], sig = r.sig ? MC_SIG[r.sig] + ' ' : '・';
      const sub = [r.sub, r.why].filter(Boolean).join(' ／ ').replace(/\s+/g, ' ').trim();
      text += sig + d.n + ': ' + r.v + (sub ? ' (' + sub + ')' : '') + '\n';
      html += pmMailRow_((r.sig ? MC_SIG[r.sig] + ' ' : '') + esc(d.n) + ' <b>' + esc(r.v) + '</b>', sub);
      n++;
    });
  });
  return n ? { text: text, html: html, n: n } : null;
}

/** お金の流れ (DefiLlama): チェーンの TVL・ステーブルコインの増減・先物 DEX・エアドロップ候補 */
function pmFlowSection_() {
  const d = llamaData_(false);
  if (!d || !d.chains || !d.chains.length) return null;
  const chg = function (r) { return [r.c1 != null ? '1日 ' + pmSigned_(r.c1) : '', r.c7 != null ? '7日 ' + pmSigned_(r.c7) : '', r.c30 != null ? '30日 ' + pmSigned_(r.c30) : ''].filter(Boolean).join('・'); };
  const top = d.chains.slice(0, 10);
  const tvlAll = d.chains.reduce(function (n, c) { return n + (c.tvl || 0); }, 0), stAll = d.chains.reduce(function (n, c) { return n + (c.st || 0); }, 0);
  // 30日で TVL が伸びているチェーン (1億ドル以上)
  const grow = d.chains.filter(function (c) { return c.c30 != null && c.tvl >= 1e8 && c.c30 > 0; }).sort(function (a, b) { return b.c30 - a.c30; }).slice(0, 5);
  // ステーブルコインの30日の増減 (ドル)
  const withSt = d.chains.filter(function (c) { return c.s30d != null; });
  const stIn = withSt.filter(function (c) { return c.s30d > 0; }).sort(function (a, b) { return b.s30d - a.s30d; }).slice(0, 5);
  const stOut = withSt.filter(function (c) { return c.s30d < 0; }).sort(function (a, b) { return a.s30d - b.s30d; }).slice(0, 3);
  const perps = (d.perps || []).slice(0, 10);
  const cand = (d.perps || []).filter(llamaIsCand_).slice(0, 6);
  const stLine = function (c) { return c.n + ' ' + (c.s30d >= 0 ? '+' : '−') + pmMoneyJa_(Math.abs(c.s30d)) + (c.s30 != null ? ' (' + pmSigned_(c.s30) + ')' : ''); };
  const perpSub = function (p) {
    return [chg(p), p.f24 != null ? '手数料 24時間 ' + pmMoneyJa_(p.f24) : '', p.token === true ? 'トークン ' + p.sym : p.token === false ? 'トークン未発行' : '', p.isNew ? 'NEW' : '', (p.ch || []).join('・')].filter(Boolean).join(' ／ ');
  };
  let text = '■■ お金の流れ (DefiLlama)\n・全体: 預かり資産 (TVL) ' + pmMoneyJa_(tvlAll) + ' ／ ステーブルコイン ' + pmMoneyJa_(stAll) + ' (上位30チェーンの合計)\n'
    + '\n■ チェーンごとの預かり資産 (上位10)\n' + top.map(function (c) { return '・' + c.n + ': ' + pmMoneyJa_(c.tvl) + (chg(c) ? ' (' + chg(c) + ')' : '') + (c.st ? ' ／ ステーブルコイン ' + pmMoneyJa_(c.st) : ''); }).join('\n') + '\n'
    + (grow.length ? '\n■ 30日で預かり資産が伸びているチェーン\n' + grow.map(function (c) { return '・' + c.n + ' ' + pmSigned_(c.c30) + ' (' + pmMoneyJa_(c.tvl) + ')'; }).join('\n') + '\n' : '')
    + (stIn.length || stOut.length ? '\n■ ステーブルコインの30日の増減\n' + (stIn.length ? '・増えた: ' + stIn.map(stLine).join('、') + '\n' : '') + (stOut.length ? '・減った: ' + stOut.map(stLine).join('、') + '\n' : '') : '');
  let html = pmMailHead_('💧 お金の流れ')
    + pmMailRow_('全体: 預かり資産 <b>' + pmMoneyJa_(tvlAll) + '</b> ／ ステーブルコイン <b>' + pmMoneyJa_(stAll) + '</b>', '上位30チェーンの合計')
    + pmMailSub_('チェーンごとの預かり資産 (上位10)')
    + top.map(function (c) { return pmMailRow_(esc(c.n) + ' <b>' + pmMoneyJa_(c.tvl) + '</b>', [chg(c), c.st ? 'ステーブルコイン ' + pmMoneyJa_(c.st) : ''].filter(Boolean).join(' ／ ')); }).join('')
    + (grow.length ? pmMailSub_('30日で預かり資産が伸びているチェーン') + pmMailRow_(esc(grow.map(function (c) { return c.n + ' ' + pmSigned_(c.c30); }).join('、'))) : '')
    + (stIn.length || stOut.length ? pmMailSub_('ステーブルコインの30日の増減')
      + (stIn.length ? pmMailRow_('<span style="color:#15803d">増えた</span>: ' + esc(stIn.map(stLine).join('、'))) : '')
      + (stOut.length ? pmMailRow_('<span style="color:#b91c1c">減った</span>: ' + esc(stOut.map(stLine).join('、'))) : '') : '');
  if (perps.length) {
    text += '\n■ 先物 DEX の建玉 (上位10)\n・全体: ' + pmMoneyJa_(d.oiTotal) + ([d.oiC1 != null ? '1日 ' + pmSigned_(d.oiC1) : '', d.oiC7 != null ? '7日 ' + pmSigned_(d.oiC7) : ''].filter(Boolean).length ? ' (' + [d.oiC1 != null ? '1日 ' + pmSigned_(d.oiC1) : '', d.oiC7 != null ? '7日 ' + pmSigned_(d.oiC7) : ''].filter(Boolean).join('・') + ')' : '') + '\n'
      + perps.map(function (p) { return '・' + p.n + ': ' + pmMoneyJa_(p.oi) + (perpSub(p) ? ' (' + perpSub(p) + ')' : ''); }).join('\n') + '\n'
      + (cand.length ? '\n■ トークン未発行の先物 DEX (エアドロップの候補)\n' + cand.map(function (p) { return '・' + p.n + ': 建玉 ' + pmMoneyJa_(p.oi) + (p.c30 != null ? ' (30日 ' + pmSigned_(p.c30) + ')' : '') + (p.f30 != null ? ' ／ 手数料 30日 ' + pmMoneyJa_(p.f30) : '') + (p.isNew ? ' ／ NEW' : ''); }).join('\n') + '\n' : '');
    html += pmMailSub_('先物 DEX の建玉 (上位10) — 全体 ' + pmMoneyJa_(d.oiTotal) + (d.oiC7 != null ? ' ・7日 ' + pmSigned_(d.oiC7) : ''))
      + perps.map(function (p) { return pmMailRow_(esc(p.n) + ' <b>' + pmMoneyJa_(p.oi) + '</b>', perpSub(p)); }).join('')
      + (cand.length ? pmMailSub_('トークン未発行の先物 DEX (エアドロップの候補)')
        + cand.map(function (p) { return pmMailRow_(esc(p.n) + ' 建玉 <b>' + pmMoneyJa_(p.oi) + '</b>', [p.c30 != null ? '30日 ' + pmSigned_(p.c30) : '', p.f30 != null ? '手数料 30日 ' + pmMoneyJa_(p.f30) : '', p.isNew ? 'NEW' : ''].filter(Boolean).join(' ／ ')); }).join('') : '');
  }
  const day = Utilities.formatDate(new Date(d.at), 'Asia/Tokyo', 'M/d HH:mm');
  text += '・(' + day + ' 時点。候補は目安で、配布を約束するものではありません)\n';
  return { text: text, html: html };
}

function pmDigest() {
  try { pmDigestMain_(); }
  finally { try { pmWeeklyMaybe_(); } catch (e) { Logger.log('週1回のまとめに失敗: ' + e); } }   // 日曜は、まとめの後に週1回のまとめ
}
function pmDigestMain_() {
  const props = PropertiesService.getScriptProperties();
  const to = pmMailTo_();
  if (!to || !pmMailOn_('PM_DIGEST_ON')) return;
  try {
    const watchIds = pmWatchIds_();
    const rows = pmFetchTopRaw_(PM_ALERT_PAGES).map(pmAlertRow_).filter(Boolean);
    const sc = pmScoresFor_(rows.filter(function (r) { return watchIds.indexOf(r.id) < 0; }).slice(0, 150));
    const rel = function (r) { return watchIds.indexOf(r.id) >= 0 || (sc[r.ev] || 0) >= 2; };
    // ① あなた向けで24時間に大きく動いたもの (イベントごとに1つ・上位8)
    const best = {};
    rows.filter(function (r) { return rel(r) && r.d1 != null && Math.abs(r.d1) >= 0.05 && r.v24 >= 5000; })
      .forEach(function (r) { const b = best[r.ev]; if (!b || Math.abs(r.d1) > Math.abs(b.d1)) best[r.ev] = r; });
    const movers = Object.keys(best).map(function (k) { return best[k]; }).sort(function (a, b) { return Math.abs(b.d1) - Math.abs(a.d1); }).slice(0, 8);
    // ② ウォッチの今
    const watch = rows.filter(function (r) { return watchIds.indexOf(r.id) >= 0; });
    // ③ 新しく出てきたあなた向けの市場 (台帳で初めて見たのが24時間以内)
    let fresh = [];
    try {
      const cat = pmLoadCatalog_(), since = Date.now() - 86400000;
      const seenEv = {};
      fresh = rows.filter(function (r) {
        const c = cat.m[r.id];
        if (!c || !c.f || Date.parse(c.f) < since || (sc[r.ev] || 0) < 2 || seenEv[r.ev]) return false;
        seenEv[r.ev] = 1; return true;
      }).slice(0, 8);
    } catch (e) {}
    const st = pmStatus_();
    const ja = pmJaMap_([].concat.apply([], movers.concat(watch, fresh).map(function (r) { return [r.et, r.g, r.q].concat(r.o); })));
    const pt = function (d) { return d == null ? '' : (d >= 0 ? '▲' : '▼') + Math.abs(Math.round(d * 1000) / 10) + 'pt'; };
    const line = function (r) { return pmLabelJa_(r, ja) + ' … ' + pmYesJa_(r, ja) + ' ' + pmPctJa_(r.p) + (r.d1 != null ? ' (24時間 ' + pt(r.d1) + ')' : '') + ' ・ 出来高 ' + pmMoneyJa_(r.v24); };
    const sec = function (title, list, empty) { return '■ ' + title + '\n' + (list.length ? list.map(function (r) { return '・' + line(r) + '\n  https://polymarket.com/event/' + encodeURIComponent(r.es); }).join('\n') : '・' + empty) + '\n'; };
    const day = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M月d日');
    let mac = null;
    try { mac = pmMacroSection_(); } catch (e) { Logger.log('天気図をまとめに入れられません: ' + e); }
    let ml = null, flow = null, optS = null, newsS = null, usS = null, deals = null, hl2S = null, fundS = null, okxS = null, cgS = null, cmpS = null, cotS = null, chS = null, snapS = null, secS = null;
    if (ntf_().kalshi) { try { cmpS = pmCmpSection_(); } catch (e) { Logger.log('Kalshi とのずれをまとめに入れられません: ' + e); } }
    if (ntf_().dCot) { try { cotS = pmCotSection_(); } catch (e) { Logger.log('CME の建玉 (CFTC) をまとめに入れられません: ' + e); } }
    if (ntf_().dChain) { try { chS = pmChainSection_(); } catch (e) { Logger.log('オンチェーンをまとめに入れられません: ' + e); } }
    if (ntf_().dNews) { try { newsS = pmNewsSection_(); } catch (e) { Logger.log('ニュースをまとめに入れられません: ' + e); } }
    if (ntf_().dSnap) { try { snapS = pmSnapSection_(); } catch (e) { Logger.log('ガバナンス投票をまとめに入れられません: ' + e); } }
    if (ntf_().dSec) { try { secS = pmSecSection_(); } catch (e) { Logger.log('SEC の届出をまとめに入れられません: ' + e); } }
    if (ntf_().dFund) { try { fundS = pmFundSection_(); } catch (e) { Logger.log('資金調達をまとめに入れられません: ' + e); } }
    if (ntf_().dHl2) { try { hl2S = pmHl2Section_(); } catch (e) { Logger.log('Hyperliquid の金庫・大口をまとめに入れられません: ' + e); } }
    if (ntf_().dOkx) { try { okxS = pmOkxSection_(); } catch (e) { Logger.log('取引所の先物 (OKX) をまとめに入れられません: ' + e); } }
    if (ntf_().dCg) { try { cgS = pmCgSection_(); } catch (e) { Logger.log('暗号資産の市場全体をまとめに入れられません: ' + e); } }
    if (ntf_().dOpt) { try { optS = pmOptSection_(); } catch (e) { Logger.log('オプション市場をまとめに入れられません: ' + e); } }
    if (ntf_().dMacro) { try { ml = mac ? pmMacroList_(mac.res) : null; } catch (e) { Logger.log('マクロ指標の一覧をまとめに入れられません: ' + e); } }
    if (ntf_().dUs) { try { usS = pmUsSection_(); } catch (e) { Logger.log('米国のお金の流れをまとめに入れられません: ' + e); } }
    if (ntf_().dFlow) { try { flow = pmFlowSection_(); } catch (e) { Logger.log('お金の流れをまとめに入れられません: ' + e); } }
    if (ntf_().dDeals) { try { deals = pmDealsSection_(); } catch (e) { Logger.log('ハッキング・ペッグ・DEX をまとめに入れられません: ' + e); } }
    const text = day + ' のまとめ\n\n' + (mac ? mac.text + '\n' : '')
      + '■■ ポリマーケット (あなた向け・ウォッチ中の市場)\n\n'
      + sec('24時間で大きく動いた市場', movers, '大きな動きはありませんでした') + '\n'
      + sec('ウォッチ中の市場', watch, 'ウォッチ中の市場はありません (アプリで ☆ を押すと入ります)') + '\n'
      + sec('新しく出てきた市場', fresh, 'ありませんでした') + '\n'
      + (cmpS ? cmpS.text + '\n' : '')
      + (newsS ? newsS.text + '\n' : '') + (fundS ? fundS.text + '\n' : '') + (snapS ? snapS.text + '\n' : '') + (secS ? secS.text + '\n' : '')
      + (ml ? ml.text + '\n' : '') + (usS ? usS.text + '\n' : '') + (hl2S ? hl2S.text + '\n' : '') + (okxS ? okxS.text + '\n' : '') + (cotS ? cotS.text + '\n' : '') + (chS ? chS.text + '\n' : '') + (cgS ? cgS.text + '\n' : '') + (optS ? optS.text + '\n' : '') + (flow ? flow.text + '\n' : '') + (deals ? deals.text + '\n' : '')
      + '■ 記録の状況\n・台帳 ' + st.markets + '件 ／ 決着済み ' + st.resolved + '件' + (st.since ? ' ／ ' + st.since + ' から記録中' : '') + (st.error ? '\n・⚠ ' + st.error : '') + pmHealthLine_() + '\n\n'
      + '※ ポリマーケット記録アプリが毎朝' + PM_DIGEST_HOUR + '時に送っています。売買はしていません。';
    const h = function (title, list, empty) {
      return '<tr><td style="padding:14px 0 4px;font-weight:700;font-size:15px">' + title + '</td></tr>'
        + (list.length ? list.map(function (r) {
          return '<tr><td style="padding:6px 0;border-bottom:1px solid #f1f5f9;font-size:14px">' + esc(pmLabelJa_(r, ja))
            + '<div style="color:#374151">' + esc(pmYesJa_(r, ja)) + ' <b>' + pmPctJa_(r.p) + '</b> ' + (r.d1 != null ? '<span style="color:' + (r.d1 >= 0 ? '#15803d' : '#b91c1c') + '">' + pt(r.d1) + '</span>' : '')
            + ' ・ 出来高 ' + pmMoneyJa_(r.v24) + ' ・ <a href="https://polymarket.com/event/' + esc(encodeURIComponent(r.es)) + '">開く</a></div></td></tr>';
        }).join('') : '<tr><td style="color:#6b7280;font-size:13px">' + empty + '</td></tr>');
    };
    MailApp.sendEmail({
      to: to, subject: '【ポリマーケット】' + day + 'のまとめ' + (mac ? ' ' + mac.sky[1] + mac.sky[2] : '') + (movers.length ? ' — 大きな動き' + movers.length + '件' : ''), body: text,
      htmlBody: pmMailHtml_('🗞 ' + day + ' のまとめ', (mac ? '<tr><td style="padding:6px 0 2px;font-weight:700;font-size:15px">🌐 相場の天気図</td></tr>' + mac.html : '') + h('📈 24時間で大きく動いた市場', movers, '大きな動きはありませんでした')
        + h('⭐ ウォッチ中の市場', watch, 'ウォッチ中の市場はありません') + h('🆕 新しく出てきた市場', fresh, 'ありませんでした')
        + (cmpS ? cmpS.html : '') + (newsS ? newsS.html : '') + (fundS ? fundS.html : '') + (snapS ? snapS.html : '') + (secS ? secS.html : '') + (ml ? ml.html : '') + (usS ? usS.html : '') + (hl2S ? hl2S.html : '') + (okxS ? okxS.html : '') + (cotS ? cotS.html : '') + (chS ? chS.html : '') + (cgS ? cgS.html : '') + (optS ? optS.html : '') + (flow ? flow.html : '') + (deals ? deals.html : '')),
    });
    props.setProperty('PM_DIGEST_LAST', new Date().toISOString());
    if (cotS && cotS.rep) props.setProperty('COT_DIGEST_REP', cotS.rep);   // この週報はまとめに入れた (次からは1行だけ)
    hbOk_('digest');
  } catch (e) {
    props.setProperty('PM_LAST_ERROR', new Date().toISOString() + ' 毎朝のまとめ: ' + String(e));
    hbErr_('digest', e);
    Logger.log('毎朝のまとめに失敗: ' + e);
  }
}

/** アプリの「テスト送信」 */
function pmMailTest_() {
  const to = pmMailTo_();
  if (!to) return { ok: false, error: '送り先のメールアドレスが未設定です' };
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】テスト送信', body: 'ポリマーケット記録アプリからのテストです。このメールが届いていれば、急変の通知と毎朝のまとめもここに届きます。',
    htmlBody: pmMailHtml_('✅ テスト送信', '<tr><td style="font-size:14px">このメールが届いていれば、急変の通知と毎朝のまとめもここに届きます。</td></tr>') });
  return { ok: true, to: to };
}

// =====================================================================
//  週1回の AI 総まとめ (毎週日曜の朝・pmDigest の後)
//    新しいトリガーは足さない: 毎朝8時の pmDigest が、日曜 (日本時間) ならまとめメールの後に pmWeeklyMaybe_ を呼ぶ。
//    入力は pmReport_({ days: 7 }) の Markdown (先頭の依頼文は外す・節ごと/全体に上限)。Gemini は1週に1回 (pmGemini_・1日の上限に数える)
//    ドライブに weekly-YYYY-MM-DD.json { at, from, to, text, src } と weekly-index.json [日付…] (新しい順・52件)
//    PM_WEEKLY_ON (既定オン)・PM_WEEKLY_LAST (送った日)・PM_WEEKLY_NOW (アプリの「今すぐ作る」の時刻)
// =====================================================================
const WEEKLY_IN_MAX = 60000;      // Gemini に渡す記録の上限 (文字)
const WEEKLY_PART_MAX = 9000;     // 節ごとの上限 (文字)
const WEEKLY_OUT_MAX = 2400;      // 出てきた文の上限 (1,800字以内を頼んだうえで、念のため)
const WEEKLY_NOW_GAP = 10 * 60000;   // 「今すぐ作る」は10分に1回まで
const WEEKLY_PROMPT = 'あなたは、経済と暗号資産の記録を読んで「今週のまとめ」を書くアナリストです。読者は専門家ではない日本の人で、この情報で売買はしません。世の中の流れを知りたいだけです。\n'
  + '入力は、読者のアプリが自動で集めた1週間分の記録 (Markdown) です。予測市場 (Polymarket・Kalshi)、マクロ (金利・景気・ドル)、暗号資産の先物とオプション、お金の流れ (DefiLlama・ステーブルコイン・CoinGecko)、米国のお金の量 (財務省・NY連銀)、ニュースと公式発表、資金調達が入っています (無い部分もあります)。\n'
  + '今週の全体を、次の形でやさしい日本語で書いてください。\n'
  + '■ 今週の要点\n・いちばん大事な変化を3〜5個。それぞれ数字を入れる\n'
  + '■ 分野ごと\n・予測市場: …\n・マクロと米国のお金: …\n・暗号資産の先物・オプション: …\n・お金の流れ・資金調達: …\n・ニュース: …\n(それぞれ1〜2文で短く。記録が無い分野は「記録がありません」)\n'
  + '■ 来週の注目\n・記録にある予定 (経済の発表・会合・決着の日など) と、まだ答えが出ていない問い\n'
  + '■ 気になる食い違い\n・記録どうしで食い違うところ (例: 予測市場と別の指標が逆を向いている)。無ければこの見出しごと書かない\n'
  + 'ルール:\n'
  + '・数字は入力にあるものだけを使う。自分で数字を作らない\n'
  + '・推し量って書く時は「推測」と書く\n'
  + '・投資の助言や、買う・売るのすすめはしない\n'
  + '・全体で1,800字以内\n'
  + '・見出しは「■」、箇条書きは「・」で始める。Markdown の記号 (#、*、|) や表は使わない\n'
  + '出力は JSON {"text": "まとめの本文"} だけにしてください。';

/** 日本時間で日曜か */
function pmIsSundayJst_(t) { return new Date(Number(t) + 9 * 3600000).getUTCDay() === 0; }   // 日本時間に夏時間は無い
/** 「11/16〜11/22」 */
function pmWeekLabel_(from, to) { const f = function (d) { return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); }; return f(from) + '〜' + f(to); }
/** Gemini に渡す記録: レポートの節 (## から) だけを、節ごと・全体に上限をつけて */
function pmWeeklyInput_() {
  const r = pmReport_({ days: 7 });
  const t = String(r.text || ''), i = t.indexOf('\n## ');
  const secs = (i >= 0 ? t.slice(i + 1) : t).split(/\n(?=## )/);
  let out = '', cut = 0;
  secs.forEach(function (s) {
    if (s.length > WEEKLY_PART_MAX) { s = s.slice(0, WEEKLY_PART_MAX) + '\n(長いので、ここから先は省きました)'; cut++; }
    if (out.length + s.length + 1 > WEEKLY_IN_MAX) { cut++; return; }
    out += (out ? '\n' : '') + s;
  });
  return { text: out, chars: out.length, raw: t.length, cut: cut, from: r.from, to: r.to, parts: secs.length };
}
/** Gemini の答えを、メールと画面に出せる形に (制御文字を除き、長すぎれば行の切れ目で切る) */
function pmWeeklyClean_(s) {
  s = String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > WEEKLY_OUT_MAX) { const k = s.lastIndexOf('\n', WEEKLY_OUT_MAX); s = s.slice(0, k > WEEKLY_OUT_MAX / 2 ? k : WEEKLY_OUT_MAX).trim() + '\n(長いので省きました)'; }
  return s;
}
/** まとめを作ってドライブに保存し、送り先があればメール。{ ok, weekly, sent } か { ok:false, error } */
function pmWeeklyMake_() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('GEMINI_KEY')) return { ok: false, error: 'Gemini のキーが登録されていないため、週1回のまとめを作れません' };
  if (pmAiDayLeft_() <= 0) return { ok: false, error: '今日の Gemini の上限 (' + PM_AI_DAY_MAX + '回) に達しているため、作れません' };
  const now = Date.now(), to = pmJstDay_(now), from = pmDayAdd_(to, -6);
  const inp = pmWeeklyInput_();
  let res;
  try { res = pmGemini_(WEEKLY_PROMPT, inp.text, 4096); }
  catch (e) { return { ok: false, error: 'Gemini でまとめを作れませんでした: ' + String(e && e.message || e).replace(/key=[^&\s]+/g, 'key=…').slice(0, 160) }; }
  const text = pmWeeklyClean_(res && typeof res === 'object' ? res.text : res);
  if (!text) return { ok: false, error: 'Gemini の答えが空でした' };
  const w = { at: now, from: from, to: to, text: text, src: { from: inp.from, to: inp.to, chars: inp.chars, cut: inp.cut } };
  pmWrite_('weekly-' + to + '.json', JSON.stringify(w));
  let idx = [];
  try { idx = JSON.parse(pmRead_('weekly-index.json') || '[]'); } catch (e) {}
  idx = [to].concat((Array.isArray(idx) ? idx : []).filter(function (d) { return d !== to && /^\d{4}-\d{2}-\d{2}$/.test(d); })).sort().reverse().slice(0, 52);
  pmWrite_('weekly-index.json', JSON.stringify(idx));
  const mailTo = pmMailTo_();
  if (mailTo) {
    const m = pmWeeklyMail_(w);
    MailApp.sendEmail({ to: mailTo, subject: m.subject, body: m.text, htmlBody: m.html });
  }
  return { ok: true, weekly: w, sent: !!mailTo };
}
/** メールの件名・本文 (テキスト / HTML。Gemini の文は必ずエスケープ) */
function pmWeeklyMail_(w) {
  const lab = pmWeekLabel_(w.from, w.to), src = w.src || {};
  const foot = ['期間: ' + w.from + ' 〜 ' + w.to + ' (日本時間)',
    '使った記録の範囲: ' + (src.from || w.from) + ' 〜 ' + (src.to || w.to) + ' のレポート (' + (src.chars || 0).toLocaleString() + '文字' + (src.cut ? '・長い部分は一部省略' : '') + ')',
    '※ AI が記録から書いたまとめです。数字は元の記録で確かめてください。売買の判断には使わないでください'];
  const text = w.text + '\n\n――――\n' + foot.join('\n');
  const rows = w.text.split('\n').filter(function (l) { return l.trim(); }).map(function (l) {
    return /^\s*■/.test(l) ? '<tr><td style="padding:12px 0 2px;font-weight:700;font-size:15px">' + esc(l.trim()) + '</td></tr>' : pmMailRow_(esc(l.trim()));
  }).join('') + foot.map(function (l) { return '<tr><td style="padding:4px 0;font-size:12px;color:#6b7280">' + esc(l) + '</td></tr>'; }).join('');
  return { subject: '【ポリマーケット】今週のまとめ (' + lab + ')', text: text, html: pmMailHtml_('🗞 今週のまとめ (' + esc(lab) + ')', rows) };
}
/** pmDigest の後: 日曜 (日本時間) なら週1回のまとめ。オフ・送り先なし・今週送った後は何もしない */
function pmWeeklyMaybe_() {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  if (!pmIsSundayJst_(now)) return null;
  if (!pmMailTo_() || !pmMailOn_('PM_WEEKLY_ON')) return null;
  const today = pmJstDay_(now), last = props.getProperty('PM_WEEKLY_LAST') || '';
  if (last && last > pmDayAdd_(today, -6)) return null;   // 今週はもう送った
  let r;
  try { r = pmWeeklyMake_(); } catch (e) { r = { ok: false, error: String(e && e.message || e).slice(0, 160) }; }
  if (r.ok) { props.setProperty('PM_WEEKLY_LAST', today); hbOk_('weekly'); }
  else { hbErr_('weekly', r.error); Logger.log('週1回のまとめ: ' + r.error); }
  return r;
}
/** アプリの「今すぐ作る (テスト)」: 日曜でなくても作る (Gemini の上限は守る・10分に1回まで) */
function pmWeeklyNow_() {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  const prev = Number(props.getProperty('PM_WEEKLY_NOW') || 0);
  if (prev && now - prev < WEEKLY_NOW_GAP) return { ok: false, error: '続けて作れません。' + Math.ceil((WEEKLY_NOW_GAP - (now - prev)) / 60000) + '分ほどあけてください' };
  props.setProperty('PM_WEEKLY_NOW', String(now));
  let r;
  try { r = pmWeeklyMake_(); } catch (e) { r = { ok: false, error: String(e && e.message || e).slice(0, 160) }; }
  return r;
}
/** doGet ?action=weekly (&date=YYYY-MM-DD) → { ok, version, ai, weekly (その日か最新・無ければ null), list (新しい順・8件) } */
function pmWeeklyGet_(date) {
  let idx = [];
  try { idx = JSON.parse(pmRead_('weekly-index.json') || '[]'); } catch (e) {}
  if (!Array.isArray(idx)) idx = [];
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : idx[0];
  let w = null;
  if (d && idx.indexOf(d) >= 0) { try { w = JSON.parse(pmRead_('weekly-' + d + '.json') || 'null'); } catch (e) {} }
  return { ok: true, version: GAS_VERSION, ai: !!PropertiesService.getScriptProperties().getProperty('GEMINI_KEY'), weekly: w, list: idx.slice(0, 8) };
}

// =====================================================================
//  マクロ — 金利・お金の量・ドル・不安・物価景気・株商品・暗号資産の指標をまとめて取る
//  (ブラウザから直接取ると不安定なので、サーバーで取ってドライブ「ポリマーケット記録」の macro.json に保存)
//    FRED (fredgraph.csv, キー不要) / Hyperliquid (価格・ファンディング) / DefiLlama (ステーブルコイン) / alternative.me (恐怖と強欲指数)
// =====================================================================

const MACRO_FRED = ['DFF', 'DFEDTARU', 'SOFR', 'IORB', 'DGS2', 'DGS10', 'T10Y2Y', 'WALCL', 'RRPONTSYD', 'WRESBAL', 'WTREGEN',
  'DTWEXBGS', 'DEXJPUS', 'VIXCLS', 'BAMLH0A0HYM2', 'CPIAUCSL', 'CPILFESL', 'UNRATE', 'SP500', 'NASDAQCOM', 'DCOILWTICO'];
const MACRO_DAYS = 500;                 // 取る期間 (日)。前年比・200日平均・サームルール (15か月) に足りる長さ
const MACRO_FRED_TTL = 6 * 3600000;     // FRED は6時間ごとに取り直す (多くは1日1回の更新)
const MACRO_FAST_TTL = 30 * 60000;      // 価格などは30分ごと
const MACRO_COINS = ['BTC', 'ETH', 'HYPE', 'PAXG'];

function macroFetchText_(url, opt) {
  let err;
  for (let i = 0; i < 2; i++) {
    try {
      const res = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true }, opt || {}));
      if (res.getResponseCode() === 200) return res.getContentText();
      err = new Error(res.getResponseCode() + ': ' + url);
    } catch (e) { err = e; }
    Utilities.sleep(800);
  }
  throw err;
}
/** FRED の CSV → [[日付, 値], ...] (空の値は飛ばす) */
function macroParseCsv_(text) {
  return String(text || '').split(/\r?\n/).slice(1).map(function (l) {
    const c = l.split(',');
    const v = Number(c[1]);
    return c[0] && c[1] && c[1] !== '.' && !isNaN(v) ? [c[0], v] : null;
  }).filter(Boolean);
}
function macroFred_(id) {
  const since = Utilities.formatDate(new Date(Date.now() - MACRO_DAYS * 86400000), 'Asia/Tokyo', 'yyyy-MM-dd');
  return macroParseCsv_(macroFetchText_('https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + id + '&cosd=' + since));
}
function macroHl_(body) {
  return JSON.parse(macroFetchText_('https://api.hyperliquid.xyz/info', { method: 'post', contentType: 'application/json', payload: JSON.stringify(body) }));
}
/** 暗号資産: 日足の終値 (Hyperliquid) と、いまの価格・ファンディング */
function macroCrypto_() {
  const out = { series: {}, now: {} };
  const meta = macroHl_({ type: 'metaAndAssetCtxs' });
  const names = meta[0].universe.map(function (u) { return u.name; });
  MACRO_COINS.forEach(function (c) {
    const i = names.indexOf(c);
    if (i < 0) return;
    const x = meta[1][i];
    out.now[c] = { px: Number(x.markPx), prev: Number(x.prevDayPx), funding: Number(x.funding), oi: Number(x.openInterest) * Number(x.markPx) };
    try {
      const cs = macroHl_({ type: 'candleSnapshot', req: { coin: c, interval: '1d', startTime: Date.now() - MACRO_DAYS * 86400000, endTime: Date.now() } });
      out.series[c] = cs.map(function (k) { return [Utilities.formatDate(new Date(k.t), 'Asia/Tokyo', 'yyyy-MM-dd'), Number(k.c)]; });
    } catch (e) { Logger.log(c + ' の日足を取得できません: ' + e); }
  });
  return out;
}
function macroStable_() {
  const a = JSON.parse(macroFetchText_('https://stablecoins.llama.fi/stablecoincharts/all'));
  return a.slice(-MACRO_DAYS).map(function (r) {
    return [Utilities.formatDate(new Date(Number(r.date) * 1000), 'Asia/Tokyo', 'yyyy-MM-dd'), Math.round((r.totalCirculating || r.totalCirculatingUSD || {}).peggedUSD || 0)];
  }).filter(function (r) { return r[1] > 0; });
}
function macroFng_() {
  const d = JSON.parse(macroFetchText_('https://api.alternative.me/fng/?limit=' + MACRO_DAYS));
  return (d.data || []).map(function (r) { return [Utilities.formatDate(new Date(Number(r.timestamp) * 1000), 'Asia/Tokyo', 'yyyy-MM-dd'), Number(r.value)]; }).reverse();
}

/** 保存してあるものが古ければ取り直す。force なら必ず取り直す。失敗した部分は前回の値を使う */
function macroData_(force) {
  let cur = {};
  try { cur = pmLoadJson_('macro.json') || {}; } catch (e) { cur = {}; }
  const now = Date.now();
  const errors = [];
  let changed = false;
  if (force || !cur.fredAt || now - cur.fredAt > MACRO_FRED_TTL) {
    const fred = cur.fred || {};
    MACRO_FRED.forEach(function (id) {
      try { const s = macroFred_(id); if (s.length) fred[id] = s; } catch (e) { errors.push('FRED ' + id); }
    });
    try { const s = macroStable_(); if (s.length) cur.stable = s; } catch (e) { errors.push('ステーブルコイン'); }
    cur.fred = fred; cur.fredAt = now; changed = true;
  }
  if (force || !cur.fastAt || now - cur.fastAt > MACRO_FAST_TTL) {
    try { cur.crypto = macroCrypto_(); } catch (e) { errors.push('暗号資産 (Hyperliquid)'); }
    try { const f = macroFng_(); if (f.length) cur.fng = f; } catch (e) { errors.push('恐怖と強欲指数'); }
    cur.fastAt = now; changed = true;
  }
  if (errors.length) cur.errors = errors; else delete cur.errors;
  if (changed) { try { pmWrite_('macro.json', JSON.stringify(cur)); } catch (e) { Logger.log('macro.json を保存できません: ' + e); } }
  const us = usForMacro_();   // 財務省・NY連銀の日次の系列 (あれば天気図の「正味の流動性」などが日次になる。macro.json には入れない)
  if (us) cur.us = us; else delete cur.us;
  return cur;
}
/** トリガー (1時間ごとの記録) からも温めておく */
function macroRefresh() { try { macroData_(false); } catch (e) { Logger.log('マクロの取得に失敗: ' + e); } }
/* ===== マクロの計算 (この囲みの中は index.html と gas/Code.gs でまったく同じ内容にする。画面に関わるものは入れない) ===== */
const mcLast = s => s && s.length ? s[s.length-1] : null;
/** n日前 (以前で一番近い) の値 */
function mcAgo(s, days){
  if(!s || !s.length) return null;
  const t = Date.parse(mcLast(s)[0]) - days*86400000;
  for(let i=s.length-1;i>=0;i--) if(Date.parse(s[i][0]) <= t) return s[i];
  return null;
}
function mcYoY(s){ const l = mcLast(s), a = mcAgo(s, 360); return l && a ? (l[1]/a[1]-1)*100 : null; }
function mcMA(s, n){ if(!s || s.length < n) return null; let x = 0; for(let i=s.length-n;i<s.length;i++) x += s[i][1]; return x/n; }
/** 単位を「10億ドル」にそろえる (FRED は系列によって100万ドル単位) */
function mcBil(s){ if(!s || !s.length) return s; const v = Math.abs(mcLast(s)[1]); return v > 100000 ? s.map(r=>[r[0], r[1]/1000]) : s; }
function mcMoney(bil){
  if(bil == null || isNaN(bil)) return "-";
  const v = bil*1e9, a = Math.abs(v);
  if(a >= 1e12) return (v/1e12).toFixed(2) + "兆ドル";
  if(a >= 1e8) return Math.round(v/1e8).toLocaleString() + "億ドル";
  return Math.round(v).toLocaleString() + "ドル";
}
const mcPct = (x, d) => x == null || isNaN(x) ? "-" : (x >= 0 ? "+" : "") + x.toFixed(d == null ? 1 : d) + "%";
const mcBp = x => x == null || isNaN(x) ? "-" : (x >= 0 ? "+" : "") + Math.round(x*100) + "bp";
const mcNum = (x, d) => x == null || isNaN(x) ? "-" : Number(x).toLocaleString(undefined, { minimumFractionDigits: d||0, maximumFractionDigits: d||0 });
const mcDate = s => { const d = new Date(s + "T00:00:00Z"); return isNaN(d) ? "" : `${d.getUTCMonth()+1}/${d.getUTCDate()}`; };
/** 正味の流動性 = FRB総資産 − 財務省口座 − リバースレポ (週ごと) */
function mcNetLiq(f){
  const w = mcBil(f.WALCL), t = mcBil(f.WTREGEN), r = mcBil(f.RRPONTSYD);
  if(!w || !t || !r) return null;
  const at = (s, d) => { let v = null; for(const x of s){ if(x[0] <= d) v = x[1]; else break; } return v; };
  return w.map(([d, v])=>{ const a = at(t, d), b = at(r, d); return a == null || b == null ? null : [d, v - a - b]; }).filter(Boolean);
}
/** 日次の系列 (財務省・NY連銀。サーバーが D.us に入れる)。4週間前と比べられる長さがある時だけ使い、無ければ null (週ごとの FRED に戻す) */
function mcDaily(D, k){
  const s = D && D.us && D.us[k];
  return s && s.length >= 2 && Date.parse(mcLast(s)[0]) - Date.parse(s[0][0]) >= 30*86400000 ? s : null;
}
/* 指標の定義: id, テーマ, 名前, 用語, 計算 (データ → {v 値, sub 変化, s 推移, d 日付, sig 'g'|'y'|'r', why 理由}) */
const MC_THEMES = [["rate","🏦 金利"],["money","💧 お金の量"],["fx","💱 ドルと円"],["fear","😨 不安の度合い"],["econ","📊 物価と景気"],["mkt","📈 株と商品"],["crypto","🪙 暗号資産"]];
const MC_DEFS = [
  { id:"ff", th:"rate", n:"政策金利 (FF金利)", t:"ffrate", f:D=>{ const s = D.fred.DFF, l = mcLast(s), a = mcAgo(s, 91), up = mcLast(D.fred.DFEDTARU);
      return l && { v: l[1].toFixed(2) + "%", sub: (up ? `目標の上限 ${up[1].toFixed(2)}%` : "") + (a ? ` ／ 3か月 ${mcBp(l[1]-a[1])}` : ""), s, d: l[0] }; } },
  { id:"sofr", th:"rate", n:"SOFR − IORB", t:"sofr", f:D=>{ const s = D.fred.SOFR, i = mcLast(D.fred.IORB), l = mcLast(s); if(!l || !i) return null;
      const sp = l[1] - i[1];
      return { v: mcBp(sp), sub: `SOFR ${l[1].toFixed(2)}% ／ IORB ${i[1].toFixed(2)}%`, s, d: l[0],
        sig: sp > 0 ? "r" : sp > -0.05 ? "y" : "g", why: sp > 0 ? "SOFR が IORB を上回っている: 短期のお金がひっ迫気味" : sp > -0.05 ? "差が小さい: 短期のお金にやや余裕が少ない" : "短期のお金は落ち着いている" }; } },
  { id:"dgs2", th:"rate", n:"2年国債利回り", t:"yield", f:D=>{ const s = D.fred.DGS2, l = mcLast(s), a = mcAgo(s, 30);
      return l && { v: l[1].toFixed(2) + "%", sub: a ? `1か月 ${mcBp(l[1]-a[1])} (政策金利の予想を映す)` : "", s, d: l[0] }; } },
  { id:"dgs10", th:"rate", n:"10年国債利回り", t:"yield", f:D=>{ const s = D.fred.DGS10, l = mcLast(s), a = mcAgo(s, 30); if(!l) return null; const ch = a ? l[1]-a[1] : 0;
      return { v: l[1].toFixed(2) + "%", sub: a ? `1か月 ${mcBp(ch)}` : "", s, d: l[0],
        sig: ch > 0.3 ? "r" : ch < -0.3 ? "g" : "y", why: ch > 0.3 ? "1か月で大きく上昇: 株や暗号資産には逆風になりやすい" : ch < -0.3 ? "1か月で大きく低下: 借りる費用が下がる (景気不安の場合も)" : "大きな動きはない" }; } },
  { id:"curve", th:"rate", n:"長短金利差 (10年−2年)", t:"curve", f:D=>{ const s = D.fred.T10Y2Y, l = mcLast(s), a = mcAgo(s, 91); if(!l) return null;
      return { v: mcBp(l[1]).replace("+",""), sub: a ? `3か月前 ${Math.round(a[1]*100)}bp` : "", s, d: l[0],
        sig: l[1] < 0 ? "r" : l[1] < 0.5 ? "y" : "g", why: l[1] < 0 ? "逆イールド: 景気後退の前触れとされる形" : l[1] < 0.5 ? "差が小さい: 逆イールドからの戻り途中など、景気の転換点に注意" : "普通の形 (長期のほうが高い)" }; } },
  { id:"netliq", th:"money", n:"正味の流動性", t:"netliq", f:D=>{ const dl = mcDaily(D, "netliq"), s = dl || mcNetLiq(D.fred), l = mcLast(s), a = mcAgo(s, 28); if(!l) return null; const ch = a ? l[1]-a[1] : 0;
      return { v: mcMoney(l[1]), sub: (a ? `4週 ${ch >= 0 ? "+" : ""}${mcMoney(ch)}` : "") + (dl ? " ・ 日次" : ""), s, d: l[0],
        sig: ch > 50 ? "g" : ch < -50 ? "r" : "y", why: ch > 50 ? "市場のお金が増えている: リスク資産に追い風" : ch < -50 ? "市場のお金が減っている: リスク資産に逆風" : "大きな変化はない" }; } },
  { id:"walcl", th:"money", n:"FRB 総資産", t:"walcl", f:D=>{ const s = mcBil(D.fred.WALCL), l = mcLast(s), a = mcAgo(s, 28); if(!l) return null;
      return { v: mcMoney(l[1]), sub: a ? `4週 ${l[1]-a[1] >= 0 ? "+" : ""}${mcMoney(l[1]-a[1])}` + (l[1] < a[1] ? " (量的引き締め中)" : "") : "", s, d: l[0] }; } },
  { id:"rrp", th:"money", n:"リバースレポ残高", t:"rrp", f:D=>{ const dl = mcDaily(D, "rrp"), s = dl || mcBil(D.fred.RRPONTSYD), l = mcLast(s), a = mcAgo(s, 30); if(!l) return null;
      return { v: mcMoney(l[1]), sub: (a ? `1か月 ${l[1]-a[1] >= 0 ? "+" : ""}${mcMoney(l[1]-a[1])}` + (l[1] < 50 ? " ・ ほぼ使い切り" : "") : "") + (dl ? " ・ 日次" : ""), s, d: l[0] }; } },
  { id:"res", th:"money", n:"準備預金", t:"reserves", f:D=>{ const s = mcBil(D.fred.WRESBAL), l = mcLast(s), a = mcAgo(s, 28); if(!l) return null;
      return { v: mcMoney(l[1]), sub: a ? `4週 ${l[1]-a[1] >= 0 ? "+" : ""}${mcMoney(l[1]-a[1])}` : "", s, d: l[0] }; } },
  { id:"tga", th:"money", n:"財務省口座 (TGA)", t:"tga", f:D=>{ const dl = mcDaily(D, "tga"), s = dl || mcBil(D.fred.WTREGEN), l = mcLast(s), a = mcAgo(s, 28); if(!l) return null; const ch = a ? l[1]-a[1] : 0;
      return { v: mcMoney(l[1]), sub: (a ? `4週 ${ch >= 0 ? "+" : ""}${mcMoney(ch)}` : "") + (dl ? " ・ 日次" : ""), s, d: l[0],
        sig: ch > 150 ? "r" : ch < -150 ? "g" : null, why: ch > 150 ? "政府の口座にお金が集まり、市場から吸い上げている" : ch < -150 ? "政府の支払いで市場にお金が戻っている" : "" }; } },
  { id:"dxy", th:"fx", n:"ドル指数 (広義)", t:"dxy", f:D=>{ const s = D.fred.DTWEXBGS, l = mcLast(s), a = mcAgo(s, 30); if(!l) return null; const ch = a ? (l[1]/a[1]-1)*100 : 0;
      return { v: mcNum(l[1], 1), sub: a ? `1か月 ${mcPct(ch)}` : "", s, d: l[0],
        sig: ch > 2 ? "r" : ch < -2 ? "g" : "y", why: ch > 2 ? "ドル高が進んでいる: リスク資産に逆風" : ch < -2 ? "ドル安が進んでいる: リスク資産に追い風" : "大きな動きはない" }; } },
  { id:"jpy", th:"fx", n:"ドル円", t:"usdjpy", f:D=>{ const s = D.fred.DEXJPUS, l = mcLast(s), a = mcAgo(s, 30); if(!l) return null; const ch = a ? (l[1]/a[1]-1)*100 : 0;
      return { v: mcNum(l[1], 2) + "円", sub: a ? `1か月 ${mcPct(ch)} (${ch >= 0 ? "円安" : "円高"})` : "", s, d: l[0],
        sig: ch < -4 ? "r" : null, why: ch < -4 ? "急な円高: 円キャリートレードの巻き戻しで相場が揺れることがある" : "" }; } },
  { id:"vix", th:"fear", n:"VIX (恐怖指数)", t:"vix", f:D=>{ const s = D.fred.VIXCLS, l = mcLast(s); if(!l) return null;
      return { v: mcNum(l[1], 1), sub: "15以下: 落ち着き ／ 30超: 強い不安", s, d: l[0],
        sig: l[1] < 15 ? "g" : l[1] <= 25 ? "y" : "r", why: l[1] < 15 ? "市場は落ち着いている" : l[1] <= 25 ? "やや不安" : "強い不安 (リスクオフ)" }; } },
  { id:"hy", th:"fear", n:"ハイイールド債スプレッド", t:"hy", f:D=>{ const s = D.fred.BAMLH0A0HYM2, l = mcLast(s), a = mcAgo(s, 30); if(!l) return null;
      return { v: l[1].toFixed(2) + "%", sub: a ? `1か月 ${mcBp(l[1]-a[1])}` : "", s, d: l[0],
        sig: l[1] < 3.5 ? "g" : l[1] <= 5 ? "y" : "r", why: l[1] < 3.5 ? "倒産の心配は小さい" : l[1] <= 5 ? "やや心配が出ている" : "倒産の心配が強い (リスクオフ)" }; } },
  { id:"cpi", th:"econ", n:"CPI (前年比)", t:"cpi", f:D=>{ const s = D.fred.CPIAUCSL; if(!s || s.length < 14) return null;
      const y = s.slice(12).map((r,i)=>[r[0], (r[1]/s[i][1]-1)*100]), l = mcLast(y), p = y[y.length-2];
      return { v: l[1].toFixed(1) + "%", sub: p ? `前の月 ${p[1].toFixed(1)}% ／ FRB の目標 2%` : "", s: y, d: l[0], mon: true,
        sig: l[1] <= 2.5 ? "g" : l[1] <= 3.5 ? "y" : "r", why: l[1] <= 2.5 ? "物価は目標に近い" : l[1] <= 3.5 ? "目標よりやや高い" : "物価が高い: 利下げしにくい" }; } },
  { id:"core", th:"econ", n:"コアCPI (前年比)", t:"core", f:D=>{ const s = D.fred.CPILFESL; if(!s || s.length < 14) return null;
      const y = s.slice(12).map((r,i)=>[r[0], (r[1]/s[i][1]-1)*100]), l = mcLast(y), p = y[y.length-2];
      return { v: l[1].toFixed(1) + "%", sub: p ? `前の月 ${p[1].toFixed(1)}%` : "", s: y, d: l[0], mon: true }; } },
  { id:"unrate", th:"econ", n:"失業率", t:"unrate", f:D=>{ const s = D.fred.UNRATE; if(!s || s.length < 15) return null;
      const l = mcLast(s), avg3 = (s[s.length-1][1] + s[s.length-2][1] + s[s.length-3][1]) / 3;
      const min12 = Math.min(...s.slice(-15, -3).map(r=>r[1])), sahm = avg3 - min12;
      return { v: l[1].toFixed(1) + "%", sub: `サームルールの値 ${sahm >= 0 ? "+" : ""}${sahm.toFixed(2)} (0.5で景気後退のサイン)`, s, d: l[0], mon: true,
        sig: sahm >= 0.5 ? "r" : sahm >= 0.3 ? "y" : "g", why: sahm >= 0.5 ? "サームルールに達した: 景気後退のサイン" : sahm >= 0.3 ? "失業率がじわりと上昇" : "雇用は安定" }; } },
  ...[["sp500","S&P500","SP500","sp500"],["nasdaq","ナスダック","NASDAQCOM","nasdaq"]].map(([id,n,k,t])=>({ id, th:"mkt", n, t, f:D=>{
      const s = D.fred[k], l = mcLast(s), a = mcAgo(s, 30), ma = mcMA(s, 200); if(!l) return null;
      return { v: mcNum(l[1]), sub: (a ? `1か月 ${mcPct((l[1]/a[1]-1)*100)}` : "") + (ma ? ` ／ 200日平均 ${mcNum(ma)}` : ""), s, d: l[0],
        sig: ma ? (l[1] >= ma ? "g" : "r") : null, why: ma ? (l[1] >= ma ? "200日平均より上: 上昇の流れ" : "200日平均より下: 下落の流れ") : "" }; } })),
  { id:"wti", th:"mkt", n:"原油 (WTI)", t:"wti", f:D=>{ const s = D.fred.DCOILWTICO, l = mcLast(s), a = mcAgo(s, 30); if(!l) return null;
      return { v: "$" + mcNum(l[1], 2), sub: a ? `1か月 ${mcPct((l[1]/a[1]-1)*100)}` : "", s, d: l[0] }; } },
  ...[["btc","ビットコイン","BTC","btc"],["eth","イーサリアム","ETH","btc"],["hype","HYPE","HYPE","btc"],["gold","金 (PAXG)","PAXG","gold"]].map(([id,n,k,t])=>({ id, th: id === "gold" ? "mkt" : "crypto", n, t, f:D=>{
      const c = D.crypto || {}, s = (c.series||{})[k], now = (c.now||{})[k]; if(!s && !now) return null;
      const px = now ? now.px : mcLast(s)[1], a = mcAgo(s, 30), ma = mcMA(s, 200);
      const dd = now && now.prev ? (px/now.prev-1)*100 : null;
      return { v: "$" + mcNum(px, px < 100 ? 2 : 0), sub: [dd != null ? `24時間 ${mcPct(dd)}` : "", a ? `1か月 ${mcPct((px/a[1]-1)*100)}` : ""].filter(Boolean).join(" ／ "), s, d: s ? mcLast(s)[0] : "",
        sig: id === "gold" ? null : ma ? (px >= ma ? "g" : "r") : null, why: id === "gold" || !ma ? "" : px >= ma ? `200日平均 ($${mcNum(ma)}) より上: 上昇の流れ` : `200日平均 ($${mcNum(ma)}) より下: 下落の流れ` }; } })),
  { id:"stable", th:"crypto", n:"ステーブルコインの総額", t:"stable", f:D=>{ const s = D.stable && D.stable.map(r=>[r[0], r[1]/1e9]), l = mcLast(s), a = mcAgo(s, 30); if(!l) return null; const ch = a ? (l[1]/a[1]-1)*100 : 0;
      return { v: mcMoney(l[1]), sub: a ? `30日 ${mcPct(ch)}` : "", s, d: l[0],
        sig: ch > 1 ? "g" : ch < -1 ? "r" : "y", why: ch > 1 ? "暗号資産にお金が入ってきている" : ch < -1 ? "暗号資産からお金が出ていっている" : "大きな変化はない" }; } },
  { id:"fng", th:"crypto", n:"恐怖と強欲指数", t:"fng", f:D=>{ const s = D.fng, l = mcLast(s); if(!l) return null;
      const lab = l[1] <= 24 ? "極端な恐怖" : l[1] <= 44 ? "恐怖" : l[1] <= 55 ? "中立" : l[1] <= 74 ? "強欲" : "極端な強欲";
      return { v: l[1] + " " + lab, sub: "0: 極端な恐怖 〜 100: 極端な強欲", s, d: l[0],
        sig: l[1] <= 24 ? "y" : l[1] >= 75 ? "r" : "g", why: l[1] <= 24 ? "売られすぎの目安にされる水準 (逆張りの参考)" : l[1] >= 75 ? "買われすぎ・過熱" : "極端ではない" }; } },
  { id:"oi", th:"crypto", n:"建玉 (BTC 先物)", t:"oi", f:D=>{ const s = D.hl && D.hl.BTC; if(!s || s.length < 2) return null;
      const l = s[s.length-1], a = s.length >= 25 ? s[s.length-25] : null;
      const ch = a && a[1] > 0 ? (l[1]/a[1]-1)*100 : null, pc = a && a[3] > 0 ? (l[3]/a[3]-1)*100 : null;
      const others = ["ETH","SOL","HYPE"].map(c=>{ const x = D.hl[c]; if(!x || x.length < 25) return ""; const y = x[x.length-1], z = x[x.length-25]; return z[1] > 0 ? `${c} ${mcPct((y[1]/z[1]-1)*100, 0)}` : ""; }).filter(Boolean);
      return { v: mcMoney(l[1]/1e9), sub: (ch != null ? `24時間 ${mcPct(ch)} ／ 価格 ${mcPct(pc)}` : "記録が24時間分たまると変化を出します") + (others.length ? ` ／ ${others.join("・")}` : ""), s: s.map(r=>[r[0], r[1]]), d: "",
        sig: ch == null ? null : ch >= 15 ? "r" : ch <= -15 ? "y" : "g", why: ch == null ? "" : ch >= 15 ? "建玉が急増: レバレッジが積み上がり、急な値動きの燃料になりやすい" : ch <= -15 ? "建玉が急減: 手じまい・清算が進んだ" : "建玉は落ち着いている" }; } },
  { id:"funding", th:"crypto", n:"ファンディングレート (BTC)", t:"funding", f:D=>{ const n = ((D.crypto||{}).now||{}).BTC; if(!n || n.funding == null) return null;
      const r8 = n.funding*8*100, yr = n.funding*24*365*100, h = ((D.crypto||{}).now||{}).HYPE, e = ((D.crypto||{}).now||{}).ETH;
      return { v: (r8 >= 0 ? "+" : "") + r8.toFixed(4) + "%", sub: `8時間あたり ／ 年率 ${mcPct(yr)}` + (e ? ` ／ ETH ${(e.funding*800).toFixed(4)}%` : "") + (h ? ` ／ HYPE ${(h.funding*800).toFixed(4)}%` : ""), d: "",
        sig: r8 > 0.03 ? "r" : r8 < 0 ? "y" : "g", why: r8 > 0.03 ? "買いが過熱気味" : r8 < 0 ? "売りが優勢" : "落ち着いた水準" }; } },
];
const MC_SIG = { g:"🟢", y:"🟡", r:"🔴" };
function mcEval(def, D){ try{ return def.f(D) || null; }catch(e){ return null; } }
/* ---- 相場の天気図: 信号を重み付きで足して、追い風 (リスクオン) か向かい風 (リスクオフ) かを出す ----
   🟢 = +1 / 🟡 = 0 / 🔴 = −1 に重みを掛けて平均 (−1〜+1)。重みは影響の大きさの目安 (お金の量・不安の度合いを重く) */
const MC_WEIGHT = { netliq:2, vix:2, hy:2, sp500:1.5, unrate:1.5, curve:1, sofr:1, dgs10:1, dxy:1, cpi:1, nasdaq:1, btc:1, stable:1, tga:1, jpy:1, eth:0.5, fng:0.5, funding:0.5, oi:0.5 };
const MC_SKY = [
  [0.4, "☀️", "晴れ", "リスクオン (追い風が強い)"],
  [0.15, "🌤", "晴れ時々くもり", "やや追い風"],
  [-0.15, "⛅", "くもり", "中立 (追い風と向かい風が混在)"],
  [-0.4, "🌧", "雨", "やや向かい風"],
  [-Infinity, "⛈", "嵐", "リスクオフ (向かい風が強い)"],
];
function mcSky(score){ return MC_SKY.find(x=>score >= x[0]); }
function mcScore(ids, res){
  let sum = 0, w = 0, n = 0;
  for(const id of ids){
    const r = res[id], wt = MC_WEIGHT[id];
    if(!wt || !r || !r.sig) continue;
    sum += wt * ({ g:1, y:0, r:-1 }[r.sig]); w += wt; n++;
  }
  return w ? { s: sum / w, n } : null;
}
/** 天気図のまとめ: 全体の点数・空・追い風/向かい風の指標 (重みの大きい順に最大4つ) */
function mcSummary(res){
  const all = mcScore(Object.keys(MC_WEIGHT), res);
  if(!all) return null;
  const pick = sig => Object.keys(MC_WEIGHT).filter(id=>res[id] && res[id].sig === sig).sort((a,b)=>MC_WEIGHT[b]-MC_WEIGHT[a]).slice(0, 4);
  return { all, sky: mcSky(all.s), good: pick("g"), bad: pick("r") };
}
function mcName(id){ return (MC_DEFS.find(d=>d.id === id) || {}).n || id; }
/* ---- 📅 経済カレンダー (FOMC・CPI・雇用統計) と、関連する Polymarket の予想 ----
   日付は公式の発表予定 (federalreserve.gov / bls.gov、2026年11月に確認)。毎年1回、翌年分を足す */
const MC_CAL = [
  // FOMC: 2日目の米東部時間14:00に発表 (日付は2日目)
  ...["2026-12-09","2027-01-27","2027-03-17","2027-04-28","2027-06-09","2027-07-28","2027-09-15","2027-10-27","2027-12-08"].map(d=>({ d, k:"fomc", h:14, m:0 })),
  // CPI: 米東部時間8:30 (ref = 対象の月)
  ...[["2026-11-10","2026-10"],["2026-12-10","2026-11"],["2027-01-13","2026-12"],["2027-02-11","2027-01"],["2027-03-10","2027-02"],["2027-04-13","2027-03"],["2027-05-12","2027-04"],
      ["2027-06-10","2027-05"],["2027-07-14","2027-06"],["2027-08-11","2027-07"],["2027-09-14","2027-08"],["2027-10-14","2027-09"],["2027-11-10","2027-10"],["2027-12-10","2027-11"]].map(([d,ref])=>({ d, ref, k:"cpi", h:8, m:30 })),
  // 雇用統計: 米東部時間8:30
  ...[["2026-11-06","2026-10"],["2026-12-04","2026-11"],["2027-01-08","2026-12"],["2027-02-05","2027-01"],["2027-03-05","2027-02"],["2027-04-02","2027-03"],["2027-05-07","2027-04"],
      ["2027-06-04","2027-05"],["2027-07-02","2027-06"],["2027-08-06","2027-07"],["2027-09-03","2027-08"],["2027-10-08","2027-09"],["2027-11-05","2027-10"],["2027-12-03","2027-11"]].map(([d,ref])=>({ d, ref, k:"jobs", h:8, m:30 })),
];
const MC_CAL_KIND = { fomc:["🏦","FOMC (政策金利の発表)","fomc"], cpi:["🛒","CPI (物価)","cpi"], jobs:["👷","雇用統計","unrate"] };
const MC_MON_EN = ["January","February","March","April","May","June","July","August","September","October","November","December"];
/** 米東部時間 → 発表の時刻 (Date)。夏時間は3月の第2日曜〜11月の第1日曜 */
function mcEtTime(d, h, m){
  const [y, mo, da] = d.split("-").map(Number);
  const nthSun = (mon, n) => { const f = new Date(Date.UTC(y, mon, 1)).getUTCDay(); return 1 + ((7 - f) % 7) + 7*(n-1); };
  const day = Date.UTC(y, mo-1, da);
  const dst = day >= Date.UTC(y, 2, nthSun(2, 2)) && day < Date.UTC(y, 10, nthSun(10, 1));
  return new Date(Date.UTC(y, mo-1, da, h + (dst ? 4 : 5), m));
}
function mcCalUpcoming(n){
  const now = Date.now();
  return MC_CAL.map(e=>Object.assign({ at: mcEtTime(e.d, e.h, e.m) }, e))
    .filter(e=>e.at.getTime() > now - 3*3600000).sort((a,b)=>a.at - b.at).slice(0, n || 6);
}
function mcCalLabel(e){
  const k = MC_CAL_KIND[e.k];
  return e.ref ? `${k[1]} ${Number(e.ref.slice(5))}月分` : k[1];
}
function mcUntil(t){
  const ms = t - Date.now();
  if(ms <= 0) return "発表済み";
  const h = ms/3600000;
  if(h < 24) return "あと" + Math.max(1, Math.round(h)) + "時間";
  return "あと" + Math.floor(h/24) + "日";
}
/* Polymarket で関連する予想市場を探す (日付が近く、言葉が合うイベント) */
function mcCalQueries(e){
  const mon = MC_MON_EN[Number((e.ref || e.d).slice(5,7)) - 1];
  if(e.k === "fomc") return ["Fed decision in " + mon, "Fed interest rates " + mon];
  if(e.k === "cpi") return [mon + " Inflation US", "CPI YoY - " + mon];
  return [mon + " jobs report", "Unemployment rate in " + mon, "US unemployment " + mon];
}
/** public-search の結果から、その発表に合う市場を選ぶ (日付が4日以内・言葉が合う・他の国は除く)。{id,t,s,opts} か null */
function mcCalPick(evs, e){
  const re = { fomc:/fed|interest rate|fomc/i, cpi:/inflation us|cpi/i, jobs:/unemployment|jobs report|payroll/i }[e.k];
  const other = /\b(uk|china|argentina|canada|euro|eurozone|japan|germany|india|brazil|turkey|australia)\b|jolts|pce|ppi/i;
  /* 同じ日に複数ある時の優先: CPI は前年比 (Annual) を、FOMC は「Fed Decision」を先に */
  const prefer = ev => e.k === "cpi" ? (/annual/i.test(ev.title) ? 2 : /yoy/i.test(ev.title) ? 1 : 0) : e.k === "fomc" ? (/fed decision/i.test(ev.title) ? 1 : 0) : 0;
  const day = Date.parse(e.d + "T12:00:00Z");
  const cand = evs.filter(ev=> re.test(ev.title || "") && !other.test(ev.title || "") && !ev.closed && Math.abs((Date.parse(ev.endDate) || 0) - day) <= 4*86400000)
    .sort((a,b)=> prefer(b) - prefer(a) || (Number(b.volume)||0) - (Number(a.volume)||0));
  const ev = cand[0];
  if(!ev) return null;
  const opts = (ev.markets || []).filter(m=>!m.closed).map(m=>{ let p = m.outcomePrices; try{ p = typeof p === "string" ? JSON.parse(p) : p; }catch(x){ p = []; }
      return { id: String(m.id), g: String(m.groupItemTitle || m.question || ""), p: Number((p || [])[0]) }; })
    .filter(o=>!isNaN(o.p)).sort((a,b)=>b.p - a.p);
  return { id: String(ev.id), t: String(ev.title || ""), s: String(ev.slug || ""), opts };
}
/* ===== マクロの計算 ここまで ===== */

// =====================================================================
//  毎朝のまとめに入れる「相場の天気図」と「これからの予定」
// =====================================================================

const MC_JA_DOW = '日月火水木金土';
function mcJstWhen_(d) {
  const t = new Date(d.getTime() + 9 * 3600000);
  return (t.getUTCMonth() + 1) + '/' + t.getUTCDate() + '(' + MC_JA_DOW[t.getUTCDay()] + ') '
    + String(t.getUTCHours()).padStart(2, '0') + ':' + String(t.getUTCMinutes()).padStart(2, '0');
}
/** 天気図と予定の文 (失敗したら null)。昨日から変わった信号も出す */
function pmMacroSection_() {
  const D = macroData_(false);
  D.fred = D.fred || {};
  try { D.hl = hlSeries_(48); } catch (e) {}
  const res = {};
  MC_DEFS.forEach(function (d) { res[d.id] = mcEval(d, D); });
  const sum = mcSummary(res);
  if (!sum) return null;
  const props = PropertiesService.getScriptProperties();
  const now = {};
  Object.keys(res).forEach(function (id) { if (res[id] && res[id].sig) now[id] = res[id].sig; });
  let prev = null;
  try { prev = JSON.parse(props.getProperty('PM_MC_SIG') || 'null'); } catch (e) {}
  const changed = prev && prev.sig ? Object.keys(now).filter(function (id) { return prev.sig[id] && prev.sig[id] !== now[id]; }) : [];
  props.setProperty('PM_MC_SIG', JSON.stringify({ t: Date.now(), sig: now }));
  const reason = function (id) { return mcName(id) + ' (' + (res[id].why || '') + ')'; };
  // これから7日の予定と、3日以内のものは Polymarket の予想
  const cal = mcCalUpcoming(10).filter(function (e) { return e.at.getTime() - Date.now() <= 7 * 86400000; });
  const odds = {};
  cal.forEach(function (e) {
    if (e.at.getTime() - Date.now() > 3 * 86400000) return;
    try {
      const evs = [], seen = {};
      mcCalQueries(e).forEach(function (q) {
        const r = pmFetch_('/public-search?q=' + encodeURIComponent(q) + '&limit_per_type=10&events_status=active');
        ((r && r.events) || []).forEach(function (ev) { if (!seen[ev.id]) { seen[ev.id] = 1; evs.push(ev); } });
      });
      odds[e.k + e.d] = mcCalPick(evs, e);
    } catch (err) { Logger.log('予定の予想市場を探せません: ' + err); }
  });
  const ja = pmJaMap_([].concat.apply([], Object.keys(odds).map(function (k) { return odds[k] ? odds[k].opts.slice(0, 3).map(function (o) { return o.g; }) : []; })));
  const oddsTxt = function (e) {
    const o = odds[e.k + e.d];
    return o && o.opts.length ? ' — Polymarket: ' + o.opts.slice(0, 3).map(function (x) { return (ja[x.g] || x.g) + ' ' + pmPctJa_(x.p); }).join(' ／ ') : '';
  };
  const sky = sum.sky;
  const text = '■ 相場の天気図: ' + sky[1] + ' ' + sky[2] + ' — ' + sky[3] + '\n'
    + (sum.good.length ? '・追い風: ' + sum.good.map(reason).join('、') + '\n' : '')
    + (sum.bad.length ? '・向かい風: ' + sum.bad.map(reason).join('、') + '\n' : '')
    + (changed.length ? '・昨日から変わった信号: ' + changed.map(function (id) { return mcName(id) + ' ' + MC_SIG[prev.sig[id]] + '→' + MC_SIG[now[id]]; }).join('、') + '\n' : '')
    + '\n■ これから7日の予定 (日本時間)\n'
    + (cal.length ? cal.map(function (e) { return '・' + mcJstWhen_(e.at) + ' ' + mcCalLabel(e) + oddsTxt(e); }).join('\n') : '・大きな発表はありません') + '\n';
  const html = '<tr><td style="padding:4px 0 10px"><div style="font-size:22px">' + sky[1] + ' <b>' + esc(sky[2]) + '</b></div>'
    + '<div style="color:#4b5563;font-size:13px">' + esc(sky[3]) + '</div>'
    + (sum.good.length ? '<div style="font-size:13px;margin-top:6px">🟢 追い風: ' + esc(sum.good.map(reason).join('、')) + '</div>' : '')
    + (sum.bad.length ? '<div style="font-size:13px;margin-top:4px">🔴 向かい風: ' + esc(sum.bad.map(reason).join('、')) + '</div>' : '')
    + (changed.length ? '<div style="font-size:13px;margin-top:4px">🔄 昨日から変わった信号: ' + esc(changed.map(function (id) { return mcName(id) + ' ' + MC_SIG[prev.sig[id]] + '→' + MC_SIG[now[id]]; }).join('、')) + '</div>' : '')
    + '</td></tr>'
    + '<tr><td style="padding:10px 0 4px;font-weight:700;font-size:15px">📅 これから7日の予定 (日本時間)</td></tr>'
    + (cal.length ? cal.map(function (e) { return '<tr><td style="padding:4px 0;font-size:14px;border-bottom:1px solid #f1f5f9">' + esc(mcJstWhen_(e.at) + ' ' + mcCalLabel(e)) + '<span style="color:#4b5563">' + esc(oddsTxt(e)) + '</span></td></tr>'; }).join('')
      : '<tr><td style="color:#6b7280;font-size:13px">大きな発表はありません</td></tr>');
  return { text: text, html: html, sky: sky, res: res };
}

// =====================================================================
//  AI に渡す記録 — 毎日まとめて残し、期間を選んで1つの文章 (Markdown) にする
//    daily-YYYY-MM.json … 市場ごとのその日の 始値・終値・高値・安値・24時間出来高 (1時間ごとの記録から毎晩作る)
//    macro-log.json     … 日ごとの天気図 (点数・空・信号・主な値)
//    alerts.json        … 急変の通知の記録 (1年分)
// =====================================================================

function pmJstDay_(t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'yyyy-MM-dd'); }
function pmDayAdd_(ymd, n) { const p = ymd.split('-').map(Number); const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)); return d.toISOString().slice(0, 10); }

/** 毎日 (決着の取り込みの後): まだ要約していない日の記録をまとめ、マクロの日誌に今日の1行を足す */
function pmDailyJobs_() {
  const props = PropertiesService.getScriptProperties();
  hbRun_('daily', function () {
    const today = pmJstDay_(Date.now());
    let day = props.getProperty('PM_DAILY_DONE');
    day = day ? pmDayAdd_(day, 1) : (props.getProperty('PM_FIRST_DAY') || today);
    let n = 0;
    while (day < today && n < 7) {   // 1回に7日分まで (止まっていた分も追いつく)
      pmSummarizeDay_(day);
      props.setProperty('PM_DAILY_DONE', day);
      day = pmDayAdd_(day, 1); n++;
    }
  });
  hbRun_('macrolog', pmMacroLog_);
  hbRun_('llama', llamaLog_);
}
function pmSummarizeDay_(day) {
  const s = pmRead_('snap-' + day + '.json');
  if (!s) return;
  const snap = JSON.parse(s), out = {};
  (snap.rows || []).forEach(function (row) {
    (row.m || []).forEach(function (r) {
      const id = r[0], p = r[1], v = r[2];
      const x = out[id];
      if (!x) out[id] = [p, p, p, p, v];
      else { x[1] = p; if (p > x[2]) x[2] = p; if (p < x[3]) x[3] = p; x[4] = v; }
    });
  });
  const name = 'daily-' + day.slice(0, 7) + '.json';
  const cur = pmLoadJson_(name);
  cur[day] = out;   // [始値, 終値, 高値, 安値, 24時間出来高]
  pmWrite_(name, JSON.stringify(cur));
}
function pmMacroLog_() {
  const D = macroData_(false);
  D.fred = D.fred || {};
  try { D.hl = hlSeries_(48); } catch (e) {}
  const res = {};
  MC_DEFS.forEach(function (d) { res[d.id] = mcEval(d, D); });
  const sum = mcSummary(res);
  if (!sum) return;
  const sig = {}, v = {};
  MC_DEFS.forEach(function (d) { const r = res[d.id]; if (!r) return; if (r.sig) sig[d.id] = r.sig; v[d.id] = r.v; });
  const add = {};
  add[pmJstDay_(Date.now())] = { s: Math.round(sum.all.s * 100) / 100, sky: sum.sky[2], sig: sig, v: v };
  pmMergeJson_('macro-log.json', add);
}
function pmLogAlerts_(hits) {
  const cur = pmRead_('alerts.json');
  let list = cur ? JSON.parse(cur) : [];
  const now = new Date().toISOString();
  hits.forEach(function (h) {
    const r = h.r, prev = h.why.k === 'h1' ? r.p - r.h1 : h.why.k === 'd1' ? r.p - r.d1 : null;
    list.push({ t: now, id: r.id, ev: r.ev, et: r.et, g: r.g, q: r.q, p: r.p, prev: prev != null ? pmRound_(prev, 4) : null, why: h.why.txt, w: h.watched ? 1 : 0, v24: r.v24 });
  });
  const since = new Date(Date.now() - 365 * 86400000).toISOString();
  list = list.filter(function (x) { return x.t >= since; });
  pmWrite_('alerts.json', JSON.stringify(list));
}

/* ---- レポート ---- */
function pmDailyRange_(from, to) {
  const out = {};
  let m = from.slice(0, 7);
  while (m <= to.slice(0, 7)) {
    const f = pmLoadJson_('daily-' + m + '.json');
    Object.keys(f).forEach(function (d) { if (d >= from && d <= to) out[d] = f[d]; });
    const p = m.split('-').map(Number); m = p[1] === 12 ? (p[0] + 1) + '-01' : p[0] + '-' + String(p[1] + 1).padStart(2, '0');
  }
  return out;
}
const pmMdCell_ = function (x) { return String(x == null ? '' : x).replace(/\|/g, '／').replace(/\n/g, ' '); };
function pmMdTable_(head, rows) {
  if (!rows.length) return '(該当なし)\n';
  return '| ' + head.join(' | ') + ' |\n|' + head.map(function () { return '---'; }).join('|') + '|\n'
    + rows.map(function (r) { return '| ' + r.map(pmMdCell_).join(' | ') + ' |'; }).join('\n') + '\n';
}
const pmP_ = function (p) { return p == null || isNaN(p) ? '-' : (Math.round(p * 1000) / 10) + '%'; };

/**
 * AI に渡すレポート (Markdown)。opt: { days, parts: ['macro','watch','alerts','resolve'] }
 */
function pmReport_(opt) {
  const days = Math.max(1, Math.min(365, Number(opt.days) || 30));
  const parts = Array.isArray(opt.parts) && opt.parts.length ? opt.parts : ['macro', 'watch', 'alerts', 'resolve', 'kalshi', 'hl', 'llama', 'opt', 'news', 'us', 'deals', 'hl2', 'fund', 'cg', 'okx', 'cot', 'chain', 'snap', 'sec'];
  const to = pmJstDay_(Date.now()), from = pmDayAdd_(to, -days);
  const cat = pmLoadCatalog_();
  const ja = pmLoadJson_('tr.json');
  const title = function (id) {
    const c = cat.m[id] || {};
    const en = c.g ? (c.et || c.q) + ' ― ' + c.g : (c.q || id);
    const j = c.g ? (ja[c.et] || c.et || c.q) + ' ― ' + (ja[c.g] || c.g) : (ja[c.q] || c.q);
    return j && j !== en ? j + ' (' + en + ')' : en;
  };
  const daily = (parts.indexOf('watch') >= 0 || parts.indexOf('resolve') >= 0 || parts.indexOf('alerts') >= 0) ? pmDailyRange_(pmDayAdd_(from, -10), to) : {};
  const dayKeys = Object.keys(daily).sort();
  const closeOn = function (id, d) {   // その日以前で一番近い日の終値
    for (let i = dayKeys.length - 1; i >= 0; i--) if (dayKeys[i] <= d && daily[dayKeys[i]][id]) return daily[dayKeys[i]][id][1];
    return null;
  };
  const lines = [];
  lines.push('# ポリマーケット記録のレポート (' + from + ' 〜 ' + to + '・' + days + '日間)');
  lines.push('');
  lines.push('次のデータは、私が自分のアプリ (ポリマーケット記録) で自動で記録したものです。これを読んで考察してください。');
  lines.push('・マクロ環境の変化と、予測市場の確率の動きに関係はありそうか');
  lines.push('・ウォッチ中の市場で、確率が大きく動いた日と、そのきっかけになりそうな出来事');
  lines.push('・急変のあと、確率はそのまま進んだか・戻ったか (急変を信じてよい場面・よくない場面)');
  lines.push('・答え合わせから見た、予測市場の当たりやすさ・外れやすさの傾向');
  lines.push('・Polymarket と Kalshi で確率がずれた場面と、その後どちらに寄ったか');
  lines.push('・暗号資産の先物の建玉・ファンディングの変化と、価格や予測市場の動きの関係');
  lines.push('・どのチェーンにお金 (TVL・ステーブルコイン) が集まっているか、エアドロップや TGE を狙う材料になりそうか');
  lines.push('・今後注目すべき点');
  lines.push('数字は表のとおりです。分からないことは推測と分かるように書いてください。日付は日本時間です。');
  lines.push('');

  if (parts.indexOf('macro') >= 0) {
    const log = pmLoadJson_('macro-log.json');
    const ds = Object.keys(log).filter(function (d) { return d >= from && d <= to; }).sort();
    lines.push('## 1. マクロ環境と天気図の推移');
    lines.push('天気図の点数は、各指標の信号 (🟢+1・🟡0・🔴−1) を影響の大きさで重み付けした平均 (−1 〜 +1、プラスほどリスク資産に追い風)。');
    const keys = ['vix', 'hy', 'dgs10', 'curve', 'netliq', 'dxy', 'sp500', 'btc', 'fng'];
    lines.push(pmMdTable_(['日付', '空', '点数', '🔴の指標'].concat(keys.map(mcName)),
      ds.map(function (d) { const x = log[d]; return [d, x.sky, x.s, Object.keys(x.sig || {}).filter(function (k) { return x.sig[k] === 'r'; }).map(mcName).join('・')].concat(keys.map(function (k) { return (x.v || {})[k] || ''; })); })));
    if (!ds.length) lines.push('※ マクロの日誌は、この機能を入れた日から毎朝1行ずつ貯まります。');
    lines.push('');
  }

  if (parts.indexOf('watch') >= 0) {
    const ids = pmWatchIds_();
    lines.push('## 2. ウォッチ中の市場の推移 (日ごと)');
    lines.push('確率は「はい」(または最初の選択肢) の値段。出来高は24時間の取引額 (ドル)。');
    if (!ids.length) lines.push('(ウォッチ中の市場はありません)');
    ids.forEach(function (id) {
      const rows = dayKeys.filter(function (d) { return d >= from && daily[d][id]; }).map(function (d) { const x = daily[d][id]; return [d, pmP_(x[0]), pmP_(x[1]), pmP_(x[2]), pmP_(x[3]), Math.round(x[4] || 0).toLocaleString()]; });
      const c = cat.m[id] || {};
      lines.push('### ' + title(id));
      lines.push('締切: ' + (c.end || '不明') + (c.r != null ? ' ／ 決着: ' + c.r : '') + (c.e ? ' ／ https://polymarket.com/event/' + c.e : ''));
      lines.push(pmMdTable_(['日付', '始値', '終値', '高値', '安値', '24時間出来高'], rows));
      // 大きく動いた日 (終値が前日から5pt以上)
      const big = [];
      for (let i = 1; i < rows.length; i++) { const a = parseFloat(rows[i - 1][2]), b = parseFloat(rows[i][2]); if (Math.abs(b - a) >= 5) big.push(rows[i][0] + ' (' + rows[i - 1][2] + ' → ' + rows[i][2] + ')'); }
      if (big.length) lines.push('大きく動いた日: ' + big.join('、'));
      lines.push('');
    });
  }

  if (parts.indexOf('alerts') >= 0) {
    const al = (pmRead_('alerts.json') ? JSON.parse(pmRead_('alerts.json')) : []).filter(function (a) { return a.t.slice(0, 10) >= from; });
    lines.push('## 3. 急変の記録と、その後');
    lines.push('「あなた向け」とウォッチ中の市場で通知した急変。「いま」は直近の記録 (決着していれば結果)。');
    lines.push(pmMdTable_(['日時 (UTC)', '市場', '動き', '前', '急変時', 'いま', 'その後'],
      al.map(function (a) {
        const c = cat.m[a.id] || {};
        const nowP = c.r != null ? null : closeOn(a.id, to);
        const after = c.r != null ? '決着: ' + c.r : nowP == null ? '記録なし' : (a.prev != null && (a.p - a.prev) * (nowP - a.p) > 0 ? 'さらに同じ方向' : Math.abs(nowP - a.p) < 0.03 ? 'ほぼそのまま' : '戻った');
        return [a.t.slice(0, 16).replace('T', ' '), (a.w ? '⭐ ' : '') + title(a.id), a.why, pmP_(a.prev), pmP_(a.p), c.r != null ? c.r : pmP_(nowP), after];
      })));
    lines.push('');
  }

  if (parts.indexOf('resolve') >= 0) {
    const res = Object.keys(cat.m).filter(function (id) { const c = cat.m[id]; return c.r != null && c.ra && String(c.ra).slice(0, 10) >= from; });
    lines.push('## 4. 答え合わせ (この期間に決着した市場)');
    lines.push('決着の1日前・7日前の確率 (記録がある時) と、実際の結果。');
    const rows = [], buckets = {};
    res.forEach(function (id) {
      const c = cat.m[id], d = String(c.ra).slice(0, 10);
      const p1 = closeOn(id, pmDayAdd_(d, -1)), p7 = closeOn(id, pmDayAdd_(d, -7));
      const yes = (c.o || [])[0] && c.r === c.o[0];
      rows.push([d, title(id), c.r, pmP_(p7), pmP_(p1)]);
      if (p1 != null && (c.o || []).length === 2 && c.r !== '50-50') {
        const b = Math.min(9, Math.floor(p1 * 10));
        buckets[b] = buckets[b] || { n: 0, y: 0 };
        buckets[b].n++; if (yes) buckets[b].y++;
      }
    });
    lines.push(pmMdTable_(['決着日', '市場', '結果', '7日前', '1日前'], rows.slice(0, 200)));
    if (rows.length > 200) lines.push('(ほか ' + (rows.length - 200) + '件は省略)');
    lines.push('### 確率の当たり具合 (決着1日前の確率ごと、2択の市場)');
    lines.push(pmMdTable_(['1日前の確率', '件数', '実際に「' + 'はい (最初の選択肢)' + '」だった割合'],
      Object.keys(buckets).sort(function (a, b) { return a - b; }).map(function (b) { const x = buckets[b]; return [(b * 10) + '〜' + (b * 10 + 10) + '%', x.n, Math.round(x.y / x.n * 100) + '%']; })));
    lines.push('');
  }
  if (parts.indexOf('kalshi') >= 0) {
    const log = pmRead_('fed-compare.json') ? JSON.parse(pmRead_('fed-compare.json')) : { rows: [] };
    // 日ごとの最後の記録
    const last = {};
    log.rows.forEach(function (r) { const d = pmJstDay_(Date.parse(r.t)); if (d >= from && d <= to) last[d + '|' + r.d] = r; });
    const rows = [];
    Object.keys(last).sort().forEach(function (k) { const r = last[k], d = k.split('|')[0];
      FED_BOXES.forEach(function (b) { const x = r.b[b]; if (x && (x[0] != null || x[1] != null)) rows.push([d, r.d, FED_BOX_JA[b], pmP_(x[0]), pmP_(x[1]), x[0] != null && x[1] != null ? Math.round((x[0] - x[1]) * 100) + 'pt' : '-']); }); });
    lines.push('## 5. Polymarket と Kalshi の FOMC 予想のずれ (日ごとの最後の値)');
    lines.push('同じ会合・同じ結果についての、2つの予測市場の確率。差 = Polymarket − Kalshi。');
    lines.push(pmMdTable_(['日付', 'FOMC の日', '結果', 'Polymarket', 'Kalshi', '差'], rows));
    lines.push('');
    try { cmp2ReportLines_(from, to).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('### FOMC 以外の話題', '(読み出せませんでした: ' + e + ')', ''); }
  }
  if (parts.indexOf('hl') >= 0) {
    const all = hlLoad_(hlMonths_(Date.now(), Math.ceil(days / 28) + 1));
    lines.push('## 6. 暗号資産の先物 (Hyperliquid の建玉・ファンディング、日ごと)');
    lines.push('建玉 = 未決済の先物の総額 (ドル)。ファンディング = その日の平均 (8時間あたり)。プラスで大きいほど買いが過熱。');
    HL_COINS.concat(hlWatch_().filter(function (c) { return HL_COINS.indexOf(c) < 0; })).forEach(function (c) {
      const byDay = {};
      Object.keys(all).sort().forEach(function (k) { const d = k.slice(0, 10); const x = all[k][c]; if (!x || d < from) return; const b = byDay[d] || (byDay[d] = { oi: 0, px: 0, f: [], bin: [] }); b.oi = x[0]; b.px = x[2]; b.f.push(x[1]); if (x[5] != null) b.bin.push(x[5]); });
      const ds = Object.keys(byDay).sort();
      lines.push('### ' + c);
      lines.push(pmMdTable_(['日付', '価格', '建玉', '建玉の前日比', 'ファンディング (8時間)', 'Binance (8時間)', '差 (HL−Binance)'], ds.map(function (d, i) {
        const b = byDay[d], p = i ? byDay[ds[i - 1]] : null, fa = b.f.reduce(function (a, x) { return a + x; }, 0) / b.f.length;
        const ba = b.bin.length ? b.bin.reduce(function (a, x) { return a + x; }, 0) / b.bin.length : null;
        return [d, '$' + Number(b.px).toLocaleString(), pmMoneyJa_(b.oi), p && p.oi ? ((b.oi / p.oi - 1) * 100).toFixed(1) + '%' : '-', (fa * 800).toFixed(4) + '%',
          ba != null ? (ba * 100).toFixed(4) + '%' : '-', ba != null ? ((fa * 8 - ba) * 100).toFixed(4) + '%' : '-'];
      })));
    });
    lines.push('');
  }
  if (parts.indexOf('llama') >= 0) {
    const all = {};
    hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) { const f = pmLoadJson_('llama-' + m + '.json'); Object.keys(f).forEach(function (k) { if (k >= from && k <= to) all[k] = f[k]; }); });
    const ds = Object.keys(all).sort();
    const latest = llamaData_(false);
    lines.push('## 7. チェーンごとのお金の流れと先物 DEX (DefiLlama)');
    lines.push('TVL = チェーン上の DeFi に預けられた資産。ステーブルコイン = そのチェーン上のドル建てステーブルコインの量。先物 DEX の建玉 = 未決済の先物の総額。');
    if (latest && latest.chains) {
      lines.push('### いまの状態 (TVL の上位)');
      lines.push(pmMdTable_(['チェーン', 'TVL', '1日', '7日', '30日', 'ステーブルコイン', 'ステーブル30日'], latest.chains.slice(0, 15).map(function (c) {
        const p = function (x) { return x == null ? '-' : (x >= 0 ? '+' : '') + x.toFixed(1) + '%'; };
        return [c.n, pmMoneyJa_(c.tvl), p(c.c1), p(c.c7), p(c.c30), c.st ? pmMoneyJa_(c.st) : '-', p(c.s30)];
      })));
      lines.push('### 先物 DEX の建玉 (上位)');
      lines.push(pmMdTable_(['名前', '分類', 'チェーン', '建玉', '1日', '7日', '30日', '手数料24時間', '手数料30日', 'TVL', 'トークン'], (latest.perps || []).slice(0, 20).map(function (x) {
        const p = function (v) { return v == null ? '-' : (v >= 0 ? '+' : '') + Number(v).toFixed(1) + '%'; };
        return [x.n + (x.isNew ? ' (NEW)' : ''), x.cat, x.ch.join('・'), pmMoneyJa_(x.oi), p(x.c1), p(x.c7), p(x.c30), x.f24 != null ? pmMoneyJa_(x.f24) : '-', x.f30 != null ? pmMoneyJa_(x.f30) : '-', x.tvl != null ? pmMoneyJa_(x.tvl) : '-', x.token == null ? '不明' : x.token ? x.sym : '未発行'];
      })));
      const cand = (latest.perps || []).filter(llamaIsCand_);
      if (cand.length) {
        lines.push('### トークン未発行の先物 DEX (エアドロップ候補)');
        lines.push(pmMdTable_(['名前', 'チェーン', '建玉', '30日', '手数料30日'], cand.map(function (x) { return [x.n, x.ch.join('・'), pmMoneyJa_(x.oi), x.c30 == null ? '-' : (x.c30 >= 0 ? '+' : '') + Number(x.c30).toFixed(1) + '%', x.f30 != null ? pmMoneyJa_(x.f30) : '-']; })));
      }
    }
    if (ds.length) {
      const key = ['Ethereum', 'Base', 'Solana', 'Hyperliquid L1', 'Arbitrum', 'BSC'];
      lines.push('### 記録 (日ごとの TVL)');
      lines.push(pmMdTable_(['日付'].concat(key), ds.map(function (d) { return [d].concat(key.map(function (k) { return all[d].tvl[k] ? pmMoneyJa_(all[d].tvl[k]) : '-'; })); })));
    }
    lines.push('');
  }
  if (parts.indexOf('news') >= 0) { try { newsReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 9. ニュースと公式発表', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('opt') >= 0) { try { optReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 8. オプション市場', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('us') >= 0) { try { usReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 10. 米国のお金の流れ', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('deals') >= 0) { try { llama2ReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 11. ハッキング被害・ペッグ・DEX・利回り', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('hl2') >= 0) { try { hl2ReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 12. Hyperliquid の金庫・大口・買い戻し', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('cg') >= 0) { try { cgReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 14. 暗号資産の市場全体 (CoinGecko)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('okx') >= 0) { try { okxReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 15. 取引所の先物 (OKX)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('cot') >= 0) { try { cotReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 16. CME のビットコイン・イーサ先物の建玉 (CFTC 週報)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('chain') >= 0) { try { chainReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 17. オンチェーン (ビットコインのネットワーク・指標・L2)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('snap') >= 0) { try { snapReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 18. ガバナンス投票 (Snapshot)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('sec') >= 0) { try { secReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 19. SEC の届出 (EDGAR)', '(読み出せませんでした: ' + e + ')', ''); } }
  if (parts.indexOf('fund') >= 0) { try { fundReportLines_(from).forEach(function (l) { lines.push(l); }); } catch (e) { lines.push('## 13. 資金調達 (ニュースから)', '(読み出せませんでした: ' + e + ')', ''); } }
  const text = lines.join('\n');
  return { ok: true, text: text, chars: text.length, from: from, to: to };
}

// =====================================================================
//  Kalshi と Polymarket の比較 (FOMC の決定)
//    Kalshi の公開データ (登録なし) と Polymarket の同じ会合の市場を、選択肢を4つの箱にそろえて比べる
//      hold: 据え置き / cut25: 0.25%利下げ / cut50: 0.5%以上の利下げ / hike: 利上げ (幅は問わない)
//    fed-compare.json … 1時間ごとの記録 { rows: [{ t, d: 会合日, b: { 箱: [Polymarket, Kalshi] } }] } (180日分)
// =====================================================================

const KALSHI_URL = 'https://api.elections.kalshi.com/trade-api/v2';
const FED_BOXES = ['hold', 'cut25', 'cut50', 'hike'];
const FED_BOX_JA = { hold: '据え置き', cut25: '0.25%利下げ', cut50: '0.5%以上の利下げ', hike: '利上げ' };
const FED_GAP_ALERT = 0.05;        // 買値・売値を考えても5pt以上ずれていたら通知
const FED_GAP_COOLDOWN = 12 * 3600000;

function kalshiFetch_(path) { return JSON.parse(macroFetchText_(KALSHI_URL + path)); }
/** 値段: 買値と売値の真ん中 (片方しか無ければ最後の取引値) */
function fedMid_(bid, ask, last) {
  if (bid > 0 && ask > 0 && ask >= bid) return (bid + ask) / 2;
  return last != null && !isNaN(last) ? last : (ask > 0 ? ask : bid);
}
/** Kalshi の選択肢 (custom_strike) → 箱 */
function fedBoxKalshi_(cs) {
  cs = cs || {};
  if (cs.Hike != null) return String(cs.Hike) === '0' ? 'hold' : 'hike';
  if (cs.Cut != null) return String(cs.Cut) === '25' ? 'cut25' : 'cut50';
  return null;
}
/** Polymarket の選択肢名 → 箱 ("No change" "25 bps decrease" "50+ bps decrease" "25+ bps increase") */
function fedBoxPm_(label) {
  const s = String(label || '').toLowerCase();
  if (/no change|maintain|hold|unchanged/.test(s)) return 'hold';
  const n = Number((s.match(/(\d+)/) || [])[1]);
  if (/decrease|cut|lower/.test(s)) return n >= 50 ? 'cut50' : 'cut25';
  if (/increase|hike|raise/.test(s)) return 'hike';
  return null;
}
function fedAdd_(boxes, k, x) {
  if (!k) return;
  const b = boxes[k] || (boxes[k] = { p: 0, bid: 0, ask: 0, v: 0, n: 0 });
  b.p += x.p; b.bid += x.bid || 0; b.ask += x.ask || 0; b.v += x.v || 0; b.n++;
}
const fedR_ = function (x) { return Math.round(x * 1000) / 1000; };
/** 買値と売値の幅を考えたずれ: 2つの幅が重ならない分だけ (どちらかに幅が無い時は値段の差)。FOMC とほかの話題で同じ式 */
function cmpGap_(kk, pp) {
  const hasK = kk.bid > 0 && kk.ask > 0, hasP = pp.bid > 0 && pp.ask > 0;
  return hasK && hasP ? Math.max(0, Math.max(kk.bid, pp.bid) - Math.min(kk.ask, pp.ask)) : Math.abs(kk.p - pp.p);
}
/** Kalshi: 開いている FOMC の会合 → [{ d: 'YYYY-MM-DD', t: 題名, ticker, boxes }] */
function kalshiFedMeetings_() {
  const d = kalshiFetch_('/events?status=open&series_ticker=KXFEDDECISION&with_nested_markets=true&limit=10');
  return (d.events || []).map(function (ev) {
    const boxes = {};
    (ev.markets || []).forEach(function (m) {
      const bid = Number(m.yes_bid_dollars), ask = Number(m.yes_ask_dollars), last = Number(m.last_price_dollars);
      fedAdd_(boxes, fedBoxKalshi_(m.custom_strike), { p: fedMid_(bid, ask, last), bid: bid, ask: ask, v: Number(m.volume_24h_fp) || 0 });
    });
    return { d: String(ev.strike_date || '').slice(0, 10), t: ev.title, ticker: ev.event_ticker, boxes: boxes };
  }).filter(function (x) { return x.d; }).sort(function (a, b) { return a.d < b.d ? -1 : 1; });
}
/** Polymarket: 同じ会合の「Fed decision in ○月」市場 */
function pmFedMeeting_(date) {
  const mon = MC_MON_EN[Number(date.slice(5, 7)) - 1];
  const r = pmFetch_('/public-search?q=' + encodeURIComponent('Fed decision in ' + mon) + '&limit_per_type=10&events_status=active');
  const day = Date.parse(date + 'T12:00:00Z');
  const ev = ((r && r.events) || []).filter(function (e) {
    return /fed/i.test(e.title || '') && !e.closed && Math.abs((Date.parse(e.endDate) || 0) - day) <= 4 * 86400000;
  }).sort(function (a, b) { return (Number(b.volume) || 0) - (Number(a.volume) || 0); })[0];
  if (!ev) return null;
  const boxes = {};
  (ev.markets || []).filter(function (m) { return !m.closed; }).forEach(function (m) {
    const p = Number(pmJsonArr_(m.outcomePrices)[0]);
    if (isNaN(p)) return;
    const bid = Number(m.bestBid) || 0, ask = Number(m.bestAsk) || 0;
    fedAdd_(boxes, fedBoxPm_(m.groupItemTitle || m.question), { p: bid > 0 && ask > 0 ? fedMid_(bid, ask, p) : p, bid: bid, ask: ask, v: Number(m.volume24hr) || 0 });
  });
  return { t: ev.title, s: ev.slug, boxes: boxes };
}
/** 比較を作る (次の4回の会合)。失敗したら null */
function fedCompare_() {
  const ks = kalshiFedMeetings_().slice(0, 4);
  return ks.map(function (k) {
    let pm = null;
    try { pm = pmFedMeeting_(k.d); } catch (e) { Logger.log('Polymarket の FOMC 市場を探せません: ' + e); }
    const rows = FED_BOXES.filter(function (b) { return k.boxes[b] || (pm && pm.boxes[b]); }).map(function (b) {
      const kk = k.boxes[b], pp = pm && pm.boxes[b];
      // 買値と売値の幅を考えたずれ: 2つの幅が重ならない分だけ (幅が無い時は値段の差)
      const gap = kk && pp ? cmpGap_(kk, pp) : null;
      return { b: b, ja: FED_BOX_JA[b],
        k: kk ? { p: fedR_(kk.p), bid: fedR_(kk.bid), ask: fedR_(kk.ask), v: Math.round(kk.v) } : null,
        pm: pp ? { p: fedR_(pp.p), bid: fedR_(pp.bid), ask: fedR_(pp.ask), v: Math.round(pp.v) } : null,
        diff: kk && pp ? fedR_(pp.p - kk.p) : null, gap: gap != null ? fedR_(gap) : null };
    });
    return { d: k.d, k: { t: k.t, ticker: k.ticker, url: 'https://kalshi.com/markets/kxfeddecision' }, pm: pm ? { t: pm.t, url: 'https://polymarket.com/event/' + pm.s } : null, rows: rows };
  });
}
/** 1時間ごと: 比較を記録し、大きなずれを通知する */
function fedCompareRecord_() {
  const list = fedCompare_();
  const now = Date.now();
  pmWrite_('fed-compare-latest.json', JSON.stringify({ at: now, list: list }));
  const cur = pmRead_('fed-compare.json');
  const log = cur ? JSON.parse(cur) : { rows: [] };
  list.forEach(function (m) {
    const b = {};
    m.rows.forEach(function (r) { b[r.b] = [r.pm ? r.pm.p : null, r.k ? r.k.p : null]; });
    log.rows.push({ t: new Date(now).toISOString(), d: m.d, b: b });
  });
  const since = new Date(now - 180 * 86400000).toISOString();
  log.rows = log.rows.filter(function (r) { return r.t >= since; });
  pmWrite_('fed-compare.json', JSON.stringify(log));
  // 大きなずれの通知
  const props = PropertiesService.getScriptProperties();
  const to = pmMailTo_();
  const NT = ntf_(), gapMin = NT.gap / 100;
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.kalshi) return list;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('FED_GAP_SENT') || '{}'); } catch (e) {}
  const hits = [];
  list.forEach(function (m) { m.rows.forEach(function (r) {
    const key = m.d + ':' + r.b;
    if (r.gap != null && r.gap >= gapMin - 1e-9 && !(sent[key] && now - sent[key] < FED_GAP_COOLDOWN)) { hits.push({ m: m, r: r }); sent[key] = now; }
  }); });
  if (!hits.length) return list;
  const pct = function (x) { return Math.round(x * 100) + '%'; };
  const body = 'Polymarket と Kalshi で、FOMC の予想が大きくずれています (買値・売値の幅を考えても ' + NT.gap + 'pt 以上)。\n\n'
    + hits.map(function (h) {
      return '・' + h.m.d + ' の FOMC ― ' + h.r.ja + ': Polymarket ' + pct(h.r.pm.p) + ' (買' + pct(h.r.pm.ask) + '/売' + pct(h.r.pm.bid) + ') ／ Kalshi ' + pct(h.r.k.p) + ' (買' + pct(h.r.k.ask) + '/売' + pct(h.r.k.bid) + ') → ずれ ' + Math.round(h.r.gap * 100) + 'pt';
    }).join('\n')
    + '\n\n' + (hits[0].m.pm ? 'Polymarket: ' + hits[0].m.pm.url + '\n' : '') + 'Kalshi: ' + hits[0].m.k.url
    + '\n\n※ 決着のルールが少し違うことがあります。売買はしていません。';
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】Kalshi とのずれ ' + hits.length + '件: ' + hits[0].m.d + ' FOMC ' + hits[0].r.ja, body: body });
  Object.keys(sent).forEach(function (k) { if (now - sent[k] > 3 * 86400000) delete sent[k]; });
  props.setProperty('FED_GAP_SENT', JSON.stringify(sent));
  return list;
}
/** アプリから: 最新の比較 (1時間より古ければ取り直す) */
function fedCompareLatest_() {
  let cur = null;
  try { cur = JSON.parse(pmRead_('fed-compare-latest.json') || 'null'); } catch (e) {}
  if (!cur || Date.now() - cur.at > 3600000) {
    try { cur = { at: Date.now(), list: fedCompare_() }; pmWrite_('fed-compare-latest.json', JSON.stringify(cur)); }
    catch (e) { if (!cur) return { ok: false, error: String(e) }; }
  }
  return { ok: true, at: cur.at, list: cur.list, gapAlert: ntf_().gap / 100 };
}

// =====================================================================
//  Kalshi と Polymarket の比較 その2 (FOMC 以外の話題)
//    CMP_TOPICS の話題ごとに、Kalshi の公開 API (/markets?series_ticker=…&status=open) と Polymarket の public-search を取り、
//    「まったく同じ意味」の選択肢だけを並べる (しきい値・期間がぴったり同じもの。少しでも違えば比べずに、理由を数えて skip に残す)。
//      cpi    … 米国 CPI 前年比 (KXCPIYOY「above X%」⇔「<Month> Inflation US - Annual」の端の箱 ≥X% / ≤X%。真ん中の「ちょうど X%」は Kalshi に無いので比べない)
//      btcmax / btcmin / ethmax / ethmin … 年内に届くか・下がるか (KXBTCMAXY・KXBTCMINY・KXETHMAXY・KXETHMINY ⇔「What price will Bitcoin/Ethereum hit in 2026?」の ↑/↓)
//    期間: CPI は「○年○月までの12か月」が同じもの。年内の値段は、締切が同じ年末で、数え始め (Kalshi は open_time、Polymarket は startDate。どちらも1月1日より前なら1月1日) の差が7日以内のもの
//    1回に Kalshi 5回 + Polymarket 3回 (同じ検索は1回にまとめる)。定期の取得 SIDE_JOBS の cmp2 (1時間ごと)
//    cmp2-latest.json … { at, topics: [...], errors } / cmp2-YYYY-MM.json … { rows: [{ t, k: 話題, d: 期間, b: { 箱: [Polymarket, Kalshi] } }] }
// =====================================================================

const CMP2_START_TOL = 7 * 86400000;   // 年内の値段: 数え始めの差がこれ以内なら同じ期間とみなす (Kalshi は出した日から数える)
const CMP2_MON = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const cmp2Num_ = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
/** 1月1日 0時 (米国東部 = UTC 5時) */
const cmp2Jan1_ = function (y) { return Date.UTC(y, 0, 1, 5); };
/** 「ending November 2026」→ '2026-11' (無ければ null) */
function cmp2Ending_(s) {
  const m = String(s || '').match(/ending (?:in )?([A-Za-z]+) (\d{4})/);
  const i = m ? CMP2_MON.indexOf(m[1].toLowerCase()) : -1;
  return i < 0 ? null : m[2] + '-' + ('0' + (i + 1)).slice(-2);
}
/** Kalshi の市場 → 値段 (side = 'yes' | 'no') */
function cmp2KQuote_(m, side) {
  const no = side === 'no';
  const bid = Number(no ? m.no_bid_dollars : m.yes_bid_dollars) || 0, ask = Number(no ? m.no_ask_dollars : m.yes_ask_dollars) || 0;
  let last = Number(m.last_price_dollars);
  if (no && !isNaN(last)) last = 1 - last;
  return { p: fedMid_(bid, ask, isNaN(last) ? null : last), bid: bid, ask: ask, v: Number(m.volume_24h_fp) || 0, t: m.ticker };
}
/** Polymarket の市場 → 値段 (「はい」の側) */
function cmp2PQuote_(m) {
  const p = Number(pmJsonArr_(m.outcomePrices)[0]);
  if (isNaN(p)) return null;
  const bid = Number(m.bestBid) || 0, ask = Number(m.bestAsk) || 0;
  return { p: bid > 0 && ask > 0 ? fedMid_(bid, ask, p) : p, bid: bid, ask: ask, v: Number(m.volume24hr) || 0 };
}
/** 箱の名前 (記録から表を作る時にも使う) */
function cmp2KeyJa_(key) {
  const a = String(key).split(':'), n = Number(a[1]);
  if (a[0] === 'ge') return n.toFixed(1) + '% 以上';
  if (a[0] === 'le') return n.toFixed(1) + '% 以下';
  if (a[0] === 'up') return cmp2Num_(n) + 'ドルに届く';
  if (a[0] === 'down') return cmp2Num_(n) + 'ドルまで下がる';
  return String(key);
}

/** 年内の値段の話題 (↑ 届く / ↓ 下がる) を作る */
function cmp2HitTopic_(k, ja, series, coin, dir) {
  return {
    k: k, ja: ja, kSeries: series, unit: 'ドル', kind: 'hit',
    pmQueries: function (per) { return ['What price will ' + coin + ' hit in ' + per.y]; },
    /** Kalshi: いちばん近い締切のイベント1つ */
    pick: function (evs, now) { return evs.filter(function (e) { return e.end > now; }).slice(0, 1); },
    period: function (ev) {
      const y = new Date(ev.end - 6 * 3600000).getUTCFullYear();
      return { key: 'Y' + y, y: y, ja: y + '年末まで', end: ev.end };
    },
    pmEvent: function (list, per) {
      const re = new RegExp('what price will ' + coin + ' hit in ' + per.y, 'i');
      return list.filter(function (e) { return re.test(e.title || '') && !e.closed && new Date(Date.parse(e.endDate) - 6 * 3600000).getUTCFullYear() === per.y; })[0] || null;
    },
    /** 箱: 'up:110000' (Kalshi の above $109,999.99 と Polymarket の ↑ 110,000 は同じ) / 'down:60000'。start = 数え始め */
    bucket: function (m, site, per) {
      let n = null, d = null, start;
      if (site === 'k') {
        if (dir === 'up' && m.strike_type === 'greater' && m.floor_strike != null) { n = Math.round(Number(m.floor_strike) + 0.01); d = 'up'; }
        if (dir === 'down' && m.strike_type === 'less' && m.cap_strike != null) { n = Math.round(Number(m.cap_strike)); d = 'down'; }
        start = Date.parse(m.open_time);
      } else {
        const g = String(m.groupItemTitle || ''), q = String(m.question || '');
        const num = function (s) { return Number(String(s).replace(/[^0-9.]/g, '')); };
        let x;
        if (/^\s*↑/.test(g)) { d = 'up'; n = num(g); }
        else if (/^\s*↓/.test(g)) { d = 'down'; n = num(g); }
        else if ((x = q.match(/reach \$([\d,]+)/i))) { d = 'up'; n = num(x[1]); }
        else if ((x = q.match(/dip to \$([\d,]+)/i))) { d = 'down'; n = num(x[1]); }
        if (d !== dir) return [];
        start = Date.parse(m.startDate);
      }
      if (!n || d !== dir) return [];
      return [{ key: d + ':' + n, side: 'yes', start: Math.max(cmp2Jan1_(per.y), isNaN(start) ? 0 : start) }];
    },
  };
}

const CMP_TOPICS = [
  { k: 'cpi', ja: '米国の物価 (CPI・前年比)', kSeries: 'KXCPIYOY', unit: '%', kind: 'cpi',
    pmQueries: function () { return ['Inflation US Annual']; },
    /** Kalshi: 締切の近い順に2つまで */
    pick: function (evs, now) { return evs.filter(function (e) { return e.end > now; }).slice(0, 2); },
    period: function (ev) {
      const key = cmp2Ending_(ev.markets[0] && ev.markets[0].rules_primary);
      return key ? { key: key, y: Number(key.slice(0, 4)), ja: Number(key.slice(0, 4)) + '年' + Number(key.slice(5)) + '月までの1年', end: ev.end } : null;
    },
    pmEvent: function (list, per) {
      return list.filter(function (e) { return !e.closed && /annual/i.test(e.title || '') && /inflation/i.test(e.title || '') && cmp2Ending_(e.description) === per.key; })[0] || null;
    },
    /** Kalshi の「above X%」(0.1刻みの発表値) = Polymarket の「X+0.1% 以上」(はい) / 「X% 以下」(Kalshi のいいえ)。Polymarket の「ちょうど X%」は Kalshi に無い */
    bucket: function (m, site) {
      if (site === 'k') {
        if (m.strike_type !== 'greater' || m.floor_strike == null) return [];
        const f = Math.round(Number(m.floor_strike) * 10);
        return [{ key: 'ge:' + ((f + 1) / 10).toFixed(1), side: 'yes' }, { key: 'le:' + (f / 10).toFixed(1), side: 'no' }];
      }
      const g = String(m.groupItemTitle || ''), q = String(m.question || '');
      const x = g.match(/(\d+(?:\.\d)?)\s*%/) || q.match(/(\d+(?:\.\d)?)\s*%/);
      if (!x) return [];
      const n = Number(x[1]).toFixed(1);
      if (/≥|>=|or more|or higher|or above/i.test(g + ' ' + q)) return [{ key: 'ge:' + n, side: 'yes' }];
      if (/≤|<=|or less|or lower|or below/i.test(g + ' ' + q)) return [{ key: 'le:' + n, side: 'yes' }];
      return [{ key: 'eq:' + n, side: 'yes', exact: true }];
    } },
  cmp2HitTopic_('btcmax', 'ビットコインの年内の高値', 'KXBTCMAXY', 'Bitcoin', 'up'),
  cmp2HitTopic_('btcmin', 'ビットコインの年内の安値', 'KXBTCMINY', 'Bitcoin', 'down'),
  cmp2HitTopic_('ethmax', 'イーサリアムの年内の高値', 'KXETHMAXY', 'Ethereum', 'up'),
  cmp2HitTopic_('ethmin', 'イーサリアムの年内の安値', 'KXETHMINY', 'Ethereum', 'down'),
];

/** Kalshi の開いている市場 → イベントごと [{ ticker, end, markets }] (締切の早い順) */
function cmp2KEvents_(series) {
  const d = kalshiFetch_('/markets?series_ticker=' + encodeURIComponent(series) + '&status=open&limit=200');
  const by = {};
  (d.markets || []).forEach(function (m) {
    if (!m.event_ticker) return;
    const e = by[m.event_ticker] || (by[m.event_ticker] = { ticker: m.event_ticker, end: 0, markets: [] });
    e.markets.push(m);
    e.end = Math.max(e.end, Date.parse(m.close_time) || 0);
  });
  return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.end - b.end; });
}
/** 1つの話題を比べる。pmCache = 同じ回の Polymarket の検索の控え */
function cmp2Topic_(t, pmCache, now) {
  const base = { k: t.k, ja: t.ja, unit: t.unit, kurl: 'https://kalshi.com/markets/' + t.kSeries.toLowerCase(), list: [] };
  const evs = t.pick(cmp2KEvents_(t.kSeries), now);
  if (!evs.length) { base.why = 'Kalshi に開いている市場がありません'; return base; }
  evs.forEach(function (ev) {
    const per = t.period(ev);
    if (!per) return;
    let pmList = [];
    t.pmQueries(per).forEach(function (q) {
      if (!pmCache[q]) pmCache[q] = (pmFetch_('/public-search?q=' + encodeURIComponent(q) + '&limit_per_type=10&events_status=active') || {}).events || [];
      pmList = pmList.concat(pmCache[q]);
    });
    const pe = t.pmEvent(pmList, per);
    const out = { d: per.key, per: per.ja, end: new Date(per.end).toISOString(), k: { ticker: ev.ticker, url: base.kurl }, pm: pe ? { t: pe.title, url: 'https://polymarket.com/event/' + pe.slug } : null,
      rows: [], skip: { exact: 0, period: 0, nokalshi: 0 } };
    base.list.push(out);
    if (!pe) { out.why = 'Polymarket に同じ期間の市場が見つかりません'; return; }
    const kb = {};
    ev.markets.forEach(function (m) { t.bucket(m, 'k', per).forEach(function (b) { kb[b.key] = { q: cmp2KQuote_(m, b.side), start: b.start }; }); });
    const best = {};
    (pe.markets || []).filter(function (m) { return !m.closed; }).forEach(function (m) {
      t.bucket(m, 'pm', per).forEach(function (b) {
        if (b.exact) { out.skip.exact++; return; }
        const kk = kb[b.key];
        if (!kk) { out.skip.nokalshi++; return; }
        if (kk.start != null && b.start != null && Math.abs(kk.start - b.start) > CMP2_START_TOL) { out.skip.period++; return; }
        const pq = cmp2PQuote_(m);
        if (!pq) return;
        const dd = kk.start != null && b.start != null ? Math.abs(kk.start - b.start) : 0;
        if (!best[b.key] || dd < best[b.key].dd) best[b.key] = { dd: dd, pq: pq };
      });
    });
    out.rows = Object.keys(best).map(function (key) {
      const kq = kb[key].q, pq = best[key].pq;
      const r6 = function (x) { return { p: fedR_(x.p), bid: fedR_(x.bid), ask: fedR_(x.ask), v: Math.round(x.v) }; };
      return { b: key, ja: cmp2KeyJa_(key), k: Object.assign(r6(kq), { t: kq.t }), pm: r6(pq), diff: fedR_(pq.p - kq.p), gap: fedR_(cmpGap_(kq, pq)), n: Number(key.split(':')[1]) };
    }).sort(function (a, b) { return a.n - b.n; });
    out.rows.forEach(function (r) { delete r.n; });
    if (!out.rows.length) out.why = 'ぴったり同じ条件の選択肢がありません';
  });
  if (!base.list.length) base.why = '期間を読み取れませんでした';
  return base;
}
function cmp2Cache_() { try { return JSON.parse(pmRead_('cmp2-latest.json') || 'null'); } catch (e) { return null; } }
/** 全部の話題を比べる。落ちた話題は前回の値のまま (stale) で errors に名前。全部落ちたら投げる */
function cmp2Data_() {
  const prev = cmp2Cache_(), now = Date.now(), pmCache = {}, errors = [];
  const topics = CMP_TOPICS.map(function (t) {
    try { return cmp2Topic_(t, pmCache, now); }
    catch (e) {
      errors.push(t.ja);
      Logger.log('Kalshi 比較 (' + t.k + ') に失敗: ' + e);
      const old = prev && (prev.topics || []).filter(function (x) { return x.k === t.k; })[0];
      return old ? Object.assign({}, old, { stale: true }) : { k: t.k, ja: t.ja, unit: t.unit, kurl: 'https://kalshi.com/markets/' + t.kSeries.toLowerCase(), list: [], why: '取得できませんでした', stale: true };
    }
  });
  if (errors.length === CMP_TOPICS.length) throw new Error('Kalshi・Polymarket の比較 (FOMC 以外) を1つも取得できませんでした');
  return { at: now, topics: topics, errors: errors };
}
/** 1時間ごと (SIDE_JOBS): 比べて記録し、大きなずれを通知する (FOMC と同じ基準・同じスイッチ) */
function cmp2Record_() {
  const d = cmp2Data_(), now = d.at;
  pmWrite_('cmp2-latest.json', JSON.stringify(d));
  const name = 'cmp2-' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM') + '.json';
  const log = pmLoadJson_(name);
  log.rows = log.rows || [];
  d.topics.forEach(function (t) {
    if (t.stale) return;
    t.list.forEach(function (m) {
      if (!m.rows.length) return;
      const b = {};
      m.rows.forEach(function (r) { b[r.b] = [r.pm.p, r.k.p]; });
      log.rows.push({ t: new Date(now).toISOString(), k: t.k, d: m.d, b: b });
    });
  });
  pmWrite_(name, JSON.stringify(log));
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_(), gapMin = NT.gap / 100;
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.kalshi) return d;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('CMP2_GAP_SENT') || '{}') || {}; } catch (e) {}
  const hits = [];
  d.topics.forEach(function (t) { if (t.stale) return; t.list.forEach(function (m) { m.rows.forEach(function (r) {
    const key = t.k + ':' + m.d + ':' + r.b;
    if (r.gap != null && r.gap >= gapMin - 1e-9 && !(sent[key] && now - sent[key] < FED_GAP_COOLDOWN)) { hits.push({ t: t, m: m, r: r }); sent[key] = now; }
  }); }); });
  if (!hits.length) return d;
  const pct = function (x) { return Math.round(x * 100) + '%'; };
  const body = 'Polymarket と Kalshi で、同じ条件の予想が大きくずれています (買値・売値の幅を考えても ' + NT.gap + 'pt 以上)。\n\n'
    + hits.map(function (h) {
      return '・' + h.t.ja + ' (' + h.m.per + ') ― ' + h.r.ja + ': Polymarket ' + pct(h.r.pm.p) + ' (買' + pct(h.r.pm.ask) + '/売' + pct(h.r.pm.bid) + ') ／ Kalshi ' + pct(h.r.k.p) + ' (買' + pct(h.r.k.ask) + '/売' + pct(h.r.k.bid) + ') → ずれ ' + Math.round(h.r.gap * 100) + 'pt'
        + '\n  Polymarket: ' + (h.m.pm ? h.m.pm.url : '-') + '\n  Kalshi: ' + h.m.k.url;
    }).join('\n')
    + '\n\n※ 決着に使う値段の元 (Kalshi は CF Benchmarks・Polymarket は取引所の値段など) が違うことがあります。売買はしていません。';
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】Kalshi とのずれ ' + hits.length + '件: ' + hits[0].t.ja + ' ' + hits[0].r.ja, body: body });
  Object.keys(sent).forEach(function (k) { if (now - sent[k] > 3 * 86400000) delete sent[k]; });
  props.setProperty('CMP2_GAP_SENT', JSON.stringify(sent));
  return d;
}
/** 毎朝のまとめ: FOMC とほかの話題で、ずれが通知の基準の半分以上のもの (大きい順に8つまで)。無ければ null */
function pmCmpSection_() {
  const half = ntf_().gap / 200, items = [];
  const fed = (function () { try { return JSON.parse(pmRead_('fed-compare-latest.json') || 'null'); } catch (e) { return null; } })();
  ((fed && fed.list) || []).forEach(function (m) { (m.rows || []).forEach(function (r) { if (r.pm && r.k && r.gap != null && r.gap >= half - 1e-9) items.push({ n: m.d + ' の FOMC', r: r, pm: m.pm && m.pm.url, k: m.k && m.k.url }); }); });
  const c2 = cmp2Cache_();
  ((c2 && c2.topics) || []).forEach(function (t) { (t.list || []).forEach(function (m) { (m.rows || []).forEach(function (r) { if (r.gap != null && r.gap >= half - 1e-9) items.push({ n: t.ja + ' (' + m.per + ')', r: r, pm: m.pm && m.pm.url, k: m.k && m.k.url }); }); }); });
  if (!items.length) return null;
  items.sort(function (a, b) { return b.r.gap - a.r.gap; });
  const top = items.slice(0, 8), pct = function (x) { return Math.round(x * 100) + '%'; };
  const line = function (x) { return x.n + ' ― ' + x.r.ja + ': Polymarket ' + pct(x.r.pm.p) + ' ／ Kalshi ' + pct(x.r.k.p) + ' (幅を考えたずれ ' + Math.round(x.r.gap * 100) + 'pt)'; };
  const text = '■■ Polymarket と Kalshi のずれ\n' + top.map(function (x) { return '・' + line(x); }).join('\n') + '\n'
    + (items.length > top.length ? '・ほか ' + (items.length - top.length) + '件\n' : '');
  const html = pmMailHead_('⚖️ Polymarket と Kalshi のずれ') + top.map(function (x) {
    return pmMailRow_(esc(line(x)) + ' ' + (x.pm && /^https?:\/\//.test(x.pm) ? '<a href="' + esc(x.pm) + '">Polymarket</a> ' : '') + (x.k && /^https?:\/\//.test(x.k) ? '<a href="' + esc(x.k) + '">Kalshi</a>' : ''));
  }).join('');
  return { text: text, html: html };
}
/** AI に渡すレポートの節 (FOMC の表の後): 日ごとの最後の値 */
function cmp2ReportLines_(from, to) {
  const lines = ['### FOMC 以外の話題 (物価・ビットコイン・イーサリアムの年内の値段)', '条件 (しきい値と期間) がぴったり同じ選択肢だけ。差 = Polymarket − Kalshi。'];
  const months = [];
  for (let d = from.slice(0, 7); d <= to.slice(0, 7); d = pmDayAdd_(d + '-15', 31).slice(0, 7)) months.push(d);
  const last = {};
  months.forEach(function (mo) { (pmLoadJson_('cmp2-' + mo + '.json').rows || []).forEach(function (r) { const d = pmJstDay_(Date.parse(r.t)); if (d >= from && d <= to) last[d + '|' + r.k + '|' + r.d] = r; }); });
  const ja = {};
  CMP_TOPICS.forEach(function (t) { ja[t.k] = t.ja; });
  const rows = [];
  Object.keys(last).sort().forEach(function (k) { const r = last[k], d = k.split('|')[0];
    Object.keys(r.b).forEach(function (b) { const x = r.b[b]; rows.push([d, ja[r.k] || r.k, r.d, cmp2KeyJa_(b), pmP_(x[0]), pmP_(x[1]), x[0] != null && x[1] != null ? Math.round((x[0] - x[1]) * 100) + 'pt' : '-']); }); });
  lines.push(rows.length ? pmMdTable_(['日付', '話題', '期間', '選択肢', 'Polymarket', 'Kalshi', '差'], rows) : '(この期間の記録はありません)');
  lines.push('');
  return lines;
}

// =====================================================================
//  Hyperliquid の建玉 (OI)・ファンディングの記録 (1時間ごと)
//    hl-YYYY-MM.json … { 'YYYY-MM-DDTHH:00' (日本時間): { 銘柄: [建玉(ドル), ファンディング(1時間), 価格] } }
//    建玉は過去の値を取り出せないので、自分で貯める価値がある
// =====================================================================

const HL_COINS = ['BTC', 'ETH', 'SOL', 'HYPE'];
const HL_TOP_EXTRA = 6;              // それ以外に建玉の大きい銘柄をいくつ記録するか
const HL_OI_ALERT = 20;              // 24時間で建玉が ±20% 以上
const HL_FUND_HI = 0.0005, HL_FUND_LO = -0.0003;   // 8時間あたり +0.05% 以上 / −0.03% 以下
const HL_COOLDOWN = 12 * 3600000;

function hlKey_(t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'yyyy-MM-dd HH:00').replace(' ', 'T'); }
function hlLoad_(months) {
  const out = {};
  months.forEach(function (m) { const f = pmLoadJson_('hl-' + m + '.json'); Object.keys(f).forEach(function (k) { out[k] = f[k]; }); });
  return out;
}
function hlMonths_(t, n) {
  const res = [];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(t); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); res.push(Utilities.formatDate(new Date(d.getTime() + 15 * 86400000), 'Asia/Tokyo', 'yyyy-MM')); }
  return res.filter(function (x, i) { return res.indexOf(x) === i; });
}
/** 今の状態: 先物全部 (他の取引所のファンディングつき) と、現物トークン (出来高の上位) */
function hlSnapshot_() {
  const meta = macroHl_({ type: 'metaAndAssetCtxs' });
  const pmap = {};
  try {
    (macroHl_({ type: 'predictedFundings' }) || []).forEach(function (x) {
      const v = {};
      (x[1] || []).forEach(function (y) { const r = y[1]; if (r && r.fundingRate != null) v[y[0]] = Number(r.fundingRate) * (8 / (Number(r.fundingIntervalHours) || 8)); });
      pmap[x[0]] = v;
    });
  } catch (e) { Logger.log('他の取引所のファンディングを取れません: ' + e); }
  const perps = meta[0].universe.map(function (u, i) {
    const c = meta[1][i] || {}, px = Number(c.markPx), pf = pmap[u.name] || {};
    return { n: u.name, d: !!u.isDelisted, px: px, prev: Number(c.prevDayPx), oi: Number(c.openInterest) * px, f: Number(c.funding),
      prem: Number(c.premium), vol: Number(c.dayNtlVlm), bin: pf.BinPerp != null ? pf.BinPerp : null, byb: pf.BybitPerp != null ? pf.BybitPerp : null, lev: u.maxLeverage };
  }).filter(function (r) { return !r.d && r.oi > 0 && !isNaN(r.px); }).sort(function (a, b) { return b.oi - a.oi; });
  let spot = [];
  try {
    const sp = macroHl_({ type: 'spotMetaAndAssetCtxs' });
    const tokens = sp[0].tokens || [];
    const byCoin = {};
    (sp[1] || []).forEach(function (c) { byCoin[c.coin] = c; });
    spot = (sp[0].universe || []).map(function (u) {
      const c = byCoin[u.name] || {}, base = tokens[(u.tokens || [])[0]] || {}, quote = tokens[(u.tokens || [])[1]] || {};
      const px = Number(c.markPx);
      return { n: String(base.name || u.name), q: String(quote.name || ''), px: px, prev: Number(c.prevDayPx), vol: Number(c.dayNtlVlm), circ: Number(c.circulatingSupply), total: Number(c.totalSupply) };
    }).filter(function (r) { return r.q === 'USDC' && r.px > 0 && r.vol > 0; }).sort(function (a, b) { return b.vol - a.vol; }).slice(0, 60);
  } catch (e) { Logger.log('現物を取れません: ' + e); }
  return { at: Date.now(), perps: perps, spot: spot };
}
function hlWatch_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('HL_WATCH') || '[]').map(String); } catch (e) { return []; } }
function hlRecord_() {
  const snap = hlSnapshot_();
  const rows = snap.perps;
  const watch = hlWatch_();
  const fixed = HL_COINS.concat(watch);
  const pick = rows.filter(function (r) { return fixed.indexOf(r.n) >= 0; })
    .concat(rows.filter(function (r) { return fixed.indexOf(r.n) < 0; }).slice(0, HL_TOP_EXTRA));
  const now = Date.now(), key = hlKey_(now), month = key.slice(0, 7);
  const entry = {};
  // [建玉(ドル), ファンディング(1時間), 価格, 24時間出来高, プレミアム, Binance(8時間), Bybit(8時間)]
  pick.forEach(function (r) { entry[r.n] = [Math.round(r.oi), r.f, r.px, Math.round(r.vol || 0), r.prem, r.bin, r.byb]; });
  const add = {}; add[key] = entry;
  const name = 'hl-' + month + '.json';
  const cur = pmLoadJson_(name); cur[key] = entry; pmWrite_(name, JSON.stringify(cur));
  // 現物 (出来高の上位): その日の最後の値を残す { 日付: { 銘柄: [価格, 流通量, 総発行量, 24時間出来高] } }
  if (snap.spot.length) {
    const sname = 'hl-spot-' + month + '.json', sc = pmLoadJson_(sname), sd = {};
    snap.spot.forEach(function (r) { sd[r.n] = [r.px, Math.round(r.circ || 0), Math.round(r.total || 0), Math.round(r.vol)]; });
    sc[key.slice(0, 10)] = sd; pmWrite_(sname, JSON.stringify(sc));
  }
  // 通知: 24時間前と比べた建玉の急変・ファンディングの極端
  const props = PropertiesService.getScriptProperties();
  const to = pmMailTo_();
  const NT = ntf_();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.hl) return entry;
  const prev = hlLoad_(hlMonths_(now - 86400000, 1))[hlKey_(now - 86400000)] || {};
  let sent = {};
  try { sent = JSON.parse(props.getProperty('HL_ALERT_SENT') || '{}'); } catch (e) {}
  const hits = [];
  Object.keys(entry).forEach(function (c) {
    const x = entry[c], p = prev[c];
    if (p && p[0] > 0) {
      const ch = (x[0] / p[0] - 1) * 100, pxch = p[2] > 0 ? (x[2] / p[2] - 1) * 100 : 0;
      if (Math.abs(ch) >= NT.oi && !(sent[c + ':oi'] && now - sent[c + ':oi'] < HL_COOLDOWN)) {
        hits.push(c + ' の建玉が24時間で ' + (ch > 0 ? '+' : '') + ch.toFixed(0) + '% (' + pmMoneyJa_(p[0]) + ' → ' + pmMoneyJa_(x[0]) + ')、価格 ' + (pxch > 0 ? '+' : '') + pxch.toFixed(1) + '%'
          + (ch > 0 ? ' — レバレッジが急に積み上がっています' : ' — 手じまい・清算が進みました'));
        sent[c + ':oi'] = now;
      }
    }
    const f8 = x[1] * 8;
    if ((f8 >= NT.fhi / 100 || f8 <= NT.flo / 100) && !(sent[c + ':f'] && now - sent[c + ':f'] < HL_COOLDOWN)) {
      hits.push(c + ' のファンディングレート ' + (f8 * 100).toFixed(3) + '% / 8時間 — ' + (f8 > 0 ? '買いが過熱' : '売りが優勢'));
      sent[c + ':f'] = now;
    }
  });
  if (hits.length) {
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】暗号資産の先物: ' + hits[0].split(' — ')[0].slice(0, 40), body: 'Hyperliquid の先物で大きな変化がありました (' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d HH:mm') + ')\n\n' + hits.map(function (h) { return '・' + h; }).join('\n') + '\n\n※ 1時間ごとの記録から判定しています。売買はしていません。' });
    Object.keys(sent).forEach(function (k) { if (now - sent[k] > 3 * 86400000) delete sent[k]; });
    props.setProperty('HL_ALERT_SENT', JSON.stringify(sent));
  }
  return entry;
}
/** 直近 hours 時間の記録 → { 銘柄: [[時刻, 建玉, ファンディング, 価格], ...] } */
function hlSeries_(hours) {
  const now = Date.now(), all = hlLoad_(hlMonths_(now, 2));
  const since = hlKey_(now - (hours || 192) * 3600000);
  const out = {};
  Object.keys(all).filter(function (k) { return k >= since; }).sort().forEach(function (k) {
    Object.keys(all[k]).forEach(function (c) { const x = all[k][c]; (out[c] = out[c] || []).push([k, x[0], x[1], x[2], x[3] != null ? x[3] : null, x[4] != null ? x[4] : null, x[5] != null ? x[5] : null, x[6] != null ? x[6] : null]); });
  });
  return out;
}

// =====================================================================
//  Hyperliquid その2: HLP 金庫・大口のポジション・HYPE の買い戻し・上場オークション
//    hl2-latest.json … 最新 (55分) { at, hlp, whales, af, auction, read, errors, lb (大口の候補・6時間), snap (見張るアドレスの前回のポジション) }
//    hl2-YYYY-MM.json … 日ごとの最後の値 { 日付: { hlp:[預かり, 1日の損益], af:[HYPE, ドル], gas, net:{ BTC: 買い越し額, ... } } }
//    使う API (公式の説明で確かめた形): info の vaultDetails・clearinghouseState・spotClearinghouseState・allMids・spotDeployState・perpDeployAuctionStatus
//    大口の一覧は stats-data の leaderboard (GET。大きいので6時間に1回だけ取り、選んだ20人を控える)
//    売買は一切しない。大口のポジションは公開されているものだけ (他の取引所でのヘッジは見えない)
// =====================================================================

const HL2_TTL = 55 * 60000;
const HL2_LB_TTL = 6 * 3600000;
const HL2_HLP = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';   // HLP (Hyperliquidity Provider) の金庫
const HL2_AF = '0xfefefefefefefefefefefefefefefefefefefefe';    // 支援基金 (Assistance Fund。手数料で HYPE を買い戻している)
const HL2_LB_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
const HL2_TOP = 20;            // 大口として見る人数 (口座の大きい順・今月の出来高あり)
const HL2_WALLETS_MAX = 10;    // 自分で見張るアドレスの上限
const HL2_POS_KEEP = 6;        // 1人につき見せるポジションの数
const HL2_NET_COINS = ['BTC', 'ETH', 'SOL', 'HYPE'];
const HL2_NET_EXTRA = 6;
const HL2_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HL2_PARTS = { hlp: 'HLP 金庫', whales: '大口のポジション', af: '買い戻し基金', auction: '上場オークション' };

function hl2N_(v) { const x = Number(v); return v == null || v === '' || isNaN(x) ? null : x; }
/** [[期間, {...}], ...] か { 期間: {...} } のどちらでも → { 期間: {...} } */
function hl2Pairs_(p) {
  const o = {};
  if (Array.isArray(p)) p.forEach(function (x) { if (Array.isArray(x) && x.length >= 2) o[String(x[0])] = x[1] || {}; });
  else if (p && typeof p === 'object') Object.keys(p).forEach(function (k) { o[k] = p[k] || {}; });
  return o;
}
function hl2Short_(a) { a = String(a || ''); return a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : a; }
/** 金庫・支援基金・同じ文字の繰り返しのアドレス (仕組みのアドレス) */
function hl2System_(a) { return a === HL2_HLP || a === HL2_AF || /^0x([0-9a-f]{2})\1{19}$/.test(a) || /^0x([0-9a-f])\1{39}$/.test(a); }
/** 数 (枚など) を日本の単位で */
function hl2Num_(v) {
  v = Number(v) || 0;
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (a >= 1e8) return s + (Math.round(a / 1e7) / 10) + '億';
  if (a >= 1e4) return s + (Math.round(a / 1e3) / 10) + '万';
  return s + (Math.round(a * 10) / 10).toLocaleString();
}
function hl2Signed_(v) { return v == null ? '-' : (v >= 0 ? '+' : '−') + pmMoneyJa_(Math.abs(v)); }
function hl2Who_(w) { return (w.name ? w.name + ' ' : '') + '(' + hl2Short_(w.a) + ')'; }

/** 自分で見張るアドレス: [{ a (小文字), n (名前・20文字まで) }] */
function hl2Wallets_() {
  try {
    const l = JSON.parse(PropertiesService.getScriptProperties().getProperty('HL_WALLETS') || '[]');
    return Array.isArray(l) ? l.filter(function (w) { return w && HL2_ADDR_RE.test(String(w.a)); }).map(function (w) { return { a: String(w.a).toLowerCase(), n: String(w.n || '') }; }) : [];
  } catch (e) { return []; }
}
/** doPost pmHlWallets: { wallets: [{a, n}] } を確かめて保存 (形の違うアドレスがあれば何も保存しない) */
function hl2SaveWallets_(data) {
  const list = Array.isArray(data.wallets) ? data.wallets : null;
  if (!list) return { ok: false, error: 'アドレスの一覧が届きませんでした' };
  const out = [], seen = {};
  for (let i = 0; i < list.length; i++) {
    const w = list[i] || {}, a = String(typeof w === 'string' ? w : w.a || '').trim();
    if (!HL2_ADDR_RE.test(a)) return { ok: false, error: 'アドレスの形が正しくありません (0x で始まる42文字): ' + a.slice(0, 50) };
    const k = a.toLowerCase();
    if (seen[k]) continue;
    seen[k] = 1;
    out.push({ a: k, n: String(w.n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20) });
  }
  const saved = out.slice(0, HL2_WALLETS_MAX);
  PropertiesService.getScriptProperties().setProperty('HL_WALLETS', JSON.stringify(saved));
  return { ok: true, wallets: saved, cut: out.length > saved.length };
}

/** HLP 金庫: 預かり・期間ごとの損益・年率・30日の推移 (60点まで) */
function hl2Hlp_() {
  const v = macroHl_({ type: 'vaultDetails', vaultAddress: HL2_HLP });
  if (!v || typeof v !== 'object') throw new Error('HLP の応答が空です');
  const pf = hl2Pairs_(v.portfolio);
  const pnl = function (k) {
    const h = (pf[k] || {}).pnlHistory;
    if (!Array.isArray(h) || !h.length) return null;
    const last = hl2N_((h[h.length - 1] || [])[1]), first = hl2N_((h[0] || [])[1]);
    return last == null ? null : Math.round(last - (first || 0));
  };
  const avOf = function (k) { const h = (pf[k] || {}).accountValueHistory; return Array.isArray(h) && h.length ? hl2N_((h[h.length - 1] || [])[1]) : null; };
  const tvl = avOf('day') != null ? avOf('day') : avOf('week') != null ? avOf('week') : avOf('allTime');
  if (tvl == null) throw new Error('HLP の預かり資産が読めません');
  const mo = pf.month || {}, avh = Array.isArray(mo.accountValueHistory) ? mo.accountValueHistory : [], ph = Array.isArray(mo.pnlHistory) ? mo.pnlHistory : [];
  const p0 = ph.length ? hl2N_((ph[0] || [])[1]) || 0 : 0, pmap = {};
  ph.forEach(function (x) { if (Array.isArray(x)) pmap[x[0]] = hl2N_(x[1]); });
  let series = avh.map(function (x) {
    if (!Array.isArray(x)) return null;
    const t = Math.round(Number(x[0])), av = hl2N_(x[1]), p = pmap[x[0]];
    return t && av != null ? [t, Math.round(av), p == null ? null : Math.round(p - p0)] : null;
  }).filter(Boolean);
  if (series.length > 60) { const step = (series.length - 1) / 59, s2 = []; for (let i = 0; i < 60; i++) s2.push(series[Math.round(i * step)]); series = s2; }
  const fol = v.followers;
  return { at: Date.now(), tvl: Math.round(tvl), pnlD: pnl('day'), pnlW: pnl('week'), pnlM: pnl('month'), pnlA: pnl('allTime'),
    apr: hl2N_(v.apr) == null ? null : Math.round(hl2N_(v.apr) * 1000) / 10,
    followers: Array.isArray(fol) ? fol.length : hl2N_(fol),
    kids: ((((v.relationship || {}).data || {}).childAddresses) || []).map(function (a) { return String(a).toLowerCase(); }),
    series: series };
}

/** 大口の候補 (stats-data の leaderboard): 口座の大きい順・今月の出来高あり・金庫や仕組みのアドレスは除く */
function hl2Leaderboard_(skip) {
  const j = JSON.parse(macroFetchText_(HL2_LB_URL));
  const rows = Array.isArray(j) ? j : (j && (j.leaderboardRows || j.rows)) || [];
  if (!rows.length) throw new Error('大口の一覧が空です');
  return rows.map(function (r) {
    r = r || {};
    const a = String(r.ethAddress || r.address || r.user || '').toLowerCase();
    const w = hl2Pairs_(r.windowPerformances), m = w.month || {}, d = w.day || {};
    return { a: a, name: r.displayName ? String(r.displayName).slice(0, 40) : null, av: hl2N_(r.accountValue), pnlD: hl2N_(d.pnl), pnlM: hl2N_(m.pnl), vlm: hl2N_(m.vlm) };
  }).filter(function (r) { return HL2_ADDR_RE.test(r.a) && r.av > 0 && r.vlm > 0 && !hl2System_(r.a) && skip.indexOf(r.a) < 0; })
    .sort(function (x, y) { return y.av - x.av; }).slice(0, HL2_TOP)
    .map(function (r) { return { a: r.a, name: r.name, av: Math.round(r.av), pnlD: r.pnlD == null ? null : Math.round(r.pnlD), pnlM: r.pnlM == null ? null : Math.round(r.pnlM) }; });
}
/** 1つの口座の先物のポジション (全部) → { av, all: [{c, side, v, lev, upnl, entry, liq, sz}] } */
function hl2Account_(a) {
  const s = macroHl_({ type: 'clearinghouseState', user: a });
  if (!s || typeof s !== 'object') throw new Error('空の応答');
  const all = (s.assetPositions || []).map(function (x) {
    const p = (x && x.position) || x || {}, sz = hl2N_(p.szi);
    if (!p.coin || !sz) return null;
    const v = Math.abs(hl2N_(p.positionValue) || 0), lev = p.leverage && typeof p.leverage === 'object' ? hl2N_(p.leverage.value) : hl2N_(p.leverage);
    const up = hl2N_(p.unrealizedPnl);
    return { c: String(p.coin), side: sz > 0 ? 'L' : 'S', v: Math.round(v), lev: lev, upnl: up == null ? null : Math.round(up), entry: hl2N_(p.entryPx), liq: hl2N_(p.liquidationPx), sz: Math.abs(sz) };
  }).filter(Boolean).sort(function (x, y) { return y.v - x.v; });
  return { av: hl2N_((s.marginSummary || s.crossMarginSummary || {}).accountValue), all: all };
}
/** 買い越し・売り越しの集計 (大口の一覧の人だけ。見張るアドレスだけの人は入れない) */
function hl2Net_(accts) {
  const m = {};
  accts.forEach(function (w) {
    const seen = {};
    w.all.forEach(function (p) {
      const x = m[p.c] = m[p.c] || { c: p.c, long: 0, short: 0, net: 0, nL: 0, nS: 0 };
      if (p.side === 'L') { x.long += p.v; if (!seen[p.c + 'L']) { x.nL++; seen[p.c + 'L'] = 1; } }
      else { x.short += p.v; if (!seen[p.c + 'S']) { x.nS++; seen[p.c + 'S'] = 1; } }
      x.net = x.long - x.short;
    });
  });
  const fixed = HL2_NET_COINS.map(function (c) { return m[c] || { c: c, long: 0, short: 0, net: 0, nL: 0, nS: 0 }; });
  const extra = Object.keys(m).filter(function (c) { return HL2_NET_COINS.indexOf(c) < 0; }).map(function (c) { return m[c]; })
    .sort(function (x, y) { return (y.long + y.short) - (x.long + x.short); }).slice(0, HL2_NET_EXTRA);
  return fixed.concat(extra);
}
/** 大口のポジション。lbPrev = 前回の大口の一覧の控え (6時間使い回す)、skip = 除くアドレス (HLP の子金庫) */
function hl2Whales_(lbPrev, skip) {
  const now = Date.now(), wl = hl2Wallets_(), out = { at: now, list: [], net: [], top: [], lbDown: false, failed: 0, nLb: 0 };
  let lb = lbPrev && lbPrev.list ? lbPrev : null;
  if (!lb || now - lb.at > HL2_LB_TTL - 5 * 60000) {
    try { lb = { at: now, list: hl2Leaderboard_(skip || []) }; }
    catch (e) { Logger.log('大口の一覧を取れません: ' + e); out.lbDown = true; }
  }
  out.lb = lb;
  const targets = [], seen = {};
  (lb ? lb.list : []).forEach(function (r) { seen[r.a] = targets.length; targets.push({ a: r.a, name: r.name, av: r.av, pnlD: r.pnlD, pnlM: r.pnlM, lb: true }); });
  wl.forEach(function (w) {
    if (seen[w.a] != null) { const t = targets[seen[w.a]]; t.w = true; if (w.n) t.name = w.n; return; }
    seen[w.a] = targets.length; targets.push({ a: w.a, name: w.n || null, av: null, pnlD: null, pnlM: null, lb: false, w: true });
  });
  const done = [];
  targets.slice(0, HL2_TOP + HL2_WALLETS_MAX).forEach(function (t) {   // 1回に30口座まで
    try {
      const r = hl2Account_(t.a);
      done.push(Object.assign(t, { av: r.av != null ? Math.round(r.av) : t.av, all: r.all }));
    } catch (e) { out.failed++; Logger.log('口座を読めません ' + t.a + ': ' + e); }
  });
  if (!done.length) throw new Error('どの口座も読めませんでした');
  const big = done.filter(function (w) { return w.lb; });
  out.net = hl2Net_(big);
  const tops = [];
  big.forEach(function (w) { w.all.forEach(function (p) { tops.push({ a: w.a, name: w.name, c: p.c, side: p.side, v: p.v, lev: p.lev }); }); });
  out.top = tops.sort(function (x, y) { return y.v - x.v; }).slice(0, 5);
  out.nLb = big.length;
  out.list = done.map(function (w) {
    return { a: w.a, name: w.name, av: w.av, pnlD: w.pnlD, pnlM: w.pnlM, w: !!w.w, lb: !!w.lb, n: w.all.length,
      ntl: w.all.reduce(function (s, p) { return s + p.v; }, 0), pos: w.all.slice(0, HL2_POS_KEEP) };
  });
  out.snap = {};
  done.filter(function (w) { return w.w; }).forEach(function (w) { const o = {}; w.all.forEach(function (p) { o[p.c] = [p.side, p.v, p.lev]; }); out.snap[w.a] = o; });
  return out;
}
/** 支援基金 (HYPE の買い戻し): HYPE の量と評価額 */
function hl2Af_() {
  const s = macroHl_({ type: 'spotClearinghouseState', user: HL2_AF });
  const b = ((s && s.balances) || []).filter(function (x) { return x && String(x.coin) === 'HYPE'; })[0];
  if (!b || hl2N_(b.total) == null) throw new Error('支援基金の HYPE が読めません');
  let px = null;
  try { px = hl2N_((macroHl_({ type: 'allMids' }) || {}).HYPE); } catch (e) { Logger.log('HYPE の価格を取れません: ' + e); }
  const hype = hl2N_(b.total);
  return { at: Date.now(), hype: Math.round(hype), px: px, usd: px != null ? Math.round(hype * px) : null, d1: null, d7: null, d1usd: null, d7usd: null };
}
/** 上場オークション: 新しいトークン (現物) と HIP-3 の先物市場の登録料 (どちらも HYPE) */
function hl2Gas_(g) {
  if (!g || typeof g !== 'object') return null;
  const s = hl2N_(g.startTimeSeconds), d = hl2N_(g.durationSeconds);
  return { start: s != null ? s * 1000 : null, end: s != null && d != null ? (s + d) * 1000 : null, startGas: hl2N_(g.startGas), currentGas: hl2N_(g.currentGas), endGas: hl2N_(g.endGas) };
}
function hl2Auction_() {
  const sp = hl2Gas_((macroHl_({ type: 'spotDeployState', user: '0x0000000000000000000000000000000000000000' }) || {}).gasAuction);
  if (!sp) throw new Error('上場オークションが読めません');
  let perp = null;
  try { perp = hl2Gas_(macroHl_({ type: 'perpDeployAuctionStatus' })); } catch (e) { Logger.log('HIP-3 のオークションを取れません: ' + e); }
  return { at: Date.now(), spot: sp, perp: perp };
}
function hl2Open_(g, now) { return !!(g && g.currentGas != null && g.end && g.end > now); }
/** 読み取りの文 (売買のすすめはしない) */
function hl2Read_(d, now) {
  const out = [], h = d.hlp, w = d.whales, af = d.af, au = d.auction;
  if (h && h.tvl != null) {
    out.push('HLP 金庫の預かりは ' + pmMoneyJa_(h.tvl) + '。損益は1日で ' + hl2Signed_(h.pnlD) + '、7日で ' + hl2Signed_(h.pnlW)
      + (h.pnlW != null ? (h.pnlW >= 0 ? ' (HLP がもうかっている = 取引する人たちが全体として損をしています)' : ' (HLP が損をしている = 取引する人たちが全体としてもうけています)') : ''));
  }
  if (w && w.nLb) {
    (w.net || []).filter(function (x) { return ['BTC', 'ETH', 'HYPE'].indexOf(x.c) >= 0 && (x.nL || x.nS); }).forEach(function (x) {
      out.push('大口' + w.nLb + '人のうち' + x.nL + '人が ' + x.c + ' を買い持ち、' + x.nS + '人が売り持ち。合計で ' + pmMoneyJa_(Math.abs(x.net)) + 'の' + (x.net >= 0 ? '買い越し' : '売り越し'));
    });
    const t = (w.top || [])[0];
    if (t) out.push('いちばん大きいポジションは ' + hl2Who_(t) + ' の ' + t.c + ' ' + (t.side === 'L' ? '買い' : '売り') + ' ' + pmMoneyJa_(t.v) + (t.lev ? ' (レバレッジ ' + t.lev + '倍)' : ''));
    out.push('※ 大口は他の取引所で反対の取引をして損を抑えている (ヘッジ) こともあるので、ここだけで向きは決められません');
  }
  if (af && af.hype != null) {
    out.push('買い戻し基金 (支援基金) は HYPE を ' + hl2Num_(af.hype) + '枚' + (af.usd != null ? ' (約 ' + pmMoneyJa_(af.usd) + ')' : '') + ' 持っています'
      + (af.d1 != null ? '。1日で ' + (af.d1 >= 0 ? '+' : '') + hl2Num_(af.d1) + '枚' + (af.d1usd != null ? ' (約 ' + pmMoneyJa_(Math.abs(af.d1usd)) + ')' : '') : '')
      + (af.d7 != null ? '、7日で ' + (af.d7 >= 0 ? '+' : '') + hl2Num_(af.d7) + '枚' : '') + (af.d1 != null || af.d7 != null ? ' 増えました' : ''));
  }
  if (au && au.spot) {
    const s = au.spot;
    if (hl2Open_(s, now)) out.push('新しいトークンの上場オークションは今 ' + hl2Num_(s.currentGas) + ' HYPE' + (af && af.px ? ' (約 ' + pmMoneyJa_(s.currentGas * af.px) + ')' : '') + '。あと ' + Math.max(1, Math.round((s.end - now) / 3600000)) + '時間で ' + hl2Num_(s.endGas != null ? s.endGas : 500) + ' HYPE まで下がります (高いほど上場したい人が多い)');
    else out.push('新しいトークンの上場オークションは今は開かれていません' + (s.endGas != null ? ' (前回の値段 ' + hl2Num_(s.endGas) + ' HYPE)' : ''));
  }
  return out;
}

function hl2Has_(d) { return !!(d && (d.hlp || d.whales || d.af || d.auction)); }
function hl2Load_() { try { return JSON.parse(pmRead_('hl2-latest.json') || 'null'); } catch (e) { return null; } }
/** 最新 (55分保存)。部分ごとに別々に取り、落ちた部分は前回の値のまま errors に名前 */
function hl2Data_(force) {
  const cur = hl2Load_();
  if (!force && cur && Date.now() - cur.at < HL2_TTL) return cur;
  const now = Date.now(), prev = cur || {}, d = { at: now, errors: [] };
  const run = function (k, fn) {
    try { d[k] = fn(); } catch (e) { d.errors.push(HL2_PARTS[k]); d[k] = prev[k] || null; Logger.log('Hyperliquid その2 ' + k + ' に失敗: ' + e); }
  };
  run('hlp', hl2Hlp_);
  const kids = d.hlp && d.hlp.kids ? d.hlp.kids : [];
  run('whales', function () { return hl2Whales_(prev.lb, kids); });
  run('af', hl2Af_);
  run('auction', hl2Auction_);
  if (d.errors.length === 4 && !hl2Has_(prev)) throw new Error('Hyperliquid から取得できませんでした (' + d.errors.join('・') + ')');
  // 大口の一覧の控えと、見張るアドレスの前回のポジション (通知用) は whales とは別に持つ
  d.lb = prev.lb || null;
  d.prevSnap = prev.snap || null;
  d.snap = Object.assign({}, prev.snap || {});
  if (d.whales && d.whales.at === now) {
    if (d.whales.lb) d.lb = d.whales.lb;
    if (d.whales.lbDown) d.errors.push('大口の一覧');
    Object.keys(d.whales.snap || {}).forEach(function (a) { d.snap[a] = d.whales.snap[a]; });
    delete d.whales.snap; delete d.whales.lb;
  }
  const wl = hl2Wallets_().map(function (w) { return w.a; });
  Object.keys(d.snap).forEach(function (a) { if (wl.indexOf(a) < 0) delete d.snap[a]; });
  if (d.af && d.af.at === now) hl2AfDelta_(d.af, now);
  d.read = hl2Read_(d, now);
  const save = Object.assign({}, d); delete save.prevSnap;
  try { pmWrite_('hl2-latest.json', JSON.stringify(save)); } catch (e) { Logger.log('hl2-latest.json を保存できません: ' + e); }
  return d;
}
/** 日ごとの記録から 1日・7日の増え方 (HYPE の量。ドルは増えた量 × 今の価格) */
function hl2AfDelta_(af, now) {
  const hist = hl2Hist_(10), today = pmJstDay_(now);
  const at = function (n) { const r = hist[pmDayAdd_(today, -n)]; return r && r.af && r.af[0] != null ? r.af[0] : null; };
  const p1 = at(1), p7 = at(7);
  af.d1 = p1 == null ? null : af.hype - p1;
  af.d7 = p7 == null ? null : af.hype - p7;
  af.d1usd = af.d1 != null && af.px != null ? Math.round(af.d1 * af.px) : null;
  af.d7usd = af.d7 != null && af.px != null ? Math.round(af.d7 * af.px) : null;
}
/** 日ごとの記録 (直近 days 日) */
function hl2Hist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    const f = pmLoadJson_('hl2-' + m + '.json');
    Object.keys(f).forEach(function (k) { if (k >= from) out[k] = f[k]; });
  });
  return out;
}
/** 見張るアドレスのポジションの変化 (初めて見たアドレスは覚えるだけ)。min = ドル */
function hl2Changes_(prevSnap, snap, min) {
  const hits = [], names = {};
  hl2Wallets_().forEach(function (w) { names[w.a] = w.n; });
  Object.keys(snap || {}).forEach(function (a) {
    if (!prevSnap || !prevSnap[a]) return;
    const p = prevSnap[a], n = snap[a], who = (names[a] ? names[a] + ' ' : '') + '(' + hl2Short_(a) + ')';
    const lev = function (x) { return x[2] ? ' (レバレッジ ' + x[2] + '倍)' : ''; }, sd = function (s) { return s === 'L' ? '買い持ち' : '売り持ち'; };
    Object.keys(p).concat(Object.keys(n)).filter(function (c, i, l) { return l.indexOf(c) === i; }).forEach(function (c) {
      const x = p[c], y = n[c];
      if (!x && y && y[1] >= min) hits.push('⭐ ' + who + ': ' + c + ' を新しく' + sd(y[0]) + ' ' + pmMoneyJa_(y[1]) + lev(y));
      else if (x && !y && x[1] >= min) hits.push('⭐ ' + who + ': ' + c + ' の' + sd(x[0]) + ' (' + pmMoneyJa_(x[1]) + ') を閉じました');
      else if (x && y && x[0] !== y[0] && Math.max(x[1], y[1]) >= min) hits.push('⭐ ' + who + ': ' + c + ' を' + sd(x[0]) + 'から' + sd(y[0]) + 'に変えました ' + pmMoneyJa_(y[1]) + lev(y));
    });
  });
  return hits;
}
/** 1時間ごと (SIDE_JOBS): 取り直して日ごとの行を残し、見張るアドレスの変化を知らせる */
function hl2Record_() {
  const d = hl2Data_(true), now = Date.now(), day = pmJstDay_(now), name = 'hl2-' + day.slice(0, 7) + '.json';
  const net = {};
  if (d.whales && d.whales.nLb) (d.whales.net || []).filter(function (x) { return HL2_NET_COINS.indexOf(x.c) >= 0; }).forEach(function (x) { net[x.c] = Math.round(x.net); });
  const row = { hlp: d.hlp ? [d.hlp.tvl, d.hlp.pnlD] : null, af: d.af ? [d.af.hype, d.af.usd] : null,
    gas: d.auction && hl2Open_(d.auction.spot, now) ? d.auction.spot.currentGas : null, net: Object.keys(net).length ? net : null };
  const file = pmLoadJson_(name); file[day] = row; pmWrite_(name, JSON.stringify(file));
  const to = pmMailTo_(), NT = ntf_();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.hlw || !d.whales || d.whales.at !== now) return row;
  const hits = hl2Changes_(d.prevSnap, d.snap, NT.hlwMin * 1e6);
  if (hits.length) {
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】Hyperliquid: 見張っているアドレスのポジションが変わりました',
      body: 'Hyperliquid で、見張っているアドレスのポジションが変わりました (' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n' + hits.map(function (h) { return '・' + h; }).join('\n')
        + '\n\n' + pmMoneyJa_(NT.hlwMin * 1e6) + '以上のポジションだけ知らせています (1時間ごとの確認)。\n※ ポリマーケット記録アプリからの自動通知です。売買はしていません。' });
  }
  return row;
}
/** doGet ?action=hl2 */
function hl2Get_(force) {
  let d = null, err = null;
  try { d = hl2Data_(force); } catch (e) { err = String(e); }
  const wallets = hl2Wallets_();
  if (!d) return { ok: false, version: GAS_VERSION, error: err, wallets: wallets };
  const out = {};
  Object.keys(d).forEach(function (k) { if (['snap', 'prevSnap', 'lb'].indexOf(k) < 0) out[k] = d[k]; });
  return { ok: hl2Has_(d), version: GAS_VERSION, hl2: out, hist: hl2Hist_(120), wallets: wallets };
}
function hl2PosLine_(p) { return p.c + ' ' + (p.side === 'L' ? '買い' : '売り') + ' ' + pmMoneyJa_(p.v) + (p.lev ? ' ×' + p.lev : ''); }
/** 毎朝のまとめに入れる欄 */
function pmHl2Section_() {
  const d = hl2Load_();
  if (!hl2Has_(d)) return null;
  const w = d.whales || {}, h = d.hlp, af = d.af, au = d.auction, now = Date.now();
  const netL = w.nLb ? (w.net || []).filter(function (x) { return HL2_NET_COINS.indexOf(x.c) >= 0; }).map(function (x) {
    if (!x.nL && !x.nS) return x.c + ': 大口のポジションはありません';
    return x.c + ': 買い ' + pmMoneyJa_(x.long) + ' (' + x.nL + '人) ／ 売り ' + pmMoneyJa_(x.short) + ' (' + x.nS + '人) → ' + (x.net >= 0 ? '買い越し ' : '売り越し ') + pmMoneyJa_(Math.abs(x.net));
  }) : [];
  const topL = (w.top || []).map(function (t) { return hl2Who_(t) + ' ' + hl2PosLine_(t); });
  const wl = (w.list || []).filter(function (x) { return x.w; }).map(function (x) { return '⭐ ' + hl2Who_(x) + ' 口座 ' + pmMoneyJa_(x.av) + ': ' + (x.pos.length ? x.pos.slice(0, 4).map(hl2PosLine_).join('、') : 'ポジションなし'); });
  const nums = [];
  if (h) nums.push('HLP 金庫: 預かり ' + pmMoneyJa_(h.tvl) + ' ／ 損益 1日 ' + hl2Signed_(h.pnlD) + '・7日 ' + hl2Signed_(h.pnlW) + '・30日 ' + hl2Signed_(h.pnlM) + (h.apr != null ? ' ／ 年率 ' + h.apr + '%' : ''));
  if (af) nums.push('買い戻し基金: HYPE ' + hl2Num_(af.hype) + '枚' + (af.usd != null ? ' (' + pmMoneyJa_(af.usd) + ')' : '') + (af.d1 != null ? ' ／ 1日 ' + (af.d1 >= 0 ? '+' : '') + hl2Num_(af.d1) + '枚' : '') + (af.d7 != null ? ' ／ 7日 ' + (af.d7 >= 0 ? '+' : '') + hl2Num_(af.d7) + '枚' : ''));
  if (au && au.spot) nums.push('上場オークション: ' + (hl2Open_(au.spot, now) ? '今 ' + hl2Num_(au.spot.currentGas) + ' HYPE (下限 ' + hl2Num_(au.spot.endGas != null ? au.spot.endGas : 500) + ' HYPE)' : '開かれていません'));
  const bl = function (t, l) { return l.length ? '\n■ ' + t + '\n' + l.map(function (x) { return '・' + x; }).join('\n') + '\n' : ''; };
  const text = '■■ Hyperliquid の金庫・大口・買い戻し\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n') + '\n'
    + bl('大口の買い越し・売り越し (' + (w.nLb || 0) + '人)', netL) + bl('大きいポジション (上位5つ)', topL) + bl('見張っているアドレス', wl) + bl('数字', nums)
    + ((d.errors || []).length ? '・一部取得できませんでした: ' + d.errors.join('、') + '\n' : '');
  const hb = function (t, l) { return l.length ? pmMailSub_(t) + l.map(function (x) { return pmMailRow_(esc(x)); }).join('') : ''; };
  const html = pmMailHead_('🐋 Hyperliquid の金庫・大口・買い戻し') + (d.read || []).map(function (x) { return pmMailRow_(esc(x)); }).join('')
    + hb('大口の買い越し・売り越し (' + (w.nLb || 0) + '人)', netL) + hb('大きいポジション (上位5つ)', topL) + hb('見張っているアドレス', wl) + hb('数字', nums);
  return { text: text, html: html };
}
/** AI に渡すレポートの節 */
function hl2ReportLines_(from) {
  const lines = ['## 12. Hyperliquid の HLP 金庫・大口のポジション・HYPE の買い戻し・上場オークション'];
  lines.push('HLP = 取引する人の反対側に立つ、みんなで出し合った金庫 (清算も引き受ける)。HLP がもうかる = 取引する人たちが全体として損をしている。買い戻し基金 (支援基金) = 手数料で HYPE を買い続けている仕組みのアドレス。上場オークション = 新しいトークンを上場する権利の値段 (HYPE、31時間で下がっていく)。大口 = 口座の大きい上位' + HL2_TOP + '人 (今月の出来高あり)。大口は他の取引所でヘッジしていることもある。');
  const hist = hl2Hist_(400), ds = Object.keys(hist).filter(function (k) { return k >= from; }).sort();
  if (ds.length) {
    lines.push(pmMdTable_(['日付', 'HLP の預かり', 'HLP の1日の損益', '買い戻し基金の HYPE', 'その評価額', '上場オークションの価格 (HYPE)', '大口の買い越し額 BTC', 'ETH', 'SOL', 'HYPE'], ds.map(function (k) {
      const r = hist[k] || {}, n = r.net || {}, m = function (v) { return v == null ? '-' : hl2Signed_(v); };
      return [k, r.hlp ? pmMoneyJa_(r.hlp[0]) : '-', r.hlp ? m(r.hlp[1]) : '-', r.af ? hl2Num_(r.af[0]) : '-', r.af && r.af[1] != null ? pmMoneyJa_(r.af[1]) : '-', r.gas == null ? '-' : r.gas, m(n.BTC), m(n.ETH), m(n.SOL), m(n.HYPE)];
    })));
  } else lines.push('(日ごとの記録はまだありません)');
  const d = hl2Load_();
  if (d && d.whales) {
    const w = d.whales;
    lines.push('### いまの大口の買い越し・売り越し (' + (w.nLb || 0) + '人)');
    lines.push(pmMdTable_(['銘柄', '買い持ちの合計', '人数', '売り持ちの合計', '人数', '差し引き'], (w.net || []).map(function (x) { return [x.c, pmMoneyJa_(x.long), x.nL, pmMoneyJa_(x.short), x.nS, hl2Signed_(x.net)]; })));
    const wl = (w.list || []).filter(function (x) { return x.w; });
    if (wl.length) {
      lines.push('### 見張っているアドレスのポジション');
      const rows = [];
      wl.forEach(function (x) { x.pos.forEach(function (p) { rows.push([hl2Who_(x), p.c, p.side === 'L' ? '買い' : '売り', pmMoneyJa_(p.v), p.lev == null ? '-' : p.lev + '倍', hl2Signed_(p.upnl), p.entry == null ? '-' : p.entry, p.liq == null ? '-' : p.liq]); }); });
      lines.push(pmMdTable_(['アドレス', '銘柄', '向き', '大きさ', 'レバレッジ', '含み損益', '建値', '清算価格'], rows));
    }
    if ((d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  }
  lines.push('');
  return lines;
}

// =====================================================================
//  DefiLlama — チェーンごとのお金の流れ (預かり資産 TVL・ステーブルコイン) と、先物 DEX の建玉
//    llama-latest.json … 最新 (6時間ごとに取り直す) / llama-YYYY-MM.json … 日ごとの記録 { 日付: { tvl, st, oi } }
//    ※ 先物 DEX の「出来高」は DefiLlama では有料なので、無料の「建玉」を使う
// =====================================================================

const LLAMA_TTL = 6 * 3600000;
const LLAMA_ALWAYS = ['Base', 'Solana', 'Hyperliquid L1', 'Ethereum', 'Arbitrum', 'BSC'];   // いつも推移を取るチェーン
const LLAMA_TOP = 12;            // 推移を取るチェーンの数 (TVL の上位 + 上の固定分)
const LLAMA_DAYS = 120;

function llamaJson_(url) { return JSON.parse(macroFetchText_(url)); }
function llamaDay_(sec) { return Utilities.formatDate(new Date(Number(sec) * 1000), 'Asia/Tokyo', 'yyyy-MM-dd'); }
/** 系列の n 日前からの変化率 (%) */
function llamaChg_(s, days) {
  if (!s || s.length < 2) return null;
  const last = s[s.length - 1], t = Date.parse(last[0]) - days * 86400000;
  for (let i = s.length - 1; i >= 0; i--) if (Date.parse(s[i][0]) <= t) return s[i][1] > 0 ? (last[1] / s[i][1] - 1) * 100 : null;
  return null;
}
function llamaFetchAll_() {
  const out = { at: Date.now(), chains: [], perps: [], errors: [] };
  let chains = [];
  try { chains = llamaJson_('https://api.llama.fi/v2/chains').filter(function (c) { return c.tvl > 0; }).sort(function (a, b) { return b.tvl - a.tvl; }); }
  catch (e) { out.errors.push('チェーンの一覧'); }
  let stc = {};
  try { llamaJson_('https://stablecoins.llama.fi/stablecoinchains').forEach(function (c) { stc[c.name] = ((c.totalCirculatingUSD || {}).peggedUSD) || 0; }); }
  catch (e) { out.errors.push('ステーブルコイン'); }
  const pick = chains.slice(0, LLAMA_TOP).map(function (c) { return c.name; });
  LLAMA_ALWAYS.forEach(function (n) { if (pick.indexOf(n) < 0 && chains.some(function (c) { return c.name === n; })) pick.push(n); });
  out.chains = chains.slice(0, 30).map(function (c) {
    const x = { n: c.name, tvl: Math.round(c.tvl), st: Math.round(stc[c.name] || 0), sym: c.tokenSymbol || '' };
    if (pick.indexOf(c.name) >= 0) {
      try {
        x.h = llamaJson_('https://api.llama.fi/v2/historicalChainTvl/' + encodeURIComponent(c.name)).slice(-LLAMA_DAYS)
          .map(function (r) { return [llamaDay_(r.date), Math.round(r.tvl)]; });
      } catch (e) { out.errors.push('TVL の推移 ' + c.name); }
      try {
        x.sh = llamaJson_('https://stablecoins.llama.fi/stablecoincharts/' + encodeURIComponent(c.name)).slice(-LLAMA_DAYS)
          .map(function (r) { return [llamaDay_(r.date), Math.round(((r.totalCirculating || r.totalCirculatingUSD || {}).peggedUSD) || 0)]; })
          .filter(function (r) { return r[1] > 0; });
      } catch (e) { out.errors.push('ステーブルコインの推移 ' + c.name); }
    }
    x.c1 = llamaChg_(x.h, 1); x.c7 = llamaChg_(x.h, 7); x.c30 = llamaChg_(x.h, 30);
    x.s7 = llamaChg_(x.sh, 7); x.s30 = llamaChg_(x.sh, 30);
    if (x.sh && x.sh.length > 30) x.s30d = x.sh[x.sh.length - 1][1] - x.sh[x.sh.length - 31][1];   // 30日でのステーブルコインの増減 (ドル)
    return x;
  });
  try { llamaPerps_(out); } catch (e) { out.errors.push('先物 DEX の建玉'); Logger.log(e); }
  return out;
}
/** 最新 (古ければ取り直す) */
function llamaData_(force) {
  let cur = null;
  try { cur = JSON.parse(pmRead_('llama-latest.json') || 'null'); } catch (e) {}
  if (force || !cur || Date.now() - cur.at > LLAMA_TTL) {
    const fresh = llamaFetchAll_();
    if (fresh.chains.length || !cur) { cur = fresh; try { pmWrite_('llama-latest.json', JSON.stringify(cur)); } catch (e) {} }
  }
  return cur;
}
/** 毎日: その日の値を1行残す */
function llamaLog_() {
  const d = llamaData_(false);
  if (!d || !d.chains.length) return;
  const row = { tvl: {}, st: {}, oi: {} };
  d.chains.forEach(function (c) { row.tvl[c.n] = c.tvl; if (c.st) row.st[c.n] = c.st; });
  d.perps.forEach(function (p) { row.oi[p.n] = p.oi; });
  row.px = {};   // 先物 DEX: [建玉, 手数料24時間, TVL]
  d.perps.forEach(function (p) { row.px[p.n] = [p.oi, p.f24 != null ? p.f24 : null, p.tvl != null ? p.tvl : null]; });
  const day = pmJstDay_(Date.now()), name = 'llama-' + day.slice(0, 7) + '.json';
  const cur = pmLoadJson_(name); cur[day] = row; pmWrite_(name, JSON.stringify(cur));
}


/* ---- 先物 DEX の詳しい情報 (建玉の推移・シェア・手数料・トークンの有無) ---- */
const LLAMA_PERP_N = 40;          // 一覧に入れる数
const LLAMA_HIST_DAYS = 90;       // 推移・シェアの期間
const LLAMA_PROTO_TTL = 24 * 3600000;
/** DefiLlama の先物系プロトコルの一覧 (トークン・TVL)。大きいので1日1回だけ取り、ドライブに保存 */
function llamaProtocols_() {
  let cur = null;
  try { cur = JSON.parse(pmRead_('llama-protocols.json') || 'null'); } catch (e) {}
  if (cur && Date.now() - cur.at < LLAMA_PROTO_TTL) return cur.m;
  const m = {};
  llamaJson_('https://api.llama.fi/protocols').forEach(function (p) {
    if (!/derivatives|options|prediction/i.test(p.category || '')) return;
    const sym = p.symbol && p.symbol !== '-' ? String(p.symbol) : '';
    m[String(p.id)] = { n: p.name, sym: sym, tvl: Math.round(p.tvl || 0), par: p.parentProtocol || '' };
  });
  try { pmWrite_('llama-protocols.json', JSON.stringify({ at: Date.now(), m: m })); } catch (e) {}
  return m;
}
function llamaPerps_(out) {
  const d = llamaJson_('https://api.llama.fi/overview/open-interest?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=false');
  out.oiTotal = Math.round(d.total24h || 0); out.oiC1 = d.change_1d; out.oiC7 = d.change_7d;
  let fees = {};
  try {
    (llamaJson_('https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true').protocols || []).forEach(function (p) {
      fees[p.name] = { f24: p.total24h, f30: p.total30d, fc30: p.change_1m };
    });
  } catch (e) { out.errors.push('先物 DEX の手数料'); }
  let protos = {};
  try { protos = llamaProtocols_(); } catch (e) { out.errors.push('先物 DEX のトークン'); }
  // 建玉の推移 (全体と DEX ごと): 直近90日
  const bd = (d.totalDataChartBreakdown || []).slice(-LLAMA_HIST_DAYS);
  const dates = bd.map(function (r) { return llamaDay_(r[0]); });
  const firstSeen = {};   // 30日以上前から建玉があったか (NEW の判定)
  const all = d.totalDataChartBreakdown || [];
  for (let i = Math.max(0, all.length - 400); i < all.length; i++) {
    Object.keys(all[i][1] || {}).forEach(function (k) { if (all[i][1][k] > 0 && firstSeen[k] == null) firstSeen[k] = all[i][0]; });
  }
  const nowSec = Date.now() / 1000;
  const perps = (d.protocols || []).filter(function (p) { return (p.total24h || 0) > 0; }).sort(function (a, b) { return b.total24h - a.total24h; }).slice(0, LLAMA_PERP_N)
    .map(function (p) {
      const pr = protos[String(p.defillamaId)] || protos[String(p.id)] || null;
      const par = pr && pr.par ? Object.keys(protos).map(function (k) { return protos[k]; }).find(function (x) { return x.par === pr.par && x.sym; }) : null;
      const sym = pr ? (pr.sym || (par && par.sym) || '') : null;   // null = 分からない
      const f = fees[p.name] || {};
      const fs = firstSeen[p.name];
      return { n: p.displayName || p.name, key: p.name, slug: p.slug || '', cat: p.category || '', ch: (p.chains || []).slice(0, 2), oi: Math.round(p.total24h),
        c1: p.change_1d, c7: p.change_7d, c30: p.change_1m,
        f24: f.f24 != null ? Math.round(f.f24) : null, f30: f.f30 != null ? Math.round(f.f30) : null, fc30: f.fc30 != null ? f.fc30 : null,
        tvl: pr ? pr.tvl : null, sym: sym, token: sym == null ? null : !!sym,
        isNew: fs != null && nowSec - fs < 30 * 86400 };
    });
  out.perps = perps;
  // シェアと推移 (上位 + トークン未発行の候補)
  const keys = perps.map(function (p) { return p.key; });
  out.oiHist = { dates: dates, total: bd.map(function (r) { return Math.round(Object.keys(r[1] || {}).reduce(function (n, k) { return n + (r[1][k] || 0); }, 0)); }), s: {} };
  keys.forEach(function (k) { out.oiHist.s[k] = bd.map(function (r) { return Math.round((r[1] || {})[k] || 0); }); });
}
/** アプリから: DEX の手数料の推移 (直近90日) */
function llamaFeesHist_(slug) {
  if (!/^[a-z0-9\-\.]{1,80}$/i.test(String(slug || ''))) return { ok: false, error: '名前が正しくありません' };
  try {
    const d = llamaJson_('https://api.llama.fi/summary/fees/' + encodeURIComponent(slug) + '?dataType=dailyFees&excludeTotalDataChartBreakdown=true');
    return { ok: true, h: (d.totalDataChart || []).slice(-LLAMA_HIST_DAYS).map(function (r) { return [llamaDay_(r[0]), Math.round(r[1] || 0)]; }) };
  } catch (e) { return { ok: false, error: '手数料の推移はありません' }; }
}
/** エアドロップ候補: トークン未発行の先物 DEX (予測市場・取引所の外のものは除く) */
function llamaIsCand_(x) { return x.token === false && !/prediction/i.test(x.cat || '') && (x.ch || []).indexOf('Off Chain') < 0; }

/* ---- DefiLlama その2: ハッキング・ペッグ・DEX・利回り ----
   llama2-latest.json … { at, pegs:{at, list, off}, hacks:{at, list}, dex:{at, ...}, yields:{at, ...}, errors:[名前], skipped:[k], read }
   llama2-YYYY-MM.json … 日ごとの記録 { 日付: { ymed, dexv24, pegOff } }
   部分ごとに別々に取り、取り直す間隔も別 (ペッグ1時間・ハッキング6時間・DEX 6時間・利回り24時間)。落ちた部分は前回の値のまま errors に名前
   ※ 資金調達 (/raises) とブリッジ (bridges.llama.fi) は有料になり取れないので使わない (2026-11 に確認) */
const LLAMA2_PARTS = [
  { k: 'pegs',   n: 'ステーブルコインの価格',   ttl: 1 * 3600000 },
  { k: 'hacks',  n: 'ハッキング被害',           ttl: 6 * 3600000 },
  { k: 'dex',    n: 'DEX の出来高',             ttl: 6 * 3600000, heavy: true },    // 応答が数MB (プロトコルごとのチェーン別の内訳つき)
  { k: 'yields', n: 'ステーブルコインの利回り', ttl: 24 * 3600000, heavy: true },   // 応答が10MB以上 (全部のプール)
];
const LLAMA2_SLACK = 5 * 60000;            // 1時間ごとのトリガーのずれ (少し早くても取り直す)
const LLAMA2_HEAVY_AFTER = 3.5 * 60000;    // 定期の取得の回 (pmAlert) の始まりからこれ以上たっていたら、重い部分は次の回に回す
const LLAMA2_PEG_MIN = 1e8;                // 見張るステーブルコイン: 流通量1億ドル以上
const LLAMA2_PEG_OFF = 0.5;                // 画面で「ペッグ外れ」とする1ドルからのずれ (%)
const LLAMA2_HACK_DAYS = 180, LLAMA2_HACK_MIN = 1e6, LLAMA2_HACK_N = 80;
const LLAMA2_YIELD_TVL = 1e8;
const LLAMA2_PEG_COOL = 12 * 3600000;
const LLAMA2_CHAIN_JA = { xdai: 'Gnosis', optimism: 'OP Mainnet', hyperliquid: 'Hyperliquid L1', avax: 'Avalanche', era: 'ZKsync Era', bsc: 'BSC', ethereum: 'Ethereum' };
var PM_RUN_T0 = 0;        // 定期の取得 (pmAlert → pmSideJobs_) が始まった時刻 (重い取得を飛ばす目安。それ以外では 0)
var LLAMA2_RUN = null;    // 直前の llamaMore_ で取りに行ったもの { due, ok, failed, skipped }

const llama2R_ = function (x, n) { if (x == null || x === '' || isNaN(Number(x))) return null; const p = Math.pow(10, n == null ? 1 : n); return Math.round(Number(x) * p) / p; };
function llama2Pegs_(now) {
  const d = llamaJson_('https://stablecoins.llama.fi/stablecoins?includePrices=true');
  const list = (d.peggedAssets || []).filter(function (a) { return a.pegType === 'peggedUSD'; }).map(function (a) {
    const circ = Number((a.circulating || {}).peggedUSD) || 0, px = Number(a.price);
    if (circ < LLAMA2_PEG_MIN || a.price == null || !(px > 0)) return null;   // 価格が無いものは見ない
    return { sym: String(a.symbol || ''), n: String(a.name || ''), px: llama2R_(px, 4), circ: Math.round(circ), dev: llama2R_((px - 1) * 100, 2) };
  }).filter(Boolean).sort(function (a, b) { return b.circ - a.circ; });
  if (!list.length) throw new Error('ステーブルコインの価格がありません');
  return { at: now, list: list, off: list.filter(function (x) { return Math.abs(x.dev) >= LLAMA2_PEG_OFF; }) };
}
function llama2Hacks_(now) {
  const a = llamaJson_('https://api.llama.fi/hacks');
  if (!Array.isArray(a)) throw new Error('ハッキングの一覧の形が違います');
  const from = now / 1000 - LLAMA2_HACK_DAYS * 86400;
  const list = a.filter(function (h) { return Number(h.date) >= from && Number(h.amount) >= LLAMA2_HACK_MIN; })
    .sort(function (x, y) { return Number(y.date) - Number(x.date) || Number(y.amount) - Number(x.amount); }).slice(0, LLAMA2_HACK_N)
    .map(function (h) {
      const ch = Array.isArray(h.chain) ? h.chain : h.chain ? [h.chain] : [];
      return { d: llamaDay_(h.date), n: String(h.name || ''), amt: Math.round(Number(h.amount)), ch: ch.slice(0, 3).map(String),
        cls: String(h.classification || ''), tech: String(h.technique || ''), ret: h.returnedFunds == null || isNaN(Number(h.returnedFunds)) ? null : Math.round(Number(h.returnedFunds)), br: !!h.bridgeHack };
    });
  return { at: now, list: list };
}
function llama2ChainName_(slug, all) {
  if (LLAMA2_CHAIN_JA[slug]) return LLAMA2_CHAIN_JA[slug];
  const key = function (s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  const hit = (all || []).filter(function (n) { return key(n) === key(slug); })[0];
  return hit || (String(slug).charAt(0).toUpperCase() + String(slug).slice(1));
}
function llama2Dex_(now) {
  const d = llamaJson_('https://api.llama.fi/overview/dexs?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true');
  if (!(Number(d.total24h) > 0)) throw new Error('DEX の出来高がありません');
  const P = (d.protocols || []).filter(function (p) { return Number(p.total24h) > 0; });
  const byChain = {};
  P.forEach(function (p) {
    const b = p.breakdown24h || {};
    Object.keys(b).forEach(function (c) {
      const o = b[c], v = typeof o === 'number' ? o : Object.keys(o || {}).reduce(function (n, k) { return n + (Number(o[k]) || 0); }, 0);
      byChain[c] = (byChain[c] || 0) + v;
    });
  });
  const tot = Number(d.total24h);
  const chg7 = function (o) { return llama2R_(o.change_7dover7d != null ? o.change_7dover7d : o.change_7d); };
  return { at: now, v24: Math.round(tot), v7: Math.round(Number(d.total7d) || 0), v30: Math.round(Number(d.total30d) || 0),
    c1: llama2R_(d.change_1d), c7: chg7(d), c30: llama2R_(d.change_30dover30d != null ? d.change_30dover30d : d.change_1m), n: P.length,
    chains: Object.keys(byChain).filter(function (c) { return byChain[c] > 0; }).sort(function (a, b) { return byChain[b] - byChain[a]; }).slice(0, 12)
      .map(function (c) { return { n: llama2ChainName_(c, d.allChains), v24: Math.round(byChain[c]), sh: llama2R_(byChain[c] / tot * 100) }; }),
    protos: P.slice().sort(function (a, b) { return b.total24h - a.total24h; }).slice(0, 15)
      .map(function (p) { return { n: String(p.displayName || p.name || ''), v24: Math.round(p.total24h), c7: chg7(p), ch: (p.chains || []).slice(0, 3).map(String) }; }) };
}
function llama2Yields_(now) {
  const d = llamaJson_('https://yields.llama.fi/pools');
  const P = (d.data || []).filter(function (p) {
    return p.stablecoin === true && p.exposure === 'single' && p.ilRisk === 'no' && Number(p.tvlUsd) >= LLAMA2_YIELD_TVL && p.apy != null && isFinite(Number(p.apy));
  });
  if (!P.length) throw new Error('ステーブルコインの利回りがありません');
  const a = P.map(function (p) { return Number(p.apy); }).sort(function (x, y) { return x - y; }), m = Math.floor(a.length / 2);
  return { at: now, n: P.length, med: llama2R_(a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2, 2),
    top: P.slice().sort(function (x, y) { return y.tvlUsd - x.tvlUsd; }).slice(0, 15).map(function (p) {
      return { proj: String(p.project || ''), sym: String(p.symbol || ''), ch: String(p.chain || ''), tvl: Math.round(p.tvlUsd), apy: llama2R_(p.apy, 2), base: llama2R_(p.apyBase, 2), rew: llama2R_(p.apyReward, 2) };
    }) };
}
const LLAMA2_FN = { pegs: llama2Pegs_, hacks: llama2Hacks_, dex: llama2Dex_, yields: llama2Yields_ };

/** 読み取りの文 (やさしい日本語。売買のすすめはしない) */
function llama2Read_(o, now) {
  const out = [];
  if (o.hacks) {
    const L = o.hacks.list || [], h = L[0], from = pmJstDay_(now - 30 * 86400000);
    const m30 = L.filter(function (x) { return x.d >= from; }), sum = m30.reduce(function (n, x) { return n + x.amt; }, 0);
    if (h) out.push('直近の大きなハッキング被害は ' + h.n + ' (' + usMd_(h.d) + (h.ch.length ? '・' + h.ch.join('・') : '') + ') で ' + pmMoneyJa_(h.amt)
      + (h.ret ? ' (うち ' + pmMoneyJa_(h.ret) + ' は戻りました)' : '') + '。この30日では ' + m30.length + '件・合計 ' + pmMoneyJa_(sum) + ' です');
    else out.push('この半年、100万ドル以上のハッキング被害の記録はありません');
  }
  if (o.pegs) {
    const off = o.pegs.off || [];
    if (off.length) out.push('1ドルからずれているステーブルコインがあります: ' + off.slice(0, 4).map(function (x) { return x.sym + ' ' + x.px.toFixed(4) + 'ドル (' + (x.dev >= 0 ? '+' : '−') + Math.abs(x.dev) + '%)'; }).join('、')
      + '。1ドルとの連動 (ペッグ) が揺らぐと、そのコインを使うサービスにも影響が出ることがあります');
    else out.push('主なステーブルコインはすべて1ドル付近です (流通量1億ドル以上の ' + (o.pegs.list || []).length + '種類)');
  }
  if (o.dex) {
    const x = o.dex;
    out.push('DEX の出来高は24時間で ' + pmMoneyJa_(x.v24) + '。直近7日 (' + pmMoneyJa_(x.v7) + ') は前の7日より ' + (x.c7 == null ? '-' : pmSigned_(x.c7))
      + (x.c7 == null ? '' : x.c7 >= 15 ? ': 取引が活発になっています' : x.c7 <= -15 ? ': 取引が落ち着いてきています' : ': 大きな変化はありません'));
  }
  if (o.yields && o.yields.med != null) {
    const y = o.yields.med;
    out.push('ステーブルコインを預けた時の利回り (預かり1億ドル以上の ' + o.yields.n + '件) の中央値は 年' + y + '%'
      + (y >= 8 ? ': 高めです。借りてでも投資したい人が多い (強気の人が多い) 目安です' : y <= 3 ? ': 低めです。お金を借りたい人が少なく、相場は落ち着いています' : ': ふつうの水準です'));
  }
  return out;
}
function llama2Cache_() { try { return JSON.parse(pmRead_('llama2-latest.json') || 'null'); } catch (e) { return null; } }
/** 最新 (古くなった部分だけ取り直す)。重い部分は定期の取得の時間が足りない時は飛ばし、1回に1つまで */
function llamaMore_(force) {
  const cur = llama2Cache_() || { at: 0, errors: [] };
  const now = Date.now(), elapsed = PM_RUN_T0 ? now - PM_RUN_T0 : 0;
  const age = function (p) { return cur[p.k] ? cur[p.k].at : 0; };
  const due = LLAMA2_PARTS.filter(function (p) { return force || !cur[p.k] || now - age(p) >= p.ttl - LLAMA2_SLACK; });
  LLAMA2_RUN = null;
  if (!due.length) return cur;
  // 軽いものから。重いものは古い順に1つだけ
  const order = due.filter(function (p) { return !p.heavy; }).concat(due.filter(function (p) { return p.heavy; }).sort(function (a, b) { return age(a) - age(b); }));
  const run = { due: due.map(function (p) { return p.k; }), ok: [], failed: [], skipped: [] };
  let heavy = 0;
  const bad = (cur.errKeys || []).slice();
  order.forEach(function (p) {
    if (p.heavy && (heavy >= 1 || elapsed > LLAMA2_HEAVY_AFTER)) { run.skipped.push(p.k); return; }
    if (p.heavy) heavy++;
    try {
      cur[p.k] = LLAMA2_FN[p.k](now); run.ok.push(p.k);
      if (bad.indexOf(p.k) >= 0) bad.splice(bad.indexOf(p.k), 1);
    } catch (e) {
      run.failed.push(p.k); if (bad.indexOf(p.k) < 0) bad.push(p.k);
      Logger.log('DefiLlama (その2) ' + p.k + ' に失敗: ' + e);
    }
  });
  LLAMA2_RUN = run;
  cur.errKeys = bad;
  cur.errors = LLAMA2_PARTS.filter(function (p) { return bad.indexOf(p.k) >= 0; }).map(function (p) { return p.n; });
  cur.skipped = run.skipped;
  if (run.ok.length) cur.at = now;
  cur.read = llama2Read_(cur, now);
  try { pmWrite_('llama2-latest.json', JSON.stringify(cur)); } catch (e) { Logger.log('llama2-latest.json を保存できません: ' + e); }
  return cur;
}
const llama2Has_ = function (d) { return !!d && LLAMA2_PARTS.some(function (p) { return !!d[p.k]; }); };
const llama2HackId_ = function (h) { return h.d + '|' + h.n; };
/** 日ごとの記録 (直近 days 日) → { 日付: { ymed, dexv24, pegOff } } */
function llama2Hist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    const f = pmLoadJson_('llama2-' + m + '.json');
    Object.keys(f).forEach(function (d) { if (d >= from) out[d] = f[d]; });
  });
  return out;
}
/** 1時間ごと (pmAlert の後の pmSideJobs_ から): 古い部分を取り直し、日ごとの行を残し、ハッキング・ペッグ外れを知らせる */
function llamaMoreRecord_() {
  const d = llamaMore_(false), run = LLAMA2_RUN;
  if (run && run.failed.length && !run.ok.length && !llama2Has_(d)) throw new Error('DefiLlama (ハッキング・ペッグ・DEX・利回り) を取得できません (' + d.errors.join('・') + ')');
  const now = Date.now(), day = pmJstDay_(now), name = 'llama2-' + day.slice(0, 7) + '.json';
  const row = { ymed: d.yields ? d.yields.med : null, dexv24: d.dex ? d.dex.v24 : null, pegOff: d.pegs ? (d.pegs.off || []).length : null };
  if (row.ymed != null || row.dexv24 != null || row.pegOff != null) {
    const f = pmLoadJson_(name);
    if (JSON.stringify(f[day]) !== JSON.stringify(row)) { f[day] = row; pmWrite_(name, JSON.stringify(f)); }
  }
  llama2Alert_(d, now);
  return d;
}
/** 通知: 新しいハッキング被害 (基準 hackMin 百万ドル以上)・ペッグ外れ (pegPct % 以上、同じコインは12時間に1回)。1回の実行で1通 */
function llama2Alert_(d, now) {
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_();
  if (!to || !pmMailOn_('PM_ALERT_ON')) return;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('LLAMA2_SENT') || '{}') || {}; } catch (e) {}
  const before = JSON.stringify(sent), hits = [];
  if (d.hacks && d.hacks.list) {
    const L = d.hacks.list;
    if (!sent.h) sent.h = L.map(llama2HackId_);   // 初めての時は、今あるものを覚えるだけ (まとめて送らない)
    else {
      const fresh = L.filter(function (h) { return sent.h.indexOf(llama2HackId_(h)) < 0; });
      if (NT.hack) fresh.filter(function (h) { return h.amt >= NT.hackMin * 1e6 && h.d >= pmJstDay_(now - 30 * 86400000); }).forEach(function (h) {
        hits.push(h.n + ' でハッキング被害 (' + usMd_(h.d) + (h.ch.length ? '・' + h.ch.join('・') : '') + '): ' + pmMoneyJa_(h.amt) + ' — '
          + [h.cls ? '分類: ' + h.cls : '', h.tech ? '手口: ' + h.tech : '', h.ret ? '戻った額: ' + pmMoneyJa_(h.ret) : '', h.br ? 'ブリッジ (チェーンをまたぐ仕組み) の被害' : ''].filter(Boolean).join(' ／ ')
          + ' (基準 ' + pmMoneyJa_(NT.hackMin * 1e6) + ' 以上)');
      });
      sent.h = fresh.map(llama2HackId_).concat(sent.h).slice(0, 300);
    }
  }
  sent.p = sent.p || {};
  Object.keys(sent.p).forEach(function (k) { if (now - sent.p[k] > 7 * 86400000) delete sent.p[k]; });
  if (NT.peg && d.pegs) (d.pegs.list || []).filter(function (x) { return x.circ >= 5e8 && Math.abs(x.dev) >= NT.pegPct; })   /* 通知は流通量5億ドル以上だけ (小さいコインはいつも少しずれているため) */.forEach(function (x) {
    const k = x.sym + '|' + x.n;
    if (sent.p[k] && now - sent.p[k] < LLAMA2_PEG_COOL) return;
    hits.push(x.sym + ' (' + x.n + ') が ' + x.px.toFixed(4) + 'ドル — 1ドルから ' + (x.dev >= 0 ? '+' : '−') + Math.abs(x.dev) + '% ずれています (流通量 ' + pmMoneyJa_(x.circ) + '、基準 ±' + NT.pegPct + '%)。'
      + (x.dev < 0 ? '売られて1ドルを下回っています' : '買いが集まり1ドルを上回っています'));
    sent.p[k] = now;
  });
  if (hits.length) {
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】DefiLlama: ' + hits[0].split(' — ')[0].slice(0, 44),
      body: 'DefiLlama で気になる動きがありました (' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n・' + hits.join('\n\n・')
        + '\n\n■ いまの読み取り\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n')
        + '\n\n※ ポリマーケット記録アプリからの自動通知です。売買はしていません。' });
  }
  if (JSON.stringify(sent) !== before) props.setProperty('LLAMA2_SENT', JSON.stringify(sent));
}
/** 毎朝のまとめに入れる欄 */
function pmDealsSection_() {
  const d = llamaMore_(false);
  if (!llama2Has_(d)) return null;
  const since = pmJstDay_(Date.now() - 7 * 86400000);
  const hk = d.hacks ? (d.hacks.list || []).filter(function (h) { return h.d >= since; }).slice(0, 8) : null;
  const off = d.pegs ? d.pegs.off || [] : null;
  const hl = function (h) { return usMd_(h.d) + ' ' + h.n + ': ' + pmMoneyJa_(h.amt) + (h.ch.length ? ' (' + h.ch.join('・') + ')' : '') + (h.tech ? ' ／ 手口: ' + h.tech : '') + (h.ret ? ' ／ 戻った額 ' + pmMoneyJa_(h.ret) : ''); };
  const pl = function (x) { return x.sym + ' (' + x.n + '): ' + x.px.toFixed(4) + 'ドル (' + (x.dev >= 0 ? '+' : '−') + Math.abs(x.dev) + '%) ／ 流通量 ' + pmMoneyJa_(x.circ); };
  const x = d.dex, y = d.yields;
  const dexLine = x ? '24時間 ' + pmMoneyJa_(x.v24) + ' ／ 7日 ' + pmMoneyJa_(x.v7) + (x.c7 != null ? ' (前の7日比 ' + pmSigned_(x.c7) + ')' : '') + ' ／ 上位: ' + (x.protos || []).slice(0, 3).map(function (p) { return p.n + ' ' + pmMoneyJa_(p.v24); }).join('、') : null;
  const yLine = y ? '中央値 年' + y.med + '% (' + y.n + '件) ／ 預かりが大きいところ: ' + (y.top || []).slice(0, 3).map(function (p) { return p.proj + ' ' + p.sym + ' ' + p.apy + '%'; }).join('、') : null;
  let text = '■■ ハッキング・ステーブルコイン・DEX (DefiLlama)\n' + (d.read || []).map(function (s) { return '・' + s; }).join('\n') + '\n';
  let html = pmMailHead_('🚨 ハッキング・ステーブルコイン・DEX (DefiLlama)') + (d.read || []).map(function (s) { return pmMailRow_(esc(s)); }).join('');
  if (hk) {
    text += '\n■ この7日のハッキング被害 (100万ドル以上)\n' + (hk.length ? hk.map(function (h) { return '・' + hl(h); }).join('\n') : '・ありませんでした') + '\n';
    html += pmMailSub_('この7日のハッキング被害 (100万ドル以上)') + (hk.length ? hk.map(function (h) { return pmMailRow_(esc(hl(h))); }).join('') : pmMailRow_('ありませんでした'));
  }
  if (off) {
    text += '\n■ ステーブルコインのペッグ (1ドルから0.5%以上ずれているもの)\n' + (off.length ? off.map(function (p) { return '・' + pl(p); }).join('\n') : '・主なステーブルコインはすべて1ドル付近です') + '\n';
    html += pmMailSub_('ステーブルコインのペッグ (1ドルから0.5%以上ずれているもの)') + (off.length ? off.map(function (p) { return pmMailRow_('<span style="color:#b91c1c">' + esc(pl(p)) + '</span>'); }).join('') : pmMailRow_('主なステーブルコインはすべて1ドル付近です'));
  }
  if (dexLine) { text += '\n■ DEX の出来高\n・' + dexLine + '\n'; html += pmMailSub_('DEX の出来高') + pmMailRow_(esc(dexLine)); }
  if (yLine) { text += '\n■ ステーブルコインの利回り (預かり1億ドル以上)\n・' + yLine + '\n'; html += pmMailSub_('ステーブルコインの利回り (預かり1億ドル以上)') + pmMailRow_(esc(yLine)); }
  if ((d.errors || []).length) text += '・一部取得できませんでした: ' + d.errors.join('、') + '\n';
  return { text: text, html: html };
}
/** AI に渡すレポートの節 */
function llama2ReportLines_(from) {
  const d = llamaMore_(false), lines = ['## 11. ハッキング被害・ステーブルコインのペッグ・DEX の出来高・利回り (DefiLlama)'];
  lines.push('金額はドル。ずれ = ステーブルコインの価格の1ドルからの差 (%)。利回りの中央値 = ステーブルコインだけを預ける (値下がりの心配が少ない) 預かり1億ドル以上のプールの年利回り (APY) の中央値で、高いほど借りてでも投資したい人が多い。');
  if ((d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  const v = function (x) { return x == null || x === '' ? '-' : x; };
  const hk = d.hacks ? (d.hacks.list || []).filter(function (h) { return h.d >= from; }) : [];
  lines.push('### この期間のハッキング被害 (100万ドル以上)');
  lines.push(hk.length ? pmMdTable_(['日付', '名前', '被害額', 'チェーン', '分類', '手口', '戻った額'], hk.map(function (h) { return [h.d, h.n, h.amt, h.ch.join('・') || '-', v(h.cls), v(h.tech), v(h.ret)]; })) : '(ありません)');
  lines.push('### いまのペッグ外れ (1ドルから0.5%以上)');
  const off = d.pegs ? d.pegs.off || [] : [];
  lines.push(!d.pegs ? '(取得できていません)' : off.length ? pmMdTable_(['銘柄', '名前', '価格', 'ずれ (%)', '流通量'], off.map(function (x) { return [x.sym, x.n, x.px, x.dev, x.circ]; })) : '(ありません。主なステーブルコインはすべて1ドル付近です)');
  const h = llama2Hist_(400), ds = Object.keys(h).filter(function (x) { return x >= from; }).sort();
  lines.push('### 日ごとの記録');
  lines.push(ds.length ? pmMdTable_(['日付', 'DEX 出来高 (24時間)', 'ステーブル利回りの中央値 (%)', 'ペッグ外れの数'], ds.map(function (x) { return [x, v(h[x].dexv24), v(h[x].ymed), v(h[x].pegOff)]; })) : '(この期間の記録はありません)');
  if (d.dex && (d.dex.protos || []).length) {
    lines.push('### DEX の出来高の上位 (いま)');
    lines.push(pmMdTable_(['名前', '24時間', '7日の変化 (%)', 'チェーン'], d.dex.protos.slice(0, 10).map(function (p) { return [p.n, p.v24, v(p.c7), p.ch.join('・')]; })));
  }
  lines.push('');
  return lines;
}

// =====================================================================
//  オプション市場 (Deribit の公開データ) — BTC・ETH
//    予想変動率 (DVOL)・プット/コール比率・満期ごとの建玉・スキュー・マックスペイン
//    opt-latest.json … 最新 (1時間ごとに取り直す) / opt-YYYY-MM.json … 日ごとの記録 (その日の最後の値)
//      { 日付: { BTC: [価格, DVOL, P/C(建玉), P/C(出来高), 建玉(ドル), 出来高(ドル), スキュー, マックスペイン, その満期] } }
// =====================================================================

const OPT_URL = 'https://www.deribit.com/api/v2/public';
const OPT_CURS = ['BTC', 'ETH'];
const OPT_TTL = 55 * 60000;
const OPT_DVOL_DAYS = 90;
const OPT_COOLDOWN = 12 * 3600000;
const OPT_MON = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

function optJson_(path) {
  const d = JSON.parse(macroFetchText_(OPT_URL + path));
  if (!d || d.result == null) throw new Error('Deribit から読めません: ' + path.split('?')[0]);
  return d.result;
}
/** 'BTC-27NOV26-100000-C' → { exp:'2026-11-27', t:満期の時刻 (UTC 8時), k:100000, cp:'C' } */
function optName_(name) {
  const m = String(name).match(/^[A-Z]+-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:d\d+)?)-([CP])$/);
  if (!m || !OPT_MON[m[2]]) return null;
  const y = 2000 + Number(m[3]), mo = OPT_MON[m[2]], d = Number(m[1]);
  return { exp: y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2), t: Date.UTC(y, mo - 1, d, 8), k: Number(m[4].replace('d', '.')), cp: m[5] };
}
const optR_ = function (x, n) { const p = Math.pow(10, n == null ? 1 : n); return x == null || isNaN(x) ? null : Math.round(x * p) / p; };

/** 1つの満期をまとめる。S = { 行使価格: [コール建玉, プット建玉, コールIV, プットIV] } (建玉は枚数=コイン) */
function optExpiry_(e, px, now) {
  const ks = Object.keys(e.S).map(Number).sort(function (a, b) { return a - b; });
  const fwd = e.fwd || px;
  const near = function (target) { return ks.reduce(function (b, k) { return b == null || Math.abs(k - target) < Math.abs(b - target) ? k : b; }, null); };
  const atmK = near(fwd), at = e.S[atmK] || [];
  const ivs = [at[2], at[3]].filter(function (x) { return x > 0; });
  // マックスペイン: 満期にその価格で終わると、買い手の受け取りの合計がいちばん小さくなる行使価格
  let mp = null, best = Infinity;
  ks.forEach(function (s) {
    let pain = 0;
    ks.forEach(function (k) { const r = e.S[k]; if (s > k) pain += r[0] * (s - k); else if (s < k) pain += r[1] * (k - s); });
    if (pain < best) { best = pain; mp = s; }
  });
  // スキュー: 10%下のプットの IV − 10%上のコールの IV (プラス = 下落への保険が割高)
  let skew = null;
  const pk = near(fwd * 0.9), ck = near(fwd * 1.1);
  if (pk != null && ck != null && Math.abs(pk / fwd - 0.9) < 0.04 && Math.abs(ck / fwd - 1.1) < 0.04 && e.S[pk][3] > 0 && e.S[ck][2] > 0) skew = e.S[pk][3] - e.S[ck][2];
  const top = function (i) { return ks.reduce(function (b, k) { return e.S[k][i] > (b == null ? 0 : e.S[b][i]) ? k : b; }, null); };
  const strikes = ks.filter(function (k) { return k >= px * 0.6 && k <= px * 1.6 && (e.S[k][0] > 0 || e.S[k][1] > 0); })
    .map(function (k) { return [k, optR_(e.S[k][0]), optR_(e.S[k][1])]; });
  return { exp: e.exp, days: optR_((e.t - now) / 86400000), c: optR_(e.c), p: optR_(e.p), oi: Math.round((e.c + e.p) * px), pc: e.c > 0 ? optR_(e.p / e.c, 2) : null,
    vol: Math.round((e.vc + e.vp) * px), iv: ivs.length ? optR_(ivs.reduce(function (a, x) { return a + x; }, 0) / ivs.length) : null,
    mp: mp, skew: optR_(skew), topC: top(0), topP: top(1), strikes: strikes };
}

/** 数字から読み取れることを、やさしい文にする (画面とメールで同じ文を使う) */
function optRead_(o) {
  const out = [];
  const dv = o.dvol;
  if (dv && dv.v != null) {
    const pos = dv.rank == null ? '' : dv.rank >= 80 ? '直近' + OPT_DVOL_DAYS + '日で高い水準: 大きな値動きを警戒しています' : dv.rank <= 20 ? '直近' + OPT_DVOL_DAYS + '日で低い水準: 市場は落ち着いています (急変の前に低くなることもあります)' : '直近' + OPT_DVOL_DAYS + '日の中ほど';
    out.push('予想変動率 (DVOL) は ' + dv.v + (dv.d1 != null ? ' (24時間で ' + (dv.d1 >= 0 ? '+' : '−') + Math.abs(dv.d1) + ')' : '') + (pos ? '。' + pos : ''));
    out.push('今後1日の値動きの目安は ±' + optR_(dv.v / Math.sqrt(365)) + '% (DVOL から計算)');
  }
  if (o.skew != null) {
    out.push(o.skew >= 3 ? '下落への保険 (プット) が割高です (スキュー +' + o.skew + '): 下げを警戒しています'
      : o.skew <= -3 ? '上昇への賭け (コール) が割高です (スキュー ' + o.skew + '): 上げを期待しています'
      : '上げと下げの警戒はほぼ同じです (スキュー ' + (o.skew >= 0 ? '+' : '') + o.skew + ')');
  }
  if (o.pc != null) {
    out.push('プット/コール比率 (建玉) は ' + o.pc + ': ' + (o.pc >= 1 ? 'プット (下落への備え) のほうが多い' : o.pc <= 0.5 ? 'コール (上昇への賭け) がかなり多い' : 'コール (上昇への賭け) のほうが多い (普段もこの形です)'));
  }
  const m = o.main;
  if (m && m.mp != null && o.px) {
    const gap = (m.mp / o.px - 1) * 100;
    out.push('建玉がいちばん大きい満期は ' + m.exp.slice(5).replace('-', '/') + ' (あと' + Math.max(0, Math.round(m.days)) + '日)。マックスペインは ' + Number(m.mp).toLocaleString() + 'ドル (今の価格より ' + (gap >= 0 ? '+' : '−') + Math.abs(optR_(gap)) + '%)');
  }
  return out;
}

function optOne_(cur, now) {
  const rows = optJson_('/get_book_summary_by_currency?currency=' + cur + '&kind=option');
  let px = 0;
  const E = {};
  rows.forEach(function (r) {
    const n = optName_(r.instrument_name);
    if (!n || n.t <= now) return;
    if (!px && r.estimated_delivery_price > 0) px = r.estimated_delivery_price;
    const e = E[n.exp] || (E[n.exp] = { exp: n.exp, t: n.t, c: 0, p: 0, vc: 0, vp: 0, fwd: 0, S: {} });
    if (r.underlying_price > 0) e.fwd = r.underlying_price;
    const s = e.S[n.k] || (e.S[n.k] = [0, 0, 0, 0]);
    const oi = Number(r.open_interest) || 0, vol = Number(r.volume) || 0;
    if (n.cp === 'C') { e.c += oi; e.vc += vol; s[0] += oi; s[2] = Number(r.mark_iv) || 0; }
    else { e.p += oi; e.vp += vol; s[1] += oi; s[3] = Number(r.mark_iv) || 0; }
  });
  if (!px) throw new Error(cur + ' のオプションが見つかりません');
  const exps = Object.keys(E).sort().map(function (k) { return optExpiry_(E[k], px, now); });
  let c = 0, p = 0, vc = 0, vp = 0;
  Object.keys(E).forEach(function (k) { c += E[k].c; p += E[k].p; vc += E[k].vc; vp += E[k].vp; });
  const out = { px: px, oi: Math.round((c + p) * px), pc: c > 0 ? optR_(p / c, 2) : null, vol: Math.round((vc + vp) * px), pcVol: vc > 0 ? optR_(vp / vc, 2) : null, exps: exps };
  // スキューは30日にいちばん近い満期 (7日以上先) で見る
  const sk = exps.filter(function (e) { return e.days >= 7 && e.skew != null; }).sort(function (a, b) { return Math.abs(a.days - 30) - Math.abs(b.days - 30); })[0];
  out.skew = sk ? sk.skew : null; out.skewExp = sk ? sk.exp : null;
  const main = exps.slice().sort(function (a, b) { return b.oi - a.oi; })[0];
  out.main = main ? { exp: main.exp, days: main.days, mp: main.mp, oi: main.oi } : null;
  // DVOL (30日先までの予想変動率、年率%)。12時間ごとの終値
  try {
    const d = optJson_('/get_volatility_index_data?currency=' + cur + '&start_timestamp=' + (now - OPT_DVOL_DAYS * 86400000) + '&end_timestamp=' + now + '&resolution=43200').data || [];
    const s = d.map(function (r) { return [r[0], optR_(r[4])]; }).filter(function (r) { return r[1] > 0; });
    if (s.length) {
      const last = s[s.length - 1], ago = function (ms) { let b = null; s.forEach(function (r) { if (r[0] <= last[0] - ms) b = r; }); return b; };
      const a1 = ago(86400000), a7 = ago(7 * 86400000), vals = s.map(function (r) { return r[1]; });
      out.dvol = { v: last[1], d1: a1 ? optR_(last[1] - a1[1]) : null, d7: a7 ? optR_(last[1] - a7[1]) : null,
        lo: Math.min.apply(null, vals), hi: Math.max.apply(null, vals), rank: Math.round(vals.filter(function (x) { return x <= last[1]; }).length / vals.length * 100), s: s };
    }
  } catch (e) { out.dvolErr = String(e).slice(0, 120); }
  out.read = optRead_(out);
  return out;
}

function optData_(force) {
  let cur = null;
  try { cur = JSON.parse(pmRead_('opt-latest.json') || 'null'); } catch (e) {}
  if (force || !cur || Date.now() - cur.at > OPT_TTL) {
    const now = Date.now(), fresh = { at: now, cur: {}, errors: [] };
    OPT_CURS.forEach(function (c) { try { fresh.cur[c] = optOne_(c, now); } catch (e) { fresh.errors.push(c + ': ' + String(e).slice(0, 120)); Logger.log('オプション ' + c + ' に失敗: ' + e); } });
    if (Object.keys(fresh.cur).length) { cur = fresh; try { pmWrite_('opt-latest.json', JSON.stringify(cur)); } catch (e) {} }
    else if (!cur) throw new Error(fresh.errors.join(' / ') || 'オプションのデータを取得できません');
  }
  return cur;
}

/** 1時間ごと (pmAlert の後の pmSideJobs_ から): 最新を取り直し、その日の値を残す。DVOL が大きく動いたら知らせる */
function optRecord_() {
  const d = optData_(true);
  const now = Date.now();
  if (now - d.at > 5 * 60000) throw new Error('オプションの最新を取得できません (前回の値のまま)');
  const day = pmJstDay_(now), name = 'opt-' + day.slice(0, 7) + '.json';
  const entry = {};
  Object.keys(d.cur).forEach(function (c) {
    const o = d.cur[c];
    entry[c] = [Math.round(o.px * 100) / 100, o.dvol ? o.dvol.v : null, o.pc, o.pcVol, o.oi, o.vol, o.skew, o.main ? o.main.mp : null, o.main ? o.main.exp : null];
  });
  const file = pmLoadJson_(name); file[day] = entry; pmWrite_(name, JSON.stringify(file));
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.opt) return entry;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('OPT_ALERT_SENT') || '{}'); } catch (e) {}
  const hits = [];
  Object.keys(d.cur).forEach(function (c) {
    const o = d.cur[c], dv = o.dvol;
    if (!dv || dv.d1 == null || Math.abs(dv.d1) < NT.dvol || (sent[c] && now - sent[c] < OPT_COOLDOWN)) return;
    hits.push(c + ' の予想変動率 (DVOL) が24時間で ' + (dv.d1 > 0 ? '+' : '−') + Math.abs(dv.d1) + ' (' + optR_(dv.v - dv.d1) + ' → ' + dv.v + ') — '
      + (dv.d1 > 0 ? 'オプション市場が大きな値動きを警戒し始めました' : '警戒がゆるみました') + '\n  ' + o.read.slice(1).join('\n  '));
    sent[c] = now;
  });
  if (hits.length) {
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】オプション市場: ' + hits[0].split(' — ')[0].slice(0, 44),
      body: 'オプション市場 (Deribit) で大きな変化がありました (' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n・' + hits.join('\n\n・')
        + '\n\nDVOL = これから30日の値動きの大きさを、オプションの値段から逆算したもの (年率%)。上がるほど、市場が大きな動きに備えています。\n※ ポリマーケット記録アプリからの自動通知です。売買はしていません。' });
    props.setProperty('OPT_ALERT_SENT', JSON.stringify(sent));
  }
  return entry;
}

/** 日ごとの記録 (直近 days 日) → { 日付: { BTC:[...], ETH:[...] } } */
function optHist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    const f = pmLoadJson_('opt-' + m + '.json');
    Object.keys(f).forEach(function (d) { if (d >= from) out[d] = f[d]; });
  });
  return out;
}

/** 毎朝のまとめに入れる欄 */
function pmOptSection_() {
  const d = optData_(false);
  if (!d || !d.cur || !Object.keys(d.cur).length) return null;
  let text = '■■ オプション市場 (Deribit)\n', html = pmMailHead_('🎯 オプション市場');
  OPT_CURS.forEach(function (c) {
    const o = d.cur[c]; if (!o) return;
    const head = c + ': 価格 ' + Math.round(o.px).toLocaleString() + 'ドル ／ 建玉 ' + pmMoneyJa_(o.oi) + ' ／ 24時間の出来高 ' + pmMoneyJa_(o.vol);
    const near = o.exps.filter(function (e) { return e.oi > 0; }).slice().sort(function (a, b) { return b.oi - a.oi; }).slice(0, 4).sort(function (a, b) { return a.exp < b.exp ? -1 : 1; });
    const el = function (e) { return e.exp.slice(5).replace('-', '/') + ' (あと' + Math.max(0, Math.round(e.days)) + '日): 建玉 ' + pmMoneyJa_(e.oi) + '、P/C ' + (e.pc == null ? '-' : e.pc) + '、IV ' + (e.iv == null ? '-' : e.iv + '%') + '、マックスペイン ' + (e.mp == null ? '-' : Number(e.mp).toLocaleString() + 'ドル'); };
    text += '\n■ ' + head + '\n' + o.read.map(function (x) { return '・' + x; }).join('\n') + '\n' + (near.length ? '・建玉の大きい満期:\n' + near.map(function (e) { return '  - ' + el(e); }).join('\n') + '\n' : '');
    html += pmMailSub_(head) + o.read.map(function (x) { return pmMailRow_(esc(x)); }).join('') + near.map(function (e) { return pmMailRow_('<span style="color:#4b5563">満期 ' + esc(el(e)) + '</span>'); }).join('');
  });
  return { text: text, html: html };
}

/** AI に渡すレポートの節 */
function optReportLines_(from) {
  const lines = [], hist = optHist_(200), ds = Object.keys(hist).filter(function (d) { return d >= from; }).sort();
  lines.push('## 8. オプション市場 (Deribit、日ごとの最後の値)');
  lines.push('DVOL = これから30日の予想変動率 (年率%)。P/C = プットの建玉 ÷ コールの建玉 (1より大きいと下落への備えが多い)。スキュー = 10%下のプットの IV − 10%上のコールの IV (プラスは下落への警戒)。マックスペイン = 建玉がいちばん大きい満期で、買い手の受け取りが最小になる価格。');
  let latest = null;
  try { latest = optData_(false); } catch (e) {}
  OPT_CURS.forEach(function (c) {
    lines.push('### ' + c);
    const o = latest && latest.cur ? latest.cur[c] : null;
    if (o) {
      lines.push('いまの読み取り: ' + o.read.join(' ／ '));
      lines.push(pmMdTable_(['満期', '残り日数', '建玉', 'P/C', 'IV (ATM)', 'スキュー', 'マックスペイン', 'コール最大の行使価格', 'プット最大の行使価格'], o.exps.filter(function (e) { return e.oi > 0; }).map(function (e) {
        return [e.exp, Math.max(0, Math.round(e.days)), pmMoneyJa_(e.oi), e.pc == null ? '-' : e.pc, e.iv == null ? '-' : e.iv + '%', e.skew == null ? '-' : e.skew, e.mp == null ? '-' : e.mp, e.topC == null ? '-' : e.topC, e.topP == null ? '-' : e.topP];
      })));
    }
    const rows = ds.filter(function (d) { return hist[d][c]; });
    if (rows.length) {
      lines.push(pmMdTable_(['日付', '価格', 'DVOL', 'P/C (建玉)', 'P/C (出来高)', '建玉', '出来高', 'スキュー', 'マックスペイン (満期)'], rows.map(function (d) {
        const x = hist[d][c], v = function (y) { return y == null ? '-' : y; };
        return [d, '$' + Number(x[0]).toLocaleString(), v(x[1]), v(x[2]), v(x[3]), pmMoneyJa_(x[4]), pmMoneyJa_(x[5]), v(x[6]), x[7] == null ? '-' : x[7] + ' (' + x[8] + ')'];
      })));
    } else lines.push('(日ごとの記録はまだありません)');
  });
  lines.push('');
  return lines;
}

// =====================================================================
//  ニュースと公式発表 (RSS)
//    FRB・SEC・CFTC の公式発表と、暗号資産の主なニュースサイトの RSS を1時間ごとに取り込む。
//    ドライブに残すのは 題 (原文)・リンク・AI が書いた日本語の題と一行要約だけ (記事の本文や説明文は保存しない)
// =====================================================================

const NEWS_FEEDS = [
  { k: 'frb',      n: 'FRB',           url: 'https://www.federalreserve.gov/feeds/press_all.xml', off: true },
  { k: 'sec',      n: 'SEC',           url: 'https://www.sec.gov/news/pressreleases.rss', off: true },
  { k: 'cftc',     n: 'CFTC',          url: 'https://www.cftc.gov/RSS/RSSGP/rssgp.xml', off: true },
  { k: 'coindesk', n: 'CoinDesk',      url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', off: false },
  { k: 'theblock', n: 'The Block',     url: 'https://www.theblock.co/rss.xml', off: false },
  { k: 'ctg',      n: 'Cointelegraph', url: 'https://cointelegraph.com/rss', off: false },
  { k: 'decrypt',  n: 'Decrypt',       url: 'https://decrypt.co/feed', off: false },
];
const NEWS_UA = 'Mozilla/5.0 (compatible; market-notes/1.0)';   // SEC は名乗りのない取得を断るので、すべてのフィードで付ける
const NEWS_KEEP_H = 72;          // 取り込むのは72時間以内の記事
const NEWS_LATEST_DAYS = 7;      // news-latest.json に入れる期間
const NEWS_LATEST_MAX = 300;
const NEWS_AI_MAX = 30;          // 1回の実行で AI に渡す数
const NEWS_AI_BATCH = 15;        // 1回の Gemini で渡す数
const NEWS_MAIL_MAX = 8;
const NEWS_DESC_MAX = 600;
const NEWS_FX_MAX = 15;          // 資金調達の読み取りの後追い: 1回の実行で送り直す数
const NEWS_FX_RESERVE = 40;      // 後追いは、1日の Gemini の上限がこれより多く残っている時だけ (アプリの和訳の分を残す)
const NEWS_FX_CATS = ['ETF・機関投資家', 'DeFi・プロジェクト', '暗号資産市場', 'その他'];
const NEWS_CATS = ['金融政策', '規制', 'ETF・機関投資家', '暗号資産市場', 'DeFi・プロジェクト', '資金調達', 'ハッキング・事故', 'マクロ経済', 'その他'];
const NEWS_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };

function newsFeed_(k) { for (let i = 0; i < NEWS_FEEDS.length; i++) if (NEWS_FEEDS[i].k === k) return NEWS_FEEDS[i]; return { k: k, n: k, off: false }; }
function newsEnt_(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (all, c) {
    if (c[0] === '#') {
      const n = c[1] === 'x' || c[1] === 'X' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
      try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; } catch (e) { return ''; }
    }
    const v = NEWS_ENT[c.toLowerCase()];
    return v != null ? v : all;
  });
}
/** 要素の中身 (CDATA はそのまま・それ以外は文字参照を戻す) */
function newsText_(raw) {
  let out = '';
  String(raw || '').split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).forEach(function (p) {
    out += /^<!\[CDATA\[/.test(p) ? p.slice(9, -3) : newsEnt_(p);
  });
  return out;
}
/** HTML の断片 → ふつうの文 (タグを除き、文字参照を戻し、空白をまとめる) */
function newsPlain_(s) {
  return newsEnt_(String(s || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function newsTag_(block, tags) {
  for (let i = 0; i < tags.length; i++) {
    const m = block.match(new RegExp('<' + tags[i] + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tags[i] + '\\s*>', 'i'));
    if (m && m[1].trim()) return m[1];
  }
  return '';
}
/** RSS / Atom の文字列 → [{ title, link, t, desc }] (題かリンクの無いもの・http(s) 以外のリンクは除く) */
function newsParse_(xml, now) {
  now = now || Date.now();
  xml = String(xml || '');
  const out = [];
  const add = function (block, atom) {
    const title = newsPlain_(newsText_(newsTag_(block, ['title'])));
    let link = '';
    if (atom) {
      const ls = block.match(/<link\b[^>]*>/gi) || [];
      for (let i = 0; i < ls.length && !link; i++) {
        const rel = (ls[i].match(/\brel\s*=\s*["']([^"']*)["']/i) || [])[1];
        const href = (ls[i].match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1];
        if (href && (!rel || rel === 'alternate')) link = newsEnt_(href);
      }
    }
    if (!link) link = newsText_(newsTag_(block, ['link'])).trim();
    if (!link) { const g = block.match(/<guid\b[^>]*isPermaLink\s*=\s*["']true["'][^>]*>([\s\S]*?)<\/guid>/i); if (g) link = newsText_(g[1]).trim(); }
    link = link.replace(/\s+/g, '');
    if (!title || !/^https?:\/\//i.test(link)) return;
    const ds = newsPlain_(newsText_(newsTag_(block, atom ? ['published', 'updated'] : ['pubDate', 'dc:date', 'published', 'updated'])));
    let t = Date.parse(ds);
    if (isNaN(t)) t = now;
    let desc = newsPlain_(newsText_(newsTag_(block, atom ? ['summary', 'content'] : ['description', 'content:encoded', 'summary'])));
    if (desc.length > NEWS_DESC_MAX) desc = desc.slice(0, NEWS_DESC_MAX - 1) + '…';
    out.push({ title: title.slice(0, 300), link: link.slice(0, 1000), t: Math.min(t, now), desc: desc });
  };
  let m;
  const ri = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  while ((m = ri.exec(xml))) add(m[1], false);
  const re = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  while ((m = re.exec(xml))) add(m[1], true);
  return out;
}
function newsId_(link) { return pmHash_(link) + pmHash_(link.length + ':' + link.split('').reverse().join('')); }
function newsMonth_(t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'yyyy-MM'); }
function newsWhen_(t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'M/d HH:mm'); }
function newsTitle_(x) { return x.ja || x.ti; }
function newsPrompt_() {
  return 'あなたは、英語のニュースの見出しを日本語の利用者向けに整理する係です。\n'
    + '利用者の興味: ' + pmProfile_() + '\n'
    + '入力は JSON 配列 [{"i":番号,"s":"出どころ","t":"見出し","d":"説明 (無いこともある)"}]。\n'
    + '出力は JSON 配列 [{"i":番号,"ja":"日本語の題","sum":"一行の要約","sc":点数,"cat":"分野","fund":資金調達の情報 か null}] だけにしてください。\n'
    + '・ja: 見出しの自然な日本語訳 (説明や補足は足さない)\n'
    + '・sum: 何が起きたかを、自分の言葉で日本語1文・80文字以内にまとめる (原文の文をそのまま訳して長く写さない)\n'
    + '・sc: 利用者の興味との関係。3=興味の中心そのもので重要 / 2=関係が深い / 1=少し関係 / 0=関係なし\n'
    + '・cat: 次から1つ: ' + NEWS_CATS.join(', ') + '。会社・プロジェクトが投資家からお金を集めた記事は「資金調達」\n'
    + '・fund: 上場していない会社・プロジェクトが、株・SAFE・トークンを投資家に売って資金を調達した (seed / pre-seed / series A〜D / strategic / private round / token sale) と見出しか説明にある時だけ'
    + ' {"p":"名前 (英語の表記のまま)","amt":調達額のドル (数。"$12M" → 12000000。書かれていない・ドル以外の通貨は null),"r":"ラウンド (英語のまま。Seed, Series A, Strategic など。無ければ null)",'
    + '"inv":["主導した投資家" (最大3。無ければ [])],"oth":ほかに名前の出た投資家の数 か null,"val":評価額のドル か null,'
    + '"sec":"分野 (DeFi, 決済, インフラ, ゲーム, AI, 取引所, ウォレット, L1/L2, RWA, その他 から1つ)","note":"補足 (日本語40文字以内。ドル以外の金額はここに書く。無ければ省く)"}。'
    + 'それ以外はすべて null。次は資金調達ではない: 借入・融資・債務 (debt)・クレジットライン (credit facility)・転換社債や社債 (convertible notes / bonds)・'
    + '上場企業の資金集め (株の売り出し・ATM・上場企業の PIPE など、上場企業のものはすべて)・企業の暗号資産の購入 (トレジャリー)・ETF の資金の出入り・ファンドの設立・買収や合併・助成金 (grant)・ハッキング・プロトコルの収益・訴訟\n'
    + '・例: "Acme raises $12M seed round led by Paradigm" → "cat":"資金調達","fund":{"p":"Acme","amt":12000000,"r":"Seed","inv":["Paradigm"],"oth":null,"val":null,"sec":"DeFi"}'
    + ' / "Bitcoin ETFs see $500M outflows" → "fund":null / "MARA raises $185M in debt financing" → "fund":null\n'
    + '・人名・団体名は一般的なカタカナ表記。定着した英字 (SEC, ETF, FOMC など) は英字のまま。数字・金額は変えない\n'
    + '・用語集 (原文 → 訳):\n' + PM_GLOSSARY.map(function (g) { return '  ' + g[0] + ' → ' + g[1]; }).join('\n');
}

/** 1時間ごと (pmAlert の後の pmSideJobs_ から): フィードを取り込み、和訳・判定し、大事なものを知らせる。全部のフィードが失敗した時だけ投げる */
function newsRecord_() {
  const now = Date.now(), cut = now - NEWS_KEEP_H * 3600000;
  const got = [], errors = [], desc = {};
  NEWS_FEEDS.forEach(function (f) {
    try {
      const xml = macroFetchText_(f.url, { headers: { 'User-Agent': NEWS_UA, Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8' } });
      if (!/<(rss|feed|rdf:RDF)\b/i.test(xml)) throw new Error('RSS / Atom ではありません');
      newsParse_(xml, now).forEach(function (x) { if (x.t >= cut) got.push({ f: f, x: x }); });
    } catch (e) { errors.push(f.n); Logger.log('ニュース ' + f.n + ' の取得に失敗: ' + e); }
  });
  if (errors.length === NEWS_FEEDS.length) throw new Error('ニュースを1つも取得できませんでした (' + errors.join(', ') + ')');

  // 月ごとのファイル (今月・先月と、記事の月)
  const months = hlMonths_(now, 2);
  got.forEach(function (g) { const m = newsMonth_(g.x.t); if (months.indexOf(m) < 0) months.push(m); });
  const files = {}, dirty = {};
  months.forEach(function (m) { files[m] = pmLoadJson_('news-' + m + '.json'); });
  const find = function (id) { for (const m in files) if (files[m][id]) return files[m][id]; return null; };
  got.forEach(function (g) {
    const id = newsId_(g.x.link);
    if (g.x.desc) desc[id] = g.x.desc;   // AI に渡すためだけに使う (保存しない)
    if (find(id)) return;
    const m = newsMonth_(g.x.t);
    files[m][id] = { t: g.x.t, s: g.f.k, ti: g.x.title, l: g.x.link };
    dirty[m] = 1;
  });

  // AI: まだ和訳していないもの (新しい順に最大30件)
  const props = PropertiesService.getScriptProperties();
  const scored = [], raised = [];
  let aiErr = null;
  if (props.getProperty('GEMINI_KEY')) {
    const since = now - NEWS_LATEST_DAYS * 86400000, pend = [];
    // 資金調達の読み直し (1回だけ): 14日以内の fund のある記事を、下の後追いに混ぜる (知らせない)。今回の和訳より前に印を付ける
    try { fundRecheckMark_(files, dirty, now); } catch (e) { Logger.log('資金調達の読み直しの準備に失敗: ' + e); }
    Object.keys(files).forEach(function (m) { Object.keys(files[m]).forEach(function (id) { const x = files[m][id]; if (!x.ja && x.t >= since) pend.push({ id: id, m: m, x: x }); }); });
    pend.sort(function (a, b) { return b.x.t - a.x.t; });
    const todo = pend.slice(0, NEWS_AI_MAX);
    try {
      for (let i = 0; i < todo.length; i += NEWS_AI_BATCH) {
        const chunk = todo.slice(i, i + NEWS_AI_BATCH);
        const out = pmGemini_(newsPrompt_(), chunk.map(function (p, j) { return { i: j, s: newsFeed_(p.x.s).n, t: p.x.ti, d: String(desc[p.id] || '').slice(0, 300) }; }), 4096);
        (Array.isArray(out) ? out : []).forEach(function (o) {
          const p = chunk[Number(o && o.i)];
          if (!p || !o.ja) return;
          p.x.ja = String(o.ja).slice(0, 200);
          if (o.sum) p.x.sum = String(o.sum).slice(0, 120);
          p.x.sc = Math.max(0, Math.min(3, Math.round(Number(o.sc) || 0)));
          p.x.cat = NEWS_CATS.indexOf(o.cat) >= 0 ? o.cat : 'その他';
          fundTake_(p, o, raised);
          dirty[p.m] = 1; scored.push(p);
        });
      }
    } catch (e) { aiErr = String(e); Logger.log('ニュースの和訳に失敗: ' + e); }   // 取り込んだ記事は失わない (次の実行でまた訳す)
    // 資金調達の読み取りの後追い: この変更より前に和訳した記事 (fx が無い) を、上限に余裕がある時だけ1回 (15件まで) 送り直す
    if (!aiErr && pmAiDayLeft_() > NEWS_FX_RESERVE) {
      const back = [], rkSince = now - FUND_RECHECK_DAYS * 86400000;
      Object.keys(files).forEach(function (m) { Object.keys(files[m]).forEach(function (id) { const x = files[m][id]; if (x.ja && !x.fx && ((x.t >= since && NEWS_FX_CATS.indexOf(x.cat) >= 0) || (x.rk && x.t >= rkSince))) back.push({ id: id, m: m, x: x }); }); });
      back.sort(function (a, b) { return b.x.t - a.x.t; });
      const chunk = back.slice(0, NEWS_FX_MAX);
      if (chunk.length) {
        try {
          const out = pmGemini_(newsPrompt_(), chunk.map(function (p, j) { return { i: j, s: newsFeed_(p.x.s).n, t: p.x.ti, d: String(desc[p.id] || '').slice(0, 300) }; }), 4096);
          (Array.isArray(out) ? out : []).forEach(function (o) { const p = chunk[Number(o && o.i)]; if (p && !p.x.fx) fundTake_(p, o, p.x.rk ? null : raised); });
          chunk.forEach(function (p) { p.x.fx = 1; delete p.x.rk; dirty[p.m] = 1; });   // 答えが無かったものも送り直さない
        } catch (e) { Logger.log('資金調達の後追いに失敗: ' + e); }
      }
    }
  }
  try { fundAlert_(raised, now); } catch (e) { Logger.log('資金調達の通知に失敗: ' + e); }

  // 通知: 今回判定したもののうち、重要度が基準以上 (1件につき1回だけ)
  try {
    const NT = ntf_(), to = pmMailTo_();
    if (to && pmMailOn_('PM_ALERT_ON') && NT.news) {
      const hits = scored.filter(function (p) { return p.x.sc >= NT.newsMin && !p.x.m; })
        .sort(function (a, b) { return (b.x.sc - a.x.sc) || (b.x.t - a.x.t); }).slice(0, NEWS_MAIL_MAX);
      if (hits.length) {
        const body = '大事そうなニュース・公式発表がありました (' + newsWhen_(now) + ' 日本時間)\n\n'
          + hits.map(function (p, i) {
            const f = newsFeed_(p.x.s);
            return (i + 1) + '. [' + f.n + (f.off ? '・公式' : '') + '] ' + newsWhen_(p.x.t) + '\n   ' + p.x.ja + (p.x.sum ? '\n   ' + p.x.sum : '') + '\n   原文: ' + p.x.ti + '\n   ' + p.x.l;
          }).join('\n\n')
          + '\n\n※ ポリマーケット記録アプリが1時間ごとに確認しています。題と要約は AI が書いたもので、間違いがあり得ます。元の記事で確かめてください。';
        MailApp.sendEmail({ to: to, subject: '【ポリマーケット】ニュース: ' + hits[0].x.ja.slice(0, 60), body: body,
          htmlBody: pmMailHtml_('📰 ニュースと公式発表', hits.map(function (p) {
            const f = newsFeed_(p.x.s);
            return pmMailRow_('<b>' + esc(p.x.ja) + '</b> <span style="color:#6b7280;font-size:12px">[' + esc(f.n) + (f.off ? '・公式' : '') + '] ' + esc(newsWhen_(p.x.t)) + '</span>'
              + '<div style="font-size:12px;color:#6b7280"><a href="' + esc(p.x.l) + '">元の記事</a> ・ ' + esc(p.x.ti) + '</div>', p.x.sum || '');
          }).join('')) });
        hits.forEach(function (p) { p.x.m = 1; dirty[p.m] = 1; });
      }
    }
  } catch (e) { Logger.log('ニュースの通知に失敗: ' + e); }

  Object.keys(dirty).forEach(function (m) { pmWrite_('news-' + m + '.json', JSON.stringify(files[m])); });
  const since = now - NEWS_LATEST_DAYS * 86400000, items = [];
  Object.keys(files).forEach(function (m) { Object.keys(files[m]).forEach(function (id) { const x = files[m][id]; if (x.t >= since) items.push(newsItem_(id, x)); }); });
  items.sort(function (a, b) { return b.t - a.t; });
  pmWrite_('news-latest.json', JSON.stringify({ at: now, items: items.slice(0, NEWS_LATEST_MAX), errors: errors, aiErr: aiErr }));
  return { n: got.length, errors: errors };
}
function newsItem_(id, x) {
  const o = { id: id, t: x.t, s: x.s, ti: x.ti, l: x.l };
  ['ja', 'sum', 'sc', 'cat', 'fund'].forEach(function (k) { if (x[k] != null) o[k] = x[k]; });
  return o;
}
/** 最近のもの (新しい順) */
function newsList_(hours) {
  let d = null;
  try { d = JSON.parse(pmRead_('news-latest.json') || 'null'); } catch (e) {}
  if (!d || !Array.isArray(d.items)) return [];
  const from = Date.now() - hours * 3600000;
  return d.items.filter(function (x) { return x.t >= from; }).sort(function (a, b) { return b.t - a.t; });
}
/** 大事なもの (公式発表・重要度2以上) を並べる: 公式 → 重要度 → 新しい順 */
function newsPick_(list, n) {
  return list.filter(function (x) { return newsFeed_(x.s).off || x.sc >= 2; }).sort(function (a, b) {
    return (newsFeed_(b.s).off - newsFeed_(a.s).off) || ((b.sc || 0) - (a.sc || 0)) || (b.t - a.t);
  }).slice(0, n);
}
function newsLine_(x) { return '・[' + newsFeed_(x.s).n + '] ' + newsTitle_(x) + (x.sum ? ' — ' + x.sum : ''); }
function newsHtmlRow_(x) {
  const f = newsFeed_(x.s);
  return pmMailRow_('<span style="color:#6b7280;font-size:12px">[' + esc(f.n) + (f.off ? '・公式' : '') + ']</span> <a href="' + esc(x.l) + '">' + esc(newsTitle_(x)) + '</a>', x.sum || '');
}
/** 毎朝のまとめの欄 (無ければ null) */
function pmNewsSection_() {
  const list = newsPick_(newsList_(24), 12);
  if (!list.length) return null;
  return {
    text: '■■ ニュースと公式発表 (直近24時間)\n' + list.map(function (x) { return newsLine_(x) + '\n  ' + x.l; }).join('\n') + '\n',
    html: pmMailHead_('📰 ニュースと公式発表 (直近24時間)') + list.map(newsHtmlRow_).join(''),
  };
}
/** 急変のメールに足す欄 (無ければ null) */
function newsAlertBlock_() {
  const list = newsPick_(newsList_(6), 5);
  if (!list.length) return null;
  return {
    text: '\n\n■ 直近6時間のニュース (動いた理由の手がかり)\n' + list.map(function (x) { return newsLine_(x) + '\n  ' + x.l; }).join('\n'),
    html: pmMailSub_('📰 直近6時間のニュース (動いた理由の手がかり)') + list.map(newsHtmlRow_).join(''),
  };
}
/** AI に渡すレポートの節 */
function newsReportLines_(from) {
  const t0 = Date.parse(from + 'T00:00:00+09:00'), all = [];
  const n = Math.ceil((Date.now() - t0) / (28 * 86400000)) + 1;
  hlMonths_(Date.now(), n).forEach(function (m) {
    const f = pmLoadJson_('news-' + m + '.json');
    Object.keys(f).forEach(function (id) { if (f[id].t >= t0) all.push(newsItem_(id, f[id])); });
  });
  const rows = all.filter(function (x) { return newsFeed_(x.s).off || x.sc >= 2; }).sort(function (a, b) { return b.t - a.t; }).slice(0, 150);
  const lines = ['## 9. ニュースと公式発表', '公式 = FRB・SEC・CFTC の発表。重要度 = AI が利用者の興味に照らして付けた 0〜3 (3 が最も重要)。題と要約は AI が書いたもの。'];
  if (rows.length) {
    lines.push(pmMdTable_(['日時 (日本時間)', '出どころ', '題', '要約', '重要度'], rows.map(function (x) {
      const f = newsFeed_(x.s);
      return [Utilities.formatDate(new Date(x.t), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'), f.n + (f.off ? ' (公式)' : ''), x.ja ? x.ja + ' (' + x.ti + ')' : x.ti, x.sum || '-', x.sc == null ? '-' : x.sc];
    })));
  } else lines.push('(この期間の記録はありません)');
  lines.push('');
  return lines;
}


/* ---- 資金調達 (ニュースから) ----
   ニュースの Gemini (newsRecord_ の1回の呼び出し) が、資金調達の記事だけ fund = { p, amt, r, inv, oth, val, sec, note } を返す。
   記事には fx = 1 (資金調達の読み取り済み) を付ける。同じ調達を複数のサイトが書いたものは fundList_ で1行にまとめる */
const FUND_DAY = 86400000;
const FUND_MERGE_DAYS = 14;      // 同じ名前をまとめる期間
const FUND_MAIL_H = 48;          // これより古い記事は知らせない
const FUND_TOP_VC = [/\ba16z\b|andreessen/i, /\bparadigm\b/i, /\bsequoia\b/i, /coinbase ventures/i, /binance labs|\byzi labs\b/i, /\bpolychain\b/i, /\bpantera\b/i,
  /\bmulticoin\b/i, /\bdragonfly\b/i, /founders fund/i, /electric capital/i, /\bframework\b/i, /jump crypto/i, /\bvariant\b/i, /\bhaun\b/i];
const FUND_SUFFIX = ['protocol', 'finance', 'labs', 'lab', 'network', 'foundation', 'xyz', 'io'];
const FUND_ROUND_JA = { 'seed': 'シード', 'pre-seed': 'プレシード', 'preseed': 'プレシード', 'pre seed': 'プレシード', 'strategic': '戦略的出資' };
/** 名前をそろえる (小文字・記号と空白を除く・protocol / labs などの言葉を外す) */
function fundKey_(name) {
  const w = String(name || '').toLowerCase().replace(/[^a-z0-9぀-ヿ一-鿿]+/g, ' ').trim().split(' ').filter(Boolean);
  while (w.length > 1 && FUND_SUFFIX.indexOf(w[w.length - 1]) >= 0) w.pop();
  let k = w.join('');
  ['protocol', 'finance', 'labs', 'network', 'foundation'].forEach(function (x) { if (k.length > x.length + 2 && k.slice(-x.length) === x) k = k.slice(0, -x.length); });
  return k;
}
function fundStr_(v, max) {
  if (typeof v !== 'string') return null;
  v = v.replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
}
/** Gemini の答えを確かめる (おかしなものは null) */
function fundClean_(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const p = fundStr_(o.p, 60);
  if (!p || !fundKey_(p)) return null;
  const num = function (v, max) { return v == null ? null : (typeof v === 'number' && isFinite(v) && v > 0 && v < max) ? v : undefined; };
  const amt = num(o.amt, 5e10), val = num(o.val, 1e13);
  if (amt === undefined || val === undefined) return null;
  if (o.r != null && typeof o.r !== 'string') return null;
  if (o.inv != null && !Array.isArray(o.inv)) return null;
  if (o.oth != null && !(typeof o.oth === 'number' && o.oth >= 0 && o.oth < 1000 && Math.floor(o.oth) === o.oth)) return null;
  const inv = [];
  (o.inv || []).forEach(function (n) { const v = fundStr_(n, 40); if (v && inv.length < 3 && !inv.some(function (x) { return x.toLowerCase() === v.toLowerCase(); })) inv.push(v); });
  const f = { p: p, amt: amt == null ? null : Math.round(amt), r: fundStr_(o.r, 30), inv: inv, oth: o.oth == null ? null : o.oth, val: val == null ? null : Math.round(val), sec: fundStr_(o.sec, 20) || 'その他' };
  const note = fundStr_(o.note, 40);
  if (note) f.note = note;
  return f;
}
/** 借入・債務の言葉 (英語・日本語)。これがある記事は資金調達として扱わない (AI が借入を資金調達と答えることがあるため) */
const FUND_DEBT_RE = /\b(debts?|loans?|credit (facility|facilities|line)|convertibles?|notes offering|senior notes|bonds?)\b|債務|借入|借り入れ|融資|社債|債券/i;
function fundDebt_(texts) { return texts.some(function (t) { return typeof t === 'string' && FUND_DEBT_RE.test(t); }); }
/** 1件の答えから fund を記事に書く (newsRecord_ から)。raised が null の時 (読み直し) は知らせない */
function fundTake_(p, o, raised) {
  let f = fundClean_(o && o.fund);
  const debt = fundDebt_([o && o.ja, o && o.sum, p.x.ti, p.x.ja, p.x.sum]);
  if (f && debt) f = null;
  if (f) { p.x.fund = f; p.x.cat = '資金調達'; if (raised) raised.push(p); }
  else {
    delete p.x.fund;
    if (p.x.cat === '資金調達' && (debt || !raised)) p.x.cat = o && NEWS_CATS.indexOf(o.cat) >= 0 && o.cat !== '資金調達' ? o.cat : 'その他';
  }
  p.x.fx = 1;
}
/** 1回だけ (FUND_RECHECK_V2): 14日以内の fund のある記事を読み直しの印 (rk) にする。借入の言葉があるものはその場で fund を外す */
const FUND_RECHECK_DAYS = 14;
function fundRecheckMark_(files, dirty, now) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('FUND_RECHECK_V2')) return 0;
  let n = 0;
  Object.keys(files).forEach(function (m) {
    Object.keys(files[m]).forEach(function (id) {
      const x = files[m][id];
      if (!x.fund || x.t < now - FUND_RECHECK_DAYS * 86400000) return;
      if (fundDebt_([x.ti, x.ja, x.sum])) { delete x.fund; if (x.cat === '資金調達') x.cat = 'その他'; }
      else { delete x.fx; x.rk = 1; }
      dirty[m] = 1; n++;
    });
  });
  props.setProperty('FUND_RECHECK_V2', String(now));
  return n;
}
function fundRoundJa_(r) {
  if (!r) return '';
  const k = String(r).toLowerCase().trim(), m = k.match(/^series\s*([a-z])\b/);
  if (m) return 'シリーズ' + m[1].toUpperCase() + String(r).trim().slice(m[0].length);
  return FUND_ROUND_JA[k] || String(r);
}
function fundTop_(inv) { return (inv || []).some(function (n) { return FUND_TOP_VC.some(function (re) { return re.test(n); }); }); }
/** トークンの有無を調べる表 (DefiLlama のプロトコルの控え・先物 DEX のエアドロップ候補) */
function fundTokIndex_() {
  let protos = null;
  try { const c = JSON.parse(pmRead_('llama-protocols.json') || 'null'); if (c && c.m) protos = c.m; } catch (e) {}
  if (!protos) { try { protos = llamaProtocols_(); } catch (e) { protos = {}; } }
  const idx = {}, parSym = {}, cand = {};
  Object.keys(protos).forEach(function (id) { const p = protos[id]; if (p && p.par && p.sym) parSym[p.par] = p.sym; });
  const put = function (k, sym) { if (k && (idx[k] == null || sym)) idx[k] = !!sym; };
  Object.keys(protos).forEach(function (id) {
    const p = protos[id]; if (!p) return;
    const sym = p.sym || (p.par && parSym[p.par]) || '';
    put(fundKey_(p.n), sym);
    if (p.par) put(fundKey_(String(p.par).replace(/^parent#/, '')), sym);
  });
  try {
    const L = JSON.parse(pmRead_('llama-latest.json') || 'null');
    ((L && L.perps) || []).filter(llamaIsCand_).forEach(function (x) { [x.n, x.key].forEach(function (n) { const k = fundKey_(n); if (k) cand[k] = 1; }); });
  } catch (e) {}
  return { idx: idx, cand: cand };
}
/** 記事 [{ t, s, l, ja, f }] (新しい順) → 調達ごとに1行 */
function fundMerge_(rows, tok) {
  const out = [];
  rows.forEach(function (r) {
    const f = r.f, k = fundKey_(f.p), src = newsFeed_(r.s).n;
    let g = null;
    for (let i = 0; i < out.length && !g; i++) if (out[i].k === k && out[i].tl - r.t <= FUND_MERGE_DAYS * FUND_DAY) g = out[i];
    if (!g) {
      g = { k: k, t: r.t, tl: r.t, d: pmJstDay_(r.t), p: f.p, amt: f.amt, r: f.r, inv: (f.inv || []).slice(0, 3), oth: f.oth, val: f.val, sec: f.sec, ja: r.ja || '', src: [], links: [] };
      if (f.note) g.note = f.note;
      out.push(g);
    } else {
      g.tl = r.t;
      if (f.amt != null && (g.amt == null || f.amt > g.amt)) g.amt = f.amt;
      if (f.val != null && (g.val == null || f.val > g.val)) g.val = f.val;
      if (f.oth != null && (g.oth == null || f.oth > g.oth)) g.oth = f.oth;
      if (!g.r && f.r) g.r = f.r;
      if ((!g.sec || g.sec === 'その他') && f.sec) g.sec = f.sec;
      if (!g.note && f.note) g.note = f.note;
      (f.inv || []).forEach(function (n) { if (g.inv.length < 3 && !g.inv.some(function (x) { return x.toLowerCase() === n.toLowerCase(); })) g.inv.push(n); });
    }
    if (g.src.indexOf(src) < 0) g.src.push(src);
    if (r.l && /^https?:\/\//i.test(r.l) && g.links.length < 3 && g.links.indexOf(r.l) < 0) g.links.push(r.l);
  });
  return out.map(function (g) {
    delete g.tl;
    g.token = tok && tok.idx[g.k] != null ? tok.idx[g.k] : null;
    g.cand = g.token === false || !!(tok && tok.cand[g.k]);
    g.top = fundTop_(g.inv);
    return g;
  });
}
/** ニュースの月ごとのファイルから、直近 days 日 (既定60・最大180) の資金調達 (新しい順・まとめたもの) */
function fundList_(days, tok) {
  days = Math.max(1, Math.min(180, Number(days) || 60));
  const now = Date.now(), from = now - days * FUND_DAY, raw = [];
  hlMonths_(now, Math.ceil(days / 28) + 1).forEach(function (m) {
    const f = pmLoadJson_('news-' + m + '.json');
    Object.keys(f).forEach(function (id) { const x = f[id]; if (x && x.fund && x.t >= from) raw.push({ t: x.t, s: x.s, l: x.l, ja: x.ja || x.ti, f: x.fund }); });
  });
  raw.sort(function (a, b) { return b.t - a.t; });
  return fundMerge_(raw, tok || fundTokIndex_());
}
function fundAmtJa_(v) { return v == null ? '金額非公表' : pmMoneyJa_(v); }
function fundTokJa_(x) { return x.token === false ? 'トークン未発行: エアドロップ候補の手がかり' : x.token === true ? 'トークンあり' : 'トークンの有無は不明'; }
function fundLeadsJa_(x) { return (x.inv || []).length ? '主導: ' + x.inv.join('・') + (x.oth ? ' ほか' + x.oth + '社' : '') : ''; }
/** 読み取り (やさしい日本語の文) */
function fundRead_(list) {
  const now = Date.now(), D = FUND_DAY;
  const w1 = list.filter(function (x) { return x.t >= now - 7 * D; }), w0 = list.filter(function (x) { return x.t < now - 7 * D && x.t >= now - 14 * D; });
  const sum = function (a) { return a.reduce(function (n, x) { return n + (x.amt || 0); }, 0); };
  const out = [];
  if (!w1.length && !w0.length) out.push('直近14日に、ニュースになった資金調達はありませんでした。');
  else {
    const noAmt = w1.filter(function (x) { return x.amt == null; }).length;
    const tot = function (a) { return a.length + '件' + (sum(a) > 0 ? '・合計 ' + pmMoneyJa_(sum(a)) : ''); };
    out.push('直近7日の資金調達は ' + tot(w1) + ' でした (その前の7日は ' + tot(w0) + ')。'
      + (noAmt ? '金額が書かれていないものが ' + noAmt + '件あり、合計には入っていません。' : ''));
  }
  const big = w1.filter(function (x) { return x.amt; }).sort(function (a, b) { return b.amt - a.amt; })[0];
  if (big) {
    const sub = [fundRoundJa_(big.r), fundLeadsJa_(big)].filter(Boolean).join('・');
    out.push('今週いちばん大きいのは ' + big.p + ' の ' + pmMoneyJa_(big.amt) + (sub ? ' (' + sub + ')' : '') + ' です。');
  }
  const nt = w1.filter(function (x) { return x.token === false; });
  if (nt.length) out.push('トークン未発行: エアドロップ候補の手がかり — 今週は ' + nt.length + '件 (' + nt.slice(0, 3).map(function (x) { return x.p; }).join('・') + ') が、まだ自分のトークンを出していません。');
  const cnt = {};
  list.filter(function (x) { return x.t >= now - 30 * D; }).forEach(function (x) {
    (x.inv || []).forEach(function (n) { const k = n.toLowerCase(); if (!cnt[k]) cnt[k] = { n: n, c: 0 }; cnt[k].c++; });
  });
  const top = Object.keys(cnt).map(function (k) { return cnt[k]; }).sort(function (a, b) { return (b.c - a.c) || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0); }).slice(0, 3);
  if (top.length) out.push('この30日によく主導した投資家: ' + top.map(function (x) { return x.n + ' ×' + x.c; }).join('、') + '。');
  out.push('ニュースになった資金調達だけを数えています (すべての資金調達ではありません)。金額や投資家は AI が見出しから読み取ったものです。');
  return out;
}
function fundLine_(x) {
  return x.p + ' ' + fundAmtJa_(x.amt) + [fundRoundJa_(x.r), fundLeadsJa_(x), fundTokJa_(x), x.src.join('・')].filter(Boolean).map(function (s) { return ' ・ ' + s; }).join('');
}
/** 通知: 今回の実行で新しく読み取った資金調達 (raised = [{ x }]) のうち、基準を超えたものを1通で */
function fundAlert_(raised, now) {
  const NT = ntf_(), to = pmMailTo_();
  if (!raised.length || !to || !pmMailOn_('PM_ALERT_ON') || !NT.raise) return;
  const hot = raised.filter(function (p) {
    const f = p.x.fund;
    return p.x.t >= now - FUND_MAIL_H * 3600000 && (f.amt != null ? f.amt >= NT.raiseMin * 1e6 : fundTop_(f.inv));
  }).sort(function (a, b) { return b.x.t - a.x.t; });
  if (!hot.length) return;
  const props = PropertiesService.getScriptProperties();
  let sent = {};
  try { sent = JSON.parse(props.getProperty('PM_FUND_SENT') || '{}') || {}; } catch (e) {}
  Object.keys(sent).forEach(function (k) { if (now - sent[k] > 30 * FUND_DAY) delete sent[k]; });
  const tok = fundTokIndex_();
  const rows = fundMerge_(hot.map(function (p) { return { t: p.x.t, s: p.x.s, l: p.x.l, ja: p.x.ja || p.x.ti, f: p.x.fund }; }), tok)
    .filter(function (g) { return !(sent[g.k] && now - sent[g.k] < FUND_MERGE_DAYS * FUND_DAY); })
    .sort(function (a, b) { return (b.amt || 0) - (a.amt || 0); }).slice(0, 10);
  if (!rows.length) { props.setProperty('PM_FUND_SENT', JSON.stringify(sent)); return; }
  const body = '大きな資金調達がニュースになりました (' + newsWhen_(now) + ' 日本時間・基準 ' + pmMoneyJa_(NT.raiseMin * 1e6) + ' 以上、金額が書かれていない時は有名な VC が主導したもの)\n\n'
    + rows.map(function (g, i) {
      return (i + 1) + '. ' + g.p + ' ' + fundAmtJa_(g.amt) + (g.r ? ' (' + fundRoundJa_(g.r) + ')' : '')
        + (fundLeadsJa_(g) ? '\n   ' + fundLeadsJa_(g) : '') + '\n   ' + fundTokJa_(g) + (g.sec ? ' ・ 分野: ' + g.sec : '')
        + '\n   ' + g.src.join('・') + ': ' + (g.links[0] || '');
    }).join('\n\n')
    + '\n\n※ ニュースの見出しから AI が読み取ったもので、まちがいがあることもあります。元の記事で確かめてください。投資をすすめるものではありません。';
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】資金調達: ' + rows[0].p + ' ' + fundAmtJa_(rows[0].amt) + (rows.length > 1 ? ' ほか' + (rows.length - 1) + '件' : ''), body: body,
    htmlBody: pmMailHtml_('💰 資金調達 (ニュースから)', rows.map(function (g) {
      return pmMailRow_('<b>' + esc(g.p) + '</b> ' + esc(fundAmtJa_(g.amt)) + (g.r ? ' <span style="color:#6b7280;font-size:12px">' + esc(fundRoundJa_(g.r)) + '</span>' : '')
        + '<div style="font-size:12px;color:#6b7280">' + esc(g.src.join('・')) + (g.links[0] ? ' ・ <a href="' + esc(g.links[0]) + '">元の記事</a>' : '') + '</div>',
        [fundLeadsJa_(g), fundTokJa_(g)].filter(Boolean).join(' ・ '));
    }).join('')) });
  rows.forEach(function (g) { sent[g.k] = now; });
  props.setProperty('PM_FUND_SENT', JSON.stringify(sent));
}
/** 毎朝のまとめの欄 (直近7日に1件も無ければ null) */
function pmFundSection_() {
  const now = Date.now(), list = fundList_(30);
  if (!list.some(function (x) { return x.t >= now - 7 * FUND_DAY; })) return null;
  const read = fundRead_(list), recent = list.filter(function (x) { return x.t >= now - 48 * 3600000; }).slice(0, 10);
  return {
    text: '■■ 資金調達 (ニュースから)\n' + read.map(function (s) { return '・' + s; }).join('\n') + '\n□ 直近48時間\n'
      + (recent.length ? recent.map(function (x) { return '・' + fundLine_(x) + (x.links[0] ? '\n  ' + x.links[0] : ''); }).join('\n') : '・直近48時間の新しい資金調達はありません') + '\n',
    html: pmMailHead_('💰 資金調達 (ニュースから)') + read.map(function (s) { return pmMailRow_(esc(s), ''); }).join('') + pmMailSub_('直近48時間')
      + (recent.length ? recent.map(function (x) {
        return pmMailRow_('<b>' + esc(x.p) + '</b> ' + esc(fundAmtJa_(x.amt)) + (x.r ? ' <span style="color:#6b7280;font-size:12px">' + esc(fundRoundJa_(x.r)) + '</span>' : '')
          + (x.links[0] ? ' <a href="' + esc(x.links[0]) + '" style="font-size:12px">' + esc(x.src.join('・')) + '</a>' : ''), [fundLeadsJa_(x), fundTokJa_(x)].filter(Boolean).join(' ・ '));
      }).join('') : pmMailRow_('直近48時間の新しい資金調達はありません', '')),
  };
}
/** AI に渡すレポートの節 */
function fundReportLines_(from) {
  const t0 = Date.parse(from + 'T00:00:00+09:00');
  const list = fundList_(Math.ceil((Date.now() - t0) / FUND_DAY) + 1).filter(function (x) { return x.t >= t0; });
  const lines = ['## 13. 資金調達 (ニュースから)', 'ニュースの見出しから AI が読み取った資金調達。複数のサイトが書いたものは1行にまとめた (金額は大きい方)。トークン = DefiLlama のプロトコルの一覧で調べた有無 (不明 = 一覧に無い)。'];
  if (list.length) {
    lines.push(pmMdTable_(['日付', '名前', 'ラウンド', '金額', '分野', '主な投資家', 'トークン', '出どころ'], list.slice(0, 150).map(function (x) {
      return [x.d, x.p, fundRoundJa_(x.r) || '-', fundAmtJa_(x.amt), x.sec || '-', (x.inv || []).join('・') + (x.oth ? ' ほか' + x.oth + '社' : '') || '-', x.token === false ? '未発行' : x.token ? 'あり' : '不明', x.src.join('・')];
    })));
    const cnt = {};
    list.forEach(function (x) { (x.inv || []).forEach(function (n) { const k = n.toLowerCase(); if (!cnt[k]) cnt[k] = { n: n, c: 0 }; cnt[k].c++; }); });
    const top = Object.keys(cnt).map(function (k) { return cnt[k]; }).sort(function (a, b) { return b.c - a.c; }).slice(0, 15);
    if (top.length) { lines.push('', '主導した回数 (投資家ごと)'); lines.push(pmMdTable_(['投資家', '回数'], top.map(function (x) { return [x.n, x.c]; }))); }
  } else lines.push('(この期間の記録はありません)');
  lines.push('');
  return lines;
}

// =====================================================================
//  米国のお金の流れ (財務省・NY連銀、日次)
//    財務省 Fiscal Data: 財務省口座 (TGA) の毎日の残高 (dts/operating_cash_balance、100万ドル単位) と国債入札 (od/auctions_query・od/upcoming_auctions)
//    NY連銀 Markets API: リバースレポ (ON RRP)・常設レポ (SRF) の毎日の利用額 (rp/results/search、ドル単位)、SOFR・EFFR (rates/.../last/N)
//    us-latest.json … { at, tga, rrp, srf, sofr, effr, netliq, auctions: { recent, upcoming }, read, errors } (金額は10億ドル・0.1 で丸め)
// =====================================================================

const US_TTL = 3 * 3600000;
const US_DAYS = 130;                // 取る期間 (日)。画面は約120日
const US_AUC_DAYS = 400;            // 入札は「前6回の平均」に足りるよう長めに取る
const US_COOLDOWN = 24 * 3600000;   // 通知は種類ごとに24時間に1回
const US_FD = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service';
const US_NYF = 'https://markets.newyorkfed.org/api';
const US_TGA_ROW = 'Treasury General Account (TGA) Closing Balance';   // 2021年10月からの形 (値は open_today_bal に入る)
const US_BILLS = ['13-Week', '26-Week', '52-Week'];                   // 短期国債はこの3つだけ見る
const US_AUC_FIELDS = 'cusip,security_type,security_term,original_security_term,auction_date,issue_date,offering_amt,bid_to_cover_ratio,high_yield,high_investment_rate,high_discnt_rate,high_discnt_margin,indirect_bidder_accepted,comp_accepted,inflation_index_security,floating_rate,cash_management_bill_cmb';
const US_SRC = [['tga', '財務省口座 (TGA)'], ['rrp', 'リバースレポ (ON RRP)'], ['srf', '常設レポ (SRF)'], ['sofr', 'SOFR'], ['effr', 'EFFR'], ['auctions', '国債入札']];
const US_TYPE_JA = { Bill: '短期国債', Note: '国債', Bond: '国債', TIPS: '物価連動国債', FRN: '変動利付国債' };

const usR_ = function (x, n) { const p = Math.pow(10, n == null ? 1 : n); return x == null || isNaN(x) ? null : Math.round(x * p) / p; };
const usNum_ = function (x) { if (x == null || x === '' || x === 'null') return null; const v = Number(x); return isNaN(v) ? null : v; };
const usJson_ = function (url) { return JSON.parse(macroFetchText_(url)); };
const usSigned_ = function (bn) { return bn == null ? '-' : (bn >= 0 ? '+' : '−') + mcMoney(Math.abs(bn)); };
const usBp_ = function (x) { return x == null ? '-' : (x >= 0 ? '+' : '−') + Math.abs(Math.round(x * 100)) + 'bp'; };
const usPct_ = function (x) { return x == null ? '-' : Number(x).toFixed(2) + '%'; };
const usMd_ = function (d) { return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); };
/** 系列の最後と、n 本前 (営業日) との差 */
function usChg_(s, n) { return s && s.length > n ? usR_(s[s.length - 1][1] - s[s.length - 1 - n][1], 3) : null; }
/** その日以前で一番近い値 (無ければ null) */
function usAt_(s, d) { let v = null; for (let i = 0; i < s.length; i++) { if (s[i][0] <= d) v = s[i][1]; else break; } return v; }

/** 財務省口座 (TGA) の毎日の残高 → [[日付, 10億ドル]] */
function usTga_(from) {
  const d = usJson_(US_FD + '/v1/accounting/dts/operating_cash_balance?fields=record_date,account_type,open_today_bal,close_today_bal'
    + '&filter=record_date:gte:' + from + ',account_type:eq:' + encodeURIComponent(US_TGA_ROW) + '&sort=record_date&page%5Bsize%5D=400');
  const out = (d.data || []).map(function (r) {
    const v = usNum_(r.close_today_bal) != null ? usNum_(r.close_today_bal) : usNum_(r.open_today_bal);   // 今の形は open_today_bal、以前の形は close_today_bal
    return r.record_date && v != null ? [r.record_date, usR_(v / 1000)] : null;
  }).filter(Boolean).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
  if (!out.length) throw new Error('TGA の行がありません');
  return out;
}
/** NY連銀のレポ・リバースレポの結果 → 日ごとの合計 [[日付, 10億ドル]]。rrp = 翌日物のリバースレポ / srf = レポ (常設レポファシリティ。1日に2回あるので足す) */
function usRepo_(kind, from, to) {
  const d = usJson_(US_NYF + '/rp/results/search.json?startDate=' + from + '&endDate=' + to + '&operationTypes=' + (kind === 'rrp' ? 'Reverse%20Repo' : 'Repo'));
  const ops = d && d.repo && d.repo.operations;
  if (!Array.isArray(ops)) throw new Error('NY連銀の応答の形が違います');
  const by = {};
  ops.forEach(function (o) {   // 種類の絞り込みが効かないことがあるので、ここでも分ける
    if (kind === 'rrp' ? o.operationType !== 'Reverse Repo' || (o.term && o.term !== 'Overnight') : o.operationType !== 'Repo') return;
    if (o.auctionStatus && o.auctionStatus !== 'Results') return;
    by[o.operationDate] = (by[o.operationDate] || 0) + (Number(o.totalAmtAccepted) || 0);
  });
  return Object.keys(by).sort().map(function (k) { return [k, usR_(by[k] / 1e9)]; });
}
/** SOFR → [[日付, 金利, 取引額(10億ドル), 1%点, 99%点]] / EFFR → [[日付, 金利]] */
function usRate_(kind) {
  const d = usJson_(US_NYF + (kind === 'sofr' ? '/rates/secured/sofr/last/90.json' : '/rates/unsecured/effr/last/90.json'));
  const rows = (d.refRates || []).filter(function (r) { return r.effectiveDate && r.percentRate != null; })
    .sort(function (a, b) { return a.effectiveDate < b.effectiveDate ? -1 : 1; });
  if (!rows.length) throw new Error(kind + ' がありません');
  return rows.map(function (r) {
    return kind === 'sofr' ? [r.effectiveDate, Number(r.percentRate), usNum_(r.volumeInBillions), usNum_(r.percentPercentile1), usNum_(r.percentPercentile99)] : [r.effectiveDate, Number(r.percentRate)];
  });
}
/** '10-Year' → '10年国債' / '13-Week' → '13週の短期国債' / '19-Year 10-Month' → '19年10か月国債' */
function usAucName_(type, term) {
  const t = String(term || '').replace(/(\d+)-Year/g, '$1年').replace(/(\d+)-Month/g, '$1か月').replace(/(\d+)-Week/g, '$1週').replace(/(\d+)-Day/g, '$1日').replace(/\s+/g, '');
  return type === 'Bill' ? t + 'の短期国債' : t + US_TYPE_JA[type];
}
/** 入札1件を小さくする (見ない短期国債・CMB は null) */
function usAucRow_(r) {
  const type = r.inflation_index_security === 'Yes' ? 'TIPS' : r.floating_rate === 'Yes' ? 'FRN' : r.security_type;
  const term = r.original_security_term && r.original_security_term !== 'null' ? r.original_security_term : r.security_term;
  if (!r.auction_date || !US_TYPE_JA[type]) return null;
  if (type === 'Bill' && (US_BILLS.indexOf(term) < 0 || r.cash_management_bill_cmb === 'Yes')) return null;
  const amt = usNum_(r.offering_amt), btc = usNum_(r.bid_to_cover_ratio), ind = usNum_(r.indirect_bidder_accepted), comp = usNum_(r.comp_accepted);
  const rate = type === 'Bill' ? (usNum_(r.high_investment_rate) != null ? usNum_(r.high_investment_rate) : usNum_(r.high_discnt_rate)) : type === 'FRN' ? usNum_(r.high_discnt_margin) : usNum_(r.high_yield);
  return { id: (r.cusip || '') + r.auction_date, d: r.auction_date, type: type, term: term, n: usAucName_(type, term), amt: amt == null ? null : usR_(amt / 1e9),
    btc: usR_(btc, 2), rate: usR_(rate, 3), ind: ind != null && comp > 0 ? usR_(ind / comp * 100) : null };
}
/** 入札: 結果の出たもの (直近) と、これからのもの (10日以内) */
function usAuctions_(now) {
  const today = pmJstDay_(now), until = pmJstDay_(now + 10 * 86400000);
  const d = usJson_(US_FD + '/v1/accounting/od/auctions_query?fields=' + US_AUC_FIELDS + '&filter=auction_date:gte:' + pmJstDay_(now - US_AUC_DAYS * 86400000)
    + '&sort=-auction_date&page%5Bsize%5D=2000');
  if (!Array.isArray(d.data)) throw new Error('国債入札の応答の形が違います');
  const rows = d.data.map(usAucRow_).filter(Boolean);
  const held = rows.filter(function (a) { return a.btc != null && a.d <= today; }).sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
  // 同じ種類・年限の前の6回と比べる (前が3回以上ある時だけ、いちばん低い/高いを判定)
  const past = {};
  held.forEach(function (a) {
    const k = a.type + ' ' + a.term, prev = (past[k] || []).slice(-6);
    if (prev.length) a.btcAvg = usR_(prev.reduce(function (s, x) { return s + x; }, 0) / prev.length, 2);
    if (prev.length >= 3) { a.weak = a.btc < Math.min.apply(null, prev); a.strong = a.btc > Math.max.apply(null, prev); }
    (past[k] = past[k] || []).push(a.btc);
  });
  const desc = held.slice().reverse();
  const coupons = desc.filter(function (a) { return a.type !== 'Bill'; }).slice(0, 12), bills = desc.filter(function (a) { return a.type === 'Bill'; }).slice(0, 6);
  const recent = coupons.concat(bills).sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : 0; });
  // これから: 入札の一覧で結果がまだのもの + 予定の一覧 (予定の一覧が取れなくても続ける)
  const up = {};
  const add = function (a) { if (!a || a.d < today || a.d > until) return; const k = a.d + ' ' + a.type + ' ' + a.term, o = up[k]; up[k] = { d: a.d, type: a.type, term: a.term, n: a.n, amt: a.amt != null ? a.amt : o ? o.amt : null }; };
  rows.filter(function (a) { return a.btc == null; }).forEach(add);
  try {
    const u = usJson_(US_FD + '/v1/accounting/od/upcoming_auctions?filter=auction_date:gte:' + today + '&sort=auction_date&page%5Bsize%5D=100');
    (u.data || []).forEach(function (r) { add(usAucRow_(r)); });
  } catch (e) { Logger.log('国債入札の予定を取得できません: ' + e); }
  const upcoming = Object.keys(up).map(function (k) { return up[k]; }).sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
  return { recent: recent, upcoming: upcoming };
}
/** 日次の正味の流動性 = FRB 総資産 (週ごと、直近の値を毎日に引き継ぐ) − TGA (毎日) − ON RRP (毎日、無い日は前の値) */
function usNetLiq_(walcl, tga, rrp) {
  if (!walcl || !walcl.length || !tga || !rrp || !rrp.length) return [];
  return tga.map(function (r) {
    const w = usAt_(walcl, r[0]), b = usAt_(rrp, r[0]);
    return w == null || b == null ? null : [r[0], usR_(w / 1000 - r[1] - b)];   // WALCL は100万ドル単位
  }).filter(Boolean);
}

/** 数字から読み取れることを、やさしい文にする (画面・メールで同じ文を使う) */
function usRead_(o) {
  const out = [], L = function (s) { return s && s.length ? s[s.length - 1] : null; };
  const t = L(o.tga);
  if (t) {
    const d1 = usChg_(o.tga, 1), d5 = usChg_(o.tga, 5);
    out.push('財務省口座 (TGA) は ' + mcMoney(t[1]) + ' (' + usMd_(t[0]) + ')。前の営業日から ' + usSigned_(d1) + (d5 != null ? '、5営業日で ' + usSigned_(d5) : '')
      + (d5 == null ? '' : d5 >= 50 ? ': 政府の口座にお金が集まり、市場からお金を吸い上げています' : d5 <= -50 ? ': 政府の支払いで、市場にお金が出てきています' : ': 大きな出入りはありません'));
  }
  const r = L(o.rrp);
  if (r) out.push('リバースレポ (ON RRP) は ' + mcMoney(r[1]) + (r[1] < 50 ? '。ほぼ空で、余ったお金のクッションはもうありません' : '。5営業日で ' + usSigned_(usChg_(o.rrp, 5)) + ' (減ると、眠っていたお金が市場に出ていきます)'));
  const n = L(o.netliq);
  if (n) {
    const d5 = usChg_(o.netliq, 5), d20 = usChg_(o.netliq, 20);
    out.push('正味の流動性 (日次) は ' + mcMoney(n[1]) + '。5営業日で ' + usSigned_(d5) + (d20 != null ? '、20営業日で ' + usSigned_(d20) : '')
      + (d20 == null ? '' : d20 > 50 ? ': 市場のお金は増えています' : d20 < -50 ? ': 市場のお金は減っています' : ': 大きな変化はありません'));
  }
  const s = L(o.sofr), e = L(o.effr);
  if (s) {
    const gap = e ? usR_(s[1] - e[1], 3) : null, tail = s[4] != null ? usR_(s[4] - s[1], 3) : null;
    if (gap != null && gap >= 0.05) out.push('SOFR (' + usPct_(s[1]) + ') が EFFR (' + usPct_(e[1]) + ') を ' + Math.round(gap * 100) + 'bp 上回っています: 国債を担保にした短期のお金が足りなくなりかけている合図です');
    else if (tail != null && tail >= 0.15) out.push('SOFR は ' + usPct_(s[1]) + ' ですが、高い側の取引 (上位1%) は ' + usPct_(s[4]) + ' まで上がりました: 一部でお金がひっ迫しています');
    else out.push('SOFR は ' + usPct_(s[1]) + (e ? ' (EFFR は ' + usPct_(e[1]) + ')' : '') + '。短期のお金のやり取りは落ち着いています');
  }
  if (o.srf && o.srf.length) {
    const last = L(o.srf), used = o.srf.slice(-20).filter(function (x) { return x[1] > 0; });
    if (last[1] > 0) out.push('常設レポ (SRF) が ' + usMd_(last[0]) + ' に ' + mcMoney(last[1]) + ' 使われました: 短期のお金がひっ迫した合図です');
    else if (used.length) out.push('常設レポ (SRF) は直近20営業日のうち ' + used.length + '日 使われました (最大 ' + mcMoney(Math.max.apply(null, used.map(function (x) { return x[1]; }))) + ')');
    else out.push('常設レポ (SRF) はこのところ使われていません (短期のお金は足りています)');
  }
  const a = ((o.auctions && o.auctions.recent) || []).filter(function (x) { return (x.weak || x.strong) && x.type !== 'Bill'; })[0];
  if (a) out.push(a.n + 'の入札 (' + usMd_(a.d) + ') は' + (a.weak ? '不調' : '好調') + 'でした: 応札倍率 ' + a.btc + '倍 (前の回の平均 ' + a.btcAvg + '倍)'
    + (a.weak ? '。買い手が少なめで、金利が上がりやすくなります' : '。買い手が多く、国債の人気は保たれています'));
  return out;
}

/** 保存してあるものが3時間より古ければ取り直す。取れなかったものは前回の値を使い、errors に名前を残す */
function usData_(force) {
  let cur = null;
  try { cur = JSON.parse(pmRead_('us-latest.json') || 'null'); } catch (e) {}
  if (!force && cur && Date.now() - cur.at <= US_TTL) return cur;
  const now = Date.now(), from = pmJstDay_(now - US_DAYS * 86400000), to = pmJstDay_(now);
  const fresh = { at: now, errors: [] };
  let got = 0;
  const run = function (k, fn) {
    try { fresh[k] = fn(); got++; }
    catch (e) { fresh.errors.push(US_SRC.filter(function (s) { return s[0] === k; })[0][1]); fresh[k] = cur ? cur[k] : null; Logger.log('米国のお金の流れ ' + k + ' に失敗: ' + e); }
  };
  run('tga', function () { return usTga_(from); });
  run('rrp', function () { return usRepo_('rrp', from, to); });
  run('srf', function () { return usRepo_('srf', from, to); });
  run('sofr', function () { return usRate_('sofr'); });
  run('effr', function () { return usRate_('effr'); });
  run('auctions', function () { return usAuctions_(now); });
  if (!got) {
    if (cur) return cur;
    throw new Error('米国のお金の流れを取得できません (' + fresh.errors.join('・') + ')');
  }
  let walcl = null;
  try { walcl = (macroData_(false).fred || {}).WALCL || null; } catch (e) { Logger.log('FRB 総資産を読めません: ' + e); }
  ['tga', 'rrp', 'srf', 'sofr', 'effr'].forEach(function (k) { fresh[k] = fresh[k] || []; });
  fresh.auctions = fresh.auctions || { recent: [], upcoming: [] };
  fresh.netliq = usNetLiq_(walcl, fresh.tga, fresh.rrp);
  if (!fresh.netliq.length && cur && cur.netliq) fresh.netliq = cur.netliq;
  fresh.read = usRead_(fresh);
  try { pmWrite_('us-latest.json', JSON.stringify(fresh)); } catch (e) { Logger.log('us-latest.json を保存できません: ' + e); }
  return fresh;
}
/** 天気図 (マクロの計算) に渡す日次の系列。保存してあるものを読むだけ (取りに行かない) */
function usForMacro_() {
  try {
    const u = JSON.parse(pmRead_('us-latest.json') || 'null');
    if (!u) return null;
    const cut = function (s) { return (s || []).slice(-120); };
    return { at: u.at, tga: cut(u.tga), rrp: cut(u.rrp), netliq: cut(u.netliq) };
  } catch (e) { return null; }
}

/** 1時間ごと (pmAlert の後の pmSideJobs_ から): 3時間ごとに取り直し、SRF の利用・TGA の大きな動き・不調な入札を知らせる */
function usRecord_() {
  const d = usData_(false);
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_(), now = Date.now();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.us) return d;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('US_ALERT_SENT') || '{}') || {}; } catch (e) {}
  // 同じ種類は24時間に1回、同じ日のデータでは1回だけ
  const ok = function (k, day) { return sent[k + 'D'] !== day && !(sent[k] && now - sent[k] < US_COOLDOWN); };
  const hits = [];
  const srf = d.srf && d.srf.length ? d.srf[d.srf.length - 1] : null;
  if (srf && srf[1] >= NT.srf && ok('srf', srf[0])) {
    hits.push('常設レポ (SRF) が ' + usMd_(srf[0]) + ' に ' + mcMoney(srf[1]) + ' 使われました (基準 ' + mcMoney(NT.srf) + ' 以上) — 短期のお金がひっ迫した合図です');
    sent.srf = now; sent.srfD = srf[0];
  }
  const t = d.tga && d.tga.length > 1 ? d.tga[d.tga.length - 1] : null, t1 = usChg_(d.tga, 1);
  if (t && t1 != null && Math.abs(t1) >= NT.tga && ok('tga', t[0])) {
    hits.push('財務省口座 (TGA) が1営業日で ' + usSigned_(t1) + ' (' + usMd_(t[0]) + '、' + mcMoney(t[1]) + ') — ' + (t1 > 0 ? '市場からお金が吸い上げられました' : '市場にお金が出てきました') + ' (基準 ±' + mcMoney(NT.tga) + ')');
    sent.tga = now; sent.tgaD = t[0];
  }
  const seen = sent.aucSeen || [];
  const weak = ((d.auctions && d.auctions.recent) || []).filter(function (a) { return a.weak && a.type !== 'Bill' && seen.indexOf(a.id) < 0 && now - Date.parse(a.d + 'T00:00:00Z') < 7 * 86400000; });
  if (weak.length && !(sent.auc && now - sent.auc < US_COOLDOWN)) {
    weak.forEach(function (a) { hits.push(a.n + 'の入札 (' + usMd_(a.d) + ') が不調でした: 応札倍率 ' + a.btc + '倍 (前の回の平均 ' + a.btcAvg + '倍)、利回り ' + (a.rate == null ? '-' : a.rate + '%') + ' — 買い手が少なめで、金利が上がりやすくなります'); seen.push(a.id); });
    sent.auc = now; sent.aucSeen = seen.slice(-40);
  }
  if (hits.length) {
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】米国のお金の流れ: ' + hits[0].split(' — ')[0].slice(0, 44),
      body: '米国のお金の流れ (財務省・NY連銀) で目立つ動きがありました (' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n・' + hits.join('\n\n・')
        + '\n\n■ いまの読み取り\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n')
        + '\n\n※ ポリマーケット記録アプリからの自動通知です。売買はしていません。' });
    props.setProperty('US_ALERT_SENT', JSON.stringify(sent));
  }
  return d;
}

/** 最新の値と、前の営業日・5営業日前との差 (毎朝のまとめ用) */
function usLatestRows_(d) {
  const L = function (s) { return s && s.length ? s[s.length - 1] : null; };
  const money = function (n, s) { const l = L(s); return l ? { n: n, v: mcMoney(l[1]), d: l[0], c1: usSigned_(usChg_(s, 1)), c5: usSigned_(usChg_(s, 5)) } : null; };
  const rate = function (n, s) { const l = L(s); return l ? { n: n, v: usPct_(l[1]), d: l[0], c1: usBp_(usChg_(s, 1)), c5: usBp_(usChg_(s, 5)) } : null; };
  return [money('財務省口座 (TGA)', d.tga), money('リバースレポ (ON RRP)', d.rrp), money('日次の正味の流動性', d.netliq), rate('SOFR', d.sofr), rate('EFFR', d.effr)].filter(Boolean);
}
function usAucLine_(a) {
  return usMd_(a.d) + ' ' + a.n + ': 応札倍率 ' + a.btc + '倍' + (a.btcAvg != null ? ' (前の回の平均 ' + a.btcAvg + '倍)' : '') + '、利回り ' + (a.rate == null ? '-' : a.rate + '%')
    + (a.ind != null ? '、海外などの間接入札 ' + a.ind + '%' : '') + (a.amt != null ? '、発行額 ' + mcMoney(a.amt) : '') + (a.weak ? ' 【不調】' : a.strong ? ' 【好調】' : '');
}
/** 毎朝のまとめに入れる欄 */
function pmUsSection_() {
  const d = usData_(false);
  if (!d || (!(d.tga || []).length && !(d.sofr || []).length)) return null;
  const rows = usLatestRows_(d), auc = ((d.auctions || {}).recent || []).slice(0, 3);
  const until = pmJstDay_(Date.now() + 7 * 86400000), up = ((d.auctions || {}).upcoming || []).filter(function (a) { return a.d <= until; });
  const vl = function (r) { return r.n + ': ' + r.v + ' (' + usMd_(r.d) + ') ／ 前の営業日比 ' + r.c1 + ' ／ 5営業日比 ' + r.c5; };
  const ul = function (a) { return usMd_(a.d) + ' ' + a.n + (a.amt != null ? ' (' + mcMoney(a.amt) + ')' : ''); };
  const text = '■■ 米国のお金の流れ (財務省・NY連銀)\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n') + '\n'
    + '\n■ 最新の値\n' + rows.map(function (r) { return '・' + vl(r); }).join('\n') + '\n'
    + (auc.length ? '\n■ 最近の国債入札\n' + auc.map(function (a) { return '・' + usAucLine_(a); }).join('\n') + '\n' : '')
    + '\n■ これからの国債入札 (7日以内)\n' + (up.length ? up.map(function (a) { return '・' + ul(a); }).join('\n') : '・予定はありません') + '\n'
    + ((d.errors || []).length ? '・一部取得できませんでした: ' + d.errors.join('、') + '\n' : '');
  const html = pmMailHead_('🏛 米国のお金の流れ (財務省・NY連銀)') + (d.read || []).map(function (x) { return pmMailRow_(esc(x)); }).join('')
    + pmMailSub_('最新の値') + rows.map(function (r) { return pmMailRow_(esc(r.n) + ' <b>' + esc(r.v) + '</b>', usMd_(r.d) + ' ／ 前の営業日比 ' + r.c1 + ' ／ 5営業日比 ' + r.c5); }).join('')
    + (auc.length ? pmMailSub_('最近の国債入札') + auc.map(function (a) { return pmMailRow_(esc(usAucLine_(a))); }).join('') : '')
    + pmMailSub_('これからの国債入札 (7日以内)') + (up.length ? up.map(function (a) { return pmMailRow_(esc(ul(a))); }).join('') : pmMailRow_('予定はありません'));
  return { text: text, html: html };
}
/** AI に渡すレポートの節 */
function usReportLines_(from) {
  const d = usData_(false), lines = ['## 10. 米国のお金の流れ (財務省・NY連銀、日次)'];
  lines.push('金額の単位は10億ドル。TGA = 財務省の口座の残高 (増えると市場からお金を吸い上げる)。ON RRP = 翌日物リバースレポの利用額。SRF = 常設レポの利用額 (使われるのは短期のお金がひっ迫した時)。正味の流動性 = FRB 総資産 (週ごと) − TGA − ON RRP。SOFR・EFFR は %。');
  if ((d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  const ds = (d.tga || []).map(function (r) { return r[0]; }).filter(function (x) { return x >= from; });
  const at = function (s, x) { for (let i = 0; i < (s || []).length; i++) if (s[i][0] === x) return s[i][1]; return null; };
  const v = function (x) { return x == null ? '-' : x; };
  if (ds.length) lines.push(pmMdTable_(['日付', 'TGA', 'ON RRP', 'SRF', '正味の流動性', 'SOFR', 'EFFR'], ds.map(function (x) { return [x, v(at(d.tga, x)), v(at(d.rrp, x)), v(at(d.srf, x)), v(at(d.netliq, x)), v(at(d.sofr, x)), v(at(d.effr, x))]; })));
  else lines.push('(この期間の記録はありません)');
  const rec = ((d.auctions || {}).recent || []).filter(function (a) { return a.d >= from; });
  if (rec.length) {
    lines.push('### 国債入札の結果 (前の回の平均 = 同じ年限の前の最大6回。不調 = 前の3回以上のどれよりも応札倍率が低い、好調 = どれよりも高い)');
    lines.push(pmMdTable_(['入札日', '銘柄', '発行額', '応札倍率', '前の回の平均', '利回り (%)', '間接入札 (%)', '判定'], rec.map(function (a) {
      return [a.d, a.n, v(a.amt), a.btc, v(a.btcAvg), v(a.rate), v(a.ind), a.weak ? '不調' : a.strong ? '好調' : '-'];
    })));
  }
  const up = (d.auctions || {}).upcoming || [];
  if (up.length) { lines.push('### これからの国債入札'); lines.push(pmMdTable_(['入札日', '銘柄', '発行額'], up.map(function (a) { return [a.d, a.n, v(a.amt)]; }))); }
  lines.push('');
  return lines;
}

// =====================================================================
//  暗号資産の市場全体 (CoinGecko の公開 API・キー不要)
//    api.coingecko.com は鍵なしだと回数の制限がきつく、Apps Script は IP を共有するので、
//    部分ごとに予定 (CG_PARTS: 全体・注目・分野は2時間、企業の保有は12時間) を持ち、1回に2つまで・あいだを1.5秒あける。
//    429 などで落ちた部分は前回のまま (errors に名前)・30分あけて取り直す (CG_NEXT)。全体の数は CoinPaprika を予備に。
//    無料の Demo キー (Script Property CG_KEY) があればヘッダーに付ける
//    cg-latest.json … { at, global, trend, cats, treas, read, errors } / cg-YYYY-MM.json … { 日付: { btcDom, ethDom, stableDom, mcap } }
// =====================================================================
const CG_BASE = 'https://api.coingecko.com/api/v3';
const CG_FORCE_MIN = 10 * 60000;     // 取り直しの指定があっても、前回から10分たつまでは取りに行かない
const CG_GAP = 1500;                 // 呼び出しのあいだ (ミリ秒)
const CG_CAT_MIN = 1e9;              // 分野の値動きは時価総額10億ドル以上のものだけ
let CG_LAST_ERR = null;              // 直近の取得が全部落ちた時の理由 (見張り用)

function cgRound_(v, n) { const m = Math.pow(10, n == null ? 2 : n); return Math.round(Number(v) * m) / m; }
function cgNum_(v) { return typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v !== '' && isFinite(Number(v)) ? Number(v) : null); }
function cgMoney_(v) { v = Number(v) || 0; return v >= 1e12 ? (Math.round(v / 1e10) / 100) + '兆ドル' : pmMoneyJa_(v); }
function cgPt_(v) { return v == null ? '-' : (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(cgRound_(v, 1)) + 'pt'; }
function cgPct_(v) { return v == null ? '-' : (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(cgRound_(v, 1)) + '%'; }
function cgCode_(e) { return e && e.code != null ? e.code : null; }
/** 1つ取る。200 以外は HTTP の番号つきで投げる (429 = 混み合い) */
function cgGet_(path) {
  let res;
  try { res = UrlFetchApp.fetch(CG_BASE + path, { muteHttpExceptions: true, headers: cgHeaders_() }); }
  catch (e) { const x = new Error('通信できません'); x.code = 0; throw x; }
  const code = res.getResponseCode();
  if (code !== 200) { const x = new Error('HTTP ' + code); x.code = code; throw x; }
  return JSON.parse(res.getContentText());
}
function cgGlobal_(j) {
  const d = (j && j.data) || {}, pc = d.market_cap_percentage || {};
  const mcap = cgNum_((d.total_market_cap || {}).usd);
  if (!mcap) throw new Error('全体の時価総額がありません');
  const p = function (k) { return cgNum_(pc[k]); };
  const chg = cgNum_(d.market_cap_change_percentage_24h_usd);
  return { mcap: Math.round(mcap), vol: Math.round(cgNum_((d.total_volume || {}).usd) || 0), btcDom: p('btc') == null ? null : cgRound_(p('btc')), ethDom: p('eth') == null ? null : cgRound_(p('eth')),
    stableDom: p('usdt') == null && p('usdc') == null ? null : cgRound_((p('usdt') || 0) + (p('usdc') || 0)), chg24: chg == null ? null : cgRound_(chg) };
}
function cgTrend_(j) {
  const s = function (v, n) { return typeof v === 'string' ? v.slice(0, n) : ''; };
  return ((j && j.coins) || []).map(function (c) {
    const it = (c && c.item) || {}, pr = cgNum_(((it.data || {}).price_change_percentage_24h || {}).usd);
    if (!it.name || typeof it.name !== 'string') return null;
    return { n: s(it.name, 40), sym: s(it.symbol, 16).toUpperCase(), rank: cgNum_(it.market_cap_rank), chg: pr == null ? null : cgRound_(pr, 1) };
  }).filter(Boolean).slice(0, 10);
}
function cgCats_(j) {
  const all = (Array.isArray(j) ? j : []).map(function (c) {
    const mcap = cgNum_(c && c.market_cap);
    if (!c || typeof c.name !== 'string' || !mcap) return null;
    const chg = cgNum_(c.market_cap_change_24h);
    return { n: c.name.slice(0, 50), mcap: Math.round(mcap), chg: chg == null ? null : cgRound_(chg, 1), vol: Math.round(cgNum_(c.volume_24h) || 0) };
  }).filter(Boolean);
  if (!all.length) throw new Error('分野がありません');
  const big = all.filter(function (c) { return c.mcap >= CG_CAT_MIN && c.chg != null; });
  return { up: big.filter(function (c) { return c.chg > 0; }).sort(function (a, b) { return b.chg - a.chg; }).slice(0, 8),
    down: big.filter(function (c) { return c.chg < 0; }).sort(function (a, b) { return a.chg - b.chg; }).slice(0, 5),
    big: all.slice().sort(function (a, b) { return b.mcap - a.mcap; }).slice(0, 10) };
}
function cgTreas_(j, now) {
  const list = j && j.companies;
  if (!Array.isArray(list) || cgNum_(j.total_holdings) == null) throw new Error('保有の一覧がありません');
  return { at: now, total: cgRound_(j.total_holdings, 0), usd: Math.round(cgNum_(j.total_value_usd) || 0), top: list.slice(0, 10).map(function (c) {
    const pct = cgNum_(c.percentage_of_total_supply);
    return { n: String(c.name || '').slice(0, 50), sym: String(c.symbol || '').slice(0, 16), cty: String(c.country || '').slice(0, 4), h: cgRound_(c.total_holdings, 0), usd: Math.round(cgNum_(c.total_current_value_usd) || 0), pct: pct == null ? null : cgRound_(pct, 3) };
  }) };
}
function cgCache_() { try { return JSON.parse(pmRead_('cg-latest.json') || 'null'); } catch (e) { return null; } }
/** 日ごとの記録 (直近 days 日) → { 日付: { btcDom, ethDom, stableDom, mcap } } */
function cgHist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    let f = {};
    try { f = pmLoadJson_('cg-' + m + '.json'); } catch (e) {}
    Object.keys(f).forEach(function (d) { if (d >= from) out[d] = f[d]; });
  });
  return out;
}
/** 7日の変化 (記録が2日分以上ある時)。7日前の行が無ければ、期間の中でいちばん古い行と比べる */
function cgChg7_(hist, k, now) {
  const from = pmJstDay_(now - 7 * 86400000);
  const rows = Object.keys(hist).sort().filter(function (d) { return d >= from && hist[d] && hist[d][k] != null; });
  if (rows.length < 2) return null;
  return cgRound_(hist[rows[rows.length - 1]][k] - hist[rows[0]][k], 2);
}
/** 接続できない時の文 (見張り・アプリ共通) */
function cgFailMsg_(code) {
  return 'CoinGecko に接続できません (' + (code ? 'HTTP ' + code : '通信できません') + ')。' + (code === 429 ? '混み合っているため、しばらくしてから取り直します'
    : (code === 401 || code === 403) && PropertiesService.getScriptProperties().getProperty('CG_KEY') ? '登録した CoinGecko のキーが正しいか確かめてください' : '時間をおいて取り直します');
}
/** CoinGecko の部分ごとの予定 (every = 分)。1回の取得で呼ぶのは CG_MAX_CALLS まで (いちばん待っているものから) */
const CG_PARTS = [
  { k: 'global', n: '全体の時価総額', every: 120 },
  { k: 'trend', n: '注目の銘柄', every: 120 },
  { k: 'cats', n: '分野ごとの値動き', every: 120 },
  { k: 'treas', n: '企業の保有', every: 720 },   // BTC と ETH を1回ずつ交互に
];
const CG_MAX_CALLS = 2;              // 1回の取得で CoinGecko を呼ぶのは2つまで (定期の取得も、アプリからの取り直しも)
const CG_BACKOFF = 30 * 60000;       // 落ちた部分 (429 など) は30分あけてから取り直す
const CG_EARLY = 10 * 60000;         // 予定の10分前から取りに行く (定期の取得の時刻のずれ)
const PAPRIKA_GLOBAL = 'https://api.coinpaprika.com/v1/global';   // 全体の数の予備 (キー不要)
/** CoinGecko に付けるヘッダー。Script Property CG_KEY (無料の Demo キー) があれば付ける (キーはログにも応答にも出さない) */
function cgHeaders_() {
  const h = { accept: 'application/json' }, k = PropertiesService.getScriptProperties().getProperty('CG_KEY');
  if (k) h['x-cg-demo-api-key'] = k;
  return h;
}
/** CoinPaprika の /v1/global → 全体の数 (ETH とステーブルコインの割合は無いので null) */
function cgPaprika_() {
  let res;
  try { res = UrlFetchApp.fetch(PAPRIKA_GLOBAL, { muteHttpExceptions: true, headers: { accept: 'application/json' } }); }
  catch (e) { const x = new Error('通信できません'); x.code = 0; throw x; }
  const code = res.getResponseCode();
  if (code !== 200) { const x = new Error('HTTP ' + code); x.code = code; throw x; }
  const j = JSON.parse(res.getContentText()) || {};
  const mcap = cgNum_(j.market_cap_usd), btc = cgNum_(j.bitcoin_dominance_percentage), chg = cgNum_(j.market_cap_change_24h);
  if (!mcap || mcap <= 0) throw new Error('全体の時価総額がありません');
  return { mcap: Math.round(mcap), vol: Math.round(cgNum_(j.volume_24h_usd) || 0), btcDom: btc == null ? null : cgRound_(btc), ethDom: null, stableDom: null,
    chg24: chg == null ? null : cgRound_(chg), src: 'coinpaprika', upd: cgNum_(j.last_updated) ? cgNum_(j.last_updated) * 1000 : null };
}
function cgNextRead_() {
  let o = {};
  try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty('CG_NEXT') || '{}') || {}; } catch (e) {}
  if (!o.f || typeof o.f !== 'object') o.f = {};
  return o;
}
/** 部分ごとに予定を見て、時間になったもの (force なら落ちて休んでいるもの以外) を、いちばん待っているものから2つまで取る。
 *  落ちた部分は前回のまま (errors に「名前 (HTTP 番号)」)、次は30分後。全体の数は CoinGecko が落ちたら CoinPaprika から */
function cgData_(force) {
  const cur = cgCache_(), now = Date.now(), props = PropertiesService.getScriptProperties();
  CG_LAST_ERR = null;
  const nx = cgNextRead_();
  if (cur && force && now - (Number(nx.t) || 0) < CG_FORCE_MIN) return cur;
  const due = function (p) { return (Number(nx[p.k]) || 0) - CG_EARLY <= now; };
  const resting = function (p) { return Number(nx.f[p.k]) > now; };
  const pick = CG_PARTS.filter(function (p) { return !resting(p) && (force || due(p)); })
    .sort(function (a, b) { return (Number(nx[a.k]) || 0) - (Number(nx[b.k]) || 0); }).slice(0, CG_MAX_CALLS);
  if (!pick.length) {
    if (cur) return cur;
    CG_LAST_ERR = cgFailMsg_(429);
    throw new Error(CG_LAST_ERR);
  }
  const fresh = { at: cur ? cur.at : now, global: cur ? cur.global : null, trend: cur ? cur.trend || [] : [], cats: cur ? cur.cats : null, treas: (cur && cur.treas) || {},
    ts: Object.assign({}, (cur && cur.ts) || {}), errs: Object.assign({}, (cur && cur.errs) || {}), errors: [] };
  // 企業の保有は BTC と ETH を1回ずつ交互に
  const tb = fresh.treas.btc, te = fresh.treas.eth, tk = !tb ? 'btc' : !te ? 'eth' : (tb.at <= te.at ? 'btc' : 'eth');
  const job = {
    global: { path: '/global', fn: function (j) { fresh.global = cgGlobal_(j); fresh.global.src = 'coingecko'; } },
    trend: { path: '/search/trending', fn: function (j) { fresh.trend = cgTrend_(j); } },
    cats: { path: '/coins/categories', fn: function (j) { fresh.cats = cgCats_(j); } },
    treas: { path: '/companies/public_treasury/' + (tk === 'btc' ? 'bitcoin' : 'ethereum'), fn: function (j) { fresh.treas[tk] = cgTreas_(j, now); } },
  };
  let got = 0, gOk = false;
  const codes = [];
  pick.forEach(function (p, i) {
    if (i) Utilities.sleep(CG_GAP);
    const name = p.k === 'treas' ? p.n + ' (' + tk.toUpperCase() + ')' : p.n;
    try {
      job[p.k].fn(cgGet_(job[p.k].path));
      got++; if (p.k === 'global') gOk = true;
      fresh.ts[p.k] = now; delete fresh.errs[p.k];
      nx[p.k] = now + p.every * 60000; delete nx.f[p.k];
    } catch (e) {
      const c = cgCode_(e); codes.push(c);
      nx[p.k] = now + CG_BACKOFF; nx.f[p.k] = now + CG_BACKOFF;
      Logger.log('CoinGecko ' + p.k + ' に失敗: ' + (c ? 'HTTP ' + c : '通信できません'));
      // 全体の数だけは予備 (CoinPaprika) から
      if (p.k === 'global') {
        try { fresh.global = cgPaprika_(); got++; gOk = true; fresh.ts.global = now; delete fresh.errs.global; return; }
        catch (e2) { Logger.log('CoinPaprika にも失敗: ' + (cgCode_(e2) ? 'HTTP ' + cgCode_(e2) : '通信できません')); }
      }
      fresh.errs[p.k] = name + (c ? ' (HTTP ' + c + ')' : '');
    }
  });
  nx.t = now;
  props.setProperty('CG_NEXT', JSON.stringify(nx));
  fresh.errors = CG_PARTS.filter(function (p) { return fresh.errs[p.k]; }).map(function (p) { return fresh.errs[p.k]; });
  if (!got) {
    CG_LAST_ERR = cgFailMsg_(codes.filter(Boolean)[0] || null);
    if (!cur) throw new Error(CG_LAST_ERR);
    const keep = Object.assign({}, cur, { errs: fresh.errs, errors: fresh.errors });
    try { pmWrite_('cg-latest.json', JSON.stringify(keep)); } catch (e) { Logger.log('cg-latest.json を保存できません: ' + e); }
    return keep;
  }
  fresh.at = now;
  // 日ごとの行 (全体の値が取れた時だけ。その日の最後の値で上書き。予備の元で無い数は、その日の前の値を残す)
  if (gOk) {
    const day = pmJstDay_(now), name = 'cg-' + day.slice(0, 7) + '.json', g = fresh.global;
    try {
      const f = pmLoadJson_(name), old = f[day] || {};
      f[day] = { btcDom: g.btcDom != null ? g.btcDom : old.btcDom == null ? null : old.btcDom, ethDom: g.ethDom != null ? g.ethDom : old.ethDom == null ? null : old.ethDom,
        stableDom: g.stableDom != null ? g.stableDom : old.stableDom == null ? null : old.stableDom, mcap: g.mcap };
      pmWrite_(name, JSON.stringify(f));
    } catch (e) { Logger.log(name + ' を保存できません: ' + e); }
  }
  fresh.read = cgRead_(fresh, cgHist_(14), now);
  try { pmWrite_('cg-latest.json', JSON.stringify(fresh)); } catch (e) { Logger.log('cg-latest.json を保存できません: ' + e); }
  return fresh;
}
/** 読み取り (やさしい日本語。売買のすすめはしない) */
function cgRead_(d, hist, now) {
  const out = [], g = d.global;
  if (g && g.btcDom != null) {
    const c = cgChg7_(hist, 'btcDom', now);
    out.push('BTC の占める割合 (ドミナンス) は ' + g.btcDom + '%' + (c == null ? 'です (記録が2日分たまると、7日の変化を出します)。上がる時はお金が BTC に集まり、ほかの銘柄 (アルトコイン) は弱い時です'
      : ' (7日で ' + cgPt_(c) + ')。' + (c >= 0.5 ? '上がっています: お金が BTC に集まり、ほかの銘柄 (アルトコイン) は弱めです' : c <= -0.5 ? '下がっています: アルトコインにお金が回っています' : '大きな変化はありません')));
  }
  if (g && g.stableDom != null) {
    const c = cgChg7_(hist, 'stableDom', now);
    out.push('ステーブルコイン (USDT・USDC) の占める割合は ' + g.stableDom + '%' + (c == null ? 'です。上がる時は、様子見でドルのまま置いている人が多い時です'
      : ' (7日で ' + cgPt_(c) + ')。' + (c >= 0.3 ? '上がっています: 様子見でドルのまま置いている人が多いようです' : c <= -0.3 ? '下がっています: ドルから暗号資産にお金が動いています' : '大きな変化はありません')));
  }
  if (g && g.chg24 != null) out.push('暗号資産全体の時価総額は ' + cgMoney_(g.mcap) + ' (24時間で ' + cgPct_(g.chg24) + ')');
  const cats = d.cats;
  if (cats && (cats.up.length || cats.down.length)) {
    out.push('今日の分野ごとの値動き (時価総額10億ドル以上): ' + (cats.up.length ? 'いちばん強いのは「' + cats.up[0].n + '」(' + cgPct_(cats.up[0].chg) + ')' : '上がった分野はありません')
      + '、' + (cats.down.length ? 'いちばん弱いのは「' + cats.down[0].n + '」(' + cgPct_(cats.down[0].chg) + ')' : '下がった分野はありません'));
  }
  if ((d.trend || []).length) out.push('CoinGecko で注目されている銘柄: ' + d.trend.slice(0, 3).map(function (t) { return t.n + ' (' + t.sym + ')'; }).join('、'));
  const tr = d.treas || {};
  ['btc', 'eth'].forEach(function (k) {
    const t = tr[k], K = k.toUpperCase();
    if (!t || !t.top || !t.top.length) return;
    out.push('上場企業などの ' + K + ' の保有は合計 ' + Math.round(t.total).toLocaleString() + ' ' + K + ' (' + cgMoney_(t.usd) + ')。いちばん多いのは ' + t.top[0].n + ' (' + Math.round(t.top[0].h).toLocaleString() + ' ' + K + ')');
  });
  return out;
}
/** 2時間ごと (SIDE_JOBS): 取り直す (前回から10分以内なら取りに行かない)。全部落ちたら HTTP の番号つきで投げる (見張りに出る) */
function cgRecord_() {
  const d = cgData_(false);
  if (CG_LAST_ERR) throw new Error(CG_LAST_ERR);
  return d;
}
/** 毎朝のまとめに入れる欄 */
function pmCgSection_() {
  const d = cgCache_();
  if (!d || !d.global) return null;
  const g = d.global, cats = d.cats || { up: [], down: [] };
  const pc = function (x) { return x == null ? '-' : x + '%'; };
  const nums = '時価総額の合計 ' + cgMoney_(g.mcap) + ' (24時間 ' + cgPct_(g.chg24) + ') ／ BTC ' + pc(g.btcDom) + ' ／ ETH ' + pc(g.ethDom) + ' ／ ステーブルコイン ' + pc(g.stableDom)
    + (g.src === 'coinpaprika' ? ' (全体の数は CoinPaprika から)' : '');
  const cl = function (c) { return c.n + ' ' + cgPct_(c.chg) + ' (時価総額 ' + cgMoney_(c.mcap) + ')'; };
  const up = cats.up.slice(0, 5), dn = cats.down.slice(0, 5), tr = (d.trend || []).slice(0, 5);
  const tl = function (t) { return t.n + ' (' + t.sym + ')' + (t.chg != null ? ' 24時間 ' + cgPct_(t.chg) : '') + (t.rank ? ' ・ 時価総額 ' + t.rank + '位' : ''); };
  const text = '■■ 暗号資産の市場全体 (CoinGecko)\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n') + '\n・' + nums + '\n'
    + (up.length ? '\n■ 上がった分野\n' + up.map(function (c) { return '・' + cl(c); }).join('\n') + '\n' : '')
    + (dn.length ? '\n■ 下がった分野\n' + dn.map(function (c) { return '・' + cl(c); }).join('\n') + '\n' : '')
    + (tr.length ? '\n■ 注目されている銘柄\n' + tr.map(function (t) { return '・' + tl(t); }).join('\n') + '\n' : '')
    + ((d.errors || []).length ? '・一部取得できませんでした: ' + d.errors.join('、') + '\n' : '');
  const html = pmMailHead_('🧭 暗号資産の市場全体 (CoinGecko)') + (d.read || []).map(function (x) { return pmMailRow_(esc(x)); }).join('') + pmMailRow_(esc(nums))
    + (up.length ? pmMailSub_('上がった分野') + up.map(function (c) { return pmMailRow_(esc(cl(c))); }).join('') : '')
    + (dn.length ? pmMailSub_('下がった分野') + dn.map(function (c) { return pmMailRow_(esc(cl(c))); }).join('') : '')
    + (tr.length ? pmMailSub_('注目されている銘柄') + tr.map(function (t) { return pmMailRow_(esc(tl(t))); }).join('') : '');
  return { text: text, html: html };
}
/** AI に渡すレポートの節 */
function cgReportLines_(from) {
  const lines = ['## 14. 暗号資産の市場全体 (CoinGecko)'];
  lines.push('ドミナンス = 暗号資産全体の時価総額のうち、その銘柄が占める割合 (%)。BTC が上がるとお金が BTC に集まり、下がるとアルトコインに回っている。ステーブルコイン = USDT + USDC (上がると様子見のお金が多い)。時価総額の合計は10億ドル単位。');
  const d = cgCache_(), hist = cgHist_(200), ds = Object.keys(hist).filter(function (x) { return x >= from; }).sort();
  if (d && (d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  if (d && d.global && d.global.src === 'coinpaprika') lines.push('(いまの全体の数は CoinGecko が取れなかったため CoinPaprika から。ETH とステーブルコインの割合はありません)');
  const v = function (x) { return x == null ? '-' : x; };
  if (ds.length) lines.push(pmMdTable_(['日付', 'BTC (%)', 'ETH (%)', 'ステーブルコイン (%)', '時価総額の合計'], ds.map(function (x) { const r = hist[x]; return [x, v(r.btcDom), v(r.ethDom), v(r.stableDom), r.mcap ? cgRound_(r.mcap / 1e9, 0) : '-']; })));
  else lines.push('(この期間の記録はありません)');
  if (d && d.cats) {
    lines.push('### いまの分野ごとの値動き (24時間・時価総額10億ドル以上)');
    lines.push(pmMdTable_(['分野', '24時間 (%)', '時価総額 (10億ドル)', '出来高 (10億ドル)'], d.cats.up.concat(d.cats.down).map(function (c) { return [c.n, c.chg, cgRound_(c.mcap / 1e9, 1), cgRound_(c.vol / 1e9, 1)]; })));
  }
  lines.push('');
  return lines;
}

// =====================================================================
//  取引所の先物 (OKX の公開 API・キー不要): ロング・ショート比率・清算・成行の買い/売り
//    OKX は米国からの利用を制限している。Apps Script は Google (米国) の IP から通信するので、届かないことがある。
//    全部落ちたら「OKX に接続できません (HTTP 403)…」を見張りとアプリに出す
//    1回に12回まで (銘柄ごとに 比率・清算・成行 の3つ)。55分ごと
//    okx-latest.json … { at, coins: { BTC: { ls, ls24, lsAt, taker, liq, ct } }, read, errors } / okx-YYYY-MM.json … { 日付: { BTC: [ls, 買いの清算, 売りの清算, 成行の比率] } }
// =====================================================================
const OKX_BASE = 'https://www.okx.com';
const OKX_COINS = [{ c: 'BTC', ct: 0.01 }, { c: 'ETH', ct: 0.1 }, { c: 'SOL', ct: 1 }, { c: 'HYPE', ct: 0.1 }];   // ct = 1枚の大きさ (instruments の ctVal。BTC・HYPE は 2026-11 に確かめた)
const OKX_TTL = 55 * 60000;
const OKX_FORCE_MIN = 10 * 60000;
const OKX_MAX_CALLS = 12;
const OKX_GAP = 250;
const OKX_COOLDOWN = 6 * 3600000;
let OKX_LAST_ERR = null;

function okxGet_(path) {
  let res;
  try { res = UrlFetchApp.fetch(OKX_BASE + path, { muteHttpExceptions: true, headers: { accept: 'application/json' } }); }
  catch (e) { const x = new Error('通信できません: ' + String(e).slice(0, 80)); x.code = 0; throw x; }
  const code = res.getResponseCode();
  if (code !== 200) { const x = new Error('HTTP ' + code); x.code = code; throw x; }
  const j = JSON.parse(res.getContentText());
  if (!j || String(j.code) !== '0' || !Array.isArray(j.data)) throw new Error('OKX のエラー ' + (j && j.code) + ' ' + String((j && j.msg) || '').slice(0, 60));
  return j.data;
}
function okxFailMsg_(code) {
  return 'OKX に接続できません (' + (code ? 'HTTP ' + code : '通信できません') + ')。' + (code === 403 || code === 451 ? 'サーバーの場所から使えない可能性があります' : '時間をおいて取り直します');
}
/** 口座の数のロング・ショート比率 (1時間ごと・新しい順) → { ls, ls24, lsAt } */
function okxLs_(rows) {
  const r = (rows || []).map(function (x) { return [Number(x[0]), Number(x[1])]; }).filter(function (x) { return x[0] > 0 && x[1] > 0; }).sort(function (a, b) { return b[0] - a[0]; });
  if (!r.length) throw new Error('比率がありません');
  let ago = null;
  for (let i = 0; i < r.length; i++) if (r[i][0] <= r[0][0] - 24 * 3600000) { ago = r[i][1]; break; }
  return { ls: cgRound_(r[0][1], 2), ls24: ago == null ? null : cgRound_(ago, 2), lsAt: r[0][0] };
}
/** 成行の売り・買い (1時間ごと・ドル。行は [時刻, 売り, 買い]) の24本の合計 */
function okxTaker_(rows) {
  let buy = 0, sell = 0, n = 0;
  (rows || []).slice(0, 24).forEach(function (x) { const s = Number(x[1]), b = Number(x[2]); if (isFinite(s) && isFinite(b)) { sell += s; buy += b; n++; } });
  if (!n) throw new Error('成行の記録がありません');
  return { buy24: Math.round(buy), sell24: Math.round(sell), ratio: sell > 0 ? cgRound_(buy / sell, 2) : null, h: n };
}
/** 清算 (約定した直近100件まで)。posSide=long (片側モードでは side=sell) が買いの清算。sz は枚数 → 枚数 × ct × 価格 でドル。
 *  span = 何時間分が分かるか (100件で埋まっていて、いちばん古いものが24時間以内ならそこまで。それ以外は24) */
function okxLiq_(data, ct, now) {
  const det = [];
  (data || []).forEach(function (g) { ((g && g.details) || []).forEach(function (x) { det.push(x); }); });
  const H = 3600000, rows = det.map(function (x) {
    const t = Number(x.ts || x.time), sz = Number(x.sz), px = Number(x.bkPx);
    if (!(t > 0) || !(sz > 0) || !(px > 0)) return null;
    const long = x.posSide === 'long' || (x.posSide !== 'short' && x.side === 'sell');
    return { t: t, long: long, usd: sz * ct * px, px: px };
  }).filter(Boolean).sort(function (a, b) { return b.t - a.t; });
  const oldest = rows.length ? rows[rows.length - 1].t : null;
  const span = rows.length >= 100 && oldest > now - 24 * H ? Math.max(0.1, cgRound_((now - oldest) / H, 1)) : 24;
  const o = { long1h: 0, short1h: 0, long24: 0, short24: 0, n: 0, span: span, last: rows.length ? rows[0].t : null, biggest: null };
  rows.forEach(function (r) {
    if (r.t < now - span * H) return;
    o.n++;
    if (r.long) o.long24 += r.usd; else o.short24 += r.usd;
    if (r.t >= now - H) { if (r.long) o.long1h += r.usd; else o.short1h += r.usd; }
    if (!o.biggest || r.usd > o.biggest.usd) o.biggest = { side: r.long ? 'long' : 'short', usd: Math.round(r.usd), px: r.px, t: r.t };
  });
  ['long1h', 'short1h', 'long24', 'short24'].forEach(function (k) { o[k] = Math.round(o[k]); });
  return o;
}
function okxCache_() { try { return JSON.parse(pmRead_('okx-latest.json') || 'null'); } catch (e) { return null; } }
/** 日ごとの記録 (直近 days 日) → { 日付: { BTC: [ls, 買いの清算, 売りの清算, 成行の比率] } } */
function okxHist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    let f = {};
    try { f = pmLoadJson_('okx-' + m + '.json'); } catch (e) {}
    Object.keys(f).forEach(function (d) { if (d >= from) out[d] = f[d]; });
  });
  return out;
}
function okxData_(force) {
  const cur = okxCache_(), now = Date.now();
  OKX_LAST_ERR = null;
  if (cur && now - cur.at < (force ? OKX_FORCE_MIN : OKX_TTL)) return cur;
  const fresh = { at: now, coins: {}, errors: [] }, codes = [];
  let got = 0, calls = 0;
  const one = function (coin, name, path, fn) {
    const prev = cur && cur.coins ? cur.coins[coin.c] : null;
    if (calls >= OKX_MAX_CALLS) { fn(null, prev); return; }
    if (calls) Utilities.sleep(OKX_GAP);
    calls++;
    let data = null;
    try { data = okxGet_(path); fn(data, prev); got++; }
    catch (e) {
      const c = cgCode_(e); codes.push(c);
      fresh.errors.push(coin.c + ' ' + name + (c ? ' (HTTP ' + c + ')' : ''));
      Logger.log('OKX ' + coin.c + ' ' + name + ' に失敗: ' + e);
      fn(null, prev);
    }
  };
  OKX_COINS.forEach(function (coin) {
    const o = { ct: coin.ct };
    one(coin, 'ロング・ショート比率', '/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=' + coin.c + '&period=1H', function (d, p) {
      if (d) { const r = okxLs_(d); o.ls = r.ls; o.ls24 = r.ls24; o.lsAt = r.lsAt; }
      else if (p && p.ls != null) { o.ls = p.ls; o.ls24 = p.ls24; o.lsAt = p.lsAt; }
    });
    one(coin, '清算', '/api/v5/public/liquidation-orders?instType=SWAP&uly=' + coin.c + '-USDT&state=filled&limit=100', function (d, p) {
      if (d) o.liq = okxLiq_(d, coin.ct, now); else if (p && p.liq) o.liq = p.liq;
    });
    one(coin, '成行の買い・売り', '/api/v5/rubik/stat/taker-volume-contract?instId=' + coin.c + '-USDT-SWAP&period=1H&unit=2&limit=24', function (d, p) {
      if (d) o.taker = okxTaker_(d); else if (p && p.taker) o.taker = p.taker;
    });
    if (o.ls != null || o.liq || o.taker) fresh.coins[coin.c] = o;
  });
  if (!got) {
    OKX_LAST_ERR = okxFailMsg_(codes.filter(Boolean)[0] || null);
    if (cur) return cur;
    throw new Error(OKX_LAST_ERR);
  }
  // 日ごとの行 (その日の最後の値で上書き)
  const day = pmJstDay_(now), name = 'okx-' + day.slice(0, 7) + '.json', row = {};
  Object.keys(fresh.coins).forEach(function (c) { const o = fresh.coins[c]; row[c] = [o.ls == null ? null : o.ls, o.liq ? o.liq.long24 : null, o.liq ? o.liq.short24 : null, o.taker ? o.taker.ratio : null]; });
  try { const f = pmLoadJson_(name); f[day] = row; pmWrite_(name, JSON.stringify(f)); } catch (e) { Logger.log(name + ' を保存できません: ' + e); }
  fresh.read = okxRead_(fresh, now);
  try { pmWrite_('okx-latest.json', JSON.stringify(fresh)); } catch (e) { Logger.log('okx-latest.json を保存できません: ' + e); }
  return fresh;
}
function okxSpan_(l) { return l.span >= 24 ? '24時間' : '直近' + l.span + '時間'; }
function okxRatioJa_(r) { return '買い ' + r + ' : 売り 1'; }
/** 読み取り (やさしい日本語。売買のすすめはしない) */
function okxRead_(d, now) {
  const out = [], crowd = [];
  let anyLiq = false, last = 0;
  OKX_COINS.forEach(function (coin) {
    const o = d.coins[coin.c];
    if (!o) return;
    if (o.ls != null) {
      out.push('OKX の ' + coin.c + ' 先物は、口座の数で見ると' + okxRatioJa_(o.ls) + (o.ls24 != null ? ' (24時間前は ' + o.ls24 + ')' : '') + '。'
        + (o.ls >= 1.2 ? '口座の多く (主に個人) は買いに傾いています' : o.ls <= 0.83 ? '口座の多く (主に個人) は売りに傾いています' : '買いと売りはほぼ半々です'));
      if (o.ls >= 2.5 || o.ls <= 0.6) crowd.push(coin.c);
    }
    const l = o.liq;
    if (l) {
      if (l.last) last = Math.max(last, l.last);
      if (l.long24 + l.short24 >= 1e6) {
        anyLiq = true;
        out.push(coin.c + ': ' + okxSpan_(l) + 'で買いの清算 ' + pmMoneyJa_(l.long24) + '・売りの清算 ' + pmMoneyJa_(l.short24) + ': '
          + (l.long24 >= l.short24 * 2 ? '値下がりで買いの人が強制的に手じまいさせられました' : l.short24 >= l.long24 * 2 ? '値上がりで売りの人が強制的に手じまいさせられました' : '上下どちらの向きでも清算が出ています'));
      }
    }
  });
  const b = d.coins.BTC;
  if (b && b.taker && b.taker.ratio != null) {
    const r = b.taker.ratio;
    out.push('BTC の24時間の成行の注文 (テイカー) は' + okxRatioJa_(r) + ' (買い ' + pmMoneyJa_(b.taker.buy24) + '・売り ' + pmMoneyJa_(b.taker.sell24) + ')。'
      + (r >= 1.1 ? '急いで買う人が多めです' : r <= 0.9 ? '急いで売る人が多めです' : '買いと売りはつり合っています'));
  }
  if (!anyLiq && last && now - last > 24 * 3600000) out.push('OKX の公開データでは、24時間以内の大きな清算は出ていません (最後の記録は ' + Utilities.formatDate(new Date(last), 'Asia/Tokyo', 'M/d') + ')');
  if (crowd.length) out.push(crowd.join('・') + ' は片方に大きく偏っています。偏った側は、逆に動いた時に一気に清算 (踏み上げ・投げ売り) が起きやすくなります');
  return out;
}
/** 1時間ごと (SIDE_JOBS): 取り直し (前回から10分以内なら取りに行かない)、片方の清算が大きければ知らせる。全部落ちたら HTTP の番号つきで投げる */
function okxRecord_() {
  const d = okxData_(true);
  if (OKX_LAST_ERR) throw new Error(OKX_LAST_ERR);
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_(), now = Date.now();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.okx) return d;
  let sent = {};
  try { sent = JSON.parse(props.getProperty('OKX_ALERT_SENT') || '{}') || {}; } catch (e) {}
  const hits = [], min = NT.liqMin * 1e6;
  OKX_COINS.forEach(function (coin) {
    const o = d.coins[coin.c], l = o && o.liq;
    if (!l) return;
    [['long', l.long24, '買い', '値下がりで買いの人が強制的に手じまいさせられました'], ['short', l.short24, '売り', '値上がりで売りの人が強制的に手じまいさせられました']].forEach(function (s) {
      const k = coin.c + ':' + s[0];
      if (s[1] < min || (sent[k] && now - sent[k] < OKX_COOLDOWN)) return;
      hits.push(coin.c + ' ' + s[2] + 'の清算 ' + pmMoneyJa_(s[1]) + ' (' + okxSpan_(l) + ') — ' + s[3]);
      sent[k] = now;
    });
  });
  if (hits.length) {
    Object.keys(sent).forEach(function (k) { if (now - sent[k] > 7 * 86400000) delete sent[k]; });
    MailApp.sendEmail({ to: to, subject: '【ポリマーケット】先物の清算: ' + hits[0].split(' — ')[0].slice(0, 44),
      body: '取引所 OKX の先物で、大きな清算がありました (' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'M/d HH:mm') + '、基準 ' + pmMoneyJa_(min) + ' 以上)。\n\n・' + hits.join('\n・')
        + '\n\n■ いまの読み取り\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n')
        + '\n\n清算 = 借りたお金で売買している人が、損が大きくなって強制的に手じまいさせられること。\n※ ポリマーケット記録アプリからの自動通知です。売買はしていません。' });
    props.setProperty('OKX_ALERT_SENT', JSON.stringify(sent));
  }
  return d;
}
function okxLine_(c, o) {
  const l = o.liq, t = o.taker;
  return c + ': ロング・ショート ' + (o.ls == null ? '-' : o.ls) + (o.ls24 != null ? ' (24時間前 ' + o.ls24 + ')' : '')
    + (l ? ' ／ 清算 (' + okxSpan_(l) + ') 買い ' + pmMoneyJa_(l.long24) + '・売り ' + pmMoneyJa_(l.short24) : '')
    + (t && t.ratio != null ? ' ／ 成行 買い÷売り ' + t.ratio : '');
}
/** 毎朝のまとめに入れる欄 */
function pmOkxSection_() {
  const d = okxCache_();
  if (!d || !d.coins || !Object.keys(d.coins).length) return null;
  const rows = OKX_COINS.filter(function (c) { return d.coins[c.c]; }).map(function (c) { return okxLine_(c.c, d.coins[c.c]); });
  const text = '■■ 取引所の先物 (OKX)\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n') + '\n'
    + '\n■ 銘柄ごと\n' + rows.map(function (r) { return '・' + r; }).join('\n') + '\n'
    + ((d.errors || []).length ? '・一部取得できませんでした: ' + d.errors.join('、') + '\n' : '');
  const html = pmMailHead_('🏦 取引所の先物 (OKX)') + (d.read || []).map(function (x) { return pmMailRow_(esc(x)); }).join('')
    + pmMailSub_('銘柄ごと') + rows.map(function (r) { return pmMailRow_(esc(r)); }).join('');
  return { text: text, html: html };
}
/** AI に渡すレポートの節 */
function okxReportLines_(from) {
  const lines = ['## 15. 取引所の先物 (OKX)'];
  lines.push('ロング・ショート比率 = 買いの口座の数 ÷ 売りの口座の数 (1より大きいと買いの口座が多い)。清算 = 強制的に手じまいさせられた額 (ドル、OKX の公開データの直近100件までなので24時間より短いことがある)。成行の比率 = 24時間の成行の買い ÷ 売り (ドル)。');
  const d = okxCache_(), hist = okxHist_(200), ds = Object.keys(hist).filter(function (x) { return x >= from; }).sort();
  if (d && (d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  const v = function (x) { return x == null ? '-' : x; };
  OKX_COINS.forEach(function (c) {
    const rs = ds.filter(function (x) { return hist[x][c.c]; });
    if (!rs.length) return;
    lines.push('### ' + c.c);
    lines.push(pmMdTable_(['日付', 'ロング・ショート比率', '買いの清算 (ドル)', '売りの清算 (ドル)', '成行の買い÷売り'], rs.map(function (x) { const r = hist[x][c.c]; return [x, v(r[0]), v(r[1]), v(r[2]), v(r[3])]; })));
  });
  if (!ds.length) lines.push('(この期間の記録はありません)');
  lines.push('');
  return lines;
}

// =====================================================================
//  CME のビットコイン・イーサ先物の建玉 (CFTC の週報「Traders in Financial Futures」先物だけ・キー不要)
//    確かめた API (2026-11): https://publicreporting.cftc.gov/resource/gpe5-46if.json (Socrata。値はすべて文字列、0 や空の欄は省かれることがある)
//      cftc_contract_market_code: 133741 BITCOIN (5 BTC) / 133742 MICRO BITCOIN (0.1 BTC) / 146021 ETHER CASH SETTLED (50 ETH) / 146022 MICRO ETHER (0.1 ETH)
//      欄: report_date_as_yyyy_mm_dd・open_interest_all・dealer_positions_long_all/short_all・asset_mgr_positions_long/short・lev_money_positions_long/short・
//          other_rept_positions_long/short・nonrept_positions_long_all/short_all (枚数)
//    週報は毎週金曜 (米国時間) に出る火曜時点の数字。12時間ごと (SIDE_JOBS の cot) に1回だけ取りに行き、cot-latest.json に26週分を保存
//    枚数 × 1枚の大きさ = 枚 → 枚数ではなく BTC・ETH の量にして、標準とマイクロを足す。ドルは Hyperliquid の記録 (hl-YYYY-MM.json) の値段から (無ければ null)
// =====================================================================

const COT_URL = 'https://publicreporting.cftc.gov/resource/gpe5-46if.json';
const COT_CONTRACTS = [
  { code: '133741', g: 'BTC', size: 5,   n: 'BITCOIN (CME・5 BTC)' },
  { code: '133742', g: 'BTC', size: 0.1, n: 'MICRO BITCOIN (CME・0.1 BTC)' },
  { code: '146021', g: 'ETH', size: 50,  n: 'ETHER (CME・50 ETH)' },
  { code: '146022', g: 'ETH', size: 0.1, n: 'MICRO ETHER (CME・0.1 ETH)' },
];
const COT_GROUPS = ['BTC', 'ETH'];
const COT_WEEKS = 26;
const COT_EVERY = 12 * 3600000;   // 週に1回の数字なので、12時間より新しければ取りに行かない
const COT_FORCE_MIN = 10 * 60000;  // 「取り直す」でも10分以内なら取りに行かない
const COT_WHO = { am: '資産運用会社', lev: 'ヘッジファンドなど', dlr: '銀行など' };
const COT_WHO_LONG = { am: '資産運用会社 (ETF など長く持つ人たち)', lev: 'ヘッジファンドなど (レバレッジをかける人たち)', dlr: '銀行など (取引の仲立ちをする人たち)' };
let COT_LAST_ERR = null;

function cotCache_() { try { return JSON.parse(pmRead_('cot-latest.json') || 'null'); } catch (e) { return null; } }
const cotR_ = function (x) { return Math.round(x * 10) / 10; };
/** 量の書き方: 1.2万 BTC / 850 BTC */
function cotAmt_(x, unit) {
  const a = Math.abs(x);
  const s = a >= 10000 ? (Math.round(a / 1000) / 10) + '万' : cmp2Num_(Math.round(a));
  return s + ' ' + unit;
}
/** 先週からの変化を「越し」の大きさで言う: 買い越し・売り越しが増えた (+) / 減った (−)。向きが変わった時は先週の向きと量 */
function cotChgJa_(v, c, unit) {
  if (c == null) return '';
  const p = cotR_(v - c);
  if ((p >= 0) !== (v >= 0) && p !== 0) return ' (先週は' + (p >= 0 ? '買い越し ' : '売り越し ') + cotAmt_(p, unit) + ')';
  const d = cotR_(Math.abs(v) - Math.abs(p));
  return d === 0 ? ' (先週と同じ)' : ' (先週から ' + (d > 0 ? '+' : '−') + cotAmt_(d, unit) + ')';
}
/** CFTC の行 (文字列) → 週ごと・BTC/ETH ごとに BTC・ETH の量へ直して足す */
function cotParse_(rows) {
  const by = {};
  const n = function (r, k) { return Number(r[k]) || 0; };
  (rows || []).forEach(function (r) {
    const c = COT_CONTRACTS.filter(function (x) { return x.code === String(r.cftc_contract_market_code || '').trim(); })[0];
    const d = String(r.report_date_as_yyyy_mm_dd || '').slice(0, 10);
    if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const g = by[c.g] || (by[c.g] = {});
    const w = g[d] || (g[d] = { d: d, oi: 0, am: [0, 0], lev: [0, 0], dlr: [0, 0], oth: [0, 0], nonrep: [0, 0], c: [] });
    if (w.c.indexOf(c.code) >= 0) return;   // 同じ週の同じ契約が2回来たら1回だけ
    w.c.push(c.code);
    const s = c.size;
    w.oi += n(r, 'open_interest_all') * s;
    w.am[0] += n(r, 'asset_mgr_positions_long') * s; w.am[1] += n(r, 'asset_mgr_positions_short') * s;
    w.lev[0] += n(r, 'lev_money_positions_long') * s; w.lev[1] += n(r, 'lev_money_positions_short') * s;
    w.dlr[0] += n(r, 'dealer_positions_long_all') * s; w.dlr[1] += n(r, 'dealer_positions_short_all') * s;
    w.oth[0] += n(r, 'other_rept_positions_long') * s; w.oth[1] += n(r, 'other_rept_positions_short') * s;
    w.nonrep[0] += n(r, 'nonrept_positions_long_all') * s; w.nonrep[1] += n(r, 'nonrept_positions_short_all') * s;
  });
  const out = {};
  COT_GROUPS.forEach(function (g) {
    const std = COT_CONTRACTS.filter(function (c) { return c.g === g && c.size >= 1; })[0].code;
    out[g] = Object.keys(by[g] || {}).sort().map(function (d) { return by[g][d]; })
      .filter(function (w) { return w.c.indexOf(std) >= 0; })   // 標準の契約が無い週は使わない (マイクロだけでは比べられない)
      .slice(-COT_WEEKS).map(function (w) {
        const f = function (a) { return [cotR_(a[0]), cotR_(a[1])]; };
        return { d: w.d, oi: cotR_(w.oi), am: f(w.am), lev: f(w.lev), dlr: f(w.dlr), oth: f(w.oth), nonrep: f(w.nonrep), n: w.c.length };
      });
  });
  return out;
}
/** その週 (火曜) の値段: Hyperliquid の1時間ごとの記録から、水曜6時 (日本時間) にいちばん近いもの (±12時間)。無ければ null */
function cotPrice_(g, d, files) {
  const target = Date.parse(pmDayAdd_(d, 1) + 'T06:00:00+09:00');
  let best = null, bd = Infinity;
  [-12, 0, 12].forEach(function (h) {
    const mo = Utilities.formatDate(new Date(target + h * 3600000), 'Asia/Tokyo', 'yyyy-MM');
    if (!(mo in files)) { try { files[mo] = pmLoadJson_('hl-' + mo + '.json'); } catch (e) { files[mo] = {}; } }
  });
  Object.keys(files).forEach(function (mo) {
    const f = files[mo] || {};
    Object.keys(f).forEach(function (k) {
      const t = Date.parse(k + ':00+09:00'), x = f[k] && f[k][g];
      if (!x || !(Number(x[2]) > 0) || isNaN(t)) return;
      const dd = Math.abs(t - target);
      if (dd <= 12 * 3600000 && dd < bd) { bd = dd; best = Number(x[2]); }
    });
  });
  return best;
}
/** 週の並びから、最新の週の差し引き・先週からの変化・26週の幅の中の位置・建玉の4週の変化・ドル */
function cotDerive_(weeks) {
  if (!weeks.length) return null;
  const L = weeks[weeks.length - 1], P = weeks.length > 1 ? weeks[weeks.length - 2] : null;
  const net = function (w, k) { return cotR_(w[k][0] - w[k][1]); };
  const o = { d: L.d, oi: L.oi, px: L.px != null ? L.px : null, net: {}, chg: {}, rng: {}, prev: P ? P.d : null };
  ['am', 'lev', 'dlr', 'oth', 'nonrep'].forEach(function (k) {
    const v = net(L, k), all = weeks.map(function (w) { return net(w, k); });
    const mn = Math.min.apply(null, all), mx = Math.max.apply(null, all);
    o.net[k] = v;
    o.chg[k] = P ? cotR_(v - net(P, k)) : null;
    o.rng[k] = { min: mn, max: mx, pos: mx > mn ? Math.round((v - mn) / (mx - mn) * 100) / 100 : null, ext: weeks.length >= 4 && mx > mn ? (v >= mx ? 'max' : v <= mn ? 'min' : null) : null, n: weeks.length };
  });
  const w4 = weeks.length >= 5 ? weeks[weeks.length - 5] : null;
  o.oiChg4 = w4 && w4.oi > 0 ? Math.round((L.oi / w4.oi - 1) * 1000) / 10 : null;
  o.usd = o.px ? { oi: Math.round(L.oi * o.px), am: Math.round(o.net.am * o.px), lev: Math.round(o.net.lev * o.px), dlr: Math.round(o.net.dlr * o.px) } : null;
  return o;
}
/** 読み取り (やさしい日本語・売買のすすめはしない) */
function cotRead_(g, o) {
  if (!o) return [];
  const out = [], u = g;
  ['am', 'lev', 'dlr'].forEach(function (k) {
    const v = o.net[k], c = o.chg[k];
    let s = COT_WHO_LONG[k] + 'は' + (v >= 0 ? '買い越し ' : '売り越し ') + cotAmt_(v, u) + cotChgJa_(v, c, u);
    if (k === 'lev' && v < 0) s += ': 多くは ETF を買って先物を売る『価格差取り (ベーシス取引)』と言われ、値下がりへの賭けとは限りません';
    out.push(s);
  });
  ['am', 'lev', 'dlr'].forEach(function (k) {
    const r = o.rng[k], v = o.net[k];
    if (!r.ext) return;
    const big = (r.ext === 'max') === (v >= 0);
    out.push(COT_WHO[k] + 'の' + (v >= 0 ? '買い越し' : '売り越し') + 'は、この半年 (' + r.n + '週) でいちばん' + (big ? '大きく' : '小さく') + 'なりました');
  });
  const lr = o.rng.lev;
  if (o.net.lev < 0 && lr.pos != null && !lr.ext) out.push('ヘッジファンドなどの売り越しの大きさは、この半年 (' + lr.n + '週) の幅の中で ' + Math.round((1 - lr.pos) * 100) + '% の位置です (100% = いちばん大きい)');
  if (o.oiChg4 != null) out.push('建玉 (まだ決済されていない先物の合計) は ' + cotAmt_(o.oi, u) + (o.usd ? ' (約' + pmMoneyJa_(o.usd.oi) + ')' : '') + ' で、4週間前より ' + (o.oiChg4 >= 0 ? '+' : '−') + Math.abs(o.oiChg4) + '%' + (Math.abs(o.oiChg4) >= 15 ? (o.oiChg4 > 0 ? ' (先物にお金が集まっています)' : ' (先物から手じまいが進んでいます)') : ''));
  return out;
}
/** 取り直し (12時間より新しければ取りに行かない。force でも10分以内なら同じ)。落ちたら前回のまま errors に理由 (前回も無ければ投げる) */
function cotData_(force) {
  COT_LAST_ERR = null;
  const prev = cotCache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? COT_FORCE_MIN : COT_EVERY)) return prev;
  let rows;
  try {
    const where = "cftc_contract_market_code in(" + COT_CONTRACTS.map(function (c) { return "'" + c.code + "'"; }).join(',') + ")";
    const sel = 'cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all,dealer_positions_long_all,dealer_positions_short_all,asset_mgr_positions_long,asset_mgr_positions_short,'
      + 'lev_money_positions_long,lev_money_positions_short,other_rept_positions_long,other_rept_positions_short,nonrept_positions_long_all,nonrept_positions_short_all';
    rows = JSON.parse(macroFetchText_(COT_URL + '?$select=' + encodeURIComponent(sel) + '&$where=' + encodeURIComponent(where)
      + '&$order=' + encodeURIComponent('report_date_as_yyyy_mm_dd DESC') + '&$limit=' + (COT_CONTRACTS.length * (COT_WEEKS + 4))));
    if (!Array.isArray(rows) || !rows.length) throw new Error('CFTC の週報が空でした');
  } catch (e) {
    COT_LAST_ERR = 'CFTC の週報を取得できませんでした: ' + String(e && e.message || e).slice(0, 120);
    if (!prev) throw new Error(COT_LAST_ERR);
    prev.errors = [COT_LAST_ERR];
    prev.errAt = now;
    pmWrite_('cot-latest.json', JSON.stringify(prev));   // at は変えない (次の回に取り直す)
    return prev;
  }
  const weeks = cotParse_(rows), files = {}, oldPx = {};
  COT_GROUPS.forEach(function (g) { ((prev && prev.groups && prev.groups[g] && prev.groups[g].weeks) || []).forEach(function (w) { if (w.px) oldPx[g + w.d] = w.px; }); });
  const d = { at: now, rep: null, groups: {}, read: {}, errors: [] };
  COT_GROUPS.forEach(function (g) {
    const ws = weeks[g] || [];
    ws.forEach(function (w) { w.px = oldPx[g + w.d] || cotPrice_(g, w.d, files); if (w.px == null) delete w.px; });
    const last = cotDerive_(ws);
    d.groups[g] = { weeks: ws, last: last };
    d.read[g] = cotRead_(g, last);
    if (last && (!d.rep || last.d > d.rep)) d.rep = last.d;
    if (!ws.length) d.errors.push(g + ' の行がありませんでした');
  });
  if (!d.rep) {
    COT_LAST_ERR = 'CFTC の週報に CME のビットコイン・イーサの行がありませんでした';
    if (!prev) throw new Error(COT_LAST_ERR);
    return prev;
  }
  pmWrite_('cot-latest.json', JSON.stringify(d));
  return d;
}
/** 12時間ごと (SIDE_JOBS): 取り直す。取れなかったら投げる (見張りに出る。前回の値は残る) */
function cotRecord_() {
  const d = cotData_(false);
  if (COT_LAST_ERR) throw new Error(COT_LAST_ERR);
  return d;
}
/** 毎朝のまとめ: 新しい週報の後の最初の1回だけ全部。それ以外は1行 */
function pmCotSection_() {
  const d = cotCache_();
  if (!d || !d.rep) return null;
  const md = Number(d.rep.slice(5, 7)) + '/' + Number(d.rep.slice(8, 10));
  const done = PropertiesService.getScriptProperties().getProperty('COT_DIGEST_REP');
  if (done === d.rep) {
    const t = '(新しい週報はまだありません: 最新 ' + md + ' 時点)';
    return { text: '■■ CME の建玉 (CFTC 週報)\n・' + t + '\n', html: pmMailHead_('🏛 CME の建玉 (CFTC 週報)') + pmMailRow_(esc(t)), rep: null };
  }
  const lines = [], html = [];
  COT_GROUPS.forEach(function (g) {
    const o = d.groups[g] && d.groups[g].last;
    if (!o) return;
    lines.push('■ ' + (g === 'BTC' ? 'ビットコイン' : 'イーサ') + ' (' + Number(o.d.slice(5, 7)) + '/' + Number(o.d.slice(8, 10)) + ' 時点)');
    (d.read[g] || []).forEach(function (x) { lines.push('・' + x); });
    html.push(pmMailSub_((g === 'BTC' ? 'ビットコイン' : 'イーサ') + ' (' + Number(o.d.slice(5, 7)) + '/' + Number(o.d.slice(8, 10)) + ' 時点)'));
    (d.read[g] || []).forEach(function (x) { html.push(pmMailRow_(esc(x))); });
  });
  const note = 'CFTC が毎週金曜に出す、火曜時点の数字です (米国の先物取引所 CME)。';
  return { text: '■■ CME の建玉 (CFTC 週報)\n' + lines.join('\n') + '\n・' + note + '\n', html: pmMailHead_('🏛 CME の建玉 (CFTC 週報)') + html.join('') + pmMailRow_(esc(note)), rep: d.rep };
}
/** AI に渡すレポートの節 */
function cotReportLines_(from) {
  const lines = ['## 16. CME のビットコイン・イーサ先物の建玉 (CFTC 週報)'];
  lines.push('CFTC の「Traders in Financial Futures」(先物だけ)。火曜時点・毎週金曜に発表。標準とマイクロの契約を BTC・ETH の量に直して足したもの。差し引き = 買い − 売り (プラスは買い越し)。');
  lines.push('資産運用会社 = ETF や年金など / レバレッジ・ファンド = ヘッジファンドなど (ETF の現物買い + 先物の売りの「ベーシス取引」が多いと言われる) / ディーラー = 銀行など。');
  const d = cotCache_();
  if (!d || !d.groups) { lines.push('(まだ記録がありません)', ''); return lines; }
  COT_GROUPS.forEach(function (g) {
    const ws = (d.groups[g] && d.groups[g].weeks) || [];
    if (!ws.length) return;
    const rs = ws.filter(function (w) { return w.d >= pmDayAdd_(from, -21); });
    const nt = function (a) { return cotR_(a[0] - a[1]); };
    lines.push('### ' + g);
    if ((d.read[g] || []).length) lines.push('いまの読み取り: ' + d.read[g].join(' ／ '));
    lines.push(pmMdTable_(['週 (火曜)', '建玉 (' + g + ')', '資産運用会社', 'レバレッジ・ファンド', 'ディーラー', 'その他の大口', '小口', '値段 (ドル)'],
      rs.map(function (w) { return [w.d, w.oi, nt(w.am), nt(w.lev), nt(w.dlr), nt(w.oth), nt(w.nonrep), w.px != null ? Math.round(w.px) : '-']; })));
  });
  lines.push('');
  return lines;
}

// =====================================================================
//  オンチェーン (ビットコインのネットワーク・オンチェーン指標・L2 の比較)。どれもキー不要
//    (A) mempool.space … 送金手数料・メモリプール・難易度調整・ハッシュレート・ブロックの高さ (部分ごとに別々に取る)
//    (B) Coin Metrics の community API … BTC・ETH の時価総額・MVRV・アクティブアドレス・取引の数・手数料・供給量 (日ごと・約400日)
//        実現時価総額 (CapRealUSD) は community では取れない (2026-12 に確かめた) ので、時価総額 ÷ MVRV で求める
//    (C) growthepie の fundamentals.json … L2 ごとのアクティブアドレス・取引の数・手数料・TVL・ステーブルコイン (直近90日)
//    定期の取得 (SIDE_JOBS) の btcnet・cm・l2。読み取りの文はサーバーで作る (売買のすすめは書かない)
// =====================================================================

const BN_API = 'https://mempool.space/api';
const BN_TTL = 55 * 60000;           // ふだんの取得 (SIDE_JOBS の btcnet) はこれより新しければ取りに行かない
const CH_FORCE_MIN = 10 * 60000;     // 「取り直す」(force) でも10分以内なら取りに行かない
const BN_FEE_COOL = 12 * 3600000;    // 手数料の通知は12時間に1回まで
const CM_URL = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
const CM_METRICS = ['CapMrktCurUSD', 'CapMVRVCur', 'AdrActCnt', 'TxCnt', 'FeeTotNtv', 'SplyCur'];
const CM_ASSETS = ['btc', 'eth'];
const CM_DAYS = 400, CM_MAX_PAGES = 4;
const CM_TTL = 6 * 3600000 - 5 * 60000;   // 日ごとの数字なので6時間 (5分早くても取り直す)
const L2_URL = 'https://api.growthepie.xyz/v1/fundamentals.json';
const L2_TTL = 6 * 3600000 - 5 * 60000;
const L2_METRICS = ['daa', 'txcount', 'fees_paid_usd', 'tvl', 'stables_mcap'];
const L2_MUST = ['base', 'arbitrum', 'optimism', 'zksync_era', 'linea', 'scroll', 'starknet'];
const L2_SERIES = ['base', 'arbitrum', 'optimism'];
const L2_TOP = 10;
const L2_NAMES = { ethereum: 'Ethereum (本体)', base: 'Base', arbitrum: 'Arbitrum One', arbitrum_nova: 'Arbitrum Nova', optimism: 'OP Mainnet', zksync_era: 'ZKsync Era',
  linea: 'Linea', scroll: 'Scroll', starknet: 'Starknet', polygon_zkevm: 'Polygon zkEVM', polygon_pos: 'Polygon PoS', mantle: 'Mantle', taiko: 'Taiko', unichain: 'Unichain',
  worldchain: 'World Chain', soneium: 'Soneium', ink: 'Ink', celo: 'Celo', mode: 'Mode', manta: 'Manta', metis: 'Metis', blast: 'Blast', zora: 'Zora', ronin: 'Ronin',
  megaeth: 'MegaETH', robinhood: 'Robinhood Chain', fraxtal: 'Fraxtal', plume: 'Plume', lisk: 'Lisk', swell: 'Swellchain', redstone: 'Redstone', imx: 'Immutable X', loopring: 'Loopring' };
let BN_LAST_ERR = null, CM_LAST_ERR = null, L2_LAST_ERR = null;

const chR_ = function (x, n) { if (x == null || !isFinite(x)) return null; const m = Math.pow(10, n || 0); return Math.round(x * m) / m; };
const chAvg_ = function (a) { a = a.filter(function (x) { return x != null && isFinite(x); }); return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : null; };
const chChg_ = function (now, before) { return now == null || before == null || !before ? null : chR_((now / before - 1) * 100, 1); };
/** 符号つきの % (+1.2% / −3.4%) */
function chPct_(x) { return x == null ? '-' : (x >= 0 ? '+' : '−') + Math.abs(x) + '%'; }
/** 数の書き方: 1.2億 / 89.2万 / 9,876 */
function chCnt_(x) {
  if (x == null) return '-';
  const a = Math.abs(x);
  if (a >= 1e8) return (Math.round(x / 1e6) / 100) + '億';
  if (a >= 1e4) return (Math.round(x / 1e3) / 10) + '万';
  return Math.round(x).toLocaleString();
}
/** ドルの書き方: 1.23兆ドル / 4.5億ドル / 12万ドル */
function chUsd_(v) { if (v == null) return '-'; return Math.abs(v) >= 1e12 ? (Math.round(v / 1e10) / 100) + '兆ドル' : pmMoneyJa_(v); }
function chMd_(t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'M/d'); }

// ---------- (A) ビットコインのネットワーク (mempool.space) ----------
function btcnetCache_() { try { return JSON.parse(pmRead_('btcnet-latest.json') || 'null'); } catch (e) { return null; } }
/** 取り直し (部分ごとに別々。落ちた部分は前回の値のまま errors に名前)。全部落ちて前回も無い時だけ投げる */
// mempool.space が Apps Script (Google のサーバー) からの問い合わせに返事をしないことがある (2026-12-13 から。6分で強制終了され、成功も失敗も控えられなかった)。
//  BN_SRV = { t: 取りに行き始めた時刻 (終わったら 0), n: 続けて固まった回数, off: サーバーからの取得を止めた時刻 } (Script Property)
//  前の回の t が残ったまま BN_HANG_MS を過ぎていたら「固まった」と数え、BN_HANG_N 回続いたら BN_PAUSE (7日) 止める (止めている間は取りに行かない・7日ごとに1回だけ試す)
//  止めている間は、アプリ (ブラウザ) が mempool.space から読んだ中身を doPost pmBtcnet で受け取る (btcnetSaveApp_)
const BN_HANG_MS = 8 * 60000, BN_HANG_N = 2, BN_PAUSE = 7 * 86400000, BN_APP_MIN = 10 * 60000;
const BN_NOTE = 'mempool.space がこのアプリのサーバーからの問い合わせに応えないため、サーバーからの取得を止めています (7日ごとに再確認)。アプリを開いた時に、ブラウザから読んだ数字で更新します';
function bnSrv_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BN_SRV') || '{}') || {}; } catch (e) { return {}; } }
function bnSrvSave_(st) { PropertiesService.getScriptProperties().setProperty('BN_SRV', JSON.stringify({ t: st.t || 0, n: st.n || 0, off: st.off || 0 })); }
/** 止めているか (止めた時刻 or 0) */
function bnSrvOff_(now) { const st = bnSrv_(); return st.off && now - st.off < BN_PAUSE ? st.off : 0; }
/** 中身 (raw) → d の各部分。部分ごとに形を確かめ、違えば投げる */
const BN_PARTS = [
  ['送金手数料', 'fees', '/v1/fees/recommended', function (j, d, num) {
    if (!j || num(j.fastestFee) == null) throw new Error('手数料の形が違います');
    d.fees = { fast: chR_(num(j.fastestFee), 1), half: chR_(num(j.halfHourFee), 1), hour: chR_(num(j.hourFee), 1), eco: chR_(num(j.economyFee), 1), min: chR_(num(j.minimumFee), 1) };
  }],
  ['メモリプール', 'mempool', '/mempool', function (j, d, num) {
    if (!j || num(j.count) == null || num(j.vsize) == null) throw new Error('メモリプールの形が違います');
    d.mempool = { count: num(j.count), vsizeMB: chR_(num(j.vsize) / 1e6, 1), feesBtc: chR_((num(j.total_fee) || 0) / 1e8, 3) };   // vsize は vB・total_fee は sats
  }],
  ['難易度調整', 'diff', '/v1/difficulty-adjustment', function (j, d, num) {
    if (!j || num(j.progressPercent) == null || num(j.difficultyChange) == null) throw new Error('難易度調整の形が違います');
    d.diff = { progress: chR_(num(j.progressPercent), 1), change: chR_(num(j.difficultyChange), 2), retarget: num(j.estimatedRetargetDate),
      remainingBlocks: num(j.remainingBlocks), prev: chR_(num(j.previousRetarget), 2), next: num(j.nextRetargetHeight) };
  }],
  ['ハッシュレート', 'hash', '/v1/mining/hashrate/3m', function (j, d, num) {
    const s = ((j && Array.isArray(j.hashrates) && j.hashrates) || []).filter(function (x) { return x && num(x.timestamp) && num(x.avgHashrate) > 0; })
      .map(function (x) { return [new Date(num(x.timestamp) * 1000).toISOString().slice(0, 10), chR_(num(x.avgHashrate) / 1e18, 1)]; }).slice(-90);   // H/s → EH/s
    if (!s.length) throw new Error('ハッシュレートが空でした');
    const v = s.map(function (x) { return x[1]; }), n = v.length, a7 = chAvg_(v.slice(-7));
    const cur = num(j.currentHashrate) ? chR_(num(j.currentHashrate) / 1e18, 1) : v[n - 1];
    // 1日ごとの値はぶれが大きいので、直近7日の平均を、その前の7日 (d7)・30日前の7日 (d30) の平均と比べる
    d.hash = { cur: cur, avg7: chR_(a7, 1), d7: n >= 14 ? chChg_(a7, chAvg_(v.slice(-14, -7))) : null, d30: n >= 37 ? chChg_(a7, chAvg_(v.slice(-37, -30))) : null, s: s };
  }],
  ['ブロックの高さ', 'height', '/blocks/tip/height', function (j, d, num) {
    const h = num(String(j == null ? '' : j).trim());
    if (!h) throw new Error('ブロックの高さが数ではありません');
    d.height = h;
  }],
];
/** get(部分) が中身を返す (投げたらその部分は前回のまま) → { d, okN, firstErr } */
function btcnetBuild_(prev, now, get) {
  const p = prev || {};
  const d = { at: now, fees: p.fees || null, mempool: p.mempool || null, diff: p.diff || null, hash: p.hash || null, height: p.height == null ? null : p.height, read: [], errors: [] };
  let okN = 0, firstErr = null;
  const num = function (x) { const v = Number(x); return x == null || x === '' || !isFinite(v) ? null : v; };
  BN_PARTS.forEach(function (pt) {
    try { pt[3](get(pt), d, num); okN++; }
    catch (e) { d.errors.push(pt[0]); if (!firstErr) firstErr = String(e && e.message || e).slice(0, 100); Logger.log('mempool.space の' + pt[0] + 'を取得できません: ' + e); }
  });
  return { d: d, okN: okN, firstErr: firstErr };
}
/** 読み取りを作り、キャッシュと日ごとの行を書く */
function btcnetFinish_(d, now) {
  d.read = btcnetRead_(d);
  pmWrite_('btcnet-latest.json', JSON.stringify(d));
  // 日ごとの行 (日本時間の日付。その日の最後の値で上書き)
  const day = pmJstDay_(now), name = 'btcnet-' + day.slice(0, 7) + '.json';
  try {
    const f = pmLoadJson_(name);
    f[day] = { fast: d.fees ? d.fees.fast : null, eco: d.fees ? d.fees.eco : null, mempoolMB: d.mempool ? d.mempool.vsizeMB : null,
      hashEH: d.hash ? d.hash.cur : null, diffProg: d.diff ? d.diff.progress : null };
    pmWrite_(name, JSON.stringify(f));
  } catch (e) { Logger.log(name + ' を保存できません: ' + e); }
  return d;
}
function btcnetData_(force) {
  BN_LAST_ERR = null;
  const prev = btcnetCache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : BN_TTL)) return prev;
  const st = bnSrv_();
  if (st.t && now - st.t > BN_HANG_MS) {   // 前の回が終わらなかった (強制終了された)
    st.n = (st.n || 0) + 1; st.t = 0;
    if (st.n >= BN_HANG_N) st.off = now;
    bnSrvSave_(st);
    Logger.log('mempool.space: 前の取得が終わりませんでした (' + st.n + '回目)' + (st.off === now ? '。サーバーからの取得を止めます' : ''));
  }
  if (st.off && now - st.off < BN_PAUSE) {   // 止めている間は取りに行かない
    if (!prev) return null;
    prev.srvOff = { since: st.off, next: st.off + BN_PAUSE }; prev.note = BN_NOTE;
    return prev;
  }
  st.t = now; bnSrvSave_(st);
  let r;
  try {
    r = btcnetBuild_(prev, now, function (pt) { const t = macroFetchText_(BN_API + pt[2]); return pt[1] === 'height' ? t : JSON.parse(t); });
  } finally {
    const s2 = bnSrv_(); s2.t = 0;
    if (r && r.okN) { s2.n = 0; s2.off = 0; }
    bnSrvSave_(s2);
  }
  const d = r.d;
  if (!r.okN) {
    BN_LAST_ERR = 'mempool.space に接続できません (' + r.firstErr + ')';
    if (!prev) throw new Error(BN_LAST_ERR);
    prev.errors = d.errors; prev.errAt = now;
    pmWrite_('btcnet-latest.json', JSON.stringify(prev));   // at は変えない (次の回に取り直す)
    return prev;
  }
  d.src = 'server';
  return btcnetFinish_(d, now);
}
/** doPost pmBtcnet: アプリ (ブラウザ) が mempool.space から読んだ中身 { raw: { fees, mempool, diff, hash, height } }。
 *  使うのは、サーバーからの取得を止めている時か、キャッシュが BN_TTL より古い時だけ。10分に1回まで (BN_APP_AT)。形はサーバーと同じ確かめ方 */
function btcnetSaveApp_(data) {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  const raw = data && data.raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '形が違います' };
  if (JSON.stringify(raw).length > 60000) return { ok: false, error: '大きすぎます' };
  if (raw.hash && Array.isArray(raw.hash.hashrates) && raw.hash.hashrates.length > 120) return { ok: false, error: 'ハッシュレートが多すぎます' };
  if (now - Number(props.getProperty('BN_APP_AT') || 0) < BN_APP_MIN) return { ok: false, rate: true };
  const prev = btcnetCache_(), off = bnSrvOff_(now);
  if (!off && prev && prev.at && now - prev.at < BN_TTL) return { ok: true, used: false };
  props.setProperty('BN_APP_AT', String(now));
  const r = btcnetBuild_(prev, now, function (pt) {
    const v = raw[pt[1]];
    if (v == null || (pt[1] !== 'height' && typeof v !== 'object')) throw new Error('ありません');
    return v;
  });
  if (!r.okN) return { ok: false, error: 'mempool.space の数字が読めませんでした (' + r.firstErr + ')' };
  const d = r.d;
  d.src = 'app';
  if (off) { d.srvOff = { since: off, next: off + BN_PAUSE }; d.note = BN_NOTE; }
  btcnetFinish_(d, now);
  try { btcnetAlert_(d); } catch (e) { Logger.log('手数料の通知: ' + e); }
  return { ok: true, used: true, btcnet: d, hist: btcnetHist_(120) };
}
/** 日ごとの記録 (直近 days 日) → { 日付: { fast, eco, mempoolMB, hashEH, diffProg } } */
function btcnetHist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    let f = {};
    try { f = pmLoadJson_('btcnet-' + m + '.json'); } catch (e) {}
    Object.keys(f).forEach(function (k) { if (k >= from) out[k] = f[k]; });
  });
  return out;
}
/** 手数料 (速い・sat/vB) の混み具合 */
function btcnetFeeLv_(fast) { return fast == null ? '' : fast <= 3 ? 'とても空いています' : fast <= 10 ? '空いています' : fast <= 30 ? 'ふつうです' : fast <= 80 ? '混んでいます' : 'とても混んでいます'; }
function btcnetRead_(d) {
  const out = [];
  const f = d.fees;
  if (f && f.fast != null) {
    out.push('送金手数料の目安は「速い」' + f.fast + ' sat/vB・「安い」' + (f.eco == null ? '-' : f.eco) + ' sat/vB で、' + btcnetFeeLv_(f.fast)
      + (f.fast > 30 ? '。送金や NFT・新しいトークンなどの需要が多く、混雑している時に上がります' : f.fast <= 10 ? '。取引の需要が少なく、ネットワークが空いている状態です' : ''));
  }
  const m = d.mempool;
  if (m) {
    out.push('承認待ちの取引 (メモリプール) は ' + chCnt_(m.count) + '件・' + m.vsizeMB + ' MB (ブロックおよそ ' + Math.max(1, Math.round(m.vsizeMB)) + '個分) です'
      + (m.vsizeMB >= 100 ? '。たまっているので、手数料が上がりやすい状態です' : m.vsizeMB < 3 ? '。ほとんどたまっていません' : ''));
  }
  const df = d.diff;
  if (df && df.change != null) {
    out.push('次の難易度調整は ' + (df.retarget ? chMd_(df.retarget) + ' ごろ' : '-') + ' (あと ' + (df.remainingBlocks == null ? '-' : df.remainingBlocks.toLocaleString()) + ' ブロック・'
      + df.progress + '% 進んだところ) で、いまの見込みは ' + chPct_(df.change) + ' です。'
      + (df.change >= 1 ? '上がると、同じ設備で掘れるビットコインが減り、採掘業者 (マイナー) の負担が重くなります'
        : df.change <= -1 ? '下がると、同じ設備で掘れるビットコインが増え、採掘業者 (マイナー) の負担が軽くなります' : 'ほとんど変わらない見込みです')
      + (df.progress < 25 ? ' (始まったばかりなので、見込みはまだ変わりやすいです)' : ''));
  }
  const h = d.hash;
  if (h && h.cur != null) {
    out.push('ハッシュレート (採掘に使われている計算力) は ' + h.cur + ' EH/s' + (h.d30 != null ? ' で、7日平均は30日前より ' + chPct_(h.d30) : '') + '。'
      + (h.d7 != null && h.d7 <= -10 ? 'この1週間で急に下がっています (' + chPct_(h.d7) + ')。採算が悪くなった採掘業者が機械を止めている可能性があります'
        : h.d30 != null && h.d30 >= 3 ? '上がっているのは、採掘への投資が続いているしるしです'
        : h.d30 != null && h.d30 <= -3 ? '下がっていて、採掘をやめる業者が出ている可能性があります' : 'ほぼ横ばいです'));
  }
  return out;
}
/** 定期の取得 (SIDE_JOBS の btcnet): 取り直し、手数料が高ければ知らせる。全部落ちたら投げる (見張りに出る) */
function btcnetRecord_() {
  const d = btcnetData_(false);
  if (BN_LAST_ERR) throw new Error(BN_LAST_ERR);
  if (!bnSrvOff_(Date.now())) btcnetAlert_(d);   // 止めている間は古い数字で知らせない (アプリから受け取った時に btcnetSaveApp_ が知らせる)
  return d;
}
/** 手数料 (速い) が feeHi sat/vB 以上 → 1通 (12時間に1回、BN_FEE_SENT)。手数料が取れなかった回は知らせない */
function btcnetAlert_(d) {
  const props = PropertiesService.getScriptProperties(), to = pmMailTo_(), NT = ntf_(), now = Date.now();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.btcfee || !d || !d.fees || d.fees.fast == null) return false;
  if ((d.errors || []).indexOf('送金手数料') >= 0 || d.fees.fast < NT.feeHi) return false;
  if (now - Number(props.getProperty('BN_FEE_SENT') || 0) < BN_FEE_COOL) return false;
  const f = d.fees;
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】ビットコインの送金手数料が高くなっています: 速い ' + f.fast + ' sat/vB',
    body: 'ビットコインの送金手数料の目安が、基準 (' + NT.feeHi + ' sat/vB) を超えました (' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n'
      + '・速い ' + f.fast + ' ／ 30分 ' + (f.half == null ? '-' : f.half) + ' ／ 1時間 ' + (f.hour == null ? '-' : f.hour) + ' ／ 安い ' + (f.eco == null ? '-' : f.eco) + ' sat/vB\n'
      + (d.mempool ? '・承認待ちの取引 (メモリプール) ' + chCnt_(d.mempool.count) + '件・' + d.mempool.vsizeMB + ' MB\n' : '')
      + '\n■ いまの読み取り\n' + (d.read || []).map(function (x) { return '・' + x; }).join('\n')
      + '\n\nsat/vB = 取引の大きさ (仮想バイト) 1つあたりに払う手数料 (1 sat = 0.00000001 BTC)。手数料が高い時は、送金や NFT・新しいトークンなどの需要が多く混雑しています。\n'
      + '※ ポリマーケット記録アプリからの自動通知です (データ: mempool.space)。売買はしていません。' });
  props.setProperty('BN_FEE_SENT', String(now));
  return true;
}

// ---------- (B) オンチェーン指標 (Coin Metrics community API) ----------
function cmCache_() { try { return JSON.parse(pmRead_('cm-latest.json') || 'null'); } catch (e) { return null; } }
/** 行 → [日付, 時価総額 (10億ドル), MVRV, アクティブアドレス, 取引の数, 手数料 (その通貨), 供給量] の日付順 */
function cmSeries_(rows, asset) {
  const by = {};
  rows.forEach(function (r) {
    if (!r || r.asset !== asset || typeof r.time !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(r.time)) return;
    const n = function (k) { const v = Number(r[k]); return r[k] == null || r[k] === '' || !isFinite(v) ? null : v; };
    const mc = n('CapMrktCurUSD');
    by[r.time.slice(0, 10)] = [r.time.slice(0, 10), mc == null ? null : chR_(mc / 1e9, 2), chR_(n('CapMVRVCur'), 3), n('AdrActCnt'), n('TxCnt'), chR_(n('FeeTotNtv'), 2), chR_(n('SplyCur'), 0)];
  });
  return Object.keys(by).sort().map(function (k) { return by[k]; });
}
/** MVRV の目安: low (1 未満) / mid (1〜2) / high (2〜3) / hot (3 以上) */
function cmZone_(m) { return m == null ? null : m < 1 ? 'low' : m < 2 ? 'mid' : m < 3 ? 'high' : 'hot'; }
const CM_ZONE_JA = { low: '平均の買値より安い', mid: 'ふつう', high: 'やや高め', hot: '過熱' };
/** いまの値と変化 (アクティブアドレス・取引の数は7日平均どうしで比べる) */
function cmDerive_(s) {
  const n = s.length - 1;
  if (n < 0) return null;
  const L = s[n];
  const a7 = function (i, back) { const e = n - back; return e - 6 < 0 ? null : chAvg_(s.slice(e - 6, e + 1).map(function (r) { return r[i]; })); };
  const real = function (r) { return r && r[1] != null && r[2] ? r[1] / r[2] : null; };   // 実現時価総額 = 時価総額 ÷ MVRV (10億ドル)
  const r30 = n >= 30 ? s[n - 30] : null;
  const ms = s.slice(-365).map(function (r) { return r[2]; }).filter(function (x) { return x != null; });
  const px = L[1] != null && L[6] ? L[1] * 1e9 / L[6] : null;
  return { d: L[0], mcap: L[1], mvrv: L[2], zone: cmZone_(L[2]), real: chR_(real(L), 2), real30: chChg_(real(L), real(r30)), mvrv30: r30 ? r30[2] : null,
    mvrvHi: ms.length ? Math.max.apply(null, ms) : null, mvrvLo: ms.length ? Math.min.apply(null, ms) : null,
    aa: L[3], aa7: chR_(a7(3, 0), 0), aa30: chChg_(a7(3, 0), a7(3, 30)), tx: L[4], tx7: chR_(a7(4, 0), 0), tx30: chChg_(a7(4, 0), a7(4, 30)),
    fee: L[5], feeUsd: px != null && L[5] != null ? Math.round(L[5] * px) : null, px: px == null ? null : chR_(px, 2), sply: L[6] };
}
function cmRead_(asset, o) {
  if (!o) return [];
  const out = [];
  if (o.mvrv != null) {
    out.push('MVRV (時価総額 ÷ 実現時価総額) は ' + o.mvrv.toFixed(2) + ' で、「' + CM_ZONE_JA[o.zone] + '」の水準です'
      + (o.zone === 'low' ? ' (1 未満)。平均すると、持っている人の買値より値段が安い状態です。歴史的には底に近いことが多かった水準ですが、さらに下がることもあります'
        : o.zone === 'mid' ? ' (1〜2)' : o.zone === 'high' ? ' (2〜3)。持っている人の多くに利益が出ている状態です'
        : ' (3 以上)。歴史的には天井に近いことが多かった水準ですが、先のことは分かりません'));
  }
  if (o.real != null) {
    out.push('実現時価総額 (それぞれのコインが最後に動いた時の値段で数えた合計) は ' + chUsd_(o.real * 1e9) + (o.real30 != null ? ' で、30日で ' + chPct_(o.real30) : '') + '。'
      + (o.real30 == null ? '' : o.real30 >= 2 ? '前より高い値段でコインが動いていて、新しいお金が入ってきています' : o.real30 <= -2 ? '前より安い値段で手放す動きが多く、お金が出ていっています' : 'お金の出入りはほぼ横ばいです'));
  }
  if (o.aa7 != null) {
    out.push('アクティブアドレス (1日に使われたアドレスの数・7日平均) は ' + chCnt_(o.aa7) + (o.aa30 != null ? ' で、30日前より ' + chPct_(o.aa30) : '')
      + (o.aa30 == null ? '' : o.aa30 >= 10 ? '。使う人が増えています' : o.aa30 <= -10 ? '。使う人が減っています' : ''));
  }
  if (o.tx7 != null) {
    out.push('取引の数 (1日・7日平均) は ' + chCnt_(o.tx7) + '件' + (o.tx30 != null ? ' で、30日前より ' + chPct_(o.tx30) : '')
      + (o.tx30 == null ? '' : o.tx30 >= 10 ? '。ネットワークがよく使われています' : o.tx30 <= -10 ? '。使われ方が落ち着いています' : ''));
  }
  if (o.fee != null) out.push('1日に払われた手数料の合計は ' + o.fee.toLocaleString() + ' ' + asset.toUpperCase() + (o.feeUsd != null ? ' (約' + chUsd_(o.feeUsd) + ')' : ''));
  return out;
}
/** 取り直し (6時間より新しければ取りに行かない。force でも10分以内なら同じ)。落ちたら前回のまま errors (前回も無ければ投げる) */
function cmData_(force) {
  CM_LAST_ERR = null;
  const prev = cmCache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : CM_TTL)) return prev;
  let rows = [];
  try {
    const start = pmDayAdd_(pmJstDay_(now), -CM_DAYS);
    let token = null, pages = 0;
    do {
      const url = CM_URL + '?assets=' + CM_ASSETS.join(',') + '&metrics=' + CM_METRICS.join(',') + '&frequency=1d&page_size=1000&start_time=' + start
        + (token ? '&next_page_token=' + encodeURIComponent(token) : '');
      const j = JSON.parse(macroFetchText_(url));
      if (!j || !Array.isArray(j.data)) throw new Error('Coin Metrics の形が違います');
      rows = rows.concat(j.data);
      token = typeof j.next_page_token === 'string' && j.next_page_token ? j.next_page_token : null;
      pages++;
    } while (token && pages < CM_MAX_PAGES);
    if (!rows.length) throw new Error('Coin Metrics のデータが空でした');
  } catch (e) {
    CM_LAST_ERR = 'Coin Metrics を取得できませんでした: ' + String(e && e.message || e).slice(0, 120);
    if (!prev) throw new Error(CM_LAST_ERR);
    prev.errors = [CM_LAST_ERR]; prev.errAt = now;
    pmWrite_('cm-latest.json', JSON.stringify(prev));
    return prev;
  }
  const d = { at: now, assets: {}, read: {}, errors: [] };
  CM_ASSETS.forEach(function (a) {
    const s = cmSeries_(rows, a);
    if (!s.length) {
      d.errors.push(a.toUpperCase() + ' の行がありませんでした');
      if (prev && prev.assets && prev.assets[a]) { d.assets[a] = prev.assets[a]; d.read[a] = (prev.read || {})[a] || []; }
      return;
    }
    const last = cmDerive_(s);
    d.assets[a] = { s: s, last: last };
    d.read[a] = cmRead_(a, last);
  });
  if (!Object.keys(d.assets).length) {
    CM_LAST_ERR = 'Coin Metrics に BTC・ETH の行がありませんでした';
    if (!prev) throw new Error(CM_LAST_ERR);
    return prev;
  }
  pmWrite_('cm-latest.json', JSON.stringify(d));
  return d;
}
function cmRecord_() {
  const d = cmData_(false);
  if (CM_LAST_ERR) throw new Error(CM_LAST_ERR);
  return d;
}

// ---------- (C) L2 の比較 (growthepie) ----------
function l2Cache_() { try { return JSON.parse(pmRead_('l2-latest.json') || 'null'); } catch (e) { return null; } }
function l2Name_(k) { return L2_NAMES[k] || k.split('_').map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' '); }
/** 1つのチェーン・指標: 流れ (アドレス・取引・手数料) は直近7日の平均を前の7日と、残高 (TVL・ステーブルコイン) は最後の日を7日前と比べる */
function l2Stat_(o, stock) {
  if (!o) return null;
  const ds = Object.keys(o).sort();
  if (!ds.length) return null;
  const last = ds[ds.length - 1];
  if (stock) { const p = o[pmDayAdd_(last, -7)]; return { v: o[last], p: p == null ? null : p, c7: chChg_(o[last], p), d: last }; }
  const w = function (a, b) { const lo = pmDayAdd_(last, a), hi = pmDayAdd_(last, b); return chAvg_(ds.filter(function (x) { return x >= lo && x <= hi; }).map(function (x) { return o[x]; })); };
  const v = w(-6, 0), p = w(-13, -7);
  return { v: v, p: p, c7: chChg_(v, p), d: last };
}
function l2Data_(force) {
  L2_LAST_ERR = null;
  const prev = l2Cache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : L2_TTL)) return prev;
  let rows;
  try {
    rows = JSON.parse(macroFetchText_(L2_URL, { headers: { 'User-Agent': NEWS_UA, Accept: 'application/json' } }));
    if (!Array.isArray(rows) || !rows.length) throw new Error('growthepie のデータが空でした');
  } catch (e) {
    L2_LAST_ERR = 'growthepie (L2 の比較) を取得できませんでした: ' + String(e && e.message || e).slice(0, 120);
    if (!prev) throw new Error(L2_LAST_ERR);
    prev.errors = [L2_LAST_ERR]; prev.errAt = now;
    pmWrite_('l2-latest.json', JSON.stringify(prev));
    return prev;
  }
  // 使う指標だけ残す (元のファイルは大きいので、ここで小さくする)
  const by = {};
  rows.forEach(function (r) {
    if (!r || L2_METRICS.indexOf(r.metric_key) < 0 || typeof r.origin_key !== 'string' || !/^[a-z0-9_]{1,40}$/.test(r.origin_key) || typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return;
    const v = Number(r.value);
    if (r.value == null || !isFinite(v)) return;
    const c = by[r.origin_key] = by[r.origin_key] || {};
    (c[r.metric_key] = c[r.metric_key] || {})[r.date] = v;
  });
  rows = null;
  const R = function (x, n) { return x == null ? null : chR_(x, n); };
  const all = Object.keys(by).filter(function (k) { return k !== 'all_l2s' && k !== 'multiple'; }).map(function (k) {
    const m = by[k], aa = l2Stat_(m.daa), tx = l2Stat_(m.txcount), fee = l2Stat_(m.fees_paid_usd), tvl = l2Stat_(m.tvl, true), st = l2Stat_(m.stables_mcap, true);
    return { k: k, n: l2Name_(k), d: aa ? aa.d : tx ? tx.d : null,
      aa: aa ? R(aa.v, 0) : null, aa7: aa ? aa.c7 : null, tx: tx ? R(tx.v, 0) : null, tx7: tx ? tx.c7 : null,
      fee: fee ? R(fee.v, 0) : null, fee7: fee ? fee.c7 : null, feeP: fee ? fee.p : null, aaP: aa ? aa.p : null,
      tvl: tvl ? R(tvl.v, 0) : null, tvl7: tvl ? tvl.c7 : null, st: st ? R(st.v, 0) : null, st7: st ? st.c7 : null };
  });
  const eth = all.filter(function (c) { return c.k === 'ethereum'; })[0] || null;
  const l2s = all.filter(function (c) { return c.k !== 'ethereum' && c.aa != null; }).sort(function (a, b) { return b.aa - a.aa; });
  if (!l2s.length) {
    L2_LAST_ERR = 'growthepie に L2 のアクティブアドレスがありませんでした';
    if (!prev) throw new Error(L2_LAST_ERR);
    return prev;
  }
  const list = l2s.slice(0, L2_TOP).concat(l2s.slice(L2_TOP).filter(function (c) { return L2_MUST.indexOf(c.k) >= 0; }));
  const sum = function (k) { return l2s.reduce(function (s, c) { return s + (c[k] || 0); }, 0); };
  const tot = { aa: Math.round(sum('aa')), aa7: chChg_(sum('aa'), sum('aaP')), fee: Math.round(sum('fee')), fee7: chChg_(sum('fee'), sum('feeP')), n: l2s.length };
  const base = l2s.filter(function (c) { return c.k === 'base'; })[0];
  const strip = function (c) { const o = {}; Object.keys(c).forEach(function (x) { if (x !== 'feeP' && x !== 'aaP') o[x] = c[x]; }); return o; };
  const s = {};
  L2_SERIES.forEach(function (k) {
    const o = by[k] && by[k].daa;
    if (o) s[k] = Object.keys(o).sort().slice(-90).map(function (x) { return [x, Math.round(o[x])]; });
  });
  const d = { at: now, date: l2s.reduce(function (m, c) { return c.d && c.d > m ? c.d : m; }, ''), eth: eth ? strip(eth) : null, list: list.map(strip), tot: tot,
    share: { base: base && tot.aa ? chR_(base.aa / tot.aa * 100, 1) : null }, s: s, read: [], errors: [] };
  d.read = l2Read_(d);
  pmWrite_('l2-latest.json', JSON.stringify(d));
  return d;
}
function l2Read_(d) {
  const out = [];
  const big = (d.list || []).filter(function (c) { return c.aa >= 10000 && c.aa7 != null; }).sort(function (a, b) { return b.aa7 - a.aa7; });
  if (big.length) {
    const b = big[0];
    out.push(b.aa7 > 0 ? 'この7日でアクティブアドレスがいちばん伸びた L2 は ' + b.n + ' です (前の7日より ' + chPct_(b.aa7) + '、1日 ' + chCnt_(b.aa) + ')'
      : '主な L2 は、この7日はどれもアクティブアドレスが減りました (いちばん減りが小さいのは ' + b.n + ' の ' + chPct_(b.aa7) + ')');
  }
  if (d.share && d.share.base != null) out.push('Base は L2 全体のアクティブアドレスの ' + d.share.base + '% を占めています' + (d.share.base >= 50 ? ' (半分以上が Base です)' : ''));
  const t = d.tot || {};
  if (t.fee) {
    out.push('L2 の利用者が払った手数料は、合計で1日 ' + chUsd_(t.fee) + ' (7日平均)' + (t.fee7 != null ? ' で、前の7日より ' + chPct_(t.fee7) : '')
      + (t.fee7 == null ? '' : t.fee7 >= 20 ? '。使われ方が活発になっています' : t.fee7 <= -20 ? '。使われ方が落ち着いています' : ''));
  }
  if (d.eth && d.eth.aa != null && t.aa) out.push('イーサリアム本体のアクティブアドレスは1日 ' + chCnt_(d.eth.aa) + (d.eth.aa7 != null ? ' (前の7日より ' + chPct_(d.eth.aa7) + ')' : '') + '、L2 は合わせて ' + chCnt_(t.aa) + ' です');
  return out;
}
function l2Record_() {
  const d = l2Data_(false);
  if (L2_LAST_ERR) throw new Error(L2_LAST_ERR);
  return d;
}

// ---------- (D) AIエージェント経済 (x402) ----------
//  Agentic Finance Graph の公開 API (キー不要・CC BY 4.0。出典の表示が条件) と、Coinbase の x402 サービスの一覧 (Bazaar) の登録総数。
//  確かめた形 (2026-12-14): GET https://agenticfinancegraph.com/api/state → { as_of, attribution, measured: { <metric_id>: { value (数), unit, as_of (ISO), stale, definition_id } }, live, cited, since, ... } (約170KB)
//    使う definition_id: pay.events.v1 (支払いの件数)・pay.usd.total.v3 (支払いの金額・ドル)・rank.l7plus.v2 (支払いをしたエージェント)・reg.minted.base.v1 (Base の ERC-8004 登録)・x402.observed.events.v1 (x402 の受け取り先への支払い = 取りこぼしがあり得る最低の数)
//    数は「見張っている範囲で数えたもの」で、市場全体の推計ではない (提供元の説明)
//  GET https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources?limit=1 → { items: [...] (limit は効かず20件), pagination: { limit, offset, total }, x402Version }。total だけ使う
const AG_URL = 'https://agenticfinancegraph.com/api/state';
const AG_BZ_URL = 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources?limit=1';
const AG_SRC = 'Agentic Finance Graph';
const AG_TTL = 175 * 60000;            // 3時間ごと (定期の取得 180分) より少し短く
/** [名前, definition_id, metric_id (definition_id で見つからない時の予備)] */
const AG_DEFS = [['pay', 'pay.events.v1', 'observed_pay_events'], ['usd', 'pay.usd.total.v3', 'observed_pay_usd_total'],
  ['payers', 'rank.l7plus.v2', 'actors_l7_plus'], ['reg', 'reg.minted.base.v1', 'registrations_minted_total'], ['x402', 'x402.observed.events.v1', 'observed_x402_pay_events']];
const AG_KEYS = AG_DEFS.map(function (x) { return x[0]; }).concat(['bz']);
let AG_LAST_ERR = null;
function agCache_() { try { return JSON.parse(pmRead_('agent-latest.json') || 'null'); } catch (e) { return null; } }
/** Agentic Finance Graph → { pay: {v, at, stale}, ... }。数が1つも無ければ投げる */
function agAfg_() {
  const s = JSON.parse(macroFetchText_(AG_URL, { headers: { 'User-Agent': NEWS_UA, Accept: 'application/json' } }));
  const pool = [];
  ['measured', 'live'].forEach(function (k) { const o = s && s[k]; if (o && typeof o === 'object') Object.keys(o).forEach(function (id) { if (o[id] && typeof o[id] === 'object') pool.push([id, o[id]]); }); });
  const out = {};
  AG_DEFS.forEach(function (d) {
    const hit = pool.filter(function (p) { return p[1].definition_id === d[1]; })[0] || pool.filter(function (p) { return p[0] === d[2]; })[0];
    const v = hit ? Number(hit[1].value) : NaN;
    if (!hit || hit[1].value == null || !isFinite(v) || v < 0) return;
    const at = Date.parse(hit[1].as_of);
    out[d[0]] = { v: Math.round(v), at: isNaN(at) ? null : at, stale: hit[1].stale === true };
  });
  if (!Object.keys(out).length) throw new Error('使う数が見つかりませんでした');
  return out;
}
/** Bazaar の登録総数 */
function agBz_() {
  const s = JSON.parse(macroFetchText_(AG_BZ_URL, { headers: { Accept: 'application/json' } }));
  const t = Number(s && s.pagination && s.pagination.total);
  if (!(s && s.pagination && s.pagination.total != null) || !isFinite(t) || t < 0) throw new Error('総数がありませんでした');
  return Math.round(t);
}
/** 日ごとの記録 (直近 days 日) → { 日付: { pay, usd, payers, reg, x402, bz } } */
function agHist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    let f = {};
    try { f = pmLoadJson_('agent-' + m + '.json'); } catch (e) {}
    Object.keys(f).forEach(function (k) { if (k >= from) out[k] = f[k]; });
  });
  return out;
}
function agentData_(force) {
  AG_LAST_ERR = null;
  const prev = agCache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : AG_TTL)) return prev;
  const d = { at: now, src: AG_SRC, m: (prev && prev.m) || {}, bz: prev && prev.bz != null ? prev.bz : null, bzAt: prev ? prev.bzAt || null : null, errors: [] };
  let okN = 0;
  try { d.m = agAfg_(); okN++; } catch (e) { d.errors.push(AG_SRC); Logger.log('Agentic Finance Graph: ' + e); }
  try { d.bz = agBz_(); d.bzAt = now; okN++; } catch (e) { d.errors.push('Bazaar の登録数'); Logger.log('Bazaar: ' + e); }
  if (!okN) {
    AG_LAST_ERR = 'AIエージェント経済の数 (Agentic Finance Graph・Bazaar) を取得できませんでした';
    if (!prev) throw new Error(AG_LAST_ERR);
    prev.errors = [AG_SRC, 'Bazaar の登録数']; prev.errAt = now;
    pmWrite_('agent-latest.json', JSON.stringify(prev));
    return prev;
  }
  // 日ごとの行 (日本時間。その日の最後の値で上書き)
  const day = pmJstDay_(now), name = 'agent-' + day.slice(0, 7) + '.json';
  const row = {};
  AG_DEFS.forEach(function (x) { if (d.m[x[0]]) row[x[0]] = d.m[x[0]].v; });
  if (d.bz != null) row.bz = d.bz;
  try { const f = pmLoadJson_(name); f[day] = row; pmWrite_(name, JSON.stringify(f)); } catch (e) { Logger.log(name + ' を保存できません: ' + e); }
  // 前の日 (記録のある日のうち今日より前でいちばん新しい日) との差
  const hist = agHist_(40), pd = Object.keys(hist).filter(function (k) { return k < day; }).sort().pop();
  d.prevDay = pd || null; d.chg = {};
  if (pd) AG_KEYS.forEach(function (k) { if (row[k] != null && hist[pd][k] != null) d.chg[k] = row[k] - hist[pd][k]; });
  d.read = agRead_(d);
  pmWrite_('agent-latest.json', JSON.stringify(d));
  return d;
}
/** 差の書き方 (+2.1万件 / −3件) */
function agChg_(x, unit) { return x == null ? '' : (x >= 0 ? '+' : '−') + (unit === 'usd' ? pmMoneyJa_(Math.abs(x)) : chCnt_(Math.abs(x)) + (unit || '')); }
function agRead_(d) {
  const out = [], m = d.m || {}, c = d.chg || {}, pd = d.prevDay ? '前日から' : '';
  const ch = function (k, u) { return pd && c[k] != null ? ' (' + pd + ' ' + agChg_(c[k], u) + ')' : ''; };
  if (m.pay || m.usd) out.push('見張っている範囲のエージェントの支払いは、合計 ' + (m.pay ? chCnt_(m.pay.v) + '件' + ch('pay', '件') : '-') + '・' + (m.usd ? '約' + pmMoneyJa_(m.usd.v) + ch('usd', 'usd') : '-') + ' です');
  if (m.payers || m.reg) {
    out.push('実際に支払いをしたエージェントは ' + (m.payers ? chCnt_(m.payers.v) + ch('payers', '') : '-') + '、Base に登録されたエージェントは ' + (m.reg ? chCnt_(m.reg.v) + ch('reg', '') : '-')
      + (m.payers && m.reg && m.reg.v ? ' で、登録のうち支払いまでしたのは約 ' + chR_(m.payers.v / m.reg.v * 100, 1) + '% です' : ' です'));
  }
  if (m.x402) out.push('このうち x402 の形の支払いは ' + chCnt_(m.x402.v) + '件' + ch('x402', '件') + ' です (取りこぼしがあり得るので、少なくともこれだけある、という数です)');
  if (d.bz != null) out.push('Coinbase の x402 サービスの一覧 (Bazaar) の登録は ' + d.bz.toLocaleString() + '件' + ch('bz', '件') + ' です');
  const st = AG_DEFS.filter(function (x) { return m[x[0]] && m[x[0]].stale; }).length;
  if (st) out.push('提供元で更新が遅れている数が ' + st + 'つあります (最後に数えた値のままです)');
  return out;
}
/** 定期の取得 (SIDE_JOBS の agent)。両方落ちたら投げる (見張りに出る) */
function agentRecord_() {
  const d = agentData_(false);
  if (AG_LAST_ERR) throw new Error(AG_LAST_ERR);
  return d;
}

// ---------- (E) x402 の広がり (npm のダウンロード数・GitHub・最新の版) ----------
//  確かめた API (2026-12-16、どれもキー不要):
//   npm  GET https://api.npmjs.org/downloads/range/last-month/<パッケージ> → { start, end, package, downloads: [{ downloads, day 'YYYY-MM-DD' }] (30日・UTC の日) }
//        (scoped のパッケージはまとめて頼めないので1つずつ。数には CI・ミラーの自動の取得も入る)
//   npm  GET https://registry.npmjs.org/@x402%2Fcore → { 'dist-tags': { latest }, time: { 版: ISO } } (大きいので /latest ではなく time が要る時だけ。ここでは dist-tags と time の latest だけ使う)
//   GitHub GET https://api.github.com/repos/x402-foundation/x402 → { stargazers_count, forks_count, open_issues_count (PR も入る), pushed_at } (coinbase/x402 はこれのフォーク。
//        キーなしは IP ごとに1時間60回までで、Apps Script は Google の IP を共有するので断られることがある → その部分は前回のまま)
//   x402-foundation/x402 に GitHub の releases は無かった (2026-12-16) ので、版は npm の @x402/core で見る
const X4_PKGS = [
  // [パッケージ, 分け方, 日本語の説明, 自分のもの]
  ['@x402/core', 'core', 'x402 の中心の部品 (v2)'], ['x402', 'core', 'x402 の中心の部品 (古い v1)'],
  ['@x402/evm', 'chain', 'EVM (Base など) で払う部品'], ['@x402/svm', 'chain', 'Solana で払う部品'],
  ['@x402/fetch', 'buy', '払う側 (エージェント) の部品'], ['@x402/axios', 'buy', '払う側 (エージェント) の部品'], ['x402-fetch', 'buy', '払う側 (v1)'], ['x402-axios', 'buy', '払う側 (v1)'],
  ['@x402/express', 'sell', '売る側 (お店) の部品'], ['@x402/hono', 'sell', '売る側 (お店) の部品'], ['@x402/next', 'sell', '売る側 (お店) の部品'],
  ['x402-express', 'sell', '売る側 (v1)'], ['x402-hono', 'sell', '売る側 (v1)'], ['x402-next', 'sell', '売る側 (v1)'],
  ['@x402/mcp', 'mcp', 'AI の道具 (MCP) から払う部品'], ['@coinbase/x402', 'cb', 'Coinbase の支払い確認の部品'],
  ['x402-precheck', 'own', 'あなたの部品 (x402-precheck)', true], ['@sankaku1128/x402-precheck-mcp', 'own', 'あなたの MCP サーバー', true],
];
const X4_GROUPS = { core: '中心の部品', chain: 'チェーンごとの部品', buy: '払う側 (エージェント)', sell: '売る側 (お店)', mcp: 'MCP', cb: 'Coinbase', own: 'あなたのパッケージ' };
const X4_NPM = 'https://api.npmjs.org/downloads/range/last-month/';
const X4_REG = 'https://registry.npmjs.org/@x402%2Fcore';
const X4_GH = 'https://api.github.com/repos/x402-foundation/x402';
const X4_TTL = 715 * 60000;   // 12時間ごと (npm の数は1日1回しか変わらない)
let X4_LAST_ERR = null;
function x4Cache_() { try { return JSON.parse(pmRead_('x402eco-latest.json') || 'null'); } catch (e) { return null; } }
function x4Sum_(a) { return a.reduce(function (s, x) { return s + x; }, 0); }
/** 前の7日と比べた % (前が0なら null) */
function x4Chg_(d7, p7) { return p7 > 0 ? chR_((d7 / p7 - 1) * 100, 1) : null; }
function x4Pkg_(p) {
  const j = JSON.parse(macroFetchText_(X4_NPM + p[0].replace('/', '%2F'), { headers: { 'User-Agent': NEWS_UA } }));
  const s = ((j && Array.isArray(j.downloads) && j.downloads) || []).filter(function (x) { return x && /^\d{4}-\d{2}-\d{2}$/.test(x.day) && isFinite(Number(x.downloads)); })
    .map(function (x) { return [x.day, Math.max(0, Math.round(Number(x.downloads)))]; }).slice(-30);
  if (s.length < 7) throw new Error('日ごとの数が足りません');
  const v = s.map(function (x) { return x[1]; }), d7 = x4Sum_(v.slice(-7)), p7 = v.length >= 14 ? x4Sum_(v.slice(-14, -7)) : null;
  return { n: p[0], g: p[1], ja: p[2], own: !!p[3], d7: d7, p7: p7, chg: p7 == null ? null : x4Chg_(d7, p7), d30: x4Sum_(v), last: s[s.length - 1][0], s: s };
}
/** 日ごとの記録 (GitHub の数・最新の版) → { 日付: { stars, forks, issues, ver } } */
function x4Hist_(days) {
  const from = pmJstDay_(Date.now() - days * 86400000), out = {};
  hlMonths_(Date.now(), Math.ceil(days / 28) + 1).forEach(function (m) {
    let f = {};
    try { f = pmLoadJson_('x402eco-' + m + '.json'); } catch (e) {}
    Object.keys(f).forEach(function (k) { if (k >= from) out[k] = f[k]; });
  });
  return out;
}
function x402EcoData_(force) {
  X4_LAST_ERR = null;
  const prev = x4Cache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : X4_TTL)) return prev;
  const old = {};
  ((prev && prev.pkgs) || []).forEach(function (p) { old[p.n] = p; });
  const d = { at: now, pkgs: [], core: prev ? prev.core || null : null, gh: prev ? prev.gh || null : null, errors: [] };
  let okN = 0, firstErr = null;
  X4_PKGS.forEach(function (p) {
    try { d.pkgs.push(x4Pkg_(p)); okN++; }
    catch (e) { if (old[p[0]]) d.pkgs.push(Object.assign({}, old[p[0]], { stale: true })); d.errors.push(p[0]); if (!firstErr) firstErr = String(e && e.message || e).slice(0, 100); }
  });
  try {
    const r = JSON.parse(macroFetchText_(X4_REG, { headers: { Accept: 'application/json', 'User-Agent': NEWS_UA } }));
    const ver = r && r['dist-tags'] && r['dist-tags'].latest;
    if (!ver || !/^[\w.\-+]{1,40}$/.test(ver)) throw new Error('版がありません');
    const t = Date.parse(r.time && r.time[ver]);
    d.core = { ver: ver, at: isNaN(t) ? null : t };
    okN++;
  } catch (e) { d.errors.push('最新の版 (npm)'); Logger.log('npm の版: ' + e); }
  try {
    const res = UrlFetchApp.fetch(X4_GH, { muteHttpExceptions: true, headers: { Accept: 'application/vnd.github+json', 'User-Agent': NEWS_UA } });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    const g = JSON.parse(res.getContentText());
    const num = function (x) { const v = Number(x); return isFinite(v) && v >= 0 ? Math.round(v) : null; };
    if (num(g.stargazers_count) == null) throw new Error('スターの数がありません');
    const pt = Date.parse(g.pushed_at);
    d.gh = { repo: 'x402-foundation/x402', stars: num(g.stargazers_count), forks: num(g.forks_count), issues: num(g.open_issues_count), pushed: isNaN(pt) ? null : pt, at: now };
    okN++;
  } catch (e) { d.errors.push('GitHub'); Logger.log('GitHub: ' + e); }
  if (!okN) {
    X4_LAST_ERR = 'x402 の広がり (npm・GitHub) を取得できませんでした (' + (firstErr || '') + ')';
    if (!prev) throw new Error(X4_LAST_ERR);
    prev.errors = d.errors; prev.errAt = now;
    pmWrite_('x402eco-latest.json', JSON.stringify(prev));
    return prev;
  }
  return x4Finish_(d, now);
}
/** 日ごとの行 (GitHub と版。ダウンロード数は npm が30日分持っているので残さない)・スターの7日の増え方・読み取り・保存 */
function x4Finish_(d, now) {
  const day = pmJstDay_(now), name = 'x402eco-' + day.slice(0, 7) + '.json';
  try {
    const f = pmLoadJson_(name);
    f[day] = { stars: d.gh ? d.gh.stars : null, forks: d.gh ? d.gh.forks : null, issues: d.gh ? d.gh.issues : null, ver: d.core ? d.core.ver : null };
    pmWrite_(name, JSON.stringify(f));
  } catch (e) { Logger.log(name + ' を保存できません: ' + e); }
  if (d.gh) {   // 記録が7日より前からある時だけ
    const h = x4Hist_(40), ks = Object.keys(h).sort().filter(function (k) { return h[k].stars != null; });
    const base = ks.filter(function (k) { return k <= pmJstDay_(now - 7 * 86400000); }).pop();
    d.gh.st7 = base ? d.gh.stars - h[base].stars : null;
  }
  d.groups = x4Groups_(d.pkgs || []);
  d.read = x4Read_(d);
  pmWrite_('x402eco-latest.json', JSON.stringify(d));
  return d;
}
/** doPost pmX402Gh: GitHub はキーなしだと Apps Script (Google の IP) から断られる (2026-12-16 本番で確かめた) ので、
 *  アプリ (ブラウザ) が読んだ { gh: { stars, forks, issues, pushed (ISO) } } を受け取る。
 *  使うのはサーバーの GitHub が失敗している・数字が無い・12時間より古い時だけ。10分に1回まで (X4_GH_APP_AT)。合言葉が要る */
const X4_GH_OLD = 12 * 3600000;
function x4SaveGh_(data) {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  const g = data && data.gh;
  const num = function (x) { return typeof x === 'number' && isFinite(x) && x >= 0 && x < 1e8 && Math.round(x) === x ? x : null; };
  if (!g || typeof g !== 'object' || Array.isArray(g) || num(g.stars) == null || (g.forks != null && num(g.forks) == null) || (g.issues != null && num(g.issues) == null)
    || (g.pushed != null && (typeof g.pushed !== 'string' || g.pushed.length > 40 || isNaN(Date.parse(g.pushed))))) return { ok: false, error: '形が違います' };
  const d = x4Cache_();
  if (!d) return { ok: false, error: 'まだサーバーの記録がありません' };
  const need = (d.errors || []).indexOf('GitHub') >= 0 || !d.gh || !d.gh.at || now - d.gh.at > X4_GH_OLD;
  if (!need) return { ok: true, used: false };
  if (now - Number(props.getProperty('X4_GH_APP_AT') || 0) < BN_APP_MIN) return { ok: false, rate: true };
  props.setProperty('X4_GH_APP_AT', String(now));
  d.gh = { repo: 'x402-foundation/x402', stars: g.stars, forks: num(g.forks), issues: num(g.issues), pushed: g.pushed ? Date.parse(g.pushed) : null, at: now, src: 'app' };
  d.errors = (d.errors || []).filter(function (x) { return x !== 'GitHub'; });
  x4Finish_(d, now);
  return { ok: true, used: true, x402eco: d, hist: x4Hist_(120) };
}
/** 分け方ごとの7日の合計 (own は除く) */
function x4Groups_(pkgs) {
  const out = {};
  pkgs.forEach(function (p) {
    if (!out[p.g]) out[p.g] = { g: p.g, ja: X4_GROUPS[p.g] || p.g, d7: 0, p7: 0, n: 0, pN: 0 };
    const o = out[p.g]; o.d7 += p.d7; o.n++;
    if (p.p7 != null) { o.p7 += p.p7; o.pN++; }
  });
  Object.keys(out).forEach(function (k) { const o = out[k]; o.chg = o.pN === o.n ? x4Chg_(o.d7, o.p7) : null; });
  return out;
}
function x4Read_(d) {
  const out = [], by = {}, G = d.groups || {};
  (d.pkgs || []).forEach(function (p) { by[p.n] = p; });
  const pc = function (x) { return x == null ? '' : ' (前の7日より ' + (x >= 0 ? '+' : '−') + chR_(Math.abs(x), 1) + '%)'; };
  const v2 = by['@x402/core'], v1 = by['x402'];
  if (v2 || v1) out.push('x402 の中心の部品は、直近7日で' + (v2 ? '新しい v2 (@x402/core) が ' + chCnt_(v2.d7) + '回' + pc(v2.chg) : '') + (v2 && v1 ? '、' : '') + (v1 ? '古い v1 (x402) が ' + chCnt_(v1.d7) + '回' + pc(v1.chg) : '') + ' ダウンロードされました');
  if (G.buy || G.sell) out.push('払う側 (エージェント) の部品は合計 ' + (G.buy ? chCnt_(G.buy.d7) + '回' + pc(G.buy.chg) : '-') + '、売る側 (お店) の部品は合計 ' + (G.sell ? chCnt_(G.sell.d7) + '回' + pc(G.sell.chg) : '-') + ' です');
  const grow = (d.pkgs || []).filter(function (p) { return !p.own && p.chg != null && p.d7 >= 1000; }).sort(function (a, b) { return b.chg - a.chg; })[0];
  if (grow && grow.chg >= 10) out.push('いちばん伸びた部品は ' + grow.n + ' (' + grow.ja + ') で、前の7日より +' + chR_(grow.chg, 1) + '% です');
  if (d.core && d.core.ver) out.push('最新の版は @x402/core ' + d.core.ver + (d.core.at ? ' (' + chMd_(d.core.at) + ' 公開)' : '') + ' です');
  if (d.gh) out.push('GitHub (x402-foundation/x402) のスターは ' + d.gh.stars.toLocaleString() + (d.gh.st7 != null ? ' (7日で ' + (d.gh.st7 >= 0 ? '+' : '−') + Math.abs(d.gh.st7).toLocaleString() + ')' : '') + (d.gh.pushed ? '、最後の更新は ' + chMd_(d.gh.pushed) : '') + ' です');
  const own = (d.pkgs || []).filter(function (p) { return p.own; });
  if (own.length) out.push('あなたのパッケージは直近7日で ' + own.map(function (p) { return p.n + ' ' + p.d7.toLocaleString() + '回' + pc(p.chg); }).join('、') + ' です');
  out.push('ダウンロード数には、開発の自動テストやミラーによる自動の取得も入ります (使っている人の数ではありません)');
  return out;
}
/** 定期の取得 (SIDE_JOBS の x402eco)。全部落ちたら投げる */
function x402EcoRecord_() {
  const d = x402EcoData_(false);
  if (X4_LAST_ERR) throw new Error(X4_LAST_ERR);
  return d;
}

// ---------- まとめ・レポート ----------
/** 毎朝のまとめ「■■ オンチェーン」(ntf_().dChain)。どれも記録が無ければ null */
function pmChainSection_() {
  const bn = btcnetCache_(), cm = cmCache_(), l2 = l2Cache_(), ag = agCache_(), x4 = x4Cache_();
  if (!bn && !cm && !l2 && !ag && !x4) return null;
  const lines = [], html = [];
  const sub = function (t) { lines.push('■ ' + t); html.push(pmMailSub_(t)); };
  const row = function (x) { lines.push('・' + x); html.push(pmMailRow_(esc(x))); };
  if (bn) {
    sub('ビットコインのネットワーク (mempool.space)');
    (bn.read || []).forEach(row);
    const f = bn.fees || {}, m = bn.mempool || {}, df = bn.diff || {}, h = bn.hash || {};
    row('手数料 速い ' + (f.fast == null ? '-' : f.fast) + '・安い ' + (f.eco == null ? '-' : f.eco) + ' sat/vB ／ メモリプール ' + chCnt_(m.count) + '件・' + (m.vsizeMB == null ? '-' : m.vsizeMB) + ' MB ／ 次の難易度調整 '
      + (df.retarget ? chMd_(df.retarget) + ' ごろ ' : '') + chPct_(df.change == null ? null : df.change) + ' ／ ハッシュレート ' + (h.cur == null ? '-' : h.cur) + ' EH/s' + (bn.height ? ' ／ ブロックの高さ ' + bn.height.toLocaleString() : ''));
    if ((bn.errors || []).length) row('一部取得できませんでした: ' + bn.errors.join('、'));
  }
  if (cm && cm.assets) {
    CM_ASSETS.forEach(function (a) {
      const x = cm.assets[a] && cm.assets[a].last;
      if (!x) return;
      sub('オンチェーン指標 ' + a.toUpperCase() + ' (Coin Metrics・' + Number(x.d.slice(5, 7)) + '/' + Number(x.d.slice(8, 10)) + ' 時点)');
      ((cm.read || {})[a] || []).slice(0, 4).forEach(row);
    });
  }
  if (l2 && l2.list) {
    sub('L2 の比較 (growthepie)');
    (l2.read || []).forEach(row);
    row('アクティブアドレス (1日・7日平均): ' + l2.list.slice(0, 5).map(function (c) { return c.n + ' ' + chCnt_(c.aa) + ' (' + chPct_(c.aa7) + ')'; }).join(' ／ '));
  }
  if (ag) {
    sub('AIエージェント経済 (出典: ' + AG_SRC + '・Bazaar)');
    (ag.read || []).forEach(row);
    if ((ag.errors || []).length) row('一部取得できませんでした: ' + ag.errors.join('、'));
  }
  if (x4) {
    sub('x402 の広がり (npm のダウンロード数・GitHub)');
    (x4.read || []).forEach(row);
    if ((x4.errors || []).length) row('一部取得できませんでした: ' + x4.errors.join('、'));
  }
  const note = 'MVRV などの目安は、過去によく見られた傾向で、先のことを当てるものではありません。';
  lines.push('・' + note);
  html.push(pmMailRow_(esc(note)));
  return { text: '■■ オンチェーン (ビットコインのネットワーク・指標・L2)\n' + lines.join('\n') + '\n', html: pmMailHead_('⛓ オンチェーン (ビットコインのネットワーク・指標・L2)') + html.join('') };
}
/** AI に渡すレポートの節 (parts chain) */
function chainReportLines_(from) {
  const lines = ['## 17. オンチェーン (ビットコインのネットワーク・指標・L2)'];
  lines.push('ビットコインのネットワークは mempool.space、オンチェーン指標は Coin Metrics (community)、L2 は growthepie。sat/vB = 取引の大きさ1仮想バイトあたりの手数料。EH/s = 1秒に10^18回の計算。MVRV = 時価総額 ÷ 実現時価総額 (実現時価総額 = コインが最後に動いた時の値段で数えた合計)。目安は 1 未満 = 安い・1〜2 = ふつう・3 以上 = 過熱 (過去の傾向)。');
  const v = function (x) { return x == null ? '-' : x; };
  const bn = btcnetCache_();
  lines.push('### ビットコインのネットワーク');
  if (bn) {
    if ((bn.read || []).length) lines.push('いまの読み取り: ' + bn.read.join(' ／ '));
    const hist = btcnetHist_(400), ds = Object.keys(hist).filter(function (x) { return x >= from; }).sort();
    if (ds.length) lines.push(pmMdTable_(['日付', '手数料 速い (sat/vB)', '手数料 安い (sat/vB)', 'メモリプール (MB)', 'ハッシュレート (EH/s)', '難易度調整の進み具合 (%)'],
      ds.map(function (x) { const r = hist[x]; return [x, v(r.fast), v(r.eco), v(r.mempoolMB), v(r.hashEH), v(r.diffProg)]; })));
  } else lines.push('(まだ記録がありません)');
  const cm = cmCache_();
  lines.push('### オンチェーン指標 (BTC・ETH)');
  if (cm && cm.assets) {
    CM_ASSETS.forEach(function (a) {
      const x = cm.assets[a];
      if (!x || !x.s) return;
      if (((cm.read || {})[a] || []).length) lines.push(a.toUpperCase() + ' の読み取り: ' + cm.read[a].join(' ／ '));
      let rs = x.s.filter(function (r) { return r[0] >= from; });
      if (rs.length > 60) rs = rs.filter(function (r, i) { return (rs.length - 1 - i) % 7 === 0; });   // 長い期間は週に1行
      lines.push(pmMdTable_(['日付 (' + a.toUpperCase() + ')', '時価総額 (10億ドル)', '実現時価総額 (10億ドル)', 'MVRV', 'アクティブアドレス', '取引の数'],
        rs.map(function (r) { return [r[0], v(r[1]), r[1] != null && r[2] ? chR_(r[1] / r[2], 1) : '-', v(r[2]), v(r[3]), v(r[4])]; })));
    });
  } else lines.push('(まだ記録がありません)');
  const l2 = l2Cache_();
  lines.push('### L2 の比較 (' + (l2 && l2.date ? l2.date + ' まで' : '-') + '・1日あたりは7日平均・変化は前の7日と比べたもの)');
  if (l2 && l2.list) {
    if ((l2.read || []).length) lines.push('いまの読み取り: ' + l2.read.join(' ／ '));
    lines.push(pmMdTable_(['チェーン', 'アクティブアドレス', '7日の変化 (%)', '取引の数', '手数料 (ドル)', 'TVL (ドル)', 'ステーブルコイン (ドル)'],
      (l2.eth ? [l2.eth] : []).concat(l2.list).map(function (c) { return [c.n, v(c.aa), v(c.aa7), v(c.tx), v(c.fee), v(c.tvl), v(c.st)]; })));
  } else lines.push('(まだ記録がありません)');
  const ag = agCache_();
  lines.push('### AIエージェント経済 (出典: ' + AG_SRC + '・Coinbase の Bazaar。日ごとの最後の値)');
  lines.push('支払い = 見張っている範囲のエージェントのウォレットから、ほかのアドレスへの支払い (市場全体の推計ではない)。x402 の形 = そのうち x402 の受け取り先に届いたもの (取りこぼしがあり得る最低の数)。Bazaar = Coinbase の x402 サービスの一覧の登録数。');
  if (ag) {
    if ((ag.read || []).length) lines.push('いまの読み取り: ' + ag.read.join(' ／ '));
    const hist = agHist_(400), ds = Object.keys(hist).filter(function (x) { return x >= from; }).sort();
    if (ds.length) lines.push(pmMdTable_(['日付', '支払いの件数', '支払いの金額 (ドル)', '支払いをしたエージェント', '登録されたエージェント', 'x402 の形の支払い', 'Bazaar の登録数'],
      ds.map(function (x) { const r = hist[x]; return [x, v(r.pay), v(r.usd), v(r.payers), v(r.reg), v(r.x402), v(r.bz)]; })));
  } else lines.push('(まだ記録がありません)');
  const x4 = x4Cache_();
  lines.push('### x402 の広がり (npm のダウンロード数・GitHub の x402-foundation/x402)');
  lines.push('ダウンロード数は npm の数 (自動の取得も入る)。7日 = 直近7日の合計、前の7日との差は %。');
  if (x4) {
    if ((x4.read || []).length) lines.push('いまの読み取り: ' + x4.read.join(' ／ '));
    lines.push(pmMdTable_(['パッケージ', '説明', '直近7日', '前の7日', '変化 (%)', '30日'], (x4.pkgs || []).map(function (p) { return [p.n, p.ja, v(p.d7), v(p.p7), v(p.chg), v(p.d30)]; })));
    const hist = x4Hist_(400), ds = Object.keys(hist).filter(function (x) { return x >= from; }).sort();
    if (ds.length) lines.push(pmMdTable_(['日付', 'GitHub のスター', 'フォーク', '開いている issue・PR', '@x402/core の版'], ds.map(function (x) { const r = hist[x]; return [x, v(r.stars), v(r.forks), v(r.issues), r.ver || '-']; })));
  } else lines.push('(まだ記録がありません)');
  lines.push('');
  return lines;
}

// =====================================================================
//  ガバナンス投票 (Snapshot) と SEC の届出 (EDGAR)
//    (A) Snapshot の GraphQL (https://hub.snapshot.org/graphql・キー不要)。POST {query, variables}。提案の本文 (body) は頼まない・保存しない
//    (B) SEC EDGAR の全文検索 (efts.sec.gov) と会社ごとの届出の一覧 (data.sec.gov/submissions)。SEC は名乗り (User-Agent) を求める
// =====================================================================
const SNAP_API = 'https://hub.snapshot.org/graphql';
/** 見張るスペースの初期値。aave.eth は確かめた時 (2026-12) に空だったので aavedao.eth にした。無いスペースは取得の時に missing に分ける */
const SNAP_DEFAULT = ['aavedao.eth', 'uniswapgovernance.eth', 'arbitrumfoundation.eth', 'opcollective.eth', 'ens.eth', 'lido-snapshot.eth', 'gmx.eth',
  'balancer.eth', 'curve.eth', 'safe.eth', 'hop.eth', 'cow.eth', 'starknet.eth', 'eigenlayer.eth'];
const SNAP_RE = /^[a-z0-9.\-]{2,64}$/;
const SNAP_MAX = 30;
const SNAP_TTL = 170 * 60000;          // 3時間ごと (定期の取得 180分) より少し短く
const SNAP_RECENT_D = 14;              // 最近終わった投票は14日分
const SNAP_AI_MAX = 20;                // 1回に和訳する題の数 (Gemini 1回)
const SNAP_AI_RESERVE = 30;            // 1日の Gemini の残りがこれ以下なら和訳しない (ニュースの分を残す)
const SNAP_SENT_KEEP = 45 * 86400000;
const SNAP_MONEY = ['トークン配布', '手数料', 'トレジャリー'];
const SNAP_TAGS = [
  ['トークン配布', /\b(airdrops?|distributions?|distribute[sd]?|emissions?|incentives?|rewards?|allocations?|vesting|unlocks?)\b/i],
  ['手数料', /\b(fees?|fee[- ]switch|revenue[- ]share|protocol revenue)\b/i],
  ['トレジャリー', /\b(treasury|treasuries|grants?|buybacks?|buy[- ]backs?|burns?|budgets?|reserves?|funding)\b/i],
  ['パラメータ変更', /\b(parameters?|params?|risk|listings?|list|onboard(ing)?|upgrades?|delegates?|delegation|caps?|ltv|collateral|interest rates?|oracles?|migrat(e|ion)|deploy(ment)?s?|config(uration)?)\b/i],
];
let SNAP_LAST_ERR = null;

function snapCache_() { try { return JSON.parse(pmRead_('snap-latest.json') || 'null'); } catch (e) { return null; } }
/** 見張るスペース (Script Property SNAP_SPACES。無ければ初期値) */
function snapSpaces_() {
  let v = null;
  try { v = JSON.parse(PropertiesService.getScriptProperties().getProperty('SNAP_SPACES') || 'null'); } catch (e) {}
  return Array.isArray(v) ? v.filter(function (s) { return typeof s === 'string' && SNAP_RE.test(s); }).slice(0, SNAP_MAX) : SNAP_DEFAULT.slice();
}
/** アプリから: 形の違うものが1つでもあれば何も保存しない。重なりは1つ・30まで */
function snapSaveSpaces_(data) {
  const raw = Array.isArray(data.spaces) ? data.spaces : null;
  if (!raw) return { ok: false, error: 'スペースの一覧がありません' };
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const s = String(raw[i] == null ? '' : raw[i]).trim().toLowerCase();
    if (!SNAP_RE.test(s)) return { ok: false, error: 'スペースの名前は英小文字・数字・「.」「-」の2〜64文字です (例: aavedao.eth): ' + String(raw[i]).slice(0, 70) };
    if (out.indexOf(s) < 0) out.push(s);
  }
  if (out.length > SNAP_MAX) return { ok: false, error: '見張れるスペースは' + SNAP_MAX + 'までです' };
  PropertiesService.getScriptProperties().setProperty('SNAP_SPACES', JSON.stringify(out));
  return { ok: true, spaces: out };
}
/** GraphQL を POST で1回 (失敗・errors は投げる) */
function snapGql_(query, variables) {
  const txt = macroFetchText_(SNAP_API, { method: 'post', contentType: 'application/json', headers: { Accept: 'application/json' },
    payload: JSON.stringify({ query: query, variables: variables || {} }) });
  const j = JSON.parse(txt);
  if (!j || (j.errors && j.errors.length) || !j.data) throw new Error('Snapshot の応答がおかしいです' + (j && j.errors && j.errors[0] ? ': ' + String(j.errors[0].message).slice(0, 80) : ''));
  return j.data;
}
/** 題からの分類 (英語の言葉の決まり。当てはまらなければ「その他」) */
function snapTags_(title) {
  const t = String(title || ''), out = [];
  SNAP_TAGS.forEach(function (x) { if (x[1].test(t)) out.push(x[0]); });
  return out.length ? out : ['その他'];
}
function snapUrl_(sp, id, link) {
  if (typeof link === 'string' && /^https:\/\/(snapshot\.box|snapshot\.org|v1\.snapshot\.box)\//.test(link)) return link;
  return 'https://snapshot.box/#/s:' + encodeURIComponent(sp) + '/proposal/' + encodeURIComponent(id);
}
/** GraphQL の提案 → 小さい形 (本文は使わない) */
function snapRow_(p) {
  if (!p || typeof p.id !== 'string' || !p.space || typeof p.space.id !== 'string') return null;
  const num = function (x) { const v = Number(x); return x == null || !isFinite(v) ? 0 : v; };
  const ch = (Array.isArray(p.choices) ? p.choices : []).slice(0, 6).map(function (c) { return String(c).slice(0, 60); });
  const sc = (Array.isArray(p.scores) ? p.scores : []).slice(0, 6).map(function (x) { return Math.round(num(x) * 100) / 100; });
  return { id: p.id.slice(0, 100), sp: p.space.id, spn: String(p.space.name || p.space.id).slice(0, 60), t: String(p.title || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    ch: ch, sc: sc, tot: Math.round(num(p.scores_total) * 100) / 100, votes: num(p.votes), q: num(p.quorum), st: String(p.state || ''),
    start: num(p.start) * 1000, end: num(p.end) * 1000, url: snapUrl_(p.space.id, p.id, p.link), tags: snapTags_(p.title) };
}
/** いちばん票の多い選択肢 → { c, pct } (票が無ければ null) */
function snapLead_(r) {
  if (!r || !r.tot || !r.sc || !r.sc.length) return null;
  let b = 0;
  r.sc.forEach(function (v, i) { if (v > r.sc[b]) b = i; });
  return { c: r.ch[b] || '?', pct: Math.round(r.sc[b] / r.tot * 1000) / 10 };
}
function snapLeft_(ms) {
  const h = ms / 3600000;
  return h < 1 ? 'あと' + Math.max(1, Math.round(ms / 60000)) + '分' : h < 48 ? 'あと' + Math.round(h) + '時間' : 'あと' + Math.round(h / 24) + '日';
}
function snapPrompt_() {
  return 'あなたは DAO のガバナンス投票 (Snapshot) の提案の題を、日本語に訳す係です。専門家でない人が読みます。\n'
    + '入力は JSON 配列 [{"i":番号,"sp":"団体の名前","t":"提案の題 (英語)"}]。題しかありません。\n'
    + '出力は JSON 配列 [{"i":番号,"ja":"日本語の題 (60字以内)","sum":"何を決める投票かの一行の説明 (50字以内)"}] だけにしてください。\n'
    + 'ルール:\n'
    + '・題に書いてあることだけから書く。題に無い数字や結果を作らない。分からないところは「〜に関する提案」とする\n'
    + '・AIP-123 や [ARFC] のような番号・印は残してよい。団体名・トークン名は英字のまま\n'
    + '・投票をすすめたり、賛成・反対を書いたりしない';
}
/** 未訳の題を和訳 (1回 SNAP_AI_MAX まで・並び順 = 投票中・これから・終わったもの)。tr = snap-tr.json の中身 (書き換える) */
function snapTranslate_(rows, tr) {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('GEMINI_KEY')) return { n: 0, skip: 'nokey' };
  if (pmAiDayLeft_() <= SNAP_AI_RESERVE) return { n: 0, skip: 'budget' };
  const todo = rows.filter(function (r) { return !tr[r.id]; }).slice(0, SNAP_AI_MAX);
  if (!todo.length) return { n: 0 };
  const out = pmGemini_(snapPrompt_(), todo.map(function (r, i) { return { i: i, sp: r.spn, t: r.t }; }), 4096);
  let n = 0;
  (Array.isArray(out) ? out : []).forEach(function (o) {
    const r = todo[Number(o && o.i)];
    if (!r || !o.ja) return;
    tr[r.id] = { ja: String(o.ja).replace(/\s+/g, ' ').slice(0, 120), sum: o.sum ? String(o.sum).replace(/\s+/g, ' ').slice(0, 100) : '', t: Date.now() };
    n++;
  });
  return { n: n };
}
/** 取り直し (GraphQL 2回: スペースの確認・提案)。落ちたら前回のまま errors に名前。全部落ちて前回も無い時だけ投げる */
function snapData_(force) {
  SNAP_LAST_ERR = null;
  const prev = snapCache_(), now = Date.now();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : SNAP_TTL)) return prev;
  const ids = snapSpaces_();
  const d = { at: now, active: [], recent: [], upcoming: [], spaces: [], missing: [], errors: [], read: [] };
  let firstErr = null;
  // ① スペースの確認 (無い名前は missing へ)
  let names = null;
  try {
    const j = snapGql_('query S($ids: [String]) { spaces(first: 50, where: { id_in: $ids }) { id name } }', { ids: ids });
    names = {};
    (j.spaces || []).forEach(function (s) { if (s && typeof s.id === 'string') names[s.id] = String(s.name || s.id).slice(0, 60); });
  } catch (e) { d.errors.push('スペースの確認'); firstErr = String(e && e.message || e).slice(0, 100); Logger.log('Snapshot のスペースを確かめられません: ' + e); }
  const use = names ? ids.filter(function (s) { return names[s]; }) : ids;
  d.spaces = use.map(function (s) { return { id: s, n: names ? names[s] : s }; });
  d.missing = names ? ids.filter(function (s) { return !names[s]; }) : ((prev && prev.missing) || []);
  // ② 提案 (投票中・これから・14日以内に終わったもの)。本文 (body) は頼まない
  let rows = null;
  if (use.length) {
    try {
      const j = snapGql_('query P($sp: [String], $since: Int) { proposals(first: 200, skip: 0, where: { space_in: $sp, end_gt: $since }, orderBy: "end", orderDirection: desc) '
        + '{ id title choices start end state scores scores_total votes quorum link space { id name } } }', { sp: use, since: Math.floor((now - SNAP_RECENT_D * 86400000) / 1000) });
      rows = (j.proposals || []).map(snapRow_).filter(Boolean);
    } catch (e) { d.errors.push('投票の一覧'); if (!firstErr) firstErr = String(e && e.message || e).slice(0, 100); Logger.log('Snapshot の提案を取得できません: ' + e); }
  } else rows = [];
  if (!rows) {
    SNAP_LAST_ERR = 'Snapshot に接続できません (' + firstErr + ')';
    if (!prev) throw new Error(SNAP_LAST_ERR);
    prev.errors = d.errors; prev.errAt = now;
    pmWrite_('snap-latest.json', JSON.stringify(prev));   // at は変えない (次の回に取り直す)
    return prev;
  }
  // 和訳 (題だけ。id ごとに snap-tr.json に控える)
  let tr = {};
  try { tr = pmLoadJson_('snap-tr.json'); } catch (e) { tr = {}; }
  const order = rows.filter(function (r) { return r.st === 'active'; }).sort(function (a, b) { return a.end - b.end; }).concat(rows.filter(function (r) { return r.st === 'pending'; }), rows.filter(function (r) { return r.st !== 'active' && r.st !== 'pending'; }));
  try {
    const t = snapTranslate_(order, tr);
    if (t.n) {
      const keep = {}, cut = now - 60 * 86400000;
      Object.keys(tr).forEach(function (k) { if ((tr[k].t || now) >= cut) keep[k] = tr[k]; });
      pmWrite_('snap-tr.json', JSON.stringify(keep));
    }
    if (t.skip === 'budget') d.aiSkip = 1;
  } catch (e) { d.aiErr = String(e).slice(0, 120); Logger.log('投票の題の和訳に失敗: ' + e); }
  rows.forEach(function (r) { const x = tr[r.id]; if (x && x.ja) { r.ja = x.ja; if (x.sum) r.sum = x.sum; } });
  const recentCut = now - SNAP_RECENT_D * 86400000;
  d.active = rows.filter(function (r) { return r.st === 'active'; }).sort(function (a, b) { return a.end - b.end; });
  d.upcoming = rows.filter(function (r) { return r.st === 'pending'; }).sort(function (a, b) { return a.start - b.start; });
  d.recent = rows.filter(function (r) { return r.st === 'closed' && r.end >= recentCut; }).sort(function (a, b) { return b.end - a.end; }).slice(0, 80);
  d.read = snapRead_(d, now);
  pmWrite_('snap-latest.json', JSON.stringify(d));
  return d;
}
/** 読み取りの文 */
function snapRead_(d, now) {
  const out = [];
  const money = d.active.filter(function (r) { return r.tags.some(function (t) { return SNAP_MONEY.indexOf(t) >= 0; }); });
  out.push('見張っている ' + d.spaces.length + 'の団体で、いま投票中の提案が ' + d.active.length + '件、これから始まるものが ' + d.upcoming.length + '件あります');
  d.active.filter(function (r) { return r.end - now <= 48 * 3600000; }).slice(0, 3).forEach(function (r) {
    const l = snapLead_(r);
    out.push(r.spn + ':「' + (r.ja || r.t) + '」は' + snapLeft_(r.end - now) + 'で締め切り。' + (l ? 'いまは「' + l.c + '」が ' + l.pct + '% で多い' : 'まだ票がありません'));
  });
  if (money.length) out.push('お金に関わる提案 (トークン配布・手数料・トレジャリー) が ' + money.length + '件 投票中です');
  if ((d.missing || []).length) out.push('見つからなかったスペース: ' + d.missing.join('、') + ' (名前が変わったか、なくなった可能性があります)');
  return out;
}
function snapRecord_() {
  const d = snapData_(false);
  if (SNAP_LAST_ERR) throw new Error(SNAP_LAST_ERR);
  snapAlert_(d);
  return d;
}
/** 新しく投票が始まった提案 (お金に関わるもの。snapAll なら全部) → 1通。1件につき1回。初めての回は覚えるだけ */
function snapAlert_(d) {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  if (!d || !Array.isArray(d.active)) return 0;
  const raw = props.getProperty('SNAP_SENT');
  let seen = {};
  try { seen = JSON.parse(raw || '{}') || {}; } catch (e) {}
  const fresh = d.active.filter(function (r) { return !seen[r.id]; });
  d.active.forEach(function (r) { if (!seen[r.id]) seen[r.id] = now; });
  Object.keys(seen).forEach(function (k) { if (now - seen[k] > SNAP_SENT_KEEP) delete seen[k]; });
  props.setProperty('SNAP_SENT', JSON.stringify(seen));
  if (raw == null) return 0;   // 初めての回: 今ある投票は覚えるだけ
  const to = pmMailTo_(), NT = ntf_();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.snap) return 0;
  const hits = fresh.filter(function (r) { return NT.snapAll || r.tags.some(function (t) { return SNAP_MONEY.indexOf(t) >= 0; }); }).slice(0, 10);
  if (!hits.length) return 0;
  const line = function (r) {
    const l = snapLead_(r);
    return '・[' + r.spn + '] ' + (r.ja || r.t) + (r.ja ? '\n  原文: ' + r.t : '') + (r.sum ? '\n  ' + r.sum : '')
      + '\n  分類: ' + r.tags.join('・') + ' ／ 締め切り ' + Utilities.formatDate(new Date(r.end), 'Asia/Tokyo', 'M/d HH:mm') + ' (' + snapLeft_(r.end - now) + ')'
      + (l ? ' ／ いま「' + l.c + '」' + l.pct + '%' : '') + '\n  ' + r.url;
  };
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】ガバナンス投票: ' + hits[0].spn + ' ' + (hits[0].ja || hits[0].t).slice(0, 50) + (hits.length > 1 ? ' ほか' + (hits.length - 1) + '件' : ''),
    body: '見張っている団体で、新しい投票が始まりました (' + Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'M/d HH:mm') + ')。\n\n' + hits.map(line).join('\n\n')
      + '\n\n※ 日本語の題と説明は AI が題だけから書いたもので、間違いがあり得ます。中身は Snapshot のページで確かめてください。ポリマーケット記録アプリからの自動通知です。投票や売買はしていません。',
    htmlBody: pmMailHtml_('🗳 ガバナンス投票', hits.map(function (r) {
      const l = snapLead_(r);
      return pmMailRow_('<b>' + esc(r.ja || r.t) + '</b> <span style="color:#6b7280;font-size:12px">[' + esc(r.spn) + '] ' + esc(r.tags.join('・')) + '</span>'
        + '<div style="font-size:12px;color:#6b7280">' + esc(snapLeft_(r.end - now)) + (l ? ' ・ いま「' + esc(l.c) + '」' + l.pct + '%' : '') + ' ・ <a href="' + esc(r.url) + '">Snapshot で見る</a></div>', r.sum || (r.ja ? r.t : ''));
    }).join('')) });
  return hits.length;
}
/** 毎朝のまとめの欄 (投票中もこれからも無ければ出さない) */
function pmSnapSection_() {
  const d = snapCache_();
  if (!d || !Array.isArray(d.active) || (!d.active.length && !(d.upcoming || []).length)) return null;
  const now = Date.now(), lines = [], html = [];
  const row = function (x, sub) { lines.push('・' + x + (sub ? '\n  ' + sub : '')); html.push(pmMailRow_(esc(x), sub || '')); };
  (d.read || []).forEach(function (x) { row(x); });
  d.active.slice(0, 8).forEach(function (r) {
    const l = snapLead_(r);
    row('[' + r.spn + '] ' + (r.ja || r.t) + ' (' + snapLeft_(r.end - now) + (l ? '・「' + l.c + '」' + l.pct + '%' : '') + ')', r.url);
  });
  return { text: '■■ ガバナンス投票 (Snapshot)\n' + lines.join('\n') + '\n', html: pmMailHead_('🗳 ガバナンス投票 (Snapshot)') + html.join('') };
}
/** AI に渡すレポートの節 (parts snap) */
function snapReportLines_(from) {
  const lines = ['## 18. ガバナンス投票 (Snapshot)'];
  const d = snapCache_();
  if (!d) { lines.push('(まだ記録がありません)', ''); return lines; }
  lines.push('DAO の投票。票は投票の重み (トークンの量など) の合計。日本語の題は AI が題だけから訳したもの。');
  if ((d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  const fromT = Date.parse(from + 'T00:00:00+09:00');
  const list = d.active.concat(d.upcoming, d.recent.filter(function (r) { return r.end >= fromT; }));
  lines.push(list.length ? pmMdTable_(['団体', '題', '状態', '締め切り', '多い選択肢', '投票数', '分類'], list.map(function (r) {
    const l = snapLead_(r);
    return [r.spn, (r.ja ? r.ja + ' (' + r.t + ')' : r.t).replace(/\|/g, '/'), r.st, Utilities.formatDate(new Date(r.end), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'),
      l ? (l.c + ' ' + l.pct + '%').replace(/\|/g, '/') : '-', r.votes, r.tags.join('・')];
  })) : '(この期間の投票はありません)');
  lines.push('');
  return lines;
}

// ---------- (B) SEC の届出 (EDGAR) ----------
const SEC_EFTS = 'https://efts.sec.gov/LATEST/search-index';
const SEC_SUBS = 'https://data.sec.gov/submissions/CIK';
/** SEC は自動の取得に名乗り (User-Agent に連絡先) を求める。コードにはメールアドレスを書かないので、Script Property SEC_UA で上書きできる */
const SEC_UA_DEFAULT = 'market-notes/1.0 (personal research; contact via app owner)';
const SEC_DAYS = 30;
const SEC_TTL = 350 * 60000;           // 6時間ごと (定期の取得 360分) より少し短く
const SEC_MAX_REQ = 12;                // 1回の取得で SEC に送る数 (1秒に10回の上限よりずっと少ない)
const SEC_SLEEP = 250;
const SEC_CIK_MAX = 30;
const SEC_SENT_KEEP = 60 * 86400000;
/** ETF の申請の全文検索 (root_forms で絞る。S-1 で S-1/A も入る)。19b-4 (取引所の規則変更) は EDGAR の全文検索に無いので頼まない */
const SEC_ETF_FORMS = 'S-1,N-1A,8-A12B,424B1,424B2,424B3,424B4,424B5';
const SEC_ETF_Q = [
  { k: 'BTC', q: 'bitcoin' },
  { k: 'ETH', q: 'ether OR ethereum' },
  { k: 'SOL', q: 'solana' },
  { k: 'XRP', q: 'XRP' },
  { k: 'その他', q: 'litecoin OR dogecoin OR hyperliquid OR staking OR "digital asset" OR crypto' },
];
/** 見張る会社 (CIK は 2026-12 に EDGAR で確かめた)。Bullish は確かめられなかったので入れていない */
const SEC_CIKS_DEFAULT = [
  { c: '1679788', n: 'Coinbase (COIN)' }, { c: '1050446', n: 'Strategy (MSTR)' }, { c: '1876042', n: 'Circle (CRCL)' }, { c: '1783879', n: 'Robinhood (HOOD)' },
  { c: '1859392', n: 'Galaxy Digital (GLXY)' }, { c: '2055592', n: 'Gemini (GEMI)' }, { c: '1507605', n: 'MARA (MARA)' }, { c: '1167419', n: 'Riot Platforms (RIOT)' },
];
/** 会社の届出のうち見るもの (Form 4 などは多すぎるので見ない) */
const SEC_CO_FORMS = /^(8-K|8-K\/A|10-Q|10-Q\/A|10-K|10-K\/A|S-1|S-1\/A|424B[1-8]|SC 13[DG](\/A)?|SCHEDULE 13[DG](\/A)?)$/;
let SEC_LAST_ERR = null;

function secCache_() { try { return JSON.parse(pmRead_('sec-latest.json') || 'null'); } catch (e) { return null; } }
function secUa_() {
  const v = String(PropertiesService.getScriptProperties().getProperty('SEC_UA') || '').replace(/[\r\n]/g, ' ').trim();
  return v ? v.slice(0, 200) : SEC_UA_DEFAULT;
}
/** 403 の時の文 (名乗りの中身は出さない。あるかどうかだけ) */
function secFailMsg_() {
  return 'SEC (EDGAR) に接続できません (HTTP 403)。' + (PropertiesService.getScriptProperties().getProperty('SEC_UA')
    ? '名乗りを入れても断られています。SEC が Google のサーバーからの接続を受け付けていない可能性があります'
    : '設定の『🏛 SEC への名乗り』にメールアドレスを入れてください');
}
function secHeaders_() { return { 'User-Agent': secUa_(), Accept: 'application/json' }; }
/** 届出の種類のやさしい説明 */
function secFormJa_(form) {
  const f = String(form || '').toUpperCase();
  if (f === 'S-1') return '新規上場・ETF の申請書';
  if (f === 'S-1/A') return '申請書の修正';
  if (/^8-K/.test(f)) return '重要な出来事の報告';
  if (/^10-Q/.test(f)) return '四半期報告';
  if (/^10-K/.test(f)) return '年次報告';
  if (/^424B/.test(f)) return '募集の条件の確定 (上場直前のことが多い)';
  if (f === '8-A12B') return '取引所への上場登録 (上場がかなり近い合図)';
  if (/^19B-4/.test(f)) return '取引所の規則変更の申請 (ETF 承認の手続き)';
  if (/^(SC|SCHEDULE) 13[DG]/.test(f)) return '大株主の保有報告';
  if (/^N-1A/.test(f)) return '投資信託 (ETF) の登録届出書';
  return '';
}
function secNear_(form) { return /^(8-A12B|424B)/i.test(String(form || '')); }
/** 名前が暗号資産の ETF らしいか (S-1 の通知に使う) */
function secIsCryptoEtf_(name) {
  const n = String(name || '');
  return /\b(ETF|Trust|Fund)\b/i.test(n)
    && /\b(bitcoin|ether|ethereum|solana|xrp|litecoin|dogecoin|doge|hyperliquid|crypto|digital assets?|staked|staking|chainlink|avalanche|cardano|polkadot|sui|near|zcash|bnb|tron|aptos|injective|hbar|stellar|btc|eth|sol)\b/i.test(n);
}
function secCiks_() {
  let v = null;
  try { v = JSON.parse(PropertiesService.getScriptProperties().getProperty('SEC_CIKS') || 'null'); } catch (e) {}
  if (!Array.isArray(v)) return SEC_CIKS_DEFAULT.map(function (x) { return x.c; });
  return v.map(String).filter(function (c) { return /^\d{1,10}$/.test(c); }).slice(0, SEC_CIK_MAX);
}
function secCikName_(c) { const x = SEC_CIKS_DEFAULT.filter(function (y) { return y.c === c; })[0]; return x ? x.n : ''; }
/** アプリから: 数字だけ (先頭の0は外す)。形の違うものが1つでもあれば何も保存しない。重なりは1つ・30まで */
function secSaveCiks_(data) {
  const raw = Array.isArray(data.ciks) ? data.ciks : null;
  if (!raw) return { ok: false, error: 'CIK の一覧がありません' };
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const s = String(raw[i] == null ? '' : raw[i]).trim();
    if (!/^\d{1,10}$/.test(s) || !Number(s)) return { ok: false, error: 'CIK は数字だけ (10桁まで) です: ' + s.slice(0, 20) };
    const c = String(Number(s));
    if (out.indexOf(c) < 0) out.push(c);
  }
  if (out.length > SEC_CIK_MAX) return { ok: false, error: '見張れる会社は' + SEC_CIK_MAX + 'までです' };
  PropertiesService.getScriptProperties().setProperty('SEC_CIKS', JSON.stringify(out));
  return { ok: true, ciks: out };
}
function secIndexUrl_(cik, adsh) {
  return 'https://www.sec.gov/Archives/edgar/data/' + String(Number(cik)) + '/' + String(adsh).replace(/-/g, '') + '/' + adsh + '-index.htm';
}
function secName_(s) { return String(s || '').replace(/\s*\(CIK \d+\)\s*$/, '').replace(/\s+/g, ' ').trim().slice(0, 100); }
const secByDate_ = function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : 0; };
const SEC_ETF_PAUSE_N = 3;              // ETF の検索が3回続けて断られたら止める
const SEC_ETF_RETRY = 7 * 86400000;    // 止めている間は7日に1回だけ確かめる
const SEC_APP_STALE = 12 * 3600000;    // サーバーの会社の取得がこれより古ければ、アプリが読んだものを受け取る
const SEC_APP_EVERY = 10 * 60000;      // アプリからの受け取りは10分に1回まで
const SEC_ETF_OFF_MSG = 'ETF の検索は SEC に断られているため止めています (7日ごとに再確認)';
/** SEC に1回だけ問い合わせる。401/403 は blocked (やり直さない)。ほかの失敗は1回だけやり直す */
function secGet_(url) {
  let err;
  for (let i = 0; i < 2; i++) {
    let res;
    try { res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: secHeaders_() }); }
    catch (e) { err = new Error('通信できません'); Utilities.sleep(800); continue; }
    const code = res.getResponseCode();
    if (code === 200) {
      try { return JSON.parse(res.getContentText()); } catch (e) { const x = new Error('応答の形が違います'); x.parse = true; throw x; }
    }
    err = new Error('HTTP ' + code);
    err.code = code;
    if (code === 401 || code === 403) { err.blocked = true; throw err; }
    if (code === 404) throw err;
    Utilities.sleep(800);
  }
  throw err;
}
function secEtfOff_() {
  let v = null;
  try { v = JSON.parse(PropertiesService.getScriptProperties().getProperty('SEC_ETF_OFF') || 'null'); } catch (e) {}
  return v && typeof v === 'object' ? { n: Number(v.n) || 0, off: Number(v.off) || 0 } : { n: 0, off: 0 };
}
/** 名乗りについての案内 (403 の時の update39 の文。メールは出さない) */
function secHint_() { return secFailMsg_().replace(/^SEC \(EDGAR\) に接続できません \(HTTP 403\)。/, ''); }
/** doGet の note (断られている時のやさしい説明。見張りの失敗にはしない) */
function secNote_(d) {
  const pt = (d && d.parts) || {}, out = [];
  if (pt.etf === 'blocked') out.push(d.etfOff ? SEC_ETF_OFF_MSG + '。' : 'ETF の検索は SEC に断られました (HTTP 403)。3回続いたら止めて、7日ごとに確かめます。');
  if (pt.cos === 'blocked') out.push('会社の届出は、サーバーからは SEC に断られて読めません (HTTP 403)。アプリを開いた時に、アプリが代わりに SEC から読みます。');
  if (pt.etf === 'blocked' || pt.cos === 'blocked') out.push(secHint_());
  return out.length ? out.join(' ') : null;
}
/** 取り直し。ETF の全文検索 (5回) と会社 (残りの回数で、前に取ってから長いものから) は別々に取り、片方が落ちても他方は進める。
 *  部分ごとの状態 parts = { etf, cos }: 'ok' / 'blocked' (HTTP 401・403) / 'error' (通信・5xx・形の違い)。落ちた部分は前回のまま */
function secData_(force) {
  SEC_LAST_ERR = null;
  const prev = secCache_(), now = Date.now(), props = PropertiesService.getScriptProperties();
  if (prev && prev.at && now - prev.at < (force ? CH_FORCE_MIN : SEC_TTL)) return prev;
  const p = prev || {};
  const d = { at: now, etf: [], cos: [], coAt: Object.assign({}, p.coAt || {}), coName: Object.assign({}, p.coName || {}), ciks: [], errors: [], read: [],
    parts: { etf: 'ok', cos: 'ok' }, cosFrom: p.cosFrom || null, etfOff: null, note: null };
  const end = pmJstDay_(now), start = pmDayAdd_(end, -SEC_DAYS);
  let req = 0;
  const errs = {};
  const get = function (url) {
    if (req) Utilities.sleep(SEC_SLEEP);
    req++;
    return secGet_(url);
  };
  // ① ETF の申請 (同じ届出 (受付番号) は1つに。言葉が複数なら「BTC・ETH」)。3回続けて断られたら止め、7日に1回だけ確かめる
  const off = secEtfOff_();
  const paused = off.n >= SEC_ETF_PAUSE_N && now - off.off < SEC_ETF_RETRY;
  const etf = {};
  let etfOk = 0, etfBlocked = false, etfErr = null;
  if (!paused) {
    for (let gi = 0; gi < SEC_ETF_Q.length && !etfBlocked; gi++) {
      const g = SEC_ETF_Q[gi];
      try {
        const j = get(SEC_EFTS + '?q=' + encodeURIComponent(g.q) + '&forms=' + encodeURIComponent(SEC_ETF_FORMS) + '&dateRange=custom&startdt=' + start + '&enddt=' + end);
        const hits = j && j.hits && Array.isArray(j.hits.hits) ? j.hits.hits : null;
        if (!hits) throw new Error('全文検索の形が違います');
        hits.forEach(function (h) {
          const s = h && h._source;
          if (!s || typeof s.adsh !== 'string' || !/^\d{10}-\d{2}-\d{6}$/.test(s.adsh)) return;
          const cik = String((s.ciks || [])[0] || '').replace(/^0+/, '');
          if (!/^\d{1,10}$/.test(cik)) return;
          const x = etf[s.adsh];
          if (x) { if (x.q.split('・').indexOf(g.k) < 0) x.q += '・' + g.k; return; }
          etf[s.adsh] = { d: String(s.file_date || '').slice(0, 10), form: String(s.form || (s.root_forms || [])[0] || '').slice(0, 20), name: secName_((s.display_names || [])[0]),
            cik: cik, q: g.k, url: secIndexUrl_(cik, s.adsh), adsh: s.adsh };
        });
        etfOk++;
      } catch (e) {
        if (e && e.blocked) etfBlocked = true;   // 断られたら残りの言葉は頼まない
        else if (!etfErr) etfErr = String(e && e.message || e).slice(0, 100);
        if (d.errors.indexOf('ETF の検索') < 0) d.errors.push('ETF の検索');
        Logger.log('SEC の全文検索 (' + g.k + ') に失敗: ' + (e && e.message || e));
      }
    }
    if (etfBlocked && !etfOk) {
      d.parts.etf = 'blocked';
      const n = off.n + 1;
      props.setProperty('SEC_ETF_OFF', JSON.stringify({ n: n, off: n >= SEC_ETF_PAUSE_N ? now : 0 }));
      if (n >= SEC_ETF_PAUSE_N) d.etfOff = { since: pmJstDay_(now), next: pmJstDay_(now + SEC_ETF_RETRY) };
    } else if (!etfOk) { d.parts.etf = 'error'; errs.etf = etfErr || 'HTTP 403'; }
    else if (off.n) props.deleteProperty('SEC_ETF_OFF');
  } else {
    d.parts.etf = 'blocked';
    d.etfOff = { since: pmJstDay_(off.off), next: pmJstDay_(off.off + SEC_ETF_RETRY) };
  }
  d.etf = Object.keys(etf).map(function (k) { return etf[k]; });
  if (etfOk < SEC_ETF_Q.length) (p.etf || []).forEach(function (x) { if (!etf[x.adsh] && x.d >= start) d.etf.push(x); });   // 落ちた検索の分は前回のまま
  d.etf = d.etf.sort(secByDate_).slice(0, 150);
  // ② 見張っている会社 (残りの回数・前に取ってから長いものから)。断られたら残りの会社は頼まない
  const ciks = secCiks_();
  const byCik = {};
  (p.cos || []).forEach(function (x) { if (ciks.indexOf(x.cik) >= 0 && x.d >= start) (byCik[x.cik] = byCik[x.cik] || []).push(x); });
  const todo = ciks.slice().sort(function (a, b) { return (Number(d.coAt[a]) || 0) - (Number(d.coAt[b]) || 0); }).slice(0, Math.max(0, SEC_MAX_REQ - req));
  let coFail = 0, coOk = 0, coBlocked = false, coErr = null;
  for (let ci = 0; ci < todo.length && !coBlocked; ci++) {
    const c = todo[ci];
    try {
      const j = get(SEC_SUBS + ('0000000000' + c).slice(-10) + '.json');
      const r = j && j.filings && j.filings.recent;
      if (!r || !Array.isArray(r.accessionNumber)) throw new Error('届出の一覧の形が違います');
      const nm = (String(j.name || '').slice(0, 80) + (Array.isArray(j.tickers) && j.tickers[0] ? ' (' + String(j.tickers[0]).slice(0, 10) + ')' : '')).trim();
      if (nm) d.coName[c] = nm;
      const out = [];
      for (let i = 0; i < r.accessionNumber.length && out.length < 40; i++) {
        const dt = String((r.filingDate || [])[i] || ''), form = String((r.form || [])[i] || ''), adsh = String(r.accessionNumber[i]);
        if (dt < start || !SEC_CO_FORMS.test(form) || !/^\d{10}-\d{2}-\d{6}$/.test(adsh)) continue;
        out.push({ d: dt, form: form, name: d.coName[c] || secCikName_(c) || ('CIK ' + c), cik: c, url: secIndexUrl_(c, adsh), adsh: adsh,
          desc: String((r.primaryDocDescription || [])[i] || '').slice(0, 80) });
      }
      byCik[c] = out;
      d.coAt[c] = now; coOk++;
    } catch (e) {
      if (e && e.blocked) coBlocked = true;
      else { coFail++; if (!coErr) coErr = String(e && e.message || e).slice(0, 100); }
      Logger.log('SEC の届出の一覧 (CIK ' + c + ') に失敗: ' + (e && e.message || e));
    }
  }
  if (todo.length && !coOk) {
    d.parts.cos = coBlocked ? 'blocked' : 'error';
    if (!coBlocked) errs.cos = coErr;
  }
  if (coOk) d.cosFrom = { src: 'server', at: now };
  if (coFail || (coBlocked && coOk)) d.errors.push('会社の届出 (' + (coFail + (coBlocked ? todo.length - coOk - coFail : 0)) + '社)');
  else if (coBlocked) d.errors.push('会社の届出');
  Object.keys(d.coAt).forEach(function (c) { if (ciks.indexOf(c) < 0) delete d.coAt[c]; });
  Object.keys(d.coName).forEach(function (c) { if (ciks.indexOf(c) < 0) delete d.coName[c]; });
  d.ciks = ciks.map(function (c) { return { cik: c, n: d.coName[c] || secCikName_(c) || ('CIK ' + c) }; });
  d.cos = [].concat.apply([], ciks.map(function (c) { return byCik[c] || []; })).sort(secByDate_).slice(0, 200);
  d.req = req;
  d.note = secNote_(d);
  const ek = Object.keys(errs);
  if (ek.length) SEC_LAST_ERR = 'SEC (EDGAR) に接続できません (' + ek.map(function (k) { return (k === 'etf' ? 'ETF の検索: ' : '会社の届出: ') + errs[k]; }).join(' ／ ') + ')';
  const anyGood = d.parts.etf !== 'error' || d.parts.cos !== 'error';
  if (!anyGood) {
    if (!prev) throw new Error(SEC_LAST_ERR);
    prev.errors = d.errors; prev.errAt = now;
    pmWrite_('sec-latest.json', JSON.stringify(prev));   // at は変えない (次の回に取り直す)
    return prev;
  }
  d.read = secRead_(d, now);
  pmWrite_('sec-latest.json', JSON.stringify(d));
  return d;
}
/** アプリから: サーバーが会社の届出を読めない (断られた・12時間より古い) 時に、アプリが data.sec.gov から読んだものを受け取る。
 *  { cos: [{ cik, name, filings: [{ d, form, adsh, doc, desc }] }] } (30社 × 20件まで)。形の違うものがあれば何も保存しない。10分に1回まで */
function secSaveCos_(data) {
  const raw = data && Array.isArray(data.cos) ? data.cos : null;
  if (!raw || !raw.length) return { ok: false, error: '会社の届出がありません' };
  if (raw.length > SEC_CIK_MAX) return { ok: false, error: '会社は' + SEC_CIK_MAX + 'までです' };
  const now = Date.now(), end = pmJstDay_(now), start = pmDayAdd_(end, -SEC_DAYS), ciks = secCiks_();
  const clean = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); };
  const got = {};
  for (let i = 0; i < raw.length; i++) {
    const co = raw[i] || {};
    const cs = String(co.cik == null ? '' : co.cik).trim();
    if (!/^\d{1,10}$/.test(cs) || !Number(cs)) return { ok: false, error: 'CIK の形が違います' };
    const c = String(Number(cs));
    const fl = Array.isArray(co.filings) ? co.filings : null;
    if (!fl || fl.length > 20) return { ok: false, error: '届出は1社20件までです' };
    const rows = [];
    for (let k = 0; k < fl.length; k++) {
      const f = fl[k] || {};
      const form = String(f.form == null ? '' : f.form), dt = String(f.d == null ? '' : f.d), adsh = String(f.adsh == null ? '' : f.adsh), doc = String(f.doc == null ? '' : f.doc);
      if (form.length > 20 || !SEC_CO_FORMS.test(form)) return { ok: false, error: '見ていない種類の届出です' };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return { ok: false, error: '日付の形が違います' };
      if (!/^\d{10}-\d{2}-\d{6}$/.test(adsh)) return { ok: false, error: '受付番号の形が違います' };
      if (doc && !/^[\w.\-]{1,120}$/.test(doc)) return { ok: false, error: 'ファイル名の形が違います' };
      if (dt < start || dt > pmDayAdd_(end, 1)) continue;
      rows.push({ d: dt, form: form, adsh: adsh, doc: doc, desc: clean(f.desc, 80) });
    }
    if (ciks.indexOf(c) < 0) continue;   // 見張っていない会社は使わない
    got[c] = { name: clean(co.name, 80), rows: rows };
  }
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('SEC_APP_AT') || 0);
  if (last && now - last < SEC_APP_EVERY) return { ok: false, rate: true, error: 'さきほど受け取ったばかりです。10分ほどおいてください' };
  props.setProperty('SEC_APP_AT', String(now));
  const d = secCache_();
  const fresh = d && d.parts && d.parts.cos !== 'blocked' && d.cosFrom && d.cosFrom.src === 'server' && now - d.cosFrom.at < SEC_APP_STALE;
  if (fresh) return { ok: true, used: false, msg: 'サーバーが読んだ届出が新しいので、今回は使いませんでした' };
  const keys = Object.keys(got);
  if (!keys.length) return { ok: true, used: false, msg: '見張っている会社の届出がありませんでした' };
  const x = d || { at: now, etf: [], cos: [], coAt: {}, coName: {}, ciks: [], errors: [], read: [], parts: { etf: 'error', cos: 'blocked' } };
  x.coName = x.coName || {};
  const rows = (x.cos || []).filter(function (r) { return !got[r.cik] && ciks.indexOf(r.cik) >= 0 && r.d >= start; });
  keys.forEach(function (c) {
    const nm = got[c].name || x.coName[c] || secCikName_(c) || ('CIK ' + c);
    x.coName[c] = nm;
    got[c].rows.forEach(function (r) {
      rows.push({ d: r.d, form: r.form, name: nm, cik: c, adsh: r.adsh, desc: r.desc,
        url: r.doc ? 'https://www.sec.gov/Archives/edgar/data/' + c + '/' + r.adsh.replace(/-/g, '') + '/' + r.doc : secIndexUrl_(c, r.adsh) });
    });
  });
  x.cos = rows.sort(secByDate_).slice(0, 200);
  x.ciks = ciks.map(function (c) { return { cik: c, n: x.coName[c] || secCikName_(c) || ('CIK ' + c) }; });
  x.cosFrom = { src: 'app', at: now };
  x.read = secRead_(x, now);
  pmWrite_('sec-latest.json', JSON.stringify(x));
  try { secAlert_(x); } catch (e) { Logger.log('SEC の通知 (アプリから) に失敗: ' + e); }
  return { ok: true, used: true, n: x.cos.length };
}
function secMd_(ymd) { return Number(String(ymd).slice(5, 7)) + '/' + Number(String(ymd).slice(8, 10)); }
function secFormShort_(form) { return secFormJa_(form).replace(/ \(.*\)$/, ''); }
/** 読み取りの文 */
function secRead_(d, now) {
  const out = [], today = pmJstDay_(now), wk = pmDayAdd_(today, -7), two = pmDayAdd_(today, -14);
  const week = d.etf.filter(function (x) { return x.d >= wk; });
  const cnt = {};
  week.forEach(function (x) { x.q.split('・').forEach(function (k) { cnt[k] = (cnt[k] || 0) + 1; }); });
  const keys = SEC_ETF_Q.map(function (g) { return g.k; }).filter(function (k) { return cnt[k]; });
  out.push(week.length ? 'この1週間の暗号資産の ETF に関わる届出は ' + week.length + '件 (' + keys.map(function (k) { return k + ' ' + cnt[k] + '件'; }).join('・') + ')' : 'この1週間、暗号資産の ETF に関わる届出はありませんでした');
  d.etf.filter(function (x) { return x.d >= two && secNear_(x.form); }).slice(0, 3).forEach(function (x) {
    out.push('上場が近い合図: ' + x.name + ' が ' + x.form + ' (' + secFormShort_(x.form) + ') を出しました (' + secMd_(x.d) + ')');
  });
  const s1 = d.etf.filter(function (x) { return x.d >= wk && x.form === 'S-1' && secIsCryptoEtf_(x.name); });
  if (s1.length) out.push('新しい ETF の申請 (S-1): ' + s1.slice(0, 4).map(function (x) { return x.name; }).join('、') + (s1.length > 4 ? ' ほか' + (s1.length - 4) + '件' : ''));
  const seen = {};
  d.cos.filter(function (x) { return x.d >= two && /^(8-K|10-Q|10-K|S-1|424B)/.test(x.form); }).forEach(function (x) {
    if (seen[x.cik] || Object.keys(seen).length >= 4) return;
    seen[x.cik] = 1;
    out.push(x.name + ': ' + x.form + ' ' + secFormShort_(x.form) + ' (' + secMd_(x.d) + ')');
  });
  return out;
}
function secRecord_() {
  const d = secData_(false);
  if (SEC_LAST_ERR) throw new Error(SEC_LAST_ERR);
  secAlert_(d);
  return d;
}
/** 通知: ETF の 8-A12B・424B (上場が近い)、初めて見る暗号資産の ETF の S-1。会社の 8-K は sec8k の時だけ。1件1回。初めての回は覚えるだけ */
function secAlert_(d) {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  if (!d || !Array.isArray(d.etf)) return 0;
  const raw = props.getProperty('SEC_SENT');
  let st = {};
  try { st = JSON.parse(raw || '{}') || {}; } catch (e) {}
  const seen = st.a || {}, s1 = st.s1 || {};
  const NT = ntf_(), hits = [];
  d.etf.forEach(function (x) {
    if (seen[x.adsh]) return;
    if (secNear_(x.form)) hits.push(x);
    else if (x.form === 'S-1' && secIsCryptoEtf_(x.name) && !s1[x.cik]) hits.push(x);
  });
  if (NT.sec8k) (d.cos || []).forEach(function (x) { if (!seen[x.adsh] && /^8-K/.test(x.form)) hits.push(x); });
  d.etf.concat(d.cos || []).forEach(function (x) { if (!seen[x.adsh]) seen[x.adsh] = now; if (x.form === 'S-1' && secIsCryptoEtf_(x.name) && !s1[x.cik]) s1[x.cik] = now; });
  Object.keys(seen).forEach(function (k) { if (now - seen[k] > SEC_SENT_KEEP) delete seen[k]; });
  props.setProperty('SEC_SENT', JSON.stringify({ a: seen, s1: s1 }));
  if (raw == null) return 0;   // 初めての回: 今ある届出は覚えるだけ
  const to = pmMailTo_();
  if (!to || !pmMailOn_('PM_ALERT_ON') || !NT.sec || !hits.length) return 0;
  const list = hits.slice(0, 10);
  const why = function (x) { return secNear_(x.form) ? '上場が近い合図' : x.form === 'S-1' ? '新しい ETF の申請' : '見張っている会社'; };
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】SEC の届出: ' + list[0].name.slice(0, 50) + ' ' + list[0].form + (list.length > 1 ? ' ほか' + (list.length - 1) + '件' : ''),
    body: 'SEC (米国の証券の監督官庁) に新しい届出がありました。\n\n' + list.map(function (x) {
      return '・' + why(x) + ': ' + x.name + '\n  ' + x.form + ' = ' + secFormJa_(x.form) + ' ／ ' + x.d + (x.q ? ' ／ 言葉: ' + x.q : '') + '\n  ' + x.url;
    }).join('\n\n') + '\n\n※ 届出は手続きの書類で、承認や上場が決まったという意味ではありません。ポリマーケット記録アプリからの自動通知です。売買はしていません。',
    htmlBody: pmMailHtml_('🏛 SEC の届出', list.map(function (x) {
      return pmMailRow_('<b>' + esc(x.name) + '</b> <span style="color:#6b7280;font-size:12px">' + esc(x.form) + ' ・ ' + esc(x.d) + '</span>'
        + '<div style="font-size:12px;color:#6b7280">' + esc(why(x)) + ' ・ <a href="' + esc(x.url) + '">EDGAR で見る</a></div>', x.form + ' = ' + secFormJa_(x.form));
    }).join('')) });
  return list.length;
}
/** 毎朝のまとめの欄 */
function pmSecSection_() {
  const d = secCache_();
  if (!d || !Array.isArray(d.etf)) return null;
  const lines = [], html = [], two = pmDayAdd_(pmJstDay_(Date.now()), -2);
  const row = function (x, sub) { lines.push('・' + x + (sub ? '\n  ' + sub : '')); html.push(pmMailRow_(esc(x), sub || '')); };
  (d.read || []).forEach(function (x) { row(x); });
  d.etf.concat(d.cos || []).filter(function (x) { return x.d >= two; }).sort(secByDate_).slice(0, 8).forEach(function (x) { row(x.d + ' ' + x.name + ' — ' + x.form + ' ' + secFormJa_(x.form), x.url); });
  return { text: '■■ SEC の届出\n' + lines.join('\n') + '\n', html: pmMailHead_('🏛 SEC の届出') + html.join('') };
}
/** AI に渡すレポートの節 (parts sec) */
function secReportLines_(from) {
  const lines = ['## 19. SEC の届出 (EDGAR)'];
  const d = secCache_();
  if (!d) { lines.push('(まだ記録がありません)', ''); return lines; }
  lines.push('暗号資産の ETF に関わる届出 (全文検索で言葉が合ったもの・直近30日) と、見張っている会社の届出。S-1 = 申請書、8-A12B = 取引所への上場登録、424B = 募集の条件の確定、8-K = 重要な出来事の報告。19b-4 は EDGAR の全文検索に無いので入っていない。');
  if ((d.read || []).length) lines.push('いまの読み取り: ' + d.read.join(' ／ '));
  const t = function (list) { return pmMdTable_(['日付', '届出', '意味', '出した人', '言葉'], list.map(function (x) { return [x.d, x.form, secFormJa_(x.form), x.name.replace(/\|/g, '/'), x.q || '-']; })); };
  const e = d.etf.filter(function (x) { return x.d >= from; }), c = (d.cos || []).filter(function (x) { return x.d >= from; });
  lines.push('### ETF の申請', e.length ? t(e.slice(0, 60)) : '(この期間はありません)');
  lines.push('### 見張っている会社', c.length ? t(c.slice(0, 60)) : '(この期間はありません)');
  lines.push('');
  return lines;
}

// =====================================================================
//  記録の見張り — それぞれの記録が最後にいつ動いたかを控え、止まっていたら知らせる
//    HB_<名前> = 最後に成功した時刻 / HBE_<名前> = 最後の失敗 (時刻 + 理由)。成功したら失敗は消す
// =====================================================================

const HEALTH_JOBS = [
  { k: 'record',   n: 'Polymarket の確率・出来高',        every: '1時間ごと', max: 3 },
  { k: 'fed',      n: 'Kalshi との比較',                  every: '1時間ごと', max: 3 },
  { k: 'hl',       n: 'Hyperliquid の建玉・ファンディング', every: '1時間ごと', max: 3 },
  { k: 'macro',    n: 'マクロ指標の更新',                  every: '1時間ごと', max: 3 },
  { k: 'opt',      n: 'オプション市場 (Deribit)',           every: '1時間ごと', max: 3 },
  { k: 'news',     n: 'ニュースと公式発表',                 every: '1時間ごと', max: 3 },
  { k: 'us',       n: '米国のお金の流れ (財務省・NY連銀)',  every: '1時間ごと', max: 6 },
  { k: 'llama2',   n: 'ハッキング・ペッグ・DEX (DefiLlama)', every: '1時間ごと', max: 6 },
  { k: 'hl2',      n: 'Hyperliquid の金庫・大口・買い戻し', every: '1時間ごと', max: 6 },
  { k: 'cg',       n: '暗号資産の市場全体 (CoinGecko)',   every: '1時間ごと', max: 6 },
  { k: 'okx',      n: '取引所の先物 (OKX)',               every: '1時間ごと', max: 6 },
  { k: 'cmp2',     n: 'Kalshi との比較 (物価・年内の値段)', every: '1時間ごと', max: 6 },
  { k: 'cot',      n: 'CME の建玉 (CFTC 週報)',            every: '12時間ごと (発表は毎週金曜)', max: 8 * 24 },
  { k: 'btcnet',   n: 'ビットコインのネットワーク (mempool.space)', every: '1時間ごと', max: 6 },
  { k: 'cm',       n: 'オンチェーン指標 (Coin Metrics)',    every: '6時間ごと', max: 24 },
  { k: 'l2',       n: 'L2 の比較 (growthepie)',             every: '6時間ごと', max: 24 },
  { k: 'snap',     n: 'ガバナンス投票 (Snapshot)',          every: '3時間ごと', max: 12 },
  { k: 'sec',      n: 'SEC の届出 (EDGAR)',                 every: '6時間ごと', max: 24 },
  { k: 'agent',    n: 'AIエージェント経済 (x402)',          every: '3時間ごと', max: 12 },
  { k: 'x402eco',  n: 'x402 の広がり (npm・GitHub)',        every: '12時間ごと', max: 36 },
  { k: 'resolve',  n: '決着の取り込み',                    every: '毎日5時',   max: 30 },
  { k: 'daily',    n: '日ごとの要約',                      every: '毎日5時',   max: 30 },
  { k: 'macrolog', n: 'マクロの日誌 (天気図)',             every: '毎日5時',   max: 30 },
  { k: 'llama',    n: 'お金の流れ (TVL・先物 DEX)',        every: '毎日5時',   max: 30 },
  { k: 'alert',    n: '急変の確認 (通知)',                 every: '10分おき',  max: 1, mail: 'PM_ALERT_ON' },
  { k: 'digest',   n: '毎朝のまとめメール',                every: '毎日8時',   max: 30, mail: 'PM_DIGEST_ON' },
  { k: 'weekly',   n: '週1回の AI 総まとめ',               every: '毎週日曜8時', max: 8 * 24, mail: 'PM_WEEKLY_ON' },
];
const HEALTH_TRIGGERS = ['pmRecord', 'pmResolve', 'pmAlert', 'pmDigest'];

/** 定期の取得 (every = 分)。pmRecord が6分の制限に近づかないように、pmAlert (10分おき) の最後に1回1つずつ動かす
 *  (7つで1時間に回りきらないので、1つ目が60秒未満で終わったら、10分以上遅れているものをもう1つだけ: pmAlert の SIDE_SECOND_MS)。
 *  新しい定期の取得はここに足す (pmRecord には足さない)。HEALTH_JOBS にも足す */
const SIDE_JOBS = [
  { k: 'opt',    fn: optRecord_,        every: 60 },
  { k: 'news',   fn: newsRecord_,       every: 60 },
  { k: 'us',     fn: usRecord_,         every: 60 },
  { k: 'llama2', fn: llamaMoreRecord_,  every: 60 },
  { k: 'hl2',    fn: hl2Record_,        every: 60 },
  { k: 'cg',     fn: cgRecord_,         every: 60 },    // 中で部分ごとの予定を見る (1回に CoinGecko 2つまで)
  { k: 'okx',    fn: okxRecord_,        every: 60 },
  { k: 'cmp2',   fn: cmp2Record_,       every: 60 },    // Kalshi との比較 (FOMC 以外。Kalshi 5回 + Polymarket 3回)
  { k: 'cot',    fn: cotRecord_,        every: 720 },   // CME の建玉 (CFTC の週報。1回に1つ)
  { k: 'btcnet', fn: btcnetRecord_,     every: 60 },    // ビットコインのネットワーク (mempool.space 5回。手数料の通知)
  { k: 'cm',     fn: cmRecord_,         every: 360 },   // オンチェーン指標 (Coin Metrics。日ごとの数字なので6時間)
  { k: 'l2',     fn: l2Record_,         every: 360 },   // L2 の比較 (growthepie。大きいファイル1つ・6時間)
  { k: 'snap',   fn: snapRecord_,       every: 180 },   // ガバナンス投票 (Snapshot の GraphQL 2回・題の和訳は Gemini 1回まで)
  { k: 'sec',    fn: secRecord_,        every: 360 },   // SEC の届出 (EDGAR 12回まで・あいだ0.25秒)
  { k: 'agent',  fn: agentRecord_,      every: 180 },   // AIエージェント経済 (Agentic Finance Graph 1回・Bazaar 1回)
  { k: 'x402eco', fn: x402EcoRecord_,   every: 720 },   // x402 の広がり (npm 18回・npm の版1回・GitHub 1回)
];
const SIDE_SLACK = 60000;   // 1分早くても動かす (トリガーの時刻のずれ)
const SIDE_SECOND_MS = 60000;   // pmAlert の始まりからこれより短ければ、遅れている取得をもう1つ動かす
const SIDE_LATE = 10 * 60000;   // 2つ目に動かすのは、予定 (every) より10分以上遅れているものだけ
/** 時間になったもののうち一番待っているもの (まだ一度も動いていないものは並び順) を1つだけ動かす。動かした名前 (無ければ null) を返す。
 *  始める前に SIDE_LAST に時刻を控えるので、落ちたり時間切れになったりしても10分ごとに取り直し続けることはない */
function pmSideJobs_(lateOnly) {
  const p = PropertiesService.getScriptProperties();
  let last = {};
  try { last = JSON.parse(p.getProperty('SIDE_LAST') || '{}') || {}; } catch (e) {}
  const now = Date.now(), at = function (j) { return Number(last[j.k]) || 0; };
  let pick = null;
  SIDE_JOBS.forEach(function (j) {
    if (at(j) && now - at(j) < j.every * 60000 - SIDE_SLACK) return;
    if (lateOnly && (!at(j) || now - at(j) < j.every * 60000 + SIDE_LATE - SIDE_SLACK)) return;
    if (!pick || at(j) < at(pick)) pick = j;
  });
  if (!pick) return null;
  const keep = {};
  SIDE_JOBS.forEach(function (j) { if (last[j.k]) keep[j.k] = last[j.k]; });
  keep[pick.k] = now;
  p.setProperty('SIDE_LAST', JSON.stringify(keep));
  const own = !PM_RUN_T0;
  if (own) PM_RUN_T0 = now;
  try { hbRun_(pick.k, pick.fn); }
  finally { if (own) PM_RUN_T0 = 0; }
  return pick.k;
}
const HEALTH_MAIL_EVERY = 24 * 3600000;

function hbOk_(k) {
  const p = PropertiesService.getScriptProperties();
  p.setProperty('HB_' + k, new Date().toISOString());
  if (p.getProperty('HBE_' + k)) p.deleteProperty('HBE_' + k);
}
function hbErr_(k, e) { PropertiesService.getScriptProperties().setProperty('HBE_' + k, new Date().toISOString() + ' ' + String(e).slice(0, 200)); }
function hbRun_(k, fn) {
  try { fn(); hbOk_(k); }
  catch (e) { hbErr_(k, e); Logger.log(k + ' に失敗: ' + e); }
}
/** 記録ごとの状態: ok (動いている) / stale (止まっている) / error (直近が失敗) / never (まだ一度も) / off (通知をオフにしている) */
function pmHealth_() {
  const p = PropertiesService.getScriptProperties();
  const now = Date.now();
  let since = Number(p.getProperty('HB_SINCE') || 0);
  if (!since) { since = now; p.setProperty('HB_SINCE', String(now)); }
  const mailTo = pmMailTo_();
  const jobs = HEALTH_JOBS.map(function (j) {
    let jobSince = since;
    const t = p.getProperty('HB_' + j.k), err = p.getProperty('HBE_' + j.k);
    let st;
    if (j.mail && (!mailTo || !pmMailOn_(j.mail))) st = 'off';
    else if (err && (!t || err.slice(0, 24) > t)) st = 'error';
    else if (!t) {
      // まだ1回も動いていない記録は、その記録を見張り始めた時刻から数える (あとから足した記録が、足した直後に「止まっている」と出ないように)
      let s0 = Number(p.getProperty('HBS_' + j.k) || 0);
      if (!s0) { s0 = now; p.setProperty('HBS_' + j.k, String(now)); }
      jobSince = Math.max(since, s0);
      st = now - jobSince > j.max * 3600000 ? 'stale' : 'never';
    }
    else st = now - Date.parse(t) > j.max * 3600000 ? 'stale' : 'ok';
    // late = 決まった間隔を過ぎても成功していない (1回だけの失敗ではメールしないための印)
    const late = (st === 'stale') || (st === 'error' && now - (t ? Date.parse(t) : jobSince) > j.max * 3600000);
    return { k: j.k, n: j.n, every: j.every, t: t || null, st: st, err: st === 'error' ? err.slice(25) : null, late: late };
  });
  let have = [];
  try { have = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }); } catch (e) {}
  const missing = HEALTH_TRIGGERS.filter(function (f) { return have.indexOf(f) < 0; });
  const bad = jobs.filter(function (j) { return j.st === 'stale' || j.st === 'error'; });
  return { at: now, jobs: jobs, missing: missing, bad: bad.length, ok: !bad.length && !missing.length };
}
function pmHealthText_(h) {
  const lines = h.jobs.filter(function (j) { return j.st === 'stale' || j.st === 'error'; }).map(function (j) {
    return '・' + j.n + ' (' + j.every + '): ' + (j.st === 'error' ? '失敗しています — ' + j.err : '止まっています')
      + (j.t ? ' ／ 最後に動いたのは ' + Utilities.formatDate(new Date(j.t), 'Asia/Tokyo', 'M/d HH:mm') : ' ／ まだ一度も動いていません');
  });
  if (h.missing.length) lines.push('・自動で動かす設定 (トリガー) がありません: ' + h.missing.join(', ') + ' → Apps Script で setup を実行してください');
  return lines;
}
/** 毎朝のまとめに入れる1行 (問題がある時だけ) */
function pmHealthLine_() {
  try { const h = pmHealth_(); return h.ok ? '\n・記録はすべて動いています' : '\n・⚠ 止まっている記録があります:\n' + pmHealthText_(h).join('\n'); }
  catch (e) { return ''; }
}
/** 止まっている記録があればメールで知らせる (24時間に1回まで) */
function pmHealthMail_() {
  const p = PropertiesService.getScriptProperties();
  const to = pmMailTo_();
  if (!to || !ntf_().health) return;
  const h = pmHealth_();
  const late = h.jobs.filter(function (j) { return j.late; }).length;   // トリガーが無い時はそもそもここが動かないので、アプリの画面で知らせる
  if (!late) { if (h.ok && p.getProperty('HEALTH_MAILED')) p.deleteProperty('HEALTH_MAILED'); return; }
  const last = Number(p.getProperty('HEALTH_MAILED') || 0);
  if (Date.now() - last < HEALTH_MAIL_EVERY) return;
  MailApp.sendEmail({ to: to, subject: '【ポリマーケット】⚠ 記録が止まっています (' + (h.bad + (h.missing.length ? 1 : 0)) + '件)',
    body: '自動の記録に問題があります。記録は貯め続けることに価値があるので、早めに確かめてください。\n\n' + pmHealthText_(h).join('\n')
      + '\n\n確かめ方: アプリの「設定」→「状況を確認」で、それぞれの記録の状態が見られます。\n1〜2時間たっても直らない時は、Apps Script の画面で setup を実行してみてください。' });
  p.setProperty('HEALTH_MAILED', String(Date.now()));
}

// =====================================================================
//  通知の条件 (アプリの設定で変えられる)。Script Properties の PM_NOTIFY に、初期値と違うものだけ保存
//    単位は画面と同じ: pt・%・倍・ドル・時間
// =====================================================================

/** [初期値, 最小, 最大] (true/false はオン・オフ) */
const NTF_SPEC = {
  pm: [true], h1: [10, 1, 50], d1: [15, 1, 80], wh1: [5, 1, 50], volx: [3, 1.5, 50], minvol: [10000, 0, 10000000], cool: [6, 1, 72],
  kalshi: [true], gap: [5, 1, 50],
  hl: [true], oi: [20, 5, 200], fhi: [0.05, 0.005, 1], flo: [-0.03, -1, -0.005],
  opt: [true], dvol: [8, 2, 50],   // オプション: DVOL が24時間でこれだけ動いたら知らせる
  news: [true], newsMin: [3, 2, 3],   // ニュース: AI の重要度がこれ以上なら知らせる
  raise: [true], raiseMin: [30, 5, 1000],   // 資金調達 (ニュースから): 百万ドル以上 (金額が無い時は有名な VC が主導したもの)
  us: [true], srf: [5, 1, 200], tga: [50, 10, 500],   // 米国のお金の流れ: SRF の利用額・TGA の1営業日の増減 (どちらも10億ドル単位)
  hack: [true], hackMin: [20, 1, 1000], peg: [true], pegPct: [1, 0.3, 10],   // DefiLlama: ハッキング被害 (百万ドル以上)・ステーブルコインの1ドルからのずれ (%)
  hlw: [true], hlwMin: [1, 0.1, 100],   // Hyperliquid: 見張っているアドレスのポジションの変化 (百万ドル以上)
  health: [true],
  dHl2: [true],   // 毎朝のまとめ: Hyperliquid の金庫・大口・買い戻し
  okx: [true], liqMin: [100, 10, 5000],   // 取引所の先物 (OKX): 片方の清算 (百万ドル以上)
  btcfee: [true], feeHi: [50, 5, 1000],   // ビットコインの送金手数料 (速い) がこれ以上 (sat/vB)。12時間に1回
  snap: [true], snapAll: [false], dSnap: [true],   // ガバナンス投票: 新しく始まったお金に関わる投票 (snapAll = 全部) を知らせる・毎朝のまとめ
  sec: [true], sec8k: [false], dSec: [true],   // SEC の届出: ETF の 8-A12B・424B・初めての S-1 (sec8k = 見張っている会社の 8-K も)・毎朝のまとめ
  dChain: [true],   // 毎朝のまとめ: オンチェーン (ビットコインのネットワーク・指標・L2)
  dOkx: [true], dCg: [true], dCot: [true],   // dCot: 毎朝のまとめに CME の建玉 (CFTC 週報。新しい週報の後の最初の1回だけ)   // 毎朝のまとめ: 取引所の先物 (OKX)・暗号資産の市場全体 (CoinGecko)
  dMacro: [true], dFlow: [true], dOpt: [true], dNews: [true], dFund: [true], dUs: [true], dDeals: [true],   // 毎朝のまとめに入れる欄 (マクロ指標の一覧 / お金の流れ)
};
function ntfDefaults_() { const o = {}; Object.keys(NTF_SPEC).forEach(function (k) { o[k] = NTF_SPEC[k][0]; }); return o; }
function ntf_() {
  const o = ntfDefaults_();
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('PM_NOTIFY') || '{}') || {}; } catch (e) {}
  Object.keys(NTF_SPEC).forEach(function (k) { if (saved[k] != null && typeof saved[k] === typeof o[k]) o[k] = saved[k]; });
  return o;
}
/** 送られてきた値を範囲に収めて保存する (知らない項目・数でないものは無視) */
function ntfSave_(input) {
  const cur = ntf_(), def = ntfDefaults_(), out = {};
  Object.keys(NTF_SPEC).forEach(function (k) {
    const sp = NTF_SPEC[k];
    let v = input[k] != null ? input[k] : cur[k];
    if (typeof sp[0] === 'boolean') v = !!v;
    else { v = Number(v); if (isNaN(v)) v = cur[k]; v = Math.max(sp[1], Math.min(sp[2], v)); }
    if (v !== def[k]) out[k] = v;
  });
  PropertiesService.getScriptProperties().setProperty('PM_NOTIFY', JSON.stringify(out));
}
