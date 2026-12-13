import { Router, Response } from 'express';
import type { Router as RouterType } from 'express';
import { supabaseAdmin } from '../supabaseClient.js';
import { optionalAuthMiddleware, AuthenticatedRequest, hasCalendarEditPermission, hasCalendarEditPermissionAsync } from '../middleware/auth.js';
import { sanitizeUUID, safeErrorMessage } from '../middleware/validation.js';
import { PUBLIC_EVENT_FIELDS, PUBLIC_SERIES_FIELDS, resolveConditionalPublicOccurrence, resolveCurrentOccurrence, resolvePublicSeriesOccurrence, type PublicEventOccurrence } from '../services/public-event-occurrence.js';
import { findPublicEventSuccessor, type PublicSuccessor } from '../services/public-event-successor.js';

/** Ensure a timestamp string has a UTC suffix (meetings table uses plain TIMESTAMP) */
const ensureUTC = (ts: string) =>
  ts && !ts.endsWith('Z') && !ts.includes('+') ? ts + 'Z' : ts;

/** Human-readable source label for a standalone public event (user_events row) */
function describeEventSource(sourceType: string, sourceDisplayName?: string): string {
  if (sourceDisplayName) return sourceDisplayName;
  if (sourceType === 'google_oauth' || sourceType === 'google_public_url') return 'Google Calendar';
  if (sourceType === 'coordination_calendar') return 'Coordination Calendar';
  return 'Manually added';
}

async function publicEventResponse(event: PublicEventOccurrence, shareId: string, isRecurring: boolean, resolution?: string) {
  let sourceDisplayName: string | undefined;
  if (event.source_id) {
    const { data: source, error } = await supabaseAdmin.from('calendar_sources')
      .select('display_name').eq('id', event.source_id).maybeSingle();
    if (error) throw error;
    sourceDisplayName = source?.display_name;
  }
  return {
    id: event.id,
    share_id: shareId,
    is_recurring: isRecurring,
    occurrence_resolution: resolution,
    kind: 'event',
    title: event.title,
    description: event.description,
    location: event.location,
    start_time: event.start_time,
    end_time: event.end_time,
    duration_minutes: Math.max(0, Math.round((new Date(event.end_time).getTime() - new Date(event.start_time).getTime()) / 60000)),
    meeting_link: event.meeting_link,
    source_label: describeEventSource(event.source_type, sourceDisplayName),
  };
}

async function successorResponse(successor: PublicSuccessor, shareId: string) {
  if (successor.kind === 'event') {
    return publicEventResponse(successor.event, shareId, !!successor.event.recurrence_rule?.type && successor.event.recurrence_rule.type !== 'none', successor.match);
  }
  const meeting = successor.meeting;
  return {
    id: meeting.id,
    share_id: shareId,
    is_recurring: !!meeting.recurrence_rule?.type && meeting.recurrence_rule.type !== 'none',
    occurrence_resolution: successor.match,
    kind: 'calendar',
    title: meeting.title,
    description: meeting.description,
    location: null,
    start_time: meeting.start_time,
    end_time: meeting.end_time,
    duration_minutes: meeting.duration_minutes,
    meeting_link: meeting.meeting_link,
    calendar_hash: meeting.calendars.hash,
    calendar_title: meeting.calendars.title,
  };
}

const router: RouterType = Router();

// Apply optional auth to all routes
router.use(optionalAuthMiddleware);

// Create a new meeting (requires being the calendar creator)
router.post('/', async (req: AuthenticatedRequest, res: Response) => {
  const { calendar_hash, title, description, start_time, end_time, duration_minutes, meeting_link, time_slots, recurrence_rule } = req.body;
  const requestedId = req.body?.id === undefined ? null : sanitizeUUID(req.body.id);

  if (!calendar_hash || !title || !start_time || !end_time || !duration_minutes || !time_slots) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  if (req.body?.id !== undefined && !requestedId) {
    return res.status(400).json({ error: 'id must be a valid UUID' });
  }

  try {
    // Get calendar from hash
    const { data: calendar, error: calendarError } = await supabaseAdmin
      .from('calendars')
      .select('id, created_by, permissions, visibility, config')
      .eq('hash', calendar_hash)
      .single();

    if (calendarError || !calendar) {
      return res.status(404).json({ error: 'Calendar not found' });
    }

    // Verify requester is creator/editor, or if calendar is public/subscribed
    const { canEdit } = await hasCalendarEditPermissionAsync(calendar, req);
    let allowed = canEdit || (calendar as { visibility?: string }).visibility === 'public';
    if (!allowed && req.userId) {
      const { data: sub } = await supabaseAdmin
        .from('calendar_subscriptions')
        .select('id')
        .eq('user_id', req.userId)
        .eq('calendar_id', calendar.id)
        .maybeSingle();
      if (sub) allowed = true;
    }

    if (!allowed) {
      return res.status(403).json({ error: 'You do not have permission to create meetings on this calendar' });
    }

    // Use server-verified identity for created_by
    const created_by = req.userEmail || req.userId;
    const matchesExistingMeeting = (existing: Record<string, unknown> | null) =>
      Boolean(
        existing &&
        existing.calendar_id === calendar.id &&
        existing.created_by === created_by &&
        existing.title === title &&
        (existing.description ?? null) === (description ?? null) &&
        (existing.meeting_link ?? null) === (meeting_link ?? null) &&
        new Date(String(existing.start_time)).getTime() === new Date(String(start_time)).getTime() &&
        new Date(String(existing.end_time)).getTime() === new Date(String(end_time)).getTime() &&
        existing.duration_minutes === duration_minutes &&
        JSON.stringify(existing.time_slots) === JSON.stringify(time_slots) &&
        JSON.stringify(existing.recurrence_rule ?? null) === JSON.stringify(recurrence_rule || null)
      );

    if (requestedId) {
      const { data: existing, error: existingError } = await supabaseAdmin
        .from('meetings')
        .select('*')
        .eq('id', requestedId)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        if (matchesExistingMeeting(existing as Record<string, unknown>)) {
          return res.status(200).json(existing);
        }
        return res.status(409).json({ error: 'Meeting idempotency key conflicts with an existing meeting' });
      }
    }

    // Create meeting
    const { data, error } = await supabaseAdmin
      .from('meetings')
      .insert([
        {
          ...(requestedId ? { id: requestedId } : {}),
          calendar_id: calendar.id,
          title,
          description,
          start_time,
          end_time,
          duration_minutes,
          meeting_link,
          created_by,
          time_slots,
          recurrence_rule: recurrence_rule || null
        }
      ])
      .select()
      .single();

    if (error) {
      if (requestedId && error.code === '23505') {
        const { data: existing, error: existingError } = await supabaseAdmin
          .from('meetings')
          .select('*')
          .eq('id', requestedId)
          .maybeSingle();
        if (existingError) throw existingError;
        if (matchesExistingMeeting(existing as Record<string, unknown> | null)) {
          return res.status(200).json(existing);
        }
        return res.status(409).json({ error: 'Meeting idempotency key conflicts with an existing meeting' });
      }
      return res.status(400).json({ error: safeErrorMessage(error) });
    }

    // Planning a meeting re-opens the public listing window and clears a manual archive
    const calendarConfig = (calendar as { config?: unknown }).config;
    if (
      calendarConfig
      && typeof calendarConfig === 'object'
      && !Array.isArray(calendarConfig)
      && (calendarConfig as Record<string, unknown>).archived === true
    ) {
      const { archived: _archived, ...restConfig } = calendarConfig as Record<string, unknown>;
      await supabaseAdmin
        .from('calendars')
        .update({ config: restConfig, archived_at: null, listing_expires_at: null })
        .eq('id', calendar.id);
    } else {
      await supabaseAdmin
        .from('calendars')
        .update({ archived_at: null, listing_expires_at: null })
        .eq('id', calendar.id)
        .not('archived_at', 'is', null);
    }

    res.status(201).json(data);
  } catch {
    res.status(500).json({ error: 'An unexpected error occurred' });
  }
});

// Get a single meeting or standalone public event by ID (public).
// Serves both Coordination Calendar meetings (meetings table) and
// standalone public events (user_events table) behind one shareable
// landing page URL (/meeting/:id).
router.get('/single/:meetingId', async (req: AuthenticatedRequest, res: Response) => {
  const meetingId = sanitizeUUID(req.params.meetingId);
  if (!meetingId) {
    return res.status(404).json({ error: 'Meeting not found' });
  }

  try {
    const now = new Date();
    const { data: meeting, error: meetingError } = await supabaseAdmin
      .from('meetings')
      .select('*, calendars!inner(hash, title, visibility)')
      .eq('id', meetingId)
      .single();
    if (meetingError && meetingError.code !== 'PGRST116') throw meetingError;

    if (meeting) {
      const occurrence = resolveCurrentOccurrence(meeting.start_time, meeting.end_time, meeting.recurrence_rule, now);
      if (!occurrence) return res.status(404).json({ error: 'Meeting not found' });
      const isPast = new Date(occurrence.end) <= now;
      if (isPast && meeting.calendars?.visibility === 'public') {
        const successor = await findPublicEventSuccessor({ id: meeting.id, meeting_link: meeting.meeting_link, location: null }, now);
        if (successor) return res.json({ meeting: await successorResponse(successor, meeting.id) });
      }
      return res.json({
        meeting: {
          id: meeting.id,
          share_id: meeting.id,
          is_recurring: !!meeting.recurrence_rule?.type && meeting.recurrence_rule.type !== 'none' && new Date(occurrence.end) > now,
          occurrence_resolution: isPast && meeting.calendars?.visibility === 'public' ? 'none' : undefined,
          kind: 'calendar',
          title: meeting.title,
          description: meeting.description,
          location: null,
          start_time: occurrence.start,
          end_time: occurrence.end,
          duration_minutes: meeting.duration_minutes,
          meeting_link: meeting.meeting_link,
          calendar_hash: (meeting.calendars as { hash?: string; title?: string } | null)?.hash,
          calendar_title: (meeting.calendars as { hash?: string; title?: string } | null)?.title,
        },
      });
    }

    // Fall back to a standalone public event (no parent Coordination Calendar)
    const { data: linkedEvent, error: eventError } = await supabaseAdmin
      .from('user_events')
      .select(PUBLIC_EVENT_FIELDS)
      .eq('id', meetingId)
      .eq('is_public', true)
      .single();

    if (eventError && eventError.code !== 'PGRST116') throw eventError;
    let event: PublicEventOccurrence | null = linkedEvent;
    let shareId = event?.series_id || event?.id;
    let isRecurring = !!event?.recurrence_rule?.type && event.recurrence_rule.type !== 'none';

    if (!event || event.recurrence_id) {
      const seriesQuery = supabaseAdmin.from('time_item_recurrences')
        .select(PUBLIC_SERIES_FIELDS)
        .eq('id', event?.recurrence_id || meetingId);
      if (event) seriesQuery.eq('user_id', event.user_id);
      const { data: series, error: seriesError } = await seriesQuery.maybeSingle();
      if (seriesError) throw seriesError;
      if (!series && event?.recurrence_id) throw new Error('Public recurrence state is unavailable');
      if (series) {
        const { data: latest, error: latestError } = await supabaseAdmin.from('user_events')
          .select(PUBLIC_EVENT_FIELDS)
          .eq('id', series.latest_event_id)
          .eq('recurrence_id', series.id)
          .eq('user_id', series.user_id)
          .eq('is_public', true)
          .maybeSingle();
        if (latestError) throw latestError;
        event = latest ? resolveConditionalPublicOccurrence(latest, series, now) : null;
        shareId = series.id;
        isRecurring = series.status === 'active';
      }
    } else {
      if (event.series_id) {
        const { data: base, error: baseError } = await supabaseAdmin.from('user_events')
          .select(PUBLIC_EVENT_FIELDS)
          .eq('id', event.series_id)
          .eq('user_id', event.user_id)
          .eq('is_public', true)
          .maybeSingle();
        if (baseError) throw baseError;
        event = base;
      }
      if (event?.recurrence_rule?.type && event.recurrence_rule.type !== 'none') {
        const { data: overrides, error: overridesError } = await supabaseAdmin.from('user_events')
          .select(PUBLIC_EVENT_FIELDS)
          .eq('series_id', event.id)
          .eq('user_id', event.user_id)
          .eq('is_public', true)
          .order('start_time', { ascending: true });
        if (overridesError) throw overridesError;
        shareId = event.id;
        isRecurring = true;
        event = resolvePublicSeriesOccurrence(event, overrides || [], now);
      }
    }

    if (!event) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    const isPast = new Date(event.end_time) <= now;
    if (isPast) {
      const successor = await findPublicEventSuccessor({ id: event.id, meeting_link: event.meeting_link, location: event.location, event }, now);
      if (successor) return res.json({ meeting: await successorResponse(successor, shareId || meetingId) });
    }
    res.json({ meeting: await publicEventResponse(event, shareId || meetingId, isRecurring && !isPast, isPast ? 'none' : undefined) });
  } catch (error) {
    console.error('Failed to resolve public meeting:', safeErrorMessage(error));
    res.status(500).json({ error: 'An unexpected error occurred' });
  }
});

// Get all meetings for a calendar (public read)
router.get('/:hash', async (req: AuthenticatedRequest, res: Response) => {
  const { hash } = req.params;

  try {
    // Get calendar ID from hash
    const { data: calendar, error: calendarError } = await supabaseAdmin
      .from('calendars')
      .select('id')
      .eq('hash', hash)
      .single();

    if (calendarError || !calendar) {
      return res.status(404).json({ error: 'Calendar not found' });
    }

    // Get all meetings for this calendar
    const { data, error } = await supabaseAdmin
      .from('meetings')
      .select('*')
      .eq('calendar_id', calendar.id)
      .order('start_time', { ascending: true });

    if (error) {
      return res.status(400).json({ error: safeErrorMessage(error) });
    }

    // Ensure timestamps have UTC suffix (meetings uses plain TIMESTAMP column)
    const normalized = (data || []).map(m => ({
      ...m,
      start_time: ensureUTC(m.start_time),
      end_time: ensureUTC(m.end_time),
    }));

    res.json(normalized);
  } catch {
    res.status(500).json({ error: 'An unexpected error occurred' });
  }
});

// Update a meeting (requires being the calendar creator)
router.put('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { title, description, start_time, end_time, duration_minutes, meeting_link, time_slots, recurrence_rule } = req.body;

  if (!req.userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    // Get the meeting and its calendar to verify ownership
    const { data: meeting, error: meetingError } = await supabaseAdmin
      .from('meetings')
      .select('id, calendar_id')
      .eq('id', id)
      .single();

    if (meetingError || !meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    const { data: calendar, error: calError } = await supabaseAdmin
      .from('calendars')
      .select('created_by, permissions')
      .eq('id', meeting.calendar_id)
      .single();

    if (calError || !calendar) {
      return res.status(404).json({ error: 'Calendar not found' });
    }

    const { canEdit: hasPermission } = hasCalendarEditPermission(calendar, req);
    if (!hasPermission) {
      return res.status(403).json({ error: 'Only the calendar creator can update meetings' });
    }

    const { data, error } = await supabaseAdmin
      .from('meetings')
      .update({
        title,
        description,
        start_time,
        end_time,
        duration_minutes,
        meeting_link,
        time_slots,
        recurrence_rule: recurrence_rule !== undefined ? (recurrence_rule || null) : undefined,
        updated_at: new Date().toISOString()
      })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      return res.status(400).json({ error: safeErrorMessage(error) });
    }

    res.json(data);
  } catch {
    res.status(500).json({ error: 'An unexpected error occurred' });
  }
});

// Delete a meeting (requires being the calendar creator)
router.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;

  if (!req.userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    // Get the meeting and its calendar to verify ownership
    const { data: meeting, error: meetingError } = await supabaseAdmin
      .from('meetings')
      .select('id, calendar_id')
      .eq('id', id)
      .single();

    if (meetingError || !meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    const { data: calendar, error: calError } = await supabaseAdmin
      .from('calendars')
      .select('created_by, permissions')
      .eq('id', meeting.calendar_id)
      .single();

    if (calError || !calendar) {
      return res.status(404).json({ error: 'Calendar not found' });
    }

    const { canEdit: hasPermission } = hasCalendarEditPermission(calendar, req);
    if (!hasPermission) {
      return res.status(403).json({ error: 'Only the calendar creator can delete meetings' });
    }

    const { error } = await supabaseAdmin
      .from('meetings')
      .delete()
      .eq('id', id);

    if (error) {
      return res.status(400).json({ error: safeErrorMessage(error) });
    }

    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'An unexpected error occurred' });
  }
});

export default router;