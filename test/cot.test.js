'use strict';
/* CME のビットコイン・イーサ先物の建玉 (CFTC の週報「Traders in Financial Futures」先物だけ)。偽物は test/helpers/cot.js (2026-11 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { cotFetch } = require('./helpers/cot');

const H = 3600000, M = 60000;
const J = x => JSON.parse(JSON.stringify(x));
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || '2026-11-30T10:00:00+09:00');
  const cot = cotFetch(clock);
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const fetch = url => {
    const r = cot(url); if (r) return r;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) return ok([]);
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, st: cot.st };
}
const digest = gas => { gas.ctx.pmDigest(); return gas.mails.filter(m => /のまとめ/.test(m.subject)).pop(); };

test('集計: 標準 (5 BTC・50 ETH) とマイクロ (0.1) を BTC・ETH の量に直して足す。Coinbase の契約は使わない。26週だけ残す', () => {
  const { gas, st } = world();
  const d = J(gas.ctx.cotData_(false));
  assert.equal(st.calls.length, 1, '1回の取得で全部');
  assert.match(decodeURIComponent(st.calls[0].url), /cftc_contract_market_code in\('133741','133742','146021','146022'\)/);
  assert.match(decodeURIComponent(st.calls[0].url), /\$order=report_date_as_yyyy_mm_dd DESC/);
  assert.equal(d.rep, '2026-11-17');
  const b = d.groups.BTC, w = b.weeks[b.weeks.length - 1];
  assert.equal(b.weeks.length, 26);
  assert.equal(b.weeks[0].d, '2026-05-26', '28週あるうち新しい26週');
  assert.equal(w.n, 2, '標準とマイクロの2つ (Coinbase の NANO は数えない)');
  // 建玉: 19,257枚 × 5 + 32,913枚 × 0.1 = 96,285 + 3,291.3
  assert.equal(w.oi, 99576.3);
  assert.deepEqual(w.am, [3901 * 5 + 2339 * 0.1, 1616 * 5 + 41 * 0.1].map(x => Math.round(x * 10) / 10));
  // 差し引き (買い − 売り): 資産運用会社 (3,901 − 1,616) × 5 + (2,339 − 41) × 0.1 = 11,425 + 229.8
  assert.equal(b.last.net.am, 11654.8);
  // ヘッジファンドなど (6,264 − 7,475) × 5 + (12,471 − 26,378) × 0.1 = −6,055 − 1,390.7
  assert.equal(b.last.net.lev, -7445.7);
  // 銀行など (5,008 − 5,511) × 5 + (4,389 − 486) × 0.1 = −2,515 + 390.3
  assert.equal(b.last.net.dlr, -2124.7);
  // ETH: 資産運用会社 (1,056 − 2,949) × 50 + (1,133 − 5,242) × 0.1 = −94,650 − 410.9
  assert.equal(d.groups.ETH.last.net.am, -95060.9);
  assert.equal(d.groups.ETH.last.oi, 27443 * 50 + 7152.3);
});

test('先週からの変化・26週の幅の中の位置・いちばん大きい/小さい・建玉の4週の変化', () => {
  const { gas } = world();
  const o = J(gas.ctx.cotData_(false)).groups.BTC.last;
  // 先週 (11/10): 資産運用会社 (3,949 − 1,993) × 5 + 229.8 = 10,009.8 → +1,645
  assert.equal(o.prev, '2026-11-10');
  assert.equal(o.chg.am, 1645);
  // ヘッジファンドなど 先週 (6,339 − 7,582) × 5 − 1,390.7 = −7,605.7 → +160 (売り越しが160減った)
  assert.equal(o.chg.lev, 160);
  assert.equal(o.rng.am.ext, 'max', '資産運用会社の買い越しは26週でいちばん大きい');
  assert.equal(o.rng.am.pos, 1);
  assert.equal(o.rng.lev.ext, null);
  assert.equal(o.rng.am.n, 26);
  assert.ok(o.oiChg4 > 0 && o.oiChg4 < 5, '4週間前より少し増えた: ' + o.oiChg4);
  assert.equal(o.usd, null, '値段の記録が無ければドルは出さない');
});

test('読み取り: 誰が何を持っているか (やさしい日本語)・ベーシス取引の断り・26週の端・建玉の動き。売買のすすめは書かない', () => {
  const { gas } = world();
  const r = J(gas.ctx.cotData_(false)).read.BTC;
  assert.equal(r[0], '資産運用会社 (ETF など長く持つ人たち)は買い越し 1.2万 BTC (先週から +1,645 BTC)');
  assert.equal(r[1], 'ヘッジファンドなど (レバレッジをかける人たち)は売り越し 7,446 BTC (先週から −160 BTC): 多くは ETF を買って先物を売る『価格差取り (ベーシス取引)』と言われ、値下がりへの賭けとは限りません');
  assert.equal(r[2], '銀行など (取引の仲立ちをする人たち)は売り越し 2,125 BTC (先週は買い越し 465 BTC)', '向きが変わった時は先週の向き');
  assert.ok(r.includes('資産運用会社の買い越しは、この半年 (26週) でいちばん大きくなりました'));
  assert.ok(r.some(x => /^ヘッジファンドなどの売り越しの大きさは、この半年 \(26週\) の幅の中で \d+% の位置です/.test(x)));
  assert.ok(r.some(x => /^建玉 \(まだ決済されていない先物の合計\) は 10万 BTC で、4週間前より \+\d/.test(x)));
  assert.ok(!r.join('').match(/買うべき|売るべき|おすすめ/));
});

test('ドル: Hyperliquid の記録 (水曜6時ごろ) の値段 × 量。一度求めた週の値段は次から使い回す', () => {
  const { gas, clock, st } = world();
  gas.ctx.pmWrite_('hl-2026-11.json', JSON.stringify({ '2026-11-18T05:00': { BTC: [1, 0, 89000] }, '2026-11-18T06:00': { BTC: [1, 0, 90000], ETH: [1, 0, 3000] }, '2026-11-11T06:00': { BTC: [1, 0, 100000] } }));
  let d = J(gas.ctx.cotData_(false));
  const o = d.groups.BTC.last;
  assert.equal(o.px, 90000, '11/17 (火) の週 → 11/18 6時');
  assert.equal(o.usd.am, Math.round(11654.8 * 90000));
  assert.equal(o.usd.oi, Math.round(99576.3 * 90000));
  assert.equal(d.groups.BTC.weeks[d.groups.BTC.weeks.length - 2].px, 100000);
  assert.equal(d.groups.ETH.last.px, 3000);
  assert.match(d.read.BTC.find(x => /^建玉/.test(x)), /\(約.*ドル\)/);
  // 記録が消えても、前回求めた値段を使う
  gas.ctx.pmWrite_('hl-2026-11.json', '{}');
  clock.tick(13 * H);
  d = J(gas.ctx.cotData_(false));
  assert.equal(st.calls.length, 2);
  assert.equal(d.groups.BTC.last.px, 90000);
});

test('取りに行く間隔: 12時間より新しければ取りに行かない (doGet の force=1 でも10分以内は同じ)。定期の取得 cot は12時間ごと', () => {
  const { gas, clock, st } = world();
  gas.ctx.cotRecord_();
  clock.tick(11 * H); gas.ctx.cotRecord_();
  assert.equal(st.calls.length, 1, '11時間後は取りに行かない');
  let r = gas.get({ action: 'cot' });
  assert.equal(r.ok, true);
  assert.equal(st.calls.length, 1, 'doGet も記録を返すだけ');
  r = gas.get({ action: 'cot', force: '1' });
  assert.equal(st.calls.length, 2, 'force=1 なら (10分より古いので) 取り直す');
  clock.tick(5 * M);
  gas.get({ action: 'cot', force: '1' });
  assert.equal(st.calls.length, 2, '10分以内は取り直さない');
  clock.tick(12 * H); gas.ctx.cotRecord_();
  assert.equal(st.calls.length, 3, '12時間たったら取り直す');
  // 定期の取得: ほかが動いたばかりで cot だけ11時間前 → 動かない。12時間前 → 動く
  const others = ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'btcnet', 'cm', 'l2', 'snap', 'sec', 'agent', 'x402eco'];
  const put = ago => gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.assign(Object.fromEntries(others.map(k => [k, clock.now])), { cot: clock.now - ago })));
  put(11 * H);
  assert.equal(gas.ctx.pmSideJobs_(), null);
  put(12 * H);
  assert.equal(gas.ctx.pmSideJobs_(), 'cot');
  const h = gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'cot');
  assert.deepEqual([h.n, h.every, h.st], ['CME の建玉 (CFTC 週報)', '12時間ごと (発表は毎週金曜)', 'ok']);
});

test('失敗: 前回の値を残して errors に理由 (見張りは error)。前回も無ければ doGet は ok:false', () => {
  const { gas, clock, st } = world();
  gas.ctx.cotRecord_();
  clock.tick(13 * H);
  st.down = true;
  assert.throws(() => gas.ctx.cotRecord_(), /CFTC の週報を取得できませんでした: CFTC 503/);
  const c = JSON.parse(gas.drive.folderFiles('ポリマーケット記録').find(f => f.name === 'cot-latest.json').content);
  assert.equal(c.rep, '2026-11-17', '前回の値は残る');
  assert.deepEqual(c.errors, ['CFTC の週報を取得できませんでした: CFTC 503']);
  gas.ctx.hbRun_('cot', gas.ctx.cotRecord_);
  assert.equal(gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'cot').st, 'error');
  const r = gas.get({ action: 'cot' });
  assert.equal(r.ok, true);
  assert.match(r.error, /CFTC 503/);
  assert.equal(r.cot.groups.BTC.last.net.am, 11654.8);
  // 直れば errors は消える
  st.down = false;
  gas.ctx.cotRecord_();
  assert.deepEqual(J(gas.ctx.cotCache_().errors), []);
  // 前回も無い
  const z = world();
  z.st.code = 500;
  const r2 = z.gas.get({ action: 'cot' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /CFTC の週報を取得できませんでした: 500/);
});

test('新しい週報: 26週でいちばん大きな売り越しを読み取りに出す', () => {
  const { gas, clock, st } = world();
  gas.ctx.cotRecord_();
  const d2 = st.addWeek({ btc: { lev: [6000, 9500] } });
  assert.equal(d2, '2026-11-24');
  clock.tick(13 * H);
  const d = J(gas.ctx.cotRecord_());
  assert.equal(d.rep, '2026-11-24');
  const o = d.groups.BTC.last;
  // (6,000 − 9,500) × 5 − 1,390.7 = −18,890.7 → 先週から −11,445
  assert.equal(o.net.lev, -18890.7);
  assert.equal(o.chg.lev, -11445);
  assert.equal(o.rng.lev.ext, 'min');
  assert.ok(d.read.BTC.includes('ヘッジファンドなどの売り越しは、この半年 (26週) でいちばん大きくなりました'));
  assert.match(d.read.BTC[1], /売り越し 1\.9万 BTC \(先週から \+1\.1万 BTC\)/, '売り越しが増えた = +');
  assert.equal(d.groups.BTC.weeks.length, 26);
});

test('毎朝のまとめ: 新しい週報の後の最初の1回だけ「■■ CME の建玉 (CFTC 週報)」を全部。次からは1行。オフ (dCot) なら出さない', () => {
  const { gas, clock, st } = world();
  gas.ctx.cotRecord_();
  let m = digest(gas);
  assert.match(m.body, /■■ CME の建玉 \(CFTC 週報\)\n■ ビットコイン \(11\/17 時点\)\n・資産運用会社 \(ETF など長く持つ人たち\)は買い越し 1\.2万 BTC/);
  assert.match(m.body, /■ イーサ \(11\/17 時点\)/);
  assert.match(m.body, /CFTC が毎週金曜に出す、火曜時点の数字です/);
  assert.match(m.htmlBody, /🏛 CME の建玉 \(CFTC 週報\)/);
  assert.ok(m.body.indexOf('■■ CME の建玉') > m.body.indexOf('■■ ポリマーケット'), 'Polymarket の後');
  assert.equal(gas.props.getProperty('COT_DIGEST_REP'), '2026-11-17');
  clock.tick(24 * H);
  m = digest(gas);
  assert.match(m.body, /■■ CME の建玉 \(CFTC 週報\)\n・\(新しい週報はまだありません: 最新 11\/17 時点\)\n/);
  assert.ok(!/■ ビットコイン \(11\/17/.test(m.body));
  st.addWeek();
  gas.ctx.cotRecord_();
  clock.tick(24 * H);
  m = digest(gas);
  assert.match(m.body, /■ ビットコイン \(11\/24 時点\)/, '新しい週報 (土曜の朝から) はまた全部');
  const z = world({ props: { PM_NOTIFY: JSON.stringify({ dCot: false }) } });
  z.gas.ctx.cotRecord_();
  assert.ok(!/CME の建玉/.test(digest(z.gas).body));
  assert.equal(z.gas.ctx.ntfDefaults_().dCot, true);
});

test('レポート: parts cot →「## 16. CME のビットコイン・イーサ先物の建玉 (CFTC 週報)」(既定に入る)', () => {
  const { gas } = world();
  gas.ctx.cotRecord_();
  const t = gas.get({ action: 'report', days: '7', parts: 'cot' }).text;
  assert.match(t, /## 16\. CME のビットコイン・イーサ先物の建玉 \(CFTC 週報\)/);
  assert.match(t, /### BTC\nいまの読み取り: 資産運用会社/);
  assert.match(t, /\| 2026-11-17 \| 99576\.3 \| 11654\.8 \| -7445\.7 \| -2124\.7 \| /);
  assert.match(t, /\| 2026-11-10 \| /, '期間の前3週も入れる (週に1回の数字なので)');
  assert.match(gas.get({ action: 'report', days: '7' }).text, /## 16\. CME/, '既定の parts に入る');
});

test('doGet cot: 合言葉が要る。形は { ok, version, error, cot, contracts }', () => {
  const { gas } = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  const r0 = gas.get({ action: 'cot' });
  assert.equal(r0.ok, false);
  assert.equal(r0.needKey, true);
  assert.equal(r0.cot, undefined);
  const r = gas.get({ action: 'cot', key: 'himitsu-no-kotoba' });
  assert.equal(r.ok, true);
  assert.equal(r.version, gas.C.GAS_VERSION);
  assert.deepEqual(r.contracts.map(c => c.code + ':' + c.size), ['133741:5', '133742:0.1', '146021:50', '146022:0.1']);
  assert.deepEqual(Object.keys(r.cot.groups), ['BTC', 'ETH']);
});

const offline = async () => { throw new TypeError('offline'); };
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} };

test('アプリ: マクロタブの「🏛 CME のビットコイン・イーサ先物 (CFTC 週報)」(米国のお金の流れの後)。カード・先週からの変化・26週の推移・読み取り・発表日。BTC/ETH の切り替え', async () => {
  const { gas, clock } = world();
  gas.ctx.cotRecord_();
  const app = await openApp({ clock, gas, fetch: offline, state: gasState });
  try {
    app.run('switchTab("btc")');
    for (let i = 0; i < 8; i++) await app.settle();
    const box = app.doc.querySelector('#ctBox');
    assert.ok(box, 'ブロックがある');
    assert.equal(app.doc.querySelector('#usBox').nextElementSibling, box, '米国のお金の流れの後');
    assert.match(box.querySelector('h3').textContent, /🏛 CME のビットコイン・イーサ先物 \(CFTC 週報\)/);
    assert.match(app.text('#ctInfo'), /11\/17 \(火曜\) 時点の週報 ・ 毎週金曜に発表 \(火曜時点の数字\)/);
    const card = k => app.doc.querySelector(`#ctSum [data-ct="${k}"]`).textContent.replace(/\s+/g, ' ');
    assert.match(card('am'), /資産運用会社.*買い越し 1\.2万 BTC.*ETF など長く持つ人たち.*先週から \+1,645 BTC.*買い越しが半年でいちばん大きい.*11\/17 時点/);
    assert.match(card('lev'), /ヘッジファンドなど.*売り越し 7,446 BTC.*先週から −160 BTC/);
    assert.match(card('dlr'), /銀行など.*売り越し 2,125 BTC.*先週は買い越し 465 BTC/);
    assert.match(card('oi'), /建玉 \(合計\).*10万 BTC.*4週間前より \+/);
    assert.equal(app.doc.querySelectorAll('#ctCharts [data-ctchart] svg').length, 3, '3つの持ち手の26週の推移');
    assert.match(app.text('#ctCharts'), /差し引きの推移 \(26週・週ごと\)/);
    const read = [...app.doc.querySelectorAll('#ctRead li')].map(li => li.textContent);
    assert.equal(read.length, 7);
    assert.match(read[1], /価格差取り \(ベーシス取引\)/);
    assert.ok(app.doc.querySelector('#ctRead .term[data-term="basis"]'), '用語にリンク');
    // ETH に切り替え
    app.doc.querySelector('#ctSw [data-ctg="ETH"]').click();
    assert.ok(app.doc.querySelector('#ctSw [data-ctg="ETH"]').classList.contains('active'));
    assert.match(card('am'), /売り越し 9\.5万 ETH/);
    assert.match(app.text('#ctRead'), /0\.1 ETH/);
    assert.ok(app.win.localStorage.getItem('ct_cache_v1'), '端末に控える');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 状態 — サーバー未設定・取得できない・前回の控えがある時', async () => {
  // サーバー未設定
  let app = await openApp({ fetch: offline, state: { projects: [], settings: { gasAuto: false }, deleted: {} } });
  try {
    app.run('switchTab("btc")');
    for (let i = 0; i < 4; i++) await app.settle();
    assert.match(app.text('#ctSum'), /設定でサーバー \(Apps Script\) の URL を入れると表示されます/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 取得できない (前回も無い)
  const z = world();
  z.st.code = 500;
  app = await openApp({ clock: z.clock, gas: z.gas, fetch: offline, state: gasState });
  try {
    app.run('switchTab("btc")');
    for (let i = 0; i < 6; i++) await app.settle();
    assert.match(app.text('#ctSum'), /取得できませんでした: CFTC の週報を取得できませんでした: 500/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 前回の控え (端末) があり、サーバーが落ちている
  const y = world();
  y.gas.ctx.cotRecord_();
  const cached = JSON.parse(JSON.stringify(y.gas.ctx.cotCache_()));
  y.gas.ctx.pmWrite_('cot-latest.json', 'null');
  y.st.code = 500;
  app = await openApp({ clock: y.clock, gas: y.gas, fetch: offline, state: gasState, storage: { ct_cache_v1: JSON.stringify(cached) } });
  try {
    app.run('switchTab("btc")');
    for (let i = 0; i < 6; i++) await app.settle();
    assert.match(app.text('#ctSum'), /買い越し 1\.2万 BTC/, '前回の内容を出す');
    assert.match(app.text('#ctInfo'), /最新の取得に失敗しました。前回の内容を表示しています/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 今日の注目 — 新しい週報で持ち手の差し引きが26週の端なら知らせる (古い週報では出さない)。設定・記録をAIに渡す・用語', async () => {
  // 古い週報 (11/17、今日は11/30) → 出さない
  let { gas, clock, st } = world();
  gas.ctx.cotRecord_();
  let app = await openApp({ clock, gas, fetch: offline, state: gasState });
  try {
    for (let i = 0; i < 8; i++) await app.settle();
    assert.ok(!/CME の/.test(app.text('#hmHi')), '火曜から8日より前の週報は今日の注目に出さない');
    // 設定・記録をAIに渡す
    assert.ok(app.doc.querySelector('input[type="checkbox"][value="cot"]').checked, '記録をAIに渡すに cot (既定でオン)');
    const nt = app.doc.querySelector('[data-ntf="dCot"]');
    assert.ok(nt, '毎朝のまとめに入れるもの');
    let el = nt.closest('label'), inDigest = false;
    while ((el = el.previousElementSibling)) if (/🗞 毎朝のまとめに入れるもの/.test(el.textContent)) inDigest = true;
    assert.ok(inDigest, '「🗞 毎朝のまとめに入れるもの」の中');
    // 用語
    const G = app.run('GLOSS');
    for (const id of ['cot', 'assetmgr', 'levfund', 'basis']) {
      assert.ok(G[id], id);
      (G[id].r || []).forEach(r => assert.ok(G[r], id + ' の関連 ' + r + ' がある'));
    }
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 新しい週報 (11/24): ヘッジファンドなどの売り越しが26週でいちばん大きい
  ({ gas, clock, st } = world());
  st.addWeek({ btc: { lev: [6000, 9500] } });
  gas.ctx.cotRecord_();
  app = await openApp({ clock, gas, fetch: offline, state: gasState });
  try {
    for (let i = 0; i < 8; i++) await app.settle();
    const hi = app.text('#hmHi');
    assert.match(hi, /CME のビットコイン先物: ヘッジファンドなどの売り越しが半年でいちばん大きくなりました/);
    assert.match(hi, /売り越し 1\.9万 BTC ・ 先週から \+1\.1万 BTC \(11\/24 時点の週報\)/);
    const row = [...app.doc.querySelectorAll('#hmHi [data-hi="cot"]')][0];
    assert.equal(row.dataset.jump, 'btc');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
