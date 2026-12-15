'use strict';
/* ガバナンス投票 (Snapshot) と SEC の届出 (EDGAR): ニュースタブの上の2つの囲み。
   偽物は test/helpers/snapshot.js・sec.js (2026-12-07 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { snapshotFetch, SNAP_BODY } = require('./helpers/snapshot');
const { secFetch } = require('./helpers/sec');

const H = 3600000, DAY = 86400000;
const J = x => JSON.parse(JSON.stringify(x));
const AT = '2026-12-07T10:00:00+09:00';
/** 偽の Gemini (投票の題の和訳)。呼ばれた入力を控える */
function gemini() {
  const g = (url, params) => {
    if (!/generativelanguage\.googleapis\.com/.test(url)) return null;
    const body = JSON.parse(params.payload), input = JSON.parse(body.contents[0].parts[0].text);
    g.calls.push(input);
    if (g.down) return { getResponseCode: () => 500, getContentText: () => '{"error":{"message":"internal"}}' };
    const out = input.map(x => ({ i: x.i, ja: '和:' + x.t, sum: '説明:' + x.sp }));
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
  };
  g.calls = [];
  return g;
}
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || AT);
  const sn = snapshotFetch(clock, opts.sn), se = secFetch(clock, opts.se), gem = gemini();
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const fetch = (url, params) => {
    const r = sn(url, params) || se(url, params) || gem(url, params); if (r) return r;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) return ok([]);
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, sn: sn.st, se: se.st, gem };
}
const file = (gas, name) => { const f = gas.drive.folderFiles('ポリマーケット記録').find(x => x.name === name); return f ? JSON.parse(f.content) : null; };
const snapMails = gas => gas.mails.filter(m => /ガバナンス投票:/.test(m.subject));
const secMails = gas => gas.mails.filter(m => /SEC の届出:/.test(m.subject));
const digest = gas => { gas.ctx.pmDigest(); return gas.mails.filter(m => /のまとめ/.test(m.subject)).pop(); };
const health = (gas, k) => gas.get({ action: 'health' }).health.jobs.find(j => j.k === k);
const run = (gas, code) => vm.runInContext(code, gas.ctx);

test('ガバナンス投票: POST の GraphQL 2回 (スペースの確認・提案)。見つからないスペースは missing・本文は頼まない・14日より前と見張っていない団体は入れない', () => {
  const { gas, sn } = world();
  const r = gas.get({ action: 'snap' });
  assert.equal(r.ok, true);
  assert.equal(r.version, gas.C.GAS_VERSION);
  assert.equal(sn.calls.length, 2, 'スペースの確認と提案の2回 (3回まで)');
  assert.deepEqual(sn.calls.map(c => [c.kind, c.method]), [['spaces', 'post'], ['proposals', 'post']]);
  assert.ok(!/\bbody\b/.test(sn.calls[1].query), '本文 (body) は頼まない');
  assert.deepEqual(sn.calls[0].vars.ids.slice(0, 3), ['aavedao.eth', 'uniswapgovernance.eth', 'arbitrumfoundation.eth']);
  const d = r.snap;
  assert.deepEqual(d.missing, ['curve.eth', 'eigenlayer.eth']);
  assert.ok(!sn.calls[1].vars.sp.includes('curve.eth'), '見つからないスペースの提案は頼まない');
  assert.equal(sn.calls[1].vars.since, Math.floor((Date.parse(AT) - 14 * DAY) / 1000));
  assert.equal(d.spaces.length, 12);
  assert.deepEqual(d.active.map(x => x.id), ['0xr1', '0xa1', '0xu1'], '投票中は締め切りの近い順 (見張っていない other.eth は入らない)');
  assert.deepEqual(d.upcoming.map(x => x.id), ['0xe1']);
  assert.deepEqual(d.recent.map(x => x.id), ['0xa2'], '14日より前に終わったものは入れない');
  const a = d.active.find(x => x.id === '0xa1');
  assert.deepEqual(J(a), { id: '0xa1', sp: 'aavedao.eth', spn: 'Aave', t: '[ARFC] Deploy Aave v3 on Linea', ch: ['For', 'Against', 'Abstain'], sc: [600000, 200000, 0], tot: 800000,
    votes: 150, q: 320000, st: 'active', start: Date.parse(AT) - 2 * DAY, end: Date.parse(AT) + 20 * H, url: 'https://snapshot.box/#/s:aavedao.eth/proposal/0xa1', tags: ['パラメータ変更'] });
  const r1 = d.active.find(x => x.id === '0xr1');
  assert.equal(r1.ch.length, 6, '選択肢は6つまで');
  assert.equal(r1.sc.length, 6);
  assert.equal(file(gas, 'snap-latest.json').at, Date.parse(AT));
  assert.deepEqual(r.spaces.length, 14, '見張るスペースの一覧 (初期値) も返す');
});

test('ガバナンス投票: 題からの分類 (トークン配布・手数料・トレジャリー・パラメータ変更・その他)', () => {
  const { gas } = world();
  const t = s => J(gas.ctx.snapTags_(s));
  assert.deepEqual(t('Airdrop to early contributors'), ['トークン配布']);
  assert.deepEqual(t('Activate the Uniswap Protocol Fee Switch'), ['手数料']);
  assert.deepEqual(t('Treasury Management: 35M ARB for the grants program'), ['トレジャリー']);
  assert.deepEqual(t('Update risk parameters for WETH'), ['パラメータ変更']);
  assert.deepEqual(t('LTIPP incentive distribution and fee rebate'), ['トークン配布', '手数料']);
  assert.deepEqual(t('Token buyback and burn'), ['トレジャリー']);
  assert.deepEqual(t('Elect the new security council'), ['その他']);
  assert.deepEqual(t('Freelist the lister'), ['その他'], '言葉の一部だけでは当てない');
});

test('ガバナンス投票: 読み取りの文 (投票中の数・48時間以内に締め切るものと多い選択肢・お金に関わる提案・見つからないスペース)', () => {
  const { gas } = world();
  const d = gas.get({ action: 'snap' }).snap;
  assert.deepEqual(d.read, [
    '見張っている 12の団体で、いま投票中の提案が 3件、これから始まるものが 1件あります',
    'Arbitrum DAO:「Treasury Management: 35M ARB for the grants program」はあと10時間で締め切り。いまは「For」が 70% で多い',
    'Aave:「[ARFC] Deploy Aave v3 on Linea」はあと20時間で締め切り。いまは「For」が 75% で多い',
    'お金に関わる提案 (トークン配布・手数料・トレジャリー) が 2件 投票中です',
    '見つからなかったスペース: curve.eth、eigenlayer.eth (名前が変わったか、なくなった可能性があります)',
  ]);
});

test('ガバナンス投票: 和訳は題だけ・1回の Gemini で20件まで (投票中から)。訳は id ごとに控えて使い回す。キーが無い・1日の残りが少ない時は訳さない (未訳のまま)', () => {
  // 25件の投票中 + 既定の分
  const extra = Array.from({ length: 25 }, (_, i) => ({ id: '0xm' + i, title: 'Proposal number ' + i, space: 'gmx.eth', state: 'active', start: 1, end: Math.floor((Date.parse(AT) + (30 + i) * H) / 1000),
    choices: ['Yes', 'No'], scores: [1, 0], scores_total: 1, votes: 1, quorum: 0 }));
  const w = world({ sn: { extra }, props: { GEMINI_KEY: 'test-key' } });
  let d = w.gas.get({ action: 'snap' }).snap;
  assert.equal(w.gem.calls.length, 1, 'Gemini は1回');
  assert.equal(w.gem.calls[0].length, 20, '20件まで');
  assert.ok(w.gem.calls[0].every(x => Object.keys(x).sort().join() === 'i,sp,t'), '渡すのは題と団体の名前だけ');
  assert.equal(w.gem.calls[0][0].t, 'Treasury Management: 35M ARB for the grants program', '投票中 (締め切りの近い順) から');
  const r1 = d.active.find(x => x.id === '0xr1');
  assert.equal(r1.ja, '和:Treasury Management: 35M ARB for the grants program');
  assert.equal(r1.sum, '説明:Arbitrum DAO');
  assert.equal(d.active.filter(x => x.ja).length, 20);
  assert.ok(file(w.gas, 'snap-tr.json')['0xr1'].ja);
  assert.equal(JSON.parse(w.gas.props.getProperty('PM_AI_DAY')).n, 1, '1日の上限に数える');
  // 次の回: 訳したものは送らない (残りの未訳だけ)
  w.clock.tick(3 * H);
  d = w.gas.get({ action: 'snap' }).snap;
  assert.equal(w.gem.calls.length, 2);
  assert.ok(!w.gem.calls[1].some(x => x.t === 'Treasury Management: 35M ARB for the grants program'));
  assert.equal(w.gem.calls[1].length, 25 + 3 + 1 + 1 - 20, '残り (投票中・これから・終わったもの)');
  assert.ok(d.active.every(x => x.ja));
  // 1日の残りが少ない (400回のうち 380回 使った) → 訳さない
  const b = world({ props: { GEMINI_KEY: 'test-key', PM_AI_DAY: JSON.stringify({ d: '2026-12-07', n: 380 }) } });
  d = b.gas.get({ action: 'snap' }).snap;
  assert.equal(b.gem.calls.length, 0);
  assert.equal(d.aiSkip, 1);
  assert.ok(d.active.every(x => !x.ja));
  // キーが無い
  const c = world();
  d = c.gas.get({ action: 'snap' }).snap;
  assert.equal(c.gem.calls.length, 0);
  assert.ok(d.active.every(x => !x.ja && !x.sum));
  // Gemini が落ちても投票は保存する
  const e = world({ props: { GEMINI_KEY: 'test-key' } });
  e.gem.down = true;
  d = e.gas.get({ action: 'snap' }).snap;
  assert.equal(d.active.length, 3);
  assert.match(d.aiErr, /Gemini 500/);
});

test('ガバナンス投票: 提案の本文はドライブのどのファイルにも残さない', () => {
  const w = world({ props: { GEMINI_KEY: 'test-key' } });
  w.gas.ctx.snapRecord_();
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  digest(w.gas);
  w.gas.get({ action: 'report', days: '7', parts: 'snap' });
  const files = w.gas.drive.folderFiles('ポリマーケット記録');
  assert.ok(files.length >= 2);
  for (const f of files) assert.ok(!String(f.content).includes(SNAP_BODY.slice(0, 20)), f.name);
  assert.ok(!JSON.stringify(w.gem.calls).includes(SNAP_BODY.slice(0, 20)), 'AI にも渡さない');
  assert.ok(!JSON.stringify(w.gas.mails).includes(SNAP_BODY.slice(0, 20)));
});

test('ガバナンス投票: 取りに行く間隔は170分 (force=1 でも10分以内は取らない)。落ちたら前回のまま errors。前回も無ければ ok:false と見張りの error', () => {
  const w = world();
  w.gas.get({ action: 'snap' });
  w.clock.tick(2 * H);
  w.gas.get({ action: 'snap' });
  assert.equal(w.sn.calls.length, 2, '2時間後はまだ取らない');
  w.gas.get({ action: 'snap', force: '1' });
  assert.equal(w.sn.calls.length, 4, 'force=1 は10分より古ければ取る');
  w.gas.get({ action: 'snap', force: '1' });
  assert.equal(w.sn.calls.length, 4);
  // 提案が落ちる → 前回のまま・errors
  w.clock.tick(3 * H);
  w.sn.down.proposals = true;
  let r = w.gas.get({ action: 'snap' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.snap.errors, ['投票の一覧']);
  assert.equal(r.snap.active.length, 3, '前回の投票のまま');
  assert.match(r.error, /Snapshot に接続できません/);
  w.clock.tick(3 * H);
  w.gas.ctx.hbRun_('snap', w.gas.ctx.snapRecord_);
  assert.equal(health(w.gas, 'snap').st, 'error');
  // スペースの確認だけ落ちる → 提案は取れる (見張りのスペースをそのまま使う)
  w.sn.down.proposals = false; w.sn.down.spaces = true;
  w.clock.tick(3 * H);
  r = w.gas.get({ action: 'snap' });
  assert.deepEqual(r.snap.errors, ['スペースの確認']);
  assert.equal(r.snap.active.length, 3);
  assert.deepEqual(r.snap.missing, ['curve.eth', 'eigenlayer.eth'], '見つからないスペースは前回のまま');
  // 前回も無く、全部落ちる
  const z = world({ sn: { down: { all: true } } });
  r = z.gas.get({ action: 'snap' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Snapshot に接続できません/);
  assert.equal(r.snap, null);
  z.gas.ctx.hbRun_('snap', z.gas.ctx.snapRecord_);
  assert.equal(health(z.gas, 'snap').st, 'error');
  // GraphQL の errors も失敗
  const g = world({ sn: { errors: true } });
  assert.equal(g.gas.get({ action: 'snap' }).ok, false);
});

test('ガバナンス投票: 見張るスペースの保存 (pmSnapSpaces)。合言葉が要る・形の違うものがあれば何も保存しない・30まで・次の取得から使う', () => {
  const w = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  let r = w.gas.post({ action: 'pmSnapSpaces', spaces: ['aavedao.eth'] });
  assert.equal(r.ok, false);
  assert.equal(r.needKey, true);
  assert.equal(w.gas.props.getProperty('SNAP_SPACES'), null);
  const key = 'himitsu-no-kotoba';
  r = w.gas.post({ key, action: 'pmSnapSpaces', spaces: ['aavedao.eth', 'Bad Space!'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /英小文字・数字/);
  assert.equal(w.gas.props.getProperty('SNAP_SPACES'), null, '何も保存しない');
  r = w.gas.post({ key, action: 'pmSnapSpaces', spaces: Array.from({ length: 31 }, (_, i) => 's' + i + '.eth') });
  assert.equal(r.ok, false);
  assert.match(r.error, /30までです/);
  assert.equal(w.gas.post({ key, action: 'pmSnapSpaces' }).ok, false, '一覧が無い');
  assert.equal(w.gas.post({ key, action: 'pmSnapSpaces', spaces: ['a'] }).ok, false, '1文字は短すぎる');
  r = w.gas.post({ key, action: 'pmSnapSpaces', spaces: [' ENS.eth ', 'ens.eth', 'gmx.eth'] });
  assert.deepEqual(J(r), { ok: true, spaces: ['ens.eth', 'gmx.eth'] }, '小文字にそろえて重なりは1つ');
  const g = w.gas.get({ action: 'snap', key });
  assert.deepEqual(w.sn.calls[0].vars.ids, ['ens.eth', 'gmx.eth']);
  assert.deepEqual(g.spaces, ['ens.eth', 'gmx.eth']);
  assert.deepEqual(g.snap.active.map(x => x.id), [], 'ENS と GMX には投票中が無い');
  assert.deepEqual(g.snap.upcoming.map(x => x.id), ['0xe1']);
});

test('ガバナンス投票の通知: 初めての回は覚えるだけ。新しく始まったお金に関わる投票 → 1通 (1件1回)。snapAll で全部。オフ・送り先なし・急変の通知オフなら送らない', () => {
  const w = world();
  w.gas.ctx.snapRecord_();
  assert.equal(snapMails(w.gas).length, 0, '初めての回は今ある投票を覚えるだけ');
  const add = (id, title) => w.sn.world.extra = (w.sn.world.extra || []).concat([{ id, title, space: 'aavedao.eth', state: 'active', start: Math.floor(w.clock.now / 1000),
    end: Math.floor((w.clock.now + 2 * DAY) / 1000), choices: ['For', 'Against'], scores: [3, 1], scores_total: 4, votes: 2, quorum: 0 }]);
  add('0xn1', 'Distribute 10M AAVE in staking rewards'); add('0xn2', 'Elect the new security council');
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  let m = snapMails(w.gas);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /^【ポリマーケット】ガバナンス投票: Aave Distribute 10M AAVE in staking rewards$/);
  assert.match(m[0].body, /・\[Aave\] Distribute 10M AAVE in staking rewards\n  分類: トークン配布 ／ 締め切り 12\/9 10:00 \(あと45時間\) ／ いま「For」75%\n  https:\/\/snapshot\.box\/#\/s:aavedao\.eth\/proposal\/0xn1/);
  assert.ok(!/security council/.test(m[0].body), 'お金に関わらない投票は送らない (snapAll オフ)');
  assert.match(m[0].htmlBody, /Snapshot で見る/);
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  assert.equal(snapMails(w.gas).length, 1, '同じ投票は1回だけ');
  // snapAll: 全部
  w.gas.post({ action: 'pmConfig', notify: { snapAll: true } });
  add('0xn3', 'Elect the new security council (round 2)');
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  m = snapMails(w.gas);
  assert.equal(m.length, 2);
  assert.match(m[1].subject, /security council \(round 2\)/);
  // オフ
  w.gas.post({ action: 'pmConfig', notify: { snap: false } });
  add('0xn4', 'Fee switch v2');
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  assert.equal(snapMails(w.gas).length, 2);
  // 急変の通知オフ・送り先なし
  w.gas.post({ action: 'pmConfig', notify: 'reset' });
  w.gas.props.setProperty('PM_ALERT_ON', '0');
  add('0xn5', 'Treasury diversification');
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  w.gas.props.deleteProperty('PM_ALERT_ON'); w.gas.props.deleteProperty('MAIL_TO');
  add('0xn6', 'Grant for builders');
  w.clock.tick(3 * H);
  w.gas.ctx.snapRecord_();
  assert.equal(snapMails(w.gas).length, 2);
});

test('SEC の届出: ETF の全文検索 (5回) と会社 (残りの7回)。同じ届出 (受付番号) は1つに・言葉はまとめる・期間と種類で絞る・Form 4 や30日より前は入れない', () => {
  const { gas, se } = world();
  const r = gas.get({ action: 'sec' });
  assert.equal(r.ok, true);
  assert.equal(r.version, gas.C.GAS_VERSION);
  assert.equal(se.calls.length, 12, '1回に12まで');
  const efts = se.calls.filter(c => c.kind === 'efts');
  assert.equal(efts.length, 5);
  const u = new URL(efts[0].url);
  assert.equal(u.searchParams.get('q'), 'bitcoin');
  assert.equal(u.searchParams.get('forms'), 'S-1,N-1A,8-A12B,424B1,424B2,424B3,424B4,424B5', '19b-4 は全文検索に無いので頼まない');
  assert.deepEqual([u.searchParams.get('dateRange'), u.searchParams.get('startdt'), u.searchParams.get('enddt')], ['custom', '2026-11-07', '2026-12-07']);
  assert.equal(new URL(efts[4].url).searchParams.get('q'), 'litecoin OR dogecoin OR hyperliquid OR staking OR "digital asset" OR crypto');
  const d = r.sec;
  assert.deepEqual(d.etf.map(x => [x.d, x.form, x.name, x.q]), [
    ['2026-12-06', 'S-1', 'Fidelity Hyperliquid Fund', 'BTC・その他'],
    ['2026-12-05', '8-A12B', 'Yorkville America Investment Trust', 'BTC・ETH'],
    ['2026-12-03', '424B3', 'Grayscale Solana Staking ETF (GSOL)', 'SOL・その他'],
    ['2026-12-02', 'S-1/A', 'Canary Staked INJ ETF', 'BTC・その他'],
    ['2026-12-02', 'S-1/A', 'VS Trust (SVIX, UVIX)', 'BTC'],
    ['2026-11-17', 'S-1', 'Bitwise Zcash ETF', 'BTC・その他'],
  ], '別紙の重なり (VS Trust 3件・Bitwise 4件) は1つ。40日前と 10-Q は入らない');
  assert.deepEqual(J(d.etf[0]), { d: '2026-12-06', form: 'S-1', name: 'Fidelity Hyperliquid Fund', cik: '2166612', q: 'BTC・その他',
    url: 'https://www.sec.gov/Archives/edgar/data/2166612/000119312526488243/0001193125-26-488243-index.htm', adsh: '0001193125-26-488243' });
  assert.deepEqual(d.cos.map(x => [x.d, x.form, x.name]), [
    ['2026-12-06', '8-K', 'Strategy Inc (MSTR)'], ['2026-12-05', '8-K', 'Coinbase Global, Inc. (COIN)'], ['2026-12-04', '424B5', 'Strategy Inc (MSTR)'],
    ['2026-12-01', 'SCHEDULE 13G', 'Galaxy Digital Inc. (GLXY)'], ['2026-11-27', 'SC 13G/A', 'Coinbase Global, Inc. (COIN)'], ['2026-11-25', '10-Q', 'Circle Internet Group, Inc. (CRCL)'],
    ['2026-11-17', '10-Q', 'MARA Holdings, Inc. (MARA)'],
  ], 'Form 4 と30日より前は入れない。Riot は次の回');
  assert.ok(!se.calls.some(c => /CIK0001167419/.test(c.url)), 'Riot (8番目) はこの回は取らない');
  assert.deepEqual(r.ciks, ['1679788', '1050446', '1876042', '1783879', '1859392', '2055592', '1507605', '1167419']);
  assert.equal(d.ciks.find(x => x.cik === '1167419').n, 'Riot Platforms (RIOT)', 'まだ取っていない会社は初期値の名前');
  // 次の回 (6時間後): 前に取ってから長いもの (まだの Riot) から
  gas.clock.tick(6 * H);
  const before = se.calls.length;
  const d2 = gas.get({ action: 'sec' }).sec;
  const subs = se.calls.slice(before).filter(c => c.kind === 'subs').map(c => c.url.match(/CIK(\d+)/)[1]);
  assert.equal(subs[0], '0001167419');
  assert.equal(subs.length, 7);
  assert.deepEqual(d2.cos.filter(x => /RIOT/.test(x.name)).map(x => x.form), ['10-Q']);
  assert.equal(d2.cos.filter(x => /MSTR/.test(x.name) && x.form === '8-K').length, 1, '重ならない');
});

test('SEC の届出: User-Agent を必ず付ける (既定は名乗りだけでメールアドレスなし)。Script Property SEC_UA で上書き。コードにメールアドレスを書かない', () => {
  const { gas, se } = world();
  gas.get({ action: 'sec' });
  assert.ok(se.ua.length && se.ua.every(x => x === 'market-notes/1.0 (personal research; contact via app owner)'));
  const b = world({ props: { SEC_UA: 'my-notes/2.0 (owner contact)\n' } });
  b.gas.get({ action: 'sec' });
  assert.ok(b.se.ua.every(x => x === 'my-notes/2.0 (owner contact)'), '改行は外す');
  const code = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');
  assert.equal((code.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).length, 0, 'Code.gs にメールアドレスが無い');
});

test('SEC の届出: 届出の種類のやさしい説明', () => {
  const { gas } = world();
  const ja = f => gas.ctx.secFormJa_(f);
  assert.equal(ja('S-1'), '新規上場・ETF の申請書');
  assert.equal(ja('S-1/A'), '申請書の修正');
  assert.equal(ja('8-K'), '重要な出来事の報告');
  assert.equal(ja('8-K/A'), '重要な出来事の報告');
  assert.equal(ja('10-Q'), '四半期報告');
  assert.equal(ja('10-K'), '年次報告');
  assert.equal(ja('424B3'), '募集の条件の確定 (上場直前のことが多い)');
  assert.equal(ja('8-A12B'), '取引所への上場登録 (上場がかなり近い合図)');
  assert.equal(ja('19b-4'), '取引所の規則変更の申請 (ETF 承認の手続き)');
  assert.equal(ja('SC 13G/A'), '大株主の保有報告');
  assert.equal(ja('SCHEDULE 13D'), '大株主の保有報告');
  assert.equal(ja('N-1A'), '投資信託 (ETF) の登録届出書');
  assert.equal(ja('4'), '');
  assert.equal(gas.ctx.secIsCryptoEtf_('Fidelity Hyperliquid Fund'), true);
  assert.equal(gas.ctx.secIsCryptoEtf_('VS Trust (SVIX, UVIX)'), false);
  assert.equal(gas.ctx.secIsCryptoEtf_('Coinbase Global, Inc.'), false);
});

test('SEC の届出: 読み取りの文 (1週間の件数を資産ごと・上場が近い合図・新しい申請・見張っている会社の大事な届出)', () => {
  const { gas } = world();
  assert.deepEqual(gas.get({ action: 'sec' }).sec.read, [
    'この1週間の暗号資産の ETF に関わる届出は 5件 (BTC 4件・ETH 1件・SOL 1件・その他 3件)',
    '上場が近い合図: Yorkville America Investment Trust が 8-A12B (取引所への上場登録) を出しました (12/5)',
    '上場が近い合図: Grayscale Solana Staking ETF (GSOL) が 424B3 (募集の条件の確定) を出しました (12/3)',
    '新しい ETF の申請 (S-1): Fidelity Hyperliquid Fund',
    'Strategy Inc (MSTR): 8-K 重要な出来事の報告 (12/6)',
    'Coinbase Global, Inc. (COIN): 8-K 重要な出来事の報告 (12/5)',
    'Circle Internet Group, Inc. (CRCL): 10-Q 四半期報告 (11/25)',
  ]);
});

test('SEC の届出: 落ちた部分は前回のまま errors。全部落ちたら前回のまま (見張りは error)。前回も無ければ ok:false', () => {
  const w = world();
  w.gas.get({ action: 'sec' });
  w.clock.tick(6 * H);
  w.se.down.efts = true;
  let r = w.gas.get({ action: 'sec' });
  assert.deepEqual(r.sec.errors, ['ETF の検索']);
  assert.equal(r.sec.etf.length, 6, 'ETF は前回のまま');
  assert.deepEqual(J(r.sec.parts), { etf: 'error', cos: 'ok' }, 'ETF の失敗 (5xx) で会社は止まらない');
  assert.match(r.error, /ETF の検索: HTTP 500/, '思わぬ失敗 (5xx) は見張りの失敗にする');
  w.se.down.efts = false; w.se.down['cik:1050446'] = true;
  w.clock.tick(12 * H);
  r = w.gas.get({ action: 'sec' });
  assert.deepEqual(r.sec.errors, ['会社の届出 (1社)']);
  assert.ok(r.sec.cos.some(x => /MSTR/.test(x.name)), '落ちた会社は前回のまま');
  w.se.down.all = true;
  w.clock.tick(6 * H);
  r = w.gas.get({ action: 'sec' });
  assert.equal(r.ok, true);
  assert.match(r.error, /SEC \(EDGAR\) に接続できません/);
  assert.equal(r.sec.etf.length, 6);
  w.clock.tick(6 * H);
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  assert.equal(health(w.gas, 'sec').st, 'error');
  const z = world({ se: { down: { all: true } } });
  r = z.gas.get({ action: 'sec' });
  assert.equal(r.ok, false);
  assert.equal(r.sec, null);
  assert.match(r.error, /SEC \(EDGAR\) に接続できません/);
});

test('SEC の届出: 見張る会社の保存 (pmSecCiks)。合言葉が要る・数字だけ (先頭の0は外す)・30まで・形の違うものがあれば何も保存しない', () => {
  const w = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  const key = 'himitsu-no-kotoba';
  assert.equal(w.gas.post({ action: 'pmSecCiks', ciks: ['1'] }).needKey, true);
  let r = w.gas.post({ key, action: 'pmSecCiks', ciks: ['1679788', 'COIN'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /CIK は数字だけ/);
  assert.equal(w.gas.props.getProperty('SEC_CIKS'), null);
  assert.equal(w.gas.post({ key, action: 'pmSecCiks', ciks: ['12345678901'] }).ok, false, '11桁');
  assert.equal(w.gas.post({ key, action: 'pmSecCiks', ciks: ['0'] }).ok, false);
  assert.equal(w.gas.post({ key, action: 'pmSecCiks', ciks: Array.from({ length: 31 }, (_, i) => String(i + 1)) }).ok, false);
  r = w.gas.post({ key, action: 'pmSecCiks', ciks: ['0001679788', '1679788', ' 1740604 '] });
  assert.deepEqual(J(r), { ok: true, ciks: ['1679788', '1740604'] });
  const g = w.gas.get({ action: 'sec', key });
  assert.deepEqual(g.ciks, ['1679788', '1740604']);
  assert.deepEqual(g.sec.ciks.map(x => x.n), ['Coinbase Global, Inc. (COIN)', 'CIK 1740604'], '見つからない会社 (404) は番号のまま');
  assert.deepEqual(g.sec.errors, ['会社の届出 (1社)']);
});

test('SEC の届出の通知: 初めての回は覚えるだけ。ETF の 8-A12B・424B、初めて見る暗号資産の ETF の S-1 → 1通 (1件1回)。会社の 8-K は sec8k の時だけ。オフなら送らない', () => {
  const w = world();
  w.gas.ctx.secRecord_();
  assert.equal(secMails(w.gas).length, 0, '初めての回は覚えるだけ');
  const day = t => new Date(t + 9 * H).toISOString().slice(0, 10);
  const etf = (adsh, cik, name, form, kw) => ({ adsh, cik, name: name + '  (CIK ' + cik + ')', form, root: form === 'S-1/A' ? 'S-1' : form, d: day(w.clock.now), kw: kw || ['bitcoin'], files: 1 });
  w.se.world.extraEtf = [
    etf('0000000001-26-000001', '0003000001', 'Example Bitcoin ETF', '8-A12B'),
    etf('0000000001-26-000002', '0003000002', 'New Solana Staking ETF', 'S-1', ['solana']),
    etf('0000000001-26-000003', '0002166612', 'Fidelity Hyperliquid Fund', 'S-1'),   // もう S-1 を見た会社
    etf('0000000001-26-000004', '0003000003', 'Example Bitcoin ETF II', 'S-1/A'),
  ];
  w.se.world.extraCos = { 1679788: { name: 'Coinbase Global, Inc.', tickers: ['COIN'], f: [{ d: day(w.clock.now), form: '8-K', adsh: '0001679788-26-999999' }] } };
  w.clock.tick(6 * H);
  w.gas.ctx.secRecord_();
  let m = secMails(w.gas);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /^【ポリマーケット】SEC の届出: Example Bitcoin ETF 8-A12B ほか1件$/);
  assert.match(m[0].body, /・上場が近い合図: Example Bitcoin ETF\n  8-A12B = 取引所への上場登録 \(上場がかなり近い合図\) ／ 2026-12-07 ／ 言葉: BTC\n  https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/3000001\/000000000126000001\/0000000001-26-000001-index\.htm/);
  assert.match(m[0].body, /・新しい ETF の申請: New Solana Staking ETF/);
  assert.ok(!/Fidelity|II|Coinbase/.test(m[0].body), '前に S-1 を見た会社・S-1/A・会社の 8-K (sec8k オフ) は送らない');
  w.clock.tick(6 * H);
  w.gas.ctx.secRecord_();
  assert.equal(secMails(w.gas).length, 1, '同じ届出は1回だけ');
  // sec8k: 見張っている会社の 8-K
  w.gas.post({ action: 'pmConfig', notify: { sec8k: true } });
  w.se.world.extraCos = { 1050446: { name: 'Strategy Inc', tickers: ['MSTR'], f: [{ d: day(w.clock.now), form: '8-K', adsh: '0001050446-26-999999' }] } };
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();   // 会社は1回に7社なので2回で全部
  m = secMails(w.gas);
  assert.equal(m.length, 2);
  assert.match(m[1].body, /・見張っている会社: Strategy Inc \(MSTR\)\n  8-K = 重要な出来事の報告/);
  // オフ
  w.gas.post({ action: 'pmConfig', notify: { sec: false } });
  w.se.world.extraEtf = w.se.world.extraEtf.concat([etf('0000000001-26-000009', '0003000009', 'Another Ether ETF', '424B3', ['ether'])]);
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();
  assert.equal(secMails(w.gas).length, 2);
});

test('毎朝のまとめ: 「■■ ガバナンス投票 (Snapshot)」「■■ SEC の届出」(ニュース・資金調達の後)。オフ (dSnap・dSec) なら出さない。記録が無ければ出さない', () => {
  let w = world();
  let m = digest(w.gas);
  assert.ok(!/ガバナンス投票|SEC の届出/.test(m.body), '記録が無ければ出さない');
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  m = digest(w.gas);
  assert.match(m.body, /■■ ガバナンス投票 \(Snapshot\)\n・見張っている 12の団体で、いま投票中の提案が 3件/);
  assert.match(m.body, /・\[Arbitrum DAO\] Treasury Management: 35M ARB for the grants program \(あと10時間・「For」70%\)\n  https:\/\/snapshot\.box\/#\/s:arbitrumfoundation\.eth\/proposal\/0xr1/);
  assert.match(m.body, /■■ SEC の届出\n・この1週間の暗号資産の ETF に関わる届出は 5件/);
  assert.match(m.body, /・2026-12-06 Fidelity Hyperliquid Fund — S-1 新規上場・ETF の申請書\n  https:\/\/www\.sec\.gov\//);
  assert.ok(m.body.indexOf('■■ ガバナンス投票') < m.body.indexOf('■■ SEC の届出'));
  assert.ok(m.body.indexOf('■■ SEC の届出') < m.body.indexOf('■ 記録の状況'));
  assert.match(m.htmlBody, /🗳 ガバナンス投票 \(Snapshot\)/);
  assert.match(m.htmlBody, /🏛 SEC の届出/);
  w.gas.post({ action: 'pmConfig', notify: { dSnap: false, dSec: false } });
  m = digest(w.gas);
  assert.ok(!/ガバナンス投票|SEC の届出/.test(m.body));
  // 投票中もこれからも無ければ投票の欄は出さない
  w = world({ sn: { proposals: [] } });
  w.gas.ctx.snapRecord_();
  assert.ok(!/■■ ガバナンス投票/.test(digest(w.gas).body));
});

test('レポート: parts snap →「## 18. ガバナンス投票 (Snapshot)」・sec →「## 19. SEC の届出 (EDGAR)」(既定に入る)', () => {
  const w = world({ props: { GEMINI_KEY: 'test-key' } });
  let t = w.gas.get({ action: 'report', days: '7', parts: 'snap,sec' }).text;
  assert.match(t, /## 18\. ガバナンス投票 \(Snapshot\)\n\(まだ記録がありません\)/);
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  t = w.gas.get({ action: 'report', days: '7', parts: 'snap,sec' }).text;
  assert.match(t, /\| Arbitrum DAO \| 和:Treasury Management: 35M ARB for the grants program \(Treasury Management: 35M ARB for the grants program\) \| active \| 2026-12-07 20:00 \| For 70% \| 33 \| トレジャリー \|/);
  assert.match(t, /\| Aave \| 和:Update risk parameters for WETH .*\| closed \|/);
  assert.match(t, /## 19\. SEC の届出 \(EDGAR\)\n.*19b-4 は EDGAR の全文検索に無い/);
  assert.match(t, /### ETF の申請\n\| 日付 \| 届出 \| 意味 \| 出した人 \| 言葉 \|/);
  assert.match(t, /\| 2026-12-05 \| 8-A12B \| 取引所への上場登録 \(上場がかなり近い合図\) \| Yorkville America Investment Trust \| BTC・ETH \|/);
  assert.ok(!/Bitwise Zcash/.test(t), '7日より前は入れない');
  assert.match(t, /### 見張っている会社\n/);
  const all = w.gas.get({ action: 'report', days: '7' }).text;
  assert.match(all, /## 18\. ガバナンス投票/);
  assert.match(all, /## 19\. SEC の届出/);
});

test('doGet snap・sec: 合言葉が要る', () => {
  const { gas } = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  for (const a of ['snap', 'sec']) {
    const r0 = gas.get({ action: a });
    assert.equal(r0.ok, false);
    assert.equal(r0.needKey, true);
    assert.equal(r0[a], undefined);
    const r = gas.get({ action: a, key: 'himitsu-no-kotoba' });
    assert.equal(r.ok, true, a);
    assert.ok(r[a], a);
  }
});

test('定期の取得と見張り: SIDE_JOBS に snap (180分)・sec (360分)。HEALTH_JOBS に2つ。ほかが動いたばかりなら時間になったものだけ動く', () => {
  const { gas, clock } = world();
  assert.deepEqual(J(run(gas, 'SIDE_JOBS.slice(-4, -2).map(function (j) { return [j.k, j.every]; })')), [['snap', 180], ['sec', 360]]);
  const hj = k => gas.get({ action: 'health' }).health.jobs.find(j => j.k === k);
  assert.deepEqual([hj('snap').n, hj('snap').every, hj('sec').n, hj('sec').every], ['ガバナンス投票 (Snapshot)', '3時間ごと', 'SEC の届出 (EDGAR)', '6時間ごと']);
  const others = ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'cot', 'btcnet', 'cm', 'l2', 'agent', 'x402eco'];
  const put = o => gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.assign(Object.fromEntries(others.map(k => [k, clock.now])), o)));
  put({ snap: clock.now - 2 * H, sec: clock.now - 5 * H });
  assert.equal(gas.ctx.pmSideJobs_(), null);
  put({ snap: clock.now - 3 * H + 30000, sec: clock.now - 5 * H });
  assert.equal(gas.ctx.pmSideJobs_(), 'snap');
  put({ snap: clock.now, sec: clock.now - 6 * H });
  assert.equal(gas.ctx.pmSideJobs_(), 'sec');
  assert.equal(hj('snap').st, 'ok');
  assert.equal(hj('sec').st, 'ok');
});

const offline = async () => { throw new TypeError('offline'); };
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} };
const openNews = async (w, extra) => {
  const app = await openApp(Object.assign({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState }, extra || {}));
  app.run('switchTab("news")');
  for (let i = 0; i < 10; i++) await app.settle();
  return app;
};
const txt = (app, sel) => app.doc.querySelector(sel).textContent.replace(/\s+/g, ' ');

test('アプリ: ニュースタブの上に2つの囲み (投票は開いて・届出は閉じて)。投票の行 (団体・題・残り時間・多い選択肢と帯・投票数・定足数・リンク)・絞り込み・分類', async () => {
  const w = world({ props: { GEMINI_KEY: 'test-key' } });
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  const app = await openNews(w);
  try {
    const tab = app.doc.querySelector('#tab-news');
    const sx = tab.querySelector('#sxArea');
    assert.ok(sx.compareDocumentPosition(tab.querySelector('#nwList')) & 4, 'ニュースの一覧より上');
    assert.equal(app.doc.querySelector('#snBox').open, true);
    assert.equal(app.doc.querySelector('#seBox').open, false);
    assert.match(txt(app, '#snBox > summary'), /🗳 ガバナンス投票 \(Snapshot\)/);
    assert.match(txt(app, '#seBox > summary'), /🏛 SEC の届出/);
    assert.deepEqual([...app.doc.querySelectorAll('#snFilter [data-snf]')].map(b => b.textContent), ['投票中 3', 'これから 1', '最近終わった 1']);
    assert.equal(app.doc.querySelectorAll('#snRead li').length, 5);
    const rows = () => [...app.doc.querySelectorAll('#snList [data-snid]')].map(r => r.dataset.snid);
    assert.deepEqual(rows(), ['0xr1', '0xa1', '0xu1']);
    const r1 = txt(app, '#snList [data-snid="0xr1"]');
    assert.match(r1, /Arbitrum DAO\s*あと10時間\s*トレジャリー/);
    assert.match(r1, /和:Treasury Management: 35M ARB for the grants program/);
    assert.match(r1, /説明:Arbitrum DAO/);
    assert.match(r1, /いま多い:「For」 70%/);
    assert.match(r1, /投票 33人/);
    assert.ok(!/定足数/.test(r1), '定足数が 0 なら出さない');
    assert.ok(app.doc.querySelector('#snList [data-snid="0xr1"]').classList.contains('nw-hot'), '48時間以内に締め切る');
    assert.ok(app.doc.querySelector('#snList [data-snid="0xr1"] .pm-tag.sn-money'));
    assert.equal(app.doc.querySelector('#snList [data-snid="0xr1"] .sn-bar i').style.width, '70%');
    const a1 = txt(app, '#snList [data-snid="0xa1"]');
    assert.match(a1, /定足数 100%/, '80万 ÷ 32万 → 100% まで');
    const u1 = txt(app, '#snList [data-snid="0xu1"]');
    assert.match(u1, /あと3日\s*手数料/);
    assert.match(u1, /定足数 100%/);
    assert.equal(app.doc.querySelector('#snList [data-snid="0xu1"] a.nw-go').getAttribute('href'), 'https://snapshot.box/#/s:uniswapgovernance.eth/proposal/0xu1');
    // 絞り込み
    app.doc.querySelector('#snFilter [data-snf="upcoming"]').click();
    assert.deepEqual(rows(), ['0xe1']);
    assert.match(txt(app, '#snList [data-snid="0xe1"]'), /12\/8 から.*まだ票がありません/);
    app.doc.querySelector('#snFilter [data-snf="recent"]').click();
    assert.deepEqual(rows(), ['0xa2']);
    assert.match(txt(app, '#snList [data-snid="0xa2"]'), /12\/4 に終了.*結果:「For」 99%/);
    app.doc.querySelector('#snFilter [data-snf="active"]').click();
    app.doc.querySelector('#snTags [data-sntag="手数料"]').click();
    assert.deepEqual(rows(), ['0xu1']);
    app.doc.querySelector('#snTags [data-sntag="トークン配布"]').click();
    assert.match(app.text('#snList'), /この分類の投票はありません/);
    app.doc.querySelector('#snTags [data-sntag=""]').click();
    assert.equal(rows().length, 3);
    assert.ok(app.win.localStorage.getItem('sn_cache_v1'));
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 未訳の題は原文と「未訳」。SEC の囲み (ETF の申請・見張っている会社・届出の説明・絞り込み)', async () => {
  const w = world();
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  const app = await openNews(w);
  try {
    const r1 = txt(app, '#snList [data-snid="0xr1"]');
    assert.match(r1, /Treasury Management: 35M ARB for the grants program 未訳/);
    app.doc.querySelector('#seBox').open = true;
    assert.equal(app.doc.querySelectorAll('#seRead li').length, 7);
    const etf = [...app.doc.querySelectorAll('#seEtf .se-row')];
    assert.equal(etf.length, 6);
    assert.match(etf[1].textContent.replace(/\s+/g, ' '), /12\/5 8-A12B 取引所への上場登録 \(上場がかなり近い合図\) Yorkville America Investment Trust BTC・ETH/);
    assert.ok(etf[1].classList.contains('se-near'));
    assert.equal(etf[0].querySelector('a').getAttribute('href'), 'https://www.sec.gov/Archives/edgar/data/2166612/000119312526488243/0001193125-26-488243-index.htm');
    app.doc.querySelector('#seFilter [data-sef="near"]').click();
    assert.deepEqual([...app.doc.querySelectorAll('#seEtf .se-row b')].map(b => b.textContent), ['8-A12B', '424B3']);
    app.doc.querySelector('#seFilter [data-sef="s1"]').click();
    assert.deepEqual([...app.doc.querySelectorAll('#seEtf .se-row b')].map(b => b.textContent), ['S-1', 'S-1']);
    const cos = [...app.doc.querySelectorAll('#seCos .se-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
    assert.equal(cos.length, 7);
    assert.match(cos[0], /12\/6 8-K 重要な出来事の報告 Strategy Inc \(MSTR\)/);
    assert.match(cos[3], /SCHEDULE 13G 大株主の保有報告 Galaxy Digital Inc\. \(GLXY\)/);
    assert.match(app.text('#seBox'), /19b-4.*EDGAR の全文検索に入らない/);
    assert.ok(app.win.localStorage.getItem('se_cache_v1'));
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 外から来る文字はエスケープ・http(s) 以外のリンクは付けない', async () => {
  const w = world({ sn: { proposals: [{ id: '0xbad', title: '<img src=x onerror=alert(1)>Fee <b>grab</b>', space: 'aavedao.eth', state: 'active', start: 1,
    end: Math.floor((Date.parse(AT) + 5 * H) / 1000), choices: ['<i>Yes</i>', 'No'], scores: [2, 1], scores_total: 3, votes: 3, quorum: 0, link: 'javascript:alert(1)' }],
    spaces: { 'aavedao.eth': 'Aave <script>' } } });
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  // サーバーの控えを直接書きかえて、変なリンクと名前を入れる
  const s = JSON.parse(w.gas.ctx.pmRead_('sec-latest.json'));
  s.etf[0].name = '<b>Evil</b> Fund'; s.etf[0].url = 'javascript:alert(1)';
  w.gas.ctx.pmWrite_('sec-latest.json', JSON.stringify(s));
  const app = await openNews(w);
  try {
    const row = app.doc.querySelector('#snList [data-snid="0xbad"]');
    assert.equal(row.querySelector('img'), null);
    assert.equal(row.querySelector('b').textContent, '66.7%', '太字は割合だけ');
    assert.match(row.textContent, /<img src=x onerror=alert\(1\)>Fee <b>grab<\/b>/);
    assert.match(row.textContent, /「<i>Yes<\/i>」/);
    assert.match(row.textContent, /Aave <script>/);
    assert.equal(row.querySelector('a.nw-go').getAttribute('href'), 'https://snapshot.box/#/s:aavedao.eth/proposal/0xbad', 'javascript: のリンクは使わずに作り直す');
    const e0 = app.doc.querySelector('#seEtf .se-row');
    assert.equal(e0.querySelector('a'), null, 'http(s) 以外はリンクにしない');
    assert.equal(e0.querySelectorAll('b').length, 1);
    assert.match(e0.textContent, /<b>Evil<\/b> Fund/);
    for (const a of app.doc.querySelectorAll('#sxArea a')) assert.match(a.getAttribute('href'), /^https?:\/\//);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 見張るスペース・会社を変える (正しい形だけ送る。合言葉つき。結果を表示)', async () => {
  const w = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  const app = await openNews(w, { state: { projects: [], settings: { gasUrl: GAS_URL, gasKey: 'himitsu-no-kotoba', gasAuto: false }, deleted: {} } });
  try {
    const items = () => [...app.doc.querySelectorAll('#snSpaces .sx-item')].map(x => x.textContent.replace(/\s+/g, ' ').trim());
    assert.equal(items().length, 14);
    assert.match(items()[0], /^Aave \(aavedao\.eth\)/);
    assert.match(items().find(x => /curve/.test(x)), /curve\.eth ・ 見つかりません/);
    // 形が違う → 送らない
    app.doc.querySelector('#snAdd').value = 'Bad Space!';
    app.doc.querySelector('#snAddBtn').click();
    await app.settle();
    assert.match(app.text('#snMsg'), /英小文字・数字/);
    assert.equal(w.gas.props.getProperty('SNAP_SPACES'), null);
    app.doc.querySelector('#snAdd').value = 'Morpho.eth';
    app.doc.querySelector('#snAddBtn').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.equal(JSON.parse(w.gas.props.getProperty('SNAP_SPACES')).length, 15);
    assert.equal(JSON.parse(w.gas.props.getProperty('SNAP_SPACES'))[14], 'morpho.eth');
    assert.match(app.text('#snMsg'), /保存しました/);
    assert.equal(app.doc.querySelector('#snAdd').value, '');
    app.doc.querySelector('#snSpaces [data-snrm="curve.eth"]').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.ok(!JSON.parse(w.gas.props.getProperty('SNAP_SPACES')).includes('curve.eth'));
    // 会社
    app.doc.querySelector('#seAdd').value = 'COIN';
    app.doc.querySelector('#seAddBtn').click();
    await app.settle();
    assert.match(app.text('#seMsg'), /CIK は数字だけ/);
    assert.equal(w.gas.props.getProperty('SEC_CIKS'), null);
    app.doc.querySelector('#seAdd').value = '0001740604';
    app.doc.querySelector('#seAddBtn').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.deepEqual(JSON.parse(w.gas.props.getProperty('SEC_CIKS')).slice(-1), ['1740604']);
    assert.match(app.text('#seCiks'), /CIK 1740604/);
    app.doc.querySelector('#seCiks [data-sexrm="1167419"]').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.ok(!JSON.parse(w.gas.props.getProperty('SEC_CIKS')).includes('1167419'));
    // 合言葉が違うと保存できない (案内を出す)
    app.run('state.settings.gasKey = "chigau"');
    app.doc.querySelector('#seAdd').value = '1';
    app.doc.querySelector('#seAddBtn').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.ok(!JSON.parse(w.gas.props.getProperty('SEC_CIKS')).includes('1'));
    assert.notEqual(app.text('#seMsg'), '');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 状態 — サーバー未設定・取得できない・前回の控え (端末)', async () => {
  let app = await openApp({ fetch: offline, state: { projects: [], settings: { gasAuto: false }, deleted: {} } });
  try {
    app.run('switchTab("news")');
    for (let i = 0; i < 4; i++) await app.settle();
    assert.match(app.text('#snList'), /設定でサーバー \(Apps Script\) の URL を入れると表示されます/);
    assert.match(app.text('#seEtf'), /設定でサーバー/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  const z = world({ sn: { down: { all: true } }, se: { down: { all: true } } });
  app = await openNews(z);
  try {
    assert.match(app.text('#snList'), /取得できませんでした: Snapshot に接続できません/);
    assert.match(app.text('#seEtf'), /取得できませんでした: SEC \(EDGAR\) に接続できません/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  const y = world();
  y.gas.ctx.snapRecord_(); y.gas.ctx.secRecord_();
  const snc = { snap: J(y.gas.ctx.snapCache_()), spaces: null }, sec = { sec: J(y.gas.ctx.secCache_()), ciks: null };
  for (const f of ['snap-latest.json', 'sec-latest.json']) y.gas.ctx.pmWrite_(f, 'null');
  y.sn.down.all = true; y.se.down.all = true;
  app = await openNews(y, { storage: { sn_cache_v1: JSON.stringify(snc), se_cache_v1: JSON.stringify(sec) } });
  try {
    assert.equal(app.doc.querySelectorAll('#snList [data-snid]').length, 3, '前回の内容を出す');
    assert.match(app.text('#snInfo'), /最新の取得に失敗しました/);
    assert.equal(app.doc.querySelectorAll('#seEtf .se-row').length, 6);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

const openHome = async w => { const app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState }); for (let i = 0; i < 10; i++) await app.settle(); return app; };
const hiRows = app => [...app.doc.querySelectorAll('#hmHi [data-hi]')].map(r => ({ k: r.dataset.hi, jump: r.dataset.jump, t: r.textContent.replace(/\s+/g, ' ') }));

test('アプリ: 今日の注目 — 24時間以内に締め切るお金に関わる投票・3日以内の ETF の 8-A12B/424B・2日以内の暗号資産の ETF の S-1', async () => {
  const w = world();
  w.gas.ctx.snapRecord_(); w.gas.ctx.secRecord_();
  const app = await openHome(w);
  try {
    const rows = hiRows(app).filter(r => ['snap', 'sec', 'secs1'].includes(r.k));
    assert.deepEqual(rows.map(r => r.k).sort(), ['sec', 'secs1', 'snap']);
    const sn = rows.find(r => r.k === 'snap');
    assert.match(sn.t, /Arbitrum DAO: 投票の締め切りが近づいています.*Treasury Management: 35M ARB for the grants program ・ あと10時間 ・ いま「For」70%/);
    assert.equal(sn.jump, 'news');
    assert.ok(!rows.some(r => /Deploy Aave/.test(r.t)), 'お金に関わらない投票は出さない');
    assert.match(rows.find(r => r.k === 'sec').t, /Yorkville America Investment Trust: 上場が近い合図 \(8-A12B\)/);
    assert.ok(!rows.some(r => /Grayscale Solana/.test(r.t)), '424B3 は4日前なので出さない');
    assert.match(rows.find(r => r.k === 'secs1').t, /新しい ETF の申請: Fidelity Hyperliquid Fund/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 設定 (通知・毎朝のまとめ)・記録をAIに渡す (snap・sec)・用語', async () => {
  const w = world();
  const app = await openHome(w);
  try {
    for (const k of ['snap', 'snapAll', 'sec', 'sec8k', 'dSnap', 'dSec']) assert.ok(app.doc.querySelector(`[data-ntf="${k}"]`), k);
    assert.deepEqual(J(run(w.gas, '[NTF_SPEC.snap, NTF_SPEC.snapAll, NTF_SPEC.dSnap, NTF_SPEC.sec, NTF_SPEC.sec8k, NTF_SPEC.dSec]')), [[true], [false], [true], [true], [false], [true]]);
    for (const k of ['snap', 'sec']) assert.ok(app.doc.querySelector(`input[type="checkbox"][value="${k}"]`), 'レポート ' + k);
    const G = app.run('GLOSS');
    for (const k of ['snapshot', 'quorum', 's1', '8a12b', '424b', '19b4']) { assert.ok(G[k] && G[k].n && G[k].s, k); for (const r of G[k].r || []) assert.ok(G[r], k + ' → ' + r); }
    const seen = new Map();
    for (const [k, g] of Object.entries(G)) for (const a of g.a || []) { assert.ok(!seen.has(a), '別名の重なり: ' + a + ' (' + seen.get(a) + ', ' + k + ')'); seen.set(a, k); }
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

/* ---- SEC への名乗り (pmConfig の secContact → Script Property SEC_UA) ---- */
const MAIL = 'owner.name@example.com';
const UA_SAVED = 'market-notes/1.0 (personal research) ' + MAIL;
const KEY = 'himitsu-no-kotoba';
const secWorld = o => world(Object.assign({ props: { API_SECRET: KEY } }, o));
const OTHERS = ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'cot', 'btcnet', 'cm', 'l2', 'snap', 'agent', 'x402eco'];
/** sec 以外は動いたばかりにして (sec の控えは今ある分のまま)、pmSideJobs_ を1回 */
const nextJob = w => { const last = JSON.parse(w.gas.props.getProperty('SIDE_LAST') || '{}'); OTHERS.forEach(k => { last[k] = w.clock.now; }); w.gas.props.setProperty('SIDE_LAST', JSON.stringify(last)); return w.gas.ctx.pmSideJobs_(); };
const healthK = w => w.gas.get({ action: 'health', key: KEY }).health.jobs.find(j => j.k === 'sec');

test('SEC の名乗り: 保存すると SEC_UA が入り、次の取得で User-Agent として SEC に送られる。消すと既定に戻る', () => {
  const w = secWorld();
  w.gas.get({ action: 'sec', key: KEY });
  assert.equal(w.se.ua.every(u => /contact via app owner/.test(u)), true, '最初は既定の名乗り');
  let r = w.gas.post({ key: KEY, action: 'pmConfig', secContact: '  ' + MAIL + '  ' });
  assert.equal(r.ok, true);
  assert.equal(w.gas.props.getProperty('SEC_UA'), UA_SAVED);
  w.se.ua.length = 0;
  w.clock.tick(11 * 60000);   // 6時間たっていなくても動く
  assert.equal(nextJob(w), 'sec');
  assert.ok(w.se.ua.length > 0, 'SEC の取得が動いた');
  assert.ok(w.se.ua.every(u => u === UA_SAVED));
  r = w.gas.post({ key: KEY, action: 'pmConfig', secContact: '' });
  assert.equal(r.ok, true);
  assert.equal(r.ai.secUa, false);
  assert.equal(w.gas.props.getProperty('SEC_UA'), null);
  w.se.ua.length = 0;
  w.clock.tick(11 * 60000);
  assert.equal(nextJob(w), 'sec');
  assert.ok(w.se.ua.length > 0 && w.se.ua.every(u => /contact via app owner/.test(u)), '既定の名乗りに戻る');
});

test('SEC の名乗り: メールの形でなければ保存しない・合言葉が要る・ほかの設定だけなら変えない', () => {
  const w = secWorld();
  for (const bad of ['abc', 'a@b', 'a b@example.com', 'a@exa mple.com', '<x>@example.com', 'a@example.c', 'x@y.com\nBcc: z@y.com', 'a'.repeat(65) + '@example.com']) {
    const r = w.gas.post({ key: KEY, action: 'pmConfig', secContact: bad });
    assert.deepEqual(J(r), { ok: false, error: 'メールアドレスの形にしてください' }, bad);
  }
  assert.equal(w.gas.props.getProperty('SEC_UA'), null);
  let r = w.gas.post({ action: 'pmConfig', secContact: MAIL });
  assert.equal(r.needKey, true);
  r = w.gas.post({ key: 'chigau', action: 'pmConfig', secContact: MAIL });
  assert.equal(r.ok, false);
  assert.equal(w.gas.props.getProperty('SEC_UA'), null);
  w.gas.post({ key: KEY, action: 'pmConfig', secContact: MAIL });
  w.gas.post({ key: KEY, action: 'pmConfig', profile: 'BTC' });
  assert.equal(w.gas.props.getProperty('SEC_UA'), UA_SAVED, '指定がなければ変えない');
});

test('SEC の名乗り: 状況は true/false だけ。メールは doGet・見張り・メール・ログのどこにも出ない', () => {
  const w = secWorld();
  assert.equal(w.gas.get({ key: KEY }).pm.ai.secUa, false);
  const r = w.gas.post({ key: KEY, action: 'pmConfig', secContact: MAIL });
  assert.equal(r.ai.secUa, true);
  assert.equal(w.gas.get({ key: KEY }).pm.ai.secUa, true);
  w.gas.ctx.secRecord_();
  w.se.down.efts = true; w.se.down.subs = true; w.se.world.status = 403;
  w.clock.tick(7 * H);
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  w.gas.ctx.pmAlert();
  const outs = [w.gas.get({ key: KEY }), w.gas.get({ key: KEY, action: 'sec' }), w.gas.get({ key: KEY, action: 'sec', force: '1' }), w.gas.get({ key: KEY, action: 'health' }),
    w.gas.get({ key: KEY, action: 'report', days: '7' }), w.gas.get({ action: 'sec' }), r, w.gas.post({ key: KEY, action: 'pmConfig' }), w.gas.mails, w.gas.logs, digest(w.gas),
    w.gas.ctx.pmHealthText_(w.gas.ctx.pmHealth_()), file(w.gas, 'sec-latest.json')];
  for (const o of outs) {
    const s = JSON.stringify(o);
    assert.ok(!s.includes(MAIL) && !s.includes('owner.name') && !s.includes('personal research'), '名乗りが出ていない');
  }
  assert.equal(typeof w.gas.get({ key: KEY }).pm.ai.secUa, 'boolean');
});

test('SEC の名乗り: 保存した後の最初の pmSideJobs_ で sec が動く (6時間の待ちを飛ばす)。控えの古い取得も取り直す', () => {
  const w = secWorld();
  w.gas.ctx.pmSideJobs_();
  const others = ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'cot', 'btcnet', 'cm', 'l2', 'snap', 'agent', 'x402eco'];
  const put = () => w.gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.assign(Object.fromEntries(others.map(k => [k, w.clock.now])), { sec: w.clock.now })));
  w.gas.ctx.secRecord_();
  put();
  assert.equal(w.gas.ctx.pmSideJobs_(), null, '何もしなければ動かない');
  w.gas.post({ key: KEY, action: 'pmConfig', secContact: MAIL });
  assert.equal(JSON.parse(w.gas.props.getProperty('SIDE_LAST')).sec, undefined, 'sec の控えが外れる');
  w.se.calls.length = 0;
  assert.equal(w.gas.ctx.pmSideJobs_(), 'sec');
  assert.ok(w.se.calls.length > 0, '実際に SEC へ取りに行く');
  assert.equal(w.se.calls[0].ua, UA_SAVED);
});

test('SEC の名乗り: 403 は見張りの失敗にしない。doGet の note に名乗りの案内 (名乗り無しなら入力の案内、ありなら Google のサーバーの可能性)。メールは出さない', () => {
  const w = secWorld({ se: { down: { efts: true, subs: true }, status: 403 } });
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  let h = healthK(w);
  assert.equal(h.st, 'ok', '断られただけなら見張りは ok');
  let d = w.gas.get({ action: 'sec', key: KEY });
  assert.equal(d.ok, true);
  assert.equal(d.error, null);
  assert.deepEqual(J(d.sec.parts), { etf: 'blocked', cos: 'blocked' });
  assert.ok(d.note.includes('設定の『🏛 SEC への名乗り』にメールアドレスを入れてください'), d.note);
  assert.ok(d.note.includes('アプリが代わりに SEC から読みます'), d.note);
  w.gas.post({ key: KEY, action: 'pmConfig', secContact: MAIL });
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  h = healthK(w);
  assert.equal(h.st, 'ok');
  d = w.gas.get({ action: 'sec', key: KEY });
  assert.ok(d.note.includes('名乗りを入れても断られています。SEC が Google のサーバーからの接続を受け付けていない可能性があります'), d.note);
  assert.ok(!d.note.includes('メールアドレスを入れてください'));
  assert.ok(!JSON.stringify(d).includes('example.com'));
});

test('アプリ: SEC への名乗りのカード (設定・CoinGecko の次)。保存で secContact を送り、登録済みと出て、入力欄は空に戻る。端末に残さない。消せる', async () => {
  const w = secWorld();
  const app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: { projects: [], settings: { gasUrl: GAS_URL, gasKey: KEY, gasAuto: false }, deleted: {} } });
  try {
    const card = app.doc.querySelector('#secUaIn').closest('.set-card');
    assert.equal(card.querySelector('h3').textContent, '🏛 SEC への名乗り (任意)');
    assert.match(card.previousElementSibling.querySelector('h3').textContent, /CoinGecko のキー/);
    assert.match(card.textContent, /SEC \(アメリカの証券取引委員会\) は、自動で届出を読む人に連絡先のメールアドレスを名乗るよう求めています。ここに入れたアドレスは、あなたの Apps Script にだけ保存され、SEC への問い合わせのときだけ送られます。画面には「登録済み」かどうかだけを表示します。/);
    const inp = app.doc.querySelector('#secUaIn');
    assert.equal(inp.type, 'email'); assert.equal(inp.getAttribute('autocomplete'), 'email');
    app.run('switchTab("settings")');
    for (let i = 0; i < 4; i++) await app.settle();
    assert.match(app.text('#secUaState'), /未登録/);
    inp.value = MAIL;
    app.doc.querySelector('#secUaSave').click();
    for (let i = 0; i < 4; i++) await app.settle();
    const sent = app.requests.filter(x => x.init && x.init.body && /secContact/.test(x.init.body)).map(x => JSON.parse(x.init.body));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].secContact, MAIL);
    assert.equal(sent[0].key, KEY, '合言葉つき');
    assert.equal(w.gas.props.getProperty('SEC_UA'), UA_SAVED);
    assert.match(app.text('#secUaState'), /登録済み/);
    assert.equal(inp.value, '');
    assert.ok(!app.doc.body.innerHTML.includes(MAIL), '画面に出さない');
    assert.ok(!app.win.localStorage.getItem('sakiyomi_v1').includes(MAIL), '端末に残さない');
    app.doc.querySelector('#secUaClear').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.equal(w.gas.props.getProperty('SEC_UA'), null);
    assert.match(app.text('#secUaState'), /未登録/);
    inp.value = 'bad';
    app.doc.querySelector('#secUaSave').click();
    for (let i = 0; i < 4; i++) await app.settle();
    assert.match(app.text('#secUaResult'), /メールアドレスの形にしてください/);
    assert.equal(w.gas.props.getProperty('SEC_UA'), null);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

/* ---- 2026-12 update40: SEC に断られた時 (ETF の検索の一時停止・部分ごとの状態・アプリからの会社の届出) ---- */
const secDay = (w, ago) => new Date(w.clock.now - (ago || 0) * DAY + 9 * H).toISOString().slice(0, 10);
const appCos = (w, o) => [{ cik: '1679788', name: 'Coinbase Global, Inc. (COIN)', filings: [
  { d: secDay(w, 0), form: '8-K', adsh: '0001679788-26-777001', doc: 'coin-8k_2026.htm', desc: 'CURRENT REPORT' },
  { d: secDay(w, 3), form: '10-Q', adsh: '0001679788-26-777002', doc: 'coin-10q.htm', desc: '' },
  { d: secDay(w, 45), form: '10-Q', adsh: '0001679788-26-777003', doc: 'old.htm', desc: '' },
].concat((o && o.more) || []) }];

test('SEC の届出: ETF の検索が 403 でも会社は取る (別々)。parts = 部分ごとの状態。断られたら残りの言葉は頼まない。見張りは ok', () => {
  const w = secWorld({ se: { down: { efts: true }, status: 403 } });
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  const efts = w.se.calls.filter(c => c.kind === 'efts'), subs = w.se.calls.filter(c => c.kind === 'subs');
  assert.equal(efts.length, 1, '断られたら同じ回の残りの4つは頼まない (やり直しもしない)');
  assert.equal(subs.length, 8, '会社は8社とも取る (余った回数で)');
  const d = w.gas.get({ action: 'sec', key: KEY });
  assert.deepEqual(J(d.sec.parts), { etf: 'blocked', cos: 'ok' });
  assert.ok(d.sec.cos.length > 0);
  assert.equal(d.sec.cosFrom.src, 'server');
  assert.deepEqual(d.sec.errors, ['ETF の検索']);
  assert.equal(d.error, null);
  assert.match(d.note, /ETF の検索は SEC に断られました \(HTTP 403\)/);
  assert.equal(healthK(w).st, 'ok', '断られただけなら見張りの失敗にしない');
  // 会社だけが断られた
  const z = secWorld({ se: { down: { subs: true }, status: 403 } });
  z.gas.ctx.hbRun_('sec', z.gas.ctx.secRecord_);
  assert.equal(z.se.calls.filter(c => c.kind === 'subs').length, 1, '会社も断られたら残りは頼まない');
  const e = z.gas.get({ action: 'sec', key: KEY });
  assert.deepEqual(J(e.sec.parts), { etf: 'ok', cos: 'blocked' });
  assert.equal(e.sec.etf.length, 6);
  assert.ok(e.note.includes('アプリが代わりに SEC から読みます') && e.note.includes('設定の『🏛 SEC への名乗り』にメールアドレスを入れてください'), e.note);
  assert.equal(healthK(z).st, 'ok');
});

test('SEC の届出: 会社の思わぬ失敗 (5xx) は見張りの error。ETF は進む', () => {
  const w = secWorld({ se: { down: { subs: true }, status: 503 } });
  w.gas.ctx.hbRun_('sec', w.gas.ctx.secRecord_);
  const h = healthK(w);
  assert.equal(h.st, 'error');
  assert.match(h.err, /会社の届出: HTTP 503/);
  const d = file(w.gas, 'sec-latest.json');
  assert.deepEqual(d.parts, { etf: 'ok', cos: 'error' });
  assert.equal(d.etf.length, 6, 'ETF は取れている');
});

test('SEC の届出: ETF の検索が3回続けて断られたら止める (SEC_ETF_OFF)。7日たったら1回だけ確かめ、通れば元に戻る', () => {
  const w = secWorld({ se: { down: { efts: true }, status: 403 } });
  const effs = () => w.se.calls.filter(c => c.kind === 'efts').length;
  for (let i = 0; i < 3; i++) { w.gas.ctx.secRecord_(); w.clock.tick(6 * H); }
  assert.equal(effs(), 3);
  const off = JSON.parse(w.gas.props.getProperty('SEC_ETF_OFF'));
  assert.equal(off.n, 3);
  assert.ok(off.off > 0, '止めた時刻');
  let d = w.gas.get({ action: 'sec', key: KEY, force: '1' });
  assert.equal(effs(), 3, '止めている間は頼まない');
  assert.equal(d.sec.parts.etf, 'blocked');
  assert.ok(d.note.includes('ETF の検索は SEC に断られているため止めています (7日ごとに再確認)'), d.note);
  assert.ok(d.sec.etfOff && d.sec.etfOff.since && d.sec.etfOff.next);
  assert.equal(d.sec.etf.length, 0);
  assert.equal(healthK(w).st === 'error', false);
  for (let i = 0; i < 20; i++) { w.clock.tick(6 * H); w.gas.ctx.secRecord_(); }   // 5日
  assert.equal(effs(), 3);
  w.clock.tick(2 * DAY);   // 7日を過ぎた
  w.gas.ctx.secRecord_();
  assert.equal(effs(), 4, '7日ごとに1回だけ確かめる');
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();
  assert.equal(effs(), 4, 'まだ断られているので、また7日止める');
  w.clock.tick(7 * DAY);
  w.se.down.efts = false;
  w.gas.ctx.secRecord_();
  assert.equal(effs(), 9, '通ったら5つの言葉を全部');
  assert.equal(w.gas.props.getProperty('SEC_ETF_OFF'), null, '元に戻る');
  d = w.gas.get({ action: 'sec', key: KEY });
  assert.equal(d.sec.parts.etf, 'ok');
  assert.equal(d.sec.etf.length, 6);
  assert.equal(d.note, null);
});

test('SEC の届出: アプリからの会社の届出 (pmSecCos)。合言葉・形の確かめ・10分に1回・断られた時か12時間より古い時だけ受け取る (src app)', () => {
  const w = secWorld({ se: { down: { subs: true }, status: 403 } });
  w.gas.ctx.secRecord_();
  assert.equal(w.gas.post({ action: 'pmSecCos', cos: appCos(w) }).needKey, true, '合言葉が要る');
  const bad = (f, co) => { const c = appCos(w); Object.assign(c[0].filings[0], f || {}); Object.assign(c[0], co || {}); return w.gas.post({ key: KEY, action: 'pmSecCos', cos: c }); };
  for (const [f, co, re] of [
    [null, { cik: '12345678901' }, /CIK/], [null, { cik: 'COIN' }, /CIK/], [null, { cik: '0' }, /CIK/],
    [{ form: '4' }, null, /種類/], [{ form: '8-K<script>' }, null, /種類/], [{ form: 'X'.repeat(21) }, null, /種類/],
    [{ d: '2026/12/07' }, null, /日付/], [{ d: '' }, null, /日付/],
    [{ adsh: '0001679788-26-77700' }, null, /受付番号/], [{ adsh: '../../etc' }, null, /受付番号/],
    [{ doc: '../x.htm' }, null, /ファイル名/], [{ doc: 'a b.htm' }, null, /ファイル名/], [{ doc: 'x'.repeat(121) }, null, /ファイル名/],
  ]) {
    const r = bad(f, co);
    assert.equal(r.ok, false, JSON.stringify([f, co]));
    assert.match(r.error, re);
  }
  assert.equal(w.gas.post({ key: KEY, action: 'pmSecCos', cos: [{ cik: '1', filings: Array.from({ length: 21 }, () => appCos(w)[0].filings[0]) }] }).ok, false, '1社20件まで');
  assert.equal(w.gas.post({ key: KEY, action: 'pmSecCos', cos: Array.from({ length: 31 }, (_, i) => ({ cik: String(i + 1), filings: [] })) }).ok, false, '30社まで');
  assert.equal(w.gas.props.getProperty('SEC_APP_AT'), null, '形が違えば何も控えない');
  assert.ok(!file(w.gas, 'sec-latest.json').cos.length);
  let r = w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w).concat([{ cik: '999', name: 'Not watched', filings: [] }]) });
  assert.deepEqual(J(r), { ok: true, used: true, n: 2 });
  const d = file(w.gas, 'sec-latest.json');
  assert.equal(d.cosFrom.src, 'app');
  assert.equal(d.cosFrom.at, w.clock.now);
  assert.deepEqual(d.cos.map(x => [x.form, x.name, x.url]), [
    ['8-K', 'Coinbase Global, Inc. (COIN)', 'https://www.sec.gov/Archives/edgar/data/1679788/000167978826777001/coin-8k_2026.htm'],
    ['10-Q', 'Coinbase Global, Inc. (COIN)', 'https://www.sec.gov/Archives/edgar/data/1679788/000167978826777002/coin-10q.htm'],
  ], '30日より前は入れない・見張っていない会社は使わない');
  assert.equal(d.parts.cos, 'blocked', '状態はサーバーのまま');
  assert.ok(d.read.some(x => /Coinbase Global, Inc\. \(COIN\): 8-K/.test(x)), '読み取りにも入る');
  // 10分に1回
  w.clock.tick(5 * 60000);
  r = w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w) });
  assert.equal(r.ok, false); assert.equal(r.rate, true);
  // サーバーが自分で読めた (12時間以内) なら使わない
  w.se.down.subs = false;
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();
  assert.equal(file(w.gas, 'sec-latest.json').cosFrom.src, 'server');
  w.clock.tick(11 * 60000);
  r = w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w) });
  assert.deepEqual([r.ok, r.used], [true, false]);
  assert.equal(file(w.gas, 'sec-latest.json').cosFrom.src, 'server');
  // 12時間より古くなったら受け取る
  w.se.down.subs = true; w.se.down.efts = true;   // 403 の代わりに… (status 403 なので blocked)
  w.clock.tick(13 * H);
  r = w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w) });
  assert.deepEqual([r.ok, r.used], [true, true]);
});

test('SEC の届出: アプリからの会社の 8-K も通知 (sec8k)。1件1回。毎朝のまとめ・レポートにも入る', () => {
  const w = secWorld({ se: { down: { subs: true }, status: 403 } });
  w.gas.ctx.secRecord_();   // 初めての回 (覚えるだけ)
  w.gas.post({ key: KEY, action: 'pmConfig', notify: { sec8k: true } });
  assert.equal(secMails(w.gas).length, 0);
  w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w) });
  let m = secMails(w.gas);
  assert.equal(m.length, 1);
  assert.match(m[0].body, /・見張っている会社: Coinbase Global, Inc\. \(COIN\)\n  8-K = 重要な出来事の報告/);
  assert.match(m[0].body, /https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1679788\/000167978826777001\/coin-8k_2026\.htm/);
  w.clock.tick(31 * 60000);
  w.gas.post({ key: KEY, action: 'pmSecCos', cos: appCos(w) });
  w.clock.tick(6 * H); w.gas.ctx.secRecord_();
  assert.equal(secMails(w.gas).length, 1, '同じ届出は1回だけ');
  const dg = digest(w.gas);
  assert.match(dg.body, /■■ SEC の届出[\s\S]*Coinbase Global, Inc\. \(COIN\) — 8-K 重要な出来事の報告/);
  const t = w.gas.get({ key: KEY, action: 'report', days: '7', parts: 'sec' }).text;
  assert.match(t, /\| \d{4}-\d\d-\d\d \| 8-K \| 重要な出来事の報告 \| Coinbase Global, Inc\. \(COIN\) \| - \|/);
});

/* ---- アプリが会社の届出を data.sec.gov から直接読む (サーバーが断られた時) ---- */
function browserSec(w, o) {
  o = o || {};
  const se = secFetch(w.clock, { extraCos: o.extraCos });
  const calls = [];
  let inflight = 0, maxIn = 0;
  const f = async (url, init) => {
    if (!/^https:\/\/data\.sec\.gov\//.test(url)) throw new TypeError('offline');
    calls.push({ url, init, t: Date.now() });
    inflight++; maxIn = Math.max(maxIn, inflight);
    await new Promise(r => setTimeout(r, 5));
    inflight--;
    if (o.cors) throw new TypeError('Failed to fetch');
    const r = se(url, { headers: { 'User-Agent': 'browser' } });
    let body = JSON.parse(r.getContentText());
    if (o.mutate) body = o.mutate(url, body);
    return { ok: r.getResponseCode() === 200, status: r.getResponseCode(), json: async () => JSON.parse(JSON.stringify(body)) };
  };
  f.calls = calls; f.max = () => maxIn;
  return f;
}
const openSecApp = async (w, f, storage) => {
  const app = await openApp({ clock: w.clock, gas: w.gas, fetch: f, storage, state: { projects: [], settings: { gasUrl: GAS_URL, gasKey: KEY, gasAuto: false }, deleted: {} } });
  app.run('switchTab("news")');
  for (let i = 0; i < 6; i++) await app.settle();
  if (app.run('SE.app.p')) await app.run('SE.app.p');
  for (let i = 0; i < 4; i++) await app.settle();
  app.doc.querySelector('#seBox').open = true;
  return app;
};
const secPosts = app => app.requests.filter(x => x.init && x.init.body && /pmSecCos/.test(x.init.body)).map(x => JSON.parse(x.init.body));

test('アプリ: サーバーの会社の届出が断られていたら (parts.cos blocked)、アプリが data.sec.gov を1社ずつ読み (150ms おき・30分に1回)、表示して pmSecCos で送る', async () => {
  const w = secWorld({ se: { down: { subs: true }, status: 403 } });
  w.gas.ctx.secRecord_();
  const f = browserSec(w);
  const app = await openSecApp(w, f);
  try {
    assert.deepEqual(f.calls.map(c => c.url.match(/CIK(\d+)\.json$/)[1]), ['0001679788', '0001050446', '0001876042', '0001783879', '0001859392', '0002055592', '0001507605', '0001167419'], '見張っている会社を10桁で');
    assert.ok(f.calls.every(c => c.init === undefined), 'ふつうの fetch(url) だけ (ヘッダー・クッキーの指定なし)');
    assert.equal(f.max(), 1, '1社ずつ順番に');
    for (let i = 1; i < f.calls.length; i++) assert.ok(f.calls[i].t - f.calls[i - 1].t >= 140, 'あいだ150ms');
    const rows = [...app.doc.querySelectorAll('#seCos .se-row')];
    assert.ok(rows.length >= 7);
    const coin = rows.find(r => r.dataset.adsh === '0001679788-26-000101');
    assert.match(coin.textContent.replace(/\s+/g, ' '), /8-K 重要な出来事の報告 Coinbase Global, Inc\. \(COIN\)/);
    assert.equal(coin.querySelector('a').getAttribute('href'), 'https://www.sec.gov/Archives/edgar/data/1679788/000167978826000101/doc1.htm');
    assert.match(app.text('#seCos'), /このアプリが SEC から直接読みました/);
    assert.ok(!/取得できず/.test(app.text('#seInfo')), '断られた部分は「取得できず」にしない');
    const posts = secPosts(app);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].key, KEY, '合言葉つき');
    assert.equal(posts[0].cos.length, 8);
    assert.deepEqual(posts[0].cos[0].filings.map(x => x.form), ['8-K', 'SC 13G/A'], 'Form 4・30日より前は送らない');
    assert.deepEqual(J(posts[0].cos[0].filings[0]), { d: '2026-12-05', form: '8-K', adsh: '0001679788-26-000101', doc: 'doc1.htm', desc: '8-K' });
    assert.equal(app.run('SE.app.post.used'), true);
    const sv = file(w.gas, 'sec-latest.json');
    assert.equal(sv.cosFrom.src, 'app');
    assert.ok(sv.cos.some(x => x.adsh === '0001679788-26-000101' && x.url === 'https://www.sec.gov/Archives/edgar/data/1679788/000167978826000101/doc1.htm'));
    assert.ok(app.win.localStorage.getItem('se_app_at'));
    // 今日の注目: ETF の合図はそのまま (会社はアプリのデータ)
    assert.ok(JSON.parse(app.run('JSON.stringify(hiSignals())')).some(x => x.kind === 'sec' && /Yorkville/.test(x.title)));
    // 30分に1回
    w.clock.tick(10 * 60000);
    await app.run('loadSec(true)');
    for (let i = 0; i < 4; i++) await app.settle();
    assert.equal(f.calls.length, 8, '30分以内は読まない');
    w.clock.tick(21 * 60000);
    await app.run('loadSec(true)');
    if (app.run('SE.app.p')) await app.run('SE.app.p');
    assert.equal(f.calls.length, 16, '30分たったらもう一度');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 会社の届出が取れていれば (12時間以内) SEC は読まない。前回の時刻が端末にあれば30分は読まない', async () => {
  const w = secWorld();
  w.gas.ctx.secRecord_();
  const f = browserSec(w);
  const app = await openSecApp(w, f);
  try {
    assert.equal(f.calls.length, 0);
    assert.equal(secPosts(app).length, 0);
  } finally { app.close(); }
  const z = secWorld({ se: { down: { subs: true }, status: 403 } });
  z.gas.ctx.secRecord_();
  const g = browserSec(z);
  const app2 = await openSecApp(z, g, { se_app_at: z.clock.now - 5 * 60000 });
  try { assert.equal(g.calls.length, 0, '別の画面で5分前に読んだ'); } finally { app2.close(); }
});

test('アプリ: SEC から読めない (CORS) なら会社の部分だけ「SEC から読めませんでした」。ETF は断られていれば説明の1行とボタン (ニュースの「🏦 ETF」へ)', async () => {
  const w = secWorld({ se: { down: { subs: true, efts: true }, status: 403 } });
  w.gas.ctx.secRecord_();
  const f = browserSec(w, { cors: true });
  const app = await openSecApp(w, f);
  try {
    assert.equal(f.calls.length, 8);
    assert.match(app.text('#seCos'), /SEC から読めませんでした/);
    assert.equal(secPosts(app).length, 0, '読めなければ送らない');
    const e = txt(app, '#seEtf');
    assert.match(e, /ETF の申請一覧は、SEC がこのアプリのサーバーからの検索を受け付けていないため表示できません。ETF の申請や承認のニュースは、ニュースの「🏦 ETF」で見られます/);
    assert.ok(!/SEC から読めませんでした|取得できませんでした/.test(e), 'ETF の部分はエラーにしない');
    assert.ok(!/取得できず/.test(app.text('#seInfo')));
    app.doc.querySelector('#seEtf [data-se2nw="etf"]').click();
    for (let i = 0; i < 3; i++) await app.settle();
    assert.equal(app.run('NW.filter'), 'etf');
    assert.equal(JSON.parse(app.win.localStorage.getItem('pm_ui_v1')).nw, 'etf');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: SEC から読んだ名前・ファイル名はエスケープ。リンクは https の EDGAR だけ (ファイル名がおかしければ届出のフォルダ)', async () => {
  const w = secWorld({ se: { down: { subs: true }, status: 403 } });
  w.gas.ctx.secRecord_();
  const day = new Date(w.clock.now + 9 * H).toISOString().slice(0, 10);
  const f = browserSec(w, {
    extraCos: { 1679788: { name: 'Coin <img src=x onerror="window.__x=1">', tickers: ['C"OIN'], f: [{ d: day, form: '8-K', adsh: '0001679788-26-555001', desc: '<b>x</b>' }, { d: day, form: '10-Q', adsh: '0001679788-26-555002' }] } },
    mutate: (url, b) => { if (/1679788/.test(url)) { b.filings.recent.primaryDocument[0] = 'javascript:alert(1)'; b.filings.recent.primaryDocument[1] = '../../x.htm'; } return b; },
  });
  const app = await openSecApp(w, f);
  try {
    const rows = [...app.doc.querySelectorAll('#seCos .se-row')].filter(r => /^0001679788-26-55500/.test(r.dataset.adsh));
    assert.equal(rows.length, 2);
    assert.equal(app.doc.querySelectorAll('#seCos img').length, 0);
    assert.match(rows[0].textContent, /Coin <img src=x onerror="window.__x=1"> \(C"OIN\)/);
    const hrefs = rows.map(r => r.querySelector('a').getAttribute('href'));
    assert.deepEqual(hrefs.sort(), ['https://www.sec.gov/Archives/edgar/data/1679788/000167978826555001/', 'https://www.sec.gov/Archives/edgar/data/1679788/000167978826555002/']);
    assert.equal(app.win.__x, undefined);
    const p = secPosts(app)[0];
    assert.deepEqual(p.cos[0].filings.map(x => x.doc), ['', ''], 'おかしなファイル名は送らない');
    assert.equal(app.run('SE.app.post.ok'), true, 'サーバーも受け取る');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
