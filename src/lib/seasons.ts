import type { Season } from "./cardTypes";

export const UNASSIGNED_SEASON = "미지정";

/** 날짜가 속한 시즌 id. 어느 시즌에도 없으면 "미지정" */
export function seasonIdFromISO(iso: string, seasons: Season[]): string {
  const d = String(iso).slice(0, 10);
  return seasons.find(s => s.start <= d && d <= s.end)?.id ?? UNASSIGNED_SEASON;
}

/** 최신 시즌이 위로 */
export const sortSeasonsDesc = (seasons: Season[]) => [...seasons].sort((a, b) => b.start.localeCompare(a.start));

/** 오늘이 속한 시즌. 시즌 사이 빈 기간이면 가장 최근에 시작한 시즌 */
export function defaultSeasonId(todayISO: string, seasons: Season[]): string {
  const cur = seasonIdFromISO(todayISO, seasons);
  if (cur !== UNASSIGNED_SEASON) return cur;
  const desc = sortSeasonsDesc(seasons);
  return (desc.find(s => s.start <= todayISO) ?? desc[desc.length - 1])?.id ?? UNASSIGNED_SEASON;
}

/**
 * 시즌 목록이 아직 저장된 적 없을 때의 기본값.
 * 예전 하드코딩 규칙(6월 이하 = 상반기, 2026년만 6/13 까지 상반기)과 같은 이름·같은 구분.
 */
export function buildDefaultSeasons(sessionDates: string[]): Season[] {
  const years = sessionDates.map(d => Number(String(d).slice(0, 4))).filter(y => Number.isFinite(y) && y >= 2000);
  const from = Math.min(2025, ...years);
  const mk = (id: string, start: string, end: string): Season => ({ id, name: id, start, end });
  const out: Season[] = [];
  for (let y = from; y <= 2025; y++) {
    out.push(mk(`${y}-1`, `${y}-01-01`, `${y}-06-30`), mk(`${y}-2`, `${y}-07-01`, `${y}-12-31`));
  }
  out.push(
    mk("2026-1", "2026-01-01", "2026-06-13"),
    mk("2026-2", "2026-06-14", "2026-12-13"),
    mk("2027-1", "2026-12-20", "2027-06-13"),
  );
  return out;
}

const isISODate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(v).getTime());

/** 추가/수정 검사. 문제 없으면 null, 있으면 안내 문구 */
export function validateSeason(next: Season, seasons: Season[]): string | null {
  if (!next.name.trim()) return "시즌 이름을 입력하세요.";
  if (!isISODate(next.start) || !isISODate(next.end)) return "시작일과 종료일을 입력하세요.";
  if (next.start > next.end) return "시작일은 종료일보다 늦을 수 없습니다.";
  const others = seasons.filter(s => s.id !== next.id);
  if (others.some(s => s.name === next.name.trim())) return "같은 이름의 시즌이 있습니다.";
  const hit = others.find(s => next.start <= s.end && s.start <= next.end);
  return hit ? `'${hit.name}' 시즌(${hit.start} ~ ${hit.end})과 기간이 겹칩니다.` : null;
}
