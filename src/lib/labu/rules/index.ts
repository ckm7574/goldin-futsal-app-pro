import type { LabuRule } from "../types";
import { noneRule } from "./none";

/** 라부 규칙 레지스트리. 새 규칙은 이 폴더에 파일을 추가하고 아래 목록에 넣으면 끝 */
const ALL: LabuRule[] = [noneRule];

export const RULES: Record<string, LabuRule> = Object.fromEntries(ALL.map(r => [r.id, r]));
