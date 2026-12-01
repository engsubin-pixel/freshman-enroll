// 2027학년도 신입생 수강신청 서버 — Node 22.13+ (내장 node:sqlite 사용, npm 설치 불필요)
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const PORT = process.env.PORT || 3000;
const ADMIN = process.env.ADMIN_PASSWORD || 'admin1234';
const BUCKET = +process.env.TIE_WINDOW_MS || 1000; // 같은 구간(기본 1초)에 접수되면 '같은 시각'
const db = new DatabaseSync(process.env.DB_PATH || './data.db');
db.exec(`
create table if not exists dept(name text primary key, cap int, ord int);
create table if not exists p(id text primary key, name text, dept text, ts int, status text default 'none', rps text, cls int, created int);
create table if not exists kv(k text primary key, v text);`);
if (!db.prepare('select 1 from dept').get())
  [['두뇌학과', 4], ['체력학과', 4], ['예능학과', 4], ['감성학과', 5]].forEach((d, i) =>
    db.prepare('insert into dept values(?,?,?)').run(d[0], d[1], i));
const kvGet = (k, d) => db.prepare('select v from kv where k=?').get(k)?.v ?? d;
const kvSet = (k, v) => db.prepare('insert or replace into kv values(?,?)').run(k, String(v));
const TOTAL = () => db.prepare('select sum(cap) c from dept').get().c;
const okCount = d => db.prepare("select count(*) c from p where status='ok'" + (d ? ' and dept=?' : '')).get(...(d ? [d] : [])).c;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const BEATS = { R: 'S', S: 'P', P: 'R' };

// 쓰기 작업은 전부 동기(트랜잭션)로 처리 → 단일 프로세스에서 정원·순서가 정확히 직렬화됨
function tx(fn) { db.exec('begin immediate'); try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } }

function resolve(force) {
  if (kvGet('state') !== 'open') return;
  for (;;) {
    const pend = db.prepare("select * from p where status in('pending','rps') order by ts,rowid").all();
    if (!pend.length) break;
    const b = Math.floor(pend[0].ts / BUCKET);
    if (!force && Date.now() < (b + 1) * BUCKET + 200) break; // 해당 구간이 아직 안 닫힘
    const grp = pend.filter(x => Math.floor(x.ts / BUCKET) === b);
    let stalled = false;
    for (const d of [...new Set(grp.map(x => x.dept))]) {
      const cap = db.prepare('select cap from dept where name=?').get(d).cap;
      const left = cap - okCount(d), mem = grp.filter(x => x.dept === d);
      const set = (x, s) => db.prepare('update p set status=? where id=?').run(s, x.id);
      if (mem.length <= left) { mem.forEach(x => set(x, 'ok')); continue; }
      // 정원보다 동시 신청자가 많음 → 가위바위보
      if (mem.some(x => !x.rps)) {
        if (force) mem.filter(x => !x.rps).forEach(x => db.prepare('update p set rps=? where id=?').run('RPS'[crypto.randomInt(3)], x.id));
        else { mem.forEach(x => set(x, 'rps')); stalled = true; continue; }
      }
      const fresh = db.prepare(`select * from p where id in (${mem.map(() => '?').join()})`).all(...mem.map(x => x.id));
      const score = x => fresh.reduce((s, y) => s + (BEATS[x.rps] === y.rps ? 1 : BEATS[y.rps] === x.rps ? -1 : 0), 0);
      const rank = shuffle(fresh.map(x => ({ x, s: score(x) }))).sort((a, c) => c.s - a.s); // 동점은 무작위
      rank.forEach((r, i) => set(r.x, i < left ? 'ok' : 'rejected'));
    }
    if (stalled) return;
    if (okCount() >= TOTAL()) { // 정원 모두 충족 → 종료
      db.prepare("update p set status='rejected' where status in('pending','rps')").run();
      kvSet('state', 'closed');
    }
  }
}

function assign() {
  db.prepare('update p set cls=null').run();
  let extra = null;
  for (const d of db.prepare('select * from dept order by ord').all()) {
    const m = shuffle(db.prepare("select id from p where status='ok' and dept=?").all(d.name)); // 번호 뽑기(중복 없는 추첨)
    m.slice(0, 4).forEach((x, i) => db.prepare('update p set cls=? where id=?').run(i + 1, x.id));
    m.slice(4).forEach(x => extra = x);
  }
  if (extra) db.prepare('update p set cls=? where id=?').run(1 + crypto.randomInt(4), extra.id); // 5번째 참가자는 마지막 추첨
  kvSet('assigned', 1);
}

const send = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let s = ''; req.on('data', c => s += c); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), path = url.pathname, B = req.method === 'POST' ? await body(req) : {};
  try {
    if (!path.startsWith('/api/')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(new URL('./index.html', import.meta.url))); }
    const out = (c, o) => send(res, c, o);
    resolve();
    let state = kvGet('state', 'ready'), assigned = kvGet('assigned') === '1';
    if (path.startsWith('/api/admin/')) {
      if (req.headers['x-admin'] !== ADMIN) return out(401, { error: '관리자 비밀번호가 올바르지 않습니다.' });
      const a = path.slice(11);
      tx(() => {
        if (a === 'state') { kvSet('state', B.state); if (B.state === 'closed') db.prepare("update p set status='rejected' where status in('pending','rps')").run(); }
        if (a === 'reset') { db.prepare('delete from p').run(); kvSet('state', 'ready'); kvSet('assigned', 0); }
        if (a === 'force') resolve(true);
        if (a === 'assign') assign();
        if (a === 'edit') {
          if (B.del) db.prepare('delete from p where id=?').run(B.id);
          else { if (B.dept) db.prepare("update p set dept=?, status='ok', ts=coalesce(ts,?) where id=?").run(B.dept, Date.now(), B.id);
                 if (B.name) db.prepare('update p set name=? where id=?').run(B.name, B.id);
                 if (B.clear) db.prepare("update p set dept=null,status='none',ts=null,rps=null,cls=null where id=?").run(B.id); }
          if (okCount() >= TOTAL() && kvGet('state') === 'open') kvSet('state', 'closed');
        }
      });
    }
    state = kvGet('state', 'ready'); assigned = kvGet('assigned') === '1';
    const depts = db.prepare('select * from dept order by ord').all().map(d => { const c = okCount(d.name); return { name: d.name, cap: d.cap, count: c, left: d.cap - c, open: d.cap - c > 0 && state === 'open' }; });
    const total = okCount(), cap = TOTAL();
    if (path.startsWith('/api/admin/')) {
      const rows = db.prepare('select id,name,dept,ts,status,rps,cls from p order by ts is null, ts, rowid').all();
      return out(200, { state, assigned, depts, total, cap, rows });
    }
    if (path === '/api/join') {
      const name = String(B.name || '').trim().slice(0, 20); if (!name) return out(400, { error: '이름을 입력해 주세요.' });
      const id = crypto.randomUUID(); db.prepare('insert into p(id,name,created) values(?,?,?)').run(id, name, Date.now()); return out(200, { id });
    }
    if (path === '/api/apply') {
      const r = tx(() => {
        const me = db.prepare('select * from p where id=?').get(B.id); if (!me) return [404, '참가자 정보를 찾을 수 없습니다. 처음부터 다시 입장해 주세요.'];
        if (state !== 'open') return [409, state === 'ready' ? '아직 수강신청이 시작되지 않았습니다.' : '수강신청이 종료되었습니다.'];
        if (['pending', 'rps', 'ok'].includes(me.status)) return [409, '이미 수강신청을 하셨습니다.'];
        const d = depts.find(x => x.name === B.dept); if (!d) return [400, '존재하지 않는 학과입니다.'];
        if (okCount(d.name) >= d.cap) return [409, '해당 학과는 정원이 마감되었습니다. 다른 학과를 선택해 주세요.'];
        db.prepare("update p set dept=?, ts=?, status='pending', rps=null where id=?").run(d.name, Date.now(), B.id); return [200, ''];
      });
      return out(r[0], { error: r[1], ok: r[0] === 200 });
    }
    if (path === '/api/rps') {
      if (!'RPS'.includes(B.choice) || !B.choice) return out(400, { error: '잘못된 선택입니다.' });
      db.prepare("update p set rps=? where id=? and status='rps' and rps is null").run(B.choice, B.id); tx(() => resolve()); return out(200, {});
    }
    // 참가자 상태 조회
    const me = db.prepare('select id,name,dept,ts,status,rps,cls from p where id=?').get(url.searchParams.get('id') || '') || null;
    const peers = me?.status === 'rps' ? db.prepare("select count(*) c, sum(rps is not null) s from p where status='rps' and dept=? and ts/?=?/?").get(me.dept, BUCKET, me.ts, BUCKET) : null;
    const result = assigned ? db.prepare("select name,dept,cls from p where cls is not null order by cls, (select ord from dept where name=p.dept)").all() : null;
    out(200, { state, assigned, depts, total, cap, me, peers, result });
  } catch (e) { console.error(e); send(res, 500, { error: '서버 오류: ' + e.message }); }
}).listen(PORT, () => console.log('수강신청 서버 실행: http://localhost:' + PORT));
