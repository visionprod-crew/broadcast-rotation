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
const EMPTY_TEAM = () => ({ members: {}, rotations: {}, settings: { ...DEFAULT_SETTINGS }, acks: {}, avail: {}, checks: {} });
// 사람 기록 (한 사람 = 기록 하나) — 로컬 모드 저장 위치
const LS_PEOPLE = 'vfc-rotation:people';
const LS_NAMES = 'vfc-rotation:names';   // 방송팀 전체 이름 목록 (용병 검색용: 이름·또래·소속 팀만)
const DEL = Symbol('del');   // applyOps에서 필드 지우기
// 같은 사람 찾기용 이름: 끝의 직함과 띄어쓰기를 뺌 ('이현준 강도사' → '이현준')
const nameKey = n => String(n || '').replace(/\s*(강도사|전도사|목사|교역자|부팀장|팀장)$/, '').replace(/\s+/g, '');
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
  // ── 사람 기록 ──
  _people() { return lsGet(LS_PEOPLE, {}); }
  async listPeople() { return Object.entries(this._people()).map(([id, p]) => ({ ...clone(p), id })); }
  async getPerson(pid) { const p = this._people()[pid]; return p ? { ...clone(p), id: pid } : null; }
  async listNames() { return Object.entries(lsGet(LS_NAMES, {})).map(([id, x]) => ({ ...x, id })); }
  async listPushSubsByUid() { return []; }
  async loadTeamAll(t) { const d = this._teamData(t); return { members: clone(d.members || {}), rotations: clone(d.rotations || {}), settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) } }; }
  // 여러 문서를 한 번에: { op: 'set'|'merge'|'update'|'delete', path: ['people', id] | ['members', 팀, id] | ['users', uid], data }
  async applyOps(ops) {
    const ppl = this._people(), names = lsGet(LS_NAMES, {}), teams = {};
    const put = (o, data) => {
      for (const [k, v] of Object.entries(data || {})) {
        const ks = k.split('.'); let x = o; ks.slice(0, -1).forEach(y => x = (x[y] ||= {}));
        if (v === DEL) delete x[ks.at(-1)]; else x[ks.at(-1)] = v && typeof v === 'object' ? clone(v) : v;
      }
      return o;
    };
    for (const { op, path, data } of ops) {
      if (path[0] === 'people') { const id = path[1]; if (op === 'delete') delete ppl[id]; else ppl[id] = put(op === 'set' ? {} : (ppl[id] || {}), data); }
      else if (path[0] === 'names') { const id = path[1]; if (op === 'delete') delete names[id]; else names[id] = put(op === 'set' ? {} : (names[id] || {}), data); }
      else if (path[0] === 'members') {
        const [, t, id] = path, d = teams[t] ||= this._teamData(t); d.members ||= {};
        if (op === 'delete') delete d.members[id]; else d.members[id] = put(op === 'set' ? {} : (d.members[id] || {}), data);
      } else if (path[0] === 'users') {
        const u = this.users.find(x => x.uid === path[1]); if (!u) throw new Error('계정을 찾지 못했어요');
        if (op === 'delete') this.users = this.users.filter(x => x !== u); else put(u, data);
      }
    }
    lsSet(LS_PEOPLE, ppl); lsSet(LS_NAMES, names); this._persistUsers();
    for (const [t, d] of Object.entries(teams)) this._teamSave(t, d);
    if (!(this.teamId in teams)) this._emit();
  }
  // 로그인 만들기 — 같은 아이디의 계정이 이미 있으면 (사람 연결이 없을 때만) 그 계정을 연결
  async createLogin({ loginId, pw, name, teams, memberIds, pid, admin = false }) {
    const ex = this.users.find(u => u.loginId === loginId);
    if (ex) {
      if (ex.role === 'owner' || (ex.pid && ex.pid !== pid)) throw new Error('이미 다른 사람이 쓰는 아이디예요');
      if (nameKey(ex.name) !== nameKey(name)) throw new Error(`'${loginId}'는 ${ex.name}님의 아이디예요`);
      return { how: 'relinked', uid: ex.uid };
    }
    const u = { uid: uid('u_'), loginId, name, teams, memberIds, pid, ...(admin ? { admin: true } : {}), hash: await sha(loginId + ':' + pw), createdAt: Date.now() };
    this.users.push(u); this._persistUsers(); return { how: 'created', uid: u.uid };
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
  async saveAvail(date, memberId, ans) { (this.data.avail ||= {})[`${date}_${memberId}`] = { date, memberId, uid: this.user.uid, ans, at: Date.now() }; this._save(); }
  async setTeamFlag(k, v) { this.data.settings = { ...this.data.settings, [k]: v }; this._save(); }
  async saveCheck(date, key, done) { (this.data.checks ||= {})[`${date}_${key}`] = { date, key, done, uid: this.user.uid, by: this.user.name, at: Date.now() }; this._save(); }
  async replaceAll(d) { this.data = { ...clone(d), acks: this.data.acks || {}, avail: this.data.avail || {}, checks: this.data.checks || {} }; this._save(); }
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
    const snap = {}, fire = () => this.adminCb?.(snap, this.adminUsersLive, this.adminPeopleLive, this.adminPeopleErr, this.adminNamesLive);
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
    // 사람 기록 (한 사람 = 기록 하나)
    U.push(F.onSnapshot(F.collection(this.db, 'people'), x => { this.adminPeopleErr = null; this.adminPeopleLive = x.docs.map(d => ({ ...d.data(), id: d.id })); fire(); },
      e => { console.warn('people', e.code); this.adminPeopleErr = e.code || e.message; fire(); }));
    U.push(F.onSnapshot(F.collection(this.db, 'names'), x => { this.adminNamesLive = x.docs.map(d => ({ ...d.data(), id: d.id })); fire(); }, e => console.warn('names', e.code)));
  }
  stopAdmin() { (this.adminUnsubs || []).forEach(f => f()); this.adminUnsubs = []; this.adminKey = null; this.adminUsersLive = this.adminPeopleLive = this.adminNamesLive = undefined; }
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
    // 참석 여부 응답 (다가오는 예배 것만)
    U.push(F.onSnapshot(F.query(this.col('avail'), F.where('date', '>=', addDays(todayISO(), -7))), s => { const o = {}; s.forEach(d => o[d.id] = d.data()); this.data.avail = o; this._emit(); }, e => console.warn('avail', e.code)));
    // 예배 전 체크리스트 (최근 5주 것만 실시간, 더 지난 날짜는 열 때 한 번 불러옴)
    this.ckOld = {}; this.ckOldDates = new Set();
    U.push(F.onSnapshot(F.query(this.col('checks'), F.where('date', '>=', addDays(todayISO(), -35))), s => { const o = {}; s.forEach(d => o[d.id] = d.data()); this.data.checks = { ...this.ckOld, ...o }; this._emit(); }, e => console.warn('checks', e.code)));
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
      if (!ex) throw new Error(`'${loginId}'는 예전에 삭제된 계정의 아이디예요. 전체 관리 → 설정 → '예전에 삭제된 아이디 정리'에서 지우면 다시 쓸 수 있어요 (또는 다른 아이디로 만들어 주세요)`);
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
  // ── 사람 기록 ──
  async listPeople() { const s = await this.F.getDocs(this.F.collection(this.db, 'people')); return s.docs.map(d => ({ ...d.data(), id: d.id })); }
  async getPerson(pid) { const s = await this.F.getDoc(this.F.doc(this.db, 'people', pid)); return s.exists() ? { ...s.data(), id: pid } : null; }
  async listNames() { const s = await this.F.getDocs(this.F.collection(this.db, 'names')); return s.docs.map(d => ({ ...d.data(), id: d.id })); }
  async loadTeamAll(t) {
    const { F } = this, obj = s => { const o = {}; s.forEach(d => o[d.id] = d.data()); return o; };
    const [m, r, st] = await Promise.all([F.getDocs(this.col('members', t)), F.getDocs(this.col('rotations', t)), F.getDoc(this.ref('settings', 'main', t))]);
    return { members: obj(m), rotations: obj(r), settings: { ...DEFAULT_SETTINGS, ...(st.data() || {}) } };
  }
  _path(p) { return p[0] === 'members' ? this.ref('members', p[2], p[1]) : this.F.doc(this.db, p[0], p[1]); }
  // 여러 문서를 한 번에 (400개씩 묶어서 — 한 묶음은 모두 저장되거나 모두 안 됨)
  async applyOps(ops) {
    const { F, db } = this;
    const val = d => { const o = {}; for (const [k, v] of Object.entries(d || {})) { if (v === undefined) continue; o[k] = v === DEL ? F.deleteField() : v && typeof v === 'object' ? this._clean(v) : v; } return o; };
    for (let i = 0; i < ops.length; i += 400) {
      const b = F.writeBatch(db);
      ops.slice(i, i + 400).forEach(({ op, path, data }) => {
        const r = this._path(path);
        if (op === 'delete') b.delete(r); else if (op === 'set') b.set(r, val(data)); else if (op === 'merge') b.set(r, val(data), { merge: true }); else b.update(r, val(data));
      });
      try { await b.commit(); } catch (e) { throw new Error(e.code === 'permission-denied' ? '권한이 없어요 (보안 규칙을 확인해 주세요)' : e.message); }
    }
  }
  async createLogin({ loginId, pw, name, teams, memberIds, pid, admin = false }) {
    const { F, db } = this, editTeam = Object.keys(teams)[0] || null;
    this.sec ||= this.appM.initializeApp(CFG.firebase, 'secondary');
    const sa = this.A.getAuth(this.sec);
    let cred;
    try { cred = await this.A.createUserWithEmailAndPassword(sa, this.email(loginId), pw); }
    catch (e) {
      if (e.code !== 'auth/email-already-in-use') throw this._authMsg(e);
      const q = await F.getDocs(F.query(F.collection(db, 'users'), F.where('loginId', '==', loginId)));
      const ex = q.docs[0], v = ex?.data();
      if (!ex) throw new Error(`'${loginId}'는 예전에 삭제된 계정의 아이디예요. 전체 관리 → 설정 → '예전에 삭제된 아이디 정리'에서 지우면 다시 쓸 수 있어요 (또는 다른 아이디로 만들어 주세요)`);
      if (v.role === 'owner' || (v.pid && v.pid !== pid)) throw new Error('이미 다른 사람이 쓰는 아이디예요');
      if (nameKey(v.name) !== nameKey(name)) throw new Error(`'${loginId}'는 ${v.name}님의 아이디예요`);
      return { how: 'relinked', uid: ex.id };
    }
    try { await F.setDoc(F.doc(db, 'users', cred.user.uid), { loginId, name, teams, memberIds, pid, ...(editTeam ? { editTeam } : {}), ...(admin ? { admin: true } : {}), createdAt: Date.now() }); }
    finally { await this.A.signOut(sa).catch(() => {}); }
    return { how: 'created', uid: cred.user.uid };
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
  // 다른 팀 용병: 계정(uid)으로 알림 등록 찾기
  async listPushSubsByUid(uids) {
    const { F, db } = this, out = new Map();
    for (let i = 0; i < uids.length; i += 30) (await F.getDocs(F.query(F.collection(db, 'pushSubs'), F.where('uid', 'in', uids.slice(i, i + 30))))).forEach(d => out.set(d.id, { id: d.id, ...d.data() }));
    return [...out.values()];
  }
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
  async saveAvail(date, memberId, ans) {
    try { await this.F.setDoc(this.ref('avail', `${date}_${memberId}`), { date, memberId, uid: this.user.uid, ans, at: Date.now() }); }
    catch (e) { throw new Error(e.code === 'permission-denied' ? '권한이 없어요 (관리자: Firebase 보안 규칙 업데이트 필요)' : e.message); }
  }
  async setTeamFlag(k, v) {
    try { await this.F.setDoc(this.ref('settings', 'main'), { [k]: v }, { merge: true }); }
    catch (e) { throw new Error(e.code === 'permission-denied' ? '권한이 없어요 (관리자: Firebase 보안 규칙 업데이트 필요)' : e.message); }
  }
  async saveCheck(date, key, done) {
    try { await this.F.setDoc(this.ref('checks', `${date}_${key}`), { date, key, done, uid: this.user.uid, by: this.user.name, at: Date.now() }); }
    catch (e) { throw new Error(e.code === 'permission-denied' ? '권한이 없어요 (관리자: Firebase 보안 규칙 업데이트 필요)' : e.message); }
  }
  async loadChecks(date) {
    const { F } = this, t = this.teamId, s = await F.getDocs(F.query(this.col('checks'), F.where('date', '==', date)));
    if (t !== this.teamId) return;
    s.forEach(d => this.ckOld[d.id] = d.data()); this.ckOldDates.add(date);
    this.data.checks = { ...this.data.checks, ...this.ckOld }; this._emit();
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
// 포지션에 배정된 용병 → 방송팀 전체 이름 목록에서 같은 이름을 찾아 계정(uid) 연결 (다른 팀 사람이면 폰 알림 가능)
function guestTargets(r, withSpare) {
  const gs = []; SLOTS.forEach(s => { const id = r[s.k]; if (isGuest(id) && !gs.includes(id)) gs.push(id); });
  if (withSpare) (r.spare || []).forEach(id => { if (isGuest(id) && !gs.includes(id)) gs.push(id); });
  return gs;
}
async function loadDir() {
  if (dirCache.list && dirCache.at > Date.now() - 60000) return dirCache.list;
  dirCache.list = await store.listNames(); dirCache.at = Date.now(); return dirCache.list;
}
async function guestInfo(gids) {
  let dir = []; try { dir = await loadDir(); } catch {}
  return gids.map(gid => { const name = guestName(gid), hit = dir.filter(x => x.name === name && !(x.teams || []).includes(store.teamId)); return { gid, name, uid: (hit.find(x => x.uid) || {}).uid || null, known: hit.length > 0 }; });
}
const fmtTime = t => { const d = new Date(t); return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function smsHref(nums, body) {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const b = encodeURIComponent(body);
  return ios ? `sms:/open?addresses=${nums.join(',')}&body=${b}` : `sms:${nums.join(',')}?body=${b}`;
}
function noticeText(r) { return `📣 포지션 알림 [담당리더 : ${store.user?.name || ''}]\n${weekText(r)}\n\n앱에서 내 포지션을 확인하고 '확인했어요'를 눌러주세요 👉 ${location.origin + location.pathname}`; }
function myBannerHTML() {
  return pushBannerHTML() + availAskHTML() + myNextHTML();
}
/* ── 참석 여부 확인 (팀 설정에서 켠 팀만) ──
 * 교역자·팀장·부팀장이 날짜 카드에서 '참석 여부 묻기' → 팀원은 참석/불참 선택 → 카드의 '참여 가능' 줄·현황 창에서 확인 */
const availOn = () => !!D().settings?.availCheck;
const availOf = (date, id) => D().avail?.[`${date}_${id}`] || null;
const availTargets = () => Object.values(D().members).filter(m => m.active !== false && titleOf(m) !== 'pastor').map(m => m.id);   // 활동 중인 팀원 (교역자 제외)
function availStats(r) {
  const ids = availTargets(), yes = [], no = [], none = [];
  ids.forEach(id => { const a = availOf(r.date, id); (a?.ans === 'yes' ? yes : a?.ans === 'no' ? no : none).push(id); });
  return { ids, yes, no, none };
}
function availAskHTML() {
  if (!availOn()) return '';
  const me = myMemberId(); if (!me || !availTargets().includes(me)) return '';
  const today = todayISO();
  return Object.values(D().rotations).filter(r => r.availReq && r.date >= today && !availOf(r.date, me)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3)
    .map(r => `<div class="mybanner card" style="flex-wrap:wrap">
      <div class="grow"><div class="small muted" style="font-weight:700">🙋 참석 여부 확인${r.availReq.by ? ` [${esc(r.availReq.by)}]` : ''}</div>
        <div class="mb-pos">${dotDate(r.date).slice(5)}(${dow(r.date)}) 예배 참석 가능하신가요?</div></div>
      <div class="row" style="gap:6px"><button class="btn sm primary" data-act="availAns" data-v="${r.date}|yes">참석</button><button class="btn sm" data-act="availAns" data-v="${r.date}|no">불참</button></div>
    </div>`).join('');
}
async function sendAvailPush(r, ids) {
  if (!PUSH.configured()) return { none: true };
  const subs = await store.listPushSubs(ids);
  if (!subs.length) return { sent: 0 };
  const url = location.origin + location.pathname;
  const items = subs.map(s => ({ sub: { endpoint: s.endpoint, keys: s.keys }, payload: { title: `🙋 ${dotDate(r.date).slice(5)}(${dow(r.date)}) 예배 참석 여부`, body: `${member(s.memberId)?.name || ''}님, 참석 가능하신가요?\n앱에서 참석/불참을 눌러주세요 · ${D().settings.teamName}`, url, tag: `avail-${store.teamId}-${r.date}` } }));
  const res = await fetch(CFG.pushApi, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ items }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || res.status);
  for (const id of (j.results || []).filter(x => x.gone).map(x => subs.find(s => s.endpoint === x.endpoint)?.id).filter(Boolean)) await store.deletePushSub(id);
  return { sent: new Set((j.results || []).filter(x => x.ok).map(x => subs.find(s => s.endpoint === x.endpoint)?.memberId)).size };
}
function openAvail(date) {
  const el = openSheet({ title: `${dotDate(date).slice(5)}(${dow(date)}) 참여 가능 인원 현황`, body: '<div id="avBody"></div>', wide: true });
  let subs = null;
  const loadSubs = async () => { if (!PUSH.configured()) return; try { subs = new Set((await store.listPushSubs(availTargets())).map(s => s.memberId)); draw(); } catch (e) { console.warn(e); } };
  const draw = () => {
    const r = D().rotations[date]; if (!r) return;
    const st = availStats(r), nm = id => member(id)?.name || '';
    const grp = (title, ids, cls, push) => `<div class="section-title">${title} <span class="muted small" style="font-weight:600;margin-left:4px">${ids.length}명</span></div>
      <div class="card" style="padding:12px 14px">${ids.length ? `<div class="row" style="flex-wrap:wrap;gap:6px">${ids.map(id => { const a = availOf(date, id); return `<span class="chip ${cls}">${esc(nm(id))}${push && subs?.has(id) ? ' 📲' : ''}${a ? ` <small style="opacity:.7;font-weight:500">${fmtTime(a.at)}</small>` : ''}</span>`; }).join('')}</div>` : '<span class="muted small">없음</span>'}</div>`;
    $('#avBody', el).innerHTML = `
      <div class="banner" style="margin-bottom:4px">${r.availReq ? `<b>참석 여부를 물어봤어요</b> · ${fmtTime(r.availReq.at)}${r.availReq.by ? ` · ${esc(r.availReq.by)}` : ''}${r.availReq.lastAt ? `<br>다시 알림 · ${fmtTime(r.availReq.lastAt)}` : ''}` : '아직 묻지 않았어요. 묻기를 누르면 팀원 앱 맨 위에 참석/불참 버튼이 보이고, 폰 알림을 켠 사람에게는 알림도 가요.'}</div>
      ${grp('참석', st.yes, 'spare')}${grp('불참', st.no, 'absent')}${grp('미응답', st.none, '', true)}
      <button class="btn primary" id="avAsk" style="height:48px;width:100%;margin-top:14px">🙋 ${r.availReq ? `미응답자에게 다시 알림 (${st.none.length}명)` : `참석 여부 묻기 (${st.ids.length}명)`}</button>
      <p class="muted small" style="margin:8px 2px 0">활동 중인 팀원에게 물어요 (교역자 제외). ${PUSH.configured() ? '📲 표시는 폰 알림을 켠 사람이에요. ' : ''}포지션을 고를 때도 참석/불참이 같이 보여요.</p>`;
    const btn = $('#avAsk', el); btn.disabled = !!r.availReq && !st.none.length;
    btn.onclick = async () => {
      const first = !r.availReq, to = first ? st.ids : st.none;
      if (!to.length) return;
      btn.disabled = true; btn.textContent = '보내는 중…';
      try {
        await store.saveRotation({ ...clone(r), availReq: first ? { at: Date.now(), by: store.user.name } : { ...r.availReq, lastAt: Date.now() } });
        let msg = first ? '참석 여부를 물어봤어요' : '미응답자에게 다시 알렸어요';
        try { const p = await sendAvailPush(r, to); if (!p.none) msg += ` · 폰 알림 ${p.sent}명`; } catch (e) { msg += ` · 폰 알림 실패: ${e.message}`; }
        toast(msg);
      } catch (e) { toast('실패: ' + e.message); }
      draw();
    };
  };
  draw(); loadSubs();
  const off = () => draw(); store.subscribe(off); el._onClose = () => store.listeners.delete(off);
}
/* ───────── 예배 전 체크리스트 (팀·날짜별) ─────────
 * 항목 목록: 팀 설정(settings)의 checklist — 없으면 아래 기본 목록(금요심야 방송팀 체크리스트)
 * 체크 기록: checks/{날짜_항목열쇠} = { date, key, done, uid, by, at } — 팀원 누구나 체크, 본인 이름으로 남음
 * 항목열쇠: 자리(units)가 있는 담당은 '항목id@자리id', 없으면 '항목id'
 * 항목 편집: 교역자·팀장·부팀장 (only = 그 자리에서만 보이는 항목) */
const DEFAULT_CHECKLIST = { sections: [
  { id: 'sub', name: '자막', color: '#e0a800', slots: ['text'], items: [
    { id: 'sub-beam', text: '빔 프로젝터를 켰나요?' },
    { id: 'sub-prompter', text: '프롬프터 자막 화면을 켰나요?' },
    { id: 'sub-ready', text: '찬양, 설교 제목과 설교자, 본문, 인용 구문이 모두 준비됐나요?' },
    { id: 'sub-lyrics', text: '찬양 가사의 순서와 맞춤법을 확인했나요?' },
    { id: 'sub-avmute', text: '찬양 때 중앙 자막을 AV Mute로 끄고 켜는 작업을 했나요?' },
  ] },
  { id: 'pd', name: 'PD', color: '#e8592f', slots: ['pd'], items: [
    { id: 'pd-atem', text: '아템 불러오기를 했나요?' },
    { id: 'pd-youtube', text: '유튜브 송출 예약을 했나요?' },
    { id: 'pd-dvr', text: 'DVR을 끄고, ‘송출 종료 후 다시 보기 일부 공개로 전환’을 켰나요?' },
    { id: 'pd-light', text: '강대상 불을 껐나요?' },
    { id: 'pd-intercom', text: '인터폰 통신은 잘 되나요?' },
    { id: 'pd-golive', text: '유튜브 송출 버튼을 예배 시작 전에 눌렀나요?' },
    { id: 'pd-prayer', text: '찬양이 마친 뒤, 기도회용 화면을 준비했나요?' },
  ] },
  { id: 'cam', name: '카메라', color: '#2b8fd6', units: [
    { id: 'main', name: '메인', desc: '1·2번 메인캠', slots: ['main1', 'main2'] },
    { id: 'mv3', name: '무빙3', desc: '3번 무빙캠', slots: ['cam3'] },
    { id: 'mv4', name: '무빙4', desc: '4번 무빙캠', slots: ['cam4'] },
    { id: 'ptz', name: 'PTZ', desc: '5·6번 PTZ', slots: ['ptz'] },
    { id: 'jib', name: '지미집', desc: '7번 지미집', slots: ['jib'] },
  ], items: [
    { id: 'cam-video', text: '카메라가 잘 나오는지 확인했나요?' },
    { id: 'cam-battery', text: '카메라 배터리가 부족하지는 않은지 확인했나요?', only: ['mv3', 'mv4'] },
    { id: 'cam-exposure', text: '노출량 조절은 잘 되었나요?' },
    { id: 'cam-wb', text: '화이트 밸런스가 잘 맞나요?' },
    { id: 'cam-intercom', text: '인터폰 통신은 잘 되나요?' },
  ] },
] };
const CK_COLORS = ['#e0a800', '#e8592f', '#2b8fd6', '#2c9a6a', '#8b5cf6', '#e0567f', '#14a3b8'];
const checklistOf = () => { const c = D().settings?.checklist; return c?.sections?.length ? c : DEFAULT_CHECKLIST; };
const ckUnits = s => s.units?.length ? s.units : [null];
const ckUses = (it, u) => !u || !it.only?.length || it.only.includes(u.id);
const ckKey = (it, u) => u ? `${it.id}@${u.id}` : it.id;
function ckRows(cl = checklistOf()) {
  const out = [];
  cl.sections.forEach(s => ckUnits(s).forEach(u => s.items.forEach(it => { if (ckUses(it, u)) out.push({ key: ckKey(it, u), sec: s.id, unit: u?.id || null, it }); })));
  return out;
}
const ckOf = (date, key) => D().checks?.[`${date}_${key}`] || null;
const ckDone = (date, key) => !!ckOf(date, key)?.done;
const ckCount = (date, rows) => rows.filter(r => ckDone(date, r.key)).length;
const ckLocked = date => date < todayISO();   // 지난 예배는 보기만
const ckKnown = date => store.mode === 'local' || date >= addDays(todayISO(), -35) || store.ckOldDates?.has(date);

// 날짜 카드의 '체크리스트' 줄
function checklistLineHTML(r) {
  const rows = ckRows(); if (!rows.length) return '';
  const n = ckCount(r.date, rows), full = n === rows.length;
  if (r.date < todayISO() && !n) return '';   // 지난 예배는 체크 기록이 있을 때만
  const badge = !ckKnown(r.date) ? '<span class="muted small">열어서 보기</span>'
    : `<span class="chip ${full ? 'spare' : n ? 'warn' : ''}" style="margin:0">${full ? '✓ 모두 완료' : `✅ ${n} / ${rows.length}`}</span>`;
  return `<div class="line"><span class="k">체크리스트</span><button class="btn sm ghost" data-act="checklist" data-v="${r.date}" style="height:30px;padding:0 10px;gap:6px">${badge}${I.chev}</button></div>`;
}

// 내가 그날 맡은 포지션 → 체크리스트 담당·자리
function ckMine(date, cl) {
  const me = myMemberId(), r = D().rotations[date];
  const mine = me && r ? SLOTS.filter(s => r[s.k] === me).map(s => s.k) : [];
  const secs = [], units = {};
  cl.sections.forEach(s => {
    if (s.units?.length) { const u = s.units.find(u => (u.slots || []).some(k => mine.includes(k))); if (u) { units[s.id] = u.id; secs.push(s.id); } }
    else if ((s.slots || []).some(k => mine.includes(k))) secs.push(s.id);
  });
  return { secs, units, positions: me && r ? positionsOf(r, me) : [] };
}

function openChecklist(date) {
  const locked = ckLocked(date);
  const startCl = checklistOf(), mine = ckMine(date, startCl);
  let filter = mine.secs.length === 1 ? mine.secs[0] : 'all';
  const unitSel = {};
  startCl.sections.forEach(s => { if (s.units?.length) { const saved = lsGet('vfc-rotation:ckUnit:' + s.id, null); unitSel[s.id] = mine.units[s.id] || (s.units.some(u => u.id === saved) ? saved : null); } });
  const el = openSheet({
    title: `${dotDate(date).slice(5)}(${dow(date)}) 예배 전 체크리스트`, wide: true, body: '<div id="ckBody"></div>',
    foot: `${can.editRotation() ? `<button class="btn" id="ckEdit">${I.pen}항목 편집</button>` : ''}<button class="btn primary grow" data-close>닫기</button>`,
  });
  if (!ckKnown(date) && store.loadChecks) store.loadChecks(date).catch(e => toast('지난 체크 기록을 불러오지 못했어요: ' + (e.code || e.message)));
  const timeTxt = c => { const d = new Date(c.at); const t = `${d.getHours() < 12 ? '오전' : '오후'} ${(d.getHours() % 12) || 12}:${pad(d.getMinutes())}`; return toISO(d) === date ? t : `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${t}`; };
  const draw = () => {
    const box = $('#ckBody', el); if (!box) return;
    const cl = checklistOf(), rows = ckRows(cl), total = rows.length, done = ckCount(date, rows);
    if (filter !== 'all' && !cl.sections.some(s => s.id === filter)) filter = 'all';
    const secRows = id => rows.filter(r => r.sec === id);
    const pct = total ? Math.round(done / total * 100) : 0;
    box.innerHTML = `
      <div class="card ck-prog ${total && done === total ? 'full' : ''}">
        <div class="row" style="gap:8px"><b class="grow">${total && done === total ? (locked ? '모두 체크했던 예배예요' : '모든 준비가 끝났어요! 은혜로운 예배 되세요 🙏') : `${total}개 중 <span style="color:var(--accent)">${done}</span>개 체크했어요`}</b>${locked ? '<span class="chip">지난 예배 · 보기만</span>' : ''}</div>
        <div class="ck-bar"><i style="width:${pct}%"></i></div>
        ${mine.positions.length ? `<div class="muted small">내 포지션: <b>${mine.positions.map(esc).join(', ')}</b>${mine.secs.length ? ' · 내 담당 항목부터 보여드려요' : ''}</div>` : ''}
      </div>
      <div class="ck-tabs">${[{ id: 'all', name: '전체' }, ...cl.sections].map(s => { const rs = s.id === 'all' ? rows : secRows(s.id), n = ckCount(date, rs); return `<button class="${filter === s.id ? 'on' : ''} ${rs.length && n === rs.length ? 'full' : ''}" data-f="${esc(s.id)}" style="--c:${esc(s.color || 'var(--accent)')}">${esc(s.name)} <span>${n}/${rs.length}</span></button>`; }).join('')}</div>
      ${cl.sections.filter(s => filter === 'all' || filter === s.id).map(s => {
        const rs = secRows(s.id), n = ckCount(date, rs);
        const us = s.units?.length ? s.units : null, uSel = us ? us.find(u => u.id === unitSel[s.id]) : null;
        const units = us ? `<div class="tagpick ck-units">${us.map(u => { const ur = rs.filter(r => r.unit === u.id), un = ckCount(date, ur); return `<button type="button" class="${unitSel[s.id] === u.id ? 'on' : ''}" data-u="${esc(s.id)}|${esc(u.id)}">${esc(u.name)} <small>${ur.length && un === ur.length ? '✓' : `${un}/${ur.length}`}</small></button>`; }).join('')}</div>
          <div class="muted small" style="margin:8px 2px 2px">${uSel ? esc(uSel.desc || uSel.name) : '맡은 자리를 골라 주세요'}</div>` : '';
        const show = us ? rs.filter(r => r.unit === unitSel[s.id]) : rs;
        return `<div class="ck-sec" style="--c:${esc(s.color || 'var(--accent)')}">
          <div class="ck-head"><b>${esc(s.name)}</b><span class="${rs.length && n === rs.length ? 'ok' : ''}">${rs.length && n === rs.length ? '✓ 완료' : `${n} / ${rs.length}`}</span></div>
          ${units}
          <div class="card list">${show.map(r => { const c = ckOf(date, r.key), on = !!c?.done; return `<button type="button" class="ck-item ${on ? 'on' : ''} ${locked ? 'ro' : ''}" data-k="${esc(r.key)}" role="checkbox" aria-checked="${on}">
            <span class="ck-box">${on ? I.check : ''}</span><span class="grow"><span class="ck-txt">${esc(r.it.text)}</span>${on && c.at ? `<span class="ck-by">${esc(c.by || '')} · ${timeTxt(c)}</span>` : ''}</span></button>`; }).join('') || `<div class="empty" style="padding:16px">${us ? '위에서 자리를 고르면 항목이 보여요' : '항목이 없어요'}</div>`}</div>
        </div>`;
      }).join('')}
      <p class="muted small" style="margin:12px 2px 0">팀원 누구나 체크할 수 있고, 체크하면 다른 사람 화면에도 바로 보여요. 체크한 사람 이름과 시각이 같이 남아요.${can.editRotation() ? ' 항목은 아래 <b>항목 편집</b>에서 바꿀 수 있어요.' : ''}</p>`;
    box.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; draw(); });
    box.querySelectorAll('[data-u]').forEach(b => b.onclick = () => { const [s, u] = b.dataset.u.split('|'); unitSel[s] = u; lsSet('vfc-rotation:ckUnit:' + s, u); draw(); });
    box.querySelectorAll('[data-k]').forEach(b => b.onclick = () => toggle(b.dataset.k));
  };
  const toggle = async key => {
    if (locked) return toast('지난 예배 체크리스트는 바꿀 수 없어요');
    const rows = ckRows(), before = ckCount(date, rows), next = !ckDone(date, key);
    try {
      const p = store.saveCheck(date, key, next);
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch {} }
      if (next && before === rows.length - 1) toast('모든 준비가 끝났어요! 은혜로운 예배 되세요 🙏');
      await p;
    } catch (e) { toast('저장하지 못했어요: ' + e.message); draw(); }
  };
  $('#ckEdit', el)?.addEventListener('click', () => openChecklistEditor());
  draw();
  const off = () => draw(); store.subscribe(off); el._onClose = () => store.listeners.delete(off);
}

// 항목 편집 (교역자·팀장·부팀장): 담당별로 한 줄에 한 항목, 자리가 있는 담당은 줄 끝 [무빙3, 무빙4]로 그 자리에만
function openChecklistEditor() {
  let secs = clone(checklistOf().sections);
  const lineOf = (s, it) => it.text + (s.units?.length && it.only?.length ? ` [${it.only.map(id => s.units.find(u => u.id === id)?.name).filter(Boolean).join(', ')}]` : '');
  const el = openSheet({
    title: '체크리스트 항목 편집', wide: true, body: '<div id="ceBody"></div><div class="err" id="ceErr"></div>',
    foot: `<button class="btn" id="ceReset">기본 항목으로</button><button class="btn grow" data-close>취소</button><button class="btn primary grow" id="ceSave">저장</button>`,
  });
  const read = () => {   // 화면 입력값 → secs (이름·항목 줄)
    el.querySelectorAll('[data-sec]').forEach(box => { const s = secs[+box.dataset.sec]; s.name = $('.ce-name', box).value.trim(); s._lines = $('.ce-lines', box).value; });
  };
  const draw = () => {
    $('#ceBody', el).innerHTML = `<p class="muted small" style="margin:-4px 2px 12px">${esc(D().settings.teamName)}에만 적용돼요. 한 줄에 한 항목씩 적어 주세요. 문구를 그대로 둔 항목은 지금까지의 체크가 유지돼요.</p>` +
      secs.map((s, i) => `<div class="card" data-sec="${i}" style="padding:12px 14px;margin-bottom:10px;border-left:4px solid ${esc(s.color || 'var(--accent)')}">
        <div class="row" style="gap:8px"><input class="input grow ce-name" value="${esc(s.name)}" placeholder="담당 이름 (예: 음향)" maxlength="20"><button type="button" class="btn sm danger" data-del="${i}">삭제</button></div>
        ${s.units?.length ? `<div class="muted small" style="margin:8px 2px 0">자리: ${s.units.map(u => esc(u.name)).join(' · ')} — 항목은 자리마다 따로 체크해요. 줄 끝에 <b>[무빙3, 무빙4]</b>처럼 쓰면 그 자리에만 보여요.</div>` : ''}
        <textarea class="input ce-lines" rows="${Math.max(4, s.items.length + 2)}" style="height:auto;padding:10px;line-height:1.55;margin-top:8px" placeholder="예: 마이크 배터리를 확인했나요?">${esc(s._lines ?? s.items.map(it => lineOf(s, it)).join('\n'))}</textarea>
      </div>`).join('') +
      `<button type="button" class="btn block ghost" id="ceAdd">${I.plus}담당 추가</button>`;
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      read(); const s = secs[+b.dataset.del];
      if (!await confirmBox(`'${s.name || '이름 없는 담당'}' 담당과 그 항목을 모두 뺄까요?\n저장해야 반영돼요.`, '빼기', true)) return;
      secs.splice(+b.dataset.del, 1); draw();
    });
    $('#ceAdd', el).onclick = () => { read(); secs.push({ id: uid('s'), name: '', color: CK_COLORS[secs.length % CK_COLORS.length], items: [], _lines: '' }); draw(); el.querySelector(`[data-sec="${secs.length - 1}"] .ce-name`)?.focus(); };
  };
  const build = () => {   // 입력 → 저장할 목록 (같은 문구면 예전 항목 id를 그대로 씀)
    read();
    const out = [];
    for (const s of secs) {
      if (!s.name) throw new Error('담당 이름을 적어 주세요');
      const old = new Map(s.items.map(it => [it.text, it.id])), used = new Set(), items = [];
      for (let line of (s._lines ?? s.items.map(it => lineOf(s, it)).join('\n')).split('\n')) {
        line = line.trim(); if (!line) continue;
        let only;
        const m = s.units?.length && line.match(/^(.*?)\s*\[([^\]]*)\]$/);
        if (m) {
          line = m[1].trim();
          only = m[2].split(/[,·]/).map(x => x.trim()).filter(Boolean).map(n => { const u = s.units.find(u => u.name === n); if (!u) throw new Error(`'${s.name}'에 '${n}' 자리가 없어요 (${s.units.map(u => u.name).join(', ')} 중에서)`); return u.id; });
        }
        if (!line) continue;
        let id = old.get(line); if (!id || used.has(id)) id = uid('i'); used.add(id);
        items.push({ id, text: line, ...(only?.length ? { only } : {}) });
      }
      if (!items.length) throw new Error(`'${s.name}'에 항목이 없어요. 항목을 적거나 담당을 빼 주세요`);
      const { _lines, ...rest } = s; out.push({ ...rest, items });
    }
    if (!out.length) throw new Error('담당이 하나 이상 있어야 해요');
    return { sections: out };
  };
  $('#ceSave', el).onclick = async () => {
    const err = $('#ceErr', el); err.textContent = '';
    let cl; try { cl = build(); } catch (e) { err.textContent = e.message; return; }
    try { await store.setTeamFlag('checklist', cl); closeSheet(el); toast('체크리스트 항목을 저장했어요'); } catch (e) { err.textContent = '저장 실패: ' + e.message; }
  };
  $('#ceReset', el).onclick = async () => {
    if (!await confirmBox('기본 항목(자막·PD·카메라)으로 되돌릴까요?\n저장해야 반영돼요.', '되돌리기')) return;
    secs = clone(DEFAULT_CHECKLIST.sections); draw();
  };
  draw();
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
async function sendPositionPush(r, ids, guests = []) {
  if (!PUSH.configured()) return { sent: 0, none: true };
  const subs = await store.listPushSubs(ids);
  const gl = guests.filter(g => g.uid), have = new Set(subs.map(s => s.id));
  const gsubs = gl.length ? (await store.listPushSubsByUid([...new Set(gl.map(g => g.uid))])).filter(s => !have.has(s.id)) : [];
  if (!subs.length && !gsubs.length) return { sent: 0, subs: 0 };
  const url = location.origin + location.pathname, title = `📣 ${dotDate(r.date).slice(5)}(${dow(r.date)}) 포지션 알림 [담당리더 : ${store.user.name}]`;
  const items = subs.map(s => {
    const ps = positionsOf(r, s.memberId);
    return { sub: { endpoint: s.endpoint, keys: s.keys }, payload: { title, body: `${member(s.memberId)?.name || ''}님 · ${ps.length ? ps.join(', ') : '예비/휴가'}\n앱에서 '확인했어요'를 눌러주세요`, url, tag: 'pos-' + r.date } };
  });
  for (const s of gsubs) {
    const g = gl.find(x => x.uid === s.uid), ps = positionsOf(r, g.gid);
    items.push({ sub: { endpoint: s.endpoint, keys: s.keys }, _who: 'u:' + s.uid, payload: { title, body: `${g.name}님 · ${D().settings.teamName} 용병\n${ps.length ? ps.join(', ') : '예비/휴가'}`, url, tag: `pos-${store.teamId}-${r.date}` } });
  }
  subs.push(...gsubs.map(s => ({ ...s, memberId: 'u:' + s.uid })));
  const res = await fetch(CFG.pushApi, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ items: items.map(({ _who, ...x }) => x) }) });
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
  let subMembers = null, guests = [], subGuests = null;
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
  const loadSubs = async () => {
    const r = D().rotations[date]; if (!r) return;
    guests = await guestInfo(guestTargets(r, true)); draw();   // 다른 팀 용병
    if (!PUSH.configured()) return;
    try {
      subMembers = new Set((await store.listPushSubs(notifyTargets(r, true))).map(s => s.memberId));
      const us = [...new Set(guests.filter(g => g.uid).map(g => g.uid))];
      subGuests = new Set(us.length ? (await store.listPushSubsByUid(us)).map(s => s.uid) : []);
      draw();
    } catch (e) { console.warn(e); }
  };
  const draw = () => {
    const r = D().rotations[date]; if (!r) return;
    const ids = notifyTargets(r, withSpare);
    const gNow = guestTargets(r, withSpare), gview = guests.filter(g => gNow.includes(g.gid));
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
      </div>`; }).join('')}${gview.map(g => { const ps = positionsOf(r, g.gid); return `<div class="li" style="padding:11px 14px">
        <div class="grow"><b>${esc(g.name)}</b> <span class="muted small">(용병)</span>${g.uid && subGuests ? (subGuests.has(g.uid) ? ' <span title="폰 알림 켜짐">📲</span>' : ' <span class="muted small" title="폰 알림 꺼짐">· 폰알림 X</span>') : ''} <span class="muted small">${ps.length ? ps.map(esc).join(', ') : '예비/휴가'}</span>
          <div class="d">${g.uid ? '다른 팀 · 앱 알림을 보내면 폰 알림으로 안내돼요' : g.known ? '다른 팀 · 로그인이 없어 폰 알림을 못 받아요' : '명단에 없는 사람 · 알림을 못 받아요'}</div></div>
      </div>`; }).join('')}${ids.length || gview.length ? '' : '<div class="empty">포지션에 배정된 팀원이 없어요</div>'}</div>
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
        try { const p = await sendPositionPush(r, ids, gview); if (!p.none) msg += ` · 폰 알림 ${p.sent}명${p.failed ? ` (실패 ${p.failed})` : ''}`; }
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
  // '이번 주' = 오늘 이후 첫 예배 (보고 있는 달과 상관없이), 7일 안에 있을 때만
  const nextAll = Object.keys(D().rotations).filter(d => d >= today).sort()[0];
  const nextDate = nextAll && nextAll < addDays(today, 7) ? nextAll : null;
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
      ${availOn() && !isPast ? availLineHTML(r, me) : ''}
      ${checklistLineHTML(r)}
      ${msgs.length ? `<div class="line">${msgs.map(t => `<span class="chip warn">⚠︎ ${esc(t)}</span>`).join('')}</div>` : ''}
    </div>
  </article>`;
}
// 카드의 '참여 가능' 줄: 교역자·팀장·부팀장은 현황, 팀원은 내 참석/불참
function availLineHTML(r, me) {
  if (can.editRotation()) {
    const st = availStats(r);
    return `<div class="line"><span class="k">참여 가능</span>${r.availReq
      ? `<button class="btn sm ghost" data-act="avail" data-v="${r.date}" style="height:30px;padding:0 10px;gap:6px"><span class="chip spare" style="margin:0">참석 ${st.yes.length}</span><span class="chip absent" style="margin:0">불참 ${st.no.length}</span><span class="chip" style="margin:0">미응답 ${st.none.length}</span>${I.chev}</button>`
      : `<button class="btn sm ghost" data-act="avail" data-v="${r.date}" style="height:30px;padding:0 10px">🙋 참석 여부 묻기</button>`}</div>`;
  }
  if (!r.availReq || !me || !availTargets().includes(me)) return '';
  const a = availOf(r.date, me)?.ans;
  return `<div class="line"><span class="k">내 참석</span><button class="btn sm ${a === 'yes' ? 'primary' : 'ghost'}" data-act="availAns" data-v="${r.date}|yes" style="height:30px">참석</button><button class="btn sm ${a === 'no' ? 'danger' : 'ghost'}" data-act="availAns" data-v="${r.date}|no" style="height:30px">불참</button>${a ? '' : '<span class="muted small">아직 안 골랐어요</span>'}</div>`;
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
const dirCache = { at: 0, list: null };   // 방송팀 전체 이름 목록 (1분 동안 다시 안 읽음)
function openPicker(k) {
  const slot = SLOTS.find(s => s.k === k), multi = MULTI.find(m => m.k === k);
  const title = slot ? `${slot.cam}${slot.pos ? ' · ' + slot.pos : ''}` : multi.label;
  let sel = multi ? [...(draft[k] || [])] : draft[k];
  let q = '';
  const monthCounts = countsFor(rotationsOfMonth(ymOf(draft.date)).filter(r => r.date !== draft.date));
  const an = analyze(draft.date).data;
  const el = openSheet({
    title, body: `<div class="row" style="margin-bottom:10px"><div class="searchbox grow" style="margin:0">${I.search}<input class="input" id="pq" placeholder="이름 검색"></div><button class="btn hide-wide" id="pkAn">${I.chart}분석</button></div><div id="pl"></div>
      <div class="grp">용병 · 다른 방송팀에서 찾기</div>
      <div class="card" style="padding:12px">
        <div class="searchbox" style="margin:0">${I.search}<input class="input" id="gq" placeholder="방송팀 전체에서 이름 검색"></div>
        <div id="gList" class="row" style="flex-wrap:wrap;gap:6px;margin-top:10px"></div>
        <div id="guestChips" class="row" style="flex-wrap:wrap;gap:6px;margin-top:10px"></div>
        <button type="button" class="btn sm ghost" id="gManual" style="margin-top:10px">${I.pen}명단에 없는 사람 직접 입력하기</button>
        <div class="row" id="gManualBox" style="margin-top:10px;display:none"><input class="input grow" id="guestName" placeholder="이름 입력" maxlength="20" enterkeyhint="done"><button class="btn primary" id="guestAdd">${multi ? '추가' : '선택'}</button></div>
        <div class="muted small" style="margin-top:8px">어느 쪽으로 넣어도 이 날짜 로테이션에만 '이름(용병)'으로 들어가요.</div>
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
      if (availOn() && draft?.date) { const av = availOf(draft.date, m.id)?.ans; if (av) badges.push(av === 'yes' ? '<span class="chip spare">참석 가능</span>' : '<span class="chip absent">불참 예정</span>'); }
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
    $('#guestChips', el).innerHTML = gs.length ? `<span class="muted small" style="width:100%">최근 용병</span>` + gs.map(g => { const on = multi ? sel.includes(g) : sel === g; return `<button class="chip ${on ? 'spare' : ''}" data-g="${esc(g)}" style="padding:6px 12px;font-size:13.5px">${on ? '✓ ' : ''}${esc(guestName(g))}</button>`; }).join('') : '';
    $('#guestChips', el).querySelectorAll('[data-g]').forEach(b => b.onclick = () => pickGuest(b.dataset.g, true));
    drawDir();
  };
  // 방송팀 전체 이름 목록에서 (이 팀 명단에 있는 사람은 위 목록에 있으니 빼고)
  let dir = dirCache.at > Date.now() - 60000 ? dirCache.list : null, dirErr = '', gq = '';
  const here = new Set(Object.values(D().members).flatMap(m => [m.pid, m.name]).filter(Boolean));
  const drawDir = () => {
    const box = $('#gList', el); if (!box) return;
    if (dirErr) { box.innerHTML = `<span class="muted small">방송팀 전체 목록을 불러오지 못했어요. 아래 '직접 입력하기'를 써주세요.</span>`; return; }
    if (!dir) { box.innerHTML = '<span class="muted small">불러오는 중…</span>'; return; }
    const list = dir.filter(x => x.teams?.length && !x.teams.includes(store.teamId) && !here.has(x.id) && !here.has(x.name) && (!gq || x.name.includes(gq)))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const g = x => GUEST + x.name;
    box.innerHTML = list.length ? list.map(x => { const on = multi ? sel.includes(g(x)) : sel === g(x); return `<button class="chip ${on ? 'spare' : ''}" data-dg="${esc(g(x))}" style="padding:6px 12px;font-size:13.5px">${on ? '✓ ' : ''}${esc(x.name)}${x.age ? ` <span class="muted" style="font-size:11.5px">${esc(x.age)}</span>` : ''}</button>`; }).join('')
      : `<span class="muted small">${gq ? '찾는 이름이 없어요. 아래 \'직접 입력하기\'를 써주세요.' : '다른 팀 사람이 없어요'}</span>`;
    box.querySelectorAll('[data-dg]').forEach(b => b.onclick = () => pickGuest(b.dataset.dg, true));
  };
  if (!dir) store.listNames().then(x => { dir = dirCache.list = x; dirCache.at = Date.now(); drawDir(); }).catch(e => { dirErr = e.code || e.message; drawDir(); });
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
  $('#gq', el).oninput = e => { gq = e.target.value.trim(); drawDir(); };
  $('#gManual', el).onclick = () => { $('#gManualBox', el).style.display = ''; $('#gManual', el).style.display = 'none'; $('#guestName', el).focus(); };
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
    <div class="row" style="margin:6px 0 12px"><div style="font-size:22px;font-weight:800;letter-spacing:-.02em" class="grow">팀원 명단</div><span class="muted small">${all.length}명</span>${can.editMembers() ? `<button class="btn sm ghost" data-act="bulkMembers" style="margin-left:8px">${I.people}한 번에 추가</button>` : ''}</div>
    <div class="searchbox">${I.search}<input class="input" id="memq" placeholder="이름·연락처 검색" value="${esc(q)}"></div>
    <div class="seg" style="margin-bottom:12px">${[['active', '활동'], ['off', '비활동'], ['all', '전체']].map(([k, l]) => `<button class="${ui.memFilter === k ? 'on' : ''}" data-act="memf" data-v="${k}">${l} ${n(k)}</button>`).join('')}</div>
    <div id="memBody">
    <div class="card list">${list.map(m => `
      <div class="mem ${m.active ? '' : 'off'}">
        <button class="row grow" style="text-align:left;gap:12px" data-act="openMember" data-v="${m.id}">
          <div class="av ${['leader', 'subleader', 'pastor'].includes(titleOf(m)) ? 'leader' : ''}">${esc(m.name[0])}</div>
          <div class="grow">
            <div class="nm"><span>${esc(m.name)}</span>${m.age ? `<span class="age">${esc(m.age)}또래</span>` : ''}${titleOf(m) ? `<span class="chip warn" style="font-size:11.5px;padding:1px 8px">${ROLES[titleOf(m)]}</span>` : ''}${m.note && !TITLE_WORD.test(m.note.trim()) ? `<span class="chip" style="font-size:11.5px;padding:1px 8px">${esc(m.note)}</span>` : ''}</div>
            <div class="sub">${m.phone ? esc(m.phone) : '<span style="color:var(--mute)">연락처 없음</span>'} · 올해 ${yearCounts[m.id]?.n || 0}회 ${(m.roles || []).map(t => `<span class="chip tag">${esc(t)}</span>`).join('')}${can.manageUsers() ? (m.loginId ? ` <span class="chip ok" style="font-size:11px;padding:1px 7px">${I.key}${esc(m.loginId)}</span>` : ' <span class="chip" style="font-size:11px;padding:1px 7px;opacity:.7">로그인 없음</span>') : ''}</div>
          </div>
        </button>
        <div class="mem-acts">
          <button class="btn sm" data-act="openMember" data-v="${m.id}">${can.editMembers() ? '수정' : '정보'}</button>
          <button class="btn sm" data-act="memberAn" data-v="${m.id}">${I.chart}분석</button>
          ${m.phone ? `<a class="callbtn" href="tel:${esc(m.phone.replace(/\D/g, ''))}" aria-label="전화">${I.phone}</a>` : ''}
        </div>
      </div>`).join('') || '<div class="empty">해당하는 팀원이 없어요</div>'}</div>
    ${can.manageUsers() ? `<div class="muted small" style="margin:10px 4px">${I.key} 표시는 로그인이 있는 팀원이에요. 팀원을 눌러 <b>정보·역할·로그인</b>을 한 곳에서 바꿔요. 이름·연락처는 그 사람이 속한 모든 팀에 같이 바뀌어요.</div>` : ''}
    </div>`;
}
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
    const t = store.teamId, scope = can.owner() ? null : t;
    let order = Object.keys(D().members).length, ok = 0;
    try {
      for (const r of add) {
        await savePerson({ id: uid('p_'), name: r.name, age: r.age, phone: '', note: r.note, roles: [], teams: { [t]: 'member' }, mids: {} }, null, { scope, mem: { [t]: { type: '팀원', active: true, order: order++ } } });
        ok++;
      }
      closeSheet(el); toast(`${ok}명을 명단에 추가했어요`);
    } catch (e) { $('#bmErr', el).textContent = `${ok}명 추가 후 실패: ${e.message}`; $('#bmGo', el).disabled = false; }
  };
}
const ROLE_PICK = [['member', '팀원'], ['subleader', '부팀장'], ['leader', '팀장'], ['pastor', '교역자']];
const loginInputs = name => `<div class="card" style="padding:12px 14px"><div class="muted small" style="margin-bottom:8px">로그인이 없어요. 아이디와 초기 비밀번호를 넣고 저장하면 만들어져요 (비워두면 명단만 저장).</div>
  <div class="row" style="gap:8px"><input class="input grow" id="maId" placeholder="아이디" autocapitalize="off" value="${esc(String(name || '').replace(/\s.*$/, ''))}"><input class="input grow" id="maPw" placeholder="초기 비밀번호 (6자 이상)" autocomplete="new-password"></div></div>`;
function readLoginInputs(el, needRole) {
  const pw = $('#maPw', el)?.value || '', id = normId($('#maId', el)?.value || '');
  if (!pw) return { ok: true };
  if (!ID_RE.test(id)) return { err: ID_MSG };
  if (id === OWNER_ID) return { err: '관리자 아이디와 같을 수 없어요' };
  if (pw.length < 6) return { err: '비밀번호는 6자 이상이어야 해요' };
  if (needRole && !can.owner() && !roleOpts().includes(needRole)) return { err: `${ROLES[needRole]} 역할의 로그인은 만들 권한이 없어요` };
  return { ok: true, id, pw };
}
// 팀원 정보 = 한 사람 기록: 기본 정보(모든 팀 공통) · 이 팀에서(역할·포지션·활동) · 로그인
async function openMemberEditor(id) {
  const t = store.teamId, isNew = !id, editable = can.editMembers(), owner = can.owner(), scope = owner ? null : t;
  const m = isNew ? { id: null, name: '', age: '', phone: '', note: '', roles: [], active: true } : clone(member(id) || null);
  if (!m) return;
  let prev = null;
  if (!isNew && m.pid) {
    try { prev = await store.getPerson(m.pid); }
    catch (e) { if (editable) return toast('사람 정보를 불러오지 못했어요: ' + (e.code || e.message)); }
  }
  const p = prev ? clone(prev) : isNew ? { id: uid('p_'), name: '', age: '', phone: '', note: '', teams: {}, mids: {}, createdAt: Date.now() } : personFromMember(m, t);
  p.teams ||= {}; p.mids ||= {};
  if (!Array.isArray(p.roles)) p.roles = normRoles(m.roles);
  if (!isNew) { p.mids[t] = m.id; p.teams[t] ||= titleOf(m) || 'member'; }
  const role = isNew ? 'member' : p.teams[t];
  const me = !!(p.uid && p.uid === store.user.uid);
  const roleLocked = !editable || me || (!owner && !roleOpts().includes(role));
  const others = Object.keys(p.teams).filter(x => x !== t);
  const mg = can.manageUsers() && !me && (owner || roleOpts().includes(role));
  const ro = editable ? '' : 'readonly';
  const loginHTML = !can.manageUsers() ? '' : `<div class="section-title" style="margin-top:18px"><span style="display:inline-flex;align-items:center">${I.key}로그인</span></div>${
    p.uid ? `<div class="card li" style="flex-wrap:wrap;gap:8px"><div class="grow"><b>아이디 ${esc(p.loginId || '')}</b> ${p.loginOff ? '<span class="chip absent" style="font-size:11.5px;padding:1px 8px">꺼짐</span>' : '<span class="chip ok" style="font-size:11.5px;padding:1px 8px">사용 중</span>'}
        <div class="d">${p.loginOff ? '다시 켜면 예전 비밀번호로 로그인해요' : '권한은 위의 역할을 따라가요'}</div></div>
        ${me ? '<span class="muted small">내 계정</span>' : !mg ? '<span class="muted small">바꿀 권한이 없어요</span>' : `${!p.loginOff ? '<button type="button" class="btn sm" id="mReset">비밀번호 초기화</button>' : ''}${owner || !others.length ? `<button type="button" class="btn sm ${p.loginOff ? 'primary' : 'danger'}" id="mLogin">${p.loginOff ? '다시 켜기' : '로그인 끄기'}</button>` : ''}`}</div>`
    : mg ? loginInputs(p.name) : '<div class="card" style="padding:12px 14px"><span class="muted small">로그인이 없어요</span></div>'}`;
  const el = openSheet({
    title: isNew ? '팀원 추가' : editable ? '팀원 정보' : esc(p.name),
    body: `
      <label class="f">이름 *${p.tag ? ` <span style="font-weight:500">(동명이인 구분 ${esc(p.tag)} · '${esc(dispName(p))}'로 보여요)</span>` : ''}</label><input class="input" id="mName" value="${esc(p.name)}" ${ro}>
      <div class="row" style="gap:10px">
        <div style="width:34%"><label class="f">또래 (연생)</label><input class="input" id="mAge" inputmode="numeric" maxlength="4" placeholder="예: 02" value="${esc(p.age || '')}" ${ro}></div>
        <div class="grow"><label class="f">연락처</label><input class="input" id="mPhone" inputmode="tel" placeholder="010-0000-0000" value="${esc(p.phone || '')}" ${ro}></div>
      </div>
      <label class="f">비고</label><input class="input" id="mNote" placeholder="예: 교환 학생, 결혼" value="${esc(p.note || '')}" ${ro}>
      ${others.length ? `<div class="muted small" style="margin:8px 2px 0">다른 팀: ${others.map(x => `${esc(teamName(x))}(${ROLES[p.teams[x]] || '팀원'})`).join(', ')} · 이름·연락처·가능 포지션 등은 모든 팀에 같이 바뀌어요</div>` : ''}
      <div class="section-title" style="margin-top:18px"><span>${esc(D().settings.teamName)}에서</span></div>
      <label class="f">역할 ${me ? '<span style="font-weight:500">(내 역할은 바꿀 수 없어요)</span>' : ''}</label>
      <select class="input" id="mTitle" ${roleLocked ? 'disabled' : ''}>${ROLE_PICK.filter(([v]) => roleLocked || owner || roleOpts().includes(v)).map(([v, l]) => `<option value="${v}" ${role === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="f">가능 포지션 <span style="font-weight:500">(모든 팀 공통 · 포지션 추천에 사용)</span></label>
      <div class="tagpick" id="mRoles">${ROLE_TAGS.map(x => `<button type="button" class="${p.roles.includes(x) ? 'on' : ''}" data-t="${x}" ${editable ? '' : 'disabled'}>${x}</button>`).join('')}</div>
      <div class="switch"><div><b>활동 중</b><div class="muted small">끄면 비활동으로 분류돼요 (기록은 유지)</div></div><button type="button" class="tgl ${m.active !== false ? 'on' : ''}" id="mActive" ${editable ? '' : 'disabled'}></button></div>
      ${loginHTML}
      ${!isNew && p.phone ? `<div class="row" style="margin-top:14px"><a class="btn grow" href="tel:${esc(p.phone.replace(/\D/g, ''))}">${I.phone}전화</a><a class="btn grow" href="sms:${esc(p.phone.replace(/\D/g, ''))}">문자</a><button class="btn grow" id="mCopy">${I.copy}번호 복사</button></div>` : ''}`,
    foot: editable ? `${!isNew ? '<button class="btn danger" id="mDel">삭제</button>' : ''}<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="mSave">저장</button>` : `<button class="btn grow" data-close>닫기</button>`,
  });
  $('#mPhone', el).oninput = e => e.target.value = fmtPhone(e.target.value);
  $('#mCopy', el)?.addEventListener('click', () => copyText(p.phone, '번호를 복사했어요'));
  if (!editable) return;
  const busy = b => el.querySelectorAll('.pf .btn, #mLogin').forEach(x => x.disabled = b);
  el.querySelectorAll('#mRoles button').forEach(b => b.onclick = () => b.classList.toggle('on'));
  $('#mActive', el).onclick = e => e.currentTarget.classList.toggle('on');
  if (isNew) { const n = $('#mName', el), i = $('#maId', el); n.addEventListener('input', () => { if (i && !i.dataset.touched) i.value = n.value.trim().replace(/\s.*$/, ''); }); i?.addEventListener('input', () => { i.dataset.touched = 1; }); }
  $('#mSave', el).onclick = async () => {
    const nr = roleLocked ? role : $('#mTitle', el).value;
    const lg = readLoginInputs(el, nr); if (lg.err) return toast(lg.err);
    const name = $('#mName', el).value.trim(); if (!name) return toast('이름을 입력해 주세요');
    // 같은 팀에 같은 이름 → 다른 사람이면 A·B로 구분
    let tag = p.tag || '';
    const same = Object.values(D().members).filter(x => x.id !== m.id && x.name.replace(/ [A-Z]$/, '') === name);
    if (same.some(x => x.name === dispName({ name, tag }))) {
      if (!await confirmBox(`'${dispName({ name, tag })}' 이름의 팀원이 이미 있어요.\n같은 사람이면 취소하고 그 팀원을 열어 주세요.\n다른 사람이면 '${name} A', '${name} B'처럼 구분해서 저장할게요.`, '다른 사람이에요')) return;
      const used = same.map(x => (x.name.match(/ ([A-Z])$/) || [])[1]).filter(Boolean);
      for (const x of same.filter(x => x.name === name && x.pid)) {   // 먼저 있던 사람은 A
        try { const o = await store.getPerson(x.pid); if (o && !o.tag) { const t2 = nextTag(used); used.push(t2); await savePerson({ ...clone(o), tag: t2, sameNameOk: true }, o, { scope }); } }
        catch (e) { return toast('먼저 있던 팀원을 구분하지 못했어요: ' + e.message); }
      }
      tag = nextTag(used); p.sameNameOk = true;
    }
    if (tag) p.tag = tag; else delete p.tag;
    Object.assign(p, { name, age: $('#mAge', el).value.trim(), phone: fmtPhone($('#mPhone', el).value), note: $('#mNote', el).value.trim(), roles: normRoles([...el.querySelectorAll('#mRoles button.on')].map(b => b.dataset.t)) });
    p.teams[t] = nr;
    const mem = { [t]: { active: $('#mActive', el).classList.contains('on'), ...(isNew ? { type: '팀원', order: teamSize(t) } : {}) } };
    busy(true);
    try {
      await savePerson(p, prev, { scope, mem });
      let msg = isNew ? '팀원을 추가했어요' : '저장했어요';
      if (lg.pw) {
        try { const how = await createLoginFor(p, lg.id, lg.pw, scope); msg += how === 'relinked' ? ` · 이미 있던 '${lg.id}' 로그인을 연결했어요` : ` · 로그인(${lg.id})을 만들었어요`; }
        catch (e) { msg = '명단은 저장했지만 로그인 만들기 실패: ' + e.message; }
      }
      closeSheet(el); toast(msg);
    } catch (e) { busy(false); toast('저장 실패: ' + e.message); }
  };
  $('#mReset', el)?.addEventListener('click', () => resetPasswordFor(p));
  $('#mLogin', el)?.addEventListener('click', async () => {
    const off = !p.loginOff;
    if (!await confirmBox(off ? `${p.name}님의 로그인을 끌까요?\n명단은 그대로 남고 로그인만 막혀요. 나중에 다시 켤 수 있어요.` : `${p.name}님의 로그인을 다시 켤까요?`, off ? '끄기' : '켜기', off)) return;
    busy(true);
    try { const q = clone(prev); q.loginOff = off; await savePerson(q, prev, { scope }); closeSheet(el); toast(off ? '로그인을 껐어요' : '로그인을 다시 켰어요'); }
    catch (e) { busy(false); toast('실패: ' + e.message); }
  });
  // 이 팀에서 빼기 (다른 팀 명단·사람 기록은 그대로)
  const removeFromTeam = async () => {
    if (prev) { const q = clone(prev); delete q.teams[t]; delete q.mids[t]; await savePerson(q, prev, { scope }); }
    if (D().members[m.id]) await store.deleteMemberIn(t, m.id);
  };
  $('#mDel', el)?.addEventListener('click', async () => {
    const used = Object.values(D().rotations).filter(r => SLOTS.some(s => r[s.k] === m.id) || r.spare?.includes(m.id) || r.absent?.includes(m.id)).length;
    const tail = `${others.length ? `\n다른 팀(${others.map(teamName).join(', ')}) 명단에는 그대로 있어요.` : p.uid && !p.loginOff ? '\n로그인도 같이 막혀요.' : ''}`;
    let go = false;
    if (used) {
      const pick = await choiceBox(`${p.name}님은 로테이션 기록에 ${used}번 있어요.\n· 비활동으로 변경: 명단에 남고 목록에서만 뒤로 빠져요\n· 삭제: 이 팀 명단에서 빠지고, 지난 로테이션 기록의 이름은 그대로 남아요${tail}`,
        [['cancel', '취소', ''], ['delete', '삭제', 'danger'], ['inactive', '비활동으로 변경', 'primary']]);
      if (pick === 'inactive') { busy(true); try { await store.saveMember({ ...member(m.id), active: false }); closeSheet(el); toast('비활동으로 바꿨어요'); } catch (e) { busy(false); toast('실패: ' + e.message); } return; }
      go = pick === 'delete';
    } else go = await confirmBox(`${p.name}님을 이 팀 명단에서 뺄까요?${tail}`, '삭제', true);
    if (!go) return;
    busy(true);
    try { await removeFromTeam(); closeSheet(el); toast('명단에서 삭제했어요 (지난 기록의 이름은 유지)'); }
    catch (e) { busy(false); toast('삭제 실패: ' + e.message); }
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
    ${can.manageUsers() ? `<div class="muted small" style="margin:14px 4px 0">로그인은 <b>팀원</b> 탭에서 관리해요. 팀원을 눌러 정보·역할·로그인을 한 곳에서 바꿀 수 있어요.</div>` : ''}
    ${can.editRotation() ? `<div class="section-title">참석 여부 확인</div>
    <div class="card" style="padding:14px 16px">
      <div class="switch" style="margin:0;padding:0;border:0"><div><b>이 팀에서 사용하기</b><div class="muted small">${st.availCheck ? '켜짐 · 날짜 카드에 \'참여 가능\' 줄이 보여요' : '꺼짐'}</div></div><button type="button" class="tgl ${st.availCheck ? 'on' : ''}" data-act="availToggle" aria-label="참석 여부 확인 켜기"></button></div>
      <div class="muted small" style="line-height:1.75;margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">예배 전에 팀원들의 참석 가능 여부를 미리 모으는 기능이에요.<br>
        ① 날짜 카드의 <b>참여 가능</b> 줄에서 <b>참석 여부 묻기</b>를 누르면 팀원에게 알림이 가요.<br>
        ② 팀원은 앱 맨 위에 뜨는 창이나 날짜 카드에서 <b>참석 / 불참</b>을 골라요.<br>
        ③ 교역자·팀장·부팀장은 카드의 <b>참여 가능 인원 현황</b>에서 참석·불참·미응답을 보고, 미응답자에게만 다시 알릴 수 있어요. 포지션을 고를 때도 참석/불참이 같이 보여요.<br>
        필요 없는 팀은 꺼두면 화면에 나타나지 않아요. 교역자·팀장·부팀장이 켜고 끌 수 있고, 교역자에게는 묻지 않아요.</div>
    </div>` : ''}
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
/* ───────── 사람 기록 (한 사람 = 기록 하나) ─────────
 * people/{pid}: 이름·또래·연락처·비고 + 팀별 역할 teams{팀:역할} + 팀 명단 id mids{팀:명단id} + 로그인(uid·loginId·loginOff)
 * 팀 명단(members)은 '소속' 기록: 팀별 가능 포지션·활동·순서 + 사람 정보 사본 (로테이션·카드·알림 화면은 사본을 그대로 씀)
 * 계정(users)의 name·teams·memberIds도 사본 — 저장은 항상 savePerson 한 곳에서 한 번에 같이 씀 */
const titleFromRole = r => !r || r === 'member' ? '' : r;
const noteOf = m => TITLE_WORD.test((m?.note || '').trim()) ? '' : (m?.note || '');
const pickKeys = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => keys.includes(k)));
const loginOf = p => p?.uid && !p.loginOff ? (p.loginId || '') : '';
// 가능 포지션: 사람마다 하나 (모든 팀 공통) — 정해진 순서로 정리
const normRoles = arr => [...new Set(arr || [])].sort((a, b) => { const i = ROLE_TAGS.indexOf(a), j = ROLE_TAGS.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || String(a).localeCompare(String(b)); });
// 동명이인 구분: 이름 뒤에 A·B… (화면·명단·알림에는 '김민수 A'로)
const TAGS = ['A', 'B', 'C', 'D', 'E', 'F'];
const dispName = p => p?.tag ? `${p.name} ${p.tag}` : (p?.name || '');
const nextTag = used => TAGS.find(x => !used.includes(x)) || 'Z';
const sharedOf = p => [dispName(p), p.age || '', p.phone || '', p.note || '', loginOf(p), normRoles(p.roles).join(',')].join('\u0001');
const personDoc = p => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'id' && !k.startsWith('_')))));
const teamSize = t => Object.keys(t === store.teamId ? D().members : adminSnap[t]?.members || {}).length;
let adminPeople = null, adminPeopleErr = null, adminNames = null;

// 저장할 문서 목록. scope: 교역자·팀장이 자기 팀만 바꿀 때 그 팀 (메인·전체 관리자는 null)
function personOps(p, prev, scope, mem = {}) {
  const ops = [], id = p.id;
  ops.push({ op: 'set', path: ['people', id], data: { ...personDoc(p), roles: normRoles(p.roles), teams: p.teams || {}, mids: p.mids || {}, ...(scope ? { editTeam: scope } : {}), updatedAt: Date.now() } });
  ops.push({ op: 'set', path: ['names', id], data: { name: dispName(p), age: p.age || '', teams: Object.keys(p.teams || {}), ...(loginOf(p) ? { uid: p.uid } : {}), ...(scope ? { editTeam: scope } : {}) } });   // 용병 검색·알림용 이름 목록
  const shared = { name: dispName(p), age: p.age || '', phone: p.phone || '', note: p.note || '', loginId: loginOf(p), roles: normRoles(p.roles) };
  const sharedChanged = !prev || sharedOf(p) !== sharedOf(prev);
  for (const [t, role] of Object.entries(p.teams || {})) {
    const mid = p.mids?.[t]; if (!mid) continue;
    if (!scope || t === scope) ops.push({ op: 'merge', path: ['members', t, mid], data: { id: mid, pid: id, ...(mem[t] || {}), ...shared, title: titleFromRole(role) } });
    else if (sharedChanged) ops.push({ op: 'merge', path: ['members', t, mid], data: { ...shared, editBy: scope } });   // 다른 팀 명단의 사본만
  }
  if (p.uid) {
    const on = !p.loginOff;
    if (!scope) ops.push({ op: 'update', path: ['users', p.uid], data: { name: dispName(p), pid: id, teams: on ? { ...p.teams } : {}, memberIds: on ? pickKeys(p.mids, Object.keys(p.teams)) : {}, ...(on ? {} : { admin: false }) } });
    else if (p.uid === store.user?.uid) { if (prev && dispName(prev) !== dispName(p)) ops.push({ op: 'update', path: ['users', p.uid], data: { name: dispName(p) } }); }
    else {
      const r0 = prev?.uid === p.uid && !prev.loginOff ? prev.teams?.[scope] : undefined, r1 = on ? p.teams[scope] : undefined;
      const linkChanged = !prev || prev.uid !== p.uid || !!prev.loginOff !== !!p.loginOff, d = {};
      if (linkChanged || r0 !== r1 || prev.mids?.[scope] !== p.mids?.[scope]) { d[`teams.${scope}`] = r1 || DEL; d[`memberIds.${scope}`] = r1 ? p.mids[scope] : DEL; }
      if (!prev || dispName(prev) !== dispName(p)) d.name = dispName(p);
      if (Object.keys(d).length && (!prev?.teams?.[scope] || roleOpts().includes(prev.teams[scope]))) ops.push({ op: 'update', path: ['users', p.uid], data: { ...d, pid: id, editTeam: scope } });
    }
  }
  return ops;
}
// 사람 저장: 사람 기록 + 각 팀 명단 사본 + 계정 사본을 한 번에. 빠진 팀은 명단에서 지움 (지난 기록의 이름은 남김)
async function savePerson(p, prev, { scope = null, mem = {} } = {}) {
  p.teams ||= {}; p.mids ||= {}; p.createdAt ||= Date.now();
  for (const t of Object.keys(p.mids)) if (!p.teams[t]) delete p.mids[t];
  for (const t of Object.keys(p.teams)) if (!p.mids[t]) { p.mids[t] = uid('m_'); mem[t] = { type: '팀원', active: true, order: teamSize(t), ...(mem[t] || {}) }; }
  await store.applyOps(personOps(p, prev, scope, mem));
  for (const t of Object.keys(prev?.teams || {})) if (!p.teams[t] && prev.mids?.[t]) await store.deleteMemberIn(t, prev.mids[t]);
  return p;
}
// 관리용 서버 (비밀번호 초기화 · 예전에 지운 아이디 정리) — 알림 서버와 같은 곳의 /api/admin
const ADMIN_API = () => CFG.adminApi || (CFG.pushApi || '').replace(/\/push$/, '/admin');
async function adminCall(action, body = {}) {
  if (store.mode !== 'cloud' || !ADMIN_API()) throw new Error('클라우드 모드에서만 쓸 수 있어요');
  const res = await fetch(ADMIN_API(), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ action, ...body }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `서버 오류 (${res.status})`);
  return j;
}
async function resetPasswordFor(p) {
  const pw = await promptBox(`${p.name}님 비밀번호 초기화`, '새 비밀번호 (6자 이상) — 정한 비밀번호를 본인에게 알려주세요');
  if (!pw) return;
  if (pw.length < 6) return toast('비밀번호는 6자 이상이어야 해요');
  try {
    if (store.mode === 'local') await store.resetPassword(p.uid, pw); else await adminCall('resetPassword', { uid: p.uid, password: pw });
    toast(`${p.name}님 비밀번호를 바꿨어요. 아이디 ${p.loginId} · 새 비밀번호를 알려주세요`);
  } catch (e) { toast('초기화 실패: ' + e.message); }
}
// 예전에 지운 계정: 로그인 서버에만 남아 같은 아이디를 못 쓰는 것 → 확인 후 완전히 지움
async function openOrphans() {
  const el = openSheet({ title: '예전에 삭제된 아이디 정리', wide: true, body: '<div id="orBody"><span class="muted">불러오는 중…</span></div>', foot: `<button class="btn grow" data-close>닫기</button><button class="btn danger grow" id="orGo" disabled>지우기</button>` });
  let list = [];
  try { list = (await adminCall('orphans')).list || []; }
  catch (e) { $('#orBody', el).innerHTML = `<div class="banner">${esc(e.message)}</div>`; return; }
  $('#orBody', el).innerHTML = list.length ? `<p class="muted small" style="margin:0 2px 10px">계정 목록에서는 지워졌지만 로그인 서버에 남아 있어서, 같은 아이디로 새 로그인을 만들 수 없는 아이디예요. 지우면 이 아이디들을 다시 쓸 수 있어요. <b>지운 뒤에는 되돌릴 수 없어요.</b></p>
    <div class="card list">${list.map(o => `<label class="li" style="gap:10px;cursor:pointer"><input type="checkbox" class="or-on" data-uid="${esc(o.uid)}" checked style="width:20px;height:20px;flex:none"><div class="grow"><b>${esc(o.loginId)}</b><div class="d">${o.createdAt ? `만든 날 ${new Date(o.createdAt).toLocaleDateString('ko-KR')}` : ''}${o.lastLoginAt ? ` · 마지막 로그인 ${new Date(o.lastLoginAt).toLocaleDateString('ko-KR')}` : ''}</div></div></label>`).join('')}</div>`
    : '<div class="card" style="padding:18px;text-align:center"><span class="muted">정리할 아이디가 없어요</span></div>';
  const go = $('#orGo', el), n = () => el.querySelectorAll('.or-on:checked').length;
  const upd = () => { go.disabled = !n(); go.textContent = n() ? `${n()}개 지우기` : '지우기'; };
  el.querySelectorAll('.or-on').forEach(x => x.onchange = upd); upd();
  go.onclick = async () => {
    const uids = [...el.querySelectorAll('.or-on:checked')].map(x => x.dataset.uid), names = list.filter(o => uids.includes(o.uid)).map(o => o.loginId);
    if (!await confirmBox(`아이디 ${names.length}개를 로그인 서버에서 완전히 지울까요?\n${names.join(', ')}\n\n지운 뒤에는 되돌릴 수 없어요.`, '지우기', true)) return;
    go.disabled = true;
    try { const j = await adminCall('deleteOrphans', { uids }); toast(`${(j.deleted || []).length}개를 지웠어요. 이제 이 아이디들을 다시 쓸 수 있어요`); closeSheet(el); }
    catch (e) { go.disabled = false; toast('실패: ' + e.message); }
  };
}
// 로그인 만들기 (같은 아이디가 연결 안 된 채 있으면 그 계정을 연결)
async function createLoginFor(p, loginId, pw, scope) {
  const teams = scope ? pickKeys(p.teams, [scope]) : { ...p.teams };
  const r = await store.createLogin({ loginId, pw, name: dispName(p), teams, memberIds: pickKeys(p.mids, Object.keys(teams)), pid: p.id });
  const prev = clone(p);
  Object.assign(p, { uid: r.uid, loginId, loginOff: false });
  await savePerson(p, prev, { scope });
  return r.how;
}
// 명단 기록(사람 기록이 아직 없는 명단)에서 사람 만들기
const personFromMember = (m, t) => ({ id: m.pid || uid('p_'), name: m.name, age: m.age || '', phone: m.phone || '', note: noteOf(m), roles: normRoles(m.roles), teams: { [t]: titleOf(m) || 'member' }, mids: { [t]: m.id }, createdAt: Date.now() });

/* ── 옮기기·정리하기: 전체 명단·계정·사람 기록을 맞춰보고 할 일을 계산 (메인·전체 관리자) ──
 * 같은 이름(또는 계정의 명단 연결) = 같은 사람으로 묶음. 이름이 조금 다른 경우('이현준 강도사'·'이현준')는 체크한 것만 합침 */
function planPeople({ teamIds, members, users, people, names = null, join = new Set(), split = new Set() }) {
  const orig = {}, P = {};
  people.forEach(p => { orig[p.id] = p; P[p.id] = { ...clone(p), teams: { ...(p.teams || {}) }, mids: { ...(p.mids || {}) }, roles: p.roles || [], _noRoles: !Array.isArray(p.roles) }; });
  const uBy = {}; users.forEach(u => uBy[u.uid] = u);
  const tOrder = t => { const i = teamIds.indexOf(t); return i < 0 ? 99 : i; };
  // 1) 사람 기록의 연결 확인 (없어진 명단·계정 연결은 풀기)
  const linked = new Set();
  for (const p of Object.values(P)) {
    for (const t of Object.keys({ ...p.teams, ...p.mids })) {
      const m = members[t]?.[p.mids[t]];
      if (m && (!m.pid || m.pid === p.id) && !linked.has(t + '|' + m.id) && p.teams[t]) { linked.add(t + '|' + m.id); if (p._noRoles) p.roles = normRoles([...p.roles, ...(m.roles || [])]); }   // 예전엔 팀마다 따로 → 합침
      else { delete p.teams[t]; delete p.mids[t]; }
    }
    const u = p.uid && uBy[p.uid];
    if (p.uid && (!u || (u.pid && u.pid !== p.id) || u.role === 'owner')) { delete p.uid; delete p.loginId; delete p.loginOff; }
    else if (u) p.loginId = u.loginId;
  }
  for (const u of users) if (u.pid && P[u.pid] && !P[u.pid].uid && u.role !== 'owner' && !Object.values(P).some(x => x.uid === u.uid)) {
    const p = P[u.pid]; p.uid = u.uid; p.loginId = u.loginId; p.loginOff = !u.admin && !Object.keys(u.teams || {}).length && Object.keys(p.teams).length > 0;
  }
  const uLinked = new Set(Object.values(P).map(p => p.uid).filter(Boolean));
  // 2) 묶을 대상: 사람 기록 / 연결 안 된 명단 / 연결 안 된 계정
  const items = Object.values(P).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map(p => ({ k: 'p', p, name: dispName(p) }));
  for (const t of teamIds) for (const m of Object.values(members[t] || {})) if (!linked.has(t + '|' + m.id)) items.push({ k: 'm', t, m, name: m.name });
  const dead = [];
  for (const u of users) {
    if (u.role === 'owner' || uLinked.has(u.uid)) continue;
    if (u.admin || Object.keys(u.teams || {}).length) items.push({ k: 'u', u, name: u.name }); else dead.push(u);
  }
  const par = items.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[Math.max(a, b)] = Math.min(a, b); };
  const idx = new Map(items.map((x, i) => [x, i]));
  // 계정의 명단 연결(memberIds)
  items.forEach((x, i) => {
    if (x.k !== 'u') return;
    for (const [t, mid] of Object.entries(x.u.memberIds || {})) {
      const j = items.findIndex(y => (y.k === 'm' && y.t === t && y.m.id === mid) || (y.k === 'p' && !y.p.uid && y.p.mids[t] === mid));
      if (j >= 0) uni(i, j);
    }
  });
  // 같은 이름 (나누기로 고른 이름·이미 '다른 사람'으로 확인한 사람끼리는 제외)
  const byName = {}; items.forEach((x, i) => (byName[String(x.name || '').trim()] ||= []).push(i));
  for (const [nm, is] of Object.entries(byName)) {
    if (split.has(nm)) continue;
    const a = is[0];
    for (const i of is.slice(1)) { const x = items[a], y = items[i]; if (x.k === 'p' && y.k === 'p' && x.p.sameNameOk && y.p.sameNameOk) continue; uni(a, i); }
  }
  // 이름이 조금 다른 경우: 체크한 것만 합침
  const repName = r => items[r].name;
  const roots = [...new Set(items.map((_, i) => find(i)))];
  const byKey = {}; roots.forEach(r => (byKey[nameKey(repName(r))] ||= []).push(r));
  const onlyOk = r => items.every((x, i) => find(i) !== r || (x.k === 'p' && x.p.sameNameOk));
  const similar = [];
  for (const rs of Object.values(byKey)) {
    if (rs.length < 2) continue;
    for (const r of rs.slice(1)) {
      if (onlyOk(rs[0]) && onlyOk(r)) continue;
      const names = [repName(rs[0]), repName(r)], key = [...names].sort().join('|');
      similar.push({ key, names, joined: join.has(key) });
      if (join.has(key)) uni(rs[0], r);
    }
  }
  // 3) 묶음마다 사람 하나로 (같은 팀에 둘이면 따로)
  const groups = {}; items.forEach((x, i) => (groups[find(i)] ||= []).push(x));
  const out = [], drop = [], conflicts = [], notes = [];
  const newP = () => ({ id: uid('p_'), name: '', age: '', phone: '', note: '', roles: [], teams: {}, mids: {}, createdAt: Date.now(), _new: true });
  for (const its of Object.values(groups)) {
    const ps = its.filter(x => x.k === 'p').map(x => x.p), ms = its.filter(x => x.k === 'm').sort((a, b) => tOrder(a.t) - tOrder(b.t)), us = its.filter(x => x.k === 'u').map(x => x.u);
    const res = []; let base = ps[0] || null;
    if (base) res.push(base);
    for (const q of ps.slice(1)) {
      if ((q.uid && base.uid) || Object.keys(q.teams).some(t => base.teams[t])) { res.push(q); notes.push(`${q.name}: 같은 이름이 둘 있어 합치지 않았어요 (같은 팀 또는 아이디가 둘) · 다른 사람으로 기억해요`); for (const x of [base, q]) if (!x.sameNameOk) x.sameNameOk = x._dirty = true; continue; }
      Object.assign(base.teams, q.teams); Object.assign(base.mids, q.mids);
      if (q.uid) Object.assign(base, { uid: q.uid, loginId: q.loginId, loginOff: q.loginOff });
      for (const f of ['age', 'phone', 'note']) if (!base[f] && q[f]) base[f] = q[f];
      base.roles = normRoles([...(base.roles || []), ...(q.roles || [])]);
      drop.push(q.id); (base._joined ||= []).push(q.name);
    }
    for (const { t, m } of ms) {
      let host = base && !base.teams[t] ? base : null;
      if (!host) { host = newP(); if (!base) base = host; else { notes.push(`${m.name}: ${teamName(t)}에 같은 이름이 있어 따로 만들어요 · 다른 사람으로 기억해요`); for (const x of [base, host]) if (!x.sameNameOk) x.sameNameOk = x._dirty = true; } res.push(host); }
      host.teams[t] = titleOf(m) || 'member'; host.mids[t] = m.id; (host._from ||= []).push(t);
      if (!host.name) host.name = m.name;
      for (const [f, v] of [['age', m.age], ['phone', m.phone], ['note', noteOf(m)]]) if (!host[f] && v) host[f] = v;
      host.roles = normRoles([...(host.roles || []), ...(m.roles || [])]);
    }
    for (const u of us) {
      let host = res.find(x => !x.uid && Object.entries(u.memberIds || {}).some(([t, mid]) => x.mids[t] === mid)) || res.find(x => !x.uid);
      if (!host) {
        if (res.length) { notes.push(`${u.name}: 같은 이름의 계정(아이디 ${u.loginId})이 하나 더 있어 그대로 둬요`); continue; }
        host = newP(); res.push(host); base = host;
      }
      Object.assign(host, { uid: u.uid, loginId: u.loginId, loginOff: false }); host._acct = true;
      if (!host.name) host.name = u.name;
      for (const [t, r] of Object.entries(u.teams || {})) {
        if (!teamIds.includes(t)) continue;
        if (host.teams[t] && host.teams[t] !== r) conflicts.push({ name: host.name, t, from: host.teams[t], to: r });
        host.teams[t] = r;   // 역할은 계정 기준
        if (!host.mids[t]) (host._add ||= []).push(t);
      }
    }
    if (ps.length + ms.length + us.length > 1 && res.length === 1 && Object.keys(base.teams).length > 1) base._multi = true;
    out.push(...res);
  }
  // 4) 바뀌는 것 확인 (사람 기록·명단 사본·계정 사본)
  const canon = o => JSON.stringify(Object.entries(o || {}).sort()), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const p of out) {
    const o = orig[p.id], login = loginOf(p);
    let stale = !o || !same([o.name, o.age || '', o.phone || '', o.note || '', canon(o.teams), canon(o.mids), o.uid || '', o.loginId || '', !!o.loginOff, normRoles(o.roles).join(), o.tag || ''], [p.name, p.age || '', p.phone || '', p.note || '', canon(p.teams), canon(p.mids), p.uid || '', p.loginId || '', !!p.loginOff, normRoles(p.roles).join(), p.tag || '']) || !!p._add || !!p._dirty;
    for (const [t, mid] of Object.entries(p.mids)) {
      const m = members[t]?.[mid]; if (!m) { stale = true; continue; }
      if (m.pid !== p.id || m.name !== dispName(p) || (m.age || '') !== (p.age || '') || (m.phone || '') !== (p.phone || '') || (m.note || '') !== (p.note || '') || (m.title ?? '') !== titleFromRole(p.teams[t]) || (m.loginId || '') !== login || normRoles(m.roles).join() !== normRoles(p.roles).join()) stale = true;
    }
    if (p.uid) {
      const u = uBy[p.uid], on = !p.loginOff;
      if (!u || u.name !== dispName(p) || u.pid !== p.id || canon(u.teams) !== canon(on ? p.teams : {}) || canon(u.memberIds) !== canon(on ? pickKeys(p.mids, Object.keys(p.teams)) : {})) stale = true;
    }
    const nm = names?.find(x => x.id === p.id);
    if (names && (!nm || nm.name !== dispName(p) || (nm.age || '') !== (p.age || '') || [...(nm.teams || [])].sort().join() !== Object.keys(p.teams).sort().join() || (nm.uid || '') !== (loginOf(p) ? p.uid : ''))) stale = true;
    p._stale = stale;
  }
  const keep = new Set(out.map(p => p.id));
  const deadNames = (names || []).filter(x => !keep.has(x.id) && !drop.includes(x.id)).map(x => x.id);
  const work = out.filter(p => p._stale).length + drop.length + deadNames.length + similar.filter(x => !x.joined).length;
  return { persons: out, drop, deadNames, similar, conflicts, notes, dead, orig, work, fresh: !people.length };
}
// 계산한 대로 저장 (한 번에)
async function runPlan(plan, { split = new Set() } = {}) {
  // 미리보기 뒤에 다른 사람이 명단을 바꿨으면 멈춤 (겹치는 사람이 생기지 않게)
  const now = await store.listPeople();
  if (now.length !== Object.keys(plan.orig).length || now.some(p => !plan.orig[p.id])) throw new Error('그 사이 명단이 바뀌었어요. 미리보기를 다시 열어주세요');
  const ops = [], sizes = {};
  const dismissed = new Set(plan.similar.filter(x => !x.joined).flatMap(x => x.names));
  // 같은 이름인데 다른 사람으로 나눈 경우: A·B로 구분
  for (const n of split) {
    const ps = plan.persons.filter(p => dispName(p) === n && !p.tag).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    if (ps.length < 2) continue;
    const used = plan.persons.filter(p => p.name === ps[0].name && p.tag).map(p => p.tag);
    ps.forEach(p => { p.tag = nextTag(used); used.push(p.tag); p._stale = true; });
  }
  for (const p of plan.persons) {
    if ((dismissed.has(dispName(p)) || dismissed.has(p.name) || split.has(p.name)) && !p.sameNameOk) { p.sameNameOk = true; p._stale = true; }
    if (!p._stale) continue;
    const mem = {};
    for (const t of p._add || []) { p.mids[t] = uid('m_'); sizes[t] ??= Object.keys(adminSnap[t]?.members || {}).length; mem[t] = { type: '팀원', active: true, order: sizes[t]++ }; }
    ops.push(...personOps(p, plan.orig[p.id] || null, null, mem));
  }
  plan.drop.forEach(id => ops.push({ op: 'delete', path: ['people', id] }));
  new Set([...plan.drop, ...(plan.deadNames || [])]).forEach(id => ops.push({ op: 'delete', path: ['names', id] }));
  await store.applyOps(ops);
  return ops.length;
}
// 전체 백업 (모든 팀 명단·로테이션·설정 + 계정 목록 + 사람 기록)
async function backupAll() {
  toast('전체 백업을 만드는 중…');
  const out = { app: 'sls-rotation-all', version: 2, exportedAt: new Date().toISOString(), teams: [], users: [], people: [] };
  for (const t of store.teams) out.teams.push({ id: t.id, name: t.name, ...(await store.loadTeamAll(t.id)) });
  out.users = (await store.listAllUsers()).map(({ hash, ...u }) => u);
  try { out.people = await store.listPeople(); } catch {}
  downloadBlob(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), `방송팀_전체백업_${todayISO()}.json`);
  lsSet('vfc-rotation:backupAt', Date.now());
  toast(`전체 백업을 저장했어요 (팀 ${out.teams.length}개 · 계정 ${out.users.length}개)`);
}

/* ───────── 팀 ───────── */
const li = (act, ic, title, desc, extra = '') => `<button class="li" data-act="${act}" ${extra}><span class="ic">${ic}</span><div class="grow"><b>${title}</b>${desc ? `<div class="d">${desc}</div>` : ''}</div><span class="muted">${I.chev}</span></button>`;
const teamName = t => store.teams.find(x => x.id === t)?.name || (t === MAIN_TEAM ? DEFAULT_SETTINGS.teamName : '다른 팀');
function goTeam(t) {
  while (sheetStack.length) closeSheet();
  ui.ym = ymOf(todayISO()); ui.weekDate = null; ui.sideFocus = null; ui.tab = 'month';
  if (t) store.enterTeam(t); else { adminSnapAt = 0; adminSnap = {}; adminUsers = null; adminPeople = null; adminNames = null; store.leaveTeam(); }   // 전체 관리로 돌아오면 새로 받은 데이터로만 계산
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
let adminUsers = null, adminQ = '';
async function loadAdminUsers(force) {
  if (store.watchAdmin && store.adminUnsubs?.length) return;   // 클라우드: 실시간 연동 중
  if (adminUsers && !force) return;
  try { adminUsers = await store.listAllUsers(); } catch (e) { adminUsers = []; toast('계정 목록을 불러오지 못했어요: ' + e.message); }
  try { adminPeople = await store.listPeople(); adminPeopleErr = null; } catch (e) { adminPeopleErr = e.code || e.message; }
  try { adminNames = await store.listNames(); } catch { adminNames = null; }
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
    store.watchAdmin((snap, users, people, perr, names) => {
      const ready = Object.values(snap).every(S => S.error || S._got >= 3);
      if (ready) { adminSnap = snap; adminSnapAt = Date.now(); }
      if (users) adminUsers = users;
      if (people) adminPeople = people;
      if (names) adminNames = names;
      adminPeopleErr = perr || null;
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
  const inT = users.filter(u => u.teams[t]), accs = inT.filter(u => u.loginId);
  const lastSaved = Object.values(rots).map(r => r.date).sort().at(-1);
  return { dow, next: nextInfo, nextNames: nr ? req.map(x => nr[x.k] ? nm(nr[x.k]) : '').filter(Boolean) : [], month: { days: days.length, made: monthMade, done: monthDone }, past: past.length, people: Object.keys(cnt).length, guest, slots, top, resting, active: active.length, inactive: Object.keys(mem).length - active.length, accs: accs.length, leaders: ['pastor', 'leader', 'subleader'].map(r => inT.filter(u => u.teams[t] === r).map(u => `${ROLES[r]} ${u.name}`)).flat(), lastSaved };
}
function nextBadge(n) {
  if (!n.exists) return `<span class="chip absent">아직 안 만듦</span>`;
  if (n.issues) return `<span class="chip absent">⚠ 확인 필요 ${n.issues}</span>`;
  if (n.filled < n.total) return `<span class="chip warn">배정 ${n.filled}/${n.total}</span>`;
  if (!n.notified) return `<span class="chip warn">배정 완료 · 알림 전</span>`;
  if (n.changed) return `<span class="chip absent">알림 후 변경됨</span>`;
  return `<span class="chip ok">알림 · 확인 ${n.acked}/${n.targets}</span>`;
}
// ── 전체 관리: 사람 기록 기준 ──
const peopleList = () => adminPeople || [];
const personById = id => peopleList().find(p => p.id === id);
const userByUid = id => (adminUsers || []).find(u => u.uid === id);
const memOf = (p, t) => adminSnap[t]?.members?.[p.mids?.[t]];
const teamsText = p => Object.entries(p.teams || {}).map(([t, r]) => `${teamName(t)}(${ROLES[r] || '팀원'})`).join(', ') || '소속 팀 없음';
// 팀별 사람 (옮기기 전엔 계정 기준)
const whoList = () => adminPeople?.length ? adminPeople.map(p => ({ name: dispName(p), teams: p.teams || {}, loginId: loginOf(p) })) : (adminUsers || []).filter(u => u.role !== 'owner').map(u => ({ name: u.name, teams: u.teams || {}, loginId: u.loginId }));
// 로컬 모드는 실시간 연동이 없어서 다시 읽음 (클라우드는 자동 반영)
async function adminRefresh() { if (store.mode === 'local') { adminSnapAt = 0; await loadAdminSnaps(true); await loadAdminUsers(true); redrawAdmin(); } }
function openPersonAdmin(pid) {
  const prev = pid ? personById(pid) : null; if (pid && !prev) return;
  const p = prev ? clone(prev) : { id: uid('p_'), name: '', age: '', phone: '', note: '', roles: [], teams: {}, mids: {}, createdAt: Date.now() };
  p.teams ||= {}; p.mids ||= {};
  if (!Array.isArray(p.roles)) p.roles = normRoles(Object.keys(p.teams).flatMap(t => memOf(p, t)?.roles || []));   // 예전 기록: 팀별 포지션을 합침
  const u = p.uid ? userByUid(p.uid) : null, me = !!(p.uid && p.uid === store.user.uid);
  const rows = store.teams.map(t => { const on = !!p.teams[t.id], m = memOf(p, t.id); return `<div class="li pt-row" data-t="${t.id}" style="gap:8px;flex-wrap:wrap">
      <input type="checkbox" class="pt-on" ${on ? 'checked' : ''} style="width:20px;height:20px;flex:none">
      <div class="grow" style="font-size:14px;min-width:110px"><b>${esc(t.name)}</b><div class="d">${on ? (m ? '소속' : '새로 들어감') : '소속 아님'}</div></div>
      <select class="input pt-role" style="height:36px;width:84px;flex:none;padding:0 6px;font-size:13.5px">${ROLE_PICK.map(([v, l]) => `<option value="${v}" ${(p.teams[t.id] || 'member') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span class="muted small" style="flex:none">활동</span><button type="button" class="tgl pt-act ${!on || m?.active !== false ? 'on' : ''}"></button>
    </div>`; }).join('');
  const adminBox = on => `<label class="card li adm-box" style="gap:10px;margin-top:8px;cursor:pointer"><input type="checkbox" id="pAdmin" ${on ? 'checked' : ''} style="width:20px;height:20px;flex:none"><div class="grow"><b>전체 관리자</b><div class="d">메인 관리자와 같은 권한 · 모든 팀과 명단을 관리해요</div></div></label>`;
  const el = openSheet({
    title: prev ? esc(dispName(p)) : '사람 추가', wide: true,
    body: `<div class="row" style="gap:10px;align-items:flex-end"><div class="grow"><label class="f">이름 *</label><input class="input" id="pName" value="${esc(p.name)}"></div>
        <div style="width:30%"><label class="f">동명이인 구분</label><select class="input" id="pTag"><option value="">없음</option>${TAGS.map(x => `<option ${p.tag === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div></div>
      <div class="row" style="gap:10px">
        <div style="width:34%"><label class="f">또래 (연생)</label><input class="input" id="pAge" inputmode="numeric" maxlength="4" placeholder="예: 02" value="${esc(p.age || '')}"></div>
        <div class="grow"><label class="f">연락처</label><input class="input" id="pPhone" inputmode="tel" placeholder="010-0000-0000" value="${esc(p.phone || '')}"></div>
      </div>
      <label class="f">비고</label><input class="input" id="pNote" value="${esc(p.note || '')}">
      <label class="f">가능 포지션 <span style="font-weight:500">(모든 팀 공통 · 포지션 추천에 사용)</span></label>
      <div class="tagpick" id="pRoles">${ROLE_TAGS.map(x => `<button type="button" class="${p.roles.includes(x) ? 'on' : ''}" data-t="${x}">${x}</button>`).join('')}</div>
      <div class="section-title" style="margin-top:18px"><span>소속 팀과 역할</span></div>
      <div class="card list">${rows}</div>
      <div class="muted small" style="margin:6px 4px 0">체크한 팀 명단에 들어가요. 체크를 빼면 그 팀 명단에서 빠지고, 정보·가능 포지션은 그대로 남아 다시 넣어도 같아요.</div>
      <div class="section-title" style="margin-top:18px"><span style="display:inline-flex;align-items:center">${I.key}로그인</span></div>
      ${p.uid ? `<div class="card li" style="flex-wrap:wrap;gap:8px"><div class="grow"><b>아이디 ${esc(p.loginId || '')}</b> ${p.loginOff ? '<span class="chip absent" style="font-size:11.5px;padding:1px 8px">꺼짐</span>' : '<span class="chip ok" style="font-size:11.5px;padding:1px 8px">사용 중</span>'}
          <div class="d">${p.loginOff ? '다시 켜면 예전 비밀번호로 로그인해요' : '체크한 팀에 들어갈 수 있어요 · 팀이 2개 이상이면 처음에 팀을 골라요'}</div></div>
          ${me ? '<span class="muted small">내 계정</span>' : `${!p.loginOff ? '<button type="button" class="btn sm" id="pReset">비밀번호 초기화</button>' : ''}<button type="button" class="btn sm ${p.loginOff ? 'primary' : 'danger'}" id="pLogin">${p.loginOff ? '다시 켜기' : '로그인 끄기'}</button>`}</div>
        ${!me && !p.loginOff ? adminBox(!!u?.admin) : ''}`
      : `${loginInputs(p.name)}${adminBox(false)}`}`,
    foot: `${prev && !me ? '<button class="btn danger" id="pDel">삭제</button>' : ''}<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="pSave">저장</button>`,
  });
  const busy = b => el.querySelectorAll('.pf .btn, #pLogin').forEach(x => x.disabled = b);
  $('#pPhone', el).oninput = e => e.target.value = fmtPhone(e.target.value);
  el.querySelectorAll('.pt-act, #pRoles button').forEach(b => b.onclick = () => b.classList.toggle('on'));
  el.querySelectorAll('.pt-role').forEach(x => x.onchange = () => { x.closest('.pt-row').querySelector('.pt-on').checked = true; });
  if (!prev) { const n = $('#pName', el), i = $('#maId', el); n.addEventListener('input', () => { if (i && !i.dataset.touched) i.value = n.value.trim().replace(/\s.*$/, ''); }); i?.addEventListener('input', () => { i.dataset.touched = 1; }); }
  $('#pSave', el).onclick = async () => {
    const lg = readLoginInputs(el); if (lg.err) return toast(lg.err);
    const name = $('#pName', el).value.trim(); if (!name) return toast('이름을 입력해 주세요');
    const nt = {}, mem = {};
    el.querySelectorAll('.pt-row').forEach(r => { const t = r.dataset.t; if (r.querySelector('.pt-on').checked) { nt[t] = r.querySelector('.pt-role').value; mem[t] = { active: r.querySelector('.pt-act').classList.contains('on') }; } });
    let tag = $('#pTag', el).value;
    const dup = peopleList().find(x => x.id !== p.id && dispName(x) === dispName({ name, tag }));
    if (dup) {
      if (!await confirmBox(`'${dispName(dup)}' 이름의 사람이 이미 있어요 · ${teamsText(dup)}\n같은 사람이면 취소하고 그 사람을 열어 팀을 추가해 주세요.\n다른 사람이면 '${name} A', '${name} B'처럼 구분해서 저장할게요.`, '다른 사람이에요')) return;
      const used = peopleList().filter(x => x.id !== p.id && x.name === name && x.tag).map(x => x.tag);
      if (!dup.tag) { dup._newTag = nextTag(used); used.push(dup._newTag); }
      tag = nextTag(used);
    }
    for (const t of Object.keys(nt)) {
      const clash = Object.values(adminSnap[t]?.members || {}).find(m => m.name === dispName({ name, tag }) && m.id !== p.mids[t]);
      if (clash) return toast(`${teamName(t)} 명단에 같은 이름(${dispName({ name, tag })})이 이미 있어요`);
    }
    const removed = Object.keys(p.teams).filter(t => !nt[t]);
    if (removed.length && !await confirmBox(`${removed.map(teamName).join(', ')} 명단에서 빠져요.\n지난 로테이션 기록의 이름은 그대로 남아요.${p.uid && !p.loginOff && !Object.keys(nt).length && !u?.admin ? '\n팀이 없으면 로그인할 수 없어요.' : ''}`, '저장')) return;
    const wantAdmin = $('#pAdmin', el)?.checked;
    if ($('#pAdmin', el) && wantAdmin !== !!u?.admin && !await confirmBox(wantAdmin ? `${name}님에게 전체 관리자 권한(메인 관리자와 동일)을 줄까요?` : `${name}님의 전체 관리자 권한을 뺄까요?`, '저장', !wantAdmin)) return;
    Object.assign(p, { name, age: $('#pAge', el).value.trim(), phone: fmtPhone($('#pPhone', el).value), note: $('#pNote', el).value.trim(), roles: normRoles([...el.querySelectorAll('#pRoles button.on')].map(b => b.dataset.t)), teams: nt });
    if (tag) p.tag = tag; else delete p.tag;
    if (dup) p.sameNameOk = true;
    busy(true);
    try {
      if (dup?._newTag) { const d0 = personById(dup.id); await savePerson({ ...clone(d0), tag: dup._newTag, sameNameOk: true }, d0); }
      else if (dup && !dup.sameNameOk) await store.applyOps([{ op: 'merge', path: ['people', dup.id], data: { sameNameOk: true } }]);
      await savePerson(p, prev, { mem });
      let msg = prev ? '저장했어요' : '추가했어요';
      if (lg.pw) {
        try { const how = await createLoginFor(p, lg.id, lg.pw, null); msg += how === 'relinked' ? ` · 이미 있던 '${lg.id}' 로그인을 연결했어요` : ` · 로그인(${lg.id})을 만들었어요`; }
        catch (e) { msg = '저장했지만 로그인 만들기 실패: ' + e.message; }
      }
      if (p.uid && !p.loginOff && $('#pAdmin', el) && wantAdmin !== !!userByUid(p.uid)?.admin) await store.applyOps([{ op: 'update', path: ['users', p.uid], data: { admin: !!wantAdmin } }]);
      closeSheet(el); toast(msg); adminRefresh();
    } catch (e) { busy(false); toast('저장 실패: ' + e.message); }
  };
  $('#pReset', el)?.addEventListener('click', () => resetPasswordFor(p));
  $('#pLogin', el)?.addEventListener('click', async () => {
    const off = !p.loginOff;
    if (!await confirmBox(off ? `${p.name}님의 로그인을 끌까요?\n명단은 그대로 남고 로그인만 막혀요. 나중에 다시 켤 수 있어요.` : `${p.name}님의 로그인을 다시 켤까요?`, off ? '끄기' : '켜기', off)) return;
    busy(true);
    try { const q = clone(prev); q.loginOff = off; await savePerson(q, prev); closeSheet(el); toast(off ? '로그인을 껐어요' : '로그인을 다시 켰어요'); adminRefresh(); }
    catch (e) { busy(false); toast('실패: ' + e.message); }
  });
  $('#pDel', el)?.addEventListener('click', async () => {
    const ts = Object.keys(prev.teams || {});
    if (!await confirmBox(`${prev.name}님을 지울까요?\n${ts.length ? `${ts.map(teamName).join(', ')} 명단에서 빠지고, ` : ''}사람 기록이 지워져요.${prev.uid && !prev.loginOff ? '\n로그인도 막혀요.' : ''}\n지난 로테이션 기록의 이름은 그대로 남아요.`, '삭제', true)) return;
    busy(true);
    try {
      const q = clone(prev); q.teams = {}; q.mids = {}; if (q.uid) q.loginOff = true;
      await savePerson(q, prev);
      await store.applyOps([...(q.uid ? [{ op: 'update', path: ['users', q.uid], data: { pid: DEL } }] : []), { op: 'delete', path: ['people', q.id] }, { op: 'delete', path: ['names', q.id] }]);
      closeSheet(el); toast('삭제했어요'); adminRefresh();
    } catch (e) { busy(false); toast('삭제 실패: ' + e.message); }
  });
}
// 정리 계산 (화면에 바로 쓰는 실시간 데이터 기준)
function rosterPlan(opts = {}) {
  if (!adminPeople || !adminUsers || !store.teams.every(t => adminSnap[t.id] && !adminSnap[t.id].error)) return null;
  return planPeople({ teamIds: store.teams.map(t => t.id), members: Object.fromEntries(store.teams.map(t => [t.id, adminSnap[t.id].members || {}])), users: adminUsers, people: adminPeople, names: adminNames, ...opts });
}
function migrateCardHTML(plan) {
  const at = lsGet('vfc-rotation:backupAt', 0);
  return `<div class="section-title">새 구조로 옮기기 <span class="muted small" style="font-weight:600;margin-left:6px">처음 한 번</span></div>
    <div class="card" style="padding:16px 16px 6px;line-height:1.6">
      <b>한 사람의 정보를 한 곳에 모아요</b>
      <div class="muted small" style="margin:4px 0 6px">팀마다 따로 있던 명단과 로그인 계정을 사람 하나로 묶어요. 기존 명단·로테이션 기록은 지우지 않아요.</div>
      <div class="li" style="padding:10px 0;gap:10px"><span class="badge">1</span><div class="grow"><b>전체 백업 받기</b><div class="d">${at ? `${new Date(at).toLocaleString('ko-KR')}에 받음` : '모든 팀의 명단·기록·계정을 파일로 저장'}</div></div><button class="btn sm" data-act="backupAll">${I.down}백업</button></div>
      <div class="li" style="padding:10px 0;gap:10px"><span class="badge">2</span><div class="grow"><b>미리보기 → 옮기기</b><div class="d">${plan ? `사람 ${plan.persons.length}명으로 정리돼요` : '불러오는 중…'}</div></div><button class="btn sm primary" data-act="planOpen" ${plan ? '' : 'disabled'}>미리보기</button></div>
    </div>`;
}
function renderAdminRoster() {
  if (adminPeopleErr) return `<div class="section-title">팀원 명단</div><div class="banner">사람 기록을 불러오지 못했어요 (${esc(adminPeopleErr)}).<br>Firebase 보안 규칙을 새 버전으로 게시했는지 확인해 주세요.</div>`;
  const ready = adminPeople && adminUsers && store.teams.every(t => adminSnap[t.id]);
  if (!ready) return '<div class="section-title">팀원 명단</div><div class="card" style="padding:18px;text-align:center"><span class="muted">불러오는 중…</span></div>';
  const plan = rosterPlan();
  if (!adminPeople.length) return migrateCardHTML(plan);
  const ppl = peopleList(), admins = new Set((adminUsers || []).filter(u => u.admin).map(u => u.uid));
  const valid = ['', '_none', '_admin', ...store.teams.map(t => t.id)];
  if (!valid.includes(rosterTF)) rosterTF = '';
  const tf = rosterTF, q = adminQ.trim();
  const isAdmin = p => p.uid && !p.loginOff && admins.has(p.uid);
  const inTF = p => !tf || (tf === '_none' ? !Object.keys(p.teams || {}).length : tf === '_admin' ? isAdmin(p) : !!p.teams?.[tf]);
  const active = p => { const ts = tf && !tf.startsWith('_') ? [tf] : Object.keys(p.teams || {}); return !ts.length || ts.some(t => memOf(p, t)?.active !== false); };
  const tIdx = p => Math.min(...Object.keys(p.teams || {}).map(t => store.teams.findIndex(x => x.id === t)).filter(i => i >= 0), 99);
  const rk = p => Math.min(...Object.values(tf && !tf.startsWith('_') ? { x: p.teams[tf] } : p.teams || {}).map(r => ROLE_ORDER.indexOf(r)), 9);
  const list = ppl.filter(inTF).filter(p => rosterAll || active(p)).filter(p => !q || dispName(p).includes(q) || (p.phone || '').includes(q) || (p.loginId || '').includes(q))
    .sort((a, b) => (tf ? 0 : tIdx(a) - tIdx(b)) || rk(a) - rk(b) || a.name.localeCompare(b.name, 'ko'));
  const cnt = f => ppl.filter(f).filter(p => rosterAll || active(p)).length;
  const cats = [['', '전체', cnt(() => true)], ...store.teams.map(t => [t.id, t.name, cnt(p => !!p.teams?.[t.id])]), ['_none', '소속 없음', cnt(p => !Object.keys(p.teams || {}).length)], ['_admin', '전체 관리자', cnt(isAdmin)]].filter(([v, , n]) => !v.startsWith('_') || n || v === tf);
  return `
    ${plan?.work ? `<div class="banner row" style="gap:10px;align-items:center"><div class="grow"><b>정리할 명단 ${plan.work}건</b><div class="small">팀에서 새로 추가됐거나 이름이 겹치는 사람을 맞춰요</div></div><button class="btn sm primary" data-act="planOpen">정리하기</button></div>` : ''}
    <div class="section-title">팀원 명단 <span class="muted small" style="font-weight:600;margin-left:6px">${ppl.length}명 · 한 사람이 여러 팀을 섬길 수 있어요</span></div>
    <div class="cat-chips">${cats.map(([v, l, n]) => `<button class="${tf === v ? 'on' : ''}" data-act="rosterTF" data-v="${v}">${esc(l)} <span>${n}</span></button>`).join('')}</div>
    <div class="row" style="gap:8px;margin-bottom:8px"><input class="input grow" id="adQ" placeholder="이름·연락처·아이디 검색" value="${esc(adminQ)}"><button class="btn sm ${rosterAll ? 'primary' : 'ghost'}" data-act="rosterAll" style="height:44px;flex:none">${rosterAll ? '비활동 포함' : '활동만'}</button></div>
    <div id="adBody">
    <div class="card list">${list.length ? list.map(p => `<div class="li" style="flex-wrap:wrap;${active(p) ? '' : 'opacity:.5'}">
      <span class="avatar" style="width:34px;height:34px;border-radius:10px">${esc((p.name || '?')[0])}</span>
      <div class="grow"><b>${esc(dispName(p))}</b>${p.age ? ` <span class="muted small">${esc(p.age)}</span>` : ''}${isAdmin(p) ? ' <span class="role owner" style="font-size:11px">전체 관리자</span>' : ''}
        <div class="d">${p.phone ? esc(p.phone) : '연락처 없음'}${p.note ? ` · ${esc(p.note)}` : ''}${p.roles?.length ? ` · ${p.roles.map(esc).join('·')}` : ''}</div></div>
      ${p.uid ? `<span class="chip ${p.loginOff ? '' : 'ok'}" style="font-size:11px;padding:1px 7px;${p.loginOff ? 'opacity:.7' : ''}">${I.key}${esc(p.loginId || '')}${p.loginOff ? ' · 꺼짐' : ''}</span>` : '<span class="chip" style="font-size:11px;padding:1px 7px;opacity:.7">로그인 없음</span>'}
      <button class="btn sm ghost" data-act="personOpen" data-v="${p.id}">관리</button>
      <div class="tchips">${Object.entries(p.teams || {}).sort(([a], [b]) => (b === tf) - (a === tf)).map(([t, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r] || '팀원'}</span>${esc(teamName(t))}${memOf(p, t)?.active === false ? ' · 비활동' : ''}</span>`).join('') || '<span class="chip absent">소속 팀 없음</span>'}</div>
    </div>`).join('') : '<div class="li muted">해당하는 사람이 없어요</div>'}</div>
    </div>
    <div class="row" style="margin-top:8px"><button class="btn grow" data-act="personAdd">${I.plus}사람 추가</button>${tf && !tf.startsWith('_') ? `<button class="btn grow" data-act="rosterEdit" data-v="${tf}">${I.pen}${esc(teamName(tf))} 팀원 탭</button>` : ''}</div>
    <p class="muted small" style="margin:8px 4px">사람을 눌러 정보·소속 팀·역할·로그인을 한 곳에서 바꿔요. 각 팀 팀원 탭에서 바꿔도 여기에 같이 반영돼요.</p>`;
}
// 옮기기·정리하기 미리보기
function openPlan() {
  const join = new Set(), split = new Set(), fresh = !peopleList().length;
  const el = openSheet({ title: fresh ? '새 구조로 옮기기 · 미리보기' : '명단 정리하기', wide: true, body: '<div id="plBody"><span class="muted">계산하는 중…</span></div>',
    foot: `<button class="btn grow" data-close>취소</button><button class="btn primary grow" id="plGo" disabled>저장</button>` });
  let plan = null;
  const chip = (t, r) => `<span class="chip"><span class="role ${r}">${ROLES[r] || '팀원'}</span>${esc(teamName(t))}</span>`;
  const sec = (title, sub, inner) => `<div class="section-title">${title}${sub ? ` <span class="muted small" style="font-weight:600;margin-left:6px">${sub}</span>` : ''}</div>${inner}`;
  const draw = () => {
    plan = rosterPlan({ join, split });
    if (!plan) { $('#plBody', el).innerHTML = '<span class="muted">데이터를 불러오는 중이에요. 잠시 후 다시 열어주세요.</span>'; return; }
    const ps = plan.persons, saveN = ps.filter(p => p._stale).length + plan.drop.length;
    const multi = ps.filter(p => Object.keys(p.teams).length > 1 && (p._new || p._joined || p._from));
    const adds = ps.filter(p => p._add?.length);
    $('#plBody', el).innerHTML = `
      <div class="card" style="padding:14px;line-height:1.7;font-size:14px">사람 <b>${ps.length}명</b>${fresh ? '으로 정리돼요' : ''} · 새로 만듦 <b>${ps.filter(p => p._new).length}</b> · 정보 맞춤 <b>${ps.filter(p => !p._new && p._stale).length}</b>${plan.drop.length ? ` · 합쳐서 지움 <b>${plan.drop.length}</b>` : ''}
        <div class="muted small">로그인 계정 연결 ${ps.filter(p => p.uid).length}명 · 기존 명단·로테이션 기록은 지우지 않아요</div></div>
      ${multi.length || split.size ? sec('여러 팀에 있는 사람', '같은 이름 = 같은 사람 · 다른 사람이면 체크를 빼주세요', `<div class="card list">${multi.map(p => `<label class="li" style="gap:10px;flex-wrap:wrap;cursor:pointer"><input type="checkbox" checked data-split="${esc(p.name)}" style="width:20px;height:20px;flex:none"><div class="grow"><b>${esc(p.name)}</b>${p.uid ? ` <span class="muted small">${I.key}${esc(p.loginId)}</span>` : ''}${p._joined ? `<div class="d">합침: ${p._joined.map(esc).join(', ')}</div>` : ''}</div><div class="tchips" style="margin:4px 0 0 30px">${Object.entries(p.teams).map(([t, r]) => chip(t, r)).join('')}</div></label>`).join('')}
        ${[...split].map(n => `<label class="li" style="gap:10px;cursor:pointer"><input type="checkbox" data-split="${esc(n)}" style="width:20px;height:20px;flex:none"><div class="grow"><b>${esc(n)}</b><div class="d">다른 사람으로 나눔</div></div></label>`).join('')}</div>`) : ''}
      ${plan.similar.length ? sec('이름이 조금 다른 사람', '같은 사람이면 체크해 주세요', `<div class="card list">${plan.similar.map(x => `<label class="li" style="gap:10px;cursor:pointer"><input type="checkbox" ${x.joined ? 'checked' : ''} data-join="${esc(x.key)}" style="width:20px;height:20px;flex:none"><div class="grow"><b>${esc(x.names[0])}</b> ↔ <b>${esc(x.names[1])}</b><div class="d">체크하면 한 사람으로 합쳐요 · 안 하면 다른 사람으로 기억해요</div></div></label>`).join('')}</div>`) : ''}
      ${plan.conflicts.length ? sec('역할이 달라요', '로그인 계정의 역할로 맞춰요', `<div class="card list">${plan.conflicts.map(c => `<div class="li"><div class="grow"><b>${esc(c.name)}</b> · ${esc(teamName(c.t))}<div class="d">명단 ${ROLES[c.from] || '팀원'} → <b>${ROLES[c.to]}</b></div></div></div>`).join('')}</div>`) : ''}
      ${adds.length ? sec('명단에 새로 들어가는 사람', '로그인 계정만 있고 명단에는 없던 사람', `<div class="card list">${adds.map(p => `<div class="li"><div class="grow"><b>${esc(p.name)}</b> <span class="muted small">${I.key}${esc(p.loginId || '')}</span><div class="d">${p._add.map(t => esc(teamName(t))).join(', ')} 명단에 추가</div></div></div>`).join('')}</div>`) : ''}
      ${plan.notes.length ? sec('확인해 주세요', '', `<div class="card list">${plan.notes.map(n => `<div class="li small">${esc(n)}</div>`).join('')}</div>`) : ''}
      ${plan.dead.length ? sec('팀이 없는 계정', '로그인할 수 없는 계정이라 그대로 둬요', `<div class="card" style="padding:12px 14px" class="small">${plan.dead.map(u => `${esc(u.name)}(${esc(u.loginId)})`).join(', ')}</div>`) : ''}
      <details style="margin-top:14px"><summary class="muted small" style="cursor:pointer">정리된 사람 전체 보기 (${ps.length}명)</summary>
        <div class="card list" style="margin-top:8px">${[...ps].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(p => `<div class="li" style="flex-wrap:wrap"><div class="grow"><b>${esc(p.name)}</b>${p.age ? ` <span class="muted small">${esc(p.age)}</span>` : ''}${p.uid ? ` <span class="muted small">${I.key}${esc(p.loginId || '')}</span>` : ''}${p._stale ? '' : ' <span class="muted small">· 변경 없음</span>'}</div><div class="tchips" style="margin:4px 0 0">${Object.entries(p.teams).map(([t, r]) => chip(t, r)).join('') || '<span class="chip">소속 없음</span>'}</div></div>`).join('')}</div></details>`;
    const go = $('#plGo', el); go.disabled = !saveN && !plan.similar.some(x => !x.joined); go.textContent = saveN ? (fresh ? `옮기기 (${saveN}건 저장)` : `${saveN}건 저장`) : plan.similar.length ? '다른 사람으로 기억하기' : '정리할 게 없어요';
  };
  el.addEventListener('change', e => {
    const x = e.target;
    if (x.dataset.join) { x.checked ? join.add(x.dataset.join) : join.delete(x.dataset.join); draw(); }
    if (x.dataset.split !== undefined) { x.checked ? split.delete(x.dataset.split) : split.add(x.dataset.split); draw(); }
  });
  $('#plGo', el).onclick = async () => {
    if (fresh && !lsGet('vfc-rotation:backupAt', 0) && !await confirmBox('아직 전체 백업을 받지 않았어요. 그래도 진행할까요?', '진행', true)) return;
    if (!await confirmBox(fresh ? `새 구조로 옮길까요?\n사람 ${plan.persons.length}명으로 정리하고, 각 팀 명단과 로그인 계정을 연결해요.` : '이대로 저장할까요?', '저장')) return;
    const go = $('#plGo', el); go.disabled = true; go.textContent = '저장하는 중…';
    try { const n = await runPlan(plan, { split }); closeSheet(el); toast(fresh ? `옮기기를 마쳤어요 (${n}건 저장)` : `정리했어요 (${n}건 저장)`); adminRefresh(); }
    catch (e) { go.disabled = false; go.textContent = '다시 시도'; toast('실패: ' + e.message); }
  };
  draw();
}
function renderAdminHome() {
  const users = whoList();
  const inTeam = t => users.filter(u => u.teams[t]);
  const staffLine = t => ['pastor', 'leader', 'subleader'].map(r => { const n = inTeam(t).filter(u => u.teams[t] === r).map(u => esc(u.name)); return n.length ? `${ROLES[r]} ${n.join(', ')}` : ''; }).filter(Boolean).join(' · ') || '<span class="muted">리더 미지정</span>';
  const tabs = [['home', '방송팀', I.grid || I.cal], ['roster', '팀원 명단', I.people], ['stats', '분석', I.chart], ['settings', '설정', I.gear]];
  if (!tabs.some(([k]) => k === adminTab)) adminTab = 'home';
  let body = '';
  if (adminTab === 'home') {
    body = `
      <div class="section-title">방송팀 <span class="muted small" style="font-weight:600">${store.teams.length}개 · 들어가면 그 팀의 로테이션을 관리해요</span></div>
      <div class="team-grid">${store.teams.map(t => { const S = adminSnap[t.id], st = S && !S.error ? teamStats(t.id, S, users) : null; return `<div class="card team-card">
        <div class="tc-hd"><b>${esc(t.name)}</b><span class="muted small">${st ? `${DOW[st.dow]}요일 · 명단 ${st.active}명 · ` : ''}로그인 ${adminUsers ? inTeam(t.id).filter(x => x.loginId).length : '…'}명</span></div>
        <div class="small tc-staff">${adminUsers ? staffLine(t.id) : '불러오는 중…'}</div>
        ${st ? `<div class="tc-next"><span class="small"><b>다음 예배</b> ${dotDate(st.next.date).slice(5)}(${DOW[st.dow]})</span>${nextBadge(st.next)}</div>` : ''}
        <div class="row" style="margin-top:10px"><button class="btn sm primary grow" data-act="enterTeam" data-v="${t.id}">들어가기 ${I.chev}</button><button class="btn sm ghost" data-act="teamRename" data-v="${t.id}">이름 변경</button></div>
      </div>`; }).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="teamAdd">${I.plus}새 팀 만들기</button></div>`;
  } else if (adminTab === 'roster') {
    body = renderAdminRoster();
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
        <div class="card stat"><b>${users.filter(x => x.loginId).length}</b><span>로그인</span></div>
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
        <div class="ta-row"><span class="k">명단 · 로그인</span><div class="v">활동 ${st.active}명${st.inactive ? ` · 비활동 ${st.inactive}명` : ''} · 로그인 ${st.accs}명${st.active > st.accs ? ` <span class="small muted">(로그인 없는 팀원이 있어요)</span>` : ''}<div class="small muted" style="margin-top:2px">${st.leaders.length ? st.leaders.map(esc).join(' · ') : '<span style="color:var(--danger)">리더 지정 안 됨</span>'}</div></div></div>
      </div>`).join('')}
      ${multi.length ? `<div class="section-title">2팀 이상 섬기는 사람</div><div class="card list">${multi.map(u => `<div class="li" style="flex-wrap:wrap"><div class="grow"><b>${esc(u.name)}</b></div><div class="tchips" style="margin:4px 0 0">${Object.entries(u.teams).map(([t, r]) => `<span class="chip"><span class="role ${r}">${ROLES[r]}</span>${esc(teamName(t))}</span>`).join('')}</div></div>`).join('')}</div>` : ''}`;
  } else {
    body = `
      <div class="section-title">방송팀 관리</div>
      <div class="card list">${store.teams.map(t => `<div class="li"><span class="ic">${I.people}</span><div class="grow"><b>${esc(t.name)}</b></div><button class="btn sm ghost" data-act="teamRename" data-v="${t.id}">이름 변경</button></div>`).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn grow" data-act="teamAdd">${I.plus}새 팀 만들기</button></div>
      <p class="muted small" style="margin:8px 4px">예배 요일·공지 카드 문구는 각 팀에 들어가서 설정 → 팀 설정에서 바꿔요.</p>
      <div class="section-title">데이터</div>
      <div class="card list">${li('backupAll', I.down, '전체 백업 받기', '모든 팀의 명단·로테이션·설정 + 계정 목록 + 사람 기록')}${li('planOpen', I.people, '명단 정리하기', '팀 명단·로그인·사람 기록이 맞는지 확인하고 맞춰요')}${li('orphans', I.key, '예전에 삭제된 아이디 정리', '지운 계정의 아이디를 다시 쓸 수 있게 완전히 지워요')}</div>
      <div class="section-title">권한 안내</div>
      <div class="card" style="padding:14px;line-height:1.7;font-size:14px">
        <b>메인·전체 관리자</b> 모든 팀과 명단·로그인 관리<br><b>교역자·팀장</b> 로테이션·팀원 편집, 알림, 자기 팀 로그인 관리<br><b>부팀장</b> 로테이션 편집, 알림<br><b>팀원</b> 보기, 내 포지션 확인, 본인 불참 체크
        <div class="muted small" style="margin-top:6px">역할은 팀마다 따로 정해요. 한 사람의 정보는 한 곳에 저장되고, 팀 명단과 로그인 권한이 같이 바뀌어요.</div></div>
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
        const t = store.teamId, scope = can.owner() ? null : t;
        for (const m of newMembers) {
          const r = m.title || 'member', p = { id: uid('p_'), name: m.name, age: m.age || '', phone: '', note: m.note || '', roles: normRoles(m.roles), teams: { [t]: can.owner() || roleOpts().includes(r) ? r : 'member' }, mids: {} };
          const extra = { type: m.type || '팀원', active: m.active !== false, order: order++ };
          await savePerson(p, null, { scope, mem: { [t]: extra } });
          ms.push({ id: p.mids[t], name: m.name, roles: p.roles, ...extra });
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
  tab: v => { ui.tab = v; saveUI(); rerender(); window.scrollTo(0, 0); },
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
  avail: v => openAvail(v),
  checklist: v => openChecklist(v),
  availAns: async v => {
    const [d, a] = v.split('|'), me = myMemberId();
    if (!me) return toast('명단에서 내 이름을 찾지 못했어요. 팀장에게 문의해 주세요');
    try { await store.saveAvail(d, me, a); toast(a === 'yes' ? `${dotDate(d).slice(5)} 참석으로 알렸어요` : `${dotDate(d).slice(5)} 불참으로 알렸어요`); } catch (e) { toast('실패: ' + e.message); }
  },
  availToggle: async () => {
    const v = !D().settings.availCheck;
    try { await store.setTeamFlag('availCheck', v); toast(v ? '참석 여부 확인을 켰어요' : '참석 여부 확인을 껐어요'); } catch (e) { toast('실패: ' + e.message); }
  },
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
  editTexts: () => openEditTexts(),
  teamPick: () => openTeamPicker(),
  enterTeam: v => goTeam(v),
  adminHome: () => goTeam(null),

  adTab: v => { adminTab = v; adminQ = ''; lsSet('vfc-rotation:adminTab', v); $('#app').innerHTML = renderAdminHome(); bindAdmin(); window.scrollTo(0, 0); if (['home', 'stats', 'roster'].includes(v)) loadAdminSnaps(); },
  rosterTF: v => { rosterTF = v; redrawAdmin(); },
  personOpen: v => openPersonAdmin(v),
  personAdd: () => openPersonAdmin(null),
  planOpen: () => openPlan(),
  orphans: () => openOrphans(),
  backupAll: () => backupAll().catch(e => toast('백업 실패: ' + e.message)),
  rosterAll: () => { rosterAll = !rosterAll; redrawAdmin(); },
  rosterEdit: v => { goTeam(v); ui.tab = 'members'; saveUI(); rerender(); },
  adPersonal: v => openTeamPersonal(v),
  adRefresh: () => { adminSnapAt = 0; redrawAdmin(); loadAdminSnaps(true); },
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
      syncPushTeam();
      if (ui.pendingMember && D().members[ui.pendingMember]) { const id = ui.pendingMember; ui.pendingMember = null; setTimeout(() => openMemberEditor(id), 50); }
    }
    const y = window.scrollY; rerender(); window.scrollTo(0, y);
    if (sheetStack.length && draft) renderEditorBody();
  });
  rerender();
  if (store.user) { await wait(Math.max(0, 500 - (Date.now() - t0))); greet(store.user); } else hideSplash();
})();
