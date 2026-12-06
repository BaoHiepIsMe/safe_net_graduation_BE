import {
  createSosContactSchema,
  emptySosTransitionSchema,
  reportSosDispatchesSchema,
  sosHistoryQuerySchema,
  triggerSosSchema,
  updateSosContactSchema,
  updateSosLocationSchema,
} from './sos.dto';

describe('Phase 7 SOS DTO validation', () => {
  it('accepts a minimal manual SOS and normalizes contact phones', () => {
    expect(
      triggerSosSchema.parse({ clientRequestId: crypto.randomUUID() }),
    ).toEqual({ clientRequestId: expect.any(String) });
    expect(
      createSosContactSchema.parse({
        contactName: 'Parent',
        phone: '+84 (912) 345-678',
      }).phone,
    ).toBe('+84912345678');
  });

  it('rejects spoofed actor, recipients, status, source and timestamps', () => {
    const base = { clientRequestId: crypto.randomUUID() };
    for (const field of [
      'userId',
      'actorId',
      'recipientIds',
      'status',
      'source',
      'triggeredAt',
    ]) {
      expect(() =>
        triggerSosSchema.parse({ ...base, [field]: 'spoofed' }),
      ).toThrow();
    }
  });

  it('accepts an optional emergency location and rejects bad coordinates', () => {
    const base = { clientRequestId: crypto.randomUUID() };
    const parsed = triggerSosSchema.parse({
      ...base,
      location: {
        latitude: 21.03,
        longitude: 105.85,
        recordedAt: '2026-11-16T08:00:00+07:00',
      },
    });
    expect(parsed.location?.recordedAt).toBeInstanceOf(Date);
    for (const location of [
      { latitude: 91, longitude: 0, recordedAt: '2026-11-16T08:00:00Z' },
      { latitude: 0, longitude: 181, recordedAt: '2026-11-16T08:00:00Z' },
      {
        latitude: 0,
        longitude: 0,
        accuracy: -1,
        recordedAt: '2026-11-16T08:00:00Z',
      },
      { latitude: 0, longitude: 0 },
      {
        latitude: 0,
        longitude: 0,
        recordedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
      {
        latitude: 0,
        longitude: 0,
        recordedAt: '2026-11-16T08:00:00Z',
        userId: 'spoofed',
      },
    ]) {
      expect(() => triggerSosSchema.parse({ ...base, location })).toThrow();
    }
  });

  it('bounds message, pagination and supported status filters', () => {
    expect(() =>
      triggerSosSchema.parse({
        clientRequestId: crypto.randomUUID(),
        message: 'x'.repeat(501),
      }),
    ).toThrow();
    expect(() => sosHistoryQuerySchema.parse({ limit: 101 })).toThrow();
    expect(() => sosHistoryQuerySchema.parse({ status: 'handled' })).toThrow();
  });

  it('rejects invalid contacts and client ownership fields', () => {
    expect(() =>
      createSosContactSchema.parse({ contactName: '', phone: '123' }),
    ).toThrow();
    expect(() =>
      createSosContactSchema.parse({
        contactName: 'A',
        phone: '+84912345678',
        ownerUserId: crypto.randomUUID(),
      }),
    ).toThrow();
    expect(() => updateSosContactSchema.parse({})).toThrow();
  });

  it('accepts a queued pressedAt but not a future or stale one', () => {
    const base = { clientRequestId: crypto.randomUUID() };
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    expect(
      triggerSosSchema.parse({
        ...base,
        pressedAt: tenMinutesAgo.toISOString(),
      }).pressedAt,
    ).toEqual(tenMinutesAgo);
    for (const offsetMs of [10 * 60 * 1000, -3 * 60 * 60 * 1000]) {
      expect(() =>
        triggerSosSchema.parse({
          ...base,
          pressedAt: new Date(Date.now() + offsetMs).toISOString(),
        }),
      ).toThrow();
    }
    expect(() =>
      triggerSosSchema.parse({ ...base, pressedAt: 'yesterday' }),
    ).toThrow();
  });

  it('validates a location update like the trigger fix', () => {
    const recordedAt = new Date().toISOString();
    expect(
      updateSosLocationSchema.parse({
        latitude: 21.03,
        longitude: 105.85,
        accuracy: 12,
        recordedAt,
      }),
    ).toMatchObject({ latitude: 21.03, recordedAt: new Date(recordedAt) });
    expect(() =>
      updateSosLocationSchema.parse({
        latitude: 91,
        longitude: 105.85,
        recordedAt,
      }),
    ).toThrow();
    expect(() =>
      updateSosLocationSchema.parse({
        latitude: 21.03,
        longitude: 105.85,
        recordedAt,
        status: 'resolved',
      }),
    ).toThrow();
  });

  it('accepts SIM dispatch reports and rejects mismatched channel/status', () => {
    const attemptedAt = new Date().toISOString();
    const parsed = reportSosDispatchesSchema.parse({
      dispatches: [
        { channel: 'sms', phone: '+84912345678', status: 'sent', attemptedAt },
        {
          channel: 'call',
          phone: '+84912345678',
          status: 'call_short',
          round: 2,
          simSlot: 1,
          attemptedAt,
        },
      ],
    });
    expect(parsed.dispatches[0]).toMatchObject({ kind: 'alert', round: 1 });
    for (const bad of [
      { channel: 'sms', status: 'called' },
      { channel: 'call', status: 'sent' },
      { channel: 'call', status: 'called', kind: 'safe' },
      { channel: 'sms', status: 'sent', round: 4 },
      { channel: 'sms', status: 'sent', errorCategory: 'Bad Value!' },
      { channel: 'sms', status: 'sent', targetUserId: crypto.randomUUID() },
    ]) {
      expect(() =>
        reportSosDispatchesSchema.parse({
          dispatches: [{ phone: '+84912345678', attemptedAt, ...bad }],
        }),
      ).toThrow();
    }
    expect(() => reportSosDispatchesSchema.parse({ dispatches: [] })).toThrow();
    expect(() =>
      reportSosDispatchesSchema.parse({
        dispatches: [
          {
            channel: 'sms',
            phone: '+84912345678',
            status: 'sent',
            attemptedAt: new Date(Date.now() - 25 * 3600 * 1000).toISOString(),
          },
        ],
      }),
    ).toThrow();
  });

  it('requires strict empty transition bodies', () => {
    expect(emptySosTransitionSchema.parse({})).toEqual({});
    expect(() =>
      emptySosTransitionSchema.parse({ status: 'resolved' }),
    ).toThrow();
  });
});
