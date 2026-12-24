/* 선수 카드 · 시즌 · 라부 저장 구조 (futsal_state payload 에 함께 저장) */

export type FieldStats = { pac: number; sho: number; pas: number; dri: number; def: number; phy: number };
export type GKStats = { div: number; han: number; kic: number; ref: number; spd: number; pos: number };
export type PlayStyle = "공격형" | "밸런스형" | "수비형";
export type CardKind = "field" | "gk";

export type PlayerCard = {
  playerId: string;
  kind: CardKind;                    // 선수의 pos("필드"/"GK")를 따른다
  field?: FieldStats;
  gk?: GKStats;
  ovr: number;                       // 필드는 자동 계산, GK는 직접 입력
  faceUrl?: string;                  // 카드용 얼굴(투명 PNG, 663×1024)
  styleOverride?: PlayStyle | null;  // 없으면 자동 판정
};

export type Season = { id: string; name: string; start: string; end: string }; // ISO 날짜(양끝 포함)

export type SkillLevel = "하" | "중하" | "중" | "중상" | "상";
export type GKFieldProfile = { level: SkillLevel; style: PlayStyle };

/** id 는 RULES 레지스트리의 규칙 id */
export type LabuRuleVersion = { id: string; effectiveFrom: string; note?: string };
export type LabuConfig = { enabled: boolean; startDate: string | null; versions: LabuRuleVersion[] };

export type PlayerPos = "필드" | "GK";
export type PlayerLite = { id: string; name: string; active: boolean; pos: PlayerPos; photo?: string | null };

export const PLAY_STYLES: PlayStyle[] = ["공격형", "밸런스형", "수비형"];
export const SKILL_LEVELS: SkillLevel[] = ["하", "중하", "중", "중상", "상"];
export const FIELD_KEYS = ["pac", "sho", "pas", "dri", "def", "phy"] as const;
export const GK_KEYS = ["div", "han", "kic", "ref", "spd", "pos"] as const;
