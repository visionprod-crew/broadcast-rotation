/* SLS 방송팀 관리 시스템 — app.js
 * 저장소: 로컬 모드(localStorage) 또는 Firebase 모드(로그인 + Firestore 실시간 공유)
 */
const CFG = window.APP_CONFIG || {};
const OWNER_ID = (CFG.ownerId || 'admin').toLowerCase();
const DOMAIN = CFG.loginDomain || 'vfc-rotation.app';
// 아이디: 한글·영문·숫자 2~20자. Firebase 로그인용 이메일은 한글을 코드값으로 바꿔서 만듦
const ID_RE = /^[a-z0-9._\-가-힣]{2,20}$/;
const ID_MSG = '아이디는 한글·영문·숫자 2~20자로 입력해 주세요 (띄어쓰기 없이)';
const normId = v => String(v || '').trim().replace(/\s+/g, '').toLowerCase();
const idToLocal = id => /^[a-z0-9._-]+$/.test(id) ? id : 'k-' + [...id].map(c => c.codePointAt(0).toString(36)).join('-');
const localToId = l => l.startsWith('k-') ? l.slice(2).split('-').map(x => String.fromCodePoint(parseInt(x, 36))).join('') : l;

/* ───────── 포지션 정의 (시트 구조 그대로) ───────── */
const SLOTS = [
  { k: 'pd',    cam: 'PD',      pos: '',         tag: 'PD'  },
  { k: 'main1', cam: 'Cam1',    pos: 'Main1',    tag: '메인' },
  { k: 'main2', cam: 'Cam2',    pos: 'Main2',    tag: '메인', optional: true },
  { k: 'cam3',  cam: 'Cam3',    pos: 'L-Moving', tag: '3C'  },
  { k: 'cam4',  cam: 'Cam4',    pos: 'R-Moving', tag: '4C'  },
  { k: 'ptz',   cam: 'Cam5, 6', pos: 'PTZ',      tag: 'PTZ' },
  { k: 'jib',   cam: 'Cam7',    pos: 'Jib',      tag: 'Jib' },
  { k: 'text',  cam: 'Text',    pos: '',         tag: '자막' },
];
const MULTI = [{ k: 'spare', label: '예비/휴가' }, { k: 'absent', label: '불참' }];
const ROLE_TAGS = ['PD', '메인', '3C', '4C', 'PTZ', 'Jib', '자막'];
const MEMBER_TYPES = ['팀원', '사역자'];
const ROLES = { owner: '메인 관리자', pastor: '교역자', leader: '팀장', subleader: '부팀장', member: '팀원' };
// 명단의 직책(title) — 계정 역할과 같은 값. 예전 데이터는 비고(note)에서 짐작
const TITLE_WORD = /^(팀장|부팀장|교역자|강도사|전도사|목사)$/;
const titleOf = m => m.title !== undefined ? m.title : /부팀장/.test(m.note || '') ? 'subleader' : /팀장/.test(m.note || '') ? 'leader' : /강도사|전도사|목사|교역자/.test(m.note || '') || m.type === '사역자' ? 'pastor' : '';
const ROLE_ORDER = ['owner', 'pastor', 'leader', 'subleader', 'member'];
const ROLE_OPTS = ['pastor', 'leader', 'subleader', 'member'];
const can = {
  editRotation: () => ['owner', 'pastor', 'leader', 'subleader'].includes(store.user?.role),
  editMembers:  () => ['owner', 'pastor', 'leader'].includes(store.user?.role),
  owner:        () => store.user?.role === 'owner',
  manageUsers:  () => ['owner', 'pastor', 'leader'].includes(store.user?.role),
};
// 내가 만들거나 바꿀 수 있는 역할 (팀장은 교역자 역할은 줄 수 없음)
const roleOpts = () => store.user?.role === 'leader' ? ['leader', 'subleader', 'member'] : ROLE_OPTS;
const canManage = u => can.manageUsers() && u.uid !== store.user?.uid && roleOpts().includes(u.role);
const DEFAULT_SETTINGS = { teamName: '3시예배 방송팀', cardTitle: '3시 방송팀 포지션', footer: '' };

/* ───────── 유틸 ───────── */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayISO = () => toISO(new Date());
const dotDate = s => s.replaceAll('-', '.');
const dow = s => DOW[parseISO(s).getDay()];
const ymOf = s => s.slice(0, 7);
// 팀 예배 요일 (0=일 … 5=금). 설정이 없으면 팀 이름으로 짐작 (금요철야 → 금요일)
function serviceDow() { return serviceDowOf(store?.data?.settings); }
function serviceDowOf(st = {}) {
  st ||= {};
  if (Number.isInteger(st.serviceDow)) return st.serviceDow;
  const n = st.teamName || '';
  return /금요/.test(n) ? 5 : /토요/.test(n) ? 6 : /수요/.test(n) ? 3 : 0;
}
const svcDayName = () => DOW[serviceDow()] + '요일';
// 이름은 예전 그대로지만, 팀 예배 요일 기준으로 그 달 날짜들을 돌려줌
function sundaysOf(ym) {
  const [y, m] = ym.split('-').map(Number); const out = [], w = serviceDow();
  const d = new Date(y, m - 1, 1); while (d.getDay() !== w) d.setDate(d.getDate() + 1);
  while (d.getMonth() === m - 1) { out.push(toISO(d)); d.setDate(d.getDate() + 7); }
  return out;
}
function shiftYM(ym, n) { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function upcomingSunday() { const d = new Date(); d.setDate(d.getDate() + ((serviceDow() - d.getDay() + 7) % 7)); return toISO(d); }
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clone = o => JSON.parse(JSON.stringify(o));
function fmtPhone(v) {
  const d = String(v || '').replace(/\D/g, '').slice(0, 11);
  if (d.length < 4) return d;
  if (d.length < 8) return d.replace(/(\d{3})(\d+)/, '$1-$2');
  return d.replace(/(\d{3})(\d{3,4})(\d{4})/, '$1-$2-$3');
}
async function sha(s) {
  if (window.crypto?.subtle) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return 'x' + h;
}
function lsGet(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('브라우저 저장 공간에 저장하지 못했어요'); } }
function lsDel(k) { try { localStorage.removeItem(k); } catch {} }

function seedData() {
  const s = window.SEED || { members: [], rotations: [] };
  const data = { members: {}, rotations: {}, settings: { ...DEFAULT_SETTINGS } };
  s.members.forEach(m => data.members[m.id] = clone(m));
  s.rotations.forEach(r => data.rotations[r.date] = clone(r));
  return data;
}
function emptyRotation(date) {
  const r = { date, memo: '', spare: [], absent: [] };
  SLOTS.forEach(s => r[s.k] = null); return r;
}
function normalizeImport(obj) {
  if (!obj || !Array.isArray(obj.members) || !Array.isArray(obj.rotations)) throw new Error('로테이션 백업 파일이 아니에요');
  // 파일에 팀 설정이 없으면 지금 팀 설정(팀 이름 등)을 그대로 둠
  const data = { members: {}, rotations: {}, settings: { ...DEFAULT_SETTINGS, ...(store?.data?.settings || {}), ...(obj.settings || {}) } };
  obj.members.forEach(m => { if (m.id && m.name) data.members[m.id] = { roles: [], type: '팀원', active: true, age: '', phone: '', note: '', ...m }; });
  obj.rotations.forEach(r => { if (r.date) data.rotations[r.date] = { ...emptyRotation(r.date), ...r }; });
  return data;
}

/* ───────── 로컬 저장소 ───────── */
const LS_DATA = 'vfc-rotation:data:v1', LS_USERS = 'vfc-rotation:users:v1', LS_SESSION = 'vfc-rotation:session', LS_UI = 'vfc-rotation:ui';
const LS_TEAMS = 'vfc-rotation:teams';
const MAIN_TEAM = 'main';   // 기존 3시예배 방송팀 (기존 데이터 위치 그대로)
// 계정의 팀별 역할 { 팀id: 역할 } — 예전 형식(role + teamId)도 읽어줌
const teamsOf = d => d?.teams || (d?.role && d.role !== 'owner' ? { [d.teamId || MAIN_TEAM]: d.role } : {});
const memberIdsOf = d => d?.memberIds || (d?.memberId ? { [d.teamId || MAIN_TEAM]: d.memberId } : {});
const topRole = teams => ROLE_ORDER.find(r => Object.values(teams).includes(r)) || 'member';
const EMPTY_TEAM = () => ({ members: {}, rotations: {}, settings: { ...DEFAULT_SETTINGS }, acks: {} });
class LocalStore {
  mode = 'local'; listeners = new Set(); user = null; ready = true; teamId = null; teams = []; data = EMPTY_TEAM();
  _key(t = this.teamId) { return t === MAIN_TEAM ? LS_DATA : `${LS_DATA}:${t}`; }
  _load() {
    if (!this.teamId) { this.data = EMPTY_TEAM(); return; }
    let d = lsGet(this._key(), null);
    if (!d) { d = this.teamId === MAIN_TEAM ? seedData() : EMPTY_TEAM(); lsSet(this._key(), d); }
    d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
    this.data = d;
  }
  _emit() { this.listeners.forEach(f => f()); }
  _allTeams() { return lsGet(LS_TEAMS, null) || [{ id: MAIN_TEAM, name: lsGet(LS_DATA, null)?.settings?.teamName || DEFAULT_SETTINGS.teamName }]; }
  _mkUser(u) {
    const owner = u.role === 'owner' || u.admin === true, teams = owner ? {} : teamsOf(u);
    return { uid: u.uid, loginId: u.loginId, name: u.name, owner, teams, memberIds: memberIdsOf(u), role: owner ? 'owner' : topRole(teams), memberId: null };
  }
  async init() {
    this.users = lsGet(LS_USERS, []);
    const s = lsGet(LS_SESSION, null), u = this.users.find(x => x.uid === s);
    if (u) try { this._afterLogin(u); } catch { }
  }
  _afterLogin(u) {
    this.user = this._mkUser(u);
    const all = this._allTeams();
    this.teams = this.user.owner ? all : all.filter(t => this.user.teams[t.id]);
    if (!this.user.owner && !this.teams.length) { this.user = null; lsDel(LS_SESSION); throw new Error('배정된 팀이 없는 계정이에요. 메인 관리자에게 문의해 주세요.'); }
    this.teamId = null;
    if (!this.user.owner && this.teams.length === 1) this.enterTeam(this.teams[0].id, true);
    else this._load();
  }
  enterTeam(t, quiet) {
    this.teamId = t;
    if (this.user) { this.user.role = this.user.owner ? 'owner' : this.user.teams[t]; this.user.memberId = this.user.memberIds[t] || null; }
    this._load(); if (!quiet) this._emit();
  }
  leaveTeam() { this.teamId = null; if (this.user && !this.user.owner) this.user.role = topRole(this.user.teams); this._load(); this._emit(); }
  async createTeam(name) {
    const id = uid('t_'), all = this._allTeams(); all.push({ id, name }); lsSet(LS_TEAMS, all); this.teams = all;
    lsSet(this._key(id), { ...EMPTY_TEAM(), settings: { ...DEFAULT_SETTINGS, teamName: name } });
    this._emit(); return id;
  }
  async renameTeam(t, name) {
    const all = this._allTeams(), x = all.find(y => y.id === t); if (x) x.name = name; lsSet(LS_TEAMS, all); this.teams = this.user?.owner ? all : this.teams.map(y => y.id === t ? { ...y, name } : y);
    const d = lsGet(this._key(t), null); if (d) { d.settings = { ...(d.settings || {}), teamName: name }; lsSet(this._key(t), d); }
    if (t === this.teamId) this.data.settings.teamName = name;
    this._emit();
  }
  async ensureHistory() {}
  // 전체 분석용: 팀 하나의 명단·최근 3개월 로테이션·설정·알림 확인 (한 번 읽기)
  async loadTeamSnapshot(t) {
    const d = lsGet(this._key(t), null) || (t === MAIN_TEAM ? seedData() : EMPTY_TEAM()), since = addDays(todayISO(), -92);
    return { members: d.members || {}, rotations: Object.fromEntries(Object.entries(d.rotations || {}).filter(([k]) => k >= since)), settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) }, acks: d.acks || {} };
  }
  needsOwnerSetup() { return !this.users.some(u => u.role === 'owner'); }
  _persistUsers() { lsSet(LS_USERS, this.users); }
  async createOwner(loginId, pw, name) {
    if (!this.needsOwnerSetup()) throw new Error('이미 관리자 계정이 있어요');
    const u = { uid: uid('u_'), loginId, name, role: 'owner', hash: await sha(loginId + ':' + pw), createdAt: Date.now() };
    this.users.push(u); this._persistUsers(); lsSet(LS_SESSION, u.uid); this._afterLogin(u);
  }
  async login(loginId, pw) {
    const u = this.users.find(x => x.loginId === loginId);
    if (!u || u.hash !== await sha(loginId + ':' + pw)) throw new Error('아이디 또는 비밀번호가 맞지 않아요');
    lsSet(LS_SESSION, u.uid); this._afterLogin(u);
  }
  async logout() { this.user = null; this.teamId = null; lsDel(LS_SESSION); }
  _pub(u) { const { hash, ...x } = u; return { ...x, teams: u.role === 'owner' ? {} : teamsOf(u), memberIds: memberIdsOf(u) }; }
  async listAllUsers() { return this.users.map(u => this._pub(u)); }
  async listUsers() { return (await this.listAllUsers()).filter(u => u.teams[this.teamId]).map(u => ({ ...u, role: u.teams[this.teamId] })); }
  // teams: { 팀id: 역할 } — 같은 아이디가 이미 있으면 그 계정에 팀만 추가
  async createUser({ loginId, pw, name, teams, memberIds = {}, admin = false }) {
    const ex = this.users.find(u => u.loginId === loginId);
    if (ex) {
      if (ex.role === 'owner') throw new Error('이미 사용 중인 아이디예요');
      ex.teams = { ...teamsOf(ex), ...teams }; ex.memberIds = { ...memberIdsOf(ex), ...memberIds }; delete ex.role; delete ex.teamId; delete ex.memberId;
      this._persistUsers(); return 'added';
    }
    this.users.push({ uid: uid('u_'), loginId, name, teams, memberIds, ...(admin ? { admin: true } : {}), hash: await sha(loginId + ':' + pw), createdAt: Date.now() });
    this._persistUsers(); return 'created';
  }
  async setUserTeams(id, teams, admin) {
    const u = this.users.find(x => x.uid === id); if (!u) return;
    u.teams = teams; if (admin !== undefined) u.admin = !!admin; u.memberIds = Object.fromEntries(Object.entries(memberIdsOf(u)).filter(([t]) => teams[t])); delete u.role; delete u.teamId; delete u.memberId;
    this._persistUsers();
  }
  async setTeamRole(id, t, role) {
    const u = this.users.find(x => x.uid === id); if (!u) return;
    const tm = { ...teamsOf(u) }; if (role) tm[t] = role; else delete tm[t];
    await this.setUserTeams(id, tm);
  }
  async deleteUser(id) { this.users = this.users.filter(u => u.uid !== id); this._persistUsers(); }
  async renameUser(id, name) { const u = this.users.find(x => x.uid === id); if (u) { u.name = name; this._persistUsers(); } }
  // 다른 팀 명단 직접 수정 (전체 관리)
  _teamData(t) { return t === this.teamId ? this.data : (lsGet(this._key(t), null) || (t === MAIN_TEAM ? seedData() : EMPTY_TEAM())); }
  _teamSave(t, d) { if (t === this.teamId) { this.data = d; this._save(); } else lsSet(this._key(t), d); }
  async saveMemberIn(t, m) { const d = this._teamData(t); d.members = { ...(d.members || {}), [m.id]: clone(m) }; this._teamSave(t, d); }
  async deleteMemberIn(t, id) {
    const d = this._teamData(t), m = d.members?.[id]; if (!m) return;
    const tag = FORMER + m.name;
    Object.values(d.rotations || {}).forEach(r => { SLOTS.forEach(x => { if (r[x.k] === id) r[x.k] = tag; }); ['spare', 'absent'].forEach(k => { if (r[k]) r[k] = r[k].map(v => v === id ? tag : v); }); });
    delete d.members[id]; this._teamSave(t, d);
  }
  async resetPassword(id, pw) { const u = this.users.find(x => x.uid === id); u.hash = await sha(u.loginId + ':' + pw); this._persistUsers(); }
  async changePassword(oldPw, newPw) {
    const u = this.users.find(x => x.uid === this.user.uid);
    if (u.hash !== await sha(u.loginId + ':' + oldPw)) throw new Error('현재 비밀번호가 맞지 않아요');
    u.hash = await sha(u.loginId + ':' + newPw); this._persistUsers();
  }
  subscribe(f) { this.listeners.add(f); }
  _save() { lsSet(this._key(), this.data); this.listeners.forEach(f => f()); }
  async saveRotation(r) { this.data.rotations[r.date] = clone(r); this._save(); }
  async deleteRotation(date) { delete this.data.rotations[date]; this._save(); }
  async saveMember(m) { this.data.members[m.id] = clone(m); this._save(); }
  async setMemberTitle(t, mid, title) {
    if (t === this.teamId) { const m = this.data.members[mid]; if (m) { m.title = title; this._save(); } return; }
    const d = lsGet(this._key(t), null); if (d?.members?.[mid]) { d.members[mid].title = title; lsSet(this._key(t), d); }
  }
  async deleteMember(id) { delete this.data.members[id]; this._save(); }
  async saveSettings(s) { this.data.settings = { ...this.data.settings, ...s }; this._save(); }
  async setSelfAbsent(date, memberId, on) {
    const r = this.data.rotations[date]; if (!r) throw new Error('해당 날짜가 없어요');
    const a = new Set(r.absent || []); on ? a.add(memberId) : a.delete(memberId);
    r.absent = [...a]; r.absentEdit = { memberId, uid: this.user.uid, on, at: Date.now() };
    r.selfAbsent ||= {}; if (on) r.selfAbsent[memberId] = Date.now(); else delete r.selfAbsent[memberId];
    this._save();
  }
  async saveAck(date, memberId) { (this.data.acks ||= {})[`${date}_${memberId}`] = { date, memberId, uid: this.user.uid, at: Date.now() }; this._save(); }
  async replaceAll(d) { this.data = { ...clone(d), acks: this.data.acks || {} }; this._save(); }
}

/* ───────── Firebase 저장소 (로그인 + 실시간 공유) ───────── */
class FirebaseStore {
  mode = 'cloud'; listeners = new Set(); user = null; unsubs = []; teamUnsubs = []; ready = false; teamId = null; teams = [];
  data = EMPTY_TEAM();
  email(id) { return `${idToLocal(id)}@${DOMAIN}`; }
  // 기존 팀(main)은 최상위 컬렉션 그대로, 새 팀은 teams/{팀}/... 아래에 저장
  _seg(name, t = this.teamId) { return t === MAIN_TEAM ? [name] : ['teams', t, name]; }
  col(name, t) { return this.F.collection(this.db, ...this._seg(name, t)); }
  ref(name, id, t) { return this.F.doc(this.db, ...this._seg(name, t), id); }
  // 실시간으로는 최근 6개월 + 앞으로의 로테이션만 받고, 그 이전은 필요할 때 한 번만 불러옴 (무료 읽기 한도 절약)
  get cutoff() { return addDays(todayISO(), -183); }
  async init() {
    const v = '10.12.5', base = `https://www.gstatic.com/firebasejs/${v}/`;
    const [appM, A, F] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
    Object.assign(this, { appM, A, F });
    this.app = appM.initializeApp(CFG.firebase);
    this.auth = A.getAuth(this.app);
    try { this.db = F.initializeFirestore(this.app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
    catch { this.db = F.getFirestore(this.app); }
    await new Promise(res => {
      let first = true;
      A.onAuthStateChanged(this.auth, async u => {
        try { await this._setUser(u); } catch (e) { this.authError = e.message; await A.signOut(this.auth); }
        if (first) { first = false; res(); } else rerender();
      });
    });
  }
  _stopTeam() { this.teamUnsubs.forEach(f => f()); this.teamUnsubs = []; }
  async _setUser(u) {
    this._stopTeam(); this.unsubs.forEach(f => f()); this.unsubs = []; this.ready = false; this.teamId = null; this.teams = []; this.data = EMPTY_TEAM();
    if (!u) { this.user = null; return; }
    const { F, db } = this;
    let loginId = localToId(u.email.split('@')[0]);
    const ref = F.doc(db, 'users', u.uid);
    let snap = null; try { snap = await F.getDoc(ref); } catch {}
    const d = snap?.exists() ? snap.data() : null, owner = loginId === OWNER_ID || d?.admin === true;   // admin: 메인 관리자와 같은 권한
    if (!owner && !d) throw new Error('등록되지 않았거나 삭제된 계정이에요. 메인 관리자에게 문의해 주세요.');
    const name = d?.name || '메인 관리자';
    if (d?.loginId) loginId = d.loginId;
    if (owner && !d) await F.setDoc(ref, { loginId, name, role: 'owner', createdAt: Date.now() });
    const teams = owner ? {} : teamsOf(d);
    if (!owner && !Object.keys(teams).length) throw new Error('배정된 팀이 없는 계정이에요. 메인 관리자에게 문의해 주세요.');
    this.user = { uid: u.uid, loginId, name, owner, teams, memberIds: memberIdsOf(d), role: owner ? 'owner' : topRole(teams), memberId: null };
    if (owner) await this._ownerSetup();
    else this._watchMe(ref);
    if (!owner) {
      // 내가 속한 팀 이름
      const ts = await Promise.all(Object.keys(teams).map(async t => { try { const x = await F.getDoc(F.doc(db, 'teams', t)); return { id: t, ...(x.data() || {}) }; } catch { return { id: t }; } }));
      this.teams = ts.map(t => ({ ...t, name: t.name || (t.id === MAIN_TEAM ? DEFAULT_SETTINGS.teamName : '팀') })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (this.teams.length === 1) this.enterTeam(this.teams[0].id, true);
    }
  }
  // 관리자가 역할·팀을 바꾸면 다시 로그인하지 않아도 바로 반영
  _watchMe(ref) {
    let first = true;
    this.unsubs.push(this.F.onSnapshot(ref, async snap => {
      if (first) { first = false; return; }
      const d = snap.data(); if (!d || !this.user) return;
      if (d.admin === true) { location.reload(); return; }
      const teams = teamsOf(d), old = this.user.teams;
      this.user.teams = teams; this.user.memberIds = memberIdsOf(d);
      const added = Object.keys(teams).filter(t => !this.teams.some(x => x.id === t));
      if (added.length) {
        const ts = await Promise.all(added.map(async t => { try { const x = await this.F.getDoc(this.F.doc(this.db, 'teams', t)); return { id: t, ...(x.data() || {}) }; } catch { return { id: t, name: '팀' }; } }));
        this.teams = [...this.teams, ...ts];
      }
      this.teams = this.teams.filter(t => teams[t.id]);
      if (this.teamId && !teams[this.teamId]) { toast('이 팀에서 빠졌어요'); this.teams.length ? this.leaveTeam() : location.reload(); return; }
      if (this.teamId) { this.user.role = teams[this.teamId]; this.user.memberId = this.user.memberIds[this.teamId] || null; }
      else this.user.role = topRole(teams);
      if (this.teamId && old[this.teamId] !== teams[this.teamId]) toast(`역할이 ${ROLES[teams[this.teamId]]}(으)로 바뀌었어요`);
      this._emit();
    }, e => console.warn('me', e.code)));
  }
  async _ownerSetup() {
    const { F, db } = this;
    let first = true;
    await new Promise(res => this.unsubs.push(F.onSnapshot(F.collection(db, 'teams'), s => {
      this.teams = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (first) { first = false; res(); } else this._emit();
    }, e => { console.warn('teams', e.code); if (first) { first = false; res(); } })));
    try {
      // 기존 3시예배 방송팀을 팀 목록에 등록
      if (!this.teams.some(t => t.id === MAIN_TEAM)) {
        const st = (await F.getDoc(F.doc(db, 'settings', 'main'))).data() || {};
        await F.setDoc(F.doc(db, 'teams', MAIN_TEAM), { name: st.teamName || DEFAULT_SETTINGS.teamName, createdAt: 0 });
      }
      // 예전 형식 계정(role + teamId)을 팀별 역할 형식으로 바꿈
      const us = await F.getDocs(F.collection(db, 'users')), b = F.writeBatch(db); let n = 0;
      us.forEach(x => { const v = x.data(); if (v.role !== 'owner' && !v.teams) { b.update(x.ref, { teams: teamsOf(v), memberIds: memberIdsOf(v), role: F.deleteField(), teamId: F.deleteField(), memberId: F.deleteField() }); n++; } });
      if (n) await b.commit();
    } catch (e) { console.warn('owner setup', e.code || e); }
  }
  // 전체 관리 화면: 모든 팀의 명단·최근 기록·설정·알림 확인 + 전체 계정을 실시간으로 받음
  watchAdmin(cb) {
    const key = this.teams.map(t => t.id).join(',');
    this.adminCb = cb;
    if (this.adminUnsubs?.length && this.adminKey === key) return;
    this.stopAdmin(); this.adminKey = key; this.adminUnsubs = [];
    const { F } = this, U = this.adminUnsubs, since = addDays(todayISO(), -92), obj = s => { const o = {}; s.forEach(d => o[d.id] = d.data()); return o; };
    const snap = {}, fire = () => this.adminCb?.(snap, this.adminUsersLive);
    for (const { id: t } of this.teams) {
      const S = snap[t] = { members: {}, rotations: {}, settings: { ...DEFAULT_SETTINGS }, acks: {}, _got: 0 };
      const got = () => { S._got++; fire(); };
      U.push(F.onSnapshot(this.col('members', t), x => { S.members = obj(x); got(); }, e => { S.error = e.message; fire(); }));
      U.push(F.onSnapshot(F.query(this.col('rotations', t), F.where('date', '>=', since)), x => { S.rotations = obj(x); got(); }, e => { S.error = e.message; fire(); }));
      U.push(F.onSnapshot(this.ref('settings', 'main', t), x => {
        const tn = t !== MAIN_TEAM && this.teams.find(y => y.id === t)?.name;
        S.settings = { ...DEFAULT_SETTINGS, ...(x.data() || {}), ...(tn ? { teamName: tn } : {}) }; got();
      }, e => { S.error = e.message; fire(); }));
      U.push(F.onSnapshot(F.query(this.col('acks', t), F.where('date', '>=', addDays(todayISO(), -21))), x => { S.acks = obj(x); fire(); }, () => {}));
    }
    U.push(F.onSnapshot(F.collection(this.db, 'users'), x => {
      this.adminUsersLive = x.docs.map(d => { const v = d.data(); return { uid: d.id, ...v, teams: v.role === 'owner' ? {} : teamsOf(v), memberIds: memberIdsOf(v) }; });
      fire();
    }, e => console.warn('users', e.code)));
  }
  stopAdmin() { (this.adminUnsubs || []).forEach(f => f()); this.adminUnsubs = []; this.adminKey = null; }
  enterTeam(t, quiet) {
    this.stopAdmin();
    this._stopTeam(); this.teamId = t;
    this.user.role = this.user.owner ? 'owner' : this.user.teams[t];
    this.user.memberId = this.user.memberIds[t] || null;
    this._listen(); if (!quiet) this._emit();
  }
  leaveTeam() {
    this._stopTeam(); this.teamId = null; this.data = EMPTY_TEAM(); this.ready = true;
    if (!this.user.owner) this.user.role = topRole(this.user.teams);
    this._emit();
  }
  _listen() {
    const { F } = this, U = this.teamUnsubs; let got = 0; const done = () => { if (++got >= 3) this.ready = true; this._emit(); };
    const cut = this.cutoff; this.cut = cut; this.hist = null; this.histP = null; this.ready = false;
    this.data = EMPTY_TEAM();
    U.push(F.onSnapshot(this.col('members'), s => { const o = {}; s.forEach(d => o[d.id] = d.data()); this.data.members = o; done(); }, e => this._err(e)));
    U.push(F.onSnapshot(F.query(this.col('rotations'), F.where('date', '>=', cut)), s => {
      const o = { ...(this.hist || {}) }; s.forEach(d => o[d.id] = d.data()); this.data.rotations = o; done();
    }, e => this._err(e)));
    // 새 팀의 이름은 팀 목록(teams) 이름이 기준 — 설정 문서의 이름이 틀어져도 바르게 보이게
    U.push(F.onSnapshot(this.ref('settings', 'main'), s => {
      const tn = this.teamId !== MAIN_TEAM && this.teams.find(x => x.id === this.teamId)?.name;
      this.data.settings = { ...DEFAULT_SETTINGS, ...(s.data() || {}), ...(tn ? { teamName: tn } : {}) };
      if (tn && s.data()?.teamName !== tn && this.user?.owner) F.setDoc(this.ref('settings', 'main'), { teamName: tn }, { merge: true }).catch(() => {});
      done();
    }, e => this._err(e)));
    // 알림 확인 기록은 최근 것만
    U.push(F.onSnapshot(F.query(this.col('acks'), F.where('date', '>=', addDays(todayISO(), -21))), s => { const o = {}; s.forEach(d => o[d.id] = d.data()); this.data.acks = o; this._emit(); }, e => console.warn('acks', e.code)));
  }
  // 6개월 이전 기록 (지난 달 보기·전체 분석·백업 때 한 번만)
  ensureHistory() {
    if (this.hist || !this.teamId) return Promise.resolve();
    return this.histP ||= (async () => {
      const { F } = this, t = this.teamId;
      const s = await F.getDocs(F.query(this.col('rotations'), F.where('date', '<', this.cut)));
      if (t !== this.teamId) return;
      const h = {}; s.forEach(d => h[d.id] = d.data()); this.hist = h;
      this.data.rotations = { ...h, ...this.data.rotations }; this._emit();
    })().catch(e => { this.histP = null; console.warn('history', e); });
  }
  async loadTeamSnapshot(t) {
    const { F } = this, since = addDays(todayISO(), -92), obj = s => { const o = {}; s.forEach(d => o[d.id] = d.data()); return o; };
    const [m, r, st, a] = await Promise.all([
      F.getDocs(this.col('members', t)),
      F.getDocs(F.query(this.col('rotations', t), F.where('date', '>=', since))),
      F.getDoc(this.ref('settings', 'main', t)),
      F.getDocs(F.query(this.col('acks', t), F.where('date', '>=', addDays(todayISO(), -21)))).catch(() => null),
    ]);
    const tn = t !== MAIN_TEAM && this.teams.find(x => x.id === t)?.name;
    return { members: obj(m), rotations: obj(r), settings: { ...DEFAULT_SETTINGS, ...(st.data() || {}), ...(tn ? { teamName: tn } : {}) }, acks: a ? obj(a) : {} };
  }
  async createTeam(name) {
    const { F, db } = this;
    const r = await F.addDoc(F.collection(db, 'teams'), { name, createdAt: Date.now() });
    await F.setDoc(F.doc(db, 'teams', r.id, 'settings', 'main'), { ...DEFAULT_SETTINGS, teamName: name });
    return r.id;
  }
  async renameTeam(t, name) {
    const { F, db } = this;
    await F.setDoc(F.doc(db, 'teams', t), { name }, { merge: true });
    await F.setDoc(this.ref('settings', 'main', t), { teamName: name }, { merge: true });
  }
  _err(e) { console.error(e); toast('데이터를 불러오지 못했어요: ' + (e.code || e.message)); }
  _emit() { this.listeners.forEach(f => f()); }
  needsOwnerSetup() { return false; }
  _authMsg(e) {
    const m = { 'auth/invalid-credential': '아이디 또는 비밀번호가 맞지 않아요', 'auth/wrong-password': '아이디 또는 비밀번호가 맞지 않아요', 'auth/user-not-found': '아이디 또는 비밀번호가 맞지 않아요', 'auth/email-already-in-use': '이미 만들어진 아이디예요', 'auth/weak-password': '비밀번호는 6자 이상이어야 해요', 'auth/too-many-requests': '시도가 너무 많아요. 잠시 후 다시 해주세요', 'auth/network-request-failed': '네트워크 연결을 확인해 주세요' };
    return new Error(m[e.code] || e.message);
  }
  async createOwner(loginId, pw) {
    if (loginId !== OWNER_ID) throw new Error(`관리자 아이디는 config.js에 지정된 "${OWNER_ID}" 이어야 해요`);
    try { await this.A.createUserWithEmailAndPassword(this.auth, this.email(loginId), pw); } catch (e) { throw this._authMsg(e); }
    await this._waitUser();
  }
  async login(loginId, pw) {
    this.authError = null;
    try { await this.A.signInWithEmailAndPassword(this.auth, this.email(loginId), pw); } catch (e) { throw this._authMsg(e); }
    await this._waitUser();
  }
  _waitUser() { return new Promise((res, rej) => { let n = 0; const t = setInterval(() => { if (this.user || this.authError || ++n > 60) { clearInterval(t); this.authError ? rej(new Error(this.authError)) : res(); } }, 100); }); }
  async logout() { await this.A.signOut(this.auth); this.user = null; }
  async listAllUsers() {
    const s = await this.F.getDocs(this.F.collection(this.db, 'users'));
    return s.docs.map(d => { const v = d.data(); return { uid: d.id, ...v, teams: v.role === 'owner' ? {} : teamsOf(v), memberIds: memberIdsOf(v) }; });
  }
  async listUsers() { return (await this.listAllUsers()).filter(u => u.teams[this.teamId]).map(u => ({ ...u, role: u.teams[this.teamId] })); }
  // teams: { 팀id: 역할 } — 같은 아이디가 이미 있으면 그 계정에 팀만 추가
  async createUser({ loginId, pw, name, teams, memberIds = {}, admin = false }) {
    const { F, db } = this, editTeam = Object.keys(teams)[0] || null;
    this.sec ||= this.appM.initializeApp(CFG.firebase, 'secondary');
    const sa = this.A.getAuth(this.sec);
    let cred;
    try { cred = await this.A.createUserWithEmailAndPassword(sa, this.email(loginId), pw); }
    catch (e) {
      if (e.code !== 'auth/email-already-in-use') throw this._authMsg(e);
      const ex = (await this.listAllUsers()).find(u => u.loginId === loginId);
      if (!ex) throw new Error(`'${loginId}'는 예전에 삭제된 계정의 아이디라 다시 쓸 수 없어요. 다른 아이디(예: ${loginId}2)로 만들어 주세요`);
      if (ex.role === 'owner') throw new Error('이미 사용 중인 아이디예요');
      await F.updateDoc(F.doc(db, 'users', ex.uid), { teams: { ...ex.teams, ...teams }, memberIds: { ...ex.memberIds, ...memberIds }, editTeam, ...(admin ? { admin: true } : {}) });
      return 'added';
    }
    await F.setDoc(F.doc(db, 'users', cred.user.uid), { loginId, name, teams, memberIds, editTeam, ...(admin ? { admin: true } : {}), createdAt: Date.now() });
    await this.A.signOut(sa);
    return 'created';
  }
  // 메인 관리자: 팀·역할 전체 지정
  async setUserTeams(id, teams, admin) {
    const { F, db } = this, x = (await F.getDoc(F.doc(db, 'users', id))).data() || {};
    const mids = Object.fromEntries(Object.entries(memberIdsOf(x)).filter(([t]) => teams[t]));
    await F.updateDoc(F.doc(db, 'users', id), { teams, memberIds: mids, ...(admin !== undefined ? { admin: !!admin } : {}) });
  }
  // 팀 안에서 역할 변경 / 팀에서 빼기(role = null)
  async setTeamRole(id, t, role) {
    const { F } = this;
    await F.updateDoc(F.doc(this.db, 'users', id), { [`teams.${t}`]: role || F.deleteField(), ...(role ? {} : { [`memberIds.${t}`]: F.deleteField() }), editTeam: t });
  }
  async deleteUser(id) { await this.F.deleteDoc(this.F.doc(this.db, 'users', id)); }
  async renameUser(id, name) { await this.F.updateDoc(this.F.doc(this.db, 'users', id), { name }); }
  // 다른 팀 명단 직접 수정 (전체 관리)
  async saveMemberIn(t, m) { await this.F.setDoc(this.ref('members', m.id, t), this._clean(m)); }
  async deleteMemberIn(t, id) {
    const { F } = this, snap = await F.getDoc(this.ref('members', id, t)), m = snap.data(); if (!m) return;
    const tag = FORMER + m.name, rs = await F.getDocs(this.col('rotations', t));
    for (const d of rs.docs) {
      const r = d.data(), up = {};
      SLOTS.forEach(x => { if (r[x.k] === id) up[x.k] = tag; });
      ['spare', 'absent'].forEach(k => { if ((r[k] || []).includes(id)) up[k] = r[k].map(v => v === id ? tag : v); });
      if (Object.keys(up).length) await F.updateDoc(d.ref, up);
    }
    await F.deleteDoc(this.ref('members', id, t));
  }
  async changePassword(oldPw, newPw) {
    const u = this.auth.currentUser;
    try {
      await this.A.reauthenticateWithCredential(u, this.A.EmailAuthProvider.credential(u.email, oldPw));
      await this.A.updatePassword(u, newPw);
    } catch (e) { throw this._authMsg(e); }
  }
  subscribe(f) { this.listeners.add(f); }
  _clean(o) { return JSON.parse(JSON.stringify(o)); }
  async saveRotation(r) { await this.F.setDoc(this.ref('rotations', r.date), this._clean(r)); }
  async deleteRotation(date) { await this.F.deleteDoc(this.ref('rotations', date)); }
  async saveMember(m) { await this.F.setDoc(this.ref('members', m.id), this._clean(m)); }
  async setMemberTitle(t, mid, title) { await this.F.setDoc(this.ref('members', mid, t), { title }, { merge: true }); }
  async deleteMember(id) { await this.F.deleteDoc(this.ref('members', id)); }
  async saveSettings(s) { await this.F.setDoc(this.ref('settings', 'main'), this._clean({ ...this.data.settings, ...s })); }
  async idToken() { return this.auth.currentUser.getIdToken(); }
  // 폰 알림 등록은 팀과 상관없이 한 곳(pushSubs)에, 팀별 명단 id는 memberIds.{팀}에 저장
  async savePushSub(id, data) { await this.F.setDoc(this.F.doc(this.db, 'pushSubs', id), this._clean(data), { merge: true }); }
  async deletePushSub(id) { try { await this.F.deleteDoc(this.F.doc(this.db, 'pushSubs', id)); } catch {} }
  async listMySubs() { const q = this.F.query(this.F.collection(this.db, 'pushSubs'), this.F.where('uid', '==', this.user.uid)); return (await this.F.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })); }
  async listPushSubs(memberIds) {
    const { F, db } = this, out = new Map(), t = this.teamId;
    const fields = [`memberIds.${t}`, ...(t === MAIN_TEAM ? ['memberId'] : [])];   // 예전 등록(memberId)은 기존 팀 것
    for (const f of fields) for (let i = 0; i < memberIds.length; i += 30) {
      (await F.getDocs(F.query(F.collection(db, 'pushSubs'), F.where(f, 'in', memberIds.slice(i, i + 30))))).forEach(d => {
        const v = d.data(); if (f === 'memberId' && v.memberIds && MAIN_TEAM in v.memberIds) return;
        out.set(d.id, { id: d.id, ...v, memberId: v.memberIds?.[t] || v.memberId });
      });
    }
    return [...out.values()];
  }
  async setSelfAbsent(date, memberId, on) {
    try {
      await this.F.updateDoc(this.ref('rotations', date), {
        absent: on ? this.F.arrayUnion(memberId) : this.F.arrayRemove(memberId),
        absentEdit: { memberId, uid: this.user.uid, on, at: Date.now() },
        [`selfAbsent.${memberId}`]: on ? Date.now() : this.F.deleteField(),
      });
    } catch (e) { throw new Error(e.code === 'permission-denied' ? '권한이 없어요. 관리자에게 보안 규칙 업데이트를 요청해주세요' : e.message); }
  }
  async saveAck(date, memberId) {
    try { await this.F.setDoc(this.ref('acks', `${date}_${memberId}`), { date, memberId, uid: this.user.uid, at: Date.now() }); }
    catch (e) { throw new Error(e.code === 'permission-denied' ? '확인 기능 권한이 아직 설정되지 않았어요 (관리자: Firebase 보안 규칙 업데이트 필요)' : e.message); }
  }
  async replaceAll(d) {
    await this.ensureHistory();
    const { F, db } = this; const ops = [];
    Object.keys(this.data.members).forEach(id => ops.push(b => b.delete(this.ref('members', id))));
    Object.keys(this.data.rotations).forEach(id => ops.push(b => b.delete(this.ref('rotations', id))));
    Object.values(d.members).forEach(m => ops.push(b => b.set(this.ref('members', m.id), this._clean(m))));
    Object.values(d.rotations).forEach(r => ops.push(b => b.set(this.ref('rotations', r.date), this._clean(r))));
    ops.push(b => b.set(this.ref('settings', 'main'), this._clean(d.settings || DEFAULT_SETTINGS)));
    for (let i = 0; i < ops.length; i += 400) { const b = F.writeBatch(db); ops.slice(i, i + 400).forEach(f => f(b)); await b.commit(); }
  }
}

if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) { this.moveTo(x + r, y); this.arcTo(x + w, y, x + w, y + h, r); this.arcTo(x + w, y + h, x, y + h, r); this.arcTo(x, y + h, x, y, r); this.arcTo(x, y, x + w, y, r); this.closePath(); };
}

/* ───────── 상태 ───────── */
let store;
const ui = Object.assign({ tab: 'month', ym: ymOf(todayISO()), monthView: 'card', weekDate: null, weekMode: 'week', memFilter: 'active', memQuery: '', showCounts: false }, lsGet(LS_UI, {}));
ui.ym = ymOf(todayISO()); ui.weekDate = null;
const saveUI = () => lsSet(LS_UI, { tab: ui.tab, monthView: ui.monthView, memFilter: ui.memFilter });

const D = () => store.data;
const member = id => D().members[id];
// 용병은 명단에 넣지 않고 'g:이름' 형태로 로테이션에 바로 저장
const GUEST = 'g:';
const isGuest = id => typeof id === 'string' && id.startsWith(GUEST);
const guestName = id => id.slice(GUEST.length);
// 화면·이미지·텍스트·CSV 어디서나 용병은 '이름(용병)'으로 표시
// 명단에서 삭제한 팀원은 지난 기록에 'n:이름'으로 남김
const FORMER = 'n:';
const nameOf = id => id ? (isGuest(id) ? `${guestName(id)}(용병)` : String(id).startsWith(FORMER) ? id.slice(FORMER.length) : (member(id)?.name || '(삭제된 팀원)')) : '';
const cardName = nameOf;
function recentGuests() {
  const seen = new Map();
  Object.values(D().rotations).sort((a, b) => b.date.localeCompare(a.date)).forEach(r => [...SLOTS.map(s => r[s.k]), ...(r.spare || []), ...(r.absent || [])].forEach(id => { if (isGuest(id) && !seen.has(id)) seen.set(id, r.date); }));
  return [...seen.keys()].slice(0, 12);
}
const membersSorted = (src = D().members) => Object.values(src).sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'ko'));
const rotationsOfMonth = ym => Object.values(D().rotations).filter(r => ymOf(r.date) === ym).sort((a, b) => a.date.localeCompare(b.date));
const allDates = () => Object.keys(D().rotations).sort();

function issues(r) {
  const where = {}; const msgs = []; const bad = new Set();
  SLOTS.forEach(s => { if (r[s.k]) (where[r[s.k]] ||= []).push(s.pos || s.cam); });
  Object.entries(where).forEach(([id, ps]) => { if (ps.length > 1) { bad.add(id); msgs.push(`${nameOf(id)} 중복 배정 (${ps.join(', ')})`); } });
  (r.absent || []).forEach(id => { if (where[id]) { bad.add(id); msgs.push(`${nameOf(id)} 불참인데 배정됨`); } });
  (r.spare || []).forEach(id => { if (where[id]) msgs.push(`${nameOf(id)} 예비/휴가와 포지션에 동시에 있음`); });
  return { msgs, bad, where };
}
function countsFor(rots) {
  const c = {};
  rots.forEach(r => {
    SLOTS.forEach(s => { const id = r[s.k]; if (id) (c[id] ||= { n: 0, ab: 0 }).n++; });
    (r.absent || []).forEach(id => (c[id] ||= { n: 0, ab: 0 }).ab++);
  });
  return c;
}

/* ───────── 내 계정 ↔ 명단 연결, 포지션 알림 ───────── */
function myMemberId() {
  const u = store.user; if (!u) return null;
  if (u.memberId && member(u.memberId)) return u.memberId;
  const ms = Object.values(D().members);
  return (ms.find(m => m.name === u.name) || ms.find(m => m.name.replace(/\s.*$/, '') === u.name.replace(/\s.*$/, '')))?.id || null;
}
function memberIdByName(name) {
  const ms = Object.values(D().members), n = String(name || '').trim();
  return (ms.find(m => m.name === n) || ms.find(m => m.name.replace(/\s.*$/, '') === n.replace(/\s.*$/, '')))?.id || null;
}
function positionsOf(r, id) { return SLOTS.filter(s => r[s.k] === id).map(s => s.pos ? `${s.cam} · ${s.pos}` : s.cam); }
function ackOf(r, id) { const a = D().acks?.[`${r.date}_${id}`]; return a && (!r.notifiedAt || a.at >= r.notifiedAt) ? a : null; }
function notifyTargets(r, withSpare) {
  const ids = []; SLOTS.forEach(s => { const id = r[s.k]; if (id && member(id) && !ids.includes(id)) ids.push(id); });
  if (withSpare) (r.spare || []).forEach(id => { if (member(id) && !ids.includes(id)) ids.push(id); });
  return ids;
}
const fmtTime = t => { const d = new Date(t); return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function smsHref(nums, body) {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const b = encodeURIComponent(body);
  return ios ? `sms:/open?addresses=${nums.join(',')}&body=${b}` : `sms:${nums.join(',')}?body=${b}`;
}
function noticeText(r) { return `📣 포지션 알림 [담당리더 : ${store.user?.name || ''}]\n${weekText(r)}\n\n앱에서 내 포지션을 확인하고 '확인했어요'를 눌러주세요 👉 ${location.origin + location.pathname}`; }
function myBannerHTML() {
  return pushBannerHTML() + myNextHTML();
}
function myNextHTML() {
  const me = myMemberId(); if (!me) return '';
  const today = todayISO();
  const r = Object.values(D().rotations).filter(x => x.date >= today && (positionsOf(x, me).length || (x.spare || []).includes(me))).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!r) return '';
  const ps = positionsOf(r, me), ack = ackOf(r, me);
  return `<div class="mybanner card">
    <div class="grow"><div class="small muted" style="font-weight:700">${r.notifiedAt ? `📣 포지션 알림${r.notifiedBy ? ` [담당리더 : ${esc(r.notifiedBy)}]` : ''}` : '내 다음 일정'} · ${dotDate(r.date).slice(5)}(${dow(r.date)})</div>
      <div class="mb-pos">${ps.length ? ps.map(esc).join(', ') : '예비/휴가'}</div></div>
    ${ack ? `<span class="chip spare">✓ 확인함</span>` : r.notifiedAt ? `<button class="btn sm primary" data-act="ack" data-v="${r.date}">확인했어요</button>` : ''}
  </div>`;
}
/* ── 웹 푸시 (아이폰: 홈 화면 앱, 갤럭시: 크롬) ── */
const PUSH = {
  configured: () => store.mode === 'cloud' && !!CFG.vapidPublicKey && !!CFG.pushApi,
  supported: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  isIOS: () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1),
  standalone: () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  state() {
    if (!this.configured()) return 'off';
    if (!this.supported()) return this.isIOS() && !this.standalone() ? 'ios-home' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return lsGet('vfc-rotation:pushOn', false) && Notification.permission === 'granted' ? 'on' : 'ready';
  },
};
let swReg = null;
async function getSW() {
  if (swReg) return swReg;
  swReg = await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; return swReg;
}
async function subId(endpoint) { return (await sha(endpoint)).slice(0, 32); }
async function enablePush() {
  try {
    const st = PUSH.state();
    if (st === 'ios-home') return openIosGuide();
    if (st === 'unsupported') return toast('이 브라우저는 푸시 알림을 지원하지 않아요');
    if (st === 'denied') return toast('알림이 차단돼 있어요. 휴대폰 설정에서 이 앱 알림을 허용해 주세요');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('알림을 허용해야 받을 수 있어요');
    const reg = await getSW();
    const key = Uint8Array.from(atob(CFG.vapidPublicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    await store.savePushSub(await subId(j.endpoint), { uid: store.user.uid, ...(store.teamId ? { memberIds: { [store.teamId]: myMemberId() } } : {}), name: store.user.name, endpoint: j.endpoint, keys: j.keys, device: PUSH.isIOS() ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' : 'PC', at: Date.now() });
    lsSet('vfc-rotation:pushOn', true); toast('이 기기에서 알림을 받아요 🔔'); rerender();
  } catch (e) { console.error(e); toast('알림 켜기 실패: ' + (e.message || e)); }
}
// 여러 팀을 섬기는 경우: 팀에 들어갈 때 그 팀 명단의 내 id를 알림 등록에 추가
const pushSynced = new Set();
async function syncPushTeam() {
  const t = store.teamId, me = myMemberId();
  if (store.mode !== 'cloud' || !t || !me || pushSynced.has(t) || !lsGet('vfc-rotation:pushOn', false) || PUSH.state() !== 'on') return;
  pushSynced.add(t);
  try {
    const sub = await (await getSW()).pushManager.getSubscription(); if (!sub) return;
    const j = sub.toJSON();
    await store.savePushSub(await subId(j.endpoint), { uid: store.user.uid, name: store.user.name, endpoint: j.endpoint, keys: j.keys, memberIds: { [t]: me } });
  } catch (e) { console.warn('push sync', e); }
}
async function disablePush() {
  try {
    const reg = await getSW(), sub = await reg.pushManager.getSubscription();
    if (sub) { await store.deletePushSub(await subId(sub.endpoint)); await sub.unsubscribe(); }
  } catch {}
  lsSet('vfc-rotation:pushOn', false); toast('이 기기 알림을 껐어요'); rerender();
}
function openIosGuide() {
  openSheet({ title: '아이폰에서 알림 받기', body: `<ol style="margin:0;padding-left:20px;line-height:1.9;font-size:15px">
    <li>사파리 아래쪽 <b>공유 버튼</b>(□↑)을 눌러요</li><li><b>홈 화면에 추가</b>를 눌러요</li>
    <li>홈 화면에 생긴 <b>SLS 방송팀</b> 아이콘으로 앱을 열어요</li><li>로그인 후 <b>알림 켜기</b>를 누르고 <b>허용</b>을 눌러요</li></ol>
    <p class="muted small" style="margin-top:12px">iOS 16.4 이상에서 지원돼요. 사파리 탭에서는 아이폰 정책상 알림을 받을 수 없어요.</p>` });
}
function pushBannerHTML() {
  const st = PUSH.state();
  if (!['ready', 'ios-home'].includes(st) || lsGet('vfc-rotation:pushHide', false)) return '';
  return `<div class="card pushbanner"><div class="grow"><b>📲 포지션 알림을 폰으로 받아보세요</b><div class="small muted">${st === 'ios-home' ? '아이폰은 홈 화면에 추가한 앱에서 켤 수 있어요' : '배정되면 잠금화면으로 알려드려요'}</div></div>
    <button class="btn sm primary" data-act="pushOn">${st === 'ios-home' ? '방법 보기' : '알림 켜기'}</button><button class="iconbtn" data-act="pushHide" aria-label="닫기" style="width:30px;height:30px;border:0;background:none">${I.x}</button></div>`;
}
async function sendPositionPush(r, ids) {
  if (!PUSH.configured()) return { sent: 0, none: true };
  const subs = await store.listPushSubs(ids);
  if (!subs.length) return { sent: 0, subs: 0 };
  const url = location.origin + location.pathname;
  const items = subs.map(s => {
    const ps = positionsOf(r, s.memberId);
    return { sub: { endpoint: s.endpoint, keys: s.keys }, payload: { title: `📣 ${dotDate(r.date).slice(5)}(${dow(r.date)}) 포지션 알림 [담당리더 : ${store.user.name}]`, body: `${member(s.memberId)?.name || ''}님 · ${ps.length ? ps.join(', ') : '예비/휴가'}\n앱에서 '확인했어요'를 눌러주세요`, url, tag: 'pos-' + r.date } };
  });
  const res = await fetch(CFG.pushApi, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ items }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || res.status);
  const gone = (j.results || []).filter(x => x.gone).map(x => subs.find(s => s.endpoint === x.endpoint)?.id).filter(Boolean);
  for (const id of gone) await store.deletePushSub(id);
  const okMembers = new Set((j.results || []).filter(x => x.ok).map(x => subs.find(s => s.endpoint === x.endpoint)?.memberId));
  return { sent: okMembers.size, subs: subs.length, failed: (j.results || []).filter(x => !x.ok && !x.gone).length };
}

function openNotify(date) {
  let withSpare = false;
  const el = openSheet({ title: `${dotDate(date).slice(5)}(${dow(date)}) 포지션 알림`, body: '<div id="ntBody"></div>', wide: true });
  let subMembers = null;
  // 카톡 공유용 이미지: 탭 시점에 바로 공유할 수 있도록 미리 만들어 둠 (iOS는 공유를 탭 직후에만 허용)
  let img = { key: '', blob: null };
  const prepImg = async () => {
    const r = D().rotations[date]; if (!r) return;
    const st = D().settings, key = JSON.stringify([lineupKey(r), r.memo || '', st.cardTitle, st.footer, st.teamName]);
    if (img.key === key) return;
    img = { key, blob: null };
    await fontsReady();
    const c = drawCardImage(r, st);
    c.toBlob(b => { if (img.key === key) img.blob = b; }, 'image/png');
  };
  const loadSubs = async () => { if (!PUSH.configured()) return; try { subMembers = new Set((await store.listPushSubs(notifyTargets(D().rotations[date], true))).map(s => s.memberId)); draw(); } catch (e) { console.warn(e); } };
  const draw = () => {
    const r = D().rotations[date]; if (!r) return;
    const ids = notifyTargets(r, withSpare);
    const acked = ids.filter(id => ackOf(r, id)).length;
    const nums = ids.map(id => (member(id).phone || '').replace(/\D/g, '')).filter(Boolean);
    const noPhone = ids.filter(id => !member(id).phone).map(id => member(id).name);
    $('#ntBody', el).innerHTML = `
      ${r.notifiedAt && r.changedAt > r.notifiedAt ? `<div class="banner" style="margin-bottom:8px;border-color:var(--danger);background:var(--danger-soft);color:var(--danger)"><b>알림을 보낸 뒤 포지션이 바뀌었어요.</b> 바뀐 내용을 알리려면 <b>앱 알림 다시 보내기</b>를 눌러주세요.</div>` : ''}
      <div class="banner" style="margin-bottom:12px">${r.notifiedAt ? `<b>앱 알림 보냄</b> · ${fmtTime(r.notifiedAt)}${r.notifiedBy ? ` · ${esc(r.notifiedBy)}` : ''}<br>확인 <b>${acked}</b> / ${ids.length}명` : '아직 앱 알림을 보내지 않았어요. 보내면 대상자가 앱에 들어왔을 때 내 포지션과 <b>확인했어요</b> 버튼이 보여요.'}</div>
      <label class="switch" style="margin:0 0 10px"><div><b>예비/휴가 인원도 포함</b></div><button type="button" class="tgl ${withSpare ? 'on' : ''}" id="ntSp"></button></label>
      <div class="card list">${ids.map(id => { const m = member(id), a = ackOf(r, id), ps = positionsOf(r, id); return `<div class="li" style="padding:11px 14px">
        <div class="grow"><b>${esc(m.name)}</b>${subMembers ? (subMembers.has(id) ? ' <span title="폰 알림 켜짐">📲</span>' : ' <span class="muted small" title="폰 알림 꺼짐">· 폰알림 X</span>') : ''} <span class="muted small">${ps.length ? ps.map(esc).join(', ') : '예비/휴가'}</span><div class="d">${m.phone ? esc(m.phone) : '<span style="color:var(--danger)">연락처 없음</span>'}</div></div>
        ${a ? `<span class="chip spare">✓ ${fmtTime(a.at)}</span>` : r.notifiedAt ? '<span class="chip">미확인</span>' : ''}
      </div>`; }).join('') || '<div class="empty">포지션에 배정된 팀원이 없어요</div>'}</div>
      <div style="display:grid;gap:8px;margin-top:14px">
        <button class="btn primary" id="ntApp" style="height:48px">🔔 ${r.notifiedAt ? '앱 알림 다시 보내기 (확인 초기화)' : '앱 알림 보내기'}</button>
        <a class="btn" id="ntSms" href="${smsHref(nums, noticeText(r))}" style="height:48px">💬 단체 문자 보내기 (${nums.length}명)</a>
        <button class="btn kakao" id="ntKakao" style="height:48px">${I.kakao}카카오톡으로 이미지 공유</button>
      </div>
      ${noPhone.length ? `<p class="muted small" style="margin:10px 2px 0">연락처가 없어 문자에서 빠지는 사람: ${noPhone.map(esc).join(', ')}</p>` : ''}
      <p class="muted small" style="margin:8px 2px 0">${PUSH.configured() ? '앱 알림은 📲 표시가 있는 사람(폰 알림을 켠 사람)에게 아이폰·갤럭시 알림으로도 가요. ' : ''}단체 문자는 휴대폰의 문자 앱이 열리고, 보내기는 직접 눌러야 해요.</p>`;
    $('#ntSp', el).onclick = () => { withSpare = !withSpare; draw(); };
    $('#ntApp', el).onclick = async () => {
      const btn = $('#ntApp', el); btn.disabled = true; btn.textContent = '보내는 중…';
      try {
        await store.saveRotation({ ...clone(r), notifiedAt: Date.now(), notifiedBy: store.user.name });
        let msg = '앱 알림을 보냈어요';
        try { const p = await sendPositionPush(r, ids); if (!p.none) msg += ` · 폰 알림 ${p.sent}명${p.failed ? ` (실패 ${p.failed})` : ''}`; }
        catch (e) { msg += ` · 폰 알림 실패: ${e.message}`; }
        toast(msg); loadSubs();
      } catch (e) { toast('실패: ' + e.message); }
      draw();
    };
    $('#ntKakao', el).onclick = () => {
      if (!img.blob) { prepImg(); return toast('이미지를 준비 중이에요. 잠시 후 다시 눌러주세요'); }
      shareBlob(img.blob, `방송팀_포지션_${date.replaceAll('-', '')}.png`);
    };
    prepImg();
  };
  draw(); loadSubs();
  const off = () => draw(); store.subscribe(off); el._onClose = () => store.listeners.delete(off);
}

/* ───────── 팀원 로테이션 분석 ───────── */
const POS_NAME = { pd: 'PD', main1: '메인', main2: '메인', cam3: '3번캠', cam4: '4번캠', ptz: 'PTZ', jib: 'Jib', text: '자막' };
const POS_ORDER = ['PD', '메인', '3번캠', '4번캠', 'PTZ', 'Jib', '자막'];
const POS_COLOR = { PD: '#e8892b', 메인: '#3a6fd8', '3번캠': '#2c9a6a', '4번캠': '#8b5cf6', PTZ: '#c9a227', Jib: '#e0567f', 자막: '#14a3b8' };
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
function analyze(refDate, rotations = D().rotations) {
  // refDate 이전(당일 제외) 기록 기준: 최근 / 1개월(30일) / 3개월(91일)
  const m1From = addDays(refDate, -30), m3From = addDays(refDate, -91);
  const rots = Object.values(rotations).filter(r => r.date < refDate).sort((a, b) => b.date.localeCompare(a.date));
  const out = {};
  const get = id => out[id] ||= { last: null, m1: { n: 0, c: {}, ab: 0 }, m3: { n: 0, c: {}, ab: 0 } };
  rots.forEach(r => {
    const seen = {};
    SLOTS.forEach(s => { const id = r[s.k]; if (id) (seen[id] ||= []).push(POS_NAME[s.k]); });
    Object.entries(seen).forEach(([id, ps]) => {
      const a = get(id); ps = [...new Set(ps)];
      if (!a.last) a.last = { date: r.date, pos: ps };
      for (const [w, from] of [['m1', m1From], ['m3', m3From]]) if (r.date >= from) ps.forEach(p => { a[w].c[p] = (a[w].c[p] || 0) + 1; a[w].n++; });
    });
    (r.absent || []).forEach(id => { const a = get(id); if (r.date >= m1From) a.m1.ab++; if (r.date >= m3From) a.m3.ab++; });
  });
  return { refDate, m1From, m3From, data: out };
}
const pct = (n, t) => t ? Math.round(n / t * 100) : 0;
function agoText(date, ref) { const d = Math.round((parseISO(ref) - parseISO(date)) / 864e5); return d < 7 ? `${d}일 전` : `${Math.round(d / 7)}주 전`; }
function windowHTML(label, w, sub) {
  const ent = POS_ORDER.filter(p => w.c[p]).map(p => [p, w.c[p]]);
  if (!ent.length) return `<div class="an-row"><div class="an-k">${label}<small>${sub}</small></div><div class="an-v muted small">기록 없음${w.ab ? ` · 불참 ${w.ab}회` : ''}</div></div>`;
  return `<div class="an-row"><div class="an-k">${label}<small>${w.n}회</small></div><div class="an-v">
    <div class="an-bar">${ent.map(([p, n]) => `<i style="flex:${n};background:${POS_COLOR[p]}" title="${p}"></i>`).join('')}</div>
    <div class="an-chips">${ent.map(([p, n]) => `<span><b style="background:${POS_COLOR[p]}"></b>${p} ${n}회 <em>${pct(n, w.n)}%</em></span>`).join('')}${w.ab ? `<span class="ab">불참 ${w.ab}회</span>` : ''}</div>
  </div></div>`;
}
function memberAnalysisHTML(m, a, ref) {
  const last = a?.last;
  return `<div class="card an-card">
    <div class="an-head"><b>${esc(m.name)}</b>${m.age ? `<span class="muted small">${esc(m.age)}</span>` : ''}
      <div class="grow"></div>
      ${last ? `<span class="an-last">최근 <b>${last.pos.join('·')}</b> <span class="muted">${dotDate(last.date).slice(5)} · ${agoText(last.date, ref)}</span></span>` : '<span class="muted small">최근 기록 없음</span>'}
    </div>
    ${windowHTML('1개월', a?.m1 || { n: 0, c: {}, ab: 0 }, '0회')}
    ${windowHTML('3개월', a?.m3 || { n: 0, c: {}, ab: 0 }, '0회')}
  </div>`;
}
// 6개월 이전 기록이 필요하면 불러오기 (클라우드 모드)
const needHist = from => { if (store.cut && from < store.cut && !store.hist) store.ensureHistory(); };
async function loadAllHistory() { if (store.cut && !store.hist) { toast('지난 기록을 불러오는 중…'); await store.ensureHistory(); } }
// src: 다른 팀 기록으로 분석할 때 { members, rotations } (전체 관리 → 분석 → 개인별 분석)
function mountAnalysis(root, refDate, focusDate, src) {
  if (!src) needHist(addDays(refDate, -92));
  const res = analyze(refDate, src?.rotations);
  ui.anSort ||= lsGet('vfc-rotation:anSort', 'recent'); ui.anQ ||= '';
  root.innerHTML = `<div class="muted small" style="margin:0 2px 10px">${focusDate ? `<b style="color:var(--accent)">${dotDate(focusDate)} 편성 기준</b> · ` : ''}${dotDate(refDate)} 이전 기록 · 1개월 ${dotDate(res.m1From).slice(5)}~ · 3개월 ${dotDate(res.m3From).slice(5)}~</div>
    <div class="searchbox">${I.search}<input class="input an-q" placeholder="이름 검색" value="${esc(ui.anQ)}"></div>
    <div class="seg an-sort" style="margin-bottom:10px">${[['recent', '최근 순'], ['many', '많이 한 순'], ['rest', '오래 쉰 순'], ['name', '명단 순']].map(([k, l]) => `<button class="${ui.anSort === k ? 'on' : ''}" data-s="${k}">${l}</button>`).join('')}</div>
    <div class="an-legend">${POS_ORDER.map(p => `<span><b style="background:${POS_COLOR[p]}"></b>${p}</span>`).join('')}</div>
    <div class="an-list"></div>`;
  const draw = () => {
    const q = ui.anQ, sort = ui.anSort, A = id => res.data[id];
    let ms = membersSorted(src?.members).filter(m => (m.active || res.data[m.id]?.m3.n) && (!q || m.name.includes(q)));
    if (sort === 'rest') ms.sort((a, b) => (A(a.id)?.last?.date || '0').localeCompare(A(b.id)?.last?.date || '0'));
    if (sort === 'recent') ms.sort((a, b) => (A(b.id)?.last?.date || '0').localeCompare(A(a.id)?.last?.date || '0'));
    if (sort === 'many') ms.sort((a, b) => (A(b.id)?.m3.n || 0) - (A(a.id)?.m3.n || 0));
    root.querySelector('.an-list').innerHTML = ms.map(m => memberAnalysisHTML(m, A(m.id), refDate)).join('') || '<div class="empty">해당하는 팀원이 없어요</div>';
  };
  draw();
  root.querySelectorAll('.an-sort button').forEach(b => b.onclick = () => { ui.anSort = b.dataset.s; lsSet('vfc-rotation:anSort', ui.anSort); root.querySelectorAll('.an-sort button').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  root.querySelector('.an-q').oninput = e => { ui.anQ = e.target.value.trim(); draw(); };
}
async function openMemberAnalysis(id) {
  const m = member(id); if (!m) return;
  await loadAllHistory();
  const today = todayISO(), ref = addDays(today, 1);
  const res = analyze(ref), a = res.data[id] || { last: null, m1: { n: 0, c: {}, ab: 0 }, m3: { n: 0, c: {}, ab: 0 } };
  // 시스템에 저장된 전체 기록
  const all = { n: 0, c: {}, ab: 0 }, hist = [];
  Object.values(D().rotations).sort((x, y) => y.date.localeCompare(x.date)).forEach(r => {
    const ps = [...new Set(SLOTS.filter(s2 => r[s2.k] === id).map(s2 => POS_NAME[s2.k]))];
    const ab = (r.absent || []).includes(id), sp = (r.spare || []).includes(id);
    if (!ps.length && !ab && !sp) return;
    const future = r.date > today;
    if (!future) { ps.forEach(p => { all.c[p] = (all.c[p] || 0) + 1; all.n++; }); if (ab) all.ab++; }
    hist.push({ date: r.date, ps, ab, sp, future });
  });
  const past = hist.filter(h => !h.future && h.ps.length);
  const first = past.at(-1)?.date, served = past.length;
  const topPos = POS_ORDER.filter(p => all.c[p]).sort((x, y) => all.c[y] - all.c[x])[0];
  const byMonth = {}; hist.forEach(h => (byMonth[ymOf(h.date)] ||= []).push(h));
  openSheet({
    title: `${esc(m.name)} 로테이션 분석`, wide: true,
    body: `<div class="muted small" style="margin:-4px 2px 12px">${m.age ? `${esc(m.age)}또래 · ` : ''}${m.note ? `${esc(m.note)} · ` : ''}${m.active ? '활동' : '비활동'} · ${dotDate(today)} 기준</div>
      <div class="stats" style="grid-template-columns:repeat(4,1fr)">
        <div class="card stat"><b>${served}</b><span>전체 출석</span></div>
        <div class="card stat"><b>${topPos || '-'}</b><span>최다 포지션</span></div>
        <div class="card stat"><b style="color:${all.ab ? 'var(--danger)' : 'inherit'}">${all.ab}</b><span>불참</span></div>
        <div class="card stat"><b style="font-size:16px;line-height:1.5">${first ? dotDate(first).slice(2) : '-'}</b><span>첫 기록</span></div>
      </div>
      <div class="an-legend">${POS_ORDER.map(p => `<span><b style="background:${POS_COLOR[p]}"></b>${p}</span>`).join('')}</div>
      <div class="card an-card">
        <div class="an-head"><b>포지션 비중</b><div class="grow"></div>${a.last ? `<span class="an-last">최근 <b>${a.last.pos.join('·')}</b> <span class="muted">${dotDate(a.last.date).slice(5)} · ${agoText(a.last.date, today)}</span></span>` : '<span class="muted small">최근 기록 없음</span>'}</div>
        ${windowHTML('1개월', a.m1, '0회')}
        ${windowHTML('3개월', a.m3, '0회')}
        ${windowHTML('전체', all, '0회')}
      </div>
      <div class="section-title" style="margin-top:18px"><span>전체 기록 · ${hist.length}건</span></div>
      ${hist.length ? Object.entries(byMonth).map(([ym, hs]) => `<div class="grp">${ym.replace('-', '.')} · ${hs.filter(h => h.ps.length).length}회</div>
        <div class="card list">${hs.map(h => `<div class="li" style="padding:10px 14px;gap:10px">
          <b style="width:96px;flex:none;font-size:14px;white-space:nowrap">${dotDate(h.date).slice(5)} <span class="muted" style="font-weight:600">(${dow(h.date)})</span></b>
          <div class="grow" style="display:flex;flex-wrap:wrap;gap:5px">${h.ps.map(p => `<span class="chip" style="background:${POS_COLOR[p]}22;color:${POS_COLOR[p]}">${p}</span>`).join('')}${h.sp ? '<span class="chip spare">예비/휴가</span>' : ''}${h.ab ? '<span class="chip absent">불참</span>' : ''}</div>
          ${h.future ? '<span class="badge">예정</span>' : ''}
        </div>`).join('')}</div>`).join('') : '<div class="card empty">아직 기록이 없어요</div>'}`,
  });
}
function openTeamPersonal(t) {
  const S = adminSnap[t]; if (!S || S.error) return toast('팀 기록을 불러오는 중이에요. 잠시 후 다시 눌러주세요');
  const ref = addDays(todayISO(), 1);
  const el = openSheet({ title: `${teamName(t)} · 개인별 분석`, wide: true, body: '<div class="an-root"></div>' });
  mountAnalysis(el.querySelector('.an-root'), ref, null, S);
}
function openAnalysis(refDate, focusDate) {
  const el = openSheet({ title: '팀원 로테이션 분석', wide: true, body: '<div class="an-root"></div>' });
  mountAnalysis(el.querySelector('.an-root'), refDate, focusDate);
}
function defaultAnalysisRef() {
  const up = upcomingSunday(), last = sundaysOf(ui.ym).at(-1);
  return ymOf(up) === ui.ym ? addDays(up, 1) : last ? addDays(last, 1) : addDays(todayISO(), 1);
}
// PC(넓은 화면)에서는 월별 화면 오른쪽에 분석 패널 고정
const WIDE = window.matchMedia('(min-width: 1100px)');
function renderSide() {
  let side = $('#side');
  const show = store?.user && WIDE.matches && ui.tab === 'month' && !(store.mode === 'cloud' && !store.ready);
  document.body.classList.toggle('side-on', !!show);
  if (!show) { side?.remove(); return; }
  if (!side) { side = document.createElement('aside'); side.id = 'side'; side.innerHTML = '<div class="side-h"><b>팀원 로테이션 분석</b><span class="muted small">최근 · 1개월 · 3개월</span></div><div class="side-b"></div>'; document.body.appendChild(side); }
  const body = side.querySelector('.side-b'), y = body.scrollTop, hadFocus = document.activeElement?.classList.contains('an-q');
  mountAnalysis(body, ui.sideFocus || defaultAnalysisRef(), ui.sideFocus);
  body.scrollTop = y;
  if (hadFocus) { const i = body.querySelector('.an-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
}
WIDE.addEventListener?.('change', () => store?.user && rerender());

/* ───────── 아이콘 ───────── */
const I = {
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 3v3M16 3v3"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="9" r="1.6"/><path d="m21 15-4.5-4.5L6 21"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.6.8 2.7 2.5 3 5.2"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.3.2 2.5.57 3.6a1 1 0 0 1-.25 1z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17l9-10"/></svg>',
  chev: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  kakao: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3C6.5 3 2 6.5 2 10.8c0 2.8 1.9 5.2 4.7 6.6l-1 3.6c-.1.3.3.6.6.4l4.2-2.8c.5.1 1 .1 1.5.1 5.5 0 10-3.5 10-7.9S17.5 3 12 3z"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M4 20h16"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4 4-6 8-6s7.2 2 8 6"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V9m0 0-4.5 4.5M12 9l4.5 4.5M4 4h16"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/></svg>',
  text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
};

/* ───────── 토스트 / 시트 / 확인창 ───────── */
let toastT;
function toast(msg) {
  document.querySelector('.toast')?.remove(); clearTimeout(toastT);
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
  toastT = setTimeout(() => t.remove(), 2600);
}
const sheetStack = [];
function openSheet({ title, body, foot = '', onMount, onClose, wide }) {
  const el = document.createElement('div'); el.className = 'sheet'; el._onClose = onClose;
  el.innerHTML = `<div class="panel"${wide ? ' style="max-width:760px"' : ''}><div class="ph"><h2>${title}</h2><button class="iconbtn" data-close>${I.x}</button></div><div class="pb">${body}</div>${foot ? `<div class="pf">${foot}</div>` : ''}</div>`;
  el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-close]')) closeSheet(el); });
  $('#sheets').appendChild(el); sheetStack.push(el);
  document.body.style.overflow = 'hidden';
  onMount?.(el); return el;
}
function closeSheet(el = sheetStack.at(-1)) {
  if (!el || !el.isConnected) return; el.remove(); sheetStack.splice(sheetStack.indexOf(el), 1); el._onClose?.();
  if (!sheetStack.length) document.body.style.overflow = '';
}
function choiceBox(msg, buttons) {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const el = openSheet({ title: '확인', body: `<p style="margin:4px 0 6px;font-size:15px;white-space:pre-line">${esc(msg)}</p>`,
      foot: buttons.map(([v, l, c]) => `<button class="btn ${c} grow" data-v="${v}">${l}</button>`).join(''), onClose: () => fin('cancel') });
    el.querySelectorAll('.pf [data-v]').forEach(b => b.onclick = () => { fin(b.dataset.v); closeSheet(el); });
  });
}
function promptBox(title, label, value = '') {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const el = openSheet({ title, body: `<label class="f">${esc(label)}</label><input class="input" id="pbIn" value="${esc(value)}" maxlength="30">`,
      foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="pbOk">확인</button>`, onClose: () => fin(null) });
    const inp = $('#pbIn', el); setTimeout(() => inp.focus(), 50);
    const ok = () => { const v = inp.value.trim(); if (!v) return; fin(v); closeSheet(el); };
    $('#pbOk', el).onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
  });
}
function confirmBox(msg, okLabel = '확인', danger = false) {
  return new Promise(res => {
    const el = openSheet({ title: '확인', body: `<p style="margin:4px 0 6px;font-size:15px;white-space:pre-line">${esc(msg)}</p>`,
      foot: `<button class="btn grow" data-no>취소</button><button class="btn ${danger ? 'danger' : 'primary'} grow" data-yes>${okLabel}</button>` });
    el.querySelector('[data-yes]').onclick = () => { closeSheet(el); res(true); };
    el.querySelector('[data-no]').onclick = () => { closeSheet(el); res(false); };
    el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-close]')) res(false); });
  });
}

/* ───────── 렌더 ───────── */
function rerender() {
  const app = $('#app');
  if (store.teamId && ui.tab === 'members' && document.activeElement?.id === 'memq' && $('#memBody')) { patchFrom(renderMembers(), 'memBody'); return; }   // 검색 중엔 목록만
  if (composing && app.contains(document.activeElement)) { renderAfterIME = true; return; }   // 한글 조합 중엔 미룸
  if (!store.user) { app.innerHTML = renderLogin(); bindLogin(); renderSide(); return; }
  if (!store.teamId) { document.body.classList.remove('side-on'); $('#side') && ($('#side').innerHTML = ''); app.innerHTML = store.user.owner ? renderAdminHome() : renderTeamChooser(); if (store.user.owner) { bindAdmin(); startAdminData(); } return; }
  const st = D().settings;
  const roleCls = store.user.role;
  app.innerHTML = `
    <header class="topbar">
      <h1>${can.owner() || store.teams.length > 1 ? `<button class="teamsw" data-act="teamPick">${esc(st.teamName)} ▾</button>` : `<small>${esc(st.teamName)}</small>`}SLS 방송팀 관리 시스템</h1>
      <button class="userchip" data-act="me"><span class="avatar">${esc(store.user.name[0] || 'U')}</span>${esc(store.user.name)}${store.user.name !== ROLES[roleCls] ? `<span class="role ${roleCls}">${ROLES[roleCls]}</span>` : ''}</button>
    </header>
    ${store.user.owner || store.teams.length > 1 ? `<button class="backbar" data-act="adminHome">${I.left}<span>${store.user.owner ? '전체 관리로 돌아가기' : '팀 선택으로 돌아가기'}</span></button>` : ''}
    ${store.mode === 'local' ? `<div class="modebar"><span class="dot"></span>로컬 모드 · 이 기기에만 저장돼요</div>` : `<div class="modebar"><span class="dot on"></span>클라우드 연결됨 · 실시간 공유 중</div>`}
    <main class="view" id="view">${renderView()}</main>
    <nav class="tabbar"><div class="in">
      ${[['month', '월별 로테이션', I.cal], ['week', '주간 공지', I.share], ['members', '팀원', I.people], ['settings', '설정', I.gear]].map(([k, l, ic]) => `<button class="tab ${ui.tab === k ? 'on' : ''}" data-act="tab" data-v="${k}">${ic}${l}</button>`).join('')}
    </div></nav>
    ${ui.tab === 'members' && can.editMembers() ? `<button class="fab" data-act="addMember" aria-label="팀원 추가">${I.plus}</button>` : ''}`;
  if (ui.tab === 'week') mountWeek();
  if (ui.tab === 'members' && can.manageUsers()) loadTeamAccts();
  renderSide();
}
function renderView() {
  if (store.mode === 'cloud' && !store.ready) return `<div class="empty">데이터 불러오는 중…</div>`;
  return { month: renderMonth, week: renderWeek, members: renderMembers, settings: renderSettings }[ui.tab]();
}

/* ── 로그인 ── */
function renderLogin() {
  const setup = store.needsOwnerSetup();
  const err = store.authError ? esc(store.authError) : '';
  if (setup || ui.ownerSetup) {
    return `<div class="login"><div class="box">
      <div class="login-logo"><picture><source srcset="icons/logo-full.png?v=23" media="(prefers-color-scheme: dark)"><img src="icons/logo-full-dark.png?v=46" alt="SLS BROADCAST · Location Management System"></picture></div>
      <div class="brand">Seoul Light and Salt Church</div>
      <h1>메인 관리자 만들기</h1>
      <p class="muted" style="margin:0 0 18px">처음 한 번만 설정해요. 이 계정으로 팀장·부팀장 계정을 만들 수 있어요.</p>
      <form id="ownerForm">
        <label class="f">이름</label><input class="input" name="name" value="메인 관리자" required>
        <label class="f">관리자 아이디</label><input class="input" name="id" value="${esc(OWNER_ID)}" ${store.mode === 'cloud' ? 'readonly' : ''} autocapitalize="off" required>
        <label class="f">비밀번호 (6자 이상)</label><input class="input" type="password" name="pw" minlength="6" required autocomplete="new-password">
        <label class="f">비밀번호 확인</label><input class="input" type="password" name="pw2" minlength="6" required autocomplete="new-password">
        <div class="err" id="err">${err}</div>
        <button class="btn primary block" style="height:50px;margin-top:6px">관리자 계정 만들기</button>
        ${!setup ? `<button type="button" class="btn ghost block" style="margin-top:8px" data-back>로그인으로 돌아가기</button>` : ''}
      </form></div></div>`;
  }
  return `<div class="login"><div class="box">
    <div class="login-logo"><picture><source srcset="icons/logo-full.png?v=23" media="(prefers-color-scheme: dark)"><img src="icons/logo-full-dark.png?v=46" alt="SLS BROADCAST · Location Management System"></picture></div>
      <div class="brand">Seoul Light and Salt Church</div>
    <h1>SLS 방송팀 관리 시스템</h1>
    <p class="muted" style="margin:0 0 18px">방송팀 포지션 관리</p>
    <form id="loginForm">
      <label class="f">아이디</label><input class="input" name="id" autocapitalize="off" autocomplete="username" required>
      <label class="f">비밀번호</label><input class="input" type="password" name="pw" autocomplete="current-password" required>
      <div class="err" id="err">${err}</div>
      <button class="btn primary block" style="height:50px;margin-top:6px">로그인</button>
      ${store.mode === 'cloud' && location.hash === '#setup' ? `<button type="button" class="btn ghost block" style="margin-top:8px" data-setup>메인 관리자 계정 만들기</button>` : ''}
    </form>
    <p class="muted small" style="margin-top:18px">${store.mode === 'local' ? '로컬 모드: 이 기기 브라우저에만 저장됩니다.' : '계정은 메인 관리자가 만들어 드려요.'}</p>
  </div></div>`;
}
function bindLogin() {
  const f = $('#loginForm'), o = $('#ownerForm'), err = $('#err');
  if (f) {
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      try { await store.login(normId(f.id.value), f.pw.value); rerender(); greet(store.user); } catch (x) { err.textContent = x.message; }
    };
    f.querySelector('[data-setup]')?.addEventListener('click', () => { ui.ownerSetup = true; store.authError = null; rerender(); });
  }
  if (o) {
    o.querySelector('[data-back]')?.addEventListener('click', () => { ui.ownerSetup = false; rerender(); });
    o.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      const id = normId(o.id.value);
      if (!ID_RE.test(id)) return err.textContent = ID_MSG;
      if (o.pw.value.length < 6) return err.textContent = '비밀번호는 6자 이상이어야 해요';
      if (o.pw.value !== o.pw2.value) return err.textContent = '비밀번호가 서로 달라요';
      try { await store.createOwner(id, o.pw.value, o.name.value.trim() || '메인 관리자'); ui.ownerSetup = false; rerender(); greet(store.user); }
      catch (x) { err.textContent = x.message; }
    };
  }
}

/* ── 월별 ── */
function renderMonth() {
  const [y, m] = ui.ym.split('-');
  needHist(ui.ym + '-31');
  const rots = rotationsOfMonth(ui.ym);
  const today = todayISO();
  const iss = rots.reduce((n, r) => n + issues(r).msgs.length, 0);
  const counts = countsFor(rots);
  const people = Object.keys(counts).filter(id => counts[id].n > 0).length;
  const missingSundays = sundaysOf(ui.ym).filter(d => !D().rotations[d]);
  const nextDate = rots.find(r => r.date >= today)?.date;
  let html = myBannerHTML() + `
    <div class="monthnav">
      <button class="iconbtn" data-act="ym" data-v="-1" aria-label="이전 달">${I.left}</button>
      <button class="title" data-act="ymPick"><small>${y}년</small>${Number(m)}월 로테이션</button>
      <button class="iconbtn" data-act="ym" data-v="1" aria-label="다음 달">${I.right}</button>
    </div>
    <div class="stats">
      <div class="card stat"><b>${rots.length}</b><span>예배</span></div>
      <div class="card stat"><b>${people}</b><span>참여 인원</span></div>
      <div class="card stat"><b style="color:${iss ? 'var(--danger)' : 'var(--ok)'}">${iss || '✓'}</b><span>${iss ? '확인 필요' : '이상 없음'}</span></div>
    </div>
    <div class="row" style="margin-bottom:12px">
      <div class="seg"><button class="${ui.monthView === 'card' ? 'on' : ''}" data-act="mview" data-v="card">카드</button><button class="${ui.monthView === 'table' ? 'on' : ''}" data-act="mview" data-v="table">시트형 표</button></div>
      <div class="grow"></div>
      <button class="btn sm ghost hide-wide" data-act="analysis">${I.chart}분석</button>
      ${can.editRotation() ? `<button class="btn sm" data-act="addDate">${I.plus}날짜 추가</button>` : ''}
    </div>`;
  if (can.editRotation() && missingSundays.length) {
    html += `<div class="banner row"><div class="grow">이 달 ${svcDayName()} 중 <b>${missingSundays.length}일</b>이 아직 비어 있어요</div><button class="btn sm primary" data-act="fillSundays">${svcDayName()} 채우기</button></div>`;
  }
  if (!rots.length) html += `<div class="card empty">이 달에는 아직 로테이션이 없어요</div>`;
  else if (ui.monthView === 'table') html += renderTable(rots);
  else html += `<div class="svc-list">${rots.map(r => renderSvc(r, r.date === nextDate, r.date < today)).join('')}</div>`;

  if (rots.length) {
    const ms = membersSorted().filter(mm => mm.active || counts[mm.id]);
    html += `<div class="section-title"><span>인원별 배정 횟수 · ${Number(m)}월</span><button class="btn sm ghost" data-act="toggleCounts">${ui.showCounts ? '접기' : '펼치기'}</button></div>`;
    if (ui.showCounts) html += `<div class="counts">${ms.map(mm => { const c = counts[mm.id] || { n: 0, ab: 0 }; return `<div class="cnt-item ${c.n ? '' : 'zero'}">${esc(mm.name)}<span>${c.n}회${c.ab ? ` · 불참 ${c.ab}` : ''}</span></div>`; }).join('')}</div>`;
  }
  return html;
}
function renderSvc(r, isNext, isPast) {
  const { msgs, bad } = issues(r), me = myMemberId();
  const cells = SLOTS.filter(s => !(s.optional && !r[s.k])).map(s => {
    const id = r[s.k];
    return `<div class="pos"><div class="lbl"><b>${s.pos || s.cam}</b><i>${s.pos ? s.cam : '&nbsp;'}</i></div><div class="nm ${id ? (bad.has(id) ? 'bad' : id === me ? 'me' : '') : 'none'}">${id ? esc(cardName(id)) : '-'}</div></div>`;
  });
  if (cells.length % 2) cells.push('<div class="pos"></div>');
  const chips = (ids, cls) => ids?.length ? ids.map(id => `<span class="chip ${cls}">${esc(nameOf(id))}</span>`).join('') : '<span class="muted small" style="padding-top:3px">없음</span>';
  return `<article class="card svc ${isPast ? 'past' : ''}">
    <div class="svc-head"><div class="svc-date">${dotDate(r.date).slice(5)}<span class="dow">(${dow(r.date)})</span></div>
      ${isNext ? '<span class="badge">이번 주</span>' : isPast ? '<span class="badge past">지남</span>' : ''}
      ${r.notifiedAt && r.changedAt > r.notifiedAt && !isPast ? '<span class="badge" style="background:var(--danger)">알림 후 변경됨</span>' : ''}
      <div class="svc-acts">
      <button class="btn sm ghost" data-act="toWeek" data-v="${r.date}">${I.share}공지</button>
      ${!can.editRotation() && me && !isPast ? ((r.absent || []).includes(me) ? `<button class="btn sm" data-act="selfAbsent" data-v="${r.date}" style="color:var(--danger)">불참 취소</button>` : `<button class="btn sm ghost" data-act="selfAbsent" data-v="${r.date}">🙅 불참</button>`) : ''}
      ${can.editRotation() ? `<button class="btn sm ghost" data-act="notify" data-v="${r.date}" title="포지션 알림">${I.bell}${r.notifiedAt ? `<span class="small">${notifyTargets(r).filter(id => ackOf(r, id)).length}/${notifyTargets(r).length}</span>` : '알림'}</button>` : ''}
      ${can.editRotation() ? `<button class="btn sm" data-act="edit" data-v="${r.date}">${I.pen}편집</button>` : ''}
    </div></div>
    ${r.memo ? `<div class="memo">📌 ${esc(r.memo)}</div>` : ''}
    <div class="svc-grid">${cells.join('')}</div>
    <div class="svc-foot">
      <div class="line"><span class="k">예비/휴가</span>${chips(r.spare, 'spare')}</div>
      <div class="line"><span class="k">불참</span>${r.absent?.length ? r.absent.map(id => `<span class="chip absent">${esc(nameOf(id))}${r.selfAbsent?.[id] ? '<small style="opacity:.75;font-weight:500">· 본인</small>' : ''}</span>`).join('') : chips(r.absent, 'absent')}</div>
      ${msgs.length ? `<div class="line">${msgs.map(t => `<span class="chip warn">⚠︎ ${esc(t)}</span>`).join('')}</div>` : ''}
    </div>
  </article>`;
}
function renderTable(rots) {
  const head = `<tr><th>날짜</th>${SLOTS.filter(s => s.k !== 'main2').map(s => `<th>${s.k === 'main1' ? 'Cam1, 2<small>Main1, 2</small>' : s.k === 'jib' ? 'Cam7<small>Jimmy Jib</small>' : s.pos ? `${s.cam}<small>${s.pos}</small>` : s.cam}</th>`).join('')}<th>예비/휴가</th><th>불참</th></tr>`;
  const body = rots.map(r => {
    const { bad } = issues(r);
    const cell = id => `<td style="${bad.has(id) ? 'color:var(--danger);font-weight:700' : ''}">${esc(nameOf(id))}</td>`;
    return `<tr data-act="${can.editRotation() ? 'edit' : 'toWeek'}" data-v="${r.date}"><td class="d">${dotDate(r.date)}</td>${SLOTS.filter(s => s.k !== 'main2').map(s => s.k === 'main1' ? `<td>${esc([nameOf(r.main1), nameOf(r.main2)].filter(Boolean).join(' / '))}</td>` : cell(r[s.k])).join('')}<td>${esc((r.spare || []).map(nameOf).join(', '))}</td><td class="ab">${esc((r.absent || []).map(nameOf).join(', '))}</td></tr>`;
  }).join('');
  return `<div class="tablewrap card"><table class="rt"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

/* ── 로테이션 편집 시트 ── */
let draft = null, draftIsNew = false;
function openEditor(date, isNew = false) {
  draft = clone(D().rotations[date] || emptyRotation(date)); draftIsNew = isNew;
  openSheet({
    title: `${dotDate(date)} (${dow(date)}) 포지션`, body: '<div id="edBody"></div>',
    foot: `${!isNew ? `<button class="btn danger" data-act="delRot">삭제</button>` : ''}<button class="btn grow" data-close>취소</button><button class="btn primary grow" data-act="saveRot">저장</button>`,
    onClose: () => { ui.sideFocus = null; renderSide(); },
    onMount: el => { ui.sideFocus = date; renderSide(); el.querySelector('[data-act="saveRot"]').onclick = saveDraft; el.querySelector('[data-act="delRot"]')?.addEventListener('click', delDraft); renderEditorBody(); },
  });
}
function renderEditorBody() {
  const box = $('#edBody'); if (!box) return;
  const { msgs, bad } = issues(draft);
  box.innerHTML = `
    <button class="btn block ghost hide-wide" id="edAn" style="margin-bottom:10px">${I.chart}팀원 로테이션 분석 보기 (최근 · 1개월 · 3개월)</button>
    ${SLOTS.map(s => { const id = draft[s.k]; return `<button class="slot ${id && bad.has(id) ? 'warn' : ''}" data-slot="${s.k}"><div class="lbl"><b>${s.cam}</b><i>${s.pos || (s.k === 'text' ? '자막' : '프로듀서')}${s.optional ? ' · 선택' : ''}</i></div><div class="v ${id ? '' : 'none'}">${id ? esc(nameOf(id)) : '선택 안 함'}</div><span class="chev">${I.chev}</span></button>`; }).join('')}
    ${MULTI.map(mm => { const ids = draft[mm.k] || []; return `<button class="slot" data-slot="${mm.k}"><div class="lbl"><b>${mm.label}</b><i>여러 명 선택</i></div><div class="v ${ids.length ? '' : 'none'}">${ids.length ? ids.map(id => `<span class="chip ${mm.k === 'absent' ? 'absent' : 'spare'}">${esc(nameOf(id))}</span>`).join('') : '없음'}</div><span class="chev">${I.chev}</span></button>`; }).join('')}
    <label class="f">메모 (선택)</label><input class="input" id="memo" placeholder="예: 성탄 특별예배, 장비 점검 등" value="${esc(draft.memo || '')}">
    ${msgs.length ? `<div style="margin-top:12px;display:flex;flex-wrap:wrap;gap:6px">${msgs.map(t => `<span class="chip warn">⚠︎ ${esc(t)}</span>`).join('')}</div>` : ''}`;
  box.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => openPicker(b.dataset.slot));
  $('#edAn').onclick = () => openAnalysis(draft.date, draft.date);
  $('#memo').oninput = e => draft.memo = e.target.value;
}
function lineupKey(r) { return JSON.stringify([...SLOTS.map(s => r[s.k] || ''), [...(r.spare || [])].sort(), [...(r.absent || [])].sort()]); }
async function saveDraft() {
  const prev = D().rotations[draft.date];
  if (prev?.notifiedAt && lineupKey(prev) !== lineupKey(draft)) draft.changedAt = Date.now();
  try { await store.saveRotation(draft); closeSheet(); toast('저장했어요'); } catch (e) { toast('저장 실패: ' + e.message); }
}
async function delDraft() {
  if (!await confirmBox(`${dotDate(draft.date)} 로테이션을 삭제할까요?`, '삭제', true)) return;
  await store.deleteRotation(draft.date); closeSheet(); toast('삭제했어요');
}

/* ── 이름 선택 시트 ── */
function openPicker(k) {
  const slot = SLOTS.find(s => s.k === k), multi = MULTI.find(m => m.k === k);
  const title = slot ? `${slot.cam}${slot.pos ? ' · ' + slot.pos : ''}` : multi.label;
  let sel = multi ? [...(draft[k] || [])] : draft[k];
  let q = '';
  const monthCounts = countsFor(rotationsOfMonth(ymOf(draft.date)).filter(r => r.date !== draft.date));
  const an = analyze(draft.date).data;
  const el = openSheet({
    title, body: `<div class="row" style="margin-bottom:10px"><div class="searchbox grow" style="margin:0">${I.search}<input class="input" id="pq" placeholder="이름 검색"></div><button class="btn hide-wide" id="pkAn">${I.chart}분석</button></div><div id="pl"></div>
      <div class="grp">용병</div>
      <div class="card" style="padding:12px">
        <div class="row"><input class="input grow" id="guestName" placeholder="용병 이름 입력" maxlength="20" enterkeyhint="done"><button class="btn primary" id="guestAdd">${multi ? '추가' : '선택'}</button></div>
        <div id="guestChips" class="row" style="flex-wrap:wrap;gap:6px;margin-top:10px"></div>
        <div class="muted small" style="margin-top:8px">명단에 저장되지 않고 이 날짜 로테이션에만 이름이 들어가요.</div>
      </div>`,
    foot: multi ? `<button class="btn grow" data-act="clr">모두 해제</button><button class="btn primary grow" data-act="ok">완료</button>` : `<button class="btn grow" data-act="clr">비우기 ( - )</button>`,
  });
  const where = () => { const w = {}; SLOTS.forEach(s => { if (draft[s.k] && s.k !== k) (w[draft[s.k]] ||= []).push(s.pos || s.cam); }); return w; };
  const draw = () => {
    const w = where(); const absent = new Set(draft.absent || []), spare = new Set(draft.spare || []);
    const list = membersSorted().filter(m => !q || m.name.includes(q));
    const fits = m => slot && (m.roles || []).includes(slot.tag);
    const groups = slot ? [
      ['추천 · 가능 포지션', list.filter(m => m.active && fits(m))],
      ['팀원', list.filter(m => m.active && !fits(m))],
      ['비활동', list.filter(m => !m.active)],
    ] : [['팀원', list.filter(m => m.active)], ['비활동', list.filter(m => !m.active)]];
    $('#pl', el).innerHTML = groups.filter(g => g[1].length).map(([g, ms]) => `<div class="grp">${g}</div>` + ms.map(m => {
      const on = multi ? sel.includes(m.id) : sel === m.id;
      const badges = [];
      if (w[m.id]) badges.push(`<span class="chip warn">${esc(w[m.id].join(', '))} 배정됨</span>`);
      if (k !== 'absent' && absent.has(m.id)) badges.push('<span class="chip absent">불참</span>');
      if (k !== 'spare' && spare.has(m.id)) badges.push('<span class="chip spare">예비/휴가</span>');
      if (k === 'absent' && w[m.id]) badges.length = 0, badges.push(`<span class="chip warn">${esc(w[m.id].join(', '))} 배정됨</span>`);
      (m.roles || []).forEach(t => badges.push(`<span class="chip tag">${esc(t)}</span>`));
      const c = monthCounts[m.id]?.n || 0;
      const a = an[m.id], pn = slot ? POS_NAME[slot.k] : null;
      const anLine = a?.last ? `<div class="pk-an">최근 <b>${a.last.pos.join('·')}</b> ${dotDate(a.last.date).slice(5)}${pn ? ` · 3개월 ${pn} <b>${a.m3.c[pn] || 0}회</b>${a.m3.n ? ` (${pct(a.m3.c[pn] || 0, a.m3.n)}%)` : ''}` : ` · 3개월 ${a.m3.n}회`}</div>` : '<div class="pk-an">최근 기록 없음</div>';
      return `<button class="pick ${on ? 'on' : ''} ${(!m.active || absent.has(m.id)) && k !== 'absent' ? 'dim' : ''}" data-id="${m.id}">
        ${multi ? `<span class="chk">${on ? I.check : ''}</span>` : ''}
        <div class="grow"><div class="nm">${esc(m.name)} ${m.age ? `<span class="muted small">${esc(m.age)}</span>` : ''} ${m.note && m.note.length < 8 ? `<span class="muted small">· ${esc(m.note)}</span>` : ''}</div>${anLine}${badges.length ? `<div class="meta">${badges.join('')}</div>` : ''}</div>
        <span class="cnt">이달 ${c}회</span>
        ${!multi && on ? `<span>${I.check}</span>` : ''}
      </button>`;
    }).join('')).join('') || '<div class="empty">검색 결과가 없어요</div>';
    $('#pl', el).querySelectorAll('.pick').forEach(b => b.onclick = () => {
      const id = b.dataset.id;
      if (multi) { sel = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]; draw(); }
      else { draft[k] = id; closeSheet(el); renderEditorBody(); }
    });
    const gs = [...new Set([...(multi ? sel : [sel]).filter(isGuest), ...recentGuests()])];
    $('#guestChips', el).innerHTML = gs.length ? gs.map(g => { const on = multi ? sel.includes(g) : sel === g; return `<button class="chip ${on ? 'spare' : ''}" data-g="${esc(g)}" style="padding:6px 12px;font-size:13.5px">${on ? '✓ ' : ''}${esc(guestName(g))}</button>`; }).join('') : '';
    $('#guestChips', el).querySelectorAll('[data-g]').forEach(b => b.onclick = () => pickGuest(b.dataset.g, true));
  };
  const pickGuest = (g, toggle) => {
    if (multi) { sel = sel.includes(g) ? (toggle ? sel.filter(x => x !== g) : sel) : [...sel, g]; draw(); }
    else { draft[k] = g; closeSheet(el); renderEditorBody(); }
  };
  draw();
  $('#pkAn', el).onclick = () => openAnalysis(draft.date, draft.date);
  $('#pq', el).oninput = e => { q = e.target.value.trim(); draw(); };
  el.querySelector('[data-act="clr"]').onclick = () => { if (multi) { sel = []; draw(); } else { draft[k] = null; closeSheet(el); renderEditorBody(); } };
  el.querySelector('[data-act="ok"]')?.addEventListener('click', () => { draft[k] = sel; closeSheet(el); renderEditorBody(); });
  const addGuest = () => {
    const name = $('#guestName', el).value.trim().replace(/\(용병\)$/, '').trim(); if (!name) return toast('용병 이름을 입력해 주세요');
    $('#guestName', el).value = ''; pickGuest(GUEST + name, false);
  };
  $('#guestAdd', el).onclick = addGuest;
  $('#guestName', el).onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addGuest(); } };
}

/* ── 주간 공지 ── */
let cardBlob = null, cardCanvas = null;
function pickWeekDefault() {
  const dates = allDates(); if (!dates.length) return null;
  const up = upcomingSunday();
  return dates.find(d => d >= up) || dates.find(d => d >= todayISO()) || dates.at(-1);
}
function renderWeek() {
  ui.weekDate ||= pickWeekDefault();
  if (!ui.weekDate) return myBannerHTML() + `<div class="card empty">먼저 월별 로테이션을 입력해 주세요</div>`;
  const ym = ymOf(ui.weekDate);
  const rots = rotationsOfMonth(ym);
  const [y, m] = ym.split('-');
  return `
    <div class="monthnav">
      <button class="iconbtn" data-act="wym" data-v="-1">${I.left}</button>
      <div class="title"><small>${y}년</small>${Number(m)}월 공지</div>
      <button class="iconbtn" data-act="wym" data-v="1">${I.right}</button>
    </div>
    <div class="row" style="margin-bottom:10px"><div class="seg"><button class="${ui.weekMode === 'week' ? 'on' : ''}" data-act="wmode" data-v="week">주간 1장</button><button class="${ui.weekMode === 'month' ? 'on' : ''}" data-act="wmode" data-v="month">이 달 전체</button></div></div>
    ${ui.weekMode === 'week' ? `<div class="datestrip">${rots.map(r => `<button class="dchip ${r.date === ui.weekDate ? 'on' : ''}" data-act="wdate" data-v="${r.date}"><b>${dotDate(r.date).slice(5)}</b><span>${dow(r.date)}요일</span></button>`).join('')}</div>` : ''}
    <div class="preview" id="preview"><div class="muted">이미지 만드는 중…</div></div>
    <div class="sharebar">
      <button class="btn kakao wide" data-act="shareImg">${I.kakao}카카오톡으로 공유</button>
      <button class="btn" data-act="saveImg">${I.down}이미지 저장</button>
      <button class="btn" data-act="copyImg">${I.copy}이미지 복사</button>
      ${ui.weekMode === 'week' ? `<button class="btn ghost wide" style="height:42px;font-size:14px" data-act="copyText">${I.text}텍스트로 복사 (카톡 메시지용)</button>` : ''}
    </div>
    <p class="muted small" style="margin:12px 4px">휴대폰: <b>카카오톡으로 공유</b> → 공유 목록에서 카카오톡 → 방 선택. PC: <b>이미지 복사</b> 후 카톡 PC 대화창에 붙여넣기.</p>`;
}
async function mountWeek() {
  const box = $('#preview'); if (!box || !ui.weekDate) return;
  cardBlob = null;
  await fontsReady();
  const st = D().settings;
  if (ui.weekMode === 'month') cardCanvas = drawMonthImage(ymOf(ui.weekDate), st);
  else { const r = D().rotations[ui.weekDate]; if (!r) { box.innerHTML = '<div class="muted">해당 날짜 데이터가 없어요</div>'; return; } cardCanvas = drawCardImage(r, st); }
  const url = cardCanvas.toDataURL('image/png');
  box.innerHTML = `<img src="${url}" alt="포지션 공지 이미지">`;
  cardCanvas.toBlob(b => cardBlob = b, 'image/png');
}
let fontsP;
function fontsReady() {
  fontsP ||= Promise.race([Promise.all(['400', '600', '700', '800'].map(w => document.fonts?.load(`${w} 20px Pretendard`))), new Promise(r => setTimeout(r, 1500))]).catch(() => {});
  return fontsP;
}
const FONT = `Pretendard, "Apple SD Gothic Neo", "Noto Sans KR", "Noto Sans CJK KR", sans-serif`;
const CARD = { w: 760, head: 78, row: 62 };
function cardHeight() { return CARD.head + CARD.row * 8; }
function drawCard(ctx, x, y, r, st) {
  const { w, head, row } = CARD, c1 = w * 0.25, c2 = w * 0.25, c3 = w * 0.5, h = cardHeight();
  const line = '#d9d4c8', ink = '#1c1b1f', sub = '#55535c';
  ctx.save();
  // 외곽
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fillStyle = '#fff'; ctx.fill(); ctx.clip();
  // 헤더
  ctx.fillStyle = '#f6c445'; ctx.fillRect(x, y, w, head);
  ctx.fillStyle = ink; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.font = `800 28px ${FONT}`; ctx.fillText(`${dotDate(r.date)} (${dow(r.date)})`, x + (c1 + c2) / 2, y + head / 2 + 1);
  ctx.font = `700 26px ${FONT}`; ctx.fillText(st.cardTitle || DEFAULT_SETTINGS.cardTitle, x + c1 + c2 + c3 / 2, y + head / 2 + 1);
  // 행
  const rows = [
    ['PD', null, r.pd], ['Cam1', 'Main1', r.main1], ['Cam2', 'Main2', r.main2], ['Cam3', 'L-Moving', r.cam3],
    ['Cam4', 'R-Moving', r.cam4], ['Cam5, 6', 'PTZ', r.ptz], ['Cam7', 'Jib', r.jib], ['Text', null, r.text],
  ];
  rows.forEach(([a, b, id], i) => {
    const ry = y + head + i * row, cy = ry + row / 2 + 1;
    if (i % 2 === 1) { ctx.fillStyle = '#faf8f3'; ctx.fillRect(x, ry, w, row); }
    ctx.fillStyle = sub; ctx.font = `600 23px ${FONT}`;
    if (b) { ctx.fillText(a, x + c1 / 2, cy); ctx.fillText(b, x + c1 + c2 / 2, cy); }
    else { ctx.font = `700 23px ${FONT}`; ctx.fillStyle = ink; ctx.fillText(a, x + (c1 + c2) / 2, cy); }
    ctx.fillStyle = id ? ink : '#a3a1a9'; ctx.font = `${id ? 800 : 500} 27px ${FONT}`;
    ctx.fillText(id ? cardName(id) : '-', x + c1 + c2 + c3 / 2, cy);
    ctx.strokeStyle = line; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, ry); ctx.lineTo(x + w, ry); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + c1 + c2, ry); ctx.lineTo(x + c1 + c2, ry + row); ctx.stroke();
    if (b) { ctx.beginPath(); ctx.moveTo(x + c1, ry); ctx.lineTo(x + c1, ry + row); ctx.stroke(); }
  });
  ctx.restore();
  ctx.strokeStyle = '#cfc9bb'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.stroke();
}
function makeCanvas(w, h, scale = 2) {
  const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale;
  const ctx = c.getContext('2d'); ctx.scale(scale, scale); return [c, ctx];
}
function drawFooter(ctx, W, y, st) {
  if (!st.footer) return;
  ctx.fillStyle = '#8a8792'; ctx.font = `600 17px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(st.footer, W / 2, y);
}
function drawCardImage(r, st) {
  const P = 32, W = CARD.w + P * 2, H = cardHeight() + P * 2 + (st.footer ? 34 : 0);
  const [c, ctx] = makeCanvas(W, H);
  ctx.fillStyle = '#f4f2ec'; ctx.fillRect(0, 0, W, H);
  drawCard(ctx, P, P, r, st);
  drawFooter(ctx, W, H - P / 2 - 12, st);
  return c;
}
function drawMonthImage(ym, st) {
  const rots = rotationsOfMonth(ym); const [y, m] = ym.split('-');
  const P = 36, G = 28, cols = rots.length > 1 ? 2 : 1, rowsN = Math.max(1, Math.ceil(rots.length / cols)), T = 74;
  const W = P * 2 + cols * CARD.w + (cols - 1) * G, H = P * 2 + T + rowsN * cardHeight() + (rowsN - 1) * G + (st.footer ? 34 : 0);
  const [c, ctx] = makeCanvas(W, H, rots.length > 4 ? 1.5 : 2);
  ctx.fillStyle = '#f4f2ec'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#f2a96b'; ctx.beginPath(); ctx.roundRect(P, P, W - P * 2, T - 16, 14); ctx.fill();
  ctx.fillStyle = '#1c1b1f'; ctx.font = `800 32px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(`${st.teamName} ${y}.${m} 로테이션`, W / 2, P + (T - 16) / 2 + 1);
  rots.forEach((r, i) => drawCard(ctx, P + (i % cols) * (CARD.w + G), P + T + Math.floor(i / cols) * (cardHeight() + G), r, st));
  drawFooter(ctx, W, H - P / 2 - 12, st);
  return c;
}
function fileName() {
  return ui.weekMode === 'month' ? `방송팀_${ymOf(ui.weekDate).replace('-', '')}_로테이션.png` : `방송팀_포지션_${ui.weekDate.replaceAll('-', '')}.png`;
}
function downloadBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function shareImage() {
  if (!cardBlob) return toast('이미지를 준비 중이에요. 잠시 후 다시 눌러주세요');
  shareBlob(cardBlob, fileName());
}
function shareBlob(blob, name) {
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') { downloadBlob(blob, name); toast('공유가 안 돼서 이미지로 저장했어요'); } });
  } else { downloadBlob(blob, name); toast('이 브라우저는 바로 공유가 안 돼요. 저장된 이미지를 카톡으로 보내주세요'); }
}
async function copyImage() {
  if (!cardBlob) return toast('이미지를 준비 중이에요');
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardBlob })]); toast('이미지를 복사했어요. 카톡 대화창에 붙여넣기 하세요'); }
  catch { toast('이 브라우저는 이미지 복사를 지원하지 않아요. 이미지 저장을 이용해 주세요'); }
}
function weekText(r) {
  const st = D().settings;
  const L = [`[${st.cardTitle}] ${dotDate(r.date)} (${dow(r.date)})`, '', `PD : ${nameOf(r.pd) || '-'}`];
  SLOTS.slice(1, 7).forEach(s => L.push(`${s.cam} ${s.pos} : ${nameOf(r[s.k]) || '-'}`));
  L.push(`Text : ${nameOf(r.text) || '-'}`);
  if (r.memo) L.push('', `📌 ${r.memo}`);
  return L.join('\n');
}
async function copyText(t, msg = '복사했어요') {
  try { await navigator.clipboard.writeText(t); toast(msg); }
  catch { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast(msg); }
}

/* ── 팀원 ── */
function renderMembers() {
  const yearCounts = countsFor(Object.values(D().rotations).filter(r => r.date.startsWith(todayISO().slice(0, 4))));
  const q = ui.memQuery;
  const all = membersSorted();
  if (!['all', 'active', 'off'].includes(ui.memFilter)) ui.memFilter = 'active';
  const f = { all: () => true, active: m => m.active, off: m => !m.active }[ui.memFilter];
  const list = all.filter(f).filter(m => !q || m.name.includes(q) || (m.phone || '').includes(q));
  const n = k => all.filter({ all: () => true, active: m => m.active, off: m => !m.active }[k]).length;
  return `
    <div class="row" style="margin:6px 0 12px"><div style="font-size:22px;font-weight:800;letter-spacing:-.02em" class="grow">팀원 명단</div><span class="muted small">${all.length}명</span>${can.editMembers() ? `<button class="btn sm ghost" data-act="bulkMembers" style="margin-left:8px">${I.people}한 번에 추가</button>` : ''}${can.manageUsers() ? `<button class="btn sm ghost" data-act="bulkUsers" style="margin-left:6px">${I.key}계정 만들기</button>` : ''}</div>
    <div class="searchbox">${I.search}<input class="input" id="memq" placeholder="이름·연락처 검색" value="${esc(q)}"></div>
    <div class="seg" style="margin-bottom:12px">${[['active', '활동'], ['off', '비활동'], ['all', '전체']].map(([k, l]) => `<button class="${ui.memFilter === k ? 'on' : ''}" data-act="memf" data-v="${k}">${l} ${n(k)}</button>`).join('')}</div>
    <div id="memBody">
    <div class="card list">${list.map(m => `
      <div class="mem ${m.active ? '' : 'off'}">
        <button class="row grow" style="text-align:left;gap:12px" data-act="openMember" data-v="${m.id}">
          <div class="av ${['leader', 'subleader', 'pastor'].includes(titleOf(m)) ? 'leader' : ''}">${esc(m.name[0])}</div>
          <div class="grow">
            <div class="nm"><span>${esc(m.name)}</span>${m.age ? `<span class="age">${esc(m.age)}또래</span>` : ''}${titleOf(m) ? `<span class="chip warn" style="font-size:11.5px;padding:1px 8px">${ROLES[titleOf(m)]}</span>` : ''}${m.note && !TITLE_WORD.test(m.note.trim()) ? `<span class="chip" style="font-size:11.5px;padding:1px 8px">${esc(m.note)}</span>` : ''}</div>
            <div class="sub">${m.phone ? esc(m.phone) : '<span style="color:var(--mute)">연락처 없음</span>'} · 올해 ${yearCounts[m.id]?.n || 0}회 ${(m.roles || []).map(t => `<span class="chip tag">${esc(t)}</span>`).join('')}${acctsReady() ? (acctOf(m) ? ` <span class="chip ok" style="font-size:11px;padding:1px 7px">${I.key}${esc(acctOf(m).loginId)}</span>` : ' <span class="chip" style="font-size:11px;padding:1px 7px;opacity:.7">계정 없음</span>') : ''}</div>
          </div>
        </button>
        <div class="mem-acts">
          <button class="btn sm" data-act="openMember" data-v="${m.id}">${can.editMembers() ? '수정' : '정보'}</button>
          <button class="btn sm" data-act="memberAn" data-v="${m.id}">${I.chart}분석</button>
          ${m.phone ? `<a class="callbtn" href="tel:${esc(m.phone.replace(/\D/g, ''))}" aria-label="전화">${I.phone}</a>` : ''}
        </div>
      </div>`).join('') || '<div class="empty">해당하는 팀원이 없어요</div>'}</div>
    ${can.manageUsers() && orphanAccts().length ? `<div class="section-title">명단에 없는 계정 <span class="muted small" style="font-weight:600;margin-left:6px">${orphanAccts().length}개 · 명단에 추가하거나 팀에서 빼주세요</span></div>
    <div class="card list">${orphanAccts().map(u => `<div class="li" style="flex-wrap:wrap"><div class="grow"><b>${esc(u.name)}</b> <span class="role ${u.role}">${ROLES[u.role]}</span><div class="d">아이디 ${esc(u.loginId)}</div></div>
      ${can.editMembers() ? `<button class="btn sm ghost" data-act="orphanAdd" data-v="${u.uid}">명단에 추가</button>` : ''}${canManage(u) ? `<button class="btn sm danger" data-act="delUser" data-v="${u.uid}" data-n="${esc(u.name)}">팀에서 빼기</button>` : ''}</div>`).join('')}</div>` : ''}
    ${can.manageUsers() ? `<div class="muted small" style="margin:10px 4px">${I.key} 표시는 로그인 계정이 있는 팀원이에요. 팀원 <b>수정</b>에서 계정을 만들거나 뺄 수 있고, 직책을 바꾸면 계정 역할도 같이 바뀌어요.</div>` : ''}
    </div>`;
}
// ── 팀원 명단 ↔ 로그인 계정 (교역자·팀장·관리자) ──
let teamAccts = null, teamAcctsFor = null, teamAcctsP = null, allAccts = [];
async function loadTeamAccts(force) {
  if (!can.manageUsers()) return;
  if (!force && teamAccts && teamAcctsFor === store.teamId) return;
  if (teamAcctsP) return teamAcctsP;
  const t = store.teamId;
  teamAcctsP = store.listAllUsers().then(all => { if (t === store.teamId) { allAccts = all; teamAccts = all.filter(u => u.teams[t]).map(u => ({ ...u, role: u.teams[t] })); teamAcctsFor = t; } }).catch(e => { teamAccts = []; teamAcctsFor = t; console.warn(e); }).finally(() => { teamAcctsP = null; });
  await teamAcctsP;
  if (ui.tab === 'members' && store.teamId === t) { const y = window.scrollY; rerender(); window.scrollTo(0, y); }
  syncMemberTitles();
}
const acctsReady = () => teamAccts && teamAcctsFor === store.teamId;
// 이 팀엔 없지만 같은 이름으로 이미 있는 계정 (다른 팀 소속이거나 팀 미배정)
const sameNameAcct = m => acctsReady() ? allAccts.find(u => u.role !== 'owner' && !u.teams[store.teamId] && u.name === m.name) : null;
const acctOf = m => acctsReady() ? teamAccts.find(u => u.memberIds?.[store.teamId] === m.id) || teamAccts.find(u => u.name === m.name) : null;
const orphanAccts = () => acctsReady() ? teamAccts.filter(u => !(u.memberIds?.[store.teamId] && D().members[u.memberIds[store.teamId]]) && !Object.values(D().members).some(m => m.name === u.name)) : [];
// '유채현04', '전우진05 성도', '은혜' 처럼 한 줄(또는 쉼표)에 한 명씩 → 이름 / 또래 / 비고
function parseMemberLines(txt) {
  return txt.split(/[\n,]+/).map(x => x.trim()).filter(Boolean).map(x => {
    const m = x.match(/^([^\d(]+?)\s*(\d{4}|\d{2})?(?:\s+(.*))?$/) || [, x, '', ''];
    return { name: m[1].trim(), age: (m[2] || '').slice(-2), note: (m[3] || '').replace(/^[·\-\s]+/, '').trim() };
  }).filter(r => r.name);
}
function openBulkMembers() {
  const el = openSheet({
    title: '명단 한 번에 추가', wide: true,
    body: `<p class="muted small" style="margin:-4px 2px 10px">한 줄에 한 명씩 <b>이름+또래</b>로 적어주세요. 예: <b>유채현04</b>, <b>전우진05 성도</b>(뒤 글자는 비고), <b>은혜</b>(또래 없음). 연락처 등은 나중에 각자 수정할 수 있어요.</p>
      <textarea class="input" id="bmTxt" rows="8" style="height:auto;padding:10px;line-height:1.5" placeholder="유채현04&#10;이종원98&#10;은혜"></textarea>
      <div id="bmPrev" style="margin-top:10px"></div><div class="err" id="bmErr"></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="bmGo" disabled>추가</button>`,
  });
  const names = new Set(Object.values(D().members).map(m => m.name));
  let rows = [];
  const prev = () => {
    rows = parseMemberLines($('#bmTxt', el).value);
    $('#bmPrev', el).innerHTML = rows.length ? `<div class="muted small" style="margin:0 2px 6px">${rows.length}명 · 이미 명단에 있는 이름은 건너뛰어요</div><div class="card list">${rows.map(r => `<div class="li" style="gap:10px;${names.has(r.name) ? 'opacity:.45' : ''}"><b style="min-width:70px">${esc(r.name)}</b><span class="muted small">${r.age ? r.age + '또래' : '또래 없음'}${r.note ? ' · ' + esc(r.note) : ''}${names.has(r.name) ? ' · 이미 있음' : ''}</span></div>`).join('')}</div>` : '';
    const n = rows.filter(r => !names.has(r.name)).length;
    $('#bmGo', el).disabled = !n; $('#bmGo', el).textContent = n ? `${n}명 추가` : '추가';
  };
  $('#bmTxt', el).oninput = prev;
  $('#bmGo', el).onclick = async () => {
    const add = rows.filter((r, i) => !names.has(r.name) && rows.findIndex(x => x.name === r.name) === i);
    $('#bmGo', el).disabled = true;
    let order = Object.keys(D().members).length, ok = 0;
    try {
      for (const r of add) { await store.saveMember({ id: uid('m_'), name: r.name, age: r.age, phone: '', note: r.note, roles: [], type: '팀원', active: true, order: order++ }); ok++; }
      closeSheet(el); toast(`${ok}명을 명단에 추가했어요`);
    } catch (e) { $('#bmErr', el).textContent = `${ok}명 추가 후 실패: ${e.message}`; $('#bmGo', el).disabled = false; }
  };
}
// 명단 직책 → 연결된 계정 역할
async function syncAccountRole(m) {
  if (!can.manageUsers()) return '저장했어요 · 계정 역할은 팀장·교역자가 설정 → 계정 관리에서 바꿔주세요';
  try {
    const u = (await store.listUsers()).find(x => x.memberIds?.[store.teamId] === m.id || x.name === m.name);
    if (!u) return null;
    const want = m.title || 'member';
    if (u.role === want) return null;
    if (u.uid === store.user.uid || !canManage(u) || !roleOpts().includes(want)) return `저장했어요 · ${u.name}님의 계정 역할(${ROLES[u.role]})은 바꿀 권한이 없어요`;
    await store.setTeamRole(u.uid, store.teamId, want);
    return `저장했어요 · ${u.name}님의 계정 역할도 ${ROLES[want]}(으)로 바꿨어요`;
  } catch (e) { return '저장했어요 · 계정 역할 변경 실패: ' + e.message; }
}
// 계정 역할 → 명단 직책 (계정 역할이 기준. 팀장·교역자가 팀원·설정 화면을 열 때 맞춰줌)
const titleSynced = new Set();
async function syncMemberTitles(force) {
  const t = store.teamId;
  if (!t || !can.editMembers() || !store.ready || (!force && titleSynced.has(t))) return;
  titleSynced.add(t);
  try {
    const users = await store.listUsers(); if (t !== store.teamId) return;
    for (const u of users) {
      const m = D().members[u.memberIds?.[t]] || Object.values(D().members).find(x => x.name === u.name);
      const want = u.role === 'member' ? '' : u.role;
      if (m && m.title !== want) await store.saveMember({ ...m, title: want });
    }
  } catch (e) { console.warn('title sync', e); }
}
function openMemberEditor(id) {
  const isNew = !id; const editable = can.editMembers();
  let m = isNew ? { id: uid('m_'), name: '', age: '', phone: '', note: '', roles: [], type: '팀원', active: true, order: Object.keys(D().members).length } : clone(member(id));
  const ro = editable ? '' : 'readonly';
  const mg = can.manageUsers(), acct = !isNew && mg ? acctOf(m) : null;
  if (mg && !acctsReady()) loadTeamAccts();
  const acctHTML = !mg ? '' : `<div class="section-title" style="margin-top:18px"><span style="display:inline-flex;align-items:center">${I.key}로그인 계정</span></div>${
    !isNew && !acctsReady() ? '<div class="card" style="padding:12px 14px"><span class="muted small">계정 정보를 불러오는 중… 잠시 후 다시 열어주세요</span></div>'
    : acct ? `<div class="card li" style="flex-wrap:wrap;gap:8px"><div class="grow"><b>아이디 ${esc(acct.loginId)}</b> <span class="role ${acct.role}">${ROLES[acct.role]}</span>
        <div class="d">역할은 위 직책과 같이 바뀌어요${Object.keys(acct.teams).length > 1 ? ` · 다른 팀: ${Object.entries(acct.teams).filter(([t]) => t !== store.teamId).map(([t, r]) => `${esc(teamName(t))}(${ROLES[r]})`).join(', ')}` : ''}</div></div>
        ${canManage(acct) ? `${store.mode === 'local' ? `<button type="button" class="btn sm ghost" data-act="resetUserPw" data-v="${acct.uid}">비번 초기화</button>` : ''}<button type="button" class="btn sm danger" id="maOut">계정에서 이 팀 빼기</button>` : '<span class="muted small">이 계정은 바꿀 권한이 없어요</span>'}</div>`
    : `${sameNameAcct(m) ? `<div class="card li" style="flex-wrap:wrap;gap:8px;margin-bottom:8px;border-color:var(--accent)"><div class="grow"><b>같은 이름의 계정이 있어요 · 아이디 ${esc(sameNameAcct(m).loginId)}</b>
        <div class="d">${Object.keys(sameNameAcct(m).teams).length ? '다른 팀: ' + Object.entries(sameNameAcct(m).teams).map(([t, r]) => `${esc(teamName(t))}(${ROLES[r]})`).join(', ') : '아직 어느 팀에도 배정되지 않은 계정'} · 같은 사람이면 이 팀에 연결하세요</div></div>
        <button type="button" class="btn sm primary" id="maLink">이 팀에 연결</button></div>` : ''}<div class="card" style="padding:12px 14px"><div class="muted small" style="margin-bottom:8px">아직 계정이 없어요. 아이디와 초기 비밀번호를 넣고 저장하면 계정이 만들어져요 (비워두면 명단만 저장).</div>
        <div class="row" style="gap:8px"><input class="input grow" id="maId" placeholder="아이디" autocapitalize="off" value="${esc((m.name || '').replace(/\s.*$/, ''))}"><input class="input grow" id="maPw" placeholder="초기 비밀번호 (6자 이상)" autocomplete="new-password"></div>
        <div class="muted small" style="margin-top:6px">이미 다른 팀에 있는 아이디면 그 계정에 이 팀이 추가돼요.</div></div>`}`;
  const el = openSheet({
    title: isNew ? '팀원 추가' : editable ? '팀원 정보' : esc(m.name),
    body: `
      <label class="f">이름 *</label><input class="input" id="mName" value="${esc(m.name)}" ${ro}>
      <div class="row" style="gap:10px">
        <div style="width:34%"><label class="f">또래 (연생)</label><input class="input" id="mAge" inputmode="numeric" maxlength="4" placeholder="예: 02" value="${esc(m.age)}" ${ro}></div>
        <div class="grow"><label class="f">연락처</label><input class="input" id="mPhone" inputmode="tel" placeholder="010-0000-0000" value="${esc(m.phone)}" ${ro}></div>
      </div>
      <label class="f">직책 <span style="font-weight:500">(교역자도 여기서 · 계정이 있으면 계정 역할도 같이 바뀌어요)</span></label>
      <select class="input" id="mTitle" ${editable ? '' : 'disabled'}>${[['', '팀원'], ['subleader', '부팀장'], ['leader', '팀장'], ['pastor', '교역자']].map(([v, l]) => `<option value="${v}" ${titleOf(m) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="f">비고</label><input class="input" id="mNote" placeholder="예: 교환 학생, 결혼" value="${esc(TITLE_WORD.test((m.note || '').trim()) ? '' : m.note)}" ${ro}>
      <label class="f">가능 포지션 <span style="font-weight:500">(포지션 선택 시 추천에 사용)</span></label>
      <div class="tagpick" id="mRoles">${ROLE_TAGS.map(t => `<button type="button" class="${m.roles?.includes(t) ? 'on' : ''}" data-t="${t}" ${editable ? '' : 'disabled'}>${t}</button>`).join('')}</div>
      <div class="switch"><div><b>활동 중</b><div class="muted small">끄면 비활동으로 분류돼요 (기록은 유지)</div></div><button type="button" class="tgl ${m.active ? 'on' : ''}" id="mActive" ${editable ? '' : 'disabled'}></button></div>
      ${acctHTML}
      ${!isNew && m.phone ? `<div class="row" style="margin-top:14px"><a class="btn grow" href="tel:${esc(m.phone.replace(/\D/g, ''))}">${I.phone}전화</a><a class="btn grow" href="sms:${esc(m.phone.replace(/\D/g, ''))}">문자</a><button class="btn grow" id="mCopy">${I.copy}번호 복사</button></div>` : ''}`,
    foot: editable ? `${!isNew ? '<button class="btn danger" id="mDel">삭제</button>' : ''}<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="mSave">저장</button>` : `<button class="btn grow" data-close>닫기</button>`,
  });
  $('#mPhone', el).oninput = e => e.target.value = fmtPhone(e.target.value);
  $('#mCopy', el)?.addEventListener('click', () => copyText(m.phone, '번호를 복사했어요'));
  if (!editable) return;
  el.querySelectorAll('#mRoles button').forEach(b => b.onclick = () => b.classList.toggle('on'));
  $('#mActive', el).onclick = e => e.currentTarget.classList.toggle('on');
  if (isNew && mg) { const n = $('#mName', el), i = $('#maId', el); n.addEventListener('input', () => { if (i && !i.dataset.touched) i.value = n.value.trim().replace(/\s.*$/, ''); }); i?.addEventListener('input', () => { i.dataset.touched = 1; }); }
  $('#maLink', el)?.addEventListener('click', async () => {
    const u = sameNameAcct(m), role = $('#mTitle', el).value || 'member';
    if (!roleOpts().includes(role)) return toast(`${ROLES[role]} 역할은 줄 권한이 없어요`);
    try { await store.setTeamRole(u.uid, store.teamId, role); closeSheet(el); toast(`${u.name}님 계정(${u.loginId})을 이 팀 ${ROLES[role]}(으)로 연결했어요`); loadTeamAccts(true); }
    catch (e) { toast('연결 실패: ' + e.message); }
  });
  $('#maOut', el)?.addEventListener('click', async () => {
    if (!await confirmBox(`${acct.name}님 계정에서 이 팀(${D().settings.teamName})을 뺄까요?\n명단은 그대로 남고, 다른 팀이 없으면 로그인할 수 없게 돼요.`, '빼기', true)) return;
    try { await store.setTeamRole(acct.uid, store.teamId, null); closeSheet(el); toast('계정에서 이 팀을 뺐어요'); loadTeamAccts(true); } catch (e) { toast('실패: ' + e.message); }
  });
  $('#mSave', el).onclick = async () => {
    // 새 계정 입력 확인 (저장 전에)
    const pw = $('#maPw', el)?.value || '', newId = normId($('#maId', el)?.value || '');
    const role = $('#mTitle', el).value || 'member';
    if (pw) {
      if (!ID_RE.test(newId)) return toast(ID_MSG);
      if (newId === OWNER_ID) return toast('관리자 아이디와 같을 수 없어요');
      if (pw.length < 6) return toast('비밀번호는 6자 이상이어야 해요');
      if (!roleOpts().includes(role)) return toast(`${ROLES[role]} 역할의 계정은 만들 권한이 없어요`);
    }
    m.name = $('#mName', el).value.trim(); if (!m.name) return toast('이름을 입력해 주세요');
    if (Object.values(D().members).some(x => x.name === m.name && x.id !== m.id)) return toast('같은 이름의 팀원이 이미 있어요');
    m.age = $('#mAge', el).value.trim(); m.phone = fmtPhone($('#mPhone', el).value); m.note = $('#mNote', el).value.trim();
    m.roles = [...el.querySelectorAll('#mRoles button.on')].map(b => b.dataset.t);
    m.active = $('#mActive', el).classList.contains('on');
    const prevTitle = isNew ? '' : titleOf(member(m.id) || m); m.title = $('#mTitle', el).value;
    await store.saveMember(m); closeSheet(el);
    let msg = isNew ? '팀원을 추가했어요' : '저장했어요';
    if (m.title !== prevTitle && !isNew) msg = await syncAccountRole(m) || msg;
    if (pw) {
      try {
        const how = await store.createUser({ loginId: newId, pw, name: m.name, teams: { [store.teamId]: role }, memberIds: { [store.teamId]: m.id } });
        msg = how === 'added' ? `저장했어요 · 이미 있는 '${newId}' 계정에 이 팀을 추가했어요` : `저장했어요 · ${ROLES[role]} 계정(${newId})을 만들었어요`;
      } catch (e) { msg = '명단은 저장했지만 계정 만들기 실패: ' + e.message; }
      loadTeamAccts(true);
    }
    toast(msg);
  };
  const dropAcct = async () => { if (acct && canManage(acct)) { try { await store.setTeamRole(acct.uid, store.teamId, null); } catch {} loadTeamAccts(true); } };
  $('#mDel', el)?.addEventListener('click', async () => {
    const used = Object.values(D().rotations).filter(r => SLOTS.some(s => r[s.k] === m.id) || r.spare?.includes(m.id) || r.absent?.includes(m.id)).length;
    if (used) {
      const pick = await choiceBox(`${m.name}님은 로테이션 기록에 ${used}번 있어요.\n· 비활동으로 변경: 명단에 남고 목록에서만 뒤로 빠져요\n· 삭제: 명단에서 지워지고, 지난 로테이션 기록의 이름은 그대로 남아요`,
        [['cancel', '취소', ''], ['delete', '삭제', 'danger'], ['inactive', '비활동으로 변경', 'primary']]);
      if (pick === 'inactive') { m.active = false; await store.saveMember(m); closeSheet(el); toast('비활동으로 바꿨어요'); }
      if (pick === 'delete') {
        const tag = FORMER + m.name;
        for (const r of Object.values(D().rotations)) {
          let ch = false; const n = clone(r);
          SLOTS.forEach(s2 => { if (n[s2.k] === m.id) { n[s2.k] = tag; ch = true; } });
          ['spare', 'absent'].forEach(k2 => { if ((n[k2] || []).includes(m.id)) { n[k2] = n[k2].map(x => x === m.id ? tag : x); ch = true; } });
          if (ch) await store.saveRotation(n);
        }
        await store.deleteMember(m.id); closeSheet(el); toast('명단에서 삭제했어요 (지난 기록의 이름은 유지)'); await dropAcct();
      }
      return;
    }
    if (!await confirmBox(`${m.name}님을 명단에서 삭제할까요?${acct ? '\n로그인 계정에서도 이 팀이 빠져요.' : ''}`, '삭제', true)) return;
    await store.deleteMember(m.id); closeSheet(el); toast('삭제했어요'); await dropAcct();
  });
}

/* ── 설정 ── */
function renderSettings() {
  const u = store.user, st = D().settings;
  return `
    <div style="font-size:22px;font-weight:800;letter-spacing:-.02em;margin:6px 0 4px">설정</div>
    ${PUSH.configured() ? (() => { const st = PUSH.state(); const desc = { on: '이 기기에서 포지션 알림을 받고 있어요', ready: '켜면 포지션이 배정됐을 때 잠금화면으로 알려드려요', 'ios-home': '아이폰은 홈 화면에 추가한 앱에서 켤 수 있어요', denied: '알림이 차단됨 · 휴대폰 설정에서 허용해 주세요', unsupported: '이 브라우저는 푸시 알림을 지원하지 않아요' }[st];
      return `<div class="section-title">이 기기 알림</div><div class="card list"><div class="li"><span class="ic">${I.bell}</span><div class="grow"><b>포지션 알림 ${st === 'on' ? '켜짐' : '꺼짐'}</b><div class="d">${desc}</div></div>
        ${st === 'on' ? `<button class="btn sm" data-act="pushOff">끄기</button>` : st === 'ready' ? `<button class="btn sm primary" data-act="pushOn">켜기</button>` : st === 'ios-home' ? `<button class="btn sm" data-act="pushOn">방법</button>` : ''}</div>
        ${st === 'on' && can.editRotation() ? `<button class="li" data-act="pushTest"><span class="ic">${I.share}</span><div class="grow"><b>나에게 테스트 알림 보내기</b></div><span class="muted">${I.chev}</span></button>` : ''}</div>`; })() : ''}
    <div class="section-title">내 계정</div>
    <div class="card list">
      <div class="li"><span class="ic">${I.user}</span><div class="grow"><b>${esc(u.name)}</b><div class="d">아이디 ${esc(u.loginId)} · ${ROLES[u.role]}</div></div></div>
      ${li('changePw', I.key, '비밀번호 변경', '')}
      ${li('logout', I.logout, '로그아웃', '')}
    </div>
    ${can.owner() ? `<div class="card list" style="margin-top:14px">${li('adminHome', I.people, '전체 관리 화면으로', '모든 방송팀 · 전체 계정 관리')}</div>` : ''}
    ${can.manageUsers() ? `<div class="muted small" style="margin:14px 4px 0">로그인 계정은 <b>팀원</b> 탭에서 명단과 함께 관리해요. 팀원을 눌러 <b>수정</b> → 로그인 계정에서 만들거나 뺄 수 있어요.</div>` : ''}
    ${can.owner() ? `
    <div class="section-title">팀 설정</div>
    <div class="card list">${li('editTexts', I.pen, '팀 이름 · 예배 요일 · 카드 문구', `${svcDayName()} · ${esc(st.teamName)} / ${esc(st.cardTitle)}${st.footer ? ' / ' + esc(st.footer) : ''}`)}</div>` : ''}
    ${can.editRotation() ? `<div class="section-title">데이터</div>
    <div class="card list">
      ${li('exportJson', I.down, '백업 파일 내보내기 (JSON)', '전체 데이터를 파일로 저장')}
      ${li('exportCsv', I.file, '시트 형식으로 내보내기 (CSV)', '엑셀·구글 시트에서 열 수 있어요')}
      ${can.editMembers() ? li('importNames', I.upload, '로테이션 기록 가져오기 (이름 기준)', '정리된 기록 파일을 더해요 · 이미 있는 날짜는 건너뜀') : ''}
      ${can.owner() ? li('importJson', I.upload, '백업 파일 가져오기', '현재 데이터를 파일 내용으로 교체') : ''}
      ${can.owner() && store.teamId === MAIN_TEAM ? li('resetSeed', I.file, '기존 시트 데이터로 되돌리기', '2026.01~11 원본 로테이션 + 명단') : ''}
    </div>` : ''}
    <div class="section-title">연결 상태</div>
    <div class="card" style="padding:14px;font-size:13.5px">
      ${store.mode === 'local' ? `<b>로컬 모드</b><div class="muted" style="margin-top:4px">데이터와 계정이 이 기기 브라우저에만 저장돼요. 팀장·부팀장이 각자 폰에서 같은 데이터를 쓰려면 README의 <b>Firebase 연결</b>을 진행해 주세요.</div>` : `<b>클라우드 모드 (Firebase)</b><div class="muted" style="margin-top:4px">모든 기기에서 같은 데이터가 실시간으로 공유돼요.</div>`}
    </div>
    ${contactHTML()}
    <p class="muted small" style="text-align:center;margin:22px 0 4px">VISION FILM CREW · SLS 방송팀 관리 시스템</p>`;
}
async function changeUserRole(sel) {
  const uid2 = sel.dataset.uid, role = sel.value, name = sel.closest('.li')?.querySelector('b')?.textContent || '';
  if (!await confirmBox(`${name}님의 역할을 ${ROLES[role]}(으)로 바꿀까요?`, '변경')) { loadUserList(); return; }
  try { await store.setTeamRole(uid2, store.teamId, role); syncMemberTitles(true); toast(`${ROLES[role]}(으)로 바꿨어요`); } catch (e) { toast('변경 실패: ' + e.message); }
  loadUserList();
}
async function loadUserList() {
  const box = $('#userList'); if (!box) return;
  try {
    const users = (await store.listUsers()).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
    box.innerHTML = users.map(u => `<div class="li" style="flex-wrap:wrap"><span class="avatar" style="width:34px;height:34px;border-radius:10px">${esc((u.name || '?')[0])}</span><div class="grow"><b>${esc(u.name)}</b> <span class="role ${u.role}">${ROLES[u.role]}</span><div class="d">아이디 ${esc(u.loginId)}</div></div>
      ${canManage(u) ? `<select class="input role-sel" data-uid="${u.uid}" style="height:34px;width:auto;padding:0 8px;font-size:13px">${roleOpts().map(r => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${ROLES[r]}</option>`).join('')}</select>${store.mode === 'local' ? `<button class="btn sm ghost" data-act="resetUserPw" data-v="${u.uid}">비번 초기화</button>` : ''}<button class="btn sm danger" data-act="delUser" data-v="${u.uid}" data-n="${esc(u.name)}">빼기</button>` : ''}${Object.keys(u.teams).length > 1 ? `<div class="d" style="flex-basis:100%;margin-left:44px">다른 팀: ${Object.entries(u.teams).filter(([t]) => t !== store.teamId).map(([t, r]) => `${esc(teamName(t))}(${ROLES[r]})`).join(', ')}</div>` : ''}</div>`).join('');
      box.querySelectorAll('.role-sel').forEach(x => x.onchange = () => changeUserRole(x));
  } catch (e) { box.innerHTML = `<div class="li muted">계정 목록을 불러오지 못했어요 (${esc(e.message)})</div>`; }
}
async function openBulkUsers() {
  let existing = [];
  try { existing = await store.listUsers(); } catch {}
  const hasName = new Set(existing.map(u => u.name)), hasId = new Set(existing.map(u => u.loginId));
  const ms = membersSorted().filter(m => m.active);
  const defRole0 = m => titleOf(m) || (/강도사|전도사|목사/.test(m.name) ? 'pastor' : 'member');
  const defRole = m => roleOpts().includes(defRole0(m)) ? defRole0(m) : 'member';
  const defOn = m => !!titleOf(m) || /강도사|전도사|목사/.test(m.name);
  const el = openSheet({
    title: '명단에서 계정 한 번에 만들기', wide: true,
    body: `<p class="muted small" style="margin:-4px 2px 12px">체크한 사람의 계정을 같은 초기 비밀번호로 만들어요. 아이디는 이름(한글)으로 채워뒀고 바꿀 수 있어요.</p>
      <div class="card list">${ms.map(m => { const done = hasName.has(m.name); return `<div class="li" data-mid="${m.id}" style="gap:10px;${done ? 'opacity:.5' : ''}">
        <input type="checkbox" class="bu-on" ${!done && defOn(m) ? 'checked' : ''} ${done ? 'disabled' : ''} style="width:20px;height:20px;flex:none">
        <div style="width:84px;flex:none;font-size:14px"><b>${esc(m.name)}</b><div class="d">${done ? '계정 있음' : esc(m.note || '')}</div></div>
        <input class="input bu-id" style="height:38px;flex:1;min-width:0;padding:0 8px;font-size:13.5px" value="${esc(m.name.replace(/\s.*$/, ''))}" autocapitalize="off" ${done ? 'disabled' : ''}>
        <select class="input bu-role" style="height:38px;width:78px;flex:none;padding:0 6px;font-size:13.5px" ${done ? 'disabled' : ''}>${roleOpts().map(r => `<option value="${r}" ${defRole(m) === r ? 'selected' : ''}>${ROLES[r]}</option>`).join('')}</select>
      </div>`; }).join('')}</div>
      <label class="f">초기 비밀번호 (6자 이상, 모두 동일)</label><input class="input" id="buPw" type="text" autocomplete="off" placeholder="예: 123456">
      <div class="err" id="buErr"></div><div id="buLog" class="small muted"></div>`,
    foot: `<button class="btn grow" data-close>닫기</button><button class="btn primary grow" id="buGo">체크한 계정 만들기</button>`,
  });
  $('#buGo', el).onclick = async () => {
    const err = $('#buErr', el), log = $('#buLog', el); err.textContent = ''; log.innerHTML = '';
    const pw = $('#buPw', el).value;
    if (pw.length < 6) return err.textContent = '비밀번호는 6자 이상이어야 해요';
    const rows = [...el.querySelectorAll('[data-mid]')].filter(r => r.querySelector('.bu-on').checked).map(r => ({ name: member(r.dataset.mid).name, memberId: r.dataset.mid, loginId: normId(r.querySelector('.bu-id').value), role: r.querySelector('.bu-role').value }));
    if (!rows.length) return err.textContent = '만들 사람을 체크해 주세요';
    const bad = rows.find(r => !ID_RE.test(r.loginId) || r.loginId === OWNER_ID || hasId.has(r.loginId));
    if (bad) return err.textContent = `${bad.name}: ${ID_RE.test(bad.loginId) ? '이미 쓰는 아이디예요' : ID_MSG}`;
    if (new Set(rows.map(r => r.loginId)).size !== rows.length) return err.textContent = '아이디가 서로 겹쳐요';
    $('#buGo', el).disabled = true;
    const ok = [];
    for (const r of rows) {
      try { const how = await store.createUser({ loginId: r.loginId, pw, name: r.name, teams: { [store.teamId]: r.role }, memberIds: { [store.teamId]: r.memberId } }); ok.push(r); log.innerHTML += `<div>✓ ${esc(r.name)} · ${esc(r.loginId)} · ${ROLES[r.role]}${how === 'added' ? ' (기존 계정에 팀 추가)' : ''}</div>`; }
      catch (e) { log.innerHTML += `<div style="color:var(--danger)">✕ ${esc(r.name)}: ${esc(e.message)}</div>`; }
    }
    $('#buGo', el).disabled = false; loadTeamAccts(true); syncMemberTitles(true);
    toast(`${ok.length}개 계정을 만들었어요`);
    if (ok.length) log.innerHTML += `<div style="margin-top:8px"><button class="btn sm" id="buCopy">${I.copy}아이디 목록 복사</button></div>`;
    $('#buCopy', el)?.addEventListener('click', () => copyText(`[SLS 방송팀 관리 시스템 계정]\n${location.origin + location.pathname}\n` + ok.map(r => `${r.name} (${ROLES[r.role]}) 아이디: ${r.loginId}`).join('\n') + `\n초기 비밀번호는 따로 안내드려요. 로그인 후 설정 > 비밀번호 변경에서 바꿔주세요.`, '아이디 목록을 복사했어요'));
  };
}
function openAddUser() {
  const el = openSheet({
    title: '계정 만들기',
    body: `
      <label class="f">역할</label><div class="seg" id="uRole">${roleOpts().map(r => `<button type="button" ${r === 'member' ? 'class="on"' : ''} data-v="${r}">${ROLES[r]}</button>`).join('')}</div>
      <label class="f">이름</label><input class="input" id="uName" placeholder="예: 김민" list="memNames">
      <datalist id="memNames">${membersSorted().filter(m => m.active).map(m => `<option value="${esc(m.name)}">`).join('')}</datalist>
      <label class="f">아이디 (한글·영문·숫자 2~20자)</label><input class="input" id="uId" autocapitalize="off" placeholder="예: 김민">
      <label class="f">초기 비밀번호 (6자 이상)</label><input class="input" id="uPw" autocomplete="new-password">
      <p class="muted small">만든 뒤 아이디·비밀번호를 당사자에게 전달해 주세요. 본인이 설정 &gt; 비밀번호 변경에서 바꿀 수 있어요.</p>
      <div class="err" id="uErr"></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="uSave">만들기</button>`,
  });
  el.querySelectorAll('#uRole button').forEach(b => b.onclick = () => { el.querySelectorAll('#uRole button').forEach(x => x.classList.remove('on')); b.classList.add('on'); });
  $('#uSave', el).onclick = async () => {
    const err = $('#uErr', el); err.textContent = '';
    const name = $('#uName', el).value.trim(), loginId = normId($('#uId', el).value), pw = $('#uPw', el).value;
    const role = el.querySelector('#uRole .on').dataset.v;
    if (!name) return err.textContent = '이름을 입력해 주세요';
    if (!ID_RE.test(loginId)) return err.textContent = ID_MSG;
    if (loginId === OWNER_ID) return err.textContent = '관리자 아이디와 같을 수 없어요';
    if (pw.length < 6) return err.textContent = '비밀번호는 6자 이상이어야 해요';
    $('#uSave', el).disabled = true;
    try {
      const mid = memberIdByName(name), how = await store.createUser({ loginId, pw, name, teams: { [store.teamId]: role }, memberIds: mid ? { [store.teamId]: mid } : {} });
      closeSheet(el); toast(how === 'added' ? `이미 있는 '${loginId}' 계정에 이 팀(${ROLES[role]})을 추가했어요` : `${ROLES[role]} 계정을 만들었어요`); loadUserList(); syncMemberTitles(true);
    }
    catch (e) { err.textContent = e.message; $('#uSave', el).disabled = false; }
  };
}
function openChangePw() {
  const el = openSheet({
    title: '비밀번호 변경',
    body: `<label class="f">현재 비밀번호</label><input class="input" type="password" id="p0" autocomplete="current-password">
      <label class="f">새 비밀번호 (6자 이상)</label><input class="input" type="password" id="p1" autocomplete="new-password">
      <label class="f">새 비밀번호 확인</label><input class="input" type="password" id="p2" autocomplete="new-password"><div class="err" id="pErr"></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="pSave">변경</button>`,
  });
  $('#pSave', el).onclick = async () => {
    const e = $('#pErr', el), a = $('#p1', el).value;
    if (a.length < 6) return e.textContent = '비밀번호는 6자 이상이어야 해요';
    if (a !== $('#p2', el).value) return e.textContent = '새 비밀번호가 서로 달라요';
    try { await store.changePassword($('#p0', el).value, a); closeSheet(el); toast('비밀번호를 바꿨어요'); } catch (x) { e.textContent = x.message; }
  };
}
// 설정 맨 아래 문의 안내
const contactHTML = () => `
  <div class="section-title">문의</div>
  <div class="card contact">
    <div class="ct-h">[계정 및 권한 문의]</div>
    <div>전체 관리자 · 책임자 : 김은택 목사 <a href="tel:01072181009">010-7218-1009</a></div>
    <div class="muted small">혹은 각 팀 교역자 및 팀장</div>
    <div class="ct-h" style="margin-top:12px">[어플리케이션 사용 건의사항 및 버그 문의]</div>
    <div>메인 관리자 · 개발자 : 김찬혁 <a href="tel:01094799291">010-9479-9291</a></div>
  </div>`;
/* ───────── 팀 ───────── */
const li = (act, ic, title, desc, extra = '') => `<button class="li" data-act="${act}" ${extra}><span class="ic">${ic}</span><div class="grow"><b>${title}</b>${desc ? `<div class="d">${desc}</div>` : ''}</div><span class="muted">${I.chev}</span></button>`;
const teamName = t => store.teams.find(x => x.id === t)?.name || (t === MAIN_TEAM ? DEFAULT_SETTINGS.teamName : '다른 팀');
function goTeam(t) {
  while (sheetStack.length) closeSheet();
  ui.ym = ymOf(todayISO()); ui.weekDate = null; ui.sideFocus = null; ui.tab = 'month';
  if (t) store.enterTeam(t); else { adminSnapAt = 0; store.leaveTeam(); }
  window.scrollTo(0, 0);
}
function openTeamPicker() {
  const mine = t => store.user.owner ? '' : ROLES[store.user.teams[t.id]];
  const el = openSheet({
    title: '팀 선택',
    body: `<div class="card list">${store.user.owner ? `<button class="li" data-t=""><span class="ic">${I.gear}</span><div class="grow"><b>전체 관리</b><div class="d">모든 방송팀 · 전체 계정</div></div><span class="muted">${I.chev}</span></button>` : ''}
      ${store.teams.map(t => `<button class="li" data-t="${t.id}"><span class="ic">${I.people}</span><div class="grow"><b>${esc(t.name)}</b>${mine(t) ? `<div class="d">${mine(t)}</div>` : ''}</div>${t.id === store.teamId ? '<span class="badge">보는 중</span>' : `<span class="muted">${I.chev}</span>`}</button>`).join('')}</div>`,
    foot: `<button class="btn grow" data-close>닫기</button>`,
  });
  el.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { if (b.dataset.t !== store.teamId) goTeam(b.dataset.t || null); else closeSheet(el); });
}
// 팀이 2개 이상인 계정의 첫 화면
function renderTeamChooser() {
  const u = store.user;
  return `<div class="chooser">
    <div class="ch-hd"><picture><source srcset="icons/logo-full.png?v=22" media="(prefers-color-scheme: dark)"><img src="icons/logo-full-dark.png?v=46" alt="SLS BROADCAST"></picture></div>
    <h2>${esc(u.name)}님, 어느 팀으로 들어갈까요?</h2>
    <div class="card list">${store.teams.map(t => `<button class="li" data-act="enterTeam" data-v="${t.id}"><span class="ic">${I.people}</span><div class="grow"><b>${esc(t.name)}</b><div class="d">${ROLES[u.teams[t.id]] || ''}</div></div><span class="muted">${I.chev}</span></button>`).join('')}</div>
    <p class="muted small" style="text-align:center;margin-top:14px">팀 안에서도 위쪽 팀 이름을 눌러 다른 팀으로 바꿀 수 있어요</p>
    <div style="text-align:center;margin-top:8px"><button class="btn sm ghost" data-act="logout">로그아웃</button></div>
  </div>`;
}
// 메인 관리자 첫 화면: 전체 방송팀 + 전체 계정
let adminUsers = null, adminQ = '', adminTF = '';   // adminTF: '' 전체 / 팀id / '_none' 팀 없음
async function loadAdminUsers(force) {
  if (store.watchAdmin && store.adminUnsubs?.length) return;   // 클라우드: 실시간 연동 중
  if (adminUsers && !force) return;
  try { adminUsers = await store.listAllUsers(); } catch (e) { adminUsers = []; toast('계정 목록을 불러오지 못했어요: ' + e.message); }
  if (!store.teamId && store.user?.owner) { const y = window.scrollY; $('#app').innerHTML = renderAdminHome(); bindAdmin(); window.scrollTo(0, y); }
}
function bindAdmin() {}   // 검색 입력은 아래 공용 input/compositionend 처리에서
// ── 전체 관리 (메인·전체 관리자) : 홈(방송팀) / 팀원 명단 / 분석 / 설정 ──
let adminTab = lsGet('vfc-rotation:adminTab', 'home'), adminSnap = {}, adminSnapAt = 0, adminSnapP = null, rosterTF = '', rosterAll = false;
async function loadAdminSnaps(force) {
  if (store.watchAdmin) return startAdminData();   // 클라우드: 실시간 연동 중
  if (adminSnapP) return adminSnapP;
  if (!force && adminSnapAt && Date.now() - adminSnapAt < 5 * 60e3 && store.teams.every(t => adminSnap[t.id])) return;
  adminSnapP = (async () => {
    const out = {};
    await Promise.all(store.teams.map(async t => { try { out[t.id] = await store.loadTeamSnapshot(t.id); } catch (e) { out[t.id] = { error: e.message }; } }));
    adminSnap = out; adminSnapAt = Date.now();
  })().finally(() => { adminSnapP = null; });
  await adminSnapP;
  if (!store.teamId && store.user?.owner) redrawAdmin();
}
// 전체 관리 데이터: 클라우드는 실시간 연동, 로컬 모드는 한 번 읽기
let adminRedrawT = null;
function startAdminData() {
  if (store.watchAdmin) {
    store.watchAdmin((snap, users) => {
      const ready = Object.values(snap).every(S => S.error || S._got >= 3);
      if (ready) { adminSnap = snap; adminSnapAt = Date.now(); }
      if (users) adminUsers = users;
      clearTimeout(adminRedrawT);
      adminRedrawT = setTimeout(() => { if (!store.teamId && store.user?.owner) redrawAdmin(); }, 150);
    });
  } else { loadAdminUsers(); loadAdminSnaps(); }
}
function redrawAdmin() {
  if (document.activeElement?.id === 'adQ' && $('#adBody')) { patchFrom(renderAdminHome(), 'adBody'); return; }   // 검색 중엔 목록만
  if (composing) { adminAfterIME = true; return; }
  const y = window.scrollY, f = document.activeElement?.id === 'adQ', pos = f ? document.activeElement.selectionStart : 0;
  $('#app').innerHTML = renderAdminHome(); bindAdmin(); window.scrollTo(0, y);
  if (f) { const n = $('#adQ'); n?.focus(); n?.setSelectionRange(pos, pos); }
}
// 팀 하나의 현황 계산
function teamStats(t, S, users) {
  const today = todayISO(), dow = serviceDowOf(S.settings), mem = S.members || {}, rots = S.rotations || {};
  const nm = id => !id ? '' : id.startsWith(GUEST) ? id.slice(GUEST.length) + '(용병)' : id.startsWith(FORMER) ? id.slice(FORMER.length) : (mem[id]?.name || '(삭제된 팀원)');
  const req = SLOTS.filter(x => !x.optional);
  const d0 = new Date(); d0.setDate(d0.getDate() + ((dow - d0.getDay() + 7) % 7)); const next = toISO(d0);
  const nr = rots[next];
  const nextInfo = { date: next, exists: !!nr, filled: nr ? req.filter(x => nr[x.k]).length : 0, total: req.length, issues: 0, notified: !!nr?.notifiedAt, acked: 0, targets: 0, changed: !!(nr?.notifiedAt && nr.changedAt > nr.notifiedAt) };
  if (nr) {
    const where = {}; SLOTS.forEach(x => { if (nr[x.k]) (where[nr[x.k]] ||= 0, where[nr[x.k]]++); });
    nextInfo.issues = Object.values(where).filter(n => n > 1).length + (nr.absent || []).filter(id => where[id]).length;
    const tg = [...new Set(SLOTS.map(x => nr[x.k]).filter(id => id && mem[id]))];
    nextInfo.targets = tg.length;
    nextInfo.acked = tg.filter(id => { const a = S.acks[`${next}_${id}`]; return a && (!nr.notifiedAt || a.at >= nr.notifiedAt); }).length;
  }
  // 이번 달
  const ym = ymOf(today), [yy, mm] = ym.split('-').map(Number), days = [];
  for (const d = new Date(yy, mm - 1, 1); d.getMonth() === mm - 1; d.setDate(d.getDate() + 1)) if (d.getDay() === dow) days.push(toISO(d));
  const monthDone = days.filter(d => rots[d] && req.every(x => rots[d][x.k])).length, monthMade = days.filter(d => rots[d]).length;
  // 최근 3개월 (지난 예배)
  const past = Object.values(rots).filter(r => r.date < today).sort((a, b) => a.date.localeCompare(b.date));
  const cnt = {}; let guest = 0, slots = 0;
  past.forEach(r => SLOTS.forEach(x => { const id = r[x.k]; if (!id) return; slots++; if (id.startsWith(GUEST)) guest++; else if (mem[id]) cnt[id] = (cnt[id] || 0) + 1; }));
  const active = Object.entries(mem).filter(([, m]) => m.active !== false);
  const resting = active.filter(([id]) => !cnt[id]).map(([, m]) => m.name);
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${nm(id)} ${n}회`);
  const accs = users.filter(u => u.teams[t]);
  const lastSaved = Object.values(rots).map(r => r.date).sort().at(-1);
  return { dow, next: nextInfo, nextNames: nr ? req.map(x => nr[x.k] ? nm(nr[x.k]) : '').filter(Boolean) : [], month: { days: days.length, made: monthMade, done: monthDone }, past: past.length, people: Object.keys(cnt).length, guest, slots, top, resting, active: active.length, inactive: Object.keys(mem).length - active.length, accs: accs.length, leaders: ['pastor', 'leader', 'subleader'].map(r => accs.filter(u => u.teams[t] === r).map(u => `${ROLES[r]} ${u.name}`)).flat(), lastSaved };
}
function nextBadge(n) {
  if (!n.exists) return `<span class="chip absent">아직 안 만듦</span>`;
  if (n.issues) return `<span class="chip absent">⚠ 확인 필요 ${n.issues}</span>`;
  if (n.filled < n.total) return `<span class="chip warn">배정 ${n.filled}/${n.total}</span>`;
  if (!n.notified) return `<span class="chip warn">배정 완료 · 알림 전</span>`;
  if (n.changed) return `<span class="chip absent">알림 후 변경됨</span>`;
  return `<span class="chip ok">알림 · 확인 ${n.acked}/${n.targets}</span>`;
}
// 전체 관리: 계정 ↔ 각 팀 명단 연결
const linkedIn = (u, t) => { const ms = adminSnap[t]?.members || {}; return !!(u.teams[t] && ((u.memberIds?.[t] && ms[u.memberIds[t]]) || Object.values(ms).some(m => m.name === u.name))); };
const acctFor = m => (adminUsers || []).filter(u => u.role !== 'owner' && u.teams[m.team]).find(u => u.memberIds?.[m.team] === m.id) || (adminUsers || []).filter(u => u.role !== 'owner' && u.teams[m.team]).find(u => u.name === m.name);
// 이 팀엔 연결 안 됐지만 같은 이름의 계정
const acctByName = m => (adminUsers || []).find(u => u.role !== 'owner' && !u.teams[m.team] && u.name === m.name);
// ── 전체 관리 ↔ 각 팀 명단 동기화 도우미 (같은 사람 = 같은 이름) ──
const snapMembers = t => adminSnap[t]?.members || {};
const memberByName = (t, name) => Object.values(snapMembers(t)).find(x => x.name === name);
const titleFromRole = r => !r || r === 'member' ? '' : r;
// 로컬 모드는 실시간 연동이 없어서 다시 읽음 (클라우드는 자동 반영)
async function adminRefresh() { if (store.mode === 'local') { adminSnapAt = 0; await loadAdminSnaps(true); await loadAdminUsers(true); redrawAdmin(); } }
// 팀 t 명단에 이 사람이 있게 (없으면 추가, 있으면 직책만 맞춤)
async function ensureRoster(t, name, role, base = {}) {
  const ex = memberByName(t, name), title = titleFromRole(role);
  if (ex) { if ((ex.title ?? '') !== title) await store.setMemberTitle(t, ex.id, title); return ex.id; }
  const m = { id: uid('m_'), name, age: base.age || '', phone: base.phone || '', note: base.note || '', roles: base.roles || [], type: '팀원', active: true, order: Object.keys(snapMembers(t)).length, title };
  await store.saveMemberIn(t, m); (adminSnap[t] ||= { members: {} }).members[m.id] = m;
  return m.id;
}
async function removeRoster(t, name) { const ex = memberByName(t, name); if (ex) { await store.deleteMemberIn(t, ex.id); delete snapMembers(t)[ex.id]; } }
// 계정의 팀 변경을 각 팀 명단에 반영
async function syncRostersForAccount(name, before, after, base) {
  for (const [t, r] of Object.entries(after)) await ensureRoster(t, name, r, base);
  for (const t of Object.keys(before)) if (!after[t]) await removeRoster(t, name);
}
function openRosterMember(key) {
  const [t, mid] = key.split('|'), m0 = snapMembers(t)[mid]; if (!m0) return;
  const m = { ...clone(m0), team: t };
  const u = acctFor(m), un = !u && acctByName(m), title = titleOf(m);
  const inTeams = store.teams.filter(x => memberByName(x.id, m.name)).map(x => x.id);
  const others = store.teams.filter(x => x.id !== t), notIn = others.filter(x => !inTeams.includes(x.id));
  const el = openSheet({
    title: `${esc(m.name)} · ${esc(teamName(t))}`, wide: true,
    body: `<label class="f">이름 *</label><input class="input" id="rName" value="${esc(m.name)}">
      <div class="row" style="gap:10px">
        <div style="width:34%"><label class="f">또래 (연생)</label><input class="input" id="rAge" inputmode="numeric" maxlength="4" value="${esc(m.age || '')}"></div>
        <div class="grow"><label class="f">연락처</label><input class="input" id="rPhone" inputmode="tel" placeholder="010-0000-0000" value="${esc(m.phone || '')}"></div>
      </div>
      <label class="f">직책 <span style="font-weight:500">(계정이 있으면 계정 역할도 같이 바뀌어요)</span></label>
      <select class="input" id="rTitle">${[['', '팀원'], ['subleader', '부팀장'], ['leader', '팀장'], ['pastor', '교역자']].map(([v, l]) => `<option value="${v}" ${title === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="f">비고</label><input class="input" id="rNote" value="${esc(TITLE_WORD.test((m.note || '').trim()) ? '' : (m.note || ''))}">
      <div class="switch"><div><b>활동 중</b><div class="muted small">끄면 비활동으로 분류돼요 (기록은 유지)</div></div><button type="button" class="tgl ${m.active !== false ? 'on' : ''}" id="rActive"></button></div>

      <div class="section-title" style="margin-top:18px"><span>소속 팀</span></div>
      <div class="card" style="padding:12px 14px">
        <div class="tchips" style="margin:0 0 10px">${inTeams.map(x => `<span class="chip ${x === t ? 'ok' : ''}">${esc(teamName(x))}${u?.teams[x] ? ` · ${ROLES[u.teams[x]]}` : ''}</span>`).join('')}</div>
        ${others.length ? `<div class="row" style="gap:8px;flex-wrap:wrap">
          <select class="input grow" id="rTo" style="min-width:150px">${others.map(x => `<option value="${x.id}">${esc(x.name)}${inTeams.includes(x.id) ? ' (이미 있음)' : ''}</option>`).join('')}</select>
          <button class="btn sm" id="rMove" style="height:44px">이 팀에서 이동</button>${notIn.length ? `<button class="btn sm" id="rCopy" style="height:44px">이 팀에도 추가</button>` : ''}</div>
          <div class="muted small" style="margin-top:6px">이동: ${esc(teamName(t))} 명단에서 빠지고 고른 팀 명단에 들어가요 · 추가: 두 팀을 함께 섬길 때. 계정이 있으면 계정의 팀도 같이 바뀌어요.</div>` : '<span class="muted small">다른 팀이 없어요</span>'}
      </div>

      <div class="section-title" style="margin-top:18px"><span style="display:inline-flex;align-items:center">${I.key}로그인 계정</span></div>
      ${u ? `<div class="card li" style="flex-wrap:wrap;gap:8px"><div class="grow"><b>아이디 ${esc(u.loginId)}</b><div class="tchips" style="margin:6px 0 0">${u.admin ? '<span class="chip"><span class="role owner">전체 관리자</span></span>' : ''}${Object.entries(u.teams).map(([tt, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r]}</span>${esc(teamName(tt))}</span>`).join('')}</div></div></div>
        <div class="row" style="margin-top:8px"><button class="btn grow" id="rmEdit">팀·역할 바꾸기</button><button class="btn danger" id="rmDel">계정 삭제</button></div>`
      : `${un ? `<div class="card li" style="flex-wrap:wrap;gap:8px;margin-bottom:8px;border-color:var(--accent)"><div class="grow"><b>같은 이름의 계정 · 아이디 ${esc(un.loginId)}</b><div class="d">${Object.keys(un.teams).length ? '소속: ' + Object.entries(un.teams).map(([tt, r]) => `${esc(teamName(tt))}(${ROLES[r]})`).join(', ') : '어느 팀에도 배정되지 않음'} · 같은 사람이면 이 팀에 연결하세요</div></div><button class="btn sm primary" id="rmLink">이 팀에 연결</button></div>` : ''}<div class="card" style="padding:12px 14px"><div class="muted small" style="margin-bottom:8px">아직 계정이 없어요. 직책으로 이 팀 계정이 만들어져요.</div>
        <div class="row" style="gap:8px"><input class="input grow" id="rmId" placeholder="아이디" autocapitalize="off" value="${esc(m.name.replace(/\s.*$/, ''))}"><input class="input grow" id="rmPw" placeholder="초기 비밀번호 (6자 이상)" autocomplete="new-password"></div>
        <div class="muted small" style="margin-top:6px">이미 다른 팀에 있는 아이디면 그 계정에 이 팀이 추가돼요.</div><div class="err" id="rmErr"></div></div>
        <div class="row" style="margin-top:8px"><button class="btn primary grow" id="rmMake">계정 만들기</button></div>`}`,
    foot: `<button class="btn danger" id="rDel">이 팀에서 삭제</button><button class="btn grow" data-close>닫기</button><button class="btn primary grow" id="rSave">저장</button>`,
  });
  const busy = b => el.querySelectorAll('.pf .btn, #rMove, #rCopy').forEach(x => x.disabled = b);
  $('#rPhone', el).oninput = e => e.target.value = fmtPhone(e.target.value);
  $('#rActive', el).onclick = e => e.currentTarget.classList.toggle('on');
  // 저장: 명단 정보 + 직책(→계정 역할) + 이름 변경(→다른 팀 명단·계정 이름도)
  $('#rSave', el).onclick = async () => {
    const name = $('#rName', el).value.trim(); if (!name) return toast('이름을 입력해 주세요');
    if (name !== m0.name && memberByName(t, name)) return toast('이 팀에 같은 이름이 이미 있어요');
    const nt = $('#rTitle', el).value;
    const nm = { ...clone(m0), name, age: $('#rAge', el).value.trim(), phone: fmtPhone($('#rPhone', el).value), note: $('#rNote', el).value.trim(), active: $('#rActive', el).classList.contains('on'), title: nt };
    busy(true);
    try {
      await store.saveMemberIn(t, nm);
      if (name !== m0.name) {
        for (const x of inTeams.filter(x => x !== t)) { const o = memberByName(x, m0.name); if (o && !memberByName(x, name)) await store.saveMemberIn(x, { ...o, name }); }
        if (u) await store.renameUser(u.uid, name);
      }
      if (u && (u.teams[t] || 'member') !== (nt || 'member')) await store.setUserTeams(u.uid, { ...u.teams, [t]: nt || 'member' });
      closeSheet(el); toast(name !== m0.name && inTeams.length > 1 ? '저장했어요 · 다른 팀 명단의 이름도 같이 바꿨어요' : '저장했어요'); adminRefresh();
    } catch (e) { busy(false); toast('실패: ' + e.message); }
  };
  // 다른 팀으로 이동
  $('#rMove', el)?.addEventListener('click', async () => {
    const to = $('#rTo', el).value, has = !!memberByName(to, m.name);
    if (!await confirmBox(`${m.name}님을 ${teamName(t)}에서 ${teamName(to)}(으)로 옮길까요?\n${has ? `${teamName(to)} 명단엔 이미 있어서 ${teamName(t)} 명단에서만 빠져요.` : `${teamName(to)} 명단에 들어가고 ${teamName(t)} 명단에서는 빠져요.`}\n지난 로테이션 기록의 이름은 그대로 남아요.${u ? '\n계정의 팀도 같이 옮겨져요.' : ''}`, '이동')) return;
    busy(true);
    try {
      const role = u?.teams[t] || title || 'member';
      await ensureRoster(to, m.name, role, m);
      await store.deleteMemberIn(t, mid); delete snapMembers(t)[mid];
      if (u) { const tm = { ...u.teams }; delete tm[t]; tm[to] = tm[to] || role; await store.setUserTeams(u.uid, tm); }
      closeSheet(el); toast(`${teamName(to)}(으)로 옮겼어요`); adminRefresh();
    } catch (e) { busy(false); toast('실패: ' + e.message); }
  });
  // 다른 팀에도 추가 (두 팀 섬김)
  $('#rCopy', el)?.addEventListener('click', async () => {
    const to = $('#rTo', el).value;
    if (memberByName(to, m.name)) return toast(`${teamName(to)} 명단에 이미 있어요`);
    busy(true);
    try {
      const role = u?.teams[t] || title || 'member';
      await ensureRoster(to, m.name, role, m);
      if (u) await store.setUserTeams(u.uid, { ...u.teams, [to]: u.teams[to] || role });
      closeSheet(el); toast(`${teamName(to)} 명단에도 추가했어요${u ? ' · 계정에도 팀이 추가됐어요' : ''}`); adminRefresh();
    } catch (e) { busy(false); toast('실패: ' + e.message); }
  });
  // 이 팀 명단에서 삭제 (+ 계정에서 이 팀 빼기)
  $('#rDel', el).onclick = async () => {
    if (!await confirmBox(`${m.name}님을 ${teamName(t)} 명단에서 삭제할까요?\n지난 로테이션 기록의 이름은 그대로 남아요.${u ? '\n계정에서도 이 팀이 빠져요' + (Object.keys(u.teams).length <= 1 && !u.admin ? ' (다른 팀이 없어 로그인할 수 없게 돼요).' : '.') : ''}`, '삭제', true)) return;
    busy(true);
    try {
      await store.deleteMemberIn(t, mid); delete snapMembers(t)[mid];
      if (u) { const tm = { ...u.teams }; delete tm[t]; await store.setUserTeams(u.uid, tm); }
      closeSheet(el); toast('명단에서 삭제했어요'); adminRefresh();
    } catch (e) { busy(false); toast('실패: ' + e.message); }
  };
  $('#rmEdit', el)?.addEventListener('click', () => { closeSheet(el); openAdminUserEdit(u.uid); });
  $('#rmLink', el)?.addEventListener('click', async () => {
    try { await store.setUserTeams(un.uid, { ...un.teams, [t]: title || 'member' }); closeSheet(el); toast(`${un.name}님 계정을 ${teamName(t)}에 연결했어요`); loadAdminUsers(true); adminRefresh(); }
    catch (e) { toast('연결 실패: ' + e.message); }
  });
  $('#rmDel', el)?.addEventListener('click', async () => {
    if (!await confirmBox(`${u.name}님의 로그인 계정을 삭제할까요?\n더 이상 로그인할 수 없어요. 팀 명단은 그대로 남아요.\n(명단에서도 빼려면 '이 팀에서 삭제'를 눌러주세요)`, '계정 삭제', true)) return;
    try { await store.deleteUser(u.uid); closeSheet(el); toast('계정을 삭제했어요'); } catch (e) { toast('실패: ' + e.message); } loadAdminUsers(true); adminRefresh();
  });
  $('#rmMake', el)?.addEventListener('click', async () => {
    const err = $('#rmErr', el), loginId = normId($('#rmId', el).value), pw = $('#rmPw', el).value;
    if (!ID_RE.test(loginId)) return err.textContent = ID_MSG;
    if (loginId === OWNER_ID) return err.textContent = '관리자 아이디와 같을 수 없어요';
    if (pw.length < 6) return err.textContent = '비밀번호는 6자 이상이어야 해요';
    $('#rmMake', el).disabled = true;
    try { const how = await store.createUser({ loginId, pw, name: m.name, teams: { [t]: $('#rTitle', el).value || 'member' }, memberIds: { [t]: mid } }); closeSheet(el); toast(how === 'added' ? `이미 있는 '${loginId}' 계정에 이 팀을 추가했어요` : '계정을 만들었어요'); loadAdminUsers(true); adminRefresh(); }
    catch (e) { err.textContent = e.message; $('#rmMake', el).disabled = false; }
  });
}
function renderAdminHome() {
  const users = (adminUsers || []).filter(u => u.role !== 'owner');
  const inTeam = t => users.filter(u => u.teams[t]);
  const staffLine = t => ['pastor', 'leader', 'subleader'].map(r => { const n = inTeam(t).filter(u => u.teams[t] === r).map(u => esc(u.name)); return n.length ? `${ROLES[r]} ${n.join(', ')}` : ''; }).filter(Boolean).join(' · ') || '<span class="muted">리더 미지정</span>';
  const tabs = [['home', '방송팀', I.grid || I.cal], ['roster', '팀원 명단', I.people], ['stats', '분석', I.chart], ['settings', '설정', I.gear]];
  if (!tabs.some(([k]) => k === adminTab)) adminTab = 'home';
  let body = '';
  if (adminTab === 'home') {
    body = `
      <div class="section-title">방송팀 <span class="muted small" style="font-weight:600">${store.teams.length}개 · 들어가면 그 팀의 로테이션을 관리해요</span></div>
      <div class="team-grid">${store.teams.map(t => { const S = adminSnap[t.id], st = S && !S.error ? teamStats(t.id, S, users) : null; return `<div class="card team-card">
        <div class="tc-hd"><b>${esc(t.name)}</b><span class="muted small">${st ? `${DOW[st.dow]}요일 · 명단 ${st.active}명 · ` : ''}계정 ${adminUsers ? inTeam(t.id).length : '…'}명</span></div>
        <div class="small tc-staff">${adminUsers ? staffLine(t.id) : '불러오는 중…'}</div>
        ${st ? `<div class="tc-next"><span class="small"><b>다음 예배</b> ${dotDate(st.next.date).slice(5)}(${DOW[st.dow]})</span>${nextBadge(st.next)}</div>` : ''}
        <div class="row" style="margin-top:10px"><button class="btn sm primary grow" data-act="enterTeam" data-v="${t.id}">들어가기 ${I.chev}</button><button class="btn sm ghost" data-act="teamRename" data-v="${t.id}">이름 변경</button></div>
      </div>`; }).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="teamAdd">${I.plus}새 팀 만들기</button></div>`;
  } else if (adminTab === 'roster') {
    // 각 팀 명단 기준 (계정과 별개)
    const ready = store.teams.every(t => adminSnap[t.id]);
    if (rosterTF && !store.teams.some(t => t.id === rosterTF)) rosterTF = '';
    const all = store.teams.flatMap(t => Object.values(adminSnap[t.id]?.members || {}).map(m => ({ ...m, team: t.id })));
    const q = adminQ.trim(), tf = rosterTF;
    const list = all.filter(m => (!tf || m.team === tf) && (rosterAll || m.active !== false) && (!q || m.name.includes(q) || (m.phone || '').includes(q)))
      .sort((a, b) => (tf ? 0 : store.teams.findIndex(t => t.id === a.team) - store.teams.findIndex(t => t.id === b.team)) || ROLE_ORDER.indexOf(titleOf(a) || 'member') - ROLE_ORDER.indexOf(titleOf(b) || 'member') || (b.active !== false) - (a.active !== false) || a.name.localeCompare(b.name, 'ko'));
    const cnt = t => Object.values(adminSnap[t]?.members || {}).filter(m => rosterAll || m.active !== false).length;
    const names = {}; all.filter(m => m.active !== false).forEach(m => (names[m.name] ||= new Set()).add(m.team));
    const multi = Object.values(names).filter(x => x.size > 1).length;
    body = `
      <div class="section-title">팀원 명단 <span class="muted small" style="font-weight:600;margin-left:6px">각 팀 명단 기준 · ${ready ? `${all.filter(m => m.active !== false).length}명${multi ? ` (2팀 이상 ${multi}명)` : ''}` : '불러오는 중…'}</span></div>
      <div class="cat-chips">${[['', '전체', store.teams.reduce((a, t) => a + cnt(t.id), 0)], ...store.teams.map(t => [t.id, t.name, cnt(t.id)])].map(([v, l, n]) => `<button class="${tf === v ? 'on' : ''}" data-act="rosterTF" data-v="${v}">${esc(l)} <span>${ready ? n : '…'}</span></button>`).join('')}</div>
      <div class="row" style="gap:8px;margin-bottom:8px"><input class="input grow" id="adQ" placeholder="이름·연락처 검색" value="${esc(adminQ)}"><button class="btn sm ${rosterAll ? 'primary' : 'ghost'}" data-act="rosterAll" style="height:44px;flex:none">${rosterAll ? '비활동 포함' : '활동만'}</button></div>
      <div id="adBody">
      <div class="card list">${!ready ? '<div class="li muted">불러오는 중…</div>' : list.length ? list.map(m => `<div class="li" style="flex-wrap:wrap;${m.active === false ? 'opacity:.5' : ''}">
        <span class="avatar" style="width:34px;height:34px;border-radius:10px">${esc((m.name || '?')[0])}</span>
        <div class="grow"><b>${esc(m.name)}</b>${m.age ? ` <span class="muted small">${esc(m.age)}</span>` : ''}${titleOf(m) ? ` <span class="role ${titleOf(m)}" style="font-size:11px">${ROLES[titleOf(m)]}</span>` : ''}${m.active === false ? ' <span class="muted small">비활동</span>' : ''}
          <div class="d">${tf ? '' : `${esc(teamName(m.team))}${names[m.name]?.size > 1 ? ' · 2팀 이상' : ''} · `}${m.phone ? esc(m.phone) : '연락처 없음'}${m.note && !TITLE_WORD.test(m.note.trim()) ? ` · ${esc(m.note)}` : ''}</div></div>
        ${adminUsers ? (acctFor(m) ? `<span class="chip ok" style="font-size:11px;padding:1px 7px">${I.key}${esc(acctFor(m).loginId)}</span>` : acctByName(m) ? `<span class="chip warn" style="font-size:11px;padding:1px 7px">${I.key}${esc(acctByName(m).loginId)} · 이 팀 미연결</span>` : '<span class="chip" style="font-size:11px;padding:1px 7px;opacity:.7">계정 없음</span>') : ''}
        <button class="btn sm ghost" data-act="rosterOpen" data-v="${m.team}|${m.id}">관리</button>
      </div>`).join('') : '<div class="li muted">해당하는 팀원이 없어요</div>'}</div>
      ${ready && adminUsers ? (() => { const orph = users.filter(u => !Object.keys(u.teams).some(t => linkedIn(u, t))).filter(u => !tf || u.teams[tf]); return `
      <div class="section-title">명단에 없는 계정 <span class="muted small" style="font-weight:600;margin-left:6px">${orph.length}개 · 전체 관리자 또는 명단과 연결되지 않은 계정</span></div>
      <div class="card list">${orph.length ? orph.map(u => `<div class="li" style="flex-wrap:wrap">
        <div class="grow"><b>${esc(u.name)}</b><div class="d">아이디 ${esc(u.loginId)}</div></div>
        ${Object.keys(u.teams).length ? `<button class="btn sm primary" data-act="adToRoster" data-v="${u.uid}">명단에 추가</button>` : ''}<button class="btn sm ghost" data-act="adEdit" data-v="${u.uid}">팀·역할</button><button class="btn sm danger" data-act="adDel" data-v="${u.uid}" data-n="${esc(u.name)}">삭제</button>
        <div class="tchips">${u.admin ? '<span class="chip"><span class="role owner">전체 관리자</span>모든 팀·계정 관리</span>' : ''}${Object.entries(u.teams).map(([t, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r]}</span>${esc(teamName(t))}</span>`).join('') || (u.admin ? '' : '<span class="chip absent">팀 없음 · 로그인 불가</span>')}</div>
      </div>`).join('') : '<div class="li muted">없어요 · 모든 계정이 명단과 연결돼 있어요</div>'}</div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="adAdd">${I.plus}계정 만들기 (전체 관리자 등)</button></div>`; })() : ''}
      ${tf ? `<div class="row" style="margin-top:8px"><button class="btn grow" data-act="rosterEdit" data-v="${tf}">${I.pen}${esc(teamName(tf))} 명단 관리하러 가기</button></div>` : ''}
      <p class="muted small" style="margin:8px 4px">팀원 <b>관리</b>에서 로그인 계정을 만들고, 팀·역할을 바꿀 수 있어요. 명단 정보(연락처 등) 수정은 그 팀에 들어가서 해요.</p>
      </div>`;
  } else if (adminTab === 'people') {
    if (adminTF && !adminTF.startsWith('_') && !store.teams.some(t => t.id === adminTF)) adminTF = '';
    const q = adminQ.trim(), tf = adminTF;
    const inTF = u => !tf || (tf === '_none' ? !u.admin && !Object.keys(u.teams).length : tf === '_admin' ? u.admin : u.teams[tf]);
    const list = users.filter(inTF).filter(u => !q || u.name.includes(q) || u.loginId.includes(q))
      .sort((a, b) => (b.admin === true) - (a.admin === true) || (tf && !tf.startsWith('_') ? ROLE_ORDER.indexOf(a.teams[tf]) - ROLE_ORDER.indexOf(b.teams[tf]) : 0) || a.name.localeCompare(b.name, 'ko'));
    const noTeam = users.filter(u => !u.admin && !Object.keys(u.teams).length).length, nAdmin = users.filter(u => u.admin).length;
    const cats = [['', '전체', users.length], ...(nAdmin ? [['_admin', '전체 관리자', nAdmin]] : []), ...store.teams.map(t => [t.id, t.name, inTeam(t.id).length]), ...(noTeam ? [['_none', '팀 없음', noTeam]] : [])];
    body = `
      <div class="section-title">계정 관리 <span class="muted small" style="font-weight:600;margin-left:6px">로그인 계정 ${users.length}개 · 한 사람이 여러 팀을 섬길 수 있어요</span></div>
      <div class="cat-chips">${cats.map(([v, l, n]) => `<button class="${tf === v ? 'on' : ''}" data-act="adTF" data-v="${v}">${esc(l)} <span>${n}</span></button>`).join('')}</div>
      <input class="input" id="adQ" placeholder="이름·아이디 검색" value="${esc(adminQ)}" style="margin-bottom:8px">
      <div id="adBody"><div class="card list" id="adList">${!adminUsers ? '<div class="li muted">불러오는 중…</div>' : list.length ? list.map(u => `<div class="li" style="flex-wrap:wrap">
        <span class="avatar" style="width:34px;height:34px;border-radius:10px">${esc((u.name || '?')[0])}</span>
        <div class="grow"><b>${esc(u.name)}</b><div class="d">아이디 ${esc(u.loginId)}</div></div>
        <button class="btn sm ghost" data-act="adEdit" data-v="${u.uid}">팀·역할</button><button class="btn sm danger" data-act="adDel" data-v="${u.uid}" data-n="${esc(u.name)}">삭제</button>
        <div class="tchips">${u.admin ? '<span class="chip"><span class="role owner">전체 관리자</span>모든 팀·계정 관리</span>' : ''}${Object.keys(u.teams).length ? Object.entries(u.teams).sort(([a], [b]) => (b === tf) - (a === tf)).map(([t, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r]}</span>${esc(teamName(t))}</span>`).join('') : u.admin ? '' : '<span class="chip absent">팀 없음 · 로그인 불가</span>'}</div>
      </div>`).join('') : '<div class="li muted">계정이 없어요</div>'}</div></div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="adAdd">${I.plus}계정 만들기</button></div>`;
  } else if (adminTab === 'stats') {
    const ready = store.teams.every(t => adminSnap[t.id]);
    const sts = store.teams.map(t => ({ t, S: adminSnap[t.id] })).map(x => ({ ...x, st: x.S && !x.S.error ? teamStats(x.t.id, x.S, users) : null }));
    const ok = sts.filter(x => x.st);
    const multi = users.filter(u => Object.keys(u.teams).length > 1);
    const readyN = ok.filter(x => x.st.next.exists && x.st.next.filled >= x.st.next.total && !x.st.next.issues).length;
    const notifN = ok.filter(x => x.st.next.notified).length;
    const sum = (f) => ok.reduce((a, x) => a + f(x.st), 0);
    body = `
      <div class="section-title">전체 현황 <span class="muted small" style="font-weight:600;margin-left:6px">${adminSnapAt ? `${new Date(adminSnapAt).toTimeString().slice(0, 5)} 기준` : '불러오는 중…'}</span><button class="btn sm ghost" data-act="adRefresh" style="margin-left:auto">새로고침</button></div>
      <div class="an-sum">
        <div class="card stat"><b>${store.teams.length}</b><span>방송팀</span></div>
        <div class="card stat"><b>${ready ? sum(s => s.active) : '…'}</b><span>활동 팀원</span></div>
        <div class="card stat"><b>${users.length}</b><span>계정</span></div>
        <div class="card stat"><b style="color:${ready && readyN < ok.length ? 'var(--warn, #d48a1c)' : 'var(--ok)'}">${ready ? `${readyN}/${ok.length}` : '…'}</b><span>다음 예배 준비 완료</span></div>
        <div class="card stat"><b>${ready ? `${notifN}/${ok.length}` : '…'}</b><span>알림 보낸 팀</span></div>
        <div class="card stat"><b>${multi.length}</b><span>2팀 이상 섬기는 사람</span></div>
      </div>
      ${!ready ? '<div class="card" style="padding:18px;text-align:center" ><span class="muted">팀별 기록을 불러오는 중…</span></div>' : sts.map(({ t, S, st }) => !st ? `<div class="card team-an"><b>${esc(t.name)}</b><div class="err">불러오지 못했어요: ${esc(S?.error || '')}</div></div>` : `
      <div class="card team-an">
        <div class="ta-hd"><b>${esc(t.name)}</b><span class="muted small">${DOW[st.dow]}요일 예배</span><button class="btn sm ghost" data-act="adPersonal" data-v="${t.id}" style="margin-left:auto">${I.chart}개인별 분석</button></div>
        <div class="ta-row"><span class="k">다음 예배</span><div class="v"><b>${dotDate(st.next.date).slice(5)}(${DOW[st.dow]})</b> ${nextBadge(st.next)}${st.nextNames.length ? `<div class="small muted" style="margin-top:4px">${st.nextNames.map(esc).join(' · ')}</div>` : ''}</div></div>
        <div class="ta-row"><span class="k">이번 달</span><div class="v">${st.month.days}번 중 <b>${st.month.done}번 배정 완료</b>${st.month.made < st.month.days ? ` · <span style="color:var(--danger)">${st.month.days - st.month.made}번 아직 안 만듦</span>` : ''}
          <div class="bar"><i style="width:${pct(st.month.done, st.month.days)}%"></i></div></div></div>
        <div class="ta-row"><span class="k">최근 3개월</span><div class="v">예배 <b>${st.past}번</b> · 참여 <b>${st.people}명</b>${st.people ? ` · 1인 평균 ${((st.slots - st.guest) / st.people).toFixed(1)}회` : ''}${st.guest ? ` · 용병 ${st.guest}자리(${pct(st.guest, st.slots)}%)` : ''}
          ${st.top.length ? `<div class="small muted" style="margin-top:4px">많이 섬김: ${st.top.map(esc).join(', ')}</div>` : ''}</div></div>
        <div class="ta-row"><span class="k">쉬고 있는 팀원</span><div class="v">${st.resting.length ? `<b>${st.resting.length}명</b> <span class="small muted">${st.resting.slice(0, 8).map(esc).join(', ')}${st.resting.length > 8 ? ' 외' : ''}</span>` : '<span class="muted">없음 · 활동 팀원 모두 참여</span>'}<div class="small muted">최근 3개월 동안 한 번도 배정되지 않은 활동 팀원</div></div></div>
        <div class="ta-row"><span class="k">명단 · 계정</span><div class="v">활동 ${st.active}명${st.inactive ? ` · 비활동 ${st.inactive}명` : ''} · 계정 ${st.accs}개${st.active > st.accs ? ` <span class="small muted">(계정 없는 팀원이 있어요)</span>` : ''}<div class="small muted" style="margin-top:2px">${st.leaders.length ? st.leaders.map(esc).join(' · ') : '<span style="color:var(--danger)">리더 계정 없음</span>'}</div></div></div>
      </div>`).join('')}
      ${multi.length ? `<div class="section-title">2팀 이상 섬기는 사람</div><div class="card list">${multi.map(u => `<div class="li" style="flex-wrap:wrap"><div class="grow"><b>${esc(u.name)}</b></div><div class="tchips" style="margin:4px 0 0">${Object.entries(u.teams).map(([t, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r]}</span>${esc(teamName(t))}</span>`).join('')}</div></div>`).join('')}</div>` : ''}`;
  } else {
    body = `
      <div class="section-title">방송팀 관리</div>
      <div class="card list">${store.teams.map(t => `<div class="li"><span class="ic">${I.people}</span><div class="grow"><b>${esc(t.name)}</b></div><button class="btn sm ghost" data-act="teamRename" data-v="${t.id}">이름 변경</button></div>`).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="teamAdd">${I.plus}새 팀 만들기</button></div>
      <p class="muted small" style="margin:8px 4px">예배 요일·공지 카드 문구는 각 팀에 들어가서 설정 → 팀 설정에서 바꿔요.</p>
      <div class="section-title">권한 안내</div>
      <div class="card" style="padding:14px;line-height:1.7;font-size:14px">
        <b>메인·전체 관리자</b> 모든 팀과 계정 관리<br><b>교역자·팀장</b> 로테이션·팀원 편집, 알림, 자기 팀 계정 관리<br><b>부팀장</b> 로테이션 편집, 알림<br><b>팀원</b> 보기, 내 포지션 확인, 본인 불참 체크
        <div class="muted small" style="margin-top:6px">역할은 팀마다 따로 정해요. 팀원 명단의 직책과 계정 역할은 서로 연동돼요.</div></div>
      <div class="section-title">내 계정</div>
      <div class="card list">${li('changePw', I.key, '비밀번호 변경', '')}${li('logout', I.logout, '로그아웃', '')}</div>
      ${contactHTML()}
      <p class="muted small" style="text-align:center;margin:22px 0 4px">Seoul Light and Salt Church · SLS 방송팀 관리 시스템</p>`;
  }
  return `
    <header class="topbar">
      <h1><small>${store.user.loginId === OWNER_ID ? '메인 관리자' : '전체 관리자'} · 전체 관리</small>SLS 방송팀 관리 시스템</h1>
      <button class="userchip" data-act="adTab" data-v="settings"><span class="avatar">${esc(store.user.name[0] || 'U')}</span>${esc(store.user.name)}</button>
    </header>
    ${store.mode === 'local' ? `<div class="modebar"><span class="dot"></span>로컬 모드 · 이 기기에만 저장돼요</div>` : `<div class="modebar"><span class="dot on"></span>클라우드 연결됨 · 실시간 공유 중</div>`}
    <main class="view admin">${body}</main>
    <nav class="tabbar"><div class="in">${tabs.map(([k, l, ic]) => `<button class="tab ${adminTab === k ? 'on' : ''}" data-act="adTab" data-v="${k}">${ic}${l}</button>`).join('')}</div></nav>`;
}
// 팀·역할 고르는 줄 (계정 만들기·수정 공용)
const teamRoleRows = cur => store.teams.map(t => `<div class="li tr-row" data-t="${t.id}" style="gap:10px">
  <input type="checkbox" class="tr-on" ${cur[t.id] ? 'checked' : ''} style="width:20px;height:20px;flex:none">
  <div class="grow" style="font-size:14px"><b>${esc(t.name)}</b></div>
  <select class="input tr-role" style="height:36px;width:92px;flex:none;padding:0 6px;font-size:13.5px">${ROLE_OPTS.map(r => `<option value="${r}" ${(cur[t.id] || 'member') === r ? 'selected' : ''}>${ROLES[r]}</option>`).join('')}</select></div>`).join('');
const readTeamRoles = el => Object.fromEntries([...el.querySelectorAll('.tr-row')].filter(r => r.querySelector('.tr-on').checked).map(r => [r.dataset.t, r.querySelector('.tr-role').value]));
function bindTeamRows(el) { el.querySelectorAll('.tr-row .tr-role').forEach(x => x.onchange = () => { x.closest('.tr-row').querySelector('.tr-on').checked = true; }); }
function openAdminUserEdit(id) {
  const u = adminUsers.find(x => x.uid === id); if (!u) return;
  const el = openSheet({
    title: `${u.name} · 팀과 역할`,
    body: `<label class="card li adm-box" style="gap:10px;margin-bottom:10px;cursor:pointer"><input type="checkbox" id="aeAdmin" ${u.admin ? 'checked' : ''} style="width:20px;height:20px;flex:none"><div class="grow"><b>전체 관리자</b><div class="d">메인 관리자와 같은 권한 · 모든 팀과 계정을 관리해요</div></div></label>
      <p class="muted small" style="margin:0 2px 10px">체크한 팀에 들어갈 수 있어요. 팀이 2개 이상이면 처음 접속할 때 팀을 고르는 화면이 나와요.</p>
      <div class="card list">${teamRoleRows(u.teams)}</div><div class="err" id="aeErr"></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="aeSave">저장</button>`,
  });
  bindTeamRows(el);
  $('#aeSave', el).onclick = async () => {
    const teams = readTeamRoles(el), admin = $('#aeAdmin', el).checked;
    if (!admin && !Object.keys(teams).length && !await confirmBox(`팀을 모두 빼면 ${u.name}님은 로그인할 수 없어요. 계속할까요?`, '저장', true)) return;
    if (admin !== !!u.admin && !await confirmBox(admin ? `${u.name}님에게 전체 관리자 권한(메인 관리자와 동일)을 줄까요?` : `${u.name}님의 전체 관리자 권한을 뺄까요?`, '저장', !admin)) return;
    const add = Object.keys(teams).filter(t => !u.teams[t] && !memberByName(t, u.name)), drop = Object.keys(u.teams).filter(t => !teams[t] && memberByName(t, u.name));
    if ((add.length || drop.length) && !await confirmBox(`팀 명단에도 같이 반영돼요.${add.length ? `\n· 명단에 추가: ${add.map(teamName).join(', ')}` : ''}${drop.length ? `\n· 명단에서 삭제: ${drop.map(teamName).join(', ')} (지난 기록의 이름은 유지)` : ''}`, '저장')) return;
    $('#aeSave', el).disabled = true;
    try {
      await store.setUserTeams(id, teams, admin);
      // 각 팀 명단: 체크한 팀엔 추가·직책 맞춤, 뺀 팀에선 삭제
      await syncRostersForAccount(u.name, u.teams, teams);
      closeSheet(el); toast('저장했어요 · 팀 명단에도 반영했어요'); loadAdminUsers(true); adminRefresh();
    } catch (e) { $('#aeErr', el).textContent = e.message; $('#aeSave', el).disabled = false; }
  };
}
function openAdminUserAdd() {
  const el = openSheet({
    title: '계정 만들기',
    body: `<label class="f">이름</label><input class="input" id="aName" placeholder="예: 김민">
      <label class="f">아이디 (한글·영문·숫자 2~20자)</label><input class="input" id="aId" autocapitalize="off" placeholder="예: 김민">
      <label class="f">초기 비밀번호 (6자 이상)</label><input class="input" id="aPw" autocomplete="new-password">
      <label class="f">권한</label><label class="card li adm-box" style="gap:10px;margin-bottom:10px;cursor:pointer"><input type="checkbox" id="aAdmin"  style="width:20px;height:20px;flex:none"><div class="grow"><b>전체 관리자</b><div class="d">메인 관리자와 같은 권한 · 모든 팀과 계정을 관리해요</div></div></label>
      <label class="f">팀과 역할 (여러 팀 가능 · 전체 관리자는 선택 안 해도 돼요)</label><div class="card list">${teamRoleRows({})}</div>
      <p class="muted small">이미 있는 아이디를 넣으면 그 계정에 체크한 팀을 추가해요.</p><div class="err" id="aErr"></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="aSave">만들기</button>`,
  });
  bindTeamRows(el);
  $('#aName', el).oninput = () => { const v = $('#aName', el).value.trim().replace(/\s.*$/, ''); if (!$('#aId', el).dataset.touched) $('#aId', el).value = v; };
  $('#aId', el).oninput = () => { $('#aId', el).dataset.touched = 1; };
  $('#aSave', el).onclick = async () => {
    const err = $('#aErr', el); err.textContent = '';
    const name = $('#aName', el).value.trim(), loginId = normId($('#aId', el).value), pw = $('#aPw', el).value, teams = readTeamRoles(el), admin = $('#aAdmin', el).checked;
    if (!name) return err.textContent = '이름을 입력해 주세요';
    if (!ID_RE.test(loginId)) return err.textContent = ID_MSG;
    if (loginId === OWNER_ID) return err.textContent = '관리자 아이디와 같을 수 없어요';
    if (pw.length < 6) return err.textContent = '비밀번호는 6자 이상이어야 해요';
    if (!admin && !Object.keys(teams).length) return err.textContent = '팀을 하나 이상 체크하거나 전체 관리자로 지정해 주세요';
    $('#aSave', el).disabled = true;
    try {
      const how = await store.createUser({ loginId, pw, name, teams, admin });
      await syncRostersForAccount(name, {}, teams);   // 체크한 팀 명단에도 추가
      closeSheet(el); toast((how === 'added' ? `이미 있는 '${loginId}' 계정에 팀을 추가했어요` : admin ? '전체 관리자 계정을 만들었어요' : '계정을 만들었어요') + (Object.keys(teams).length ? ' · 팀 명단에도 추가' : '')); loadAdminUsers(true); adminRefresh();
    }
    catch (e) { err.textContent = e.message; $('#aSave', el).disabled = false; }
  };
}
async function addTeam() {
  const nm = await promptBox('새 팀 만들기', '팀 이름 (예: 1부예배 방송팀)', ''); if (!nm) return;
  try { await store.createTeam(nm); toast(`'${nm}' 팀을 만들었어요`); if (!store.teamId) rerender(); }
  catch (e) { toast('실패: ' + e.message); }
}
function openEditTexts() {
  const st = D().settings;
  const el = openSheet({
    title: '팀 설정',
    body: `<label class="f">팀 이름 (상단·월간 이미지 제목)</label><input class="input" id="tTeam" value="${esc(st.teamName)}">
      <label class="f">예배 요일 (날짜 채우기·이번 주 기준)</label><select class="input" id="tDow">${DOW.map((d, i) => `<option value="${i}" ${serviceDow() === i ? 'selected' : ''}>${d}요일</option>`).join('')}</select>
      <label class="f">카드 제목 (주간 카드 오른쪽 위)</label><input class="input" id="tCard" value="${esc(st.cardTitle)}">
      <label class="f">하단 문구 (선택)</label><input class="input" id="tFoot" placeholder="예: VISION FILM CREW · 30분 전까지 세팅 완료!" value="${esc(st.footer)}">`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="tSave">저장</button>`,
  });
  $('#tSave', el).onclick = async () => {
    const nm = $('#tTeam', el).value.trim() || DEFAULT_SETTINGS.teamName;
    if (nm !== D().settings.teamName && store.renameTeam) await store.renameTeam(store.teamId, nm);
    await store.saveSettings({ serviceDow: Number($('#tDow', el).value), teamName: nm, cardTitle: $('#tCard', el).value.trim() || DEFAULT_SETTINGS.cardTitle, footer: $('#tFoot', el).value.trim() });
    closeSheet(el); toast('저장했어요');
  };
}
async function exportJson() {
  await loadAllHistory();
  const el = openSheet({
    title: '백업 파일 내보내기',
    body: `<div class="switch" style="margin-top:0"><div><b>연락처 포함</b><div class="muted small">GitHub 등 공개된 곳에 올릴 파일이면 꺼주세요</div></div><button class="tgl on" id="ePh"></button></div>`,
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="eGo">${I.down}내보내기</button>`,
  });
  $('#ePh', el).onclick = e => e.currentTarget.classList.toggle('on');
  $('#eGo', el).onclick = () => {
    const withPhone = $('#ePh', el).classList.contains('on');
    const out = { app: 'vfc-rotation', version: 1, exportedAt: new Date().toISOString(), settings: D().settings,
      members: membersSorted().map(m => withPhone ? m : { ...m, phone: '' }), rotations: Object.values(D().rotations).sort((a, b) => a.date.localeCompare(b.date)) };
    downloadBlob(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), `방송팀_로테이션_백업_${todayISO()}.json`);
    closeSheet(el); toast('백업 파일을 저장했어요');
  };
}
async function exportCsv() {
  await loadAllHistory();
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['날짜', 'PD', 'Cam1, 2 (Main1, 2)', 'Cam3 (L-Moving)', 'Cam4 (R-Moving)', 'Cam5, 6 (PTZ)', 'Cam7 (Jimmy Jib)', 'Text', '예비/휴가', '불참', '메모']];
  Object.values(D().rotations).sort((a, b) => a.date.localeCompare(b.date)).forEach(r => rows.push([dotDate(r.date), nameOf(r.pd), [nameOf(r.main1), nameOf(r.main2)].filter(Boolean).join(' / '), nameOf(r.cam3), nameOf(r.cam4), nameOf(r.ptz), nameOf(r.jib), nameOf(r.text), (r.spare || []).map(nameOf).join(', '), (r.absent || []).map(nameOf).join(', '), r.memo || '']));
  downloadBlob(new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `방송팀_로테이션_${todayISO()}.csv`);
  toast('CSV 파일을 저장했어요');
}
// 이름으로 적힌 기록 파일 { format: 'sls-rotation-names', members: [...], rotations: [{ date, pd: '이름', ... }] }
function importNames() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    let j; try { j = JSON.parse(await f.text()); } catch { return toast('파일을 읽지 못했어요'); }
    if (j.format !== 'sls-rotation-names' || !Array.isArray(j.rotations)) return toast('이름 기준 기록 파일이 아니에요');
    openNamesImport(j, f);
  };
  inp.click();
}
async function openNamesImport(j, f) {
  {
    await loadAllHistory();
    const base = n => String(n).replace(/\s*(강도사|전도사|목사|교역자)$/, '').trim();
    const ms = Object.values(D().members);
    const find = n => ms.find(m => m.name === n) || ms.find(m => base(m.name) === base(n));
    const newMembers = (j.members || []).filter(m => m.name && !find(m.name) && !(m.aliases || []).some(a => find(a)));
    const rots = j.rotations.filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date || ''));
    // 비어 있는 날짜(날짜 채우기로만 만든 것)는 기록으로 채우고, 내용이 있는 날짜는 건너뜀
    const isBlank = x => !SLOTS.some(sl => x[sl.k]) && !(x.spare || []).length && !(x.absent || []).length && !x.memo
      // 예전에 잘못 가져와 이름이 그대로 들어간 기록('(삭제된 팀원)'으로 보임)도 다시 채움
      || SLOTS.some(sl => { const v = x[sl.k]; return v && !/^[gn]:/.test(v) && !D().members[v]; });
    const exist = rots.filter(r => D().rotations[r.date] && !isBlank(D().rotations[r.date])), add = rots.filter(r => !D().rotations[r.date] || isBlank(D().rotations[r.date]));
    const curName = D().settings.teamName || '', fileTeam = j.team || '';
    const key = n => String(n).replace(/\s|예배|방송팀|팀/g, '');
    const mismatch = fileTeam && key(fileTeam) !== key(curName);
    const used = new Set(); rots.forEach(r => SLOTS.forEach(sl => { const v = r[sl.k]; if (v && !/^[gn]:/.test(v)) used.add(v); }));
    const el = openSheet({
      title: '로테이션 기록 가져오기', wide: true,
      body: `<p class="muted small" style="margin:-4px 2px 10px">${esc(j.source || f.name)}</p>
        ${mismatch ? `<div class="banner" style="background:var(--danger-soft);border-color:var(--danger);color:var(--danger);margin-bottom:10px">⚠ 이 파일은 <b>${esc(fileTeam)}</b> 기록이에요. 지금 보고 있는 팀은 <b>${esc(curName)}</b>이에요. 팀을 확인해 주세요.</div>` : ''}
        <div class="card list">
          <div class="li"><div class="grow"><b>새로 넣을 날짜</b><div class="d">${add.length ? `${dotDate(add[0].date)} ~ ${dotDate(add.at(-1).date)}` : '없음'}</div></div><b>${add.length}건</b></div>
          <div class="li"><div class="grow"><b>이미 있는 날짜 (건너뜀)</b>${exist.length ? `<div class="d">잘못 가져왔다면 아래 버튼으로 이 날짜들을 지울 수 있어요</div>` : ''}</div><b>${exist.length}건</b></div>
          <div class="li"><div class="grow"><b>명단에 새로 추가할 사람</b><div class="d">${newMembers.map(m => esc(m.name) + (m.active === false ? '(비활동)' : '')).join(', ') || '없음'}</div></div><b>${newMembers.length}명</b></div>
        </div>
        <p class="muted small" style="margin:10px 2px 0">이름은 명단의 이름과 맞춰 연결해요. 명단에 없는 사람은 '이름(용병)'으로 기록돼요.</p><div class="err" id="inErr"></div>`,
      foot: `${exist.length ? `<button class="btn danger" id="inDel">이 날짜 ${exist.length}건 지우기</button>` : ''}<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="inGo" ${(add.length || newMembers.length) && !mismatch ? '' : 'disabled'}>${mismatch ? '팀이 달라요' : '가져오기'}</button>`,
    });
    $('#inDel', el)?.addEventListener('click', async () => {
      if (!await confirmBox(`${curName}에서 이 파일에 있는 날짜 ${exist.length}건의 로테이션을 지울까요?\n(${dotDate(exist[0].date)} ~ ${dotDate(exist.at(-1).date)}) 되돌릴 수 없어요.`, '지우기', true)) return;
      try { for (const r of exist) await store.deleteRotation(r.date); closeSheet(el); toast(`${exist.length}건을 지웠어요`); }
      catch (e) { toast('실패: ' + e.message); }
    });
    $('#inGo', el).onclick = async () => {
      $('#inGo', el).disabled = true; $('#inGo', el).textContent = '가져오는 중…';
      try {
        let order = ms.length;
        const map = {};
        for (const m of newMembers) {
          const nm = { id: uid('m_'), name: m.name, age: m.age || '', phone: '', note: m.note || '', roles: m.roles || [], type: m.type || '팀원', active: m.active !== false, order: order++, ...(m.title !== undefined ? { title: m.title } : {}) };
          await store.saveMember(nm); ms.push(nm);
        }
        (j.members || []).forEach(m => { const x = find(m.name); if (x) (m.aliases || []).forEach(a => map[a] = x.id); });
        const idOf = v => !v ? null : /^[gn]:/.test(v) ? v : map[v] || find(v)?.id || GUEST + v;   // 명단에 없는 이름은 용병
        let n = 0;
        for (const r of add) {
          const o = { ...emptyRotation(r.date), memo: r.memo || '' };
          SLOTS.forEach(sl => o[sl.k] = idOf(r[sl.k]));
          o.spare = (r.spare || []).map(idOf).filter(Boolean); o.absent = (r.absent || []).map(idOf).filter(Boolean);
          await store.saveRotation(o); n++;
          if (n % 10 === 0) $('#inGo', el).textContent = `가져오는 중… ${n}/${add.length}`;
        }
        closeSheet(el); toast(`로테이션 ${n}건${newMembers.length ? `, 명단 ${newMembers.length}명` : ''}을 가져왔어요`);
      } catch (e) { $('#inErr', el).textContent = '실패: ' + e.message; $('#inGo', el).disabled = false; $('#inGo', el).textContent = '다시 시도'; }
    };
  }
}
function importJson() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const raw = JSON.parse(await f.text());
      if (raw?.format === 'sls-rotation-names') { toast('로테이션 기록 파일이라 이름 기준 가져오기로 열어요'); return openNamesImport(raw, f); }
      const data = normalizeImport(raw);
      if (!await confirmBox(`팀원 ${Object.keys(data.members).length}명, 로테이션 ${Object.keys(data.rotations).length}건으로 현재 데이터를 교체할까요?`, '가져오기', true)) return;
      await store.replaceAll(data); toast('가져오기 완료');
    } catch (e) { toast('가져오기 실패: ' + e.message); }
  };
  inp.click();
}

/* ───────── 이벤트 ───────── */
const ACT = {
  tab: v => { ui.tab = v; saveUI(); rerender(); window.scrollTo(0, 0); if (['members', 'settings'].includes(v)) syncMemberTitles(); },
  ym: v => { ui.ym = shiftYM(ui.ym, +v); rerender(); },
  ymPick: () => {
    const years = [...new Set([...allDates().map(d => d.slice(0, 4)), todayISO().slice(0, 4)])].sort();
    const el = openSheet({ title: '월 선택', body: years.map(y => `<div class="grp">${y}년</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px">${Array.from({ length: 12 }, (_, i) => { const ym = `${y}-${pad(i + 1)}`; const n = rotationsOfMonth(ym).length; return `<button class="btn ${ym === ui.ym ? 'primary' : n ? '' : 'ghost'}" data-ym="${ym}" style="height:52px;flex-direction:column;gap:0">${i + 1}월<span style="font-size:11px;font-weight:600;opacity:.6">${n ? n + '회' : ''}</span></button>`; }).join('')}</div>`).join('') + `<div style="margin-top:10px"><button class="btn block ghost" data-ym="${shiftYM(`${years.at(-1)}-12`, 1)}">${Number(years.at(-1)) + 1}년 1월로 이동</button></div>` });
    el.querySelectorAll('[data-ym]').forEach(b => b.onclick = () => { ui.ym = b.dataset.ym; closeSheet(el); rerender(); });
  },
  mview: v => { ui.monthView = v; saveUI(); rerender(); },
  toggleCounts: () => { ui.showCounts = !ui.showCounts; rerender(); },
  edit: v => openEditor(v),
  analysis: () => openAnalysis(defaultAnalysisRef()),
  addDate: () => {
    const sug = sundaysOf(ui.ym).find(d => !D().rotations[d]) || `${ui.ym}-01`;
    const el = openSheet({ title: '날짜 추가', body: `<label class="f">예배 날짜</label><input class="input" type="date" id="nd" value="${sug}"><p class="muted small">${svcDayName()} 외 특별예배도 추가할 수 있어요.</p>`, foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="ndGo">다음</button>` });
    $('#ndGo', el).onclick = () => { const d = $('#nd', el).value; if (!d) return; closeSheet(el); ui.ym = ymOf(d); rerender(); D().rotations[d] ? openEditor(d) : openEditor(d, true); };
  },
  fillSundays: async () => { const miss = sundaysOf(ui.ym).filter(d => !D().rotations[d]); for (const d of miss) await store.saveRotation(emptyRotation(d)); toast(`${miss.length}개 날짜를 추가했어요`); },
  toWeek: v => { ui.tab = 'week'; ui.weekDate = v; ui.weekMode = 'week'; saveUI(); rerender(); window.scrollTo(0, 0); },
  wdate: v => { ui.weekDate = v; rerender(); },
  wmode: v => { ui.weekMode = v; rerender(); },
  wym: v => {
    const months = [...new Set(allDates().map(ymOf))], t = months[months.indexOf(ymOf(ui.weekDate)) + +v];
    if (!t) return toast('더 이상 로테이션이 없어요');
    ui.weekDate = rotationsOfMonth(t)[0].date; rerender();
  },
  shareImg: () => shareImage(),
  saveImg: () => cardBlob ? (downloadBlob(cardBlob, fileName()), toast('이미지를 저장했어요')) : toast('이미지를 준비 중이에요'),
  copyImg: () => copyImage(),
  copyText: () => copyText(weekText(D().rotations[ui.weekDate]), '텍스트를 복사했어요. 카톡에 붙여넣기 하세요'),
  memf: v => { ui.memFilter = v; saveUI(); rerender(); },
  openMember: v => openMemberEditor(v),
  memberAn: v => openMemberAnalysis(v),
  notify: async v => { if (v < todayISO() && !await confirmBox(`${dotDate(v)}은(는) 이미 지난 날짜예요.\n그래도 알림 창을 열까요?`, '열기')) return; openNotify(v); },
  pushOn: () => enablePush(),
  pushOff: () => disablePush(),
  pushHide: () => { lsSet('vfc-rotation:pushHide', true); rerender(); },
  pushTest: async () => {
    try {
      const subs = await store.listMySubs();
      if (!subs.length) return toast('이 계정에 등록된 기기가 없어요');
      const res = await fetch(CFG.pushApi, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ items: subs.map(s => ({ sub: { endpoint: s.endpoint, keys: s.keys }, payload: { title: '🔔 테스트 알림', body: 'SLS 방송팀 관리 시스템 알림이 잘 와요!', url: location.origin + location.pathname, tag: 'test' } })) }) });
      const j = await res.json().catch(() => ({}));
      toast(res.ok ? `테스트 알림 ${j.sent}건 보냈어요` : '실패: ' + (j.error || res.status));
    } catch (e) { toast('실패: ' + e.message); }
  },
  selfAbsent: async v => {
    const me = myMemberId(); if (!me) return toast('명단과 연결된 계정이 아니에요. 관리자에게 문의해주세요');
    const r = D().rotations[v]; if (!r) return;
    const on = !(r.absent || []).includes(me), ps = positionsOf(r, me), when = `${dotDate(v).slice(5)}(${dow(v)})`;
    const msg = on
      ? `${when} 예배에 불참으로 체크할까요?${ps.length ? `\n\n지금 ${ps.join(', ')}에 배정돼 있어요. 체크하면 리더에게 '확인 필요'로 표시돼요.` : ''}`
      : `${when} 불참 체크를 취소할까요?`;
    if (!await confirmBox(msg, on ? '불참 체크' : '불참 취소')) return;
    try { await store.setSelfAbsent(v, me, on); toast(on ? '불참으로 체크했어요' : '불참을 취소했어요'); }
    catch (e) { toast(e.message); }
  },
  ack: async v => { const me = myMemberId(); if (!me) return toast('명단과 연결된 계정이 아니에요'); try { await store.saveAck(v, me); toast('확인했어요 👍'); } catch (e) { toast(e.message); } },
  addMember: () => openMemberEditor(null),
  bulkMembers: () => openBulkMembers(),
  me: () => { ui.tab = 'settings'; saveUI(); rerender(); },
  changePw: () => openChangePw(),
  logout: async () => { if (!await confirmBox('로그아웃할까요?', '로그아웃')) return; await store.logout(); rerender(); },
  addUser: () => openAddUser(),
  orphanAdd: async v => {
    const u = teamAccts?.find(x => x.uid === v); if (!u) return;
    const m = { id: uid('m_'), name: u.name, age: '', phone: '', note: '', roles: [], type: '팀원', active: true, order: Object.keys(D().members).length, title: u.role === 'member' ? '' : u.role };
    await store.saveMember(m);
    try { if (canManage(u)) await store.setTeamRole(u.uid, store.teamId, u.role); } catch {}
    toast(`${u.name}님을 명단에 추가했어요`); loadTeamAccts(true);
  },
  bulkUsers: () => openBulkUsers(),
  delUser: async (v, el) => {
    if (!await confirmBox(`${el.dataset.n}님을 이 팀(${D().settings.teamName})에서 뺄까요?\n다른 팀이 없으면 더 이상 로그인해서 볼 수 없어요.`, '팀에서 빼기', true)) return;
    try { await store.setTeamRole(v, store.teamId, null); toast('팀에서 뺐어요'); } catch (e) { toast('실패: ' + e.message); } loadTeamAccts(true);
  },
  resetUserPw: async v => {
    const el = openSheet({ title: '비밀번호 초기화', body: `<label class="f">새 비밀번호 (6자 이상)</label><input class="input" id="rp">`, foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="rpGo">변경</button>` });
    $('#rpGo', el).onclick = async () => { const p = $('#rp', el).value; if (p.length < 6) return toast('6자 이상 입력해 주세요'); await store.resetPassword(v, p); closeSheet(el); toast('비밀번호를 바꿨어요'); };
  },
  editTexts: () => openEditTexts(),
  teamPick: () => openTeamPicker(),
  enterTeam: v => goTeam(v),
  adminHome: () => goTeam(null),

  adAdd: () => openAdminUserAdd(),
  adToRoster: async v => {
    const u = (adminUsers || []).find(x => x.uid === v); if (!u) return;
    try { await syncRostersForAccount(u.name, {}, u.teams); toast(`${Object.keys(u.teams).map(teamName).join(', ')} 명단에 추가했어요`); } catch (e) { toast('실패: ' + e.message); }
    adminRefresh();
  },
  adTab: v => { adminTab = v; adminQ = ''; lsSet('vfc-rotation:adminTab', v); $('#app').innerHTML = renderAdminHome(); bindAdmin(); window.scrollTo(0, 0); if (['home', 'stats', 'roster'].includes(v)) loadAdminSnaps(); },
  rosterTF: v => { rosterTF = v; redrawAdmin(); },
  rosterOpen: v => openRosterMember(v),
  rosterAll: () => { rosterAll = !rosterAll; redrawAdmin(); },
  rosterEdit: v => { goTeam(v); ui.tab = 'members'; saveUI(); rerender(); },
  adPersonal: v => openTeamPersonal(v),
  adRefresh: () => { adminSnapAt = 0; redrawAdmin(); loadAdminSnaps(true); },
  adTF: v => { adminTF = v; const y = window.scrollY; $('#app').innerHTML = renderAdminHome(); bindAdmin(); window.scrollTo(0, y); },
  adEdit: v => openAdminUserEdit(v),
  adDel: async (v, el) => {
    const u = (adminUsers || []).find(x => x.uid === v); if (!u) return;
    const inR = store.teams.filter(t => memberByName(t.id, u.name)).map(t => t.id);
    const pick = inR.length ? await choiceBox(`${u.name}님의 계정을 삭제할까요?\n${inR.map(teamName).join(', ')} 명단에도 이름이 있어요.`, [['cancel', '취소', ''], ['acct', '계정만 삭제', 'danger'], ['all', '명단에서도 삭제', 'danger']])
      : (await confirmBox(`${u.name}님의 계정을 삭제할까요?\n더 이상 로그인할 수 없어요.`, '삭제', true) ? 'acct' : 'cancel');
    if (pick === 'cancel' || !pick) return;
    try {
      await store.deleteUser(v);
      if (pick === 'all') for (const t of inR) await removeRoster(t, u.name);
      toast(pick === 'all' ? '계정과 팀 명단에서 삭제했어요' : '계정을 삭제했어요');
    } catch (e) { toast('실패: ' + e.message); } loadAdminUsers(true); adminRefresh();
  },
  teamAdd: () => addTeam(),
  teamRename: async v => {
    const t = store.teams.find(x => x.id === v); if (!t) return;
    const nm = await promptBox('팀 이름 변경', '팀 이름', t.name); if (!nm || nm === t.name) return;
    try { await store.renameTeam(v, nm); toast('이름을 바꿨어요'); if (!store.teamId) rerender(); } catch (e) { toast('실패: ' + e.message); }
  },
  exportJson: () => exportJson(),
  exportCsv: () => exportCsv(),
  importJson: () => importJson(),
  importNames: () => importNames(),
  resetSeed: async () => { if (!await confirmBox('현재 데이터를 지우고 기존 구글 시트 데이터(2026.01~11 로테이션 + 명단)로 되돌릴까요?\n연락처는 백업 파일 가져오기로 넣을 수 있어요.', '되돌리기', true)) return; await store.replaceAll(seedData()); toast('되돌렸어요'); },
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const f = ACT[el.dataset.act]; if (f) { e.preventDefault(); f(el.dataset.v, el); }
});
// 검색창: 한글 입력(조합) 중에는 화면을 다시 그리지 않음 — 다시 그리면 'ㄱㅣㅁ'처럼 글자가 깨짐
let composing = false, renderAfterIME = false, adminAfterIME = false;
// 검색할 때는 입력창은 그대로 두고 목록만 바꿈 (빠르게 쳐도 글자가 빠지지 않게)
function patchFrom(html, id) { const tmp = document.createElement('div'); tmp.innerHTML = html; const src = tmp.querySelector('#' + id), dst = $('#' + id); if (src && dst) dst.innerHTML = src.innerHTML; }
function applySearch(t) {
  if (t.id === 'memq') { ui.memQuery = t.value; patchFrom(renderMembers(), 'memBody'); }
  if (t.id === 'adQ') { adminQ = t.value; patchFrom(renderAdminHome(), 'adBody'); }
}
document.addEventListener('compositionstart', () => { composing = true; }, true);
document.addEventListener('compositionend', e => {
  composing = false;
  if (['memq', 'adQ'].includes(e.target.id)) { renderAfterIME = adminAfterIME = false; applySearch(e.target); return; }
  if (renderAfterIME) { renderAfterIME = false; rerender(); }
  if (adminAfterIME) { adminAfterIME = false; redrawAdmin(); }
}, true);
document.addEventListener('input', e => applySearch(e.target));

/* ───────── 로딩 화면 (로고 + 환영 문구) ───────── */
const ROLE_TITLE = { pastor: '교역자', leader: '팀장', subleader: '부팀장' };
function greetingName(u) {
  const title = ROLE_TITLE[u.role];
  if (!title) return `${u.name}님`;
  const base = String(u.name || '').replace(/\s*(강도사|전도사|목사|교역자|부팀장|팀장)$/, '').trim();
  return `${base} ${title}님`;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function greet(u) {
  const sp = $('#splash'), tx = $('#spText'); if (!sp || !u) return hideSplash();
  sp.classList.remove('out');
  tx.innerHTML = `<span class="nm">${esc(greetingName(u))}</span> 환영합니다`;
  requestAnimationFrame(() => tx.classList.add('on'));
  await wait(1700); hideSplash();
}
function hideSplash() { const sp = $('#splash'); if (!sp) return; sp.classList.add('out'); setTimeout(() => $('#spText')?.classList.remove('on'), 500); }

/* ───────── 시작 ───────── */
(async function boot() {
  const t0 = Date.now();
  try {
    store = CFG.firebase ? new FirebaseStore() : new LocalStore();
    await store.init();
  } catch (e) {
    console.error(e);
    hideSplash();
    $('#app').innerHTML = `<div class="login"><div class="box"><h1>연결 오류</h1><p class="muted">Firebase에 연결하지 못했어요. config.js 설정과 인터넷 연결을 확인해 주세요.</p><pre class="small" style="white-space:pre-wrap">${esc(e.message)}</pre></div></div>`;
    return;
  }
  if (PUSH.configured() && PUSH.supported()) getSW().catch(e => console.warn('sw', e));
  store.subscribe(() => {
    if (!store.user) return;
    if (store.ready) {
      syncPushTeam(); if (['members', 'settings'].includes(ui.tab)) syncMemberTitles();
      if (ui.pendingMember && D().members[ui.pendingMember]) { const id = ui.pendingMember; ui.pendingMember = null; setTimeout(() => openMemberEditor(id), 50); }
    }
    const y = window.scrollY; rerender(); window.scrollTo(0, y);
    if (sheetStack.length && draft) renderEditorBody();
  });
  rerender();
  if (store.user) { await wait(Math.max(0, 500 - (Date.now() - t0))); greet(store.user); } else hideSplash();
})();
