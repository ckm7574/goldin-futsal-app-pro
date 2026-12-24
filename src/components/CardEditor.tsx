import { useEffect, useState } from "react";
import { PLAY_STYLES, type FieldStats, type GKStats, type PlayerCard, type PlayerLite, type PlayStyle } from "../lib/cardTypes";
import { autoStyle, fieldOvr, hasStats, inputOvr, statKeysOf } from "../lib/cardMath";
import { faceUrlOf } from "../lib/defaultFaces";
import { missingInitialCards } from "../lib/initialCards";

const MIN = 1, MAX = 120;
const valid = (v: string) => /^\d+$/.test(v) && +v >= MIN && +v <= MAX;

/** 선수별 카드 능력치 입력 (관리자 전용) */
export default function CardEditor({ players, cards, readonly, busy, onSave, onSeed, onFace, onRemoveFace }: {
  players: PlayerLite[]; // 활성 선수만
  cards: Record<string, PlayerCard>;
  readonly: boolean;
  busy: Record<string, boolean>;
  onSave: (card: PlayerCard) => void;
  onSeed: (cards: Record<string, PlayerCard>) => void;
  onFace: (playerId: string, file: File) => void;
  onRemoveFace: (playerId: string) => void;
}) {
  const [pid, setPid] = useState("");
  const player = players.find(p => p.id === pid);
  const seed = missingInitialCards(players, cards);
  const seedCount = Object.keys(seed).length;

  return (
    <section className="box">
      <h3>선수 카드 능력치</h3>
      <div className="row">
        <select aria-label="카드 선수" value={pid} onChange={e => setPid(e.target.value)}>
          <option value="">-- 선수 선택 --</option>
          {players.map(p => {
            const c = cards[p.id];
            return <option key={p.id} value={p.id}>{p.name} ({p.pos}) · {hasStats(c, p.pos) ? `OVR ${inputOvr(c, p.pos)}` : "미입력"}</option>;
          })}
        </select>
        {seedCount > 0 && (
          <button disabled={readonly} onClick={() => { if (!readonly) onSeed(seed); }}>초기 능력치 표 채우기 ({seedCount}명)</button>
        )}
      </div>
      {player && (
        <Form key={`${player.id}-${player.pos}`} player={player} card={cards[player.id]} readonly={readonly}
          busy={!!busy[player.id]} onSave={onSave} onFace={onFace} onRemoveFace={onRemoveFace} />
      )}
    </section>
  );
}

function Form({ player, card, readonly, busy, onSave, onFace, onRemoveFace }: {
  player: PlayerLite; card?: PlayerCard; readonly: boolean; busy: boolean;
  onSave: (card: PlayerCard) => void;
  onFace: (playerId: string, file: File) => void;
  onRemoveFace: (playerId: string) => void;
}) {
  const isGK = player.pos === "GK";
  const keys = statKeysOf(player.pos);
  const saved = (isGK ? card?.gk : card?.field) as Record<string, number> | undefined;
  const savedOvr = isGK && card?.kind === "gk" && card.gk ? String(card.ovr) : "";
  const savedSig = JSON.stringify([saved ?? null, savedOvr, card?.styleOverride ?? null]);

  const [vals, setVals] = useState<Record<string, string>>({});
  const [ovr, setOvr] = useState("");
  const [style, setStyle] = useState<PlayStyle | "">("");
  // 저장된 값이 바뀌면(다른 기기 포함) 입력칸도 맞춘다
  useEffect(() => {
    setVals(Object.fromEntries(keys.map(k => [k, saved ? String(saved[k]) : ""])));
    setOvr(savedOvr);
    setStyle(card?.styleOverride ?? "");
  }, [savedSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const complete = keys.every(k => valid(vals[k] ?? "")) && (!isGK || valid(ovr));
  const nums = Object.fromEntries(keys.map(k => [k, +(vals[k] ?? 0)]));

  const save = () => {
    if (readonly) return;
    if (!complete) return alert(`모든 능력치를 ${MIN}~${MAX} 사이 숫자로 입력하세요.`);
    const base = { ...card, playerId: player.id, styleOverride: style || null };
    onSave(isGK
      ? { ...base, kind: "gk", gk: nums as GKStats, ovr: +ovr }
      : { ...base, kind: "field", field: nums as FieldStats, ovr: fieldOvr(nums as FieldStats) });
  };

  return (
    <div className="card-form">
      <div className="card-form-grid">
        {keys.map(k => (
          <label key={k}>
            <span>{k.toUpperCase()}</span>
            <input inputMode="numeric" value={vals[k] ?? ""} disabled={readonly}
              onChange={e => setVals({ ...vals, [k]: e.target.value.trim() })} />
          </label>
        ))}
        <label>
          <span>OVR</span>
          {isGK
            ? <input inputMode="numeric" value={ovr} disabled={readonly} onChange={e => setOvr(e.target.value.trim())} />
            : <output>{complete ? fieldOvr(nums as FieldStats) : "-"}</output>}
        </label>
      </div>
      <div className="row">
        <label>성향{" "}
          <select value={style} disabled={readonly} onChange={e => setStyle(e.target.value as PlayStyle | "")}>
            <option value="">자동{!isGK && complete ? ` (${autoStyle(nums as FieldStats)})` : ""}</option>
            {PLAY_STYLES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button onClick={save} disabled={readonly}>능력치 저장</button>
      </div>
      <div className="row">
        <span className="label-strong">카드 얼굴</span>
        {faceUrlOf(player.id, card) && <img src={faceUrlOf(player.id, card)} alt="카드 얼굴" className="card-face-thumb" />}
        {!readonly && (
          <label className="file-btn">
            {busy ? "올리는 중…" : card?.faceUrl ? "이미지 바꾸기" : "이미지 올리기"}
            <input type="file" accept="image/png,image/webp" disabled={busy} style={{ display: "none" }}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFace(player.id, f); }} />
          </label>
        )}
        {card?.faceUrl && <button className="danger" disabled={readonly || busy} onClick={() => onRemoveFace(player.id)}>올린 이미지 삭제</button>}
        <span className="hint">투명 PNG, 663×1024 (올리지 않으면 기본 얼굴 사용)</span>
      </div>
    </div>
  );
}
