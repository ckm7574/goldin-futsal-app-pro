import { useId, useState } from "react";
import type { Tier } from "../lib/cardMath";
import type { LiveCard } from "../lib/liveCard";

const W = 663, H = 1024;
/** 얼굴이 보이는 영역. bottom = 이름 띠 윗선 */
const faceClip = (bottom: number) => `M212 30 L625 30 L625 ${bottom} L150 ${bottom} L150 475 L212 475 Z`;
const NUM_FONT = "'Barlow Condensed', 'Noto Sans KR', sans-serif";
const NAME_FONT = "'Noto Sans KR', sans-serif";

/* ===== 등급별 배치 — 좌표 · 글자 크기 · 글자색은 여기 숫자만 고치면 된다 ===== */
type Layout = {
  bg: string;
  text: string;
  faceBottom: number;                                     // 얼굴이 끝나는 y (배경의 이름 띠 윗선)
  ovr: { x: number; y: number; size: number };            // y = 글자 아래선
  gk: { y: number; size: number };                        // OVR 아래 "GK"
  badge: { gap: number; y: number; h: number; size: number }; // OVR 오른쪽 위 (gap = OVR 과의 간격)
  name: { x: number; y: number; size: number };           // y = 글자 세로 가운데
  stats: {
    rows: [number, number, number];                       // 각 줄 세로 가운데
    left: { value: number; label: number };               // value = 숫자 오른쪽 끝, label = 이름 왼쪽 끝
    right: { value: number; label: number };
    valueSize: number; labelSize: number;
    divider: { x: number; y1: number; y2: number };
  };
};
const BASE: Omit<Layout, "bg"> = {
  text: "#1d2026",
  faceBottom: 560,
  ovr: { x: 160, y: 196, size: 114 },
  gk: { y: 259, size: 47 },
  badge: { gap: 8, y: 84, h: 40, size: 32 },
  name: { x: 331.5, y: 608, size: 55 },
  stats: {
    rows: [706, 765, 823],
    left: { value: 176, label: 215 },
    right: { value: 412, label: 451 },
    valueSize: 53, labelSize: 55,
    divider: { x: 331.5, y1: 685, y2: 857 },
  },
};
/** 배경마다 국기 위치가 조금씩 달라 OVR 을 국기 가운데에 맞춘다 */
const ovrAt = (x: number) => ({ ovr: { ...BASE.ovr, x } });
export const CARD_LAYOUT: Record<Tier, Layout> = {
  iron: { ...BASE, ...ovrAt(157), faceBottom: 557, bg: "/cards/iron.png" },
  bronze: { ...BASE, ...ovrAt(152), faceBottom: 565, bg: "/cards/bronze.png" },
  silver: { ...BASE, ...ovrAt(158), bg: "/cards/silver.png" },
  sapphire: { ...BASE, bg: "/cards/sapphire.png" },
  gold: { ...BASE, ...ovrAt(154), faceBottom: 564, bg: "/cards/gold.png", text: "#2B2112" },
  purple: { ...BASE, ...ovrAt(157), faceBottom: 563, bg: "/cards/purple.png" },
  rainbow: { ...BASE, ...ovrAt(156), faceBottom: 563, bg: "/cards/rainbow.png" },
};

/* 배경 PNG 를 못 불러왔을 때만 쓰는 임시 배경 */
const FALLBACK_FILL: Record<Tier, [string, string]> = {
  iron: ["#5b5f68", "#2e3138"], bronze: ["#e0ad7f", "#b5794a"], silver: ["#eef1f5", "#b4bbc6"],
  sapphire: ["#a9d4ff", "#5fa0e6"], gold: ["#f8e09a", "#d9ab45"], purple: ["#dcc2ff", "#a87be8"],
  rainbow: ["#ffd9ec", "#b9e6ff"],
};
const FALLBACK_SHAPE = "M60 40 H603 Q633 40 633 70 V850 Q633 880 605 893 L331.5 1000 L58 893 Q30 880 30 850 V70 Q30 40 60 40 Z";

const FIELD_COLS = [["pac", "sho", "pas"], ["dri", "def", "phy"]];
const GK_COLS = [["div", "han", "kic"], ["ref", "spd", "pos"]];

function badgeOf(labu: number) {
  if (labu > 0) return { text: `▲${labu}`, fill: "#1E9E50" };
  if (labu < 0) return { text: `▼${-labu}`, fill: "#D33A3A" };
  return { text: "±0", fill: "#7B7F88" };
}

/** x·y·width·height 는 다른 SVG 안에 넣을 때만 쓴다. 없으면 부모 너비에 맞춘다(.pcard) */
type Props = { card: LiveCard; className?: string; x?: number; y?: number; width?: number; height?: number };

export default function PlayerCard({ card, className, x, y, width, height }: Props) {
  const id = useId().replace(/:/g, "");
  const L = CARD_LAYOUT[card.tier];
  const [failedBg, setFailedBg] = useState<string | null>(null);
  const noBg = failedBg === L.bg;
  const cols = card.kind === "gk" ? GK_COLS : FIELD_COLS;

  const ovrText = String(card.ovr);
  const ovrRight = L.ovr.x + (ovrText.length * L.ovr.size * 0.47) / 2; // Barlow Condensed 숫자 폭 ≈ 0.47em
  const badge = card.labu == null ? null : badgeOf(card.labu);
  const badgeW = badge ? (badge.text.length - 1) * L.badge.size * 0.5 + L.badge.size + 24 : 0; // 기호(▲▼±)는 폭이 넓다
  const badgeX = ovrRight + L.badge.gap;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} x={x} y={y} width={width} height={height}
      className={`${width == null ? "pcard" : "pcard-sized"} ${className ?? ""}`} role="img"
      aria-label={`${card.name} OVR ${card.ovr}`} data-tier={card.tier}>
      <defs>
        <clipPath id={`${id}f`}><path d={faceClip(L.faceBottom)} /></clipPath>
        {noBg && (
          <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={FALLBACK_FILL[card.tier][0]} />
            <stop offset="1" stopColor={FALLBACK_FILL[card.tier][1]} />
          </linearGradient>
        )}
        {card.tier === "rainbow" && (<>
          <linearGradient id={`${id}h`} x1="0" y1="0" x2="1" y2="0.45">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset=".3" stopColor="#ff5fa8" stopOpacity=".35" />
            <stop offset=".42" stopColor="#ffe45f" stopOpacity=".5" />
            <stop offset=".5" stopColor="#fff" stopOpacity=".85" />
            <stop offset=".58" stopColor="#5fffd2" stopOpacity=".5" />
            <stop offset=".7" stopColor="#6f8bff" stopOpacity=".35" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <mask id={`${id}m`} style={{ maskType: "alpha" }}>
            {noBg ? <path d={FALLBACK_SHAPE} fill="#fff" /> : <image href={L.bg} width={W} height={H} />}
          </mask>
        </>)}
      </defs>

      {noBg
        ? <path d={FALLBACK_SHAPE} fill={`url(#${id}b)`} />
        : <image href={L.bg} width={W} height={H} onError={() => setFailedBg(L.bg)} />}
      {card.faceUrl && <image href={card.faceUrl} width={W} height={H} clipPath={`url(#${id}f)`} />}
      {card.tier === "rainbow" && (
        <g mask={`url(#${id}m)`} style={{ mixBlendMode: "overlay" }}>
          <rect className="pcard-holo" x={-W} y={0} width={W} height={H} fill={`url(#${id}h)`} />
        </g>
      )}

      <g fill={L.text} fontFamily={NUM_FONT} fontWeight={700}>
        <text x={L.ovr.x} y={L.ovr.y} fontSize={L.ovr.size} fontWeight={500} textAnchor="middle">{ovrText}</text>
        {card.kind === "gk" && <text x={L.ovr.x} y={L.gk.y} fontSize={L.gk.size} fontWeight={500} textAnchor="middle">GK</text>}
        <line x1={L.stats.divider.x} x2={L.stats.divider.x} y1={L.stats.divider.y1} y2={L.stats.divider.y2}
          stroke={L.text} strokeOpacity={0.35} strokeWidth={2} />
        {cols.map((keys, c) => keys.map((k, i) => {
          const col = c === 0 ? L.stats.left : L.stats.right;
          return (
            <g key={k}>
              <text x={col.value} y={L.stats.rows[i]} dy=".35em" fontSize={L.stats.valueSize} textAnchor="end">{card.stats[k]}</text>
              <text x={col.label} y={L.stats.rows[i]} dy=".35em" fontSize={L.stats.labelSize} fontWeight={400}>{k.toUpperCase()}</text>
            </g>
          );
        }))}
      </g>
      <text x={L.name.x} y={L.name.y} dy=".36em" fontSize={L.name.size} textAnchor="middle"
        fill={L.text} fontFamily={NAME_FONT} fontWeight={700}>{card.name}</text>
      {badge && (
        <g className="pcard-badge">
          <rect x={badgeX} y={L.badge.y} width={badgeW} height={L.badge.h} rx={L.badge.h / 2} fill={badge.fill} />
          <text x={badgeX + badgeW / 2} y={L.badge.y + L.badge.h / 2} dy=".35em" fontSize={L.badge.size}
            textAnchor="middle" fill="#fff" fontFamily={NUM_FONT} fontWeight={700}>{badge.text}</text>
        </g>
      )}
    </svg>
  );
}
