import { AdminWorkerService } from '../../src/modules/admin/worker/admin-worker.service';
import { AccountErasureRepository } from '../../src/modules/account/account-erasure.repository';
import { type Browser, TestApi } from './harness';

type User = Awaited<ReturnType<TestApi['user']>>;

describe('app ratings, from the app to the portal (real PostgreSQL)', () => {
  let api: TestApi;
  let support: Browser & { staff: { id: string } };
  let boss: Browser;
  const path = '/me/app-rating';
  const rate = (user: User, body: object) => user.api.put(path, body);
  const summary = async (query = '') =>
    (await boss.get(`/admin/ratings/summary${query}`)).body.data;
  const comments = async (browser: Browser = support) =>
    (await browser.get('/admin/ratings/comments?limit=50')).body.data as {
      ref: string;
      comment: string;
      status: string;
    }[];

  beforeAll(async () => {
    api = await TestApi.start();
    support = await api.signedIn('support');
    boss = await api.signedIn('super_admin');
  }, 60_000);
  afterAll(() => api.stop());
  afterEach(async () => {
    await api.sql('DELETE FROM app_ratings');
    await api.sql('DELETE FROM admin.mail_outbox');
    api.mails = [];
  });

  it('takes 1 to 5 whole stars and nothing else', async () => {
    const user = await api.user();
    let revision: string | null = null;
    for (const stars of [1, 2, 3, 4, 5]) {
      const saved = await rate(user, { stars, revision });
      expect(saved.status).toBe(200);
      expect(saved.body.data.rating.stars).toBe(stars);
      revision = saved.body.data.rating.revision;
    }
    for (const bad of [
      ...[0, 6, -1, 4.5, '4', null, undefined].map((stars) => ({ stars })),
      { stars: 4, highlights: ['somethingElse'] },
      { stars: 4, highlights: 'easyToUse' },
      { stars: 4, comment: 'a'.repeat(1001) },
      { stars: 4, comment: 5 },
      { stars: 4, userId: user.id },
      { stars: 4, status: 'done' },
    ]) {
      expect((await rate(user, { revision, ...bad })).status).toBe(400);
    }
    expect((await user.api.get(path)).body.data.rating.stars).toBe(5);
    await expect(
      api.sql('UPDATE app_ratings SET stars = 6 WHERE user_id = $1', [user.id]),
    ).rejects.toThrow(/check constraint/);
  });

  it('counts characters as people do, up to 1000', async () => {
    const user = await api.user();
    const text = 'Tiếng Việt có dấu 👍'.padEnd(999, 'ư') + '👨👩';
    const saved = await rate(user, {
      stars: 4,
      comment: `  ${text}\n `,
      highlights: ['fastAlerts', 'easyToUse', 'fastAlerts'],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.rating).toMatchObject({
      comment: text,
      highlights: ['easyToUse', 'fastAlerts'],
    });
    const { revision } = saved.body.data.rating;
    expect(
      (await rate(user, { stars: 4, comment: `${text}x`, revision })).status,
    ).toBe(400);
  });

  it('survives retries, races and stale edits with one vote per account', async () => {
    const user = await api.user();
    const first = { stars: 4, comment: 'Tốt' };
    const both = await Promise.all([rate(user, first), rate(user, first)]);
    expect(both.map((reply) => reply.status)).toEqual([200, 200]);
    const [a, b] = both.map((reply) => reply.body.data.rating.revision);
    expect(a).toBe(b);

    // Two phones edit the same rating: one wins, the other is told.
    const edits = await Promise.all(
      [1, 2].map((stars) => rate(user, { stars, revision: a })),
    );
    expect(edits.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(edits.find((reply) => reply.status === 409)!.body.error.code).toBe(
      'RATING_VERSION_CONFLICT',
    );
    // A lost reply: the same content again is fine with the old revision.
    const winner = edits.find((reply) => reply.status === 200)!.body.data;
    const retry = await rate(user, { stars: winner.rating.stars, revision: a });
    expect(retry.body.data.rating.revision).toBe(winner.rating.revision);
    expect(await summary()).toMatchObject({ total: 1 });

    expect((await user.api.delete(path)).status).toBe(204);
    expect((await user.api.delete(path)).status).toBe(204);
    expect((await user.api.get(path)).body.data.rating).toBeNull();
    expect(await summary()).toMatchObject({ state: 'empty' });
    expect((await rate(user, { stars: 5 })).status).toBe(200);
    expect(await summary()).toMatchObject({ total: 1, average: 5 });
  });

  it('keeps ratings apart and to adults', async () => {
    const [a, b] = [await api.user(), await api.user()];
    await rate(a, { stars: 5, comment: 'Của A' });
    expect((await b.api.get(path)).body.data.rating).toBeNull();
    await b.api.delete(path);
    expect((await a.api.get(path)).body.data.rating.comment).toBe('Của A');

    const child = await api.user({ dateOfBirth: '2015-05-05' });
    expect((await child.api.get(path)).body.data.canRate).toBe(false);
    const refused = await rate(child, { stars: 5 });
    expect(refused.body.error.code).toBe('RATING_AGE_RESTRICTED');
    expect((await api.as(null).get(path)).status).toBe(401);
    expect((await support.get(path)).status).toBe(401);
  });

  it('shows Support filtered words only, and never who wrote them', async () => {
    const user = await api.user({ name: 'Marker Tên Riêng' });
    const words = 'Rất tốt <img src=x onerror=alert(1)>';
    await rate(user, {
      stars: 1,
      comment: `${words} gọi 0912345678 hoặc marker@test.invalid`,
    });
    const reply = await support.get('/admin/ratings/comments');
    const [feedback] = reply.body.data;
    expect(Object.keys(feedback).sort()).toEqual(['comment', 'ref', 'status']);
    expect(feedback.comment).toContain(words);
    expect(reply.text).not.toMatch(/0912345678|marker@|Marker/);
    expect(reply.text).not.toContain(user.id);
    // At rest the author's own words are unreadable.
    const [stored] = await api.sql('SELECT * FROM app_ratings');
    expect(JSON.stringify(stored)).not.toMatch(/0912345678|Rất tốt/);

    // One star is an opinion, not a case.
    expect(await api.sql('SELECT 1 FROM support_tickets')).toEqual([]);

    // A Super Admin reads the same filtered words, of every comment.
    const all = await boss.get('/admin/ratings/comments');
    expect(all.body.data).toEqual(reply.body.data);

    for (const role of ['security', 'auditor'] as const) {
      const other = await api.signedIn(role);
      expect((await other.get('/admin/ratings/comments')).status).toBe(403);
    }
    const colleague = await api.signedIn('support');
    expect(await comments(colleague)).toEqual([]);
    const stolen = await colleague.patch(
      `/admin/ratings/comments/${feedback.ref}/status`,
      { from: 'new', status: 'done' },
    );
    expect(stolen.status).toBe(404);
    await api.sql("UPDATE admin.staff SET status = 'disabled' WHERE id = $1", [
      colleague.staff.id,
    ]);
  });

  it('keeps a comment it cannot clean from everyone but its author', async () => {
    const user = await api.user();
    await rate(user, { stars: 2, comment: 'Mật khẩu của tôi là hunter2' });
    expect(await comments()).toEqual([]);
    expect(await summary()).toMatchObject({ total: 1, average: 2 });
    expect((await user.api.get(path)).body.data.rating.comment).toContain(
      'hunter2',
    );
  });

  it('follows the whole story: four stars, read, two stars, withdrawn', async () => {
    const user = await api.user();
    const saved = await rate(user, { stars: 4, comment: 'Bản đầu tiên' });
    const [old] = await comments();
    const status = `/admin/ratings/comments/${old.ref}/status`;
    expect(
      (await support.patch(status, { from: 'new', status: 'reviewing' }))
        .status,
    ).toBe(200);
    expect(
      (await support.patch(status, { from: 'new', status: 'done' })).status,
    ).toBe(409);
    expect(
      (
        await support.patch(status, {
          from: 'reviewing',
          status: 'done',
          stars: 5,
        })
      ).status,
    ).toBe(400);
    expect(await summary()).toMatchObject({ total: 1, average: 4 });

    await rate(user, {
      stars: 2,
      comment: 'Bản đã sửa',
      revision: saved.body.data.rating.revision,
    });
    const [current, ...others] = await comments();
    expect(others).toEqual([]);
    expect(current).toMatchObject({ comment: 'Bản đã sửa', status: 'new' });
    expect(current.ref).not.toBe(old.ref);
    expect(
      (await support.patch(status, { from: 'reviewing', status: 'done' }))
        .status,
    ).toBe(404);
    expect(await summary()).toMatchObject({
      total: 1,
      average: 2,
      lowShare: 1,
    });

    await user.api.delete(path);
    expect(await comments()).toEqual([]);
    expect(await summary()).toMatchObject({ state: 'empty' });
  });

  it('counts what it says it counts', async () => {
    for (const stars of [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]) {
      await rate(await api.user(), { stars, highlights: ['easyToUse'] });
    }
    const all = await summary();
    expect(all).toMatchObject({ total: 10, average: 3, lowShare: 0.4 });
    expect(all.highlights[0]).toMatchObject({ count: 10, share: 1 });
    // The last instant of a month in Viet Nam is still that month.
    await api.sql(
      "UPDATE app_ratings SET updated_at = '2026-11-30T16:59:59Z' WHERE stars = 5",
    );
    await api.sql(
      "UPDATE app_ratings SET updated_at = '2026-11-30T17:00:00Z' WHERE stars = 1",
    );
    const { trend } = await summary();
    expect(trend).toEqual(
      expect.arrayContaining([
        { start: '2026-11-01', count: 2, average: 5 },
        {
          start: '2026-12-01',
          count: expect.any(Number),
          average: expect.any(Number),
        },
      ]),
    );
    expect((await summary('?period=7d')).total).toBe(6);
    expect((await boss.get('/admin/ratings/summary?period=3d')).status).toBe(
      400,
    );
    for (const role of ['security', 'auditor'] as const) {
      const other = await api.signedIn(role);
      expect((await other.get('/admin/ratings/summary')).status).toBe(403);
    }
  });

  it('mails each version once, without its author, and none taken back', async () => {
    const worker = api.app.get(AdminWorkerService);
    const [kept, gone] = [await api.user(), await api.user()];
    await rate(kept, { stars: 4, comment: 'Gọi 0912345678 <b>nhé</b>' });
    await rate(gone, { stars: 1, comment: 'Đã rút lại' });
    await gone.api.delete(path);
    await worker.runDue();
    await worker.runDue();
    expect(api.mails).toHaveLength(1);
    const [mail] = api.mails;
    expect(mail.to).toBe('support@test.invalid');
    expect(mail.subject).toContain('4/5');
    expect(JSON.stringify(mail)).not.toMatch(/0912345678/);
    expect(mail.html).not.toContain('<b>');
    expect(JSON.stringify(mail)).not.toContain(kept.email);
  });

  it('leaves nothing behind when the account is erased', async () => {
    const user = await api.user();
    await rate(user, { stars: 3, comment: 'Sẽ bị xóa' });
    await api.sql(
      `UPDATE profiles SET account_status = 'pending_deletion',
         deletion_due_at = now() - interval '1 minute' WHERE id = $1`,
      [user.id],
    );
    await api.app.get(AccountErasureRepository).erase(user.id, new Date());
    for (const table of [
      'app_ratings',
      'admin.rating_feedback',
      'admin.mail_outbox',
      'admin.account_refs',
    ]) {
      expect(
        await api.sql(`SELECT 1 FROM ${table} WHERE user_id = $1`, [user.id]),
      ).toEqual([]);
    }
    expect(await comments()).toEqual([]);
  });
});
