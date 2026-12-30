-- Parking Ops — database part 150b: one-off, renumber sheets already imported
-- from 21 Dec 2026 on in time order (DROPS by return time, PICKS by drop-off).
-- Cars removed from a sheet go after the ones still on it; ties keep their old
-- order. Run once, only at the user's word, before staff start on those sheets:
-- a number already written down or called out would change. Every client.
-- Needs part 150 for imports after it to stay in time order.

update bookings b set num = x.n
from (
  select b.id, row_number() over (partition by b.sheet_id
           order by (b.removed_at is not null), case when b.kind = 'picks' then b.drop_at else b.return_at end nulls last, b.num nulls last, b.id) n
  from bookings b join sheets s on s.id = b.sheet_id
  where s.day >= date '2026-12-21' and s.kind in ('drops', 'picks')
) x
where b.id = x.id and b.num is distinct from x.n;
