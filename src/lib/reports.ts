import { REPORTS_BUCKET, baseMime, extensionFor } from "./media";
import { errorText, supabase } from "./supabase";
import type { Attachment } from "./types";

/** Sube fotos y audio a la carpeta privada del establecimiento y crea el aviso. Devuelve un mensaje de error o null. */
export async function sendReport({ farmId, calfId, notes, urgent, photos, audio, transcript = "" }: { farmId: string; calfId: string | null; notes: string; urgent: boolean; photos: Blob[]; audio: Blob | null; transcript?: string }): Promise<{ error: string | null; id: string | null }> {
  if (!navigator.onLine) return { error: "Sin señal: el aviso necesita conexión para subir fotos y audio.", id: null };
  const id = crypto.randomUUID();
  const files: { blob: Blob; kind: Attachment["kind"]; name: string }[] = [
    ...photos.map((blob, i) => ({ blob, kind: "foto" as const, name: `foto-${i + 1}` })),
    ...(audio ? [{ blob: audio, kind: "audio" as const, name: "audio" }] : []),
  ];
  const attachments: Attachment[] = [];
  for (const f of files) {
    const mime = baseMime(f.blob.type || (f.kind === "foto" ? "image/jpeg" : "audio/webm"));
    const path = `${farmId}/${id}/${f.name}.${extensionFor(mime)}`;
    const { error } = await supabase.storage.from(REPORTS_BUCKET).upload(path, f.blob, { contentType: mime, upsert: false });
    if (error) { await removeAttachments(attachments); return { error: errorText(error, "No se pudo subir un archivo"), id: null }; }
    attachments.push({ path, kind: f.kind, mime });
  }
  const row: Record<string, unknown> = { id, farm_id: farmId, calf_id: calfId, notes: notes.trim(), urgent, attachments };
  if (transcript.trim()) row.transcript = transcript.trim();
  let { error } = await supabase.from("simple_guachera_reports").insert(row);
  // Si todavía no se corrió 0007_ia.sql la columna no existe: el texto del audio va en las notas.
  if (error && row.transcript && /transcript/i.test(error.message)) {
    ({ error } = await supabase.from("simple_guachera_reports").insert({ ...row, transcript: undefined, notes: `${row.notes}. Audio: ${transcript.trim()}`.slice(0, 2000) }));
  }
  if (error) { await removeAttachments(attachments); return { error: errorText(error, "No se pudo enviar el aviso"), id: null }; }
  return { error: null, id };
}

export async function removeAttachments(items: Attachment[]) {
  if (items.length) await supabase.storage.from(REPORTS_BUCKET).remove(items.map((a) => a.path));
}

/** Pide el análisis con IA (corre en Supabase). Devuelve un mensaje de error o null. */
export async function requestAnalysis(reportId: string) {
  const { error } = await supabase.functions.invoke("guachera-ia", { body: { report_id: reportId } });
  if (!error) return null;
  const ctx = (error as { context?: Response }).context;
  try { const body = ctx ? await ctx.json() : null; if (body?.error) return String(body.error); } catch { /* sin cuerpo */ }
  return /failed to send|fetch|not found|404/i.test(error.message) ? "La IA todavía no está activada en este establecimiento." : "No se pudo pedir el análisis con IA.";
}
