'use strict';
/* x402 の広がり (npm のダウンロード数・最新の版・GitHub のスター)。オンチェーンのタブの AIエージェント経済の欄の下。
   偽物は test/helpers/x402eco.js (2026-12-16 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { x402ecoFetch } = require('./helpers/x402eco');

const M = 60000, H = 3600000, DAY = 86400000;
const J = x => JSON.parse(JSON.stringify(x));
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || '2026-12-16T10:00:00+09:00');
  const xf = x402ecoFetch(clock, opts.xe);
  const fetch = (url, params) => {
    const r = xf(url, params); if (r) return r;
    if (/gamma-api/.test(url)) return { getResponseCode: () => 200, getContentText: () => '[]' };
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, xe: xf.st };
}
const file = (gas, name) => { const f = gas.drive.folderFiles('ポリマーケット記録').find(x => x.name === name); return f ? JSON.parse(f.content) : null; };

test('取得: 18個のパッケージの直近7日・前の7日・30日、分け方ごとの合計、最新の版、GitHub。npm 18回・版1回・GitHub 1回', () => {
  const w = world({ xe: { prev: { '@x402/core': 0.8 } } });
  const r = w.gas.get({ action: 'x402eco' });
  assert.equal(r.ok, true);
  assert.equal(r.error, null);
  const d = r.x402eco;
  assert.equal(d.pkgs.length, 18);
  assert.deepEqual(d.errors, []);
  const core = d.pkgs.find(p => p.n === '@x402/core');
  assert.equal(core.d7, 113597 * 7);
  assert.equal(core.p7, Math.round(113597 * 0.8) * 7);
  assert.equal(core.chg, 25);
  assert.equal(core.s.length, 30);
  assert.deepEqual(core.s[29], ['2026-12-15', 113597], '昨日 (UTC) まで');
  assert.deepEqual(d.pkgs.filter(p => p.own).map(p => p.n), ['x402-precheck', '@sankaku1128/x402-precheck-mcp']);
  assert.deepEqual(Object.keys(d.groups).sort(), ['buy', 'cb', 'chain', 'core', 'mcp', 'own', 'sell']);
  assert.equal(d.groups.sell.n, 6);
  assert.deepEqual(J(d.core), { ver: '2.34.0', at: Date.parse('2026-12-10T21:01:29.126Z') });
  assert.deepEqual(J(d.gh), { repo: 'x402-foundation/x402', stars: 6872, forks: 2395, issues: 989, pushed: Date.parse('2026-12-15T13:54:50Z'), at: w.clock.now, st7: null });
  assert.deepEqual(w.xe.calls.map(c => c.k).reduce((o, k) => (o[k] = (o[k] || 0) + 1, o), {}), { npm: 18, reg: 1, gh: 1 });
  assert.match(w.xe.calls[0].ua, /market-notes/);
  assert.equal(d.read[0], 'x402 の中心の部品は、直近7日で新しい v2 (@x402/core) が 79.5万回 (前の7日より +25%)、古い v1 (x402) が 48.7万回 (前の7日より +0%) ダウンロードされました');
  assert.ok(d.read.includes('最新の版は @x402/core 2.34.0 (12/11 公開) です'));
  assert.ok(d.read.includes('GitHub (x402-foundation/x402) のスターは 6,872、最後の更新は 12/15 です'));
  assert.match(d.read[d.read.length - 2], /^あなたのパッケージは直近7日で x402-precheck 112回/);
  assert.match(d.read[d.read.length - 1], /使っている人の数ではありません/);
  assert.ok(!d.read.some(x => /ignore|<b>/.test(x)), '外の文は使わない');
  assert.deepEqual(file(w.gas, 'x402eco-2026-12.json'), { '2026-12-16': { stars: 6872, forks: 2395, issues: 989, ver: '2.34.0' } });
});

test('スターの7日の増え方は記録が7日より前からある時だけ。いちばん伸びた部品 (1,000回以上・+10%以上)', () => {
  const w = world();
  w.gas.get({ action: 'x402eco' });
  for (let i = 1; i <= 7; i++) { w.clock.tick(DAY); w.xe.world.stars = 6872 + i * 10; w.gas.get({ action: 'x402eco' }); }
  const d = w.gas.ctx.x4Cache_();
  assert.equal(d.gh.st7, 70);
  assert.ok(d.read.includes('GitHub (x402-foundation/x402) のスターは 6,942 (7日で +70)、最後の更新は 12/15 です'));
  w.clock.tick(DAY);
  w.xe.world.prev = { '@x402/hono': 0.5, 'x402-hono': 0.1 };   // x402-hono は1,000回未満なので選ばない
  const e = w.gas.get({ action: 'x402eco' }).x402eco;
  assert.ok(e.read.includes('いちばん伸びた部品は @x402/hono (売る側 (お店) の部品) で、前の7日より +100% です'));
});

test('失敗: 落ちた部分は前回のまま errors に名前 (パッケージ・最新の版 (npm)・GitHub)。GitHub に断られても他は進む。全部落ちたら前回のまま、前回も無ければ ok:false', () => {
  const w = world();
  w.gas.get({ action: 'x402eco' });
  w.clock.tick(13 * H);
  w.xe.down.pkgs['@x402/mcp'] = true;
  w.xe.code.gh = 403;
  w.xe.world.stars = 9999;
  const d = w.gas.get({ action: 'x402eco' }).x402eco;
  assert.deepEqual(d.errors, ['@x402/mcp', 'GitHub']);
  assert.equal(d.pkgs.find(p => p.n === '@x402/mcp').stale, true, '前回の数字');
  assert.equal(d.pkgs.length, 18);
  assert.equal(d.gh.stars, 6872, '前回のまま');
  // 全部落ちた
  w.clock.tick(13 * H);
  w.xe.down.npm = true; w.xe.down.reg = true; w.xe.down.gh = true;
  const r = w.gas.get({ action: 'x402eco' });
  assert.equal(r.ok, true);
  assert.match(r.error, /x402 の広がり \(npm・GitHub\) を取得できませんでした/);
  w.clock.tick(13 * H);
  w.gas.ctx.hbRun_('x402eco', w.gas.ctx.x402EcoRecord_);
  assert.equal(w.gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'x402eco').st, 'error');
  const z = world();
  z.xe.down.npm = true; z.xe.down.reg = true; z.xe.down.gh = true;
  assert.equal(z.gas.get({ action: 'x402eco' }).ok, false);
});

test('取りに行く間隔は12時間 (force=1 でも10分)。定期の取得の最後に x402eco (720分)・見張りに「x402 の広がり」12時間ごと', () => {
  const w = world();
  w.gas.get({ action: 'x402eco' });
  const n = w.xe.calls.length;
  w.clock.tick(11 * H);
  w.gas.get({ action: 'x402eco' });
  assert.equal(w.xe.calls.length, n);
  w.gas.get({ action: 'x402eco', force: '1' });
  assert.equal(w.xe.calls.length, 2 * n);
  w.clock.tick(5 * M);
  w.gas.get({ action: 'x402eco', force: '1' });
  assert.equal(w.xe.calls.length, 2 * n);
  assert.deepEqual(J(vm.runInContext('SIDE_JOBS.slice(-1).map(function (j) { return [j.k, j.every]; })', w.gas.ctx)), [['x402eco', 720]]);
  const j = w.gas.get({ action: 'health' }).health.jobs.find(x => x.k === 'x402eco');
  assert.deepEqual([j.n, j.every], ['x402 の広がり (npm・GitHub)', '12時間ごと']);
});

test('毎朝のまとめ (オンチェーンの欄) と AI レポート (parts chain) に入る', () => {
  const w = world();
  w.gas.get({ action: 'x402eco' });
  w.gas.ctx.pmDigest();
  const m = w.gas.mails.filter(x => /のまとめ/.test(x.subject)).pop();
  assert.match(m.body, /■ x402 の広がり \(npm のダウンロード数・GitHub\)\n・x402 の中心の部品は/);
  const rep = w.gas.ctx.pmReport_({ days: 7, parts: ['chain'] }).text;
  assert.match(rep, /### x402 の広がり/);
  assert.match(rep, /\| @x402\/core \| x402 の中心の部品 \(v2\) \| 795179 \|/);
  assert.match(rep, /\| 2026-12-16 \| 6872 \| 2395 \| 989 \| 2\.34\.0 \|/);
});

const offline = async () => { throw new TypeError('offline'); };
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} };
async function openChain(w) {
  const app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState });
  app.run('switchTab("chain")');
  for (let i = 0; i < 10; i++) await app.settle();
  return app;
}

test('アプリ: オンチェーンのタブに「📦 x402 の広がり」。カード5枚・表 (あなたのパッケージが先・⭐)・グラフ2つ・読み取り。↻ で取り直す', async () => {
  const w = world({ xe: { prev: { '@x402/core': 0.8 } } });
  const app = await openChain(w);
  try {
    const t = s => app.doc.querySelector(s).textContent.replace(/\s+/g, ' ');
    assert.deepEqual([...app.doc.querySelectorAll('#xeSum [data-xe]')].map(c => c.dataset.xe), ['core', 'buy', 'sell', 'gh', 'ver']);
    assert.match(t('#xeSum [data-xe="core"]'), /79\.5万回.*\+25%/);
    assert.match(t('#xeSum [data-xe="gh"]'), /6,872.*7日の変化は記録がたまってから/);
    assert.match(t('#xeSum [data-xe="ver"]'), /2\.34\.0/);
    const rows = [...app.doc.querySelectorAll('#xeTbl tr[data-xepkg]')].map(r => r.dataset.xepkg);
    assert.deepEqual(rows.slice(0, 3), ['@sankaku1128/x402-precheck-mcp', 'x402-precheck', '@x402/core'], 'あなたのパッケージが先、ほかはダウンロードの多い順');
    assert.ok(app.doc.querySelector('#xeTbl tr.xe-own'));
    assert.equal(app.doc.querySelector('#xeTbl a').getAttribute('href'), 'https://www.npmjs.com/package/@sankaku1128/x402-precheck-mcp');
    assert.ok(app.doc.querySelector('#xeCharts [data-xechart="core"] svg'));
    assert.ok(app.doc.querySelector('#xeCharts [data-xechart="own"] svg'));
    assert.match(t('#chRead'), /📦 x402 の広がり.*最新の版は @x402\/core 2\.34\.0/);
    const n = w.xe.calls.length;
    w.clock.tick(15 * M);
    app.doc.querySelector('#chReload').click();
    for (let i = 0; i < 10; i++) await app.settle();
    assert.equal(w.xe.calls.length, 2 * n);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 今日の注目は @x402/core が +30% 以上か、あなたのパッケージが前の7日の2倍以上 (50回以上) の時だけ', async () => {
  let w = world();
  let app = await openChain(w);
  try {
    app.run('renderTop()');
    assert.doesNotMatch(app.text('#hmHi'), /x402 の中心の部品|あなたのパッケージ/);
  } finally { app.close(); }
  w = world({ xe: { prev: { '@x402/core': 0.7, '@sankaku1128/x402-precheck-mcp': 0.4 } } });
  app = await openChain(w);
  try {
    app.run('renderTop()');
    assert.match(app.text('#hmHi'), /x402 の中心の部品のダウンロードが増えています/);
    assert.match(app.text('#hmHi'), /あなたのパッケージがよく取得されています/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

/* ---------- GitHub をブラウザから (2026-12-16・update44) ---------- */
const KEY = 'himitsu-no-kotoba-123';
const GH = { stars: 6900, forks: 2400, issues: 990, pushed: '2026-12-15T17:19:24Z' };

test('pmX402Gh: サーバーの GitHub が断られている時だけ使う (src app・日ごとの行・読み取り)。新しければ使わない。10分に1回・合言葉が要る・形が違えば何もしない', () => {
  const w = world({ props: { API_SECRET: KEY } });
  assert.equal(w.gas.post({ key: KEY, action: 'pmX402Gh', gh: GH }).error, 'まだサーバーの記録がありません');
  w.xe.code.gh = 403;
  w.gas.get({ action: 'x402eco', key: KEY });
  assert.deepEqual(J(w.gas.ctx.x4Cache_().errors), ['GitHub']);
  assert.equal(w.gas.post({ action: 'pmX402Gh', gh: GH }).needKey, true);
  for (const bad of [null, { stars: -1 }, { stars: 1.5 }, { stars: '6900' }, { stars: 1, forks: 'x' }, { stars: 1, pushed: 'きのう' }, [1]]) {
    assert.equal(w.gas.post({ key: KEY, action: 'pmX402Gh', gh: bad }).ok, false, JSON.stringify(bad));
  }
  const r = w.gas.post({ key: KEY, action: 'pmX402Gh', gh: GH });
  assert.equal(r.used, true);
  const d = r.x402eco;
  assert.deepEqual(J(d.gh), { repo: 'x402-foundation/x402', stars: 6900, forks: 2400, issues: 990, pushed: Date.parse(GH.pushed), at: w.clock.now, src: 'app', st7: null });
  assert.deepEqual(d.errors, [], 'GitHub の失敗を消す');
  assert.ok(d.read.includes('GitHub (x402-foundation/x402) のスターは 6,900、最後の更新は 12/16 です'));
  assert.equal(file(w.gas, 'x402eco-2026-12.json')['2026-12-16'].stars, 6900);
  assert.equal(w.gas.get({ action: 'x402eco', key: KEY }).x402eco.gh.src, 'app', 'doGet もその数字');
  // すぐもう一度 → 新しいので使わない
  assert.deepEqual(J(w.gas.post({ key: KEY, action: 'pmX402Gh', gh: GH })), { ok: true, used: false });
  // 13時間後、サーバーがまた断られた → 前回 (アプリ) の数字のまま errors に GitHub → 受け取る。ただし10分以内は2回目を受け取らない
  w.clock.tick(13 * H);
  w.gas.get({ action: 'x402eco', key: KEY });
  const c = w.gas.ctx.x4Cache_();
  assert.deepEqual(J([c.errors, c.gh.stars, c.gh.src]), [['GitHub'], 6900, 'app']);
  assert.equal(w.gas.post({ key: KEY, action: 'pmX402Gh', gh: Object.assign({}, GH, { stars: 6950 }) }).x402eco.gh.stars, 6950);
  w.gas.get({ action: 'x402eco', key: KEY, force: '1' });   // 10分以内なので取りに行かない
  w.clock.tick(5 * M);
  w.gas.ctx.pmWrite_('x402eco-latest.json', JSON.stringify(Object.assign(w.gas.ctx.x4Cache_(), { errors: ['GitHub'] })));
  assert.deepEqual(J(w.gas.post({ key: KEY, action: 'pmX402Gh', gh: GH })), { ok: false, rate: true });
});

test('アプリ: サーバーの GitHub が断られている時、ブラウザが GitHub を読んで渡す (「この端末から読んだ数字」)。6時間以内は読み直さない・サーバーが取れていれば読まない', async () => {
  const w = world();
  w.xe.code.gh = 403;
  const calls = [];
  const browser = async url => {
    if (url !== 'https://api.github.com/repos/x402-foundation/x402') throw new TypeError('offline');
    calls.push(url);
    return { ok: true, status: 200, json: async () => ({ stargazers_count: 6900, forks_count: 2400, open_issues_count: 990, pushed_at: '2026-12-15T17:19:24Z', description: '<img src=x onerror=alert(1)>' }) };
  };
  const open = async storage => {
    const app = await openApp({ clock: w.clock, gas: w.gas, fetch: browser, state: gasState, storage });
    app.run('switchTab("chain")');
    for (let i = 0; i < 12; i++) await app.settle();
    return app;
  };
  let app = await open();
  try {
    assert.equal(calls.length, 1);
    const t = s => app.doc.querySelector(s).textContent.replace(/\s+/g, ' ');
    assert.match(t('#xeSum [data-xe="gh"]'), /6,900.*この端末から読んだ数字/);
    assert.doesNotMatch(t('#xeInfo'), /一部取得できず/);
    assert.equal(w.gas.ctx.x4Cache_().gh.src, 'app');
    assert.equal(app.doc.querySelector('#xeArea img'), null);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 6時間以内 (端末の控え) は読み直さない
  app = await open({ xe_gh_at: JSON.stringify(w.clock.now) });
  try { assert.equal(calls.length, 1); } finally { app.close(); }
  // サーバーが自分で取れていれば読まない
  const z = world();
  const zc = [];
  const app2 = await openApp({ clock: z.clock, gas: z.gas, fetch: async u => { zc.push(u); throw new TypeError('offline'); }, state: gasState });
  try {
    app2.run('switchTab("chain")');
    for (let i = 0; i < 10; i++) await app2.settle();
    assert.equal(zc.filter(u => /github/.test(u)).length, 0);
  } finally { app2.close(); }
});
