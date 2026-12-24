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
  문동혁: [96, 92, 86, 98, 89, 72],
  김규연: [94, 86, 84, 91, 83, 90],
  한형진: [81, 80, 86, 87, 92, 94],
  최광민: [80, 90, 86, 80, 81, 84],
  이세형: [73, 73, 88, 87, 95, 81],
  장지영: [88, 73, 84, 89, 81, 78],
  성은호: [65, 78, 89, 91, 82, 80],
  최건준: [69, 70, 87, 87, 84, 74],
  윤호석: [83, 74, 73, 77, 72, 76],
  최우현: [88, 72, 68, 77, 72, 74],
  주경범: [87, 57, 63, 66, 86, 83],
  양경훈: [78, 51, 53, 64, 76, 84],
  박지호: [62, 58, 64, 59, 67, 66],
  권민준: [67, 54, 60, 59, 62, 61],
  배호성: [58, 60, 56, 52, 66, 71],
  정민창: [52, 46, 71, 60, 69, 65],
  이창주: [53, 64, 65, 59, 57, 60],
  강종혁: [41, 48, 59, 64, 70, 65],
  정제윈: [62, 57, 56, 52, 55, 68],
  최준혁: [59, 52, 42, 47, 43, 52],
  이호준: [50, 36, 34, 30, 53, 77],
};
const INITIAL_GK: Record<string, { stats: Six; ovr: number }> = {
  이용범: { stats: [94, 90, 71, 89, 78, 93], ovr: 87 },
  김한진: { stats: [78, 83, 84, 85, 83, 87], ovr: 84 },
  최준형: { stats: [79, 78, 72, 80, 82, 85], ovr: 80 },
};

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
