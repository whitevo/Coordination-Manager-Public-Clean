import { randomUUID } from 'node:crypto'
import { supabaseAdmin } from '../supabaseClient.js'
import { safeErrorMessage } from '../middleware/validation.js'
import { parseMailboxTimeItemSettings } from './mailbox-time-item-settings.js'
import { generateDraftReply } from './mailbox-draft.js'
import { checkAndRecordAiUsageForUserId } from './ai-usage.js'

export interface MailTimeItemAction {
  message_id: string
  tag_id: string
  event_id: string
  status: 'pending' | 'processing' | 'failed' | 'succeeded'
  error: string | null
  created_at: string
}

function storageError(error: unknown): Error {
  const message = safeErrorMessage(error)
  return new Error(/mail_time_item|schema cache/i.test(message)
    ? 'Mailbox Time Item storage is not ready. Apply database migration 054_mailbox_time_items.sql.'
    : message)
}

export async function listMailTimeItemActions(userId: string): Promise<MailTimeItemAction[]> {
  const { data, error } = await supabaseAdmin.from('mail_time_item_actions')
    .select('message_id, tag_id, event_id, status, error, created_at')
    .eq('user_id', userId).neq('status', 'succeeded').order('created_at', { ascending: false })
  if (error) throw storageError(error)
  return data || []
}

async function readAction(userId: string, messageId: string, tagId: string): Promise<MailTimeItemAction | null> {
  const { data, error } = await supabaseAdmin.from('mail_time_item_actions')
    .select('message_id, tag_id, event_id, status, error, created_at')
    .eq('user_id', userId).eq('message_id', messageId).eq('tag_id', tagId).maybeSingle()
  if (error) throw storageError(error)
  return data
}

export async function createMailTimeItem({
  userId, messageId, tagId, retry = false,
}: { userId: string; messageId: string; tagId: string; retry?: boolean }): Promise<MailTimeItemAction | null> {
  const token = randomUUID()
  const { data: claims, error: claimError } = await supabaseAdmin.rpc('claim_mail_time_item', {
    p_user_id: userId, p_message_id: messageId, p_tag_id: tagId, p_token: token, p_retry: retry,
  })
  if (claimError) throw storageError(claimError)
  const claim: MailTimeItemAction | undefined = claims?.[0]
  if (!claim) return readAction(userId, messageId, tagId)
  try {
    const { data: accountRows, error: accountError } = await supabaseAdmin.from('mail_accounts')
      .select('id').eq('user_id', userId)
    if (accountError) throw accountError
    const { data: message, error: messageError } = await supabaseAdmin.from('mail_messages')
      .select('id, account_id, subject, body_text, provider_metadata')
      .eq('id', messageId).in('account_id', (accountRows || []).map((row) => row.id)).maybeSingle()
    if (messageError) throw messageError
    if (!message) throw new Error('Email no longer exists or is not accessible.')
    const appliedTags: unknown = message.provider_metadata?.user_tag_ids
    if (!Array.isArray(appliedTags) || !appliedTags.includes(tagId)) {
      throw new Error('Apply this tag to the email before retrying its Time Item.')
    }
    const { data: preferences, error: preferencesError } = await supabaseAdmin.from('mail_user_preferences')
      .select('mailbox_tags').eq('user_id', userId).maybeSingle()
    if (preferencesError) throw preferencesError
    const tags: unknown = preferences?.mailbox_tags
    const tag: unknown = Array.isArray(tags) ? tags.find((value: unknown) =>
      value !== null && typeof value === 'object' && 'id' in value && value.id === tagId) : null
    if (!tag || typeof tag !== 'object' || !('time_item' in tag)) throw new Error('Mailbox tag no longer exists.')
    const settings = parseMailboxTimeItemSettings(tag.time_item)
    if (!settings.enabled) throw new Error('Enable Time Item creation in this tag before retrying.')
    const { data: modePreferences, error: modeError } = await supabaseAdmin.from('time_management_prefs')
      .select('active_mode_id').eq('user_id', userId).maybeSingle()
    if (modeError) throw modeError
    const modeId: unknown = modePreferences?.active_mode_id
    if (typeof modeId !== 'string') throw new Error('Select an active mode in Time Management, then retry this Time Item.')
    const { data: mode, error: ownedModeError } = await supabaseAdmin.from('time_management_modes')
      .select('id').eq('user_id', userId).eq('id', modeId).maybeSingle()
    if (ownedModeError) throw ownedModeError
    if (!mode) throw new Error('Select an active mode in Time Management, then retry this Time Item.')
    if (settings.category_ids.length > 0) {
      const { data: categories, error: categoryError } = await supabaseAdmin.from('time_management_categories')
        .select('id').eq('user_id', userId).eq('mode_id', modeId).in('id', settings.category_ids)
      if (categoryError) throw categoryError
      if (categories?.length !== settings.category_ids.length) {
        throw new Error('Some tag categories are not in the active Time Management mode. Update this tag in the Tag Library, then retry.')
      }
    }
    let description = ''
    if (settings.generate_description) {
      if (typeof message.body_text !== 'string' || !message.body_text.trim()) {
        throw new Error('This email has no stored text for generating a description.')
      }
      const usage = await checkAndRecordAiUsageForUserId(userId, 'mailbox_draft')
      if (!usage.allowed) throw new Error(`Today's mailbox AI draft limit (${usage.limit} per day) has been reached.`)
      const generated = await generateDraftReply({
        subject: message.subject, body: message.body_text, fromEmail: null, fromName: null, toEmails: null,
        context: '', intent: settings.prompt, purpose: 'time-item-description',
      })
      if (!generated.available) throw new Error(`Time Item description generation failed. ${generated.reasoning}`)
      description = generated.bodyText
    }
    const emailLink = `[Open source email](/mailbox?tab=mailbox&message=${encodeURIComponent(messageId)})`
    description = description.trim() ? `${description.trim()}\n\n${emailLink}` : emailLink
    const { data: eventId, error: completeError } = await supabaseAdmin.rpc('complete_mail_time_item', {
      p_user_id: userId, p_message_id: messageId, p_tag_id: tagId, p_token: token,
      p_mode_id: modeId, p_title: message.subject?.trim() || '(no subject)',
      p_description: description, p_duration: settings.duration_minutes, p_category_ids: settings.category_ids,
    })
    if (completeError) throw completeError
    if (eventId !== claim.event_id) throw new Error('Time Item creation was not confirmed. Refresh its status before retrying.')
    await recordCreationAudit(userId, messageId, tagId, 'success')
    return { ...claim, status: 'succeeded', error: null }
  } catch (error) {
    // A lost completion response must not turn a committed creation into a failed retry.
    const current = await readAction(userId, messageId, tagId)
    if (current?.status === 'succeeded') return current
    const message = safeErrorMessage(error)
    const { data: failed, error: updateError } = await supabaseAdmin.from('mail_time_item_actions')
      .update({ status: 'failed', error: message, claim_token: null, updated_at: new Date().toISOString() })
      .eq('user_id', userId).eq('message_id', messageId).eq('tag_id', tagId).eq('claim_token', token)
      .select('message_id, tag_id, event_id, status, error, created_at').maybeSingle()
    if (updateError) throw storageError(updateError)
    console.warn('[MAILBOX-API] Time Item creation failed:', message.replace(/[\r\n]/g, ' '))
    await recordCreationAudit(userId, messageId, tagId, 'failure')
    return failed || readAction(userId, messageId, tagId)
  }
}

async function recordCreationAudit(userId: string, messageId: string, tagId: string, outcome: 'success' | 'failure') {
  const { error } = await supabaseAdmin.from('mail_audit_events').insert({
    user_id: userId, actor: 'user', operation: 'create_time_item', target_type: 'mail_message',
    target_id: messageId, outcome, reason: `tag:${tagId}`,
  })
  if (error) console.warn('[MAILBOX-API] Could not record Time Item audit:', safeErrorMessage(error).replace(/[\r\n]/g, ' '))
}
