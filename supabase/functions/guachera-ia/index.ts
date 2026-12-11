// SInPLe Guachera · análisis de avisos con IA (Supabase Edge Function "guachera-ia").
//
// Recibe { report_id }, verifica que quien llama pertenezca al establecimiento, responde enseguida
// y en segundo plano: junta las fotos, el audio pasado a texto, la historia del ternero, lo que pasa
// en la guachera y los protocolos del establecimiento; le pide a Claude una orientación y la guarda en
// simple_guachera_reports.ai_result. La app la lee de ahí (el operario ve solo urgencia y cuidados
// sin medicamentos; productor / veterinario ven todo y confirman el tratamiento).
//
// Secreto necesario (Edge Functions → Secrets): ANTHROPIC_API_KEY.
import Anthropic from "npm:@anthropic-ai/sdk@1.14.0";
import { createClient } from "npm:@supabase/supabase-js@2.86.0";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const BUCKET = "simple-guachera-avisos";
const MODEL = "claude-opus-5-5";
const MAX_PER_DAY = 40; // análisis por establecimiento cada 24 h (control de costo)
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["urgencia", "resumen", "hallazgos_foto", "diagnosticos", "protocolo_id", "protocolo_motivo", "sin_protocolo", "gravedad", "acciones_operario", "controlar", "llamar_veterinario", "motivo_veterinario", "preguntas", "confianza"],
  properties: {
    urgencia: { type: "string", enum: ["baja", "media", "alta", "emergencia"] },
    resumen: { type: "string", description: "Una o dos oraciones simples: qué parece que tiene y qué hacer." },
    hallazgos_foto: { type: "string", description: "Qué se ve en las fotos (o por qué no sirven). Vacío si no hay fotos." },
    diagnosticos: {
      type: "array",
      description: "De 1 a 3 diagnósticos probables, del más al menos probable.",
      items: {
        type: "object", additionalProperties: false, required: ["nombre", "probabilidad", "por_que"],
        properties: { nombre: { type: "string" }, probabilidad: { type: "string", enum: ["alta", "media", "baja"] }, por_que: { type: "string" } },
      },
    },
    protocolo_id: { type: "string", description: "id EXACTO de un protocolo de la lista del establecimiento, o vacío si ninguno corresponde." },
    protocolo_motivo: { type: "string" },
    sin_protocolo: { type: "string", description: "Si ningún protocolo corresponde: qué tipo de tratamiento debería evaluar el veterinario. Vacío si hay protocolo." },
    gravedad: { type: "string", enum: ["Leve", "Moderado", "Grave"] },
    acciones_operario: { type: "array", items: { type: "string" }, description: "Cuidados inmediatos SIN medicamentos que el operario puede hacer ya." },
    controlar: { type: "array", items: { type: "string" }, description: "Qué revisar en el ternero para confirmar (temperatura, deshidratación, etc.)." },
    llamar_veterinario: { type: "boolean" },
    motivo_veterinario: { type: "string" },
    preguntas: { type: "array", items: { type: "string" }, description: "Datos que faltan y cambiarían la conclusión." },
    confianza: { type: "string", enum: ["alta", "media", "baja"] },
  },
} as const;

export type AiResult = {
  urgencia: "baja" | "media" | "alta" | "emergencia"; resumen: string; hallazgos_foto: string;
  diagnosticos: { nombre: string; probabilidad: "alta" | "media" | "baja"; por_que: string }[];
  protocolo_id: string; protocolo_motivo: string; sin_protocolo: string; gravedad: "Leve" | "Moderado" | "Grave";
  acciones_operario: string[]; controlar: string[]; llamar_veterinario: boolean; motivo_veterinario: string;
  preguntas: string[]; confianza: "alta" | "media" | "baja";
};

export const SYSTEM = `Sos un asistente veterinario especializado en crianza artificial de terneros (guachera) en tambos de Argentina.
Un operario mandó un aviso desde el campo (síntomas marcados, a veces fotos y un audio pasado a texto). Tu trabajo es orientar rápido y con criterio al productor o veterinario del establecimiento, que es quien decide.

Cómo trabajar:
- Usá todo el contexto: edad en días, calostrado y proteínas totales séricas, pesadas, tratamientos previos (y si respondieron), otros avisos y tratamientos recientes de la guachera (posible brote) y los síntomas.
- Pensá en las causas más frecuentes según la edad: diarreas neonatales (E. coli, rotavirus/coronavirus, Cryptosporidium, Salmonella, coccidios), neumonías, onfalitis/onfaloflebitis, artritis, falla de transferencia pasiva, problemas de manejo de la leche o del agua.
- En diarrea valorá la deshidratación y la acidosis (pliegue de piel, ojos hundidos, reflejo de succión, si se para) y decí qué revisar.
- Describí lo que de verdad se ve en las fotos (heces, postura, ojos, ombligo, articulaciones, secreciones). Si la foto no sirve, decilo y pedí la que haría falta.
- Si el audio no se entiende o falta información, bajá la confianza y hacé preguntas concretas.
- Elegí protocolo SOLO de la lista del establecimiento, copiando su id exacto. Si ninguno corresponde, dejá protocolo_id vacío y explicá en sin_protocolo qué debería evaluar el veterinario. Nunca inventes productos ni dosis que no estén en la lista.
- acciones_operario: solo cuidados sin medicamentos (aislar, abrigo o sombra, cama seca, ofrecer agua o electrolitos orales si el establecimiento los usa, no forzar la leche, medir temperatura, avisar si empeora). Nada de antibióticos, antiinflamatorios ni dosis.
- llamar_veterinario = true ante signos de gravedad (no se para, deshidratación marcada, respiración muy dificultosa, temperatura muy alta o muy baja, convulsiones, sangre abundante) o si no responde al tratamiento.
- urgencia "emergencia" solo si hay riesgo de muerte en horas.
- Escribí en castellano rioplatense, simple y corto, para gente de campo. Sin tecnicismos innecesarios.
- Es una orientación: el veterinario confirma. No lo digas en cada campo, ya lo sabe.`;

const daysBetween = (from: string, to: Date) => Math.floor((to.getTime() - new Date(from + "T12:00:00Z").getTime()) / 86_400_000);
const dateOnly = (iso: string) => iso.slice(0, 10);

type Row = Record<string, unknown>;
/** Arma el texto de contexto que acompaña a las fotos (función pura, para poder probarla). */
export function buildContext(input: {
  now: Date; report: Row; calf: Row | null; weights: Row[]; treatments: Row[]; protocols: Row[];
  farmTreatments: Row[]; farmReports: Row[]; photoCount: number; hasAudio: boolean;
}) {
  const { now, report, calf } = input;
  const lines: string[] = [];
  lines.push(`Aviso del operario (${String(report.author_name || "operario")}, ${String(report.created_at).slice(0, 16).replace("T", " ")}):`);
  lines.push(`- Síntomas / notas: ${String(report.notes || "(sin texto)")}`);
  lines.push(`- Marcado como urgente: ${report.urgent ? "sí" : "no"}`);
  lines.push(`- Audio: ${input.hasAudio ? (String(report.transcript || "").trim() ? `"${String(report.transcript).trim()}"` : "hay audio pero no se pudo pasar a texto") : "no mandó audio"}`);
  lines.push(`- Fotos adjuntas: ${input.photoCount}`);
  if (calf) {
    const age = calf.birth_date ? daysBetween(String(calf.birth_date), now) : null;
    lines.push("", `Ternero ${String(calf.tag)}: ${String(calf.sex)}, ${age !== null ? `${age} días de vida` : "edad desconocida"}${calf.category ? `, categoría ${String(calf.category)}` : ""}${calf.location ? `, ubicación ${String(calf.location)}` : ""}.`);
    const col = [calf.birth_weight != null ? `peso al nacer ${calf.birth_weight} kg` : "", calf.colostrum_liters != null ? `calostro ${calf.colostrum_liters} L` : "", calf.colostrum_brix != null ? `Brix del calostro ${calf.colostrum_brix}%` : "", calf.colostrum_hours != null ? `a las ${calf.colostrum_hours} h` : "", calf.serum_tp != null ? `proteínas totales séricas ${calf.serum_tp} g/dL` : "", calf.serum_brix != null ? `Brix sérico ${calf.serum_brix}%` : ""].filter(Boolean);
    lines.push(`- Calostrado: ${col.length ? col.join(", ") : "sin datos"}`);
    if (calf.notes) lines.push(`- Notas de la ficha: ${String(calf.notes)}`);
    lines.push(`- Pesadas: ${input.weights.length ? input.weights.map((w) => `${String(w.weighed_at)}: ${w.weight} kg`).join("; ") : "sin pesadas"}`);
    lines.push(`- Tratamientos de este ternero: ${input.treatments.length ? "" : "ninguno"}`);
    for (const t of input.treatments) lines.push(`  · ${dateOnly(String(t.start_at))} ${String(t.protocol_name)} (${String(t.product)}) por "${String(t.diagnosis || "sin diagnóstico")}", ${String(t.status)}${t.outcome ? `, resultado: ${String(t.outcome)}` : ""}`);
  } else {
    lines.push("", "No eligió un ternero en particular (puede ser varios o la guachera en general).");
  }
  lines.push("", "Últimos 14 días en la guachera:");
  if (input.farmTreatments.length) {
    const byDx = new Map<string, number>();
    for (const t of input.farmTreatments) { const k = String(t.diagnosis || t.protocol_name || "sin diagnóstico").toLowerCase(); byDx.set(k, (byDx.get(k) ?? 0) + 1); }
    lines.push(`- Tratamientos iniciados: ${[...byDx.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`).join(", ")}`);
  } else lines.push("- Sin tratamientos iniciados.");
  lines.push(`- Otros avisos: ${input.farmReports.length ? input.farmReports.map((r) => `${dateOnly(String(r.created_at))} ${String(r.notes).slice(0, 80)}`).join(" | ") : "ninguno"}`);
  lines.push("", "Protocolos de tratamiento del establecimiento (elegí por id):");
  if (!input.protocols.length) lines.push("- (el establecimiento no cargó protocolos de tratamiento)");
  for (const p of input.protocols) lines.push(`- id ${String(p.id)}: ${String(p.name)} [${String(p.disease_group)}] · ${String(p.product)} ${String(p.dose)} ${String(p.route)}, cada ${p.interval_hours} h por ${p.duration_days} días${p.notes ? ` · ${String(p.notes)}` : ""}`);
  return lines.join("\n");
}

/** Quita lo que no cumple las reglas aunque el modelo lo haya puesto (protocolo inexistente, listas largas). */
export function sanitize(r: AiResult, protocolIds: string[]): AiResult {
  const ok = protocolIds.includes(r.protocolo_id);
  return {
    ...r,
    protocolo_id: ok ? r.protocolo_id : "",
    protocolo_motivo: ok ? r.protocolo_motivo : "",
    sin_protocolo: ok ? r.sin_protocolo : r.sin_protocolo || r.protocolo_motivo,
    diagnosticos: r.diagnosticos.slice(0, 3),
    acciones_operario: r.acciones_operario.slice(0, 6),
    controlar: r.controlar.slice(0, 6),
    preguntas: r.preguntas.slice(0, 4),
  };
}

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// deno-lint-ignore no-explicit-any
async function analyze(db: any, reportId: string) {
  const fail = (msg: string) => db.from("simple_guachera_reports").update({ ai_status: "Error", ai_error: msg, ai_at: new Date().toISOString() }).eq("id", reportId);
  try {
    const { data: report } = await db.from("simple_guachera_reports").select("*").eq("id", reportId).single();
    const farmId = report.farm_id as string;
    const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
    const [calf, weights, treatments, protocols, farmTreatments, farmReports] = await Promise.all([
      report.calf_id ? db.from("simple_guachera_calves").select("*").eq("id", report.calf_id).single() : Promise.resolve({ data: null }),
      report.calf_id ? db.from("simple_guachera_weights").select("weighed_at,weight").eq("calf_id", report.calf_id).order("weighed_at", { ascending: false }).limit(6) : Promise.resolve({ data: [] }),
      report.calf_id ? db.from("simple_guachera_treatments").select("protocol_name,product,diagnosis,start_at,status,outcome").eq("calf_id", report.calf_id).order("start_at", { ascending: false }).limit(10) : Promise.resolve({ data: [] }),
      db.from("simple_guachera_protocols").select("id,name,product,dose,route,interval_hours,duration_days,notes,disease_group").eq("farm_id", farmId).eq("active", true).eq("kind", "Tratamiento"),
      db.from("simple_guachera_treatments").select("diagnosis,protocol_name").eq("farm_id", farmId).gte("start_at", since14).limit(300),
      db.from("simple_guachera_reports").select("created_at,notes").eq("farm_id", farmId).neq("id", reportId).gte("created_at", since14).order("created_at", { ascending: false }).limit(15),
    ]);

    const attachments = (report.attachments ?? []) as { path: string; kind: string; mime: string }[];
    const images: Anthropic.Beta.BetaImageBlockParam[] = [];
    for (const a of attachments.filter((x) => x.kind === "foto").slice(0, 4)) {
      if (!IMAGE_TYPES.includes(a.mime as ImageType)) continue;
      const { data: file } = await db.storage.from(BUCKET).download(a.path);
      if (!file) continue;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > 4_500_000) continue; // límite de la API por imagen
      images.push({ type: "image", source: { type: "base64", media_type: a.mime as ImageType, data: toBase64(bytes) } });
    }

    const protocolRows = (protocols.data ?? []) as Row[];
    const context = buildContext({
      now: new Date(), report, calf: calf.data, weights: weights.data ?? [], treatments: treatments.data ?? [], protocols: protocolRows,
      farmTreatments: farmTreatments.data ?? [], farmReports: farmReports.data ?? [], photoCount: images.length, hasAudio: attachments.some((a) => a.kind === "audio"),
    });

    const client = new Anthropic();
    const message = await client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: RESULT_SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: [...images, { type: "text", text: context }] }],
    }).finalMessage();

    if (message.stop_reason === "refusal") return await fail("La IA no pudo analizar este aviso. Revisalo a mano.");
    if (message.stop_reason === "max_tokens") return await fail("La respuesta de la IA quedó incompleta. Probá de nuevo.");
    const text = message.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text ?? "";
    const result = sanitize(JSON.parse(text) as AiResult, protocolRows.map((p) => String(p.id)));
    await db.from("simple_guachera_reports").update({ ai_status: "Listo", ai_result: { ...result, modelo: message.model }, ai_error: "", ai_at: new Date().toISOString() }).eq("id", reportId);
  } catch (e) {
    console.error("guachera-ia", e);
    const msg = e instanceof Anthropic.AuthenticationError ? "Falta configurar la clave de la IA (ANTHROPIC_API_KEY)."
      : e instanceof Anthropic.RateLimitError ? "La IA está ocupada. Probá de nuevo en un rato."
      : e instanceof Anthropic.APIError ? `La IA respondió con un error (${e.status ?? "sin código"}). Probá de nuevo.`
      : "No se pudo analizar el aviso. Probá de nuevo.";
    await fail(msg);
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Usá POST" });
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await db.auth.getUser(token);
  if (!auth?.user) return reply(401, { error: "Iniciá sesión de nuevo." });

  const { report_id: reportId } = await req.json().catch(() => ({})) as { report_id?: string };
  if (!reportId) return reply(400, { error: "Falta el aviso." });
  const { data: report } = await db.from("simple_guachera_reports").select("id,farm_id,ai_status,ai_at").eq("id", reportId).maybeSingle();
  if (!report) return reply(404, { error: "No se encontró el aviso." });
  const { data: member } = await db.from("simple_guachera_farm_members").select("role").eq("farm_id", report.farm_id).eq("user_id", auth.user.id).maybeSingle();
  if (!member) return reply(403, { error: "No sos parte de este establecimiento." });

  if (report.ai_status === "Analizando" && report.ai_at && Date.now() - Date.parse(report.ai_at) < 3 * 60_000) return reply(202, { status: "Analizando" });
  const { count } = await db.from("simple_guachera_reports").select("id", { count: "exact", head: true }).eq("farm_id", report.farm_id).gte("ai_at", new Date(Date.now() - 86_400_000).toISOString());
  if ((count ?? 0) >= MAX_PER_DAY) return reply(429, { error: `Se llegó al máximo de ${MAX_PER_DAY} análisis por día en este establecimiento.` });

  await db.from("simple_guachera_reports").update({ ai_status: "Analizando", ai_error: "", ai_at: new Date().toISOString() }).eq("id", reportId);
  const job = analyze(db, reportId);
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job); else await job;
  return reply(202, { status: "Analizando" });
});
