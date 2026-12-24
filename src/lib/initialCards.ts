import type { PlayerCard, PlayerLite } from "./cardTypes";
import { fieldOvr, hasStats } from "./cardMath";

type Six = [number, number, number, number, number, number];

/**
 * 초기 능력치 표 (이름 기준). 표에 없는 선수는 비워 두고 관리자가 입력한다.
 *  - 필드: [PAC, SHO, PAS, DRI, DEF, PHY] — OVR 은 자동 계산
 *  - GK:   [DIV, HAN, KIC, REF, SPD, POS] + ovr 직접 입력
 */
const INITIAL_FIELD: Record<string, Six> = {
  강민성: [93, 89, 85, 93, 95, 91],
};
const INITIAL_GK: Record<string, { stats: Six; ovr: number }> = {};

/** 카드 능력치가 아직 없는 활성 선수 중 표에 있는 선수의 카드만 만든다 (입력된 값은 덮어쓰지 않음) */
export function missingInitialCards(players: PlayerLite[], cards: Record<string, PlayerCard>): Record<string, PlayerCard> {
  const out: Record<string, PlayerCard> = {};
  for (const p of players) {
    if (p.active === false || hasStats(cards[p.id], p.pos)) continue;
    const base = { styleOverride: null, ...cards[p.id], playerId: p.id };
    if (p.pos === "GK" && INITIAL_GK[p.name]) {
      const { stats: [div, han, kic, ref, spd, pos], ovr } = INITIAL_GK[p.name];
      out[p.id] = { ...base, kind: "gk", gk: { div, han, kic, ref, spd, pos }, ovr };
    } else if (p.pos !== "GK" && INITIAL_FIELD[p.name]) {
      const [pac, sho, pas, dri, def, phy] = INITIAL_FIELD[p.name];
      const field = { pac, sho, pas, dri, def, phy };
      out[p.id] = { ...base, kind: "field", field, ovr: fieldOvr(field) };
    }
  }
  return out;
}
