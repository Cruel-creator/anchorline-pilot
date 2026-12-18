import type { loadHistory } from "@/lib/status/history";

const labels = { ok: "Successful", error: "Failed", skipped: "Skipped", running: "Running" };
const keys = ["ok", "error", "skipped", "running"] as const;
const dateLabel = new Intl.DateTimeFormat("en-GB", { timeZone:"UTC", day:"numeric", month:"short" });

export function RunHistory({ days }: { days: Awaited<ReturnType<typeof loadHistory>> }) {
  if (!days?.length) return <p>Run history unavailable.</p>;
  const counts = days.map(d => keys.reduce((n,k) => n + d[k], 0));
  const total = counts.reduce((a,b) => a+b, 0);
  const peak = Math.max(...counts, 1);
  if (!total) return <p>No scheduled runs recorded in the last seven days.</p>;
  return <section className="ops-history" aria-label="Scheduled run history">
    <div>
      <h2>Scheduled runs</h2>
      <div className="ops-bars">
        {days.map((day,i) => {
          const description = day.date + " · " + (counts[i] ? keys.map(k => labels[k]+" "+day[k]).join(", ") : "No records");
          return <div key={day.date} className="ops-column" role="img" aria-label={description} title={description}>
            <b>{counts[i] || "—"}</b>
            <div className="ops-stack" style={{height: (counts[i]/peak*120)+"px"}}>
              {keys.map(k => day[k] > 0 && <i key={k} data-outcome={k} style={{flexGrow:day[k]}} />)}
            </div>
            <small>{dateLabel.format(new Date(day.date))}</small>
          </div>;
        })}
      </div>
    </div>
    <div className="ops-totals">
      <h2>Last 7 days</h2>
      <strong>{total.toLocaleString("en-US")} runs</strong>
      {keys.map(k => <div key={k}><i data-outcome={k}/>{labels[k]}<b>{days.reduce((n,d)=>n+d[k],0)}</b></div>)}
    </div>
    <details><summary>Daily breakdown · New York time</summary>
      <div className="ops-scroll"><table><thead><tr><th>Date</th>{keys.map(k=><th key={k}>{labels[k]}</th>)}</tr></thead>
        <tbody>{days.map((d,i)=><tr key={d.date}><th>{d.date}</th>{keys.map(k=><td key={k}>{counts[i] ? d[k] : "—"}</td>)}</tr>)}</tbody>
      </table></div>
      <p>Today is partial. A dash means no records. Skips include closed markets, locks and stale triggers. Manual runs are excluded.</p>
    </details>
  </section>;
}
