import type { Call } from '@worklog/model';

const AT = '2026-11-01T09:00:00.000Z';

/** a call with every list empty; tests set only what they look at */
export function testCall(fields: Partial<Call> = {}): Call {
  return {
    id: 'k1',
    startedAt: '2026-12-01T12:00:00.000Z',
    participantIds: [],
    guests: [],
    directionIds: [],
    attended: true,
    summary: '',
    forMe: [],
    topics: [],
    promises: [],
    outcomes: [],
    open: [],
    next: [],
    frames: [],
    transcript: '',
    createdAt: AT,
    updatedAt: AT,
    ...fields,
  };
}
