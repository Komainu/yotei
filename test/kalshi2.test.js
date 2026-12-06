'use strict';
/* Kalshi × Polymarket の比較 その2 (FOMC 以外: 米国の物価・ビットコイン/イーサリアムの年内の値段)。
   条件 (しきい値・期間) がぴったり同じ選択肢だけを比べる。偽物は test/helpers/kalshi2.js (2026-11 に確かめた形) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./helpers/gas');
const { openApp, GAS_URL } = require('./helpers/app');
const { createClock } = require('./helpers/clock');
const { kalshi2Fetch } = require('./helpers/kalshi2');

const H = 3600000;
const J = x => JSON.parse(JSON.stringify(x));   // vm の中のオブジェクトを比べられる形に
function world(opts) {
  opts = opts || {};
  const clock = createClock('2026-11-30T10:00:00+09:00');
  const k2 = kalshi2Fetch(clock);
  const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const fetch = (url, params) => {
    const r = k2(url); if (r) return r;
    if (/gamma-api\.polymarket\.com\/markets/.test(url)) return ok([]);
    throw new Error('使わない: ' + url);
  };
  const gas = loadGas({ clock, fetch, props: Object.assign({ MAIL_TO: 'muse@example.com' }, opts.props) });
  return { clock, gas, st: k2.st, k2 };
}
const latest = gas => JSON.parse(gas.drive.folderFiles('ポリマーケット記録').find(f => f.name === 'cmp2-latest.json').content);
const topic = (d, k) => d.topics.find(t => t.k === k);
const gapMails = gas => gas.mails.filter(m => /Kalshi とのずれ/.test(m.subject));

test('箱合わせ: 物価は端の箱 (≥4.4% = Kalshi の above 4.3% のはい・≤3.3% = above 3.3% のいいえ) だけ。「ちょうど X%」と Kalshi に無いしきい値・違う月は比べない', () => {
  const { gas } = world();
  const d = J(gas.ctx.cmp2Record_());
  const cpi = topic(d, 'cpi');
  assert.equal(cpi.ja, '米国の物価 (CPI・前年比)');
  assert.deepEqual(cpi.list.map(m => m.d), ['2026-11', '2026-12'], 'Kalshi の締切の近い2つ (10月分は Kalshi に無いので出さない)');
  const nov = cpi.list[0];
  assert.equal(nov.per, '2026年11月までの1年');
  assert.deepEqual(nov.rows.map(r => r.b), ['le:3.3', 'ge:4.4']);
  assert.deepEqual(nov.rows.map(r => r.ja), ['3.3% 以下', '4.4% 以上']);
  assert.deepEqual(nov.skip, { exact: 2, period: 0, nokalshi: 0 }, '3.6% と 3.7% (ちょうどの値) は比べない');
  assert.equal(nov.pm.url, 'https://polymarket.com/event/november-inflation-us-annual');
  assert.equal(nov.k.url, 'https://kalshi.com/markets/kxcpiyoy');
  const dec = cpi.list[1];
  assert.deepEqual(dec.rows, [], '12月分: Polymarket の ≥4.5% には Kalshi の above 4.4% が無い (しきい値がずれている) ので比べない');
  assert.equal(dec.skip.nokalshi, 1);
  assert.equal(dec.why, 'ぴったり同じ条件の選択肢がありません');
});

test('箱合わせ: 年内の値段は同じしきい値 ($109,999.99 超 = $110,000 に届く) で、数え始めの差が7日以内のものだけ。6月からの出し直し・Kalshi が2月から数える安値は比べない', () => {
  const { gas } = world();
  const d = J(gas.ctx.cmp2Record_());
  const bmax = topic(d, 'btcmax').list[0];
  assert.equal(bmax.d, 'Y2026');
  assert.equal(bmax.per, '2026年末まで');
  assert.deepEqual(bmax.rows.map(r => r.b), ['up:100000', 'up:110000', 'up:150000']);
  assert.deepEqual(bmax.rows.map(r => r.ja), ['100,000ドルに届く', '110,000ドルに届く', '150,000ドルに届く']);
  assert.deepEqual(bmax.skip, { exact: 0, period: 1, nokalshi: 1 }, '95,000 は Polymarket が6月8日から (Kalshi は1月2日から) → 期間が違う。200,000 は Kalshi に無い。決着待ちの 90,000 (closed) は数えない');
  const bmin = topic(d, 'btcmin').list[0];
  assert.deepEqual(bmin.rows, [], 'Kalshi の安値は2月5日から数える → 1月1日からの Polymarket とは期間が違う');
  assert.equal(bmin.skip.period, 1);
  const emax = topic(d, 'ethmax').list[0];
  assert.deepEqual(emax.rows.map(r => r.b), ['up:3000', 'up:6000']);
  assert.equal(emax.rows[0].pm.p, 0.31, '同じ 3,000 が2つ: 1月からのもの (31%) を使い、6月からの出し直し (99.9%) は使わない');
  assert.equal(emax.skip.period, 1);
  assert.deepEqual(topic(d, 'ethmin').list[0].rows, [], 'Polymarket の ↓700 と Kalshi の 750 未満はしきい値が違う');
  assert.deepEqual(d.errors, []);
});

test('計算: 真ん中の値段・幅・幅を考えたずれ (FOMC と同じ式)・出来高を手で確かめる', () => {
  const { gas } = world();
  const d = J(gas.ctx.cmp2Record_());
  const nov = topic(d, 'cpi').list[0], by = Object.fromEntries(nov.rows.map(r => [r.b, r]));
  // 4.4% 以上: Kalshi (above 4.3% のはい) 買値 1¢・売値 3¢ → 2%。Polymarket 10¢/12¢ → 11%。ずれ = 10 − 3 = 7pt
  assert.deepEqual(by['ge:4.4'].k, { p: 0.02, bid: 0.01, ask: 0.03, v: 80, t: 'KXCPIYOY-26NOV-T4.3' });
  assert.deepEqual(by['ge:4.4'].pm, { p: 0.11, bid: 0.1, ask: 0.12, v: 700 });
  assert.equal(by['ge:4.4'].diff, 0.09);
  assert.equal(by['ge:4.4'].gap, 0.07);
  // 3.3% 以下: Kalshi は above 3.3% の「いいえ」(no_bid 1¢・no_ask 3¢ → 2%)。Polymarket 2¢/4¢ → 3%。幅が重なるのでずれ 0
  assert.deepEqual(by['le:3.3'].k, { p: 0.02, bid: 0.01, ask: 0.03, v: 120, t: 'KXCPIYOY-26NOV-T3.3' });
  assert.equal(by['le:3.3'].pm.p, 0.03);
  assert.equal(by['le:3.3'].gap, 0);
  const b = Object.fromEntries(topic(d, 'btcmax').list[0].rows.map(r => [r.b, r]));
  // 110,000: Kalshi 1¢/2¢ → 1.5%・Polymarket 5¢/6¢ → 5.5%。ずれ 5 − 2 = 3pt (黄)
  assert.equal(b['up:110000'].k.p, 0.015);
  assert.equal(b['up:110000'].pm.p, 0.055);
  assert.equal(b['up:110000'].gap, 0.03);
  assert.equal(b['up:110000'].k.v, 322, '出来高 (24時間) は丸める');
  assert.equal(b['up:110000'].pm.v, 38770);
  // 150,000: Kalshi は買値 0 → 最後の取引値 1%、Polymarket は幅なし → 0.4%。幅が片方に無いので値段の差 0.6pt
  assert.equal(b['up:150000'].k.p, 0.01);
  assert.equal(b['up:150000'].pm.p, 0.004);
  assert.equal(b['up:150000'].gap, 0.006);
});

test('記録: cmp2-latest.json と月ごとの cmp2-2026-11.json (比べられたものだけ・小さく)。1回に Kalshi 5回 + Polymarket 3回', () => {
  const { gas, clock, k2 } = world();
  gas.ctx.cmp2Record_();
  assert.equal(k2.st.calls.filter(u => /kalshi/.test(u)).length, 5);
  assert.equal(k2.st.calls.filter(u => /public-search/.test(u)).length, 3, '物価・ビットコイン (高値と安値で1回)・イーサリアム');
  const l = latest(gas);
  assert.deepEqual(l.topics.map(t => t.k), ['cpi', 'btcmax', 'btcmin', 'ethmax', 'ethmin']);
  const log = () => JSON.parse(gas.drive.folderFiles('ポリマーケット記録').find(f => f.name === 'cmp2-2026-11.json').content);
  assert.deepEqual(log().rows.map(r => r.k + ':' + r.d), ['cpi:2026-11', 'btcmax:Y2026', 'ethmax:Y2026']);
  assert.deepEqual(log().rows[0].b, { 'le:3.3': [0.03, 0.02], 'ge:4.4': [0.11, 0.02] });
  clock.tick(H); gas.ctx.cmp2Record_();
  assert.equal(log().rows.length, 6);
});

test('通知: 幅を考えても5pt以上 → 1通 (話題・選択肢・両方の確率・ずれ・両方のリンク)。同じものは12時間に1回。基準を上げる・Kalshi の通知オフ・急変の通知オフでは送らない', () => {
  const { gas, clock } = world();
  gas.ctx.cmp2Record_();
  const m = gapMails(gas);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /Kalshi とのずれ 2件: 米国の物価 \(CPI・前年比\) 4\.4% 以上/);
  assert.match(m[0].body, /米国の物価 \(CPI・前年比\) \(2026年11月までの1年\) ― 4\.4% 以上: Polymarket 11% \(買12%\/売10%\) ／ Kalshi 2% \(買3%\/売1%\) → ずれ 7pt/);
  assert.match(m[0].body, /イーサリアムの年内の高値 \(2026年末まで\) ― 3,000ドルに届く: Polymarket 31% .* → ずれ 8pt/);
  assert.match(m[0].body, /Polymarket: https:\/\/polymarket\.com\/event\/november-inflation-us-annual\n  Kalshi: https:\/\/kalshi\.com\/markets\/kxcpiyoy/);
  assert.match(m[0].body, /Kalshi: https:\/\/kalshi\.com\/markets\/kxethmaxy/);
  assert.ok(!/110,000/.test(m[0].body), '3pt は送らない');
  clock.tick(H); gas.ctx.cmp2Record_();
  assert.equal(gapMails(gas).length, 1, '12時間は同じものを送らない');
  clock.tick(12 * H); gas.ctx.cmp2Record_();
  assert.equal(gapMails(gas).length, 2, '12時間を過ぎたらまた送る');
  // 基準 10pt → 送らない
  let z = world({ props: { PM_NOTIFY: JSON.stringify({ gap: 10 }) } });
  z.gas.ctx.cmp2Record_();
  assert.equal(gapMails(z.gas).length, 0);
  z = world({ props: { PM_NOTIFY: JSON.stringify({ kalshi: false }) } });
  z.gas.ctx.cmp2Record_();
  assert.equal(gapMails(z.gas).length, 0, 'Kalshi のずれの通知オフ');
  z = world({ props: { PM_ALERT_ON: '0' } });
  z.gas.ctx.cmp2Record_();
  assert.equal(gapMails(z.gas).length, 0, '急変の通知オフ');
  assert.ok(z.gas.drive.folderFiles('ポリマーケット記録').some(f => f.name === 'cmp2-latest.json'), '通知しなくても記録はする');
});

test('失敗: 1つの話題が落ちたら前回のまま (stale)・errors に名前。全部落ちたら投げて見張りに出る', () => {
  const { gas, clock, st } = world();
  gas.ctx.cmp2Record_();
  clock.tick(H);
  st.kDown.KXBTCMAXY = true;
  const d = J(gas.ctx.cmp2Record_());
  assert.deepEqual(d.errors, ['ビットコインの年内の高値']);
  const b = topic(d, 'btcmax');
  assert.equal(b.stale, true);
  assert.equal(b.list[0].rows.length, 3, '前回の値');
  assert.equal(topic(d, 'cpi').stale, undefined);
  st.kDown.all = true;
  assert.throws(() => gas.ctx.cmp2Record_(), /1つも取得できませんでした/);
  gas.ctx.hbRun_('cmp2', gas.ctx.cmp2Record_);
  const h = gas.get({ action: 'health' }).health.jobs.find(j => j.k === 'cmp2');
  assert.equal(h.st, 'error');
  assert.equal(h.n, 'Kalshi との比較 (物価・年内の値段)');
});

test('毎朝のまとめ: 「■■ Polymarket と Kalshi のずれ」に FOMC とほかの話題の、基準の半分 (2.5pt) 以上のずれを大きい順に (8つまで)。Kalshi の通知オフなら出さない', () => {
  const { gas } = world();
  gas.ctx.fedCompareRecord_();
  gas.ctx.cmp2Record_();
  gas.ctx.pmDigest();
  const m = gas.mails.find(x => /のまとめ/.test(x.subject));
  assert.ok(m, 'まとめが届く');
  const sec = m.body.split('■■ Polymarket と Kalshi のずれ\n')[1].split('\n\n')[0];
  assert.deepEqual(sec.split('\n').filter(Boolean), [
    '・イーサリアムの年内の高値 (2026年末まで) ― 3,000ドルに届く: Polymarket 31% ／ Kalshi 21% (幅を考えたずれ 8pt)',
    '・米国の物価 (CPI・前年比) (2026年11月までの1年) ― 4.4% 以上: Polymarket 11% ／ Kalshi 2% (幅を考えたずれ 7pt)',
    '・ビットコインの年内の高値 (2026年末まで) ― 110,000ドルに届く: Polymarket 6% ／ Kalshi 2% (幅を考えたずれ 3pt)',
  ], 'FOMC はずれ 0 なので出さない');
  assert.match(m.htmlBody, /⚖️ Polymarket と Kalshi のずれ/);
  assert.match(m.htmlBody, /<a href="https:\/\/kalshi\.com\/markets\/kxethmaxy">Kalshi<\/a>/);
  const z = world({ props: { PM_NOTIFY: JSON.stringify({ kalshi: false }) } });
  z.gas.ctx.cmp2Record_(); z.gas.ctx.pmDigest();
  assert.ok(!/Polymarket と Kalshi のずれ/.test(z.gas.mails.find(x => /のまとめ/.test(x.subject)).body));
});

test('レポート: parts kalshi の FOMC の表の後に「FOMC 以外の話題」の日ごとの表', () => {
  const { gas, clock } = world();
  gas.ctx.fedCompareRecord_();
  gas.ctx.cmp2Record_(); clock.tick(H); gas.ctx.cmp2Record_();
  const t = gas.get({ action: 'report', days: '7', parts: 'kalshi' }).text;
  assert.match(t, /## 5\. Polymarket と Kalshi の FOMC 予想のずれ[\s\S]*### FOMC 以外の話題 \(物価・ビットコイン・イーサリアムの年内の値段\)/);
  assert.match(t, /\| 2026-11-30 \| 米国の物価 \(CPI・前年比\) \| 2026-11 \| 4\.4% 以上 \| 11% \| 2% \| 9pt \|/);
  assert.match(t, /\| 2026-11-30 \| イーサリアムの年内の高値 \| Y2026 \| 3,000ドルに届く \| 31% \| 21% \| 10pt \|/);
  assert.equal((t.match(/4\.4% 以上/g) || []).length, 1, '日ごとの最後の値だけ');
});

test('doGet compare: 今までの欄 (ok・at・list・gapAlert) はそのまま、topics を足す (記録を読むだけで取りに行かない)', () => {
  const { gas, k2 } = world();
  let r = gas.get({ action: 'compare' });
  assert.equal(r.ok, true);
  assert.equal(r.list[0].d, '2026-12-09');
  assert.deepEqual(Object.keys(r.list[0].rows[0]).sort(), ['b', 'diff', 'gap', 'ja', 'k', 'pm']);
  assert.equal(r.gapAlert, 0.05);
  assert.deepEqual(r.topics, [], 'まだ cmp2 が動いていない');
  assert.equal(r.topicsAt, null);
  assert.ok(!k2.st.calls.some(u => /markets\?series_ticker/.test(u)), 'compare では FOMC 以外を取りに行かない');
  gas.ctx.cmp2Record_();
  r = gas.get({ action: 'compare' });
  assert.deepEqual(r.topics.map(t => t.k), ['cpi', 'btcmax', 'btcmin', 'ethmax', 'ethmin']);
  assert.ok(r.topicsAt > 0);
  assert.deepEqual(Object.keys(r).sort(), ['at', 'gapAlert', 'list', 'ok', 'topics', 'topicsAt', 'version']);
});

/** Polymarket の一覧 (アプリが直接取る) は物価の市場1つ。Kalshi の比較はサーバーから */
const pmMk = { id: 'n4', question: 'Will annual inflation be 4.4% or more in November?', groupItemTitle: '≥4.4%', outcomes: '["Yes","No"]', outcomePrices: '["0.11","0.89"]', negRisk: true,
  volume24hr: 100000, volumeNum: 1e6, liquidityNum: 1e4, endDate: '2026-12-10T13:30:00Z', clobTokenIds: '["tn4"]', closed: false, events: [{ id: 'cpiev', title: 'November Inflation US - Annual', slug: 'november-inflation-us-annual' }] };
const pmFetch = async url => {
  const u = new URL(url);
  const reply = o => ({ ok: true, status: 200, json: async () => o });
  if (u.pathname === '/markets' && !u.searchParams.get('id')) return reply(Number(u.searchParams.get('offset')) === 0 ? [pmMk] : []);
  if (u.pathname.startsWith('/events/') || u.pathname === '/public-search') return reply({ events: [] });
  if (u.host === 'clob.polymarket.com') return reply({ history: [] });
  throw new TypeError('offline');
};

test('アプリ: Kalshi 比較の画面に話題のチップ (FOMC が最初)。話題ごとに両方の確率・ずれの色・幅・出来高・期間・リンク。比べなかった理由も出す', async () => {
  const { gas, clock } = world();
  gas.ctx.fedCompareRecord_(); gas.ctx.cmp2Record_();
  const app = await openApp({ clock, gas, fetch: pmFetch, state: { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} } });
  try {
    app.run('switchTab("poly")');
    for (let i = 0; i < 6; i++) await app.settle();
    const cat = app.doc.querySelector('#pmCats [data-cat="kalshi"]');
    assert.match(cat.textContent, /⚖️ Kalshi 比較 🔴2/, '赤は 物価 4.4% 以上 と イーサリアム 3,000 (FOMC はずれなし)');
    cat.click();
    const chips = [...app.doc.querySelectorAll('#pmList [data-cmptopic]')];
    assert.deepEqual(chips.map(c => c.dataset.cmptopic), ['fomc', 'cpi', 'btcmax', 'btcmin', 'ethmax', 'ethmin']);
    assert.ok(chips[0].classList.contains('active'), 'はじめは FOMC');
    assert.match(chips[1].textContent, /米国の物価 \(CPI・前年比\) 🔴/);
    assert.match(chips[2].textContent, /ビットコインの年内の高値 🟡/);
    assert.equal(app.doc.querySelectorAll('#pmList .cmp-row').length, 2, 'FOMC の2つ (今まで通り)');
    // 物価
    app.doc.querySelector('#pmList [data-cmptopic="cpi"]').click();
    let t = app.text('#pmList').replace(/\s+/g, ' ');
    assert.match(t, /⚖️ Polymarket と Kalshi の比較 \(米国の物価 \(CPI・前年比\)\)/);
    assert.match(t, /米国の物価 \(CPI・前年比\) ・ 2026年11月までの1年 \(締切 12\/10\)/);
    let rows = [...app.doc.querySelectorAll('#pmList .cmp-row')];
    assert.equal(rows.length, 2);
    assert.match(rows[1].textContent.replace(/\s+/g, ''), /4\.4%以上.*11%\(売10%・買12%\)出来高700ドル.*2%\(売1%・買3%\)出来高80枚.*\+9pt.*Polymarketが高い↑.*幅を考えたずれ7pt/);
    assert.ok(rows[1].classList.contains('cmp-bg-r'));
    assert.ok(rows[0].classList.contains('cmp-bg-n'), '3.3% 以下はずれ 0');
    assert.match(t, /比べなかった選択肢: ちょうどの値 \(Kalshi に無い\) 2件/);
    assert.match(t, /2026年12月までの1年 .*ぴったり同じ条件の選択肢がありません ?比べなかった選択肢: Kalshi に同じしきい値が無い 1件/);
    const links = [...app.doc.querySelectorAll('#pmList a')].map(a => a.getAttribute('href'));
    assert.ok(links.includes('https://polymarket.com/event/november-inflation-us-annual'));
    assert.ok(links.includes('https://kalshi.com/markets/kxcpiyoy'));
    assert.ok(links.every(h => /^https:\/\//.test(h)));
    // ビットコインの安値: 期間が違うので比べない
    app.doc.querySelector('#pmList [data-cmptopic="btcmin"]').click();
    t = app.text('#pmList').replace(/\s+/g, ' ');
    assert.equal(app.doc.querySelectorAll('#pmList .cmp-row').length, 0);
    assert.match(t, /ぴったり同じ条件の選択肢がありません ?比べなかった選択肢: 期間が違う 1件/);
    // イーサリアムの高値
    app.doc.querySelector('#pmList [data-cmptopic="ethmax"]').click();
    rows = [...app.doc.querySelectorAll('#pmList .cmp-row')];
    assert.match(rows[0].textContent.replace(/\s+/g, ''), /3,000ドルに届く.*31%.*出来高5,869ドル.*21%.*出来高450枚.*幅を考えたずれ8pt/);
    // FOMC に戻る
    app.doc.querySelector('#pmList [data-cmptopic="fomc"]').click();
    assert.match(app.text('#pmList'), /Polymarket と Kalshi の比較 \(FOMC\)/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});

test('アプリ: ホームの「Polymarket と Kalshi のずれ」に話題も入れて、ずれの大きい順。押すとその話題を開く。今日の注目もすべての話題から', async () => {
  const { gas, clock } = world();
  gas.ctx.fedCompareRecord_(); gas.ctx.cmp2Record_();
  const app = await openApp({ clock, gas, fetch: pmFetch, state: { projects: [], settings: { gasUrl: GAS_URL, gasAuto: false }, deleted: {} } });
  try {
    for (let i = 0; i < 8; i++) await app.settle();
    const rows = [...app.doc.querySelectorAll('#homeBody .hm-row[data-cmptopic]')];
    assert.deepEqual(rows.map(r => r.dataset.cmptopic), ['ethmax', 'cpi', 'btcmax']);
    assert.match(rows[0].textContent.replace(/\s+/g, ' '), /イーサリアムの年内の高値 \(2026年末まで\) ― 3,000ドルに届く ?Polymarket 31% ／ Kalshi 21% ?\+10pt/);
    assert.ok(rows[0].classList.contains('cmp-bg-r'));
    assert.ok(rows[2].classList.contains('cmp-bg-y'), '3pt は黄');
    const hi = app.text('#hmHi');
    assert.match(hi, /イーサリアムの年内の高値: Kalshi とのずれ \(3,000ドルに届く\)/);
    assert.match(hi, /米国の物価 \(CPI・前年比\): Kalshi とのずれ \(4\.4% 以上\)/);
    assert.ok(!/110,000ドル/.test(hi), '黄 (3pt) は今日の注目に出さない');
    rows[1].click();
    for (let i = 0; i < 3; i++) await app.settle();
    assert.ok(app.doc.querySelector('#tab-poly').classList.contains('active'));
    assert.ok(app.doc.querySelector('#pmList [data-cmptopic="cpi"]').classList.contains('active'), '押した話題を開く');
    assert.match(app.text('#pmList'), /2026年11月までの1年/);
    assert.deepEqual(app.errors, []);
  } finally { app.close(); }
});
