import type { PlayerLite, PlayerPos } from "./cardTypes";

/* 선수 분석 계산. 저장하지 않고 경기 기록에서 매번 다시 계산한다(순수 함수). */

type AnalysisMatch = { home: string; away: string; hg: number; ag: number; gkHome?: string | null; gkAway?: string | null };
export type AnalysisSession = { rosters: Record<string, string[]>; matches: AnalysisMatch[] };
type ScoreRow = {
  goals?: number; assists?: number; cleansheets?: number;
  def?: number; teamBonus?: number; gkAwardPoint?: number; total?: number;
};

export type AnalysisInput<S extends AnalysisSession> = {
  entries: [string, S][];                                  // 기간 필터를 적용한 날짜별 기록
  playerId: string;
  players: PlayerLite[];
  scoresOf: (session: S, date: string) => Record<string, ScoreRow>; // 앱의 calcScores
  posOf: (pid: string, session: S) => PlayerPos;           // 그날 포지션
};

export type WinRecord = { games: number; w: number; d: number; l: number; rate: number | null }; // rate = 0~100, 무승부는 0.5승
export type Rank = { rank: number; of: number };
export type DayPoint = { date: string; total: number; goals: number; assists: number };
export type RadarItem = { stat: string; mine: number; club: number; value: number }; // value = 클럽 평균을 100으로 본 값
export type Mate = WinRecord & { id: string; name: string };

export type PlayerAnalysis = {
  days: number;
  average: number;
  record: WinRecord;
  totalRank: Rank;
  averageRank: Rank | null;                                // 참여 3회 미만이면 null
  field: { games: number; goals: number; assists: number; points: number } | null; // 경기당
  gk: { games: number; cleanSheetRate: number | null; conceded: number | null; awards: number } | null;
  form: { recent: DayPoint[]; recentAverage: number; diff: number };
  series: DayPoint[];
  radar: RadarItem[] | null;                               // 비교할 선수(참여 3회 이상)가 없으면 null
  bestMates: Mate[];
  frequentMates: Mate[];
  records: {
    bestScore: { value: number; date: string };
    bestGoals: { value: number; date: string } | null;     // 골이 없으면 null
    streak: { value: number; from: string; to: string };
  };
};

export const MIN_DAYS = 3;        // 평균 순위·클럽 평균에 넣는 최소 참여 회차
export const MIN_MATE_GAMES = 6;  // 동료 비교에 넣는 최소 경기 수
const RECENT = 5;

const n = (v: unknown) => Number(v) || 0;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

type Tally = { w: number; d: number; l: number };
const newTally = (): Tally => ({ w: 0, d: 0, l: 0 });
const addResult = (t: Tally, diff: number) => { if (diff > 0) t.w++; else if (diff < 0) t.l++; else t.d++; };
const toRecord = (t: Tally): WinRecord => {
  const games = t.w + t.d + t.l;
  return { ...t, games, rate: games ? ((t.w + t.d * 0.5) / games) * 100 : null };
};

/** 값이 큰 순서의 등수. 같은 값이면 같은 등수 */
const rankOf = (mine: number, all: number[]): Rank => ({ rank: 1 + all.filter(v => v > mine).length, of: all.length });

/** 그날 소속 팀과 진영 고정 GK 여부. 명단에 없으면 null */
function placeOf<S extends AnalysisSession>(pid: string, s: S, posOf: AnalysisInput<S>["posOf"]) {
  const teams = Object.keys(s.rosters).filter(t => (s.rosters[t] ?? []).includes(pid));
  if (!teams.length) return null;
  const isGK = posOf(pid, s) === "GK";
  const fixed = isGK && (teams.length > 1 || s.rosters[teams[0]].filter(id => posOf(id, s) === "GK").length > 1);
  return { team: teams[0], isGK, fixed };
}

/** 이 기간에 참여 기록이 없으면 null */
export function analyzePlayer<S extends AnalysisSession>(input: AnalysisInput<S>): PlayerAnalysis | null {
  const { playerId, players, scoresOf, posOf } = input;
  const me = players.find(p => p.id === playerId);
  if (!me) return null;
  const isMe = (gk?: string | null) => gk === me.id || gk === me.name; // 예전 기록은 이름으로 저장된 경우가 있음

  const played = input.entries
    .filter(([, s]) => Array.isArray(s.matches) && s.matches.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  // 전체 선수 누적 (순위·클럽 평균용)
  type Sum = { days: number; gkDays: number; total: number; goals: number; assists: number; def: number; teamBonus: number; gkCS: number };
  const sums: Record<string, Sum> = {};

  const series: DayPoint[] = [];
  const mine = newTally();
  const field = { games: 0, goals: 0, assists: 0 };
  const gk = { games: 0, cs: 0, conceded: 0, awards: 0 };
  const mates: Record<string, Tally> = {};
  let run: string[] = [], longest: string[] = [];

  for (const [date, s] of played) {
    const scores = scoresOf(s, date);
    const present = new Set(Object.values(s.rosters).flatMap(r => r ?? []));
    for (const pid of new Set([...Object.keys(scores), ...present])) {
      const v = scores[pid] ?? {};
      const t = (sums[pid] ??= { days: 0, gkDays: 0, total: 0, goals: 0, assists: 0, def: 0, teamBonus: 0, gkCS: 0 });
      t.total += n(v.total); t.goals += n(v.goals); t.assists += n(v.assists);
      t.def += n(v.def); t.teamBonus += n(v.teamBonus);
      if (!present.has(pid)) continue;
      t.days++;
      if (posOf(pid, s) === "GK") { t.gkDays++; t.gkCS += n(v.cleansheets); }
    }

    const place = placeOf(playerId, s, posOf);
    if (!place) { run = []; continue; }
    run = [...run, date];
    if (run.length > longest.length) longest = run;

    const score = scores[playerId] ?? {};
    series.push({ date, total: n(score.total), goals: n(score.goals), assists: n(score.assists) });

    const today = newTally();
    for (const m of s.matches) {
      const home = place.fixed ? isMe(m.gkHome) : m.home === place.team;
      const away = !home && (place.fixed ? isMe(m.gkAway) : m.away === place.team);
      if (!home && !away) continue;
      const [ours, theirs] = home ? [n(m.hg), n(m.ag)] : [n(m.ag), n(m.hg)];
      addResult(mine, ours - theirs);
      addResult(today, ours - theirs);
      if (place.isGK && isMe(home ? m.gkHome : m.gkAway)) {
        gk.games++;
        gk.conceded += theirs;
        if (theirs === 0) gk.cs++;
      }
    }
    if (place.isGK) {
      if (n(score.gkAwardPoint) > 0) gk.awards++;
    } else {
      field.games += today.w + today.d + today.l;
      field.goals += n(score.goals);
      field.assists += n(score.assists);
    }

    // 진영 고정 GK는 팀이 정해져 있지 않아 동료 계산에서 뺀다 (본인이든 동료든)
    if (!place.fixed) for (const pid of new Set(s.rosters[place.team])) {
      if (pid === playerId || placeOf(pid, s, posOf)?.fixed) continue;
      const t = (mates[pid] ??= newTally());
      t.w += today.w; t.d += today.d; t.l += today.l;
    }
  }
  if (!series.length) return null;

  const my = sums[playerId];
  const days = series.length;
  const average = my.total / days;
  const regulars = Object.entries(sums).filter(([, t]) => t.days >= MIN_DAYS);

  const recent = series.slice(-RECENT);
  const recentAverage = mean(recent.map(d => d.total));

  const mateList: Mate[] = Object.entries(mates).flatMap(([id, t]) => {
    const p = players.find(x => x.id === id);
    const r = toRecord(t);
    return p && r.games >= MIN_MATE_GAMES ? [{ id, name: p.name, ...r }] : [];
  });
  const byName = (a: Mate, b: Mate) => a.name.localeCompare(b.name, "ko-KR");

  const radarItem = (stat: string, perDay: (t: Sum) => number, group = regulars.map(([, t]) => t)): RadarItem => {
    const mineAvg = perDay(my), club = group.length ? mean(group.map(perDay)) : 0;
    return { stat, mine: mineAvg, club, value: club > 0 ? (mineAvg / club) * 100 : 0 };
  };
  const radar = regulars.length === 0 ? null : [
    radarItem("골", t => t.goals / t.days),
    radarItem("도움", t => t.assists / t.days),
    radarItem("수비상", t => t.def / t.days),
    radarItem("팀보너스", t => t.teamBonus / t.days),
    // 클린시트는 GK끼리, GK로 뛴 날만으로 비교
    ...(me.pos === "GK" ? [radarItem("클린시트", t => (t.gkDays ? t.gkCS / t.gkDays : 0),
      regulars.filter(([id, t]) => t.gkDays > 0 && players.find(p => p.id === id)?.pos === "GK").map(([, t]) => t))] : []),
  ];

  const top = <K extends "total" | "goals">(k: K) => series.reduce((a, b) => (b[k] > a[k] ? b : a)); // 같으면 먼저 세운 날
  const bestScore = top("total"), bestGoals = top("goals");

  return {
    days, average,
    record: toRecord(mine),
    totalRank: rankOf(my.total, Object.values(sums).map(t => t.total)),
    averageRank: days >= MIN_DAYS ? rankOf(average, regulars.map(([, t]) => t.total / t.days)) : null,
    // GK도 필드로 뛴 날이 있으면 그날 기록만 필드 지표로 보여 준다
    field: field.games ? {
      games: field.games, goals: field.goals / field.games, assists: field.assists / field.games,
      points: (field.goals + field.assists) / field.games,
    } : null,
    gk: me.pos === "GK" ? {
      games: gk.games, awards: gk.awards,
      cleanSheetRate: gk.games ? (gk.cs / gk.games) * 100 : null,
      conceded: gk.games ? gk.conceded / gk.games : null,
    } : null,
    form: { recent, recentAverage, diff: recentAverage - average },
    series, radar,
    bestMates: [...mateList].sort((a, b) => b.rate! - a.rate! || b.games - a.games || byName(a, b)).slice(0, 3),
    frequentMates: [...mateList].sort((a, b) => b.games - a.games || b.rate! - a.rate! || byName(a, b)).slice(0, 3),
    records: {
      bestScore: { value: bestScore.total, date: bestScore.date },
      bestGoals: bestGoals.goals > 0 ? { value: bestGoals.goals, date: bestGoals.date } : null,
      streak: { value: longest.length, from: longest[0], to: longest[longest.length - 1] },
    },
  };
}
