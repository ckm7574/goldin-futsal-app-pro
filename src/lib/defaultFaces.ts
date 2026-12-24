import type { PlayerCard } from "./cardTypes";

/** 앱에 들어 있는 기본 얼굴: public/faces/<선수 id>.webp (663×1024, 투명 배경) */
const DEFAULT_FACE_IDS = new Set([
  "1cg826d", "1jrzpf0", "1ognswq", "3g45e0h", "4w97i9k",
  "524q0gc", "5cp7ao6", "6gr6wl1", "6qu4qaw", "92r51i6",
  "chpehrd", "czzrchz", "doqkesm", "fi5jqoo", "ig8cu8u",
  "k9e3bcc", "kws7i2o", "mmmp4tp", "nauh7ej", "nb5bxh9",
  "r40qoxp", "t6iu5u3", "xnak5yy", "yda6dij", "zbn4jzs",
]);

/** 관리자가 올린 얼굴이 있으면 그것을, 없으면 기본 얼굴을 쓴다 */
export const faceUrlOf = (playerId: string, card?: PlayerCard): string | undefined =>
  card?.faceUrl || (DEFAULT_FACE_IDS.has(playerId) ? `/faces/${playerId}.webp` : undefined);
