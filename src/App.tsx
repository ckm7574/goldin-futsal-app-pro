/* App.tsx — 팀별 조끼 색 포메이션 미리보기 + 랭킹 보드 개선 포함 */
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRealtimeJsonState } from "./lib/realtimeStore";
import { useAdminLock } from "./lib/adminLock";
import { CARD_FACE_SIDE, uploadPlayerPhoto, markPhotoForCleanup, cleanupUnusedPhotos } from "./lib/playerPhotos";
import { normalizeExtras, stableStringify, type PersistExtras } from "./lib/persistExtras";
import { UNASSIGNED_SEASON, defaultSeasonId, seasonIdFromISO, sortSeasonsDesc } from "./lib/seasons";
import CardEditor from "./components/CardEditor";
import LabuSettings from "./components/LabuSettings";
import { CardGallery, CardModal, PlayerCardInfo } from "./components/CardViews";
import { computeLabu, isLabuOn } from "./lib/labu/engine";
import { makeGetLiveCard, type GetLiveCard } from "./lib/liveCard";
import { faceUrlOf } from "./lib/defaultFaces";
import PlayerCard from "./components/PlayerCard";
import TeamBuilder, { type TeamBuildResult } from "./components/TeamBuilder";
import SeasonManager from "./components/SeasonManager";
import type { GKFieldProfile, LabuConfig, PlayerCard as PlayerCardData, Season } from "./lib/cardTypes";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  LineChart, Line, CartesianGrid
} from "recharts";

function getActiveTeamsSafe(maybeCur?: any): TeamId[] {
  const enabled = !!(maybeCur && typeof maybeCur === "object" && "hasTeamD" in maybeCur && maybeCur.hasTeamD);
  return getActiveTeams(enabled);
}

/* ====== 공통 타입/유틸 ====== */
const TEAM_IDS = ["A","B","C","D"] as const;
// helper: active teams based on hasTeamD
function getActiveTeams(hasTeamD: boolean): TeamId[] {
  return hasTeamD ? (["A","B","C","D"] as TeamId[]) : (["A","B","C"] as TeamId[]);
}

type TeamId = typeof TEAM_IDS[number];
type FormationKey = "1-2-1" | "2-2" | "3-1" | "2-2-1" | "2-2-2";

type Player = { id: string; name: string; active: boolean; pos: "필드" | "GK"; photo?: string | null };
type Match = {
  id: string;
  seq: number;
  home: TeamId;
  away: TeamId;
  hg: number;
  ag: number;
  gkHome?: string | null;
  gkAway?: string | null;
};
type MatchStats = Record<string, { goals: number; assists: number; cleansheets?: number }>;
type Session = {
  rosters: Record<TeamId, string[]>;
  matches: Match[];
  matchStats: Record<string, MatchStats>;
  defAwards: Record<TeamId, string | string[] | null>;
  gkAward?: string | null;            // 키퍼상: 전체 GK 중 1명 선택
  teamNames?: Record<TeamId, string>;
  notes: string;
  hasTeamD?: boolean;
  rosterViewConfirmed?: Record<TeamId, boolean>;
  formations?: Record<TeamId, FormationKey>; /* ✅ 팀별 포메이션 */
  posOverrides?: Record<string, Player["pos"]>; // 날짜별 포지션 오버라이드 (예: GK -> 필드)
};
type PersistShape = {
  players: Player[];
  cardPrefs?: Record<string, { style?: string }>;
  teamNames: Record<TeamId, string>;
  sessionsByDate: Record<string, Session>;
  sessionDate: string;
} & PersistExtras;

const DEFAULT_PLAYERS = [
  { name: "강민성", pos: "필드" },
  { name: "이용범", pos: "GK" },
  { name: "이호준", pos: "필드" },
  { name: "최광민", pos: "필드" },
  { name: "성은호", pos: "필드" },
  { name: "배호성", pos: "필드" },
  { name: "강종혁", pos: "필드" },
  { name: "이창주", pos: "필드" },
  { name: "주경범", pos: "필드" },
  { name: "최우현", pos: "필드" },
  { name: "최준형", pos: "GK" },
  { name: "김한진", pos: "GK" },
  { name: "장지영", pos: "필드" },
  { name: "최준혁", pos: "필드" },
  { name: "정민창", pos: "필드" },
  { name: "김규연", pos: "필드" },
  { name: "김병준", pos: "필드" },
  { name: "윤호석", pos: "필드" },
  { name: "이세형", pos: "필드" },
  { name: "정제윈", pos: "필드" },
  { name: "한형진", pos: "필드" },
] as const;

const uid = () => Math.random().toString(36).slice(2, 9);
const DAY_MS = 24 * 60 * 60 * 1000;
const toISO = (d: Date) => {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), da = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${da}`;
};
const ensureSunday = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    const t = new Date(); const add = (7 - t.getDay()) % 7;
    return toISO(new Date(t.getTime() + add * DAY_MS));
  }
  const add = (7 - d.getDay()) % 7;
  return toISO(new Date(d.getTime() + add * DAY_MS));
};

// ✅ 수비상 규칙 변경 기준(이 날짜부터 팀당 최대 2명/각 1점, 1명만 선택 시 2점)
const DEF_AWARD_RULE_CUTOFF_ISO = "2026-02-08";
const isoOnOrAfter = (a: string, b: string) => String(a) >= String(b);

const asArray = <T = any,>(v: any, def: T[] = []) => (Array.isArray(v) ? (v as T[]) : def);
const asNumber = (v: any, def = 0) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
const isTeamId = (v: any): v is TeamId => v === "A" || v === "B" || v === "C" || v === "D";

const LS_KEY = "goldin_futsal_app_main_v15";

// ---- URL-based mode detection ----
function detectAdminFromURL(): boolean {
  try {
    const loc = window.location;
    const s = (loc.search + loc.hash + loc.pathname + loc.hostname).toLowerCase();
    // supports ?admin=1, #admin, /admin path, admin subdomain
    return s.includes("admin=1") || s.includes("#admin") || s.includes("/admin") || s.includes("admin.");
  } catch { return false; }
}
function detectViewerFromURL(): boolean {
  try {
    const loc = window.location;
    const s = (loc.search + loc.hash + loc.pathname + loc.hostname).toLowerCase();
    // supports ?view=1, #view, /view path, view subdomain
    return s.includes("view=1") || s.includes("#view") || s.includes("/view") || s.includes("view.");
  } catch { return false; }
}

// 관리자 PIN 은 서버(Supabase admin_unlock)에서만 확인합니다. 앱 코드에는 PIN 이 없습니다.

/* 팀별 조끼 색 (필요시 여기만 변경) */
const TEAM_PINNIES: Record<TeamId, "red" | "yellow" | "green" | "white" > = { A: "red", B: "yellow", C: "green", D: "white" };

const TEAM_LABELS: Record<TeamId, string> = { A: "빨강 팀", B: "노랑 팀", C: "초록 팀", D: "흰색 팀" };
const TEAM_SWATCH_HEX: Record<TeamId, string> = { A: "#d32f2f", B: "#f1c40f", C: "#2ecc71", D: "#eaeaea" };

const TeamSwatch: React.FC<{ team: TeamId; size?: number; rounded?: number }> = ({ team, size = 14, rounded = 4 }) => (
  <span
    style={{
      display: "inline-block",
      width: size,
      height: size,
      borderRadius: rounded,
      background: TEAM_SWATCH_HEX[team],
      border: "1px solid rgba(0,0,0,0.2)",
      verticalAlign: "middle"
    }}
  />
);

const TeamPicker: React.FC<{
  value: TeamId;
  teams: TeamId[];
  disabled?: boolean;
  onChange: (v: TeamId) => void;
}> = ({ value, teams, disabled = false, onChange }) => {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const btnRef = React.useRef<HTMLButtonElement | null>(null);
  const [menuPos, setMenuPos] = React.useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 0 });

  const syncPos = React.useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    // Use fixed positioning so it won't be clipped by overflow/stacking contexts (mobile Safari issue)
    setMenuPos({
      top: Math.round(r.bottom + 6),
      left: Math.round(r.left),
      width: Math.round(r.width),
    });
  }, []);

  React.useEffect(() => {
    if (!open) return;
    syncPos();

    const onDoc = (e: MouseEvent) => {
      const root = ref.current;
      if (!root) return;
      if (!root.contains(e.target as Node)) setOpen(false);
    };

    const onScroll = () => syncPos();
    const onResize = () => syncPos();

    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);

    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, syncPos]);

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        ref={btnRef}
        type="button"
        className="team-select"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>{TEAM_LABELS[value]}</span>
          <TeamSwatch team={value} />
        </span>
        <span className="subtle" style={{ marginLeft: 6 }}>▾</span>
      </button>

      {open && (
        <div
          role="listbox"
          style={{
            position: "fixed",
            top: menuPos.top,
            left: menuPos.left,
            width: menuPos.width,
            zIndex: 9999,
            border: "1px solid rgba(255,255,255,0.12)",
            background: "rgba(18,18,18,0.98)",
            borderRadius: 12,
            padding: 6,
            boxShadow: "0 10px 24px rgba(0,0,0,0.35)",
            maxHeight: 260,
            overflowY: "auto",
          }}
        >
          {teams.map(tid => (
            <button
              key={tid}
              type="button"
              role="option"
              aria-selected={tid === value}
              onClick={() => {
                onChange(tid);
                setOpen(false);
              }}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "10px 10px",
                borderRadius: 10,
                border: "none",
                background: tid === value ? "rgba(255,255,255,0.08)" : "transparent",
                color: "inherit",
                cursor: "pointer",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span>{TEAM_LABELS[tid]}</span>
                <TeamSwatch team={tid} />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};


/* ====== 세션 초기화/로드 ====== */
function emptySession(): Session {
  return {
    rosters: { A: [], B: [], C: [], D: [] },
    matches: [],
    matchStats: {},
    defAwards: { A: null, B: null, C: null, D: null },
    gkAward: null,
    teamNames: undefined,
    notes: "",
    hasTeamD: false,
    rosterViewConfirmed: { A: false, B: false, C: false, D: false },
    formations: { A: "1-2-1", B: "1-2-1", C: "1-2-1", D: "1-2-1" },
    posOverrides: {},
  };
}

function normalizeLoaded(data: any): PersistShape {
  const today = ensureSunday(toISO(new Date()));
  let players = asArray<any>(data?.players, []).map((p: any) => ({
    id: p?.id || uid(), name: String(p?.name || "?"), active: p?.active !== false, pos: p?.pos === "GK" ? "GK" : "필드",
    photo: (typeof p?.photo === "string" && p.photo) ? p.photo : null
  })) as Player[];
  if (players.length === 0) players = DEFAULT_PLAYERS.map(p => ({ id: uid(), name: p.name, active: true, pos: p.pos as any }));

  const globalTeamNames: Record<TeamId, string> = {
    A: String(data?.teamNames?.A || "팀 A"),
    B: String(data?.teamNames?.B || "팀 B"),
    C: String(data?.teamNames?.C || "팀 C"),
    D: String(data?.teamNames?.D || "팀 D")
  };

  let sessionsByDate: Record<string, Session> = {};
  if (data?.sessionsByDate && typeof data.sessionsByDate === "object") {
    for (const [k, v] of Object.entries<any>(data.sessionsByDate)) {
      const s = v || {};
      const rosters = { A: asArray<string>(s?.rosters?.A, []), B: asArray<string>(s?.rosters?.B, []), C: asArray<string>(s?.rosters?.C, []), D: asArray<string>(s?.rosters?.D, []) };
      const matches = asArray<any>(s?.matches, []).map((m: any) => ({
        id: String(m?.id || uid()), seq: asNumber(m?.seq, 0),
        home: isTeamId(m?.home) ? m.home : "A", away: isTeamId(m?.away) ? m.away : "B",
        hg: asNumber(m?.hg, 0), ag: asNumber(m?.ag, 0),
        gkHome: (m?.gkHome || "") || null, gkAway: (m?.gkAway || "") || null
      })) as Match[];
      const rawMS = typeof s?.matchStats === "object" && s?.matchStats ? s.matchStats : {};
      const matchStats: Record<string, MatchStats> = {};
      Object.keys(rawMS).forEach(mid => {
        const row = rawMS[mid] || {};
        const safe: MatchStats = {} as any;
        Object.keys(row).forEach(pid => {
          const v = row[pid] || {};
          safe[pid] = { goals: asNumber(v.goals, 0), assists: asNumber(v.assists, 0), cleansheets: asNumber(v.cleansheets, 0) };
        });
        matchStats[mid] = safe;
      });
      const parseDefAward = (v: any): string | string[] | null => {
        if (Array.isArray(v)) {
          const arr = v.filter((x: any) => typeof x === "string" && x);
          return arr.length > 0 ? arr : null;
        }
        if (typeof v === "string" && v) return v;
        return null;
      };
      const defAwards: Record<TeamId, string | string[] | null> = {
        A: parseDefAward(s?.defAwards?.A),
        B: parseDefAward(s?.defAwards?.B),
        C: parseDefAward(s?.defAwards?.C),
        D: parseDefAward(s?.defAwards?.D),
      };
      const notes = String(s?.notes || "");
      
      const hasTeamD: boolean = Boolean(s?.hasTeamD);
const teamNames = (s?.teamNames && typeof s.teamNames === "object")
        ? ({
            A: String(s.teamNames.A || globalTeamNames.A),
            B: String(s.teamNames.B || globalTeamNames.B),
            C: String(s.teamNames.C || globalTeamNames.C),
            D: String(s.teamNames.D || globalTeamNames.D)
          })
        : undefined;
      const rosterViewConfirmed: Record<TeamId, boolean> = {
        A: Boolean(s?.rosterViewConfirmed?.A),
        B: Boolean(s?.rosterViewConfirmed?.B),
        C: Boolean(s?.rosterViewConfirmed?.C),
        D: Boolean(s?.rosterViewConfirmed?.D),
      };
      const formations: Record<TeamId, FormationKey> = {
        A: (s?.formations?.A as FormationKey) || "1-2-1",
        B: (s?.formations?.B as FormationKey) || "1-2-1",
        C: (s?.formations?.C as FormationKey) || "1-2-1",
        D: (s?.formations?.D as FormationKey) || "1-2-1",
      };

      const posOverrides: Record<string, Player["pos"]> = {};
      if (s?.posOverrides && typeof s.posOverrides === "object") {
        Object.entries<any>(s.posOverrides).forEach(([pid, pv]) => {
          if (pv === "GK" || pv === "필드") posOverrides[String(pid)] = pv;
        });
      }

      const gkAward: string | null = (typeof s?.gkAward === "string" && s.gkAward) ? s.gkAward : null;

      sessionsByDate[ensureSunday(k)] = { rosters, matches, matchStats, defAwards, teamNames, notes, rosterViewConfirmed, formations, posOverrides, gkAward, hasTeamD };
    }
  } else {
    sessionsByDate[today] = emptySession();
  }

  const sessionDate = ensureSunday(String(data?.sessionDate || today));
  if (!sessionsByDate[sessionDate]) sessionsByDate[sessionDate] = emptySession();

  Object.values(sessionsByDate).forEach(sess => {
    const list = asArray<Match>(sess.matches, []);
    let seq = 1; for (const m of list) { if (!m.seq || m.seq <= 0) m.seq = seq; seq++; }
    if (!sess.rosterViewConfirmed) sess.rosterViewConfirmed = { A: false, B: false, C: false, D: false };
    if (!sess.formations) sess.formations = { A: "1-2-1", B: "1-2-1", C: "1-2-1", D: "1-2-1" };
    if (!sess.posOverrides) sess.posOverrides = {};
  });

  return { players, teamNames: globalTeamNames, sessionsByDate, sessionDate, ...normalizeExtras(data) };
}

function loadLocal(): PersistShape | null {
  try { const raw = localStorage.getItem(LS_KEY); return raw ? normalizeLoaded(JSON.parse(raw)) : null; } catch { return null; }
}
function saveLocal(s: PersistShape) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch {} }

function getQueryFlag(...keys: string[]) {
  const q = new URLSearchParams(window.location.search);
  return keys.some(k => q.get(k) === "1" || q.get(k) === "true" || q.has(k));
}

const pickState = (x: any) => ({
  players: x?.players, teamNames: x?.teamNames, sessionsByDate: x?.sessionsByDate, sessionDate: x?.sessionDate,
  ...normalizeExtras(x), // cards, seasons, gkFieldProfiles, labuConfig (예전 데이터는 기본값)
});

/* ===== 데이터 유실 방지 가드 =====
 * 서버의 마지막 값과 비교해서 경기 기록/선수가 크게 줄어드는 저장은 막는다.
 * (하루치 경기 삭제처럼 정상적인 작은 삭제는 허용) */
function countMatches(x: any): number {
  const s = x?.sessionsByDate; if (!s || typeof s !== "object") return 0;
  return Object.values(s).reduce((n: number, v: any) => n + (Array.isArray(v?.matches) ? v.matches.length : 0), 0);
}
function countDays(x: any): number {
  const s = x?.sessionsByDate; if (!s || typeof s !== "object") return 0;
  return Object.values(s).filter((v: any) => Array.isArray(v?.matches) && v.matches.length > 0).length;
}
function countPlayers(x: any): number { return Array.isArray(x?.players) ? x.players.length : 0; }

function dataLossGuard(server: any, next: any): string | null {
  const sm = countMatches(server), nm = countMatches(next);
  const sd = countDays(server), nd = countDays(next);
  const sp = countPlayers(server), np = countPlayers(next);
  if (!next || typeof next !== "object" || !Array.isArray(next.players) || !next.sessionsByDate)
    return "저장하려는 데이터 형식이 올바르지 않습니다";
  if (sm > 0 && nm === 0) return `서버의 경기 기록 ${sm}개가 모두 사라집니다`;
  if (sm - nm > 12) return `경기 기록이 ${sm}개 → ${nm}개로 ${sm - nm}개 줄어듭니다`;
  if (sd - nd > 1) return `경기한 날짜가 ${sd}일 → ${nd}일로 줄어듭니다`;
  if (sp > 0 && np === 0) return `선수 ${sp}명이 모두 사라집니다`;
  if (sp - np > 3) return `선수가 ${sp}명 → ${np}명으로 ${sp - np}명 줄어듭니다`;
  const cardCount = (x: any) => Object.keys(x?.cards ?? {}).length;
  const sc = cardCount(server), nc = cardCount(next);
  if (sc - nc > 3) return `선수 카드 능력치가 ${sc}명 → ${nc}명으로 줄어듭니다`;
  return null;
}

/* ====== 순위 계산 유틸 ====== */
type StandingRow = { team: TeamId; pts: number; gf: number; ga: number; gd: number; w: number; d: number; l: number };
function computeStandings(matchesInput: Match[] | null | undefined): StandingRow[] {
  const matches = asArray<Match>(matchesInput, []);
  const t: Record<TeamId, StandingRow> = {
    A: { team: "A", pts: 0, gf: 0, ga: 0, gd: 0, w: 0, d: 0, l: 0 },
    B: { team: "B", pts: 0, gf: 0, ga: 0, gd: 0, w: 0, d: 0, l: 0 },
    C: { team: "C", pts: 0, gf: 0, ga: 0, gd: 0, w: 0, d: 0, l: 0 },
    D: { team: "D", pts: 0, gf: 0, ga: 0, gd: 0, w: 0, d: 0, l: 0 }
  };
  
  const seen = new Set<TeamId>();
for (const m of matches) {
        seen.add(m.home as TeamId);
    seen.add(m.away as TeamId);
const HG = asNumber(m.hg, 0), AG = asNumber(m.ag, 0);
    t[m.home].gf += HG; t[m.home].ga += AG; t[m.away].gf += AG; t[m.away].ga += HG;
    if (HG > AG) { t[m.home].pts += 3; t[m.home].w++; t[m.away].l++; }
    else if (HG < AG) { t[m.away].pts += 3; t[m.away].w++; t[m.home].l++; }
    else { t[m.home].pts++; t[m.away].pts++; t[m.home].d++; t[m.away].d++; }
  }
  for (const k of TEAM_IDS) t[k].gd = t[k].gf - t[k].ga;
  return Object.values(t).sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.team.localeCompare(b.team));
}
function computeTeamBonus(st: StandingRow[], hasTeamD: boolean): Record<TeamId, number> {
  const map: { [k in TeamId]: number } = { A: 0, B: 0, C: 0, D: 0 };

  // 점수 체계
  const scale = hasTeamD
    ? [4, 3, 2, 1]                  // 4팀
    : (st.length >= 3 ? [4, 2, 1]   // 3팀
                      : [4, 2]);    // 2팀

  let i = 0;
  while (i < st.length) {
    // ✅ 승점 + 골득실 동일한 공동 순위 그룹 찾기
    let j = i + 1;
    while (
      j < st.length &&
      st[j].pts === st[i].pts &&
      st[j].gd === st[i].gd
    ) {
      j++;
    }

    // 공동 순위는 동일 팀 점수 부여 (가장 높은 순위 기준 점수)
    const bonus = scale[i] ?? 0;
    for (let k = i; k < j; k++) {
      map[st[k].team] = bonus;
    }

    i = j;
  }

  return map;
}
/* ====== 포메이션 컴포넌트 ====== */
// 좌표계: x 0~200, y 0~280 (2× 스케일)
const FORMATION_POINTS: Record<FormationKey, { x: number; y: number; label: string }[]> = {
  "1-2-1": [
    { x: 100, y: 240, label: "GK" },
    { x: 100, y: 190, label: "DF" },
    { x:  55, y: 140, label: "MF" }, { x: 145, y: 140, label: "MF" },
    { x: 100, y:  70, label: "FW" },
  ],
  "2-2": [
    { x: 100, y: 240, label: "GK" },
    { x:  55, y: 195, label: "DF" }, { x: 145, y: 195, label: "DF" },
    { x:  55, y: 105, label: "FW" }, { x: 145, y: 105, label: "FW" },
  ],
  "3-1": [
    { x: 100, y: 240, label: "GK" },
    { x:  35, y: 195, label: "DF" }, { x: 100, y: 195, label: "DF" }, { x: 165, y: 195, label: "DF" },
    { x: 100, y: 100, label: "FW" },
  ],
  "2-2-1": [
    { x: 100, y: 240, label: "GK" },
    { x:  55, y: 205, label: "DF" }, { x: 145, y: 205, label: "DF" },
    { x:  55, y: 125, label: "MF" }, { x: 145, y: 125, label: "MF" },
    { x: 100, y:  70, label: "FW" },
  ],
  "2-2-2": [
    { x: 100, y: 240, label: "GK" },
    { x:  55, y: 205, label: "DF" }, { x: 145, y: 205, label: "DF" },
    { x:  55, y: 150, label: "MF" }, { x: 145, y: 150, label: "MF" },
    { x:  55, y:  90, label: "FW" }, { x: 145, y:  90, label: "FW" },
  ],
};

function initials(name: string) {
  const t = name.trim();
  if (!t) return "?";
  const parts = t.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return t.slice(0, 2).toUpperCase();
}


type PinnieColor = "red" | "yellow" | "green" | "white";

/** 조끼 색별 경기장 색 */
const PITCH_COLORS: Record<PinnieColor, { top: string; bottom: string; stripe: string; line: string; text: string; textStroke: string }> = {
  red:    { top: "#B83227", bottom: "#8E2219", stripe: "rgba(255,255,255,.06)", line: "rgba(255,255,255,.75)", text: "#fff",    textStroke: "rgba(0,0,0,.75)" },
  yellow: { top: "#E2B714", bottom: "#B8920A", stripe: "rgba(255,255,255,.08)", line: "rgba(255,255,255,.85)", text: "#1a1a1a", textStroke: "rgba(255,255,255,.8)" },
  green:  { top: "#2E8B3E", bottom: "#1E6A2C", stripe: "rgba(255,255,255,.06)", line: "rgba(255,255,255,.75)", text: "#fff",    textStroke: "rgba(0,0,0,.75)" },
  white:  { top: "#ECEEF1", bottom: "#C9CED6", stripe: "rgba(0,0,0,.04)",       line: "rgba(30,35,45,.55)",    text: "#1a1a1a", textStroke: "rgba(255,255,255,.9)" },
};

/** 미리보기 전용 위치 (얼굴·카드 모드 공통, [0] = GK). 줄 간격이 최소 66이라 카드(높이 62)도 겹치지 않는다 */
const PREVIEW_POINTS: Record<FormationKey, { x: number; y: number }[]> = {
  "1-2-1": [{ x: 100, y: 244 }, { x: 100, y: 174 }, { x: 55, y: 104 }, { x: 145, y: 104 }, { x: 100, y: 38 }],
  "2-2":   [{ x: 100, y: 244 }, { x: 55, y: 170 }, { x: 145, y: 170 }, { x: 55, y: 80 }, { x: 145, y: 80 }],
  "3-1":   [{ x: 100, y: 244 }, { x: 35, y: 170 }, { x: 100, y: 170 }, { x: 165, y: 170 }, { x: 100, y: 70 }],
  "2-2-1": [{ x: 100, y: 244 }, { x: 55, y: 174 }, { x: 145, y: 174 }, { x: 55, y: 104 }, { x: 145, y: 104 }, { x: 100, y: 38 }],
  "2-2-2": [{ x: 100, y: 244 }, { x: 55, y: 174 }, { x: 145, y: 174 }, { x: 55, y: 104 }, { x: 145, y: 104 }, { x: 55, y: 38 }, { x: 145, y: 38 }],
};

const PITCH = { x: 2, y: 2, w: 196, h: 276, stripes: 7 };
const FACE = { w: 42, h: 47, bottom: 12 };   // 얼굴 표시 크기, 아래끝 = cy + bottom
const PHOTO_R = 15;                          // 얼굴이 없을 때 쓰는 원의 반지름
const MINI_CARD = { w: 40, h: 62 };

function FormationPreview({
  team, roster, players, cards, teamName, formation, color, posOf, getLiveCard, showCards, sharedGkIds, onPlayerClick
}: {
  team: TeamId;
  roster: string[];
  players: Player[];
  cards: Record<string, PlayerCardData>;
  teamName: string;
  formation: FormationKey;
  color: PinnieColor;
  posOf: (pid: string) => Player["pos"];
  getLiveCard: GetLiveCard;
  showCards: boolean;
  sharedGkIds: Set<string>;              // 여러 팀 명단에 함께 있는 GK (팀 평균에서 제외)
  onPlayerClick?: (pid: string) => void; // 확정된 팀에서만 전달
}) {
  const id = useId().replace(/:/g, "");
  const gkIds = roster.filter(pid => posOf(pid) === "GK");
  const singleGK = gkIds.length === 1 ? gkIds[0] : null;
  const fields = roster.filter(pid => posOf(pid) !== "GK");

  const formationUsed: FormationKey = fields.length >= 6 ? "2-2-2" : formation;
  const [gkPt, ...fieldPts] = PREVIEW_POINTS[formationUsed] ?? PREVIEW_POINTS["1-2-1"];

  const ringColor =
    color === "red"    ? "#E74C3C" :
    color === "yellow" ? "#F1C40F" :
    color === "green"  ? "#4CAF50" : "#EAEAEA";
  const C = PITCH_COLORS[color];
  const stripeH = PITCH.h / PITCH.stripes;

  const ovrs = roster.filter(pid => !sharedGkIds.has(pid)).flatMap(pid => getLiveCard(pid)?.ovr ?? []);
  const avgOvr = ovrs.length ? Math.round(ovrs.reduce((a, b) => a + b, 0) / ovrs.length) : null;

  const label = (text: string, y: number, size = 10) => (
    <text x={0} y={y} dominantBaseline="middle" textAnchor="middle" fill={C.text} fontSize={size} fontWeight={800}
      stroke={C.textStroke} strokeWidth={size / 4} strokeLinejoin="round" paintOrder="stroke" style={{ fontFamily: "inherit" }}>{text}</text>
  );

  /** 얼굴 → 선수 사진 → 이름 첫 글자 순서로 보여 준다 */
  const face = (player: Player, clipId: string) => {
    const url = faceUrlOf(player.id, cards[player.id]);
    if (url) return (
      <svg x={-FACE.w / 2} y={FACE.bottom - FACE.h} width={FACE.w} height={FACE.h}
        viewBox="150 30 475 530" preserveAspectRatio="xMidYMax meet">
        <image href={url} width={663} height={1024} />
      </svg>
    );
    const cy = FACE.bottom - PHOTO_R;
    return (<>
      <circle cx={0} cy={cy} r={PHOTO_R} fill="rgba(0,0,0,.25)" />
      {player.photo ? (<>
        <clipPath id={clipId}><circle cx={0} cy={cy} r={PHOTO_R} /></clipPath>
        <image href={player.photo} x={-PHOTO_R} y={cy - PHOTO_R} width={PHOTO_R * 2} height={PHOTO_R * 2}
          preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clipId})`} />
      </>) : label(initials(player.name), cy)}
    </>);
  };

  const node = (pid: string | null, { x, y }: { x: number; y: number }, slot: number) => {
    const player = pid ? players.find(p => p.id === pid) : undefined;
    if (!player) return (
      <g key={slot} transform={`translate(${x}, ${y})`}>
        <circle cx={0} cy={FACE.bottom - PHOTO_R} r={PHOTO_R} fill="none" stroke={C.line} strokeWidth={1.2} strokeDasharray="3 3" />
        {label("용병", 21)}
      </g>
    );
    const card = showCards ? getLiveCard(player.id) : null;
    return (
      <g key={slot} transform={`translate(${x}, ${y})`} data-pid={player.id}
        onClick={onPlayerClick ? () => onPlayerClick(player.id) : undefined}
        style={onPlayerClick ? { cursor: "pointer" } : undefined}>
        {card ? (
          <PlayerCard card={card} x={-MINI_CARD.w / 2} y={-MINI_CARD.h / 2} width={MINI_CARD.w} height={MINI_CARD.h} />
        ) : (<>
          <ellipse cx={0} cy={FACE.bottom} rx={15} ry={3.5} fill="rgba(0,0,0,.25)" />
          {face(player, `${id}p${slot}`)}
          {label(player.name, 21)}
          {showCards && label("능력치 미입력", 30, 7)}
        </>)}
      </g>
    );
  };

  return (
    <div className="formation-card">
      <div className="formation-title">
        <span>
          {teamName}
          <span className="subtle"> ({team}) · {formation}</span>
          <span style={{ display:"inline-block", width:10, height:10, borderRadius:3, background:ringColor, marginLeft:7, verticalAlign:"middle", opacity:.9 }} />
        </span>
        {avgOvr != null && <span className="formation-ovr">평균 OVR <b>{avgOvr}</b></span>}
      </div>
      <svg viewBox="0 0 200 280" className="pitch">
        <defs>
          <linearGradient id={`${id}g`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={C.top} />
            <stop offset="1" stopColor={C.bottom} />
          </linearGradient>
          <clipPath id={`${id}c`}><rect x={PITCH.x} y={PITCH.y} width={PITCH.w} height={PITCH.h} rx={6} /></clipPath>
        </defs>
        {/* 잔디: 그라디언트 + 띠 7개를 번갈아 (홀수 번째만 밝게) */}
        <g clipPath={`url(#${id}c)`}>
          <rect x={PITCH.x} y={PITCH.y} width={PITCH.w} height={PITCH.h} fill={`url(#${id}g)`} />
          {Array.from({ length: PITCH.stripes }, (_, i) => (
            <rect key={i} x={PITCH.x} y={PITCH.y + i * stripeH} width={PITCH.w} height={stripeH} fill={i % 2 === 0 ? C.stripe : "none"} />
          ))}
        </g>
        <g fill="none" stroke={C.line} strokeWidth={1}>
          <rect x="2" y="2" width="196" height="276" rx="6" strokeWidth={1.2} />
          <line x1="2" y1="140" x2="198" y2="140" />
          <circle cx="100" cy="140" r="22" />
          <rect x="52" y="2" width="96" height="36" />
          <rect x="52" y="242" width="96" height="36" />
        </g>

        {fieldPts.map((pt, i) => node(fields[i] ?? null, pt, i + 1))}
        {/* GK는 팀에 1명일 때만 (진영 고정이면 표시하지 않음) */}
        {singleGK && node(singleGK, gkPt, 0)}
      </svg>
    </div>
  );
}

/* ====== MatchRow (기존) ====== */
function MatchRow({
  m, readonly, updateMatch, deleteMatch, rosterA, rosterB, players, values, onChange, teamNames, posOf, activeTeams
}: {
  m: Match; readonly: boolean; updateMatch: (id: string, patch: Partial<Match>, opts?: { reevalGK?: boolean }) => void; deleteMatch: (id: string) => void;
  rosterA: string[]; rosterB: string[]; players: Player[]; values: MatchStats;
  onChange: (pid: string, field: "goals" | "assists", value: number) => void;
  teamNames: Record<TeamId, string>;
  posOf: (pid: string) => Player["pos"];
  activeTeams: TeamId[];
}) {
  const [open, setOpen] = useState(false);
  const collate = useMemo(() => new Intl.Collator("ko-KR", { sensitivity: "base", numeric: true, ignorePunctuation: true }).compare, []);
  const name = (pid: string) => players.find(p => p.id === pid)?.name || "?";
  const pos = (pid: string) => posOf(pid) || "필드";

  const sortRoster = (ids: string[]) => {
    const list = ids.map(id => players.find(p => p.id === id)).filter(Boolean) as Player[];
    const field = list.filter(p => posOf(p.id) !== "GK").sort((a, b) => collate(a.name, b.name));
    const gks = list.filter(p => posOf(p.id) === "GK").sort((a, b) => collate(a.name, b.name));
    return [...field, ...gks].map(p => p.id);
  };
  const rosterA_sorted = sortRoster(asArray(rosterA, []));
  const rosterB_sorted = sortRoster(asArray(rosterB, []));

  const render09 = () => Array.from({ length: 10 }).map((_, i) => <option key={i} value={i}>{i}</option>);

  return (
    <div className="card">
      <div className="match-head">
        <div className="seq">{m.seq}경기</div>

        <div className="scoreline">
          <TeamPicker
            value={m.home}
            teams={activeTeams}
            disabled={readonly}
            onChange={(v) => updateMatch(m.id, { home: v }, { reevalGK: true })}
          />

          <select
            className="score-input"
            value={m.hg}
            onChange={e => updateMatch(m.id, { hg: +e.target.value })}
            disabled={readonly}
          >
            {render09()}
          </select>

          <div className="colon">:</div>

          <select
            className="score-input"
            value={m.ag}
            onChange={e => updateMatch(m.id, { ag: +e.target.value })}
            disabled={readonly}
          >
            {render09()}
          </select>

          <TeamPicker
            value={m.away}
            teams={activeTeams}
            disabled={readonly}
            onChange={(v) => updateMatch(m.id, { away: v }, { reevalGK: true })}
          />
        </div>

        <div className="head-actions">
          <button onClick={() => setOpen(v => !v)}>{open ? "기록 닫기" : "기록"}</button>
          <button onClick={() => deleteMatch(m.id)} className="danger" disabled={readonly}>삭제</button>
        </div>
      </div>

      <div className="gk-row">
        <div><div className="subtle">홈 GK</div>
          <select value={m.gkHome || ""} onChange={e => updateMatch(m.id, { gkHome: e.target.value })} disabled={readonly}>
            <option value="">선택 안 함</option>
            {asArray(rosterA_sorted, []).filter(pid => (posOf(pid) || "필드") === "GK").map(pid => (
              <option key={pid} value={pid}>{name(pid)}</option>
            ))}
          </select>
        </div>
        <div><div className="subtle">원정 GK</div>
          <select value={m.gkAway || ""} onChange={e => updateMatch(m.id, { gkAway: e.target.value })} disabled={readonly}>
            <option value="">선택 안 함</option>
            {asArray(rosterB_sorted, []).filter(pid => (posOf(pid) || "필드") === "GK").map(pid => (
              <option key={pid} value={pid}>{name(pid)}</option>
            ))}
          </select>
        </div>
      </div>

      {open && (
        <div className="record-grid">
          <div className="team-col">
            <div className="team-col-head">{teamNames[m.home]} <span className="subtle">({m.home})</span></div>
            <div className="players-grid">
              {asArray(rosterA_sorted, []).map(pid => {
                const v = values[pid] || { goals: 0, assists: 0 };
                return (
                  <div key={pid} className="player-card">
                    <div className="player-name">{name(pid)} <span className="pos">({pos(pid)})</span></div>
                    <div className="stat">
                      <label className="stat-label">G</label>
                      <select
                        className="stat-input select"
                        value={v.goals}
                        onChange={e => onChange(pid, "goals", +e.target.value)}
                        disabled={readonly}
                      >
                        {render09()}
                      </select>
                    </div>
                    <div className="stat">
                      <label className="stat-label">A</label>
                      <select
                        className="stat-input select"
                        value={v.assists}
                        onChange={e => onChange(pid, "assists", +e.target.value)}
                        disabled={readonly}
                      >
                        {render09()}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="team-col">
            <div className="team-col-head">{teamNames[m.away]} <span className="subtle">({m.away})</span></div>
            <div className="players-grid">
              {asArray(rosterB_sorted, []).map(pid => {
                const v = values[pid] || { goals: 0, assists: 0 };
                return (
                  <div key={pid} className="player-card">
                    <div className="player-name">{name(pid)} <span className="pos">({pos(pid)})</span></div>
                    <div className="stat">
                      <label className="stat-label">G</label>
                      <select
                        className="stat-input select"
                        value={v.goals}
                        onChange={e => onChange(pid, "goals", +e.target.value)}
                        disabled={readonly}
                      >
                        {render09()}
                      </select>
                    </div>
                    <div className="stat">
                      <label className="stat-label">A</label>
                      <select
                        className="stat-input select"
                        value={v.assists}
                        onChange={e => onChange(pid, "assists", +e.target.value)}
                        disabled={readonly}
                      >
                        {render09()}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ====== 메인 App ====== */
export default function App() {
  // 데이터 내보내기(JSON)
  function exportData() {
    try {
      const dump = {
        players,
        teamNames: globalTeamNames,
        sessionsByDate,
        sessionDate,
        cards, seasons, gkFieldProfiles, labuConfig,
      };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `goldin-export-${sessionDate}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert("내보내기 중 오류가 발생했습니다.");
      console.error(e);
    }
  }

  const today = ensureSunday(toISO(new Date()));
  const local0 = loadLocal() ?? {
    players: DEFAULT_PLAYERS.map(p => ({ id: uid(), name: p.name, active: true, pos: p.pos as any })),
    teamNames: { A: TEAM_LABELS.A, B: TEAM_LABELS.B, C: TEAM_LABELS.C, D: TEAM_LABELS.D },
    sessionsByDate: { [today]: emptySession() },
    sessionDate: today,
    ...normalizeExtras(null)
  };

  const [players, setPlayers] = useState<Player[]>(local0.players);
  const [globalTeamNames, setGlobalTeamNames] = useState<Record<TeamId, string>>(local0.teamNames);
  const [sessionDate, setSessionDate] = useState<string>(local0.sessionDate);
  const [sessionsByDate, setSessionsByDate] = useState<Record<string, Session>>(local0.sessionsByDate);
  const [cards, setCards] = useState<Record<string, PlayerCardData>>(local0.cards);
  const [seasons, setSeasons] = useState<Season[]>(local0.seasons);
  const [gkFieldProfiles, setGkFieldProfiles] = useState<Record<string, GKFieldProfile>>(local0.gkFieldProfiles);
  const [labuConfig, setLabuConfig] = useState<LabuConfig>(local0.labuConfig);
  // Mode flags derived from URL
  const [adminMode] = useState<boolean>(() => detectAdminFromURL());
  const [viewerMode] = useState<boolean>(() => detectViewerFromURL());

  
  // (레거시 app_state 자동 하이드레이션 제거: 오래된 데이터가 최신 기록을 덮어쓸 수 있었음)
const [page, setPage] = useState<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8>(2);
  // 팀 구성 영역 접기/펼치기 (경기 기록 편의용, 화면 표시 전용 · localStorage 저장)
  const [teamComposeHidden, setTeamComposeHidden] = useState<boolean>(() => {
    try { return localStorage.getItem("team-compose-hidden") === "1"; } catch { return false; }
  });
  // 포메이션을 카드로 보기 — 기기별 보기 설정이라 서버에 저장하지 않는다
  const [formationCardView, setFormationCardView] = useState<boolean>(() => {
    try { return localStorage.getItem("formation-card-view") === "1"; } catch { return false; }
  });
  const changeFormationCardView = (on: boolean) => {
    setFormationCardView(on);
    try { localStorage.setItem("formation-card-view", on ? "1" : "0"); } catch {}
  };
  const toggleTeamCompose = () => setTeamComposeHidden(prev => {
    const next = !prev;
    try { localStorage.setItem("team-compose-hidden", next ? "1" : "0"); } catch {}
    return next;
  });
  const [theme, setTheme] = useState<"goldin" | "worldcup">(() =>
    (localStorage.getItem("app-theme") as "goldin" | "worldcup") || "goldin"
  );
  const toggleTheme = () => {
    const next = theme === "goldin" ? "worldcup" : "goldin";
    setTheme(next);
    localStorage.setItem("app-theme", next);
  };
  // ===== 전체 순위/랭킹 보드 필터(시즌/기간) & 정렬 =====
  type StatsFilterMode = "all" | "season" | "range";

  // 새로 접속/새로고침 시에는 항상 "현재 시즌"이 기본값(= 상태를 별도 저장/복원하지 않음)
  const [statsFilterMode, setStatsFilterMode] = useState<StatsFilterMode>("season");
  const [pickedSeason, setStatsSeason] = useState<string>(""); // 비어 있으면 오늘이 속한 시즌
  const [statsRangeStart, setStatsRangeStart] = useState<string>("");
  const [statsRangeEnd, setStatsRangeEnd] = useState<string>("");

  type OverallSortKey = "total" | "average" | "days" | "goals" | "assists" | "cleansheets" | "def" | "teamBonus";
  const [overallSortKey, setOverallSortKey] = useState<OverallSortKey>("total");
  const [overallSortDir, setOverallSortDir] = useState<"desc" | "asc">("desc");

  const syncLockRef = useRef(false);
  const debTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedRef = useRef(false);

  const collate = useMemo(() => new Intl.Collator("ko-KR", { sensitivity: "base", numeric: true, ignorePunctuation: true }).compare, []);
  const playersSorted = useMemo(() => {
    const field = [...players].filter(p => p.pos !== "GK").sort((a, b) => collate(a.name, b.name));
    const gks = [...players].filter(p => p.pos === "GK").sort((a, b) => collate(a.name, b.name));
    return [...field, ...gks];
  }, [players, collate]);
  const activePlayersSorted = useMemo(() => playersSorted.filter(p => p.active), [playersSorted]);

  // 관리자 잠금 (한 번에 한 명만) — useRealtimeJsonState 보다 먼저 선언
  const adminLock = useAdminLock({
    onLost: (reason) => {
      setTimeout(() => alert(
        reason === "takeover"
          ? "다른 관리자가 잠금 해제하여 보기 전용으로 전환되었습니다."
          : "2분 동안 동작이 없어 관리자 모드가 자동으로 잠겼습니다."
      ), 0);
    },
  });
  const authed = adminLock.isHolder;
  const readonly = !authed;

  const initialCloud = useMemo(() => ({ players, teamNames: globalTeamNames, sessionsByDate, sessionDate, cards, seasons, gkFieldProfiles, labuConfig }), []);
  const { value: cloud, setValue: setCloud, ready, status: syncStatus, lastError: syncError } =
    useRealtimeJsonState<typeof initialCloud>(initialCloud, {
      id: 1,
      readonly,
      save: async (payload) => {
        await adminLock.save(payload);
        cleanupUnusedPhotos(adminLock.getToken(), payload); // 저장된 기록에 없는 옛 사진만 정리
      },
      guard: dataLossGuard,
      onBlocked: (reason) => window.confirm(
        `⚠️ 데이터 보호: ${reason}.\n\n` +
        `실수일 가능성이 높아 서버 저장을 멈췄습니다.\n` +
        `정말 의도한 변경이면 [확인], 아니면 [취소] 후 새로고침하세요.`
      ),
    });

  // 내가 최근에 보낸 저장값들 — 실시간으로 되돌아온 내 저장(echo)이 그 사이의 새 변경을 덮어쓰지 않게 구분
  const recentSentRef = useRef<string[]>([]);
  const [syncTick, setSyncTick] = useState(0);
  const localState = () => ({
    players, teamNames: globalTeamNames, sessionsByDate, sessionDate: ensureSunday(sessionDate),
    cards, seasons, gkFieldProfiles, labuConfig,
  });
  const pushToCloud = (s: ReturnType<typeof localState>) => {
    recentSentRef.current = [...recentSentRef.current, stableStringify(pickState(s))].slice(-5);
    setCloud(s);
  };

  useEffect(() => { if (!authed) recentSentRef.current = []; }, [authed]);

  // ── Realtime 수신 시 로컬 state 반영 (중복 제거: 이 하나만 유지)
  useEffect(() => {
    if (!ready || !cloud) return;
    const next = cloud;
    const incoming = stableStringify(pickState(next));
    const local = localState();
    if (incoming === stableStringify(pickState(local))) {
      hydratedRef.current = true;
    } else if (authed && hydratedRef.current && recentSentRef.current.includes(incoming)) {
      // 내가 보낸 저장이 되돌아온 것: 그 뒤에 바꾼 내용이 더 새것이므로 다시 저장
      pushToCloud(local);
    } else {
      recentSentRef.current = [];
      const extras = normalizeExtras(next);
      syncLockRef.current = true;
      setPlayers(next.players);
      setGlobalTeamNames(next.teamNames);
      setSessionsByDate(next.sessionsByDate);
      setSessionDate(ensureSunday(next.sessionDate));
      setCards(extras.cards);
      setSeasons(extras.seasons);
      setGkFieldProfiles(extras.gkFieldProfiles);
      setLabuConfig(extras.labuConfig);
      // 락 시간: Supabase 왕복(~300ms) + 안전 마진 = 1500ms
      setTimeout(() => {
        syncLockRef.current = false; hydratedRef.current = true;
        setSyncTick(t => t + 1); // 락 동안 바꾼 내용이 있으면 이때 저장
      }, 1500);
    }
  }, [cloud, ready]); // eslint-disable-line

  // ── 로컬 state 변경 시 Supabase에 write (authed일 때만)
  useEffect(() => {
    const s = localState();
    saveLocal(s);
    if (debTimerRef.current) clearTimeout(debTimerRef.current); // 다시 불러오는 중에 예전 값이 저장되지 않게 먼저 취소
    if (!authed || !ready || !hydratedRef.current || syncLockRef.current) return;
    debTimerRef.current = setTimeout(() => {
      if (stableStringify(pickState(cloud)) !== stableStringify(pickState(s))) pushToCloud(s);
    }, 500);
  }, [players, globalTeamNames, sessionsByDate, sessionDate, cards, seasons, gkFieldProfiles, labuConfig, ready, authed, syncTick]); // eslint-disable-line

  useEffect(() => {
    const key = ensureSunday(sessionDate);
    setSessionsByDate(prev => {
      const base = prev[key] ?? emptySession();
      if (base.teamNames && base.teamNames.A && base.teamNames.B && base.teamNames.C) return prev;
      let donor: Record<TeamId, string> | null = null;
      const keys = Object.keys(prev).sort();
      const tgt = new Date(key).getTime();
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i]; const t = new Date(k).getTime(); if (t === tgt) continue;
        const tn = prev[k]?.teamNames;
        if (tn && tn.A && tn.B && tn.C) { donor = tn as any; break; }
      }
      const useTN = donor || globalTeamNames;
      return { ...prev, [key]: { ...base, teamNames: { A: useTN.A, B: useTN.B, C: useTN.C, D: useTN.D || globalTeamNames.D } } };
    });
  }, [sessionDate]); // eslint-disable-line

  useEffect(() => {
    const key = ensureSunday(sessionDate);
    setSessionsByDate(prev => {
      const base = prev[key] ?? emptySession();
      const matches = asArray<Match>(base.matches, []);
      let changed = false;

      const pickOneGK = (tid: TeamId): string | null => {
        const ids = asArray(base.rosters[tid], []);
        const gkIds = ids.filter(pid => posOf(pid, base) === "GK");
        return gkIds.length === 1 ? gkIds[0] : null;
      };

      const nextMatches = matches.map(m => {
        let gkH = m.gkHome ?? null;
        let gkA = m.gkAway ?? null;
        const oneHome = pickOneGK(m.home);
        const oneAway = pickOneGK(m.away);

        if (gkH == null && oneHome) { gkH = oneHome; changed = true; }
        if (gkA == null && oneAway) { gkA = oneAway; changed = true; }

        if (gkH === m.gkHome && gkA === m.gkAway) return m;
        return { ...m, gkHome: gkH, gkAway: gkA };
      });

      if (!changed) return prev;
      return { ...prev, [key]: { ...base, matches: nextMatches } };
    });
  }, [players, sessionsByDate, sessionDate]);

  const viewerFlag = getQueryFlag("viewer", "view", "readonly");
  // authed / readonly 는 위(useRealtimeJsonState 앞)에서 이미 선언됨
  const [pinInput, setPinInput] = useState("");

  const [unlocking, setUnlocking] = useState(false);

  async function unlock() {
    if (!pinInput) return alert("PIN을 입력하세요");
    if (unlocking) return;
    setUnlocking(true);
    try {
      let r = await adminLock.unlock(pinInput, false);
      if (r.status === "busy") {
        const who = r.holder_label || "다른 관리자";
        const left = Math.max(0, r.expires_in_sec);
        const ok = window.confirm(
          `🔒 지금 ${who}님이 관리자 모드를 사용 중입니다.\n` +
          `(${who}님이 잠그거나, 약 ${left}초 동안 동작이 없으면 자동으로 풀립니다)\n\n` +
          `지금 관리자 권한을 가져올까요?\n` +
          `[확인]을 누르면 ${who}님은 즉시 보기 전용으로 바뀝니다.`
        );
        if (!ok) return;
        r = await adminLock.unlock(pinInput, true);
      }
      if (r.status === "ok") setPinInput("");
      else if (r.status === "invalid_pin") alert("PIN 불일치");
      else if (r.status === "error") alert(`잠금 해제 실패: ${r.message}`);
    } finally {
      setUnlocking(false);
    }
  }
  function lock() { adminLock.release(); }

  // ===== 선수 사진 (Supabase 파일 저장소) =====
  const [photoBusy, setPhotoBusy] = useState<Record<string, boolean>>({});
  const photoBusyRef = useRef<Set<string>>(new Set()); // 같은 선수 사진을 동시에 두 번 올리는 것 방지
  async function changePlayerPhoto(playerId: string, file: File) {
    const token = adminLock.getToken();
    if (readonly || !token) return alert("관리자 모드에서만 사진을 바꿀 수 있습니다.");
    if (photoBusyRef.current.has(playerId)) return;
    photoBusyRef.current.add(playerId);
    setPhotoBusy(b => ({ ...b, [playerId]: true }));
    try {
      const url = await uploadPlayerPhoto(token, playerId, file);
      setPlayers(prev => prev.map(x => {
        if (x.id !== playerId) return x;
        markPhotoForCleanup(x.photo); // 예전 사진은 기록 저장 후 정리
        return { ...x, photo: url };
      }));
    } catch (e: any) {
      alert(`사진을 올리지 못했습니다.\n${e?.message ?? e}`);
    } finally {
      photoBusyRef.current.delete(playerId);
      setPhotoBusy(b => { const n = { ...b }; delete n[playerId]; return n; });
    }
  }
  function removePlayerPhoto(playerId: string) {
    if (readonly) return;
    setPlayers(prev => prev.map(x => {
      if (x.id !== playerId) return x;
      markPhotoForCleanup(x.photo);
      return { ...x, photo: null };
    }));
  }
  // ===== 선수 카드 (능력치 · 카드용 얼굴) =====
  const [faceBusy, setFaceBusy] = useState<Record<string, boolean>>({});
  const saveCard = (card: PlayerCardData) => {
    if (!readonly) setCards(prev => ({ ...prev, [card.playerId]: { ...card, faceUrl: prev[card.playerId]?.faceUrl } }));
  };
  function setCardFace(playerId: string, faceUrl: string | undefined) {
    const isGK = players.find(p => p.id === playerId)?.pos === "GK";
    setCards(prev => {
      const base = prev[playerId] ?? { playerId, kind: isGK ? "gk" : "field", ovr: 0, styleOverride: null };
      markPhotoForCleanup(base.faceUrl);
      return { ...prev, [playerId]: { ...base, faceUrl } };
    });
  }
  async function changeCardFace(playerId: string, file: File) {
    const token = adminLock.getToken();
    if (readonly || !token) return alert("관리자 모드에서만 사진을 바꿀 수 있습니다.");
    if (faceBusy[playerId]) return;
    setFaceBusy(b => ({ ...b, [playerId]: true }));
    try {
      setCardFace(playerId, await uploadPlayerPhoto(token, playerId, file, CARD_FACE_SIDE));
    } catch (e: any) {
      alert(`카드 얼굴을 올리지 못했습니다.\n${e?.message ?? e}`);
    } finally {
      setFaceBusy(b => ({ ...b, [playerId]: false }));
    }
  }
  function copyViewerLink() { const url = new URL(window.location.href); url.searchParams.set("viewer", "1"); navigator.clipboard?.writeText(url.toString()); alert("보기 전용 링크가 복사되었습니다"); }

  const cur: Session = useMemo(() => sessionsByDate[ensureSunday(sessionDate)] ?? emptySession(), [sessionsByDate, sessionDate]);
  // 팀명은 항상 조끼 색 고정 (빨강/노랑/초록/흰색 팀)
  const effectiveTeamNames: Record<TeamId, string> = TEAM_LABELS;

  
  // 날짜별(세션별) 포지션: 세션 오버라이드가 있으면 그 값을 우선 적용
  const posOf = (pid: string, session: Session = cur): Player["pos"] => {
    const ov = session?.posOverrides?.[pid];
    if (ov === "GK" || ov === "필드") return ov;
    return (players.find(p => p.id === pid)?.pos || "필드");
  };

const patchSession = (patch: Partial<Session>) => {
    if (readonly) return;
    setSessionsByDate(prev => {
      const key = ensureSunday(sessionDate);
      const base = prev[key] ?? emptySession();
      const next: Session = { ...base, ...patch };
      if (JSON.stringify(base) === JSON.stringify(next)) return prev;
      return { ...prev, [key]: next };
    });
  };

  const setPosOverrideForDate = (pid: string, nextPos: Player["pos"]) => {
    if (readonly) return;
    patchSession({
      posOverrides: (() => {
        const base = { ...(cur.posOverrides || {}) } as Record<string, Player["pos"]>;
        const globalPos = (players.find(p => p.id === pid)?.pos || "필드") as Player["pos"];
        if (nextPos === globalPos) {
          delete base[pid];
        } else {
          base[pid] = nextPos;
        }
        return base;
      })()
    });
  };

  const addPlayer = (name: string) => {
    if (readonly) return;
    const nm = name.trim(); if (!nm) return;
    if (players.some(p => p.name === nm)) return alert("이미 있는 이름입니다");
    setPlayers(prev => [...prev, { id: uid(), name: nm, active: true, pos: "필드" as Player["pos"] }].sort((a, b) => collate(a.name, b.name)));
  };
  // 팀명은 조끼 색으로 고정 — updateTeamName 미사용
  const toggleRoster = (tid: TeamId, pid: string) => patchSession({
    rosters: (() => {
      const r = { ...(cur.rosters || { A: [], B: [], C: [], D: [] }) } as Record<TeamId, string[]>;
      const list = asArray<string>(r[tid], []);
      r[tid] = list.includes(pid) ? list.filter((id: string) => id !== pid) : [...list, pid];
      return r;
    })(),
    posOverrides: (() => {
      const po = { ...(cur.posOverrides || {}) } as Record<string, Player["pos"]>;
      // 팀에서 빠지면 해당 일자 포지션 오버라이드도 제거
      const list = asArray<string>((cur.rosters as Record<TeamId, string[]>)?.[tid], []);
      if (list.includes(pid)) delete po[pid];
      return po;
    })()
  });
  const setFormation = (tid: TeamId, f: FormationKey) =>
    patchSession({ formations: { ...(cur.formations || { A: "1-2-1", B: "1-2-1", C: "1-2-1", D: "1-2-1" }), [tid]: f } });

  const toggleConfirmTeamView = (tid: TeamId) => {
    if (readonly) return;
    const curr = cur.rosterViewConfirmed?.[tid] ?? false;
    patchSession({ rosterViewConfirmed: { ...(cur.rosterViewConfirmed || { A: false, B: false, C: false, D: false }), [tid]: !curr } });
  };

  /** 자동 팀 구성 확정: 현재 날짜 명단만 바꾸고 경기 기록(matches, matchStats)은 건드리지 않는다 */
  const applyBuiltTeams = (r: TeamBuildResult) => {
    if (readonly) return;
    const matches = asArray<Match>(cur.matches, []);
    const hasRoster = TEAM_IDS.some(t => asArray(cur.rosters?.[t], []).length > 0);
    if ((hasRoster || matches.length > 0) && !window.confirm(
      `${ensureSunday(sessionDate)}에 이미 ${[hasRoster && "명단", matches.length > 0 && `경기 기록 ${matches.length}개`].filter(Boolean).join("과 ")}가 있습니다.\n` +
      `명단을 새로 바꿀까요? 경기 기록은 지워지지 않습니다.`
    )) return;
    const byTeam = <T,>(fn: (tid: TeamId, i: number) => T) =>
      Object.fromEntries(TEAM_IDS.map((t, i) => [t, fn(t, i)])) as Record<TeamId, T>;
    patchSession({
      rosters: byTeam((_, i) => r.rosters[i] ?? []),
      // 흰색 팀 경기가 이미 있으면 그 기록의 순위 계산이 바뀌지 않게 유지
      hasTeamD: r.rosters.length === 4 || matches.some(m => m.home === "D" || m.away === "D"),
      posOverrides: Object.fromEntries(r.fieldGkIds.map(id => [id, "필드" as const])),
      rosterViewConfirmed: byTeam((_, i) => i < r.rosters.length),
      // 용병 자리까지 보이도록 용병 포함 인원에 맞는 포메이션으로
      formations: byTeam((t, i) => {
        const now = cur.formations?.[t] ?? "1-2-1", n = r.headcounts[i] ?? 0;
        if (n >= 6) return "2-2-2";
        if (n === 5) return "2-2-1";
        return now === "2-2-1" || now === "2-2-2" ? "1-2-1" : now;
      }),
    });
    setGkFieldProfiles(prev => ({ ...prev, ...r.gkProfiles }));
    if (teamComposeHidden) toggleTeamCompose();
    setPage(2);
  };

  const updateMatch = (id: string, patch: Partial<Match>, opts?: { reevalGK?: boolean }) => {
    if (readonly) return;
    patchSession({
      matches: asArray<Match>(cur.matches, []).map(m => {
        if (m.id !== id) return m;

        const teamChangedHome = Object.prototype.hasOwnProperty.call(patch, "home");
        const teamChangedAway = Object.prototype.hasOwnProperty.call(patch, "away");

        const nextHome = (teamChangedHome ? (patch.home as TeamId) : m.home);
        const nextAway = (teamChangedAway ? (patch.away as TeamId) : m.away);

        let nextGKHome = (Object.prototype.hasOwnProperty.call(patch, "gkHome") ? (patch.gkHome ?? null) : m.gkHome ?? null);
        let nextGKAway = (Object.prototype.hasOwnProperty.call(patch, "gkAway") ? (patch.gkAway ?? null) : m.gkAway ?? null);

        const pickOneGK = (tid: TeamId): string | null => {
          const ids = asArray<string>((cur.rosters as Record<TeamId, string[]>)[tid], []);
          const gkIds = ids.filter(pid => posOf(pid, cur) === "GK");
          return gkIds.length === 1 ? gkIds[0] : null;
        };

        if (opts?.reevalGK && teamChangedHome && nextGKHome !== "") {
          const auto = pickOneGK(nextHome);
          const rosterHome = asArray<string>((cur.rosters as Record<TeamId, string[]>)[nextHome], []);
          const isCurrentValid = nextGKHome ? rosterHome.includes(nextGKHome) && (posOf(nextGKHome, cur) === "GK") : false;
          if (auto) nextGKHome = auto;
          else if (!isCurrentValid) nextGKHome = null;
        }

        if (opts?.reevalGK && teamChangedAway && nextGKAway !== "") {
          const auto = pickOneGK(nextAway);
          const rosterAway = asArray<string>((cur.rosters as Record<TeamId, string[]>)[nextAway], []);
          const isCurrentValid = nextGKAway ? rosterAway.includes(nextGKAway) && (posOf(nextGKAway, cur) === "GK") : false;
          if (auto) nextGKAway = auto;
          else if (!isCurrentValid) nextGKAway = null;
        }

        return { ...m, ...patch, home: nextHome, away: nextAway, gkHome: nextGKHome, gkAway: nextGKAway };
      })
    });
  };

  const addMatch = () => {
    const matches = asArray<Match>(cur.matches, []);
    let maxSeq = 0; matches.forEach(m => { if (m.seq && m.seq > maxSeq) maxSeq = m.seq; });
    const nextSeq = maxSeq + 1;

    // 실제 선수 명단이 등록된 팀 목록(등록된 팀만 자동 편성 대상)
    const activeTeams = getActiveTeamsSafe(cur);
    const registeredTeams = activeTeams.filter(
      tid => asArray<string>((cur.rosters as Record<TeamId, string[]>)?.[tid], []).length > 0
    );

    let home: TeamId = "A";
    let away: TeamId = "B";

    if (registeredTeams.length === 2) {
      // ── 2팀 등록: 1경기 진영을 기준으로 2경기부터 번갈아 자동 편성 ──
      const firstMatch = matches.find(m => m.seq === 1) || matches[0];
      const baseHome = firstMatch ? firstMatch.home : registeredTeams[0];
      const baseAway = firstMatch ? firstMatch.away : registeredTeams[1];
      // 2경기부터 홈/원정을 번갈아(swap) 채움 (2경기=반전, 3경기=원래, ...)
      const swap = (nextSeq % 2 === 0);
      home = swap ? baseAway : baseHome;
      away = swap ? baseHome : baseAway;
    } else if (nextSeq >= 4 && nextSeq <= 9) {
      // ── 3팀 등록: 1~3경기 진영을 3경기 주기로 반복 자동 편성 ──
      const baseSeq: number = ((nextSeq - 1) % 3) + 1;
      const baseMatch = matches.find(m => m.seq === baseSeq);
      if (baseMatch) {
        home = baseMatch.home;
        away = baseMatch.away;
      }
    }

    patchSession({ matches: [...matches, { id: uid(), seq: nextSeq, home, away, hg: 0, ag: 0, gkHome: null, gkAway: null }] });
  };

  const deleteMatch = (id: string) => patchSession({ matches: asArray<Match>(cur.matches, []).filter(m => m.id !== id) });
  const getDefAwardArray = (val: any): string[] => {
  if (Array.isArray(val)) return val.filter(Boolean);
  if (typeof val === "string" && val) return [val];
  return [];
};

const setDefLegacy = (tid: TeamId, pid: string | null) => {
  if (readonly) return;
  patchSession({
    defAwards: {
      ...(cur.defAwards || { A: null, B: null, C: null, D: null } as any),
      [tid]: pid
    }
  });
};

const setDefNew = (tid: TeamId, slot: 0 | 1, pid: string | null) => {
  if (readonly) return;
  const curVal = (cur.defAwards || ({} as any))[tid];
  const arr = getDefAwardArray(curVal);
  const next = [...arr];
  if (!pid) {
    // clear slot
    next.splice(slot, 1);
  } else {
    next[slot] = pid;
  }
  // compact + dedupe while preserving order
  const seen = new Set<string>();
  const compact = next.filter(Boolean).filter(id => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, 2);

  patchSession({
    defAwards: {
      ...(cur.defAwards || { A: null, B: null, C: null, D: null } as any),
      [tid]: compact
    }
  });
};

const isNewDefRule = isoOnOrAfter(sessionDate, DEF_AWARD_RULE_CUTOFF_ISO);

const setGkAward = (pid: string | null) => {
  if (readonly) return;
  patchSession({ gkAward: pid });
};

  const setMatchStat = (mid: string, pid: string, field: "goals" | "assists", value: number) => {
    if (readonly) return;
    const row = { ...(cur.matchStats?.[mid] || {}) } as MatchStats;
    const curv = row[pid] || { goals: 0, assists: 0 };
    row[pid] = { ...curv, [field]: value } as any;
    patchSession({ matchStats: { ...cur.matchStats, [mid]: row } });
  };

  function calcScores(session: Session, dateKey?: string) {
    const out: Record<string, any> = {};
    const teamNamesUse = TEAM_LABELS; // 팀명 항상 조끼 색 고정

    const teamOf = (pid: string): TeamId | "-" =>
      (session.rosters.A || []).includes(pid) ? "A" :
      (session.rosters.B || []).includes(pid) ? "B" :
      (session.rosters.C || []).includes(pid) ? "C" :
      (session.rosters.D || []).includes(pid) ? "D" : "-";

    const resolvePid = (key: string): string | null => {
      if (!key) return null;
      if (players.some(p => p.id === key)) return key;
      const byName = players.find(p => p.name === key);
      return byName ? byName.id : null;
    };

    const sessionISO = ensureSunday(dateKey || sessionDate);
    const isNewRuleForThisSession = isoOnOrAfter(sessionISO, DEF_AWARD_RULE_CUTOFF_ISO);

    const defAwardIdsForTeam = (team: TeamId): string[] => {
      const v: any = (session.defAwards as any)?.[team];
      if (Array.isArray(v)) return v.filter(Boolean).map((x: any) => resolvePid(String(x)) || String(x));
      if (typeof v === "string" && v) return [resolvePid(String(v)) || String(v)];
      return [];
    };

    const defPoints = (team: TeamId | "-", pid: string): number => {
      if (team === "-") return 0;
      const ids = defAwardIdsForTeam(team);
      if (!isNewRuleForThisSession) {
        // 과거(컷오프 이전): 팀당 1명 2점
        const one = ids[0] || null;
        return one === pid ? 2 : 0;
      }
      // 2026-02-08부터: 2명 선택 시 각 1점, 1명만 선택 시 2점
      if (ids.length === 1) return ids[0] === pid ? 2 : 0;
      return ids.includes(pid) ? 1 : 0;
    };

    const standings = computeStandings(session.matches);
    const activeTeams = getActiveTeamsSafe(session as any);
    const teamBonusByTeam = computeTeamBonus(standings.filter(r => activeTeams.includes(r.team)), (session as any)?.hasTeamD || false);
    const hasMatches = Array.isArray(session.matches) && session.matches.length > 0;

    const gkWins: Record<string, number> = {};
    asArray<Match>(session.matches, []).forEach(m => {
      const hg = asNumber(m.hg, 0), ag = asNumber(m.ag, 0);
      if (hg > ag && m.gkHome) { const gid = resolvePid(String(m.gkHome)) || String(m.gkHome); gkWins[gid] = (gkWins[gid] || 0) + 1; }
      if (ag > hg && m.gkAway) { const gid = resolvePid(String(m.gkAway)) || String(m.gkAway); gkWins[gid] = (gkWins[gid] || 0) + 1; }
    });

    const teamGKs: Record<TeamId, string[]> = { A: [], B: [], C: [], D: [] };
    TEAM_IDS.forEach(tid => {
      teamGKs[tid] = asArray<string>((session.rosters as Record<TeamId, string[]>)[tid], []).filter(pid => {
        const ov = session?.posOverrides?.[pid];
        const eff = (ov === "GK" || ov === "필드") ? ov : (players.find(p => p.id === pid)?.pos || "필드");
        return eff === "GK";
      });
    });

    asArray<Match>(session.matches, []).forEach(m => {
      const ms = session.matchStats?.[m.id] || {};
      Object.entries(ms).forEach(([pidKey, s]) => {
        const pid = resolvePid(pidKey);
        if (!pid) return;
        const base = out[pid] || { goals: 0, assists: 0, cleansheets: 0 };
        out[pid] = {
          goals: base.goals + asNumber((s as any).goals, 0),
          assists: base.assists + asNumber((s as any).assists, 0),
          cleansheets: base.cleansheets
        };
      });
      if (asNumber(m.ag, 0) === 0 && m.gkHome) {
        const gid = resolvePid(String(m.gkHome)) || String(m.gkHome);
        const b = out[gid] || { goals: 0, assists: 0, cleansheets: 0 };
        out[gid] = { ...b, cleansheets: (b.cleansheets || 0) + 1 };
      }
      if (asNumber(m.hg, 0) === 0 && m.gkAway) {
        const gid = resolvePid(String(m.gkAway)) || String(m.gkAway);
        const b = out[gid] || { goals: 0, assists: 0, cleansheets: 0 };
        out[gid] = { ...b, cleansheets: (b.cleansheets || 0) + 1 };
      }
    });

    // 경기가 실제로 있었던 날만 로스터 선수를 집계에 포함
    // (경기 없이 명단만 짜놓은 날은 점수/days 모두 카운트하지 않음)
    if (hasMatches) {
      TEAM_IDS.forEach(tid => asArray<string>((session.rosters as Record<TeamId, string[]>)[tid], []).forEach(pid => { if (!out[pid]) out[pid] = { goals: 0, assists: 0, cleansheets: 0 }; }));
    }

    const collator = new Intl.Collator("ko-KR", { sensitivity: "base", numeric: true });
    Object.keys(out).forEach(pid => {
      const team = teamOf(pid);
      const isGK = (() => {
      const ov = session?.posOverrides?.[pid];
      const eff = (ov === "GK" || ov === "필드") ? ov : (players.find(p => p.id === pid)?.pos || "필드");
      return eff === "GK";
    })();
            const def = defPoints(team as any, pid);

      let teamBonus = 0;
      if (team !== "-" && hasMatches) {
        if (isGK) {
          const gks = teamGKs[team];
          if (gks.length <= 1) {
            teamBonus = teamBonusByTeam[team] || 0;
          } else {
            // ✅ GK 2명 이상: 승리 횟수 → 클린시트 순으로 등수 산정
            // 동률이면 같은 점수, 1등:4점 / 2등:2점 / 3등:1점
            const gkWinsCount = (Object as any).fromEntries(gks.map((id: string) => [id, gkWins[id] || 0]));
            const gkCSCount   = (Object as any).fromEntries(gks.map((id: string) => [id, asNumber(out[id]?.cleansheets, 0)]));

            // 순위 점수표: 등수별 base 점수
            const RANK_SCORES = [4, 2, 1]; // 1등, 2등, 3등(이하 동일)

            // 정렬 후 그룹핑: 승리 동률 → 클린시트 동률이면 같은 그룹
            const sorted = [...gks].sort((a, b) =>
              (gkWinsCount[b] - gkWinsCount[a]) ||
              (gkCSCount[b]   - gkCSCount[a])
            );

            // 각 GK에게 등수 점수 부여 (동률이면 같은 점수)
            const gkScore: Record<string, number> = {};
            let i = 0;
            while (i < sorted.length) {
              const cur_id = sorted[i];
              // 같은 그룹 찾기 (승리·클린시트 모두 동일)
              let j = i + 1;
              while (
                j < sorted.length &&
                gkWinsCount[sorted[j]] === gkWinsCount[cur_id] &&
                gkCSCount[sorted[j]]   === gkCSCount[cur_id]
              ) j++;
              // i~j-1 범위가 동률 그룹 → 그룹 내 최고 등수 점수 부여
              const rankScore = RANK_SCORES[Math.min(i, RANK_SCORES.length - 1)];
              for (let k = i; k < j; k++) gkScore[sorted[k]] = rankScore;
              i = j;
            }

            teamBonus = gkScore[pid] ?? 0;
          }
        } else {
          teamBonus = teamBonusByTeam[team] || 0;
        }
      }

      // 키퍼상 +1점 (gkAward로 선택된 선수)
      const gkAwardPid = session.gkAward ? (resolvePid(session.gkAward) || session.gkAward) : null;
      const gkAwardPoint = (gkAwardPid === pid) ? 1 : 0;

      const total = out[pid].goals + out[pid].assists + out[pid].cleansheets + def + teamBonus + gkAwardPoint;
      out[pid] = {
        ...out[pid],
        def, teamBonus, gkAwardPoint, total,
        name: players.find(p => p.id === pid)?.name || "?",
        team,
        teamName: team === "-" ? "-" : teamNamesUse[team]
      };
    });
    return out;
  }

  // ===== 라부 · 라이브 능력치 (저장하지 않고 경기 기록에서 매번 계산) =====
  const labuTimelines = useMemo(
    () => computeLabu({ sessionsByDate, players, cards, labuConfig, scoresOf: calcScores }),
    [sessionsByDate, cards, labuConfig, players] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const getLiveCard = useMemo(
    () => makeGetLiveCard(players, cards, labuConfig, labuTimelines),
    [players, cards, labuConfig, labuTimelines]
  );

  const dailyScores = useMemo(() => calcScores(cur, sessionDate), [cur, players, globalTeamNames, sessionDate]);
  const sortedDaily = useMemo(
    () => Object.entries(dailyScores).map(([pid, v]: any) => ({ id: pid, ...v })).sort((a, b) => b.total - a.total || collate(a.name, b.name)),
    [dailyScores, collate]
  );

  // ✅ 팀에 GK가 2명 이상인 경우: '오늘의 개인 순위'에서 GK는 팀명을 숨김
  const hideTeamNameForGKIds = useMemo(() => {
    const hidden = new Set<string>();
    try {
      const activeTeams = getActiveTeamsSafe(typeof cur !== "undefined" ? cur : undefined);
      activeTeams.forEach((tid: TeamId) => {
        const roster = asArray(cur.rosters?.[tid], []);
        const gkIds = roster.filter(pid => posOf(pid, cur) === "GK");
        if (gkIds.length >= 2) gkIds.forEach(id => hidden.add(id));
      });
    } catch {}
    return hidden;
  }, [cur, players]);

  // 여러 팀 명단에 함께 들어 있는 GK(진영 고정) — 포메이션 제목의 팀 평균 OVR 에서 제외
  const sharedGkIds = useMemo(() => {
    const all = TEAM_IDS.flatMap(t => [...new Set(asArray<string>(cur.rosters?.[t], []))]);
    return new Set(all.filter((pid, i) => all.indexOf(pid) !== i && posOf(pid, cur) === "GK"));
  }, [cur, players]); // eslint-disable-line react-hooks/exhaustive-deps

  // ===== 시즌/기간 선택(전체 순위/랭킹 보드용) =====
  const allSessionKeysSorted = useMemo(() => Object.keys(sessionsByDate).sort((a, b) => a.localeCompare(b)), [sessionsByDate]);

  // 최신 시즌이 위로. 어느 시즌에도 없는 날짜가 있으면 "미지정"도 선택 가능
  const availableSeasons = useMemo(() => {
    const list = sortSeasonsDesc(seasons).map(s => ({ id: s.id, name: s.name }));
    if (allSessionKeysSorted.some(k => seasonIdFromISO(k, seasons) === UNASSIGNED_SEASON))
      list.push({ id: UNASSIGNED_SEASON, name: UNASSIGNED_SEASON });
    return list;
  }, [seasons, allSessionKeysSorted]);
  const statsSeason = availableSeasons.some(s => s.id === pickedSeason)
    ? pickedSeason : defaultSeasonId(toISO(new Date()), seasons);

  useEffect(() => {
    // 기간 기본값: 전체 기간
    if (allSessionKeysSorted.length === 0) return;
    const minK = allSessionKeysSorted[0];
    const maxK = allSessionKeysSorted[allSessionKeysSorted.length - 1];
    if (!statsRangeStart) setStatsRangeStart(minK);
    if (!statsRangeEnd) setStatsRangeEnd(maxK);
  }, [allSessionKeysSorted]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredSessionEntries = useMemo(() => {
    const entries = Object.entries(sessionsByDate) as [string, Session][];
    if (statsFilterMode === "season") {
      return entries.filter(([k]) => seasonIdFromISO(k, seasons) === statsSeason);
    }
    if (statsFilterMode === "range") {
      const start = statsRangeStart || (allSessionKeysSorted[0] || "0000-01-01");
      const end = statsRangeEnd || (allSessionKeysSorted[allSessionKeysSorted.length - 1] || "9999-12-31");
      const s = start <= end ? start : end;
      const e = start <= end ? end : start;
      return entries.filter(([k]) => k >= s && k <= e);
    }
    return entries;
  }, [sessionsByDate, statsFilterMode, statsSeason, statsRangeStart, statsRangeEnd, seasons, allSessionKeysSorted]);

  const filterLabel = useMemo(() => {
    if (statsFilterMode === "season") return availableSeasons.find(s => s.id === statsSeason)?.name ?? statsSeason;
    if (statsFilterMode === "range") {
      const start = statsRangeStart || (allSessionKeysSorted[0] || "");
      const end = statsRangeEnd || (allSessionKeysSorted[allSessionKeysSorted.length - 1] || "");
      return start && end ? `${start} ~ ${end}` : "";
    }
    return "전체";
  }, [statsFilterMode, statsSeason, statsRangeStart, statsRangeEnd, availableSeasons, allSessionKeysSorted]);


  const cumulativeScores = useMemo(() => {
    const agg: Record<string, any> = {};
    Object.entries(sessionsByDate).forEach(([dateKey, s]) => {
      // 경기가 없는 날(미리 명단만 짠 날)은 집계에서 완전 제외
      const hasMatches = Array.isArray(s.matches) && s.matches.length > 0;
      if (!hasMatches) return;
      const sc = calcScores(s, dateKey);
      const present = new Set<string>();
      TEAM_IDS.forEach(t => asArray(s.rosters[t], []).forEach(pid => present.add(pid)));
      Object.entries(sc).forEach(([pid, v]: any) => {
        const b = agg[pid] || { goals: 0, assists: 0, cleansheets: 0, def: 0, teamBonus: 0, gkAwardPoint: 0, total: 0, days: 0, name: v.name, teamName: v.teamName, _dates: [] as string[] };
        agg[pid] = {
          ...b,
          goals: b.goals + v.goals, assists: b.assists + v.assists, cleansheets: b.cleansheets + v.cleansheets,
          def: b.def + v.def, teamBonus: b.teamBonus + v.teamBonus,
          gkAwardPoint: (b.gkAwardPoint || 0) + (v.gkAwardPoint || 0),
          total: b.total + v.total,
          days: b.days + (present.has(pid) ? 1 : 0),
          _dates: [...b._dates, dateKey]
        };
      });
      present.forEach(pid => { if (!agg[pid]) agg[pid] = { goals: 0, assists: 0, def: 0, teamBonus: 0, gkAwardPoint: 0, total: 0, days: 1, name: "?", teamName: "", _dates: [dateKey] }; });
    });
    return agg;
  }, [sessionsByDate, players, globalTeamNames]);

  const sortedCumulative = useMemo(
    () => Object.entries(cumulativeScores).map(([pid, v]: any) => ({
        id: pid, ...v, average: v.days > 0 ? Math.round((v.total / v.days) * 100) / 100 : 0
      }))
      .sort((a, b) => b.total - a.total || collate(a.name, b.name)),
    [cumulativeScores, collate]
  );

  // ===== 필터 적용 누적 집계(전체 순위/랭킹 보드 전용) =====
  const cumulativeScoresFiltered = useMemo(() => {
    const agg: Record<string, any> = {};
    filteredSessionEntries.forEach(([dateKey, s]) => {
      // 경기가 없는 날(미리 명단만 짠 날)은 집계에서 완전 제외
      const hasMatches = Array.isArray(s.matches) && s.matches.length > 0;
      if (!hasMatches) return;
      const sc = calcScores(s, dateKey);
      const present = new Set<string>();
      TEAM_IDS.forEach(t => asArray(s.rosters[t], []).forEach(pid => present.add(pid)));
      Object.entries(sc).forEach(([pid, v]: any) => {
        const b = agg[pid] || { goals: 0, assists: 0, cleansheets: 0, def: 0, teamBonus: 0, gkAwardPoint: 0, total: 0, days: 0, name: v.name, teamName: v.teamName, _dates: [] as string[] };
        agg[pid] = {
          ...b,
          goals: b.goals + v.goals, assists: b.assists + v.assists, cleansheets: b.cleansheets + v.cleansheets,
          def: b.def + v.def, teamBonus: b.teamBonus + v.teamBonus,
          gkAwardPoint: (b.gkAwardPoint || 0) + (v.gkAwardPoint || 0),
          total: b.total + v.total,
          days: b.days + (present.has(pid) ? 1 : 0),
          _dates: [...b._dates, dateKey]
        };
      });
      present.forEach(pid => { if (!agg[pid]) agg[pid] = { goals: 0, assists: 0, def: 0, teamBonus: 0, gkAwardPoint: 0, total: 0, days: 1, name: "?", teamName: "", _dates: [dateKey] }; });
    });
    return agg;
  }, [filteredSessionEntries, players, globalTeamNames]);

  const sortedCumulativeFiltered = useMemo(
    () => Object.entries(cumulativeScoresFiltered).map(([pid, v]: any) => ({
        id: pid, ...v, average: v.days > 0 ? Math.round((v.total / v.days) * 100) / 100 : 0
      }))
      .sort((a, b) => b.total - a.total || collate(a.name, b.name)),
    [cumulativeScoresFiltered, collate]
  );

  const sortedCumulativeFilteredSorted = useMemo(() => {
    const key = overallSortKey;
    const dir = overallSortDir;
    const list = [...sortedCumulativeFiltered];
    list.sort((a: any, b: any) => {
      const av = asNumber(a[key], 0);
      const bv = asNumber(b[key], 0);
      if (av === bv) return collate(a.name, b.name);
      return dir === "desc" ? (bv - av) : (av - bv);
    });
    return list;
  }, [sortedCumulativeFiltered, overallSortKey, overallSortDir, collate]);


  const matchesSorted = useMemo(() => [...asArray<Match>(cur.matches, [])].sort((a, b) => (b.seq || 0) - (a.seq || 0)), [cur.matches]);

  function top5RankingFrom(baseList: any[], type: "goals" | "assists" | "def" | "cleansheets" | "teamBonus" | "total") {
    let sorted = [...baseList];

    if (type === "cleansheets") {
      sorted = sorted.filter(p => players.find(pl => pl.id === p.id)?.pos === "GK");
    }

    // ✅ 0점(또는 0기록) 선수는 랭킹 보드에서 제외
    sorted = sorted.filter(p => asNumber(p[type], 0) > 0);
    sorted.sort((a, b) => (b[type] || 0) - (a[type] || 0));
    if (sorted.length === 0) return [];

    const ranked: any[] = [];
    let currentRank = 1;
    let prevScore: number | null = null;
    let count = 0;

    for (let i = 0; i < sorted.length; i++) {
      const score = sorted[i][type] || 0;
      count++;
      if (prevScore === null) currentRank = 1;
      else if (score < prevScore) currentRank = count;
      ranked.push({ ...sorted[i], rank: currentRank });
      prevScore = score;
    }
    return ranked.filter(r => r.rank <= 5);
  }

  function top5Ranking(type: "goals" | "assists" | "def" | "cleansheets" | "teamBonus" | "total") {
    // 랭킹 보드에서는 필터(시즌/기간) 적용된 누적 집계 기준으로 Top5 산출
    return top5RankingFrom(sortedCumulativeFiltered, type);
  }


  const [cardModalId, setCardModalId] = useState<string | null>(null);
  const cardModalPlayer = players.find(p => p.id === cardModalId);
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const selectedPlayerData = selectedPlayerId
    ? sortedCumulative.find(p => p.id === selectedPlayerId)
    : null;

  const radarData = selectedPlayerData
    ? [
        { stat: "Goals", value: selectedPlayerData.goals },
        { stat: "Assists", value: selectedPlayerData.assists },
        { stat: "Defense", value: selectedPlayerData.def },
        { stat: "CS", value: selectedPlayerData.cleansheets },
        { stat: "Team", value: selectedPlayerData.teamBonus },
      ]
    : [];

  const sparklineData = useMemo(() => {
    if (!selectedPlayerId) return [];
    const entries = Object.entries(sessionsByDate).sort(([a], [b]) => a.localeCompare(b));
    return entries.map(([dateKey, s]) => {
      const sc = calcScores(s, dateKey);
      const row = sc[selectedPlayerId] || { total: 0 };
      return { date: dateKey.slice(5), total: row.total };
    });
  }, [sessionsByDate, selectedPlayerId]);

  const globalMaxValue = useMemo(() => {
    if (sortedCumulative.length === 0) return 10;
    return Math.max(
      ...sortedCumulative.flatMap(p => [
        p.goals, p.assists, p.def, p.teamBonus, p.cleansheets
      ])
    );
  }, [sortedCumulative]);

  return (
    <div className="wrap" data-theme={theme}>

      {/* ===== 월드컵 테마 전용 헤더 ===== */}
      {theme === "worldcup" && (() => {
        // flagcdn.com 2글자 ISO 코드 → 국기 이미지 URL
        const flagUrl = (code: string) =>
          `https://flagcdn.com/w40/${code.toLowerCase()}.png`;

        const row1: [string, string][] = [
          ["us","USA"],["mx","MEX"],["ca","CAN"],["br","BRA"],["ar","ARG"],
          ["de","GER"],["fr","FRA"],["es","ESP"],["pt","POR"],["it","ITA"],
          ["gb","ENG"],["nl","NED"],["be","BEL"],["cr","CRC"],["jp","JPN"],
          ["kr","KOR"],["au","AUS"],["ma","MAR"],["sn","SEN"],["ng","NGA"],
          ["cl","CHI"],["co","COL"],["pe","PER"],["uy","URU"],["ch","SUI"],
          ["se","SWE"],["dk","DEN"],["pl","POL"],["hr","CRO"],["rs","SRB"],
        ];
        const row2: [string, string][] = [
          ["pt","POR"],["de","GER"],["fr","FRA"],["br","BRA"],["ar","ARG"],
          ["es","ESP"],["jp","JPN"],["kr","KOR"],["ma","MAR"],["us","USA"],
          ["mx","MEX"],["ca","CAN"],["be","BEL"],["nl","NED"],["co","COL"],
          ["cl","CHI"],["au","AUS"],["se","SWE"],["pl","POL"],["sn","SEN"],
          ["uy","URU"],["it","ITA"],["gb","ENG"],["ng","NGA"],["cr","CRC"],
          ["dk","DEN"],["ch","SUI"],["hr","CRO"],["rs","SRB"],["pe","PER"],
        ];
        const FlagItem = ({ code, name }: { code: string; name: string }) => (
          <span className="wc-flag">
            <img
              src={flagUrl(code)}
              alt={name}
              width={40}
              height={27}
              loading="lazy"
              onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
            />
            <span className="wc-flag-label">{name}</span>
          </span>
        );
        // 무한스크롤: 두 벌 복제
        const makeRow = (arr: [string, string][]) =>
          [...arr, ...arr].map(([code, name], i) => (
            <FlagItem key={`${code}-${i}`} code={code} name={name} />
          ));

        return (
          <div className="wc-hero">
            {/* 상단 국기 띠 */}
            <div className="wc-flags-track">
              <div className="wc-flags-inner">{makeRow(row1)}</div>
            </div>

            {/* 메인 히어로 */}
            <div className="wc-hero-body">
              <div className="wc-trophy">🏆</div>
              <div className="wc-hero-text">
                <div className="wc-year">FIFA WORLD CUP 2026™</div>
                <h1 className="wc-title">골딘 풋살 리그</h1>
                <div className="wc-subtitle">USA · CANADA · MEXICO &nbsp;|&nbsp; 2026.06.11 – 07.19</div>
              </div>
              <div className="wc-trophy wc-trophy-r">⚽</div>
            </div>

            {/* 하단 국기 띠 (역방향) */}
            <div className="wc-flags-track wc-flags-track-rev">
              <div className="wc-flags-inner wc-flags-inner-rev">{makeRow(row2)}</div>
            </div>
          </div>
        );
      })()}

      {theme !== "worldcup" && (
        <header className="app-header">
          <div className="app-brand">
            <span className="app-logo">⚽</span>
            <div className="app-brand-text">
              <span className="app-title">골딘 풋살 리그</span>
              <span className="app-sub">기록 · 집계</span>
            </div>
          </div>
          {/* 테마 토글 */}
          <div className="theme-toggle">
            <button
              className={theme === "goldin" ? "seg on" : "seg"}
              onClick={() => { setTheme("goldin"); localStorage.setItem("app-theme", "goldin"); }}
            >골딘</button>
            <button
              className={(theme as string) === "worldcup" ? "seg on wc" : "seg"}
              onClick={() => { setTheme("worldcup"); localStorage.setItem("app-theme", "worldcup"); }}
            >🌍 월드컵</button>
          </div>
        </header>
      )}

      {theme === "worldcup" && (
        <div className="theme-toggle theme-toggle-wc">
          <button
            className={(theme as string) === "goldin" ? "seg on" : "seg"}
            onClick={() => { setTheme("goldin"); localStorage.setItem("app-theme", "goldin"); }}
          >골딘</button>
          <button
            className={theme === "worldcup" ? "seg on wc" : "seg"}
            onClick={() => { setTheme("worldcup"); localStorage.setItem("app-theme", "worldcup"); }}
          >🌍 월드컵</button>
        </div>
      )}

      {syncStatus === "loading" && (
        <div className="sync-banner info">서버에서 기록을 불러오는 중… (불러오기 전에는 저장하지 않습니다)</div>
      )}
      {syncStatus === "load-error" && (
        <div className="sync-banner warn">
          ⚠️ 서버에서 기록을 불러오지 못했습니다. 데이터 보호를 위해 저장을 멈췄고 자동으로 다시 시도합니다.
          {syncError ? <small> ({syncError})</small> : null}
        </div>
      )}
      {syncStatus === "save-error" && authed && (
        <div className="sync-banner warn">
          ⚠️ 서버에 저장하지 못했습니다. 화면의 변경 내용은 그대로 두고 자동으로 다시 저장을 시도합니다. 이 창을 닫지 마세요.
          {syncError ? <small> ({syncError})</small> : null}
        </div>
      )}
      {syncStatus === "blocked" && (
        <div className="sync-banner warn">
          ⚠️ 데이터 보호: 기록이 크게 줄어드는 저장을 막았습니다{syncError ? ` — ${syncError}` : ""}. 새로고침해 주세요.
        </div>
      )}

      <div className="panel">
        {viewerFlag && <span className="badge-view">보기 전용</span>}
        {authed ? <>
          <span className="ok">관리자 모드{adminLock.label ? ` · ${adminLock.label}` : ""}</span>
          <div className="panel-actions">
            <button onClick={lock}>잠금</button>
            <button onClick={copyViewerLink}>링크 복사</button>
            <button onClick={exportData}>내보내기</button>
          </div>
        </> : <>
          {adminLock.status?.locked && (
            <span className="lock-badge" title="다른 관리자가 잠그거나 2분 동안 동작이 없으면 자동으로 풀립니다">
              🔒 {adminLock.status.holder_label || "다른 관리자"} 사용 중
            </span>
          )}
          <span className="label-strong">관리자 PIN</span>
          <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") unlock(); }}
            placeholder="PIN 입력" style={{ flex: "1 1 100px", minWidth: 0 }} />
          <input type="text" value={adminLock.label} onChange={e => adminLock.setLabel(e.target.value)}
            placeholder="이름(선택)" maxLength={20} style={{ flex: "0 1 96px", minWidth: 0 }} />
          <div className="panel-actions">
            <button onClick={unlock} disabled={unlocking || adminLock.checking}>{unlocking ? "확인 중…" : "잠금 해제"}</button>
            <button onClick={copyViewerLink}>링크 복사</button>
          </div>
        </>}
      </div>

      <nav className="tabs">
        <button className={page === 1 ? "tab active" : "tab"} onClick={() => setPage(1)}>선수 관리</button>
        <button className={page === 2 ? "tab active" : "tab"} onClick={() => setPage(2)}>일자별 경기 기록</button>
        <button className={page === 8 ? "tab active" : "tab"} onClick={() => setPage(8)}>자동 팀 구성</button>
        <button className={page === 3 ? "tab active" : "tab"} onClick={() => setPage(3)}>전체 순위</button>
        <button className={page === 5 ? "tab active" : "tab"} onClick={() => setPage(5)}>랭킹 보드</button>
        <button className={page === 4 ? "tab active" : "tab"} onClick={() => setPage(4)}>선수 분석</button>
        <button className={page === 6 ? "tab active" : "tab"} onClick={() => setPage(6)}>선수 카드</button>
        <button className={page === 7 ? "tab active" : "tab"} onClick={() => setPage(7)}>설정</button>
      </nav>

      {(page === 2 || page === 8) && (
        <div className="date-bar">
          <label className="label-strong">📅 날짜</label>
          <input type="date" value={ensureSunday(sessionDate)} onChange={e => setSessionDate(ensureSunday(e.target.value))} />
          <span className="hint">일요일로 자동 보정</span>
        </div>
      )}

      {page === 1 && (<>
        <section className="box">
          <h3>선수 관리</h3>
                    <AddPlayer onAdd={(nm) => addPlayer(nm)} disabled={readonly} />
          <div className="hint">선수 명단은 모든 날짜에 공통 적용됩니다.</div>
          <div className="list-scroll players-admin-grid">
            {playersSorted.map(p => (
            
              <div key={p.id} className="player-admin-item">
                {/* 사진 업로드 */}
                <div className="player-photo-col">
                  <label className="player-photo-upload" title="사진 변경">
                    {p.photo
                      ? <img src={p.photo} alt={p.name} className="player-photo-thumb" />
                      : <span className="player-photo-placeholder">{p.name.slice(0,1)}</span>
                    }
                    {photoBusy[p.id] && <span className="player-photo-busy" aria-label="사진 올리는 중" />}
                    {!readonly && (
                      <input type="file" accept="image/*" style={{ display: "none" }}
                        disabled={!!photoBusy[p.id]}
                        onChange={e => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) changePlayerPhoto(p.id, file);
                        }}
                      />
                    )}
                  </label>
                  {p.photo && !readonly && (
                    <button className="player-photo-del" title="사진 삭제"
                      disabled={!!photoBusy[p.id]}
                      onClick={() => removePlayerPhoto(p.id)}
                    >✕</button>
                  )}
                </div>
                <input
                  className="player-name-input"
                  value={p.name}
                  onChange={e => readonly ? null : setPlayers(prev => prev.map(x => x.id === p.id ? { ...x, name: e.target.value } : x))}
                  disabled={readonly}
                />
                <select
                  value={p.pos}
                  onChange={e => readonly ? null : setPlayers(prev => prev.map(x => x.id === p.id ? { ...x, pos: (e.target.value as Player['pos']) } : x))}
                  disabled={readonly}
                >
                  <option value="필드">필드</option><option value="GK">GK</option>
                </select>
                <button
                  onClick={() => readonly ? null : setPlayers(prev => prev.map(x => x.id === p.id ? { ...x, active: !x.active } : x))}
                  disabled={readonly}
                >
                  {p.active ? "활성" : "비활성"}
                </button>
              </div>
            ))}
          </div>
        </section>
        <CardEditor players={activePlayersSorted} cards={cards} readonly={readonly} busy={faceBusy}
          onSave={saveCard} onSeed={next => { if (!readonly) setCards(prev => ({ ...prev, ...next })); }}
          onFace={changeCardFace} onRemoveFace={id => { if (!readonly) setCardFace(id, undefined); }} />
      </>)}

      {/* 입력 중인 내용이 탭을 옮겨도 남도록 숨기기만 한다 */}
      <div className={page === 8 ? "" : "hidden"}>
        <TeamBuilder players={activePlayersSorted} getLiveCard={getLiveCard} readonly={readonly}
          gkFieldProfiles={gkFieldProfiles}
          onGkProfile={(pid, v) => { if (!readonly) setGkFieldProfiles(prev => ({ ...prev, [pid]: v })); }}
          teamLabels={TEAM_IDS.map(t => TEAM_LABELS[t])} dateLabel={ensureSunday(sessionDate)}
          onConfirm={applyBuiltTeams} />
      </div>

      {page === 6 && <CardGallery players={activePlayersSorted} getLiveCard={getLiveCard} />}

      {page === 7 && (<>
        <SeasonManager seasons={seasons} readonly={readonly} onChange={next => { if (!readonly) setSeasons(next); }} />
        <LabuSettings config={labuConfig} dates={allSessionKeysSorted} readonly={readonly}
          lastPlayed={allSessionKeysSorted.filter(k => (sessionsByDate[k].matches ?? []).length > 0).pop() ?? null}
          onChange={next => { if (!readonly) setLabuConfig(next); }} />
      </>)}

      {page === 2 && (
        <>
          <section className="box">
            <div className="team-compose-head">
              <h3>팀 구성</h3>
              <button
                className="btn toggle-compose"
                onClick={toggleTeamCompose}
                aria-expanded={!teamComposeHidden}
                title={teamComposeHidden ? "팀 구성 펼치기" : "팀 구성 숨기기"}
              >
                {teamComposeHidden ? "▸ 팀 구성 보기" : "▾ 팀 구성 숨기기"}
              </button>
              <label className="card-view-toggle">
                <input type="checkbox" checked={formationCardView} onChange={e => changeFormationCardView(e.target.checked)} />
                카드로 보기
              </label>
            {!cur?.hasTeamD && !teamComposeHidden && (
              <button className="btn add-team" onClick={() => {
                if (readonly) return;
                const key = ensureSunday(sessionDate);
                setSessionsByDate(prev => {
                  const base = { ...(prev[key] ?? emptySession()) };
                  base.hasTeamD = true;
                  base.rosters = { ...base.rosters, D: base.rosters?.D || [] };
                  base.defAwards = { ...base.defAwards, D: base.defAwards?.D || null };
                  base.rosterViewConfirmed = { A: base.rosterViewConfirmed?.A ?? false, B: base.rosterViewConfirmed?.B ?? false, C: base.rosterViewConfirmed?.C ?? false, D: false } as Record<TeamId, boolean>;
                  base.formations = { A: base.formations?.A ?? "1-2-1", B: base.formations?.B ?? "1-2-1", C: base.formations?.C ?? "1-2-1", D: base.formations?.D ?? "1-2-1" } as Record<TeamId, FormationKey>;
                  return { ...prev, [key]: base };
                });
              }}>+ 팀 추가</button>
            )}
            {cur?.hasTeamD && !readonly && !teamComposeHidden && (() => {
              const dMatchCount = asArray<Match>(cur.matches, []).filter(
                m => m.home === "D" || m.away === "D"
              ).length;
              return (
                <button
                  onClick={() => {
                    if (dMatchCount > 0) {
                      if (!window.confirm(
                        `흰색 팀이 포함된 경기가 ${dMatchCount}개 있습니다.\n경기 기록은 유지되지만 흰색 팀 로스터는 초기화됩니다.\n정말 삭제하시겠습니까?`
                      )) return;
                    } else {
                      if (!window.confirm("흰색 팀(D팀)을 삭제하시겠습니까?")) return;
                    }
                    const key = ensureSunday(sessionDate);
                    setSessionsByDate(prev => {
                      const base = { ...(prev[key] ?? emptySession()) };
                      base.hasTeamD = false;
                      base.rosters = { ...base.rosters, D: [] };
                      base.defAwards = { ...base.defAwards, D: null };
                      base.rosterViewConfirmed = {
                        A: base.rosterViewConfirmed?.A ?? false,
                        B: base.rosterViewConfirmed?.B ?? false,
                        C: base.rosterViewConfirmed?.C ?? false,
                        D: false,
                      } as Record<TeamId, boolean>;
                      return { ...prev, [key]: base };
                    });
                  }}
                  style={{
                    background: "#2a0808",
                    borderColor: "#6b1e1e",
                    color: "#ff8a8a",
                    fontSize: 13,
                    padding: "5px 12px",
                    marginLeft: 4,
                  }}
                >
                  🗑 흰색 팀 삭제{dMatchCount > 0 ? ` (경기 ${dMatchCount}건 포함)` : ""}
                </button>
              );
            })()}
            </div>
            {teamComposeHidden ? (
              <div className="compose-collapsed-hint" onClick={toggleTeamCompose}>
                팀 구성이 숨겨져 있습니다. <b>팀 구성 보기</b>를 눌러 다시 편집할 수 있어요.
              </div>
            ) : (
            <>
            <div className="teams-grid">
              {getActiveTeamsSafe(typeof cur !== "undefined" ? cur : undefined).map(tid => {
                const isConfirmed = Boolean(cur.rosterViewConfirmed?.[tid]);
                const sourceList = isConfirmed
                  ? activePlayersSorted.filter(p => asArray<string>((cur.rosters as Record<TeamId, string[]>)[tid], []).includes(p.id))
                  : activePlayersSorted;
                const requested = (cur.formations?.[tid] as FormationKey) || null;
                const currentRoster = asArray<string>((cur.rosters as Record<TeamId, string[]>)?.[tid], []);
                const fieldCount = currentRoster.filter(pid => posOf(pid) !== "GK").length;
                const byCount = (fieldCount >= 5 ? "2-2-1" : (fieldCount === 4 ? "1-2-1" : (fieldCount === 3 ? "1-2" : "1-2-1"))) as FormationKey;
                const formation = ((requested ?? byCount) as FormationKey);

                return (
                  <div key={tid} className="team-card">
                    <div className="row">
                      <div style={{ fontWeight: 700 }}>{effectiveTeamNames[tid]}</div>
                      <span className="team-id">{tid}</span>
                    </div>

                    <div className="row">
                      <label>포메이션:</label>
                      <select
                        value={formation}
                        onChange={e => setFormation(tid, e.target.value as FormationKey)}
                        disabled={readonly}
                      >
                        <option value="1-2-1">1-2-1</option>
                        <option value="2-2">2-2</option>
                        <option value="3-1">3-1</option>
                        <option value="2-2-1">2-2-1</option>
                        <option value="2-2-2">2-2-2</option>
                      </select>
                      <span className="hint">조끼색: {TEAM_PINNIES[tid] === "red" ? "빨강" : TEAM_PINNIES[tid] === "yellow" ? "노랑" : TEAM_PINNIES[tid] === "green" ? "초록" : "흰색"}</span>
                    </div>

                    <div className="list-scroll small">
                      {sourceList.map(p => (
                        <label key={p.id} className="checkline">
                          <input
                            type="checkbox"
                            checked={asArray<string>((cur.rosters as Record<TeamId, string[]>)[tid], []).includes(p.id)}
                            onChange={() => toggleRoster(tid, p.id)}
                            disabled={readonly}
                          />
                          {p.name} {(posOf(p.id) === "GK") && <span className="badge-gk">GK</span>}
                          {/* 날짜별 포지션 변경: GK → 필드 (해당 일자에만 적용) */}
                          {asArray<string>((cur.rosters as Record<TeamId, string[]>)[tid], []).includes(p.id) && (players.find(x => x.id === p.id)?.pos === "GK") && (
                            <select
                              className="mini-select"
                              value={posOf(p.id)}
                              onChange={e => setPosOverrideForDate(p.id, e.target.value as Player["pos"])}
                              disabled={readonly}
                              style={{ marginLeft: 8 }}
                            >
                              <option value="GK">GK</option>
                              <option value="필드">필드</option>
                            </select>
                          )}
                        </label>
                      ))}
                      {isConfirmed && sourceList.length === 0 && (
                        <div className="muted">선택된 선수가 없습니다. ‘수정’을 눌러 전체 명단에서 선택하세요.</div>
                      )}
                    </div>

                    {/* ✅ 포메이션 미리보기 */}
                    <FormationPreview
                      team={tid}
                      roster={asArray(cur.rosters[tid], [])}
                      players={players}
                      teamName={effectiveTeamNames[tid]}
                      formation={formation}
                      color={TEAM_PINNIES[tid]}
                      cards={cards}
                      posOf={(pid) => posOf(pid, cur)}
                      getLiveCard={getLiveCard}
                      showCards={formationCardView}
                      sharedGkIds={sharedGkIds}
                      onPlayerClick={isConfirmed ? setCardModalId : undefined}
                    />

                    <div className="row">
                      <button onClick={() => toggleConfirmTeamView(tid)} disabled={readonly}>
                        {isConfirmed ? "수정" : "확정"}
                      </button>
                      {isConfirmed && <span className="hint">확정된 팀원만 표시</span>}
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <label style={{ marginRight: 8 }}>🛡 수비 기여도 선정</label>

                      {/* 2026-02-08부터: 팀당 최대 2명(각 1점), 1명만 선택 시 2점 / 그 이전: 팀당 1명(2점) */}
                      {!isNewDefRule ? (
                        <select
                          value={(() => {
                            const v = (cur.defAwards as any)?.[tid];
                            return (typeof v === "string" ? v : "") as any;
                          })()}
                          onChange={e => setDefLegacy(tid, e.target.value || null)}
                          disabled={readonly}
                        >
                          <option value="">(선택 없음)</option>
                          {asArray(cur.rosters[tid], []).map(pid => {
                            const name = players.find(p => p.id === pid)?.name || pid;
                            return <option key={pid} value={pid}>{name}</option>;
                          })}
                        </select>
                      ) : (
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          {([0, 1] as const).map((slot) => {
                            const arr = getDefAwardArray((cur.defAwards as any)?.[tid]);
                            const val = (arr[slot] || "") as any;
                            return (
                              <select
                                key={slot}
                                value={val}
                                onChange={e => setDefNew(tid, slot, e.target.value || null)}
                                disabled={readonly}
                              >
                                <option value="">{slot === 0 ? "(1번 선택)" : "(2번 선택)"}</option>
                                {asArray(cur.rosters[tid], []).map(pid => {
                                  const name = players.find(p => p.id === pid)?.name || pid;
                                  return <option key={pid} value={pid}>{name}</option>;
                                })}
                              </select>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 🧤 키퍼상: 전체 GK 포지션 선수 중 1명 선택 */}
            {matchesSorted.length > 0 && (
              <div className="row" style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--line)", alignItems: "center", gap: 10 }}>
                <label style={{ marginRight: 4, fontWeight: 600 }}>🧤 키퍼상</label>
                <select
                  value={cur.gkAward || ""}
                  onChange={e => setGkAward(e.target.value || null)}
                  disabled={readonly}
                >
                  <option value="">(선택 없음)</option>
                  {TEAM_IDS.filter(tid => getActiveTeamsSafe(cur).includes(tid))
                    .flatMap(tid =>
                      asArray<string>((cur.rosters as Record<TeamId, string[]>)[tid], [])
                        .filter(pid => posOf(pid, cur) === "GK")
                        .map(pid => {
                          const name = players.find(p => p.id === pid)?.name || pid;
                          return <option key={pid} value={pid}>{name} ({effectiveTeamNames[tid]})</option>;
                        })
                    )
                  }
                </select>
                <span className="hint">+1점</span>
              </div>
            )}
            </>
            )}
          </section>

          {/* 경기/표/개인순위 섹션들은 기존 그대로 */}
          <section className="box">
            <h3>경기 결과</h3>
            <div className="row spread">
              <div className="hint">각 경기의 <b>기록</b>에서 선수별 G/A 입력 (CS는 자동)</div>
              <button onClick={addMatch} disabled={readonly}>경기 추가</button>
            </div>
            {matchesSorted.length === 0 && <p className="muted">경기를 추가하세요.</p>}
            <div className="match-list">
              {matchesSorted.map(m => (
                <MatchRow key={m.id} m={m} readonly={readonly} updateMatch={updateMatch} deleteMatch={deleteMatch}
                  rosterA={asArray<string>((cur.rosters as Record<TeamId, string[]>)[m.home], [])} rosterB={asArray<string>((cur.rosters as Record<TeamId, string[]>)[m.away], [])} players={players}
                  values={cur.matchStats?.[m.id] || {}} onChange={(pid, field, val) => setMatchStat(m.id, pid, field, val)} teamNames={effectiveTeamNames}
                  posOf={(pid) => posOf(pid, cur)} activeTeams={getActiveTeamsSafe(cur)} />
              ))}
            </div>

            <div className="table-wrap">
              <h4>순위표 (팀 보너스: {(typeof cur !== "undefined" ? (cur as any)?.hasTeamD : false) ? "1위 4 / 2위 3 / 3위 2 / 4위 1" : "1위 4 / 2위 2 / 3위 1"})</h4>
              <table className="tbl"><thead><tr>
                <th>순위</th><th>팀명</th><th>승점</th><th>승</th><th>무</th><th>패</th><th>득점</th><th>실점</th><th>득실</th><th>팀</th>
              </tr></thead><tbody>
                {computeStandings(cur.matches).filter(r => getActiveTeamsSafe(typeof cur !== "undefined" ? cur : undefined).includes(r.team)).map((t, idx) => (
                  <tr key={t.team}><td>{idx + 1}</td><td><span>{TEAM_LABELS[t.team as TeamId]}</span>{" "}<TeamSwatch team={t.team as TeamId} /></td><td>{t.pts}</td><td>{t.w}</td><td>{t.d}</td><td>{t.l}</td><td>{t.gf}</td><td>{t.ga}</td><td>{t.gd}</td><td className="bold">{(Array.isArray(cur.matches) && cur.matches.length>0 ? computeTeamBonus(computeStandings(cur.matches).filter(r => getActiveTeamsSafe(typeof cur !== "undefined" ? cur : undefined).includes(r.team)), (typeof cur !== "undefined" ? (cur as any)?.hasTeamD : false) || false)[t.team] : 0)}</td></tr>
                ))}
              </tbody></table>
            </div>
          </section>

          <section className="box">
            <h3>오늘의 개인 순위</h3>
            <div className="table-wrap">
              <table className="tbl"><thead><tr>
                <th>순위</th><th>선수</th><th>팀명</th><th>G</th><th>A</th><th>CS</th><th>수비</th><th>키퍼</th><th>팀</th><th>총점</th>
              </tr></thead><tbody>
                {sortedDaily.map((r: any, idx: number) => (
                  <tr key={r.id}>
                    <td>{idx + 1}</td>
                    <td>{r.name}</td>
                    <td>{hideTeamNameForGKIds.has(r.id) ? "" : (r.team && r.team !== "-" ? <TeamSwatch team={r.team as TeamId} /> : "-")}</td>
                    <td>{r.goals || 0}</td>
                    <td>{r.assists || 0}</td>
                    <td>{r.cleansheets || 0}</td>
                    <td>{r.def || 0}</td>
                    <td>{r.gkAwardPoint || 0}</td>
                    <td>{r.teamBonus || 0}</td>
                    <td className="bold">{r.total || 0}</td>
                  </tr>
                ))}
              </tbody></table>
            </div>
          </section>
        </>
      )}

      {/* 전체 순위/선수분석/랭킹 보드 페이지는 이전과 동일 … */}
      
      <section className={`box ${page === 3 ? "" : "hidden"}`}>
        <h3>전체 순위</h3>

        <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <span className="label-strong">기록 보기:</span>
          <select value={statsFilterMode} onChange={e => setStatsFilterMode(e.target.value as any)}>
            <option value="all">전체</option>
            <option value="season">시즌</option>
            <option value="range">기간</option>
          </select>

          {statsFilterMode === "season" && (
            <>
              <span className="subtle">시즌:</span>
              <select value={statsSeason} onChange={e => setStatsSeason(e.target.value)} style={{ minWidth: 140 }}>
                {availableSeasons.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              <span className="hint">{(() => { const s = seasons.find(x => x.id === statsSeason); return s ? `${s.start} ~ ${s.end}` : ""; })()}</span>
            </>
          )}

          {statsFilterMode === "range" && (
            <>
              <span className="subtle">시작:</span>
              <input type="date" value={statsRangeStart ? ensureSunday(statsRangeStart) : ""} onChange={e => setStatsRangeStart(ensureSunday(e.target.value))} />
              <span className="subtle">끝:</span>
              <input type="date" value={statsRangeEnd ? ensureSunday(statsRangeEnd) : ""} onChange={e => setStatsRangeEnd(ensureSunday(e.target.value))} />
              <span className="hint">일요일로 자동 보정</span>
            </>
          )}

          <span className="badge-view" style={{ marginLeft: "auto" }}>
            현재: {filterLabel} · {filteredSessionEntries.length}회차
          </span>
        </div>

        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>순위</th>
                <th>선수</th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "days";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  참여{overallSortKey === "days" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "goals";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  G{overallSortKey === "goals" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "assists";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  A{overallSortKey === "assists" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "cleansheets";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  CS{overallSortKey === "cleansheets" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "def";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  수비{overallSortKey === "def" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "teamBonus";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  팀{overallSortKey === "teamBonus" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th>키퍼</th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "total";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  총점{overallSortKey === "total" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
                <th
                  style={{ cursor: "pointer", userSelect: "none" }}
                  onClick={() => {
                    const k: OverallSortKey = "average";
                    if (overallSortKey === k) setOverallSortDir(d => (d === "desc" ? "asc" : "desc"));
                    else { setOverallSortKey(k); setOverallSortDir("desc"); }
                  }}
                >
                  평균{overallSortKey === "average" ? (overallSortDir === "desc" ? " ▼" : " ▲") : ""}
                </th>
              </tr>
            </thead>

            <tbody>
              {sortedCumulativeFilteredSorted.map((r: any, idx: number) => (
                <tr key={r.id}>
                  <td>{idx + 1}</td>
                  <td>{r.name}</td>
                  <td>{r.days}</td>
                  <td>{r.goals}</td>
                  <td>{r.assists}</td>
                  <td>{r.cleansheets}</td>
                  <td>{r.def}</td>
                  <td>{r.teamBonus}</td>
                  <td>{r.gkAwardPoint || 0}</td>
                  <td className="bold">{r.total}</td>
                  <td>{r.average}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>


      <section className={`box ${page === 4 ? "" : "hidden"}`}>
        <h3>선수별 분석</h3>
        <div className="row">
          <label>선수 선택:</label>
          <select
            value={selectedPlayerId || ""}
            onChange={e => setSelectedPlayerId(e.target.value || null)}
          >
            <option value="">-- 선택 --</option>
            {playersSorted.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>

        {(() => {
          const p = players.find(x => x.id === selectedPlayerId);
          return p && page === 4 && (
            <PlayerCardInfo player={p} getLiveCard={getLiveCard} labuOn={isLabuOn(labuConfig)} timeline={labuTimelines[p.id]} />
          );
        })()}

        {selectedPlayerData && (
          <div className="analysis">
            {/* 선수 프로필 카드 */}
            <div className="player-stat-card">
              <div className="player-stat-photo-wrap">
                {(() => {
                  const photo = players.find(p => p.id === selectedPlayerId)?.photo;
                  return photo
                    ? <img src={photo} alt={selectedPlayerData.name} className="player-stat-photo" />
                    : <div className="player-stat-photo-placeholder">{selectedPlayerData.name.slice(0,1)}</div>;
                })()}
              </div>
              <div className="player-stat-info">
                <div className="player-stat-name">{selectedPlayerData.name}</div>
                <div className="player-stat-meta">
                  <span className="player-stat-team">{selectedPlayerData.teamName}</span>
                  <span className="player-stat-pos">{players.find(p => p.id === selectedPlayerId)?.pos || "필드"}</span>
                </div>
                <div className="player-stat-nums">
                  <span><b>{selectedPlayerData.goals}</b><small>골</small></span>
                  <span><b>{selectedPlayerData.assists}</b><small>도움</small></span>
                  <span><b>{selectedPlayerData.def}</b><small>수비상</small></span>
                  <span><b>{selectedPlayerData.cleansheets}</b><small>CS</small></span>
                  <span><b>{selectedPlayerData.teamBonus}</b><small>팀보너스</small></span>
                  <span className="player-stat-total"><b>{selectedPlayerData.total}</b><small>합계</small></span>
                </div>
              </div>
            </div>

            <div className="charts" style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 360px", minWidth: 320 }}>
                <ResponsiveContainer width="100%" height={300}>
                  <RadarChart data={[
                    { stat: "Goals", value: selectedPlayerData.goals },
                    { stat: "Assists", value: selectedPlayerData.assists },
                    { stat: "Defense", value: selectedPlayerData.def },
                    { stat: "CS", value: selectedPlayerData.cleansheets },
                    { stat: "Team", value: selectedPlayerData.teamBonus },
                  ]}>
                    <PolarGrid />
                    <PolarAngleAxis dataKey="stat" stroke="#EAEAEA" />
                    <PolarRadiusAxis domain={[0, globalMaxValue]} stroke="#A9A9A9" />
                    <Radar dataKey="value" stroke="#D4AF37" fill="#D4AF37" fillOpacity={0.6} />
                  </RadarChart>
                </ResponsiveContainer>
              </div>

              <div style={{ flex: "1 1 360px", minWidth: 320 }}>
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={sparklineData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#23252B" />
                    <XAxis dataKey="date" stroke="#EAEAEA" />
                    <YAxis stroke="#EAEAEA" />
                    <Tooltip />
                    <Line type="monotone" dataKey="total" stroke="#D4AF37" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className={`box ${page === 5 ? "" : "hidden"}`}>
        <h3>🏆 선수 랭킹 보드</h3>

        <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
          <span className="label-strong">기록 보기:</span>
          <select value={statsFilterMode} onChange={e => setStatsFilterMode(e.target.value as any)}>
            <option value="all">전체</option>
            <option value="season">시즌</option>
            <option value="range">기간</option>
          </select>

          {statsFilterMode === "season" && (
            <>
              <span className="subtle">시즌:</span>
              <select value={statsSeason} onChange={e => setStatsSeason(e.target.value)} style={{ minWidth: 140 }}>
                {availableSeasons.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </>
          )}

          {statsFilterMode === "range" && (
            <>
              <span className="subtle">시작:</span>
              <input type="date" value={statsRangeStart ? ensureSunday(statsRangeStart) : ""} onChange={e => setStatsRangeStart(ensureSunday(e.target.value))} />
              <span className="subtle">끝:</span>
              <input type="date" value={statsRangeEnd ? ensureSunday(statsRangeEnd) : ""} onChange={e => setStatsRangeEnd(ensureSunday(e.target.value))} />
            </>
          )}

          <span className="badge-view" style={{ marginLeft: "auto" }}>
            현재: {filterLabel} · {filteredSessionEntries.length}회차
          </span>
        </div>


        <div className="ranking-section">
          <h4>총점</h4>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={top5Ranking("total")}>
              <XAxis dataKey="name" stroke="#EAEAEA" />
              <YAxis stroke="#EAEAEA" />
              <Tooltip />
              <Bar dataKey="total" fill="#D4AF37" />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* 5개 섹션이 한 행에 고정 */}
        <div className="ranking-grid">
          {[
            { key: "goals", title: "⚽ 득점왕" },
            { key: "assists", title: "🎯 도움왕" },
            { key: "def", title: "🛡 수비 기여도" },
            { key: "teamBonus", title: "🤝 팀 기여도" },
            { key: "cleansheets", title: "🧤 클린시트" }
          ].map(cat => (
            <div className="ranking-section" key={cat.key}>
              <h4>{cat.title}</h4>
              <div className="rank-cards">
                {top5Ranking(cat.key as any).map((p) => (
                  <div key={p.id} className={`rank-card rank-${p.rank}`}>
                    <span className="rank-badge">
                      {p.rank === 1 ? "🥇" : p.rank === 2 ? "🥈" : p.rank === 3 ? "🥉" : p.rank}
                    </span>
                    <span className="player-name">{p.name}</span>
                    <span className="player-score">{(p as any)[cat.key]}</span>
                  </div>
                ))}
                {top5Ranking(cat.key as any).length === 0 && (
                  <div className="rank-empty">기록 없음</div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {cardModalPlayer && <CardModal player={cardModalPlayer} getLiveCard={getLiveCard} onClose={() => setCardModalId(null)} />}

      <p className="footer">© 골딘 기록앱</p>

      <style>{`
        :root{
          --gold:#E8C56B; --gold-2:#C89B3C; --emblem-word:#F4F5F7;
          /* refined dark palette — layered neutrals with a hint of warmth */
          --bg:#0A0B0E;
          --bg-2:#0E0F13;
          --card:#141519;
          --card-2:#191A1F;
          --elev:#1E1F25;
          --line:#26272E;
          --line-soft:#1D1E24;
          --text:#F1F2F4;
          --text-2:#C9CBD1;
          --muted:#8A8D96;
          --muted-2:#666973;
          --accent:#E8C56B;
          --accent-soft:rgba(232,197,107,.12);
          --danger:#FF6B6B;
          --danger-soft:rgba(255,107,107,.12);
          --ok:#4ADE80;

          /* elevation / depth */
          --shadow-sm:0 1px 2px rgba(0,0,0,.4);
          --shadow-md:0 4px 16px rgba(0,0,0,.35);
          --shadow-lg:0 12px 40px rgba(0,0,0,.5);
          --ring:0 0 0 1px rgba(255,255,255,.04) inset;

          /* radii */
          --r-sm:10px;
          --r-md:14px;
          --r-lg:20px;
          --r-xl:26px;
          --r-pill:999px;

          /* motion */
          --ease:cubic-bezier(.22,.61,.36,1);
          --dur:.22s;

          /* safe areas */
          --sat:env(safe-area-inset-top, 0px);
          --sab:env(safe-area-inset-bottom, 0px);
        }

        /* ========================================================
           2026 북중미 월드컵 테마 — 완전판
           공식 컬러: 빨강#C8102E · 흰#FFFFFF · 금#D4A017 · 남색#002868
           ======================================================== */

        /* ---------- 키프레임 ---------- */
        @keyframes wc-scroll {
          0%   { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        @keyframes wc-scroll-rev {
          0%   { transform: translateX(-50%); }
          100% { transform: translateX(0); }
        }
        @keyframes wc-float {
          0%,100% { transform: translateY(0px) rotate(-4deg); }
          50%      { transform: translateY(-10px) rotate(4deg); }
        }
        @keyframes wc-float-r {
          0%,100% { transform: translateY(0px) rotate(4deg); }
          50%      { transform: translateY(-10px) rotate(-4deg); }
        }
        @keyframes wc-shimmer {
          0%   { background-position: -200% center; }
          100% { background-position:  200% center; }
        }
        @keyframes wc-stars {
          0%,100% { opacity:.6; transform: scale(1); }
          50%      { opacity:1; transform: scale(1.15); }
        }
        @keyframes wc-pulse-ring {
          0%   { transform: scale(.9); opacity: .7; }
          70%  { transform: scale(1.25); opacity: 0; }
          100% { transform: scale(.9); opacity: 0; }
        }

        /* ---------- CSS 변수 ---------- */
        [data-theme="worldcup"] {
          --gold:       #D4A017;
          --gold-2:     #C8102E;
          --emblem-word:#FFFFFF;
          --bg:         #04060E;
          --card:       #090D1B;
          --line:       #1A2640;
          --text:       #EEF2FF;
          --muted:      #7A8BAF;
          --wc-red:     #C8102E;
          --wc-navy:    #002868;
          --wc-gold:    #D4A017;
        }

        /* ---------- 별빛 배경 (::before pseudo) ---------- */
        [data-theme="worldcup"] .wrap {
          position: relative;
          background: radial-gradient(ellipse 120% 60% at 50% 0%, #0B1A3A 0%, #04060E 55%, #05100A 100%);
          min-height: 100vh;
          overflow-x: hidden;
        }
        [data-theme="worldcup"] .wrap::before {
          content: "";
          position: fixed;
          inset: 0;
          pointer-events: none;
          z-index: 0;
          background-image:
            radial-gradient(1px 1px at 12% 18%, #fff 0%, transparent 100%),
            radial-gradient(1px 1px at 28% 42%, #ffffffcc 0%, transparent 100%),
            radial-gradient(1.5px 1.5px at 45% 8%,  #fff 0%, transparent 100%),
            radial-gradient(1px 1px at 60% 30%, #ffffffbb 0%, transparent 100%),
            radial-gradient(2px 2px at 75% 12%, #fff 0%, transparent 100%),
            radial-gradient(1px 1px at 88% 55%, #ffffffcc 0%, transparent 100%),
            radial-gradient(1px 1px at 5%  70%, #ffffffaa 0%, transparent 100%),
            radial-gradient(1.5px 1.5px at 93% 78%, #fff 0%, transparent 100%),
            radial-gradient(1px 1px at 35% 85%, #ffffffbb 0%, transparent 100%),
            radial-gradient(1px 1px at 55% 92%, #ffffffaa 0%, transparent 100%),
            radial-gradient(1px 1px at 20% 95%, #fff 0%, transparent 100%),
            radial-gradient(2px 2px at 80% 90%, #ffffffcc 0%, transparent 100%);
          animation: wc-stars 4s ease-in-out infinite alternate;
        }
        [data-theme="worldcup"] .wrap > * { position: relative; z-index: 1; }

        /* ---------- wc-hero 섹션 ---------- */
        .wc-hero {
          display: none;
        }
        [data-theme="worldcup"] .wc-hero {
          display: flex;
          flex-direction: column;
          border-radius: 16px;
          overflow: hidden;
          margin-bottom: 16px;
          border: 1px solid #1A2640;
          box-shadow:
            0 0 0 1px rgba(212,160,23,.15) inset,
            0 8px 40px rgba(0,0,0,.7);
          background: linear-gradient(180deg,
            #0A1530 0%, #06091A 40%, #04060D 100%);
        }

        /* 흐르는 국기 띠 */
        .wc-flags-track {
          overflow: hidden;
          background: rgba(0,0,0,.35);
          padding: 4px 0;
          border-bottom: 1px solid rgba(200,16,46,.25);
        }
        .wc-flags-track-rev {
          border-bottom: none;
          border-top: 1px solid rgba(200,16,46,.25);
        }
        .wc-flags-inner {
          display: flex;
          align-items: center;
          gap: 0px;
          width: max-content;
          animation: wc-scroll 32s linear infinite;
          will-change: transform;
        }
        .wc-flags-inner-rev {
          animation: wc-scroll-rev 26s linear infinite;
        }
        .wc-flag {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 10px;
          border-right: 1px solid rgba(255,255,255,.08);
          user-select: none;
          flex-shrink: 0;
        }
        .wc-flag img {
          display: block;
          border-radius: 2px;
          box-shadow: 0 1px 4px rgba(0,0,0,.5);
          object-fit: cover;
          width: 36px;
          height: 24px;
        }
        .wc-flag-label {
          font-size: 10px;
          font-weight: 700;
          letter-spacing: .5px;
          color: #c8d4f0;
        }

        /* 히어로 본문 */
        .wc-hero-body {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 20px;
          padding: 22px 16px 18px;
          position: relative;
        }

        /* 트로피/공 이모지 */
        .wc-trophy {
          font-size: 52px;
          line-height: 1;
          animation: wc-float 3.2s ease-in-out infinite;
          filter: drop-shadow(0 0 14px rgba(212,160,23,.55));
          user-select: none;
        }
        .wc-trophy-r {
          animation: wc-float-r 2.8s ease-in-out infinite;
          filter: drop-shadow(0 0 10px rgba(200,16,46,.45));
        }

        /* 텍스트 블록 */
        .wc-hero-text {
          text-align: center;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .wc-year {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 2.5px;
          color: #C8102E;
          text-transform: uppercase;
        }
        .wc-title {
          margin: 0;
          font-size: 28px;
          font-weight: 900;
          letter-spacing: -.3px;
          background: linear-gradient(90deg,
            #C8102E 0%, #D4A017 35%, #FFFFFF 55%, #D4A017 75%, #C8102E 100%);
          background-size: 200% auto;
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          background-clip: text;
          animation: wc-shimmer 3.5s linear infinite;
        }
        .wc-subtitle {
          font-size: 11px;
          color: #7A8BAF;
          letter-spacing: .5px;
        }

        /* ---------- body / wrap 기본 ---------- */
        [data-theme="worldcup"] body { background: var(--bg); }

        /* ---------- 패널 ---------- */
        [data-theme="worldcup"] .panel {
          background: linear-gradient(180deg, rgba(12,19,40,.72), rgba(7,9,26,.72));
          border-color: #1A2640;
        }
        [data-theme="worldcup"] .app-logo { background: linear-gradient(150deg,#12224a,#070d1e); border-color:#1A2640; }
        [data-theme="worldcup"] .theme-toggle,
        [data-theme="worldcup"] .tabs { background: rgba(9,13,27,.85); border-color:#1A2640; }
        [data-theme="worldcup"] .date-bar,
        [data-theme="worldcup"] .team-card,
        [data-theme="worldcup"] .card,
        [data-theme="worldcup"] .box { background: linear-gradient(180deg,#0C1328,#07091A); }

        /* ---------- 탭 ---------- */
        [data-theme="worldcup"] .tab {
          background: #0B0F1C; border-color: #1A2640; color: #EEF2FF;
        }
        [data-theme="worldcup"] .tab:hover { border-color: #C8102E; }
        [data-theme="worldcup"] .tab.active {
          background: linear-gradient(135deg, #C8102E 0%, #9B0D22 100%);
          color: #fff; border-color: #C8102E;
        }

        /* ---------- 섹션 박스 ---------- */
        [data-theme="worldcup"] .box {
          background: #090D1B;
          border-color: #1A2640;
          box-shadow: 0 2px 20px rgba(200,16,46,.07);
        }
        [data-theme="worldcup"] .box h3 {
          color: #D4A017;
          border-bottom: 1px solid rgba(200,16,46,.25);
          padding-bottom: 6px;
        }

        /* ---------- 팀 카드 ---------- */
        [data-theme="worldcup"] .team-card { background: #0C1020; border-color: #1A2640; }
        [data-theme="worldcup"] .team-col  { background: #090D1C; border-color: #1A2640; }
        [data-theme="worldcup"] .team-col-head { color: #D4A017; }

        /* ---------- 테이블 ---------- */
        [data-theme="worldcup"] .table-wrap { background: #07091A; border-color: #1A2640; }
        [data-theme="worldcup"] .tbl th {
          background: linear-gradient(180deg, #0D1535, #0A1028);
          color: #D4A017;
          border-bottom: 2px solid rgba(200,16,46,.3);
        }
        [data-theme="worldcup"] .tbl th,
        [data-theme="worldcup"] .tbl td { border-bottom-color: #182038; }
        [data-theme="worldcup"] .tbl tr:hover td { background: rgba(255,255,255,.02); }
        [data-theme="worldcup"] .bold { color: #D4A017; }

        /* ---------- 입력/버튼 ---------- */
        [data-theme="worldcup"] input,
        [data-theme="worldcup"] select,
        [data-theme="worldcup"] textarea {
          background: #07091A; border-color: #1A2640; color: #EEF2FF;
        }
        [data-theme="worldcup"] button {
          background: #0C1228; border-color: #1A2640; color: #EEF2FF;
        }
        [data-theme="worldcup"] button:hover {
          border-color: #C8102E;
          box-shadow: 0 0 0 2px rgba(200,16,46,.12) inset;
        }

        /* ---------- 카드 / 리스트 ---------- */
        [data-theme="worldcup"] .card       { background: #0C1020; border-color: #1A2640; }
        [data-theme="worldcup"] .list-scroll{ background: #07091A; border-color: #1A2640; }

        /* ---------- 선수 스탯 카드 ---------- */
        [data-theme="worldcup"] .player-stat-card {
          background: linear-gradient(135deg, #0D1428, #131825);
          border-color: rgba(200,16,46,.5);
          box-shadow: 0 0 24px rgba(200,16,46,.12);
        }
        [data-theme="worldcup"] .player-stat-photo {
          border-color: #C8102E;
          box-shadow: 0 0 14px rgba(200,16,46,.45);
        }
        [data-theme="worldcup"] .player-stat-photo-placeholder {
          border-color: rgba(200,16,46,.5);
          color: #D4A017;
          background: linear-gradient(135deg, #1A1F35, #0F1428);
        }
        [data-theme="worldcup"] .player-stat-team {
          color: #D4A017;
          background: rgba(212,160,23,.12);
          border-color: rgba(212,160,23,.3);
        }
        [data-theme="worldcup"] .player-stat-total b { color: #D4A017; }

        /* ---------- 랭킹 보드 (월드컵 테마) ---------- */
        [data-theme="worldcup"] .ranking-grid .ranking-section {
          background: linear-gradient(180deg, rgba(255,255,255,.03), rgba(255,255,255,0));
          border-color: #1A2640;
        }
        [data-theme="worldcup"] .ranking-section h4 { border-bottom-color: #1A2640; }
        [data-theme="worldcup"] .rank-card {
          background: #0C1228; border-color: #1A2640;
        }
        [data-theme="worldcup"] .rank-card .rank-badge { background: rgba(255,255,255,.05); color:#9AA7C4; }
        [data-theme="worldcup"] .rank-card .player-score { color: #EEF2FF; }
        [data-theme="worldcup"] .rank-empty { color:#6E7CA0; }

        [data-theme="worldcup"] .rank-card.rank-1 {
          border-color: #D4A017;
          background: linear-gradient(135deg, rgba(212,160,23,.18), rgba(212,160,23,.04) 60%, #0C1228);
          box-shadow: 0 6px 20px rgba(212,160,23,.16), 0 0 0 1px rgba(212,160,23,.10) inset;
        }
        [data-theme="worldcup"] .rank-card.rank-1 .player-name { color:#FBE9B8; }
        [data-theme="worldcup"] .rank-card.rank-1 .player-score { color:#F3CF6E; }
        [data-theme="worldcup"] .rank-card.rank-2 {
          border-color: rgba(210,220,235,.42);
          background: linear-gradient(135deg, rgba(214,222,235,.12), rgba(214,222,235,.03) 60%, #0C1228);
        }
        [data-theme="worldcup"] .rank-card.rank-2 .player-name { color:#E7ECF5; }
        [data-theme="worldcup"] .rank-card.rank-2 .player-score { color:#DCE4F0; }
        [data-theme="worldcup"] .rank-card.rank-3 {
          border-color: rgba(214,158,110,.42);
          background: linear-gradient(135deg, rgba(214,158,110,.12), rgba(214,158,110,.03) 60%, #0C1228);
        }
        [data-theme="worldcup"] .rank-card.rank-3 .player-name { color:#F0D6BF; }
        [data-theme="worldcup"] .rank-card.rank-3 .player-score { color:#E9C097; }

        /* ---------- 기타 ---------- */
        [data-theme="worldcup"] .badge-gk  { border-color: rgba(200,16,46,.6); color: #FF6680; }
        [data-theme="worldcup"] .ok        { color: #D4A017; }
        [data-theme="worldcup"] .formation-card { background: #05090F; border-color: #1A2640; }
        [data-theme="worldcup"] .player-admin-item { background: #07091A; border-color: #1A2640; }
        [data-theme="worldcup"] .player-card { background: #07091A; border-color: #1A2640; }
        [data-theme="worldcup"] .player-photo-upload {
          border-color: rgba(200,16,46,.6); background: #0C1020;
        }
        [data-theme="worldcup"] .player-photo-upload:hover { border-color: #C8102E; }
        [data-theme="worldcup"] .player-photo-placeholder { color: #D4A017; }
        [data-theme="worldcup"] .score-input { background: #07091A; border-color: #1A2640; color: #EEF2FF; }
        [data-theme="worldcup"] .stat-input  { background: #07091A; border-color: #1A2640; color: #EEF2FF; }
        [data-theme="worldcup"] .seq   { color: #D4A017; }
        [data-theme="worldcup"] .footer{ color: #2E3E5A; }
        [data-theme="worldcup"] .subtle{ color: #4A5E80; }

        /* ---------- 반응형 히어로 ---------- */
        @media (max-width: 520px) {
          .wc-trophy { font-size: 36px; }
          .wc-title  { font-size: 20px; }
          .wc-hero-body { gap: 12px; padding: 16px 10px 12px; }
          .wc-flag   { font-size: 18px; }
        }

        *, *::before, *::after { box-sizing: border-box; }
        html { -webkit-text-size-adjust: 100%; }
        body {
          background: var(--bg);
          margin: 0;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
          text-rendering: optimizeLegibility;
          overscroll-behavior-y: none;
        }
        /* ambient background glow — subtle, premium */
        body::before {
          content:"";
          position: fixed; inset: 0; z-index: 0; pointer-events: none;
          background:
            radial-gradient(60% 45% at 50% -5%, rgba(232,197,107,.06), transparent 70%),
            radial-gradient(50% 40% at 100% 100%, rgba(80,90,120,.05), transparent 70%);
        }
        ::selection { background: var(--accent-soft); color: var(--text); }

        /* refined scrollbars */
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #2b2d35; border-radius: 999px; }
        ::-webkit-scrollbar-thumb:hover { background: #363943; }

        .wrap {
          position: relative; z-index: 1;
          max-width: 900px; margin: 0 auto;
          padding: calc(12px + var(--sat)) 16px calc(96px + var(--sab));
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif;
          color: var(--text); background: transparent;
          letter-spacing: -.01em;
        }
        .title { font-size: 22px; font-weight: 800; margin: 4px 0 10px; letter-spacing: -.02em; }

        /* ===== App header — branded top bar ===== */
        .app-header {
          display:flex; align-items:center; justify-content:space-between; gap:12px;
          padding: 6px 2px 14px;
        }
        .app-brand { display:flex; align-items:center; gap:11px; min-width:0; }
        .app-logo {
          width:42px; height:42px; flex:0 0 auto;
          display:flex; align-items:center; justify-content:center;
          font-size:22px; border-radius:13px;
          background: linear-gradient(150deg, #23252c, #141519);
          border:1px solid var(--line);
          box-shadow: 0 4px 14px rgba(0,0,0,.45), 0 1px 0 rgba(255,255,255,.05) inset;
        }
        .app-brand-text { display:flex; flex-direction:column; line-height:1.15; min-width:0; }
        .app-title {
          font-size:19px; font-weight:800; letter-spacing:-.02em; color: var(--text);
          background: linear-gradient(180deg, #FFFFFF 30%, #D9D6CB 100%);
          -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
        }
        .app-sub { font-size:11.5px; font-weight:600; letter-spacing:.14em; color: var(--muted); text-transform: uppercase; }

        /* segmented theme toggle */
        .theme-toggle {
          display:inline-flex; gap:3px; padding:3px; flex:0 0 auto;
          border-radius: var(--r-pill); border:1px solid var(--line-soft);
          background: var(--bg-2); box-shadow: var(--ring);
        }
        .theme-toggle-wc { margin: 0 0 12px auto; }
        .theme-toggle .seg {
          padding:6px 11px; font-size:12px; font-weight:600; border:none; border-radius: var(--r-pill);
          background: transparent; color: var(--muted); box-shadow:none; white-space:nowrap;
        }
        .theme-toggle .seg:hover { background: transparent; color: var(--text-2); }
        .theme-toggle .seg.on {
          background: linear-gradient(180deg, var(--accent), var(--gold-2)); color:#1A1508; font-weight:700;
          box-shadow: 0 2px 8px rgba(232,197,107,.3);
        }
        .theme-toggle .seg.on.wc {
          background: linear-gradient(180deg, #E23B54, #C8102E); color:#fff;
          box-shadow: 0 2px 8px rgba(200,16,46,.4);
        }

        .panel-actions { display:flex; gap:6px; margin-left:auto; flex-wrap:wrap; }
        .panel-actions button { font-size:13px; padding:8px 12px; }

        /* footer */
        .footer { text-align:center; color: var(--muted-2); font-size:12px; margin: 28px 0 8px; letter-spacing:.02em; }

        /* date picker row polish */
        .date-bar {
          display:flex; align-items:center; gap:10px; flex-wrap:wrap;
          margin:14px 0 0; padding:12px 14px;
          border:1px solid var(--line-soft); border-radius: var(--r-md);
          background: linear-gradient(180deg, var(--card-2), var(--card));
          box-shadow: var(--ring);
        }
        .date-bar input[type="date"] { flex: 1 1 160px; min-width: 0; }
        /* 달력(캘린더 피커) 버튼 아이콘 하얀색 */
        input[type="date"] { color-scheme: dark; }
        input[type="date"]::-webkit-calendar-picker-indicator {
          background: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23ffffff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='4' width='18' height='18' rx='2'/><line x1='16' y1='2' x2='16' y2='6'/><line x1='8' y1='2' x2='8' y2='6'/><line x1='3' y1='10' x2='21' y2='10'/></svg>") center / 20px 20px no-repeat !important;
          width: 22px; height: 22px;
          filter: none !important;
          opacity: 1 !important;
          cursor: pointer;
        }

        /* ===== App bar (panel) — sleek sticky top bar ===== */
        .panel {
          display:flex; gap:8px; align-items:center; flex-wrap:wrap;
          padding:10px 12px;
          border:1px solid var(--line-soft); border-radius: var(--r-lg);
          background: linear-gradient(180deg, rgba(30,31,37,.72), rgba(20,21,25,.72));
          backdrop-filter: blur(18px) saturate(140%);
          -webkit-backdrop-filter: blur(18px) saturate(140%);
          box-shadow: var(--shadow-md), var(--ring);
        }
        .lock-badge { font-size:12px; font-weight:700; padding:3px 10px; border-radius: var(--r-pill); background: rgba(255,170,0,.14); color:#ffb020; border:1px solid rgba(255,170,0,.4); white-space:nowrap; }
        .sync-banner { margin: 10px 0 0; padding: 10px 14px; border-radius: var(--r-md); font-size: 13px; font-weight: 600; line-height: 1.45; }
        .sync-banner.info { background: rgba(120,160,255,.12); color: var(--text); border: 1px solid rgba(120,160,255,.35); }
        .sync-banner.warn { background: var(--danger-soft); color: var(--danger); border: 1px solid var(--danger); }
        .sync-banner small { font-weight: 400; opacity: .8; }
        .badge-view { font-size:11px; color: var(--danger); font-weight:700; padding:3px 9px; border-radius: var(--r-pill); background: var(--danger-soft); }
        .label-strong { font-weight:700; color: var(--text); font-size: 13px; }
        .ok { color: var(--accent); font-weight:700; font-size: 13px; display:inline-flex; align-items:center; gap:5px; }
        .ok::before { content:""; width:7px; height:7px; border-radius:50%; background: var(--ok); box-shadow: 0 0 8px var(--ok); }
        .hint { color: var(--muted); font-size:12px; }
        .muted { color: var(--muted); }

        /* ===== Tabs — polished scrollable segmented nav (sticky) ===== */
        .tabs {
          display:flex; gap:6px; margin:14px 0; flex-wrap: nowrap;
          overflow-x: auto; overflow-y: hidden;
          padding: 5px; border-radius: var(--r-pill);
          background: linear-gradient(180deg, rgba(20,21,25,.9), rgba(11,12,16,.9));
          backdrop-filter: blur(16px) saturate(140%);
          -webkit-backdrop-filter: blur(16px) saturate(140%);
          border: 1px solid var(--line-soft);
          box-shadow: var(--ring), var(--shadow-md);
          scrollbar-width: none; -ms-overflow-style: none;
          scroll-snap-type: x proximity;
          -webkit-overflow-scrolling: touch;
          position: sticky; top: calc(8px + var(--sat)); z-index: 20;
        }
        .tabs::-webkit-scrollbar { display: none; }
        .tab {
          flex: 0 0 auto; scroll-snap-align: center;
          padding:9px 15px; border:1px solid transparent; border-radius: var(--r-pill);
          background: transparent; color: var(--muted); cursor:pointer;
          font-size: 13.5px; font-weight: 600; white-space: nowrap;
          box-shadow: none;
          transition: color .12s var(--ease), transform .12s var(--ease);
        }
        .tab:active { transform: scale(.96); }
        /* hover는 마우스 환경에서만 (터치 잔존 방지) */
        @media (hover: hover) and (pointer: fine) {
          .tab:not(.active):hover { color: var(--text-2); background: transparent; }
        }
        .tab.active {
          background: linear-gradient(180deg, var(--accent), var(--gold-2)) !important;
          color:#1A1508 !important; border-color: transparent; font-weight: 700;
          box-shadow: 0 4px 14px rgba(232,197,107,.28), 0 1px 0 rgba(255,255,255,.3) inset;
        }

        .row { display:flex; gap:8px; align-items:center; margin:8px 0; flex-wrap: wrap; }
        .row.spread { justify-content: space-between; }
        .box {
          border:1px solid var(--line-soft); border-radius: var(--r-lg);
          padding:16px; margin-top:14px;
          background: linear-gradient(180deg, var(--card-2), var(--card));
          box-shadow: var(--shadow-md), var(--ring);
        }
        .box h3 {
          margin: 0 0 12px; font-size: 16px; font-weight: 700; letter-spacing: -.02em;
          display:flex; align-items:center; gap:8px;
        }
        .box h3::before {
          content:""; width:3px; height:15px; border-radius: 3px;
          background: linear-gradient(180deg, var(--accent), var(--gold-2));
        }
        .box h4 { font-size: 14px; font-weight: 700; letter-spacing: -.01em; }
        .hidden { display:none; }

        /* 팀 구성 헤더: 제목 + 팀 추가/삭제 버튼을 한 줄로 */
        .team-compose-head {
          display:flex; align-items:center; gap:10px; flex-wrap:wrap;
          margin: 0 0 12px;
        }
        .team-compose-head h3 { margin: 0; }
        .team-compose-head .add-team { padding: 5px 12px; font-size: 13px; }
        .team-compose-head .toggle-compose {
          padding: 5px 12px; font-size: 13px; font-weight: 600;
          background: var(--bg-2); border: 1px solid var(--line); color: var(--text-2, var(--text));
          border-radius: var(--r-pill); cursor: pointer;
        }
        @media (hover: hover) and (pointer: fine) {
          .team-compose-head .toggle-compose:hover { border-color: var(--muted-2); color: var(--text); }
        }
        .team-compose-head .toggle-compose:active { transform: scale(.97); }
        .card-view-toggle { display:inline-flex; align-items:center; gap:6px; font-size:13px; font-weight:600; cursor:pointer; user-select:none; }
        .card-view-toggle input { width:18px; height:18px; margin:0; }
        .compose-collapsed-hint {
          margin-top: 2px; padding: 12px 14px;
          border: 1px dashed var(--line); border-radius: var(--r-md, 14px);
          background: rgba(255,255,255,.02); color: var(--muted);
          font-size: 13px; cursor: pointer; user-select: none;
        }
        .compose-collapsed-hint b { color: var(--accent); }

        .teams-grid { display:grid; grid-template-columns: repeat(3, 1fr); gap:12px; }
        .team-card {
          border:1px solid var(--line-soft); border-radius: var(--r-md); padding:12px;
          background: linear-gradient(180deg, var(--card-2), var(--card));
          box-shadow: var(--shadow-sm), var(--ring);
        }
        .team-id {
          margin-left:auto; font-size:11px; font-weight:700; color: var(--muted);
          background: rgba(255,255,255,.04); border:1px solid var(--line-soft);
          padding: 2px 8px; border-radius: var(--r-pill);
        }
        .checkline {
          display:flex; gap:8px; align-items:center; padding:8px 8px;
          border-radius: var(--r-sm); transition: background .15s var(--ease);
          font-size: 14px;
        }
        .checkline:hover { background: rgba(255,255,255,.03); }
        .checkline input[type="checkbox"] { width: 18px; height: 18px; accent-color: var(--accent); flex: 0 0 auto; }
        .badge-gk { margin-left:6px; font-size:10px; font-weight:700; padding:2px 8px; border:1px solid rgba(232,197,107,.4); border-radius: var(--r-pill); color:var(--accent); background: var(--accent-soft); }

        .list-scroll {
          max-height: 280px; overflow:auto;
          border:1px solid var(--line-soft); border-radius: var(--r-md); padding:6px;
          background: var(--bg-2);
        }
        .list-scroll.small { max-height: 200px; }

        /* 선수관리 */
        .players-admin-grid { display: grid; grid-template-columns: 1fr; gap: 8px; }
        @media (min-width: 900px) { .players-admin-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .player-admin-item { display:grid; grid-template-columns: 48px minmax(90px, 1fr) 70px 66px; gap:8px; border:1px solid var(--line); border-radius:10px; padding:6px 8px; background:#0B0C10; align-items:center; }
        .player-name-input { min-width: 0; width:100%; padding:6px 8px; font-size:14px; }
        .player-admin-item select { padding:6px 8px; font-size:14px; }
        .player-admin-item button { padding:6px 8px; font-size:13px; }

        /* 선수 사진 업로드 */
        .player-photo-col { display:flex; flex-direction:column; align-items:center; gap:2px; }
        .player-photo-upload { position:relative; width:44px; height:44px; border-radius:50%; overflow:hidden; cursor:pointer; border:2px solid var(--gold-2); display:flex; align-items:center; justify-content:center; background:#1a1c22; transition: border-color .15s; }
        .player-photo-upload:hover { border-color:var(--gold); }
        .player-photo-thumb { width:100%; height:100%; object-fit:cover; border-radius:50%; display:block; }
        .player-photo-placeholder { font-size:18px; font-weight:800; color:var(--gold); user-select:none; }
        .player-photo-busy { position:absolute; inset:0; border-radius:50%; background:rgba(0,0,0,.55); }
        .player-photo-busy::after { content:""; position:absolute; left:50%; top:50%; width:18px; height:18px; margin:-9px 0 0 -9px; border:2px solid rgba(255,255,255,.35); border-top-color:#fff; border-radius:50%; animation: photo-spin .8s linear infinite; }
        @keyframes photo-spin { to { transform: rotate(360deg); } }
        .player-photo-del { padding:1px 5px; font-size:10px; background:#2a0a0a; border-color:#5a2020; color:#ff8a8a; border-radius:999px; cursor:pointer; }
        .player-photo-del:hover { background:#3a1010; }

        .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; border:1px solid var(--line-soft); border-radius: var(--r-md); padding:4px; background: var(--card); box-shadow: var(--ring); }
        .tbl { width: 100%; border-collapse: separate; border-spacing: 0; color: var(--text); font-size: 14px; }
        .tbl th, .tbl td { border-bottom:1px solid var(--line-soft); padding:11px 12px; text-align:center; }
        .tbl th { background: var(--bg-2); position: sticky; top: 0; z-index: 1; color: var(--muted); font-weight:700; font-size: 12px; letter-spacing: .02em; text-transform: uppercase; }
        .tbl th:first-child { border-top-left-radius: var(--r-sm); }
        .tbl th:last-child { border-top-right-radius: var(--r-sm); }
        .tbl tr:last-child td { border-bottom: none; }
        .tbl tbody tr { transition: background .15s var(--ease); }
        .tbl tbody tr:hover td { background: rgba(255,255,255,.025); }
        .bold { font-weight:700; color: var(--accent); }
        .subtle { color: var(--muted); font-size:12px; }

        .card {
          border:1px solid var(--line-soft); border-radius: var(--r-md); padding:14px;
          background: linear-gradient(180deg, var(--card-2), var(--card));
          overflow: hidden; box-shadow: var(--shadow-sm), var(--ring);
        }

        .match-head { display: grid; grid-template-columns: 72px 1fr auto; grid-template-areas: "seq score actions"; gap: 10px; align-items: center; }
        .seq { grid-area: seq; font-weight: 800; color: var(--accent); font-size: 15px; }
        .scoreline { grid-area: score; display: grid; grid-template-columns: 1fr 72px 22px 72px 1fr; gap: 6px; align-items: center; }
        .colon { text-align:center; font-weight:800; color: var(--muted); font-size: 18px; }
        .head-actions { grid-area: actions; display:flex; gap:6px; justify-content:flex-end; flex-wrap: nowrap; }
        .danger { color: var(--danger); }
        button.danger { border-color: rgba(255,107,107,.3); background: var(--danger-soft); }
        button.danger:hover { border-color: var(--danger); background: rgba(255,107,107,.18); }

        .score-input {
          width: 100%; min-width: 0; height: 44px;
          border:1px solid var(--line); border-radius: var(--r-sm);
          text-align:center; text-align-last: center;
          font-size:18px; font-weight: 800; background: var(--bg-2); color: var(--text);
          /* 좁은 셀렉트라 화살표 제거하고 숫자 중앙 정렬 */
          background-image: none !important;
          padding: 0 4px !important;
        }

        .gk-row { display:flex; gap:12px; align-items:center; margin-top:10px; flex-wrap: wrap; }

        .record-grid { display:grid; grid-template-columns: 1fr 1fr; gap:12px; margin-top:12px; }
        .team-col { border:1px solid var(--line-soft); border-radius: var(--r-md); padding:10px; background: var(--bg-2); }
        .team-col-head { font-weight:700; margin-bottom:8px; color: var(--accent); font-size: 13px; }

        .players-grid { display: grid; grid-template-columns: 1fr; gap: 8px; }
        .player-card { border:1px solid var(--line-soft); border-radius: var(--r-sm); padding:10px; background: var(--card); display:flex; align-items:center; gap:8px; flex-wrap: wrap; }
        .player-name { flex:1 1 180px; min-width: 140px; font-weight:600; color: var(--text); }
        .pos { color: var(--muted); font-size:12px; }

        .stat { display:inline-flex; align-items:center; gap:6px; }
        .stat-label { font-weight:700; color: var(--text-2); font-size: 13px; }
        .stat-input { width:64px; height:42px; padding:6px 8px; border:1px solid var(--line); border-radius: var(--r-sm); text-align:center; font-size:15px; font-weight: 600; background: var(--bg-2); color: var(--text); }
        .stat-input.select { width:64px; height:42px; }

        input:not([type="checkbox"]):not([type="radio"]), select, textarea, button {
          padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm);
          background: var(--bg-2); color: var(--text); font-size:16px;
          font-family: inherit; letter-spacing: -.01em;
          transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease), background var(--dur) var(--ease), transform .1s var(--ease);
          -webkit-appearance: none; appearance: none;
        }
        /* 체크박스/라디오는 네이티브 렌더 유지 (체크 표시 보이게) */
        input[type="checkbox"], input[type="radio"] {
          -webkit-appearance: auto; appearance: auto;
          accent-color: var(--accent);
        }
        input::placeholder, textarea::placeholder { color: var(--muted-2); }
        input:not([type="checkbox"]):not([type="radio"]):focus, select:focus, textarea:focus {
          outline: none; border-color: var(--accent);
          box-shadow: 0 0 0 3px var(--accent-soft);
          background: var(--card);
        }
        select {
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5L6 6.5L11 1.5' stroke='%238A8D96' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
          background-repeat: no-repeat; background-position: right 12px center;
          padding-right: 32px;
        }
        button {
          background: var(--elev); cursor:pointer; font-weight: 600; font-size: 14px;
          border-color: var(--line);
          box-shadow: var(--shadow-sm);
        }
        @media (hover: hover) and (pointer: fine) {
          button:hover { border-color: var(--muted-2); background: #24252c; }
        }
        button:active { transform: scale(.97); }
        button:disabled { opacity: .45; cursor: not-allowed; transform: none; }
        textarea { width:100%; min-height: 80px; line-height: 1.5; }

        .analysis h4 { margin: 0 0 8px; }

        /* ===== 선수 카드 능력치 입력 ===== */
        .card-form-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap:8px; margin:10px 0; }
        .card-form-grid label { display:flex; flex-direction:column; gap:4px; font-size:12px; font-weight:700; color:var(--muted); }
        .card-form-grid input { width:100%; min-width:0; text-align:center; }
        .card-form-grid output { padding:10px 12px; text-align:center; font-size:18px; font-weight:800; color:var(--accent); }
        .card-face-thumb { height:72px; border-radius:8px; background:var(--bg-2); }
        .file-btn { padding:10px 12px; border:1px solid var(--line); border-radius:var(--r-sm); background:var(--elev); font-size:14px; font-weight:600; cursor:pointer; }

        /* ===== 자동 팀 구성 ===== */
        .team-builder h4 { margin:18px 0 8px; }
        .tb-players { display:grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap:2px; }
        .tb-players .subtle { margin-left:auto; }
        .tb-primary { background: linear-gradient(180deg, var(--accent), var(--gold-2)) !important; color:#1A1508 !important; font-weight:700; }
        .tb-teams { display:grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap:12px; margin-top:8px; }
        .tb-ovr { font-weight:800; color:var(--accent); margin-top:6px; }
        .tb-stats { display:grid; grid-template-columns: repeat(6, 1fr); margin:6px 0; font-size:12px; text-align:center; }
        .tb-stats small { display:block; color:var(--muted); font-size:10px; }
        .tb-unit { display:grid; grid-template-columns: 1fr auto auto; gap:8px; align-items:center; padding:5px 0; border-top:1px solid var(--line-soft); cursor:grab; font-size:14px; }
        .team-builder .mini-select, .tb-unit .mini-select { padding:5px 28px 5px 8px !important; font-size:13px !important; }

        /* ===== 선수 카드 ===== */
        .pcard { display:block; width:100%; height:auto; isolation:isolate; }
        .pcard-sized { isolation:isolate; }
        .pcard-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap:12px; }
        .pcard-empty { aspect-ratio: 663 / 1024; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; border:1px dashed var(--line); border-radius: var(--r-md); color: var(--muted); font-size:13px; }
        .pcard-empty b { color: var(--text); font-size:16px; }
        .pcard-modal { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.75); }
        .pcard-modal-body { width:min(340px, 88vw, 52vh); display:flex; flex-direction:column; gap:12px; }
        .player-card-info { display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start; margin:12px 0; }
        .player-card-info-card { flex:0 1 220px; }
        .player-card-info-labu { flex:1 1 320px; min-width:0; }
        .pcard-holo { animation: pcard-holo 3.2s linear infinite; }
        @keyframes pcard-holo { from { transform: translateX(0); } to { transform: translateX(1326px); } }
        @media (prefers-reduced-motion: reduce) { .pcard-holo { animation:none; transform: translateX(663px); } }

        /* ===== 포메이션 미리보기 ===== */
        .formation-card { margin-top:10px; border:1px solid var(--line); border-radius:10px; padding:8px; background:#0D1016; }
        .formation-title { display:flex; align-items:center; justify-content:space-between; gap:8px; font-weight:700; margin-bottom:6px; font-size:13px; }
        .formation-ovr { flex:0 0 auto; font-size:12px; color:var(--muted); white-space:nowrap; }
        .formation-ovr b { color:var(--accent); font-size:14px; }
        .pitch { width:100%; height:auto; display:block; border-radius:8px; }

        /* ===== 선수 스탯 카드 ===== */
        .player-stat-card { display:flex; gap:16px; align-items:flex-start; background:linear-gradient(135deg,#16181f,#1c1e27); border:1px solid var(--gold-2); border-radius:16px; padding:16px; margin-bottom:16px; flex-wrap:wrap; }
        .player-stat-photo-wrap { flex-shrink:0; }
        .player-stat-photo { width:90px; height:90px; border-radius:50%; object-fit:cover; border:3px solid var(--gold); box-shadow:0 0 12px rgba(212,175,55,0.3); display:block; }
        .player-stat-photo-placeholder { width:90px; height:90px; border-radius:50%; background:linear-gradient(135deg,#2a2c35,#1a1c24); border:3px solid var(--gold-2); display:flex; align-items:center; justify-content:center; font-size:36px; font-weight:800; color:var(--gold); }
        .player-stat-info { flex:1 1 200px; display:flex; flex-direction:column; gap:6px; }
        .player-stat-name { font-size:22px; font-weight:800; color:var(--text); }
        .player-stat-meta { display:flex; gap:8px; align-items:center; }
        .player-stat-team { font-size:13px; color:var(--gold); background:rgba(212,175,55,0.12); border:1px solid rgba(212,175,55,0.3); border-radius:999px; padding:2px 10px; }
        .player-stat-pos { font-size:12px; color:var(--muted); border:1px solid var(--line); border-radius:999px; padding:2px 8px; }
        .player-stat-nums { display:flex; gap:12px; flex-wrap:wrap; margin-top:4px; }
        .player-stat-nums span { display:flex; flex-direction:column; align-items:center; min-width:40px; }
        .player-stat-nums b { font-size:20px; font-weight:800; color:var(--text); line-height:1; }
        .player-stat-nums small { font-size:10px; color:var(--muted); margin-top:2px; }
        .player-stat-total b { color:var(--gold); font-size:24px; }

        /* ===== 랭킹 보드 (리디자인) ===== */
        .ranking-grid { display: grid; grid-template-columns: 1fr; gap: 14px; }
        @media (min-width: 640px) { .ranking-grid { grid-template-columns: repeat(2, 1fr); } }
        @media (min-width: 880px) { .ranking-grid { grid-template-columns: repeat(3, 1fr); } }
        @media (min-width: 1024px){ .ranking-grid { grid-template-columns: repeat(5, 1fr); } }

        .ranking-section { min-width: 0; }
        .ranking-grid .ranking-section {
          background: linear-gradient(180deg, rgba(255,255,255,.028), rgba(255,255,255,0));
          border: 1px solid var(--line);
          border-radius: var(--r-md, 16px);
          padding: 12px 12px 14px;
        }
        .ranking-section h4 {
          margin: 0 0 12px; padding-bottom: 9px;
          font-size: 14px; font-weight: 800; letter-spacing: .2px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          border-bottom: 1px solid var(--line);
        }
        .rank-cards { display:flex; flex-direction: column; gap: 7px; }

        .rank-card {
          position: relative; display:grid;
          grid-template-columns: 24px minmax(0,1fr) auto; align-items:center;
          background: var(--bg-2, #16171c); border-radius: 12px;
          padding: 9px 10px; color: var(--text);
          border: 1px solid var(--line); gap: 6px;
          transition: transform .14s var(--ease), border-color .14s var(--ease), box-shadow .14s var(--ease);
        }
        @media (hover: hover) and (pointer: fine) {
          .rank-card:hover { transform: translateY(-1px); border-color: var(--muted-2); }
        }
        .rank-card .rank-badge {
          display:flex; align-items:center; justify-content:center;
          width:22px; height:22px; border-radius:999px;
          font-weight:800; font-size:12px; line-height:1;
          color: var(--muted); background: rgba(255,255,255,.05);
        }
        .rank-card .player-name {
          min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
          font-size:14px; font-weight:600;
        }
        .rank-card .player-score {
          font-weight:900; color:var(--text); font-size:16px; line-height:1;
          font-variant-numeric: tabular-nums; letter-spacing:-.3px;
        }
        .rank-empty { text-align:center; color:var(--muted); font-size:12.5px; padding:14px 0; }

        /* --- 포디움 (Top 3) --- */
        .rank-card.rank-1, .rank-card.rank-2, .rank-card.rank-3 { border-width:1px; }
        .rank-card.rank-1 .rank-badge,
        .rank-card.rank-2 .rank-badge,
        .rank-card.rank-3 .rank-badge { background: transparent; font-size:17px; width:22px; }

        .rank-card.rank-1 {
          background: linear-gradient(135deg, rgba(255,214,102,.20), rgba(232,197,107,.05) 60%, var(--bg-2));
          border-color: rgba(255,214,102,.55);
          box-shadow: 0 6px 20px rgba(232,197,107,.16), 0 0 0 1px rgba(255,214,102,.10) inset;
        }
        .rank-card.rank-1 .player-name { font-weight:800; color:#FDECBE; }
        .rank-card.rank-1 .player-score { color:#FFD97A; font-size:18px; }

        .rank-card.rank-2 {
          background: linear-gradient(135deg, rgba(214,222,235,.14), rgba(214,222,235,.03) 60%, var(--bg-2));
          border-color: rgba(210,220,235,.42);
        }
        .rank-card.rank-2 .player-name { font-weight:700; color:#E7ECF5; }
        .rank-card.rank-2 .player-score { color:#DCE4F0; }

        .rank-card.rank-3 {
          background: linear-gradient(135deg, rgba(214,158,110,.14), rgba(214,158,110,.03) 60%, var(--bg-2));
          border-color: rgba(214,158,110,.42);
        }
        .rank-card.rank-3 .player-name { font-weight:700; color:#F0D6BF; }
        .rank-card.rank-3 .player-score { color:#E9C097; }

        @media (max-width: 900px) { .scoreline { grid-template-columns: minmax(0,1fr) 64px 18px 64px minmax(0,1fr); } }
        @media (max-width: 480px) {
          .match-head { grid-template-columns: 1fr; grid-template-areas: "seq" "score" "actions"; row-gap: 8px; align-items: stretch; }
          .seq { font-size: 16px; }
          .scoreline { grid-template-columns: minmax(0,1fr) 60px 14px 60px minmax(0,1fr); }
          .head-actions { justify-content: flex-start; flex-wrap: wrap; }
          .head-actions button { padding: 6px 10px; }
          .gk-row { gap: 8px; }
        }
        @media (max-width: 360px) { .scoreline { grid-template-columns: minmax(0,1fr) 52px 12px 52px minmax(0,1fr); } .stat-input { width: 56px; } }
        @media (max-width: 720px) {
          .teams-grid { grid-template-columns: 1fr; }
          .record-grid { grid-template-columns: 1fr; }
          .table-wrap { padding: 4px; }
          .tbl tr:last-child td { border-bottom: none; }
          .player-name { flex-basis: 100%; }
        }
        @media (max-width: 480px) {
          .wrap { padding-left: 12px; padding-right: 12px; }
          .app-title { font-size: 17px; }
          .app-logo { width: 38px; height: 38px; font-size: 20px; border-radius: 12px; }
          .theme-toggle .seg { padding: 6px 9px; font-size: 11.5px; }
          .box { padding: 14px; }
          .box h3 { font-size: 15px; }
          .tab { padding: 8px 13px; font-size: 13px; }
          .panel { padding: 12px; }
          .panel-actions { width: 100%; }
          .panel-actions button { flex: 1 1 auto; }
        }
        * { -webkit-tap-highlight-color: transparent; }
`}</style>
    </div>
  );
}

/* ====== AddPlayer ====== */
function AddPlayer({ onAdd, disabled }: { onAdd: (name: string) => void; disabled?: boolean }) {
  const [name, setName] = useState("");
  return (
    <div className="row">
      <input
        placeholder="이름"
        value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && !disabled) { onAdd(name); setName(""); } }}
        disabled={disabled}
      />
      <button onClick={() => { if (!disabled) { onAdd(name); setName(""); } }} disabled={disabled}>추가</button>
    </div>
  );
}
