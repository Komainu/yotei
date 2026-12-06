'use strict';
/* 偽の growthepie (キー不要)。形は 2026-12-07 に確かめたもの:
   GET https://api.growthepie.xyz/v1/fundamentals.json → [{ metric_key, origin_key, date: 'YYYY-MM-DD', value (数) }] (直近90日・全部の指標・metric_key → origin_key → date の順)
   確かめた metric_key: aa_last7d・app_fees_usd・daa (ほか daa / txcount / fees_paid_usd / tvl / stables_mcap は公式の説明の名前)。origin_key は master.json にあるもの + all_l2s
   数字は作ったもの。1日あたり [前の日々, 直近7日] (アクティブアドレス): 下の CHAINS */

const DAY = 86400000;
const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const ymd = t => new Date(t).toISOString().slice(0, 10);
/** [origin_key, アクティブアドレス [前, 直近7日], 手数料 (ドル) [前, 直近7日] (無ければ アドレス × 0.01), TVL [7日前, 最後] (無ければ無し), ステーブルコイン [7日前, 最後]] */
const CHAINS = [
  ['ethereum', [450000, 430000], [2000000, 1800000], [6e10, 6.1e10], [9e10, 9.1e10]],
  ['base', [1000000, 1100000], [50000, 60000], [3.8e9, 4e9], [4.4e9, 4.5e9]],
  ['arbitrum', [450000, 405000], [40000, 30000], [2.5e9, 2.4e9], [7e9, 7e9]],
  ['optimism', [120000, 126000], null, [6e8, 6e8], [1e9, 1e9]],
  ['unichain', [300000, 420000], null, [5e8, 6e8], null],
  ['zksync_era', [40000, 40000]], ['linea', [60000, 54000], null, [8e8, 7.6e8]], ['scroll', [20000, 20000]], ['starknet', [15000, 15000]],
  ['worldchain', [250000, 250000]], ['soneium', [50000, 50000]], ['ink', [35000, 35000]], ['mantle', [30000, 30000]], ['celo', [500000, 500000]],
  ['taiko', [12000, 12000]], ['polygon_pos', [600000, 600000]], ['mode', [3000, 3000]], ['manta', [3000, 3000]], ['metis', [5000, 5000]],
];

/**
 * world: { lastAge: 2 (最後の日は何日前), extra: [行] (足す行), chains: CHAINS の差し替え }
 * 戻り値 fn(url) は growthepie 以外なら null。fn.st = { calls: [], down: false, code: 200, empty: false, world, size (最後に返した文字数) }
 */
function l2Fetch(clock, world) {
  world = world || {};
  const st = { calls: [], down: false, code: 200, empty: false, world, size: 0 };
  function rows() {
    const w = st.world, last = Math.floor(clock.now / DAY) * DAY - (w.lastAge == null ? 2 : w.lastAge) * DAY;
    const out = [];
    const put = (m, k, t, v) => out.push({ metric_key: m, origin_key: k, date: ymd(t), value: v });
    for (const c of (w.chains || CHAINS)) {
      const [k, aa, fee, tvl, stab] = c;
      for (let age = 89; age >= 0; age--) {
        const t = last - age * DAY, recent = age <= 6;
        const a = recent ? aa[1] : aa[0];
        put('aa_last7d', k, t, a * 5);
        put('app_fees_usd', k, t, 123.4);
        put('daa', k, t, a);
        put('txcount', k, t, a * 4);
        put('fees_paid_usd', k, t, fee ? (recent ? fee[1] : fee[0]) : a * 0.01);
        if (tvl) put('tvl', k, t, age === 0 ? tvl[1] : tvl[0]);
        if (stab) put('stables_mcap', k, t, age === 0 ? stab[1] : stab[0]);
      }
    }
    for (let age = 89; age >= 0; age--) put('daa', 'all_l2s', last - age * DAY, 99999999);   // まとめの行 (使わない)
    out.push({ metric_key: 'daa', origin_key: 'base', date: 'bad-date', value: 1 }, { metric_key: 'daa', origin_key: 'Bad Key!', date: ymd(last), value: 1 }, { metric_key: 'tvl', origin_key: 'scroll', date: ymd(last), value: null });
    return out.concat(w.extra || []);
  }
  const fn = (url, params) => {
    if (!/^https:\/\/api\.growthepie\.(xyz|com)\//.test(url)) return null;
    st.calls.push({ url, t: clock.now, ua: params && params.headers && params.headers['User-Agent'] });
    if (st.down) throw new Error('growthepie 503');
    if (st.code !== 200) return { getResponseCode: () => st.code, getContentText: () => '{"message":"error"}' };
    if (!/\/v1\/fundamentals\.json$/.test(url)) return { getResponseCode: () => 404, getContentText: () => '{}' };
    const body = st.empty ? [] : rows();
    const r = ok(body);
    st.size = r.getContentText().length;
    return r;
  };
  fn.st = st;
  return fn;
}

module.exports = { l2Fetch, CHAINS };
