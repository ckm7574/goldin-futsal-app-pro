import {
  CartesianGrid, Legend, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis,
  Radar, RadarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { MIN_DAYS, MIN_MATE_GAMES, type DayPoint, type Mate, type PlayerAnalysis, type RadarItem } from "../lib/playerAnalysis";

/** 기간 필터가 적용된 누적 집계 한 줄 (전체 순위 탭과 같은 값) */
export type ProfileRow = { goals: number; assists: number; def: number; cleansheets?: number; teamBonus: number; total: number };
type Props = {
  player: { name: string; pos: "필드" | "GK"; photo?: string | null };
  profile: ProfileRow;
  analysis: PlayerAnalysis;
};

const GOLD = "#D4AF37", GRAY = "#9A9DA6";
const TIP = { background: "#16181f", border: "1px solid #2b2d35", borderRadius: 10, padding: "8px 10px", fontSize: 13 };

const md = (iso: string) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
const dots = (iso: string) => iso.replace(/-/g, "."); // 하이픈에서 줄이 바뀌지 않게
const pct = (v: number | null) => (v == null ? "–" : `${Math.round(v)}%`);
const dec = (v: number | null, digits: number) => (v == null ? "–" : v.toFixed(digits));

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="pa-tile"><small>{label}</small><b>{value}</b>{sub && <span>{sub}</span>}</div>;
}

function MateTable({ title, mates }: { title: string; mates: Mate[] }) {
  return (
    <div className="pa-mates">
      <h5>{title}</h5>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>이름</th><th>함께 뛴 경기</th><th>승률</th></tr></thead>
          <tbody>{mates.map(m => <tr key={m.id}><td>{m.name}</td><td>{m.games}</td><td className="bold">{pct(m.rate)}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

const DayTip = ({ active, payload }: any) => {
  const d: DayPoint | undefined = active ? payload?.[0]?.payload : undefined;
  return d ? <div style={TIP}><b>{d.date}</b><div>총점 {d.total}점</div><div>골 {d.goals} · 도움 {d.assists}</div></div> : null;
};
const RadarTip = ({ active, payload }: any) => {
  const d: RadarItem | undefined = active ? payload?.[0]?.payload : undefined;
  return d ? <div style={TIP}><b>{d.stat}</b><div>회차당 {d.mine.toFixed(2)} · 클럽 평균 {d.club.toFixed(2)}</div></div> : null;
};

export default function PlayerAnalysisView({ player, profile, analysis: a }: Props) {
  const isGK = player.pos === "GK";
  const { form, records } = a;
  const trend = form.diff >= 0.5 ? { mark: "▲", color: "var(--ok)" } : form.diff <= -0.5 ? { mark: "▼", color: "var(--danger)" } : { mark: "–", color: "var(--muted)" };
  const radarMax = a.radar ? Math.ceil(Math.max(100, ...a.radar.map(r => r.value)) / 50) * 50 : 100;
  const fieldSub = a.field ? (isGK ? `필드로 뛴 ${a.field.games}경기` : `${a.field.games}경기 기준`) : undefined;

  return (
    <div className="analysis">
      <div className="player-stat-card">
        <div className="player-stat-photo-wrap">
          {player.photo
            ? <img src={player.photo} alt={player.name} className="player-stat-photo" />
            : <div className="player-stat-photo-placeholder">{player.name.slice(0, 1)}</div>}
        </div>
        <div className="player-stat-info">
          <div className="player-stat-name">{player.name}</div>
          <div className="player-stat-meta"><span className="player-stat-pos">{player.pos}</span></div>
          <div className="player-stat-nums">
            <span><b>{profile.goals}</b><small>골</small></span>
            <span><b>{profile.assists}</b><small>도움</small></span>
            <span><b>{profile.def}</b><small>수비상</small></span>
            {isGK && <span><b>{profile.cleansheets ?? 0}</b><small>CS</small></span>}
            <span><b>{profile.teamBonus}</b><small>팀보너스</small></span>
            <span className="player-stat-total"><b>{profile.total}</b><small>합계</small></span>
          </div>
        </div>
      </div>

      <div className="pa-tiles">
        <Tile label="참여 회차" value={`${a.days}회`} />
        <Tile label="회차당 평균 점수" value={dec(a.average, 1)} />
        <Tile label="팀 성적 (승-무-패)" value={`${a.record.w}-${a.record.d}-${a.record.l}`} sub={`승률 ${pct(a.record.rate)}`} />
        <Tile label="총점 순위" value={`${a.totalRank.rank}위`} sub={`전체 ${a.totalRank.of}명`} />
        {a.averageRank
          ? <Tile label="평균 점수 순위" value={`${a.averageRank.rank}위`} sub={`참여 ${MIN_DAYS}회 이상 ${a.averageRank.of}명`} />
          : <Tile label="평균 점수 순위" value="–" sub={`참여 ${MIN_DAYS}회 이상부터`} />}
        {a.gk && (<>
          <Tile label="클린시트율" value={pct(a.gk.cleanSheetRate)} sub={`골문 ${a.gk.games}경기`} />
          <Tile label="경기당 실점" value={dec(a.gk.conceded, 2)} />
          <Tile label="키퍼상" value={`${a.gk.awards}회`} />
        </>)}
        {a.field && (<>
          <Tile label="경기당 골" value={dec(a.field.goals, 2)} sub={fieldSub} />
          <Tile label="경기당 도움" value={dec(a.field.assists, 2)} sub={fieldSub} />
          <Tile label="경기당 공격포인트" value={dec(a.field.points, 2)} sub={fieldSub} />
        </>)}
      </div>

      <h4>최근 폼</h4>
      <div className="pa-form">
        <div><b className="pa-trend" style={{ color: trend.color }}>{trend.mark}</b> 최근 {form.recent.length}회 평균 <b>{dec(form.recentAverage, 1)}</b> <span className="subtle">vs 이 기간 평균 {dec(a.average, 1)}</span></div>
        <div className="pa-chips">{form.recent.map(d => <span key={d.date}>{md(d.date)} <b>{d.total}점</b></span>)}</div>
      </div>

      <div className="pa-charts">
        <div>
          <h4>회차별 점수 <span className="subtle">점선 = 이 기간 평균 {dec(a.average, 1)}</span></h4>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart data={a.series} margin={{ top: 16, right: 22, bottom: 0, left: -20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#23252B" />
              <XAxis dataKey="date" tickFormatter={md} stroke="#EAEAEA" tick={{ fontSize: 12 }} minTickGap={12} />
              <YAxis stroke="#EAEAEA" tick={{ fontSize: 12 }} allowDecimals={false} />
              <Tooltip content={<DayTip />} />
              <ReferenceLine y={a.average} stroke={GRAY} strokeDasharray="5 5" />
              <Line type="monotone" dataKey="total" stroke={GOLD} strokeWidth={2} dot={{ r: 3, fill: GOLD }} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div>
          <h4>클럽 평균과 비교 <span className="subtle">회차당 평균, 클럽 평균 = 100</span></h4>
          {a.radar ? (
            <ResponsiveContainer width="100%" height={280}>
              <RadarChart data={a.radar.map(r => ({ ...r, base: 100 }))} outerRadius="70%">
                <PolarGrid stroke="#33363f" />
                <PolarAngleAxis dataKey="stat" tick={{ fill: "#EAEAEA", fontSize: 12 }} />
                <PolarRadiusAxis domain={[0, radarMax]} tick={false} axisLine={false} />
                <Radar name={player.name} dataKey="value" stroke={GOLD} fill={GOLD} fillOpacity={0.5} isAnimationActive={false} />
                <Radar name="클럽 평균" dataKey="base" stroke={GRAY} strokeWidth={2} fill="none" isAnimationActive={false} />
                <Tooltip content={<RadarTip />} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </RadarChart>
            </ResponsiveContainer>
          ) : <p className="muted">이 기간에 {MIN_DAYS}회 이상 참여한 선수가 없어 비교할 수 없습니다.</p>}
        </div>
      </div>

      <h4>함께 뛴 동료</h4>
      {a.frequentMates.length ? (
        <div className="pa-mates-grid">
          <MateTable title="같이 뛰면 잘 되는 동료 Top 3" mates={a.bestMates} />
          <MateTable title="같이 뛴 경기 많은 동료 Top 3" mates={a.frequentMates} />
        </div>
      ) : <p className="muted">함께 {MIN_MATE_GAMES}경기 이상 뛴 동료가 없습니다</p>}

      <h4>개인 기록</h4>
      <div className="pa-tiles">
        <Tile label="한 회차 최고 점수" value={`${records.bestScore.value}점`} sub={dots(records.bestScore.date)} />
        <Tile label="한 회차 최다 골" value={records.bestGoals ? `${records.bestGoals.value}골` : "–"} sub={records.bestGoals ? dots(records.bestGoals.date) : undefined} />
        <Tile label="최장 연속 참여" value={`${records.streak.value}회`} sub={records.streak.value > 1 ? `${dots(records.streak.from)} ~ ${dots(records.streak.to)}` : dots(records.streak.from)} />
      </div>
    </div>
  );
}
