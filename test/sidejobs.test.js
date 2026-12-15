'use strict';
/* 定期の取得の順番待ち: オプション・ニュース・米国のお金の流れ・DefiLlama その2・Hyperliquid その2 は pmRecord (1時間ごと) ではなく、
   pmAlert (10分おき) の最後に1回1つずつ動かす (pmRecord が6分の制限に近づかないように) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./helpers/gas');
const { createClock } = require('./helpers/clock');
const { deribitFetch } = require('./helpers/deribit');
const { newsFetch, NEWS_URLS } = require('./helpers/news');
const { usFetch } = require('./helpers/usflow');
const { llama2Fetch } = require('./helpers/llama2');
const { hl2Fetch } = require('./helpers/hl2');
const { cgFetch } = require('./helpers/cg');
const { okxFetch } = require('./helpers/okx');
const { cotFetch } = require('./helpers/cot');
const { mempoolFetch } = require('./helpers/mempool');
const { cmFetch } = require('./helpers/coinmetrics');
const { l2Fetch: gpFetch } = require('./helpers/l2');
const { snapshotFetch } = require('./helpers/snapshot');
const { secFetch } = require('./helpers/sec');
const { agentFetch } = require('./helpers/agent');
const { x402ecoFetch } = require('./helpers/x402eco');

const M = 60000, H = 60 * M;
const NEWS = Object.values(NEWS_URLS);
const LLAMA2 = /^https:\/\/(api\.llama\.fi\/hacks|stablecoins\.llama\.fi\/stablecoins\?|api\.llama\.fi\/overview\/dexs|yields\.llama\.fi\/pools)/;
/** 通信の行き先を定期の取得の名前に分ける (それ以外は null) */
const HL2_TYPES = ['vaultDetails', 'clearinghouseState', 'spotClearinghouseState', 'allMids', 'spotDeployState', 'perpDeployAuctionStatus'];
const isHl2 = (url, params) => /^https:\/\/stats-data\.hyperliquid\.xyz\//.test(url)
  || (/^https:\/\/api\.hyperliquid\.xyz\/info/.test(url) && !!params && HL2_TYPES.includes(JSON.parse(params.payload).type));
const kindOf = (url, params) => isHl2(url, params) ? 'hl2' : /^https:\/\/www\.deribit\.com\//.test(url) ? 'opt'
  : NEWS.some(u => url.startsWith(u)) ? 'news'
  : /^https:\/\/(api\.fiscaldata\.treasury\.gov|markets\.newyorkfed\.org)\//.test(url) ? 'us'
  : LLAMA2.test(url) ? 'llama2' : /^https:\/\/api\.coingecko\.com\//.test(url) ? 'cg' : /^https:\/\/www\.okx\.com\//.test(url) ? 'okx'
  : /^https:\/\/api\.elections\.kalshi\.com\/trade-api\/v2\/markets\?series_ticker=/.test(url) ? 'cmp2' : /^https:\/\/publicreporting\.cftc\.gov\//.test(url) ? 'cot'
  : /^https:\/\/hub\.snapshot\.org\//.test(url) ? 'snap' : /^https:\/\/(efts|data)\.sec\.gov\//.test(url) ? 'sec'
  : /^https:\/\/(agenticfinancegraph\.com|api\.cdp\.coinbase\.com)\//.test(url) ? 'agent'
  : /^https:\/\/(api\.npmjs\.org|registry\.npmjs\.org|api\.github\.com)\//.test(url) ? 'x402eco' : null;

function world(opts) {
  opts = opts || {};
  const clock = createClock('2026-11-14T10:00:00+09:00');
  const st = { optDown: false, gammaDown: false, optSlow: 0 };
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const deribit = deribitFetch(clock), news = newsFetch(clock), us = usFetch(clock, { auctions: [] }), l2 = llama2Fetch(clock), h2 = hl2Fetch(clock);
  const cg = cgFetch(clock), okx = okxFetch(clock, { liq: {} }), cot = cotFetch(clock);
  const mp = mempoolFetch(clock), cmf = cmFetch(clock), gp = gpFetch(clock), sn = snapshotFetch(clock), se = secFetch(clock), agf = agentFetch(clock), xef = x402ecoFetch(clock);   // ガバナンス投票・SEC の届出 (初めての回は覚えるだけなので通知は出さない)・オンチェーン (手数料は低いので通知は出さない)
  const fetch = (url, params) => {
    if (/deribit/.test(url) && st.optDown) throw new Error('Deribit 503');
    if (/deribit/.test(url) && st.optSlow) clock.tick(st.optSlow);   // 時間のかかる取得
    const dr = deribit(url) || news(url, params) || us(url) || l2(url) || h2(url, params) || cg(url, params) || okx(url, params) || cot(url) || mp(url) || cmf(url) || gp(url, params) || sn(url, params) || se(url, params) || agf(url, params) || xef(url, params); if (dr) return dr;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) {
      if (st.gammaDown) throw new Error('Gamma 503');
      return ok(Number(new URL(url).searchParams.get('offset')) === 0 ? [{ id: '1', question: 'Q', outcomes: '["Yes","No"]', outcomePrices: '["0.5","0.5"]', volume24hr: 1, closed: false, events: [{ id: 'e', title: 'E', slug: 'e' }] }] : []);
    }
    if (/gamma-api/.test(url)) return ok({ events: [] });
    if (/kalshi/.test(url)) return ok({ events: [] });
    if (/hyperliquid/.test(url)) { const b = JSON.parse(params.payload); return ok(b.type === 'metaAndAssetCtxs' ? [{ universe: [{ name: 'BTC' }] }, [{ markPx: '1', prevDayPx: '1', openInterest: '1', funding: '0', dayNtlVlm: '1', premium: '0' }]] : []); }
    throw new Error('取得できません: ' + url);   // FRED など
  };
  const gas = loadGas({ clock, fetch, props: opts.props || { MAIL_TO: 'muse@example.com' } });
  if (opts.setup !== false) gas.ctx.setup();
  /** fn を動かし、その間に通信した定期の取得の名前 (重なりなし) を返す */
  const kinds = fn => {
    const from = gas.fetchLog.length;
    fn();
    return [...new Set(gas.fetchLog.slice(from).map(x => kindOf(x.url, x.params)).filter(Boolean))];
  };
  /** pmAlert を1回動かし、その回に動いた定期の取得の名前 (SIDE_LAST の控えが新しくなったもの) を返す。
      (米国のお金の流れは3時間は取り直さないので、通信の有無では分からない) */
  const alert = () => {
    const before = sideLast(gas);
    gas.ctx.pmAlert();
    const after = sideLast(gas);
    return Object.keys(after).filter(k => after[k] !== before[k]);
  };
  return { clock, gas, st, kinds, alert };
}
const health = gas => Object.fromEntries(gas.get({ action: 'health' }).health.jobs.map(j => [j.k, j]));
const sideLast = gas => JSON.parse(gas.props.getProperty('SIDE_LAST') || '{}');

test('pmRecord: Polymarket・マクロ・Kalshi・Hyperliquid だけ。Deribit・RSS・財務省/NY連銀・DefiLlama その2・Hyperliquid その2 には取りに行かない', () => {
  const { gas, clock, kinds } = world({ setup: false });
  const from = gas.fetchLog.length;
  assert.deepEqual(kinds(() => gas.ctx.pmRecord()), []);
  const urls = gas.fetchLog.slice(from).map(x => x.url);
  assert.ok(urls.some(u => /gamma-api\.polymarket\.com\/markets/.test(u)), 'Polymarket');
  assert.ok(urls.some(u => /fred\.stlouisfed\.org/.test(u)), 'マクロ (FRED)');
  assert.ok(urls.some(u => /kalshi/.test(u)), 'Kalshi');
  assert.ok(urls.some(u => /hyperliquid/.test(u)), 'Hyperliquid');
  const h = health(gas);
  assert.deepEqual([h.record.st, h.fed.st, h.hl.st], ['ok', 'ok', 'ok']);
  assert.ok(gas.props.getProperty('HB_macro') || gas.props.getProperty('HBE_macro'), 'マクロも動いた');
  assert.deepEqual([h.opt.st, h.news.st, h.us.st, h.llama2.st, h.hl2.st, h.cg.st, h.okx.st, h.cmp2.st, h.cot.st], ['never', 'never', 'never', 'never', 'never', 'never', 'never', 'never', 'never']);
  assert.equal(gas.props.getProperty('SIDE_LAST'), null);
  assert.ok(!urls.some(u => /kalshi\.com\/trade-api\/v2\/markets\?series_ticker=/.test(u)), 'Kalshi その2 (cmp2) は pmRecord では取りに行かない');
  assert.ok(!urls.some(u => /cftc\.gov/.test(u)), 'CFTC も');
  // 1時間後の pmRecord でも同じ
  clock.tick(H);
  assert.deepEqual(kinds(() => gas.ctx.pmRecord()), []);
  assert.equal(gas.ctx.PM_RUN_T0, 0);
});

test('順番: pmAlert のたびに1つずつ opt → news → us → llama2 → hl2 → cg → okx → (cmp2 → cot → btcnet → cm → l2 → snap → sec)。1時間たつまでは何もしない。60分 (1分早くても) で次の回', () => {
  const { gas, clock, alert } = world();
  const runs = [];
  for (let i = 0; i < 7; i++) { runs.push(alert()); clock.tick(10 * M); }
  assert.deepEqual(runs, [['opt'], ['news'], ['us'], ['llama2'], ['hl2'], ['cg'], ['okx']], 'okx はまだ一度も動いていないので、60分たった opt より先');
  const last = sideLast(gas);
  assert.deepEqual(Object.keys(last), ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx']);
  assert.equal(last.news - last.opt, 10 * M);
  // ここで opt から 70分。まだ一度も動いていない cmp2 が先、2つ目に opt (予定より10分遅れ)。news はまだ60分なので動かさない
  assert.deepEqual(alert(), ['opt', 'cmp2']);
  assert.ok(sideLast(gas).cmp2 === sideLast(gas).opt);
  clock.tick(10 * M);
  assert.deepEqual(alert(), ['news', 'cot'], 'cot (12時間ごと) も初めてなので先、2つ目に news (70分)');
  clock.tick(10 * M);
  assert.deepEqual(alert(), ['us', 'btcnet'], 'まだ一度も動いていない btcnet (オンチェーン) が先、2つ目に us (70分)');
  clock.tick(8 * M);
  assert.deepEqual(alert(), ['cm'], 'cm も初めてなので先。llama2 は68分 (まだ10分遅れていない) なので2つ目にしない');
  clock.tick(M);
  assert.deepEqual(alert(), ['llama2', 'l2'], 'l2 も初めて。2つ目に llama2 (69分 = 1分早くても10分遅れ)');
  clock.tick(M);
  assert.deepEqual(alert(), ['snap'], 'ガバナンス投票 (snap) も初めてなので先。hl2 は60分 (まだ10分遅れていない) なので2つ目にしない');
  clock.tick(M);
  assert.deepEqual(alert(), ['sec'], 'SEC の届出 (sec) も初めて');
  clock.tick(8 * M);
  assert.deepEqual(alert(), ['hl2', 'agent'], 'AIエージェント経済 (agent) も初めてなので先、2つ目に hl2 (69分 = 初めてのものが続いた分だけ遅れる)');
  clock.tick(M);
  assert.deepEqual(alert(), ['x402eco'], 'x402 の広がり (x402eco) も初めてなので先。cg は60分 (まだ10分遅れていない) なので2つ目にしない');
  clock.tick(9 * M);
  assert.deepEqual(alert(), ['cg'], 'cg は69分。okx は59分 (まだ10分遅れていない) なので2つ目にしない');
  clock.tick(M);
  assert.deepEqual(alert(), ['okx'], '60分');
  clock.tick(M);
  assert.deepEqual(alert(), [], 'opt はまだ 50分。cot・x402eco は12時間・cm と l2 と sec は6時間・snap は3時間たつまで動かない');
  assert.equal(gas.ctx.PM_RUN_T0, 0, '終わったら目安を 0 に戻す');
});

test('順番: 1つ目が60秒未満で終わったら、予定より10分以上遅れているものをもう1つ。遅い回・遅れていないもの・まだ一度も動いていないものは2つ目にしない', () => {
  const { gas, clock, st, alert } = world({ setup: false });
  const now = clock.now;
  const put = o => gas.props.setProperty('SIDE_LAST', JSON.stringify(Object.assign({ opt: now, news: now, us: now, llama2: now, hl2: now, cg: now, okx: now, cmp2: now, cot: now, btcnet: now, cm: now, l2: now, snap: now, sec: now, agent: now, x402eco: now }, o)));
  put({ opt: now - 80 * M, news: now - 75 * M, us: now - 65 * M });
  assert.deepEqual(alert(), ['opt', 'news'], 'news は15分遅れ → 2つ目に動かす');
  put({ opt: now - 80 * M, news: now - 65 * M });
  assert.deepEqual(alert(), ['opt'], 'news の遅れは5分 → 動かさない');
  put({ opt: now - 80 * M, cg: now - 125 * M, okx: now - 130 * M });
  assert.deepEqual(alert(), ['cg', 'okx'], '一番待っている okx (70分遅れ) と、2つ目に cg (65分遅れ。cg も1時間ごと。中で部分ごとの予定を見る)。opt (20分遅れ) は次の回');
  assert.ok(sideLast(gas).opt === now - 80 * M);
  put({});
  const o = JSON.parse(gas.props.getProperty('SIDE_LAST')); delete o.cg; delete o.okx; gas.props.setProperty('SIDE_LAST', JSON.stringify(o));
  assert.deepEqual(alert(), ['cg'], 'まだ一度も動いていないものが2つ → 1つ目 (並び順) だけ。もう1つは2つ目に回さない (足したばかりの取得で回を重くしない)');
  put({ opt: now - 80 * M, news: now - 75 * M });
  st.optSlow = 70000;
  assert.deepEqual(alert(), ['opt'], '1つ目に60秒以上かかったら2つ目はしない');
  st.optSlow = 0;
  assert.equal(gas.ctx.pmSideJobs_(), 'news', 'pmSideJobs_ 自体はいつも1つ');
});

test('順番: 1時間ごとの8つの取得 (cg・cmp2 も) と12時間ごとの cot を10分おきの pmAlert で回しても、どれも70分以内に動く (12時間)。オンチェーンの btcnet と Kalshi その2 (cmp2) は80分以内、cm・l2・sec は6時間ごと・snap は3時間ごと', () => {
  const { gas, clock, alert } = world();
  const seen = {}, gaps = {};
  for (let i = 0; i < 6 * 12; i++) {
    for (const k of alert()) { if (seen[k]) (gaps[k] = gaps[k] || []).push((clock.now - seen[k]) / M); seen[k] = clock.now; }
    clock.tick(10 * M);
  }
  for (const k of ['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2']) {
    assert.ok(gaps[k].length >= (k === 'cmp2' ? 8 : 9), k + ' は12時間で9回以上 (8つとも1時間ごと。1つ目が早く終われば2つ目も動くので、ふだんは70分おき。2026-12 (update41) で AIエージェント経済 (3時間ごと) を足し、cmp2 は8回以上)');
    // 2026-12 (update38) ガバナンス投票 (3時間ごと)・SEC の届出 (6時間ごと) を足して1時間に約9.9回分: cmp2 は btcnet と同じく、ときどき80分 (見張りの max 6時間に収まる)
    // 2026-12 (update43) x402 の広がり (12時間ごと) を足し、初めて動く回の分だけ1時間ごとのものが1回だけ80分になることがある (見張りの max 6時間に収まる)
    assert.ok(Math.max(...gaps[k]) <= 80, k + ': ' + gaps[k].join(','));
    assert.ok(k === 'cmp2' || gaps[k].filter(g => g > 70).length <= 1, k + ' の80分は1回まで: ' + gaps[k].join(','));
  }
  assert.ok(gaps.snap.length >= 3 && gaps.snap.every(g => g === 180), 'snap は3時間ごと: ' + gaps.snap.join(','));
  assert.deepEqual(gaps.sec, [360], 'sec は6時間ごと');
  assert.ok(gaps.agent.length >= 3 && gaps.agent.every(g => g === 180), 'agent (AIエージェント経済) は3時間ごと: ' + gaps.agent.join(','));
  assert.ok(seen.cot && !gaps.cot, 'cot は12時間で1回だけ (12時間ごと)');
  assert.ok(seen.x402eco && !gaps.x402eco, 'x402eco も12時間で1回だけ (12時間ごと)');
  assert.ok(gaps.btcnet.length >= 8 && Math.max(...gaps.btcnet) <= 80, 'btcnet: ' + gaps.btcnet.join(','));
  assert.deepEqual(gaps.cm, [360], 'cm は6時間ごと');
  assert.deepEqual(gaps.l2, [360], 'l2 は6時間ごと');
  const h = health(gas);
  assert.deepEqual(['opt', 'news', 'us', 'llama2', 'hl2', 'cg', 'okx', 'cmp2', 'cot', 'btcnet', 'cm', 'l2', 'snap', 'sec', 'agent', 'x402eco'].map(k => h[k].st), Array(16).fill('ok'));
});

test('順番: 一番長く待っているものから。1回に1つだけ。時間になったものが無ければ null', () => {
  const { gas, clock } = world({ setup: false });
  const now = clock.now;
  gas.props.setProperty('SIDE_LAST', JSON.stringify({ opt: now - 2 * H, news: now - 3 * H, us: now - 90 * M, llama2: now - 30 * M, hl2: now - 20 * M, cg: now - 30 * M, okx: now - 10 * M, cmp2: now - 20 * M, cot: now - 11 * H, btcnet: now - 30 * M, cm: now - 5 * H, l2: now - 5 * H, snap: now - 2 * H, sec: now - 5 * H, agent: now - 2 * H, x402eco: now - 5 * H, old: 1 }));
  const got = [];
  for (let i = 0; i < 4; i++) got.push(gas.ctx.pmSideJobs_());
  assert.deepEqual(got, ['news', 'opt', 'us', null]);
  const last = sideLast(gas);
  assert.equal(last.old, undefined, 'SIDE_JOBS に無い名前は消す');
  assert.equal(last.llama2, now - 30 * M);
  assert.equal(last.hl2, now - 20 * M);
  clock.tick(30 * M);
  assert.equal(gas.ctx.pmSideJobs_(), 'llama2');
  // 壊れた控えでも動く (まだ一度も動いていない扱い)
  gas.props.setProperty('SIDE_LAST', '{壊れた');
  assert.equal(gas.ctx.pmSideJobs_(), 'opt');
});

test('失敗: 落ちた取得も始める前に時刻を控えるので、次の回に取り直さない。ほかは後の回に動く。見張りは error', () => {
  const { gas, clock, st, alert } = world();
  st.optDown = true;
  assert.deepEqual(alert(), ['opt']);
  assert.ok(sideLast(gas).opt, '落ちても控える');
  let h = health(gas);
  assert.equal(h.opt.st, 'error');
  assert.match(h.opt.err, /Deribit/);
  clock.tick(10 * M);
  assert.deepEqual(alert(), ['news'], 'opt を10分後に取り直さない');
  clock.tick(10 * M); assert.deepEqual(alert(), ['us']);
  clock.tick(10 * M); assert.deepEqual(alert(), ['llama2']);
  clock.tick(10 * M); assert.deepEqual(alert(), ['hl2']);
  clock.tick(10 * M); assert.deepEqual(alert(), ['cg']);
  clock.tick(10 * M); assert.deepEqual(alert(), ['okx']);
  h = health(gas);
  assert.deepEqual([h.news.st, h.us.st, h.llama2.st, h.hl2.st, h.cg.st, h.okx.st, h.opt.st], ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'error']);
  assert.deepEqual([h.cmp2.st, h.cot.st], ['never', 'never']);
  assert.equal(h.alert.st, 'ok', '急変の確認の見張りは変わらない');
  assert.equal(gas.props.getProperty('HBE_alert'), null);
  // 1時間後に取り直し、直っていれば ok (この回はまだ一度も動いていない cmp2 が先、2つ目に opt)
  st.optDown = false; clock.tick(10 * M);
  assert.deepEqual(alert(), ['opt', 'cmp2']);
  assert.equal(health(gas).opt.st, 'ok');
});

test('急変の確認が先に終わっても動く: 送り先が無い・通知オフ・Polymarket が落ちた・途中で投げた', () => {
  // 送り先が無い
  let z = world({ props: {} });
  assert.deepEqual(z.alert(), ['opt']);
  assert.equal(health(z.gas).alert.st, 'off');
  assert.equal(z.gas.props.getProperty('HB_alert'), null);
  // 急変の通知をオフ
  z = world({ props: { MAIL_TO: 'muse@example.com', PM_ALERT_ON: '0' } });
  assert.deepEqual(z.alert(), ['opt']);
  z.clock.tick(10 * M);
  assert.deepEqual(z.alert(), ['news']);
  assert.equal(z.gas.props.getProperty('HB_alert'), null, '急変の確認はしていない');
  // Polymarket が落ちた → 急変の確認は error、取得は動く
  z = world();
  z.st.gammaDown = true;
  assert.deepEqual(z.alert(), ['opt']);
  let h = health(z.gas);
  assert.equal(h.alert.st, 'error');
  assert.match(h.alert.err, /Gamma 503/);
  assert.equal(h.opt.st, 'ok');
  // 急変の確認の中で思わぬ例外 → pmAlert は今まで通り投げるが、取得は先に済ませる
  z = world();
  z.gas.ctx.pmMailTo_ = () => { throw new Error('思わぬ失敗'); };
  let kinds;
  assert.throws(() => { kinds = null; const from = z.gas.fetchLog.length; try { z.gas.ctx.pmAlert(); } finally { kinds = z.gas.fetchLog.slice(from).some(x => kindOf(x.url) === 'opt'); } }, /思わぬ失敗/);
  assert.equal(kinds, true);
  assert.ok(sideLast(z.gas).opt);
  assert.equal(z.gas.ctx.PM_RUN_T0, 0);
});

test('取得の失敗は急変の確認の見張りを変えない', () => {
  const { gas, st, alert } = world();
  st.optDown = true;
  alert();
  const h = health(gas);
  assert.equal(h.opt.st, 'error');
  assert.equal(h.alert.st, 'ok');
  assert.equal(gas.props.getProperty('HBE_alert'), null);
  assert.equal(gas.mails.filter(m => /急変/.test(m.subject)).length, 0);
});

test('見張り: setup のあと pmAlert を9回で、9つとも ok', () => {
  const { gas, clock } = world();
  let h = health(gas);
  assert.deepEqual([h.opt.st, h.news.st, h.us.st, h.llama2.st, h.hl2.st, h.cg.st, h.okx.st, h.cmp2.st, h.cot.st], ['never', 'never', 'never', 'never', 'never', 'never', 'never', 'never', 'never']);
  for (let i = 0; i < 9; i++) { gas.ctx.pmAlert(); clock.tick(10 * M); }
  h = health(gas);
  assert.deepEqual([h.opt.st, h.news.st, h.us.st, h.llama2.st, h.hl2.st, h.cg.st, h.okx.st, h.cmp2.st, h.cot.st, h.alert.st], ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  assert.deepEqual([h.opt.every, h.news.every, h.us.every, h.llama2.every, h.hl2.every, h.cg.every, h.okx.every, h.cmp2.every], ['1時間ごと', '1時間ごと', '1時間ごと', '1時間ごと', '1時間ごと', '1時間ごと', '1時間ごと', '1時間ごと']);
  assert.equal(h.cot.every, '12時間ごと (発表は毎週金曜)');
});
