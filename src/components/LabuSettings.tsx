import { useState } from "react";
import type { LabuConfig } from "../lib/cardTypes";
import { RULES } from "../lib/labu/rules";

const ruleIds = Object.keys(RULES);
const hasRealRule = ruleIds.some(id => id !== "none");

/** 라부 켜기/끄기 · 시작일 · 규칙 버전 (관리자 전용) */
export default function LabuSettings({ config, dates, lastPlayed, readonly, onChange }: {
  config: LabuConfig;
  dates: string[];            // sessionsByDate 에 있는 날짜
  lastPlayed: string | null;  // 경기 기록이 있는 마지막 날짜
  readonly: boolean;
  onChange: (next: LabuConfig) => void;
}) {
  const [ruleId, setRuleId] = useState(ruleIds[0]);
  const [from, setFrom] = useState("");
  const [note, setNote] = useState("");
  const set = (patch: Partial<LabuConfig>) => { if (!readonly) onChange({ ...config, ...patch }); };
  const isPast = (d: string) => d < new Date().toLocaleDateString("sv-SE") || (!!lastPlayed && d <= lastPlayed);

  const add = () => {
    if (!from) return alert("적용 시작일을 선택하세요.");
    if (isPast(from) && !window.confirm(`${from}은 이미 지난 날짜입니다.\n이 날짜 이후의 과거 라부 결과가 바뀝니다. 추가할까요?`)) return;
    set({ versions: [...config.versions, { id: ruleId, effectiveFrom: from, ...(note.trim() ? { note: note.trim() } : {}) }] });
    setFrom(""); setNote("");
  };
  const remove = (i: number) => {
    const v = config.versions[i];
    if (!window.confirm(`${v.effectiveFrom}부터 적용한 규칙 '${v.id}'을 삭제할까요?${isPast(v.effectiveFrom) ? "\n과거 라부 결과가 바뀝니다." : ""}`)) return;
    set({ versions: config.versions.filter((_, j) => j !== i) });
  };

  const versions = config.versions.map((v, i) => ({ ...v, i })).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return (
    <section className="box">
      <h3>라부 설정</h3>
      {!hasRealRule && <div className="hint">등록된 라부 규칙 없음 — 켜도 모든 선수의 라부는 0입니다.</div>}
      <div className="row">
        <label className="checkline">
          <input type="checkbox" checked={config.enabled} disabled={readonly} onChange={e => set({ enabled: e.target.checked })} />
          라부 켜기
        </label>
        <label>시작일{" "}
          <select value={config.startDate ?? ""} disabled={readonly} onChange={e => set({ startDate: e.target.value || null })}>
            <option value="">-- 선택 --</option>
            {[...new Set([...dates, ...(config.startDate ? [config.startDate] : [])])].sort().reverse()
              .map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        {config.enabled && !config.startDate && <span className="hint">시작일을 골라야 적용됩니다.</span>}
      </div>
      <h4>규칙 버전</h4>
      <div className="row">
        <select aria-label="규칙" value={ruleId} disabled={readonly} onChange={e => setRuleId(e.target.value)}>
          {ruleIds.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
        <input aria-label="적용 시작일" type="date" value={from} disabled={readonly} onChange={e => setFrom(e.target.value)} />
        <input aria-label="메모" placeholder="메모(선택)" value={note} disabled={readonly} onChange={e => setNote(e.target.value)} style={{ width: 160 }} />
        <button onClick={add} disabled={readonly}>버전 추가</button>
      </div>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>적용 시작일</th><th>규칙</th><th>메모</th><th>관리</th></tr></thead>
          <tbody>
            {versions.map(v => (
              <tr key={v.i}>
                <td>{v.effectiveFrom}</td><td>{v.id}{RULES[v.id] ? "" : " (등록 안 됨)"}</td><td>{v.note ?? ""}</td>
                <td><button className="danger" disabled={readonly} onClick={() => remove(v.i)}>삭제</button></td>
              </tr>
            ))}
            {versions.length === 0 && <tr><td colSpan={4} className="muted">추가된 버전이 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
