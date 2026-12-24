import {
  FIELD_KEYS, GK_KEYS, PLAY_STYLES, SKILL_LEVELS,
  type FieldStats, type GKFieldProfile, type GKStats, type LabuConfig, type PlayerCard, type Season,
} from "./cardTypes";
import { missingInitialCards } from "./initialCards";
import { buildDefaultSeasons } from "./seasons";

export type PersistExtras = {
  cards: Record<string, PlayerCard>;
  seasons: Season[];
  gkFieldProfiles: Record<string, GKFieldProfile>;
  labuConfig: LabuConfig;
};

const isObj = (v: any): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

function readStats(raw: any, keys: readonly string[]): Record<string, number> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const k of keys) {
    const n = Number(raw[k]);
    if (raw[k] == null || !Number.isFinite(n)) return undefined;
    out[k] = n;
  }
  return out;
}

/** 새 필드가 없는 예전 데이터도 안전하게: 빠진 값은 모두 기본값 */
export function normalizeExtras(data: any): PersistExtras {
  let cards: Record<string, PlayerCard> = {};
  if (isObj(data?.cards)) {
    for (const [pid, c] of Object.entries<any>(data.cards)) {
      if (!isObj(c)) continue;
      const field = readStats(c.field, FIELD_KEYS) as FieldStats | undefined;
      const gk = readStats(c.gk, GK_KEYS) as GKStats | undefined;
      cards[pid] = {
        playerId: pid,
        kind: c.kind === "gk" ? "gk" : "field",
        ...(field ? { field } : {}),
        ...(gk ? { gk } : {}),
        ovr: Number.isFinite(Number(c.ovr)) ? Number(c.ovr) : 0,
        ...(typeof c.faceUrl === "string" && c.faceUrl ? { faceUrl: c.faceUrl } : {}),
        styleOverride: PLAY_STYLES.includes(c.styleOverride) ? c.styleOverride : null,
      };
    }
  } else if (Array.isArray(data?.players)) {
    // 카드가 한 번도 저장된 적 없을 때만 초기 능력치 표로 채움
    cards = missingInitialCards(data.players, {});
  }

  // 배열이 한 번이라도 저장됐으면 그대로 사용(관리자가 모두 지운 경우 포함). 저장된 적 없을 때만 기본값
  const seasons: Season[] = Array.isArray(data?.seasons)
    ? data.seasons
        .filter((s: any) => isObj(s) && s.id && s.start && s.end)
        .map((s: any) => ({ id: String(s.id), name: String(s.name || s.id), start: String(s.start), end: String(s.end) }))
    : buildDefaultSeasons(Object.keys(isObj(data?.sessionsByDate) ? data.sessionsByDate : {}));

  const gkFieldProfiles: Record<string, GKFieldProfile> = {};
  if (isObj(data?.gkFieldProfiles)) {
    for (const [pid, v] of Object.entries<any>(data.gkFieldProfiles)) {
      gkFieldProfiles[pid] = {
        level: SKILL_LEVELS.includes(v?.level) ? v.level : "중",
        style: PLAY_STYLES.includes(v?.style) ? v.style : "밸런스형",
      };
    }
  }

  const lc = isObj(data?.labuConfig) ? data.labuConfig : {};
  const labuConfig: LabuConfig = {
    enabled: lc.enabled === true,
    startDate: typeof lc.startDate === "string" && lc.startDate ? lc.startDate : null,
    versions: (Array.isArray(lc.versions) ? lc.versions : [])
      .filter((v: any) => isObj(v) && v.id && v.effectiveFrom)
      .map((v: any) => ({ id: String(v.id), effectiveFrom: String(v.effectiveFrom), ...(v.note ? { note: String(v.note) } : {}) })),
  };

  return { cards, seasons, gkFieldProfiles, labuConfig };
}

/** 키 순서와 상관없는 비교용 문자열 (Postgres jsonb 는 객체 키 순서를 바꿔서 돌려준다) */
export function stableStringify(v: any): string {
  return JSON.stringify(v, (_k, x) =>
    isObj(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x) ?? "";
}
