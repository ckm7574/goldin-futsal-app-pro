import { useEffect, useState } from "react";
import type { PlayerLite } from "../lib/cardTypes";
import type { GetLiveCard } from "../lib/liveCard";
import type { PlayerLabuTimeline } from "../lib/labu/types";
import PlayerCard from "./PlayerCard";

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function CardOrEmpty({ player, getLiveCard }: { player: PlayerLite; getLiveCard: GetLiveCard }) {
  const card = getLiveCard(player.id);
  return card
    ? <PlayerCard card={card} />
    : <div className="pcard-empty"><b>{player.name}</b><span>능력치 미입력</span></div>;
}

/** 활성 선수 카드 목록 */
export function CardGallery({ players, getLiveCard }: { players: PlayerLite[]; getLiveCard: GetLiveCard }) {
  const [sort, setSort] = useState<"ovr" | "name">("ovr");
  const byName = (a: PlayerLite, b: PlayerLite) => a.name.localeCompare(b.name, "ko-KR");
  const ovr = (p: PlayerLite) => getLiveCard(p.id)?.ovr ?? -Infinity; // 미입력은 맨 뒤
  const list = [...players].sort((a, b) => {
    if (sort === "name") return byName(a, b);
    const x = ovr(a), y = ovr(b);
    return x === y ? byName(a, b) : y - x;
  });
  return (
    <section className="box">
      <h3>선수 카드</h3>
      <div className="row">
        <label>정렬{" "}
          <select value={sort} onChange={e => setSort(e.target.value as "ovr" | "name")}>
            <option value="ovr">OVR순</option>
            <option value="name">이름순</option>
          </select>
        </label>
      </div>
      <div className="pcard-grid">
        {list.map(p => <CardOrEmpty key={p.id} player={p} getLiveCard={getLiveCard} />)}
      </div>
    </section>
  );
}

/** 포메이션에서 선수를 눌렀을 때 뜨는 카드 */
export function CardModal({ player, getLiveCard, onClose }: { player: PlayerLite; getLiveCard: GetLiveCard; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="pcard-modal" role="dialog" aria-modal="true" aria-label={`${player.name} 카드`} onClick={onClose}>
      <div className="pcard-modal-body" onClick={e => e.stopPropagation()}>
        <CardOrEmpty player={player} getLiveCard={getLiveCard} />
        <button onClick={onClose}>닫기</button>
      </div>
    </div>
  );
}

/** 선수 정보 패널: 카드 + 라부 기록 + 영구 능력치 변동 */
export function PlayerCardInfo({ player, getLiveCard, labuOn, timeline }: {
  player: PlayerLite; getLiveCard: GetLiveCard; labuOn: boolean; timeline?: PlayerLabuTimeline;
}) {
  const days = [...(timeline?.days ?? [])].reverse();
  const permanent = days.filter(d => d.permanentChange !== 0);
  return (
    <div className="player-card-info">
      <div className="player-card-info-card"><CardOrEmpty player={player} getLiveCard={getLiveCard} /></div>
      <div className="player-card-info-labu">
        {!labuOn ? <p className="muted">라부 미적용</p> : (<>
          <h4>라부 기록</h4>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: "auto" }}>
            <table className="tbl">
              <thead><tr><th>날짜</th><th>라부</th><th>상세</th><th>누적</th><th>영구</th><th>규칙</th></tr></thead>
              <tbody>
                {days.map(d => (
                  <tr key={d.date}>
                    <td>{d.date}</td>
                    <td className="bold">{signed(d.labu)}</td>
                    <td>{d.absent ? "결석 · 직전 라부 유지" : d.parts.map(x => `${x.label} ${signed(x.value)}`).join(", ") || "-"}</td>
                    <td>{signed(d.cumulative)}</td>
                    <td>{d.permanentChange ? signed(d.permanentChange) : "-"}</td>
                    <td>{d.ruleId ?? "-"}</td>
                  </tr>
                ))}
                {days.length === 0 && <tr><td colSpan={6} className="muted">기록이 없습니다.</td></tr>}
              </tbody>
            </table>
          </div>
          <h4 style={{ marginTop: 14 }}>영구 능력치 변동 내역</h4>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>날짜</th><th>변동</th><th>변경 후 OVR</th></tr></thead>
              <tbody>
                {permanent.map(d => <tr key={d.date}><td>{d.date}</td><td className="bold">{signed(d.permanentChange)}</td><td>{d.ovrAfter}</td></tr>)}
                {permanent.length === 0 && <tr><td colSpan={3} className="muted">변동이 없습니다.</td></tr>}
              </tbody>
            </table>
          </div>
        </>)}
      </div>
    </div>
  );
}
