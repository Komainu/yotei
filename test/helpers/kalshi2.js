'use strict';
/* 偽の Kalshi (/markets?series_ticker=…&status=open・/events の FOMC) と Polymarket の public-search。
   形は 2026-11 に確かめたもの: Kalshi の値段は '0.5600' のような文字列 (yes_bid_dollars・yes_ask_dollars・no_bid_dollars・no_ask_dollars・last_price_dollars)、
   出来高 volume_24h_fp も文字列、strike_type 'greater' (floor_strike) / 'less' (cap_strike)、open_time・close_time・rules_primary。
   Polymarket は events[].markets[] (groupItemTitle '↑ 110,000' / '≥4.4%'・outcomePrices は JSON の文字列・bestBid/bestAsk は数・startDate) */

const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const $ = x => Number(x).toFixed(4);

/** Kalshi の市場 (値段は数で渡す) */
function km(o) {
  const m = {
    ticker: o.ticker, event_ticker: o.ev, status: 'active', market_type: 'binary', strike_type: o.type || 'greater',
    yes_bid_dollars: $(o.bid), yes_ask_dollars: $(o.ask), no_bid_dollars: $(o.nbid != null ? o.nbid : 1 - o.ask), no_ask_dollars: $(o.nask != null ? o.nask : 1 - o.bid),
    last_price_dollars: $(o.last != null ? o.last : (o.bid + o.ask) / 2), volume_24h_fp: String(o.v != null ? o.v.toFixed(2) : '100.00'), volume_fp: '1000.00',
    open_time: o.open || '2026-01-01T05:00:00Z', close_time: o.close, rules_primary: o.rules || '', title: o.title || '', yes_sub_title: o.sub || '',
  };
  if (o.floor != null) m.floor_strike = o.floor;
  if (o.cap != null) m.cap_strike = o.cap;
  return m;
}
const cpiRules = (x, mon) => 'If the Consumer Price Index (CPI) increases by more than ' + x + '% in the twelve months ending ' + mon + ' 2026 (as represented by the one-decimal place value reported by the Bureau of Labor Statistics), then the market resolves to Yes.';
/** Polymarket の市場 */
function pmm(o) {
  return { id: o.id, question: o.q, groupItemTitle: o.g, slug: o.slug || o.id, outcomes: '["Yes","No"]', outcomePrices: JSON.stringify([String(o.p), String(1 - o.p)]),
    bestBid: o.bid, bestAsk: o.ask, volume24hr: o.v != null ? o.v : 5000, closed: !!o.closed, startDate: o.start || '2025-11-24T19:07:12.848Z', endDate: o.end };
}

function kalshi2Fetch(clock, opts) {
  opts = opts || {};
  const st = { kDown: {}, pmDown: false, calls: [],
    // 値段は変えられるように st に置く: [買値, 売値]
    cpiHi: { k: [0.01, 0.03], pm: [0.10, 0.12] },     // 4.4% 以上 (Kalshi: above 4.3% のはい)
    cpiLo: { k: [0.01, 0.03], pm: [0.02, 0.04] },     // 3.3% 以下 (Kalshi: above 3.3% のいいえ)
    btc110: { k: [0.01, 0.02], pm: [0.05, 0.06] },
    eth3000: { k: [0.20, 0.22], pm: [0.30, 0.32] },
    fedHold: [0.21, 0.23], pmHold: 0.22 };
  const CPI_NOV = 'KXCPIYOY-26NOV', CPI_DEC = 'KXCPIYOY-26DEC';
  const kalshiMarkets = series => {
    if (series === 'KXCPIYOY') return [
      km({ ticker: CPI_NOV + '-T3.3', ev: CPI_NOV, floor: 3.3, bid: 0.97, ask: 0.99, nbid: st.cpiLo.k[0], nask: st.cpiLo.k[1], last: 0.98, close: '2026-12-10T13:29:00Z', rules: cpiRules('3.3', 'November'), v: 120 }),
      km({ ticker: CPI_NOV + '-T3.6', ev: CPI_NOV, floor: 3.6, bid: 0.70, ask: 0.74, close: '2026-12-10T13:29:00Z', rules: cpiRules('3.6', 'November') }),
      km({ ticker: CPI_NOV + '-T4.3', ev: CPI_NOV, floor: 4.3, bid: st.cpiHi.k[0], ask: st.cpiHi.k[1], close: '2026-12-10T13:29:00Z', rules: cpiRules('4.3', 'November'), v: 80 }),
      km({ ticker: CPI_DEC + '-T3.5', ev: CPI_DEC, floor: 3.5, bid: 0.56, ask: 0.83, last: 0.70, close: '2027-01-13T13:29:00Z', rules: cpiRules('3.5', 'December') }),
      km({ ticker: CPI_DEC + '-T4.3', ev: CPI_DEC, floor: 4.3, bid: 0.13, ask: 0.43, last: 0.18, close: '2027-01-13T13:29:00Z', rules: cpiRules('4.3', 'December') }),
    ];
    const BMAX = 'KXBTCMAXY-26DEC31', BMIN = 'KXBTCMINY-27JAN01', EMAX = 'KXETHMAXY-27JAN01', EMIN = 'KXETHMINY-27JAN01';
    if (series === 'KXBTCMAXY') return [
      km({ ticker: BMAX + '-109999.99', ev: BMAX, floor: 109999.99, bid: st.btc110.k[0], ask: st.btc110.k[1], last: 0.02, v: 322.17, open: '2026-01-02T23:00:00Z', close: '2027-01-01T04:59:00Z' }),
      km({ ticker: BMAX + '-99999.99', ev: BMAX, floor: 99999.99, bid: 0.01, ask: 0.02, last: 0.01, v: 1876.43, open: '2026-01-02T23:00:00Z', close: '2027-01-01T04:59:00Z' }),
      km({ ticker: BMAX + '-149999.99', ev: BMAX, floor: 149999.99, bid: 0, ask: 0.01, last: 0.01, v: 0, open: '2026-01-01T05:00:00Z', close: '2027-01-01T04:59:00Z' }),
      km({ ticker: BMAX + '-94999.99', ev: BMAX, floor: 94999.99, bid: 0.02, ask: 0.03, open: '2026-01-02T23:00:00Z', close: '2027-01-01T04:59:00Z' }),
    ];
    if (series === 'KXBTCMINY') return [
      km({ ticker: BMIN + '-60000.00', ev: BMIN, type: 'less', cap: 60000, bid: 0.30, ask: 0.32, open: '2026-02-05T20:30:00Z', close: '2027-01-01T05:00:00Z' }),
      km({ ticker: BMIN + '-40000.00', ev: BMIN, type: 'less', cap: 40000, bid: 0.08, ask: 0.09, open: '2026-02-05T20:30:00Z', close: '2027-01-01T05:00:00Z' }),
    ];
    if (series === 'KXETHMAXY') return [
      km({ ticker: EMAX + '-6000.00', ev: EMAX, floor: 6000, bid: 0, ask: 0.01, last: 0.01, v: 0, close: '2027-01-01T05:00:00Z' }),
      km({ ticker: EMAX + '-3000.00', ev: EMAX, floor: 3000, bid: st.eth3000.k[0], ask: st.eth3000.k[1], v: 450, close: '2027-01-01T05:00:00Z' }),
    ];
    if (series === 'KXETHMINY') return [
      km({ ticker: EMIN + '-750', ev: EMIN, type: 'less', cap: 750, bid: 0.03, ask: 0.04, close: '2027-01-01T05:00:00Z' }),
    ];
    return [];
  };
  const pmSearch = q => {
    const END = '2027-01-01T05:00:00Z';
    if (/Inflation US Annual/i.test(q)) return [
      { id: 'cpi-nov', title: 'November Inflation US - Annual', slug: 'november-inflation-us-annual', endDate: '2026-12-10T13:30:00Z', closed: false,
        description: 'This is a market about inflation over the 12-month period ending November 2026, before seasonal adjustment, as reported by the Bureau of Labor Statistics.',
        markets: [
          pmm({ id: 'n1', g: '≤3.3%', q: 'Will annual inflation be 3.3% or less in November?', p: 0.03, bid: st.cpiLo.pm[0], ask: st.cpiLo.pm[1], v: 900, end: '2026-12-10T13:30:00Z' }),
          pmm({ id: 'n2', g: '3.6%', q: 'Will annual inflation be 3.6% in November?', p: 0.225, bid: 0.22, ask: 0.23, end: '2026-12-10T13:30:00Z' }),
          pmm({ id: 'n3', g: '3.7%', q: 'Will annual inflation be 3.7% in November?', p: 0.47, bid: 0.46, ask: 0.48, end: '2026-12-10T13:30:00Z' }),
          pmm({ id: 'n4', g: '≥4.4%', q: 'Will annual inflation be 4.4% or more in November?', p: 0.11, bid: st.cpiHi.pm[0], ask: st.cpiHi.pm[1], v: 700, end: '2026-12-10T13:30:00Z' }),
        ] },
      { id: 'cpi-dec', title: 'December Inflation US - Annual', slug: 'december-inflation-us-annual', endDate: '2027-01-13T13:30:00Z', closed: false,
        description: 'This is a market about inflation over the 12-month period ending December 2026, before seasonal adjustment.',
        markets: [ pmm({ id: 'd1', g: '≥4.5%', q: 'Will annual inflation be 4.5% or more in December?', p: 0.2, bid: 0.19, ask: 0.21, end: '2027-01-13T13:30:00Z' }) ] },
      { id: 'cpi-oct', title: 'October Inflation US - Annual', slug: 'october-inflation-us-annual', endDate: '2026-11-13T13:30:00Z', closed: false,
        description: '12-month period ending October 2026', markets: [ pmm({ id: 'o1', g: '≥4.4%', q: 'x', p: 0.5, bid: 0.49, ask: 0.51, end: '2026-11-13T13:30:00Z' }) ] },
    ];
    if (/What price will Bitcoin hit in 2026/i.test(q)) return [
      { id: 'btc26', title: 'What price will Bitcoin hit in 2026?', slug: 'what-price-will-bitcoin-hit-before-2027', endDate: END, closed: false, markets: [
        pmm({ id: 'b110', g: '↑ 110,000', q: 'Will Bitcoin reach $110,000 by December 31, 2026?', p: 0.055, bid: st.btc110.pm[0], ask: st.btc110.pm[1], v: 38769.97, end: END }),
        pmm({ id: 'b100', g: '↑ 100,000', q: 'Will Bitcoin reach $100,000 by December 31, 2026?', p: 0.015, bid: 0.012, ask: 0.018, end: END }),
        pmm({ id: 'b150', g: '↑ 150,000', q: 'Will Bitcoin reach $150,000 by December 31, 2026?', p: 0.004, bid: 0, ask: 0, end: END }),
        pmm({ id: 'b200', g: '↑ 200,000', q: 'Will Bitcoin reach $200,000 by December 31, 2026?', p: 0.002, bid: 0.001, ask: 0.003, end: END }),
        pmm({ id: 'b95', g: '↑ 95,000', q: 'Will Bitcoin reach $95,000 by December 31, 2026?', slug: 'will-bitcoin-reach-95000-by-december-31-2026-from-june-8', p: 0.04, bid: 0.03, ask: 0.05, start: '2026-06-08T04:57:16.471Z', end: END }),
        pmm({ id: 'b60', g: '↓ 60,000', q: 'Will Bitcoin dip to $60,000 by December 31, 2026?', p: 0.4, bid: 0.39, ask: 0.41, end: END }),
        pmm({ id: 'bold', g: '↑ 90,000', q: 'Will Bitcoin reach $90,000 by December 31, 2026?', p: 1, bid: 0.999, ask: 1, closed: true, end: END }),
      ] }];
    if (/What price will Ethereum hit in 2026/i.test(q)) return [
      { id: 'eth26', title: 'What price will Ethereum hit in 2026?', slug: 'what-price-will-ethereum-hit-before-2027', endDate: END, closed: false, markets: [
        pmm({ id: 'e6000', g: '↑ 6,000', q: 'Will Ethereum reach $6,000 by December 31, 2026?', p: 0.0255, bid: 0.024, ask: 0.027, v: 2877.48, end: END }),
        pmm({ id: 'e3000', g: '↑ 3,000', q: 'Will Ethereum reach $3,000 by December 31, 2026?', p: 0.31, bid: st.eth3000.pm[0], ask: st.eth3000.pm[1], v: 5869.4, end: END }),
        pmm({ id: 'e3000b', g: '↑ 3,000', q: 'Will Ethereum reach $3,000 by December 31, 2026?', slug: 'will-ethereum-reach-3000-by-december-31-2026-from-june-8', p: 0.999, bid: 0.999, ask: 1, start: '2026-06-08T05:02:40.363755Z', end: END }),
        pmm({ id: 'e700', g: '↓ 700', q: 'Will Ethereum dip to $700 by December 31, 2026?', p: 0.02, bid: 0.01, ask: 0.03, end: END }),
      ] }];
    if (/Fed decision in December/i.test(q)) return [{ id: 'f', title: 'Fed Decision in December?', slug: 'fed-decision-in-december', endDate: '2026-12-10T00:00:00Z', volume: '9000000', markets: [
      { groupItemTitle: 'No change', outcomePrices: JSON.stringify([String(st.pmHold), String(1 - st.pmHold)]), bestBid: st.pmHold - 0.01, bestAsk: st.pmHold + 0.01 },
      { groupItemTitle: '25 bps decrease', outcomePrices: '["0.76","0.24"]', bestBid: 0.75, bestAsk: 0.77 }] }];
    return [];
  };
  const fn = (url) => {
    if (/^https:\/\/api\.elections\.kalshi\.com\/trade-api\/v2\//.test(url)) {
      st.calls.push(url);
      const u = new URL(url), series = u.searchParams.get('series_ticker');
      if (st.kDown[series] || st.kDown.all) throw new Error('Kalshi 503');
      if (u.pathname.endsWith('/events')) {
        if (series !== 'KXFEDDECISION') return ok({ events: [] });
        const fm = (cs, bid, ask) => ({ custom_strike: cs, yes_bid_dollars: $(bid), yes_ask_dollars: $(ask), last_price_dollars: $((bid + ask) / 2), volume_24h_fp: '1000.00' });
        return ok({ events: [{ event_ticker: 'KXFEDDECISION-26DEC', title: 'Fed decision in Dec 2026?', strike_date: '2026-12-09T19:00:00Z', markets: [fm({ Hike: '0' }, st.fedHold[0], st.fedHold[1]), fm({ Cut: '25' }, 0.76, 0.78)] }] });
      }
      if (u.pathname.endsWith('/markets')) return ok({ cursor: '', markets: kalshiMarkets(series) });
      return ok({});
    }
    if (/^https:\/\/gamma-api\.polymarket\.com\/public-search/.test(url)) {
      st.calls.push(url);
      if (st.pmDown) throw new Error('Gamma 503');
      return ok({ events: pmSearch(new URL(url).searchParams.get('q') || '') });
    }
    return null;
  };
  fn.st = st;
  return fn;
}

module.exports = { kalshi2Fetch };
