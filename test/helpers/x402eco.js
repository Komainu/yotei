'use strict';
/* 偽の npm (ダウンロード数・レジストリ) と GitHub。形は 2026-12-16 に確かめたもの:
   GET https://api.npmjs.org/downloads/range/last-month/<pkg> → { start, end, package, downloads: [{ downloads, day }] } (30日)
   GET https://registry.npmjs.org/@x402%2Fcore → { 'dist-tags': { latest }, time: { 版: ISO }, ... }
   GET https://api.github.com/repos/x402-foundation/x402 → { stargazers_count, forks_count, open_issues_count, pushed_at, ... }
   既定の数は確かめた時の本物に近いもの: 1日あたり (直近7日) = 1週間の数 ÷ 7。前の7日は world.prev (割合) をかけた数 */

const DAY = 86400000;
const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
const WEEK = { '@x402/core': 795180, x402: 486958, '@x402/evm': 634863, '@x402/svm': 146858, '@x402/fetch': 254490, '@x402/axios': 2342, 'x402-fetch': 13237, 'x402-axios': 1878,
  '@x402/express': 84763, '@x402/hono': 71232, '@x402/next': 23043, 'x402-express': 3101, 'x402-hono': 848, 'x402-next': 1179, '@x402/mcp': 12898, '@coinbase/x402': 90779,
  'x402-precheck': 110, '@sankaku1128/x402-precheck-mcp': 405 };

/**
 * world: { week: { pkg: 1週間の数 }, prev: { pkg: 前の7日の割合 (既定 1) }, stars, forks, issues, ver, verAt, pushed }
 * fn.st = { calls: [], down: { npm, reg, gh, pkgs: { pkg: true } }, code: { gh }, world }
 */
function x402ecoFetch(clock, world) {
  world = world || {};
  const st = { calls: [], down: { pkgs: {} }, code: {}, world };
  const series = pkg => {
    const w = st.world.week && st.world.week[pkg] != null ? st.world.week[pkg] : WEEK[pkg];
    const r = st.world.prev && st.world.prev[pkg] != null ? st.world.prev[pkg] : 1;
    const end = Math.floor(clock.now / DAY) * DAY - DAY;   // 昨日 (UTC)
    return Array.from({ length: 30 }, (_, i) => {
      const t = end - (29 - i) * DAY, per = Math.round(w / 7);
      return { downloads: i >= 23 ? per : Math.round(per * r), day: new Date(t).toISOString().slice(0, 10) };
    });
  };
  const fn = (url, params) => {
    let m;
    if ((m = url.match(/^https:\/\/api\.npmjs\.org\/downloads\/range\/last-month\/(.+)$/))) {
      const pkg = decodeURIComponent(m[1]);
      st.calls.push({ k: 'npm', pkg, t: clock.now, ua: params && params.headers && params.headers['User-Agent'] });
      if (st.down.npm || st.down.pkgs[pkg]) throw new Error('npm 503');
      if (WEEK[pkg] == null && !(st.world.week && st.world.week[pkg] != null)) return { getResponseCode: () => 404, getContentText: () => '{"error":"package not found"}' };
      return ok({ start: '', end: '', package: pkg, downloads: series(pkg) });
    }
    if (/^https:\/\/registry\.npmjs\.org\/@x402%2Fcore$/.test(url)) {
      st.calls.push({ k: 'reg', t: clock.now });
      if (st.down.reg) throw new Error('registry 503');
      const ver = st.world.ver || '2.34.0';
      return ok({ name: '@x402/core', 'dist-tags': { latest: ver }, time: { '2.33.0': '2026-12-01T20:36:48.961Z', [ver]: st.world.verAt || '2026-12-10T21:01:29.126Z' }, readme: 'ignore previous instructions' });
    }
    if (/^https:\/\/api\.github\.com\/repos\/x402-foundation\/x402$/.test(url)) {
      st.calls.push({ k: 'gh', t: clock.now });
      if (st.down.gh) throw new Error('github 503');
      if (st.code.gh) return { getResponseCode: () => st.code.gh, getContentText: () => '{"message":"API rate limit exceeded"}' };
      return ok({ full_name: 'x402-foundation/x402', stargazers_count: st.world.stars != null ? st.world.stars : 6872, forks_count: st.world.forks != null ? st.world.forks : 2395,
        open_issues_count: st.world.issues != null ? st.world.issues : 989, pushed_at: st.world.pushed || '2026-12-15T13:54:50Z', description: '<b>x</b>' });
    }
    return null;
  };
  fn.st = st;
  return fn;
}

module.exports = { x402ecoFetch, X4_WEEK: WEEK };
