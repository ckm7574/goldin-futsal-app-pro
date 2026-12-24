import type { LabuConfig, PlayerCard, PlayerLite, PlayStyle } from "./cardTypes";
import { hasStats, inputOvr, statKeysOf, styleOf, tierOf, type Tier } from "./cardMath";
import { faceUrlOf } from "./defaultFaces";
import { isLabuOn } from "./labu/engine";
import type { PlayerLabuTimeline } from "./labu/types";

export type LiveCard = {
  playerId: string;
  name: string;
  kind: "field" | "gk";
  stats: Record<string, number>; // 라이브 능력치
  ovr: number;                   // 라이브 OVR
  tier: Tier;
  labu: number | null;           // 그 주 라부. 라부가 꺼져 있으면 null
  style: PlayStyle | null;
  faceUrl?: string;
};

/**
 * 라이브 능력치 = 입력값 + 영구 상승분 + 그 주 라부.
 * 카드 · 카드 색 · 팀 구성 · 선수 정보가 모두 이 함수 하나를 쓴다. 능력치 미입력이면 null
 */
export function makeGetLiveCard(
  players: PlayerLite[], cards: Record<string, PlayerCard>,
  labuConfig: LabuConfig, labu: Record<string, PlayerLabuTimeline>,
) {
  const on = isLabuOn(labuConfig);
  return (playerId: string): LiveCard | null => {
    const p = players.find(x => x.id === playerId);
    const card = cards[playerId];
    if (!p || !hasStats(card, p.pos)) return null;
    const t = labu[playerId];
    const add = on && t ? t.permanent + t.labu : 0;
    const raw = (p.pos === "GK" ? card.gk : card.field) as Record<string, number>;
    const ovr = inputOvr(card, p.pos) + add;
    return {
      playerId, name: p.name, kind: p.pos === "GK" ? "gk" : "field",
      stats: Object.fromEntries(statKeysOf(p.pos).map(k => [k, raw[k] + add])),
      ovr, tier: tierOf(ovr), labu: on ? t?.labu ?? 0 : null,
      style: styleOf(card), faceUrl: faceUrlOf(playerId, card),
    };
  };
}
export type GetLiveCard = ReturnType<typeof makeGetLiveCard>;
