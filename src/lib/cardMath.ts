import {
  FIELD_KEYS, GK_KEYS,
  type FieldStats, type PlayStyle, type PlayerCard, type PlayerLite, type SkillLevel,
} from "./cardTypes";

/** 필드 OVR = 6개 능력치 평균 반올림 */
export const fieldOvr = (s: FieldStats) =>
  Math.round(FIELD_KEYS.reduce((sum, k) => sum + s[k], 0) / FIELD_KEYS.length);

/** 성향 자동 판정: 공격−수비가 +4 이상이면 공격형, −4 이하면 수비형 */
export function autoStyle(s: FieldStats): PlayStyle {
  const diff = (s.pac + s.sho + s.dri) / 3 - (s.def + s.phy) / 2;
  return diff >= 4 ? "공격형" : diff <= -4 ? "수비형" : "밸런스형";
}

/** 관리자가 지정한 성향이 있으면 우선 */
export const styleOf = (card: PlayerCard): PlayStyle | null =>
  card.styleOverride ?? (card.field ? autoStyle(card.field) : null);

/** 선수의 현재 포지션 기준으로 능력치가 모두 입력돼 있는지 */
export function hasStats(card: PlayerCard | undefined, pos: PlayerLite["pos"]): card is PlayerCard {
  if (!card) return false;
  return pos === "GK" ? card.kind === "gk" && !!card.gk : !!card.field;
}

export const inputOvr = (card: PlayerCard, pos: PlayerLite["pos"]) =>
  pos === "GK" ? card.ovr : fieldOvr(card.field!);

export const LEVEL_OVR: Record<SkillLevel, number> = { 하: 55, 중하: 65, 중: 72, 중상: 80, 상: 88 };

/** 용병·필드로 뛰는 GK 의 임시 능력치. 6개 평균은 항상 OVR 과 같다 */
export function makeTempStats(ovr: number, style: PlayStyle): FieldStats {
  const k = style === "공격형" ? 1 : style === "수비형" ? -1 : 0;
  return {
    pac: ovr + 4 * k, sho: ovr + 4 * k, dri: ovr + 4 * k,
    def: ovr - 5 * k, phy: ovr - 5 * k, pas: ovr - 2 * k,
  };
}

export const statKeysOf = (pos: PlayerLite["pos"]): readonly string[] => (pos === "GK" ? GK_KEYS : FIELD_KEYS);

/* ===== 등급 (라이브 OVR 기준) — 등급 구분은 여기 한 곳에만 둔다 ===== */
export type Tier = "iron" | "bronze" | "silver" | "sapphire" | "gold" | "purple" | "rainbow";
export const TIERS: { tier: Tier; min: number; label: string }[] = [
  { tier: "rainbow", min: 100, label: "무지개" },
  { tier: "purple", min: 90, label: "보라" },
  { tier: "gold", min: 80, label: "골드" },
  { tier: "sapphire", min: 70, label: "사파이어" },
  { tier: "silver", min: 60, label: "실버" },
  { tier: "bronze", min: 50, label: "브론즈" },
  { tier: "iron", min: -Infinity, label: "아이언" },
];
export const tierOf = (ovr: number): Tier => TIERS.find(t => ovr >= t.min)?.tier ?? "iron";
