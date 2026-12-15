'use strict';
/* オンチェーン (⛓ タブ): ビットコインのネットワーク (mempool.space)・オンチェーン指標 (Coin Metrics)・L2 の比較 (growthepie)。
   偽物は test/helpers/mempool.js・coinmetrics.js・l2.js (2026-12-07 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { mempoolFetch } = require('./helpers/mempool');
const { cmFetch } = require('./helpers/coinmetrics');
const { l2Fetch } = require('./helpers/l2');
const { agentFetch } = require('./helpers/agent');
const { x402ecoFetch } = require('./helpers/x402eco');

const H = 3600000, M = 60000, DAY = 86400000;
const J = x => JSON.parse(JSON.stringify(x));
function world(opts) {
  opts = opts || {};
  const clock = createClock(opts.at || '2026-12-07T10:00:00+09:00');
  const mp = mempoolFetch(clock, opts.mp), cm = cmFetch(clock, opts.cm), l2 = l2Fetch(clock, opts.l2), ag = agentFetch(clock, opts.ag), xe = x402ecoFetch(clock, opts.xe);
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const fetch = (url, params) => {
    const r = mp(url) || cm(url) || l2(url, params) || ag(url, params) || xe(url, params); if (r) return r;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) return ok([]);
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, mp: mp.st, cm: cm.st, l2: l2.st, ag: ag.st, xe: xe.st };
}
const file = (gas, name) => { const f = gas.drive.folderFiles('ポリマーケット記録').find(x => x.name === name); return f ? JSON.parse(f.content) : null; };
const digest = gas => { gas.ctx.pmDigest(); return gas.mails.filter(m => /のまとめ/.test(m.subject)).pop(); };
const feeMails = gas => gas.mails.filter(m => /送金手数料/.test(m.subject));
const recAll = gas => { gas.ctx.btcnetRecord_(); gas.ctx.cmRecord_(); gas.ctx.l2Record_(); };

test('ビットコインのネットワーク: 単位の直し方 (H/s → EH/s・vB → MB・sats → BTC)・難易度調整・ハッシュレートの7日/30日の変化', () => {
  const { gas, mp } = world();
  const r = gas.get({ action: 'btcnet' });
  assert.equal(r.ok, true);
  assert.equal(r.version, gas.C.GAS_VERSION);
  assert.equal(r.feeHi, 50, '通知の基準 (既定 50 sat/vB) も返す');
  const d = r.btcnet;
  assert.deepEqual(d.fees, { fast: 2, half: 1, hour: 1, eco: 1, min: 1 });
  // 32,032,023 vB ÷ 1,000,000 = 32.0 MB ・ 5,653,165 sats ÷ 100,000,000 = 0.05653 → 0.057 BTC
  assert.deepEqual(d.mempool, { count: 77403, vsizeMB: 32, feesBtc: 0.057 });
  assert.deepEqual(J(d.diff), { progress: 61.7, change: -6.49, retarget: Date.parse('2026-12-07T10:00:00+09:00') + 495747520, remainingBlocks: 772, prev: 7.61, next: 979776 });
  // 976,369,084,001,149,900,000 H/s ÷ 10^18 = 976.4 EH/s。7日平均 1000 ÷ 前の7日 950 = +5.3% ・ ÷ 30日前の7日 900 = +11.1%
  assert.equal(d.hash.cur, 976.4);
  assert.equal(d.hash.avg7, 1000);
  assert.equal(d.hash.d7, 5.3);
  assert.equal(d.hash.d30, 11.1);
  assert.equal(d.hash.s.length, 90, '90日分まで');
  assert.deepEqual(d.hash.s[d.hash.s.length - 1], ['2026-12-06', 1000]);
  assert.equal(d.height, 978977);
  assert.deepEqual(d.errors, []);
  assert.equal(mp.calls.length, 5, '手数料・メモリプール・難易度調整・ハッシュレート・高さの5回');
  // 日ごとの行 (日本時間の日付)
  assert.deepEqual(file(gas, 'btcnet-2026-12.json'), { '2026-12-07': { fast: 2, eco: 1, mempoolMB: 32, hashEH: 976.4, diffProg: 61.7 } });
  assert.deepEqual(J(r.hist), { '2026-12-07': { fast: 2, eco: 1, mempoolMB: 32, hashEH: 976.4, diffProg: 61.7 } }, 'doGet の hist (120日) に今日の行も入る');
});

test('ビットコインのネットワーク: 読み取りの文 (手数料の混み具合・メモリプール・難易度調整の意味・ハッシュレートの向き)。売買のすすめは書かない', () => {
  let { gas } = world();
  let rd = gas.get({ action: 'btcnet' }).btcnet.read;
  assert.deepEqual(rd, [
    '送金手数料の目安は「速い」2 sat/vB・「安い」1 sat/vB で、とても空いています。取引の需要が少なく、ネットワークが空いている状態です',
    '承認待ちの取引 (メモリプール) は 7.7万件・32 MB (ブロックおよそ 32個分) です',
    '次の難易度調整は 12/13 ごろ (あと 772 ブロック・61.7% 進んだところ) で、いまの見込みは −6.49% です。下がると、同じ設備で掘れるビットコインが増え、採掘業者 (マイナー) の負担が軽くなります',
    'ハッシュレート (採掘に使われている計算力) は 976.4 EH/s で、7日平均は30日前より +11.1%。上がっているのは、採掘への投資が続いているしるしです',
  ]);
  // 混雑・難易度が上がる・ハッシュレートの急落
  ({ gas } = world({ mp: { fees: { fastestFee: 120, economyFee: 40 }, mempool: { vsize: 150e6 }, diff: { difficultyChange: 4.2, progressPercent: 10 }, hashLast7: 800 } }));
  rd = gas.get({ action: 'btcnet' }).btcnet.read;
  assert.match(rd[0], /「速い」120 sat\/vB・「安い」40 sat\/vB で、とても混んでいます。送金や NFT・新しいトークンなどの需要が多く、混雑している時に上がります/);
  assert.match(rd[1], /150 MB \(ブロックおよそ 150個分\) です。たまっているので、手数料が上がりやすい状態です/);
  assert.match(rd[2], /\+4\.2% です。上がると、同じ設備で掘れるビットコインが減り、採掘業者 \(マイナー\) の負担が重くなります \(始まったばかりなので、見込みはまだ変わりやすいです\)/);
  // 800 ÷ 950 = −15.8%
  assert.match(rd[3], /この1週間で急に下がっています \(−15\.8%\)。採算が悪くなった採掘業者が機械を止めている可能性があります/);
  assert.ok(!rd.some(x => /買い時|売り時|買うべき|売るべき|おすすめ/.test(x)));
});

test('ビットコインのネットワーク: 1つが落ちても他は新しくなり、落ちたものは前回のまま errors に名前。全部落ちたら前回のまま (見張りは error)。前回も無ければ ok:false', () => {
  const { gas, clock, mp } = world();
  gas.ctx.btcnetRecord_();
  clock.tick(H);
  mp.down.hash = true; mp.world.fees = { fastestFee: 9 };
  gas.ctx.btcnetRecord_();
  let d = gas.ctx.btcnetCache_();
  assert.equal(d.fees.fast, 9, '手数料は新しい');
  assert.equal(d.hash.cur, 976.4, 'ハッシュレートは前回のまま');
  assert.deepEqual(J(d.errors), ['ハッシュレート']);
  assert.equal(d.at, clock.now);
  // 全部落ちる → 前回のまま・投げる (見張りは error)
  clock.tick(H);
  mp.all = true;
  gas.ctx.hbRun_('btcnet', gas.ctx.btcnetRecord_);
  const h = gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'btcnet');
  assert.equal(h.st, 'error');
  assert.match(h.err, /mempool\.space に接続できません \(mempool\.space 503\)/);
  d = gas.ctx.btcnetCache_();
  assert.equal(d.fees.fast, 9);
  assert.equal(d.errors.length, 5);
  const r = gas.get({ action: 'btcnet' });
  assert.equal(r.ok, true, '前回の値がある');
  assert.match(r.error, /mempool\.space に接続できません/);
  // 直れば errors は消える
  mp.all = false; mp.down.hash = false;
  gas.ctx.btcnetRecord_();
  assert.deepEqual(J(gas.ctx.btcnetCache_().errors), []);
  // 前回も無い
  const z = world();
  z.mp.all = true;
  const r2 = z.gas.get({ action: 'btcnet' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /mempool\.space に接続できません/);
  z.gas.ctx.hbRun_('btcnet', z.gas.ctx.btcnetRecord_);
  assert.equal(z.gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'btcnet').st, 'error');
});

test('取りに行く間隔: btcnet は55分・cm と l2 は6時間 (5分早くても) より新しければ取りに行かない。force=1 でも10分以内は同じ', () => {
  const { gas, clock, mp, cm, l2 } = world();
  recAll(gas);
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [5, 1, 1]);
  clock.tick(50 * M); recAll(gas);
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [5, 1, 1], '50分後は取りに行かない');
  clock.tick(5 * M); recAll(gas);
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [10, 1, 1], '55分で btcnet だけ取り直す');
  for (const a of ['btcnet', 'cm', 'l2']) assert.equal(gas.get({ action: a }).ok, true);
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [10, 1, 1], 'doGet は記録を返すだけ');
  for (const a of ['btcnet', 'cm', 'l2']) gas.get({ action: a, force: '1' });
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [10, 2, 2], 'force=1: 10分より古いもの (cm・l2) は取り直す。btcnet はさっき取ったばかり');
  clock.tick(5 * M);
  for (const a of ['btcnet', 'cm', 'l2']) gas.get({ action: a, force: '1' });
  assert.deepEqual([mp.calls.length, cm.calls.length, l2.calls.length], [10, 2, 2], '10分以内は取り直さない');
  clock.tick(6 * H - 5 * M - 5 * M); recAll(gas);
  assert.deepEqual([cm.calls.length, l2.calls.length], [3, 3], '6時間 (5分早くても) で取り直す');
});

test('オンチェーン指標 (Coin Metrics): 実現時価総額は community では取れないので頼まない。時価総額 ÷ MVRV で求める・7日平均どうしの30日の変化・MVRV の目安', () => {
  const { gas, cm } = world();
  const r = gas.get({ action: 'cm' });
  assert.equal(r.ok, true);
  const u = new URL(cm.calls[0].url);
  assert.equal(u.searchParams.get('assets'), 'btc,eth');
  assert.equal(u.searchParams.get('metrics'), 'CapMrktCurUSD,CapMVRVCur,AdrActCnt,TxCnt,FeeTotNtv,SplyCur', 'CapRealUSD・HashRate は頼まない');
  assert.equal(u.searchParams.get('frequency'), '1d');
  assert.equal(u.searchParams.get('start_time'), '2025-11-02', '約400日前から');
  const e = r.cm.assets.eth, b = r.cm.assets.btc;
  // ETH の最後の日 (12/5・本物): 時価総額 161,719,154,788.84 ドル → 161.72 (10億ドル)、MVRV 0.6916 → 0.692、実現時価総額 = 161.72 ÷ 0.692 = 233.7
  assert.deepEqual(e.s[e.s.length - 1], ['2026-12-05', 161.72, 0.692, 815087, 2062657, 1594.33, 122277932]);
  assert.equal(e.last.real, 233.7);
  assert.equal(e.last.zone, 'low');
  assert.equal(e.last.px, 1322.56, '値段 = 時価総額 ÷ 供給量');
  // BTC: アクティブアドレスの7日平均 80万 ÷ 30日前の7日平均 70万 = +14.3% ・ 取引の数 45万 ÷ 50万 = −10%
  assert.deepEqual([b.last.mvrv, b.last.zone, b.last.aa7, b.last.aa30, b.last.tx7, b.last.tx30], [1.85, 'mid', 800000, 14.3, 450000, -10]);
  assert.equal(b.last.real30, 3, '実現時価総額は1日 0.1% ずつ → 30日で +3%');
  assert.equal(b.s.length, 399, '400日前から2日前まで (日ごと)');
  assert.deepEqual(J(r.cm.errors), []);
  assert.deepEqual([gas.ctx.cmZone_(0.99), gas.ctx.cmZone_(1), gas.ctx.cmZone_(1.99), gas.ctx.cmZone_(2.5), gas.ctx.cmZone_(3), gas.ctx.cmZone_(null)], ['low', 'mid', 'mid', 'high', 'hot', null]);
  assert.deepEqual(r.cm.read.btc, [
    'MVRV (時価総額 ÷ 実現時価総額) は 1.85 で、「ふつう」の水準です (1〜2)',
    '実現時価総額 (それぞれのコインが最後に動いた時の値段で数えた合計) は 1.34兆ドル で、30日で +3%。前より高い値段でコインが動いていて、新しいお金が入ってきています',
    'アクティブアドレス (1日に使われたアドレスの数・7日平均) は 80万 で、30日前より +14.3%。使う人が増えています',
    '取引の数 (1日・7日平均) は 45万件 で、30日前より −10%。使われ方が落ち着いています',
    '1日に払われた手数料の合計は 3.5 BTC (約44万ドル)',
  ]);
  assert.match(r.cm.read.eth[0], /^MVRV \(時価総額 ÷ 実現時価総額\) は 0\.69 で、「平均の買値より安い」の水準です \(1 未満\)。.*歴史的には底に近いことが多かった水準ですが、さらに下がることもあります$/);
  assert.ok(JSON.stringify(r.cm).length < 80000, 'キャッシュは小さく (2つの銘柄・約400日)');
});

test('オンチェーン指標: 次のページ (next_page_token) をたどる (4ページまで)。過熱 (3 以上) の読み取り', () => {
  const { gas, cm } = world({ cm: { pageMax: 300, mvrv: { btc: age => age === 0 ? 3.2 : 2.8 } } });
  const r = gas.get({ action: 'cm' });
  assert.equal(cm.calls.length, 3, '798行 ÷ 300 = 3ページ');
  assert.match(cm.calls[1].url, /&next_page_token=300$/);
  assert.equal(r.cm.assets.btc.s.length, 399);
  assert.equal(r.cm.assets.eth.s.length, 399);
  assert.equal(r.cm.assets.btc.last.zone, 'hot');
  assert.match(r.cm.read.btc[0], /「過熱」の水準です \(3 以上\)。歴史的には天井に近いことが多かった水準ですが、先のことは分かりません/);
  const z = world({ cm: { pageMax: 100 } });
  z.gas.get({ action: 'cm' });
  assert.equal(z.cm.calls.length, 4, '多すぎる時は4ページで止める');
});

test('オンチェーン指標: 落ちたら前回のまま errors (見張りは error)。前回も無ければ ok:false。空の応答も失敗', () => {
  const { gas, clock, cm } = world();
  gas.ctx.cmRecord_();
  clock.tick(7 * H);
  cm.code = 500;
  assert.throws(() => gas.ctx.cmRecord_(), /Coin Metrics を取得できませんでした: 500/);
  const c = file(gas, 'cm-latest.json');
  assert.equal(c.assets.btc.last.mvrv, 1.85, '前回の値は残る');
  assert.equal(c.errors.length, 1);
  assert.match(c.errors[0], /^Coin Metrics を取得できませんでした: 500: https:\/\/community-api\.coinmetrics\.io\//);
  gas.ctx.hbRun_('cm', gas.ctx.cmRecord_);
  assert.equal(gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'cm').st, 'error');
  cm.code = 200;
  gas.ctx.cmRecord_();
  assert.deepEqual(J(gas.ctx.cmCache_().errors), []);
  const z = world();
  z.cm.empty = true;
  const r = z.gas.get({ action: 'cm' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Coin Metrics のデータが空でした/);
});

test('L2 の比較 (growthepie): 使う指標だけ残して小さくする。7日平均・7日の変化・上位10 + Base/Arbitrum/Optimism/zkSync/Linea/Scroll/Starknet・Base の割合・90日の推移', () => {
  const { gas, l2 } = world();
  const r = gas.get({ action: 'l2' });
  assert.equal(r.ok, true);
  assert.match(l2.calls[0].url, /^https:\/\/api\.growthepie\.xyz\/v1\/fundamentals\.json$/);
  assert.match(l2.calls[0].ua, /market-notes\/1\.0/, '名乗る (growthepie のお願い)');
  const d = r.l2;
  assert.equal(d.date, '2026-12-05');
  assert.deepEqual(d.list.map(c => c.k), ['base', 'polygon_pos', 'celo', 'unichain', 'arbitrum', 'worldchain', 'optimism', 'linea', 'soneium', 'zksync_era', 'scroll', 'starknet'],
    'アクティブアドレスの多い順に10 + 必ず入れるもの (all_l2s・形の違う行は使わない)');
  const base = d.list[0];
  // 直近7日 110万 ÷ 前の7日 100万 = +10% ・ 手数料 6万 ÷ 5万 = +20% ・ TVL 40億 ÷ 7日前 38億 = +5.3%
  assert.deepEqual([base.n, base.aa, base.aa7, base.tx, base.fee, base.fee7, base.tvl, base.tvl7, base.st, base.st7], ['Base', 1100000, 10, 4400000, 60000, 20, 4e9, 5.3, 4.5e9, 2.3]);
  assert.equal(d.list.find(c => c.k === 'scroll').tvl, null, '値が null の行は使わない');
  assert.equal(d.list.find(c => c.k === 'zksync_era').n, 'ZKsync Era');
  assert.deepEqual([d.eth.k, d.eth.aa, d.eth.aa7], ['ethereum', 430000, -4.4]);
  // L2 全体 (18個) のアクティブアドレス 366.8万。Base の割合 = 110万 ÷ 366.8万 = 30.0%
  assert.deepEqual(J(d.tot), { aa: 3668000, aa7: 5, fee: 111630, fee7: 1.1, n: 18 });
  assert.equal(d.share.base, 30);
  assert.deepEqual(Object.keys(d.s), ['base', 'arbitrum', 'optimism']);
  assert.equal(d.s.base.length, 90);
  assert.deepEqual(d.s.base[89], ['2026-12-05', 1100000]);
  assert.ok(JSON.stringify(d).length < 20000 && l2.size > 500000, '元のファイルは大きいが、キャッシュは小さい: ' + l2.size + ' → ' + JSON.stringify(d).length);
  assert.deepEqual(d.read, [
    'この7日でアクティブアドレスがいちばん伸びた L2 は Unichain です (前の7日より +40%、1日 42万)',
    'Base は L2 全体のアクティブアドレスの 30% を占めています',
    'L2 の利用者が払った手数料は、合計で1日 11万ドル (7日平均) で、前の7日より +1.1%',
    'イーサリアム本体のアクティブアドレスは1日 43万 (前の7日より −4.4%)、L2 は合わせて 366.8万 です',
  ]);
});

test('L2 の比較: 落ちたら前回のまま errors (見張りは error)。前回も無ければ ok:false', () => {
  const { gas, clock, l2 } = world();
  gas.ctx.l2Record_();
  clock.tick(7 * H);
  l2.down = true;
  assert.throws(() => gas.ctx.l2Record_(), /growthepie \(L2 の比較\) を取得できませんでした: growthepie 503/);
  assert.equal(file(gas, 'l2-latest.json').list[0].k, 'base');
  assert.deepEqual(file(gas, 'l2-latest.json').errors, ['growthepie (L2 の比較) を取得できませんでした: growthepie 503']);
  gas.ctx.hbRun_('l2', gas.ctx.l2Record_);
  assert.equal(gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'l2').st, 'error');
  const z = world();
  z.l2.code = 404;
  const r = z.gas.get({ action: 'l2' });
  assert.equal(r.ok, false);
  assert.match(r.error, /growthepie \(L2 の比較\) を取得できませんでした: 404/);
});

test('通知: 手数料 (速い) が基準以上 → 1通 (12時間に1回)。オフ・送り先なし・急変の通知オフなら送らない。基準は pmConfig の notify で変える', () => {
  const { gas, clock, mp } = world({ mp: { fees: { fastestFee: 65, economyFee: 20 } } });
  assert.deepEqual([gas.ctx.ntfDefaults_().btcfee, gas.ctx.ntfDefaults_().feeHi, gas.ctx.ntfDefaults_().dChain], [true, 50, true]);
  gas.ctx.btcnetRecord_();
  let m = feeMails(gas);
  assert.equal(m.length, 1);
  assert.equal(m[0].subject, '【ポリマーケット】ビットコインの送金手数料が高くなっています: 速い 65 sat/vB');
  assert.match(m[0].body, /基準 \(50 sat\/vB\) を超えました/);
  assert.match(m[0].body, /・速い 65 ／ 30分 1 ／ 1時間 1 ／ 安い 20 sat\/vB/);
  assert.match(m[0].body, /■ いまの読み取り\n・送金手数料の目安は「速い」65 sat\/vB/);
  assert.match(m[0].body, /売買はしていません/);
  // 12時間に1回
  clock.tick(H); gas.ctx.btcnetRecord_();
  clock.tick(10 * H); gas.ctx.btcnetRecord_();
  assert.equal(feeMails(gas).length, 1, '12時間たつまでは送らない');
  clock.tick(H + M); gas.ctx.btcnetRecord_();
  assert.equal(feeMails(gas).length, 2, '12時間たてばまた送る');
  // 基準を上げる (pmConfig の notify・範囲 5〜1000)
  assert.equal(gas.post({ action: 'pmConfig', notify: { feeHi: 100 } }).ok, true);
  assert.equal(gas.ctx.ntf_().feeHi, 100);
  clock.tick(13 * H); gas.ctx.btcnetRecord_();
  assert.equal(feeMails(gas).length, 2, '65 < 100 なので送らない');
  gas.post({ action: 'pmConfig', notify: { feeHi: 2 } });
  assert.equal(gas.ctx.ntf_().feeHi, 5, '下限は 5');
  gas.post({ action: 'pmConfig', notify: { feeHi: 99999 } });
  assert.equal(gas.ctx.ntf_().feeHi, 1000, '上限は 1000');
  // オフ
  const z = world({ mp: { fees: { fastestFee: 65 } }, props: { PM_NOTIFY: JSON.stringify({ btcfee: false }) } });
  z.gas.ctx.btcnetRecord_();
  assert.equal(feeMails(z.gas).length, 0, 'btcfee がオフ');
  const y = world({ mp: { fees: { fastestFee: 65 } }, props: { MAIL_TO: '' } });
  y.gas.ctx.btcnetRecord_();
  assert.equal(feeMails(y.gas).length, 0, '送り先が無い');
  const x = world({ mp: { fees: { fastestFee: 65 } }, props: { PM_ALERT_ON: '0' } });
  x.gas.ctx.btcnetRecord_();
  assert.equal(feeMails(x.gas).length, 0, '急変の通知がオフ');
  // 基準ちょうどは送る・手数料が取れなかった回は送らない
  const w = world({ mp: { fees: { fastestFee: 50 } } });
  w.gas.ctx.btcnetRecord_();
  assert.equal(feeMails(w.gas).length, 1, '50 ちょうどは送る');
  const v = world({ mp: { fees: { fastestFee: 65 } } });
  v.mp.down.fees = true;
  v.gas.ctx.btcnetRecord_();
  assert.equal(feeMails(v.gas).length, 0, '手数料が取れなかった (前回も無い)');
});

test('毎朝のまとめ: 「■■ オンチェーン (ビットコインのネットワーク・指標・L2)」に読み取りと数字。オフ (dChain) なら出さない。記録が無ければ出さない', () => {
  const { gas } = world();
  assert.ok(!/■■ オンチェーン/.test(digest(gas).body), 'まだ記録が無い');
  recAll(gas);
  const m = digest(gas);
  assert.match(m.body, /■■ オンチェーン \(ビットコインのネットワーク・指標・L2\)\n■ ビットコインのネットワーク \(mempool\.space\)\n・送金手数料の目安は「速い」2 sat\/vB/);
  assert.match(m.body, /・手数料 速い 2・安い 1 sat\/vB ／ メモリプール 7\.7万件・32 MB ／ 次の難易度調整 12\/13 ごろ −6\.49% ／ ハッシュレート 976\.4 EH\/s ／ ブロックの高さ 978,977/);
  assert.match(m.body, /■ オンチェーン指標 BTC \(Coin Metrics・12\/5 時点\)\n・MVRV \(時価総額 ÷ 実現時価総額\) は 1\.85/);
  assert.match(m.body, /■ オンチェーン指標 ETH \(Coin Metrics・12\/5 時点\)/);
  assert.match(m.body, /■ L2 の比較 \(growthepie\)\n・この7日でアクティブアドレスがいちばん伸びた L2 は Unichain/);
  assert.match(m.body, /・アクティブアドレス \(1日・7日平均\): Base 110万 \(\+10%\) ／ Polygon PoS 60万 \(\+0%\)/);
  assert.match(m.body, /過去によく見られた傾向で、先のことを当てるものではありません/);
  assert.match(m.htmlBody, /⛓ オンチェーン \(ビットコインのネットワーク・指標・L2\)/);
  assert.ok(m.body.indexOf('■■ オンチェーン') > m.body.indexOf('■■ ポリマーケット'), 'Polymarket の後');
  const z = world({ props: { PM_NOTIFY: JSON.stringify({ dChain: false }) } });
  recAll(z.gas);
  assert.ok(!/オンチェーン/.test(digest(z.gas).body));
  // pmConfig でオフにもできる
  gas.post({ action: 'pmConfig', notify: { dChain: false } });
  assert.ok(!/■■ オンチェーン/.test(digest(gas).body));
});

test('レポート: parts chain →「## 17. オンチェーン (ビットコインのネットワーク・指標・L2)」(既定に入る)。日ごとの行・指標の表・L2 の表', () => {
  const { gas, clock } = world();
  recAll(gas);
  clock.tick(DAY); gas.ctx.btcnetRecord_();
  const t = gas.get({ action: 'report', days: '7', parts: 'chain' }).text;
  assert.match(t, /## 17\. オンチェーン \(ビットコインのネットワーク・指標・L2\)/);
  assert.match(t, /### ビットコインのネットワーク\nいまの読み取り: 送金手数料の目安は/);
  assert.match(t, /\| 2026-12-07 \| 2 \| 1 \| 32 \| 976\.4 \| 61\.7 \|\n\| 2026-12-08 \| 2 \| 1 \| 32 \| 976\.4 \| 61\.7 \|/);
  assert.match(t, /\| 日付 \(BTC\) \| 時価総額 \(10億ドル\) \| 実現時価総額 \(10億ドル\) \| MVRV \| アクティブアドレス \| 取引の数 \|/);
  assert.match(t, /\| 2026-12-05 \| 161\.72 \| 233\.7 \| 0\.692 \| 815087 \| 2062657 \|/);
  assert.match(t, /### L2 の比較 \(2026-12-05 まで/);
  assert.match(t, /\| Ethereum \(本体\) \| 430000 \| -4\.4 \| /);
  assert.match(t, /\| Base \| 1100000 \| 10 \| 4400000 \| 60000 \| 4000000000 \| 4500000000 \|/);
  assert.match(gas.get({ action: 'report', days: '7' }).text, /## 17\. オンチェーン/, '既定の parts に入る');
  const long = gas.get({ action: 'report', days: '180', parts: 'chain' }).text;
  const btcRows = long.split('### オンチェーン指標')[1].split('| 日付 (ETH)')[0].match(/^\| 20\d\d-/gm).length;
  assert.ok(btcRows <= 27, '長い期間は週に1行: ' + btcRows);
  const z = world();
  assert.match(z.gas.get({ action: 'report', days: '7', parts: 'chain' }).text, /\(まだ記録がありません\)/);
});

test('doGet btcnet・cm・l2: 合言葉が要る', () => {
  const { gas } = world({ props: { API_SECRET: 'himitsu-no-kotoba' } });
  for (const a of ['btcnet', 'cm', 'l2']) {
    const r0 = gas.get({ action: a });
    assert.equal(r0.ok, false);
    assert.equal(r0.needKey, true);
    assert.equal(r0[a], undefined);
    const r = gas.get({ action: a, key: 'himitsu-no-kotoba' });
    assert.equal(r.ok, true, a);
    assert.equal(r.version, gas.C.GAS_VERSION);
    assert.ok(r[a], a);
  }
});

test('定期の取得と見張り: SIDE_JOBS に btcnet (60分)・cm・l2 (360分)。HEALTH_JOBS に3つ。setup のあと pmAlert を回すと3つとも ok', () => {
  const { gas, clock } = world();
  assert.deepEqual(J(require('node:vm').runInContext('SIDE_JOBS.slice(-7, -4).map(function (j) { return [j.k, j.every]; })', gas.ctx)), [['btcnet', 60], ['cm', 360], ['l2', 360]]);
  const jobs = gas.get({ action: 'health' }).health.jobs, hj = k => jobs.find(j => j.k === k);
  assert.deepEqual([hj('btcnet').n, hj('btcnet').every, hj('cm').n, hj('cm').every, hj('l2').n, hj('l2').every],
    ['ビットコインのネットワーク (mempool.space)', '1時間ごと', 'オンチェーン指標 (Coin Metrics)', '6時間ごと', 'L2 の比較 (growthepie)', '6時間ごと']);
  // ほかが動いたばかりで、cm だけ6時間 (5分前) より前 → cm が動く。5時間前なら動かない
  const others = ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'cot', 'btcnet', 'l2', 'snap', 'sec', 'agent', 'x402eco'];
  const put = ago => gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.assign(Object.fromEntries(others.map(k => [k, clock.now])), { cm: clock.now - ago })));
  put(5 * H);
  assert.equal(gas.ctx.pmSideJobs_(), null);
  put(6 * H - 30000);
  assert.equal(gas.ctx.pmSideJobs_(), 'cm');
  assert.equal(gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'cm').st, 'ok');
});

const offline = async () => { throw new TypeError('offline'); };
const gasState = { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} };
const openChain = async (w, extra) => {
  const app = await openApp(Object.assign({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState }, extra || {}));
  app.run('switchTab("chain")');
  for (let i = 0; i < 10; i++) await app.settle();
  return app;
};
const cardText = (app, sel) => app.doc.querySelector(sel).textContent.replace(/\s+/g, ' ');

test('アプリ: 「⛓ オンチェーン」タブ (オプションの次)。読み取り・ビットコインのネットワークのカードとグラフ・指標 (BTC/ETH の切り替え・MVRV の目安の帯)・L2 の表 (並べ替え) と推移', async () => {
  const w = world();
  recAll(w.gas);
  const app = await openChain(w);
  try {
    const tabs = [...app.doc.querySelectorAll('nav.tabs button[data-tab]')].map(b => b.dataset.tab);
    assert.equal(tabs[tabs.indexOf('opt') + 1], 'chain', '「🎯 オプション」の次');
    assert.equal(app.doc.querySelector('nav.tabs button[data-tab="chain"]').textContent, '⛓ オンチェーン');
    assert.ok(app.doc.querySelector('#tab-chain').classList.contains('active'));
    // 読み取り (4つの元をまとめて)
    const hs = [...app.doc.querySelectorAll('#chRead h4')].map(h => h.textContent);
    assert.deepEqual(hs, ['🟧 ビットコインのネットワーク', '📏 オンチェーン指標 (ビットコイン)', '📏 オンチェーン指標 (イーサ)', '🧩 L2 の比較', '🤖 AIエージェント経済 (x402)', '📦 x402 の広がり']);
    assert.equal(app.doc.querySelectorAll('#chRead li').length, 4 + 3 + 3 + 4 + 4 + 6);
    assert.ok(app.doc.querySelector('#chRead .term[data-term="mvrv"]'), '用語にリンク');
    // ビットコインのネットワーク
    assert.match(cardText(app, '#bnSum [data-bn="fee"]'), /送金手数料.*速い 2 sat\/vB.*安い 1 ・ 1時間 1 sat\/vB.*とても空いている/);
    assert.ok(!/通知の基準/.test(cardText(app, '#bnSum [data-bn="fee"]')));
    assert.match(cardText(app, '#bnSum [data-bn="mempool"]'), /未処理の取引 \(メモリプール\).*7\.7万件.*32 MB \(ブロックおよそ 32個分\).*0\.057 BTC/);
    assert.match(cardText(app, '#bnSum [data-bn="diff"]'), /次の難易度調整.*−6\.49% の見込み.*61\.7% 進んだ ・ あと 772 ブロック.*12\/13 ごろ ・ 前回 \+7\.61%/);
    assert.equal(app.doc.querySelector('#bnSum [data-bn="diff"] .ch-prog i').style.width, '62%');
    assert.match(cardText(app, '#bnSum [data-bn="hash"]'), /ハッシュレート.*976\.4 EH\/s.*30日前より \+11\.1% ・ 前の週より \+5\.3%/);
    assert.ok(app.doc.querySelector('#bnCharts [data-bnchart="hash"] svg'), 'ハッシュレートの推移');
    assert.match(app.text('#bnCharts [data-bnchart="fee"]'), /記録が2日分以上たまると描きます/);
    assert.match(app.text('#bnInfo'), /時点 ・ ブロック 978,977/);
    // 指標: BTC
    assert.match(cardText(app, '#cmSum [data-cm="mvrv"]'), /MVRV.*1\.85.*ふつう/);
    assert.equal(app.doc.querySelector('#cmSum .ch-zone i').style.left, '46%', '0〜4 の帯の中の位置 (1.85 ÷ 4)');
    assert.match(cardText(app, '#cmSum [data-cm="real"]'), /実現時価総額.*1\.34兆ドル.*30日で \+3%.*新しいお金が入ってきています/);
    assert.match(cardText(app, '#cmSum [data-cm="aa"]'), /アクティブアドレス.*80万 \(7日平均\).*30日前より \+14\.3%/);
    assert.match(cardText(app, '#cmSum [data-cm="tx"]'), /取引の数.*45万件 \(7日平均\).*−10%.*3\.5 BTC/);
    assert.match(app.text('#cmSum'), /1 未満 = 平均の買値より安い \(歴史的には底に近いことが多い\)・1〜2 = ふつう・3 以上 = 過熱/);
    assert.equal(app.doc.querySelectorAll('#cmCharts [data-cmchart] svg').length, 2, 'MVRV と実現時価総額の推移');
    assert.match(app.text('#cmInfo'), /^12\/05 までの日ごとの数字/);
    // ETH に切り替え
    app.doc.querySelector('#cmSw [data-cmasset="eth"]').click();
    assert.ok(app.doc.querySelector('#cmSw [data-cmasset="eth"]').classList.contains('active'));
    assert.match(cardText(app, '#cmSum [data-cm="mvrv"]'), /0\.69.*平均の買値より安い.*歴史的には底に近いことが多かった水準ですが、さらに下がることもあります/);
    assert.match(cardText(app, '#cmSum [data-cm="tx"]'), /ETH/);
    // L2 の表 (アクティブアドレスの順・上はイーサリアム本体)
    const names = () => [...app.doc.querySelectorAll('#l2Tbl tbody tr')].map(r => r.dataset.l2);
    assert.deepEqual(names().slice(0, 4), ['ethereum', 'base', 'polygon_pos', 'celo']);
    assert.ok(app.doc.querySelector('#l2Tbl tr[data-l2="ethereum"]').classList.contains('l2-eth'));
    assert.match(app.doc.querySelector('#l2Tbl tr[data-l2="base"]').textContent.replace(/\s+/g, ' '), /Base\s*110万\s*\+10%\s*440万\s*6万ドル \+20%\s*40\.0億ドル\s*45\.0億ドル/);
    app.doc.querySelector('#l2Sort [data-l2sort="aa7"]').click();
    assert.deepEqual(names().slice(0, 3), ['ethereum', 'unichain', 'base'], '7日の変化の順');
    app.doc.querySelector('#l2Sort [data-l2sort="fee"]').click();
    assert.deepEqual(names().slice(1, 3), ['base', 'arbitrum'], '手数料の順');
    app.doc.querySelector('#l2Sort [data-l2sort="tx"]').click();
    assert.deepEqual(names().slice(1, 3), ['base', 'polygon_pos']);
    assert.ok(app.doc.querySelector('#l2Sort [data-l2sort="tx"]').classList.contains('active'));
    assert.match(app.text('#l2Tbl'), /L2 全体 \(18個\): アクティブアドレス 1日 366\.8万 \(\+5%\)・手数料 1日 11万ドル \(\+1\.1%\)・Base の割合 30%/);
    assert.deepEqual([...app.doc.querySelectorAll('#l2Charts [data-l2chart]')].map(x => x.dataset.l2chart), ['base', 'arbitrum', 'optimism']);
    assert.equal(app.doc.querySelectorAll('#l2Charts svg').length, 3);
    for (const k of ['bn_cache_v1', 'cm_cache_v1', 'l2_cache_v1']) assert.ok(app.win.localStorage.getItem(k), '端末に控える: ' + k);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 手数料の推移は記録が2日分から (点線は「安い」)。手数料が基準以上ならカードに印', async () => {
  const w = world({ mp: { fees: { fastestFee: 65, economyFee: 20 } } });
  recAll(w.gas);
  w.clock.tick(DAY); w.gas.ctx.btcnetRecord_();
  const app = await openChain(w);
  try {
    assert.ok(app.doc.querySelector('#bnCharts [data-bnchart="fee"] svg'));
    assert.equal(app.doc.querySelectorAll('#bnCharts [data-bnchart="fee"] svg path').length, 2, '速い (線) と安い (点線)');
    assert.match(cardText(app, '#bnSum [data-bn="fee"]'), /速い 65 sat\/vB.*⚠ 通知の基準 \(50\) 以上/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 状態 — サーバー未設定・取得できない・前回の控え (端末) がある時・一部取得できず', async () => {
  let app = await openApp({ fetch: offline, state: { projects: [], settings: { gasAuto: false }, deleted: {} } });
  try {
    app.run('switchTab("chain")');
    for (let i = 0; i < 4; i++) await app.settle();
    for (const s of ['#bnSum', '#cmSum', '#l2Tbl', '#agSum', '#chRead']) assert.match(app.text(s), /設定でサーバー \(Apps Script\) の URL を入れると表示されます/, s);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 取得できない (前回も無い)
  const z = world();
  z.mp.all = true; z.cm.code = 500; z.l2.down = true; z.ag.down.afg = true; z.ag.down.bz = true; z.xe.down.npm = true; z.xe.down.reg = true; z.xe.down.gh = true;
  app = await openChain(z);
  try {
    assert.match(app.text('#bnSum'), /取得できませんでした: mempool\.space に接続できません/);
    assert.match(app.text('#cmSum'), /取得できませんでした: Coin Metrics を取得できませんでした: 500/);
    assert.match(app.text('#l2Tbl'), /取得できませんでした: growthepie \(L2 の比較\) を取得できませんでした: growthepie 503/);
    assert.match(app.text('#chRead'), /読み取れる材料がありません/);
    assert.match(app.text('#agSum'), /取得できませんでした: AIエージェント経済の数 \(Agentic Finance Graph・Bazaar\) を取得できませんでした/);
    assert.match(app.text('#xeSum'), /取得できませんでした: x402 の広がり \(npm・GitHub\) を取得できませんでした/);
    assert.match(app.text('#chInfo'), /一部取得できず \(5つ\)/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 前回の控え (端末) があり、サーバーが落ちている
  const y = world();
  recAll(y.gas);
  const bn = { btcnet: J(y.gas.ctx.btcnetCache_()), hist: {}, feeHi: 50 }, cmc = J(y.gas.ctx.cmCache_()), l2c = J(y.gas.ctx.l2Cache_());
  for (const f of ['btcnet-latest.json', 'cm-latest.json', 'l2-latest.json']) y.gas.ctx.pmWrite_(f, 'null');
  y.mp.all = true; y.cm.code = 500; y.l2.down = true;
  app = await openChain(y, { storage: { bn_cache_v1: JSON.stringify(bn), cm_cache_v1: JSON.stringify(cmc), l2_cache_v1: JSON.stringify(l2c) } });
  try {
    assert.match(app.text('#bnSum'), /速い 2 sat\/vB/, '前回の内容を出す');
    assert.match(app.text('#cmSum'), /1\.85/);
    assert.match(app.text('#l2Tbl'), /Base/);
    for (const s of ['#bnInfo', '#cmInfo', '#l2Info']) assert.match(app.text(s), /最新の取得に失敗しました。前回の内容を表示しています/, s);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 一部取得できず (ハッシュレートだけ落ちた)
  const x = world();
  x.mp.down.hash = true;
  recAll(x.gas);
  app = await openChain(x);
  try {
    assert.match(app.text('#bnInfo'), /一部取得できず \(ハッシュレート\)/);
    assert.match(cardText(app, '#bnSum [data-bn="hash"]'), /取得できませんでした/);
    assert.match(app.text('#bnCharts [data-bnchart="hash"]'), /ハッシュレートを取得できませんでした/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 外から来る文字はエスケープする (チェーンの名前など)・↻ で取り直す', async () => {
  const w = world();
  recAll(w.gas);
  const l2c = J(w.gas.ctx.l2Cache_());
  l2c.list[0].n = '<img src=x onerror="window.__x=1">Base';
  l2c.read = ['<b id="evil">太字</b>'];
  w.gas.ctx.pmWrite_('l2-latest.json', 'null');
  w.l2.down = true;
  const app = await openChain(w, { storage: { l2_cache_v1: JSON.stringify(l2c) } });
  try {
    assert.equal(app.doc.querySelector('#l2Tbl img'), null);
    assert.match(app.text('#l2Tbl'), /<img src=x/);
    assert.equal(app.doc.querySelector('#evil'), null);
    assert.equal(app.win.__x, undefined);
    // ↻ (サーバーが直った)
    w.l2.down = false;
    const before = w.l2.calls.length;
    w.clock.tick(11 * M);
    app.doc.querySelector('#chReload').click();
    for (let i = 0; i < 8; i++) await app.settle();
    assert.ok(w.l2.calls.length > before, 'force=1 で取り直す');
    assert.ok(!/<img/.test(app.text('#l2Tbl')));
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

const homeCard = app => [...app.doc.querySelectorAll('#homeBody .hm-card')].find(c => c.querySelector('h3').textContent === 'オンチェーン');
const openHome = async w => { const app = await openApp({ clock: w.clock, gas: w.gas, fetch: offline, state: gasState }); for (let i = 0; i < 10; i++) await app.settle(); return app; };
const hiRows = app => [...app.doc.querySelectorAll('#hmHi [data-hi]')].map(r => ({ k: r.dataset.hi, jump: r.dataset.jump, t: r.textContent.replace(/\s+/g, ' ') }));

test('アプリ: ホームの「⛓ オンチェーン」(横いっぱい・お金の流れの後)。BTC の手数料・MVRV (目安)・次の難易度調整・いちばん伸びた L2', async () => {
  const w = world();
  recAll(w.gas);
  const app = await openHome(w);
  try {
    const card = homeCard(app);
    assert.ok(card, 'カードがある');
    assert.ok(card.classList.contains('hm-wide'));
    const titles = [...app.doc.querySelectorAll('#homeBody .hm-card h3')].map(h => h.textContent);
    assert.equal(titles[titles.indexOf('お金の流れ') + 1], 'オンチェーン');
    assert.equal(titles[titles.indexOf('オンチェーン') + 1], '米国のお金の流れ');
    const t = card.textContent.replace(/\s+/g, ' ');
    assert.match(t, /BTC の送金手数料2 sat\/vBとても空いている/);
    assert.match(t, /BTC の MVRV1\.85 🟡ふつう/);
    assert.match(t, /次の難易度調整−6\.49%12\/13 ごろ/);
    assert.match(t, /いちばん伸びた L2: Unichainアクティブアドレス 1日 42万\+40%/);
    card.querySelector('[data-jump="chain"]').click();
    assert.ok(app.doc.querySelector('#tab-chain').classList.contains('active'), '押すとオンチェーンのタブ');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // サーバー未設定
  const a2 = await openApp({ fetch: offline, state: { projects: [], settings: { gasAuto: false }, deleted: {} } });
  try {
    for (let i = 0; i < 4; i++) await a2.settle();
    const c = homeCard(a2);
    assert.match(c.textContent, /設定でサーバー \(Apps Script\) の URL を入れると表示されます/);
    assert.deepEqual(a2.errors, []);
  } finally { a2.close(); }
  // 取得できない
  const z = world();
  z.mp.all = true; z.cm.code = 500; z.l2.down = true;
  const a3 = await openHome(z);
  try {
    assert.match(homeCard(a3).textContent, /取得できませんでした/);
    assert.deepEqual(a3.errors, []);
  } finally { a3.close(); }
});

test('アプリ: 今日の注目 — 手数料が基準以上・難易度調整 (2日以内に ±5%)・ハッシュレートの1週間 −10%・L2 の7日 +30%', async () => {
  // ふだん: L2 (Unichain +40%) だけ
  let w = world();
  recAll(w.gas);
  let app = await openHome(w);
  try {
    const rows = hiRows(app).filter(r => ['btcfee', 'diff', 'hash', 'mvrv', 'l2'].includes(r.k));
    assert.deepEqual(rows.map(r => r.k), ['l2']);
    assert.match(rows[0].t, /Unichain の利用者が増えています \(L2\).*アクティブアドレス 1日 42万 ・ 前の7日より \+40%/);
    assert.equal(rows[0].jump, 'chain');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 手数料 65 (基準 50)・難易度調整 +6% が1日後・ハッシュレートの急落
  w = world({ mp: { fees: { fastestFee: 65 }, diff: { difficultyChange: 6.2, estimatedRetargetDate: Date.parse('2026-12-08T09:00:00+09:00') }, hashLast7: 800 } });
  recAll(w.gas);
  app = await openHome(w);
  try {
    const rows = hiRows(app), by = k => rows.find(r => r.k === k);
    assert.match(by('btcfee').t, /ビットコインの送金手数料が高くなっています.*速い 65 sat\/vB \(基準 50\) ・ 混んでいる/);
    assert.match(by('diff').t, /ビットコインの難易度調整が近づいています \(\+6\.2% の見込み\).*12\/8 ごろ ・ あと 772 ブロック ・ 採掘業者の負担が重くなる/);
    assert.match(by('hash').t, /ハッシュレートが1週間で急に下がりました.*前の週より −15\.8%/);
    for (const k of ['btcfee', 'diff', 'hash']) assert.equal(by(k).jump, 'chain');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // 基準を上げると出ない (サーバーの feeHi を使う)・難易度調整が3日後なら出ない
  w = world({ mp: { fees: { fastestFee: 65 }, diff: { difficultyChange: 6.2, estimatedRetargetDate: Date.parse('2026-12-10T12:00:00+09:00') } }, props: { PM_NOTIFY: JSON.stringify({ feeHi: 100 }) } });
  recAll(w.gas);
  app = await openHome(w);
  try {
    const ks = hiRows(app).map(r => r.k);
    assert.ok(!ks.includes('btcfee'), '65 < 100');
    assert.ok(!ks.includes('diff'), '3日後');
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 今日の注目 — MVRV が 1 を下回った / 3 を上回った (7日以内に越えた時だけ)', async () => {
  let w = world({ cm: { mvrv: { btc: age => age === 0 ? 0.95 : 1.1, eth: age => age <= 1 ? 3.2 : 2.9 } } });
  recAll(w.gas);
  let app = await openHome(w);
  try {
    const rows = hiRows(app).filter(r => r.k === 'mvrv');
    assert.equal(rows.length, 2);
    assert.match(rows.find(r => /ビットコイン/.test(r.t)).t, /ビットコイン の MVRV が 1 を下回りました.*いま 0\.95 ・ 平均の買値より安い水準/);
    assert.match(rows.find(r => /イーサ/.test(r.t)).t, /イーサ の MVRV が 3 を上回りました.*いま 3\.20 ・ 過熱の水準/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
  // ずっと 1 未満 (越えたのではない) → 出さない
  w = world({ cm: { mvrv: { btc: () => 0.9, eth: () => 0.8 } } });
  recAll(w.gas);
  app = await openHome(w);
  try {
    assert.equal(hiRows(app).filter(r => r.k === 'mvrv').length, 0);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: 設定 (手数料の通知・毎朝のまとめ)・記録をAIに渡す (chain)・用語', async () => {
  const w = world();
  const app = await openHome(w);
  try {
    assert.ok(app.doc.querySelector('input[type="checkbox"][value="chain"]').checked, '記録をAIに渡すに chain (既定でオン)');
    const fee = app.doc.querySelector('[data-ntf="btcfee"]'), hi = app.doc.querySelector('[data-ntf="feeHi"]');
    assert.ok(fee && hi, '通知の条件に btcfee と feeHi');
    assert.equal(fee.closest('.ntf-g'), hi.closest('.ntf-g'), '同じ囲み');
    assert.match(hi.closest('.ntf-r').textContent, /sat\/vB 以上/);
    const nt = app.doc.querySelector('[data-ntf="dChain"]');
    let el = nt.closest('label'), inDigest = false;
    while ((el = el.previousElementSibling)) if (/🗞 毎朝のまとめに入れるもの/.test(el.textContent)) inDigest = true;
    assert.ok(inDigest, '「🗞 毎朝のまとめに入れるもの」の中');
    const G = app.run('GLOSS');
    for (const id of ['mempool', 'satvb', 'difficulty', 'hashrate', 'mvrv', 'realcap', 'activeaddr', 'l2']) {
      assert.ok(G[id] && G[id].n && G[id].s, id);
      (G[id].r || []).forEach(r => assert.ok(G[r], id + ' の関連 ' + r + ' がある'));
    }
    const seen = {};
    for (const [k, g] of Object.entries(G)) for (const a of g.a || []) { assert.ok(!seen[a], '別名の重なり: ' + a + ' (' + seen[a] + ' と ' + k + ')'); seen[a] = k; }
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
