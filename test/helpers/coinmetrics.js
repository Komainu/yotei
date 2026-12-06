'use strict';
/* 偽の Coin Metrics community API (キー不要)。形は 2026-12-07 に確かめたもの:
   GET https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc,eth&metrics=...&frequency=1d&page_size=&start_time=
   → { data: [{ asset, time: '2026-12-03T00:00:00.000000000Z', <指標>: "文字列" | null }], next_page_token, next_page_url }
   (確かめた時は eth の行が先に来た。並びに頼らない)。CapRealUSD を頼むと 4xx (community では使えない)。
   ETH の 12/3〜12/5 は確かめた時の本物の数字、それ以外は作った数字:
   BTC: 実現時価総額 9,000億ドル → 1日 0.1% ずつ増える・MVRV 1.85 (world.mvrv.btc で日ごとに変えられる)・アクティブアドレス 直近7日 80万 / それより前 70万・取引の数 直近7日 45万 / それより前 50万
   ETH: MVRV 0.85 (最後の3日は本物 0.82 → 0.73 → 0.69)・アクティブアドレス 85万・取引の数 210万 */

const DAY = 86400000;
const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const ymd = t => new Date(t).toISOString().slice(0, 10);
const REAL_ETH = {
  '2026-12-03': { AdrActCnt: '891568', CapMVRVCur: '0.820104799208450017', CapMrktCurUSD: '197794249250.2750736929805389175298931167', FeeTotNtv: '969.036864062872831372', SplyCur: '122275358.705262416997621594', TxCnt: '2137565' },
  '2026-12-04': { AdrActCnt: '943627', CapMVRVCur: '0.727812108347739148', CapMrktCurUSD: '172925054706.08517916631589171548189961894', FeeTotNtv: '2367.796253390385233749', SplyCur: '122276238.848551218560952321', TxCnt: '2168747' },
  '2026-12-05': { AdrActCnt: '815087', CapMVRVCur: '0.691560727959285947', CapMrktCurUSD: '161719154788.83711614851660857810233923273', FeeTotNtv: '1594.328359849837652847', SplyCur: '122277931.886738747906619229', TxCnt: '2062657' },
};

/**
 * world: { mvrv: { btc: (age) => 値, eth: ... } (age 0 = 最後の日), lastAge: 2 (きょうから何日前が最後の行か), pageMax: 10000 }
 * 戻り値 fn(url) は Coin Metrics 以外なら null。fn.st = { calls: [], down: false, code: 200, empty: false, world }
 */
function cmFetch(clock, world) {
  world = world || {};
  const st = { calls: [], down: false, code: 200, empty: false, world };
  function rowsFor(asset, start, metrics) {
    const w = st.world, last = Math.floor(clock.now / DAY) * DAY - (w.lastAge == null ? 2 : w.lastAge) * DAY;
    const out = [];
    for (let t = Date.parse(start + 'T00:00:00Z'); t <= last; t += DAY) {
      const age = Math.round((last - t) / DAY), d = ymd(t);
      let r;
      if (asset === 'eth' && REAL_ETH[d] && !(w.mvrv && w.mvrv.eth)) r = Object.assign({}, REAL_ETH[d]);
      else if (asset === 'btc') {
        const mv = w.mvrv && w.mvrv.btc ? w.mvrv.btc(age) : 1.85, real = 9e11 * Math.pow(1.001, 400 - age);
        r = { AdrActCnt: String(age <= 6 ? 800000 : 700000), CapMVRVCur: String(mv), CapMrktCurUSD: String(real * mv), FeeTotNtv: '3.5', SplyCur: '19950000.123', TxCnt: String(age <= 6 ? 450000 : 500000) };
      } else {
        const mv = w.mvrv && w.mvrv.eth ? w.mvrv.eth(age) : 0.85, real = 2.4e11;
        r = { AdrActCnt: '850000', CapMVRVCur: String(mv), CapMrktCurUSD: String(real * mv), FeeTotNtv: '1500.5', SplyCur: '122270000', TxCnt: '2100000' };
      }
      r.HashRate = asset === 'btc' ? '976000000' : null;
      const row = { asset, time: d + 'T00:00:00.000000000Z' };
      metrics.forEach(m => { row[m] = m in r ? r[m] : null; });
      out.push(row);
    }
    return out;
  }
  const fn = url => {
    if (!/^https:\/\/community-api\.coinmetrics\.io\//.test(url)) return null;
    st.calls.push({ url, t: clock.now });
    if (st.down) throw new Error('Coin Metrics 503');
    if (st.code !== 200) return { getResponseCode: () => st.code, getContentText: () => '{"error":{"type":"server_error"}}' };
    const u = new URL(url);
    if (u.pathname !== '/v4/timeseries/asset-metrics') return { getResponseCode: () => 404, getContentText: () => '{}' };
    const metrics = (u.searchParams.get('metrics') || '').split(',');
    if (metrics.includes('CapRealUSD')) return { getResponseCode: () => 403, getContentText: () => '{"error":{"type":"forbidden","message":"Requested metric is not available with supplied credentials."}}' };
    if (st.empty) return ok({ data: [] });
    const assets = (u.searchParams.get('assets') || '').split(',').reverse();   // 確かめた時は eth が先だった
    const all = [].concat(...assets.map(a => rowsFor(a, u.searchParams.get('start_time'), metrics)));
    const size = Math.min(Number(u.searchParams.get('page_size')) || 100, st.world.pageMax || 10000);
    const off = Number(u.searchParams.get('next_page_token') || 0);
    const page = all.slice(off, off + size);
    const res = { data: page };
    if (off + size < all.length) { res.next_page_token = String(off + size); res.next_page_url = url.replace(/&next_page_token=[^&]*/, '') + '&next_page_token=' + (off + size); }
    return ok(res);
  };
  fn.st = st;
  return fn;
}

module.exports = { cmFetch };
