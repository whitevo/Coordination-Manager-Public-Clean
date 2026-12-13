import { isSafeUrl } from '@/lib/calendar-utils'

interface EventLocationFields {
  location?: string | null
  meeting_link?: string | null
}

export function buildEventLocationFields(value: string): Required<EventLocationFields> {
  const location = value.trim() || null
  return { location, meeting_link: isSafeUrl(location) ? location : null }
}

export function getEventLocationDisplay(event: EventLocationFields): Required<EventLocationFields> {
  const location = event.location?.trim() || null
  const legacyLink = event.meeting_link?.trim() || null
  const meetingLink = isSafeUrl(location) ? location : isSafeUrl(legacyLink) ? legacyLink : null
  return {
    meeting_link: meetingLink,
    location: location === meetingLink ? null : location,
  }
}
