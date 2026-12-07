'use strict';
/* 偽の SEC EDGAR。形は 2026-12-07 に確かめたもの:
   全文検索 GET https://efts.sec.gov/LATEST/search-index?q=…&forms=S-1,8-A12B&dateRange=custom&startdt=YYYY-MM-DD&enddt=YYYY-MM-DD
     → { took, hits: { total: { value }, hits: [{ _id: "<adsh>:<ファイル名>", _source: { ciks: ["0002166612"], display_names: ["Fidelity Hyperliquid Fund  (CIK 0002166612)"],
          root_forms: ["S-1"], form: "S-1/A", file_date: "2026-12-04", adsh: "0001193125-26-488243", file_type: "S-1" | "EX-10.12", file_description, sics, biz_locations } }] }, aggregations, query }
     forms は root_forms で絞る (S-1 で S-1/A も)。q の OR は「どれか1つ」(minimum_should_match 1)。1つの届出の別紙 (EX-…) も1件ずつ出る
     forms=19b-4 は 0件だった (19b-4 は EDGAR の全文検索に無い)
   会社 GET https://data.sec.gov/submissions/CIK0001679788.json → { cik, name: "Coinbase Global, Inc.", tickers: ["COIN"], filings: { recent: { accessionNumber[], filingDate[], reportDate[], acceptanceDateTime[], form[], primaryDocument[], primaryDocDescription[] } } }
   見出しの名前・番号・日付の多くは確かめた時の本物 (日付は clock からの日数に置きかえた) */

const DAY = 86400000;
const ymd = t => new Date(t + 9 * 3600000).toISOString().slice(0, 10);   // 日本時間の日付

/** ETF の全文検索に出てくる届出。kw = 本文に入っている言葉 (q の言葉と合えば出る)。files = 同じ届出の別紙の数 */
function defaultEtf(now) {
  return [
    { adsh: '0001193125-26-488243', cik: '0002166612', name: 'Fidelity Hyperliquid Fund  (CIK 0002166612)', form: 'S-1', root: 'S-1', d: ymd(now - DAY), kw: ['hyperliquid', 'crypto', 'bitcoin'], files: 1 },
    { adsh: '0001040674-26-000216', cik: '0001040674', name: 'Yorkville America Investment Trust  (CIK 0001040674)', form: '8-A12B', root: '8-A12B', d: ymd(now - 2 * DAY), kw: ['bitcoin', 'ether'], files: 1 },
    { adsh: '0001999371-26-024117', cik: '0002073616', name: 'Canary Staked INJ ETF  (CIK 0002073616)', form: 'S-1/A', root: 'S-1', d: ymd(now - 5 * DAY), kw: ['staking', 'bitcoin'], files: 1 },
    { adsh: '0001213900-26-126104', cik: '0001793497', name: 'VS Trust  (SVIX, UVIX)  (CIK 0001793497)', form: 'S-1/A', root: 'S-1', d: ymd(now - 5 * DAY), kw: ['bitcoin'], files: 3 },
    { adsh: '0001104659-26-111111', cik: '0001896677', name: 'Grayscale Solana Staking ETF  (GSOL)  (CIK 0001896677)', form: '424B3', root: '424B3', d: ymd(now - 4 * DAY), kw: ['solana', 'staking'], files: 1 },
    { adsh: '0001193125-26-465692', cik: '0002152975', name: 'Bitwise Zcash ETF  (CIK 0002152975)', form: 'S-1', root: 'S-1', d: ymd(now - 20 * DAY), kw: ['bitcoin', 'crypto'], files: 4 },
    { adsh: '0001193125-26-300000', cik: '0002000001', name: 'Old Bitcoin Fund  (CIK 0002000001)', form: 'S-1', root: 'S-1', d: ymd(now - 40 * DAY), kw: ['bitcoin'], files: 1 },
    { adsh: '0001193125-26-300001', cik: '0002000002', name: 'Some 10-Q Filer  (CIK 0002000002)', form: '10-Q', root: '10-Q', d: ymd(now - 3 * DAY), kw: ['bitcoin'], files: 1 },
  ];
}
/** 会社ごとの届出 (新しい順)。Form 4 や古いものも混ぜる */
function defaultCos(now) {
  const r = (dAgo, form, desc) => ({ d: ymd(now - dAgo * DAY), form, desc: desc || '' });
  return {
    1679788: { name: 'Coinbase Global, Inc.', tickers: ['COIN'], f: [r(1, '4'), r(2, '8-K', '8-K'), r(10, 'SC 13G/A'), r(35, '10-Q', '10-Q')] },
    1050446: { name: 'Strategy Inc', tickers: ['MSTR', 'STRC'], f: [r(1, '8-K', 'CURRENT REPORT'), r(3, '424B5', 'PROSPECTUS SUPPLEMENT'), r(4, '4')] },
    1876042: { name: 'Circle Internet Group, Inc.', tickers: ['CRCL'], f: [r(12, '10-Q', '10-Q')] },
    1783879: { name: 'Robinhood Markets, Inc.', tickers: ['HOOD'], f: [r(40, '10-Q')] },
    1859392: { name: 'Galaxy Digital Inc.', tickers: ['GLXY'], f: [r(6, 'SCHEDULE 13G')] },
    2055592: { name: 'Gemini Space Station, Inc.', tickers: ['GEMI'], f: [] },
    1507605: { name: 'MARA Holdings, Inc.', tickers: ['MARA'], f: [r(20, '10-Q')] },
    1167419: { name: 'Riot Platforms, Inc.', tickers: ['RIOT'], f: [r(25, '10-Q')] },
  };
}
const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const terms = q => (String(q).match(/"[^"]+"|[^\s"]+/g) || []).filter(t => t.toUpperCase() !== 'OR').map(t => t.replace(/"/g, '').toLowerCase());

/**
 * world: { etf: [...] (上書き), extraEtf: [...], cos: {cik: {...}} (上書き), extraCos: {...}, down: { efts, subs, all, 'cik:1679788' }, status: 403 }
 * 戻り値 fn(url, params) は SEC 以外なら null。fn.st = { calls: [{ kind, url, ua }], ua: [User-Agent], world }
 */
function secFetch(clock, world) {
  world = world || {};
  const st = { calls: [], ua: [], world, down: world.down || {} };
  const fn = (url, params) => {
    const efts = /^https:\/\/efts\.sec\.gov\/LATEST\/search-index\?/.test(url), subs = /^https:\/\/data\.sec\.gov\/submissions\/CIK(\d{10})\.json$/.exec(url);
    if (!efts && !subs) return null;
    const ua = params && params.headers ? params.headers['User-Agent'] : undefined;
    st.ua.push(ua);
    st.calls.push({ kind: efts ? 'efts' : 'subs', url, ua, t: clock.now });
    if (st.down.all) throw new Error('SEC 503');
    if (!ua) return { getResponseCode: () => 403, getContentText: () => 'Undeclared Automated Tool' };   // SEC は名乗りのない取得を断る
    if (efts) {
      if (st.down.efts) return { getResponseCode: () => st.world.status || 500, getContentText: () => 'error' };
      const u = new URL(url), q = terms(u.searchParams.get('q') || ''), forms = (u.searchParams.get('forms') || '').split(',').filter(Boolean);
      const from = u.searchParams.get('startdt') || '0000', to = u.searchParams.get('enddt') || '9999';
      const all = (st.world.etf || defaultEtf(clock.now)).concat(st.world.extraEtf || []);
      const hits = [];
      all.filter(x => x.d >= from && x.d <= to && (!forms.length || forms.includes(x.root)) && x.kw.some(k => q.includes(k))).forEach(x => {
        for (let i = 0; i < (x.files || 1); i++) {
          hits.push({ _index: 'edgar_file', _id: x.adsh + ':' + (i ? 'ex' + i + '.htm' : 'main.htm'), _score: 10 - i,
            _source: { ciks: [x.cik], period_ending: null, display_names: [x.name], root_forms: [x.root], file_date: x.d, form: x.form, adsh: x.adsh,
              file_type: i ? 'EX-10.' + i : x.form, file_description: i ? 'EX-10.' + i : x.form, sics: ['6221'], biz_locations: ['Boston, MA'] } });
        }
      });
      return ok({ took: 10, timed_out: false, hits: { total: { value: hits.length, relation: 'eq' }, max_score: 10, hits }, aggregations: {} });
    }
    const cik = String(Number(subs[1]));
    if (st.down.subs || st.down['cik:' + cik]) return { getResponseCode: () => st.world.status || 500, getContentText: () => 'error' };
    const co = Object.assign({}, defaultCos(clock.now), st.world.cos || {}, st.world.extraCos || {})[cik];
    if (!co) return { getResponseCode: () => 404, getContentText: () => 'Not Found' };
    const recent = { accessionNumber: [], filingDate: [], reportDate: [], acceptanceDateTime: [], form: [], primaryDocument: [], primaryDocDescription: [] };
    co.f.forEach((f, i) => {
      recent.accessionNumber.push(f.adsh || ('000' + cik).slice(-10).padStart(10, '0') + '-26-' + String(100 + i).padStart(6, '0'));
      recent.filingDate.push(f.d); recent.reportDate.push(''); recent.acceptanceDateTime.push(f.d + 'T21:00:00.000Z');
      recent.form.push(f.form); recent.primaryDocument.push('doc' + i + '.htm'); recent.primaryDocDescription.push(f.desc);
    });
    return ok({ cik: subs[1], entityType: 'operating', name: co.name, tickers: co.tickers, exchanges: ['Nasdaq'], filings: { recent, files: [] } });
  };
  fn.st = st;
  return fn;
}

module.exports = { secFetch, defaultEtf, defaultCos };
