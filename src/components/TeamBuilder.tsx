import { useState } from "react";
import { FIELD_KEYS, PLAY_STYLES, SKILL_LEVELS, type FieldStats, type GKFieldProfile, type PlayerLite, type PlayerPos } from "../lib/cardTypes";
import { LEVEL_OVR, makeTempStats } from "../lib/cardMath";
import type { GetLiveCard } from "../lib/liveCard";
import { buildTeams, gkModeBlocked, recommendGkMode, reshuffleTeams, summarize, type GkMode, type Unit } from "../lib/teamBuilder";

type Profile = GKFieldProfile; // 실력 단계 + 성향
type Merc = { id: string; name: string; pos: PlayerPos } & Profile;
const DEFAULT_PROFILE: Profile = { level: "중", style: "밸런스형" };
const GK_MODE_LABEL: Record<GkMode, string> = { fixed: "진영 고정", perTeam: "팀별 배정", field: "필드 참여" };

export type TeamBuildResult = {
  rosters: string[][];                       // 팀 순서(A, B, C, D)대로 정식 선수 id
  headcounts: number[];                      // 팀별 필드 인원 (용병 포함)
  fieldGkIds: string[];                      // 필드로 뛰는 GK
  gkProfiles: Record<string, GKFieldProfile>;
};

function ProfileInput({ value, onChange, styleToo = true, label }: { value: Profile; onChange: (v: Profile) => void; styleToo?: boolean; label: string }) {
  return (<>
    <select className="mini-select" aria-label={`${label} 실력`} value={value.level} onChange={e => onChange({ ...value, level: e.target.value as Profile["level"] })}>
      {SKILL_LEVELS.map(l => <option key={l} value={l}>{l} ({LEVEL_OVR[l]})</option>)}
    </select>
    {styleToo && (
      <select className="mini-select" aria-label={`${label} 성향`} value={value.style} onChange={e => onChange({ ...value, style: e.target.value as Profile["style"] })}>
        {PLAY_STYLES.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
    )}
  </>);
}

/** 자동 팀 구성 (관리자 전용) */
export default function TeamBuilder({ players, getLiveCard, gkFieldProfiles, onGkProfile, teamLabels, dateLabel, readonly, onConfirm }: {
  players: PlayerLite[]; // 활성 선수
  getLiveCard: GetLiveCard;
  gkFieldProfiles: Record<string, GKFieldProfile>;
  onGkProfile: (playerId: string, v: GKFieldProfile) => void;
  teamLabels: string[];
  dateLabel: string;
  readonly: boolean;
  onConfirm: (r: TeamBuildResult) => void;
}) {
  const [checked, setChecked] = useState<string[]>([]);
  const [mercs, setMercs] = useState<Merc[]>([]);
  const [draft, setDraft] = useState<Omit<Merc, "id">>({ name: "", pos: "필드", ...DEFAULT_PROFILE });
  const [teamCount, setTeamCount] = useState(3);
  const [pickedMode, setPickedMode] = useState<GkMode | null>(null); // null = 추천값
  const [pickedGoal, setPickedGoal] = useState<string[] | null>(null); // null = OVR 높은 순
  const [temp, setTemp] = useState<Record<string, Profile>>({});      // 능력치 미입력 선수의 임시 실력
  const [result, setResult] = useState<Unit[][] | null>(null);

  if (readonly) {
    return <section className="box"><h3>자동 팀 구성</h3><p className="muted">관리자 잠금을 풀면 사용할 수 있습니다.</p></section>;
  }

  /** 조건이 바뀌면 이전 결과는 버린다 */
  const change = (fn: () => void) => { fn(); setResult(null); };

  const joined = players.filter(p => checked.includes(p.id));
  const mercGks = mercs.filter(m => m.pos === "GK");
  const gks = [
    ...joined.filter(p => p.pos === "GK").map(p => ({ id: p.id, name: p.name, merc: false, ovr: getLiveCard(p.id)?.ovr ?? LEVEL_OVR[(temp[p.id] ?? DEFAULT_PROFILE).level] })),
    ...mercGks.map(m => ({ id: m.id, name: m.name, merc: true, ovr: LEVEL_OVR[m.level] })),
  ].sort((a, b) => b.ovr - a.ovr);
  const regularGk = gks.filter(g => !g.merc).length;

  const recommended = recommendGkMode(teamCount, gks.length, regularGk);
  const mode = pickedMode && !gkModeBlocked(pickedMode, teamCount, gks.length, regularGk) ? pickedMode : recommended;
  const goalNeed = mode === "field" ? 0 : mode === "fixed" ? 2 : teamCount;
  const goalPool = mode === "fixed" ? gks.filter(g => !g.merc) : gks; // 진영 고정 GK 는 명단에 저장돼야 하므로 정식 선수만
  const goalIds = goalNeed === 0 ? []
    : pickedGoal?.filter(id => goalPool.some(g => g.id === id)) ?? goalPool.slice(0, goalNeed).map(g => g.id);
  const fieldGks = gks.filter(g => !goalIds.includes(g.id));
  const total = joined.length + mercs.length;

  const tempUnit = (id: string, name: string, v: Profile, merc: boolean): Unit =>
    ({ id, name, ovr: LEVEL_OVR[v.level], role: "field", stats: makeTempStats(LEVEL_OVR[v.level], v.style), style: v.style, merc });
  const fieldUnits = (): Unit[] => [
    ...joined.filter(p => !goalIds.includes(p.id)).map((p): Unit => {
      if (p.pos === "GK") return tempUnit(p.id, p.name, gkFieldProfiles[p.id] ?? DEFAULT_PROFILE, false);
      const c = getLiveCard(p.id);
      return c
        ? { id: p.id, name: p.name, ovr: c.ovr, role: "field", stats: c.stats as FieldStats, style: c.style, merc: false }
        : tempUnit(p.id, p.name, temp[p.id] ?? DEFAULT_PROFILE, false);
    }),
    ...mercs.filter(m => !goalIds.includes(m.id)).map(m => tempUnit(m.id, m.name, m, true)),
  ];
  const teamGks = (): Unit[] => mode === "perTeam"
    ? gks.filter(g => goalIds.includes(g.id)).map(g => ({ ...g, role: "gk" })) : [];

  const run = (again: boolean) => {
    if (goalIds.length !== goalNeed) return alert(`골문을 지킬 GK를 ${goalNeed}명 선택하세요.`);
    const field = fieldUnits();
    if (field.length < teamCount) return alert(`필드 선수가 팀 수(${teamCount})보다 적습니다.`);
    setResult(again && result ? reshuffleTeams(field, teamGks(), teamCount, result) : buildTeams(field, teamGks(), teamCount));
  };

  const addMerc = () => {
    const name = draft.name.trim() || `용병${mercs.length + 1}`;
    change(() => setMercs([...mercs, { ...draft, name, id: `merc_${Math.random().toString(36).slice(2, 9)}` }]));
    setDraft({ ...draft, name: "" });
  };

  /** 직접 이동. 팀별 배정 GK 는 상대 팀 GK 와 맞바꾼다 */
  const move = (id: string, to: number) => {
    if (!result) return;
    const from = result.findIndex(t => t.some(u => u.id === id));
    if (from < 0 || from === to) return;
    const unit = result[from].find(u => u.id === id)!;
    const back = unit.role === "gk" ? result[to].filter(u => u.role === "gk") : [];
    setResult(result.map((t, i) =>
      i === from ? [...t.filter(u => u.id !== id), ...back]
        : i === to ? [...t.filter(u => !back.includes(u)), unit] : t));
  };

  const confirm = () => {
    if (!result) return;
    const fixedIds = mode === "fixed" ? goalIds : [];
    const fieldGkIds = fieldGks.filter(g => !g.merc).map(g => g.id);
    onConfirm({
      rosters: result.map(t => [...t.filter(u => !u.merc).map(u => u.id), ...fixedIds]),
      headcounts: result.map(t => t.filter(u => u.role === "field").length),
      fieldGkIds,
      gkProfiles: Object.fromEntries(fieldGkIds.map(id => [id, gkFieldProfiles[id] ?? DEFAULT_PROFILE])),
    });
  };

  const needTemp = joined.filter(p => !getLiveCard(p.id) && (p.pos !== "GK" || goalIds.includes(p.id)));
  return (
    <section className="box team-builder">
      <h3>자동 팀 구성</h3>

      <h4>1. 참여자 <span className="subtle">{total}명 (정식 {joined.length} · 용병 {mercs.length})</span></h4>
      <div className="tb-players">
        {players.map(p => (
          <label key={p.id} className="checkline">
            <input type="checkbox" checked={checked.includes(p.id)}
              onChange={() => change(() => setChecked(checked.includes(p.id) ? checked.filter(x => x !== p.id) : [...checked, p.id]))} />
            {p.name}{p.pos === "GK" && <span className="badge-gk">GK</span>}
            <span className="subtle">{getLiveCard(p.id)?.ovr ?? "미입력"}</span>
          </label>
        ))}
      </div>
      {needTemp.length > 0 && (<>
        <div className="hint">능력치가 없는 선수는 이번 팀 구성에만 쓸 실력을 고르세요.</div>
        {needTemp.map(p => (
          <div className="row" key={p.id}><b>{p.name}</b>
            <ProfileInput label={p.name} styleToo={p.pos !== "GK"} value={temp[p.id] ?? DEFAULT_PROFILE} onChange={v => change(() => setTemp({ ...temp, [p.id]: v }))} />
          </div>
        ))}
      </>)}

      <h4>2. 용병</h4>
      <div className="row">
        <input aria-label="용병 이름" placeholder="이름" value={draft.name} style={{ width: 120 }} onChange={e => setDraft({ ...draft, name: e.target.value })} />
        <select aria-label="용병 포지션" value={draft.pos} onChange={e => setDraft({ ...draft, pos: e.target.value as PlayerPos })}>
          <option value="필드">필드</option><option value="GK">GK</option>
        </select>
        <ProfileInput label="용병" value={draft} onChange={v => setDraft({ ...draft, ...v })} />
        <button onClick={addMerc}>용병 추가</button>
      </div>
      {mercs.map(m => (
        <div className="row" key={m.id}>
          <b>{m.name}</b><span className="subtle">{m.pos} · {m.level} ({LEVEL_OVR[m.level]}) · {m.style}</span>
          <button className="danger" onClick={() => change(() => setMercs(mercs.filter(x => x.id !== m.id)))}>빼기</button>
        </div>
      ))}

      <h4>3. 팀 수와 GK 방식</h4>
      <div className="row">
        <select aria-label="팀 수" value={teamCount} onChange={e => change(() => { setTeamCount(+e.target.value); setPickedMode(null); setPickedGoal(null); })}>
          {[2, 3, 4].map(n => <option key={n} value={n}>{n}팀</option>)}
        </select>
        <select aria-label="GK 방식" value={mode} onChange={e => change(() => { setPickedMode(e.target.value as GkMode); setPickedGoal(null); })}>
          {(Object.keys(GK_MODE_LABEL) as GkMode[]).map(m => {
            const why = gkModeBlocked(m, teamCount, gks.length, regularGk);
            return <option key={m} value={m} disabled={!!why}>{GK_MODE_LABEL[m]}{m === recommended ? " (추천)" : ""}{why ? ` — ${why}` : ""}</option>;
          })}
        </select>
      </div>
      {goalNeed > 0 && (
        <div className="row"><span className="label-strong">골문 GK {goalNeed}명</span>
          {goalPool.map(g => (
            <label key={g.id} className="checkline">
              <input type="checkbox" checked={goalIds.includes(g.id)}
                onChange={() => change(() => setPickedGoal(goalIds.includes(g.id) ? goalIds.filter(x => x !== g.id) : [...goalIds, g.id]))} />
              {g.name} <span className="subtle">{g.ovr}</span>
            </label>
          ))}
        </div>
      )}
      {fieldGks.filter(g => !g.merc).map(g => (
        <div className="row" key={g.id}><b>{g.name}</b><span className="subtle">필드 참여</span>
          <ProfileInput label={g.name} value={gkFieldProfiles[g.id] ?? DEFAULT_PROFILE} onChange={v => change(() => onGkProfile(g.id, v))} />
        </div>
      ))}

      <div className="row">
        <button className="tb-primary" onClick={() => run(false)} disabled={total === 0}>자동 구성</button>
        {result && <button onClick={() => run(true)}>다시 섞기</button>}
      </div>

      {result && (<>
        {mode === "fixed" && <div className="hint">진영 고정 GK: {gks.filter(g => goalIds.includes(g.id)).map(g => g.name).join(", ")} — 모든 팀 명단에 들어가며 아래 평균에는 포함하지 않습니다.</div>}
        <div className="tb-teams">
          {result.map((team, i) => {
            const s = summarize(team);
            return (
              <div key={i} className="team-card" data-team={i} onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); move(e.dataTransfer.getData("text/plain"), i); }}>
                <b>{teamLabels[i]}</b> <span className="subtle">{s.size}명</span>
                <div className="tb-ovr">평균 OVR {s.ovr.toFixed(1)}{s.gkOvr != null && <span className="subtle"> (GK {s.gkOvr.toFixed(0)} 포함)</span>}</div>
                <div className="tb-stats">{FIELD_KEYS.map(k => <span key={k}><small>{k.toUpperCase()}</small>{s.stats[k].toFixed(1)}</span>)}</div>
                <div className="subtle">공격 {s.attack} · 밸런스 {s.balance} · 수비 {s.defense}</div>
                {[...team].sort((a, b) => (a.role === b.role ? b.ovr - a.ovr : a.role === "gk" ? 1 : -1)).map(u => (
                  <div key={u.id} className="tb-unit" draggable onDragStart={e => e.dataTransfer.setData("text/plain", u.id)}>
                    <span>{u.name}{u.role === "gk" && <span className="badge-gk">GK</span>}{u.merc && <span className="subtle"> 용병</span>}</span>
                    <b>{u.ovr}</b>
                    <select className="mini-select" aria-label={`${u.name} 팀`} value={i} onChange={e => move(u.id, +e.target.value)}>
                      {result.map((_, t) => <option key={t} value={t}>{teamLabels[t]}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
        <div className="row"><button className="tb-primary" onClick={confirm}>{dateLabel} 명단으로 확정</button></div>
      </>)}
    </section>
  );
}
