import { FIELD_KEYS, type FieldStats, type PlayStyle } from "./cardTypes";

/** 팀 구성에 쓰는 한 사람 (정식 선수 또는 용병) */
export type Unit = {
  id: string;
  name: string;
  ovr: number;
  role: "field" | "gk";      // gk = 팀별 배정된 골키퍼
  stats?: FieldStats;        // role 이 field 일 때
  style?: PlayStyle | null;
  merc: boolean;             // 용병: 저장하지 않음
};

export type GkMode = "fixed" | "perTeam" | "field";

/** GK 방식 선택지: 고를 수 없으면 이유, 가능하면 null. regularGk = 용병을 뺀 정식 GK 수 */
export function gkModeBlocked(mode: GkMode, teams: number, gkCount: number, regularGk: number): string | null {
  if (mode === "fixed") return regularGk >= 2 ? null : "정식 GK 2명이 필요합니다";
  if (mode === "perTeam") {
    if (teams === 4) return "4팀에서는 고를 수 없습니다";
    return gkCount >= teams ? null : `GK ${teams}명이 필요합니다`;
  }
  return null;
}
export function recommendGkMode(teams: number, gkCount: number, regularGk: number): GkMode {
  return (["perTeam", "fixed"] as const).find(m => !gkModeBlocked(m, teams, gkCount, regularGk)) ?? "field";
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
/** 평균에서 벗어난 정도 (표준편차) */
const spread = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))); };

export type TeamSummary = {
  size: number; ovr: number; stats: Record<keyof FieldStats, number>;
  attack: number; balance: number; defense: number; gkOvr: number | null;
};
export function summarize(team: Unit[]): TeamSummary {
  const field = team.filter(u => u.role === "field");
  const gks = team.filter(u => u.role === "gk");
  const count = (s: PlayStyle) => field.filter(u => u.style === s).length;
  return {
    size: team.length,
    ovr: mean(team.map(u => u.ovr)),
    stats: Object.fromEntries(FIELD_KEYS.map(k => [k, mean(field.map(u => u.stats?.[k] ?? u.ovr))])) as TeamSummary["stats"],
    attack: count("공격형"), balance: count("밸런스형"), defense: count("수비형"),
    gkOvr: gks.length ? mean(gks.map(u => u.ovr)) : null,
  };
}

/* 비용 가중치 — 팀 평균 OVR 이 가장 크다 */
const WEIGHT = { ovr: 10, stat: 1, style: 1.5, bigTeam: 4 };

/** 낮을수록 균형이 좋다 */
export function teamCost(teams: Unit[][]): number {
  const s = teams.map(summarize);
  // GK 가 약한 팀은 그만큼 필드 평균이 높아도 되므로, 능력치 비교에서 보정분을 뺀다
  const gkMean = mean(s.flatMap(t => (t.gkOvr == null ? [] : [t.gkOvr])));
  const allowance = s.map(t => (t.gkOvr == null || t.size < 2 ? 0 : (gkMean - t.gkOvr) / (t.size - 1)));

  let cost = WEIGHT.ovr * spread(s.map(t => t.ovr));
  for (const k of FIELD_KEYS) cost += WEIGHT.stat * spread(s.map((t, i) => t.stats[k] - allowance[i]));
  cost += WEIGHT.style * (spread(s.map(t => t.attack)) + spread(s.map(t => t.defense)));
  // 인원이 많은 팀이 평균까지 높으면 벌점
  for (const a of s) for (const b of s) if (a.size > b.size) cost += WEIGHT.bigTeam * Math.max(0, a.ovr - b.ovr);
  return cost;
}

/** 두 팀 사이 1:1 교환(같은 역할끼리)을 비용이 줄어드는 동안 반복 */
function improve(start: Unit[][]): { teams: Unit[][]; cost: number } {
  const teams = start.map(t => [...t]);
  let cost = teamCost(teams);
  for (let changed = true; changed;) {
    changed = false;
    for (let a = 0; a < teams.length; a++) for (let b = a + 1; b < teams.length; b++)
      for (let i = 0; i < teams[a].length; i++) for (let j = 0; j < teams[b].length; j++) {
        const x = teams[a][i], y = teams[b][j];
        if (x.role !== y.role) continue;
        teams[a][i] = y; teams[b][j] = x;
        const next = teamCost(teams);
        if (next < cost - 1e-9) { cost = next; changed = true; }
        else { teams[a][i] = x; teams[b][j] = y; }
      }
  }
  return { teams, cost };
}

/** 순서대로 왕복(스네이크) 배정. 팀 인원 차이는 최대 1명 */
function snake(units: Unit[], teamCount: number): Unit[][] {
  const teams: Unit[][] = Array.from({ length: teamCount }, () => []);
  units.forEach((u, i) => {
    const r = Math.floor(i / teamCount), c = i % teamCount;
    teams[r % 2 ? teamCount - 1 - c : c].push(u);
  });
  return teams;
}
const deal = (field: Unit[], gks: Unit[], n: number) => {
  const teams = snake(field, n);
  gks.forEach((g, i) => teams[n - 1 - (i % n)].push(g)); // gks 는 팀 수와 같거나 비어 있다
  return teams;
};
const shuffle = <T,>(xs: T[]) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
/** 팀 색과 상관없이 같은 조합인지 비교 */
const signature = (teams: Unit[][]) => teams.map(t => t.map(u => u.id).sort().join(",")).sort().join("|");

/** 자동 구성: OVR 내림차순 스네이크 → 교환 개선 */
export function buildTeams(field: Unit[], gks: Unit[], teamCount: number): Unit[][] {
  const desc = (a: Unit, b: Unit) => b.ovr - a.ovr;
  return improve(deal([...field].sort(desc), [...gks].sort(desc), teamCount)).teams;
}

/** 다시 섞기: 무작위 시작 여러 번 → 비용이 낮은 서로 다른 10개 중 하나 (지금과 같은 조합은 제외) */
export function reshuffleTeams(field: Unit[], gks: Unit[], teamCount: number, current: Unit[][], runs = 200): Unit[][] {
  const found = new Map<string, { teams: Unit[][]; cost: number }>();
  for (let i = 0; i < runs; i++) {
    const r = improve(deal(shuffle(field), shuffle(gks), teamCount));
    found.set(signature(r.teams), r);
  }
  found.delete(signature(current));
  const best = [...found.values()].sort((a, b) => a.cost - b.cost).slice(0, 10);
  return best.length ? best[Math.floor(Math.random() * best.length)].teams : current;
}
