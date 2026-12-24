import type { LabuConfig, LabuRuleVersion, PlayerCard, PlayerLite, PlayerPos } from "../cardTypes";
import { hasStats, inputOvr, tierOf } from "../cardMath";
import { RULES } from "./rules";
import type { GameResult, LabuRule, PlayerLabuTimeline, SessionResult } from "./types";

type LabuMatch = { home: string; away: string; hg: number; ag: number; gkHome?: string | null; gkAway?: string | null };
export type LabuSession = {
  rosters: Record<string, string[]>;
  matches: LabuMatch[];
  posOverrides?: Record<string, PlayerPos>;
};

export type LabuState<S extends LabuSession = LabuSession> = {
  sessionsByDate: Record<string, S>;
  players: PlayerLite[];
  cards: Record<string, PlayerCard>;
  labuConfig: LabuConfig;
  /** 기존 calcScores 결과에서 선수별 총점을 읽는다 */
  scoresOf: (session: S, date: string) => Record<string, { total?: number }>;
};

export const isLabuOn = (c: LabuConfig) => c.enabled && !!c.startDate;

/** 그 날짜에 해당하는 버전: 적용 시작일이 그 날짜 이하인 것 중 가장 최근 (같은 날이면 나중에 추가한 것) */
export function versionFor(date: string, versions: LabuRuleVersion[]): LabuRuleVersion | null {
  let hit: LabuRuleVersion | null = null;
  for (const v of versions) if (v.effectiveFrom <= date && (!hit || v.effectiveFrom >= hit.effectiveFrom)) hit = v;
  return hit;
}

/** 한 선수의 하루 결과. 명단에 없으면 null */
function sessionResult(date: string, s: LabuSession, p: PlayerLite, posOf: (id: string) => PlayerPos, score: number): SessionResult | null {
  const teams = Object.keys(s.rosters).filter(t => (s.rosters[t] ?? []).includes(p.id));
  if (!teams.length) return null;
  const isGK = posOf(p.id) === "GK";
  // 진영 고정 GK: 여러 팀 명단에 있거나, 팀에 GK가 2명 이상
  const fixed = isGK && (teams.length > 1 || s.rosters[teams[0]].filter(id => posOf(id) === "GK").length > 1);

  const games: { result: GameResult }[] = [];
  for (const m of s.matches) {
    const mine = (gk?: string | null) => gk === p.id || gk === p.name; // 예전 기록은 이름으로 저장된 경우가 있음
    const home = fixed ? mine(m.gkHome) : m.home === teams[0];
    const away = !home && (fixed ? mine(m.gkAway) : m.away === teams[0]);
    if (!home && !away) continue;
    const diff = home ? m.hg - m.ag : m.ag - m.hg;
    games.push({ result: diff > 0 ? "W" : diff < 0 ? "L" : "D" });
  }
  return { date, team: teams.length > 1 && isGK ? null : teams[0], isGK, score, games };
}

/** 저장하지 않고 항상 경기 기록에서 다시 계산한다 */
export function computeLabu<S extends LabuSession>(state: LabuState<S>, rules: Record<string, LabuRule> = RULES): Record<string, PlayerLabuTimeline> {
  const { sessionsByDate, players, cards, labuConfig } = state;
  const out: Record<string, PlayerLabuTimeline> = {};
  for (const p of players) out[p.id] = { days: [], labu: 0, cumulative: 0, permanent: 0 };
  if (!isLabuOn(labuConfig)) return out;

  const startDate = labuConfig.startDate!;
  const rated = players.filter(p => hasStats(cards[p.id], p.pos)); // 능력치가 없으면 등급을 정할 수 없어 제외
  const history: Record<string, SessionResult[]> = {};

  const played = Object.entries(sessionsByDate)
    .filter(([, s]) => Array.isArray(s.matches) && s.matches.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [date, s] of played) {
    const scores = state.scoresOf(s, date);
    const posOf = (id: string): PlayerPos => s.posOverrides?.[id] ?? players.find(p => p.id === id)?.pos ?? "필드";
    const version = versionFor(date, labuConfig.versions);
    const rule = version ? rules[version.id] : undefined;

    for (const p of rated) {
      const res = sessionResult(date, s, p, posOf, Number(scores[p.id]?.total ?? 0));
      if (res) (history[p.id] ??= []).push(res);
      if (date < startDate) continue;

      const t = out[p.id];
      const input = inputOvr(cards[p.id], p.pos);
      if (!res) {
        t.days.push({ date, absent: true, labu: t.labu, parts: [], cumulative: t.cumulative, permanentChange: 0, ovrAfter: input + t.permanent, ruleId: null });
        continue;
      }
      const baseOvr = input + t.permanent;
      const r = rule?.computeDay({ date, playerId: p.id, history: [...history[p.id]], baseOvr, tier: tierOf(baseOvr) })
        ?? { total: 0, parts: [], cumulativeAdd: 0 };

      t.labu = r.total;
      t.cumulative += r.cumulativeAdd;
      let change = 0;
      const step = rule?.permanentStep ?? 0;
      while (step > 0 && Math.abs(t.cumulative) >= step) {
        const sign = Math.sign(t.cumulative);
        change += sign;
        t.cumulative = rule!.carryOver ? t.cumulative - sign * step : 0;
      }
      t.permanent += change;
      t.days.push({
        date, absent: false, labu: r.total, parts: r.parts, cumulative: t.cumulative,
        permanentChange: change, ovrAfter: input + t.permanent, ruleId: rule ? version!.id : null,
      });
    }
  }
  return out;
}
