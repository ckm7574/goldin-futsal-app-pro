import type { LabuRule } from "../types";

/** 아무 변화도 주지 않는 기본 규칙 */
export const noneRule: LabuRule = {
  id: "none",
  computeDay: () => ({ total: 0, parts: [], cumulativeAdd: 0 }),
  permanentStep: 4,
  carryOver: true,
};
