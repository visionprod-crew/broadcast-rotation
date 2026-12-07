// SLS 방송팀 관리 시스템 — 관리용 서버 (Vercel Serverless Function)
// 비밀번호 초기화, 예전에 지운 계정(로그인만 남은 아이디) 정리.
// 필요: Vercel 환경 변수 FIREBASE_SERVICE_ACCOUNT = Firebase 서비스 계정 키(JSON) 전체
// 외부 패키지 없이 Node 기본 crypto로 서비스 계정 토큰을 만들어 Google REST API를 씁니다.
const crypto = require('crypto');
const PROJECT = process.env.FIREBASE_PROJECT || 'broadcast-rotation-5f7bb';
const OWNER_EMAIL = process.env.OWNER_EMAIL || 'admin@vfc-rotation.app';
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const IT = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}`;
const b64u = b => Buffer.from(b).toString('base64url');
const decodeJwt = t => { try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()); } catch { return null; } };
const LEAD = ['pastor', 'leader'];
const grantable = r => r === 'pastor' ? ['pastor', 'leader', 'subleader', 'member'] : ['leader', 'subleader', 'member'];
const localToId = l => l.startsWith('k-') ? l.slice(2).split('-').map(x => String.fromCodePoint(parseInt(x, 36))).join('') : l;

// Firestore 문서 값 풀기
const val = v => v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, val(x)]))
  : v.arrayValue ? (v.arrayValue.values || []).map(val) : v.stringValue ?? v.integerValue ?? v.booleanValue ?? v.nullValue ?? null;
const fields = j => Object.fromEntries(Object.entries(j.fields || {}).map(([k, v]) => [k, val(v)]));
async function fsGet(path, token) {
  const r = await fetch(`${FS}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return { ok: false, status: r.status };
  return { ok: true, data: fields(await r.json()) };
}

// 서비스 계정 → 구글 접근 토큰
let cached = null;
async function adminToken() {
  if (cached && cached.exp > Date.now() + 60000) return cached.token;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw Object.assign(new Error('관리용 키(FIREBASE_SERVICE_ACCOUNT)가 아직 등록되지 않았어요'), { status: 503 });
  let sa; try { sa = JSON.parse(raw); } catch { throw Object.assign(new Error('관리용 키 형식이 올바르지 않아요 (JSON 전체를 붙여넣어 주세요)'), { status: 500 }); }
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore', aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${b64u(sig)}` }) });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error('관리용 키로 인증하지 못했어요: ' + (j.error_description || j.error || r.status)), { status: 500 });
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cached.token;
}
async function gapi(url, token, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error?.message || `요청 실패 (${r.status})`), { status: 502 });
  return j;
}
// 로그인만 남고 계정 문서(users)가 없는 아이디
async function orphans(tok) {
  const auth = [];
  let page = '';
  do { const j = await gapi(`${IT}/accounts:batchGet?maxResults=1000${page ? `&nextPageToken=${page}` : ''}`, tok); auth.push(...(j.users || [])); page = j.nextPageToken || ''; } while (page);
  const have = new Set(); page = '';
  do { const j = await gapi(`${FS}/users?pageSize=300&mask.fieldPaths=loginId${page ? `&pageToken=${page}` : ''}`, tok); (j.documents || []).forEach(d => have.add(d.name.split('/').pop())); page = j.nextPageToken || ''; } while (page);
  return auth.filter(u => !have.has(u.localId) && u.email !== OWNER_EMAIL)
    .map(u => ({ uid: u.localId, loginId: localToId(String(u.email || '').split('@')[0]), createdAt: Number(u.createdAt) || null, lastLoginAt: Number(u.lastLoginAt) || null }));
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') return res.status(200).json({ ok: true, service: 'sls-admin', key: !!process.env.FIREBASE_SERVICE_ACCOUNT });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  try {
    // 부른 사람 확인: 그 사람의 로그인 토큰으로 Firestore를 읽어서 확인 (위조 토큰은 Firestore가 거부)
    const idToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const claims = decodeJwt(idToken);
    if (!claims || claims.aud !== PROJECT || !claims.user_id) return res.status(401).json({ error: '로그인이 필요해요' });
    const me = await fsGet(`users/${claims.user_id}`, idToken);
    if (!me.ok) return res.status(403).json({ error: `권한 확인 실패 (${me.status})` });
    const isOwner = claims.email === OWNER_EMAIL || me.data.role === 'owner' || me.data.admin === true;
    const { action } = req.body || {};

    if (action === 'resetPassword') {
      const { uid, password } = req.body;
      if (!uid || typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: '비밀번호는 6자 이상이어야 해요' });
      if (uid === claims.user_id) return res.status(400).json({ error: '내 비밀번호는 설정의 비밀번호 변경을 써주세요' });
      const tok = await adminToken();
      const t = await fsGet(`users/${uid}`, tok);
      if (!t.ok) return res.status(404).json({ error: '계정을 찾지 못했어요' });
      if (t.data.role === 'owner' || (t.data.admin === true && !isOwner)) return res.status(403).json({ error: '이 계정은 바꿀 수 없어요' });
      if (!isOwner) {
        // 교역자·팀장: 같은 팀이고, 그 팀에서 줄 수 있는 역할인 사람만
        const mine = me.data.teams || {}, theirs = t.data.teams || {};
        const ok = Object.entries(theirs).some(([tid, r]) => LEAD.includes(mine[tid]) && grantable(mine[tid]).includes(r));
        if (!ok) return res.status(403).json({ error: '같은 팀의 팀원만 초기화할 수 있어요' });
      }
      await gapi(`${IT}/accounts:update`, tok, { method: 'POST', body: JSON.stringify({ localId: uid, password }) });
      return res.status(200).json({ ok: true });
    }
    if (!isOwner) return res.status(403).json({ error: '메인·전체 관리자만 할 수 있어요' });
    if (action === 'orphans') return res.status(200).json({ ok: true, list: await orphans(await adminToken()) });
    if (action === 'deleteOrphans') {
      const want = new Set(Array.isArray(req.body.uids) ? req.body.uids : []);
      const tok = await adminToken();
      const list = (await orphans(tok)).filter(o => want.has(o.uid));   // 지금도 계정 문서가 없는 것만
      if (list.length) await gapi(`${IT}/accounts:batchDelete`, tok, { method: 'POST', body: JSON.stringify({ localIds: list.map(o => o.uid), force: true }) });
      return res.status(200).json({ ok: true, deleted: list.map(o => o.loginId) });
    }
    return res.status(400).json({ error: '알 수 없는 요청' });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || String(e) }); }
};
