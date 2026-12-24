import { useState } from "react";
import type { Season } from "../lib/cardTypes";
import { sortSeasonsDesc, validateSeason } from "../lib/seasons";

const newId = () => `s_${Math.random().toString(36).slice(2, 9)}`;
const blank = (): Season => ({ id: "", name: "", start: "", end: "" });

/** 시즌 추가 · 수정 · 삭제 (관리자 전용) */
export default function SeasonManager({ seasons, readonly, onChange }: {
  seasons: Season[]; readonly: boolean; onChange: (next: Season[]) => void;
}) {
  const [draft, setDraft] = useState<Season>(blank);
  const editing = !!draft.id;

  const submit = () => {
    if (readonly) return;
    const next = { ...draft, id: draft.id || newId(), name: draft.name.trim() };
    const err = validateSeason(next, seasons);
    if (err) return alert(err);
    onChange(seasons.some(s => s.id === next.id)
      ? seasons.map(s => (s.id === next.id ? next : s))
      : [...seasons, next]);
    setDraft(blank());
  };
  const remove = (s: Season) => {
    if (readonly) return;
    if (!window.confirm(`'${s.name}' 시즌을 삭제할까요?\n경기 기록은 지워지지 않고 "미지정"으로 표시됩니다.`)) return;
    onChange(seasons.filter(x => x.id !== s.id));
    if (draft.id === s.id) setDraft(blank());
  };

  return (
    <section className="box">
      <h3>시즌 관리</h3>
      <div className="hint">6개월 시상 집계용입니다. 어느 시즌에도 속하지 않는 날짜는 "미지정"으로 표시됩니다.</div>
      <div className="row">
        <input aria-label="시즌 이름" placeholder="이름 (예: 2027-2)" value={draft.name} disabled={readonly} style={{ width: 170 }}
          onChange={e => setDraft({ ...draft, name: e.target.value })} />
        <input aria-label="시작일" type="date" value={draft.start} disabled={readonly}
          onChange={e => setDraft({ ...draft, start: e.target.value })} />
        <span className="subtle">~</span>
        <input aria-label="종료일" type="date" value={draft.end} disabled={readonly}
          onChange={e => setDraft({ ...draft, end: e.target.value })} />
        <button onClick={submit} disabled={readonly}>{editing ? "수정 저장" : "시즌 추가"}</button>
        {editing && <button onClick={() => setDraft(blank())}>취소</button>}
      </div>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>이름</th><th>시작일</th><th>종료일</th><th>관리</th></tr></thead>
          <tbody>
            {sortSeasonsDesc(seasons).map(s => (
              <tr key={s.id}>
                <td className="bold">{s.name}</td><td>{s.start}</td><td>{s.end}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button onClick={() => setDraft(s)} disabled={readonly}>수정</button>{" "}
                  <button className="danger" onClick={() => remove(s)} disabled={readonly}>삭제</button>
                </td>
              </tr>
            ))}
            {seasons.length === 0 && <tr><td colSpan={4} className="muted">등록된 시즌이 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
