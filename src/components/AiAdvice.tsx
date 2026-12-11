import { useEffect, useState } from "react";
import { BrainCircuit, CircleAlert, Phone, RefreshCw, Sparkles, Stethoscope, Volume2 } from "lucide-react";
import { speak } from "../lib/plain";
import { supabase } from "../lib/supabase";
import type { AiResult, Protocol, Report } from "../lib/types";
import { Button } from "./ui";

type AiState = Pick<Report, "ai_status" | "ai_result" | "ai_error" | "ai_at">;

export const URGENCY: Record<AiResult["urgencia"], { label: string; cls: string }> = {
  baja: { label: "Urgencia baja", cls: "bg-emerald-100 text-emerald-800" },
  media: { label: "Urgencia media", cls: "bg-amber-100 text-amber-900" },
  alta: { label: "Urgencia alta", cls: "bg-orange-200 text-orange-900" },
  emergencia: { label: "EMERGENCIA", cls: "bg-rose-600 text-white" },
};
const PROB: Record<string, string> = { alta: "muy probable", media: "posible", baja: "menos probable" };

/** Sigue el estado del análisis en la base mientras la IA trabaja (en segundo plano, en Supabase). */
export function useAiState(reportId: string, initial?: AiState, enabled = true) {
  const [state, setState] = useState<AiState>(initial ?? { ai_status: "Analizando", ai_result: null, ai_error: "", ai_at: null });
  const status = state.ai_status;
  useEffect(() => { if (initial) setState(initial); }, [initial?.ai_status, initial?.ai_at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!enabled || status !== "Analizando") return;
    let tries = 0;
    const id = window.setInterval(async () => {
      tries += 1;
      const { data } = await supabase.from("simple_guachera_reports").select("ai_status,ai_result,ai_error,ai_at").eq("id", reportId).maybeSingle();
      if (data && data.ai_status !== "Analizando") setState(data as AiState);
      if (tries > 60) { window.clearInterval(id); setState((s) => ({ ...s, ai_status: "Error", ai_error: "La IA tardó demasiado. Probá de nuevo." })); }
    }, 3000);
    return () => window.clearInterval(id);
  }, [reportId, status, enabled]);
  return [state, setState] as const;
}

/** Operario: solo urgencia y cuidados sin medicamentos. El tratamiento lo indica el productor o veterinario. */
export function OperatorAiAdvice({ reportId }: { reportId: string }) {
  const [state] = useAiState(reportId);
  const r = state.ai_result;
  if (state.ai_status === "Analizando") return <div className="flex items-center gap-3 rounded-2xl bg-white p-4 text-left text-lg"><RefreshCw className="size-6 shrink-0 animate-spin text-brand" /><span>La IA está mirando el aviso para decirte qué hacer ahora…</span></div>;
  if (state.ai_status !== "Listo" || !r) return null;
  const say = [r.resumen, r.llamar_veterinario ? "Avisá ya al veterinario." : "", r.acciones_operario.length ? `Mientras tanto: ${r.acciones_operario.join(". ")}` : ""].filter(Boolean).join(" ");
  return <div className="space-y-3 rounded-2xl bg-white p-4 text-left">
    <div className="flex items-center justify-between gap-2">
      <span className={`rounded-full px-3 py-1 text-base font-black ${URGENCY[r.urgencia].cls}`}>{URGENCY[r.urgencia].label}</span>
      <button onClick={() => speak(say)} className="flex items-center gap-1 rounded-full bg-brand-soft px-3 py-1.5 font-bold text-brand-dark"><Volume2 className="size-5" />Escuchar</button>
    </div>
    <p className="text-xl font-bold">{r.resumen}</p>
    {r.llamar_veterinario ? <p className="flex items-center gap-2 rounded-xl bg-rose-600 px-3 py-2 text-lg font-black text-white"><Phone className="size-6" />Avisá ya al veterinario{r.motivo_veterinario ? `: ${r.motivo_veterinario}` : ""}</p> : null}
    {r.acciones_operario.length ? <div><p className="text-lg font-black">Mientras tanto:</p><ul className="mt-1 space-y-1 text-lg">{r.acciones_operario.map((a, i) => <li key={i} className="flex gap-2"><span className="font-black text-brand">✓</span>{a}</li>)}</ul></div> : null}
    <p className="text-sm text-slate-500">No le des remedios hasta que el productor o el veterinario lo indiquen en tu pantalla.</p>
  </div>;
}

/** Productor / veterinario: orientación completa, protocolo sugerido y botones para usarla. */
export function ManagerAiPanel({ report, protocols, onUseDiagnosis, onTreat, onAnalyze }: {
  report: Report; protocols: Protocol[]; onUseDiagnosis: (text: string) => void;
  onTreat: (s: { protocolId: string; diagnosis: string; severity: AiResult["gravedad"] }) => void; onAnalyze: () => Promise<string | null>;
}) {
  const [state, setState] = useAiState(report.id, { ai_status: report.ai_status ?? "", ai_result: report.ai_result ?? null, ai_error: report.ai_error ?? "", ai_at: report.ai_at ?? null });
  const [asking, setAsking] = useState(false);
  const r = state.ai_result;
  async function analyze() {
    setAsking(true);
    const problem = await onAnalyze();
    setAsking(false);
    setState((s) => (problem ? { ...s, ai_status: "Error", ai_error: problem } : { ...s, ai_status: "Analizando", ai_error: "" }));
  }

  if (state.ai_status === "Analizando") return <div className="flex items-center gap-2 rounded-xl bg-violet-50 px-3 py-3 text-sm text-violet-900"><RefreshCw className="size-4 animate-spin" />La IA está analizando las fotos, el audio y la historia del ternero…</div>;
  if (state.ai_status !== "Listo" || !r) return <div className="flex flex-wrap items-center gap-2 rounded-xl bg-violet-50 px-3 py-2 text-sm text-violet-900">
    {state.ai_status === "Error" ? <span className="flex min-w-0 flex-1 items-center gap-1"><CircleAlert className="size-4 shrink-0" />{state.ai_error || "No se pudo analizar."}</span> : <span className="min-w-0 flex-1">Analizá este aviso con IA: sugiere diagnóstico y protocolo en segundos.</span>}
    <Button variant="secondary" onClick={() => void analyze()} loading={asking} className="!h-9 shrink-0"><Sparkles />{state.ai_status === "Error" ? "Reintentar" : "Analizar con IA"}</Button>
  </div>;

  const protocol = protocols.find((p) => p.id === r.protocolo_id) ?? null;
  const top = r.diagnosticos[0]?.nombre ?? "";
  return <div className="space-y-3 rounded-xl border border-violet-200 bg-violet-50/60 p-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex items-center gap-1 font-black text-violet-900"><BrainCircuit className="size-4" />Orientación de la IA</span>
      <span className={`rounded-full px-2 py-0.5 text-xs font-black ${URGENCY[r.urgencia].cls}`}>{URGENCY[r.urgencia].label}</span>
      <span className="text-xs text-slate-500">confianza {r.confianza}</span>
      <button onClick={() => void analyze()} className="ml-auto text-xs font-semibold text-violet-700 underline" disabled={asking}>Volver a analizar</button>
    </div>
    <p className="text-base font-bold text-slate-900">{r.resumen}</p>
    {r.hallazgos_foto ? <p><strong>En las fotos:</strong> {r.hallazgos_foto}</p> : null}
    <ol className="space-y-1">{r.diagnosticos.map((d, i) => <li key={i}><strong>{i + 1}. {d.nombre}</strong> <span className="text-slate-500">({PROB[d.probabilidad] ?? d.probabilidad})</span> — {d.por_que}</li>)}</ol>
    {protocol ? <div className="rounded-lg bg-white p-2"><p><strong>Protocolo sugerido:</strong> {protocol.name} · {protocol.product} {protocol.dose} {protocol.route} · gravedad {r.gravedad}</p>{r.protocolo_motivo ? <p className="text-slate-600">{r.protocolo_motivo}</p> : null}</div>
      : <p className="rounded-lg bg-white p-2"><strong>Ningún protocolo cargado corresponde.</strong> {r.sin_protocolo}</p>}
    {r.llamar_veterinario ? <p className="flex items-start gap-2 rounded-lg bg-rose-100 p-2 font-semibold text-rose-900"><Phone className="mt-0.5 size-4 shrink-0" />Llamar al veterinario{r.motivo_veterinario ? `: ${r.motivo_veterinario}` : ""}</p> : null}
    {r.controlar.length ? <p><strong>Para confirmar, revisar:</strong> {r.controlar.join(" · ")}</p> : null}
    {r.acciones_operario.length ? <p><strong>Ya le indica al operario:</strong> {r.acciones_operario.join(" · ")}</p> : null}
    {r.preguntas.length ? <p><strong>Faltaría saber:</strong> {r.preguntas.join(" · ")}</p> : null}
    <div className="flex flex-col gap-2 sm:flex-row">
      {protocol ? <Button onClick={() => onTreat({ protocolId: protocol.id, diagnosis: top, severity: r.gravedad })} className="sm:flex-1"><Stethoscope />Indicar {protocol.name}</Button> : null}
      <Button variant="secondary" onClick={() => onUseDiagnosis([top, r.resumen].filter(Boolean).join(": "))} className="sm:flex-1">Usar como diagnóstico</Button>
    </div>
    <p className="text-xs text-slate-500">Es una orientación: revisá al ternero y confirmá vos el tratamiento.</p>
  </div>;
}
