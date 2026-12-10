-- Run once in the existing application's Supabase SQL Editor before deploying.
-- Only the server's service role can execute this transactional operation.
begin;
create or replace function public.rename_client(
  p_company_id text, p_old_name text, p_new_name text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_settings jsonb;
  v_clients jsonb;
  v_key text;
  v_new_name text := btrim(p_new_name);
begin
  if p_old_name is null or v_new_name is null or v_new_name = ''
     or lower(v_new_name) = 'todos' then
    raise exception 'Nome de cliente inválido';
  end if;

  select coalesce(settings, '{}'::jsonb) into v_settings
  from public.companies where id = p_company_id for update;
  if not found then raise exception 'Empresa não encontrada'; end if;

  v_clients := coalesce(v_settings->'customClients', '[]'::jsonb);
  if jsonb_array_length(v_clients) = 0 and p_company_id = 'itmanage' then
    v_clients := '["Avançar","Bixnet","Brasilink","Iplay","Jrnet","Meconnect","Nexo","Prosseguir"]'::jsonb;
  end if;
  if not v_clients ? p_old_name then raise exception 'Cliente não encontrado'; end if;
  if v_new_name = p_old_name then return v_settings; end if;
  if exists (select 1 from jsonb_array_elements_text(v_clients) c(name)
             where name <> p_old_name and lower(btrim(name)) = lower(v_new_name)) then
    raise exception 'Já existe um cliente com este nome';
  end if;
  -- Reject collisions with legacy records outside the configured client list.
  if exists (select 1 from public.tickets where company_id = p_company_id
             and client <> p_old_name and lower(btrim(client)) = lower(v_new_name))
     or exists (select 1 from public.profiles where company_id = p_company_id
             and associated_client <> p_old_name and lower(btrim(associated_client)) = lower(v_new_name)) then
    raise exception 'Este nome já está vinculado a outro cliente';
  end if;

  select jsonb_agg(case when name = p_old_name then v_new_name else name end order by position)
  into v_clients from jsonb_array_elements_text(v_clients) with ordinality c(name, position);
  v_settings := jsonb_set(v_settings, '{customClients}', v_clients);
  foreach v_key in array array['clientLogos', 'clientResponsibles', 'whatsappClientMappings', 'clientPhones'] loop
    if coalesce(v_settings->v_key, '{}'::jsonb) ? v_new_name then
      raise exception 'Este nome já possui configurações de cliente';
    end if;
    if coalesce(v_settings->v_key, '{}'::jsonb) ? p_old_name then
      v_settings := jsonb_set(v_settings, array[v_key],
        ((v_settings->v_key) - p_old_name) || jsonb_build_object(v_new_name, v_settings->v_key->p_old_name));
    end if;
  end loop;
  if jsonb_typeof(v_settings->'disabledSlaClients') = 'array' then
    select coalesce(jsonb_agg(case when name = p_old_name then v_new_name else name end order by position), '[]'::jsonb)
    into v_clients from jsonb_array_elements_text(v_settings->'disabledSlaClients') with ordinality c(name, position);
    v_settings := jsonb_set(v_settings, '{disabledSlaClients}', v_clients);
  end if;

  update public.tickets set client = v_new_name
  where company_id = p_company_id and client = p_old_name;
  update public.profiles set associated_client = v_new_name
  where company_id = p_company_id and associated_client = p_old_name;
  update public.companies set settings = v_settings where id = p_company_id;
  return v_settings;
end;
$$;
revoke all on function public.rename_client(text, text, text) from public, anon, authenticated;
grant execute on function public.rename_client(text, text, text) to service_role;
commit;
