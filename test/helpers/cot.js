'use strict';
/* 偽の CFTC (publicreporting.cftc.gov の Socrata・gpe5-46if = Traders in Financial Futures の先物だけ)。
   形は 2026-11 に確かめたもの: 行の配列・値はすべて文字列・0 の欄は省かれることがある・report_date_as_yyyy_mm_dd は 'YYYY-MM-DDT00:00:00.000'。
   最新の2週 (11/10・11/17) の 133741 (BITCOIN 5 BTC) と 146021 (ETHER 50 ETH) は本物の数字。ほかの週とマイクロは作った数字 */

const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const DAY = 86400000;

/** 'YYYY-MM-DD' の n 日後 */
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

/** 1行 (文字列にする。0 の欄はいくつか省く) */
function row(code, name, d, v) {
  const r = {
    id: d.replace(/-/g, '').slice(2) + code + 'F', market_and_exchange_names: name, report_date_as_yyyy_mm_dd: d + 'T00:00:00.000', cftc_contract_market_code: code,
    cftc_market_code: /LM/.test(code) ? 'FREX' : 'CME ', open_interest_all: v.oi,
    dealer_positions_long_all: v.dlr[0], dealer_positions_short_all: v.dlr[1], asset_mgr_positions_long: v.am[0], asset_mgr_positions_short: v.am[1],
    lev_money_positions_long: v.lev[0], lev_money_positions_short: v.lev[1], other_rept_positions_long: v.oth[0], other_rept_positions_short: v.oth[1],
    nonrept_positions_long_all: v.nr[0], nonrept_positions_short_all: v.nr[1], change_in_open_interest_all: 0, futonly_or_combined: 'FutOnly',
  };
  const out = {};
  Object.keys(r).forEach(k => { if (r[k] === 0 && /positions/.test(k) && k.endsWith('_short') && code === '146022') return; out[k] = typeof r[k] === 'number' ? String(r[k]) : r[k]; });
  return out;
}

/**
 * opts: { weeks: 28 (11/17 までの週の数), last: '2026-11-17' }
 * 戻り値の fn(url) は CFTC 以外なら null。st = { down: false (例外), code: 200, calls: [], next: null (足す週の値 { BTC: { lev: [..] } }) }
 */
function cotFetch(clock, opts) {
  opts = opts || {};
  const st = { down: false, code: 200, calls: [], extra: [] };
  const LAST = '2026-11-17', N = opts.weeks || 28;
  const base = [];
  for (let i = 0; i < N; i++) {
    const d = addDays(LAST, -7 * (N - 1 - i)), w = i;
    // BITCOIN (5 BTC): 古い週は作った数字 (資産運用会社の買い越しは少しずつ増える・ヘッジファンドの売り越しは 1,000〜1,500枚)
    let btc = { oi: 18000 + 40 * w, dlr: [5200, 5400], am: [3400 + 10 * w, 1700], lev: [6100, 7300 + (w % 6) * 40], oth: [100, 600], nr: [900, 1000] };
    if (d === '2026-11-10') btc = { oi: 19265, dlr: [5562, 5547], am: [3949, 1993], lev: [6339, 7582], oth: [93, 611], nr: [861, 1071] };
    if (d === '2026-11-17') btc = { oi: 19257, dlr: [5008, 5511], am: [3901, 1616], lev: [6264, 7475], oth: [98, 575], nr: [935, 1029] };
    // MICRO BITCOIN (0.1 BTC): いつも同じ (2026-10-13 の本物の数字)
    const mbtc = { oi: 32913, dlr: [4389, 486], am: [2339, 41], lev: [12471, 26378], oth: [5514, 2424], nr: [6464, 1848] };
    // ETHER (50 ETH)
    let eth = { oi: 24000 + 30 * w, dlr: [13500, 7500], am: [900, 2900], lev: [5000, 7400 + (w % 5) * 30], oth: [60, 2100], nr: [600, 500] };
    if (d === '2026-11-10') eth = { oi: 24610, dlr: [14049, 7601], am: [848, 2888], lev: [5100, 7565], oth: [62, 2138], nr: [640, 507] };
    if (d === '2026-11-17') eth = { oi: 27443, dlr: [13001, 7448], am: [1056, 2949], lev: [5818, 7551], oth: [98, 2066], nr: [542, 501] };
    // MICRO ETHER (0.1 ETH): 2026-11-17 の本物の数字
    const meth = { oi: 71523, dlr: [3844, 4062], am: [1133, 5242], lev: [38930, 53566], oth: [24626, 7004], nr: [1915, 574] };
    base.push(row('133741', 'BITCOIN - CHICAGO MERCANTILE EXCHANGE', d, btc));
    base.push(row('133742', 'MICRO BITCOIN - CHICAGO MERCANTILE EXCHANGE', d, mbtc));
    base.push(row('146021', 'ETHER CASH SETTLED - CHICAGO MERCANTILE EXCHANGE', d, eth));
    base.push(row('146022', 'MICRO ETHER  - CHICAGO MERCANTILE EXCHANGE', d, meth));
    // Coinbase の NANO (CME ではない。使わない)
    base.push(row('133LM4', 'NANO BITCOIN PERP STYLE - COINBASE DERIVATIVES, LLC', d, { oi: 163954, dlr: [0, 0], am: [0, 0], lev: [4593, 64186], oth: [143236, 82971], nr: [16125, 16797] }));
  }
  /** 新しい週を足す (v = { btc, eth } 省いたものは最新の週と同じ) */
  st.addWeek = (v) => {
    v = v || {};
    const all = base.concat(st.extra);
    const lastD = all.map(r => r.report_date_as_yyyy_mm_dd.slice(0, 10)).sort().pop(), d = addDays(lastD, 7);
    const pick = code => { const r = all.filter(x => x.cftc_contract_market_code === code && x.report_date_as_yyyy_mm_dd.startsWith(lastD))[0];
      const n = k => Number(r[k]) || 0;
      return { oi: n('open_interest_all'), dlr: [n('dealer_positions_long_all'), n('dealer_positions_short_all')], am: [n('asset_mgr_positions_long'), n('asset_mgr_positions_short')],
        lev: [n('lev_money_positions_long'), n('lev_money_positions_short')], oth: [n('other_rept_positions_long'), n('other_rept_positions_short')], nr: [n('nonrept_positions_long_all'), n('nonrept_positions_short_all')] }; };
    st.extra.push(row('133741', 'BITCOIN - CHICAGO MERCANTILE EXCHANGE', d, Object.assign(pick('133741'), v.btc || {})));
    st.extra.push(row('133742', 'MICRO BITCOIN - CHICAGO MERCANTILE EXCHANGE', d, Object.assign(pick('133742'), v.mbtc || {})));
    st.extra.push(row('146021', 'ETHER CASH SETTLED - CHICAGO MERCANTILE EXCHANGE', d, Object.assign(pick('146021'), v.eth || {})));
    st.extra.push(row('146022', 'MICRO ETHER  - CHICAGO MERCANTILE EXCHANGE', d, Object.assign(pick('146022'), v.meth || {})));
    return d;
  };
  const fn = (url) => {
    if (!/^https:\/\/publicreporting\.cftc\.gov\//.test(url)) return null;
    st.calls.push({ url, t: clock.now });
    if (st.down) throw new Error('CFTC 503');
    if (st.code !== 200) return { getResponseCode: () => st.code, getContentText: () => '{"error":true}' };
    if (!/\/resource\/gpe5-46if\.json\?/.test(url)) return { getResponseCode: () => 404, getContentText: () => '[]' };
    const u = new URL(url);
    const lim = Number(u.searchParams.get('$limit')) || 1000;
    const where = u.searchParams.get('$where') || '';
    const codes = (where.match(/'([0-9A-Z]+)'/g) || []).map(s => s.replace(/'/g, ''));
    const all = base.concat(st.extra).filter(r => !codes.length || codes.includes(r.cftc_contract_market_code))
      .sort((a, b) => a.report_date_as_yyyy_mm_dd < b.report_date_as_yyyy_mm_dd ? 1 : -1);
    return ok(all.slice(0, lim));
  };
  fn.st = st;
  return fn;
}

module.exports = { cotFetch };
