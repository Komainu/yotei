'use strict';
/* AIエージェント経済 (x402): Agentic Finance Graph の公開 API と Coinbase の Bazaar の登録総数 (⛓ オンチェーンのタブ)。
   偽物は test/helpers/agent.js (2026-12-14 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { agentFetch } = require('./helpers/agent');

const H = 3600000, M = 60000, DAY = 86400000;
const J = x => JSON.parse(JSON.stringify(x));
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || '2026-12-14T10:00:00+09:00');
  const ag = agentFetch(clock, opts.ag);
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const fetch = (url, params) => {
    const r = ag(url, params); if (r) return r;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) return ok([]);
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, ag: ag.st };
}
const file = (gas, name) => { const f = gas.drive.folderFiles('ポリマーケット記録').find(x => x.name === name); return f ? JSON.parse(f.content) : null; };
/** 次の日 (同じ時刻) に数を増やして取り直す */
const nextDay = (w, add) => { w.clock.tick(DAY); Object.assign(w.ag.world, add); return w.gas.get({ action: 'agent' }); };

test('取得: definition_id で5つの数を探す・Bazaar は pagination.total・日ごとの行・読み取りの文 (初日は前日との差なし)', () => {
  const w = world();
  const r = w.gas.get({ action: 'agent' });
  assert.equal(r.ok, true);
  assert.equal(r.version, w.gas.C.GAS_VERSION);
  assert.equal(r.error, null);
  const d = r.agent;
  assert.equal(d.src, 'Agentic Finance Graph');
  assert.deepEqual(Object.fromEntries(Object.entries(d.m).map(([k, v]) => [k, v.v])), { pay: 3945733, usd: 62841783, payers: 31886, reg: 1236681, x402: 155818 }, '金額はドルで丸める');
  assert.equal(d.m.pay.at, w.clock.now - H, '提供元の as_of (ms)');
  assert.equal(d.m.pay.stale, false);
  assert.equal(d.bz, 50947);
  assert.deepEqual(d.errors, []);
  assert.equal(d.prevDay, null);
  assert.deepEqual(J(d.chg), {});
  assert.deepEqual(d.read, [
    '見張っている範囲のエージェントの支払いは、合計 394.6万件・約6,284万ドル です',
    '実際に支払いをしたエージェントは 3.2万、Base に登録されたエージェントは 123.7万 で、登録のうち支払いまでしたのは約 2.6% です',
    'このうち x402 の形の支払いは 15.6万件 です (取りこぼしがあり得るので、少なくともこれだけある、という数です)',
    'Coinbase の x402 サービスの一覧 (Bazaar) の登録は 50,947件 です',
  ]);
  assert.ok(!d.read.some(x => /買い時|売り時|おすすめ|ignore/.test(x)), '売買のすすめは書かない・外の文 (note) は使わない');
  assert.deepEqual(w.ag.calls.map(c => c.k), ['afg', 'bz'], '1回に2つだけ');
  assert.match(w.ag.calls[0].ua, /market-notes/, 'User-Agent で名乗る');
  assert.deepEqual(file(w.gas, 'agent-2026-12.json'), { '2026-12-14': { pay: 3945733, usd: 62841783, payers: 31886, reg: 1236681, x402: 155818, bz: 50947 } });
  assert.deepEqual(J(r.hist), { '2026-12-14': { pay: 3945733, usd: 62841783, payers: 31886, reg: 1236681, x402: 155818, bz: 50947 } });
});

test('前日との差: 記録のある前の日と比べる (同じ日のうちは最後の値で上書き)。読み取りに「前日から」', () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  const r = nextDay(w, { pay: 3966733, usd: 62991783, x402: 156718, bz: 51247 });
  const d = r.agent;
  assert.equal(d.prevDay, '2026-12-14');
  assert.deepEqual(J(d.chg), { pay: 21000, usd: 150000, payers: 0, reg: 0, x402: 900, bz: 300 });
  assert.equal(d.read[0], '見張っている範囲のエージェントの支払いは、合計 396.7万件 (前日から +2.1万件)・約6,299万ドル (前日から +15万ドル) です');
  assert.match(d.read[2], /15\.7万件 \(前日から \+900件\)/);
  assert.match(d.read[3], /51,247件 \(前日から \+300件\)/);
  assert.deepEqual(Object.keys(r.hist), ['2026-12-14', '2026-12-15']);
  // 同じ日のうちにもう一度 (3時間後) → 日ごとの行は上書き、比べるのは前の日のまま
  w.clock.tick(3 * H);
  Object.assign(w.ag.world, { x402: 157000 });
  const d2 = w.gas.get({ action: 'agent' }).agent;
  assert.equal(d2.chg.x402, 1182);
  assert.equal(file(w.gas, 'agent-2026-12.json')['2026-12-15'].x402, 157000);
  // 減った時は − で書く
  const d3 = nextDay(w, { bz: 51000 }).agent;
  assert.equal(d3.chg.bz, -247);
  assert.match(d3.read[3], /\(前日から −247件\)/);
});

test('形の違い: definition_id が無ければ metric_id で探す・無い数は飛ばす・数でない値は使わない・提供元で古くなった数は読み取りに1行', () => {
  let w = world({ ag: { byId: true } });
  assert.equal(w.gas.get({ action: 'agent' }).agent.m.x402.v, 155818, 'metric_id (observed_x402_pay_events) で見つける');
  w = world({ ag: { missing: ['payers', 'usd'], stale: { x402: true } } });
  const d = w.gas.get({ action: 'agent' }).agent;
  assert.deepEqual(Object.keys(d.m).sort(), ['pay', 'reg', 'x402']);
  assert.equal(d.read[0], '見張っている範囲のエージェントの支払いは、合計 394.6万件・- です');
  assert.equal(d.read[1], '実際に支払いをしたエージェントは -、Base に登録されたエージェントは 123.7万 です');
  assert.equal(d.read[d.read.length - 1], '提供元で更新が遅れている数が 1つあります (最後に数えた値のままです)');
  // 使う数が1つも無い → Agentic Finance Graph の失敗として扱う (Bazaar だけ新しくなる)
  w = world({ ag: { missing: ['pay', 'usd', 'payers', 'reg', 'x402'] } });
  const e = w.gas.get({ action: 'agent' }).agent;
  assert.deepEqual(e.errors, ['Agentic Finance Graph']);
  assert.deepEqual(J(e.m), {});
  assert.equal(e.bz, 50947);
});

test('片方が落ちても他方は新しくなり、落ちた方は前回のまま errors に名前。両方落ちたら前回のまま (見張りは error)。前回も無ければ ok:false', () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  w.clock.tick(3 * H);
  w.ag.down.afg = true;
  Object.assign(w.ag.world, { bz: 51000 });
  let d = w.gas.get({ action: 'agent' }).agent;
  assert.deepEqual(d.errors, ['Agentic Finance Graph']);
  assert.equal(d.m.pay.v, 3945733, '前回の数のまま');
  assert.equal(d.bz, 51000);
  // 両方落ちた
  w.clock.tick(3 * H);
  w.ag.code.bz = 500;
  const r = w.gas.get({ action: 'agent' });
  assert.equal(r.ok, true);
  assert.equal(r.error, 'AIエージェント経済の数 (Agentic Finance Graph・Bazaar) を取得できませんでした');
  assert.equal(r.agent.bz, 51000);
  assert.deepEqual(r.agent.errors, ['Agentic Finance Graph', 'Bazaar の登録数']);
  w.clock.tick(3 * H);
  w.gas.ctx.hbRun_('agent', w.gas.ctx.agentRecord_);
  const job = w.gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'agent');
  assert.equal(job.st, 'error');
  assert.match(job.err, /AIエージェント経済の数/);
  // 前回も無い
  const z = world();
  z.ag.down.afg = true; z.ag.down.bz = true;
  const r2 = z.gas.get({ action: 'agent' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /取得できませんでした/);
  assert.equal(r2.agent, null);
});

test('取りに行く間隔: 175分より新しければ取りに行かない。force=1 でも10分以内は同じ', () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  assert.equal(w.ag.calls.length, 2);
  w.clock.tick(170 * M);
  w.gas.get({ action: 'agent' });
  assert.equal(w.ag.calls.length, 2, '170分では取りに行かない');
  w.gas.get({ action: 'agent', force: '1' });
  assert.equal(w.ag.calls.length, 4, 'force=1 なら取り直す');
  w.clock.tick(5 * M);
  w.gas.get({ action: 'agent', force: '1' });
  assert.equal(w.ag.calls.length, 4, 'force=1 でも10分以内は取りに行かない');
  w.clock.tick(175 * M);
  w.gas.get({ action: 'agent' });
  assert.equal(w.ag.calls.length, 6);
});

test('毎朝のまとめ: オンチェーンの欄に「AIエージェント経済 (出典: …)」と読み取り。オフ (dChain) なら出さない。レポート (parts chain) に日ごとの表', () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  nextDay(w, { x402: 156718, bz: 51247 });
  w.gas.ctx.pmDigest();
  let m = w.gas.mails.filter(x => /のまとめ/.test(x.subject)).pop();
  assert.match(m.body, /■■ オンチェーン/);
  assert.match(m.body, /■ AIエージェント経済 \(出典: Agentic Finance Graph・Bazaar\)\n・見張っている範囲のエージェントの支払いは/);
  assert.match(m.body, /x402 の形の支払いは 15\.7万件 \(前日から \+900件\)/);
  assert.match(m.htmlBody, /AIエージェント経済 \(出典: Agentic Finance Graph・Bazaar\)/);
  const rep = w.gas.ctx.pmReport_({ days: 7, parts: ['chain'] }).text;
  assert.match(rep, /### AIエージェント経済 \(出典: Agentic Finance Graph・Coinbase の Bazaar。日ごとの最後の値\)/);
  assert.match(rep, /\| 2026-12-14 \| 3945733 \| 62841783 \| 31886 \| 1236681 \| 155818 \| 50947 \|/);
  assert.match(rep, /\| 2026-12-15 \| 3945733 \| 62841783 \| 31886 \| 1236681 \| 156718 \| 51247 \|/);
  // オフ
  w.gas.ctx.pmDoPost_({ action: 'pmConfig', notify: { dChain: false } });
  w.clock.tick(DAY);
  w.gas.ctx.pmDigest();
  m = w.gas.mails.filter(x => /のまとめ/.test(x.subject)).pop();
  assert.doesNotMatch(m.body, /■ AIエージェント経済/);
});

test('定期の取得と見張り: SIDE_JOBS の最後から2つ目に agent (180分)・HEALTH_JOBS に「AIエージェント経済 (x402)」3時間ごと', () => {
  const w = world();
  assert.deepEqual(J(vm.runInContext('SIDE_JOBS.slice(-2, -1).map(function (j) { return [j.k, j.every]; })', w.gas.ctx)), [['agent', 180]]);
  const j = w.gas.get({ action: 'health' }).health.jobs.find(x => x.k === 'agent');
  assert.deepEqual([j.n, j.every], ['AIエージェント経済 (x402)', '3時間ごと']);
  const others = J(vm.runInContext('SIDE_JOBS.map(function (j) { return j.k; })', w.gas.ctx)).filter(k => k !== 'agent');
  w.gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.fromEntries(others.map(k => [k, w.clock.now]))));
  assert.equal(w.gas.ctx.pmSideJobs_(), 'agent');
  assert.equal(w.gas.get({ action: 'health' }).health.jobs.find(x => x.k === 'agent').st, 'ok');
});

test('doGet agent: 合言葉が要る', () => {
  const w = world({ props: { API_SECRET: 'abcdefghijkl1234' } });
  const r = w.gas.get({ action: 'agent' });
  assert.equal(r.needKey, true);
  assert.equal(r.agent, undefined);
  assert.equal(w.ag.calls.length, 0);
  assert.equal(w.gas.get({ action: 'agent', key: 'abcdefghijkl1234' }).ok, true);
});

const offline = async () => { throw new TypeError('offline'); };
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} };
const settle = async app => { for (let i = 0; i < 10; i++) await app.settle(); };

test('アプリ: オンチェーンのタブに「🤖 AIエージェント経済 (x402)」。カード6枚・前日からの差・推移は記録がたまってから・出典の表示・読み取り・↻', async () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  let app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState });
  try {
    app.run('switchTab("chain")');
    await settle(app);
    const cards = [...app.doc.querySelectorAll('#agSum [data-ag]')].map(c => c.dataset.ag);
    assert.deepEqual(cards, ['pay', 'usd', 'payers', 'reg', 'x402', 'bz']);
    const t = s => app.doc.querySelector(s).textContent.replace(/\s+/g, ' ');
    assert.match(t('#agSum [data-ag="x402"]'), /15\.6万件.*取りこぼしがあり得る最低の数/);
    assert.match(t('#agSum [data-ag="payers"]'), /登録のうち約 2\.6%/);
    assert.doesNotMatch(t('#agSum'), /前日から/, '初日は差を出さない');
    assert.match(t('#agSum'), /出典: Agentic Finance Graph \(CC BY 4\.0\)/);
    assert.match(t('#agCharts'), /記録が3日分以上たまると描きます/);
    assert.match(t('#agCharts'), /記録が2日分以上たまると描きます/);
    assert.match(t('#chRead'), /🤖 AIエージェント経済 \(x402\).*x402 の形の支払いは/);
    assert.ok(app.doc.querySelector('#agBox [data-term="x402"]'));
    assert.match(t('#tab-chain > p.hint'), /Agentic Finance Graph.*CC BY 4\.0/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 3日分の記録 → 前日からの差と推移
  nextDay(w, { x402: 156718, bz: 51247 });
  nextDay(w, { x402: 158000, bz: 51500 });
  app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState });
  try {
    app.run('switchTab("chain")');
    await settle(app);
    const t = s => app.doc.querySelector(s).textContent.replace(/\s+/g, ' ');
    assert.match(t('#agSum [data-ag="x402"]'), /前日から \+1,282件/);
    assert.ok(app.doc.querySelector('#agSum [data-ag="x402"] .up'));
    assert.match(t('#agSum [data-ag="bz"]'), /前日から \+253件/);
    assert.ok(app.doc.querySelector('#agCharts [data-agchart="x402d"] svg'), '1日に増えた数のグラフ');
    assert.ok(app.doc.querySelector('#agCharts [data-agchart="bz"] svg'));
    const n = w.ag.calls.length;
    w.clock.tick(15 * M);
    app.doc.querySelector('#chReload').click();
    await settle(app);
    assert.equal(w.ag.calls.length, n + 2, '↻ で取り直す (force)');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: ホームのオンチェーンのカードに x402 の1行・今日の注目は x402 の支払いの1日の増え方がその前の7日の平均の2倍以上の時だけ', async () => {
  const w = world();
  w.gas.get({ action: 'agent' });
  // 8日はふつうに増える (1日 +1,000)、9日目に +3,000
  let x = 155818;
  for (let i = 0; i < 8; i++) { x += 1000; nextDay(w, { x402: x }); }
  // ほかのオンチェーンの元は無いので、ホームのカードは「取得できず」でも x402 の行は付けない (カードの本体が無い時は出さない) — ここでは BN を入れて確かめる
  const open = async () => {
    const app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState });
    await settle(app);
    app.run('BN.data = { fees: { fast: 2, eco: 1 }, diff: null, read: [], errors: [] }; renderTop();');
    return app;
  };
  let app = await open();
  try {
    const row = app.doc.querySelector('[data-ag-top]');
    assert.ok(row, 'ホームに x402 の行');
    assert.match(row.textContent.replace(/\s+/g, ' '), /x402 の形の支払い 16\.4万件.*Bazaar の登録 50,947件.*\+1,000件/);
    assert.doesNotMatch(app.text('#hmHi'), /x402 の形の支払いが急に増えました/, 'ふつうの増え方なら出さない');
  } finally { app.close(); }
  x += 3000; nextDay(w, { x402: x });
  app = await open();
  try {
    assert.match(app.text('#hmHi'), /x402 の形の支払いが急に増えました/);
    assert.match(app.text('#hmHi'), /1日で \+3,000件 ・ その前の7日の平均 \(1,000件\) の 3\.0倍/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 用語集に x402 と ERC-8004', async () => {
  const app = await openApp({ fetch: offline, state: { projects: [], settings: { gasAuto: false }, deleted: {} } });
  try {
    const g = app.run('GLOSS');
    assert.equal(g.x402.n, 'x402');
    assert.ok(g.erc8004.r.includes('x402'));
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
