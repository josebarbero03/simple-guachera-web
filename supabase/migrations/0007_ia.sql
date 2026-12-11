-- SInPLe Guachera · análisis de avisos con IA (foto + audio pasado a texto + historia del ternero).
-- Ejecutar una sola vez en Supabase → SQL Editor, después de 0006. Se puede volver a ejecutar.
-- La IA corre en la función "guachera-ia" (Edge Functions). Solo ella escribe los campos ai_*.

alter table public.simple_guachera_reports add column if not exists transcript text not null default '';
alter table public.simple_guachera_reports add column if not exists ai_status text not null default '';
alter table public.simple_guachera_reports drop constraint if exists simple_guachera_reports_ai_status_check;
alter table public.simple_guachera_reports add constraint simple_guachera_reports_ai_status_check
  check (ai_status in ('', 'Analizando', 'Listo', 'Error'));
alter table public.simple_guachera_reports add column if not exists ai_result jsonb;
alter table public.simple_guachera_reports add column if not exists ai_error text not null default '';
alter table public.simple_guachera_reports add column if not exists ai_at timestamptz;

-- Al crear un aviso nadie puede inventar un resultado de IA ni un diagnóstico.
create or replace function public.simple_guachera_report_author()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  new.author_name := coalesce(public.simple_guachera_my_name(new.farm_id), '');
  new.status := 'Pendiente';
  new.diagnosis := '';
  new.diagnosed_by_name := '';
  new.diagnosed_at := null;
  new.transcript := left(coalesce(new.transcript, ''), 4000);
  new.ai_status := '';
  new.ai_result := null;
  new.ai_error := '';
  new.ai_at := null;
  return new;
end;
$$;
