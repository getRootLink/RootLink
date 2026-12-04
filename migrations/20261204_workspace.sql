create table if not exists public.ancestry_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  family_info jsonb not null default '{}'::jsonb check (jsonb_typeof(family_info) = 'object'),
  research_tasks jsonb not null default '[]'::jsonb check (jsonb_typeof(research_tasks) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null,
  title text not null check (char_length(title) between 1 and 200),
  dify_conversation_id text not null default '',
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint conversations_project_owner_fkey foreign key (project_id, owner_id)
    references public.ancestry_projects (id, owner_id) on delete cascade
);

create index if not exists ancestry_projects_owner_id_idx on public.ancestry_projects(owner_id);
create index if not exists conversations_owner_id_idx on public.conversations(owner_id);
create index if not exists conversations_project_id_idx on public.conversations(project_id);

alter table public.ancestry_projects enable row level security;
alter table public.ancestry_projects force row level security;
alter table public.conversations enable row level security;
alter table public.conversations force row level security;

revoke all on table public.ancestry_projects from anon;
revoke all on table public.conversations from anon;
revoke all on table public.ancestry_projects from public;
revoke all on table public.conversations from public;
grant select, insert, update, delete on table public.ancestry_projects to authenticated;
grant select, insert, update, delete on table public.conversations to authenticated;
grant select, insert, update, delete on table public.ancestry_projects to service_role;
grant select, insert, update, delete on table public.conversations to service_role;

drop policy if exists ancestry_projects_owner on public.ancestry_projects;
create policy ancestry_projects_owner on public.ancestry_projects
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists conversations_owner on public.conversations;
create policy conversations_owner on public.conversations
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create or replace function public.save_workspace_snapshot(
  p_project_id uuid,
  p_conversation_id uuid,
  p_owner_id uuid,
  p_data jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  project_row public.ancestry_projects%rowtype;
  conversation_row public.conversations%rowtype;
  family_value jsonb;
  todos_value jsonb;
  dify_value text;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception using errcode = '22023', message = 'workspace data must be an object';
  end if;
  if p_data ? 'familyInfo' and jsonb_typeof(p_data -> 'familyInfo') <> 'object' then
    raise exception using errcode = '22023', message = 'workspace familyInfo must be an object';
  end if;
  if p_data ? 'todos' and jsonb_typeof(p_data -> 'todos') <> 'array' then
    raise exception using errcode = '22023', message = 'workspace todos must be an array';
  end if;
  if p_data ? 'conversation' and jsonb_typeof(p_data -> 'conversation') <> 'array' then
    raise exception using errcode = '22023', message = 'workspace conversation must be an array';
  end if;
  if p_data ? 'difyConversationId' and coalesce(p_data ->> 'difyConversationId', '') <> ''
     and (p_data ->> 'difyConversationId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception using errcode = '22023', message = 'workspace Dify ID must be empty or a UUID';
  end if;
  select * into project_row
    from public.ancestry_projects
   where id = p_project_id and owner_id = p_owner_id
   for update;
  if not found then raise exception using errcode = 'P0002', message = 'workspace project not found'; end if;

  select * into conversation_row
    from public.conversations
   where id = p_conversation_id and project_id = p_project_id and owner_id = p_owner_id
   for update;
  if not found then raise exception using errcode = 'P0002', message = 'workspace conversation not found'; end if;

  family_value := coalesce(p_data -> 'familyInfo', project_row.family_info);
  todos_value := coalesce(p_data -> 'todos', project_row.research_tasks);
  dify_value := coalesce(p_data ->> 'difyConversationId', conversation_row.dify_conversation_id, '');

  update public.ancestry_projects
     set family_info = family_value, research_tasks = todos_value, updated_at = now()
   where id = p_project_id and owner_id = p_owner_id;

  update public.conversations
     set data = p_data - array['familyInfo', 'todos', 'difyConversationId', 'id', 'owner_id', 'project_id', 'conversation_id', 'created_at', 'updated_at', 'family_info', 'research_tasks', 'dify_conversation_id'],
         dify_conversation_id = dify_value,
         updated_at = now()
   where id = p_conversation_id and project_id = p_project_id and owner_id = p_owner_id;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.save_workspace_snapshot(uuid, uuid, uuid, jsonb) from public;
revoke all on function public.save_workspace_snapshot(uuid, uuid, uuid, jsonb) from anon;
revoke all on function public.save_workspace_snapshot(uuid, uuid, uuid, jsonb) from authenticated;
grant execute on function public.save_workspace_snapshot(uuid, uuid, uuid, jsonb) to service_role;

create or replace function public.initialize_workspace(
  p_owner_id uuid,
  p_name text,
  p_title text,
  p_legacy_data jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  project_row public.ancestry_projects%rowtype;
  conversation_row public.conversations%rowtype;
  legacy_data jsonb := coalesce(p_legacy_data, '{}'::jsonb);
  family_value jsonb;
  todos_value jsonb;
  dify_value text;
  existed_value boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 0));
  select * into project_row from public.ancestry_projects
   where owner_id = p_owner_id order by created_at, id limit 1 for update;
  existed_value := found;

  if not found then
    family_value := case when jsonb_typeof(legacy_data -> 'familyInfo') = 'object' then legacy_data -> 'familyInfo' else '{}'::jsonb end;
    todos_value := case when jsonb_typeof(legacy_data -> 'todos') = 'array' then legacy_data -> 'todos' else '[]'::jsonb end;
    dify_value := case when coalesce(legacy_data ->> 'difyConversationId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then legacy_data ->> 'difyConversationId' else '' end;
    insert into public.ancestry_projects(owner_id, name, family_info, research_tasks)
      values (p_owner_id, left(coalesce(nullif(trim(p_name), ''), '我的家谱'), 200), family_value, todos_value)
      returning * into project_row;
    insert into public.conversations(owner_id, project_id, title, dify_conversation_id,
      data)
      values (p_owner_id, project_row.id, left(coalesce(nullif(trim(p_title), ''), '新对话'), 200), dify_value,
        legacy_data - array['familyInfo', 'todos', 'difyConversationId', 'id', 'owner_id', 'project_id', 'conversation_id', 'created_at', 'updated_at', 'family_info', 'research_tasks', 'dify_conversation_id'])
      returning * into conversation_row;
  else
    select * into conversation_row from public.conversations
      where owner_id = p_owner_id and project_id = project_row.id
      order by created_at, id limit 1;
    if not found then
      family_value := case when jsonb_typeof(legacy_data -> 'familyInfo') = 'object' then legacy_data -> 'familyInfo' else project_row.family_info end;
      todos_value := case when jsonb_typeof(legacy_data -> 'todos') = 'array' then legacy_data -> 'todos' else project_row.research_tasks end;
      dify_value := case when coalesce(legacy_data ->> 'difyConversationId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then legacy_data ->> 'difyConversationId' else '' end;
      insert into public.conversations(owner_id, project_id, title, dify_conversation_id, data)
        values (p_owner_id, project_row.id, left(coalesce(nullif(trim(p_title), ''), '新对话'), 200), dify_value,
          legacy_data - array['familyInfo', 'todos', 'difyConversationId', 'id', 'owner_id', 'project_id', 'conversation_id', 'created_at', 'updated_at', 'family_info', 'research_tasks', 'dify_conversation_id'])
        returning * into conversation_row;
    end if;
  end if;

  return jsonb_build_object(
    'existed', existed_value,
    'project', jsonb_build_object('id', project_row.id, 'name', project_row.name,
      'familyInfo', project_row.family_info, 'todos', project_row.research_tasks,
      'createdAt', project_row.created_at, 'updatedAt', project_row.updated_at),
    'conversation', jsonb_build_object('id', conversation_row.id, 'projectId', conversation_row.project_id,
      'title', conversation_row.title, 'difyConversationId', conversation_row.dify_conversation_id,
      'createdAt', conversation_row.created_at, 'updatedAt', conversation_row.updated_at)
  );
end;
$$;

revoke all on function public.initialize_workspace(uuid, text, text, jsonb) from public;
revoke all on function public.initialize_workspace(uuid, text, text, jsonb) from anon;
revoke all on function public.initialize_workspace(uuid, text, text, jsonb) from authenticated;
grant execute on function public.initialize_workspace(uuid, text, text, jsonb) to service_role;
