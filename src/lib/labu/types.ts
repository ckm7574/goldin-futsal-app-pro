export type GameResult = "W" | "D" | "L";

export type SessionResult = {
  date: string; team: string | null; isGK: boolean;
  score: number;                     // 그날 총점(calcScores 결과 그대로)
  games: { result: GameResult }[];   // 이 선수 기준 경기별 결과(진영 고정 GK는 본인이 골문을 지킨 경기만)
};

export type LabuDayInput = {
  date: string; playerId: string;
  history: SessionResult[];   // 이 선수의 해당 날짜까지 출전 기록(날짜순, 당일과 startDate 이전 포함)
  baseOvr: number;            // 입력 OVR + 지금까지의 영구 상승분
  tier: string;               // baseOvr 기준 등급 (cardMath 의 Tier: "iron" ~ "rainbow")
};

export type LabuDayResult = {
  total: number;                              // 카드에 표시할 그 주 라부(6개 능력치와 OVR에 똑같이 더함)
  parts: { label: string; value: number }[];  // 상세 표시용
  cumulativeAdd: number;                      // 누적에 더할 값(total과 다를 수 있음)
};

export type LabuRule = {
  id: string;
  computeDay(input: LabuDayInput): LabuDayResult;
  permanentStep: number;   // 누적이 ±이 값에 닿으면 영구 ±1 (기본 4)
  carryOver: boolean;      // true: 넘친 누적을 다음으로 넘김, false: 0으로 초기화
};

export type LabuDay = {
  date: string;
  absent: boolean;             // 결석: 직전 출전일의 라부 유지
  labu: number;
  parts: { label: string; value: number }[];
  cumulative: number;          // 영구 변화 정리 후 누적
  permanentChange: number;     // 그날 생긴 영구 변화
  ovrAfter: number;            // 그날까지의 기본 OVR (입력 + 영구)
  ruleId: string | null;       // 적용한 규칙 버전
};

export type PlayerLabuTimeline = {
  days: LabuDay[];             // 날짜순, startDate 이후 회차
  labu: number;                // 현재 주간 라부
  cumulative: number;          // 현재 누적
  permanent: number;           // 영구 상승 합계
};
