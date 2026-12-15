'use strict';
/* mempool.space がサーバー (Apps Script) からの問い合わせに応えない時 (2026-12・update42)。
   本番では 2026-12-13 から返事が無く、6分で強制終了されて成功も失敗も控えられなかった (見張りは stale のまま)。
   - 前の回が終わらなかった (BN_SRV.t が8分より前のまま) を2回続けて見たら、サーバーからの取得を7日止める
   - 止めている間は取りに行かない (doGet btcnet・定期の取得とも固まらない)。7日たったら1回だけ試す
   - アプリ (ブラウザ) が mempool.space から読んだ中身を doPost pmBtcnet で受け取る */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { mempoolFetch } = require('./helpers/mempool');

const M = 60000, H = 3600000, DAY = 86400000;
const KEY = 'himitsu-no-kotoba-123';
const J = x => JSON.parse(JSON.stringify(x));
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || '2026-12-15T10:00:00+09:00');
  const mp = mempoolFetch(clock, opts.mp);
  const fetch = url => { const r = mp(url); if (r) return r; if (/gamma-api/.test(url)) return { getResponseCode: () => 200, getContentText: () => '[]' }; throw new Error('使わない: ' + url); };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com', API_SECRET: KEY }, opts.props) });
  return { clock, gas, mp: mp.st };
}
const srv = gas => JSON.parse(gas.props.getProperty('BN_SRV') || '{}');
const get = (w, q) => w.gas.get(Object.assign({ key: KEY }, q));
/** mempool.space の本物に近い中身 (アプリが送る形) */
function raw(o) {
  o = o || {};
  const day = Date.UTC(2026, 11, 14) / 1000;
  return Object.assign({
    fees: { fastestFee: 3, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 },
    mempool: { count: 31842, vsize: 25000000, total_fee: 4100000 },
    diff: { progressPercent: 40.2, difficultyChange: 1.35, estimatedRetargetDate: Date.UTC(2026, 11, 22), remainingBlocks: 1205, previousRetarget: -0.8, nextRetargetHeight: 979776 },
    hash: { hashrates: Array.from({ length: 90 }, (_, i) => ({ timestamp: day - (89 - i) * 86400, avgHashrate: (i >= 83 ? 1000 : 950) * 1e18 })), currentHashrate: 1010e18 },
    height: '978977',
  }, o);
}

test('正常に取れた時: BN_SRV は t=0・n=0 に戻る。8分より新しい t (同時に動いている回) は固まったと数えない', () => {
  const w = world();
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: w.clock.now - 5 * M, n: 1, off: 0 }));
  const r = get(w, { action: 'btcnet' });
  assert.equal(r.ok, true);
  assert.equal(r.btcnet.src, 'server');
  assert.deepEqual(srv(w.gas), { t: 0, n: 0, off: 0 });
  assert.equal(r.srvOff, null);
  assert.equal(r.note, null);
});

test('固まった回を2回続けて見たら止める: 止めている間は doGet も定期の取得も mempool.space に問い合わせない (前回の数字と説明を返す)・古い数字で通知しない', () => {
  const w = world({ mp: { fees: { fastestFee: 120 } } });
  get(w, { action: 'btcnet' });                 // 前回の数字 (手数料 120 = 通知の基準以上)
  const sent0 = w.gas.mails.length;
  // 1回目: 取りに行き始めたまま終わらなかった
  w.clock.tick(2 * H);
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: w.clock.now - 10 * M, n: 0, off: 0 }));
  w.mp.calls.length = 0;
  w.mp.all = true;                              // (ここでは返事が無い代わりに落ちる)
  get(w, { action: 'btcnet' });
  assert.equal(srv(w.gas).n, 1, '1回目を数える');
  assert.equal(srv(w.gas).off, 0, 'まだ止めない');
  assert.ok(w.mp.calls.length > 0, 'まだ取りに行く');
  // 2回目
  w.clock.tick(H);
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: w.clock.now - 9 * M, n: 1, off: 0 }));
  w.mp.calls.length = 0;
  const r = get(w, { action: 'btcnet' });
  assert.equal(srv(w.gas).n, 2);
  assert.equal(srv(w.gas).off, w.clock.now, '止めた時刻');
  assert.equal(w.mp.calls.length, 0, '止めたら問い合わせない');
  assert.equal(r.ok, true);
  assert.equal(r.btcnet.fees.fast, 120, '前回の数字');
  assert.deepEqual(J(r.srvOff), { since: w.clock.now, next: w.clock.now + 7 * DAY });
  assert.match(r.note, /サーバーからの取得を止めています \(7日ごとに再確認\)/);
  assert.equal(r.error, null, '失敗にはしない');
  // 定期の取得も問い合わせず、見張りは ok・通知は出さない
  w.clock.tick(H);
  w.gas.ctx.hbRun_('btcnet', w.gas.ctx.btcnetRecord_);
  assert.equal(w.mp.calls.length, 0);
  assert.equal(get(w, { action: 'health' }).health.jobs.find(j => j.k === 'btcnet').st, 'ok');
  assert.equal(w.gas.mails.length, sent0, '止めている間は古い数字で通知しない');
});

test('止めて7日たったら1回だけ試す: 通れば止めるのをやめる。また固まれば (n は2のまま) もう7日止める', () => {
  const w = world();
  const off = w.clock.now;
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: 0, n: 2, off }));
  w.clock.tick(6 * DAY);
  assert.equal(get(w, { action: 'btcnet' }).ok, false, '前回の数字も無ければ ok:false (固まらない)');
  assert.equal(w.mp.calls.length, 0);
  w.clock.tick(DAY + M);
  const r = get(w, { action: 'btcnet' });
  assert.equal(r.ok, true);
  assert.ok(w.mp.calls.length > 0, '7日たったので試す');
  assert.deepEqual(srv(w.gas), { t: 0, n: 0, off: 0 }, '通ったので止めるのをやめる');
  // また固まった (試した回が終わらなかった)
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: w.clock.now, n: 2, off: off }));
  w.clock.tick(H);
  w.mp.calls.length = 0;
  get(w, { action: 'btcnet' });
  assert.equal(srv(w.gas).n, 3);
  assert.equal(srv(w.gas).off, w.clock.now, 'もう7日止める');
  assert.equal(w.mp.calls.length, 0);
});

test('pmBtcnet: 止めている間はアプリの中身を使う (src app・読み取り・日ごとの行・手数料の通知)。10分に1回まで・合言葉が要る', () => {
  const w = world();
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: 0, n: 2, off: w.clock.now - H }));
  assert.equal(w.gas.post({ action: 'pmBtcnet', raw: raw() }).needKey, true);
  const r = w.gas.post({ key: KEY, action: 'pmBtcnet', raw: raw({ fees: { fastestFee: 75, halfHourFee: 60, hourFee: 40, economyFee: 10, minimumFee: 1 } }) });
  assert.equal(r.ok, true);
  assert.equal(r.used, true);
  const d = r.btcnet;
  assert.equal(d.src, 'app');
  assert.deepEqual(J(d.fees), { fast: 75, half: 60, hour: 40, eco: 10, min: 1 });
  assert.deepEqual(J(d.mempool), { count: 31842, vsizeMB: 25, feesBtc: 0.041 });
  assert.equal(d.height, 978977);
  assert.equal(d.hash.cur, 1010);
  assert.equal(d.hash.s.length, 90);
  assert.ok(d.srvOff && d.note);
  assert.deepEqual(d.errors, []);
  assert.match(d.read[0], /速い」75 sat\/vB/);
  assert.equal(w.mp.calls.length, 0, 'サーバーは問い合わせない');
  assert.equal(get(w, { action: 'btcnet' }).btcnet.src, 'app', 'doGet もその数字を返す');
  assert.deepEqual(J(r.hist['2026-12-15']), { fast: 75, eco: 10, mempoolMB: 25, hashEH: 1010, diffProg: 40.2 });
  const m = w.gas.mails.filter(x => /送金手数料が高く/.test(x.subject));
  assert.equal(m.length, 1, '基準 (50) 以上なので通知');
  // 10分以内はもう受け取らない
  w.clock.tick(5 * M);
  assert.deepEqual(J(w.gas.post({ key: KEY, action: 'pmBtcnet', raw: raw() })), { ok: false, rate: true });
  w.clock.tick(6 * M);
  assert.equal(w.gas.post({ key: KEY, action: 'pmBtcnet', raw: raw() }).used, true);
});

test('pmBtcnet: 止めていなくてサーバーの数字が新しければ使わない。古ければ使う。一部だけでも使える。形が違えば何も保存しない', () => {
  const w = world();
  get(w, { action: 'btcnet' });                 // サーバーが取った
  w.clock.tick(10 * M);
  assert.deepEqual(J(w.gas.post({ key: KEY, action: 'pmBtcnet', raw: raw() })), { ok: true, used: false });
  w.clock.tick(H);
  const r = w.gas.post({ key: KEY, action: 'pmBtcnet', raw: { fees: { fastestFee: 9, economyFee: 2 }, height: 'abc' } });
  assert.equal(r.used, true, '55分より古いので使う');
  assert.deepEqual(r.btcnet.errors, ['メモリプール', '難易度調整', 'ハッシュレート', 'ブロックの高さ'], '無い部分は前回のまま');
  assert.equal(r.btcnet.fees.fast, 9);
  assert.equal(r.btcnet.height, 978977, '前回の値のまま');
  // 形の違い
  w.clock.tick(H);
  const before = w.gas.ctx.pmRead_('btcnet-latest.json');
  for (const bad of [null, 'x', [1, 2], { fees: 'x', mempool: 1 }]) {
    const e = w.gas.post({ key: KEY, action: 'pmBtcnet', raw: bad });
    assert.equal(e.ok, false, JSON.stringify(bad));
  }
  const many = raw(); many.hash.hashrates = Array.from({ length: 121 }, () => ({ timestamp: 1, avgHashrate: 1 }));
  assert.match(w.gas.post({ key: KEY, action: 'pmBtcnet', raw: many }).error, /多すぎ/);
  assert.match(w.gas.post({ key: KEY, action: 'pmBtcnet', raw: { fees: { x: 'x'.repeat(70000) } } }).error, /大きすぎ/);
  assert.equal(w.gas.ctx.pmRead_('btcnet-latest.json'), before, '何も保存しない');
});

/* ---------- アプリ ---------- */
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasKey: KEY, gasAuto: false }, deleted: {} };
/** ブラウザから見た mempool.space (CORS 可)。down = true で全部失敗 */
function browserMempool(w, o) {
  o = o || {};
  const st = { calls: [] };
  const fn = async url => {
    if (!/^https:\/\/mempool\.space\/api\//.test(url)) throw new TypeError('offline');
    st.calls.push(url);
    if (o.down) throw new TypeError('Failed to fetch');
    const r = w.mpBrowser(url);   // 同じ偽物の中身
    const t = r.getContentText();
    return { ok: true, status: 200, json: async () => JSON.parse(t), text: async () => t };
  };
  fn.st = st;
  return fn;
}
async function openChain(w, fetch, extra) {
  const app = await openApp(Object.assign({ clock: w.clock, gas: w.gas, fetch, state: gasState }, extra || {}));
  app.run('switchTab("chain")');
  for (let i = 0; i < 15; i++) await app.settle();
  return app;
}

test('アプリ: サーバーが止めていて数字も無い → ブラウザが mempool.space を読み、サーバーに渡して表示 (「この端末から読んだ数字」と説明)。10分以内は読み直さない', async () => {
  const w = world();
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: 0, n: 2, off: w.clock.now - H }));
  const mp2 = mempoolFetch(w.clock, { fees: { fastestFee: 7 } });
  w.mpBrowser = mp2;
  const bf = browserMempool(w);
  let app = await openChain(w, bf);
  try {
    assert.equal(bf.st.calls.length, 5, '5つ読む');
    assert.match(app.text('#bnSum'), /速い 7 sat\/vB/);
    assert.match(app.text('#bnInfo'), /\(この端末から読んだ数字\)/);
    assert.match(app.text('#bnNote'), /サーバーからの取得を止めています/);
    assert.equal(w.mp.calls.length, 0, 'サーバーは問い合わせない');
    assert.equal(w.gas.ctx.btcnetCache_().src, 'app', 'サーバーに保存された');
    assert.match(app.text('#chRead'), /送金手数料の目安/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // すぐ開き直しても読み直さない (端末の控え bn_app_at)
  const n = bf.st.calls.length;
  app = await openChain(w, bf, { storage: { bn_app_at: JSON.stringify(w.clock.now) } });
  try {
    assert.equal(bf.st.calls.length, n);
    assert.match(app.text('#bnSum'), /速い 7 sat\/vB/, 'サーバーの数字 (アプリが渡したもの)');
  } finally { app.close(); }
});

test('アプリ: サーバーの数字が新しければブラウザは読まない。ブラウザからも読めなければその旨を出す', async () => {
  const w = world();
  get(w, { action: 'btcnet' });
  const bf = browserMempool(w, { down: true });
  let app = await openChain(w, bf);
  try {
    assert.equal(bf.st.calls.length, 0, 'サーバーが取れているので読まない');
    assert.doesNotMatch(app.text('#bnInfo'), /この端末/);
    assert.equal(app.text('#bnNote'), '');
  } finally { app.close(); }
  // 止めていて、ブラウザからも読めない (前回の数字はある)
  w.gas.props.setProperty('BN_SRV', JSON.stringify({ t: 0, n: 2, off: w.clock.now }));
  w.clock.tick(3 * H);
  app = await openChain(w, bf);
  try {
    assert.equal(bf.st.calls.length, 5);
    assert.match(app.text('#bnNote'), /サーバーからの取得を止めています.*この端末から読めませんでした: mempool\.space から読めませんでした/);
    assert.match(app.text('#bnSum'), /速い 2 sat\/vB/, '前回の数字');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
