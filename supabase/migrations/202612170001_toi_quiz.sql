begin;

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[0-9A-F]{8}$'),
  host_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  status text not null default 'lobby' check (status in ('lobby', 'open', 'results')),
  question text not null check (length(btrim(question)) between 1 and 200),
  options text[] not null check (
    array_ndims(options) = 1 and array_lower(options, 1) = 1 and cardinality(options) = 3
    and array_position(options, null) is null
    and length(btrim(options[1])) between 1 and 100
    and length(btrim(options[2])) between 1 and 100
    and length(btrim(options[3])) between 1 and 100
  ),
  guest_count integer not null default 0 check (guest_count between 0 and 10),
  vote_count integer not null default 0 check (vote_count between 0 and guest_count),
  results integer[],
  check ((status = 'results') = (results is not null))
);

create index rooms_host_created_at_idx on public.rooms (host_id, created_at desc);

create table public.participants (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  guest_no integer not null check (guest_no between 1 and 10),
  primary key (room_id, user_id),
  unique (room_id, guest_no)
);

create table public.votes (
  room_id uuid not null,
  user_id uuid not null,
  option_no integer not null check (option_no between 1 and 3),
  primary key (room_id, user_id),
  foreign key (room_id, user_id) references public.participants(room_id, user_id) on delete cascade
);

alter table public.rooms enable row level security;
alter table public.participants enable row level security;
alter table public.votes enable row level security;

revoke all on public.rooms, public.participants, public.votes from public, anon, authenticated;
grant select on public.rooms, public.participants, public.votes to authenticated;

create policy "Read own participation" on public.participants
  for select to authenticated using (user_id = (select auth.uid()));

create policy "Read own vote" on public.votes
  for select to authenticated using (user_id = (select auth.uid()));

create policy "Read hosted or joined rooms" on public.rooms
  for select to authenticated using (
    host_id = (select auth.uid()) or exists (
      select 1 from public.participants
      where participants.room_id = rooms.id and participants.user_id = (select auth.uid())
    )
  );

-- Writes go through RPCs. Each action in an existing room locks the same
-- room row, so simultaneous joins, votes and closing the round serialize.
create function public.create_room(p_question text, p_options text[])
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_room_id uuid;
begin
  if auth.uid() is null or (auth.jwt() ->> 'is_anonymous') is distinct from 'false' then
    raise exception 'host_required';
  end if;

  loop
    insert into public.rooms (code, host_id, question, options)
    values (upper(left(gen_random_uuid()::text, 8)), auth.uid(), p_question, p_options)
    on conflict (code) do nothing
    returning id into new_room_id;

    if new_room_id is not null then
      return new_room_id;
    end if;
  end loop;
end;
$$;

create function public.join_room(p_code text)
returns table (room_id uuid, guest_no integer)
language plpgsql security definer set search_path = ''
as $$
declare
  joined_room public.rooms%rowtype;
  assigned_no integer;
begin
  if auth.uid() is null or (auth.jwt() ->> 'is_anonymous') is distinct from 'true' then
    raise exception 'guest_required';
  end if;

  select * into joined_room from public.rooms
  where code = upper(btrim(p_code)) for update;
  if not found then
    raise exception 'room_not_found';
  end if;

  select p.guest_no into assigned_no from public.participants p
  where p.room_id = joined_room.id and p.user_id = auth.uid();

  if not found then
    if joined_room.guest_count = 10 then
      raise exception 'room_full';
    end if;

    assigned_no := joined_room.guest_count + 1;
    insert into public.participants (room_id, user_id, guest_no)
    values (joined_room.id, auth.uid(), assigned_no);
    update public.rooms set guest_count = assigned_no where id = joined_room.id;
  end if;

  return query select joined_room.id, assigned_no;
end;
$$;

create function public.cast_vote(p_room_id uuid, p_option_no integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  room_status text;
begin
  if auth.uid() is null or (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    or not exists (
      select 1 from public.participants
      where room_id = p_room_id and user_id = auth.uid()
    ) then
    raise exception 'guest_required';
  end if;
  if p_option_no is null or p_option_no not between 1 and 3 then
    raise exception 'invalid_option';
  end if;

  select status into room_status from public.rooms
  where id = p_room_id for update;

  -- Retrying a submitted vote leaves the original choice intact.
  if exists (select 1 from public.votes where room_id = p_room_id and user_id = auth.uid()) then
    return;
  end if;
  if room_status is distinct from 'open' then
    raise exception 'voting_closed';
  end if;

  insert into public.votes (room_id, user_id, option_no)
  values (p_room_id, auth.uid(), p_option_no);
  update public.rooms set vote_count = vote_count + 1 where id = p_room_id;
end;
$$;

create function public.set_round_status(p_room_id uuid, p_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  room_status text;
begin
  if auth.uid() is null or (auth.jwt() ->> 'is_anonymous') is distinct from 'false' then
    raise exception 'host_required';
  end if;

  select status into room_status from public.rooms
  where id = p_room_id and host_id = auth.uid() for update;
  if not found then
    raise exception 'host_required';
  end if;
  if p_status = room_status and p_status in ('open', 'results') then
    return;
  end if;

  if p_status = 'open' and room_status = 'lobby' then
    update public.rooms set status = 'open' where id = p_room_id;
  elsif p_status = 'results' and room_status = 'open' then
    update public.rooms
    set status = 'results', results = array(
      select count(v.option_no)::integer
      from generate_series(1, 3) as choices(option_no)
      left join public.votes v on v.room_id = p_room_id and v.option_no = choices.option_no
      group by choices.option_no
      order by choices.option_no
    )
    where id = p_room_id;
  else
    raise exception 'invalid_transition';
  end if;
end;
$$;

revoke all on function public.create_room(text, text[]), public.join_room(text),
  public.cast_vote(uuid, integer), public.set_round_status(uuid, text)
  from public, anon, authenticated;
grant execute on function public.create_room(text, text[]), public.join_room(text),
  public.cast_vote(uuid, integer), public.set_round_status(uuid, text)
  to authenticated;

-- The room row changes on every join, vote and stage transition.
-- Individual votes are never published to Realtime.
alter publication supabase_realtime add table public.rooms;

commit;
