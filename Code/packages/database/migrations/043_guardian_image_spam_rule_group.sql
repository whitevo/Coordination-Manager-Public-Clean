INSERT INTO public.guardian_rule_groups (
  id, name, description, is_enabled,
  action_delete_message, action_timeout_member, action_timeout_duration, action_ban_member
) VALUES (
  'a0420000-0000-4000-8000-000000000001',
  'Cross-channel image spam',
  'System detector: identical image posted across multiple channels within 60 seconds. Enable and configure per server in Server Settings; no regex rules.',
  TRUE, TRUE, TRUE, 60, FALSE
)
ON CONFLICT (id) DO NOTHING;

UPDATE public.guardian_flagged_messages
SET matched_rule_group_id = 'a0420000-0000-4000-8000-000000000001'
WHERE matched_rule_group_id IS NULL
  AND matched_rule_group_name = 'Cross-channel image spam';

UPDATE public.guardian_action_log
SET matched_rule_group_id = 'a0420000-0000-4000-8000-000000000001'
WHERE matched_rule_group_id IS NULL
  AND matched_rule_group_name = 'Cross-channel image spam';
