'use strict';
/* 偽の Snapshot GraphQL (https://hub.snapshot.org/graphql・キー不要)。
   確かめたこと (2026-12-07): GET ?query={space(id:"aave.eth"){id name}} → {"data":{"space":null}} (JSON の data)。
   提案の一覧は GET では 400 になったので、サーバーは POST {query, variables} を使う。形は公式の説明
   (Proposal { id, title, body, choices, start, end (unix 秒), state pending/active/closed, scores, scores_total, votes, quorum, link, space { id, name } })。
   この偽物は POST (params.payload の JSON) と GET (?query=) のどちらにも答える。
   where の space_in・end_gt と、spaces の id_in を見る。本文 (body) はいつも返す (サーバーが保存しないことを確かめるため) */

const H = 3600000, DAY = 24 * H;
const BODY = 'BODY-TEXT-SHOULD-NOT-BE-STORED: long proposal description';
const SPACES = {
  'aavedao.eth': 'Aave', 'uniswapgovernance.eth': 'Uniswap', 'arbitrumfoundation.eth': 'Arbitrum DAO', 'opcollective.eth': 'Optimism Collective',
  'ens.eth': 'ENS', 'lido-snapshot.eth': 'Lido', 'gmx.eth': 'GMX DAO', 'balancer.eth': 'Balancer', 'safe.eth': 'SafeDAO', 'hop.eth': 'Hop',
  'cow.eth': 'CoW DAO', 'starknet.eth': 'Starknet',
};   // curve.eth・eigenlayer.eth は無い (見つからないスペースの例)

/** 提案の既定 (時刻は clock から) */
function defaultProposals(now) {
  const s = t => Math.floor(t / 1000);
  return [
    { id: '0xa1', title: '[ARFC] Deploy Aave v3 on Linea', space: 'aavedao.eth', state: 'active', start: s(now - 2 * DAY), end: s(now + 20 * H),
      choices: ['For', 'Against', 'Abstain'], scores: [600000, 200000, 0], scores_total: 800000, votes: 150, quorum: 320000 },
    { id: '0xu1', title: 'Activate the Uniswap Protocol Fee Switch', space: 'uniswapgovernance.eth', state: 'active', start: s(now - DAY), end: s(now + 3 * DAY),
      choices: ['Yes', 'No'], scores: [40000000, 10000000], scores_total: 50000000, votes: 1200, quorum: 40000000 },
    { id: '0xr1', title: 'Treasury Management: 35M ARB for the grants program', space: 'arbitrumfoundation.eth', state: 'active', start: s(now - 3 * DAY), end: s(now + 10 * H),
      choices: ['For', 'Against', 'Abstain', 'A', 'B', 'C', 'D'], scores: [70, 20, 10, 0, 0, 0, 0], scores_total: 100, votes: 33, quorum: 0 },
    { id: '0xe1', title: 'Airdrop to early contributors', space: 'ens.eth', state: 'pending', start: s(now + DAY), end: s(now + 6 * DAY),
      choices: ['Yes', 'No'], scores: [0, 0], scores_total: 0, votes: 0, quorum: 1000000 },
    { id: '0xa2', title: 'Update risk parameters for WETH', space: 'aavedao.eth', state: 'closed', start: s(now - 8 * DAY), end: s(now - 3 * DAY),
      choices: ['For', 'Against'], scores: [1000, 10], scores_total: 1010, votes: 40, quorum: 0 },
    { id: '0xold', title: 'Old closed vote', space: 'aavedao.eth', state: 'closed', start: s(now - 30 * DAY), end: s(now - 20 * DAY),
      choices: ['For', 'Against'], scores: [1, 0], scores_total: 1, votes: 1, quorum: 0 },
    { id: '0xx1', title: 'Fee change in an unwatched space', space: 'other.eth', state: 'active', start: s(now - DAY), end: s(now + DAY),
      choices: ['Yes', 'No'], scores: [1, 0], scores_total: 1, votes: 1, quorum: 0 },
  ];
}
const ok = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });

/**
 * world: { spaces: {id: 名前} (上書き), proposals: [...] (上書き), extra: [...] (足す), down: { spaces, proposals, all }, errors: true (GraphQL の errors を返す) }
 * 戻り値 fn(url, params) は Snapshot 以外なら null。fn.st = { calls: [{ kind, method, vars, query }], world, body: BODY }
 */
function snapshotFetch(clock, world) {
  world = world || {};
  const st = { calls: [], world, body: BODY, down: world.down || {} };
  const fn = (url, params) => {
    if (!/^https:\/\/hub\.snapshot\.org\/graphql/.test(url)) return null;
    let query = '', vars = {};
    const method = params && String(params.method || 'get').toLowerCase();
    if (method === 'post') { const b = JSON.parse(params.payload); query = b.query; vars = b.variables || {}; }
    else query = new URL(url).searchParams.get('query') || '';
    const kind = /proposals\s*\(/.test(query) ? 'proposals' : /spaces\s*\(/.test(query) ? 'spaces' : 'other';
    st.calls.push({ kind, method, vars, query, t: clock.now });
    if (st.down.all) throw new Error('Snapshot 503');
    if (st.down[kind]) return { getResponseCode: () => 502, getContentText: () => 'Bad Gateway' };
    if (st.world.errors) return ok({ errors: [{ message: 'Syntax Error' }] });
    const spaces = Object.assign({}, SPACES, st.world.spaces || {});
    if (kind === 'spaces') {
      const ids = vars.ids || Object.keys(spaces);
      return ok({ data: { spaces: ids.filter(id => spaces[id]).map(id => ({ id, name: spaces[id] })) } });
    }
    if (kind === 'proposals') {
      const all = (st.world.proposals || defaultProposals(clock.now)).concat(st.world.extra || []);
      const sp = vars.sp, since = vars.since;
      const list = all.filter(p => (!sp || sp.includes(p.space)) && (since == null || p.end > since))
        .sort((a, b) => b.end - a.end)
        .map(p => Object.assign({}, p, { body: BODY, link: p.link === undefined ? 'https://snapshot.box/#/s:' + p.space + '/proposal/' + p.id : p.link, space: { id: p.space, name: spaces[p.space] || p.space } }));
      return ok({ data: { proposals: list } });
    }
    return ok({ data: {} });
  };
  fn.st = st;
  return fn;
}

module.exports = { snapshotFetch, defaultProposals, SNAP_BODY: BODY, SNAP_SPACES: SPACES };
