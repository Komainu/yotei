'use strict';
/* 偽の mempool.space (REST API・キー不要)。形は 2026-12-07 に確かめたもの:
   /api/v1/fees/recommended {fastestFee, halfHourFee, hourFee, economyFee, minimumFee} (sat/vB)
   /api/mempool {count, vsize (vB), total_fee (sats), fee_histogram}
   /api/v1/difficulty-adjustment {progressPercent, difficultyChange, estimatedRetargetDate (ms), remainingBlocks, remainingTime (ms), previousRetarget, previousTime (秒), nextRetargetHeight, ...}
   /api/v1/mining/hashrate/3m {hashrates: [{timestamp (秒・UTC の0時), avgHashrate (H/s)}], difficulty: [...], currentHashrate, currentDifficulty}
   /api/blocks/tip/height → 文字だけ "978977"
   既定の数字は確かめた時の本物 (手数料・メモリプール・難易度調整・currentHashrate)。ハッシュレートの日ごとの値は作った数字:
   直近7日 1000 EH/s・その前 (8〜30日前) 950 EH/s・それより前 900 EH/s */

const DAY = 86400000;
const ok = o => ({ getResponseCode: () => 200, getContentText: () => typeof o === 'string' ? o : JSON.stringify(o) });

/**
 * world: { fees: {...} (上書き), mempool: {...}, diff: {...}, hashLast7: 1000 (EH/s), height }
 * 戻り値 fn(url) は mempool.space 以外なら null。fn.st = { calls: [], down: { fees, mempool, diff, hash, height }, all: false (全部 503), world }
 */
function mempoolFetch(clock, world) {
  world = world || {};
  const st = { calls: [], down: {}, all: false, world };
  const part = url => /\/v1\/fees\/recommended$/.test(url) ? 'fees' : /\/api\/mempool$/.test(url) ? 'mempool' : /\/v1\/difficulty-adjustment$/.test(url) ? 'diff'
    : /\/v1\/mining\/hashrate\/3m$/.test(url) ? 'hash' : /\/blocks\/tip\/height$/.test(url) ? 'height' : null;
  const fn = url => {
    if (!/^https:\/\/mempool\.space\/api\//.test(url)) return null;
    const p = part(url);
    st.calls.push({ url, t: clock.now, p });
    if (st.all) throw new Error('mempool.space 503');
    if (!p) return { getResponseCode: () => 404, getContentText: () => 'Not Found' };
    if (st.down[p]) throw new Error('mempool ' + p + ' 503');
    const w = st.world;
    if (p === 'fees') return ok(Object.assign({ fastestFee: 2, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 }, w.fees || {}));
    if (p === 'mempool') return ok(Object.assign({ count: 77403, vsize: 32032023, total_fee: 5653165, fee_histogram: [[3.012485, 87965], [2.0, 87059], [1.0, 163370]] }, w.mempool || {}));
    if (p === 'diff') return ok(Object.assign({ progressPercent: 61.70634920634921, difficultyChange: -6.490346098381661, estimatedRetargetDate: clock.now + 495747520, remainingBlocks: 772,
      remainingTime: 495747520, previousRetarget: 7.61371412391162, previousTime: Math.floor((clock.now - 15 * DAY) / 1000), nextRetargetHeight: 979776, timeAvg: 642160,
      adjustedTimeAvg: 642160, timeOffset: 0, expectedBlocks: 1331.4133333333334 }, w.diff || {}));
    if (p === 'hash') {
      const today = Math.floor(clock.now / DAY) * DAY, last7 = w.hashLast7 == null ? 1000 : w.hashLast7;
      const hashrates = [];
      for (let i = 0; i < 91; i++) {
        const age = 90 - i;   // 0 = きのう (UTC)
        const eh = age <= 6 ? last7 : age <= 29 ? 950 : 900;
        hashrates.push({ timestamp: (today - (age + 1) * DAY) / 1000, avgHashrate: eh * 1e18 });
      }
      return ok({ hashrates, difficulty: [{ time: 1795756640, height: 977760, difficulty: 145088938867954.3, adjustment: 1.0761369466781616 }],
        currentHashrate: w.curHash == null ? 976369084001149900000 : w.curHash, currentDifficulty: 145088938867954.3 });
    }
    return ok(String(w.height == null ? 978977 : w.height));
  };
  fn.st = st;
  return fn;
}

module.exports = { mempoolFetch };
