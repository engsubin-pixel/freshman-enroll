# 2027학년도 신입생 수강신청 프로그램
실행: Node.js 22.13+ 에서 `ADMIN_PASSWORD=원하는비번 node server.js` → http://localhost:3000 (관리자: /#admin)
환경변수: ADMIN_PASSWORD(필수 변경), PORT(3000), DB_PATH(./data.db), TIE_WINDOW_MS(1000, '같은 시각' 판정 구간)
배포: Render/Railway/Fly.io 등에서 Node 서버로 배포하고 DB_PATH를 영구 디스크(Volume) 경로로 지정. 서버는 반드시 1개 인스턴스로 실행.
구조: server.js(API+SQLite: dept/p/kv 테이블, 동기 트랜잭션으로 선착순·정원 직렬화) / index.html(참가자+관리자 화면, 1.5초 폴링)
