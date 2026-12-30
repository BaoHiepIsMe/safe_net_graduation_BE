import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { TestApi, uuid } from './harness';

type User = Awaited<ReturnType<TestApi['user']>>;

const at = (secondsAgo: number) =>
  new Date(Date.now() - secondsAgo * 1000).toISOString();

describe('a fall while an SOS is open, and a password reset (real PostgreSQL)', () => {
  let api: TestApi;

  beforeAll(async () => {
    api = await TestApi.start();
  });
  afterAll(() => api?.stop());

  /** The person, their care manager, and a plain member who is an SOS contact. */
  const family = async () => {
    const [elder, manager, son] = [
      await api.user({ name: 'Bà Lan' }),
      await api.user(),
      await api.user(),
    ];
    const id = uuid();
    await api.sql(`BEGIN;
      INSERT INTO families (id, family_name, owner_user_id) VALUES ('${id}', 'Nhà thử', '${manager.id}');
      INSERT INTO family_members (family_id, user_id, family_label, status, can_manage_care, is_care_recipient)
      VALUES ('${id}', '${manager.id}', 'other', 'accepted', true, false),
             ('${id}', '${elder.id}', 'other', 'accepted', false, true),
             ('${id}', '${son.id}', 'other', 'accepted', false, false);
      INSERT INTO sos_contacts (owner_user_id, contact_user_id, contact_name, phone, priority)
      VALUES ('${elder.id}', '${son.id}', 'Con trai', '+84901000001', 1);
      COMMIT`);
    return { elder, manager, son };
  };
  const press = async (user: User, secondsAgo: number) => {
    const clientRequestId = uuid();
    const reply = await user.api.post('/sos', {
      clientRequestId,
      pressedAt: at(secondsAgo),
    });
    return { reply, clientRequestId };
  };
  const reportFall = async (
    user: User,
    secondsAgo: number,
    sosClientRequestId?: string,
  ) => {
    const reply = await user.api.post('/fall-events', {
      clientRequestId: uuid(),
      detectedAt: at(secondsAgo),
      outcome: 'sos_sent',
      ...(sosClientRequestId ? { sosClientRequestId } : {}),
    });
    if (reply.status !== 201) throw new Error(reply.text);
    return (reply.body.data[0] ?? reply.body.data).id as string;
  };
  const alerts = (fallId: string) =>
    api.sql<{ id: string; message: string; metadata: any }>(
      `SELECT recipient_user_id AS id, message, metadata FROM notifications
       WHERE related_table = 'fall_event' AND related_id = $1`,
      [fallId],
    );

  it('alerts everyone the open SOS alerted, once', async () => {
    const { elder, manager, son } = await family();
    const first = await press(elder, 600);
    expect(first.reply.status).toBe(201);
    const second = await press(elder, 5);
    expect(second.reply.status).toBe(409);
    const { activeClientRequestId } = second.reply.body.error.details;
    expect(activeClientRequestId).toBe(first.clientRequestId);

    const fall = await reportFall(elder, 35, activeClientRequestId);
    const sent = await alerts(fall);
    expect(sent.map((row) => row.id).sort()).toEqual(
      [manager.id, son.id].sort(),
    );
    const sosEventId = first.reply.body.data.id;
    for (const row of sent) {
      expect(row.message).toContain('khi SOS trước đó còn mở');
      expect(row.metadata.sosEventId).toBe(sosEventId);
    }
    // A plain member may open the SOS but not the member's falls.
    const of = (user: User) => sent.find((row) => row.id === user.id)!;
    expect(of(manager).metadata.fallEventId).toBe(fall);
    expect(of(son).metadata).not.toHaveProperty('fallEventId');

    await api.app.get(NotificationsService).processFallEvent(fall);
    expect(await alerts(fall)).toHaveLength(2);
  });

  it('also alerts when an older app links the refused SOS', async () => {
    const { elder } = await family();
    await press(elder, 600);
    const refused = await press(elder, 5);
    const fall = await reportFall(elder, 35, refused.clientRequestId);
    expect(await alerts(fall)).toHaveLength(2);
  });

  it('stays quiet when the fall sent its own SOS, or the SOS is closed', async () => {
    const { elder } = await family();
    const own = await press(elder, 5);
    expect(
      await alerts(await reportFall(elder, 35, own.clientRequestId)),
    ).toEqual([]);

    const closed = await family();
    const old = await press(closed.elder, 600);
    const resolved = await closed.elder.api.patch(
      `/sos/${old.reply.body.data.id}/resolve`,
      {},
    );
    expect(resolved.status).toBeLessThan(300);
    expect(
      await alerts(await reportFall(closed.elder, 35, old.clientRequestId)),
    ).toEqual([]);
  });

  it('a password reset ends every session and push token at once', async () => {
    const user = await api.user();
    const other = await api.user();
    const device = (who: User) =>
      who.api.post('/devices', {
        installationId: uuid(),
        platform: 'android',
        fcmToken: `token-${uuid()}`,
      });
    for (const who of [user, other]) {
      expect((await device(who)).status).toBeLessThan(300);
      expect((await who.api.get('/auth/me')).status).toBe(200);
    }
    const reset = await user.api.post('/auth/reset-password', {
      password: 'Another-password-2',
    });
    expect(reset.status).toBe(200);
    expect((await user.api.get('/auth/me')).status).toBe(401);
    expect((await other.api.get('/auth/me')).status).toBe(200);
    const left = await api.sql(
      `SELECT user_id FROM devices WHERE user_id IN ($1, $2)
       AND (is_active OR fcm_token IS NOT NULL)`,
      [user.id, other.id],
    );
    expect(left).toEqual([{ user_id: other.id }]);
  });
});
