-- Existing approvals have no confirmation text. The original review link
-- delivery and confirmation email each retain their own status.
alter table public.staff_visit_quotes
  add column if not exists approval_sms_status text
    check (approval_sms_status in ('sent','skipped','failed','uncertain'));
