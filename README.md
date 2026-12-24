# 골딘 풋살 리그 · 기록/집계 (Supabase 실시간 버전)

- React + Vite + TypeScript
- 실시간 공유: Supabase (Postgres + Realtime)
- 관리자 PIN / 보기 전용 링크
- 경기별 G/A/CS 입력, GK 자동 CS, 수비상(+2), 팀 보너스(4/2/1)
- 오늘의 개인 순위 + 누적 순위(평균)

## 로컬 실행
```bash
npm i
npm run dev
```

## Vercel 배포 설정
- Build Command: `npm run build`
- Output Directory: `dist`
- Node: 26.x

### 환경 변수
- `VITE_SUPABASE_URL` = Supabase Project URL
- `VITE_SUPABASE_ANON_KEY` = Supabase anon public key

## Supabase 초기 SQL
```sql
create table if not exists public.futsal_state (
  id int primary key,
  payload jsonb
);
insert into public.futsal_state (id, payload) values (1, '{}'::jsonb)
on conflict (id) do nothing;

alter table public.futsal_state enable row level security;
create policy if not exists "allow anon read" on public.futsal_state for select to anon using (true);
create policy if not exists "allow anon insert" on public.futsal_state for insert to anon with check (id = 1);
create policy if not exists "allow anon update" on public.futsal_state for update to anon using (id = 1);

alter publication supabase_realtime add table public.futsal_state;
```

## 데이터 보호 (필수 1회 설정)
기록이 기본값으로 덮어써지는 사고를 막기 위해, Supabase 대시보드 → SQL Editor에서
`supabase/protect_futsal_state.sql`을 한 번 실행하세요.
- 모든 변경 직전 값을 `futsal_state_history`에 자동 백업 (최근 500개)
- 경기 기록/선수가 대량으로 사라지는 저장은 DB가 거부
- 앱도 서버에서 불러오기에 성공하기 전에는 절대 저장하지 않습니다

## 관리자 PIN / 한 번에 한 명만 관리자 (필수 1회 설정)
`supabase/admin_lock_and_pin.sql` 의 `'여기에_새_PIN'` 을 새 PIN 으로 바꾼 뒤 SQL Editor 에서 실행하세요.
- PIN 은 서버에 bcrypt 해시로만 저장되며 앱 코드에는 없습니다
- 한 명이 잠금 해제하면, 다른 사람은 그 관리자가 [잠금]을 누르거나 2분간 동작이 없을 때까지 대기
- PIN 을 맞게 입력하면 확인창 후 권한을 가져올 수 있고, 기존 관리자는 즉시 보기 전용으로 전환
- 데이터 저장은 관리자 토큰을 가진 사람만 가능 (`futsal_save` 함수)
- PIN 변경 / 관리자 강제 해제 방법은 SQL 파일 하단 참고

## 선수 사진 (Supabase 파일 저장소)
`supabase/player_photos_storage.sql` 을 SQL Editor 에서 1회 실행하세요.
- 사진은 `player-photos` 저장소에 보관하고, 기록 데이터에는 사진 주소만 저장 (저장 속도 개선)
- 사진 올리기/지우기는 현재 관리자만 가능 (서버가 발급한 5분짜리 1회용 허가 필요)
- 기존 base64 사진 이전: `scripts/migrate_photos_to_storage.py` (실행 방법은 파일 상단 참고)

## 선수 카드
- 배경: `public/cards/` 에 투명 PNG 7장(663×1024)을 넣습니다 — `iron, bronze, silver, sapphire, gold, purple, rainbow`. 파일이 없으면 등급 색의 임시 배경이 나옵니다
- 글자 위치/크기/색: `src/components/PlayerCard.tsx` 의 `CARD_LAYOUT`
- 초기 능력치 표: `src/lib/initialCards.ts`
- 라부 규칙: `src/lib/labu/rules/` 에 파일을 추가하고 `index.ts` 목록에 등록
