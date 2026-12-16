import type { Para } from "@/lib/reports/writing/emailModel";
import type { EmailModel } from "@/lib/reports/writing/emailModel";

// Read-only rendering of an email block model on a public page. React escapes every string; links were already
// restricted to http and https by the model builders.
function ParaView({ p }: { p: Para }) {
  return (
    <p className="text-sm">
      {p.map((r, i) =>
        r.href ? (
          <a key={i} href={r.href} target="_blank" rel="noopener noreferrer" className="text-teal-700 underline underline-offset-2">
            {r.t}
          </a>
        ) : (
          <span key={i}>{r.t}</span>
        ),
      )}
    </p>
  );
}

export function ModelSections({ model }: { model: EmailModel }) {
  return (
    <>
      {model.lead ? (
        <div className="mt-4 font-medium">
          <ParaView p={model.lead} />
        </div>
      ) : null}
      {model.sections.map((s) => (
        <section key={s.heading} className="mt-8">
          <h3 className="border-b border-zinc-200 pb-1 text-base font-semibold text-teal-800">{s.heading}</h3>
          <div className="mt-3 space-y-3">
            {s.paras.map((p, i) => (
              <ParaView key={i} p={p} />
            ))}
            {s.table ? (
              <table className="text-sm">
                <thead>
                  <tr>
                    {s.table.head.map((h) => (
                      <th key={h} className="pr-4 text-left font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.table.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((c, j) => (
                        <td key={j} className="pr-4">
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        </section>
      ))}
      {model.closing ? (
        <div className="mt-8">
          <ParaView p={model.closing} />
        </div>
      ) : null}
    </>
  );
}
